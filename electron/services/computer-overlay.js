'use strict';
// Written from docs/cleanroom/services-b.md (clean-room, 24 Dec 2026).
//
// Owner of the on-screen HUD for screen work. A separate Python helper draws the screen glow, the
// status pill, the "show me how" pointer, the walkthrough ring, free drawings and the recording
// sign (its windows are invisible to the agent's own screenshots, which an Electron window is not).
// This class keeps the state and the helper process, and sends full snapshots as JSON lines.

const path = require('path');
const { getLookSign } = require('./look-sign');
const { hudRoute } = require('../platform/hud');
const marksLib = require('./overlay-marks');

const LINGER_MS = 6000;
const POINTER_MAX_MS = 5 * 60 * 1000;
const RING_MAX_MS = 5 * 60 * 1000;
const SIGN_WAIT_MS = 10000;
const DRAW_GRACE_MS = 400;
const DRAW_READY_WAIT_MS = 10000;

const LEAVE_LEAD_MS = 450;          // the leave animation begins this long before the hide
const IDLE_STOP_MS = 15 * 60 * 1000;
const KILL_AFTER_MS = 1500;
const HISTORY_ROWS = 40;
const POINTER_STEPS = 8;
const POINTER_LABEL = 160;
const COORD_LIMIT = 100000;
const REASON_CHARS = 300;

const ACTIVE_PHASES = new Set(['starting', 'running', 'stopping']);
const STOPPED_ROW = Object.freeze({ result: 'stopped', reason: '' });

function later(fn, ms) {
  const handle = setTimeout(fn, ms);
  if (handle && typeof handle.unref === 'function') handle.unref();
  return handle;
}

function cancel(handle) {
  if (handle) clearTimeout(handle);
  return null;
}

function tidyPointerSteps(raw) {
  if (!Array.isArray(raw)) return [];
  const kept = [];
  for (const item of raw.slice(0, POINTER_STEPS)) {
    const x = Math.round(Number(item && item.x));
    const y = Math.round(Number(item && item.y));
    const fine = (v) => Number.isFinite(v) && Math.abs(v) <= COORD_LIMIT;
    if (!fine(x) || !fine(y)) continue;
    const label = String((item && item.label) ?? '').replace(/\s+/g, ' ').trim().slice(0, POINTER_LABEL);
    kept.push({ x, y, label });
  }
  return kept;
}

class ComputerOverlay {
  constructor({ onStop, onGuideStop, spawnProcess, runtime, lookSign, isLocked, route } = {}) {
    this.onStop = typeof onStop === 'function' ? onStop : () => {};
    this.onGuideStop = typeof onGuideStop === 'function' ? onGuideStop : () => {};
    this.onRecordingLost = null;
    this._spawnFn = spawnProcess || null;
    this._runtimeGiven = runtime || null;
    this._sign = lookSign || null;
    this._lockedFn = typeof isLocked === 'function' ? isLocked : () => false;
    this._routeFn = typeof route === 'function' ? route : () => hudRoute();

    this.child = null;
    this.ready = false;
    this.layout = null;
    this._unavailable = null;
    this._dead = false;
    this._saidNoHud = false;
    this._saidNoPython = false;

    this._state = { phase: 'idle' };
    this._marks = marksLib.emptyMarks();
    this._pointer = null;
    this._recording = null;
    this._recSeq = 0;
    this._signWaiters = [];

    this._pointerTimer = null;
    this._ringTimer = null;
    this._drawTimer = null;
    this._leaveTimer = null;
    this._lingerTimer = null;
    this._idleTimer = null;
  }

  // ── small helpers ──────────────────────────────────────────────────────────

  _rt() {
    if (!this._runtimeGiven) this._runtimeGiven = require('./computer-runtime');
    return this._runtimeGiven;
  }

  _locked() {
    try { return Boolean(this._lockedFn()); } catch { return false; }
  }

  _write(message, onlyWhenReady = true) {
    const kid = this.child;
    if (!kid || !kid.stdin || !kid.stdin.writable) return false;
    if (onlyWhenReady && !this.ready) return false;
    try {
      kid.stdin.write(`${JSON.stringify(message)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  _updateSign() {
    try {
      const sign = this._sign || getLookSign();
      sign.setSteady(this.isSteady());
    } catch { /* the sign is optional */ }
  }

  _pushState() {
    this._write({ cmd: 'state', state: this.getState() });
    this._updateSign();
  }

  _pushMarks() {
    this._write({ cmd: 'marks', marks: marksLib.marksForHud(this._marks) });
  }

  _pushPointer() {
    this._write({ cmd: 'pointer', pointer: this.getPointer() });
  }

  _pushRecording() {
    if (!this.child || !this.ready) return;
    if (!this.child.stdin || !this.child.stdin.writable) return;
    this._recSeq += 1;
    this._write({ cmd: 'recording', recording: marksLib.recordingForHud(this._recording), seq: this._recSeq });
  }

  _mismatch(ev) {
    return Boolean(ev.id) && Boolean(this._state.id) && ev.id !== this._state.id;
  }

  _nothingShown() {
    return this._state.phase === 'idle' && !this._pointer && !this._recording && !this._marks.ring && !this._marks.draw;
  }

  _armIdle() {
    this._idleTimer = cancel(this._idleTimer);
    if (this._dead || !this.child || !this._nothingShown()) return;
    this._idleTimer = later(() => {
      this._idleTimer = null;
      if (this._nothingShown()) this._retire();
    }, IDLE_STOP_MS);
  }

  // Idle for a long time: the helper is asked to quit and then killed. It is detached first,
  // so its late lines and exit are ignored and a new one can start at once when needed.
  _retire() {
    const kid = this.child;
    if (!kid) return;
    this._write({ cmd: 'shutdown' }, false);
    try { kid.stdin && kid.stdin.end && kid.stdin.end(); } catch { /* closed */ }
    this.child = null;
    this.ready = false;
    this.layout = null;
    later(() => {
      try { kid.kill && kid.kill(); } catch { /* gone */ }
      try { this._rt().killProcessTree(kid.pid, { sync: false }); } catch { /* gone */ }
    }, KILL_AFTER_MS);
  }

  _stopTaskTimers() {
    this._leaveTimer = cancel(this._leaveTimer);
    this._lingerTimer = cancel(this._lingerTimer);
    this._idleTimer = cancel(this._idleTimer);
  }

  _settleWaiters(value) {
    const waiting = this._signWaiters;
    this._signWaiters = [];
    for (const w of waiting) {
      cancel(w.timer);
      w.resolve(value);
    }
    return waiting.length;
  }

  _tellRecordingLost() {
    if (typeof this.onRecordingLost !== 'function') return;
    try { this.onRecordingLost(); } catch { /* the recorder copes */ }
  }

  // ── engine events ──────────────────────────────────────────────────────────

  event(ev) {
    if (this._dead || !ev || !ev.event) return;
    const now = Date.now();
    const st = this._state;
    switch (ev.event) {
      case 'pointer': this.showPointer(ev.steps); return;
      case 'pointer_clear': this.clearPointer(); this.clearRing(); this.clearDrawing(); return;
      case 'draw': this.showDrawing(ev.drawing); return;
      case 'draw_clear': this.clearDrawing(); return;
      case 'ring': this.showRing(ev.ring); return;
      case 'ring_clear': this.clearRing(); return;

      case 'task_queued': {
        this.clearPointer();
        this.clearRing();
        if (ev.engine !== true) this.clearDrawing();
        this._stopTaskTimers();
        this._state = {
          phase: 'starting', id: ev.id, task: ev.task, source: ev.source || 'unknown',
          maxSteps: ev.max_steps, step: 0, startedAt: now, history: [],
        };
        this._ensureProcess();
        const drawing = this._marks.draw;
        this._marks = marksLib.emptyMarks(this._marks.seq + 1);
        if (drawing) this._marks.draw = drawing;
        this._pushMarks();
        break;
      }

      case 'task_starting':
        if (st.phase !== 'starting' || this._mismatch(ev)) return;
        this._state = { ...st, loadingFor: Number(ev.elapsed) || 0 };
        break;

      case 'task_started':
        if (st.phase === 'idle' || this._mismatch(ev)) return;
        this._state = { ...st, phase: 'running', id: ev.id || st.id, maxSteps: ev.max_steps ?? st.maxSteps };
        break;

      case 'step': {
        if (st.phase === 'idle' || this._mismatch(ev)) return;
        const rows = marksLib.settleRunning(st.history || []).slice();
        rows.push({
          step: ev.step,
          thought: ev.thought || '',
          action: ev.action || '',
          at: Math.max(0, now - (st.startedAt || now)),
        });
        this._state = {
          ...st,
          phase: st.phase === 'stopping' ? 'stopping' : 'running',
          step: ev.step,
          maxSteps: ev.max_steps ?? st.maxSteps,
          thought: ev.thought || st.thought,
          action: ev.action || '',
          history: rows.slice(-HISTORY_ROWS),
        };
        const next = marksLib.reduceMarks(this._marks, { event: 'step', step: ev.step }, now);
        if (next !== this._marks) { this._marks = next; this._pushMarks(); }
        break;
      }

      case 'screen_mark': {
        if (st.phase === 'idle' || st.phase === 'done' || this._mismatch(ev)) return;
        if (st.phase === 'stopping' && ev.phase === 'target') return;
        const next = marksLib.reduceMarks(this._marks, ev, now);
        if (!next.draw && this._drawTimer) this._drawTimer = cancel(this._drawTimer);
        const history = st.history || [];
        const outcome = marksLib.resultOf(ev, marksLib.resultFor(history, ev.step));
        const rows = marksLib.withResult(history, ev.step, outcome);
        const marksMoved = next !== this._marks;
        if (!marksMoved && rows === history) return;
        if (marksMoved) { this._marks = next; this._pushMarks(); }
        if (rows === history) return;
        this._state = { ...st, history: rows };
        break;
      }

      case 'stopping':
        if (st.phase === 'idle' || st.phase === 'done') return;
        this._state = { ...st, phase: 'stopping', history: marksLib.settleRunning(st.history || [], STOPPED_ROW) };
        this._clearActionMarks();
        break;

      case 'task_done': {
        if (st.phase === 'idle' || this._mismatch(ev)) return;
        const asStopped = st.phase === 'stopping' || ev.status === 'stopped';
        this._state = {
          ...st,
          phase: 'done',
          status: ev.status,
          summary: ev.summary,
          steps: ev.steps ?? st.step,
          finishedAt: now,
          history: marksLib.settleRunning(st.history || [], asStopped ? STOPPED_ROW : null),
        };
        this._clearActionMarks();
        this._stopTaskTimers();
        this._leaveTimer = later(() => {
          this._leaveTimer = null;
          if (this._state.phase !== 'done') return;
          this._state = { ...this._state, leaving: true };
          this._pushState();
        }, LINGER_MS - LEAVE_LEAD_MS);
        this._lingerTimer = later(() => { this._lingerTimer = null; this._hideNow(); }, LINGER_MS);
        break;
      }

      case 'process_exit':
        if (st.phase !== 'done' && st.phase !== 'idle') this._hideNow();
        return;

      default:
        return;
    }
    this._pushState();
  }

  _clearActionMarks() {
    const next = marksLib.reduceMarks(this._marks, { event: 'clear' });
    if (next !== this._marks) { this._marks = next; this._pushMarks(); }
  }

  _hideNow() {
    this._leaveTimer = cancel(this._leaveTimer);
    this._lingerTimer = cancel(this._lingerTimer);
    this._state = { phase: 'idle' };
    this._marks = marksLib.reduceMarks(this._marks, { event: 'clear' });
    this._write({ cmd: 'hide' }, false);
    // A walkthrough ring outlives a screen run: draw it again after the hide.
    if (this._marks.ring) this._pushMarks();
    this._updateSign();
    this._armIdle();
  }

  getState() {
    const copy = { ...this._state };
    if (Array.isArray(copy.history)) copy.history = copy.history.map((row) => ({ ...row }));
    return copy;
  }

  getMarks() {
    return marksLib.marksForHud(this._marks);
  }

  isSteady() {
    return ACTIVE_PHASES.has(this._state.phase) && Boolean(this.child);
  }

  // ── "show me how" pointer ──────────────────────────────────────────────────

  showPointer(steps) {
    if (this._dead) return false;
    const list = tidyPointerSteps(steps);
    if (!list.length || this._locked()) { this.clearPointer(); return false; }
    this._pointer = { steps: list, index: 0 };
    this._armPointerTimer();
    this._ensureProcess();
    this._pushPointer();
    return true;
  }

  _armPointerTimer() {
    this._pointerTimer = cancel(this._pointerTimer);
    this._pointerTimer = later(() => { this._pointerTimer = null; this.clearPointer(); }, POINTER_MAX_MS);
  }

  clearPointer() {
    this._pointerTimer = cancel(this._pointerTimer);
    if (!this._pointer) return;
    this._pointer = null;
    this._write({ cmd: 'pointer', pointer: null });
    if (this._state.phase === 'idle') this._armIdle();
  }

  getPointer() {
    if (!this._pointer) return null;
    return { steps: this._pointer.steps.map((s) => ({ ...s })), index: this._pointer.index };
  }

  _pointerAnswer(action) {
    const p = this._pointer;
    if (action === 'next' && p && p.index < p.steps.length - 1 && !this._locked()) {
      p.index += 1;
      this._armPointerTimer();
      this._pushPointer();
      return;
    }
    this.clearPointer();
  }

  // ── walkthrough ring ───────────────────────────────────────────────────────

  showRing(ring) {
    if (this._dead) return false;
    if (!ring || this._locked()) { this.clearRing(); return false; }
    const next = marksLib.reduceMarks(this._marks, { event: 'ring', ring }, Date.now());
    if (next === this._marks) return false;
    this._marks = next;
    this._ringTimer = cancel(this._ringTimer);
    this._ringTimer = later(() => { this._ringTimer = null; this.clearRing(); }, RING_MAX_MS);
    this._ensureProcess();
    this._pushMarks();
    return true;
  }

  clearRing() {
    this._ringTimer = cancel(this._ringTimer);
    if (!this._marks.ring) return;
    this._marks = marksLib.reduceMarks(this._marks, { event: 'ring_clear' });
    this._pushMarks();
    if (this._state.phase === 'idle' && !this._pointer) this._armIdle();
  }

  getRing() {
    return marksLib.marksForHud(this._marks).ring || null;
  }

  // ── free drawing ───────────────────────────────────────────────────────────

  showDrawing(drawing) {
    if (this._dead) return false;
    if (!drawing || this._locked()) { this.clearDrawing(); return false; }
    const next = marksLib.reduceMarks(this._marks, { event: 'draw', drawing }, Date.now());
    if (next === this._marks) return false;
    this._idleTimer = cancel(this._idleTimer);
    this._ensureProcess();
    if (!this.child) { this.clearDrawing(); return false; }
    this._marks = next;
    this._pushMarks();
    this._startDrawClock();
    return true;
  }

  // Ready helper: the drawing's own seconds plus a grace. Not ready yet: wait at most
  // DRAW_READY_WAIT_MS, then drop it unseen (never show it late). `ready` starts it afresh.
  _startDrawClock() {
    this._drawTimer = cancel(this._drawTimer);
    const draw = this._marks.draw;
    if (!draw) return;
    const span = this.ready ? Math.round(Number(draw.seconds) * 1000) + DRAW_GRACE_MS : DRAW_READY_WAIT_MS;
    this._drawTimer = later(() => { this._drawTimer = null; this.clearDrawing(); }, span);
  }

  clearDrawing() {
    this._drawTimer = cancel(this._drawTimer);
    if (!this._marks.draw) return;
    this._marks = marksLib.reduceMarks(this._marks, { event: 'draw_clear' });
    this._pushMarks();
    if (this._state.phase === 'idle' && !this._pointer) this._armIdle();
  }

  getDrawing() {
    return marksLib.marksForHud(this._marks).draw || null;
  }

  // ── recording sign ─────────────────────────────────────────────────────────

  setRecording(rec) {
    if (this._dead) return false;
    const turningOff = rec === null || rec === undefined || rec === false;
    if (!turningOff) {
      const clean = marksLib.cleanRecording(rec);
      if (!clean) return false;
      this._idleTimer = cancel(this._idleTimer);
      this._ensureProcess();
      if (!this.child) {
        this._recording = null;
        this._settleWaiters(false);
        return false;
      }
      this._recording = clean;
    } else {
      this._recording = null;
      this._settleWaiters(false);
      if (this._state.phase === 'idle' && !this._pointer) this._armIdle();
    }
    this._pushRecording();
    return true;
  }

  showRecording(rec, timeoutMs = SIGN_WAIT_MS) {
    const base = this._recSeq;
    return new Promise((resolve) => {
      const waiter = { base, resolve, timer: null };
      this._signWaiters.push(waiter);
      if (!this.setRecording(rec)) {
        this._signWaiters = this._signWaiters.filter((w) => w !== waiter);
        resolve(false);
        return;
      }
      if (!this._signWaiters.includes(waiter)) return;
      waiter.timer = later(() => {
        if (!this._signWaiters.includes(waiter)) return;
        this._signWaiters = this._signWaiters.filter((w) => w !== waiter);
        resolve(false);
        if (this._recording) this.setRecording(null);
      }, timeoutMs);
    });
  }

  _recordingAnswer(ev) {
    const seq = ev.seq;
    if (!Number.isInteger(seq) || seq < 1 || seq > this._recSeq) return;
    const answered = this._signWaiters.filter((w) => w.base < seq);
    this._signWaiters = this._signWaiters.filter((w) => w.base >= seq);
    const signLost = ev.shown !== true && seq === this._recSeq && Boolean(this._recording);
    if (signLost) this._recording = null;
    const verdict = ev.shown === true && Boolean(this._recording);
    for (const w of answered) { cancel(w.timer); w.resolve(verdict); }
    if (signLost && !answered.length) this._tellRecordingLost();
  }

  getRecording() {
    return this._recording ? { ...this._recording } : null;
  }

  // ── the helper process ─────────────────────────────────────────────────────

  _ensureProcess() {
    if (this._dead || this.child || this._unavailable) return;
    let route;
    try {
      route = this._routeFn() || { ok: false, reason: 'unavailable: no route' };
    } catch (err) {
      route = { ok: false, reason: `unavailable: ${err && err.message ? err.message : err}` };
    }
    if (!route.ok) {
      if (!this._saidNoHud) {
        this._saidNoHud = true;
        console.log(`[Overlay] no on-screen HUD here (${route.reason}); running without it.`);
      }
      return;
    }

    let command;
    let args;
    let script;
    let env;
    const extra = { PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' };
    if (route.kind === 'linux-tk') {
      command = route.command;
      args = Array.isArray(route.args) ? route.args.slice() : [];
      script = route.script || args[args.length - 1] || '';
      env = { ...process.env, ...extra };
      for (const name of ['PYTHONHOME', 'PYTHONPATH', 'VIRTUAL_ENV', '__PYVENV_LAUNCHER__']) delete env[name];
    } else {
      const rt = this._rt();
      const launch = rt.resolveLaunch() || {};
      script = (route.kind === 'macos-tk' && route.script) || rt.resolveOverlayScript();
      if (!launch.python || !script) {
        if (!this._saidNoPython) {
          this._saidNoPython = true;
          console.warn('[Overlay] Python runtime not found — running without the overlay.');
        }
        return;
      }
      const { pythonSpawnEnv } = require('./python-runtime');
      command = launch.python;
      args = [script];
      env = { ...pythonSpawnEnv(process.env, launch), ...extra };
    }

    const spawnFn = this._spawnFn || require('child_process').spawn;
    let kid;
    try {
      kid = spawnFn(command, args, { cwd: path.dirname(script), env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      console.warn('[Overlay] spawn fail:', err && err.message ? err.message : err);
      return;
    }
    if (!kid) return;
    this.child = kid;
    this.ready = false;
    this._wireChild(kid);
  }

  _wireChild(kid) {
    const eachLine = (stream, onLine) => {
      if (!stream || typeof stream.on !== 'function') return;
      let rest = '';
      stream.on('data', (chunk) => {
        rest += String(chunk);
        let cut = rest.indexOf('\n');
        while (cut >= 0) {
          const line = rest.slice(0, cut).replace(/\r$/, '');
          rest = rest.slice(cut + 1);
          onLine(line);
          cut = rest.indexOf('\n');
        }
      });
    };
    eachLine(kid.stdout, (line) => this._onLine(kid, line));
    eachLine(kid.stderr, (line) => { if (kid === this.child && line.trim()) console.log('[Overlay/py]', line); });
    if (kid.stdin && typeof kid.stdin.on === 'function') kid.stdin.on('error', () => {});
    if (typeof kid.on === 'function') {
      kid.on('error', (err) => this._onExit(kid, `error: ${err && err.message ? err.message : err}`));
      kid.on('exit', (code, signal) => this._onExit(kid, `exit ${code ?? signal}`));
    }
  }

  _onLine(child, line) {
    if (!child || child !== this.child) return;
    const text = String(line ?? '').trim();
    if (!text) return;
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      console.log('[Overlay] HUD said:', text.slice(0, 300));
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    switch (msg.event) {
      case 'ready':
        this.ready = true;
        this._pushState();
        this._pushMarks();
        if (this._pointer) this._pushPointer();
        if (this._recording) this._pushRecording();
        if (this._marks.draw) this._startDrawClock();
        break;
      case 'pointer':
        this._pointerAnswer(msg.action);
        break;
      case 'recording':
        this._recordingAnswer(msg);
        break;
      case 'layout':
        this.layout = { pill: msg.pill ?? null, stop: msg.stop ?? null, panel: msg.panel ?? null };
        break;
      case 'stop': {
        const id = msg.id || this._state.id || '';
        const via = msg.via || 'hud';
        console.log(`[Overlay] stop from the HUD (${via})`);
        try { this.onStop(id, via); } catch (err) { console.warn('[Overlay] stop handler failed:', err && err.message ? err.message : err); }
        break;
      }
      case 'guide_stop':
        this.clearRing();
        try { this.onGuideStop(msg.via || 'hud'); } catch { /* the walkthrough copes */ }
        break;
      case 'draw_stop':
        this.clearDrawing();
        break;
      case 'unavailable':
        this._unavailable = String(msg.reason || 'unavailable').slice(0, REASON_CHARS);
        console.log(`[Overlay] HUD cannot run here: ${this._unavailable}`);
        break;
      case 'error':
        console.warn('[Overlay] HUD error:', msg.message);
        break;
      default:
        break;
    }
  }

  _onExit(child, reason) {
    if (!child || child !== this.child) return;
    console.log(`[Overlay] HUD process ended (${reason})`);
    this.child = null;
    this.ready = false;
    this.layout = null;
    this._idleTimer = cancel(this._idleTimer);
    this._pointerTimer = cancel(this._pointerTimer);
    this._pointer = null;
    this._ringTimer = cancel(this._ringTimer);
    this._drawTimer = cancel(this._drawTimer);
    let m = marksLib.reduceMarks(this._marks, { event: 'ring_clear' });
    m = marksLib.reduceMarks(m, { event: 'draw_clear' });
    this._marks = m;
    this._updateSign();
    const hadWaiters = this._settleWaiters(false) > 0;
    if (this._recording) {
      this._recording = null;
      if (!hadWaiters) this._tellRecordingLost();
    }
  }

  destroy() {
    if (this._dead) return;
    this._dead = true;
    for (const key of ['_pointerTimer', '_ringTimer', '_drawTimer', '_leaveTimer', '_lingerTimer', '_idleTimer']) {
      this[key] = cancel(this[key]);
    }
    this._pointer = null;
    this._state = { phase: 'idle' };
    this._marks = marksLib.emptyMarks();
    this._recording = null;
    this._settleWaiters(false);
    const kid = this.child;
    if (!kid) return;
    this._write({ cmd: 'shutdown' }, false);
    try { kid.stdin && kid.stdin.end && kid.stdin.end(); } catch { /* closed */ }
    try { kid.kill && kid.kill(); } catch { /* gone */ }
    try { this._rt().killProcessTree(kid.pid, { sync: true }); } catch { /* gone */ }
    this.child = null;
    this.ready = false;
  }
}

module.exports = {
  ComputerOverlay,
  LINGER_MS,
  POINTER_MAX_MS,
  RING_MAX_MS,
  SIGN_WAIT_MS,
  DRAW_GRACE_MS,
  DRAW_READY_WAIT_MS,
};

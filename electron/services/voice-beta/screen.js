'use strict';
// Written from docs/cleanroom/voice-beta.md section 6 (clean-room, 24 Dec 2026).
//
// The engine's screen events become HUD overlay events; the engine's share of the emergency stop;
// closing open approval questions; the pointer-preview switch in the engine payload.
// Mixed into VoiceBetaManager (../voice-beta-manager.js): `this` is the manager.

const { supports } = require('../../platform/supports');

// Emergency stop, engine part: tries and the pause before the 2nd (doubled before the 3rd).
// 3 tries x the request time-out stays inside most stops; the stop's own 8 s cap reports the rest.
const STOP_TRIES = 3;
const STOP_RETRY_MS = 250;
// SEC-41: three tries and their pauses fit in the emergency stop's 8 s (TARGET_WAIT_MS). The engine
// refuses new input before it waits for anything, so asking again after this is safe.
const STOP_REQUEST_MS = 2200;
const vb = require('./shared');

const { clean } = vb;
const DEFAULT_TASK_LABEL = 'Working on your screen';
const END_STATUSES = ['done', 'stopped', 'interrupted'];
const MARK_PHASES = new Set(['target', 'acted', 'check']);

class ScreenPart {
  /** Every HUD event goes through here; a HUD failure is only a warning. */
  _overlayEvent(event) {
    try {
      this.overlay?.event(event);
    } catch (err) {
      console.warn('[VoiceBeta] HUD event not shown:', err?.message || err);
    }
  }

  _liveOwnsScreen() {
    return Boolean(this._screen && this._live && this._screen.id === this._live.id);
  }

  _onScreen(message) {
    const m = message && typeof message === 'object' ? message : {};
    const phase = m.phase;
    if (phase === 'start') return this._screenStart(m);
    if (phase === 'end') {
      const status = END_STATUSES.includes(m.status) ? m.status : 'done';
      return this._endScreen(status, Number(m.steps) || undefined);
    }
    if (phase === 'stop_all') return this._screenStopAll(m);
    if (!this._screen) return undefined;
    if (phase === 'step') {
      return this._overlayEvent({
        event: 'step',
        id: this._screen.id,
        step: Number(m.step) || 0,
        max_steps: this._screen.maxSteps,
        thought: clean(m.label, 120),
        action: '',
      });
    }
    if (MARK_PHASES.has(phase)) return this._screenMark(phase, m);
    return undefined;
  }

  _screenStart(m) {
    // Live mode's own screen task is left to Live.
    if (this._live && this._liveOwnsScreen()) return;
    this._endScreen('stopped');
    this._screenRuns += 1;
    const id = `beta-${this._screenRuns}`;
    const maxSteps = Number.isInteger(m.max_steps) && m.max_steps > 0 ? m.max_steps : undefined;
    this._screen = { id, maxSteps };
    // The task text is the user's words: the HUD shows it, no log carries it.
    const task = clean(m.task, 200) || DEFAULT_TASK_LABEL;
    this._overlayEvent({ event: 'task_queued', id, source: 'voice', engine: true, max_steps: maxSteps, task });
    this._overlayEvent({ event: 'task_started', id, max_steps: maxSteps });
  }

  _screenMark(phase, m) {
    const marks = require('../overlay-marks');
    const mark = marks.cleanScreenMark(phase, m);
    if (!mark) return;
    if (mark.preview === true) {
      const wording = { ...mark };
      delete mark.preview;
      delete mark.verb;
      delete mark.name;
      if (this._pointerPreviewOn()) {
        mark.preview = true;
        mark.status = marks.previewStatus(wording, this._language() === 'bn' ? 'bn' : 'en');
      }
    }
    if (phase === 'check') {
      try { require('../safety').observeScreenCheck(m); } catch { /* log only */ }
    }
    this._overlayEvent({ event: 'screen_mark', id: this._screen.id, ...mark });
    if (mark.phase === 'check' && mark.ok === false) {
      this._sendToWindow('voice-beta:screen', { ...mark, at: Date.now() });
    }
  }

  _screenStopAll(m) {
    this._endScreen('stopped');
    this._overlayEvent({ event: 'draw_clear' });
    if (typeof this.onEmergencyStop !== 'function') return;
    try {
      this.onEmergencyStop(clean(m.reason, 40) || 'voice');
    } catch (err) {
      console.warn('[VoiceBeta] emergency stop hook failed:', err?.message || err);
    }
  }

  _endScreen(status, steps) {
    if (!this._screen) return;
    if (this._live && this._liveOwnsScreen()) return;
    const { id } = this._screen;
    this._screen = null;
    this._overlayEvent({ event: 'task_done', id, status, steps, summary: '' });
    if (this._live) this._showLiveSign();
  }

  /** main.js holds the emergency hotkey while this is true. */
  screenHandsOn() {
    return supports('screen.hands') && this._aim() !== 'off';
  }

  async emergencyStop(reason) {
    this._overlayEvent({ event: 'pointer_clear' });
    if (this._screen) this._overlayEvent({ event: 'stopping', id: this._screen.id });
    if (!this.child || this.state !== 'ready') {
      this._endScreen('stopped');
      return { ok: true, engine: false };
    }
    // A stop must not be lost to one dropped request: up to STOP_TRIES posts, a short pause between
    // them, until the engine confirms its latch (new screen input refused). The engine's stop is
    // idempotent, so asking again is safe. The emergency stop's own time cap still applies.
    const why = clean(reason, 40) || 'app';
    const pause = Number.isFinite(this._stopRetryMs) ? this._stopRetryMs : STOP_RETRY_MS;
    let error = 'engine_unreachable';
    let attempts = 0;
    try {
      for (let i = 0; i < STOP_TRIES; i += 1) {
        if (i > 0) await new Promise((r) => { const t = setTimeout(r, pause * i); t.unref?.(); });
        if (!this.child) { error = 'engine_stopped'; break; }
        attempts += 1;
        try {
          const res = await this._request('POST', '/beta/stop-all', { reason: why }, STOP_REQUEST_MS);
          if (res.status !== 200) { error = `engine answered ${res.status}`; continue; }
          const d = res.data || {};
          if (d.latched !== true) { error = 'latch_not_confirmed'; continue; }
          return {
            ok: true,
            engine: true,
            latched: true,
            hands: d.hands === true,
            live: d.live === true,
            desks: Number(d.desks) || 0,
            approvals: Number(d.approvals) || 0,
            tasks: Array.isArray(d.tasks) ? d.tasks.length : 0,
            ...(attempts > 1 ? { attempts } : {}),
          };
        } catch (err) {
          error = clean(err?.code || 'engine_unreachable', 40);
        }
      }
      // R3-SEC-4: an engine that is hung cannot stop itself, and its screen hands and the commands it
      // started would go on. A stop it did not confirm ends its whole process tree (the manager's stop()).
      // Still ok: false - the engine never said what it had stopped - with `killed` for the record.
      const pid = this.child && this.child.pid;
      if (!Number.isInteger(pid) || pid <= 0) return { ok: false, error, attempts };
      let killed = false;
      try { this.stop(); killed = true; } catch (err) { console.warn('[VoiceBeta] emergency stop: the engine could not be ended:', err?.message || err); }
      return { ok: false, error, attempts, killed };
    } finally {
      this._endScreen('stopped');
    }
  }

  /** Answers every open question "no": the app's own and the engine's banner. */
  declineOpenAsks() {
    let local = 0;
    if (this._localAsks) {
      for (const settle of Array.from(this._localAsks.values())) {
        local += 1;
        try { settle(false); } catch { /* the others still get their answer */ }
      }
    }
    const engine = this._approvals ? this._approvals.size() : 0;
    if (engine > 0) {
      this._approvals.clear();
      this._sendApprovalClosed(null);
    }
    return { ok: true, declined: local + engine };
  }

  _onPointer(message) {
    if (message && message.phase === 'show') {
      const steps = Array.isArray(message.steps) ? message.steps.slice(0, 8) : [];
      this._overlayEvent({ event: 'pointer', steps });
      return;
    }
    this._overlayEvent({ event: 'pointer_clear' });
  }

  /** Read again for every event, so switching it off stops previews at once. */
  _pointerPreviewOn() {
    try { return this._read().pointerPreview === true; } catch { return false; }
  }

  _pointerPreviewPayload(payload, config) {
    if (!payload || typeof payload !== 'object' || !config || config.pointerPreview !== true) return payload;
    const screen = payload.screen;
    if (!screen || typeof screen !== 'object' || !screen.aim || screen.aim === 'off') return payload;
    payload.screen = { ...screen, pointer_preview: true };
    return payload;
  }
}

module.exports = { ScreenPart };

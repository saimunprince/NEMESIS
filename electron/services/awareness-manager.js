'use strict';
// Written from docs/cleanroom/services-a.md (clean-room, 24 Dec 2026).
//
// Proactive Presence's senses. Everything is gathered on this machine, with no model and no
// network: powerMonitor gives idle time, lock, sleep and battery; a watcher per OS reports the
// window in front, who holds the microphone and whether the display is being kept awake; a screen
// picture is taken only when the renderer's brain asks. The diary and the day ledger live in
// awareness-timeline.js; this file feeds and saves them.
//
// Off until switched on. Switching off stops every timer and process and drops a stale diary.
// Private windows and password managers never reach the diary and are never pictured.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const electron = require('electron');
const timeline = require('./awareness-timeline');
const { FOCUS_WATCH_PS1 } = require('./awareness-focus-watch');
const platformInfo = require('../platform');

const S = 1000;
const MIN = 60 * S;

const EVERY = { poll: 5 * S, tick: 10 * S, busy: 4 * S, mac: 8 * S, save: 30 * S, ledgerMark: 2 * MIN };
const IDLE = { away: 180, back: 10, watchTick: 120, watchCap: 3 * 3600 }; // seconds
const LONG_GONE_MS = 5 * MIN; // an absence this long restarts the active stretch
const VIDEO_SHARE = 0.6; // share of idle polls with the display held that means "was watching"
const POLL_STEP_CAP_MS = 15 * S;
const RESTART = { max: 4, stepMs: 5 * S, healthyMs: 10 * MIN, macMaxMisses: 3 };
const LOG_ROTATE_BYTES = 1 << 20;
const PICTURE = { width: 1280, height: 800, quality: 62 };

// Apps that mean "in a call" when they hold the microphone. Recorders such as OBS are left out.
const CALLERS = /comet|vivaldi|opera|brave|firefox|msedge|chrome|facetime|viber|signal|telegram|whatsapp|discord|slack|skype|webex|teams|zoom/i;
const THIS_APP = Object.freeze({ app: 'Jarvis (this app)', title: '', private: false });

let diaryStartWritten = false; // one "Jarvis was opened" line per process

function callerFrom(joined) {
  const ownExe = path.basename(process.execPath || '').toLowerCase();
  const names = String(joined).split('|').map((n) => n.trim()).filter(Boolean);
  const hit = names.find((n) => {
    const low = n.toLowerCase();
    return low !== ownExe && !low.includes('jarvis') && CALLERS.test(n);
  });
  // Drop ".exe" and a packaged-app suffix such as "_8wekyb3d8bbwe".
  return hit ? hit.replace(/\.exe$/i, '').replace(/_[a-z0-9]{10,}$/i, '') : null;
}

// stdout chunks -> one parsed object per complete line; a partial line waits for the next chunk.
function jsonLines(each) {
  let rest = '';
  let fresh = true;
  return (chunk) => {
    rest += String(chunk);
    if (fresh && rest) {
      fresh = false;
      if (rest.charCodeAt(0) === 0xfeff) rest = rest.slice(1);
    }
    const parts = rest.split(/\r?\n/);
    rest = parts.pop();
    for (const piece of parts) {
      if (!piece.trim()) continue;
      let value;
      try {
        value = JSON.parse(piece);
      } catch {
        continue;
      }
      if (value && typeof value === 'object') each(value);
    }
  };
}

function idleNow() {
  try {
    return electron.powerMonitor.getSystemIdleTime();
  } catch {
    return 0;
  }
}

function appIsLocked() {
  try {
    const lock = require('../main/ipc/index').getFaceLockManager();
    return Boolean(lock && lock.isLocked && lock.isLocked());
  } catch {
    return false;
  }
}

class AwarenessManager {
  constructor({ userDataDir, held } = {}) {
    this.dir = path.join(userDataDir || electron.app.getPath('userData'), 'awareness');
    this.diaryPath = path.join(this.dir, 'diary.json');
    this.held = typeof held === 'function' ? held : () => '';
    this.bornAt = Date.now();
    this.running = false;
    this._focus = null;
    this._diary = new timeline.Timeline();
    this._ledger = new timeline.DayLedger();
    this._win = null;
    this._sig = { mic: null, screenHeld: false, pcLocked: false };
    this._presence = { away: false, since: 0, idlePolls: 0, heldPolls: 0, activeFrom: this.bornAt, lastPoll: this.bornAt, sleptAt: 0 };
    this._timers = new Map();
    this._saveTimer = null;
    this._ledgerMarkedAt = 0;
    this._watcher = null;
    this._restarts = 0;
    this._macTimer = null;
    this._power = null;
    this._toldHeld = false;
    this._toldBusy = false;
  }

  setWindow(win) {
    this._win = win || null;
  }

  status() {
    return { ok: true, running: this.running, focusWatcher: this._watcher !== null || this._macTimer !== null };
  }

  configure({ enabled } = {}) {
    if (!enabled) {
      this.stop();
      this._dropStaleDiary();
      return this.status();
    }
    const reason = String(this.held() || '');
    if (!reason) {
      this.start();
      return this.status();
    }
    if (!this._toldHeld) {
      this._toldHeld = true;
      console.log(`[Awareness] Held (${reason}): not started in this run.`);
    }
    return Object.assign(this.status(), { held: reason });
  }

  _dropStaleDiary() {
    const file = this.diaryPath;
    fs.promises.stat(file).then(
      (info) => (Date.now() - info.mtimeMs >= timeline.KEEP_MS ? fs.promises.unlink(file).catch(() => {}) : undefined),
      () => {},
    );
  }

  start() {
    if (this.running) return;
    const t = Date.now();
    let saved = {};
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      saved = JSON.parse(fs.readFileSync(this.diaryPath, 'utf8')) || {};
    } catch {
      saved = {};
    }
    this._diary.load(saved.entries, t);
    this._ledger.load(saved.days, t);
    if (!diaryStartWritten) {
      diaryStartWritten = true;
      this._diary.add({ t: this.bornAt, kind: 'start' });
    }
    this.running = true;
    Object.assign(this._presence, { away: false, idlePolls: 0, heldPolls: 0, activeFrom: t, lastPoll: t });
    this._dirty();

    this._power = [
      ['lock-screen', () => this._systemLocked()],
      ['unlock-screen', () => this._systemUnlocked()],
      ['suspend', () => this._goingToSleep()],
      ['resume', () => this._wokeUp()],
    ];
    for (const [name, fn] of this._power) electron.powerMonitor.on(name, fn);

    this._timers.set('poll', setInterval(() => this._poll(), EVERY.poll));
    this._timers.set('tick', setInterval(() => this._heartbeat(), EVERY.tick));
    this._startSenses();
    console.log('[Awareness] Started.');
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    for (const [name, fn] of this._power || []) electron.powerMonitor.removeListener(name, fn);
    this._power = null;
    for (const handle of this._timers.values()) {
      clearInterval(handle);
      clearTimeout(handle);
    }
    this._timers.clear();
    if (this._macTimer) clearInterval(this._macTimer);
    this._macTimer = null;
    this.killWatcherSync();
    this._focus = null;
    this._sig.mic = null;
    this._sig.screenHeld = false;
    this._writeDiary();
    console.log('[Awareness] Stopped.');
  }

  killWatcherSync() {
    const proc = this._watcher;
    if (!proc) return;
    this._watcher = null;
    proc.intentional = true;
    try {
      proc.kill();
    } catch {
      /* gone */
    }
  }

  currentFocus() {
    return this._focus === null ? null : { ...this._focus };
  }

  micInCall() {
    return this.running ? this._sig.mic : null;
  }

  // ── keeping the diary on disk ─────────────────────────────────────────────

  _dirty() {
    if (!this.running || this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this._writeDiary();
    }, EVERY.save);
  }

  // Written to a temp file and renamed into place, so a crash never leaves half a diary.
  _writeDiary() {
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = null;
    const temp = `${this.diaryPath}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const body = JSON.stringify({ savedAt: Date.now(), entries: this._diary.toJSON(), days: this._ledger.toJSON() });
      fs.writeFileSync(temp, body);
      fs.renameSync(temp, this.diaryPath);
    } catch (problem) {
      console.warn('[Awareness] Diary was not saved:', problem && problem.message);
    }
  }

  _note(entry) {
    this._diary.add(entry);
    this._dirty();
  }

  // ── presence ──────────────────────────────────────────────────────────────

  _mostlyWatching() {
    const p = this._presence;
    return p.idlePolls > 0 && p.heldPolls / p.idlePolls >= VIDEO_SHARE;
  }

  _poll() {
    let idleS;
    try {
      idleS = electron.powerMonitor.getSystemIdleTime();
    } catch {
      return;
    }
    const t = Date.now();
    const p = this._presence;
    const step = Math.max(0, Math.min(POLL_STEP_CAP_MS, t - p.lastPoll)); // sleep or a stuck clock adds nothing big
    p.lastPoll = t;

    const quiet = idleS >= IDLE.away;
    if (quiet) {
      p.idlePolls += 1;
      if (this._sig.screenHeld) p.heldPolls += 1;
    } else if (!p.away) {
      p.idlePolls = 0;
      p.heldPolls = 0;
    }
    // No input, yet something keeps the screen on: a film or a call, not someone gone.
    const watching = this._sig.screenHeld && idleS < IDLE.watchCap;

    if (!p.away && quiet && !watching) {
      p.away = true;
      p.since = this._mostlyWatching() ? t : t - idleS * S;
      this._note({ t: p.since, kind: 'away' });
    } else if (p.away && idleS < IDLE.back && !this._sig.pcLocked) {
      this._returned('back');
    }

    if (!this._sig.pcLocked && !p.away && (!quiet || watching)) {
      const f = this._focus;
      let name = '';
      if (f) name = f.own ? 'Jarvis' : f.app;
      this._ledger.note(t, name, step);
      if (t - this._ledgerMarkedAt >= EVERY.ledgerMark) {
        this._ledgerMarkedAt = t;
        this._dirty();
      }
    }
    if (this._diary.prune(t)) this._dirty();
  }

  _returned(type) {
    const t = Date.now();
    const p = this._presence;
    const goneMs = t - p.since;
    const awayMinutes = Math.round(goneMs / MIN);
    const watched = this._mostlyWatching();
    Object.assign(p, { away: false, idlePolls: 0, heldPolls: 0 });
    this._note({ t, kind: 'back', mins: awayMinutes });
    if (goneMs >= LONG_GONE_MS) p.activeFrom = t;
    this._send({ type, awayMinutes, watched });
  }

  _stretch(t) {
    return Math.max(0, Math.round((t - this._presence.activeFrom) / MIN));
  }

  _watchingFor(idleS) {
    return this._sig.screenHeld && idleS >= IDLE.watchTick && idleS < IDLE.watchCap;
  }

  // The renderer's timers slow down while it is hidden; IPC does not, so the beat comes from here.
  _heartbeat() {
    const idleS = idleNow();
    this._send({
      type: 'tick',
      stretchMinutes: this._stretch(Date.now()),
      micInCallBy: this._sig.mic,
      screenAwake: this._sig.screenHeld,
      watching: this._watchingFor(idleS),
      locked: this._sig.pcLocked,
      away: this._presence.away,
      idleSeconds: idleS,
    });
  }

  _systemLocked() {
    this._sig.pcLocked = true;
    this._note({ t: Date.now(), kind: 'lock' });
  }

  _systemUnlocked() {
    this._sig.pcLocked = false;
    this._note({ t: Date.now(), kind: 'unlock' });
    if (this._presence.away) this._returned('unlock');
    else this._send({ type: 'unlock', awayMinutes: 0 });
  }

  _goingToSleep() {
    const t = Date.now();
    this._presence.sleptAt = t;
    this._diary.add({ t, kind: 'sleep' });
    this._writeDiary();
  }

  _wokeUp() {
    const t = Date.now();
    const p = this._presence;
    const slept = p.sleptAt ? t - p.sleptAt : 0;
    const mins = Math.round(slept / MIN);
    this._note({ t, kind: 'wake', mins });
    if (slept >= LONG_GONE_MS) p.activeFrom = t;
    Object.assign(p, { away: false, idlePolls: 0, heldPolls: 0, lastPoll: t });
    this._send({ type: 'wake', awayMinutes: mins });
  }

  _send(payload) {
    try {
      const w = this._win;
      const wc = w && !w.isDestroyed() ? w.webContents : null;
      if (wc && !wc.isDestroyed()) wc.send('awareness:event', { ...payload, at: Date.now() });
    } catch {
      /* the window is closing */
    }
  }

  // ── senses ────────────────────────────────────────────────────────────────

  _startSenses() {
    const os = platformInfo.current().os;
    this._startBusyReads(os);
    if (os === 'windows') this._launchWindowsWatcher();
    if (os === 'linux') this._launchLinuxWatcher();
    if (os === 'macos') this._askMacEvery();
  }

  _startBusyReads(os) {
    let busy = null;
    try {
      busy = require('../platform/busy-signals').createBusySignals();
    } catch {
      busy = null;
    }
    if (!busy || !busy.supported) {
      // Windows reads these inside its own watcher, so there is nothing to say there.
      if (os !== 'windows' && !this._toldBusy) {
        this._toldBusy = true;
        console.log('[Awareness] call signals', busy ? busy.reason : 'unavailable');
      }
      return;
    }
    let inFlight = false;
    const readOnce = async () => {
      if (inFlight || !this.running) return;
      inFlight = true;
      try {
        const got = await busy.read();
        if (this.running) {
          this._sig.mic = callerFrom(Array.isArray(got.mic) ? got.mic.join('|') : '');
          this._sig.screenHeld = got.display === true;
        }
      } catch {
        /* next round */
      }
      inFlight = false;
    };
    readOnce();
    this._timers.set('busy', setInterval(readOnce, EVERY.busy));
  }

  _launchWindowsWatcher() {
    const script = path.join(this.dir, 'focus-watch.ps1');
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(script, FOCUS_WATCH_PS1, 'utf8');
    } catch (problem) {
      console.warn('[Awareness] could not write the focus watcher:', problem && problem.message);
      return;
    }
    const argv = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script];
    argv.push('-ParentPid', String(process.pid), '-IntervalMs', '2000');
    this._supervise({
      launch: () => spawn('powershell.exe', argv, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }),
      again: () => this._launchWindowsWatcher(),
      giveUpLine: '[Awareness] Focus watcher keeps stopping — carrying on without the window name.',
    });
  }

  _launchLinuxWatcher() {
    let helper;
    let script = '';
    try {
      helper = require('./linux-desktop');
      script = helper.helperScript('linux_windows.py');
    } catch {
      return;
    }
    if (!script || !fs.existsSync(script) || !fs.existsSync(helper.SYSTEM_PYTHON)) return;
    const env = Object.assign({}, process.env);
    ['PYTHONHOME', 'PYTHONPATH', 'VIRTUAL_ENV', '__PYVENV_LAUNCHER__'].forEach((k) => delete env[k]);
    this._supervise({
      // It ends by itself when its stdin closes.
      launch: () => spawn(helper.SYSTEM_PYTHON, ['-I', script, '--watch', '2'], { env, stdio: ['pipe', 'pipe', 'ignore'] }),
      again: () => this._launchLinuxWatcher(),
      giveUpLine: '[Awareness] focus watcher keeps stopping; running without window names.',
      saysErrors: true,
    });
  }

  _supervise({ launch, again, giveUpLine, saysErrors = false }) {
    let proc;
    try {
      proc = launch();
    } catch (problem) {
      console.warn('[Awareness] the focus watcher did not start:', problem && problem.message);
      return;
    }
    this._watcher = proc;
    const began = Date.now();
    const feed = jsonLines((m) => {
      if (this._watcher !== proc) return;
      if (saysErrors && m.ok === false) console.warn('[Awareness] focus watcher:', m.error);
      else this._onWatcher(m);
    });
    if (proc.stdout) {
      if (proc.stdout.setEncoding) proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', feed);
    }
    proc.on('error', () => {});
    proc.on('exit', () => {
      if (this._watcher !== proc) return;
      this._watcher = null;
      this._sig.screenHeld = false;
      this._sig.mic = null;
      if (proc.intentional || !this.running) return;
      if (Date.now() - began > RESTART.healthyMs) this._restarts = 0;
      if (this._restarts >= RESTART.max) {
        console.warn(giveUpLine);
        this._focus = null;
        return;
      }
      this._restarts += 1;
      this._timers.set('restart', setTimeout(() => {
        if (this.running && this._watcher === null) again();
      }, RESTART.stepMs * this._restarts));
    });
  }

  _askMacEvery() {
    let misses = 0;
    const ask = async () => {
      if (!this.running) return;
      try {
        const front = await require('../platform/adapters/macos/windows').macGetActiveWindow();
        misses = 0;
        if (front) this._onWatcher({ app: front.processName, title: front.title, pid: front.pid });
      } catch {
        misses += 1;
        // Every call fails without the Accessibility permission: stop asking.
        if (misses >= RESTART.macMaxMisses && this._macTimer) {
          clearInterval(this._macTimer);
          this._macTimer = null;
        }
      }
    };
    this._macTimer = setInterval(ask, EVERY.mac);
    ask();
  }

  _onWatcher(m) {
    if (!this.running) return;
    if (typeof m.mic === 'string') this._sig.mic = callerFrom(m.mic);
    if (typeof m.display === 'boolean') this._sig.screenHeld = m.display;
    let own;
    try {
      own = Boolean(electron.BrowserWindow.getFocusedWindow());
    } catch {
      own = false;
    }
    const seen = own ? { ...THIS_APP } : timeline.sanitizeFocus(m.app, m.title);
    const before = this._focus;
    const appChanged = before === null || before.app !== seen.app;
    const changed = appChanged || before.title !== seen.title;
    this._focus = Object.assign(seen, { own, since: appChanged ? Date.now() : before.since });
    if (this._diary.noteFocus({ app: seen.app, title: seen.title, private: seen.private })) this._dirty();
    // Never a title in this event: the brain reads titles from the snapshot.
    if (changed) this._send({ type: 'focus', own, appChanged });
  }

  // ── what the brain can ask ────────────────────────────────────────────────

  snapshot() {
    const t = Date.now();
    const idleS = idleNow();
    let battery = false;
    try {
      battery = Boolean(electron.powerMonitor.isOnBatteryPower());
    } catch {
      battery = false;
    }
    const live = this.running;
    return {
      ok: true,
      now: t,
      running: live,
      active: this.currentFocus(),
      focusWatcher: this.status().focusWatcher,
      locked: this._sig.pcLocked,
      away: this._presence.away,
      idleSeconds: idleS,
      watching: this._watchingFor(idleS),
      onBattery: battery,
      micInCallBy: this._sig.mic,
      appOpenMinutes: Math.max(0, Math.round((t - this.bornAt) / MIN)),
      activeStretchMinutes: this._stretch(t),
      recentDays: live ? this._ledger.lines(t) : [],
      todayApps: live ? this._ledger.topApps(t) : [],
      today: live ? this._ledger.today(t) : null,
      digest: live ? this._diary.digest(t) : [],
    };
  }

  /** Why a picture may not be taken now, or null. Asked before the picture and again after it. */
  _lookRefusal() {
    const f = this._focus;
    if (!this.running) return 'awareness_off';
    if (f && f.private) return 'private_window'; // a title kept from the model is not pictured either
    if (f && f.own) return 'jarvis_window'; // it would only comment on its own logs
    if (this._sig.pcLocked) return 'locked';
    if (appIsLocked()) return 'app_locked';
    return null;
  }

  async captureScreen() {
    const refusal = this._lookRefusal();
    if (refusal) return { ok: false, error: refusal };
    try {
      const gate = require('../platform/permissions').permissionGate('screen', 'An Awareness screen picture');
      if (gate) return { ok: false, error: 'permission_denied', message: gate.errorMessage };
      const sign = require('./look-sign').getLookSign();
      if (platformInfo.current().os === 'linux') return await this._portalPicture(sign);
      return await this._capturerPicture(sign);
    } catch (problem) {
      return { ok: false, error: problem && problem.message };
    }
  }

  // Checked again after the picture (the look sign may have held it back a moment): switched off, a private
  // window or this app in front, the PC locked or Face Lock closed meanwhile means no picture.
  _stillAllowed() {
    const refusal = this._lookRefusal();
    return refusal ? { ok: false, error: refusal } : null;
  }

  // Linux: the desktop portal takes it quietly (desktopCapturer would ask each time on Wayland).
  async _portalPicture(sign) {
    await sign.beforeCapture(); // a sign still on screen comes down first
    const bytes = await require('./linux-desktop').screenshotPng();
    let img = electron.nativeImage.createFromBuffer(bytes);
    if (!img || img.isEmpty()) return { ok: false, error: 'no_screen_source' };
    const { width, height } = img.getSize();
    const factor = Math.min(1, PICTURE.width / width, PICTURE.height / height);
    if (factor < 1) img = img.resize({ width: Math.round(width * factor), height: Math.round(height * factor), quality: 'good' });
    const late = this._stillAllowed();
    if (late) return late;
    const jpeg = img.toJPEG(PICTURE.quality);
    try {
      sign.flash(electron.screen.getAllDisplays().map((d) => d.id));
    } catch {
      /* the sign is a courtesy */
    }
    return { ok: true, dataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}`, bytes: jpeg.length };
  }

  // Elsewhere: the screen under the pointer, never a guess among several.
  async _capturerPicture(sign) {
    const scr = electron.screen;
    const display = scr.getDisplayNearestPoint(scr.getCursorScreenPoint());
    await sign.beforeCapture();
    const found = await electron.desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: PICTURE.width, height: PICTURE.height } });
    const all = Array.isArray(found) ? found : [];
    const pick = all.find((src) => String(src.display_id) === String(display.id)) || (all.length === 1 ? all[0] : null);
    const thumb = pick ? pick.thumbnail : null;
    if (!thumb || thumb.isEmpty()) return { ok: false, error: 'no_screen_source' };
    const late = this._stillAllowed();
    if (late) return late;
    const jpeg = thumb.toJPEG(PICTURE.quality);
    sign.flash([display.id]); // after the picture, so the sign is never in it
    return { ok: true, dataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}`, bytes: jpeg.length, screen: display.id };
  }

  writeLog({ type, message, details } = {}) {
    const file = path.join(this.dir, 'awareness.log');
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      let size = 0;
      try {
        size = fs.statSync(file).size;
      } catch {
        size = 0;
      }
      if (size > LOG_ROTATE_BYTES) fs.renameSync(file, `${file}.old`);
      const head = `${new Date().toISOString()} [${type || 'info'}] ${String(message ?? '').slice(0, 300)}`;
      let extra = '';
      if (details !== undefined && details !== null) {
        const asText = typeof details === 'string' ? details : JSON.stringify(details);
        extra = ` | ${String(asText).split(/\s+/).join(' ').slice(0, 600)}`;
      }
      fs.appendFileSync(file, `${head}${extra}\n`);
      return { ok: true };
    } catch (problem) {
      return { ok: false, error: problem && problem.message };
    }
  }
}

module.exports = { AwarenessManager };

'use strict';
// Written from docs/cleanroom/services-a.md (clean-room, 24 Dec 2026).
//
// The main-process side of Gesture Control. Turning it on in the panel opens a small HUD window
// (the app page with ?mode=gesture): transparent, click-through, above everything. That window
// owns the camera, the hand tracker and the gesture logic, and draws a ring at the pointer. It
// only sends commands; this side moves the real pointer and presses keys through the motor.
// Turning it off destroys the window, which also switches the camera off.
//
// Guard rails: it never starts on its own; quitting, Face Lock, a system lock or sleep stop it at
// once; Ctrl+Alt+G (Cmd+Option+G) stops it from anywhere; only the HUD's own messages count, and
// every number and name in them is checked; a held mouse button is always released.

const fs = require('fs');
const path = require('path');
const { writeAtomic } = require('./atomic-write');
const electron = require('electron');
const { GestureMotor } = require('./gesture-motor');
const { current } = require('../platform');

const STOP_HOTKEY = 'CommandOrControl+Alt+G';

const HUD_EDGE = 320;
const TOO_SLOW_MS = 30 * 1000;
const TELEMETRY_EVERY_MS = 80;
const COMMANDS_PER_MESSAGE = 40;
const POINTS_IN_HAND = 42;

const PREF_DEFAULTS = Object.freeze({ reach: 'medium', naturalScroll: true });
const REACH_CHOICES = ['small', 'medium', 'large'];
const HUD_MODES = new Set(['volume', 'wheel', 'scroll', 'right', 'press', 'hover', 'arming', 'none']);
// Every key the motor may press; 'jarvis' is handled here instead.
const MOTOR_KEYS = new Set(['back', 'desktop', 'forward', 'playpause', 'screenshot', 'taskview', 'vol_down', 'vol_up']);
const NODE_PLATFORM = { windows: 'win32', macos: 'darwin', linux: 'linux' };

const TEXT = {
  locked: 'Unlock Jarvis first.',
  noMouse: 'Mouse control is not available on this PC.',
  tooSlow: 'Gesture control took too long to start. Check the camera and try again.',
  noHud: 'Gesture control could not start.',
  hudGone: 'Gesture control stopped unexpectedly. Start it again.',
  hudFailed: 'Gesture control stopped.',
};

// A finite number or NaN; and the same squeezed into 0..1 (NaN passes through).
const num = (v) => (Number.isFinite(v) && typeof v === 'number' ? v : NaN);
const unit = (v) => {
  const n = num(v);
  return Number.isNaN(n) ? n : Math.max(0, Math.min(1, n));
};
const orZero = (n) => (Number.isNaN(n) ? 0 : n);
const between = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

function sanitizePrefs(raw, base) {
  const next = Object.assign({}, base);
  if (raw === null || typeof raw !== 'object') return next;
  if (REACH_CHOICES.includes(raw.reach)) next.reach = raw.reach;
  if (raw.naturalScroll === true || raw.naturalScroll === false) next.naturalScroll = raw.naturalScroll;
  return next;
}

// What the HUD may tell the panel about the hand, reduced to a fixed, checked shape.
function sanitizeTelemetry(d) {
  if (d === null || typeof d !== 'object') return null;
  const box = d.box;
  const sides = ['x', 'y', 'w', 'h'];
  const boxOk = box !== null && typeof box === 'object' && sides.every((k) => !Number.isNaN(num(box[k])));
  const pts = d.points;
  const ptsOk = Array.isArray(pts) && pts.length === POINTS_IN_HAND && pts.every((p) => !Number.isNaN(num(p)));
  const fps = num(d.fps);
  return {
    mode: HUD_MODES.has(d.mode) ? d.mode : 'none',
    points: ptsOk ? [...pts] : null,
    box: boxOk ? Object.fromEntries(sides.map((k) => [k, box[k]])) : null,
    pinch: orZero(unit(d.pinch)),
    fps: Number.isNaN(fps) ? 0 : between(Math.round(fps), 0, 120),
    inferMs: between(orZero(num(d.inferMs)), 0, 10000),
    action: typeof d.action === 'string' ? d.action.slice(0, 40) : '',
    actionAt: orZero(num(d.actionAt)),
  };
}

class GestureControl {
  constructor({ userDataDir, loadPage, isLocked, onSummon, permissionGate } = {}) {
    this._prefsPath = path.join(userDataDir, 'gesture-control.json');
    this._load = loadPage;
    this._locked = isLocked || (() => false);
    this._summon = onSummon || (() => {});
    this._gate = permissionGate || ((id, what) => require('../platform/permissions').permissionGate(id, what));
    this._os = current().os;
    this._main = null;
    this._phase = 'off';
    this._error = '';
    this._delegate = '';
    this._prefs = this._readPrefs();
    this._robot = null;
    this._hotkey = false;
    this._hooked = false;
    this._ipc = false;
    this._telemetryAt = -Infinity;
    // Seen by tests and main.js.
    this.motor = null;
    this.hud = null;
    this.startTimer = null;
  }

  _readPrefs() {
    let saved = null;
    try {
      saved = JSON.parse(fs.readFileSync(this._prefsPath, 'utf8'));
    } catch {
      saved = null;
    }
    return sanitizePrefs(saved, PREF_DEFAULTS);
  }

  _writePrefs() {
    try {
      fs.mkdirSync(path.dirname(this._prefsPath), { recursive: true });
      require('./set-aside').setAsideUnlessJson(this._prefsPath, { label: 'Gesture' });
      writeAtomic(this._prefsPath, JSON.stringify(this._prefs, null, 2));
    } catch (problem) {
      console.warn('[Gesture] settings were not saved:', problem && problem.message);
    }
  }

  setWindow(win) {
    this._main = win || null;
  }

  getState() {
    return { phase: this._phase, error: this._error, delegate: this._delegate, prefs: { ...this._prefs } };
  }

  _tellMain(channel, payload) {
    try {
      const w = this._main;
      if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
    } catch {
      /* closing */
    }
  }

  _broadcast() {
    this._tellMain('gesture:state', this.getState());
  }

  _tellHud(message) {
    try {
      const h = this.hud;
      if (h && !h.isDestroyed()) h.webContents.send('gesture:to-hud', message);
    } catch {
      /* closing */
    }
  }

  _refused(why) {
    this._error = why;
    this._broadcast();
    return this.getState();
  }

  start() {
    if (this._phase !== 'off') return this.getState();
    if (this._locked()) return this._refused(TEXT.locked);
    // On macOS pointer and keys do nothing without Accessibility: say so before any camera.
    const denial = this._gate('accessibility', 'Gesture control');
    if (denial) return this._refused(denial.errorMessage);
    try {
      if (!this._robot) this._robot = require('./wayland-robot').loadRobot();
    } catch (problem) {
      console.error('[Gesture] the mouse library did not load:', problem && problem.message);
      return this._refused(TEXT.noMouse);
    }

    const scr = electron.screen;
    Object.assign(this, { _error: '', _delegate: '', _phase: 'starting' });
    this.motor = new GestureMotor({
      robot: this._robot,
      platform: NODE_PLATFORM[this._os],
      toPhysical: this._os === 'windows' ? (p) => scr.dipToScreenPoint(p) : undefined,
      getCursor: () => scr.getCursorScreenPoint(),
      onMove: (p) => this._follow(p),
      onYield: () => this._tellHud({ t: 'yield' }),
    });
    this._refreshRobotScreens();
    const where = this._pickDisplay();
    this._makeHud(where.dip);
    if (this._phase === 'off') return this.getState(); // the window could not be made
    this._grabHotkey();
    this._hookOnce();
    this.startTimer = setTimeout(() => {
      this.startTimer = null;
      if (this._phase === 'starting') this.stop(TEXT.tooSlow);
    }, TOO_SLOW_MS);
    this._broadcast();
    return this.getState();
  }

  stop(error = '') {
    if (this.startTimer) clearTimeout(this.startTimer);
    this.startTimer = null;
    const motor = this.motor;
    this.motor = null;
    if (motor) motor.dispose(); // no button stays down
    const hud = this.hud;
    this.hud = null;
    try {
      if (hud && !hud.isDestroyed()) hud.destroy();
    } catch {
      /* gone */
    }
    this._dropHotkey();
    const worthTelling = this._phase !== 'off' || this._error !== error;
    Object.assign(this, { _phase: 'off', _delegate: '', _error: error });
    if (worthTelling) this._broadcast();
    this._tellMain('gesture:telemetry', null);
    return this.getState();
  }

  handleLock() {
    if (this._phase !== 'off') this.stop();
  }

  shutdown() {
    this.stop();
  }

  _refreshRobotScreens() {
    const r = this._robot;
    if (!r || typeof r.updateScreenMetrics !== 'function') return;
    try {
      r.updateScreenMetrics();
    } catch {
      /* keep the old layout */
    }
  }

  // The screen under the pointer becomes the hand's whole reach.
  _pickDisplay() {
    const scr = electron.screen;
    const ptr = scr.getCursorScreenPoint();
    const area = scr.getDisplayNearestPoint(ptr).bounds;
    if (this.motor) this.motor.setDisplay(area);
    const spanX = Math.max(1, area.width - 1);
    const spanY = Math.max(1, area.height - 1);
    const cursor = { x: (ptr.x - area.x) / spanX, y: (ptr.y - area.y) / spanY };
    return { dip: ptr, cursor, aspect: area.width / area.height };
  }

  _makeHud(centre) {
    const half = HUD_EDGE / 2;
    let w;
    try {
      w = new electron.BrowserWindow({
        title: 'Jarvis Gesture',
        x: Math.round(centre.x - half),
        y: Math.round(centre.y - half),
        width: HUD_EDGE,
        height: HUD_EDGE,
        transparent: true,
        backgroundColor: '#00000000',
        frame: false,
        hasShadow: false,
        alwaysOnTop: true,
        focusable: false,
        skipTaskbar: true,
        resizable: false,
        fullscreenable: false,
        maximizable: false,
        minimizable: false,
        show: false,
        webPreferences: require('./app-window-prefs').appWebPreferences({
          spellcheck: false,
          backgroundThrottling: false,
          preload: path.join(__dirname, '..', 'preload.js'),
        }),
      });
    } catch (problem) {
      console.error('[Gesture] the HUD window failed:', problem && problem.message);
      this.stop(TEXT.noHud);
      return;
    }
    this.hud = w;
    w.setIgnoreMouseEvents(true);
    w.setAlwaysOnTop(true, 'screen-saver');
    const contents = w.webContents;
    contents.on('will-navigate', (ev) => ev.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    // A hidden window gets no animation frames: show it, without focus, once loaded.
    contents.once('did-finish-load', () => {
      try {
        w.showInactive();
      } catch {
        /* closing */
      }
    });
    contents.on('render-process-gone', (_ev, info) => {
      if (this.hud !== w) return;
      console.error('[Gesture] the HUD page died:', info && info.reason);
      this.stop(TEXT.hudGone);
    });
    w.on('closed', () => {
      if (this.hud === w) this.stop();
    });
    this._load(w, '?mode=gesture', 'gesture hud');
  }

  _follow(p) {
    const half = HUD_EDGE / 2;
    try {
      const h = this.hud;
      if (h && !h.isDestroyed()) h.setPosition(Math.round(p.x - half), Math.round(p.y - half));
    } catch {
      /* closing */
    }
  }

  _sendCursor(where) {
    this._tellHud({ t: 'cursor', x: where.cursor.x, y: where.cursor.y, aspect: where.aspect });
  }

  _grabHotkey() {
    if (this._hotkey) return;
    try {
      this._hotkey = electron.globalShortcut.register(STOP_HOTKEY, () => this.stop()) === true;
      if (!this._hotkey) console.warn('[Gesture] Ctrl+Alt+G is taken by another app — turn it off from the panel.');
    } catch (problem) {
      console.warn('[Gesture] the stop shortcut failed:', problem && problem.message);
    }
  }

  _dropHotkey() {
    if (!this._hotkey) return;
    this._hotkey = false;
    try {
      electron.globalShortcut.unregister(STOP_HOTKEY);
    } catch {
      /* fine */
    }
  }

  _hookOnce() {
    if (this._hooked) return;
    this._hooked = true;
    const offIfOn = () => this.handleLock();
    electron.powerMonitor.on('lock-screen', offIfOn);
    electron.powerMonitor.on('suspend', offIfOn);
    // Screens changed: the old goal belongs to the old layout. Let go, measure again and follow
    // the pointer to whichever screen it is on now.
    const relayout = () => {
      if (this._phase === 'off' || !this.motor) return;
      this.motor.engage(false);
      this._refreshRobotScreens();
      const where = this._pickDisplay();
      this._follow(where.dip);
      this._tellHud({ t: 'yield' });
      this._sendCursor(where);
    };
    ['display-added', 'display-removed', 'display-metrics-changed'].forEach((ev) => electron.screen.on(ev, relayout));
  }

  _isHud(event) {
    return this.hud !== null && Boolean(event) && event.sender === this.hud.webContents;
  }

  registerIpc() {
    if (this._ipc) return;
    this._ipc = true;
    const ipc = electron.ipcMain;
    ipc.handle('gesture:get-state', () => this.getState());
    ipc.handle('gesture:start', () => this.start());
    ipc.handle('gesture:stop', () => this.stop());
    ipc.handle('gesture:set-prefs', (_ev, patch) => {
      this._prefs = sanitizePrefs(patch, this._prefs);
      this._writePrefs();
      this._tellHud({ t: 'prefs', prefs: { ...this._prefs } });
      this._broadcast();
      return this.getState();
    });
    ipc.handle('gesture:hud-init', (event) => {
      if (!this._isHud(event)) return null;
      const where = this._pickDisplay();
      return { prefs: { ...this._prefs }, aspect: where.aspect, cursor: where.cursor };
    });
    electron.ipcMain.on('gesture:hud', (event, message) => {
      if (this._isHud(event)) this._fromHud(message);
    });
  }

  _fromHud(message) {
    if (message === null || typeof message !== 'object') return;
    if (this.motor) this.motor.touch();
    const kind = message.t;
    if (kind === 'ready') {
      if (this._phase !== 'starting') return;
      clearTimeout(this.startTimer);
      this.startTimer = null;
      this._phase = 'running';
      this._delegate = message.delegate === 'GPU' ? 'GPU' : 'CPU';
      this._broadcast();
    } else if (kind === 'error') {
      const said = typeof message.message === 'string' ? message.message.slice(0, 300) : '';
      this.stop(said || TEXT.hudFailed);
    } else if (kind === 'cmds') {
      if (!Array.isArray(message.list)) return;
      message.list.slice(0, COMMANDS_PER_MESSAGE).forEach((c) => this._run(c));
    } else if (kind === 'telemetry') {
      const t = Date.now();
      if (t - this._telemetryAt < TELEMETRY_EVERY_MS) return;
      this._telemetryAt = t;
      this._tellMain('gesture:telemetry', sanitizeTelemetry(message.data));
    }
  }

  _run(c) {
    const m = this.motor;
    if (!m || c === null || typeof c !== 'object') return;
    const button = c.button === 'left' || c.button === 'right' ? c.button : null;
    if (c.t === 'arm') {
      const where = this._pickDisplay();
      this._follow(where.dip);
      this._sendCursor(where);
    } else if (c.t === 'engage') {
      m.engage(c.on === true);
    } else if (c.t === 'target') {
      m.target(unit(c.x), unit(c.y));
    } else if (c.t === 'down') {
      if (button) m.down(button, unit(c.x), unit(c.y));
    } else if (c.t === 'up') {
      if (button) m.up(button);
    } else if (c.t === 'scroll') {
      m.scroll(num(c.dx), num(c.dy));
    } else if (c.t === 'action') {
      if (c.id === 'jarvis') {
        if (this._locked()) return;
        try {
          this._summon();
        } catch {
          /* main window gone */
        }
      } else if (MOTOR_KEYS.has(c.id)) {
        m.action(c.id);
      }
    }
  }
}

module.exports = { STOP_HOTKEY, GestureControl, sanitizeTelemetry, sanitizePrefs };

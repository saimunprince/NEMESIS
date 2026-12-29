'use strict';
// Written from docs/cleanroom/services-b.md (clean-room, 24 Dec 2026).
//
// Jarvis outside its main window: the small floating window that shows while the main window is
// minimised (or during a quiet start), and the living wallpaper behind the desktop icons (Windows
// through the native helper, GNOME through the shell extension). Voice never runs here: the main
// page sends its state and audio levels, this class relays them to the side windows and relays
// the floating window's commands back. Nothing failing here may break the app.

const fs = require('fs');
const path = require('path');
const { writeAtomic } = require('./atomic-write');
const { app, BrowserWindow, ipcMain, powerMonitor, screen } = require('electron');
const { PresenceNative } = require('./desktop-presence-native');
const placement = require('./presence-placement');
const floating = require('../platform/floating-windows');
const gnomeWallpaper = require('../platform/gnome-wallpaper');
const { current } = require('../platform');

const PREFS_FILE = 'desktop-presence.json';
const STAGE_BY_SIZE = { s: 150, m: 210, l: 280 };
// Card stack under the stage, then the reply area (src/lib/presence/layout.ts keeps the same sum).
const CARD_EXTRA = 4 + 34 + 52 + 8;
const BOX_EXTRA = CARD_EXTRA + 6 + 336;

const MS = {
  hideAfter: 220,
  destroyPad: 80,
  linger: 4000,
  micHide: 6000,
  leaveCheck: 650,
  ghostEvery: 600,
  cornerEvery: 500,
  mouseEvery: 33,
  wallpaperDelay: 3000,
  retryStep: 2500,
  fadeIn: 900,
  fadeOut: 600,
  detachEvery: 3000,
  fadeTick: 30,
};
const WALLPAPER_RETRIES = 3;

const DEFAULT_PREFS = Object.freeze({
  enabled: false,
  size: 'm',
  wallpaper: false,
  show: 'always',
  hideInCalls: true,
  stayOpen: false,
  placement: placement.DEFAULT_PLACEMENT,
  hideFromCapture: false,
  showReplies: false,
  keepReplies: false,
});
const PLAIN_SWITCHES = ['enabled', 'wallpaper', 'stayOpen', 'showReplies', 'keepReplies'];
const COMMAND_TYPES = new Set(['toggle', 'mute', 'lane', 'stop-work', 'settings', 'ptt', 'listen']);
const AGENT_BUSY = new Set(['starting', 'running', 'stopping']);
const OFFERED_CAPTURE = new Set(['left-out', 'sharing-none']);

// ---- pure helpers ----------------------------------------------------------------------------

/** The floating window's see-through box for a character size. */
function overlayBox(size) {
  const stage = STAGE_BY_SIZE[size] || STAGE_BY_SIZE.m;
  return { width: Math.max(412, stage + 96), height: stage + BOX_EXTRA, stage };
}

const usableRects = (rects) => (Array.isArray(rects) ? rects : [])
  .filter((r) => r && Number(r.width) > 0 && Number(r.height) > 0);

function hull(rects) {
  let left = Infinity; let top = Infinity; let right = -Infinity; let bottom = -Infinity;
  for (const r of rects) {
    left = Math.min(left, r.x);
    top = Math.min(top, r.y);
    right = Math.max(right, r.x + r.width);
    bottom = Math.max(bottom, r.y + r.height);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Screens as fractions of the box around all of them (the one wallpaper window). */
function wallpaperLayout(rects) {
  const list = usableRects(rects);
  if (list.length === 0) return { width: 0, height: 0, displays: [] };
  const box = hull(list);
  const displays = list.map((r) => ({
    x: Math.max(0, (r.x - box.x) / box.width),
    y: Math.max(0, (r.y - box.y) / box.height),
    width: r.width / box.width,
    height: r.height / box.height,
    primary: r.primary === true,
  }));
  return { width: box.width, height: box.height, displays };
}

/** A point as fractions of the box around `rects`. */
function fractionIn(rects, point) {
  const list = usableRects(rects);
  if (list.length === 0) return { x: 0, y: 0 };
  const box = hull(list);
  return { x: (point.x - box.x) / box.width, y: (point.y - box.y) / box.height };
}

const unit = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
};

function withoutReply(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return snapshot;
  const { reply, heard, ...rest } = snapshot;
  return rest;
}

const replyIdOf = (snapshot) => {
  const id = snapshot && snapshot.reply && snapshot.reply.id;
  return typeof id === 'string' ? id : null;
};

/** A folder as a mic-ignore prefix rule: lower case, separators as '#', one '#' at the end. */
function micPrefix(dir) {
  const flat = String(dir || '').toLowerCase().replace(/[\\/]+/g, '#').replace(/#+$/, '');
  return flat ? `${flat}#` : '';
}

function ownMicRules() {
  const folders = [];
  const grab = (fn) => { try { folders.push(fn()); } catch { /* not available */ } };
  grab(() => path.dirname(process.execPath));
  grab(() => process.resourcesPath);
  grab(() => app.getAppPath());
  grab(() => app.getPath('userData'));
  const rules = folders.map(micPrefix).filter(Boolean);
  let packaged = false;
  try { packaged = Boolean(app.isPackaged); } catch { /* treat as dev */ }
  if (!packaged) rules.push('*#python.exe', '*#pythonw.exe');
  return rules;
}

const alive = (win) => {
  if (!win) return false;
  try { return !(typeof win.isDestroyed === 'function' && win.isDestroyed()); } catch { return false; }
};

function send(win, channel, payload) {
  if (!alive(win)) return;
  try { win.webContents.send(channel, payload); } catch { /* window going away */ }
}

const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2);

function safely(fn, fallback) {
  try { return fn(); } catch { return fallback; }
}

function later(fn, ms) {
  const t = setTimeout(fn, ms);
  if (t && typeof t.unref === 'function') t.unref();
  return t;
}

/** Side windows never open other windows and never navigate away from the app page. */
function lockDown(win) {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (ev) => ev.preventDefault());
}

// Shared by the floating window and the wallpaper: no frame, fixed size, hidden until ready.
const SIDE_WINDOW = Object.freeze({
  show: false,
  frame: false,
  hasShadow: false,
  skipTaskbar: true,
  fullscreenable: false,
  maximizable: false,
  minimizable: false,
  resizable: false,
});

// ---- the service ---------------------------------------------------------------------------

class DesktopPresence {
  constructor({ userDataDir, loadPage, isLocked, openMain, canFollow, captureMode, excludeFromCapture, gnome } = {}) {
    this.userDataDir = userDataDir;
    this.loadPage = typeof loadPage === 'function' ? loadPage : () => {};
    this.isLocked = typeof isLocked === 'function' ? isLocked : () => false;
    this.openMain = typeof openMain === 'function' ? openMain : null;
    this.canFollow = typeof canFollow === 'boolean' ? canFollow : safely(() => floating.canFollowPointer(), false);
    this.captureMode = typeof captureMode === 'string' ? captureMode : safely(() => floating.captureExclusionMode(), 'none');
    this.excludeFromCapture = typeof excludeFromCapture === 'function'
      ? excludeFromCapture
      : (win, on) => floating.setCaptureExclusion(win, on);

    this.prefs = this._readPrefs();

    // Floating window and its place.
    Object.assign(this, {
      overlayOnScreen: false,
      overlayLoaded: false,
      overlay: null,
      wantOverlay: false,
      pointerInside: false,
      ghost: false,
      place: { anchor: 'top', align: 'center' },
      placedOn: null,
      agents: [],
      shielded: new WeakSet(),
      shieldWarned: false,
    });
    // What the main page and the system told us.
    Object.assign(this, {
      main: null,
      hostReady: false,
      background: false,
      snapshot: null,
      replyFloor: null,
      active: false,
      micHidden: false,
      sight: { fullscreen: false, covered: false, mic: false },
      systemLocked: false,
      suspended: false,
      onBattery: false,
      lastFrames: null,
      ipcRegistered: false,
    });
    // Watches and delays (all cleared on shutdown).
    Object.assign(this, {
      followTimer: null, followEvery: 0, followAt: 0, followMoving: false,
      ghostTimer: null, lingerTimer: null, micTimer: null, hideTimer: null, leaveTimer: null, destroyTimer: null,
    });
    // Living wallpaper.
    Object.assign(this, {
      wallpaper: null,
      wallpaperStatus: 'off',
      wallpaperError: null,
      wallpaperRetries: 0,
      wallpaperActive: false,
      wallpaperTimer: null,
      wallpaperShownAt: 0,
      detachTimer: null,
      gnomeHost: null,
      gnomeBusy: false,
    });

    this.native = PresenceNative.supported() ? new PresenceNative({ dir: path.join(userDataDir || '.', 'presence') }) : null;
    let noPathReason = 'not-linux';
    if (gnome !== undefined) {
      this.gnome = gnome || null;
    } else if (this.native) {
      this.gnome = null;
    } else {
      const info = safely(() => gnomeWallpaper.supportInfo(), { supported: false, reason: 'not-linux' });
      this.gnome = info && info.supported ? gnomeWallpaper : null;
      if (info && info.reason) noPathReason = info.reason;
    }
    this.wallpaperReason = this.native || this.gnome ? '' : noPathReason;

    if (this.native) {
      this.native.on('screen', (s) => this._onSight(s));
      try { this.native.setMicIgnore(ownMicRules()); } catch { /* helper not there */ }
    }
  }

  // ---- preferences and state -----------------------------------------------------------------

  _captureOffered() {
    return OFFERED_CAPTURE.has(this.captureMode);
  }

  _hasWallpaperPath() {
    return Boolean(this.native || this.gnome);
  }

  _readPrefs() {
    const prefs = { ...DEFAULT_PREFS };
    let saved = null;
    try {
      saved = JSON.parse(fs.readFileSync(path.join(this.userDataDir, PREFS_FILE), 'utf8'));
    } catch {
      return prefs;
    }
    if (!saved || typeof saved !== 'object') return prefs;
    for (const key of PLAIN_SWITCHES) prefs[key] = saved[key] === true;
    prefs.placement = placement.normalPlacement(saved.placement, { canFollow: this.canFollow });
    prefs.hideFromCapture = saved.hideFromCapture === true && this._captureOffered();
    return prefs;
  }

  _savePrefs() {
    try {
      fs.mkdirSync(this.userDataDir, { recursive: true });
      require('./set-aside').setAsideUnlessJson(path.join(this.userDataDir, PREFS_FILE), { label: 'Presence' });
      writeAtomic(path.join(this.userDataDir, PREFS_FILE), JSON.stringify(this.prefs, null, 2));
    } catch (err) {
      console.warn('[Presence] prefs were not saved:', err && err.message);
    }
  }

  _state() {
    const p = this.prefs;
    const hasPath = this._hasWallpaperPath();
    return {
      prefs: {
        enabled: p.enabled,
        size: p.size,
        wallpaper: p.wallpaper,
        show: p.show,
        hideInCalls: p.hideInCalls,
        stayOpen: p.stayOpen,
        placement: p.placement,
        hideFromCapture: p.hideFromCapture,
        showReplies: p.showReplies,
        keepReplies: p.keepReplies,
      },
      supported: {
        overlay: true,
        wallpaper: hasPath,
        placements: placement.PLACEMENTS.filter((m) => m !== 'mouse' || this.canFollow),
        captureExclusion: this._captureOffered(),
      },
      overlay: this.wantOverlay,
      wallpaper: {
        status: hasPath ? this.wallpaperStatus : 'unsupported',
        error: this.wallpaperError,
        host: this.gnome ? this.gnomeHost : null,
        reason: hasPath ? '' : this.wallpaperReason,
      },
      place: { mode: p.placement, anchor: this.place.anchor, align: this.place.align },
    };
  }

  _broadcastState() {
    const state = this._state();
    for (const win of [this.main, this.overlay, this.wallpaper]) send(win, 'presence:state', state);
    return state;
  }

  _setPrefs(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return this._state();
    const was = { ...this.prefs };
    const next = { ...this.prefs };
    const flag = (key) => typeof patch[key] === 'boolean';

    if (flag('enabled')) next.enabled = patch.enabled;
    if (flag('wallpaper') && this._hasWallpaperPath()) next.wallpaper = patch.wallpaper;
    if (flag('stayOpen')) next.stayOpen = patch.stayOpen;
    if (flag('hideFromCapture') && this._captureOffered()) next.hideFromCapture = patch.hideFromCapture;
    if (flag('showReplies')) next.showReplies = patch.showReplies;
    if (flag('keepReplies')) next.keepReplies = patch.keepReplies;
    if (typeof patch.placement === 'string'
      && placement.normalPlacement(patch.placement, { canFollow: this.canFollow }) === patch.placement) {
      next.placement = patch.placement;
    }
    next.size = DEFAULT_PREFS.size;
    next.show = DEFAULT_PREFS.show;
    next.hideInCalls = DEFAULT_PREFS.hideInCalls;
    if (next.showReplies && !was.showReplies) this.replyFloor = replyIdOf(this.snapshot);

    this.prefs = next;
    this._savePrefs();

    if (patch.enabled === false && (was.enabled || this.background)) this._floatingSwitchedOff();
    if (next.placement !== was.placement) this._placementChanged();
    if (next.hideFromCapture !== was.hideFromCapture) this._applyCapture(this.overlay);
    if (next.wallpaper && !was.wallpaper) {
      this.wallpaperError = null;
      this.wallpaperRetries = 0;
      this._startWallpaper({ force: true });
    } else if (!next.wallpaper && was.wallpaper) {
      this._stopWallpaper({ fade: true });
    }
    return this._broadcastState();
  }

  _floatingSwitchedOff() {
    if (this.background) {
      console.log('[Presence] "Turn off floating" while in the background — Jarvis keeps running hidden.');
      this.background = false;
    }
    this._want(false);
    clearTimeout(this.destroyTimer);
    this.destroyTimer = setTimeout(() => {
      this.destroyTimer = null;
      if (!this.wantOverlay) this._destroyOverlay();
    }, MS.hideAfter + MS.destroyPad);
    if (this.destroyTimer.unref) this.destroyTimer.unref();
  }

  _placementChanged() {
    this._stopFollow();
    if (this.prefs.placement === 'top') this.place = { anchor: 'top', align: 'center' };
    const win = this.overlay;
    if (alive(win)) {
      const box = overlayBox(this.prefs.size);
      const at = this._overlayPosition(box);
      try { win.setBounds({ x: at.x, y: at.y, width: box.width, height: box.height }); } catch { /* gone */ }
    }
    this._syncFollow();
  }

  // ---- IPC -------------------------------------------------------------------------------------

  _from(event, win) {
    return Boolean(event && win && alive(win) && win.webContents && event.sender === win.webContents);
  }

  registerIpc() {
    if (this.ipcRegistered) return;
    this.ipcRegistered = true;
    const own = (who, ev) => this._from(ev, this[who]);

    ipcMain.handle('presence:get-state', () => {
      const retry = this.gnome && !this.native && this.prefs.wallpaper && this.wallpaperStatus === 'waiting';
      if (retry) this._startWallpaper({ force: false });
      return this._state();
    });
    ipcMain.handle('presence:set-prefs', (_ev, changes) => this._setPrefs(changes));
    ipcMain.handle('presence:go-desktop', () => {
      this._setPrefs({ enabled: true });
      if (alive(this.main)) safely(() => this.main.minimize());
      return this._state();
    });
    ipcMain.on('presence:host-ready', (ev, flag) => own('main', ev) && this._onHostReady(Boolean(flag)));
    ipcMain.on('presence:snapshot', (ev, snap) => own('main', ev) && this._takeSnapshot(snap));
    ipcMain.on('presence:frame', (ev, levels) => own('main', ev) && this._relayFrame(levels));
    ipcMain.on('presence:overlay-ready', (ev) => own('overlay', ev) && this._overlayLoadedNow());
    ipcMain.on('presence:hit', (ev, flag) => own('overlay', ev) && this._onHit(Boolean(flag)));
    ipcMain.on('presence:command', (ev, cmd) => own('overlay', ev) && this._onCommand(cmd));
    ipcMain.on('presence:open-main', (ev) => own('overlay', ev) && this._openMainWindow());
    ipcMain.on('presence:wallpaper-ready', (ev) => own('wallpaper', ev) && this._attachWallpaper());

    // System sleep and lock hide everything; battery changes go to the wallpaper page.
    const systemFlags = [
      ['lock-screen', 'systemLocked', true], ['unlock-screen', 'systemLocked', false],
      ['suspend', 'suspended', true], ['resume', 'suspended', false],
    ];
    try {
      for (const [eventName, field, value] of systemFlags) {
        powerMonitor.on(eventName, () => {
          this[field] = value;
          this._syncOverlay();
          this._updateWallpaperActive();
        });
      }
      powerMonitor.on('on-battery', () => this._setBattery(true));
      powerMonitor.on('on-ac', () => this._setBattery(false));
      if (typeof powerMonitor.isOnBatteryPower === 'function') this.onBattery = Boolean(powerMonitor.isOnBatteryPower());
    } catch { /* no power events here */ }
    try {
      for (const name of ['display-added', 'display-removed', 'display-metrics-changed']) {
        screen.on(name, () => this._onDisplaysChanged());
      }
    } catch { /* no screen events here */ }
    safely(() => app.on('before-quit', () => this.shutdown()));
  }

  _takeSnapshot(snap) {
    if (!snap || typeof snap !== 'object' || Array.isArray(snap)) return;
    this.snapshot = snap;
    safely(() => this.link?.snapshot(snap));
    send(this.overlay, 'presence:snapshot', this._forOverlay(snap));
    send(this.wallpaper, 'presence:snapshot', withoutReply(snap));
    this._checkActivity();
  }

  _relayFrame(raw) {
    const f = raw && typeof raw === 'object' ? raw : {};
    const levels = { ai: unit(f.ai), mic: unit(f.mic), rms: unit(f.rms), airms: unit(f.airms) };
    if (this.overlayOnScreen) send(this.overlay, 'presence:frame', levels);
    if (this.wallpaperActive) send(this.wallpaper, 'presence:frame', levels);
    safely(() => this.link?.frame(levels));
  }

  /** The cockpit link (services/cockpit-link) sees what the floating window sees, while a cockpit is connected. */
  setLink(link) {
    this.link = link;
    if (this.snapshot) safely(() => link.snapshot(this.snapshot));
  }

  linkChanged() { this._sendHostConfig(); }

  /** The link's Talk, Stop, way of listening and hold-to-talk, checked and passed on like the floating window's own. */
  command(command) {
    if (['toggle', 'stop-work', 'listen', 'ptt'].includes(command?.type)) this._onCommand(command);
  }

  _overlayLoadedNow() {
    this.overlayLoaded = true;
    send(this.overlay, 'presence:state', this._state());
    if (this.snapshot) send(this.overlay, 'presence:snapshot', this._forOverlay(this.snapshot));
    this._syncOverlay();
    this._afterOverlayChange();
  }

  _setBattery(on) {
    this.onBattery = on;
    send(this.wallpaper, 'presence:wallpaper-power', { battery: on });
  }

  _onHostReady(ready) {
    const changed = ready !== this.hostReady;
    this.hostReady = ready;
    if (changed && !ready && this.wantOverlay) {
      this._want(false);
    } else if (changed && ready) {
      this._scheduleWallpaper();
      if (this.background) this._presentForBackground();
      else if (alive(this.main) && safely(() => this.main.isMinimized(), false)) this._onMainMinimize();
    }
    this._sendHostConfig(true);
  }

  _onHit(inside) {
    const wasInside = this.pointerInside;
    this.pointerInside = inside;
    this._applyPointer(this.overlay, inside);
    if (wasInside && !inside) {
      clearTimeout(this.leaveTimer);
      this.leaveTimer = setTimeout(() => { this.leaveTimer = null; this._syncOverlay(); }, MS.leaveCheck);
      if (this.leaveTimer.unref) this.leaveTimer.unref();
    }
  }

  _onCommand(command) {
    if (!command || typeof command !== 'object' || !COMMAND_TYPES.has(command.type)) return;
    const { type } = command;
    let message;
    if (type === 'lane') {
      if (command.lane !== 'beta' && command.lane !== 'standard') return;
      message = { type, lane: command.lane };
    } else if (type === 'listen') {
      if (command.mode !== 'conversation' && command.mode !== 'ptt') return;
      message = { type, mode: command.mode };
    } else if (type === 'ptt') {
      if (command.state !== 'down' && command.state !== 'up') return;
      const held = typeof command.held === 'number' && Number.isFinite(command.held)
        ? Math.min(600000, Math.max(0, Math.round(command.held)))
        : 0;
      message = { type, state: command.state, held };
    } else {
      message = { type, lane: command.lane };
    }
    if (type === 'settings') this._openMainWindow();
    send(this.main, 'presence:command', message);
  }

  // ---- main window -------------------------------------------------------------------------

  attachMainWindow(win) {
    if (!alive(win)) return;
    Object.assign(this, { main: win, hostReady: false });
    const reactions = {
      minimize: () => this._onMainMinimize(),
      restore: () => this._onMainRestore(),
      show: () => { if (!safely(() => win.isMinimized(), false)) this._onMainRestore(); },
      closed: () => {
        if (this.main !== win) return;
        Object.assign(this, { main: null, hostReady: false });
        this._teardown();
      },
    };
    for (const [name, react] of Object.entries(reactions)) win.on(name, react);
  }

  /** Want (or stop wanting) the floating window, then bring screen and helpers in line. */
  _want(on) {
    this.wantOverlay = on;
    if (on) {
      this._ensureOverlay();
      // No window could be made: Jarvis stays hidden and opens from its icon.
      if (!this.overlay) this.wantOverlay = false;
    }
    this._syncOverlay();
    this._afterOverlayChange();
  }

  _mayFloat() {
    return this.hostReady && !this.isLocked();
  }

  _onMainMinimize() {
    if (this.prefs.enabled && this._mayFloat()) this._want(true);
  }

  _onMainRestore() {
    this.background = false;
    if (this.wantOverlay) this._want(false);
  }

  setBackground(on) {
    const next = Boolean(on);
    if (next === this.background) return;
    this.background = next;
    if (next) this._presentForBackground();
    else if (this.wantOverlay && !this.prefs.enabled) this._want(false);
  }

  _presentForBackground() {
    if (this.background && this._mayFloat()) this._want(true);
  }

  handleLock() {
    if (this.wantOverlay) this._want(false);
  }

  _openMainWindow() {
    if (this.openMain) {
      try { this.openMain(); } catch (err) { console.warn('[Presence] the main window could not open:', err && err.message); }
    } else if (alive(this.main)) {
      const win = this.main;
      try {
        if (win.isMinimized()) win.restore();
        win.show();
        if (current().os === 'macos') {
          app.focus({ steal: true });
        } else {
          win.setAlwaysOnTop(true);
          win.focus();
          win.setAlwaysOnTop(false);
        }
        win.moveTop();
      } catch { /* best effort */ }
    }
    this._onMainRestore();
  }

  // ---- floating window -----------------------------------------------------------------------

  _card(box) {
    return { width: 340, height: box.stage + CARD_EXTRA };
  }

  _setPlace(at, displayId) {
    const moved = at.anchor !== this.place.anchor || at.align !== this.place.align;
    this.place = { anchor: at.anchor, align: at.align };
    this.placedOn = displayId === undefined ? null : displayId;
    if (moved) send(this.overlay, 'presence:state', this._state());
  }

  _overlayPosition(box) {
    const mode = this.prefs.placement;
    if (mode === 'corner' || mode === 'mouse') {
      try {
        const cursor = screen.getCursorScreenPoint();
        const display = placement.displayAt(screen.getAllDisplays(), cursor);
        if (display && display.workArea) {
          const at = mode === 'corner'
            ? placement.cornerPlace(display.workArea, box)
            : placement.besidePlace({ area: display.workArea, box, cursor, card: this._card(box) });
          this._setPlace(at, display.id);
          return { x: at.x, y: at.y };
        }
      } catch { /* fall back to the notch */ }
    }
    let display = null;
    if (alive(this.main)) display = safely(() => screen.getDisplayMatching(this.main.getNormalBounds()), null);
    if (!display) display = safely(() => screen.getPrimaryDisplay(), null);
    const area = (display && display.workArea) || { x: 0, y: 0, width: box.width, height: box.height };
    const at = placement.topPlace(area, box);
    this._setPlace(at, display ? display.id : null);
    return { x: at.x, y: at.y };
  }

  _ensureOverlay() {
    if (alive(this.overlay)) return this.overlay;
    let win = null;
    try {
      const box = overlayBox(this.prefs.size);
      const at = this._overlayPosition(box);
      win = new BrowserWindow({
        ...SIDE_WINDOW,
        x: at.x,
        y: at.y,
        width: box.width,
        height: box.height,
        title: 'Jarvis',
        // see-through, always above, never takes focus from what the user is doing
        transparent: true,
        backgroundColor: '#00000000',
        alwaysOnTop: true,
        movable: true,
        focusable: false,
        webPreferences: require('./app-window-prefs').appWebPreferences({ preload: path.join(__dirname, '..', 'preload.js') }),
      });
    } catch (err) {
      console.warn('[Presence] overlay window was not created:', err && err.message);
      this.overlay = null;
      return null;
    }
    this._forgetOverlay(win);
    safely(() => win.setAlwaysOnTop(true, 'floating'));
    this._applyCapture(win);
    this._applyPointer(win, false);
    lockDown(win);
    win.on('closed', () => {
      if (this.overlay !== win) return;
      this._forgetOverlay(null);
      this._stopFollow();
      this._stopGhostWatch();
    });
    this.loadPage(win, `?mode=presence&size=${this.prefs.size}`, 'presence overlay');
    return win;
  }

  /** Point `overlay` at `win` (or nothing) with a clean slate of loaded / shown flags. */
  _forgetOverlay(win) {
    Object.assign(this, { overlay: win, overlayLoaded: false, overlayOnScreen: false });
  }

  _destroyOverlay() {
    const old = this.overlay;
    this._forgetOverlay(null);
    this.pointerInside = false;
    clearTimeout(this.hideTimer);
    this.hideTimer = null;
    this._stopFollow();
    this._stopGhostWatch();
    if (alive(old)) safely(() => old.destroy());
  }

  _restingVisible() {
    if (this.prefs.show !== 'always') return false;
    return !this.prefs.hideInCalls || !this.micHidden;
  }

  _shouldShow(win) {
    const blocked = [!alive(win), !this.wantOverlay, !this.overlayLoaded, this.sight.fullscreen, this.systemLocked, this.suspended];
    if (blocked.some(Boolean)) return false;
    const hovered = this.pointerInside && this.overlayOnScreen;
    return Boolean(this.active || hovered || this._restingVisible());
  }

  _syncOverlay() {
    const win = this.overlay;
    const show = this._shouldShow(win);
    if (show === this.overlayOnScreen) return;
    if (show) this._showOverlay(win);
    else this._hideOverlay(win);
  }

  _showOverlay(win) {
    const box = overlayBox(this.prefs.size);
    const spot = this._overlayPosition(box);
    clearTimeout(this.hideTimer);
    this.hideTimer = null;
    this.overlayOnScreen = true;
    safely(() => {
      win.setBounds({ x: spot.x, y: spot.y, width: box.width, height: box.height });
      win.showInactive();
      win.setAlwaysOnTop(true, 'floating');
    });
    this._applyPointer(win, this.pointerInside);
    this._visibleChanged(win, true);
    this._syncGhostWatch();
    this._syncFollow();
  }

  _hideOverlay(win) {
    this.overlayOnScreen = false;
    this.pointerInside = false;
    this._stopFollow();
    this._stopGhostWatch();
    this._visibleChanged(win, false);
    clearTimeout(this.hideTimer);
    // The page fades itself out first; the window goes a moment later unless it came back.
    this.hideTimer = later(() => {
      this.hideTimer = null;
      if (!this.overlayOnScreen && alive(win)) safely(() => win.hide());
    }, MS.hideAfter);
  }

  _visibleChanged(win, visible) {
    send(win, 'presence:visible', { visible });
    this._sendWallpaperFocus();
    this._sendHostConfig();
  }

  _afterOverlayChange() {
    const helper = this.native;
    if (helper) {
      safely(() => {
        if (!this.wantOverlay) helper.release('overlay');
        else Promise.resolve(helper.acquire('overlay')).catch(() => {});
      });
    }
    this._sendHostConfig();
    this._sendWallpaperFocus();
    this._broadcastState();
  }

  /** Tell the main page whether anyone shows its audio levels (so it only sends them when needed). */
  _sendHostConfig(force = false) {
    const shown = this.overlayOnScreen || (this.wantOverlay && !this.sight.fullscreen) || this.wallpaperActive || safely(() => this.link?.wanted(), false);
    const wanted = Boolean(this.hostReady && shown);
    if (wanted === this.lastFrames && !force) return;
    this.lastFrames = wanted;
    send(this.main, 'presence:host-config', { frames: wanted });
  }

  /** Mouse handling for the floating window; `platform` is a Node platform string. */
  _applyPointer(win, interactive, platform = process.platform) {
    if (!win) return;
    try {
      if (this.ghost) win.setIgnoreMouseEvents(true);
      else if (interactive || platform === 'linux') win.setIgnoreMouseEvents(false);
      else win.setIgnoreMouseEvents(true, { forward: true });
    } catch { /* window going away */ }
  }

  _applyCapture(win) {
    if (!alive(win)) return;
    const on = this.prefs.hideFromCapture === true;
    if (!on && !this.shielded.has(win)) return;
    let answer;
    try { answer = this.excludeFromCapture(win, on); } catch (err) { answer = { success: false, errorMessage: err && err.message }; }
    if (answer && answer.success) {
      if (on) this.shielded.add(win); else this.shielded.delete(win);
    } else if (!this.shieldWarned) {
      this.shieldWarned = true;
      console.log(`[Presence] the floating window could not be kept out of screen pictures: ${(answer && answer.errorMessage) || 'no answer'}`);
    }
  }

  _forOverlay(snapshot) {
    const rest = withoutReply(snapshot);
    if (!this.prefs.showReplies || !snapshot || typeof snapshot !== 'object') return rest;
    const r = snapshot.reply;
    const usable = r && typeof r === 'object'
      && typeof r.id === 'string' && r.id !== ''
      && typeof r.text === 'string' && r.text.trim() !== ''
      && r.id !== this.replyFloor;
    if (!usable) return rest;
    return { ...rest, reply: { id: r.id.slice(0, 80), text: r.text.slice(0, 1200) } };
  }

  _checkActivity() {
    const s = this.snapshot || {};
    const busy = s.phase === 'live' || s.phase === 'connecting' || Boolean(s.working) || Boolean(s.asking);
    if (busy) {
      clearTimeout(this.lingerTimer);
      this.lingerTimer = null;
      if (!this.active) { this.active = true; this._syncOverlay(); }
      return;
    }
    if (this.active && !this.lingerTimer) {
      this.lingerTimer = setTimeout(() => {
        this.lingerTimer = null;
        this.active = false;
        this._syncOverlay();
      }, MS.linger);
      if (this.lingerTimer.unref) this.lingerTimer.unref();
    }
  }

  _onSight(s) {
    const before = this.sight;
    this.sight = { fullscreen: Boolean(s && s.fullscreen), covered: Boolean(s && s.covered), mic: Boolean(s && s.mic) };
    if (this.sight.mic !== before.mic) {
      clearTimeout(this.micTimer);
      this.micTimer = null;
      if (this.sight.mic) {
        this.micTimer = setTimeout(() => {
          this.micTimer = null;
          this.micHidden = true;
          this._syncOverlay();
        }, MS.micHide);
        if (this.micTimer.unref) this.micTimer.unref();
      } else {
        this.micHidden = false;
      }
    }
    this._syncOverlay();
    this._sendHostConfig();
    this._updateWallpaperActive();
  }

  // ---- screen agents (ghost) -------------------------------------------------------------------

  watchScreenAgent(agent) {
    if (!agent || typeof agent.getState !== 'function' || this.agents.includes(agent)) return;
    this.agents.push(agent);
    this._syncGhostWatch();
  }

  _syncGhostWatch() {
    if (!this.overlayOnScreen || this.agents.length === 0 || this.ghostTimer) return;
    this.ghostTimer = setInterval(() => this._ghostTick(), MS.ghostEvery);
    if (this.ghostTimer.unref) this.ghostTimer.unref();
    this._ghostTick();
  }

  _ghostTick() {
    const busy = this.agents.some((a) => AGENT_BUSY.has(safely(() => a.getState().phase, null)));
    this._setGhost(busy);
  }

  _setGhost(on) {
    if (on === this.ghost) return;
    this.ghost = on;
    send(this.overlay, 'presence:ghost', { ghost: on });
    this._applyPointer(this.overlay, this.pointerInside);
  }

  _stopGhostWatch() {
    clearInterval(this.ghostTimer);
    this.ghostTimer = null;
    this._setGhost(false);
  }

  // ---- follow watch ------------------------------------------------------------------------

  _syncFollow() {
    const mode = this.prefs.placement;
    let every = 0;
    if (mode === 'mouse') every = MS.mouseEvery;
    else if (mode === 'corner') every = MS.cornerEvery;
    if (!every || !this.overlayOnScreen || !alive(this.overlay)) { this._stopFollow(); return; }
    if (this.followTimer && this.followEvery === every) return;
    this._stopFollow();
    this.followEvery = every;
    this.followAt = Date.now();
    this.followTimer = setInterval(() => this._followTick(Date.now()), every);
    if (this.followTimer.unref) this.followTimer.unref();
  }

  _stopFollow() {
    clearInterval(this.followTimer);
    this.followTimer = null;
    this.followMoving = false;
  }

  _jump(win, at, box, displayId) {
    try { win.setBounds({ x: at.x, y: at.y, width: box.width, height: box.height }); } catch { /* gone */ }
    this._setPlace(at, displayId);
    this.followMoving = false;
  }

  _followTick(now) {
    const win = this.overlay;
    const mode = this.prefs.placement;
    if (!alive(win) || (mode !== 'corner' && mode !== 'mouse')) { this._stopFollow(); return; }
    const dt = this.followAt ? Math.max(0, now - this.followAt) : 0;
    this.followAt = now;
    if (this.pointerInside || this.ghost) return;

    let cursor;
    let displays;
    try {
      cursor = screen.getCursorScreenPoint();
      displays = screen.getAllDisplays();
    } catch { return; }
    const target = placement.displayAt(displays, cursor);
    if (!target || !target.workArea) return;
    const box = overlayBox(this.prefs.size);
    const card = this._card(box);

    if (target.id !== this.placedOn) {
      const at = mode === 'corner'
        ? placement.cornerPlace(target.workArea, box)
        : placement.besidePlace({ area: target.workArea, box, cursor, card });
      this._jump(win, at, box, target.id);
      return;
    }
    if (mode !== 'mouse') return;

    const bounds = safely(() => win.getBounds(), null);
    if (!bounds) return;
    if (!this.followMoving && !placement.shouldFollow({ win: bounds, place: this.place, card, cursor })) return;
    const goal = placement.besidePlace({ area: target.workArea, box, cursor, card });
    if (goal.anchor !== this.place.anchor || goal.align !== this.place.align) {
      this._jump(win, goal, box, target.id);
      return;
    }
    const step = placement.easeToward(bounds, goal, dt);
    try { win.setBounds({ x: step.x, y: step.y, width: box.width, height: box.height }); } catch { /* gone */ }
    this.followMoving = step.x !== goal.x || step.y !== goal.y;
  }

  // ---- displays ----------------------------------------------------------------------------

  _toReal(rect) {
    try {
      if (typeof screen.dipToScreenRect === 'function') {
        const r = screen.dipToScreenRect(null, rect);
        if (r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0) return r;
      }
    } catch { /* use the DIP rect */ }
    return rect;
  }

  _realDisplays() {
    const all = safely(() => screen.getAllDisplays(), []) || [];
    const primaryId = safely(() => screen.getPrimaryDisplay().id, null);
    return all.filter((d) => d && d.bounds).map((d) => {
      const r = this._toReal(d.bounds);
      return { x: r.x, y: r.y, width: r.width, height: r.height, primary: d.id === primaryId };
    });
  }

  _virtualBounds() {
    const all = safely(() => screen.getAllDisplays(), []) || [];
    const rects = usableRects(all.map((d) => d && d.bounds));
    return rects.length ? hull(rects) : { x: 0, y: 0, width: 1920, height: 1080 };
  }

  _onDisplaysChanged() {
    const win = this.overlay;
    if (alive(win) && this.overlayOnScreen) {
      const box = overlayBox(this.prefs.size);
      const at = this._overlayPosition(box);
      try { win.setBounds({ x: at.x, y: at.y, width: box.width, height: box.height }); } catch { /* gone */ }
    }
    if (this.wallpaper && this.wallpaperStatus === 'on') {
      this._placeWallpaper();
      this._sendWallpaperLayout();
    }
  }

  _placeWallpaper() {
    const win = this.wallpaper;
    if (!alive(win)) return;
    if (this.native) {
      try { Promise.resolve(this.native.place(win.getNativeWindowHandle())).catch(() => {}); } catch { /* ignore */ }
    } else if (this.gnome) {
      try { win.setBounds(this._virtualBounds()); } catch { /* ignore */ }
    }
  }

  _sendWallpaperLayout() {
    if (!this.wallpaper) return;
    send(this.wallpaper, 'presence:wallpaper-layout', wallpaperLayout(this._realDisplays()));
  }

  _sendWallpaperFocus() {
    if (!this.wallpaper) return;
    const rects = this._realDisplays();
    if (!usableRects(rects).length) return;
    let point;
    let present = false;
    const win = this.overlay;
    const bounds = this.overlayOnScreen && alive(win) ? safely(() => win.getBounds(), null) : null;
    if (bounds && bounds.width > 0) {
      const real = this._toReal(bounds);
      const scale = real.width / bounds.width;
      point = { x: real.x + real.width / 2, y: real.y + overlayBox(this.prefs.size).stage * 0.5 * scale };
      present = true;
    } else {
      const primary = rects.find((r) => r.primary) || rects[0];
      point = { x: primary.x + primary.width * 0.7, y: primary.y + primary.height * 0.42 };
    }
    const f = fractionIn(rects, point);
    send(this.wallpaper, 'presence:wallpaper-focus', { present, x: f.x, y: f.y });
  }

  // ---- living wallpaper ----------------------------------------------------------------------

  _scheduleWallpaper() {
    if (!this.prefs.wallpaper || !this._hasWallpaperPath() || this.wallpaper || this.wallpaperTimer) return;
    this.wallpaperTimer = setTimeout(() => {
      this.wallpaperTimer = null;
      this._startWallpaper({ force: false });
    }, MS.wallpaperDelay);
    if (this.wallpaperTimer.unref) this.wallpaperTimer.unref();
  }

  _startWallpaper({ force = false } = {}) {
    clearTimeout(this.wallpaperTimer);
    this.wallpaperTimer = null;
    if (!this.prefs.wallpaper || this.wallpaper) return undefined;
    if (this.native) return this._startNativeWallpaper();
    if (this.gnome) return this._startGnomeWallpaper(force);
    return undefined;
  }

  async _startNativeWallpaper() {
    this.wallpaperStatus = 'starting';
    this._broadcastState();
    let ok = false;
    try { ok = await this.native.acquire('wallpaper'); } catch { ok = false; }
    if (!this.prefs.wallpaper) {
      try { this.native.release('wallpaper'); } catch { /* ignore */ }
      if (this.wallpaperStatus === 'starting') this.wallpaperStatus = 'off';
      this._broadcastState();
      return;
    }
    if (!ok) { this._failWallpaper('helper'); return; }
    if (this.wallpaper) return;
    const v = this._virtualBounds();
    this._openWallpaperWindow({ x: v.x, y: v.y, width: 64, height: 64 }, 'Jarvis Wallpaper');
  }

  async _startGnomeWallpaper(force) {
    if (this.gnomeBusy) return;
    this.gnomeBusy = true;
    try {
      this.wallpaperStatus = 'starting';
      this._broadcastState();
      const gnome = this.gnome;
      let result;
      try {
        const findSource = gnome.sourceDir || gnomeWallpaper.sourceDir;
        const source = findSource.call(gnome, { appPath: safely(() => app.getAppPath(), '') });
        result = await gnome.prepare({ source, force });
      } catch {
        result = { state: 'error', detail: 'install' };
      }
      const state = (result && result.state) || 'error';
      this.gnomeHost = state;
      if (!this.prefs.wallpaper) {
        this.wallpaperStatus = 'off';
        this._broadcastState();
        return;
      }
      if (state === 'needs-logout' || state === 'disabled') {
        console.log(`[Presence] Living wallpaper waits for GNOME (${state}).`);
        this.wallpaperStatus = 'waiting';
        this._broadcastState();
        return;
      }
      if (state !== 'active') { this._failWallpaper('extension'); return; }
      if (this.wallpaper) return;
      const title = gnome.WINDOW_TITLE || gnomeWallpaper.WINDOW_TITLE;
      this._openWallpaperWindow(this._virtualBounds(), title);
    } finally {
      this.gnomeBusy = false;
    }
  }

  _openWallpaperWindow(rect, title) {
    let win;
    try {
      win = new BrowserWindow({
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        ...SIDE_WINDOW,
        title,
        // behind the icons: never focused or dragged, dark until the page has drawn
        movable: false,
        focusable: false,
        backgroundColor: '#04060a',
        webPreferences: require('./app-window-prefs').appWebPreferences({
          preload: path.join(__dirname, '..', 'preload.js'),
          backgroundThrottling: false,
        }),
      });
    } catch (err) {
      console.warn('[Presence] wallpaper window was not created:', err && err.message);
      this._failWallpaper('window');
      return;
    }
    this.wallpaper = win;
    try {
      lockDown(win);
      // The GNOME extension finds this window by its title, so the page may not rename it.
      win.on('page-title-updated', (ev) => ev.preventDefault());
      win.webContents.once('did-finish-load', () => safely(() => {
        win.setOpacity(0);
        win.setIgnoreMouseEvents(true);
        win.showInactive();
        this.wallpaperShownAt = Date.now();
      }));
      win.on('closed', () => this._onWallpaperClosed(win));
      this.loadPage(win, '?mode=wallpaper', 'presence wallpaper');
    } catch (err) {
      console.warn('[Presence] wallpaper window was not set up:', err && err.message);
      this._stopWallpaper();
      this._failWallpaper('window');
    }
  }

  _onWallpaperClosed(win) {
    if (this.wallpaper !== win) return;
    this.wallpaper = null;
    this._stopGnomeDetachWatch();
    this._updateWallpaperActive();
    if (!this.prefs.wallpaper) {
      this.wallpaperStatus = 'off';
      this._broadcastState();
      return;
    }
    if (this.wallpaperRetries >= WALLPAPER_RETRIES) { this._failWallpaper('lost'); return; }
    this.wallpaperRetries += 1;
    this.wallpaperStatus = 'starting';
    this._broadcastState();
    clearTimeout(this.wallpaperTimer);
    this.wallpaperTimer = setTimeout(() => {
      this.wallpaperTimer = null;
      this._startWallpaper({ force: false });
    }, MS.retryStep * this.wallpaperRetries);
    if (this.wallpaperTimer.unref) this.wallpaperTimer.unref();
  }

  async _attachWallpaper() {
    const win = this.wallpaper;
    if (!alive(win)) return;
    if (this.native) {
      try { win.setOpacity(0); win.showInactive(); } catch { /* ignore */ }
      let answer;
      try { answer = await this.native.attach(win.getNativeWindowHandle()); } catch (err) { answer = { ok: false, error: err && err.message }; }
      if (this.wallpaper !== win) return;
      if (!answer || !answer.ok) {
        this._stopWallpaper();
        this._failWallpaper('attach');
        return;
      }
      this._fade(win, 0, 1, MS.fadeIn);
      const note = answer.inset ? ` — edges corrected by ${answer.inset}` : '';
      console.log(`[Presence] Living wallpaper attached (${answer.mode || 'unknown'})${note}`);
      this._wallpaperAttached();
      try { this.native.probe(); } catch { /* ignore */ }
      return;
    }
    if (this.gnome) {
      const since = (this.wallpaperShownAt || Date.now()) - 2000;
      let attached = false;
      try { attached = await this.gnome.waitAttached({ pid: process.pid, since }); } catch { attached = false; }
      if (this.wallpaper !== win) return;
      if (!attached) {
        this._stopWallpaper();
        this._failWallpaper('attach');
        return;
      }
      try { win.setOpacity(1); } catch { /* ignore */ }
      this.gnomeHost = 'active';
      this._wallpaperAttached();
      this._startGnomeDetachWatch();
    }
  }

  /** The wallpaper is in place: give its page everything it needs to draw, starting paused. */
  _wallpaperAttached() {
    Object.assign(this, { wallpaperStatus: 'on', wallpaperRetries: 0, wallpaperActive: false });
    const page = this.wallpaper;
    const opening = [
      ['presence:state', this._state()],
      this.snapshot ? ['presence:snapshot', withoutReply(this.snapshot)] : null,
    ];
    for (const item of opening) if (item) send(page, item[0], item[1]);
    this._sendWallpaperLayout();
    this._sendWallpaperFocus();
    send(page, 'presence:wallpaper-power', { battery: this.onBattery });
    send(page, 'presence:wallpaper-active', { active: false });
    this._updateWallpaperActive();
    this._broadcastState();
  }

  _updateWallpaperActive() {
    const hiddenAnyway = this.sight.covered || this.systemLocked || this.suspended;
    const running = Boolean(this.wallpaper) && this.wallpaperStatus === 'on' && !hiddenAnyway;
    if (running === this.wallpaperActive) return;
    this.wallpaperActive = running;
    send(this.wallpaper, 'presence:wallpaper-active', { active: running });
    this._sendHostConfig();
  }

  _startGnomeDetachWatch() {
    this._stopGnomeDetachWatch();
    const since = Date.now();
    this.detachTimer = setInterval(() => {
      const read = (this.gnome && this.gnome.readAttached) || gnomeWallpaper.readAttached;
      const st = safely(() => read.call(this.gnome), null);
      if (!st || st.attached !== false || !(Number(st.at) >= since)) return;
      this._stopWallpaper();
      this.gnomeHost = 'disabled';
      this.wallpaperStatus = this.prefs.wallpaper ? 'waiting' : 'off';
      this._broadcastState();
    }, MS.detachEvery);
    if (this.detachTimer.unref) this.detachTimer.unref();
  }

  _stopGnomeDetachWatch() {
    clearInterval(this.detachTimer);
    this.detachTimer = null;
  }

  _fade(win, from, to, ms, done) {
    const start = Date.now();
    try { win.setOpacity(from); } catch { /* ignore */ }
    const timer = setInterval(() => {
      const t = Math.min(1, (Date.now() - start) / ms);
      if (alive(win)) { try { win.setOpacity(from + (to - from) * easeInOut(t)); } catch { /* ignore */ } }
      if (t >= 1) {
        clearInterval(timer);
        if (done) done();
      }
    }, MS.fadeTick);
  }

  _stopWallpaper({ fade = false } = {}) {
    clearTimeout(this.wallpaperTimer);
    this.wallpaperTimer = null;
    this._stopGnomeDetachWatch();
    const win = this.wallpaper;
    this.wallpaper = null;
    this.wallpaperStatus = 'off';
    this.wallpaperActive = false;
    const finish = () => {
      if (alive(win)) { try { win.destroy(); } catch { /* gone */ } }
      if (!this.native) return;
      try { if (typeof this.native.refresh === 'function') Promise.resolve(this.native.refresh()).catch(() => {}); } catch { /* ignore */ }
      try { this.native.release('wallpaper'); } catch { /* ignore */ }
    };
    if (win && fade) this._fade(win, 1, 0, MS.fadeOut, finish);
    else finish();
    this._sendHostConfig();
  }

  _failWallpaper(reason) {
    this.wallpaperStatus = 'error';
    this.wallpaperError = reason;
    this.prefs = { ...this.prefs, wallpaper: false };
    this._savePrefs();
    if (this.native) { try { this.native.release('wallpaper'); } catch { /* ignore */ } }
    this._broadcastState();
  }

  // ---- shutdown ------------------------------------------------------------------------------

  _teardown() {
    this.wantOverlay = false;
    this.background = false;
    for (const key of ['lingerTimer', 'micTimer', 'hideTimer', 'leaveTimer', 'destroyTimer']) {
      clearTimeout(this[key]);
      this[key] = null;
    }
    this._stopGhostWatch();
    this._stopFollow();
    this._destroyOverlay();
    this._stopWallpaper();
    if (this.native) { try { this.native.release('overlay'); } catch { /* ignore */ } }
  }

  shutdown() {
    this._teardown();
    if (this.native) { try { this.native.stop(); } catch { /* ignore */ } }
  }
}

module.exports = { DesktopPresence, overlayBox, wallpaperLayout, fractionIn };

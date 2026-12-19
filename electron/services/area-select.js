'use strict';
// ═══════════════════════════════════════════════════════════════
//  Ask about an area of the screen (plan R2, docs/ROAMIES_IDEAS_PLAN.md)
//
//  A hotkey (Ctrl+Shift+A; Ctrl+Option+A on a Mac), R13's `--area` command, or `ask-area:open`
//  (the floating orb's button, shown only while the switch is on) pictures the screen under
//  the mouse ONCE, before anything of Jarvis
//  appears on it (an open menu in the user's app stays in the picture), and shows that picture
//  dimmed in a full-screen window on that screen. The user drags a box round what they mean and
//  types a question (or picks "ask aloud"). Esc cancels: the window closes and the picture is
//  dropped, nothing is kept.
//
//  Only the box is offered to the brain: it is cut out of the picture (screen-shots.js cutArea), kept here
//  for a few minutes under a fresh id, and the question goes through the normal chat path
//  (cursor-ask.js relay) with a note naming that id. The brain then looks at the box with its
//  usual screenshot tool, `take_screenshot` with `area` (the `desktop-screenshot` handler asks
//  takeArea() here). So the rules for screen pictures apply unchanged: nothing while Jarvis is
//  locked or a private window is open (checked when the picture is taken), the "Jarvis is
//  looking" sign when the brain looks, the engine's people check and taint mark for the screen
//  tool, and in local-only mode the picture goes only to the local brain the engine allows.
//
//  The privacy strip's screen flag lights while the selection window is open (`ask-area:state`).
//  Off by default (Settings > Interface > Ask from anywhere), kept in <userData>/area-select.json.
//
//  Idea seen in Roamies (README only); no code or assets taken (docs/SOURCE_PROVENANCE.md).
// ═══════════════════════════════════════════════════════════════

const path = require('path');
const crypto = require('crypto');
const shots = require('./screen-shots');
const { CursorAsk, AskRelay, HotkeySlot, registerAskIpc, readOn, writeOn } = require('./cursor-ask');

const FILE_NAME = 'area-select.json';
const KEEP_MS = 5 * 60 * 1000;   // first value: how long a selected area can still be looked at
const PREVIEW_QUALITY = 85;      // the dimmed picture shown under the box (on this PC only)
const MAX_QUESTION = 2000;

/** Ctrl+Shift+A (Windows, Linux X11); Ctrl+Option+A on a Mac ("Option" is an Electron accelerator modifier; same key as Alt). */
function acceleratorFor(platform) {
  return platform && platform.os === 'macos' ? 'Control+Option+A' : 'Control+Shift+A';
}

/** A box in the selection window's CSS pixels, as a rect on the desktop (DIP), for placing the answer beside it. */
function areaOnScreen(rect, view, bounds) {
  const vw = Number(view?.width) || 1;
  const vh = Number(view?.height) || 1;
  const kx = (Number(bounds?.width) || vw) / vw;
  const ky = (Number(bounds?.height) || vh) / vh;
  let { x, y, width, height } = { x: Number(rect?.x) || 0, y: Number(rect?.y) || 0, width: Number(rect?.width) || 0, height: Number(rect?.height) || 0 };
  if (width < 0) { x += width; width = -width; }
  if (height < 0) { y += height; height = -height; }
  return {
    x: Math.round((Number(bounds?.x) || 0) + x * kx),
    y: Math.round((Number(bounds?.y) || 0) + y * ky),
    width: Math.round(width * kx),
    height: Math.round(height * ky),
  };
}

/** The note that travels with the question, so the brain looks at the box (src/renderer/features/area-select/note.ts writes the same). */
const AREA_NOTE = 'It shows only the area of the screen they selected to ask about, not the whole screen.';

class AreaSelect {
  /**
   * @param {object} o
   *   userDataDir, loadPage, isLocked(), platform ({ os, sessionType }), otherShortcuts(),
   *   bubble (CursorAsk: the answer box), notifyMain(channel, payload),
   *   capture: { desktopCapturer, screen, nativeImage, lookSign, focus, grabWhole? } for screen-shots.js,
   *   Electron's BrowserWindow, screen, globalShortcut (tests pass stand-ins), preload, now(), randomId().
   */
  constructor({ userDataDir, file, loadPage, isLocked = () => false, platform, otherShortcuts, bubble, notifyMain = () => {}, capture = {}, BrowserWindow, screen, globalShortcut, preload, title = 'Jarvis', now = () => Date.now(), randomId = () => crypto.randomUUID(), log = console } = {}) {
    this.file = file || (userDataDir ? path.join(userDataDir, FILE_NAME) : '');
    this._loadPage = loadPage;
    this._isLocked = isLocked;
    this._platform = platform || { os: 'unknown' };
    this.bubble = bubble;
    this._notify = notifyMain;
    this._capture = capture;
    this._BW = BrowserWindow;
    this._screen = screen;
    this._preload = preload;
    this._title = title;
    this._now = now;
    this._id = randomId;
    this._log = log;
    this.on = false;
    this.win = null;
    this.frozen = null;    // { image, display }: the picture under the selection, while it is open
    this.area = null;      // { id, data, mimeType, resolution, displayId, at }: the last box, for the brain
    this._opening = false;
    // Raised by every cancel (Esc, switch off, lock, sign-out, quit): an open() still waiting for
    // its picture sees the change and opens nothing.
    this._gen = 0;
    this.slot = new HotkeySlot({ globalShortcut, accelerator: acceleratorFor(this._platform), onPress: () => { void this.open('hotkey'); }, platform: this._platform, others: otherShortcuts, log });
  }

  start() {
    this.on = readOn(this.file);
    this.slot.sync(this.on);
    return this.status();
  }

  status() {
    return { ok: true, on: this.on, open: Boolean(this.win), shortcut: this.slot.state };
  }

  _locked() {
    try { return Boolean(this._isLocked()); } catch { return true; }
  }

  set(on) {
    if (typeof on !== 'boolean') return { ok: false, code: 'bad_request', message: 'on: true or false' };
    if (this._locked()) return { ok: false, code: 'locked', message: 'Jarvis is locked.' };
    try { writeOn(this.file, on); } catch (err) { return { ok: false, code: 'save_failed', message: String(err?.message || err).slice(0, 200) }; }
    this.on = on;
    this.slot.sync(on);
    if (!on) { this.cancel(); this.area = null; }
    return this.status();
  }

  _setOpen(open) {
    try { this._notify('ask-area:state', { open }); } catch { /* the main window went away */ }
  }

  /** The hotkey or the orb's button: picture the screen under the mouse and show the selection window there. */
  async open(source = 'hotkey') {
    if (!this.on) return { ok: false, code: 'off' };
    if (this._locked()) return { ok: false, code: 'locked' };
    if (this.win && !this.win.isDestroyed()) {
      try { this.win.focus(); } catch { /* */ }
      return { ok: true, already: true };
    }
    if (this._opening) return { ok: true, already: true };
    this._opening = true;
    try {
      let display;
      try { display = this._screen.getDisplayNearestPoint(this._screen.getCursorScreenPoint()); } catch { return { ok: false, code: 'no_screen' }; }
      // The flag goes on before the picture is taken, and off again if nothing comes of it.
      this._setOpen(true);
      const gen = this._gen;
      let shot;
      try {
        shot = await shots.captureScreenImage({ screen: this._screen, isLocked: () => this._locked(), ...this._capture }, { displayId: display.id });
      } catch (err) {
        shot = { success: false, code: 'NOT_READ', error: String(err?.message || err).slice(0, 200) };
      }
      if (!shot.success) {
        this._setOpen(false);
        return { ok: false, code: String(shot.code || 'NOT_READ').toLowerCase(), message: shot.error };
      }
      // Switched off, locked, signed out or quitting while the picture was taken: it is dropped.
      if (gen !== this._gen || !this.on) { this._setOpen(false); return { ok: false, code: 'cancelled' }; }
      if (this._locked()) { this._setOpen(false); return { ok: false, code: 'locked' }; }
      this.frozen = { image: shot.image, display: shot.display };
      const made = this._makeWindow(shot.display);
      if (!made) { this.frozen = null; this._setOpen(false); return { ok: false, code: 'no_window' }; }
      this._log.log?.(`[AreaSelect] selection opened (${source})`);
      return { ok: true };
    } finally {
      this._opening = false;
    }
  }

  _makeWindow(display) {
    const bounds = { ...display.bounds };
    let win;
    try {
      win = new this._BW({
        ...bounds,
        frame: false, transparent: false, backgroundColor: '#000000', hasShadow: false,
        resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
        skipTaskbar: true, alwaysOnTop: true, show: false, enableLargerThanScreen: true, title: this._title,
        webPreferences: { preload: this._preload, contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true },
      });
    } catch (err) {
      this._log.warn?.('[AreaSelect] the selection window could not be opened:', err?.message || err);
      return false;
    }
    this.win = win;
    this._setOpen(true);
    let focused = false;
    try {
      win.setAlwaysOnTop(true, 'screen-saver');
      if (this._platform.os === 'macos') win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
      // Electron places a window by DIP; pin it to the screen's own bounds again once it exists.
      win.setBounds(bounds);
    } catch { /* a missing nicety */ }
    try { win.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); } catch { /* stand-in */ }
    try { win.webContents.on('will-navigate', (event) => event.preventDefault()); } catch { /* stand-in */ }
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      try { win.setBounds(bounds); win.show(); win.focus(); } catch { /* closed */ }
    });
    // Alt+Tab or a click on another screen: the selection is given up, as with Esc.
    win.on('focus', () => { focused = true; });
    win.on('blur', () => { if (focused && this.win === win) this.cancel(); });
    win.on('closed', () => {
      if (this.win !== win) return;
      this.win = null;
      this.frozen = null;
      this._setOpen(false);
    });
    this._loadPage(win, '?mode=area', 'area selection');
    return true;
  }

  /** The selection window's page (`ask-overlay:page`). */
  fromPage(msg) {
    const m = msg && typeof msg === 'object' ? msg : {};
    if (m.type === 'ready') {
      const f = this.frozen;
      if (!f) return { ok: false, code: 'closed' };
      const size = f.image.getSize();
      return {
        ok: true,
        kind: 'area',
        image: `data:image/jpeg;base64,${f.image.toJPEG(PREVIEW_QUALITY).toString('base64')}`,
        width: size.width,
        height: size.height,
        shortcut: this.slot.state.accelerator,
      };
    }
    if (m.type === 'cancel') { this.cancel(); return { ok: true }; }
    if (m.type === 'select') return this._select(m);
    return { ok: false, code: 'bad_request' };
  }

  _select({ rect, view, question, voice }) {
    const f = this.frozen;
    if (!f) return { ok: false, code: 'closed' };
    if (this._locked()) { this.cancel(); return { ok: false, code: 'locked' }; }
    const px = shots.areaToPixels(rect, view, f.image.getSize());
    if (!px) return { ok: false, code: 'too_small' };
    const cut = shots.cutArea(f.image, px);
    const text = typeof question === 'string' ? question.trim().slice(0, MAX_QUESTION) : '';
    const aloud = voice === true;
    const display = f.display;
    this.area = { id: this._id(), ...cut, displayId: display.id, at: this._now() };
    const anchor = areaOnScreen(rect, view, display.bounds);
    this.cancel();
    this.bubble?.openForArea({ anchor, area: display.workArea || display.bounds, question: text, voice: aloud, areaId: this.area.id });
    return { ok: true, id: this.area.id };
  }

  /** Esc, a lost focus, a lock: the window closes and the picture under it is dropped. */
  cancel() {
    this._gen += 1;
    const win = this.win;
    this.win = null;
    this.frozen = null;
    if (win && !win.isDestroyed()) {
      try { win.hide(); } catch { /* */ }
      try { win.destroy(); } catch { /* */ }
    }
    this._setOpen(false);
  }

  /**
   * The brain's `take_screenshot` with `area` (desktop-manager.js): the box, in the tool's own
   * result shape. Refused while locked, for an unknown id, and after KEEP_MS.
   */
  takeArea(id) {
    if (this._locked()) return { success: false, code: 'LOCKED', error: shots.LOCKED };
    const a = this.area;
    if (!a || typeof id !== 'string' || id !== a.id) return { success: false, code: 'NO_AREA', error: 'There is no selected screen area with that id. Ask them to select the area again.' };
    if (this._now() - a.at > KEEP_MS) {
      this.area = null;
      return { success: false, code: 'NO_AREA', error: 'The selected screen area is no longer kept. Ask them to select it again.' };
    }
    try { this._capture.lookSign?.flash([a.displayId]); } catch { /* the sign is a nicety */ }
    return { success: true, data: a.data, mimeType: a.mimeType, resolution: { ...a.resolution }, note: AREA_NOTE };
  }

  handleLock() {
    this.cancel();
    this.area = null;
  }

  shutdown() {
    this.cancel();
    this.area = null;
    this.slot.sync(false);
  }
}

/**
 *   ask-area:get        → { ok, on, open, shortcut }
 *   ask-area:set { on } → the same, or { ok: false, code }
 *   ask-area:open       → { ok } | { ok: false, code: 'off' | 'locked' | 'cancelled' | 'private_window' | ... }  (the floating orb's button; R13 `--area` uses open() directly)
 */
function registerAreaIpc({ ipcMain, areaSelect }) {
  ipcMain.handle('ask-area:get', () => areaSelect.status());
  ipcMain.handle('ask-area:set', (_event, raw) => areaSelect.set(raw && typeof raw === 'object' ? raw.on : undefined));
  ipcMain.handle('ask-area:open', () => areaSelect.open('button'));
}

// The one selection for the app: desktop-manager.js asks it for a box by id.
let current = null;

/** `desktop-screenshot` with `area`: the selected box, or why not. */
function takeArea(id) {
  if (!current) return { success: false, code: 'NO_AREA', error: 'Asking about an area of the screen is off.' };
  return current.takeArea(id);
}

/**
 * Wire both features (main.js). Electron's modules are read here, not at the top, so the classes
 * above load in plain Node tests.
 */
function createAskFeatures({ userDataDir, loadPage, isLocked, getMainWindow, otherShortcuts, faceLock, ipcMain, title, log = console }) {
  const electron = require('electron');
  const platform = require('../platform').current();
  const preload = path.join(__dirname, '..', 'preload.js');
  const { getLookSign } = require('./look-sign');
  const relay = new AskRelay({ getMainWindow, log });
  const common = { userDataDir, loadPage, isLocked, platform, otherShortcuts, BrowserWindow: electron.BrowserWindow, screen: electron.screen, globalShortcut: electron.globalShortcut, preload, title, log };
  const bubble = new CursorAsk({ ...common, relay });
  const capture = {
    desktopCapturer: electron.desktopCapturer,
    nativeImage: electron.nativeImage,
    lookSign: getLookSign(),
    focus: () => { try { return require('../main/ipc/index').getAwarenessManager()?.currentFocus?.() || null; } catch { return null; } },
    // Linux: the desktop portal's picture (desktopCapturer opens a share dialog there).
    ...(platform.os === 'linux' ? { grabWhole: () => require('./linux-desktop').screenshotPng() } : {}),
  };
  const notifyMain = (channel, payload) => {
    const win = getMainWindow();
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  };
  const areaSelect = new AreaSelect({ ...common, bubble, capture, notifyMain });
  current = areaSelect;
  registerAskIpc({ ipcMain, relay, cursorAsk: bubble, areaSelect });
  registerAreaIpc({ ipcMain, areaSelect });
  bubble.start();
  areaSelect.start();
  try {
    faceLock?.onChange?.((state) => {
      if (state?.type === 'locked') { areaSelect.handleLock(); bubble.handleLock(); }
    });
  } catch { /* no Face Lock */ }
  try { electron.app.once('will-quit', () => { areaSelect.shutdown(); bubble.shutdown(); }); } catch { /* tests */ }
  return { relay, bubble, areaSelect };
}

function setCurrentForTests(one) { current = one; }

module.exports = {
  AreaSelect, createAskFeatures, registerAreaIpc, takeArea, acceleratorFor, areaOnScreen, setCurrentForTests,
  FILE_NAME, KEEP_MS, AREA_NOTE,
};

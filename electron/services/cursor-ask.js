'use strict';
// ═══════════════════════════════════════════════════════════════
//  Ask beside the mouse (plan R8, docs/ROAMIES_IDEAS_PLAN.md), and the answer box that
//  "ask about an area of the screen" (R2, area-select.js) uses too.
//
//  A hotkey (Ctrl+Shift+Space, a first value) opens a small box beside the mouse pointer. Enter
//  sends the question through the normal chat path: the main window's page gets it
//  (`ask-relay:submit`), sends it as a typed message as its own chat box does, and hands the
//  reply back as it comes (`ask-relay:answer`). The reply shows under the question in the box.
//  Esc closes the box: it is hidden first, so the system gives the keyboard back to the window
//  that was in front before it (the box was put above that window). The main window is left
//  as it was: closed, hidden or minimised.
//
//  Off by default (Settings > Interface > Ask from anywhere), kept in <userData>/cursor-ask.json.
//  Behind Jarvis's lock nothing opens, and locking closes the box. The question and its answer
//  are the chat's own: they are in the conversation like any typed line.
//
//  Shared here: the hotkey slot (one global shortcut, with the reason when it cannot be had),
//  the place beside a point or a box, and the relay to the main window's page.
//
//  Idea seen in Roamies (README only); no code or assets taken (docs/SOURCE_PROVENANCE.md).
// ═══════════════════════════════════════════════════════════════

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FILE_NAME = 'cursor-ask.json';
const ACCELERATOR = 'Control+Shift+Space';   // first value; no other Jarvis shortcut uses it
const WIDTH = 380;                           // first values, CSS px (= DIP)
const HEIGHT_ASK = 116;
const HEIGHT_ANSWER = 220;
const HEIGHT_MIN = 64;
const HEIGHT_MAX = 440;
const GAP = 16;                              // between the pointer (or the box) and the answer box
const ACK_MS = 20000;                        // second value (was 5000): on a busy PC the page took longer than 5 s to say it took the question
const MAX_QUESTION = 2000;
const MAX_ANSWER = 20000;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

// ── shortcuts ─────────────────────────────────────────────────────────────────

const MOD = { control: 'ctrl', ctrl: 'ctrl', shift: 'shift', alt: 'alt', option: 'alt', altgr: 'altgr', super: 'meta', meta: 'meta', win: 'meta', cmd: 'cmd', command: 'cmd' };

/** An Electron accelerator as one comparable text: sorted modifiers, then the key ('ctrl+shift+a'). */
function keysOf(accelerator, os = '') {
  const parts = String(accelerator || '').split('+').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const mods = new Set();
  let key = '';
  for (const part of parts) {
    if (part === 'commandorcontrol' || part === 'cmdorctrl') mods.add(os === 'macos' ? 'cmd' : 'ctrl');
    else if (MOD[part]) mods.add(MOD[part]);
    else key = part;
  }
  // Off a Mac, "Command" and "Super" are the same Windows key.
  if (os !== 'macos' && mods.delete('cmd')) mods.add('meta');
  return key ? [...[...mods].sort(), key].join('+') : '';
}

/** Push-to-talk keeps its key as { code, mods } (push-to-talk-keys.js): the same key as an accelerator. */
function pttAccelerator(shortcut) {
  if (!shortcut || typeof shortcut.code !== 'string' || !shortcut.code) return '';
  const { code } = shortcut;
  const key = /^Key[A-Z]$/.test(code) ? code.slice(3) : /^Digit\d$/.test(code) ? code.slice(5) : code === 'Backquote' ? '`' : code;
  const names = { ctrl: 'Control', alt: 'Alt', shift: 'Shift', win: 'Super', meta: 'Super' };
  const mods = (Array.isArray(shortcut.mods) ? shortcut.mods : []).map((m) => names[m] || String(m));
  return [...mods, key].join('+');
}

/** Do two shortcuts (accelerators, or push-to-talk's { code, mods }) name the same keys? */
function sameShortcut(a, b, os = '') {
  const x = keysOf(typeof a === 'string' ? a : pttAccelerator(a), os);
  const y = keysOf(typeof b === 'string' ? b : pttAccelerator(b), os);
  return Boolean(x) && x === y;
}

/** Can a global shortcut be bound in this session at all? (Wayland: not through Electron; plan R13 adds commands.) */
function shortcutsUsable(platform) {
  if (!platform || platform.os === 'unknown') return false;
  return !(platform.os === 'linux' && platform.sessionType === 'wayland');
}

/**
 * One global shortcut, held only while its feature is on. `state.conflict` says why it is not held:
 *   'jarvis'       another Jarvis shortcut (emergency stop, gesture stop, push-to-talk) uses these keys
 *   'taken'        another app holds them (the system refused the registration)
 *   'unsupported'  this desktop gives apps no global shortcuts (Linux Wayland)
 */
class HotkeySlot {
  constructor({ globalShortcut, accelerator, onPress, platform, others = () => [], log = console }) {
    this._gs = globalShortcut;
    this._accelerator = accelerator;
    this._onPress = onPress;
    this._platform = platform || { os: 'unknown' };
    this._others = others;
    this._log = log;
    this._registered = false;
    this._conflict = null;
  }

  get state() {
    return { accelerator: this._accelerator, registered: this._registered, conflict: this._conflict };
  }

  sync(wanted) {
    if (!wanted) {
      if (this._registered) { try { this._gs?.unregister(this._accelerator); } catch { /* already gone */ } }
      this._registered = false;
      this._conflict = null;
      return this.state;
    }
    if (this._registered) return this.state;
    if (!shortcutsUsable(this._platform)) { this._conflict = 'unsupported'; return this.state; }
    let others = [];
    try { others = (this._others() || []).filter(Boolean); } catch { others = []; }
    if (others.some((o) => sameShortcut(o, this._accelerator, this._platform.os))) { this._conflict = 'jarvis'; return this.state; }
    let ok = false;
    try { ok = Boolean(this._gs?.register(this._accelerator, () => { try { this._onPress(); } catch (err) { this._log.warn?.('[Ask] hotkey:', err?.message || err); } })); } catch (err) {
      this._log.warn?.(`[Ask] ${this._accelerator} could not be registered:`, err?.message || err);
    }
    this._registered = ok;
    this._conflict = ok ? null : 'taken';
    return this.state;
  }
}

// ── the switch file ──────────────────────────────────────────────────────────

function readOn(file) {
  if (!file) return false;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Boolean(raw && raw.on === true);
  } catch { return false; }
}

/** Throws when the file cannot be written (nothing changes then). */
function writeOn(file, on) {
  if (!file) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ on: on === true, updatedAt: Date.now() }));
  fs.renameSync(tmp, file);
}

// ── place ────────────────────────────────────────────────────────────────────

/**
 * Where a box of `size` goes beside `anchor` (a point: width and height 0; or a rect), inside
 * `area` (the screen's work area, DIP). Right of it first, then left, then below, then above;
 * beside a pointer it starts a little below the tip, so it never covers what the pointer is on.
 * With no room anywhere it is put inside the area over the anchor. Returns { x, y, width, height }.
 */
function placeBeside(anchor, size, area, gap = GAP) {
  const a = { x: num(anchor?.x), y: num(anchor?.y), width: Math.max(0, num(anchor?.width)), height: Math.max(0, num(anchor?.height)) };
  const box = { x: num(area?.x), y: num(area?.y), width: Math.max(1, num(area?.width)), height: Math.max(1, num(area?.height)) };
  const w = Math.round(clamp(num(size?.width), 1, box.width));
  const h = Math.round(clamp(num(size?.height), 1, box.height));
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  const fitY = (y) => Math.round(clamp(y, box.y, bottom - h));
  const fitX = (x) => Math.round(clamp(x, box.x, right - w));
  const top = a.width || a.height ? a.y : a.y + gap;
  if (a.x + a.width + gap + w <= right) return { x: Math.round(a.x + a.width + gap), y: fitY(top), width: w, height: h };
  if (a.x - gap - w >= box.x) return { x: Math.round(a.x - gap - w), y: fitY(top), width: w, height: h };
  if (a.y + a.height + gap + h <= bottom) return { x: fitX(a.x), y: Math.round(a.y + a.height + gap), width: w, height: h };
  if (a.y - gap - h >= box.y) return { x: fitX(a.x), y: Math.round(a.y - gap - h), width: w, height: h };
  return { x: fitX(a.x), y: fitY(a.y), width: w, height: h };
}

// ── relay to the main window's page ─────────────────────────────────────────

/**
 * One question at a time goes to the main window's page (`ask-relay:submit`), which sends it as
 * a typed message and answers with the reply as it grows (`ask-relay:answer`). A newer question
 * drops the older one: its later updates are ignored. No answer from the page within ACK_MS
 * (signed out, still starting) ends the question with `error: 'no_answer'`.
 */
class AskRelay {
  constructor({ getMainWindow, randomId = () => crypto.randomUUID(), setTimeout: later = setTimeout, clearTimeout: cancel = clearTimeout, ackMs = ACK_MS, log = console } = {}) {
    this._getMain = getMainWindow || (() => null);
    this._id = randomId;
    this._later = later;
    this._cancel = cancel;
    this._ackMs = ackMs;
    this._log = log;
    this.pending = null;
  }

  _main() {
    try {
      const win = this._getMain();
      return win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed?.() ? win : null;
    } catch { return null; }
  }

  /** Returns the question's id, or null when it could not be sent (`onUpdate` has been told why). */
  submit({ kind, text, areaId, voice, files, fresh } = {}, onUpdate = () => {}) {
    this.cancel();
    const win = this._main();
    if (!win) { onUpdate({ text: '', done: true, error: 'no_window' }); return null; }
    const id = this._id();
    const entry = { id, onUpdate, acked: false, timer: null };
    entry.timer = this._later(() => {
      if (this.pending !== entry || entry.acked) return;
      this.pending = null;
      onUpdate({ text: '', done: true, error: 'no_answer' });
    }, this._ackMs);
    entry.timer?.unref?.();
    this.pending = entry;
    try {
      win.webContents.send('ask-relay:submit', { id, kind: kind === 'area' || kind === 'cockpit' ? kind : 'cursor', text: String(text || '').slice(0, MAX_QUESTION), ...(areaId ? { areaId } : {}), ...(kind === 'cockpit' && files?.length ? { files } : {}), ...(kind === 'cockpit' && fresh ? { fresh: true } : {}), voice: voice === true });
    } catch (err) {
      this.cancel();
      onUpdate({ text: '', done: true, error: 'no_window' });
      this._log.warn?.('[Ask] the question did not reach the main window:', err?.message || err);
      return null;
    }
    return id;
  }

  /** `ask-relay:answer` from the page: taken only from the main window, and only for the question waiting. */
  answer(event, payload) {
    const win = this._main();
    if (!win || event?.sender !== win.webContents) return { ok: false, code: 'not_main' };
    const p = payload && typeof payload === 'object' ? payload : {};
    const entry = this.pending;
    if (!entry || typeof p.id !== 'string' || p.id !== entry.id) return { ok: false, code: 'not_waiting' };
    entry.acked = true;
    if (entry.timer) { this._cancel(entry.timer); entry.timer = null; }
    const update = {
      text: typeof p.text === 'string' ? p.text.slice(0, MAX_ANSWER) : '',
      done: p.done === true,
      ...(typeof p.error === 'string' && p.error ? { error: p.error.slice(0, 40) } : {}),
    };
    if (update.done) this.pending = null;
    try { entry.onUpdate(update); } catch { /* the box went away */ }
    return { ok: true };
  }

  /** Forget the waiting question (its box closed). The chat keeps it. */
  cancel() {
    const entry = this.pending;
    if (!entry) return;
    if (entry.timer) this._cancel(entry.timer);
    this.pending = null;
  }
}

// ── the box ──────────────────────────────────────────────────────────────────

/** What the box's page shows. `status`: idle (typing), waiting, answering, done, error. */
function freshState(mode, question = '', voice = false) {
  return { mode, question, answer: '', status: question || voice ? 'waiting' : 'idle', error: '', voice };
}

class CursorAsk {
  /**
   * @param {object} o
   *   userDataDir, loadPage(win, query, label), isLocked(), relay (AskRelay), platform ({ os, sessionType }),
   *   otherShortcuts() → Jarvis's other shortcuts; Electron's BrowserWindow, screen, globalShortcut
   *   (tests pass stand-ins); preload: the app's preload path.
   */
  constructor({ userDataDir, file, loadPage, isLocked = () => false, relay, BrowserWindow, screen, globalShortcut, platform, otherShortcuts, preload, title = 'Jarvis', log = console } = {}) {
    this.file = file || (userDataDir ? path.join(userDataDir, FILE_NAME) : '');
    this._loadPage = loadPage;
    this._isLocked = isLocked;
    this.relay = relay;
    this._BW = BrowserWindow;
    this._screen = screen;
    this._preload = preload;
    this._title = title;
    this._platform = platform || { os: 'unknown' };
    this._log = log;
    this.on = false;
    this.win = null;
    this.anchor = null;
    this.area = null;
    this.state = freshState('ask');
    this._loaded = false;
    this.slot = new HotkeySlot({ globalShortcut, accelerator: ACCELERATOR, onPress: () => this.openAtPointer(), platform: this._platform, others: otherShortcuts, log });
  }

  start() {
    this.on = readOn(this.file);
    this.slot.sync(this.on);
    return this.status();
  }

  status() {
    return { ok: true, on: this.on, open: Boolean(this.win), shortcut: this.slot.state };
  }

  set(on) {
    if (typeof on !== 'boolean') return { ok: false, code: 'bad_request', message: 'on: true or false' };
    let locked = false;
    try { locked = Boolean(this._isLocked()); } catch { locked = true; }
    if (locked) return { ok: false, code: 'locked', message: 'Jarvis is locked.' };
    try { writeOn(this.file, on); } catch (err) { return { ok: false, code: 'save_failed', message: String(err?.message || err).slice(0, 200) }; }
    this.on = on;
    this.slot.sync(on);
    if (!on) this.close();
    return this.status();
  }

  _locked() {
    try { return Boolean(this._isLocked()); } catch { return true; }
  }

  /** The hotkey: a box beside the pointer, ready for typing. */
  openAtPointer() {
    if (!this.on) return { ok: false, code: 'off' };
    if (this._locked()) return { ok: false, code: 'locked' };
    let point;
    let display;
    try {
      point = this._screen.getCursorScreenPoint();
      display = this._screen.getDisplayNearestPoint(point);
    } catch { return { ok: false, code: 'no_screen' }; }
    return this._open({ anchor: { x: point.x, y: point.y, width: 0, height: 0 }, area: display.workArea || display.bounds, state: freshState('ask'), height: HEIGHT_ASK });
  }

  /**
   * R2: the box beside a selected area (DIP rect), with its question already sent. R2's own
   * switch governs this, not R8's.
   */
  openForArea({ anchor, area, question, voice, areaId }) {
    if (this._locked()) return { ok: false, code: 'locked' };
    const opened = this._open({ anchor, area, state: freshState('area', question, voice), height: HEIGHT_ANSWER });
    if (!opened.ok) return opened;
    this.relay.submit({ kind: 'area', text: question, areaId, voice }, (u) => this._update(u));
    return { ok: true };
  }

  _open({ anchor, area, state, height }) {
    this.close();
    this.anchor = anchor;
    this.area = area;
    this.state = state;
    const bounds = placeBeside(anchor, { width: WIDTH, height }, area);
    let win;
    try {
      win = new this._BW({
        ...bounds,
        frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
        resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
        skipTaskbar: true, alwaysOnTop: true, show: false, title: this._title,
        webPreferences: require('./app-window-prefs').appWebPreferences({ preload: this._preload, spellcheck: true }),
      });
    } catch (err) {
      this._log.warn?.('[Ask] the box could not be opened:', err?.message || err);
      return { ok: false, code: 'no_window' };
    }
    this.win = win;
    this._loaded = false;
    try { win.setAlwaysOnTop(true, 'pop-up-menu'); } catch { /* a missing nicety */ }
    try { win.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); } catch { /* stand-in */ }
    try { win.webContents.on('will-navigate', (event) => event.preventDefault()); } catch { /* stand-in */ }
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      try { win.setBounds(bounds); win.show(); win.focus(); } catch { /* closed */ }
    });
    win.on('closed', () => {
      if (this.win !== win) return;
      this.win = null;
      this._loaded = false;
      this.relay?.cancel();
    });
    this._loadPage(win, '?mode=ask', 'ask box');
    return { ok: true };
  }

  _update(u) {
    const s = this.state;
    s.answer = typeof u.text === 'string' ? u.text : s.answer;
    s.error = u.error || '';
    s.status = u.error ? 'error' : u.done ? 'done' : s.answer ? 'answering' : 'waiting';
    this._push();
  }

  _push() {
    const win = this.win;
    if (!win || win.isDestroyed() || !this._loaded) return;
    try { win.webContents.send('ask-overlay:update', { ...this.state }); } catch { /* closing */ }
  }

  /** The box's page (`ask-overlay:page`). */
  fromPage(msg) {
    const m = msg && typeof msg === 'object' ? msg : {};
    if (m.type === 'ready') {
      this._loaded = true;
      return { ok: true, kind: 'bubble', state: { ...this.state }, shortcut: this.slot.state.accelerator };
    }
    if (m.type === 'close') { this.close(); return { ok: true }; }
    if (m.type === 'size') {
      const height = Math.round(clamp(num(m.height), HEIGHT_MIN, HEIGHT_MAX));
      if (this.win && !this.win.isDestroyed() && this.anchor && this.area) {
        try { this.win.setBounds(placeBeside(this.anchor, { width: WIDTH, height }, this.area)); } catch { /* closing */ }
      }
      return { ok: true, height };
    }
    if (m.type === 'ask') {
      const text = typeof m.text === 'string' ? m.text.trim().slice(0, MAX_QUESTION) : '';
      if (!text) return { ok: false, code: 'empty' };
      if (this._locked()) { this.close(); return { ok: false, code: 'locked' }; }
      this.state = { ...freshState(this.state.mode, text), mode: this.state.mode };
      this._push();
      const id = this.relay.submit({ kind: 'cursor', text }, (u) => this._update(u));
      return id ? { ok: true } : { ok: false, code: this.state.error || 'no_window' };
    }
    return { ok: false, code: 'bad_request' };
  }

  /** Esc, the close button, a lock or the switch going off. */
  close() {
    const win = this.win;
    this.win = null;
    this._loaded = false;
    this.relay?.cancel();
    if (win && !win.isDestroyed()) {
      // Hidden first: the system then hands the keyboard to the window that was in front before.
      try { win.hide(); } catch { /* */ }
      try { win.destroy(); } catch { /* */ }
    }
  }

  handleLock() { this.close(); }

  shutdown() {
    this.close();
    this.slot.sync(false);
  }
}

/**
 * The channels both features share:
 *   ask-cursor:get                 → { ok, on, open, shortcut: { accelerator, registered, conflict } }
 *   ask-cursor:set   { on }        → the same, or { ok: false, code }
 *   ask-overlay:page { type, ... } → the selection window's or the box's page (by sender)
 *   ask-relay:answer { id, text, done, error? } → from the main window's page only
 */
function registerAskIpc({ ipcMain, relay, cursorAsk, areaSelect }) {
  ipcMain.handle('ask-cursor:get', () => cursorAsk.status());
  ipcMain.handle('ask-cursor:set', (_event, raw) => cursorAsk.set(raw && typeof raw === 'object' ? raw.on : undefined));
  ipcMain.handle('ask-relay:answer', (event, payload) => relay.answer(event, payload));
  ipcMain.handle('ask-overlay:page', (event, msg) => {
    const from = event?.sender;
    if (areaSelect?.win && !areaSelect.win.isDestroyed() && from === areaSelect.win.webContents) return areaSelect.fromPage(msg);
    if (cursorAsk?.win && !cursorAsk.win.isDestroyed() && from === cursorAsk.win.webContents) return cursorAsk.fromPage(msg);
    return { ok: false, code: 'not_overlay' };
  });
}

module.exports = {
  CursorAsk, AskRelay, HotkeySlot, registerAskIpc,
  placeBeside, keysOf, pttAccelerator, sameShortcut, shortcutsUsable, readOn, writeOn, freshState,
  ACCELERATOR, FILE_NAME, WIDTH, HEIGHT_ASK, HEIGHT_ANSWER, HEIGHT_MIN, HEIGHT_MAX, GAP, ACK_MS,
};

'use strict';
// ═══════════════════════════════════════════════════════════════════════════
//  Answer cards (plan R5, docs/ROAMIES_IDEAS_PLAN.md): a small floating card beside the
//  floating orb or the mouse, for an answer that reads better as a table, a bar chart,
//  a timeline, a flowchart or a short quiz. Off by default (Settings > Interface).
//
//  The brain's `show_card` tool (src/renderer/services/tools/cards.ts) sends DATA only. It is
//  checked here against a strict schema (answer-cards-schema.js) before any window opens, and
//  the card window's page (src/renderer/features/cards) draws it with the app's own components.
//  No HTML, script or style from the model is ever shown. Data that fails the check opens
//  nothing: the tool tells the brain to answer in plain words instead.
//
//  A card never takes the keyboard from the app the user is in: its window is not focusable
//  and is only ever shown with showInactive(). Pin keeps a card until the user closes it;
//  an unpinned card goes away by itself after a while, or when the next card comes.
//
//  The window exists only while its card shows: a hidden window left behind would keep the app
//  from quitting when its last real window closes. Face Lock or the PC's own lock closes all cards.
// ═══════════════════════════════════════════════════════════════════════════

const fs = require('fs');
const path = require('path');
const { validateCard, cardText, cardCsv, CSV_KINDS } = require('./answer-cards-schema');

const PRELOAD = path.join(__dirname, '..', 'preload.js');
const PREFS_FILE = 'answer-cards.json';
const DEFAULT_PREFS = Object.freeze({ enabled: false });

// First values, not measured: tune after the owner has tried them.
const SIZE = Object.freeze({ small: { width: 380, height: 300 }, large: { width: 640, height: 500 } });
/** Space between the orb (or the pointer) and the card, in DIP. */
const GAP = 16;
/** A new card moves down this far for each pinned card, so it does not land exactly on one. */
const STACK = 28;
/** An unpinned card closes by itself after this long without the user touching it. */
const LIVE_MS = 90_000;
/**
 * While the pointer is inside an unpinned card its own end waits; this is only the outer limit,
 * in case the page's "the pointer left" never arrives (each move inside the card starts it again).
 */
const HOLD_MS = 10 * 60_000;
/** At most this many pinned cards at a time (one more, unpinned, can show beside them). */
const MAX_PINNED = 3;

const ACTIONS = new Set(['pin', 'unpin', 'enlarge', 'shrink', 'close', 'copy-text', 'copy-csv', 'hover', 'leave']);
const ID = /^c[0-9]{1,9}$/;

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));

const validRect = (r) => Boolean(r) && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0;

/**
 * Where a card of `size` goes (pure; DIP). `orb`: the floating window's bounds when it is on
 * screen, else null; `cursor`: the pointer; `area`: the work area of the screen it goes on;
 * `stack`: how many pinned cards are already up.
 *
 * Beside the orb: to its right, else to its left, else below it. Beside the pointer: below-right
 * of it, flipped left / up where the screen ends, so the card never covers the point the pointer
 * is on (unless the screen is smaller than the card). Always inside the work area.
 */
function placeCard({ size, orb, cursor, area, stack = 0 }) {
  const { width, height } = size;
  const right = area.x + area.width;
  const bottom = area.y + area.height;
  let x;
  let y;
  let anchor;
  if (validRect(orb)) {
    anchor = 'orb';
    y = orb.y + GAP + stack * STACK;
    if (orb.x + orb.width + GAP + width <= right) x = orb.x + orb.width + GAP;
    else if (orb.x - GAP - width >= area.x) x = orb.x - GAP - width;
    else {
      x = orb.x + (orb.width - width) / 2;
      y = orb.y + orb.height + GAP + stack * STACK;
    }
  } else {
    anchor = 'mouse';
    const p = cursor && Number.isFinite(cursor.x) && Number.isFinite(cursor.y) ? cursor : { x: area.x + area.width / 2, y: area.y + area.height / 2 };
    x = p.x + GAP;
    if (x + width > right) x = p.x - GAP - width;
    y = p.y + GAP + stack * STACK;
    if (y + height > bottom) y = p.y - GAP - height - stack * STACK;
  }
  return {
    anchor,
    x: Math.round(clamp(x, area.x, right - width)),
    y: Math.round(clamp(y, area.y, bottom - height)),
    width,
    height,
  };
}

class AnswerCards {
  /**
   * @param {object} o
   * @param {string} o.userDataDir
   * @param {(win: object, query: string, label: string) => void} o.loadPage  main.js: loads the app page in a window
   * @param {() => boolean} [o.isLocked]       Face Lock locked or signed out: nothing shows
   * @param {() => object|null} [o.orbBounds]   the floating window's bounds while it is on screen, else null
   * @param {(event: object) => boolean} [o.isMainSender]  the main window asked (show, settings)
   * @param {object} [o.deps]  Electron's own by default; tests pass stand-ins:
   *   { BrowserWindow, screen, clipboard, ipcMain, setTimeout, clearTimeout }
   */
  constructor({ userDataDir, loadPage, isLocked, orbBounds, isMainSender, deps = {} }) {
    this.file = path.join(userDataDir, PREFS_FILE);
    this.loadPage = typeof loadPage === 'function' ? loadPage : () => {};
    this.isLocked = typeof isLocked === 'function' ? isLocked : () => false;
    this.orbBounds = typeof orbBounds === 'function' ? orbBounds : () => null;
    this.isMainSender = typeof isMainSender === 'function' ? isMainSender : () => false;
    this._deps = deps;
    this.prefs = this._load();
    /** id → { id, card, win, pinned, large, timer } */
    this.cards = new Map();
    this.nextId = 1;
    this.registered = false;
  }

  _electron() {
    if (this._deps.BrowserWindow && this._deps.screen) return this._deps;
    const electron = require('electron');
    return { BrowserWindow: electron.BrowserWindow, screen: electron.screen, clipboard: electron.clipboard, ipcMain: electron.ipcMain, ...this._deps };
  }

  _later(fn, ms) {
    const timer = (this._deps.setTimeout || setTimeout)(fn, ms);
    timer?.unref?.();
    return timer;
  }

  _cancel(timer) {
    if (timer) (this._deps.clearTimeout || clearTimeout)(timer);
  }

  _locked() {
    try { return Boolean(this.isLocked()); } catch { return true; }
  }

  // ── Setting ───────────────────────────────────────────────────────────────

  _load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return { enabled: raw?.enabled === true };
    } catch {
      return { ...DEFAULT_PREFS };
    }
  }

  _save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.prefs, null, 2));
      fs.renameSync(tmp, this.file);
      return true;
    } catch (err) {
      console.warn('[AnswerCards] the setting could not be saved:', err?.message || err);
      return false;
    }
  }

  /** Are answer cards on? (tool-availability.js offers `show_card` only then.) */
  enabled() {
    return this.prefs.enabled === true;
  }

  getSettings() {
    return { ok: true, enabled: this.enabled() };
  }

  setSettings(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.enabled !== 'boolean') return { ok: false, code: 'bad_request', message: 'enabled must be true or false' };
    const before = this.prefs.enabled;
    this.prefs = { ...this.prefs, enabled: raw.enabled };
    if (!this._save()) {
      this.prefs = { ...this.prefs, enabled: before };
      return { ok: false, code: 'save_failed', message: 'The setting could not be saved.' };
    }
    if (!raw.enabled) this.closeAll();
    return this.getSettings();
  }

  // ── Cards ─────────────────────────────────────────────────────────────────

  _pinnedCount() {
    let n = 0;
    for (const entry of this.cards.values()) if (entry.pinned) n += 1;
    return n;
  }

  _where(size) {
    const { screen } = this._electron();
    let orb = null;
    try { orb = this.orbBounds(); } catch { orb = null; }
    let cursor = null;
    try { cursor = screen.getCursorScreenPoint(); } catch { cursor = null; }
    let display;
    try {
      display = validRect(orb) ? screen.getDisplayMatching(orb) : cursor ? screen.getDisplayNearestPoint(cursor) : screen.getPrimaryDisplay();
    } catch {
      display = null;
    }
    if (!display) {
      try { display = screen.getPrimaryDisplay(); } catch { display = null; }
    }
    const area = display?.workArea || display?.bounds || { x: 0, y: 0, width: 1280, height: 720 };
    return placeCard({ size, orb: validRect(orb) ? orb : null, cursor, area, stack: this._pinnedCount() });
  }

  /**
   * Show one card. `raw`: `{ kind, title, note?, data }` from the brain.
   * → `{ ok: true, id, anchor }` | `{ ok: false, code: 'off' | 'locked' | 'invalid' | 'failed', message }`
   */
  show(raw) {
    if (!this.enabled()) return { ok: false, code: 'off', message: 'Answer cards are turned off in Settings.' };
    if (this._locked()) return { ok: false, code: 'locked', message: 'Jarvis is locked.' };
    const checked = validateCard(raw);
    if (!checked.ok) return { ok: false, code: 'invalid', message: checked.error };

    // The next card takes the place of the unpinned one; pinned cards stay.
    for (const entry of [...this.cards.values()]) if (!entry.pinned) this._close(entry.id);

    const { BrowserWindow } = this._electron();
    const id = `c${this.nextId}`;
    this.nextId = this.nextId >= 999_999_999 ? 1 : this.nextId + 1;
    const place = this._where(SIZE.small);
    let win;
    try {
      win = new BrowserWindow({
        x: place.x,
        y: place.y,
        width: place.width,
        height: place.height,
        show: false,
        frame: false,
        transparent: true,
        backgroundColor: '#00000000',
        hasShadow: false,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        // Never takes the keyboard from the app the user is in (Windows: WS_EX_NOACTIVATE).
        focusable: false,
        title: 'Answer card',
        webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
      });
    } catch (err) {
      console.warn('[AnswerCards] the card window was not created:', err?.message || err);
      return { ok: false, code: 'failed', message: 'The card window could not be opened.' };
    }
    const entry = { id, card: checked.card, win, pinned: false, large: false, hovering: false, timer: null };
    this.cards.set(id, entry);
    try { win.setAlwaysOnTop(true, 'floating'); } catch { /* a missing nicety */ }
    try {
      win.webContents?.setWindowOpenHandler?.(() => ({ action: 'deny' }));
      win.webContents?.on?.('will-navigate', (event) => event.preventDefault());
    } catch { /* tests */ }
    win.once?.('ready-to-show', () => {
      try { if (!win.isDestroyed()) win.showInactive(); } catch { /* closed */ }
    });
    win.on?.('closed', () => {
      const now = this.cards.get(id);
      if (now && now.win === win) {
        this._cancel(now.timer);
        this.cards.delete(id);
      }
    });
    this.loadPage(win, `?mode=card&id=${id}`, 'answer card');
    this._arm(entry);
    return { ok: true, id, anchor: place.anchor };
  }

  /** (Re)start an unpinned card's own end: LIVE_MS, or only the outer HOLD_MS while the pointer is inside. */
  _arm(entry) {
    this._cancel(entry.timer);
    entry.timer = entry.pinned ? null : this._later(() => { entry.timer = null; this._close(entry.id); }, entry.hovering ? HOLD_MS : LIVE_MS);
  }

  _state(entry) {
    return { ok: true, id: entry.id, card: entry.card, pinned: entry.pinned, large: entry.large, csv: CSV_KINDS.includes(entry.card.kind), pinFull: !entry.pinned && this._pinnedCount() >= MAX_PINNED };
  }

  /** The card a card window shows (its page asks once it has loaded). */
  get(id) {
    const entry = typeof id === 'string' && ID.test(id) ? this.cards.get(id) : null;
    if (!entry) return { ok: false, code: 'not_found', message: 'That card is closed.' };
    return this._state(entry);
  }

  _resize(entry, large) {
    const { screen } = this._electron();
    const size = large ? SIZE.large : SIZE.small;
    try {
      const now = entry.win.getBounds();
      const display = screen.getDisplayMatching(now);
      const area = display?.workArea || display?.bounds;
      const x = area ? clamp(now.x, area.x, area.x + area.width - size.width) : now.x;
      const y = area ? clamp(now.y, area.y, area.y + area.height - size.height) : now.y;
      entry.win.setBounds({ x: Math.round(x), y: Math.round(y), width: size.width, height: size.height });
    } catch { /* the card keeps its size */ }
    entry.large = large;
  }

  _copy(text) {
    const { clipboard } = this._electron();
    try {
      clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * One button on a card: pin, unpin, enlarge, shrink, close, copy-text, copy-csv; or the pointer:
   * hover (it is inside the card, or moved there), leave (it went out).
   */
  action(id, action) {
    const entry = typeof id === 'string' && ID.test(id) ? this.cards.get(id) : null;
    if (!entry) return { ok: false, code: 'not_found', message: 'That card is closed.' };
    if (!ACTIONS.has(action)) return { ok: false, code: 'bad_request', message: 'unknown action' };
    if (this._locked()) {
      this.closeAll();
      return { ok: false, code: 'locked', message: 'Jarvis is locked.' };
    }
    switch (action) {
      case 'close':
        this._close(id);
        return { ok: true, id, closed: true };
      case 'pin':
        if (!entry.pinned && this._pinnedCount() >= MAX_PINNED) return { ok: false, code: 'pin_limit', message: `At most ${MAX_PINNED} cards can be pinned.` };
        entry.pinned = true;
        break;
      case 'unpin':
        entry.pinned = false;
        break;
      case 'enlarge':
        this._resize(entry, true);
        break;
      case 'shrink':
        this._resize(entry, false);
        break;
      case 'copy-text':
        if (!this._copy(cardText(entry.card))) return { ok: false, code: 'failed', message: 'The clipboard could not be written.' };
        break;
      case 'copy-csv': {
        const csv = cardCsv(entry.card);
        if (csv === null) return { ok: false, code: 'no_csv', message: 'This card has no rows to copy as CSV.' };
        if (!this._copy(csv)) return { ok: false, code: 'failed', message: 'The clipboard could not be written.' };
        break;
      }
      case 'hover':
        entry.hovering = true; // the user is in it: it does not close under the pointer
        break;
      case 'leave':
        entry.hovering = false; // the full wait starts again from now
        break;
      default:
        break;
    }
    this._arm(entry);
    return this._state(entry);
  }

  _close(id) {
    const entry = this.cards.get(id);
    if (!entry) return;
    this.cards.delete(id);
    this._cancel(entry.timer);
    try { if (!entry.win.isDestroyed()) entry.win.destroy(); } catch { /* gone */ }
  }

  /** Take every card down now (setting off, lock, sign-out, quit). */
  closeAll() {
    for (const id of [...this.cards.keys()]) this._close(id);
  }

  /** Close every card when Face Lock locks or the PC locks. */
  watchLock({ faceLock, powerMonitor } = {}) {
    try { faceLock?.onChange?.((state) => { if (state?.type === 'locked') this.closeAll(); }); } catch { /* optional */ }
    try { powerMonitor?.on?.('lock-screen', () => this.closeAll()); } catch { /* optional */ }
  }

  /** The window that sent this event is this card's own window. */
  _fromCard(event, id) {
    const entry = typeof id === 'string' && ID.test(id) ? this.cards.get(id) : null;
    try { return Boolean(entry && event?.sender && !entry.win.isDestroyed() && event.sender === entry.win.webContents); } catch { return false; }
  }

  /**
   * cards:show          { kind, title, note?, data }  → { ok, id, anchor } | Failure   (main window only)
   * cards:get           { id }                        → { ok, id, card, pinned, large, csv, pinFull } | Failure   (that card's window only)
   * cards:action        { id, action }                → the same | { ok, id, closed } | Failure   (that card's window only)
   * cards:get-settings                                → { ok, enabled }
   * cards:set-settings  { enabled }                   → { ok, enabled } | Failure   (main window only)
   */
  registerIpc(ipcMain = this._electron().ipcMain) {
    if (this.registered || !ipcMain) return;
    this.registered = true;
    const NOT_ALLOWED = { ok: false, code: 'not_allowed', message: 'Not from this window.' };
    const idOf = (raw) => (raw && typeof raw === 'object' && typeof raw.id === 'string' ? raw.id : '');
    ipcMain.handle('cards:show', (event, raw) => (this.isMainSender(event) ? this.show(raw) : NOT_ALLOWED));
    ipcMain.handle('cards:get', (event, raw) => (this._fromCard(event, idOf(raw)) ? this.get(idOf(raw)) : NOT_ALLOWED));
    ipcMain.handle('cards:action', (event, raw) => {
      const id = idOf(raw);
      if (!this._fromCard(event, id)) return NOT_ALLOWED;
      return this.action(id, raw && typeof raw.action === 'string' ? raw.action : '');
    });
    ipcMain.handle('cards:get-settings', () => this.getSettings());
    ipcMain.handle('cards:set-settings', (event, raw) => (this.isMainSender(event) ? this.setSettings(raw) : NOT_ALLOWED));
  }

  shutdown() {
    this.closeAll();
  }
}

/** The brain's tool that shows a card (src/renderer/services/tools/cards.ts). */
const CARD_TOOL = 'show_card';

/**
 * Plan S6's list of tools left out of a conversation (tool-availability.js), plus `show_card`
 * while answer cards are off or the service did not start. Returns the same set.
 */
function withCardTools(unavailable, cards) {
  const out = unavailable instanceof Set ? unavailable : new Set();
  let on = false;
  try { on = Boolean(cards && cards.enabled() === true); } catch { on = false; }
  if (!on) out.add(CARD_TOOL);
  return out;
}

module.exports = { AnswerCards, placeCard, withCardTools, CARD_TOOL, SIZE, GAP, STACK, LIVE_MS, HOLD_MS, MAX_PINNED, PREFS_FILE };

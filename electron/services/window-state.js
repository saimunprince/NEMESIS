// Where the main window was, kept between runs.
//
// The window's place, size and "maximised" are written to a small file and used at the next start.
// A PC can have several screens, and they change between runs (a monitor unplugged, a laptop
// undocked, the primary screen changed), so a saved place is never trusted as it is: it is checked
// against the screens that exist NOW. Electron does not do this itself; a window asked to open at
// a place no screen covers opens there, out of sight.
//
//   - The window goes back to the screen it was on (the one that holds most of it).
//   - It is pulled fully inside that screen's work area (the part without the taskbar), and made
//     smaller if that screen is smaller than the window was.
//   - If no screen covers enough of the saved place, it opens centred on the primary screen.
//
// All sizes are Electron's DIP, the same unit BrowserWindow and screen use, so screens left of or
// above the primary (negative x / y) and screens with different scale factors need nothing extra.
//
// The maths (fitToDisplays) uses no Electron, so it is tested alone: tests/node/monitors-window-state.test.js.

'use strict';

const fs = require('fs');
const path = require('path');
const { writeAtomic } = require('./atomic-write');

const SAVE_DELAY_MS = 400;
/** This much of the saved window must be on a screen for the window to go back there. */
const MIN_VISIBLE = { width: 120, height: 60 };

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/** The file's content as a state, or null when it is missing, broken or makes no sense. */
function cleanState(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const { x, y, width, height } = raw;
  if (![x, y, width, height].every(finite) || width < 1 || height < 1) return null;
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height), maximized: raw.maximized === true };
}

function overlap(a, b) {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? { width, height, area: width * height } : { width: 0, height: 0, area: 0 };
}

const areaOf = (display) => (display && (display.workArea || display.bounds)) || null;

/**
 * Where the window opens.
 *
 * @param {{x:number,y:number,width:number,height:number,maximized?:boolean}|null} saved
 * @param {Array<{id?:any, bounds?:object, workArea?:object}>} displays  the screens that exist now
 * @param {any} primaryId
 * @param {{width:number,height:number,minWidth?:number,minHeight?:number}} defaults
 * @returns {{ bounds: {x:number,y:number,width:number,height:number}, maximized: boolean, restored: boolean }}
 *   restored = the window is back on the screen it was on; false = centred on the primary screen.
 */
function fitToDisplays(saved, displays, primaryId, defaults) {
  const list = (Array.isArray(displays) ? displays : []).filter((d) => {
    const a = areaOf(d);
    return a && [a.x, a.y, a.width, a.height].every(finite) && a.width > 0 && a.height > 0;
  });
  const minWidth = defaults.minWidth || 1;
  const minHeight = defaults.minHeight || 1;
  const state = cleanState(saved);
  const want = {
    width: Math.max(minWidth, state ? state.width : defaults.width),
    height: Math.max(minHeight, state ? state.height : defaults.height),
  };
  if (list.length === 0) return { bounds: { x: 0, y: 0, ...want }, maximized: Boolean(state && state.maximized), restored: false };

  const primary = list.find((d) => d.id === primaryId) || list[0];
  let home = null;
  if (state) {
    let best = { area: 0 };
    for (const d of list) {
      const o = overlap(state, areaOf(d));
      if (o.area > best.area) { best = o; home = d; }
    }
    // A sliver left on a screen is not "the window is there": the user could not grab it.
    if (!home || best.width < Math.min(MIN_VISIBLE.width, state.width) || best.height < Math.min(MIN_VISIBLE.height, state.height)) home = null;
  }

  const area = areaOf(home || primary);
  // Never larger than the screen, never smaller than the window's own minimum (Electron enforces
  // the minimum anyway; on a screen narrower than it the window starts at the left edge).
  const width = Math.max(minWidth, Math.min(want.width, area.width));
  const height = Math.max(minHeight, Math.min(want.height, area.height));
  const bounds = home
    ? { x: clamp(state.x, area.x, area.x + area.width - width), y: clamp(state.y, area.y, area.y + area.height - height), width, height }
    : {
      x: Math.max(area.x, Math.round(area.x + (area.width - width) / 2)),
      y: Math.max(area.y, Math.round(area.y + (area.height - height) / 2)),
      width,
      height,
    };
  return { bounds, maximized: Boolean(state && state.maximized), restored: Boolean(home) };
}

function readState(file) {
  try { return cleanState(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { return null; }
}

function writeState(file, state) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeAtomic(file, JSON.stringify(state));
    return true;
  } catch (err) {
    console.warn('[WindowState] could not save the window place:', err.message);
    return false;
  }
}

/**
 * The place for a new main window: pass `bounds` to `new BrowserWindow({ ...bounds })`.
 *
 * @param {{ file: string, screen: { getAllDisplays: Function, getPrimaryDisplay: Function }, defaults: object }} o
 */
function restoreWindowState({ file, screen, defaults }) {
  let displays = [];
  let primaryId;
  try {
    displays = screen.getAllDisplays();
    primaryId = screen.getPrimaryDisplay().id;
  } catch { /* no screen list: the window opens at the default size, top left */ }
  return fitToDisplays(readState(file), displays, primaryId, defaults);
}

/**
 * Keep the file up to date while the window lives, and bring back "maximised".
 *
 * The saved place is always the window's normal (not maximised, not minimised) place, so closing a
 * maximised window and opening it again gives a maximised window on the same screen, which goes
 * back to its old size when un-maximised.
 *
 * @param {object} win  BrowserWindow
 * @param {{ file: string, maximized?: boolean, delayMs?: number }} o  maximized: from restoreWindowState
 * @returns {{ save: () => void }}
 */
function trackWindowState(win, { file, maximized = false, delayMs = SAVE_DELAY_MS, lent = () => false }) {
  let timer = null;
  // Until the saved "maximised" has been applied, the file keeps saying so (a hidden start that is
  // closed before the window was ever shown must not forget it).
  let pendingMaximize = Boolean(maximized);
  // A minimised window does not say whether it was maximised before: remember it from the events.
  let wasMaximized = false;

  const snapshot = () => {
    if (!win || win.isDestroyed()) return null;
    const b = typeof win.getNormalBounds === 'function' ? win.getNormalBounds() : win.getBounds();
    const minimized = typeof win.isMinimized === 'function' && win.isMinimized();
    return cleanState({ ...b, maximized: pendingMaximize || (minimized ? wasMaximized : win.isMaximized()) });
  };
  const save = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    // A full-screen window's place is the whole screen: not a place worth keeping.
    // Nor is the place it stands in while a page of it is shown inside the cockpit (cockpit-pages.js).
    try { if (win.isDestroyed() || win.isFullScreen() || lent()) return; } catch { return; }
    const state = snapshot();
    if (state) writeState(file, state);
  };
  const later = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(save, delayMs);
    timer.unref?.();
  };

  win.on('maximize', () => { wasMaximized = true; });
  win.on('unmaximize', () => { wasMaximized = false; });
  for (const ev of ['resize', 'move', 'maximize', 'unmaximize']) win.on(ev, later);
  win.on('close', save);
  win.on('closed', () => { if (timer) { clearTimeout(timer); timer = null; } });

  if (pendingMaximize) {
    // maximize() shows a hidden window, so it waits for the first real show (a quiet start keeps
    // the window hidden until the user opens it).
    const apply = () => {
      if (win.isDestroyed()) return;
      pendingMaximize = false;
      try { win.maximize(); } catch { /* window going away */ }
    };
    if (win.isVisible()) apply();
    else win.once('show', apply);
  }
  return { save };
}

/**
 * A place for a side window (an info panel, the in-app browser): centred on the screen `win` is on.
 * Without a place Electron opens every new window on the primary screen, also when Jarvis is on
 * another one. Returns {} when that screen cannot be read, which leaves the choice to Electron.
 *
 * @returns {{x?:number,y?:number,width?:number,height?:number}}  spread into the BrowserWindow options
 */
function besideWindow(win, screen, { width, height }) {
  try {
    if (!win || win.isDestroyed()) return {};
    const area = areaOf(screen.getDisplayMatching(win.getBounds()));
    if (!area) return {};
    const w = Math.min(width, area.width);
    const h = Math.min(height, area.height);
    return { x: Math.round(area.x + (area.width - w) / 2), y: Math.round(area.y + (area.height - h) / 2), width: w, height: h };
  } catch {
    return {};
  }
}

module.exports = { fitToDisplays, restoreWindowState, trackWindowState, besideWindow, readState, writeState, cleanState, MIN_VISIBLE };

'use strict';
/**
 * Jarvis's full pages inside the cockpit (services/cockpit-ui.js): Notes, Memory, Settings and the rest.
 *
 * They are not drawn twice. The main window itself, which goes on holding the conversation, stands exactly in the place the cockpit
 * keeps free, shows one page without its top strip, and goes back to its own place and size when the page is closed. So a key, a PIN
 * or a Yes is still only ever typed or pressed in Jarvis's own window.
 */
const PAGES = Object.freeze(['visual', 'notes', 'todos', 'routines', 'memory', 'skills', 'character', 'world', 'status', 'settings']);
/** The narrowest the pages are laid out for; a smaller place is met by drawing them smaller. */
const LAID_OUT = 1120;
const LEAST = 0.6;

const { showWindowButtons } = require('../platform/window-chrome');

/** @param {object} o  main() → the main window or null; origin() → where the cockpit's window stands on the screen */
function createCockpitPages({ main, origin = () => ({ x: 0, y: 0 }), buttons = showWindowButtons, later = setTimeout, log = console }) {
  let kept = null;      // the main window's own place while it is lent
  let shown = '';
  let going = null;     // one page is often closed for the next: the window waits a moment before it goes back
  const win = () => { const w = main(); return w && !w.isDestroyed() ? w : null; };
  const tell = (w, data) => { try { w.webContents.send('cockpit:page', data); } catch { /* its page is loading */ } };

  function open(id, section = '', colour = '') {
    const w = win();
    if (!w) throw new Error('no window');
    if (!PAGES.includes(id)) throw new Error('no such page');
    clearTimeout(going); going = null;
    if (!kept) {
      const [minWidth, minHeight] = w.getMinimumSize();
      kept = { bounds: w.getNormalBounds(), maximized: w.isMaximized(), minWidth, minHeight };
      w.hide();
      try { buttons(w, false); } catch (err) { log.warn('[Cockpit] window buttons:', err?.message || err); }
    }
    shown = id;
    tell(w, { page: id, section, colour: /^#[0-9a-f]{6}$/i.test(colour) ? colour : '' });
  }
  /** `rect` in the cockpit window's pixels; null hides the page for as long as something of the cockpit's lies over it. */
  function place(id, rect) {
    const w = win();
    if (!w || !kept || id !== shown) return;
    if (!rect) { w.hide(); return; }
    const o = origin();
    if (w.isMinimized()) w.restore();
    if (w.isMaximized()) w.unmaximize();
    w.setMinimumSize(320, 240);
    w.setBounds({ x: Math.round(o.x + rect.x), y: Math.round(o.y + rect.y), width: Math.round(rect.width), height: Math.round(rect.height) });
    w.webContents.setZoomFactor(Math.min(1, Math.max(LEAST, rect.width / LAID_OUT)));
    w.setAlwaysOnTop(true, 'screen-saver', 1);
    w.showInactive();
    w.moveTop();
  }
  /** The window has its own place, size and top strip again. `away`: put it down as well. */
  function release(away = true) {
    clearTimeout(going); going = null;
    const w = win(); const k = kept;
    kept = null; shown = '';
    if (!w || !k) return;
    try {
      w.hide(); tell(w, { page: null }); buttons(w, true);
      w.setAlwaysOnTop(false); w.webContents.setZoomFactor(1);
      w.setMinimumSize(k.minWidth, k.minHeight); w.setBounds(k.bounds);
      if (k.maximized) w.maximize();
      if (away) w.minimize();
    } catch (err) { log.warn('[Cockpit] the window could not go back:', err?.message || err); }
  }
  /** For a question only this window may answer: over the cockpit, until the owner turns to something else. */
  function front() {
    release(false);
    const w = win();
    if (!w) return;
    if (w.isMinimized()) w.restore();
    w.setAlwaysOnTop(true, 'screen-saver', 1); w.show(); w.focus();
    w.once('blur', () => { if (!w.isDestroyed() && !kept) w.setAlwaysOnTop(false); });
  }
  function close(id) {
    if (id && id !== shown) return;
    const w = win(); if (w && kept) w.hide();
    clearTimeout(going); going = later(() => release(), 160);
  }
  return { open, place, close, release, front, lent: () => Boolean(kept), shown: () => shown };
}

module.exports = { createCockpitPages, PAGES, LAID_OUT };

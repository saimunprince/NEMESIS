'use strict';
/**
 * Jarvis's full pages inside the cockpit (services/cockpit-ui.js): Notes, Memory, Settings and the rest.
 *
 * They are not drawn twice. The main window itself, which goes on holding the conversation, stands exactly in the place the cockpit
 * keeps free, shows one page without its top strip, and goes back to its own place and size when the page is closed. So a key, a PIN
 * or a Yes is still only ever typed or pressed in Jarvis's own window.
 */
const list = (group, rows) => rows.trim().split(/\s+/).map((r) => { const [id, icon] = r.split(':'); return { id, icon, group }; });
/** Everything of Jarvis's own that can stand there, in the groups and the order it is offered. `a.b` is part b of a (App.tsx, cockpit:page). */
const PLACES = Object.freeze([
  ...list('daily', 'notes:text todos:tick routines:clock memory:memory world:cloud desk.work:list'),
  ...list('jarvis', 'character:chat skills:package status:processor self:ring menu.aware:target menu.desktop:window desk.system:drive desk.console:code dialog.voice:mic dialog.billing:number dialog.feedback:mail'),
  ...list('hub', 'visual:layout visual.tasks:tick visual.files:folder visual.browser:window visual.map:network visual.research:target visual.monitoring:processor visual.visual:picture'),
  ...list('settings', `settings:settings settings.keys:link settings.brain:processor settings.memory:memory settings.voice:mic settings.gesture:target
    settings.safety:tick settings.facelock:ring settings.people:phone settings.notify:bell settings.startup:action settings.interface:layout settings.devices:drive settings.teach:video
    settings.profile:text settings.account:cloud settings.billing:number settings.mail:mail settings.home:app settings.map:network settings.connectors:link settings.phone:phone settings.about:page`),
]);
const PAGES = Object.freeze(PLACES.map((p) => p.id));
/** The narrowest the pages are laid out for; a smaller place is met by drawing them smaller. */
const LAID_OUT = 1120;
const LEAST = 0.6;

const { current } = require('../platform');
const { showWindowButtons } = require('../platform/window-chrome');

/** @param {object} o  main() → the main window or null; origin() → where the cockpit's window stands on the screen; area() → the free part of that monitor;
 *  over(w, seat) and gone(w, home) → COSMIC only, in cockpit-ui.js: over the cockpit (answers where it then stands), and away again (true: COSMIC) */
function createCockpitPages({ main, origin = () => ({ x: 0, y: 0 }), area = () => null, buttons = showWindowButtons, later = setTimeout, over = () => {}, gone = () => {}, os = current().os, log = console }) {
  let kept = null;      // the main window's own place while it is lent
  let shown = '';
  let asked = false;    // brought over the cockpit for a question, and not there before
  let rising = null;    // Linux: it was minimised and is coming back; the place asked for meanwhile
  let fresh = false;    // a page was just opened and has not been shown in its place yet
  let extra = [0, 0]; let seated = false; let want = '';   // COSMIC: how much larger a window already shown comes out than it was asked for
  let going = null;     // one page is often closed for the next: the window waits a moment before it goes back
  const win = () => { const w = main(); return w && !w.isDestroyed() ? w : null; };
  const tell = (w, data) => { try { w.webContents.send('cockpit:page', data); } catch { /* its page is loading */ } };

  /** Windows draws an edge and round corners on every window; one with a shape of its own has neither. An empty shape gives them back. */
  const bare = (w, shape) => { if (os !== 'windows') return; try { w.setShape(shape); } catch (err) { log.warn('[Cockpit] window edge:', err?.message || err); } };

  function open(id, section = '', colour = '') {
    const w = win();
    if (!w) throw new Error('no window');
    if (!PAGES.includes(id)) throw new Error('no such page');
    clearTimeout(going); going = null;
    if (!kept) {
      const [minWidth, minHeight] = w.getMinimumSize();
      kept = { bounds: w.getNormalBounds(), maximized: w.isMaximized(), minWidth, minHeight };
      // Linux: a window the cockpit minimised at start stays iconic through hide() and a later restore()
      // (seen on GNOME under XWayland), so it is restored while it is still mapped.
      // COSMIC leaves it under the cockpit, seen and out of reach, when it is hidden before it is quite back.
      if (os === 'linux' && w.isMinimized()) {
        w.restore(); const mine = rising = {};
        later(() => { if (rising === mine && !w.isDestroyed()) w.hide(); later(() => { if (rising !== mine) return; rising = null; if (mine.at) place(...mine.at); }, 150); }, 300);
      } else w.hide();
      try { buttons(w, false); } catch (err) { log.warn('[Cockpit] window buttons:', err?.message || err); }
    }
    shown = id;
    fresh = true;
    tell(w, { page: id, section, colour: /^#[0-9a-f]{6}$/i.test(colour) ? colour : '' });
  }
  /** `rect` in the cockpit window's pixels; null hides the page for as long as something of the cockpit's lies over it. */
  function place(id, rect) {
    const w = win();
    if (rising) { rising.at = [id, rect]; return; }
    if (!w || !kept || id !== shown) return;
    if (!rect) { if (w.isVisible()) gone(w, false); w.hide(); return; }
    const o = origin(); const was = w.isVisible();
    if (w.isMinimized()) w.restore();
    if (w.isMaximized()) w.unmaximize();
    w.setMinimumSize(320, 240);
    const width = Math.round(rect.width); const height = Math.round(rect.height);
    if (!was) extra = [0, 0];
    const fit = () => w.setBounds({ x: Math.round(o.x + rect.x), y: Math.round(o.y + rect.y), width: width - extra[0], height: height - extra[1] });
    fit();
    bare(w, [{ x: 0, y: 0, width, height }]);
    w.webContents.setZoomFactor(Math.min(1, Math.max(LEAST, rect.width / LAID_OUT)));
    w.setAlwaysOnTop(true, 'screen-saver', 1);
    // Linux (X11 and XWayland, seen on GNOME): the levels above are not kept, and a window shown without the
    // focus is stacked under the focused one, which is the cockpit. So a page's first showing there takes the
    // focus; later moves of the card do not.
    if (os === 'linux' && fresh) w.show();
    else w.showInactive();
    fresh = false;
    w.moveTop();
    const check = (left) => later(() => {
      if (w.isDestroyed() || !kept || id !== shown || !w.isVisible() || want !== `${width}x${height}`) return;
      const b = w.getBounds(); if (b.width === width && b.height === height) return;
      extra = [extra[0] + b.width - width, extra[1] + b.height - height]; fit(); if (left) check(left - 1);
    }, 250);
    want = `${width}x${height}`;
    if (!was) void Promise.resolve(over(w, true)).then((b) => { seated = Boolean(b); if (seated) check(2); }); else if (seated) check(2);
  }
  /** The window has its own place, size and top strip again. `away`: put it down as well. */
  function release(away = true) {
    clearTimeout(going); going = null;
    const w = win(); const k = kept;
    kept = null; shown = ''; rising = null;
    if (!w || !k) return;
    try {
      const cosmic = gone(w, away); w.hide(); bare(w, []); tell(w, { page: null });
      // Its own buttons are a detail: a system that cannot give them back still gets the window back in its place.
      try { buttons(w, true); } catch (err) { log.warn('[Cockpit] window buttons:', err?.message || err); }
      w.setAlwaysOnTop(false); w.webContents.setZoomFactor(1);
      w.setMinimumSize(k.minWidth, k.minHeight); w.setBounds(k.bounds);
      if (k.maximized) w.maximize();
      if (away && !cosmic) w.minimize();   // COSMIC opens a hidden window that is minimised: hidden it is as good as away
    } catch (err) { log.warn('[Cockpit] the window could not go back:', err?.message || err); }
  }
  /** The question is asked on the monitor the owner is looking at, not on another one. */
  function beside(w) {
    const a = area(); if (!a) return;
    const b = w.getBounds(); const x = b.x + b.width / 2; const y = b.y + b.height / 2;
    if (x >= a.x && x < a.x + a.width && y >= a.y && y < a.y + a.height) return;
    const big = w.isMaximized(); if (big) w.unmaximize();
    const width = Math.min(b.width, a.width); const height = Math.min(b.height, a.height);
    w.setBounds({ x: Math.round(a.x + (a.width - width) / 2), y: Math.round(a.y + (a.height - height) / 2), width, height });
    if (big) w.maximize();
  }
  /** For a question only this window may answer: over the cockpit, until the owner turns to something else. */
  function front() {
    release(false);
    const w = win();
    if (!w) return;
    asked = asked || !w.isVisible() || w.isMinimized();
    if (w.isMinimized()) w.restore();
    beside(w);
    w.setAlwaysOnTop(true, 'screen-saver', 1); w.show(); w.focus(); over(w, false);
    w.once('blur', () => { asked = false; if (!w.isDestroyed() && !kept) { w.setAlwaysOnTop(false); gone(w, true); } });
  }
  /** The last question is answered: a window that came only for it goes again. */
  function answered() {
    const w = win(); if (!asked || !w || kept) return;
    asked = false; w.setAlwaysOnTop(false);
    if (gone(w, true)) w.hide(); else w.minimize();
  }
  function close(id) {
    if (id && id !== shown) return;
    const w = win(); if (w && kept) { gone(w, false); w.hide(); }
    clearTimeout(going); going = later(() => release(), 160);
  }
  return { open, place, close, release, front, answered, lent: () => Boolean(kept), shown: () => shown };
}

module.exports = { createCockpitPages, PAGES, PLACES, LAID_OUT };

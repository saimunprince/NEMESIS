'use strict';
/**
 * Settings → Interface → Cockpit link (services/cockpit-link).
 *   cockpit-link:get               { ok, on, running, connected, port, error }
 *   cockpit-link:set { on }        on or off; refused behind Face Lock and while signed out
 *   cockpit-link:copy              puts the address with its code on the clipboard, for one minute; the page never sees it
 *   cockpit-ui:home { … } | null   what the main window's home screen shows, for its own cockpit; answers whether one is open
 *   cockpit-ui:said { text }       something that went wrong with a to-do asked for in the cockpit
 *   cockpit-link:renew             a new code: every cockpit has to be linked again
 */
const { ipcMain: electronIpcMain } = require('electron');
const { guard, objectArg, boolArg } = require('./validate');

const CLEAR_MS = 60 * 1000;

function registerCockpitLink({ link, clipboard, ipcMain = electronIpcMain, timers = { setTimeout, clearTimeout }, log = console }) {
  const bad = () => ({ ok: false, code: 'bad_request' });
  let clear = null;
  ipcMain.handle('cockpit-ui:home', guard((_e, raw) => link.home(raw == null ? null : objectArg(raw, { optional: false, depth: 4 })), bad));
  ipcMain.handle('cockpit-ui:said', guard((_e, raw) => { link.said(String(objectArg(raw, { optional: false, depth: 1 }).text || '').slice(0, 200)); return { ok: true }; }, bad));
  ipcMain.handle('cockpit-link:get', () => link.status());
  ipcMain.handle('cockpit-link:set', guard((_e, raw) => link.set(boolArg(objectArg(raw, { optional: false, depth: 1 }).on, { field: 'on', optional: false })), bad));
  ipcMain.handle('cockpit-link:renew', () => link.renew());
  ipcMain.handle('cockpit-link:copy', async () => {
    if (!link.mayAct()) return { ok: false, code: 'locked' };
    const text = link.address();
    if (!text) return { ok: false, code: 'off' };
    try { await clipboard.writeText(text); } catch (err) { log.warn('[Cockpit] clipboard:', err?.message || err); return { ok: false, code: 'clipboard' }; }
    if (clear) timers.clearTimeout(clear);
    clear = timers.setTimeout(async () => { clear = null; try { if ((await clipboard.readText()) === text) await clipboard.writeText(''); } catch { /* in use */ } }, CLEAR_MS);
    clear?.unref?.();
    return { ok: true, clearsInMs: CLEAR_MS };
  });
}

/**
 * Settings → Interface → Interface style (services/cockpit-ui).
 *   cockpit-ui:get                 { ok, on, available, showing, error, reason, needsRestart, cosmic }; reason says why this run cannot
 *                                  show it ('wayland'); needsRestart: it is chosen and opens once the app has started again
 *   cockpit-ui:set { on }          the cockpit, or the present interface; refused behind Face Lock and while signed out, and with
 *                                  { ok: false, code: 'unsupported', reason } where the session cannot show it (platform/cockpit-window.js).
 *                                  Linux, a Wayland client: the choice is kept, nothing opens, and the answer carries restart: true
 *   cockpit-ui:restart             "Restart now" for that choice, and for nothing else: { ok: false, code: 'not_needed' } otherwise
 *   cockpit-ui:page-closed         the page shown inside the cockpit was closed with its own button
 */
function registerCockpitUi({ ui, pageClosed = () => {}, restart = () => {}, ipcMain = electronIpcMain }) {
  const bad = () => ({ ok: false, code: 'bad_request' });
  ipcMain.handle('cockpit-ui:get', () => ui.status());
  ipcMain.handle('cockpit-ui:page-closed', () => { pageClosed(); return { ok: true }; });
  ipcMain.handle('cockpit-ui:restart', () => { if (!ui.mayRestart()) return { ok: false, code: 'not_needed' }; restart(); return { ok: true }; });
  ipcMain.handle('cockpit-ui:set', guard((_e, raw) => ui.set(boolArg(objectArg(raw, { optional: false, depth: 1 }).on, { field: 'on', optional: false })), bad));
}

module.exports = { registerCockpitLink, registerCockpitUi, CLEAR_MS };

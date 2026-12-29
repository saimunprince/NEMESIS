'use strict';
/**
 * Settings → Interface → Cockpit link (services/cockpit-link).
 *   cockpit-link:get               { ok, on, running, connected, port, error }
 *   cockpit-link:set { on }        on or off; refused behind Face Lock and while signed out
 *   cockpit-link:copy              puts the address with its code on the clipboard, for one minute; the page never sees it
 *   cockpit-link:renew             a new code: every cockpit has to be linked again
 */
const { ipcMain: electronIpcMain } = require('electron');
const { guard, objectArg, boolArg } = require('./validate');

const CLEAR_MS = 60 * 1000;

function registerCockpitLink({ link, clipboard, ipcMain = electronIpcMain, timers = { setTimeout, clearTimeout }, log = console }) {
  const bad = () => ({ ok: false, code: 'bad_request' });
  let clear = null;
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
 *   cockpit-ui:get                 { ok, on, available, showing, error }
 *   cockpit-ui:set { on }          the cockpit, or the present interface; refused behind Face Lock and while signed out
 *   cockpit-ui:page-closed         the page shown inside the cockpit was closed with its own button
 */
function registerCockpitUi({ ui, pageClosed = () => {}, ipcMain = electronIpcMain }) {
  const bad = () => ({ ok: false, code: 'bad_request' });
  ipcMain.handle('cockpit-ui:get', () => ui.status());
  ipcMain.handle('cockpit-ui:page-closed', () => { pageClosed(); return { ok: true }; });
  ipcMain.handle('cockpit-ui:set', guard((_e, raw) => ui.set(boolArg(objectArg(raw, { optional: false, depth: 1 }).on, { field: 'on', optional: false })), bad));
}

module.exports = { registerCockpitLink, registerCockpitUi, CLEAR_MS };

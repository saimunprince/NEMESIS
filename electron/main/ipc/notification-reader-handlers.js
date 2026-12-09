'use strict';
/**
 * Windows notification reader (B10, electron/services/notification-reader.js): its IPC channels.
 *
 *   notif-reader:status   → { ok, locked, enabled, available, lastError, mode, apps, lastSummaryAt, reading, method }
 *   notif-reader:set      { enabled?, mode?: 'all'|'only'|'except', apps?: string[] } → status | { ok:false, code }
 *   notif-reader:apps     → { ok, apps: [{ id, name, count }] } | { ok:false, code }
 *   notif-reader:summary  { hours?, max?, markSeen? } → { ok, since, until, total, hidden, byApp, items } | { ok:false, code, message }
 *
 *   event 'notif-reader:event' { type: 'busy', reading } | { type: 'changed' } → the main window
 */
const { ipcMain: electronIpcMain } = require('electron');
const { createNotificationReader } = require('../../services/notification-reader');
const { objectArg, stringArg, numberArg, enumArg, arrayArg, boolArg, guard } = require('./validate');

const bad = (err) => ({ ok: false, code: 'bad_request', message: `invalid input (${err.field}: ${err.code})` });

/**
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {() => boolean} o.isLocked   Face Lock / the sign-in hold (heldOrLocked)
 * @param {() => any} o.getWindow
 */
function registerNotificationReader({ userDataDir, isLocked, getWindow, ipcMain = electronIpcMain, log = console, ...rest } = {}) {
  const emit = (event) => {
    try {
      const win = getWindow?.();
      if (!win || win.isDestroyed()) return false;
      win.webContents.send('notif-reader:event', event);
      return true;
    } catch {
      return false;
    }
  };
  const service = createNotificationReader({ userDataDir, isLocked, emit, log, ...rest });

  ipcMain.handle('notif-reader:status', () => service.status());
  ipcMain.handle('notif-reader:set', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 2 });
    const out = {};
    if (args.enabled !== undefined) out.enabled = boolArg(args.enabled, { field: 'enabled' });
    if (args.mode !== undefined) out.mode = enumArg(args.mode, ['all', 'only', 'except'], { field: 'mode' });
    if (args.apps !== undefined) out.apps = arrayArg(args.apps, { field: 'apps', max: 60 }).map((a, i) => stringArg(a, { field: `apps[${i}]`, max: 300 }));
    return service.setSettings(out);
  }, bad));
  ipcMain.handle('notif-reader:apps', () => service.apps());
  ipcMain.handle('notif-reader:summary', guard((_e, raw) => {
    const args = objectArg(raw, { depth: 1 });
    return service.summary({
      hours: numberArg(args.hours, { field: 'hours', optional: true, min: 1, max: 72 }),
      max: numberArg(args.max, { field: 'max', optional: true, integer: true, min: 1, max: 60 }),
      markSeen: args.markSeen === undefined ? false : boolArg(args.markSeen, { field: 'markSeen' }),
    });
  }, bad));
  return service;
}

module.exports = { registerNotificationReader };

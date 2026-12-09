'use strict';
/**
 * Mail and calendar (electron/services/mail-calendar): the service, its IPC channels and the
 * window event.
 *
 *   mail-calendar:status        → { ok, locked, secure, busy, providers[] }
 *   mail-calendar:set-client    { provider, clientId, clientSecret? }   → status | { ok:false, code }
 *   mail-calendar:connect       { provider }                            → status | { ok:false, code, message }
 *   mail-calendar:disconnect    { provider }                            → status + { revoked } | { ok:false, code }
 *   mail-calendar:calendar      { from?, to?, max?, provider? }         → { ok, events, errors, connected }
 *   mail-calendar:add-event     { title, start, end, location?, notes?, provider? }  (approval banner first)
 *   mail-calendar:search        { query?, max?, provider? }             → { ok, messages, errors }
 *   mail-calendar:read          { id }                                  → { ok, message }
 *   mail-calendar:draft         { to, cc?, subject, body, provider? }   → { ok, draftId, … }
 *   mail-calendar:send          { to, cc?, subject, body, provider? }   (approval banner first)
 *
 *   event 'mail-calendar:event' { type: 'busy', mail, calendar } | { type: 'changed' } → the main window
 *
 * Every argument is checked here (type, size, shape) before the service sees it; the service
 * checks meaning (addresses, times, ids).
 */
const { ipcMain: electronIpcMain } = require('electron');
const { createMailCalendar } = require('../../services/mail-calendar');
const { objectArg, stringArg, numberArg, enumArg, arrayArg, guard } = require('./validate');

const PROVIDERS = ['google', 'microsoft'];
const bad = (err) => ({ ok: false, code: 'bad_request', message: `invalid input (${err.field}: ${err.code})` });

const provider = (args, optional = true) => enumArg(args.provider ?? undefined, PROVIDERS, { field: 'provider', optional });
const time = (value, field) => {
  if (typeof value === 'string') return stringArg(value, { field, max: 40 });
  return numberArg(value, { field, optional: true, min: 0, max: 8.64e15 });
};
const addresses = (value, field, optional) => {
  if (typeof value === 'string') return stringArg(value, { field, max: 4000 });
  const list = arrayArg(value, { field, max: 30, optional });
  return list && list.map((a, i) => stringArg(a, { field: `${field}[${i}]`, max: 320 }));
};
const mailArgs = (raw) => {
  const args = objectArg(raw, { optional: false, depth: 2 });
  return {
    to: addresses(args.to, 'to', false),
    cc: addresses(args.cc, 'cc', true),
    subject: stringArg(args.subject ?? '', { field: 'subject', max: 1000 }),
    body: stringArg(args.body ?? '', { field: 'body', max: 40000 }),
    provider: provider(args),
  };
};

/**
 * Build the service and register its channels. Returns the service.
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {object} o.keyStore                 electron/services/key-store.js
 * @param {(url:string) => any} o.openBrowser shell.openExternal
 * @param {() => boolean} o.isLocked          Face Lock
 * @param {(q:object) => Promise<boolean>} o.askUser  the approval banner (voice-beta-manager askUser)
 * @param {() => any} o.getWindow             the main BrowserWindow (or null)
 */
function registerMailCalendar({ userDataDir, keyStore, openBrowser, isLocked, askUser, getWindow, resultPage, ipcMain = electronIpcMain, fetchImpl, log = console } = {}) {
  const emit = (event) => {
    try {
      const win = getWindow?.();
      if (!win || win.isDestroyed()) return false;
      win.webContents.send('mail-calendar:event', event);
      return true;
    } catch {
      return false;
    }
  };

  const service = createMailCalendar({
    userDataDir,
    keyStore,
    openBrowser,
    resultPage: resultPage || ((o) => require('../../services/login-result-page').loginResultPage(o)),
    isLocked,
    askUser: async (q) => (typeof askUser === 'function' ? askUser(q) : false),
    emit,
    ...(fetchImpl ? { fetchImpl } : null),
    log,
  });

  const afterSignIn = (result) => {
    // Back to Jarvis after the browser: the window comes forward on success.
    if (result?.ok) {
      try {
        const win = getWindow?.();
        if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.focus(); }
      } catch { /* gone */ }
    }
    return result;
  };

  ipcMain.handle('mail-calendar:status', () => service.status());
  ipcMain.handle('mail-calendar:set-client', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    return service.setClient(provider(args, false), {
      clientId: stringArg(args.clientId ?? '', { field: 'clientId', max: 200 }),
      clientSecret: args.clientSecret === undefined || args.clientSecret === null ? undefined : stringArg(args.clientSecret, { field: 'clientSecret', max: 200 }),
    });
  }, bad));
  ipcMain.handle('mail-calendar:connect', guard(async (_e, raw) => afterSignIn(await service.connect(provider(objectArg(raw, { optional: false, depth: 1 }), false))), bad));
  ipcMain.handle('mail-calendar:disconnect', guard((_e, raw) => service.disconnect(provider(objectArg(raw, { optional: false, depth: 1 }), false)), bad));
  ipcMain.handle('mail-calendar:calendar', guard((_e, raw) => {
    const args = objectArg(raw, { depth: 1 });
    return service.readCalendar({
      from: time(args.from, 'from'),
      to: time(args.to, 'to'),
      max: numberArg(args.max, { field: 'max', optional: true, integer: true, min: 1, max: 50 }),
      provider: provider(args),
    });
  }, bad));
  ipcMain.handle('mail-calendar:add-event', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    return service.addEvent({
      title: stringArg(args.title, { field: 'title', max: 400 }),
      start: time(args.start, 'start'),
      end: time(args.end, 'end'),
      location: stringArg(args.location ?? '', { field: 'location', max: 400 }),
      notes: stringArg(args.notes ?? '', { field: 'notes', max: 4000 }),
      provider: provider(args),
    });
  }, bad));
  ipcMain.handle('mail-calendar:search', guard((_e, raw) => {
    const args = objectArg(raw, { depth: 1 });
    return service.searchMail({
      query: stringArg(args.query ?? '', { field: 'query', max: 400 }),
      max: numberArg(args.max, { field: 'max', optional: true, integer: true, min: 1, max: 20 }),
      provider: provider(args),
    });
  }, bad));
  ipcMain.handle('mail-calendar:read', guard((_e, raw) => service.readMail({ id: stringArg(objectArg(raw, { optional: false, depth: 1 }).id, { field: 'id', max: 700 }) }), bad));
  ipcMain.handle('mail-calendar:draft', guard((_e, raw) => service.draftMail(mailArgs(raw)), bad));
  ipcMain.handle('mail-calendar:send', guard((_e, raw) => service.sendMail(mailArgs(raw)), bad));

  return service;
}

module.exports = { registerMailCalendar };

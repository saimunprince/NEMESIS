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
 *   Mail reminders (watch.js: follow-ups, snoozes, VIP senders, working hours for find_free_time):
 *   mail-calendar:watch         → { ok, connected, vip, work, followUps, snoozes, now } | { ok:false, code:'locked' }
 *   mail-calendar:watch-set     { vip?: { enabled?, senders?, intervalMin? }, work?: { start?, end?, days? } } → watch state
 *   mail-calendar:follow-up     { who, subject?, due, since?, provider? }   → { ok, item }
 *   mail-calendar:snooze        { id, until }                               → { ok, item }
 *   mail-calendar:watch-cancel  { id }                                      → watch state
 *
 *   .ics calendars (B3, read-only; read_calendar includes them as provider 'ics'):
 *   mail-calendar:ics-list      → { ok, sources: [{ id, name, kind, where, fetchedAt, events, error, stale }], refreshMin, max }
 *   mail-calendar:ics-add       { url, name? }    a private https / webcal link (kept in the key store)  → list | { ok:false, code, message }
 *   mail-calendar:ics-add-file  { name? }         the system file dialog (.ics) opens here, in main    → list | { ok:false, code }
 *   mail-calendar:ics-remove    { id }            → list
 *   mail-calendar:ics-refresh   { id? }           read again now (else every 15 min at most)           → list
 *
 *   event 'mail-calendar:event' { type: 'busy', mail, calendar } | { type: 'changed' }
 *                               | { type: 'nudge', kind: 'mail:vip', text } → the main window
 *
 * Every argument is checked here (type, size, shape) before the service sees it; the service
 * checks meaning (addresses, times, ids).
 */
const { ipcMain: electronIpcMain, dialog: electronDialog } = require('electron');
const { createMailCalendar } = require('../../services/mail-calendar');
const { createMailWatch } = require('../../services/mail-calendar/watch');
const { objectArg, stringArg, numberArg, enumArg, arrayArg, boolArg, guard } = require('./validate');

const PROVIDERS = ['google', 'microsoft'];
const bad = (err) => ({ ok: false, code: 'bad_request', message: `invalid input (${err.field}: ${err.code})` });

const provider = (args, optional = true) => enumArg(args.provider ?? undefined, PROVIDERS, { field: 'provider', optional });
// Reading the calendar may also name the .ics calendars alone.
const calendarProvider = (args) => enumArg(args.provider ?? undefined, [...PROVIDERS, 'ics'], { field: 'provider', optional: true });
const icsId = (value) => stringArg(value, { field: 'id', max: 20, pattern: /^c[0-9a-f]{10}$/ });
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
 * @param {() => any} [o.getNotifyCenter]     notify-center (mail reminders and VIP alerts go through it)
 * @param {() => any} [o.getNudges]           nudge-learning (the user can silence VIP alerts)
 */
function registerMailCalendar({ userDataDir, keyStore, openBrowser, isLocked, askUser, getWindow, resultPage, ipcMain = electronIpcMain, fetchImpl, log = console, getNotifyCenter, getNudges, startWatch = true, icsFetchImpl, showOpenDialog } = {}) {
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

  let watch = null;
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
    ...(icsFetchImpl ? { icsFetchImpl } : null),
    // A provider's sign-in is gone: its follow-ups, snoozes and VIP marks go with it.
    onSignedOut: (pid) => watch?.forgetProvider(pid),
  });
  watch = createMailWatch({ userDataDir, mail: service, getNotifyCenter, getNudges, isLocked, emit, log });
  if (startWatch) watch.start();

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

  // Remediation S02: the services write their key files in the background; an answer that says
  // "saved" waits until the file is on disk, and says so when it is not (the earlier file stays).
  const keyFile = (name) => (userDataDir ? require('path').join(String(userDataDir), name) : '');
  const durable = async (name, outOrPromise) => {
    const out = await outOrPromise;
    const file = keyFile(name);
    if (!out || out.ok === false || !file || typeof keyStore?.flush !== 'function') return out;
    if (await keyStore.flush(file) === false) return { ok: false, code: 'failed', message: 'It did not work: it could not be written to disk, so nothing was saved.' };
    return out;
  };

  ipcMain.handle('mail-calendar:status', () => service.status());
  ipcMain.handle('mail-calendar:set-client', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    const pid = provider(args, false);
    return durable(`mail-${pid}.json`, service.setClient(pid, {
      clientId: stringArg(args.clientId ?? '', { field: 'clientId', max: 200 }),
      clientSecret: args.clientSecret === undefined || args.clientSecret === null ? undefined : stringArg(args.clientSecret, { field: 'clientSecret', max: 200 }),
    }));
  }, bad));
  ipcMain.handle('mail-calendar:connect', guard(async (_e, raw) => {
    const pid = provider(objectArg(raw, { optional: false, depth: 1 }), false);
    return afterSignIn(await durable(`mail-${pid}.json`, service.connect(pid)));
  }, bad));
  ipcMain.handle('mail-calendar:disconnect', guard((_e, raw) => {
    const pid = provider(objectArg(raw, { optional: false, depth: 1 }), false);
    return durable(`mail-${pid}.json`, service.disconnect(pid));
  }, bad));
  ipcMain.handle('mail-calendar:calendar', guard((_e, raw) => {
    const args = objectArg(raw, { depth: 1 });
    return service.readCalendar({
      from: time(args.from, 'from'),
      to: time(args.to, 'to'),
      max: numberArg(args.max, { field: 'max', optional: true, integer: true, min: 1, max: 50 }),
      provider: calendarProvider(args),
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

  // ── .ics calendars ──
  const ics = service.ics;
  ipcMain.handle('mail-calendar:ics-list', () => ics.list());
  ipcMain.handle('mail-calendar:ics-add', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    return durable('mail-ics.json', ics.addUrl({ url: stringArg(args.url, { field: 'url', max: 2000 }), name: stringArg(args.name ?? '', { field: 'name', max: 120 }) }));
  }, bad));
  ipcMain.handle('mail-calendar:ics-add-file', guard(async (event, raw) => {
    const args = objectArg(raw, { depth: 1 });
    const name = stringArg(args.name ?? '', { field: 'name', max: 120 });
    if (isLocked?.()) return { ok: false, code: 'locked', message: 'Jarvis is locked. Unlock it first.' };
    // The path comes from the system dialog here, never from the page.
    const options = { title: 'Pick a calendar file', properties: ['openFile'], filters: [{ name: 'Calendar (.ics)', extensions: ['ics'] }] };
    let picked;
    try {
      const open = showOpenDialog || ((win, o) => (win ? electronDialog.showOpenDialog(win, o) : electronDialog.showOpenDialog(o)));
      const win = getWindow?.();
      picked = await open(win && !win.isDestroyed?.() ? win : null, options);
    } catch { picked = { canceled: true }; }
    const filePath = !picked?.canceled && Array.isArray(picked?.filePaths) ? picked.filePaths[0] : '';
    if (!filePath) return { ok: false, code: 'cancelled', message: 'No file was picked.' };
    return durable('mail-ics.json', ics.addFile({ name, filePath }));
  }, bad));
  ipcMain.handle('mail-calendar:ics-remove', guard((_e, raw) => durable('mail-ics.json', ics.remove({ id: icsId(objectArg(raw, { optional: false, depth: 1 }).id) })), bad));
  ipcMain.handle('mail-calendar:ics-refresh', guard((_e, raw) => {
    const args = objectArg(raw, { depth: 1 });
    return ics.refresh(args.id === undefined || args.id === null ? {} : { id: icsId(args.id) });
  }, bad));

  // ── mail reminders ──
  const ms = (value, field, optional = false) => numberArg(value, { field, optional, min: 0, max: 8.64e15 });
  ipcMain.handle('mail-calendar:watch', () => watch.state());
  ipcMain.handle('mail-calendar:watch-set', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 3 });
    const out = {};
    if (args.vip !== undefined) {
      const v = objectArg(args.vip, { field: 'vip', optional: false, depth: 2 });
      out.vip = {};
      if (v.enabled !== undefined) out.vip.enabled = boolArg(v.enabled, { field: 'vip.enabled' });
      if (v.senders !== undefined) out.vip.senders = arrayArg(v.senders, { field: 'vip.senders', max: 30 }).map((x, i) => stringArg(x, { field: `vip.senders[${i}]`, max: 200 }));
      if (v.intervalMin !== undefined) out.vip.intervalMin = numberArg(v.intervalMin, { field: 'vip.intervalMin', integer: true, min: 10, max: 120 });
    }
    if (args.work !== undefined) {
      const w = objectArg(args.work, { field: 'work', optional: false, depth: 2 });
      out.work = {};
      if (w.start !== undefined) out.work.start = stringArg(w.start, { field: 'work.start', max: 5 });
      if (w.end !== undefined) out.work.end = stringArg(w.end, { field: 'work.end', max: 5 });
      if (w.days !== undefined) out.work.days = arrayArg(w.days, { field: 'work.days', max: 7, min: 1 }).map((d, i) => numberArg(d, { field: `work.days[${i}]`, integer: true, min: 0, max: 6 }));
    }
    return watch.setSettings(out);
  }, bad));
  ipcMain.handle('mail-calendar:follow-up', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    return watch.trackReply({
      who: stringArg(args.who, { field: 'who', max: 200 }),
      subject: stringArg(args.subject ?? '', { field: 'subject', max: 400 }),
      due: ms(args.due, 'due'),
      since: ms(args.since, 'since', true),
      provider: provider(args),
    });
  }, bad));
  ipcMain.handle('mail-calendar:snooze', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    return watch.snooze({ id: stringArg(args.id, { field: 'id', max: 700 }), until: ms(args.until, 'until') });
  }, bad));
  ipcMain.handle('mail-calendar:watch-cancel', guard((_e, raw) => watch.cancel({ id: stringArg(objectArg(raw, { optional: false, depth: 1 }).id, { field: 'id', max: 20, pattern: /^[fs]\d{1,6}$/ }) }), bad));

  // Quit: the reminders' timer stops with the sign-ins.
  const stopService = service.stop;
  service.stop = () => { stopService(); watch.stop(); };
  service.watch = watch;
  return service;
}

module.exports = { registerMailCalendar };

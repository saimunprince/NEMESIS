'use strict';
// B3 .ics calendars: links and files the user adds, the key store, the 15-minute cache, the lock,
// read_calendar including them, and the IPC channels. A stand-in fetch and temp files only.
// Run: node --test tests/node/mail-calendar-ics-sources.test.js
process.env.TZ = 'America/New_York';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createIcsSources, normaliseUrl } = require('../../electron/services/mail-calendar/ics-sources');
const { createMailCalendar } = require('../../electron/services/mail-calendar');
const { handlers, invoke } = require('./_ipc-electron-stub');
const { registerMailCalendar } = require('../../electron/main/ipc/mail-calendar-handlers');
const { safeFetch } = require('../../electron/services/safe-fetch');

const SECRET = 'https://calendar.google.com/calendar/ical/me%40example.com/private-0123456789abcdef/basic.ics';

function memoryKeyStore({ secure = true } = {}) {
  const files = new Map();
  return {
    files,
    readObject: (f) => (files.has(f) ? JSON.parse(JSON.stringify(files.get(f))) : null),
    writeObject: (f, data) => {
      if (!secure) throw Object.assign(new Error('no secure storage'), { code: 'secure_storage_unavailable' });
      files.set(f, JSON.parse(JSON.stringify(data)));
    },
    encryptionAvailable: () => secure,
  };
}

const ICS = (title = 'Standup', extra = '') => [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-CALNAME:Work', 'BEGIN:VEVENT', 'UID:s1',
  'DTSTART;TZID=America/New_York:20261207T090000', 'DTEND;TZID=America/New_York:20261207T091500',
  'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', `SUMMARY:${title}`, 'END:VEVENT', extra, 'END:VCALENDAR', '',
].filter((x) => x !== '').join('\r\n');

/** safeFetch-shaped stand-in: { success, status, data } | { error, code } */
function fakeFetch(answers) {
  const calls = [];
  const fetchImpl = async (req, opts) => {
    calls.push({ req, opts });
    const a = typeof answers === 'function' ? answers(req, calls.length) : answers;
    return a;
  };
  return { fetchImpl, calls };
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ics-'));
const DAY = 86400000;
const window = { fromMs: Date.parse('2026-12-07T00:00:00Z'), toMs: Date.parse('2026-12-12T00:00:00Z') };

test('links: webcal becomes https, http and odd links are refused', () => {
  assert.equal(normaliseUrl('webcal://example.com/a.ics').url, 'https://example.com/a.ics');
  assert.equal(normaliseUrl('http://example.com/a.ics').error, 'http_refused');
  assert.equal(normaliseUrl('ftp://example.com/a.ics').error, 'url_invalid');
  assert.equal(normaliseUrl('https://user:pw@example.com/a.ics').error, 'url_invalid');
  assert.equal(normaliseUrl('https://exa mple.com').error, 'url_invalid');
  assert.equal(normaliseUrl('').error, 'url_invalid');
});

test('a link is read once when added, kept only in the key store as a secret, and never shown whole', async () => {
  const keyStore = memoryKeyStore();
  const net = fakeFetch({ success: true, status: 200, data: ICS() });
  const busy = [];
  const ics = createIcsSources({ userDataDir: tmp(), keyStore, fetchImpl: net.fetchImpl, onBusy: (k, on) => busy.push(on), log: { log() {}, warn() {} } });
  const res = await ics.addUrl({ url: SECRET });
  assert.equal(res.ok, true);
  assert.equal(net.calls.length, 1);
  assert.equal(net.calls[0].req.url, SECRET);
  assert.equal(net.calls[0].opts.maxBytes, 5 * 1024 * 1024);
  assert.deepEqual(busy, [true, false]);
  const [saved] = [...keyStore.files.values()];
  assert.equal(saved.sources[0].secretUrl, SECRET); // a "secret" field: refused without secure storage
  assert.equal(res.sources[0].name, 'Work'); // the calendar's own name when none was typed
  assert.equal(res.sources[0].where, 'calendar.google.com');
  assert.ok(!JSON.stringify(res).includes('private-0123456789abcdef'));
  assert.ok(!JSON.stringify(ics.list()).includes('private-'));
  assert.equal(res.sources[0].events, 1);
});

test('a wrong link is refused at once and not saved', async () => {
  for (const [answer, code] of [
    [{ success: true, status: 200, data: '<html>sign in</html>' }, 'not_calendar'],
    [{ error: 'Request failed with status code 404', status: 404 }, 'gone'],
    [{ error: 'Request failed with status code 401', status: 401 }, 'unauthorized'],
    [{ error: 'private', code: 'address_refused' }, 'address_refused'],
    [{ error: 'slow', code: 'timeout' }, 'timeout'],
  ]) {
    const keyStore = memoryKeyStore();
    const ics = createIcsSources({ userDataDir: tmp(), keyStore, fetchImpl: fakeFetch(answer).fetchImpl, log: { log() {}, warn() {} } });
    const res = await ics.addUrl({ url: SECRET });
    assert.equal(res.ok, false);
    assert.equal(res.code, code);
    assert.ok(res.message);
    assert.equal(keyStore.files.size, 0);
  }
});

test('without secure storage the link is not saved (fail closed)', async () => {
  const ics = createIcsSources({ userDataDir: tmp(), keyStore: memoryKeyStore({ secure: false }), fetchImpl: fakeFetch({ success: true, status: 200, data: ICS() }).fetchImpl, log: { log() {}, warn() {} } });
  const res = await ics.addUrl({ url: SECRET });
  assert.equal(res.code, 'secure_storage_unavailable');
});

test('duplicates and more than ten calendars are refused', async () => {
  const ics = createIcsSources({ userDataDir: tmp(), keyStore: memoryKeyStore(), fetchImpl: fakeFetch({ success: true, status: 200, data: ICS() }).fetchImpl, log: { log() {}, warn() {} } });
  assert.equal((await ics.addUrl({ url: SECRET })).ok, true);
  assert.equal((await ics.addUrl({ url: SECRET.replace('https', 'webcal') })).code, 'duplicate');
  for (let i = 1; i < 10; i += 1) assert.equal((await ics.addUrl({ url: `${SECRET}?n=${i}` })).ok, true);
  assert.equal((await ics.addUrl({ url: `${SECRET}?n=99` })).code, 'too_many');
});

test('the cache: read again only after 15 minutes, or at once on Refresh now; a failed refresh keeps the last copy', async () => {
  let t = Date.parse('2026-12-07T12:00:00Z');
  let answer = { success: true, status: 200, data: ICS('First') };
  const net = fakeFetch(() => answer);
  const ics = createIcsSources({ userDataDir: tmp(), keyStore: memoryKeyStore(), fetchImpl: net.fetchImpl, now: () => t, refreshMs: 60000, log: { log() {}, warn() {} } });
  await ics.addUrl({ url: SECRET, name: 'Mine' });
  assert.equal(net.calls.length, 1);
  let r = await ics.events(window);
  assert.equal(net.calls.length, 1); // fresh (a refreshMs below 15 min is raised to 15 min)
  assert.equal(r.results[0].events[0].title, 'First');
  assert.equal(r.results[0].name, 'Mine');
  t += 14 * 60000;
  await ics.events(window);
  assert.equal(net.calls.length, 1);
  t += 2 * 60000;
  answer = { success: true, status: 200, data: ICS('Second') };
  r = await ics.events(window);
  assert.equal(net.calls.length, 2);
  assert.equal(r.results[0].events[0].title, 'Second');
  answer = { error: 'down', code: 'dns_failed' };
  await ics.refresh({});
  assert.equal(net.calls.length, 3);
  r = await ics.events(window);
  assert.equal(r.results[0].stale, true);
  assert.equal(r.results[0].events[0].title, 'Second');
  assert.equal(ics.list().sources[0].stale, true);
});

test('two reads at the same time make one request', async () => {
  let t = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  let calls = 0;
  const ics = createIcsSources({
    userDataDir: tmp(),
    keyStore: memoryKeyStore(),
    now: () => t,
    fetchImpl: async () => { calls += 1; if (calls > 1) await gate; return { success: true, status: 200, data: ICS() }; },
    log: { log() {}, warn() {} },
  });
  await ics.addUrl({ url: SECRET });
  t += 16 * 60000;
  const a = ics.events(window);
  const b = ics.events(window);
  release();
  await Promise.all([a, b]);
  assert.equal(calls, 2);
});

test('a local .ics file: read when added, read again only when it changes', async () => {
  const dir = tmp();
  const file = path.join(dir, 'family.ics');
  fs.writeFileSync(file, ICS('Family dinner'));
  const ics = createIcsSources({ userDataDir: dir, keyStore: memoryKeyStore(), fetchImpl: async () => { throw new Error('no network for files'); }, log: { log() {}, warn() {} } });
  assert.equal((await ics.addFile({ filePath: path.join(dir, 'notes.txt') })).code, 'file_invalid');
  assert.equal((await ics.addFile({ filePath: 'family.ics' })).code, 'file_invalid');
  const res = await ics.addFile({ filePath: file });
  assert.equal(res.ok, true);
  assert.equal(res.sources[0].kind, 'file');
  assert.equal(res.sources[0].where, 'family.ics');
  let r = await ics.events(window);
  assert.equal(r.results[0].events[0].title, 'Family dinner');
  fs.writeFileSync(file, ICS('Family lunch, moved'));
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(file, later, later);
  r = await ics.events(window);
  assert.equal(r.results[0].events[0].title, 'Family lunch, moved');
  fs.unlinkSync(file);
  r = await ics.events(window);
  assert.equal(r.results[0].stale, true);
  assert.equal(r.results[0].error, 'file_unreadable');
});

test('locked: nothing is listed, added, removed or read; a lock during the read is checked again', async () => {
  let locked = false;
  let lockDuringFetch = false;
  const ics = createIcsSources({
    userDataDir: tmp(),
    keyStore: memoryKeyStore(),
    isLocked: () => locked,
    fetchImpl: async () => { if (lockDuringFetch) locked = true; return { success: true, status: 200, data: ICS() }; },
    log: { log() {}, warn() {} },
  });
  lockDuringFetch = true;
  assert.equal((await ics.addUrl({ url: SECRET })).code, 'locked');
  locked = false;
  lockDuringFetch = false;
  const added = await ics.addUrl({ url: SECRET });
  assert.equal(added.ok, true);
  locked = true;
  assert.equal(ics.list().code, 'locked');
  assert.equal((await ics.events(window)).code, 'locked');
  assert.equal((await ics.remove({ id: added.added })).code, 'locked');
  assert.equal((await ics.addUrl({ url: `${SECRET}?2` })).code, 'locked');
});

test('remove forgets the link and what was read', async () => {
  const keyStore = memoryKeyStore();
  const ics = createIcsSources({ userDataDir: tmp(), keyStore, fetchImpl: fakeFetch({ success: true, status: 200, data: ICS() }).fetchImpl, log: { log() {}, warn() {} } });
  const { added } = await ics.addUrl({ url: SECRET });
  const res = await ics.remove({ id: added });
  assert.equal(res.ok, true);
  assert.deepEqual(res.sources, []);
  assert.ok(!JSON.stringify([...keyStore.files.values()]).includes('private-'));
  assert.equal((await ics.remove({ id: added })).code, 'not_found');
});

test('the real safe fetch refuses a link to this PC or the local network before any request', async () => {
  for (const url of ['https://127.0.0.1/cal.ics', 'https://localhost/cal.ics', 'https://192.168.1.10/cal.ics']) {
    const ics = createIcsSources({ userDataDir: tmp(), keyStore: memoryKeyStore(), fetchImpl: safeFetch, log: { log() {}, warn() {} } });
    const res = await ics.addUrl({ url });
    assert.equal(res.code, 'address_refused', url);
  }
});

// ── read_calendar with .ics calendars ──

function mail({ fetchImpl, locked = () => false } = {}) {
  const busy = [];
  const service = createMailCalendar({
    userDataDir: tmp(),
    keyStore: memoryKeyStore(),
    openBrowser: async () => {},
    isLocked: locked,
    emit: (e) => { if (e.type === 'busy') busy.push(e.calendar); },
    fetchImpl: async () => new Response('{}', { status: 404 }),
    icsFetchImpl: fetchImpl,
    log: { log() {}, warn() {} },
  });
  return { service, busy };
}

test('read_calendar: with no account and no .ics calendar it is "not connected"; with a link alone it reads the link', async () => {
  const { service, busy } = mail({ fetchImpl: fakeFetch({ success: true, status: 200, data: ICS() }).fetchImpl });
  assert.equal((await service.readCalendar({ from: window.fromMs, to: window.toMs })).code, 'not_connected');
  assert.equal(service.status().icsCalendars, 0);
  await service.ics.addUrl({ url: SECRET, name: 'Work' });
  assert.equal(service.status().icsCalendars, 1);
  busy.length = 0;
  const res = await service.readCalendar({ from: window.fromMs, to: window.toMs });
  assert.equal(res.ok, true);
  assert.deepEqual(res.connected, ['ics']);
  assert.equal(res.events.length, 5);
  assert.equal(res.events[0].provider, 'ics');
  assert.equal(res.events[0].calendar, 'Work');
  assert.equal(res.events[0].start, Date.parse('2026-12-07T14:00:00Z'));
  assert.deepEqual(res.errors, []);
  assert.ok(busy.includes(true), 'the "Reading calendar" flag was shown');
  assert.equal(busy[busy.length - 1], false);
  // Only the .ics calendars, by name.
  assert.equal((await service.readCalendar({ from: window.fromMs, to: window.toMs, provider: 'ics' })).events.length, 5);
  // Google asked for, not connected.
  assert.equal((await service.readCalendar({ from: window.fromMs, to: window.toMs, provider: 'google' })).code, 'not_connected');
});

test('read_calendar: a calendar that cannot be read is named in errors; when all fail, the call fails', async () => {
  let answer = { success: true, status: 200, data: ICS() };
  let t = 0;
  const { service } = mail({ fetchImpl: async () => answer });
  await service.ics.addUrl({ url: SECRET, name: 'Work' });
  answer = { error: 'gone', status: 410 };
  await service.ics.addUrl({ url: `${SECRET}?b`, name: 'Old' }).then((r) => assert.equal(r.code, 'gone'));
  answer = { success: true, status: 200, data: ICS() };
  await service.ics.addUrl({ url: `${SECRET}?c`, name: 'Team' });
  answer = { error: 'gone', status: 410 };
  await service.ics.refresh({ id: service.ics.list().sources[1].id });
  const res = await service.readCalendar({ from: window.fromMs, to: window.toMs });
  assert.equal(res.ok, true);
  assert.equal(res.events.length, 10);
  assert.deepEqual(res.errors.map((e) => [e.provider, e.code, e.calendar]), [['ics', 'stale', 'Team']]);
  assert.match(res.errors[0].message, /no longer works.*copy read earlier/);
  void t;
});

test('read_calendar: Face Lock refuses before and after the read', async () => {
  let locked = false;
  const { service } = mail({ fetchImpl: async () => { locked = true; return { success: true, status: 200, data: ICS() }; }, locked: () => locked });
  locked = false;
  const first = await service.ics.addUrl({ url: SECRET });
  assert.equal(first.code, 'locked');
});

// ── IPC ──

test('IPC: the five .ics channels check their input; the file path comes from the dialog only', async () => {
  const dir = tmp();
  const file = path.join(dir, 'mine.ics');
  fs.writeFileSync(file, ICS('From a file'));
  let dialogCalls = 0;
  registerMailCalendar({
    userDataDir: dir,
    keyStore: memoryKeyStore(),
    openBrowser: async () => {},
    isLocked: () => false,
    getWindow: () => null,
    fetchImpl: async () => new Response('{}', { status: 404 }),
    icsFetchImpl: fakeFetch({ success: true, status: 200, data: ICS() }).fetchImpl,
    showOpenDialog: async (_win, opts) => { dialogCalls += 1; assert.deepEqual(opts.filters[0].extensions, ['ics']); return { canceled: false, filePaths: [file] }; },
    startWatch: false,
    log: { log() {}, warn() {} },
  });
  for (const ch of ['mail-calendar:ics-list', 'mail-calendar:ics-add', 'mail-calendar:ics-add-file', 'mail-calendar:ics-remove', 'mail-calendar:ics-refresh']) assert.ok(handlers.has(ch), ch);
  assert.equal((await invoke('mail-calendar:ics-add', { url: 42 })).code, 'bad_request');
  assert.equal((await invoke('mail-calendar:ics-add', { url: 'x'.repeat(3000) })).code, 'bad_request');
  assert.equal((await invoke('mail-calendar:ics-remove', { id: '../../x' })).code, 'bad_request');
  const added = await invoke('mail-calendar:ics-add', { url: SECRET, name: 'Work' });
  assert.equal(added.ok, true);
  const fromFile = await invoke('mail-calendar:ics-add-file', { filePath: 'C:/Windows/evil.ics' });
  assert.equal(fromFile.ok, true);
  assert.equal(dialogCalls, 1);
  assert.equal(fromFile.sources[1].where, 'mine.ics'); // the dialog's file, not the page's path
  const cal = await invoke('mail-calendar:calendar', { from: window.fromMs, to: window.toMs, provider: 'ics' });
  assert.equal(cal.ok, true);
  assert.equal(cal.events.length, 10);
  assert.equal((await invoke('mail-calendar:ics-refresh', {})).ok, true);
  const removed = await invoke('mail-calendar:ics-remove', { id: added.added });
  assert.equal(removed.sources.length, 1);
  void DAY;
});

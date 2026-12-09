'use strict';
// B10 Windows notification reader: a stand-in notification-centre file (the same tables Windows
// uses, built here with node:sqlite in a temp folder) — never the user's real one.
// Run: node --test tests/node/notification-reader.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const { createNotificationReader, toastText, appName, defaultDbPath } = require('../../electron/services/notification-reader');
const { handlers, invoke } = require('./_ipc-electron-stub');
const { registerNotificationReader } = require('../../electron/main/ipc/notification-reader-handlers');

const NOW = Date.parse('2026-12-09T12:00:00Z');
const toFiletime = (ms) => (BigInt(ms) + 11644473600000n) * 10000n;

const toast = (title, ...lines) => `<toast launch="x"><visual><binding template="ToastGeneric"><text>${title}</text>${lines.map((l) => `<text>${l}</text>`).join('')}<text placement="attribution">via app</text></binding></visual><actions><action content="Reply" arguments="r"/></actions></toast>`;

function makeDb(dir, rows, { schema = 'windows' } = {}) {
  const file = path.join(dir, 'wpndatabase.db');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE NotificationHandler (RecordId INTEGER PRIMARY KEY, PrimaryId TEXT NOT NULL, HandlerType TEXT)');
  db.exec('CREATE TABLE HandlerAssets (HandlerId INTEGER, AssetKey TEXT NOT NULL, AssetValue TEXT)');
  if (schema === 'windows') db.exec('CREATE TABLE Notification ([Order] INTEGER PRIMARY KEY, Id INTEGER NOT NULL, HandlerId INTEGER, Type TEXT NOT NULL, Payload BLOB, Tag TEXT, ExpiryTime INT64, ArrivalTime INT64, PayloadType TEXT)');
  else db.exec('CREATE TABLE Notification ([Order] INTEGER PRIMARY KEY, Id INTEGER, HandlerId INTEGER, Kind TEXT, Body BLOB)');
  const handlerIds = new Map();
  const addHandler = db.prepare('INSERT INTO NotificationHandler (RecordId, PrimaryId, HandlerType) VALUES (?, ?, ?)');
  const addNote = schema === 'windows' ? db.prepare('INSERT INTO Notification (Id, HandlerId, Type, Payload, ExpiryTime, ArrivalTime, PayloadType) VALUES (?, ?, ?, ?, ?, ?, ?)') : null;
  let id = 1;
  for (const r of rows) {
    if (!handlerIds.has(r.app)) { handlerIds.set(r.app, handlerIds.size + 1); addHandler.run(handlerIds.size, r.app, 'app:desktop'); }
    if (r.displayName) db.prepare('INSERT INTO HandlerAssets VALUES (?, ?, ?)').run(handlerIds.get(r.app), 'DisplayName', r.displayName);
    if (addNote) addNote.run(id++, handlerIds.get(r.app), r.type || 'toast', r.payload === null ? null : Buffer.from(r.payload, 'utf8'), toFiletime(r.at + 3 * 86400000), toFiletime(r.at), 'Xml');
  }
  db.close();
  return file;
}

const ROWS = [
  { app: '5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App', at: NOW - 30 * 60000, payload: toast('Rahim', 'Are we still on for 5?') },
  { app: '5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App', at: NOW - 3 * 3600000, payload: toast('Mum', 'Call me &amp; bring the &lt;keys&gt;') },
  { app: 'MSTeams_8wekyb3d8bbwe!MSTeams', at: NOW - 2 * 3600000, payload: toast('Standup moved', 'Now at 10:30') },
  { app: 'Chrome', at: NOW - 26 * 3600000, payload: toast('Old news', 'yesterday') },
  { app: 'Chrome', at: NOW - 60000, type: 'toastCondensed', payload: null },
  { app: 'com.vendor.tool', at: NOW - 5 * 60000, payload: toast('Build done\u0007', 'ok'), displayName: 'Vendor Tool' },
];

function setup({ rows = ROWS, locked = () => false, platform = 'win32', schema } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notif-'));
  const dbPath = makeDb(dir, rows, { schema });
  const events = [];
  const reader = createNotificationReader({ userDataDir: dir, dbPath, isLocked: locked, platform, now: () => NOW, emit: (e) => events.push(e), log: { log() {}, warn() {} } });
  return { reader, events, dir, dbPath };
}

test('off by default: nothing is opened or read until switched on', () => {
  let opened = 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notif-'));
  const dbPath = makeDb(dir, ROWS);
  const reader = createNotificationReader({ userDataDir: dir, dbPath, platform: 'win32', openDb: () => { opened += 1; throw new Error('no'); }, log: { log() {}, warn() {} } });
  const st = reader.status();
  assert.equal(st.enabled, false);
  assert.equal(st.available, 'ok');
  assert.equal(st.method, 'database');
  assert.equal(reader.summary().code, 'off');
  assert.equal(reader.apps().code, 'off');
  assert.equal(opened, 0);
});

test('what did I miss: newest first, toasts only, text made plain, attribution dropped; the privacy flag while reading', () => {
  const { reader, events } = setup();
  assert.equal(reader.setSettings({ enabled: true }).enabled, true);
  events.length = 0;
  const res = reader.summary({});
  assert.equal(res.ok, true);
  assert.equal(res.since, NOW - 86400000); // nothing seen before: the last 24 hours
  assert.deepEqual(res.items.map((i) => [i.app, i.title, i.text]), [
    ['Vendor Tool', 'Build done', 'ok'],
    ['WhatsApp', 'Rahim', 'Are we still on for 5?'],
    ['Microsoft Teams', 'Standup moved', 'Now at 10:30'],
    ['WhatsApp', 'Mum', 'Call me & bring the <keys>'],
  ]);
  assert.deepEqual(res.byApp.map((g) => [g.app, g.count]), [['Vendor Tool', 1], ['WhatsApp', 2], ['Microsoft Teams', 1]]);
  assert.deepEqual(events, [{ type: 'busy', reading: true }, { type: 'busy', reading: false }]);
});

test('markSeen: the next "what did I miss" starts where the last one ended; hours overrides', () => {
  let t = NOW;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notif-'));
  const dbPath = makeDb(dir, ROWS);
  const reader = createNotificationReader({ userDataDir: dir, dbPath, platform: 'win32', now: () => t, log: { log() {}, warn() {} } });
  reader.setSettings({ enabled: true });
  assert.equal(reader.summary({ markSeen: true }).total, 4);
  t = NOW + 60000;
  assert.equal(reader.summary({}).total, 0);
  assert.equal(reader.summary({ hours: 48 }).total, 5);
  // Switching off forgets the mark.
  reader.setSettings({ enabled: false });
  reader.setSettings({ enabled: true });
  assert.equal(reader.status().lastSummaryAt, 0);
});

test('the app filter: only the chosen apps, or all except them; the hidden count is said', () => {
  const { reader } = setup();
  reader.setSettings({ enabled: true, mode: 'only', apps: ['MSTeams_8wekyb3d8bbwe!MSTeams'] });
  let res = reader.summary({});
  assert.deepEqual(res.items.map((i) => i.app), ['Microsoft Teams']);
  assert.equal(res.hidden, 3);
  reader.setSettings({ mode: 'except', apps: ['5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App'] });
  res = reader.summary({});
  assert.deepEqual(res.items.map((i) => i.app), ['Vendor Tool', 'Microsoft Teams']);
  assert.equal(reader.setSettings({ mode: 'some' }).code, 'bad_mode');
});

test('apps: the apps with notifications now, with readable names and counts; chosen apps stay listed', () => {
  const { reader } = setup();
  reader.setSettings({ enabled: true, mode: 'only', apps: ['Gone.App_123!App'] });
  const res = reader.apps();
  assert.equal(res.ok, true);
  const byName = Object.fromEntries(res.apps.map((a) => [a.name, a.count]));
  assert.equal(byName.WhatsApp, 2);
  assert.equal(byName['Microsoft Teams'], 1);
  assert.equal(byName['Google Chrome'], 1); // the condensed copy is not a toast
  assert.equal(byName['Vendor Tool'], 1);
  assert.ok(res.apps.some((a) => a.id === 'Gone.App_123!App' && a.count === 0));
});

test('locked (Face Lock or signed out): nothing is read or changed', () => {
  let locked = false;
  const { reader } = setup({ locked: () => locked });
  reader.setSettings({ enabled: true });
  locked = true;
  assert.equal(reader.summary({}).code, 'locked');
  assert.equal(reader.apps().code, 'locked');
  assert.equal(reader.setSettings({ enabled: false }).code, 'locked');
  assert.equal(reader.status().locked, true);
});

test('not Windows, no file, a layout Windows changed, or a file that cannot be opened: said plainly', () => {
  assert.equal(setup({ platform: 'linux' }).reader.status().available, 'not_windows');
  const gone = setup();
  fs.unlinkSync(gone.dbPath);
  gone.reader.setSettings({ enabled: true });
  assert.equal(gone.reader.summary({}).code, 'no_database');
  const changed = setup({ schema: 'other' });
  changed.reader.setSettings({ enabled: true });
  const res = changed.reader.summary({});
  assert.equal(res.code, 'unsupported');
  assert.match(res.message, /does not know/);
  assert.equal(changed.reader.status().lastError, 'unsupported');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notif-'));
  const dbPath = makeDb(dir, ROWS);
  const broken = createNotificationReader({ userDataDir: dir, dbPath, platform: 'win32', openDb: () => { throw new Error('SQLITE_BUSY'); }, log: { log() {}, warn() {} } });
  broken.setSettings({ enabled: true });
  assert.equal(broken.summary({}).code, 'unreadable');
});

test('the file is opened read-only: nothing is written to it', () => {
  const { reader, dbPath } = setup();
  reader.setSettings({ enabled: true });
  const before = fs.readFileSync(dbPath);
  reader.summary({});
  reader.apps();
  assert.ok(before.equals(fs.readFileSync(dbPath)));
  // and a write through the same kind of handle fails
  const db = new DatabaseSync(dbPath, { readOnly: true });
  assert.throws(() => db.exec('DELETE FROM Notification'));
  db.close();
});

test('toast XML and app names', () => {
  assert.deepEqual(toastText(toast('A &amp; B', 'line <b>two</b>')), ['A & B', 'line two']);
  assert.deepEqual(toastText('<toast><visual><binding template="ToastText02"><text id="1">Hi</text></binding></visual></toast>'), ['Hi']);
  assert.deepEqual(toastText('not xml'), []);
  assert.equal(appName('com.squirrel.slack.slack'), 'Slack');
  assert.equal(appName('Microsoft.ScreenSketch_8wekyb3d8bbwe!App'), 'Screen Sketch');
  assert.equal(appName('Microsoft.SkyDrive.Desktop'), 'OneDrive');
  assert.equal(appName('com.jarvis.desktop'), 'Jarvis');
  assert.equal(appName('x', 'ms-resource:AppName'), 'X');
  assert.equal(appName('Windows.SystemToast.SecurityAndMaintenance'), 'Windows');
  assert.equal(appName('Microsoft.Windows.SecHealthUI_cw5n1h2txyewy!SecHealthUI'), 'Windows Security');
  assert.match(defaultDbPath({ LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }), /Microsoft[\\/]Windows[\\/]Notifications[\\/]wpndatabase\.db$/);
});

test('IPC: four channels, input checked, the window gets the busy flag', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notif-'));
  const dbPath = makeDb(dir, ROWS);
  const sent = [];
  const win = { isDestroyed: () => false, webContents: { send: (ch, p) => sent.push({ ch, p }) } };
  registerNotificationReader({ userDataDir: dir, isLocked: () => false, getWindow: () => win, dbPath, platform: 'win32', now: () => NOW, log: { log() {}, warn() {} } });
  for (const ch of ['notif-reader:status', 'notif-reader:set', 'notif-reader:apps', 'notif-reader:summary']) assert.ok(handlers.has(ch), ch);
  return (async () => {
    assert.equal((await invoke('notif-reader:set', { enabled: 'yes' })).code, 'bad_request');
    assert.equal((await invoke('notif-reader:set', { mode: 'weird' })).code, 'bad_request');
    assert.equal((await invoke('notif-reader:summary', { hours: 500 })).code, 'bad_request');
    assert.equal((await invoke('notif-reader:set', { enabled: true, mode: 'except', apps: ['Chrome'] })).enabled, true);
    const res = await invoke('notif-reader:summary', { max: 2, markSeen: false });
    assert.equal(res.ok, true);
    assert.equal(res.items.length, 2);
    assert.equal(res.total, 4);
    assert.ok(sent.some((s) => s.ch === 'notif-reader:event' && s.p.type === 'busy' && s.p.reading === true));
    assert.ok(sent.some((s) => s.ch === 'notif-reader:event' && s.p.type === 'changed'));
  })();
});

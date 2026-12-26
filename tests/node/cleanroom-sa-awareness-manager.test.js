'use strict';
// Clean-room black-box tests for electron/services/awareness-manager.js (docs/cleanroom/services-a.md, section 10).
// Windows path: Electron, the PowerShell child and the clock are fakes; the manager is driven through
// its public methods, power events and watcher output lines only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

Object.defineProperty(process, 'platform', { value: 'win32' });

const servicesDir = path.join(__dirname, '..', '..', 'electron', 'services');
const power = Object.assign(new EventEmitter(), { idle: 0, getSystemIdleTime() { return this.idle; }, isOnBatteryPower: () => true });
const sent = [];
const win = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: (channel, payload) => sent.push([channel, payload]) } };
let focusedOwn = false;
const electronStub = {
  app: { getPath: () => os.tmpdir() },
  BrowserWindow: { getFocusedWindow: () => (focusedOwn ? {} : null) },
  powerMonitor: power,
  desktopCapturer: { getSources: async () => [] },
  screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => ({ id: 1 }), getAllDisplays: () => [] },
  nativeImage: {},
};
const electronPath = require.resolve('electron', { paths: [servicesDir] });
require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: electronStub };
let appLocked = false;
const indexPath = path.join(__dirname, '..', '..', 'electron', 'main', 'ipc', 'index.js');
require.cache[indexPath] = { id: indexPath, filename: indexPath, loaded: true, exports: { getFaceLockManager: () => ({ isLocked: () => appLocked }) } };

const spawned = [];
function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stdout.setEncoding = () => {};
  child.killed = 0;
  child.kill = () => { child.killed += 1; };
  return child;
}
const realLoad = Module._load;
Module._load = function load(request, parent, ...rest) {
  if (request === 'child_process') {
    return { spawn: (cmd, args, opts) => { const c = fakeChild(); spawned.push({ cmd, args, opts, child: c }); return c; } };
  }
  return realLoad.call(this, request, parent, ...rest);
};
let AwarenessManager;
let FOCUS_WATCH_PS1;
try {
  ({ AwarenessManager } = require('../../electron/services/awareness-manager'));
  ({ FOCUS_WATCH_PS1 } = require('../../electron/services/awareness-focus-watch'));
} finally { Module._load = realLoad; }

const events = (type) => sent.filter(([c, p]) => c === 'awareness:event' && p.type === type).map(([, p]) => p);
const line = (child, obj) => child.stdout.emit('data', `${JSON.stringify(obj)}\n`);

function fresh(t) {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: new Date(2026, 5, 15, 10, 0, 0).getTime() });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-aw-'));
  const mgr = new AwarenessManager({ userDataDir: dir });
  mgr.setWindow(win);
  sent.length = 0;
  spawned.length = 0;
  power.idle = 0;
  power.removeAllListeners();
  focusedOwn = false;
  appLocked = false;
  return { mgr, dir };
}

test('off by default: status, snapshot and look say so; nothing is spawned', async (t) => {
  const { mgr } = fresh(t);
  assert.deepEqual(mgr.status(), { ok: true, running: false, focusWatcher: false });
  const s = mgr.snapshot();
  assert.equal(s.ok, true);
  assert.equal(s.running, false);
  assert.deepEqual(s.digest, []);
  assert.equal(s.today, null);
  assert.deepEqual(s.todayApps, []);
  assert.deepEqual(s.recentDays, []);
  assert.equal(s.onBattery, true);
  assert.equal(mgr.micInCall(), null);
  assert.equal(mgr.currentFocus(), null);
  assert.deepEqual(await mgr.captureScreen(), { ok: false, error: 'awareness_off' });
  assert.equal(spawned.length, 0);
});

test('switched on (Windows): one PowerShell watcher from the profile folder, power events, a reply with the status', (t) => {
  const { mgr, dir } = fresh(t);
  const log = console.log; console.log = () => {};
  try {
    assert.deepEqual(mgr.configure({ enabled: true }), { ok: true, running: true, focusWatcher: true });
    assert.equal(spawned.length, 1);
    const { cmd, args, opts } = spawned[0];
    const script = path.join(dir, 'awareness', 'focus-watch.ps1');
    assert.equal(cmd, 'powershell.exe');
    assert.deepEqual(args, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-ParentPid', String(process.pid), '-IntervalMs', '2000']);
    assert.equal(opts.windowsHide, true);
    assert.equal(fs.readFileSync(script, 'utf8'), FOCUS_WATCH_PS1);
    for (const e of ['lock-screen', 'unlock-screen', 'suspend', 'resume']) assert.equal(power.listenerCount(e), 1, e);
    mgr.configure({ enabled: true });
    assert.equal(spawned.length, 1, 'switching on twice starts nothing more');
    mgr.stop();
    for (const e of ['lock-screen', 'unlock-screen', 'suspend', 'resume']) assert.equal(power.listenerCount(e), 0, e);
    assert.equal(spawned[0].child.killed, 1);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'awareness', 'diary.json'), 'utf8'));
    assert.deepEqual(Object.keys(saved).sort(), ['days', 'entries', 'savedAt']);
    assert.equal(saved.entries[0].kind, 'start');
  } finally { console.log = log; }
});

test('watcher lines: focus events without titles, the focused app, the call app on the microphone', (t) => {
  const { mgr } = fresh(t);
  const log = console.log; console.log = () => {};
  try {
    mgr.start();
    const child = spawned[0].child;
    child.stdout.emit('data', '\uFEFF{"app":"Code","title":"main.js","pid":1,"mic":"","display":false}\n{"app":"Co');
    const f = events('focus');
    assert.equal(f.length, 1);
    assert.deepEqual(Object.keys(f[0]).sort(), ['appChanged', 'at', 'own', 'type']);
    assert.equal(f[0].own, false);
    assert.equal(f[0].appChanged, true);
    child.stdout.emit('data', 'de","title":"util.js","pid":1,"mic":"Teams.exe|obs64","display":false}\n');
    assert.equal(events('focus').at(-1).appChanged, false);
    assert.deepEqual({ ...mgr.currentFocus(), since: 0 }, { app: 'Code', title: 'util.js', private: false, own: false, since: 0 });
    assert.equal(mgr.micInCall(), 'Teams');
    line(child, { app: 'Code', title: 'util.js', mic: 'obs64|Jarvis.exe|MSTeams_8wekyb3d8bbwe', display: false });
    assert.equal(mgr.micInCall(), 'MSTeams', 'the packaged-app suffix is dropped');
    assert.equal(events('focus').length, 2, 'same app and title: no event');
    line(child, { app: 'Code', title: 'util.js', mic: 'obs64|Jarvis Voice', display: false });
    assert.equal(mgr.micInCall(), null, 'recorders and Jarvis itself are not calls');
    line(child, { app: 'msedge', title: 'InPrivate - Microsoft Edge', mic: '', display: false });
    assert.equal(mgr.currentFocus().title, '(private)');
    assert.equal(mgr.currentFocus().private, true);
    focusedOwn = true;
    line(child, { app: 'electron', title: 'Jarvis', mic: '', display: false });
    assert.equal(mgr.currentFocus().app, 'Jarvis (this app)');
    assert.equal(mgr.currentFocus().own, true);
    assert.equal(events('focus').at(-1).own, true);
    child.stdout.emit('data', 'not json\n');
    mgr.stop();
    assert.equal(mgr.currentFocus(), null);
    assert.equal(mgr.micInCall(), null);
  } finally { console.log = log; }
});

test('look refusals: private window, Jarvis window, locked PC, locked app', async (t) => {
  const { mgr } = fresh(t);
  const log = console.log; console.log = () => {};
  try {
    mgr.start();
    const child = spawned[0].child;
    line(child, { app: 'chrome', title: 'New Incognito tab', mic: '', display: false });
    assert.deepEqual(await mgr.captureScreen(), { ok: false, error: 'private_window' });
    focusedOwn = true;
    line(child, { app: 'electron', title: 'x', mic: '', display: false });
    assert.deepEqual(await mgr.captureScreen(), { ok: false, error: 'jarvis_window' });
    focusedOwn = false;
    line(child, { app: 'Code', title: 'x', mic: '', display: false });
    power.emit('lock-screen');
    assert.deepEqual(await mgr.captureScreen(), { ok: false, error: 'locked' });
    power.emit('unlock-screen');
    appLocked = true;
    assert.deepEqual(await mgr.captureScreen(), { ok: false, error: 'app_locked' });
    mgr.stop();
  } finally { console.log = log; }
});

test('ticks every 10 s carry presence, call and stretch signals', (t) => {
  const { mgr } = fresh(t);
  const log = console.log; console.log = () => {};
  try {
    mgr.start();
    power.idle = 7;
    t.mock.timers.tick(10000);
    const tick = events('tick').at(-1);
    assert.deepEqual(Object.keys(tick).sort(), ['at', 'away', 'idleSeconds', 'locked', 'micInCallBy', 'screenAwake', 'stretchMinutes', 'type', 'watching']);
    assert.equal(tick.idleSeconds, 7);
    assert.equal(tick.away, false);
    assert.equal(tick.watching, false);
    assert.equal(tick.micInCallBy, null);
    mgr.stop();
  } finally { console.log = log; }
});

test('away after 180 s without input, back when input returns; a playing screen counts as watching', (t) => {
  const { mgr } = fresh(t);
  const log = console.log; console.log = () => {};
  try {
    mgr.start();
    const child = spawned[0].child;
    power.idle = 200;
    t.mock.timers.tick(5000);
    assert.equal(mgr.snapshot().away, true);
    t.mock.timers.tick(10 * 60 * 1000);
    power.idle = 2;
    t.mock.timers.tick(5000);
    const back = events('back').at(-1);
    assert.equal(back.awayMinutes, 13, 'away counted from when input stopped (200 s before the first poll): 805 s');
    assert.equal(back.watched, false);
    assert.equal(mgr.snapshot().away, false);
    assert.equal(mgr.snapshot().activeStretchMinutes, 0, 'a long absence restarts the stretch');
    // A video keeps the screen awake: idle is not "away", and is reported as watching.
    line(child, { app: 'vlc', title: 'film', mic: '', display: true });
    power.idle = 600;
    t.mock.timers.tick(5000);
    const snap = mgr.snapshot();
    assert.equal(snap.away, false);
    assert.equal(snap.watching, true);
    assert.ok(snap.digest.some((l) => l.includes('stepped away')));
    mgr.stop();
  } finally { console.log = log; }
});

test('unlock and wake are sent with the minutes away; sleep saves the diary at once', (t) => {
  const { mgr, dir } = fresh(t);
  const log = console.log; console.log = () => {};
  try {
    mgr.start();
    power.emit('lock-screen');
    assert.equal(mgr.snapshot().locked, true);
    power.emit('unlock-screen');
    assert.deepEqual(events('unlock').map(({ type, awayMinutes }) => ({ type, awayMinutes })), [{ type: 'unlock', awayMinutes: 0 }]);
    power.emit('suspend');
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'awareness', 'diary.json'), 'utf8'));
    assert.equal(saved.entries.at(-1).kind, 'sleep');
    t.mock.timers.tick(90 * 60 * 1000);
    power.emit('resume');
    assert.equal(events('wake').at(-1).awayMinutes, 90);
    const digest = mgr.snapshot().digest;
    assert.ok(digest.some((l) => l.endsWith('computer woke up after 1h 30m')));
    assert.ok(digest.some((l) => l.endsWith('locked the computer')));
    mgr.stop();
  } finally { console.log = log; }
});

test('a watcher that dies is started again after 5 s, 10 s, 15 s, 20 s, then given up', (t) => {
  const { mgr } = fresh(t);
  const log = console.log; const warn = console.warn; console.log = () => {}; console.warn = () => {};
  try {
    mgr.start();
    for (let i = 1; i <= 4; i += 1) {
      spawned.at(-1).child.emit('exit', 1);
      assert.equal(mgr.status().focusWatcher, false);
      t.mock.timers.tick(5000 * i);
      assert.equal(spawned.length, i + 1, `restart ${i}`);
    }
    spawned.at(-1).child.emit('exit', 1);
    t.mock.timers.tick(60000);
    assert.equal(spawned.length, 5);
    assert.equal(mgr.status().running, true, 'Awareness carries on without window names');
    mgr.stop();
  } finally { console.log = log; console.warn = warn; }
});

test('writeLog: one line per entry, clipped, rotated past 1 MB', (t) => {
  const { mgr, dir } = fresh(t);
  const file = path.join(dir, 'awareness', 'awareness.log');
  assert.deepEqual(mgr.writeLog({ type: 'speak', message: 'said hello', details: { a: 1 } }), { ok: true });
  assert.deepEqual(mgr.writeLog({ message: 'm'.repeat(400), details: 'x  \n y'.repeat(200) }), { ok: true });
  mgr.writeLog({});
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  assert.match(lines[0], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z \[speak\] said hello \| \{"a":1\}$/);
  assert.ok(lines[1].includes(`[info] ${'m'.repeat(300)} | `));
  assert.equal(lines[1].split(' | ')[1].length, 600);
  assert.ok(!lines[1].includes('\n'));
  assert.match(lines[2], /Z \[info\] $/);
  fs.writeFileSync(file, 'x'.repeat(1024 * 1024 + 1));
  mgr.writeLog({ message: 'fresh' });
  assert.ok(fs.existsSync(`${file}.old`));
  assert.match(fs.readFileSync(file, 'utf8'), /\[info\] fresh\n$/);
});

test('switched off: a diary older than 18 h is deleted, a newer one kept', async (t) => {
  const { mgr, dir } = fresh(t);
  t.mock.timers.reset();
  const diary = path.join(dir, 'awareness', 'diary.json');
  fs.mkdirSync(path.dirname(diary), { recursive: true });
  fs.writeFileSync(diary, '{}');
  const wait = async () => { for (let i = 0; i < 50; i += 1) await new Promise((r) => setImmediate(r)); };
  mgr.configure({ enabled: false });
  await wait();
  assert.equal(fs.existsSync(diary), true);
  const old = (Date.now() - 19 * 60 * 60 * 1000) / 1000;
  fs.utimesSync(diary, old, old);
  mgr.configure({ enabled: false });
  for (let i = 0; i < 20 && fs.existsSync(diary); i += 1) await wait();
  assert.equal(fs.existsSync(diary), false);
});

// Production readiness 5A (26 Dec 2026): the look sign may hold the picture back for a moment
// (sign.beforeCapture). A private window or this app coming to the front, or the PC locking, during
// that wait used to be missed: the check after the picture looked only at "switched off" and Face Lock.
test('checked again after the picture: a private window, this app or a locked PC that came up meanwhile means no picture', async (t) => {
  const { mgr } = fresh(t);
  const log = console.log; console.log = () => {};
  const realSources = electronStub.desktopCapturer.getSources;
  const thumb = { isEmpty: () => false, toJPEG: () => Buffer.from('jpeg') };
  electronStub.desktopCapturer.getSources = async () => [{ display_id: '1', thumbnail: thumb }];
  try {
    mgr.start();
    const child = spawned[0].child;
    const flashes = [];
    const signThat = (change) => ({ beforeCapture: async () => change(), flash: (ids) => flashes.push(ids) });
    line(child, { app: 'Code', title: 'x', mic: '', display: false });
    const ok = await mgr._capturerPicture(signThat(() => {}));
    assert.equal(ok.ok, true, 'nothing changed: the picture is returned');
    line(child, { app: 'Code', title: 'x', mic: '', display: false });
    assert.deepEqual(await mgr._capturerPicture(signThat(() => line(child, { app: 'chrome', title: 'New Incognito tab', mic: '', display: false }))), { ok: false, error: 'private_window' });
    line(child, { app: 'Code', title: 'y', mic: '', display: false });
    assert.deepEqual(await mgr._capturerPicture(signThat(() => { focusedOwn = true; line(child, { app: 'electron', title: 'z', mic: '', display: false }); })), { ok: false, error: 'jarvis_window' });
    focusedOwn = false;
    line(child, { app: 'Code', title: 'w', mic: '', display: false });
    assert.deepEqual(await mgr._capturerPicture(signThat(() => power.emit('lock-screen'))), { ok: false, error: 'locked' });
    power.emit('unlock-screen');
    assert.equal(flashes.length, 1, 'the sign flashes only for the picture that was returned');
    mgr.stop();
  } finally {
    electronStub.desktopCapturer.getSources = realSources;
    console.log = log;
  }
});

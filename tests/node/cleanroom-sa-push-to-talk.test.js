'use strict';
// Clean-room black-box tests for electron/services/push-to-talk.js (docs/cleanroom/services-a.md, section 14).
// Windows path: Electron and the helper process are fakes; the service is driven through its exports,
// IPC handlers and the helper's line protocol.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

Object.defineProperty(process, 'platform', { value: 'win32' });

const servicesDir = path.join(__dirname, '..', '..', 'electron', 'services');
const handles = new Map();
const allWindows = [];
const electronPath = require.resolve('electron', { paths: [servicesDir] });
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true,
  exports: { ipcMain: { handle: (c, fn) => handles.set(c, fn), on() {} }, BrowserWindow: { getAllWindows: () => allWindows } },
};
const spawned = [];
const realLoad = Module._load;
Module._load = function load(request, parent, ...rest) {
  if (request === 'child_process') {
    return {
      spawn: (cmd, args, opts) => {
        const c = new EventEmitter();
        c.stdout = Object.assign(new EventEmitter(), { setEncoding() {} });
        c.stderr = Object.assign(new EventEmitter(), { setEncoding() {} });
        c.stdin = Object.assign(new EventEmitter(), { written: [], write(s) { this.written.push(s); } });
        c.killed = 0;
        c.kill = () => { c.killed += 1; };
        spawned.push({ cmd, args, opts, child: c });
        return c;
      },
    };
  }
  return realLoad.call(this, request, parent, ...rest);
};
let ptt;
try { ptt = require('../../electron/services/push-to-talk'); } finally { Module._load = realLoad; }
const { PushToTalk, PTT_HELPER_PS1, supportedPlatform } = ptt;

function makeWin() {
  const w = new EventEmitter();
  w.sent = [];
  w.isDestroyed = () => false;
  w.webContents = { send: (c, p) => w.sent.push([c, p]) };
  return w;
}
function make({ file, isLocked } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-ptt-'));
  if (file !== undefined) fs.writeFileSync(path.join(dir, 'push-to-talk.json'), typeof file === 'string' ? file : JSON.stringify(file));
  const p = new PushToTalk({ userDataDir: dir, isLocked });
  return { p, dir };
}
const say = (child, obj) => child.stdout.emit('data', `${JSON.stringify(obj)}\r\n`);
const quiet = (fn) => { const w = console.warn; console.warn = () => {}; try { return fn(); } finally { console.warn = w; } };

test('the helper script is template-literal safe and takes the four parameters', () => {
  assert.match(PTT_HELPER_PS1, /^param\(\[int\]\$ParentPid = 0, \[int\]\$Mods = 0, \[int\]\$Vk = 0, \[int\]\$Scan = 0\)/);
  assert.ok(!PTT_HELPER_PS1.includes('\\'));
  assert.ok(!PTT_HELPER_PS1.includes('`'));
  assert.ok(!PTT_HELPER_PS1.includes('${'));
  assert.equal(supportedPlatform('win32'), true);
  assert.equal(supportedPlatform('darwin'), false);
});

test('a new install: conversation mode, the key below Esc, helper off', async () => {
  const { p } = make();
  p.registerIpc();
  p.registerIpc();
  assert.equal(p.mode(), 'conversation');
  assert.deepEqual(await handles.get('ptt:get-state')(), {
    mode: 'conversation',
    shortcut: { code: 'Backquote', mods: [], label: '`' },
    defaultLabel: '`',
    defaultBlockedBy: null,
    supported: { shortcut: true },
    status: { state: 'off', error: null },
  });
  assert.deepEqual(p.status, { state: 'off', error: null });
});

test('set-prefs: refusals carry a code and the current state; good changes are saved as version 2', async () => {
  const { p, dir } = make();
  p.registerIpc();
  const set = handles.get('ptt:set-prefs');
  assert.equal((await set({}, null)).code, 'bad_request');
  assert.equal((await set({}, { mode: 'always' })).code, 'bad_mode');
  const bad = await set({}, { shortcut: { code: 'KeyK', mods: [] } });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'needs_modifier');
  assert.equal(typeof bad.message, 'string');
  assert.ok(bad.state);
  const ok = await set({}, { shortcut: { code: 'KeyK', mods: ['alt', 'ctrl'] } });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.state.shortcut, { code: 'KeyK', mods: ['ctrl', 'alt'], label: 'Ctrl + Alt + K' });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'push-to-talk.json'), 'utf8')), { v: 2, mode: 'conversation', shortcut: { code: 'KeyK', mods: ['ctrl', 'alt'] } });
  await set({}, { shortcut: 'default', mode: 'ptt' });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'push-to-talk.json'), 'utf8')), { v: 2, mode: 'ptt', shortcut: null });
  assert.equal(p.mode(), 'ptt');
});

test('the saved file: an old v1 default means "not chosen"; a broken file means defaults', () => {
  const legacy = make({ file: { mode: 'ptt', shortcut: { code: 'Space', mods: ['ctrl', 'alt'] } } }).p;
  assert.equal(legacy.mode(), 'ptt');
  assert.equal(legacy._state().shortcut.code, 'Backquote');
  const v2 = make({ file: { v: 2, mode: 'ptt', shortcut: { code: 'Space', mods: ['alt', 'ctrl'] } } }).p;
  assert.equal(v2._state().shortcut.label, 'Ctrl + Alt + Space');
  const chosen = make({ file: { mode: 'conversation', shortcut: { code: 'KeyK', mods: ['ctrl', 'alt'] } } }).p;
  assert.equal(chosen._state().shortcut.label, 'Ctrl + Alt + K');
  const invalid = make({ file: { v: 2, mode: 'x', shortcut: { code: 'Nope' } } }).p;
  assert.equal(invalid.mode(), 'conversation');
  assert.equal(invalid._state().shortcut.code, 'Backquote');
  assert.equal(make({ file: '{oops' }).p.mode(), 'conversation');
});

test('ptt mode with a window starts the helper; ready, then hotkey repeats reach the window as press / hold / release', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  spawned.length = 0;
  const { p, dir } = make({ file: { v: 2, mode: 'ptt', shortcut: null } });
  const win = makeWin();
  allWindows.length = 0;
  allWindows.push(win);
  p.setWindow(win);
  assert.equal(spawned.length, 1);
  const { cmd, args, opts, child } = spawned[0];
  const script = path.join(dir, 'ptt', 'ptt-helper.ps1');
  assert.equal(cmd, 'powershell.exe');
  assert.deepEqual(args, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-ParentPid', String(process.pid), '-Mods', '0', '-Vk', '192', '-Scan', '41']);
  assert.equal(opts.windowsHide, true);
  assert.equal(fs.readFileSync(script, 'utf8'), PTT_HELPER_PS1);
  assert.deepEqual(p.status, { state: 'starting', error: null });
  child.stdout.emit('data', '\uFEFF{"ev":"ready","ok":1,"error":0,"delay":250,"interval":40}\n');
  assert.deepEqual(p.status, { state: 'ready', error: null });
  assert.ok(win.sent.some(([c, s]) => c === 'ptt:state' && s.status.state === 'ready'));
  say(child, { ev: 'hk' });
  say(child, { ev: 'hk' });
  t.mock.timers.tick(200);
  const types = win.sent.filter(([c]) => c === 'ptt:event').map(([, e]) => e.type);
  assert.deepEqual(types, ['press', 'hold', 'release']);
  const ev = win.sent.find(([c]) => c === 'ptt:event')[1];
  assert.deepEqual(Object.keys(ev).sort(), ['at', 'type']);
  // Shutdown asks the helper to quit, then kills it.
  p.shutdown();
  assert.deepEqual(child.stdin.written, ['quit\n']);
  t.mock.timers.tick(600);
  assert.equal(child.killed, 1);
  assert.deepEqual(p.status, { state: 'starting', error: null }, 'still wanted: shown as starting');
});

test('locked: no press, hold or tap reaches the window; a release still does', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  spawned.length = 0;
  let locked = true;
  const { p } = make({ file: { v: 2, mode: 'ptt', shortcut: null }, isLocked: () => locked });
  const win = makeWin();
  p.setWindow(win);
  const child = spawned[0].child;
  say(child, { ev: 'ready', ok: 1 });
  say(child, { ev: 'hk' });
  say(child, { ev: 'hk' });
  t.mock.timers.tick(1000);
  assert.deepEqual(win.sent.filter(([c]) => c === 'ptt:event').map(([, e]) => e.type), ['release']);
  locked = false;
  say(child, { ev: 'hk' });
  say(child, { ev: 'up' });
  assert.deepEqual(win.sent.filter(([c]) => c === 'ptt:event').map(([, e]) => e.type), ['release', 'press', 'tap']);
  p.shutdown();
});

test('ready failures: taken (1409), register, and a default key that types a letter moves to Ctrl + Space', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const win = makeWin();
  spawned.length = 0;
  const a = make({ file: { v: 2, mode: 'ptt', shortcut: { code: 'KeyK', mods: ['ctrl', 'alt'] } } }).p;
  a.setWindow(win);
  quiet(() => say(spawned.at(-1).child, { ev: 'ready', ok: 0, error: 1409 }));
  assert.deepEqual(a.status, { state: 'error', error: 'taken' });
  a.shutdown();
  const b = make({ file: { v: 2, mode: 'ptt', shortcut: { code: 'KeyK', mods: ['ctrl', 'alt'] } } }).p;
  b.setWindow(win);
  quiet(() => say(spawned.at(-1).child, { ev: 'ready', ok: 0, error: 5 }));
  assert.deepEqual(b.status, { state: 'error', error: 'register' });
  b.shutdown();
  const c = make({ file: { v: 2, mode: 'ptt', shortcut: { code: 'KeyK', mods: ['ctrl', 'alt'] } } }).p;
  c.setWindow(win);
  quiet(() => say(spawned.at(-1).child, { ev: 'ready', ok: 0, error: -2, ch: 'k' }));
  assert.deepEqual(c.status, { state: 'error', error: 'letter' }, 'a key the user chose: a clear error');
  c.shutdown();
  const before = spawned.length;
  const d = make({ file: { v: 2, mode: 'ptt', shortcut: null } }).p;
  d.setWindow(win);
  quiet(() => say(spawned.at(-1).child, { ev: 'ready', ok: 0, error: -2, ch: 'ذ' }));
  assert.equal(spawned.length, before + 2, 'the helper is started again with the fallback');
  assert.deepEqual(spawned.at(-1).args.slice(-6), ['-Mods', '2', '-Vk', '32', '-Scan', '0']);
  const st = d._state();
  assert.equal(st.defaultBlockedBy, 'ذ');
  assert.equal(st.defaultLabel, 'Ctrl + Space');
  assert.equal(st.shortcut.label, 'Ctrl + Space');
  d.shutdown();
});

test('no ready within 20 s is a helper error; unexpected exits restart up to 3 times', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  spawned.length = 0;
  const win = makeWin();
  const a = make({ file: { v: 2, mode: 'ptt', shortcut: null } }).p;
  a.setWindow(win);
  quiet(() => t.mock.timers.tick(20000));
  assert.deepEqual(a.status, { state: 'error', error: 'helper' });
  a.shutdown();
  spawned.length = 0;
  const b = make({ file: { v: 2, mode: 'ptt', shortcut: null } }).p;
  b.setWindow(win);
  for (let i = 1; i <= 3; i += 1) {
    quiet(() => spawned.at(-1).child.emit('exit', 1));
    assert.equal(b.status.state, 'starting');
    t.mock.timers.tick(1500 * i);
    assert.equal(spawned.length, i + 1, `restart ${i}`);
  }
  quiet(() => spawned.at(-1).child.emit('exit', 1));
  assert.deepEqual(b.status, { state: 'error', error: 'helper' });
  b.shutdown();
});

test('conversation mode or no window: no helper', () => {
  spawned.length = 0;
  const a = make().p;
  a.setWindow(makeWin());
  const b = make({ file: { v: 2, mode: 'ptt', shortcut: null } }).p;
  b.setWindow(null);
  assert.equal(spawned.length, 0);
  assert.deepEqual(b.status, { state: 'off', error: null });
});

'use strict';
// Clean-room black-box tests for electron/services/desktop-presence-native.js (docs/cleanroom/services-b.md, section 11).
// PowerShell is never started: child_process.spawn is replaced before the module loads.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { PassThrough } = require('stream');
const { EventEmitter } = require('events');

const spawns = [];
const realLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  const real = realLoad.apply(this, arguments);
  if (request === 'child_process' && parent && /desktop-presence-native\.js$/.test(parent.filename || '')) {
    return { ...real, spawn: (command, args, opts) => { const child = fakeChild(); spawns.push({ command, args, opts, child }); return child; } };
  }
  return real;
};
const { PresenceNative, PRESENCE_HELPER_PS1, hwndToString } = require('../../electron/services/desktop-presence-native');
Module._load = realLoad;

function fakeChild() {
  const c = new EventEmitter();
  c.stdout = new PassThrough();
  c.stderr = new PassThrough();
  c.lines = [];
  c.killed = 0;
  c.stdin = Object.assign(new EventEmitter(), { writable: true, write: (s) => { c.lines.push(String(s)); return true; } });
  c.kill = () => { c.killed += 1; };
  c.say = (obj) => c.stdout.write(`${JSON.stringify(obj)}\n`);
  return c;
}

const tick = () => new Promise((r) => setImmediate(r));
const realPlatform = process.platform;
const setPlatform = (p) => Object.defineProperty(process, 'platform', { value: p, configurable: true });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-presence-native-'));

test('hwndToString: 8-byte and 4-byte little-endian buffers, anything else as text', () => {
  const b8 = Buffer.alloc(8); b8.writeBigUInt64LE(0x1234567890n);
  assert.equal(hwndToString(b8), String(0x1234567890));
  const b4 = Buffer.alloc(4); b4.writeUInt32LE(65538);
  assert.equal(hwndToString(b4), '65538');
  assert.equal(hwndToString(42), '42');
  assert.equal(hwndToString(null), '0');
});

test('helper script: lives in a JS template, so no backslash, backtick or dollar-brace; takes -ParentPid', () => {
  assert.equal(typeof PRESENCE_HELPER_PS1, 'string');
  assert.ok(!PRESENCE_HELPER_PS1.includes('\\'));
  assert.ok(!PRESENCE_HELPER_PS1.includes('`'));
  assert.ok(!PRESENCE_HELPER_PS1.includes('${'));
  assert.match(PRESENCE_HELPER_PS1, /param\(\[int\]\$ParentPid = 0\)/);
  for (const cmd of ['attach', 'place', 'refresh', 'probe', 'mic-ignore', 'quit']) assert.ok(PRESENCE_HELPER_PS1.includes(`"${cmd}"`) || PRESENCE_HELPER_PS1.includes(`("${cmd}")`), cmd);
});

test('supported only on Windows; acquire elsewhere resolves false and starts nothing', async () => {
  try {
    setPlatform('linux');
    assert.equal(PresenceNative.supported(), false);
    const p = new PresenceNative({ dir: tmp() });
    assert.equal(await p.acquire('overlay'), false);
    assert.equal(spawns.length, 0);
    setPlatform('win32');
    assert.equal(PresenceNative.supported(), true);
  } finally { setPlatform(realPlatform); }
});

test('setMicIgnore cleans the list (no | or newlines, lower case, at most 32) and sends it only when a helper runs', () => {
  const p = new PresenceNative({ dir: tmp() });
  p.setMicIgnore(['C:#Apps#Jarvis.EXE', ' a|b ', 'x\ny', '', null, ...Array.from({ length: 40 }, (_, i) => `p${i}`)]);
  assert.equal(p.micIgnore.length, 32);
  assert.deepEqual(p.micIgnore.slice(0, 3), ['c:#apps#jarvis.exe', 'ab', 'xy']);
  p.setMicIgnore('not a list');
  assert.deepEqual(p.micIgnore, []);
  assert.equal(p._write('probe'), false, 'no helper: nothing written');
});

test('acquire starts one helper: script file, PowerShell arguments, ready resolves and resends mic-ignore', async () => {
  try {
    setPlatform('win32');
    const dir = path.join(tmp(), 'nested');
    const p = new PresenceNative({ dir });
    p.setMicIgnore(['*\\jarvis.exe'.replace('\\', '#')]);
    const before = spawns.length;
    const a = p.acquire('overlay');
    const b = p.acquire('wallpaper');
    assert.equal(spawns.length, before + 1, 'two users share one helper');
    const s = spawns.at(-1);
    const script = path.join(dir, 'presence-helper.ps1');
    assert.equal(fs.readFileSync(script, 'utf8'), PRESENCE_HELPER_PS1);
    assert.equal(s.command, 'powershell.exe');
    assert.deepEqual(s.args, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-ParentPid', String(process.pid)]);
    assert.equal(s.opts.windowsHide, true);
    s.child.stdout.write('\uFEFF{"ev":"ready"}\r\n');
    assert.equal(await a, true);
    assert.equal(await b, true);
    assert.deepEqual(s.child.lines, ['mic-ignore *#jarvis.exe\n']);

    const seen = [];
    p.on('screen', (st) => seen.push(st));
    s.child.say({ ev: 'screen', fullscreen: 1, covered: true, mic: 0 });
    s.child.stdout.write('garbage line\n');
    await tick();
    assert.deepEqual(seen, [{ fullscreen: true, covered: true, mic: false }]);
    assert.deepEqual(p.screen, { fullscreen: true, covered: true, mic: false });

    p.probe();
    assert.equal(s.child.lines.at(-1), 'probe\n');

    const hwnd = Buffer.alloc(8); hwnd.writeBigUInt64LE(777n);
    const pending = p.attach(hwnd);
    await tick();
    const sent = s.child.lines.at(-1);
    const m = /^attach (r\d+) 777\n$/.exec(sent);
    assert.ok(m, sent);
    s.child.say({ ev: 'attach', id: m[1], ok: true, mode: 'raised', inset: '', parent: 5 });
    assert.deepEqual(await pending, { ev: 'attach', id: m[1], ok: true, mode: 'raised', inset: '', parent: 5 });

    const placing = p.place(hwnd);
    assert.match(s.child.lines.at(-1), /^place r\d+ 777\n$/);
    const refreshing = p.refresh();
    assert.match(s.child.lines.at(-1), /^refresh r\d+\n$/);

    p.release('overlay');
    assert.ok(p.child, 'still one user');
    p.release('wallpaper');
    assert.equal(p.child, null);
    assert.equal(s.child.lines.at(-1), 'quit\n');
    assert.deepEqual(await placing, { ok: false, error: 'stopped' });
    assert.deepEqual(await refreshing, { ok: false, error: 'stopped' });
    assert.deepEqual(p.screen, { fullscreen: false, covered: false, mic: false });
    assert.deepEqual(await p.place(hwnd), { ok: false });
    assert.deepEqual(await p.refresh(), { ok: false });
  } finally { setPlatform(realPlatform); }
});

test('the helper ending: pending replies get helper_exit, an exit event, and no restart without users', async () => {
  try {
    setPlatform('win32');
    const p = new PresenceNative({ dir: tmp() });
    const started = p.acquire('overlay');
    const s = spawns.at(-1);
    s.child.say({ ev: 'ready' });
    await started;
    const req = p._request('place', '1');
    let exits = 0;
    p.on('exit', () => { exits += 1; });
    p.users.clear();
    const { warn } = console; console.warn = () => {};
    try { s.child.emit('exit', 1); } finally { console.warn = warn; }
    assert.deepEqual(await req, { ok: false, error: 'helper_exit' });
    assert.equal(exits, 1);
    assert.equal(p.child, null);
    assert.equal(p.restarts, 0);
  } finally { setPlatform(realPlatform); }
});

test('a request with no helper answers helper_down at once', async () => {
  const p = new PresenceNative({ dir: tmp() });
  assert.deepEqual(await p._request('refresh', ''), { ok: false, error: 'helper_down' });
  assert.equal(p.pending.size, 0);
});

test('a helper that never says ready within 20 s is killed, and the next acquire starts only one new helper (owner finding 2)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    setPlatform('win32');
    const p = new PresenceNative({ dir: tmp() });
    const before = spawns.length;
    const first = p.acquire('overlay');
    const stuck = spawns.at(-1).child;
    t.mock.timers.tick(20000);
    assert.equal(await first, false);
    assert.equal(stuck.killed, 1, 'the silent helper is killed, not left running');
    stuck.emit('exit', 1);
    await tick();
    const second = p.acquire('overlay');
    assert.equal(spawns.length, before + 2);
    assert.equal(spawns.at(-1).child.killed, 0);
    spawns.at(-1).child.say({ ev: 'ready' });
    assert.equal(await second, true);
    p.stop();
  } finally { setPlatform(realPlatform); t.mock.timers.reset(); }
});

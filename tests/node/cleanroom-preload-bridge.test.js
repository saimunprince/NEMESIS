'use strict';
// Clean-room black-box tests for electron/preload.js (docs/cleanroom/preload.md).
// The preload is run in a sandbox with a fake `electron` module; only what it exposes to the
// page and what it asks of ipcRenderer is checked, plus the allowlist line format other tools parse.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const FILE = path.join(ROOT, 'electron', 'preload.js');
const SRC = fs.readFileSync(FILE, 'utf8');
const LINE = /^\s+'([a-zA-Z0-9:_-]+)',$/gm; // the form tools/check-ipc.js reads
const ALLOWED = [...SRC.matchAll(LINE)].map((m) => m[1]);

function load({ sendSync } = {}) {
  const exposed = {};
  const order = [];
  const calls = { invoke: [], send: [], sendSync: [], on: [], removed: [] };
  const listeners = new Map();
  const warnings = [];
  const ipcRenderer = {
    invoke: (ch, ...args) => { calls.invoke.push([ch, ...args]); return Promise.resolve({ echoed: ch, args }); },
    send: (ch, ...args) => { calls.send.push([ch, ...args]); },
    sendSync: (ch, ...args) => {
      calls.sendSync.push([ch, ...args]);
      return sendSync ? sendSync(ch, ...args) : { plan: 'x' };
    },
    on: (ch, fn) => { calls.on.push(ch); if (!listeners.has(ch)) listeners.set(ch, new Set()); listeners.get(ch).add(fn); },
    removeListener: (ch, fn) => { calls.removed.push(ch); listeners.get(ch)?.delete(fn); },
  };
  const contextBridge = { exposeInMainWorld: (key, value) => { order.push(key); exposed[key] = value; } };
  const fakeRequire = (name) => {
    if (name === 'electron') return { contextBridge, ipcRenderer };
    throw new Error(`preload must not require ${name}`);
  };
  const fakeConsole = { warn: (...a) => warnings.push(a.join(' ')), log: () => {}, error: () => {} };
  const fn = vm.compileFunction(SRC, ['require', 'console', 'module', 'exports'], { filename: FILE });
  const mod = { exports: {} };
  fn(fakeRequire, fakeConsole, mod, mod.exports);
  const fire = (ch, ...args) => { for (const l of listeners.get(ch) || []) l({ sender: 'evt' }, ...args); };
  return { exposed, order, calls, listeners, warnings, fire };
}

test('allowlist: one quoted channel per line between the markers, unique', () => {
  assert.ok(ALLOWED.length > 300, `parsed ${ALLOWED.length}`);
  assert.strictEqual(new Set(ALLOWED).size, ALLOWED.length, 'no duplicates');
  // CRLF or LF: JS treats \r as a line end for ^ and $ in multiline mode, so both parse.
  const start = SRC.indexOf('// @generated-ipc-allowlist:start');
  const end = SRC.indexOf('// @generated-ipc-allowlist:end');
  assert.ok(start >= 0 && end > start, 'markers present and ordered');
  const between = SRC.slice(start, end);
  for (const ch of ALLOWED) assert.ok(between.includes(`'${ch}',`), `${ch} sits between the markers`);
  for (const ch of ALLOWED) assert.match(ch, /^[a-zA-Z0-9:_-]+$/);
});

test('allowlist equals the set of registered handlers (tools/check-ipc.js: owed 0, unreachable 0)', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'check-ipc.js')], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, new RegExp(`allowlist ${ALLOWED.length} `));
  assert.match(r.stdout, /owed 0 · unreachable 0/);
});

test('high-risk channels are never on the list', () => {
  const NEVER = ['system-exec-command', 'system-fs-op', 'kill-process', 'http-fetch', 'keyboard-type', 'desktop-mouse-click', 'desktop-open-application', 'shell:run', 'eval'];
  for (const ch of NEVER) assert.ok(!ALLOWED.includes(ch), ch);
});

test('the page gets exactly two globals: jarvisConfig first, then electronAPI with invoke/send/on', () => {
  const { exposed, order } = load();
  assert.deepStrictEqual(order, ['jarvisConfig', 'electronAPI']);
  assert.deepStrictEqual(Object.keys(exposed.electronAPI).sort(), ['invoke', 'on', 'send']);
  for (const k of ['invoke', 'on', 'send']) assert.strictEqual(typeof exposed.electronAPI[k], 'function');
});

test('jarvisConfig: a frozen copy of the synchronous app-config:sync answer', () => {
  const answer = { plan: 'free', language: 'en' };
  const { exposed, calls } = load({ sendSync: () => answer });
  assert.deepStrictEqual(calls.sendSync, [['app-config:sync']]);
  assert.deepStrictEqual({ ...exposed.jarvisConfig }, answer);
  assert.ok(Object.isFrozen(exposed.jarvisConfig));
  assert.notStrictEqual(exposed.jarvisConfig, answer, 'a copy, not the answer object');
});

test('jarvisConfig is {} when the sync call throws or answers nothing', () => {
  for (const sendSync of [() => { throw new Error('no main'); }, () => null, () => undefined]) {
    const { exposed } = load({ sendSync });
    assert.deepStrictEqual({ ...exposed.jarvisConfig }, {});
    assert.ok(Object.isFrozen(exposed.jarvisConfig));
  }
});

test('invoke: every listed channel passes through with its arguments and the main answer', async () => {
  const { exposed, calls } = load();
  for (const ch of ALLOWED) {
    const res = await exposed.electronAPI.invoke(ch, 1, { a: 2 });
    assert.deepStrictEqual(res, { echoed: ch, args: [1, { a: 2 }] });
  }
  assert.strictEqual(calls.invoke.length, ALLOWED.length);
  assert.deepStrictEqual(calls.invoke[0].slice(1), [1, { a: 2 }]);
});

test('invoke: an unlisted or non-string channel is a rejected promise with the fixed message parts', async () => {
  const { exposed, calls, warnings } = load();
  for (const bad of ['system-exec-command', 'weather:get ', 'WEATHER:GET', '', 42, null, undefined, { toString: () => 'weather:get' }]) {
    const p = exposed.electronAPI.invoke(bad, 'x');
    assert.ok(p instanceof Promise, 'returns a promise, does not throw');
    await assert.rejects(p, (err) => {
      assert.ok(err instanceof Error);
      assert.ok(err.message.includes(`No handler registered for '${String(bad)}'`), err.message);
      assert.ok(err.message.includes('blocked by preload allowlist'), err.message);
      assert.ok(err.message.includes('invoke'), err.message);
      return true;
    });
  }
  assert.strictEqual(calls.invoke.length, 0, 'nothing reached ipcRenderer');
  assert.ok(warnings.length >= 1, 'a refusal is logged');
});

test('send: listed channels go through, unlisted ones are dropped without throwing', () => {
  const { exposed, calls, warnings } = load();
  exposed.electronAPI.send('weather:get', 'a', 2);
  assert.deepStrictEqual(calls.send, [['weather:get', 'a', 2]]);
  assert.doesNotThrow(() => exposed.electronAPI.send('kill-process', 1));
  assert.doesNotThrow(() => exposed.electronAPI.send(7));
  assert.strictEqual(calls.send.length, 1);
  assert.ok(warnings.some((w) => w.includes("No handler registered for 'kill-process'") && w.includes('send')));
  assert.strictEqual(exposed.electronAPI.send('weather:get'), undefined);
});

test('on: a listed event channel is subscribed; the callback gets the arguments without the event', () => {
  const { exposed, calls, fire } = load();
  const got = [];
  const off = exposed.electronAPI.on('wake-word-detected', (...a) => got.push(a));
  assert.deepStrictEqual(calls.on, ['wake-word-detected']);
  fire('wake-word-detected', { type: 'WAKE_WORD' }, 2);
  assert.deepStrictEqual(got, [[{ type: 'WAKE_WORD' }, 2]]);
  assert.strictEqual(typeof off, 'function');
  off();
  assert.deepStrictEqual(calls.removed, ['wake-word-detected']);
  fire('wake-word-detected', 'again');
  assert.strictEqual(got.length, 1, 'no calls after unsubscribe');
});

test('on: two subscriptions are independent', () => {
  const { exposed, fire } = load();
  const a = []; const b = [];
  const offA = exposed.electronAPI.on('memory:event', (v) => a.push(v));
  exposed.electronAPI.on('memory:event', (v) => b.push(v));
  offA();
  fire('memory:event', 1);
  assert.deepStrictEqual(a, []);
  assert.deepStrictEqual(b, [1]);
});

test('on: a bad channel or callback registers nothing and returns a no-op unsubscribe', () => {
  const { exposed, calls } = load();
  for (const [ch, cb] of [[1, () => {}], ['ok', 'not a fn'], [null, null], ['ok', undefined]]) {
    const off = exposed.electronAPI.on(ch, cb);
    assert.strictEqual(typeof off, 'function');
    assert.doesNotThrow(() => off());
  }
  assert.deepStrictEqual(calls.on, []);
  assert.deepStrictEqual(calls.removed, []);
});

test('on: only named event channels may be subscribed; anything else is refused (owner finding O-1)', () => {
  const { exposed, calls, warnings } = load();
  const bad = ['x:evt', 'weather:get', 'system-exec-command', 'WAKE-WORD-DETECTED', 'wake-word-detected ', '', { toString: () => 'memory:event' }];
  for (const ch of bad) {
    const off = exposed.electronAPI.on(ch, () => { throw new Error('must not be called'); });
    assert.strictEqual(typeof off, 'function');
    assert.doesNotThrow(() => off());
  }
  assert.deepStrictEqual(calls.on, [], 'nothing reached ipcRenderer.on');
  assert.deepStrictEqual(calls.removed, []);
  assert.ok(warnings.some((w) => w.includes("'x:evt'") && w.includes('blocked by preload allowlist')), 'a refusal is logged');
});

test('on: every event channel the renderer listens to is allowed', () => {
  // Every literal channel in src/renderer/types/ipc.ts EventMap must be subscribable.
  const types = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'types', 'ipc.ts'), 'utf8');
  const block = types.slice(types.indexOf('export interface EventMap'));
  const names = [...block.slice(0, block.indexOf('\n}')).matchAll(/^\s+'([a-zA-Z0-9:_-]+)'\??:/gm)].map((m) => m[1]);
  assert.ok(names.length > 30, `parsed ${names.length}`);
  const { exposed, calls } = load();
  for (const ch of names) exposed.electronAPI.on(ch, () => {});
  assert.deepStrictEqual(calls.on, names);
});

test('the preload needs only the electron module', () => {
  assert.doesNotThrow(() => load());
  const requires = [...SRC.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
  assert.deepStrictEqual([...new Set(requires)], ['electron']);
});

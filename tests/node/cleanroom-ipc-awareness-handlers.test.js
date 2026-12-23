'use strict';
// Clean-room stage 1 (docs/cleanroom/ipc-misc.md, "awareness:*"): black-box tests of the
// Awareness IPC channels with a fake ipcMain and a fake manager.
// Run: node --test tests/node/cleanroom-ipc-awareness-handlers.test.js
const test = require('node:test');
const assert = require('node:assert/strict');

const stub = require('./_ipc-electron-stub');

const { invoke, handlers } = stub;
const calls = [];
let fail = false;
const mgr = {
  configure: (a) => { calls.push(['configure', a]); return { ok: true, enabled: a.enabled }; },
  snapshot: () => { calls.push(['snapshot']); if (fail) throw new Error('secret stack detail'); return { ok: true, idleSec: 3 }; },
  captureScreen: () => { calls.push(['captureScreen']); return { ok: true, image: 'data:image/png;base64,AA' }; },
  writeLog: (e) => { calls.push(['writeLog', e]); return { ok: true }; },
};
let current = null;
const { registerAwarenessHandlers, cleanLogArgs } = require('../../electron/main/ipc/awareness-handlers');

registerAwarenessHandlers({ getAwarenessManager: () => current });

const CHANNELS = ['awareness:configure', 'awareness:snapshot', 'awareness:screenshot', 'awareness:log'];

test('registers the four awareness channels', () => {
  for (const ch of CHANNELS) assert.ok(handlers.has(ch), ch);
});

test('no manager yet: every channel answers the not-initialised error', async () => {
  for (const ch of CHANNELS) {
    assert.deepEqual(await invoke(ch, { enabled: true }), { ok: false, error: 'Awareness manager not initialised' });
  }
});

test('configure: only a literal true switches it on', async () => {
  current = mgr;
  calls.length = 0;
  await invoke('awareness:configure', { enabled: true });
  await invoke('awareness:configure', { enabled: 'true' });
  await invoke('awareness:configure', { enabled: 1 });
  await invoke('awareness:configure', undefined);
  assert.deepEqual(calls.map((c) => c[1].enabled), [true, false, false, false]);
  assert.deepEqual(Object.keys(calls[0][1]), ['enabled']);
});

test('configure: a wrong shape is an invalid input reply, never reaching the manager', async () => {
  current = mgr;
  calls.length = 0;
  assert.deepEqual(await invoke('awareness:configure', 'on'), { ok: false, error: 'invalid input (args: not_object)' });
  assert.deepEqual(await invoke('awareness:configure', JSON.parse('{"__proto__":{"a":1}}')), { ok: false, error: 'invalid input (args: forbidden_key)' });
  assert.equal(calls.length, 0);
});

test('snapshot and screenshot pass the manager result through', async () => {
  current = mgr;
  assert.deepEqual(await invoke('awareness:snapshot'), { ok: true, idleSec: 3 });
  assert.deepEqual(await invoke('awareness:screenshot'), { ok: true, image: 'data:image/png;base64,AA' });
});

test('a manager error is a fixed reply with no detail', async () => {
  current = mgr;
  fail = true;
  try { assert.deepEqual(await invoke('awareness:snapshot'), { ok: false, error: 'Awareness request failed' }); } finally { fail = false; }
});

test('log: type, message and details are cleaned to one safe line each', async () => {
  current = mgr;
  calls.length = 0;
  await invoke('awareness:log', { type: 'speak', message: 'line1\r\nline2\u0007', details: { a: 1 } });
  assert.deepEqual(calls[0][1], { type: 'speak', message: 'line1 line2 ', details: '{"a":1}' });
  assert.deepEqual(cleanLogArgs({ type: 'bad type!', message: 'm' }), { type: 'info', message: 'm', details: undefined });
  assert.equal(cleanLogArgs({ type: 'a'.repeat(33) }).type, 'info');
  assert.equal(cleanLogArgs({ type: 'a.b:c-d_9' }).type, 'a.b:c-d_9');
  assert.equal(cleanLogArgs({ type: 7 }).type, 'info');
  assert.equal(cleanLogArgs({ message: 'x'.repeat(400) }).message.length, 300);
  assert.equal(cleanLogArgs({}).message, '');
  assert.equal(cleanLogArgs({ message: 42 }).message, '42');
  assert.equal(cleanLogArgs({ details: 'd'.repeat(5000) }).details.length, 4000);
  assert.equal(cleanLogArgs({ details: 'a\nb' }).details, 'a b');
  assert.equal(cleanLogArgs({ details: null }).details, null);
  const loop = {}; loop.self = loop;
  assert.equal(cleanLogArgs({ details: loop }).details, '[unserialisable details]');
  assert.equal(cleanLogArgs({ details: { s: 'x'.repeat(5000) } }).details.length, 4000);
  // Unicode line and paragraph separators are line breaks too.
  assert.equal(cleanLogArgs({ message: 'a\u2028b\u2029c' }).message, 'a b c');
});

test('log: details may be any nested object (only the top level is shape-checked)', async () => {
  current = mgr;
  calls.length = 0;
  const deep = JSON.parse('{"type":"info","message":"m","details":{"a":{"b":{"__proto__":{"x":1}}}}}');
  const r = await invoke('awareness:log', deep);
  assert.deepEqual(r, { ok: true });
  assert.equal(calls.length, 1);
  const r2 = await invoke('awareness:log', JSON.parse('{"type":"info","__proto__":{"x":1}}'));
  assert.deepEqual(r2, { ok: false, error: 'invalid input (args: forbidden_key)' });
});

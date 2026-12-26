'use strict';
// Clean-room stage 1 (docs/cleanroom/ipc-misc.md, "file-memory:*"): black-box tests of the
// file-memory IPC channels with a fake ipcMain and a fake service.
// Run: node --test tests/node/cleanroom-ipc-file-memory-handlers.test.js
const test = require('node:test');
const assert = require('node:assert/strict');

const stub = require('./_ipc-electron-stub');

const { invoke, electronStub, handlers, opened } = stub;
const calls = [];
let folder = 'C:\\Users\\me\\AppData\\Roaming\\Jarvis\\Memory';
let failWith = null;
const fake = {
  list: () => { calls.push(['list']); if (failWith) throw failWith; return { ok: true, files: [] }; },
  read: (p) => { calls.push(['read', p]); return { ok: true, text: 'hi' }; },
  save: (p, t) => { calls.push(['save', p, t]); return { ok: true }; },
  remove: (p) => { calls.push(['remove', p]); return { ok: true }; },
  folder: () => folder,
};
let current = fake;
require('../../electron/main/ipc/file-memory-handlers').registerFileMemoryHandlers({ getFileMemoryService: () => current });

const CHANNELS = ['file-memory:list', 'file-memory:read', 'file-memory:save', 'file-memory:delete', 'file-memory:open-folder'];

test('registers the five file-memory channels', () => {
  for (const ch of CHANNELS) assert.ok(handlers.has(ch), ch);
});

test('no service yet: every channel answers not_initialised', async () => {
  current = null;
  try {
    for (const ch of CHANNELS) assert.deepEqual(await invoke(ch, {}), { ok: false, enabled: false, reason: 'not_initialised' });
  } finally { current = fake; }
});

test('the service getter is asked on every call (a later service is used)', async () => {
  const other = { ...fake, list: () => ({ ok: true, other: true }) };
  current = other;
  try { assert.deepEqual(await invoke('file-memory:list'), { ok: true, other: true }); } finally { current = fake; }
});

test('valid calls reach the service; strings are clipped, non-strings become empty', async () => {
  calls.length = 0;
  assert.deepEqual(await invoke('file-memory:read', { path: 'notes/a.md' }), { ok: true, text: 'hi' });
  await invoke('file-memory:read', { path: 'x'.repeat(600) });
  await invoke('file-memory:save', { path: 5, text: 'y'.repeat(64 * 1024) });
  await invoke('file-memory:delete', { path: ['a'] });
  await invoke('file-memory:list', undefined);
  assert.deepEqual(calls[0], ['read', 'notes/a.md']);
  assert.equal(calls[1][1].length, 512);
  assert.equal(calls[2][1], '');
  assert.equal(calls[2][2].length, 64 * 1024);
  assert.deepEqual(calls[3], ['remove', '']);
  assert.deepEqual(calls[4], ['list']);
});

test('a text over the limit is refused, never cut and saved as if whole', async () => {
  calls.length = 0;
  const r = await invoke('file-memory:save', { path: 'notes/a.md', text: 'y'.repeat(64 * 1024 + 1) });
  assert.deepEqual(r, { ok: false, reason: 'too_long' });
  assert.equal(calls.length, 0);
});

test('a wrong argument shape is bad_input with a readable text; the service is not called', async () => {
  calls.length = 0;
  const r = await invoke('file-memory:read', 'notes/a.md');
  assert.deepEqual(r, { ok: false, reason: 'bad_input', text: 'Error: invalid input (args: not_object).' });
  const r2 = await invoke('file-memory:save', JSON.parse('{"path":"a","__proto__":{"x":1}}'));
  assert.deepEqual(r2, { ok: false, reason: 'bad_input', text: 'Error: invalid input (args: forbidden_key).' });
  // Two levels deep is still checked.
  const r3 = await invoke('file-memory:save', JSON.parse('{"path":"a","meta":{"inner":{"constructor":1}}}'));
  assert.equal(r3.reason, 'bad_input');
  assert.equal(calls.length, 0);
});

test('a service error is a reply with its message cut to 200 characters', async () => {
  failWith = new Error('z'.repeat(300));
  try {
    const r = await invoke('file-memory:list');
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'error');
    assert.equal(r.text.length, 200);
  } finally { failWith = null; }
});

test('open-folder: signed out, open failure and success', async () => {
  opened.paths.length = 0;
  folder = '';
  assert.deepEqual(await invoke('file-memory:open-folder'), { ok: false, reason: 'signed_out' });
  folder = 'C:\\mem';
  const real = electronStub.shell.openPath;
  electronStub.shell.openPath = async () => 'The folder is gone';
  try {
    assert.deepEqual(await invoke('file-memory:open-folder'), { ok: false, reason: 'open_failed', text: 'The folder is gone' });
  } finally { electronStub.shell.openPath = real; }
  assert.deepEqual(await invoke('file-memory:open-folder'), { ok: true });
  assert.deepEqual(opened.paths, ['C:\\mem']);
});

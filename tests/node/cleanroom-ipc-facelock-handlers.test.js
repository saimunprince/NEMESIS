'use strict';
// Clean-room stage 1 (docs/cleanroom/ipc-misc.md, "facelock:*"): black-box tests that add to
// tests/node/ipc-facelock.test.js: the no-manager reply, the main-window rule and lock-now.
// Run: node --test tests/node/cleanroom-ipc-facelock-handlers.test.js
const test = require('node:test');
const assert = require('node:assert/strict');

const { invoke, handlers } = require('./_ipc-electron-stub');
const { registerFaceLockHandlers } = require('../../electron/main/ipc/facelock-handlers');

const mainContents = { id: 'main' };
let destroyed = false;
let windowGone = false;
let statusThrows = false;
const STATUS = { supported: true, enabled: true, locked: false };
const calls = [];
const mgr = {
  getWindow: () => (windowGone ? null : { isDestroyed: () => destroyed, webContents: mainContents }),
  status: () => { if (statusThrows) throw new Error('x'); return STATUS; },
  lock: (why) => { calls.push(['lock', why]); return true; },
  verifyFace: (a) => { calls.push(['verifyFace', a]); throw new Error('camera exploded'); },
  verifyPin: (a) => { calls.push(['verifyPin', a]); return { ok: false, reason: 'wrong_pin', status: STATUS }; },
  enroll: () => ({ ok: true }),
  changePin: () => ({ ok: true }),
  disable: () => ({ ok: true }),
};
let current = mgr;
registerFaceLockHandlers({ getFaceLockManager: () => current });

const GUARDED = ['facelock:verify-face', 'facelock:verify-pin', 'facelock:enroll', 'facelock:change-pin', 'facelock:disable', 'facelock:lock-now'];

test('registers status plus the six guarded channels', () => {
  for (const ch of ['facelock:status', ...GUARDED]) assert.ok(handlers.has(ch), ch);
});

test('no manager: guarded channels answer unavailable; status answers "not supported"', async () => {
  current = null;
  try {
    for (const ch of GUARDED) assert.deepEqual(await invoke(ch, {}, mainContents), { ok: false, reason: 'unavailable' }, ch);
    assert.deepEqual(await invoke('facelock:status', undefined, { id: 'any' }), { supported: false, enabled: false, locked: false });
  } finally { current = mgr; }
});

test('a missing or destroyed main window, or another window, is forbidden (checked before the arguments)', async () => {
  calls.length = 0;
  windowGone = true;
  assert.deepEqual(await invoke('facelock:lock-now', {}, mainContents), { ok: false, reason: 'forbidden' });
  windowGone = false;
  destroyed = true;
  assert.deepEqual(await invoke('facelock:verify-pin', { pin: '123456' }, mainContents), { ok: false, reason: 'forbidden' });
  destroyed = false;
  assert.deepEqual(await invoke('facelock:verify-pin', 'junk', { id: 'player' }), { ok: false, reason: 'forbidden' });
  assert.equal(calls.length, 0);
});

test('lock-now locks with the reason "manual" and returns the new status', async () => {
  calls.length = 0;
  assert.deepEqual(await invoke('facelock:lock-now', undefined, mainContents), { ok: true, status: STATUS });
  assert.deepEqual(calls, [['lock', 'manual']]);
});

test('manager answers pass through; a manager error is reason error with the status', async () => {
  assert.deepEqual(await invoke('facelock:verify-pin', { pin: '000000', purpose: 'manage' }, mainContents), { ok: false, reason: 'wrong_pin', status: STATUS });
  const vec = Array.from({ length: 128 }, (_, i) => i / 128);
  assert.deepEqual(await invoke('facelock:verify-face', { embeddings: [vec, vec, vec] }, mainContents), { ok: false, reason: 'error', status: STATUS });
  // A status that cannot be read is left out, never thrown.
  statusThrows = true;
  try {
    const r = await invoke('facelock:verify-pin', { pin: 5 }, mainContents);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'bad_input');
    assert.equal(r.status, undefined);
  } finally { statusThrows = false; }
});

test('purpose is only unlock or manage', async () => {
  const r = await invoke('facelock:verify-pin', { pin: '123456', purpose: 'admin' }, mainContents);
  assert.deepEqual(r, { ok: false, reason: 'bad_input', status: STATUS });
});

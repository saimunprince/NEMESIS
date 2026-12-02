'use strict';
// facelock:* (electron/main/ipc/facelock-handlers.js): main window only, and every payload is
// shape-checked before FaceLockManager sees it. A malformed payload is `bad_input` and never
// counts as a failed unlock attempt.
const test = require('node:test');
const assert = require('node:assert');

const { invoke } = require('./_ipc-electron-stub');
const { registerFaceLockHandlers } = require('../../electron/main/ipc/facelock-handlers');

const mainContents = { id: 'main' };
const otherContents = { id: 'player' };
const STATUS = { supported: true, enabled: true, locked: true };

const mgr = {
  calls: [],
  getWindow: () => ({ isDestroyed: () => false, webContents: mainContents }),
  status: () => STATUS,
  verifyFace(a) { this.calls.push(['verifyFace', a]); return { ok: true }; },
  verifyPin(a) { this.calls.push(['verifyPin', a]); return { ok: true }; },
  enroll(a) { this.calls.push(['enroll', a]); return { ok: true }; },
  changePin(a) { this.calls.push(['changePin', a]); return { ok: true }; },
  disable(a) { this.calls.push(['disable', a]); return { ok: true }; },
  lock() { this.calls.push(['lock']); return true; },
};
let available = true;
registerFaceLockHandlers({ getFaceLockManager: () => (available ? mgr : null) });
const call = (channel, args, sender = mainContents) => invoke(channel, args, sender);
const reset = () => { mgr.calls = []; available = true; };

const vec = (seed = 1) => Array.from({ length: 128 }, (_, i) => Math.sin(i + seed));
const probes = (n) => Array.from({ length: n }, (_, i) => vec(i));

test('valid calls reach the manager with the same fields the renderer sends', async () => {
  reset();
  const embeddings = probes(3);
  await call('facelock:verify-face', { embeddings, purpose: 'unlock' });
  await call('facelock:verify-pin', { pin: '482915', purpose: 'manage' });
  await call('facelock:enroll', { templates: probes(5), pin: '482915', ticket: undefined });
  await call('facelock:enroll', { templates: probes(5), pin: '482915', ticket: null });
  await call('facelock:change-pin', { pin: '482915', ticket: 'abc' });
  await call('facelock:disable', { ticket: 'abc' });
  const r = await call('facelock:lock-now');
  assert.deepStrictEqual(r, { ok: true, status: STATUS });
  assert.deepStrictEqual(mgr.calls.map((c) => c[0]), ['verifyFace', 'verifyPin', 'enroll', 'enroll', 'changePin', 'disable', 'lock']);
  assert.strictEqual(mgr.calls[0][1].embeddings, embeddings);
  assert.strictEqual(mgr.calls[0][1].purpose, 'unlock');
  assert.strictEqual(mgr.calls[2][1].ticket, undefined);
  assert.strictEqual(mgr.calls[3][1].ticket, undefined);
  // Float32Array face prints are accepted too.
  await call('facelock:verify-face', { embeddings: [new Float32Array(vec()), new Float32Array(vec(2)), new Float32Array(vec(3))] });
  assert.strictEqual(mgr.calls.length, 8);
});

test('non-main windows are refused before validation', async () => {
  reset();
  assert.deepStrictEqual(await call('facelock:verify-pin', { pin: '482915' }, otherContents), { ok: false, reason: 'forbidden' });
  assert.deepStrictEqual(await call('facelock:lock-now', undefined, otherContents), { ok: false, reason: 'forbidden' });
  assert.deepStrictEqual(mgr.calls, []);
});

test('malformed face prints are bad_input and never reach the manager', async () => {
  reset();
  const bad = [
    undefined, 'x', { embeddings: 'x' }, { embeddings: probes(9) },
    { embeddings: [vec(), vec(), vec().slice(1)] },
    { embeddings: [vec(), vec(), [...vec().slice(1), NaN]] },
    { embeddings: [vec(), vec(), [...vec().slice(1), '1']] },
    { embeddings: probes(3), purpose: 'admin' },
    { embeddings: probes(3), purpose: 7 },
    JSON.parse('{"__proto__":{"purpose":"manage"},"embeddings":[]}'),
  ];
  for (const args of bad) {
    const r = await call('facelock:verify-face', args);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, 'bad_input', JSON.stringify(args)?.slice(0, 80));
    assert.deepStrictEqual(r.status, STATUS);
  }
  assert.deepStrictEqual(mgr.calls, []);
});

test('PIN, template and ticket checks', async () => {
  reset();
  const refused = [
    ['facelock:verify-pin', { pin: 482915 }],
    ['facelock:verify-pin', { pin: '1'.repeat(33) }],
    ['facelock:verify-pin', {}],
    ['facelock:verify-pin', { pin: '482915', purpose: 'unlock-all' }],
    ['facelock:enroll', { templates: probes(13), pin: '482915' }],
    ['facelock:enroll', { templates: probes(3), pin: ['482915'] }],
    ['facelock:enroll', { templates: probes(3), pin: '482915', ticket: { value: 'x' } }],
    ['facelock:change-pin', { pin: '482915', ticket: 'x'.repeat(129) }],
    ['facelock:disable', { ticket: 12345 }],
    ['facelock:disable', 'ticket'],
  ];
  for (const [channel, args] of refused) {
    const r = await call(channel, args);
    assert.strictEqual(r.reason, 'bad_input', `${channel} ${JSON.stringify(args).slice(0, 60)}`);
  }
  assert.deepStrictEqual(mgr.calls, []);
  // A short PIN string is still handed to the manager (it counts as a wrong PIN there, as before).
  await call('facelock:verify-pin', { pin: '123' });
  assert.deepStrictEqual(mgr.calls, [['verifyPin', { pin: '123', purpose: undefined }]]);
});

test('manager errors become a reply, never a thrown error', async () => {
  reset();
  const orig = mgr.verifyPin;
  mgr.verifyPin = () => { throw new Error('C:\\secret\\path exploded'); };
  const r = await call('facelock:verify-pin', { pin: '482915' });
  mgr.verifyPin = orig;
  assert.deepStrictEqual(r, { ok: false, reason: 'error', status: STATUS });
});

test('status is open to every window and works without a manager', async () => {
  reset();
  assert.deepStrictEqual(await call('facelock:status', undefined, otherContents), STATUS);
  available = false;
  assert.deepStrictEqual(await call('facelock:status'), { supported: false, enabled: false, locked: false });
  assert.deepStrictEqual(await call('facelock:verify-pin', { pin: '482915' }), { ok: false, reason: 'unavailable' });
  reset();
});

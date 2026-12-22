'use strict';
// Enrolment of a phone (electron/services/devices/enrolment.js, docs/DEVICE_PROTOCOL.md section 3):
// only from a signed-in, unlocked PC with protected storage; the code both sides compute matches;
// nothing is stored before the user confirms; a waiting enrolment expires and is dropped on lock.
// Run: node --test tests/node/devices-enrolment.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { createDeviceTrust, pairingCode, ENROL_MS } = require('../../electron/services/devices');
const { makePhone, memoryStore, stillTimers } = require('./devices-phone-sim');

const PC = 'pc-12345678';

function setup({ signedIn = true, locked = false, protectedStorage = true } = {}) {
  const clock = { now: 1_766_140_000_000 };
  const env = { signedIn, locked };
  const events = [];
  const store = memoryStore({ protectedStorage });
  const trust = createDeviceTrust({
    store,
    isSignedIn: () => env.signedIn,
    isLocked: () => env.locked,
    onEvent: (name, payload) => events.push({ name, payload }),
    now: () => clock.now,
    log: { warn() {} },
    timers: stillTimers,
  });
  return { trust, store, clock, env, events };
}

test('the code the PC shows is the one the phone computes from the reply', async () => {
  const ctx = setup();
  const phone = await makePhone();
  const msg = phone.enrolMessage(PC);
  const begun = ctx.trust.enrolBegin({ request: msg, target: PC });
  assert.equal(begun.ok, true);
  assert.equal(begun.reply.deviceId, phone.deviceId);
  assert.equal(begun.reply.target, PC);
  assert.match(begun.reply.nonce, /^[A-Za-z0-9_-]{22}$/);
  // The phone's side: its key, its nonce, the PC's nonce.
  assert.equal(pairingCode(phone.publicKey, msg.nonce, begun.reply.nonce), begun.code);
  const pending = ctx.trust.list().pending;
  assert.equal(pending.code, begun.code);
  assert.equal(pending.name, phone.name);
  assert.ok(ctx.events.some((e) => e.name === 'devices:enrol-asked'));
  // Nothing is stored yet.
  assert.equal(ctx.store.writes, 0);
});

test('enrolment while locked is refused, and a waiting one is dropped when the PC locks', async () => {
  const locked = setup({ locked: true });
  const phone = await makePhone();
  const r = locked.trust.enrolBegin({ request: phone.enrolMessage(PC), target: PC });
  assert.deepEqual([r.ok, r.code], [false, 'locked']);
  assert.equal(locked.trust.list().pending, null);

  const ctx = setup();
  ctx.trust.enrolBegin({ request: phone.enrolMessage(PC), target: PC });
  ctx.env.locked = true;
  ctx.trust.locked();
  assert.equal(ctx.trust.list().pending, null);
  assert.deepEqual(ctx.events.find((e) => e.name === 'devices:enrol-refused').payload, { deviceId: phone.deviceId, target: PC, code: 'locked' });
  ctx.env.locked = false;
  assert.equal((await ctx.trust.enrolConfirm(phone.deviceId)).code, 'expired');
});

test('a confirm while locked is refused even if the enrolment began unlocked', async () => {
  const ctx = setup();
  const phone = await makePhone();
  ctx.trust.enrolBegin({ request: phone.enrolMessage(PC), target: PC });
  ctx.env.locked = true;
  const r = await ctx.trust.enrolConfirm(phone.deviceId);
  assert.deepEqual([r.ok, r.code], [false, 'locked']);
  assert.deepEqual(ctx.trust.list().devices, []);
});

test('enrolment while signed out is refused; sign-out drops a waiting one', async () => {
  const out = setup({ signedIn: false });
  const phone = await makePhone();
  assert.equal(out.trust.enrolBegin({ request: phone.enrolMessage(PC), target: PC }).code, 'signed_out');

  const ctx = setup();
  ctx.trust.enrolBegin({ request: phone.enrolMessage(PC), target: PC });
  ctx.env.signedIn = false;
  ctx.trust.signedOut();
  assert.equal(ctx.trust.list().pending, null);
  assert.equal((await ctx.trust.enrolConfirm(phone.deviceId)).code, 'expired');
});

test('no protected storage (Linux basic_text): enrolment is refused, nothing is written', async () => {
  const ctx = setup({ protectedStorage: false });
  const phone = await makePhone();
  const r = ctx.trust.enrolBegin({ request: phone.enrolMessage(PC), target: PC });
  assert.equal(r.code, 'secure_storage_unprotected');
  assert.equal(ctx.trust.list().protected, false);
  assert.equal(ctx.store.writes, 0);
});

test('the user refuses: nothing stored, the phone is told "rejected"', async () => {
  const ctx = setup();
  const phone = await makePhone();
  ctx.trust.enrolBegin({ request: phone.enrolMessage(PC), target: PC });
  assert.equal(ctx.trust.enrolReject(phone.deviceId).ok, true);
  assert.deepEqual(ctx.events.find((e) => e.name === 'devices:enrol-refused').payload, { deviceId: phone.deviceId, target: PC, code: 'rejected' });
  assert.deepEqual(ctx.trust.list().devices, []);
  assert.equal(ctx.store.writes, 0);
});

test('a waiting enrolment expires after its time', async () => {
  const ctx = setup();
  const phone = await makePhone();
  ctx.trust.enrolBegin({ request: phone.enrolMessage(PC), target: PC });
  ctx.clock.now += ENROL_MS + 1;
  assert.equal(ctx.trust.list().pending, null);
  assert.equal((await ctx.trust.enrolConfirm(phone.deviceId)).code, 'expired');
});

test('confirm stores the device with talk and progress only, and tells the window', async () => {
  const ctx = setup();
  const phone = await makePhone();
  ctx.trust.enrolBegin({ request: phone.enrolMessage(PC), target: PC });
  const r = await ctx.trust.enrolConfirm(phone.deviceId);
  assert.equal(r.ok, true);
  assert.deepEqual(r.device.permissions, ['talk', 'progress']);
  assert.deepEqual(ctx.events.find((e) => e.name === 'devices:enrolled').payload, { deviceId: phone.deviceId, target: PC, permissions: ['talk', 'progress'] });
  assert.equal(ctx.store.data.devices[0].publicKey, phone.publicKey);
  assert.equal(ctx.trust.list().devices[0].name, phone.name);
});

test('only the device that is waiting can be confirmed; a newer request replaces the older', async () => {
  const ctx = setup();
  const a = await makePhone();
  const b = await makePhone();
  ctx.trust.enrolBegin({ request: a.enrolMessage(PC), target: PC });
  ctx.trust.enrolBegin({ request: b.enrolMessage(PC), target: PC });
  assert.equal((await ctx.trust.enrolConfirm(a.deviceId)).code, 'expired');
  assert.equal((await ctx.trust.enrolConfirm(b.deviceId)).ok, true);
});

test('an enrolment for another PC is ignored; a malformed one is refused', async () => {
  const ctx = setup();
  const phone = await makePhone();
  assert.equal(ctx.trust.enrolBegin({ request: phone.enrolMessage('pc-another1'), target: PC }).code, 'wrong_target');
  assert.equal(ctx.trust.enrolBegin({ request: { ...phone.enrolMessage(PC), publicKey: 'AAAA' }, target: PC }).code, 'bad_request');
  assert.equal(ctx.trust.list().pending, null);
});

test('re-enrolling a known device replaces its key and starts its permissions again', async () => {
  const ctx = setup();
  const first = await makePhone();
  ctx.trust.enrolBegin({ request: first.enrolMessage(PC), target: PC });
  await ctx.trust.enrolConfirm(first.deviceId);
  await ctx.trust.setPermissions({ deviceId: first.deviceId, permissions: ['talk', 'progress', 'approve'] });
  const again = await makePhone({ deviceId: first.deviceId });
  ctx.trust.enrolBegin({ request: again.enrolMessage(PC), target: PC });
  assert.equal(ctx.trust.list().pending.replaces, true);
  await ctx.trust.enrolConfirm(first.deviceId);
  const listed = ctx.trust.list().devices;
  assert.equal(listed.length, 1);
  assert.deepEqual(listed[0].permissions, ['talk', 'progress']);
  assert.equal(ctx.store.data.devices[0].publicKey, again.publicKey);
});

test('a phone gets no new rights while Jarvis is locked or signed out (audit, 20 Dec 2026)', async () => {
  const ctx = setup();
  const phone = await makePhone();
  ctx.trust.enrolBegin({ request: phone.enrolMessage(PC), target: PC });
  await ctx.trust.enrolConfirm(phone.deviceId);
  const before = ctx.trust.list().devices[0].permissions;
  ctx.env.locked = true;
  assert.equal((await ctx.trust.setPermissions({ deviceId: phone.deviceId, permissions: ['talk', 'approve', 'settings', 'computer'] })).code, 'locked');
  ctx.env.locked = false;
  ctx.env.signedIn = false;
  assert.equal((await ctx.trust.setPermissions({ deviceId: phone.deviceId, permissions: ['talk', 'approve'] })).code, 'locked');
  ctx.env.signedIn = true;
  assert.deepEqual(ctx.trust.list().devices[0].permissions, before);
  assert.equal((await ctx.trust.setPermissions({ deviceId: phone.deviceId, permissions: ['talk', 'progress', 'approve'] })).ok, true);
});

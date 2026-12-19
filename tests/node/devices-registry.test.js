'use strict';
// The request gate of the trusted-device registry (electron/services/devices/registry.js):
// unknown device, revoked device, replayed message, old timestamp, expired session, missing
// permission, tampered body, wrong key, and "saved means on disk". docs/DEVICE_PROTOCOL.md.
// Run: node --test tests/node/devices-registry.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { createDeviceTrust, SESSION_MS, WINDOW_MS } = require('../../electron/services/devices');
const { makePhone, makeDerPhone, memoryStore, stillTimers } = require('./devices-phone-sim');

const PC = 'pc-12345678';
const quiet = { warn() {}, log() {}, error() {} };

function setup({ store = memoryStore(), signedIn = true, locked = false, start = 1_766_140_000_000 } = {}) {
  const clock = { now: start };
  const events = [];
  const env = { signedIn, locked };
  const trust = createDeviceTrust({
    store,
    isSignedIn: () => env.signedIn,
    isLocked: () => env.locked,
    onEvent: (name, payload) => events.push({ name, payload }),
    now: () => clock.now,
    log: quiet,
    timers: stillTimers,
  });
  return { trust, store, clock, events, env };
}

/** Enrol `phone` the whole way (begin + confirm), as the user would. */
async function enrol(ctx, phone) {
  const begun = ctx.trust.enrolBegin({ request: phone.enrolMessage(PC), target: PC });
  assert.equal(begun.ok, true, begun.code);
  const done = await ctx.trust.enrolConfirm(phone.deviceId);
  assert.equal(done.ok, true, done.code);
  return done.device;
}

/** A signed request at the context's clock. */
const req = (ctx, phone, kind, body = {}, opts = {}) => phone.request(kind, { target: PC, ...body }, { ts: ctx.clock.now, ...opts });

async function withSession(ctx, phone) {
  const s = await ctx.trust.verify({ envelope: await req(ctx, phone, 'session'), target: PC });
  assert.equal(s.ok, true, s.code);
  return s;
}

test('a known device with a session may talk; the body comes back as signed', async () => {
  const ctx = setup();
  const phone = await makePhone();
  const device = await enrol(ctx, phone);
  assert.deepEqual(device.permissions, ['talk', 'progress']);
  const s = await withSession(ctx, phone);
  assert.equal(s.kind, 'session');
  assert.equal(s.session.id, phone.sessionId);
  assert.equal(s.session.expiresAt, ctx.clock.now + SESSION_MS);
  const r = await ctx.trust.verify({ envelope: await req(ctx, phone, 'offer', { callId: 'c1', sdp: 'v=0', iceServers: [] }), target: PC });
  assert.equal(r.ok, true);
  assert.equal(r.kind, 'offer');
  assert.equal(r.body.sdp, 'v=0');
  assert.equal(r.deviceId, phone.deviceId);
});

test('unknown device: refused', async () => {
  const ctx = setup();
  const stranger = await makePhone();
  const r = await ctx.trust.verify({ envelope: await req(ctx, stranger, 'session'), target: PC });
  assert.deepEqual([r.ok, r.code, r.deviceId], [false, 'unknown_device', stranger.deviceId]);
});

test('a request for another PC is ignored (no answer)', async () => {
  const ctx = setup();
  const phone = await makePhone();
  await enrol(ctx, phone);
  const r = await ctx.trust.verify({ envelope: await phone.request('session', { target: 'pc-other-pc' }, { ts: ctx.clock.now }), target: PC });
  assert.deepEqual([r.ok, r.code, r.deviceId], [false, 'wrong_target', undefined]);
});

test('tampered body: refused as a bad signature', async () => {
  const ctx = setup();
  const phone = await makePhone();
  await enrol(ctx, phone);
  await withSession(ctx, phone);
  const env = await req(ctx, phone, 'character', { characterId: 'female_soulmate' });
  env.body.characterId = 'male_jarvis';
  const r = await ctx.trust.verify({ envelope: env, target: PC });
  assert.equal(r.code, 'bad_signature');
});

test('wrong key: a request signed by another phone under this device id is refused', async () => {
  const ctx = setup();
  const phone = await makePhone();
  const thief = await makePhone({ deviceId: phone.deviceId });
  await enrol(ctx, phone);
  const r = await ctx.trust.verify({ envelope: await req(ctx, thief, 'session'), target: PC });
  assert.equal(r.code, 'bad_signature');
});

test('replayed message: the same request twice, and an older counter, are refused', async () => {
  const ctx = setup();
  const phone = await makePhone();
  await enrol(ctx, phone);
  await withSession(ctx, phone);
  const env = await req(ctx, phone, 'hangup', { callId: 'c1', from: 'phone' });
  assert.equal((await ctx.trust.verify({ envelope: env, target: PC })).ok, true);
  const again = await ctx.trust.verify({ envelope: env, target: PC });
  assert.equal(again.code, 'replayed');
  const older = await req(ctx, phone, 'hangup', { callId: 'c1', from: 'phone' }, { counterValue: 1 });
  assert.equal((await ctx.trust.verify({ envelope: older, target: PC })).code, 'replayed');
});

test('a session request replayed after a restart is refused: its counter was saved first', async () => {
  const store = memoryStore();
  const first = setup({ store });
  const phone = await makePhone();
  await enrol(first, phone);
  const sessionEnv = await req(first, phone, 'session');
  assert.equal((await first.trust.verify({ envelope: sessionEnv, target: PC })).ok, true);
  // The app restarts (a new registry on the same store); the copy arrives again.
  const second = setup({ store, start: first.clock.now + 1000 });
  const r = await second.trust.verify({ envelope: sessionEnv, target: PC });
  assert.equal(r.code, 'replayed');
  // And the old session does not survive the restart.
  const talk = await req(second, phone, 'hangup', { callId: 'c1', from: 'phone' });
  assert.equal((await second.trust.verify({ envelope: talk, target: PC })).code, 'no_session');
});

test('old timestamp: more than 60 s either way is refused', async () => {
  const ctx = setup();
  const phone = await makePhone();
  await enrol(ctx, phone);
  const old = await phone.request('session', { target: PC }, { ts: ctx.clock.now - WINDOW_MS - 1 });
  assert.equal((await ctx.trust.verify({ envelope: old, target: PC })).code, 'stale');
  const ahead = await phone.request('session', { target: PC }, { ts: ctx.clock.now + WINDOW_MS + 1 });
  assert.equal((await ctx.trust.verify({ envelope: ahead, target: PC })).code, 'stale');
  const edge = await phone.request('session', { target: PC }, { ts: ctx.clock.now - WINDOW_MS });
  assert.equal((await ctx.trust.verify({ envelope: edge, target: PC })).ok, true);
});

test('no session, a session id that is not the live one, and an expired session are refused', async () => {
  const ctx = setup();
  const phone = await makePhone();
  await enrol(ctx, phone);
  assert.equal((await ctx.trust.verify({ envelope: await req(ctx, phone, 'hangup', { callId: 'c1' }), target: PC })).code, 'no_session');
  await withSession(ctx, phone);
  const otherSession = await req(ctx, phone, 'hangup', { callId: 'c1' }, { sessionId: 'CCCCCCCCCCCCCCCCCCCCCC' });
  assert.equal((await ctx.trust.verify({ envelope: otherSession, target: PC })).code, 'no_session');
  ctx.clock.now += SESSION_MS + 1;
  const late = await req(ctx, phone, 'hangup', { callId: 'c1' });
  assert.equal((await ctx.trust.verify({ envelope: late, target: PC })).code, 'session_expired');
  // A new signed session request starts a new one.
  await withSession(ctx, phone);
  assert.equal((await ctx.trust.verify({ envelope: await req(ctx, phone, 'hangup', { callId: 'c1' }), target: PC })).ok, true);
});

test('missing permission: a new device may not change the character, approve, or ask for computer actions', async () => {
  const ctx = setup();
  const phone = await makePhone();
  await enrol(ctx, phone);
  await withSession(ctx, phone);
  for (const [kind, body] of [['character', { characterId: 'male_jarvis' }], ['approve', { approvalId: 'a'.repeat(32), approved: true }], ['computer', { action: 'click' }]]) {
    const r = await ctx.trust.verify({ envelope: await req(ctx, phone, kind, body), target: PC });
    assert.equal(r.code, 'not_permitted', kind);
  }
  // Given the permission, the same kind passes.
  const set = await ctx.trust.setPermissions({ deviceId: phone.deviceId, permissions: ['talk', 'progress', 'settings'] });
  assert.equal(set.ok, true);
  assert.deepEqual(ctx.events.find((e) => e.name === 'devices:permissions').payload.permissions, ['talk', 'progress', 'settings']);
  const r = await ctx.trust.verify({ envelope: await req(ctx, phone, 'character', { characterId: 'male_jarvis' }), target: PC });
  assert.equal(r.ok, true);
  // And taken away again: refused on the next request.
  await ctx.trust.setPermissions({ deviceId: phone.deviceId, permissions: ['progress'] });
  assert.equal((await ctx.trust.verify({ envelope: await req(ctx, phone, 'offer', { callId: 'c2', sdp: 'v=0' }), target: PC })).code, 'not_permitted');
});

test('revoked mid-call: the window is told at once, and the next request is refused', async () => {
  const ctx = setup();
  const phone = await makePhone();
  await enrol(ctx, phone);
  await withSession(ctx, phone);
  assert.equal((await ctx.trust.verify({ envelope: await req(ctx, phone, 'offer', { callId: 'c1', sdp: 'v=0' }), target: PC })).ok, true);
  const r = await ctx.trust.revoke(phone.deviceId);
  assert.equal(r.ok, true);
  assert.deepEqual(ctx.events.filter((e) => e.name === 'devices:revoked').map((e) => e.payload), [{ deviceId: phone.deviceId }]);
  const next = await ctx.trust.verify({ envelope: await req(ctx, phone, 'ice', { callId: 'c1', from: 'phone', candidates: [] }), target: PC });
  assert.equal(next.code, 'revoked');
  // A new session is refused too, and the key is gone from the saved file.
  assert.equal((await ctx.trust.verify({ envelope: await req(ctx, phone, 'session'), target: PC })).code, 'revoked');
  const saved = ctx.store.data.devices.find((d) => d.deviceId === phone.deviceId);
  assert.equal(saved.revoked, true);
  assert.equal(saved.publicKey, '');
  assert.deepEqual(ctx.trust.list().devices, []);
});

test('revoke still holds in memory when saving fails, and says so', async () => {
  const ctx = setup();
  const phone = await makePhone();
  await enrol(ctx, phone);
  await withSession(ctx, phone);
  ctx.store.failNext = true;
  const r = await ctx.trust.revoke(phone.deviceId);
  assert.deepEqual([r.ok, r.code, r.revokedForNow], [false, 'write_failed', true]);
  assert.equal((await ctx.trust.verify({ envelope: await req(ctx, phone, 'session'), target: PC })).code, 'revoked');
});

test('saved means on disk: a failed write leaves no device and no permission change', async () => {
  const ctx = setup();
  const phone = await makePhone();
  ctx.trust.enrolBegin({ request: phone.enrolMessage(PC), target: PC });
  ctx.store.failNext = true;
  const failed = await ctx.trust.enrolConfirm(phone.deviceId);
  assert.deepEqual([failed.ok, failed.code], [false, 'write_failed']);
  assert.deepEqual(ctx.trust.list().devices, []);
  assert.equal((await ctx.trust.verify({ envelope: await req(ctx, phone, 'session'), target: PC })).code, 'unknown_device');
  await enrol(ctx, phone);
  ctx.store.failNext = true;
  const set = await ctx.trust.setPermissions({ deviceId: phone.deviceId, permissions: ['talk', 'progress', 'computer'] });
  assert.equal(set.ok, false);
  assert.deepEqual(ctx.trust.list().devices[0].permissions, ['talk', 'progress']);
});

test('a session cannot start when its counter cannot be saved', async () => {
  const ctx = setup();
  const phone = await makePhone();
  await enrol(ctx, phone);
  ctx.store.failNext = true;
  const r = await ctx.trust.verify({ envelope: await req(ctx, phone, 'session'), target: PC });
  assert.equal(r.code, 'write_failed');
  assert.equal((await ctx.trust.verify({ envelope: await req(ctx, phone, 'hangup', { callId: 'c' }), target: PC })).code, 'no_session');
});

/** A store whose writes wait while `slow` is on, until `release()`. */
function slowStore() {
  const store = memoryStore();
  const plain = store.write.bind(store);
  const gates = [];
  store.slow = false;
  store.write = async (data) => {
    if (store.slow) await new Promise((resolve) => gates.push(resolve));
    return plain(data);
  };
  store.release = async () => {
    store.slow = false;
    for (let round = 0; round < 5; round += 1) {
      while (gates.length) gates.shift()();
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  return store;
}

test('a request checked while a permission change is being saved cannot be replayed afterwards', async () => {
  const ctx = setup({ store: slowStore() });
  const phone = await makePhone();
  await enrol(ctx, phone);
  await withSession(ctx, phone);
  ctx.store.slow = true;
  const set = ctx.trust.setPermissions({ deviceId: phone.deviceId, permissions: ['talk', 'progress', 'send_photo'] });
  const chat = await req(ctx, phone, 'chat', { action: 'new' });
  assert.equal((await ctx.trust.verify({ envelope: chat, target: PC })).ok, true);
  await ctx.store.release();
  assert.equal((await set).ok, true);
  assert.equal((await ctx.trust.verify({ envelope: chat, target: PC })).code, 'replayed');
  assert.deepEqual(ctx.trust.list().devices[0].permissions, ['talk', 'progress', 'send_photo']);
  // The counter on disk never goes below what was checked either.
  await ctx.trust.flush();
  assert.equal(ctx.store.data.devices[0].counter, chat.counter);
});

test('a revoke made while a permission change is being saved holds', async () => {
  const ctx = setup({ store: slowStore() });
  const phone = await makePhone();
  await enrol(ctx, phone);
  ctx.store.slow = true;
  const set = ctx.trust.setPermissions({ deviceId: phone.deviceId, permissions: ['talk', 'progress', 'send_photo'] });
  const revoked = ctx.trust.revoke(phone.deviceId);
  await ctx.store.release();
  assert.deepEqual([(await set).ok, (await set).code], [false, 'not_found']);
  assert.equal((await revoked).ok, true);
  assert.deepEqual(ctx.trust.list().devices, []);
  assert.equal(ctx.store.data.devices[0].revoked, true);
  assert.equal((await ctx.trust.verify({ envelope: await req(ctx, phone, 'session'), target: PC })).code, 'revoked');
});

test('an enrolment saved while the same device is revoked does not undo the revoke', async () => {
  const ctx = setup({ store: slowStore() });
  const phone = await makePhone();
  await enrol(ctx, phone);
  const again = await makePhone({ deviceId: phone.deviceId });
  assert.equal(ctx.trust.enrolBegin({ request: again.enrolMessage(PC), target: PC }).ok, true);
  ctx.store.slow = true;
  const confirm = ctx.trust.enrolConfirm(phone.deviceId);
  await new Promise((resolve) => setImmediate(resolve));
  const revoked = ctx.trust.revoke(phone.deviceId);
  await ctx.store.release();
  assert.deepEqual([(await confirm).ok, (await confirm).code], [false, 'revoked']);
  await revoked;
  assert.equal(ctx.store.data.devices[0].revoked, true);
  assert.equal((await ctx.trust.verify({ envelope: await req(ctx, again, 'session'), target: PC })).code, 'revoked');
});

test('revoked records do not push a linked phone out of the list after a restart', async () => {
  const { MAX_DEVICES, MAX_REVOKED } = require('../../electron/services/devices/registry');
  const store = memoryStore();
  const ctx = setup({ store });
  const count = Math.max(MAX_DEVICES, MAX_REVOKED) + 5;
  for (let i = 0; i < count; i += 1) {
    const old = await makePhone();
    await enrol(ctx, old);
    ctx.clock.now += 1;
    assert.equal((await ctx.trust.revoke(old.deviceId)).ok, true);
  }
  const keep = await makePhone();
  await enrol(ctx, keep);
  assert.equal(store.data.devices.filter((d) => d.revoked).length, MAX_REVOKED, 'only the newest revoked records are written');
  const after = setup({ store, start: ctx.clock.now });
  assert.deepEqual(after.trust.list().devices.map((d) => d.deviceId), [keep.deviceId]);
  assert.equal((await after.trust.verify({ envelope: await req(after, keep, 'session'), target: PC })).ok, true);
});

test('an Android (DER-signing) device works the same way', async () => {
  const ctx = setup();
  const phone = makeDerPhone();
  await enrol(ctx, phone);
  const s = await ctx.trust.verify({ envelope: await phone.request('session', { target: PC }, { ts: ctx.clock.now }), target: PC });
  assert.equal(s.ok, true);
});

test('progress: the task list goes out only while a device with progress has a live session', async () => {
  const ctx = setup();
  const phone = await makePhone();
  await enrol(ctx, phone);
  assert.equal(ctx.trust.anyLive('progress'), false);
  await withSession(ctx, phone);
  assert.equal(ctx.trust.anyLive('progress'), true);
  await ctx.trust.setPermissions({ deviceId: phone.deviceId, permissions: ['talk'] });
  assert.equal(ctx.trust.anyLive('progress'), false);
  await ctx.trust.setPermissions({ deviceId: phone.deviceId, permissions: ['talk', 'progress'] });
  ctx.trust.signedOut();
  assert.equal(ctx.trust.anyLive('progress'), false, 'sign-out ends every session');
});

test('the counter and last-seen are kept across a restart (lazy save on flush)', async () => {
  const store = memoryStore();
  const ctx = setup({ store });
  const phone = await makePhone();
  await enrol(ctx, phone);
  await withSession(ctx, phone);
  const talk = await req(ctx, phone, 'hangup', { callId: 'c1' });
  assert.equal((await ctx.trust.verify({ envelope: talk, target: PC })).ok, true);
  await ctx.trust.flush();
  assert.equal(store.data.devices[0].counter, talk.counter);
});

test('an unreadable device list refuses every request and every enrolment', async () => {
  const store = memoryStore();
  store.read = () => ({ status: 'unreadable' });
  const ctx = setup({ store });
  const phone = await makePhone();
  const r = await ctx.trust.verify({ envelope: await req(ctx, phone, 'session'), target: PC });
  assert.equal(r.code, 'registry_unreadable');
  assert.equal(ctx.trust.enrolBegin({ request: phone.enrolMessage(PC), target: PC }).code, 'registry_unreadable');
  assert.equal(ctx.trust.list().readable, false);
});

test('garbage on the channel is refused as bad_request without touching anything', async () => {
  const ctx = setup();
  for (const junk of [null, 'x', 42, [], { v: 1 }, { v: 1, deviceId: 'A'.repeat(22) }]) {
    const r = await ctx.trust.verify({ envelope: junk, target: PC });
    assert.equal(r.code, 'bad_request');
  }
  assert.equal(ctx.store.writes, 0);
});

test('the key store adapter: Linux basic_text and unknown backends are not protected storage', () => {
  const { keyStoreAdapter } = require('../../electron/services/devices/registry');
  const fake = (available, backend) => ({ encryptionAvailable: () => available, storageBackend: () => backend, readObject: () => null, writeObject() {}, flush: async () => true });
  assert.equal(keyStoreAdapter(fake(true, 'basic_text'), 'x.json', 'linux').protected(), false);
  assert.equal(keyStoreAdapter(fake(true, ''), 'x.json', 'linux').protected(), false);
  assert.equal(keyStoreAdapter(fake(true, 'gnome_libsecret'), 'x.json', 'linux').protected(), true);
  assert.equal(keyStoreAdapter(fake(false, 'gnome_libsecret'), 'x.json', 'linux').protected(), false);
  assert.equal(keyStoreAdapter(fake(true, ''), 'x.json', 'win32').protected(), true);
  // The key store's own answer wins when it has one (S01's protectedStorage()).
  assert.equal(keyStoreAdapter({ ...fake(true, 'gnome_libsecret'), protectedStorage: () => ({ available: true, backend: 'basic_text', protected: false }) }, 'x.json', 'linux').protected(), false);
  assert.equal(keyStoreAdapter({ ...fake(false, ''), protectedStorage: () => ({ available: true, backend: 'gnome_libsecret', protected: true }) }, 'x.json', 'linux').protected(), true);
  assert.equal(keyStoreAdapter({ ...fake(false, ''), protectedStorage: () => true }, 'x.json', 'linux').protected(), true);
});

test('the key store adapter refuses to write without protected storage and reports a failed flush', async () => {
  const { keyStoreAdapter } = require('../../electron/services/devices/registry');
  let written = 0;
  const ks = (flushOk) => ({ encryptionAvailable: () => true, storageBackend: () => 'basic_text', readObject: () => null, writeObject() { written += 1; }, flush: async () => flushOk });
  await assert.rejects(keyStoreAdapter(ks(true), 'x.json', 'linux').write({}), { code: 'secure_storage_unprotected' });
  assert.equal(written, 0);
  await assert.rejects(keyStoreAdapter(ks(false), 'x.json', 'win32').write({}), { code: 'write_failed' });
  await keyStoreAdapter(ks(true), 'x.json', 'win32').write({});
  assert.equal(written, 2);
});

test('a device belongs to the account it was enrolled under', async () => {
  const account = { id: 'user-a' };
  const { createDeviceTrust: make } = require('../../electron/services/devices');
  const clock = { now: 1_766_140_000_000 };
  const trust = make({ store: memoryStore(), isSignedIn: () => true, isLocked: () => false, accountId: () => account.id, now: () => clock.now, log: quiet, timers: stillTimers });
  const phone = await makePhone();
  trust.enrolBegin({ request: phone.enrolMessage(PC), target: PC });
  await trust.enrolConfirm(phone.deviceId);
  const session = () => phone.request('session', { target: PC }, { ts: clock.now });
  assert.equal((await trust.verify({ envelope: await session(), target: PC })).ok, true);
  account.id = 'user-b';
  assert.equal((await trust.verify({ envelope: await session(), target: PC })).code, 'unknown_device');
  assert.deepEqual(trust.list().devices, []);
  account.id = 'user-a';
  assert.equal(trust.list().devices.length, 1);
});

test('with the real key store: a Linux basic_text store refuses enrolment; a keyring stores the list encrypted and it reads back', async (t) => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const keyStore = require('../../electron/services/key-store');
  const { createDeviceTrust: make } = require('../../electron/services/devices');
  const { keyStoreAdapter } = require('../../electron/services/devices/registry');
  const rev = (b) => Buffer.from(Buffer.from(b).reverse());
  const fake = { backend: 'basic_text', isEncryptionAvailable: () => true, getSelectedStorageBackend: () => fake.backend,
    encryptString: (text) => Buffer.concat([Buffer.from(fake.backend === 'basic_text' ? 'v10' : 'v11'), rev(Buffer.from(text, 'utf8'))]),
    decryptString: (b) => rev(Buffer.from(b).subarray(3)).toString('utf8') };
  keyStore._setSafeStorageForTest(fake, { os: 'linux' });
  t.after(() => keyStore._setSafeStorageForTest(null));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devices-ks-'));
  const file = path.join(dir, 'trusted-devices.json');
  const trustOn = () => make({ store: keyStoreAdapter(keyStore, file, 'linux'), isSignedIn: () => true, isLocked: () => false, log: quiet, timers: stillTimers });
  const phone = await makePhone();

  const weak = trustOn();
  assert.equal(weak.list().protected, false);
  assert.equal(weak.enrolBegin({ request: phone.enrolMessage(PC), target: PC }).code, 'secure_storage_unprotected');
  assert.equal(fs.existsSync(file), false, 'nothing written through basic_text');

  fake.backend = 'gnome_libsecret';
  const good = trustOn();
  assert.equal(good.list().protected, true);
  good.enrolBegin({ request: phone.enrolMessage(PC), target: PC });
  assert.equal((await good.enrolConfirm(phone.deviceId)).ok, true);
  const raw = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(raw, new RegExp(phone.deviceId), 'the file is encrypted');
  assert.equal(JSON.parse(raw).enc, keyStore.ENC_MARK);
  const again = trustOn();
  assert.equal(again.list().devices[0].deviceId, phone.deviceId, 'a restart reads it back');
});

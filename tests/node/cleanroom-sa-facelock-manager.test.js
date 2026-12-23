'use strict';
// Clean-room black-box tests for electron/services/facelock-manager.js (docs/cleanroom/services-a.md, section 2).
// Public API only, with an in-memory key store and a temp profile folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { FaceLockManager, FILE_NAME } = require('../../electron/services/facelock-manager');
const core = require('../../electron/services/facelock-core');

const base = Array.from({ length: 128 }, (_, i) => (i % 7) + 1);
const near = (n) => base.map((v, i) => (i === n ? v + 0.5 : v));
const other = Array.from({ length: 128 }, (_, i) => (i % 2 ? 1 : -1) * ((i % 5) + 1));
const TEMPLATES = [base, near(1), near(2)];
const FACE = [base, near(4), near(6)];
const STRANGER = [other, other, other];
const PIN = '482915';

function makeStore({ available = true, backend = '' } = {}) {
  const data = new Map();
  return {
    data,
    writes: 0,
    encryptionAvailable: () => available,
    storageBackend: () => backend,
    readObject: (file) => (data.has(file) ? JSON.parse(data.get(file)) : null),
    writeObject(file, value) { this.writes += 1; data.set(file, JSON.stringify(value)); fs.writeFileSync(file, 'x'); },
  };
}

function setup({ store = makeStore(), platform = 'win32', clock = { t: 1_000_000 } } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-fl-'));
  const mgr = new FaceLockManager({ userDataDir: dir, store, platform, now: () => clock.t });
  return { mgr, dir, store, clock };
}

test('file name and a new install: supported, not enabled, not locked; status never holds secrets', () => {
  assert.equal(FILE_NAME, 'face_lock.json');
  const { mgr } = setup();
  const s = mgr.status();
  assert.deepEqual(s, {
    supported: true, enabled: false, locked: false, templateCount: 0, enrolledAt: 0,
    attemptsLeft: 5, maxAttempts: 5, lockoutMs: 0, threshold: 0.5, pinLength: 6,
  });
  assert.deepEqual(mgr.verifyPin({ pin: PIN }), { ok: false, reason: 'not_enabled', status: s });
  assert.equal(mgr.lock(), false);
});

test('enrol: first time without a ticket; the app stays open; weak PIN and bad prints refused', async () => {
  const { mgr, store, dir } = setup();
  const events = [];
  mgr.onChange((e) => events.push(e));
  assert.deepEqual(await mgr.enroll({ templates: TEMPLATES.slice(0, 2), pin: PIN }), { ok: false, reason: 'bad_input' });
  assert.deepEqual(await mgr.enroll({ templates: TEMPLATES, pin: '123456' }), { ok: false, reason: 'weak_pin' });
  const r = await mgr.enroll({ templates: TEMPLATES, pin: PIN });
  assert.equal(r.ok, true);
  assert.equal(r.status.enabled, true);
  assert.equal(r.status.locked, false);
  assert.equal(r.status.templateCount, 3);
  assert.equal(r.status.enrolledAt, 1_000_000);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'changed');
  assert.equal(events[0].reason, 'enrolled');
  const saved = JSON.parse(store.data.get(path.join(dir, FILE_NAME)));
  assert.equal(saved.version, 1);
  assert.equal(saved.enabled, true);
  assert.equal(saved.templates.length, 3);
  assert.equal(typeof saved.pin.salt, 'string');
  assert.equal(typeof saved.pin.hash, 'string');
  assert.equal(JSON.stringify(saved).includes(PIN), false, 'the PIN itself is never stored');
  assert.equal(saved.failCount, 0);
  assert.equal(saved.lockoutUntil, 0);
  // Already on: a second enrolment needs a ticket.
  assert.deepEqual(await mgr.enroll({ templates: TEMPLATES, pin: '583926' }), { ok: false, reason: 'verify_first' });
});

test('a saved lock is locked at start; face and PIN unlock it; the window hears facelock:event', async () => {
  const store = makeStore();
  const first = setup({ store });
  await first.mgr.enroll({ templates: TEMPLATES, pin: PIN });
  const mgr = new FaceLockManager({ userDataDir: first.dir, store, platform: 'win32', now: () => 2_000_000 });
  assert.equal(mgr.isEnabled(), true);
  assert.equal(mgr.isLocked(), true);
  const sent = [];
  mgr.setWindow({ isDestroyed: () => false, webContents: { send: (c, p) => sent.push([c, p]) } });
  assert.ok(mgr.getWindow());
  const r = mgr.verifyFace({ embeddings: FACE, purpose: 'unlock' });
  assert.equal(r.ok, true);
  assert.equal(r.reason, 'match');
  assert.equal(typeof r.score, 'number');
  assert.equal(Math.round(r.score * 1000) / 1000, r.score, 'score rounded to 3 decimals');
  assert.equal(r.status.locked, false);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], 'facelock:event');
  assert.equal(sent[0][1].type, 'unlocked');
  assert.equal(sent[0][1].reason, 'verified');
  assert.equal(sent[0][1].status.locked, false);
  // lock() again, then the PIN opens it.
  assert.equal(mgr.lock(), true);
  assert.equal(sent.at(-1)[1].type, 'locked');
  assert.equal(sent.at(-1)[1].reason, 'manual');
  assert.equal(mgr.lock(), true, 'already locked: true, no second event');
  assert.equal(sent.filter(([, e]) => e.type === 'locked').length, 1);
  assert.equal(mgr.verifyPin({ pin: PIN }).ok, true);
  assert.equal(mgr.isLocked(), false);
});

test('bad face input never counts; wrong faces and PINs count; five failures lock out with growing waits', async () => {
  const { mgr, clock } = setup();
  await mgr.enroll({ templates: TEMPLATES, pin: PIN });
  mgr.lock();
  const bad = mgr.verifyFace({ embeddings: [base] });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'bad_input');
  assert.equal(bad.status.attemptsLeft, 5);
  const miss = mgr.verifyFace({ embeddings: STRANGER });
  assert.equal(miss.reason, 'no_match');
  assert.equal(miss.status.attemptsLeft, 4);
  for (let i = 0; i < 3; i += 1) assert.equal(mgr.verifyPin({ pin: '000001' }).reason, 'wrong_pin');
  const fifth = mgr.verifyPin({ pin: '000001' });
  assert.equal(fifth.status.attemptsLeft, 0);
  assert.equal(fifth.status.lockoutMs, 30000);
  // During the wait even the right PIN is refused, and the refusal does not count.
  const locked = mgr.verifyPin({ pin: PIN });
  assert.equal(locked.reason, 'lockout');
  assert.equal(mgr.verifyFace({ embeddings: FACE }).reason, 'lockout');
  clock.t += 30000;
  assert.equal(mgr.verifyPin({ pin: '000001' }).status.lockoutMs, 60000);
  clock.t += 60000;
  const ok = mgr.verifyPin({ pin: PIN });
  assert.equal(ok.ok, true);
  assert.equal(ok.status.attemptsLeft, 5, 'a success clears the counter');
  assert.equal(ok.status.lockoutMs, 0);
});

test('manage: a one-time ticket that does not unlock; change PIN and disable need it', async () => {
  const { mgr, clock, dir } = setup();
  await mgr.enroll({ templates: TEMPLATES, pin: PIN });
  mgr.lock();
  const v = mgr.verifyPin({ pin: PIN, purpose: 'manage' });
  assert.equal(v.ok, true);
  assert.match(v.ticket, /^[0-9a-f]{48}$/);
  assert.equal(v.status.locked, true, 'a manage check leaves the lock as it is');
  assert.deepEqual(await mgr.changePin({ pin: '583926', ticket: 'nope' }), { ok: false, reason: 'verify_first' });
  // The wrong ticket used it up.
  assert.deepEqual(await mgr.changePin({ pin: '583926', ticket: v.ticket }), { ok: false, reason: 'verify_first' });
  const v2 = mgr.verifyFace({ embeddings: FACE, purpose: 'manage' });
  assert.deepEqual(await mgr.changePin({ pin: '111111', ticket: v2.ticket }), { ok: false, reason: 'weak_pin' });
  const v3 = mgr.verifyPin({ pin: PIN, purpose: 'manage' });
  const changed = await mgr.changePin({ pin: '583926', ticket: v3.ticket });
  assert.equal(changed.ok, true);
  assert.equal(mgr.verifyPin({ pin: '583926' }).ok, true);
  // Expired ticket (two minutes).
  const v4 = mgr.verifyPin({ pin: '583926', purpose: 'manage' });
  clock.t += 120000;
  assert.deepEqual(await mgr.disable({ ticket: v4.ticket }), { ok: false, reason: 'verify_first' });
  const v5 = mgr.verifyPin({ pin: '583926', purpose: 'manage' });
  const off = await mgr.disable({ ticket: v5.ticket });
  assert.equal(off.ok, true);
  assert.equal(off.status.enabled, false);
  assert.equal(fs.existsSync(path.join(dir, FILE_NAME)), false, 'the file is deleted');
  assert.deepEqual(await mgr.changePin({ pin: '583926', ticket: 'x' }), { ok: false, reason: 'not_enabled' });
  assert.equal((await mgr.disable({})).ok, true, 'disable when already off is ok');
});

test('lock() drops an open ticket; power monitor lock-screen and suspend lock with their reasons', async () => {
  const { mgr } = setup();
  await mgr.enroll({ templates: TEMPLATES, pin: PIN });
  const v = mgr.verifyPin({ pin: PIN, purpose: 'manage' });
  const handlers = {};
  mgr.attachPowerMonitor({ on: (name, fn) => { handlers[name] = fn; } });
  mgr.attachPowerMonitor(null);
  const reasons = [];
  mgr.onChange((e) => reasons.push(`${e.type}:${e.reason}`));
  handlers['lock-screen']();
  assert.deepEqual(await mgr.changePin({ pin: '583926', ticket: v.ticket }), { ok: false, reason: 'verify_first' });
  mgr.verifyPin({ pin: PIN });
  handlers.suspend();
  assert.deepEqual(reasons, ['locked:system-lock', 'unlocked:verified', 'locked:system-sleep']);
});

test('a throwing listener does not stop the others; unsubscribe works', async () => {
  const { mgr } = setup();
  const seen = [];
  const origError = console.error;
  console.error = () => {};
  try {
    mgr.onChange(() => { throw new Error('boom'); });
    const off = mgr.onChange((e) => seen.push(e.type));
    await mgr.enroll({ templates: TEMPLATES, pin: PIN });
    off();
    mgr.lock();
  } finally { console.error = origError; }
  assert.deepEqual(seen, ['changed']);
});

test('unsupported (no encryption, or macOS): nothing is read, enrolment refused', async () => {
  const store = makeStore();
  const first = setup({ store });
  await first.mgr.enroll({ templates: TEMPLATES, pin: PIN });
  const noCrypto = { ...store, encryptionAvailable: () => false };
  const m1 = new FaceLockManager({ userDataDir: first.dir, store: noCrypto, platform: 'win32' });
  assert.equal(m1.isSupported(), false);
  assert.equal(m1.isEnabled(), false, 'a saved file is ignored when it cannot be protected');
  assert.deepEqual(await m1.enroll({ templates: TEMPLATES, pin: PIN }), { ok: false, reason: 'unsupported' });
  const mac = new FaceLockManager({ userDataDir: first.dir, store, platform: 'darwin' });
  assert.equal(mac.status().supported, false);
  const linuxPlain = new FaceLockManager({ userDataDir: first.dir, store: makeStore({ backend: 'basic_text' }), platform: 'linux' });
  assert.equal(linuxPlain.isSupported(), false);
  const linuxKeyring = new FaceLockManager({ userDataDir: first.dir, store: makeStore({ backend: 'gnome_libsecret' }), platform: 'linux' });
  assert.equal(linuxKeyring.isSupported(), true);
});

test('a broken or incomplete saved file means no lock (not a locked-out owner)', () => {
  const store = makeStore();
  const { dir } = setup({ store });
  store.data.set(path.join(dir, FILE_NAME), JSON.stringify({ enabled: true, templates: [base], pin: core.hashPin(PIN) }));
  const mgr = new FaceLockManager({ userDataDir: dir, store, platform: 'win32' });
  assert.equal(mgr.isEnabled(), false);
  assert.equal(mgr.isLocked(), false);
  const throwing = { ...store, readObject: () => { throw new Error('decrypt failed'); } };
  assert.equal(new FaceLockManager({ userDataDir: dir, store: throwing, platform: 'win32' }).isEnabled(), false);
});

test('failed attempts are written to the store (survive a restart)', async () => {
  const store = makeStore();
  const { mgr, dir } = setup({ store });
  await mgr.enroll({ templates: TEMPLATES, pin: PIN });
  mgr.verifyPin({ pin: '000001' });
  mgr.verifyPin({ pin: '000001' });
  const again = new FaceLockManager({ userDataDir: dir, store, platform: 'win32' });
  assert.equal(again.status().attemptsLeft, 3);
  assert.equal(again.isLocked(), true);
});

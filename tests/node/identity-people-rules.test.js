'use strict';
// People: who may change what, consent, the rules for each kind of action, and how the store
// keeps (and loses) its keys. electron/services/identity/{roles,policy,store,vault,service}.js.
// Real SQL on node:sqlite (_memory-sqlite-shim.js), a key store in memory; no camera, no microphone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { invoke } = require('./_ipc-electron-stub');
const { registerIdentityHandlers } = require('../../electron/main/ipc/identity-handlers');
const { IdentityService, CONSENT_TEXT_VERSION } = require('../../electron/services/identity/service');
const { createVault, vectorToBytes, DEFINITE_AFTER_MS } = require('../../electron/services/identity/vault');
const { CONSENT_TEXT_VERSIONS } = require('../../electron/services/identity/store');
const policy = require('../../electron/services/identity/policy');
const roles = require('../../electron/services/identity/roles');

const PIN = '482915';
const PIN2 = '730264';
const PIN3 = '591837';

/** A key store in memory, as key-store.js answers: readObject gives null for a file that is not there. */
function memoryKeyStore() {
  const files = new Map();
  const ks = {
    files,
    failReads: 0,
    failWrites: false,
    // A write the background store later loses: nothing reaches the "disk", and flush (when a
    // test gives one) says false.
    dropWrites: false,
    lastDropped: false,
    readObject: (file) => {
      if (ks.failReads > 0) { ks.failReads -= 1; const err = new Error('locked'); err.code = 'EBUSY'; throw err; }
      return files.has(file) ? JSON.parse(files.get(file)) : null;
    },
    writeObject: (file, data) => {
      if (ks.failWrites) { const err = new Error('secure storage is not available'); err.code = 'secure_storage_unavailable'; throw err; }
      ks.lastDropped = ks.dropWrites;
      if (!ks.dropWrites) files.set(file, JSON.stringify(data));
    },
    exists: (file) => files.has(file),
    remove: (file) => { files.delete(file); },
  };
  return ks;
}

function setup(extra = {}, shared = {}) {
  const dir = shared.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-people-'));
  const audit = [];
  const clock = shared.clock || { t: 1_800_000_000_000 };
  const keyStore = shared.keyStore || memoryKeyStore();
  const state = shared.state || { protected: true, account: 'acct1' };
  const service = new IdentityService({
    rootDir: dir,
    ownerProvider: () => state.account,
    loadDriver: () => ShimDatabase,
    keyStore,
    isProtected: () => state.protected,
    audit: (kind, fields) => audit.push({ kind, ...fields }),
    send: () => {},
    now: () => clock.t,
    log: { warn() {} },
    ...extra,
  });
  return { service, dir, audit, clock, keyStore, state };
}

function ready(extra, shared) {
  const ctx = setup(extra, shared);
  const on = ctx.service.setEnabled({ enabled: true, ownerName: 'Owner One', pin: PIN });
  assert.equal(on.ok, true, on.reason);
  ctx.owner = ctx.service.store.profiles.owner();
  return ctx;
}

function addPerson(ctx, name, role = 'family', pin = PIN2) {
  const saved = ctx.service.saveProfile({ name, role, pin });
  assert.equal(saved.ok, true, saved.reason);
  return saved.profile;
}

const keysFile = (ctx) => path.join(ctx.dir, 'acct1', 'identity_keys.json');
const dbFile = (ctx) => path.join(ctx.dir, 'acct1', 'identity.db');
function lookInside(ctx, sql) {
  const db = new ShimDatabase(dbFile(ctx));
  try { return db.prepare(sql).all(); } finally { db.close(); }
}

/** A made-up "person": a direction; readings are that direction plus a little noise. */
function person(seed, dim = 128) {
  let s = seed * 9973 + 17;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 - 0.5; };
  const base = Array.from({ length: dim }, rnd);
  const fn = (noise = 0.05, n = 1) => Array.from({ length: n }, () => base.map((v) => v + rnd() * noise));
  fn.base = base;
  return fn;
}

function consent(ctx, profileId, modality) {
  const r = ctx.service.setConsent({ profileId, modality, granted: true, textVersion: CONSENT_TEXT_VERSION });
  assert.equal(r.ok, true, r.reason);
}

function enrolFace(ctx, profile, who) {
  consent(ctx, profile.id, 'face');
  const r = ctx.service.enrollFace({ profileId: profile.id, templates: who(0.05, 5) });
  assert.equal(r.ok, true, r.reason);
}

function enrolVoice(ctx, profile, who) {
  consent(ctx, profile.id, 'voice');
  const r = ctx.service.enrollVoice({ profileId: profile.id, templates: who(0.05, 4), model: { name: 'm1', version: '192' } });
  assert.equal(r.ok, true, r.reason);
}

const prove = (ctx, profileId, pin) => {
  const r = ctx.service.authenticate({ profileId, pin });
  assert.equal(r.ok, true, r.reason);
};

// ── roles and the policy (D6, D7) ───────────────────────────────────────────

test('roles: the four new kinds have the decided defaults, and a kind main does not know is deny', () => {
  for (const kind of ['run_command', 'change_files', 'control_screen', 'personal_accounts']) assert.ok(roles.isAction(kind), kind);
  const expect = {
    owner: { run_command: 'confirm', change_files: 'allow', control_screen: 'allow', personal_accounts: 'allow' },
    admin: { run_command: 'confirm', change_files: 'allow', control_screen: 'allow', personal_accounts: 'allow' },
    trusted: { run_command: 'confirm', change_files: 'confirm', control_screen: 'confirm', personal_accounts: 'deny' },
    family: { run_command: 'deny', change_files: 'deny', control_screen: 'deny', personal_accounts: 'deny' },
    custom: { run_command: 'deny', change_files: 'deny', control_screen: 'deny', personal_accounts: 'deny' },
    guest: { run_command: 'deny', change_files: 'deny', control_screen: 'deny', personal_accounts: 'deny' },
  };
  for (const [role, kinds] of Object.entries(expect)) {
    for (const [kind, effect] of Object.entries(kinds)) assert.equal(roles.ROLE_RULES[role][kind], effect, `${role} ${kind}`);
  }
  const actor = { enabled: true, state: 'authenticated', authenticated: true, personMemory: true, profile: { id: 'p', role: 'owner', enabled: true, overrides: {} } };
  assert.deepEqual(policy.decide(actor, 'made_up_kind'), { effect: 'deny', reason: 'unknown_action' });
  assert.deepEqual([...roles.SENSITIVE].sort(), ['change_permissions', 'credentials', 'delete_files', 'files_confidential', 'install_software', 'manage_people', 'payments', 'privileged_command', 'remote_control', 'system_settings']);
});

test('policy: a sensitive kind needs a proof whatever the role or an override says (D6, CORE-09)', () => {
  const actor = (role, authenticated, overrides = {}) => ({ enabled: true, state: authenticated ? 'authenticated' : 'recognized', authenticated, personMemory: true, profile: { id: 'p', role, enabled: true, overrides } });
  for (const kind of roles.SENSITIVE) {
    // Recognised only (a face at the screen): never more than prove.
    const owner = policy.decide(actor('owner', false), kind);
    assert.equal(owner.effect, 'prove', `owner, not proven, ${kind}`);
    const allowed = policy.decide(actor('family', false, { [kind]: 'allow' }), kind);
    assert.equal(allowed.effect, 'prove', `family with an allow override, not proven, ${kind}`);
  }
  // Proven: the role's own answer, `confirm` stays a yes on the banner.
  assert.equal(policy.decide(actor('owner', true), 'delete_files').effect, 'confirm');
  assert.equal(policy.decide(actor('owner', true), 'payments').effect, 'allow');
  assert.equal(policy.decide(actor('admin', true), 'payments').effect, 'deny');
  assert.equal(policy.decide(actor('family', true, { privileged_command: 'allow' }), 'privileged_command').effect, 'allow');
  // Everyday kinds are not touched by the proof rule.
  assert.equal(policy.decide(actor('owner', false), 'change_files').effect, 'allow');
  assert.equal(policy.decide(actor('trusted', false), 'run_command').effect, 'confirm');
  // Another person's data: deny for everyone, proven or not.
  assert.equal(policy.decide(actor('owner', true, { other_user_data: 'allow' }), 'other_user_data').effect, 'deny');
});

test('policy: while there is one memory, own_memory is the Owner\'s alone (D7)', () => {
  const actor = (role, personMemory) => ({ enabled: true, state: 'recognized', authenticated: false, personMemory, profile: { id: 'p', role, enabled: true, overrides: {} } });
  assert.equal(policy.decide(actor('family', false), 'own_memory').effect, 'deny');
  assert.equal(policy.decide(actor('admin', undefined), 'own_memory').effect, 'deny', 'not said counts as off');
  assert.equal(policy.decide(actor('owner', false), 'own_memory').effect, 'allow');
  assert.equal(policy.decide(actor('family', true), 'own_memory').effect, 'allow');
});

test('the page is shown what a person gets once proven, which actions need that proof, and outdated consent', () => {
  const ctx = ready();
  const view = ctx.service.listProfiles().profiles.find((p) => p.id === ctx.owner.id);
  assert.equal(view.permissions.payments, 'allow');
  assert.equal(view.needsProof.payments, true);
  assert.equal(view.permissions.delete_files, 'confirm');
  assert.equal(view.needsProof.delete_files, true);
  assert.equal(view.permissions.everyday, 'allow');
  assert.equal(view.needsProof.everyday, false);
  assert.equal(view.permissions.other_user_data, 'deny');
  assert.equal(view.needsProof.other_user_data, false);
  assert.deepEqual(view.consentOutdated, { face: false, voice: false, memory: false });
});

// ── consent wording (CORE-22) ───────────────────────────────────────────────

test('a yes to a consent wording that no longer counts is not a yes, and the page is told', () => {
  assert.equal(CONSENT_TEXT_VERSIONS.at(-1), CONSENT_TEXT_VERSION, 'the store and the page show the same wording');
  const ctx = ready();
  const face = person(1);
  consent(ctx, ctx.owner.id, 'face');
  assert.equal(ctx.service.store.consents.granted(ctx.owner.id, 'face'), true);
  // A yes recorded against an older wording.
  ctx.service.db.prepare('insert into consents (profile_id, modality, granted, text_version, recorded_by, at) values (?, ?, 1, ?, ?, ?)').run(ctx.owner.id, 'face', '2020-01-01', ctx.owner.id, 1);
  assert.equal(ctx.service.store.consents.granted(ctx.owner.id, 'face'), false);
  assert.equal(ctx.service.enrollFace({ profileId: ctx.owner.id, templates: face(0.05, 5) }).reason, 'consent_needed');
  const view = ctx.service.listProfiles().profiles.find((p) => p.id === ctx.owner.id);
  assert.equal(view.consentOutdated.face, true);
  assert.equal(view.consent.face.granted, false);
});

// ── who may change what (D8, D10) ───────────────────────────────────────────

test('an Admin cannot give more than it has, nor touch sensitive kinds, nor the master switches (CORE-05, D8)', () => {
  const ctx = ready();
  const { service } = ctx;
  const admin = addPerson(ctx, 'Admin', 'admin');
  const helper = addPerson(ctx, 'Helper', 'custom', PIN3);
  service.endProof();
  prove(ctx, admin.id, PIN2);

  // Sensitive kinds: the Owner's alone to override.
  for (const kind of ['payments', 'credentials', 'privileged_command', 'install_software', 'manage_people', 'change_permissions']) {
    assert.equal(service.setPermission({ profileId: helper.id, action: kind, effect: 'prove' }).reason, 'owner_only', kind);
  }
  // Looser than the Admin's own: refused. As loose: fine.
  assert.equal(service.setPermission({ profileId: helper.id, action: 'run_command', effect: 'allow' }).reason, 'not_allowed');
  assert.equal(service.setPermission({ profileId: helper.id, action: 'run_command', effect: 'confirm' }).ok, true);
  assert.equal(service.setPermission({ profileId: helper.id, action: 'change_files', effect: 'allow' }).ok, true);

  // The master switches.
  assert.equal(service.setPolicyMode({ mode: 'enforce' }).reason, 'owner_only');
  assert.equal(service.setEnabled({ enabled: false }).reason, 'owner_only');
  assert.equal(service.setPersonMemory({ on: true }).reason, 'owner_only');
  assert.equal(service.isEnabled(), true);

  // The Owner may.
  service.endProof();
  prove(ctx, ctx.owner.id, PIN);
  assert.equal(service.setPermission({ profileId: helper.id, action: 'payments', effect: 'prove' }).ok, true);
  assert.equal(service.setPolicyMode({ mode: 'enforce' }).ok, true);
  assert.equal(service.setPersonMemory({ on: true }).ok, true);
  // Nobody, the Owner included, gives more than they get: the Owner's own run_command is confirm.
  assert.equal(service.setPermission({ profileId: helper.id, action: 'run_command', effect: 'allow' }).reason, 'not_allowed');
});

test('a stored override of a kind that is gone (device_control, the removed Boards feature) gives nothing, breaks nothing and is not deleted', () => {
  const ctx = ready();
  const { service } = ctx;
  const trusted = addPerson(ctx, 'Trusted', 'trusted');
  // Written by a version that had the kind.
  service.store.permissions.set(trusted.id, 'device_control', 'allow');
  service.store.permissions.set(ctx.owner.id, 'device_control', 'allow');
  assert.equal(roles.isAction('device_control'), false);
  assert.equal(roles.ACTIONS.includes('device_control'), false);

  // The kind is unknown: deny for everyone, proven or not, whatever the stored row says.
  const stored = service.store.permissions.of(trusted.id);
  assert.equal(stored.device_control, 'allow');
  for (const role of ['owner', 'admin', 'trusted', 'family', 'custom', 'guest']) {
    assert.equal(roles.effectFor(role, 'device_control', stored), 'deny', role);
    assert.equal(roles.provenEffect(role, 'device_control', stored), 'deny', role);
    assert.equal(roles.needsProof(role, 'device_control', stored), false, role);
    assert.equal('device_control' in roles.matrix(role, stored), false, role);
    for (const authenticated of [true, false]) {
      const actor = { enabled: true, state: authenticated ? 'authenticated' : 'recognized', authenticated, personMemory: true, profile: { id: 'p', role, enabled: true, overrides: stored } };
      assert.deepEqual(policy.decide(actor, 'device_control'), { effect: 'deny', reason: 'unknown_action' }, role);
    }
  }
  // It changes no other kind.
  assert.deepEqual(roles.matrix('trusted', stored), roles.matrix('trusted', {}));

  // The page's list and the other changes still work, and it cannot be set again.
  const view = service.listProfiles().profiles.find((p) => p.id === trusted.id);
  assert.equal('device_control' in view.permissions, false);
  assert.equal(service.setPermission({ profileId: trusted.id, action: 'device_control', effect: 'allow' }).ok, false);
  assert.equal(service.setPermission({ profileId: trusted.id, action: 'run_command', effect: 'deny' }).ok, true);
  assert.equal(service.saveProfile({ id: trusted.id, name: 'Trusted two', role: 'trusted' }).ok, true);

  // The rows are still in the store: nothing deleted them.
  assert.equal(service.store.permissions.of(trusted.id).device_control, 'allow');
  assert.equal(service.store.permissions.of(ctx.owner.id).device_control, 'allow');
  assert.equal(service.store.permissions.of(trusted.id).run_command, 'deny');
});

test('nobody takes changing permissions or managing people from the Owner, and a stored one is not read (CORE-11)', () => {
  const ctx = ready();
  const { service } = ctx;
  assert.equal(service.setPermission({ profileId: ctx.owner.id, action: 'change_permissions', effect: 'deny' }).reason, 'owner_keeps');
  assert.equal(service.setPermission({ profileId: ctx.owner.id, action: 'manage_people', effect: 'deny' }).reason, 'owner_keeps');
  // One written by an older version.
  service.store.permissions.set(ctx.owner.id, 'change_permissions', 'deny');
  service.store.permissions.set(ctx.owner.id, 'manage_people', 'deny');
  assert.equal(service.setPolicyMode({ mode: 'enforce' }).ok, true);
  assert.equal(service.saveProfile({ name: 'Kid', role: 'family' }).ok, true);
  const view = service.listProfiles().profiles.find((p) => p.id === ctx.owner.id);
  assert.equal(view.overrides.change_permissions, undefined);
  assert.equal(view.permissions.change_permissions, 'allow');
  // Back to the role is always fine.
  assert.equal(service.setPermission({ profileId: ctx.owner.id, action: 'change_permissions', effect: '' }).ok, true);
});

test('an Admin cannot enrol, record, give consent for or clear the Owner\'s face or voice; the Owner and the person may (CORE-06)', () => {
  const ctx = ready();
  const { service } = ctx;
  const admin = addPerson(ctx, 'Admin', 'admin');
  const a = person(1); const stranger = person(9);
  enrolFace(ctx, ctx.owner, a);
  service.endProof();
  prove(ctx, admin.id, PIN2);
  assert.equal(service.enrollFace({ profileId: ctx.owner.id, templates: stranger(0.05, 5) }).reason, 'owner_only');
  assert.equal(service.clearBiometric({ profileId: ctx.owner.id, modality: 'face' }).reason, 'owner_only');
  assert.equal(service.setConsent({ profileId: ctx.owner.id, modality: 'voice', granted: true, textVersion: CONSENT_TEXT_VERSION }).reason, 'owner_only');
  assert.equal(service.mayRecordVoice({ profileId: ctx.owner.id }).reason, 'owner_only');
  assert.equal(service.store.templates.count(ctx.owner.id, 'face'), 5, 'the Owner\'s samples are as they were');
  // The Admin's own: the Admin may.
  consent(ctx, admin.id, 'face');
  assert.equal(service.enrollFace({ profileId: admin.id, templates: stranger(0.05, 5) }).ok, true);
  // The Owner may act on the Admin's.
  service.endProof();
  prove(ctx, ctx.owner.id, PIN);
  assert.equal(service.clearBiometric({ profileId: admin.id, modality: 'face' }).ok, true);
});

test('somebody proven who may not is told not_allowed, never prove_first (D10)', () => {
  const ctx = ready();
  const { service } = ctx;
  const kid = addPerson(ctx, 'Kid', 'family');
  service.endProof();
  assert.equal(service.saveProfile({ name: 'X' }).reason, 'prove_first');
  prove(ctx, kid.id, PIN2);
  assert.equal(service.saveProfile({ name: 'X' }).reason, 'not_allowed');
  assert.equal(service.deleteProfile({ id: kid.id }).reason, 'not_allowed');
  assert.equal(service.setPermission({ profileId: kid.id, action: 'everyday', effect: 'deny' }).reason, 'not_allowed');
  assert.equal(service.setBiometrics({ on: true }).reason, 'not_allowed');
  assert.equal(service.setPolicyMode({ mode: 'enforce' }).reason, 'owner_only');
});

// ── consent withdrawal (CORE-04) ────────────────────────────────────────────

test('withdrawing someone\'s consent needs them or a proven manager, unless they have no PIN; recorded_by is the proven person or "unproven"', async () => {
  const ctx = ready();
  const { service } = ctx;
  const kid = addPerson(ctx, 'Kid', 'family');
  const nopin = service.saveProfile({ name: 'Baby', role: 'family' }).profile;
  enrolFace(ctx, ctx.owner, person(1));
  enrolFace(ctx, kid, person(2));
  enrolFace(ctx, nopin, person(3));
  service.endProof();

  // Nobody proven: the Owner's and the Kid's samples stay.
  assert.equal(service.setConsent({ profileId: ctx.owner.id, modality: 'face', granted: false }).reason, 'prove_first');
  assert.equal(service.setConsent({ profileId: kid.id, modality: 'face', granted: false }).reason, 'prove_first');
  assert.equal(service.store.templates.count(ctx.owner.id, 'face'), 5);
  // A profile with no PIN: anyone, written down as unproven.
  assert.equal(service.setConsent({ profileId: nopin.id, modality: 'face', granted: false }).ok, true);
  assert.equal(service.store.templates.count(nopin.id, 'face'), 0);

  // The Kid, proven, takes back their own; the row names them.
  prove(ctx, kid.id, PIN2);
  assert.equal(service.setConsent({ profileId: ctx.owner.id, modality: 'face', granted: false }).reason, 'not_allowed');
  assert.equal(service.setConsent({ profileId: kid.id, modality: 'face', granted: false }).ok, true);
  await service.rotation;
  const rows = lookInside(ctx, 'select profile_id, granted, recorded_by from consents where granted = 0 order by id');
  assert.deepEqual(rows.map((r) => [r.profile_id, r.recorded_by]), [[nopin.id, 'unproven'], [kid.id, kid.id]]);
});

// ── own PIN (CORE-03) ───────────────────────────────────────────────────────

test('changing one\'s own PIN asks for the current one', () => {
  const ctx = ready();
  const { service } = ctx;
  assert.equal(service.setPin({ profileId: ctx.owner.id, pin: PIN3 }).reason, 'pin_needed');
  const wrong = service.setPin({ profileId: ctx.owner.id, pin: PIN3, currentPin: PIN2 });
  assert.equal(wrong.reason, 'wrong_pin');
  assert.equal(service.setPin({ profileId: ctx.owner.id, pin: PIN3, currentPin: PIN }).ok, true);
  service.endProof();
  assert.equal(service.authenticate({ profileId: ctx.owner.id, pin: PIN3 }).ok, true);
  // A manager setting someone else's needs no current PIN.
  const kid = addPerson(ctx, 'Kid', 'family');
  assert.equal(service.setPin({ profileId: kid.id, pin: PIN }).ok, true);
});

// ── the PIN wait (CORE-17) ──────────────────────────────────────────────────

test('a PIN wait is counted on the steady clock: a wall clock set forward does not end it', () => {
  const ctx = ready();
  const { service, clock } = ctx;
  let steady = 0;
  service.tick = () => steady;
  service.endProof();
  let last;
  for (let i = 0; i < 5; i += 1) last = service.authenticate({ profileId: ctx.owner.id, pin: PIN2 });
  assert.ok(last.lockoutMs > 0);
  clock.t += 24 * 3_600_000; // the wall clock jumps a day
  assert.equal(service.authenticate({ profileId: ctx.owner.id, pin: PIN }).reason, 'locked_out');
  steady += last.lockoutMs + 1;
  assert.equal(service.authenticate({ profileId: ctx.owner.id, pin: PIN }).ok, true);
});

// ── first switch-on (CORE-08, CORE-14) ──────────────────────────────────────

test('first switch-on is one step: a failure leaves no Owner without a PIN, and a later try works', () => {
  const ctx = setup();
  ctx.keyStore.failWrites = true;
  const r = ctx.service.setEnabled({ enabled: true, ownerName: 'Owner', pin: PIN });
  assert.equal(r.ok, false);
  assert.equal(ctx.service.store.profiles.list().length, 0, 'no Owner row is left');
  assert.equal(ctx.service.status().hasOwner, false);
  ctx.keyStore.failWrites = false;
  assert.equal(ctx.service.setEnabled({ enabled: true, ownerName: 'Owner', pin: PIN }).ok, true);
  assert.equal(ctx.service.isEnabled(), true);
});

test('an Owner left without a readable PIN while People was never on is "not set up", not a locked People', () => {
  const ctx = setup();
  ctx.service.setEnabled({ enabled: true, ownerName: 'x', pin: 'bad' }); // opens the store, makes nothing
  // What the old one-after-the-other switch-on left behind: the row, no PIN, never on.
  ctx.service.store.profiles.insert({ name: 'Half', role: 'owner', relationship: 'self' });
  ctx.service.store.meta.set('biometrics', '1');
  const r = ctx.service.setEnabled({ enabled: true, ownerName: 'Owner', pin: PIN });
  assert.equal(r.ok, true, r.reason);
  assert.equal(ctx.service.store.profiles.owner().name, 'Owner');
});

test('with a key store that writes in the background, success comes only after the key file was written', async () => {
  const ks = memoryKeyStore();
  let written = true;
  ks.flush = async () => written;
  written = false;
  const ctx = setup({}, { keyStore: ks });
  const pending = ctx.service.setEnabled({ enabled: true, ownerName: 'Owner', pin: PIN });
  assert.equal(typeof pending.then, 'function');
  const failed = await pending;
  assert.equal(failed.reason, 'not_saved');
  assert.equal(ctx.service.store.profiles.list().length, 0);
  assert.equal(ctx.service.isEnabled(), false);
  written = true;
  const ok = await ctx.service.setEnabled({ enabled: true, ownerName: 'Owner', pin: PIN });
  assert.equal(ok.ok, true, ok.reason);
  assert.equal(ctx.service.isEnabled(), true);
});

test('the first Owner needs the Face Lock PIN when Face Lock is set up; without Face Lock it says nothing was asked (CORE-14)', () => {
  const lock = { setUp: true, tries: [] };
  const ctx = setup();
  ctx.service.attachInstallProof({ isSetUp: () => lock.setUp, check: (pin) => { lock.tries.push(pin); return pin === '246813' ? { ok: true } : { ok: false, reason: 'wrong_pin', status: { attemptsLeft: 4 } }; } });
  assert.equal(ctx.service.setEnabled({ enabled: true, ownerName: 'Guest', pin: PIN }).reason, 'pin_needed');
  const wrong = ctx.service.setEnabled({ enabled: true, ownerName: 'Guest', pin: PIN, lockPin: '111222' });
  assert.equal(wrong.reason, 'wrong_pin');
  assert.equal(wrong.proof, 'facelock');
  assert.equal(ctx.service.status().hasOwner, false);
  const ok = ctx.service.setEnabled({ enabled: true, ownerName: 'Owner', pin: PIN, lockPin: '246813' });
  assert.equal(ok.ok, true, ok.reason);
  assert.equal(ok.ownerProof, 'facelock');

  const plain = setup();
  plain.service.attachInstallProof({ isSetUp: () => false, check: () => ({ ok: false }) });
  const r = plain.service.setEnabled({ enabled: true, ownerName: 'Owner', pin: PIN });
  assert.equal(r.ok, true);
  assert.equal(r.ownerProof, 'none');
});

test('saving a person with a PIN while the secret store does not protect leaves nobody behind', () => {
  const ctx = ready();
  ctx.state.protected = false;
  const r = ctx.service.saveProfile({ name: 'Kid', role: 'family', pin: PIN2 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'unsupported');
  assert.equal(ctx.service.store.profiles.list().length, 1, 'only the Owner');
});

// ── keys lost, start again (CORE-08, CORE-18) ───────────────────────────────

test('one failed read of the key file is not remembered: the PIN works at the next try', () => {
  const ctx = ready();
  ctx.keyStore.failReads = 1;
  const restarted = setup({}, ctx);
  restarted.service.setEnabled({ enabled: false }); // opens the store
  const first = restarted.service.authenticate({ profileId: ctx.owner.id, pin: PIN });
  assert.notEqual(first.reason, 'no_pin');
  assert.equal(restarted.service.keysLost(), false);
  assert.equal(restarted.service.authenticate({ profileId: ctx.owner.id, pin: PIN }).ok, true);
});

test('start again: only while the keys are lost, only with confirm, and it takes every person, sample, PIN, rule and key', () => {
  const ctx = ready();
  const kid = addPerson(ctx, 'Kid', 'family');
  enrolFace(ctx, kid, person(2));
  ctx.service.setPermission({ profileId: kid.id, action: 'change_files', effect: 'deny' });
  assert.equal(ctx.service.resetAll({ confirm: true }).reason, 'not_allowed', 'keys are fine');

  ctx.keyStore.files.delete(keysFile(ctx));
  const later = setup({}, ctx);
  const gone = [];
  later.service.onProfileDeleted((id) => gone.push(id));
  assert.equal(later.service.keysLost(), true);
  assert.equal(later.service.authenticate({ profileId: ctx.owner.id, pin: PIN }).reason, 'keys_lost');
  assert.equal(later.service.resetAll({}).reason, 'bad_input');
  const r = later.service.resetAll({ confirm: true });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(gone.sort(), [ctx.owner.id, kid.id].sort());
  for (const table of ['profiles', 'templates', 'credentials', 'permissions', 'consents']) {
    assert.equal(lookInside(ctx, `select count(*) as n from ${table}`)[0].n, 0, table);
  }
  assert.equal(later.service.isEnabled(), false);
  assert.equal(later.service.keysLost(), false);
  assert.equal(later.audit.filter((e) => e.what === 'people_reset').length, 1);
  // Set up again from the start.
  assert.equal(later.service.setEnabled({ enabled: true, ownerName: 'Owner', pin: PIN }).ok, true);
});

test('a key file that is there but does not open is never written over, and counts as lost only when it goes on failing over time', () => {
  const files = new Map([['keys', '{not json']]);
  const store = {
    readObject: (f) => (files.has(f) ? JSON.parse(files.get(f)) : null),
    writeObject: (f, d) => files.set(f, JSON.stringify(d)),
    exists: (f) => files.has(f),
  };
  let t = 1000;
  const vault = createVault({ filePath: 'keys', store, isProtected: () => true, now: () => t });
  assert.throws(() => vault.seal('p1', 'face', vectorToBytes([1, 2, 3])), (err) => err.code === 'keys_unreadable');
  assert.equal(files.get('keys'), '{not json', 'not written over');
  // Each use reads again; many failed reads close together are not definite.
  for (let i = 0; i < 5; i += 1) assert.equal(vault.state().definiteFailure, false);
  t += DEFINITE_AFTER_MS - 1;
  assert.equal(vault.state().definiteFailure, false);
  t += 1;
  assert.equal(vault.state().definiteFailure, true, 'still failing a minute later');
  files.set('keys', JSON.stringify({ keys: {} }));
  assert.equal(vault.state().status, 'ok', 'read again once it opens');
  // Missing is told apart from unreadable.
  const empty = createVault({ filePath: 'none', store, isProtected: () => true });
  assert.equal(empty.state().status, 'missing');
});

test('samples that did not open are not remembered as "no samples"', () => {
  const ctx = ready();
  const kid = addPerson(ctx, 'Kid', 'family');
  enrolFace(ctx, kid, person(2));
  ctx.service.cache.clear();
  ctx.state.protected = false;
  assert.equal(ctx.service._templates(kid.id, 'face').length, 0);
  ctx.state.protected = true;
  assert.equal(ctx.service._templates(kid.id, 'face').length, 5);
});

// ── the people list and the biometrics switch (CORE-15) ─────────────────────

test('the people list: nothing while off, short rows to someone not proven, own row to a proven person, all to a manager', () => {
  const ctx = ready();
  const { service } = ctx;
  const kid = addPerson(ctx, 'Kid', 'family');
  assert.equal(service.listProfiles().profiles.every((p) => !p.reduced), true, 'the proven Owner sees everything');
  service.endProof();
  const short = service.listProfiles().profiles;
  assert.equal(short.length, 2);
  for (const row of short) assert.deepEqual(Object.keys(row).sort(), ['enabled', 'hasPin', 'id', 'name', 'reduced', 'role']);
  prove(ctx, kid.id, PIN2);
  const mine = service.listProfiles().profiles;
  assert.equal(mine.find((p) => p.id === kid.id).reduced, undefined);
  assert.equal(mine.find((p) => p.id === kid.id).faceSamples, 0);
  assert.equal(mine.find((p) => p.id === ctx.owner.id).reduced, true);
  service.endProof();
  prove(ctx, ctx.owner.id, PIN);
  assert.equal(service.setEnabled({ enabled: false }).ok, true);
  assert.deepEqual(service.listProfiles().profiles, []);
});

test('the biometrics switch answers "disabled" while People is off, and on needs a proven manager', () => {
  const ctx = ready();
  const { service } = ctx;
  service.endProof();
  assert.equal(service.setBiometrics({ on: false }).ok, true, 'off: anyone');
  assert.equal(service.setBiometrics({ on: true }).reason, 'prove_first');
  prove(ctx, ctx.owner.id, PIN);
  assert.equal(service.setBiometrics({ on: true }).ok, true);
  assert.equal(service.setEnabled({ enabled: false }).ok, true);
  assert.equal(service.setBiometrics({ on: true }).reason, 'disabled');
  assert.equal(service.setBiometrics({ on: false }).reason, 'disabled');
});

// ── an unfinished voice enrolment (CORE-16) ─────────────────────────────────

test('waiting voice recordings go with a withdrawal, a removal, biometrics off, People off, and when they run out', () => {
  const ctx = ready();
  const { service, clock } = ctx;
  const kid = addPerson(ctx, 'Kid', 'family', PIN3);
  const other = addPerson(ctx, 'Other', 'family', PIN3);
  const v = person(5, 192); const w = person(6, 192);
  const model = { name: 'm1', version: '192' };
  const record = (id, who) => { for (let i = 0; i < 4; i += 1) assert.equal(service.addVoiceSample({ profileId: id, probes: who(0.05, 1), model }).ok, true); };
  consent(ctx, kid.id, 'voice');
  consent(ctx, other.id, 'voice');

  record(kid.id, v);
  service.setConsent({ profileId: kid.id, modality: 'voice', granted: false });
  assert.equal(service.pendingVoice.has(kid.id), false, 'withdrawal');
  consent(ctx, kid.id, 'voice');
  assert.equal(service.finishVoice({ profileId: kid.id }).reason, 'no_samples');

  record(kid.id, v);
  service.deleteProfile({ id: kid.id });
  assert.equal(service.pendingVoice.has(kid.id), false, 'removal');

  record(other.id, w);
  service.setBiometrics({ on: false });
  assert.equal(service.pendingVoice.size, 0, 'biometrics off');
  if (!service._who().proven) prove(ctx, ctx.owner.id, PIN);
  assert.equal(service.setBiometrics({ on: true }).ok, true);

  record(other.id, w);
  clock.t += 11 * 60_000;
  prove(ctx, ctx.owner.id, PIN);
  service.listProfiles();
  assert.equal(service.pendingVoice.size, 0, 'ran out, dropped at the next call');

  record(other.id, w);
  service.setEnabled({ enabled: false });
  assert.equal(service.pendingVoice.size, 0, 'People off');
});

// ── the duplicate check (CORE-21) ───────────────────────────────────────────

test('the same face is not enrolled twice: disabled people count, and every sample is compared', () => {
  const ctx = ready();
  const { service } = ctx;
  const first = addPerson(ctx, 'First', 'family');
  const second = addPerson(ctx, 'Second', 'family', PIN3);
  const b = person(2);
  enrolFace(ctx, first, b);
  assert.equal(service.saveProfile({ id: first.id, name: 'First', enabled: false }).ok, true);
  consent(ctx, second.id, 'face');
  assert.equal(service.enrollFace({ profileId: second.id, templates: b(0.05, 5) }).reason, 'already_enrolled');

  // Twelve samples: eight only near the Owner (below the accept line), four of the Owner.
  const o = person(1);
  enrolFace(ctx, ctx.owner, o);
  const s = person(7).base;
  const unitv = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
  const oN = unitv(o.base); const sN = unitv(s.map((x, i) => x - (s.reduce((acc, y, j) => acc + y * oN[j], 0)) * oN[i]));
  const near = () => oN.map((x, i) => x + 2 * sN[i] + (Math.random() - 0.5) * 0.01);
  const mixed = [...Array.from({ length: 8 }, near), ...o(0.05, 4)];
  assert.equal(service.enrollFace({ profileId: second.id, templates: mixed }).reason, 'already_enrolled');
});

// ── a new key after a withdrawal (CORE-12) ──────────────────────────────────

test('after a withdrawal the person gets a new key; what stays opens under it and the old key is gone', async () => {
  const ctx = ready();
  const { service } = ctx;
  const kid = addPerson(ctx, 'Kid', 'family');
  enrolFace(ctx, kid, person(2));
  enrolVoice(ctx, kid, person(3, 192));
  const keysBefore = JSON.parse(ctx.keyStore.files.get(keysFile(ctx))).keys[kid.id];
  const faceRows = lookInside(ctx, `select sealed from templates where profile_id = '${kid.id}' and modality = 'face'`).map((r) => Buffer.from(r.sealed));
  const voiceBefore = lookInside(ctx, `select sealed from templates where profile_id = '${kid.id}' and modality = 'voice'`).map((r) => Buffer.from(r.sealed));

  assert.equal(service.setConsent({ profileId: kid.id, modality: 'face', granted: false }).ok, true);
  assert.equal(await service.rotation, true);
  const saved = JSON.parse(ctx.keyStore.files.get(keysFile(ctx)));
  assert.notEqual(saved.keys[kid.id], keysBefore, 'a new key');
  assert.equal(saved.previous[kid.id], undefined, 'the old key is not kept');
  service.cache.clear();
  assert.equal(service._templates(kid.id, 'voice').length, 4, 'the voice opens under the new key');
  service.endProof();
  assert.equal(service.authenticate({ profileId: kid.id, pin: PIN2 }).ok, true, 'the PIN opens under the new key');

  // Nothing of the removed or re-sealed rows is left in the files.
  const bytes = fs.readFileSync(dbFile(ctx));
  for (const row of [...faceRows, ...voiceBefore]) assert.equal(bytes.includes(row.subarray(1, 29)), false);
  assert.equal(fs.existsSync(`${dbFile(ctx)}-wal`), false);
  assert.equal(fs.existsSync(`${dbFile(ctx)}-journal`), false);
});

test('a new key that stopped half-way leaves every row readable', async () => {
  const ctx = ready();
  const { service } = ctx;
  const kid = addPerson(ctx, 'Kid', 'family');
  enrolVoice(ctx, kid, person(3, 192));
  // Step 1 only: the new key beside the old one, rows still under the old one (a stop right after).
  service.vault.beginRotation(kid.id);
  const restarted = setup({}, ctx);
  restarted.service.setEnabled({ enabled: false });
  assert.equal(restarted.service._templates(kid.id, 'voice').length, 4);
  assert.equal(restarted.service.authenticate({ profileId: kid.id, pin: PIN2 }).ok, true);
});

// ── the handlers: a recording during a conversation, start again ────────────

test('identity:voice-sample is refused while a voice conversation runs; identity:reset reaches the service with confirm only', async () => {
  const calls = [];
  const service = {
    mayRecordVoice: () => ({ ok: true }),
    addVoiceSample: (a) => { calls.push(['add', a]); return { ok: true, samples: 1, needed: 4 }; },
    resetAll: (a) => { calls.push(['reset', a]); return { ok: true }; },
  };
  let live = true;
  const engine = { inConversation: () => live, speakerPrint: async () => { calls.push(['print']); return { ok: true, probes: [[1]], model: { name: 'm' } }; } };
  const main = { id: 'main' };
  registerIdentityHandlers({ getIdentityService: () => service, getMainWindow: () => ({ isDestroyed: () => false, webContents: main }), getSpeakerEngine: () => engine });
  const pcm = 'A'.repeat(2000);
  assert.equal((await invoke('identity:voice-sample', { profileId: 'a1b2c3d4e5f60718', pcm, sampleRate: 16000 }, main)).reason, 'conversation_live');
  assert.deepEqual(calls, []);
  live = false;
  assert.equal((await invoke('identity:voice-sample', { profileId: 'a1b2c3d4e5f60718', pcm, sampleRate: 16000 }, main)).ok, true);

  assert.equal((await invoke('identity:reset', {}, main)).reason, 'bad_input');
  assert.equal((await invoke('identity:reset', { confirm: true }, { id: 'player' })).reason, 'forbidden');
  assert.equal((await invoke('identity:reset', { confirm: true }, main)).ok, true);
  assert.deepEqual(calls.filter((c) => c[0] === 'reset'), [['reset', { confirm: true }]]);
});

// ── second review: keys lost, a lost write, "no more than the giver" (R1..R6) ─

test('R2: a key file that fails to open for a moment is not "lost": page refreshes and PIN tries do not open the reset', () => {
  const ctx = ready();
  addPerson(ctx, 'Kid', 'family');
  ctx.keyStore.failReads = 1000; // the secret store is busy for now
  const later = setup({}, ctx);
  for (let i = 0; i < 4; i += 1) assert.equal(later.service.status().keysLost, false, `status ${i}`);
  assert.equal(later.service.authenticate({ profileId: ctx.owner.id, pin: PIN }).reason, 'store_fault');
  assert.equal(later.service.authenticate({ profileId: ctx.owner.id, pin: PIN }).reason, 'store_fault');
  assert.equal(later.service.keysLost(), false);
  assert.equal(later.service.resetAll({ confirm: true }).reason, 'not_allowed');
  assert.equal(later.service.store.profiles.list().length, 2, 'nobody removed');
  assert.ok(ctx.keyStore.files.has(keysFile(ctx)), 'the key file stays');
  ctx.keyStore.failReads = 0;
  assert.equal(later.service.authenticate({ profileId: ctx.owner.id, pin: PIN }).ok, true);
});

test('R2: starting again keeps the old key file aside instead of deleting it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-vault-'));
  const file = path.join(dir, 'identity_keys.json');
  fs.writeFileSync(file, '{not json');
  const store = {
    readObject: (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } },
    writeObject: (f, d) => fs.writeFileSync(f, JSON.stringify(d)),
  };
  const vault = createVault({ filePath: file, store, isProtected: () => true });
  vault.destroy();
  const aside = fs.readdirSync(dir).filter((n) => n.startsWith('identity_keys.json.lost-'));
  assert.equal(aside.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, aside[0]), 'utf8'), '{not json');
  assert.equal(vault.state().status, 'ok');
});

test('R3: one person\'s missing key loses only their PIN; the Owner is not wiped and sets a new one', () => {
  const ctx = ready();
  const kid = addPerson(ctx, 'Kid', 'family');
  const saved = JSON.parse(ctx.keyStore.files.get(keysFile(ctx)));
  delete saved.keys[kid.id];
  ctx.keyStore.files.set(keysFile(ctx), JSON.stringify(saved));
  const later = setup({}, ctx);
  assert.equal(later.service.keysLost(), false);
  assert.equal(later.service.resetAll({ confirm: true }).reason, 'not_allowed');
  const lost = later.service.authenticate({ profileId: kid.id, pin: PIN2 });
  assert.equal(lost.reason, 'no_pin');
  assert.equal(lost.lost, true);
  assert.equal(later.service.authenticate({ profileId: ctx.owner.id, pin: PIN }).ok, true);
  assert.equal(later.service.setPin({ profileId: kid.id, pin: PIN3 }).ok, true);
  later.service.endProof();
  assert.equal(later.service.authenticate({ profileId: kid.id, pin: PIN3 }).ok, true);
  // The Owner's own key missing: that is the loss of the keys.
  const again = JSON.parse(ctx.keyStore.files.get(keysFile(ctx)));
  delete again.keys[ctx.owner.id];
  ctx.keyStore.files.set(keysFile(ctx), JSON.stringify(again));
  assert.equal(setup({}, ctx).service.keysLost(), true);
});

test('R3: a new person\'s key write that is lost in the background leaves no person behind', async () => {
  const ctx = ready();
  ctx.keyStore.flush = async () => !ctx.keyStore.lastDropped;
  ctx.keyStore.dropWrites = true;
  const pending = ctx.service.saveProfile({ name: 'Kid', role: 'family', pin: PIN2 });
  assert.equal(typeof pending.then, 'function', 'waits for the key file');
  assert.equal((await pending).reason, 'not_saved');
  assert.equal(ctx.service.store.profiles.list().length, 1, 'only the Owner');
  ctx.keyStore.dropWrites = false;
  const ok = await ctx.service.saveProfile({ name: 'Kid', role: 'family', pin: PIN2 });
  assert.equal(ok.ok, true, ok.reason);
});

test('R4: a new key whose write is lost is not used: what is sealed after it still opens after a restart', async () => {
  const ctx = ready();
  const kid = addPerson(ctx, 'Kid', 'family');
  enrolFace(ctx, kid, person(2));
  ctx.keyStore.flush = async () => !ctx.keyStore.lastDropped;
  ctx.keyStore.dropWrites = true;
  assert.equal(ctx.service.setConsent({ profileId: kid.id, modality: 'face', granted: false }).ok, true);
  assert.equal(await ctx.service.rotation, false, 'the new key did not reach the disk');
  ctx.service.endProof();
  // A wrong PIN rewrites the PIN record (the try is counted): it must be sealed under a key on the disk.
  assert.equal(ctx.service.authenticate({ profileId: kid.id, pin: PIN3 }).reason, 'wrong_pin');
  ctx.keyStore.dropWrites = false;
  delete ctx.keyStore.flush;
  const later = setup({}, ctx);
  assert.equal(later.service.authenticate({ profileId: kid.id, pin: PIN2 }).ok, true);
});

test('R1: "prove" is not a way round the giver\'s own "confirm"', () => {
  const ctx = ready();
  const { service } = ctx;
  const kid = addPerson(ctx, 'Kid', 'family');
  const admin = addPerson(ctx, 'Admin', 'admin', PIN3);
  // The proven Owner gets run_command and delete_files with a yes on the banner: prove would be allow once proven.
  assert.equal(service.setPermission({ profileId: kid.id, action: 'run_command', effect: 'prove' }).reason, 'not_allowed');
  assert.equal(service.setPermission({ profileId: kid.id, action: 'delete_files', effect: 'prove' }).reason, 'not_allowed');
  assert.equal(service.setPermission({ profileId: kid.id, action: 'delete_files', effect: 'confirm' }).ok, true);
  service.endProof();
  prove(ctx, admin.id, PIN3);
  assert.equal(service.setPermission({ profileId: kid.id, action: 'run_command', effect: 'prove' }).reason, 'not_allowed');
  assert.equal(service.setPermission({ profileId: kid.id, action: 'run_command', effect: 'confirm' }).ok, true);
});

test('R6: an Admin cannot clear the Owner\'s override on a sensitive kind, nor clear one into more than the Admin has', () => {
  const ctx = ready();
  const { service } = ctx;
  const trusted = addPerson(ctx, 'Trusted', 'trusted');
  const admin = addPerson(ctx, 'Admin', 'admin', PIN3);
  assert.equal(service.setPermission({ profileId: trusted.id, action: 'delete_files', effect: 'deny' }).ok, true);
  assert.equal(service.setPermission({ profileId: trusted.id, action: 'run_command', effect: 'deny' }).ok, true);
  assert.equal(service.setPermission({ profileId: admin.id, action: 'run_command', effect: 'deny' }).ok, true);
  service.endProof();
  prove(ctx, admin.id, PIN3);
  assert.equal(service.setPermission({ profileId: trusted.id, action: 'delete_files', effect: '' }).reason, 'owner_only');
  assert.equal(service.setPermission({ profileId: trusted.id, action: 'run_command', effect: '' }).reason, 'not_allowed');
  const rules = service.store.permissions.of(trusted.id);
  assert.equal(rules.delete_files, 'deny');
  assert.equal(rules.run_command, 'deny');
  // The Owner may take an override off their own profile again.
  service.endProof();
  prove(ctx, ctx.owner.id, PIN);
  assert.equal(service.setPermission({ profileId: ctx.owner.id, action: 'run_command', effect: 'deny' }).ok, true);
  assert.equal(service.setPermission({ profileId: ctx.owner.id, action: 'run_command', effect: '' }).ok, true);
});

test('R5: a manager who is not the Owner gives no role, PIN or face above their own, and does not change their own role', () => {
  const ctx = ready();
  const { service } = ctx;
  const helper = addPerson(ctx, 'Helper', 'custom', PIN3);
  const trusted = addPerson(ctx, 'Trusted', 'trusted');
  const admin = addPerson(ctx, 'Admin', 'admin', '615243');
  assert.equal(service.setPermission({ profileId: helper.id, action: 'manage_people', effect: 'allow' }).ok, true);
  service.endProof();
  prove(ctx, helper.id, PIN3);
  assert.equal(service.saveProfile({ id: helper.id, name: 'Helper', role: 'trusted' }).reason, 'not_allowed');
  assert.equal(service.saveProfile({ id: helper.id, name: 'Helper', role: 'family' }).reason, 'not_allowed', 'not their own role at all');
  assert.equal(service.saveProfile({ name: 'New', role: 'trusted', pin: '864213' }).reason, 'not_allowed');
  assert.equal(service.saveProfile({ id: trusted.id, name: 'Trusted', role: 'trusted', nickname: 'T' }).ok, true, 'the role is not changed');
  assert.equal(service.setPin({ profileId: trusted.id, pin: '864213' }).reason, 'not_allowed');
  assert.equal(service.setConsent({ profileId: trusted.id, modality: 'face', granted: true, textVersion: CONSENT_TEXT_VERSION }).reason, 'not_allowed');
  assert.equal(service.store.profiles.get(helper.id).role, 'custom');
  const fam = service.saveProfile({ name: 'Kid', role: 'family' });
  assert.equal(fam.ok, true, 'a role within their own is fine');
  // An Admin still makes Trusted people (an Admin has everything a Trusted person has).
  service.endProof();
  prove(ctx, admin.id, '615243');
  assert.equal(service.saveProfile({ name: 'T2', role: 'trusted' }).ok, true);
  assert.equal(service.setPin({ profileId: trusted.id, pin: '864213' }).ok, true);
});

test('roles form a ladder: no role gets more than the one above it, once proven', () => {
  const ladder = [['admin', 'owner'], ['trusted', 'admin'], ['family', 'trusted'], ['custom', 'trusted'], ['guest', 'family']];
  for (const [lower, upper] of ladder) {
    for (const a of roles.ACTIONS) {
      assert.equal(roles.looser(roles.provenEffect(lower, a), roles.provenEffect(upper, a)), false, `${lower} ${a} vs ${upper}`);
    }
  }
});

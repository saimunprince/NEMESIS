'use strict';
// People and identity (electron/services/identity): store, sealing, matching, the state, the rules.
// Runs the real SQL on node:sqlite (_memory-sqlite-shim.js) with a fake key store.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { IdentityService, CONSENT_TEXT_VERSION } = require('../../electron/services/identity/service');
const { createVault, vectorToBytes, bytesToVector } = require('../../electron/services/identity/vault');
const { createFusion } = require('../../electron/services/identity/fusion');
const match = require('../../electron/services/identity/match');
const policy = require('../../electron/services/identity/policy');
const roles = require('../../electron/services/identity/roles');
const { migrate, LATEST, currentVersion } = require('../../electron/services/identity/schema');

const PIN = '482915';
const PIN2 = '730264';

function memoryKeyStore() {
  const files = new Map();
  return {
    files,
    readObject: (file) => (files.has(file) ? JSON.parse(files.get(file)) : null),
    writeObject: (file, data) => { files.set(file, JSON.stringify(data)); },
  };
}

/** A made-up "person": a direction in space; readings are that direction plus a little noise. */
function person(seed, dim = 128) {
  let s = seed * 9973 + 17;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 - 0.5; };
  const base = Array.from({ length: dim }, rnd);
  return (noise = 0.05, n = 1) => Array.from({ length: n }, () => base.map((v) => v + rnd() * noise));
}

function setup(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-identity-'));
  const audit = [];
  const events = [];
  const clock = { t: 1_800_000_000_000 };
  const keyStore = memoryKeyStore();
  const state = { protected: true, account: 'acct1' };
  const service = new IdentityService({
    rootDir: dir,
    ownerProvider: () => state.account,
    loadDriver: () => ShimDatabase,
    keyStore,
    isProtected: () => state.protected,
    audit: (kind, fields) => audit.push({ kind, ...fields }),
    send: (event) => events.push(event),
    now: () => clock.t,
    log: { warn() {} },
    ...extra,
  });
  return { service, dir, audit, events, clock, keyStore, state };
}

/** Switched on, with a proven Owner. */
function ready(extra) {
  const ctx = setup(extra);
  assert.equal(ctx.service.setEnabled({ enabled: true, ownerName: 'Owner One', pin: PIN }).ok, true);
  ctx.owner = ctx.service.listProfiles().profiles[0];
  return ctx;
}

function addPerson(ctx, name, role = 'family', pin = PIN2) {
  const saved = ctx.service.saveProfile({ name, role, pin });
  assert.equal(saved.ok, true, saved.reason);
  return saved.profile;
}

function enrolFace(ctx, profile, who) {
  assert.equal(ctx.service.setConsent({ profileId: profile.id, modality: 'face', granted: true, textVersion: CONSENT_TEXT_VERSION }).ok, true);
  const r = ctx.service.enrollFace({ profileId: profile.id, templates: who(0.05, 5) });
  assert.equal(r.ok, true, r.reason);
}

// ── schema ───────────────────────────────────────────────────────────────────

test('schema: a fresh database is brought to the latest version, and a second run changes nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-identity-'));
  const db = new ShimDatabase(path.join(dir, 'x.db'));
  assert.deepEqual(migrate(db), { from: 0, to: LATEST });
  assert.deepEqual(migrate(db), { from: LATEST, to: LATEST });
  assert.equal(currentVersion(db), LATEST);
  db.close();
});

// ── vault ────────────────────────────────────────────────────────────────────

test('vault: sealed data opens only for its own profile and kind, and not after the key is dropped', () => {
  const store = memoryKeyStore();
  const vault = createVault({ filePath: 'keys', store, isProtected: () => true });
  const vector = [0.25, -0.5, 0.125, 1];
  const sealed = vault.seal('p1', 'face', vectorToBytes(vector));
  assert.deepEqual(bytesToVector(vault.open('p1', 'face', sealed)), vector);
  assert.throws(() => vault.open('p1', 'voice', sealed));
  vault.seal('p2', 'face', vectorToBytes(vector));
  assert.throws(() => vault.open('p2', 'face', sealed));
  assert.equal(sealed.includes(vectorToBytes(vector)), false, 'the numbers are not readable in the sealed bytes');

  // A second vault over the same key file (the next launch) opens it too.
  assert.deepEqual(bytesToVector(createVault({ filePath: 'keys', store, isProtected: () => true }).open('p1', 'face', sealed)), vector);

  assert.equal(vault.dropKey('p1'), true);
  assert.throws(() => vault.open('p1', 'face', sealed), (err) => err.code === 'no_key');
});

test('vault: with no protected secret store nothing is sealed', () => {
  const vault = createVault({ filePath: 'keys', store: memoryKeyStore(), isProtected: () => false });
  assert.equal(vault.supported(), false);
  assert.throws(() => vault.seal('p1', 'face', Buffer.from('x')), (err) => err.code === 'secure_storage_unavailable');
});

// ── matching ─────────────────────────────────────────────────────────────────

test('match: the enrolled person is recognized, a stranger is unknown, never a guess', () => {
  const a = person(1); const b = person(2); const stranger = person(3);
  const people = [{ id: 'A', templates: match.prepareTemplates(a(0.05, 5)).templates }, { id: 'B', templates: match.prepareTemplates(b(0.05, 5)).templates }];
  const lines = match.DEFAULTS.face;
  assert.equal(match.identify(a(0.05, 3), people, lines).profileId, 'A');
  assert.equal(match.identify(b(0.05, 3), people, lines).verdict, 'recognized');
  const unknown = match.identify(stranger(0.05, 3), people, lines);
  assert.equal(unknown.verdict, 'unknown');
  assert.equal(unknown.profileId, null);
  assert.equal(match.identify(a(0.05, 3), [], lines).reason, 'nobody_enrolled');
});

test('match: two enrolled people who look alike give ambiguous, and mixed readings give unknown', () => {
  const a = person(1);
  // The same face enrolled under two names.
  const twins = [{ id: 'A', templates: match.prepareTemplates(a(0.05, 5)).templates }, { id: 'B', templates: match.prepareTemplates(a(0.05, 5)).templates }];
  const r = match.identify(a(0.05, 3), twins, match.DEFAULTS.face);
  assert.equal(r.verdict, 'ambiguous');
  assert.equal(r.profileId, null);

  const b = person(2);
  const mixed = [...a(0.05, 2), ...b(0.05, 1)];
  assert.equal(match.identify(mixed, twins, match.DEFAULTS.face).reason, 'incoherent');
});

test('match: bad readings are refused', () => {
  const lines = match.DEFAULTS.face;
  const people = [{ id: 'A', templates: match.prepareTemplates(person(1)(0.05, 5)).templates }];
  assert.equal(match.identify([[1, 2, 3]], people, lines).reason, 'bad_input');
  assert.equal(match.identify([new Array(128).fill(0), new Array(128).fill(0)], people, lines).reason, 'bad_input');
  assert.equal(match.identify([new Array(128).fill(NaN), new Array(128).fill(1)], people, lines).reason, 'bad_input');
  assert.equal(match.prepareTemplates([person(1)()[0]]).ok, false);
  assert.equal(match.prepareTemplates([...person(1)(0.05, 2), ...person(2)(0.05, 2)]).reason, 'incoherent');
});

// ── roles and policy ─────────────────────────────────────────────────────────

test('roles: the hard floor cannot be loosened by an override', () => {
  assert.equal(roles.effectFor('owner', 'other_user_data', { other_user_data: 'allow' }), 'deny');
  assert.equal(roles.effectFor('owner', 'payments', { payments: 'allow' }), 'prove');
  assert.equal(roles.effectFor('family', 'credentials', { credentials: 'allow' }), 'prove');
  // D6: a sensitive kind needs a proof whatever an override says; once proven the override applies.
  assert.equal(roles.effectFor('family', 'delete_files', { delete_files: 'confirm' }), 'prove');
  assert.equal(roles.provenEffect('family', 'delete_files', { delete_files: 'confirm' }), 'confirm');
  assert.equal(roles.effectFor('guest', 'everyday', { everyday: 'allow' }), 'deny', 'a guest has no overrides');
  assert.equal(roles.effectFor('nobody', 'talk'), 'allow');
  assert.equal(roles.effectFor('owner', 'made_up'), 'deny');
});

test('policy: recognition picks the rules, only a proof satisfies prove', () => {
  const owner = { id: 'o', role: 'owner', enabled: true, overrides: {} };
  assert.deepEqual(policy.decide({ enabled: false }, 'payments'), { effect: 'allow', reason: 'identity_off' });
  assert.equal(policy.decide({ enabled: true, state: 'unknown', profile: null }, 'everyday').effect, 'deny');
  assert.equal(policy.decide({ enabled: true, state: 'unknown', profile: null }, 'talk').effect, 'allow');
  assert.equal(policy.decide({ enabled: true, state: 'candidate', profile: owner }, 'everyday').effect, 'deny', 'a candidate is not recognized');
  assert.equal(policy.decide({ enabled: true, state: 'ambiguous', profile: null }, 'everyday').reason, 'ambiguous_identity');
  assert.equal(policy.decide({ enabled: true, state: 'recognized', profile: owner, authenticated: false }, 'everyday').effect, 'allow');
  assert.equal(policy.decide({ enabled: true, state: 'recognized', profile: owner, authenticated: false }, 'payments').effect, 'prove');
  assert.equal(policy.decide({ enabled: true, state: 'authenticated', profile: owner, authenticated: true }, 'payments').effect, 'allow');
  assert.equal(policy.decide({ enabled: true, state: 'authenticated', profile: owner, authenticated: true }, 'other_user_data').effect, 'deny');
  assert.equal(policy.decide({ enabled: true, state: 'recognized', profile: { ...owner, enabled: false } }, 'talk').effect, 'deny');
});

// ── fusion ───────────────────────────────────────────────────────────────────

test('fusion: a face names who is present, never who is speaking', () => {
  const clock = { t: 0 };
  const f = createFusion({ now: () => clock.t });
  f.observeFace([{ verdict: 'recognized', profileId: 'A' }]);
  const spoken = f.snapshot('voice');
  assert.equal(spoken.state, 'unknown');
  assert.deepEqual(spoken.present, ['A']);
  // Typed at the screen: the one face there is the person typing.
  assert.equal(f.snapshot('typed').state, 'recognized');
  assert.equal(f.snapshot('typed').profileId, 'A');
  // Two faces: nobody is picked.
  f.observeFace([{ verdict: 'recognized', profileId: 'A' }, { verdict: 'unknown' }]);
  assert.equal(f.snapshot('typed').state, 'ambiguous');
  assert.equal(f.snapshot('typed').unknownFaces, 1);
});

test('fusion: a voice names the speaker; a different single face makes it ambiguous', () => {
  const clock = { t: 0 };
  const f = createFusion({ now: () => clock.t });
  f.observeVoice({ verdict: 'recognized', profileId: 'A' });
  assert.equal(f.snapshot('voice').state, 'recognized');
  f.observeFace([{ verdict: 'recognized', profileId: 'B' }]);
  const view = f.snapshot('voice');
  assert.equal(view.state, 'ambiguous');
  assert.equal(view.conflict, true);
  assert.equal(view.profileId, null);
  // A and B both in the picture: A speaking is no conflict.
  f.observeFace([{ verdict: 'recognized', profileId: 'B' }, { verdict: 'recognized', profileId: 'A' }]);
  assert.equal(f.snapshot('voice').state, 'recognized');
});

test('fusion: evidence goes stale', () => {
  const clock = { t: 0 };
  const f = createFusion({ now: () => clock.t });
  f.observeVoice({ verdict: 'recognized', profileId: 'A' });
  clock.t += f.times.voiceFreshMs + 1;
  assert.equal(f.snapshot('voice').state, 'unknown');
  assert.equal(f.snapshot('voice').microphone, false);
});

test('fusion: a proof ends on time (a session follows) and on another face, never on a voice', () => {
  const clock = { t: 0 };
  const f = createFusion({ now: () => clock.t });
  f.observeVoice({ verdict: 'recognized', profileId: 'A' });
  f.prove('A', 'pin');
  assert.equal(f.snapshot('voice').state, 'authenticated');
  clock.t += f.times.proofMs + 1;
  f.observeVoice({ verdict: 'recognized', profileId: 'A' });
  assert.equal(f.snapshot('voice').state, 'recognized', 'timed out');
  assert.equal(f.lastProofEnd(), 'time');
  // D4: the person stays recognised from the proof that ran out, never proven.
  assert.equal(f.snapshot('typed').basis, 'session');
  assert.equal(f.snapshot('typed').authenticated, false);

  // D1: another voice, or one nobody knows, does not end the proof: that speech is simply not the
  // proven person's, and the person at the screen stays proven (D3: voices never end the typed use).
  f.prove('A', 'pin');
  f.observeVoice({ verdict: 'recognized', profileId: 'B' });
  assert.equal(f.snapshot('voice').authenticated, false);
  assert.equal(f.snapshot('typed').authenticated, true);
  f.observeVoice({ verdict: 'unknown' });
  assert.equal(f.snapshot('voice').authenticated, false);
  assert.equal(f.snapshot('typed').authenticated, true);
  f.observeVoice({ verdict: 'recognized', profileId: 'A' });
  assert.equal(f.snapshot('voice').state, 'authenticated');
  assert.equal(f.lastProofEnd(), 'time', 'no voice ended it');

  f.observeFace([{ verdict: 'recognized', profileId: 'B' }]);
  assert.equal(f.snapshot('typed').authenticated, false);
  assert.equal(f.lastProofEnd(), 'other_face');

  // A's proof never makes B authenticated.
  f.reset();
  f.prove('A', 'pin');
  f.observeVoice({ verdict: 'recognized', profileId: 'A' });
  assert.equal(f.snapshot('voice').state, 'authenticated');
  f.reset('lock');
  assert.equal(f.snapshot('voice').state, 'unknown');
});

test('fusion: forgetting one kind of evidence keeps a PIN proof; forgetting the person ends it', () => {
  const clock = { t: 0 };
  const f = createFusion({ now: () => clock.t });
  f.observeFace([{ verdict: 'recognized', profileId: 'A' }]);
  f.observeVoice({ seq: 1, verdict: 'recognized', profileId: 'A' });
  f.prove('A', 'pin');
  // Consent for the face taken back: that evidence goes, the proof (a PIN) stays.
  f.forget('A', { modality: 'face' });
  assert.deepEqual(f.snapshot('typed').present, []);
  assert.equal(f.snapshot('typed').authenticated, true);
  assert.equal(f.judgeTurn(1, 1).profileId, 'A', 'the voice evidence is untouched');
  f.forget('A', { modality: 'voice' });
  assert.equal(f.judgeTurn(1, 1).profileId, null);
  assert.equal(f.snapshot('typed').authenticated, true);
  // The person removed or disabled: the proof ends with them.
  f.forget('A');
  assert.equal(f.snapshot('typed').authenticated, false);
  assert.equal(f.lastProofEnd(), 'profile_removed');
});

// ── the service ──────────────────────────────────────────────────────────────

test('service: off by default; every question is answered "allow, identity_off"', () => {
  const { service, audit } = setup();
  const status = service.status();
  assert.equal(status.enabled, false);
  assert.equal(status.hasOwner, false);
  assert.deepEqual(service.decide('payments'), { effect: 'allow', reason: 'identity_off', state: 'unknown', profileId: null });
  assert.equal(service.saveProfile({ name: 'X' }).reason, 'disabled');
  assert.equal(service.observeFaces({ faces: [person(1)(0.05, 3)] }).reason, 'disabled');
  assert.equal(audit.length, 0);
});

test('service: switching on makes the Owner with a PIN and proves them', () => {
  const { service } = setup();
  assert.equal(service.setEnabled({ enabled: true, ownerName: '', pin: PIN }).reason, 'name_needed');
  assert.equal(service.setEnabled({ enabled: true, ownerName: 'Owner', pin: '111111' }).reason, 'weak_pin');
  const on = service.setEnabled({ enabled: true, ownerName: 'Owner One', pin: PIN });
  assert.equal(on.ok, true);
  assert.equal(on.status.enabled, true);
  assert.equal(on.status.state.state, 'authenticated');
  assert.equal(on.status.state.role, 'owner');
  const { profiles } = service.listProfiles();
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0].hasPin, true);
  assert.equal(JSON.stringify(profiles).includes(PIN), false);
});

test('service: without a protected secret store it cannot be switched on', () => {
  const ctx = setup();
  ctx.state.protected = false;
  assert.equal(ctx.service.status().supported, false);
  assert.equal(ctx.service.setEnabled({ enabled: true, ownerName: 'Owner', pin: PIN }).reason, 'unsupported');
});

test('service: people are managed only by a proven Owner or Admin', () => {
  const ctx = ready();
  const { service, clock } = ctx;
  const kid = addPerson(ctx, 'Kid', 'family');
  assert.equal(kid.role, 'family');
  assert.equal(service.saveProfile({ name: 'Second owner', role: 'owner' }).reason, 'one_owner');
  assert.equal(service.saveProfile({ name: 'Nope', role: 'wizard' }).reason, 'bad_role');

  // The proof runs out: the open app alone manages nobody.
  clock.t += 6 * 60_000;
  assert.equal(service.saveProfile({ name: 'Late' }).reason, 'prove_first');
  assert.equal(service.deleteProfile({ id: kid.id }).reason, 'prove_first');
  assert.equal(service.setPermission({ profileId: kid.id, action: 'delete_files', effect: 'confirm' }).reason, 'prove_first');

  // The Kid proves themselves: still not a manager. D10: someone proven is told "not allowed",
  // never "prove first"; People off is the Owner's alone (D8).
  assert.equal(service.authenticate({ profileId: kid.id, pin: PIN2 }).ok, true);
  assert.equal(service.saveProfile({ name: 'By kid' }).reason, 'not_allowed');
  assert.equal(service.setEnabled({ enabled: false }).reason, 'owner_only');

  assert.equal(service.authenticate({ profileId: ctx.owner.id, pin: PIN }).ok, true);
  assert.equal(service.setPermission({ profileId: kid.id, action: 'delete_files', effect: 'confirm' }).profile.permissions.delete_files, 'confirm');
  assert.equal(service.deleteProfile({ id: ctx.owner.id }).reason, 'owner_stays');
});

test('service: only the Owner makes or changes an Admin', () => {
  const ctx = ready();
  const { service } = ctx;
  const admin = addPerson(ctx, 'Admin', 'admin');
  const kid = addPerson(ctx, 'Kid', 'family');
  assert.equal(service.authenticate({ profileId: admin.id, pin: PIN2 }).ok, true);
  assert.equal(service.saveProfile({ name: 'Guest two', role: 'trusted' }).ok, true, 'an admin adds people');
  assert.equal(service.saveProfile({ id: kid.id, name: 'Kid', role: 'admin' }).reason, 'owner_only');
  assert.equal(service.saveProfile({ id: ctx.owner.id, name: 'Renamed' }).reason, 'owner_only');
  assert.equal(service.setPin({ profileId: ctx.owner.id, pin: '918273' }).reason, 'owner_only');
  assert.equal(service.deleteProfile({ id: admin.id }).ok, false);
});

test('service: PIN tries are counted and locked out, with the counting Face Lock uses', () => {
  const ctx = ready();
  const { service, clock } = ctx;
  for (let i = 0; i < 4; i += 1) assert.equal(service.authenticate({ profileId: ctx.owner.id, pin: '000001' }).reason, 'wrong_pin');
  const fifth = service.authenticate({ profileId: ctx.owner.id, pin: '000001' });
  assert.equal(fifth.reason, 'wrong_pin');
  assert.ok(fifth.lockoutMs > 0);
  assert.equal(service.authenticate({ profileId: ctx.owner.id, pin: PIN }).reason, 'locked_out', 'even the right PIN waits');
  clock.t += fifth.lockoutMs + 1;
  assert.equal(service.authenticate({ profileId: ctx.owner.id, pin: PIN }).ok, true);
});

test('service: no enrolment without consent; withdrawing consent removes the samples at once', () => {
  const ctx = ready();
  const { service } = ctx;
  const a = person(1);
  assert.equal(service.enrollFace({ profileId: ctx.owner.id, templates: a(0.05, 5) }).reason, 'consent_needed');
  assert.equal(service.setConsent({ profileId: ctx.owner.id, modality: 'face', granted: true, textVersion: 'old' }).reason, 'old_consent_text');
  enrolFace(ctx, ctx.owner, a);
  assert.equal(service.listProfiles().profiles[0].faceSamples, 5);

  const off = service.setConsent({ profileId: ctx.owner.id, modality: 'face', granted: false });
  assert.equal(off.profile.faceSamples, 0);
  assert.equal(off.profile.consent.face.granted, false);
  const view = service.observeFaces({ faces: [a(0.05, 3)] }).state;
  assert.deepEqual(view.present, [], 'the face is no longer known');
  assert.equal(view.unknownFaces, 1);
});

test('service: face prints are sealed on disk and never returned', () => {
  const ctx = ready();
  const a = person(1);
  const samples = a(0.05, 5);
  assert.equal(ctx.service.setConsent({ profileId: ctx.owner.id, modality: 'face', granted: true, textVersion: CONSENT_TEXT_VERSION }).ok, true);
  const reply = ctx.service.enrollFace({ profileId: ctx.owner.id, templates: samples });
  assert.equal(reply.ok, true);
  assert.equal(JSON.stringify(reply).includes('templates'), false);
  assert.equal(JSON.stringify(ctx.service.listProfiles()).includes('sealed'), false);
  ctx.service.close();
  const file = fs.readFileSync(path.join(ctx.dir, 'acct1', 'identity.db'));
  const unit = match.unit(samples[0]).map((v) => Math.round(v * 1e6) / 1e6);
  assert.equal(file.includes(vectorToBytes(unit)), false);
});

test('service: two people are told apart, a third is unknown, and the same face is not enrolled twice', () => {
  const ctx = ready();
  const { service } = ctx;
  const a = person(1); const b = person(2); const stranger = person(3);
  const second = addPerson(ctx, 'Second');
  enrolFace(ctx, ctx.owner, a);
  enrolFace(ctx, second, b);

  const third = addPerson(ctx, 'Third');
  assert.equal(service.setConsent({ profileId: third.id, modality: 'face', granted: true, textVersion: CONSENT_TEXT_VERSION }).ok, true);
  assert.equal(service.enrollFace({ profileId: third.id, templates: a(0.05, 5) }).reason, 'already_enrolled');

  service.endProof();
  let view = service.observeFaces({ faces: [b(0.05, 3)] }).state;
  assert.equal(view.state, 'recognized');
  assert.equal(view.name, 'Second');
  assert.equal(view.authenticated, false);
  assert.equal(JSON.stringify(view).includes('score'), false);

  // Looks are at least 2 s apart (service.js LOOK_MIN_GAP_MS).
  ctx.clock.t += 2_000;
  view = service.observeFaces({ faces: [stranger(0.05, 3)] }).state;
  assert.equal(view.state, 'unknown');
  assert.equal(view.unknownFaces, 1);
  assert.equal(view.role, 'guest');

  ctx.clock.t += 2_000;
  view = service.observeFaces({ faces: [a(0.05, 3), b(0.05, 3)] }).state;
  assert.equal(view.state, 'ambiguous');
  assert.deepEqual([...view.present].sort(), [ctx.owner.id, second.id].sort());
});

test('service: a recognized face gets the role\'s everyday rules; sensitive actions wait for a proof', () => {
  const ctx = ready();
  const { service, audit } = ctx;
  const a = person(1);
  enrolFace(ctx, ctx.owner, a);
  service.endProof();
  service.observeFaces({ faces: [a(0.05, 3)] });
  assert.equal(service.decide('everyday', { channel: 'typed' }).effect, 'allow');
  assert.equal(service.decide('payments', { channel: 'typed' }).effect, 'prove');
  // Spoken: a face is not a speaker, so the same moment is a guest's.
  assert.equal(service.decide('everyday', { channel: 'voice' }).effect, 'deny');
  assert.ok(audit.some((e) => e.kind === 'identity_policy' && e.action === 'payments' && e.effect === 'prove'));

  assert.equal(service.authenticate({ profileId: ctx.owner.id, pin: PIN }).ok, true);
  assert.equal(service.decide('payments', { channel: 'typed' }).effect, 'allow');
  assert.equal(service.decide('other_user_data', { channel: 'typed' }).effect, 'deny');
});

test('service: a voice names the speaker, and prints of another model are not matched', () => {
  const ctx = ready();
  const { service } = ctx;
  const a = person(1, 192); const b = person(2, 192);
  const second = addPerson(ctx, 'Second');
  for (const [profile, who] of [[ctx.owner, a], [second, b]]) {
    assert.equal(service.setConsent({ profileId: profile.id, modality: 'voice', granted: true, textVersion: CONSENT_TEXT_VERSION }).ok, true);
    assert.equal(service.enrollVoice({ profileId: profile.id, templates: who(0.05, 4), model: { name: 'm1', version: '1' } }).ok, true);
  }
  service.endProof();
  // D1: the stored samples' model name AND version; a print without the version matches nobody.
  assert.equal(service.observeVoice({ probes: b(0.05, 1), model: { name: 'm1' } }).verdict, 'unknown');
  assert.equal(service.observeVoice({ probes: b(0.05, 1), model: { name: 'm1', version: '2' } }).verdict, 'unknown');
  let heard = service.observeVoice({ probes: b(0.05, 1), model: { name: 'm1', version: '1' } });
  assert.equal(heard.verdict, 'recognized');
  assert.equal(heard.profileId, second.id);
  assert.equal(service.decide('everyday').effect, 'allow');
  assert.equal(service.decide('delete_files').effect, 'deny', 'family role');

  heard = service.observeVoice({ probes: person(9, 192)(0.05, 1), model: { name: 'm1', version: '1' } });
  assert.equal(heard.verdict, 'unknown');
  assert.equal(service.decide('everyday').effect, 'deny');

  assert.equal(service.observeVoice({ probes: b(0.05, 1), model: { name: 'other-model' } }).verdict, 'unknown');
});

test('service: somebody else speaking does not end the proof; their speech is judged as theirs (D1)', () => {
  const ctx = ready();
  const { service } = ctx;
  const a = person(1, 192); const b = person(2, 192);
  const model = { name: 'm1', version: '1' };
  const second = addPerson(ctx, 'Second');
  for (const [profile, who] of [[ctx.owner, a], [second, b]]) {
    service.setConsent({ profileId: profile.id, modality: 'voice', granted: true, textVersion: CONSENT_TEXT_VERSION });
    service.enrollVoice({ profileId: profile.id, templates: who(0.05, 4), model });
  }
  service.observeVoice({ probes: a(0.05, 1), model });
  assert.equal(service.decide('payments').effect, 'allow');
  service.observeVoice({ probes: b(0.05, 1), model });
  assert.equal(service.decide('payments').effect, 'deny', 'the second person is family');
  assert.equal(service.decide('payments', { channel: 'typed' }).effect, 'allow', 'the person at the screen is still the proven Owner');
  service.observeVoice({ probes: a(0.05, 1), model });
  assert.equal(service.decide('payments').effect, 'allow', 'the Owner\'s proof is still live');
  service.endProof();
  assert.equal(service.decide('payments').effect, 'prove', 'after "end proof" the Owner proves again');
});

test('service: deleting a person removes rows and key, tells the hooks, and their face is unknown after', () => {
  const ctx = ready();
  const { service, keyStore } = ctx;
  const b = person(2);
  const second = addPerson(ctx, 'Second');
  enrolFace(ctx, second, b);
  const gone = [];
  service.onProfileDeleted((id) => gone.push(id));
  assert.ok(JSON.stringify([...keyStore.files.values()]).includes(second.id));

  assert.equal(service.deleteProfile({ id: second.id }).ok, true);
  assert.deepEqual(gone, [second.id]);
  assert.equal(JSON.stringify([...keyStore.files.values()]).includes(second.id), false);
  assert.equal(service.listProfiles().profiles.length, 1);
  service.endProof();
  assert.equal(service.observeFaces({ faces: [b(0.05, 3)] }).state.state, 'unknown');
});

test('service: a disabled person is not matched and cannot prove', () => {
  const ctx = ready();
  const { service } = ctx;
  const b = person(2);
  const second = addPerson(ctx, 'Second');
  enrolFace(ctx, second, b);
  assert.equal(service.saveProfile({ id: second.id, name: 'Second', enabled: false }).profile.enabled, false);
  assert.equal(service.authenticate({ profileId: second.id, pin: PIN2 }).reason, 'profile_disabled');
  service.endProof();
  assert.equal(service.observeFaces({ faces: [b(0.05, 3)] }).state.state, 'unknown');
});

test('service: the biometrics switch stops matching at once, for anyone, and needs a proof to turn back on', () => {
  const ctx = ready();
  const { service } = ctx;
  const a = person(1);
  enrolFace(ctx, ctx.owner, a);
  service.endProof();
  assert.equal(service.setBiometrics({ on: false }).ok, true);
  assert.equal(service.observeFaces({ faces: [a(0.05, 3)] }).reason, 'disabled');
  assert.equal(service.setBiometrics({ on: true }).reason, 'prove_first');
  service.authenticate({ profileId: ctx.owner.id, pin: PIN });
  assert.equal(service.setBiometrics({ on: true }).ok, true);
  assert.deepEqual(service.observeFaces({ faces: [a(0.05, 3)] }).state.present, [ctx.owner.id]);
});

test('service: each account has its own people; switching account drops the state', () => {
  const ctx = ready();
  ctx.state.account = 'acct2';
  ctx.service.accountChanged();
  const status = ctx.service.status();
  assert.equal(status.enabled, false);
  assert.equal(status.hasOwner, false);
  assert.equal(status.state.state, 'unknown');
  ctx.state.account = 'acct1';
  ctx.service.accountChanged();
  assert.equal(ctx.service.status().enabled, true);
  assert.equal(ctx.service.status().state.authenticated, false);
});

test('service: the audit trail carries what happened and no print, PIN or score', () => {
  const ctx = ready();
  const a = person(1);
  enrolFace(ctx, ctx.owner, a);
  ctx.service.observeFaces({ faces: [a(0.05, 3)] });
  ctx.service.authenticate({ profileId: ctx.owner.id, pin: '000001' });
  const text = JSON.stringify(ctx.audit);
  for (const what of ['owner_created', 'enabled', 'consent_given', 'enrolled']) assert.ok(text.includes(what), what);
  assert.ok(ctx.audit.some((e) => e.kind === 'identity_auth' && e.ok === false));
  assert.equal(text.includes(PIN), false);
  assert.equal(/score|template|sealed/.test(text), false);
});

// ── voice enrolment and Jarvis's own voice ───────────────────────────────────

test('service: a voice is enrolled from several recordings that sound alike; nothing is stored before the finish', () => {
  const ctx = ready();
  const { service } = ctx;
  const a = person(1, 192); const b = person(2, 192);
  const model = { name: 'm1', version: '192' };
  const id = ctx.owner.id;
  assert.equal(service.wantsSpeakerPrints(), false, 'nobody agreed to voice matching yet');
  assert.equal(service.addVoiceSample({ profileId: id, probes: a(0.05, 1), model }).reason, 'consent_needed');
  assert.equal(service.setConsent({ profileId: id, modality: 'voice', granted: true, textVersion: CONSENT_TEXT_VERSION }).ok, true);
  assert.equal(service.wantsSpeakerPrints(), false, 'consent alone: nobody has samples to match yet (voice-09)');

  assert.equal(service.finishVoice({ profileId: id }).reason, 'no_samples');
  assert.deepEqual(service.addVoiceSample({ profileId: id, probes: a(0.05, 1), model }), { ok: true, samples: 1, needed: 4 });
  assert.equal(service.addVoiceSample({ profileId: id, probes: b(0.05, 1), model }).reason, 'incoherent', 'another voice is not mixed in');
  assert.equal(service.addVoiceSample({ profileId: id, probes: [[1, 2]], model }).reason, 'bad_input');
  service.addVoiceSample({ profileId: id, probes: a(0.05, 1), model });
  service.addVoiceSample({ profileId: id, probes: a(0.05, 1), model });
  assert.equal(service.finishVoice({ profileId: id }).reason, 'more_samples');
  assert.equal(service.listProfiles().profiles[0].voiceSamples, 0);
  assert.equal(service.addVoiceSample({ profileId: id, probes: a(0.05, 1), model }).samples, 4);

  const done = service.finishVoice({ profileId: id });
  assert.equal(done.ok, true, done.reason);
  assert.equal(done.profile.voiceSamples, 4);
  assert.equal(JSON.stringify(done).includes('vectors'), false);
  assert.equal(service.finishVoice({ profileId: id }).reason, 'no_samples', 'the waiting prints are gone');
  assert.equal(service.wantsSpeakerPrints(), true);
  assert.equal(service.observeVoice({ probes: a(0.05, 1), model }).verdict, 'recognized');
});

test('service: a half-done voice enrolment is forgotten after ten minutes and on cancel', () => {
  const ctx = ready();
  const { service, clock } = ctx;
  const a = person(1, 192);
  const model = { name: 'm1', version: '192' };
  const id = ctx.owner.id;
  service.setConsent({ profileId: id, modality: 'voice', granted: true, textVersion: CONSENT_TEXT_VERSION });
  for (let i = 0; i < 4; i += 1) service.addVoiceSample({ profileId: id, probes: a(0.05, 1), model });
  service.cancelVoice({ profileId: id });
  assert.equal(service.finishVoice({ profileId: id }).reason, 'no_samples');

  for (let i = 0; i < 4; i += 1) service.addVoiceSample({ profileId: id, probes: a(0.05, 1), model });
  clock.t += 11 * 60_000;
  assert.equal(service.finishVoice({ profileId: id }).reason, 'no_samples');
});

test('service: an unknown voice heard while Jarvis talks names nobody and keeps nobody (D1); a known one names its speaker', () => {
  const ctx = ready();
  const { service } = ctx;
  const a = person(1, 192); const b = person(2, 192);
  const model = { name: 'm1', version: '192' };
  const second = addPerson(ctx, 'Second');
  for (const [profile, who] of [[ctx.owner, a], [second, b]]) {
    service.setConsent({ profileId: profile.id, modality: 'voice', granted: true, textVersion: CONSENT_TEXT_VERSION });
    assert.equal(service.enrollVoice({ profileId: profile.id, templates: who(0.05, 4), model }).ok, true);
  }
  service.observeVoice({ probes: a(0.05, 1), model });
  assert.equal(service.decide('payments').effect, 'allow', 'the Owner, proven');

  const echo = service.observeVoice({ probes: person(9, 192)(0.05, 1), model, overJarvis: true });
  assert.equal(echo.verdict, 'unknown');
  assert.equal(echo.profileId, null);
  assert.equal(service.decide('payments').effect, 'deny', 'the earlier speaker is not kept: a guest\'s rules');

  service.observeVoice({ probes: a(0.05, 1), model });
  assert.equal(service.decide('payments').effect, 'allow', 'the Owner again, still proven');
  service.observeVoice({ probes: b(0.05, 1), model, overJarvis: true });
  assert.equal(service.decide('payments').effect, 'deny', 'the second person cut in: their rules now');
});

test('service: two people in one stretch of speech are not one person', () => {
  const ctx = ready();
  const { service } = ctx;
  const a = person(1, 192); const b = person(2, 192);
  const model = { name: 'm1', version: '192' };
  service.setConsent({ profileId: ctx.owner.id, modality: 'voice', granted: true, textVersion: CONSENT_TEXT_VERSION });
  service.enrollVoice({ profileId: ctx.owner.id, templates: a(0.05, 4), model });
  const mixed = service.observeVoice({ probes: [...a(0.05, 1), ...b(0.05, 1)], model });
  assert.equal(mixed.verdict, 'unknown');
  assert.equal(service.decide('everyday').effect, 'deny');
});

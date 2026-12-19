'use strict';
// People: who is it, and what is the answer (electron/services/identity/fusion.js, match.js and
// the "who is asking" half of service.js). Decisions D1-D5 and D7, and the review findings
// CORE-01, 02, 03, 07, 13, 15, 17, 19, 20, voice-04, 05, 08, 09, PAGE-03, 04, 12.
// Runs the real SQL on node:sqlite (_memory-sqlite-shim.js) with a fake key store, a fake clock
// and fake timers: nothing here waits for real time, opens a camera or a microphone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { IdentityService, CONSENT_TEXT_VERSION } = require('../../electron/services/identity/service');
const { createFusion, STRETCH_MAX, STRETCH_KEEP_MS } = require('../../electron/services/identity/fusion');
const match = require('../../electron/services/identity/match');

const PIN = '482915';
const PIN2 = '730264';
const VOICE_MODEL = { name: 'made-up-speaker', version: '192' };

function memoryKeyStore() {
  const files = new Map();
  return {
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

/** Timers on the fake clock: nothing runs until `run` is called. Every timer records its unref. */
function fakeTimers(clock) {
  const timers = new Set();
  const setTimer = (fn, ms) => {
    const timer = { fn, at: clock.t + ms, ms, unrefd: false, unref() { this.unrefd = true; return this; } };
    timers.add(timer);
    return timer;
  };
  const clearTimer = (timer) => { timers.delete(timer); };
  /** Runs every timer due by now, in time order (also ones they set that are due). */
  const run = () => {
    for (;;) {
      const due = [...timers].filter((tm) => tm.at <= clock.t).sort((a, b) => a.at - b.at)[0];
      if (!due) return;
      timers.delete(due);
      due.fn();
    }
  };
  return { setTimer, clearTimer, run, timers };
}

function setup(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-evidence-'));
  const audit = [];
  const events = [];
  const clock = { t: 1_800_000_000_000 };
  const timers = fakeTimers(clock);
  const state = { account: 'acct1', driver: ShimDatabase };
  const service = new IdentityService({
    rootDir: dir,
    ownerProvider: () => state.account,
    loadDriver: () => state.driver,
    keyStore: memoryKeyStore(),
    isProtected: () => true,
    audit: (kind, fields) => audit.push({ kind, ...fields }),
    send: (event) => events.push(event),
    now: () => clock.t,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    log: { warn() {} },
    ...extra,
  });
  return { service, dir, audit, events, clock, timers, state };
}

async function settled(value) { return value && typeof value.then === 'function' ? value : value; }

/** Switched on, with a proven Owner. */
async function ready(extra) {
  const ctx = setup(extra);
  const on = await settled(ctx.service.setEnabled({ enabled: true, ownerName: 'Owner One', pin: PIN }));
  assert.equal(on.ok, true, on.reason);
  ctx.owner = ctx.service.store.profiles.owner();
  return ctx;
}

function addPerson(ctx, name, role = 'family') {
  const saved = ctx.service.saveProfile({ name, role, pin: PIN2 });
  assert.equal(saved.ok, true, saved.reason);
  return ctx.service.store.profiles.get(saved.profile.id);
}

function enrolFace(ctx, profile, who) {
  assert.equal(ctx.service.setConsent({ profileId: profile.id, modality: 'face', granted: true, textVersion: CONSENT_TEXT_VERSION }).ok, true);
  const r = ctx.service.enrollFace({ profileId: profile.id, templates: who(0.05, 5) });
  assert.equal(r.ok, true, r.reason);
}

function enrolVoice(ctx, profile, who) {
  assert.equal(ctx.service.setConsent({ profileId: profile.id, modality: 'voice', granted: true, textVersion: CONSENT_TEXT_VERSION }).ok, true);
  const r = ctx.service.enrollVoice({ profileId: profile.id, templates: who(0.05, 4), model: VOICE_MODEL });
  assert.equal(r.ok, true, r.reason);
}

/** One look of the camera, a little after the last one (looks are limited to one every 2 s). */
function look(ctx, ...faces) {
  ctx.clock.t += 2001;
  return ctx.service.observeFaces({ faces: faces.map((who) => who(0.05, 3)) });
}

/** One finished stretch of speech, as the engine sends it. */
function stretch(ctx, seq, who, extra = {}) {
  return ctx.service.observeVoice({ seq, probes: who ? who(0.05, 1) : [], model: VOICE_MODEL, overJarvis: false, printed: Boolean(who), reason: who ? '' : 'too_short', mixed: false, ...extra });
}

/** A household: the Owner (proven at switch-on) and a family member, both with face and voice. */
async function household() {
  const ctx = await ready();
  ctx.ownerFace = person(1); ctx.ownerVoice = person(1, 192);
  ctx.kidFace = person(2); ctx.kidVoice = person(2, 192);
  ctx.strangerFace = person(9); ctx.strangerVoice = person(9, 192);
  ctx.kid = addPerson(ctx, 'Kid');
  enrolFace(ctx, ctx.owner, ctx.ownerFace);
  enrolFace(ctx, ctx.kid, ctx.kidFace);
  enrolVoice(ctx, ctx.owner, ctx.ownerVoice);
  enrolVoice(ctx, ctx.kid, ctx.kidVoice);
  return ctx;
}

const ask = (ctx, fields) => ctx.service.answerToolAsync({ action: 'everyday', actions: ['everyday'], channel: 'voice', origin: 'spoken', tool: 'x', stretches: null, who: '', ...fields });

// ── match ────────────────────────────────────────────────────────────────────

test('match.sameModel: the same name and the same version, nothing less', () => {
  assert.equal(match.sameModel({ name: 'm', version: '1' }, { name: 'm', version: '1' }), true);
  assert.equal(match.sameModel({ name: 'm', version: '1' }, { name: 'm', version: '2' }), false);
  assert.equal(match.sameModel({ name: 'm', version: '1' }, { name: 'm' }), false, 'no version is another model');
  assert.equal(match.sameModel({ name: 'm', version: '' }, { name: 'm', version: '' }), true);
  assert.equal(match.sameModel({ name: '', version: '' }, { name: '', version: '' }), false, 'no name is no model');
  assert.equal(match.sameModel(null, { name: 'm' }), false);
});

// ── fusion on its own ────────────────────────────────────────────────────────

test('CORE-17: evidence age and the proof follow a clock that never goes back', () => {
  const clock = { t: 1_000_000 };
  const f = createFusion({ now: () => clock.t });
  f.observeFace([{ verdict: 'recognized', profileId: 'A' }]);
  f.prove('A', 'pin');
  clock.t += f.times.faceFreshMs + 10;
  assert.equal(f.faces().length, 0, 'the look is old');
  // The wall clock is put back an hour: the old look does not become young, the proof does not grow.
  clock.t -= 3_600_000;
  assert.equal(f.faces().length, 0, 'still old');
  const until = f.snapshot('typed').proofUntil;
  assert.ok(until > 0);
  clock.t += 3_600_000 + f.times.proofMs;
  assert.equal(f.snapshot('typed').authenticated, false, 'the proof ran out on time');
});

test('D4: a proof that runs out by time leaves a session: recognised, never proven, for at most 4 hours', () => {
  const clock = { t: 0 };
  const f = createFusion({ now: () => clock.t });
  f.prove('A', 'pin');
  clock.t += f.times.proofMs;
  let typed = f.snapshot('typed');
  assert.deepEqual([typed.state, typed.profileId, typed.authenticated, typed.basis], ['recognized', 'A', false, 'session']);
  assert.equal(f.lastProofEnd(), 'time');
  assert.ok(f.deadlines().includes(f.times.proofMs + f.times.sessionMs), 'the session end is a deadline');
  clock.t = f.times.proofMs + f.times.sessionMs - 1;
  assert.equal(f.snapshot('typed').basis, 'session');
  clock.t += 1;
  assert.equal(f.snapshot('typed').state, 'unknown', 'the session is over');

  // Everything that ends a proof ends the session too.
  for (const end of [(x) => x.reset('lock-screen'), (x) => x.unprove('ended_by_user'), (x) => x.forget('A'), (x) => x.observeFace([{ verdict: 'recognized', profileId: 'B' }])]) {
    const g = createFusion({ now: () => clock.t });
    g.prove('A', 'pin');
    clock.t += g.times.proofMs;
    assert.equal(g.snapshot('typed').basis, 'session');
    end(g);
    assert.equal(g.snapshot('typed').basis === 'session', false, String(end));
  }
});

test('D3: a look ends proof and session when the proven person is not among the faces; nobody seen ends nothing', () => {
  const clock = { t: 0 };
  const seen = new Set(['A']);
  const make = () => createFusion({ now: () => clock.t, hasFace: (id) => seen.has(id) });
  const cases = [
    ['nobody seen', [], true],
    ['A seen', [{ verdict: 'recognized', profileId: 'A' }], true],
    ['A and a stranger', [{ verdict: 'recognized', profileId: 'A' }, { verdict: 'unknown' }], true],
    ['a stranger alone', [{ verdict: 'unknown' }], false],
    ['a guess of A', [{ verdict: 'candidate', profileId: 'A' }], false],
    ['two strangers', [{ verdict: 'unknown' }, { verdict: 'unknown' }], false],
    ['B alone', [{ verdict: 'recognized', profileId: 'B' }], false],
  ];
  for (const [name, faces, keeps] of cases) {
    const f = make();
    f.prove('A', 'pin');
    f.observeFace(faces);
    assert.equal(f.snapshot('typed').authenticated, keeps, name);
  }
  // Somebody who cannot be seen (no face samples): only one single recognised other person ends it.
  seen.clear();
  for (const [name, faces, keeps] of [['a stranger alone', [{ verdict: 'unknown' }], true], ['B alone', [{ verdict: 'recognized', profileId: 'B' }], false], ['B and a stranger', [{ verdict: 'recognized', profileId: 'B' }, { verdict: 'unknown' }], true]]) {
    const f = make();
    f.prove('A', 'pin');
    f.observeFace(faces);
    assert.equal(f.snapshot('typed').authenticated, keeps, `cannot be seen: ${name}`);
  }
});

test('D1/D3: a voice never ends a proof; the last stretch says who speaks and keeps nobody from before', () => {
  const clock = { t: 0 };
  const f = createFusion({ now: () => clock.t });
  f.prove('A', 'pin');
  f.observeVoice({ seq: 0, verdict: 'recognized', profileId: 'A' });
  assert.equal(f.snapshot('voice').state, 'authenticated');
  f.observeVoice({ seq: 1, verdict: 'unknown' });
  assert.equal(f.snapshot('typed').authenticated, true, 'the typed use of the proof stays');
  assert.equal(f.snapshot('voice').state, 'unknown');
  // CORE-01: a stretch too short to print names nobody; it does not keep the earlier speaker.
  f.observeVoice({ seq: 2, verdict: 'recognized', profileId: 'A' });
  f.observeVoice({ seq: 3, printed: false, verdict: 'recognized', profileId: 'A' });
  assert.equal(f.snapshot('voice').state, 'unknown');
  // voice-04 / CORE-02: over Jarvis's voice, anything but a clear enrolled person names nobody.
  f.observeVoice({ seq: 4, verdict: 'recognized', profileId: 'A' });
  f.observeVoice({ seq: 5, verdict: 'candidate', profileId: 'B', overJarvis: true });
  assert.equal(f.snapshot('voice').state, 'unknown');
  assert.equal(f.snapshot('voice').profileId, null);
  // A mixed stretch is nobody's.
  f.observeVoice({ seq: 6, verdict: 'recognized', profileId: 'A', mixed: true });
  assert.equal(f.snapshot('voice').state, 'ambiguous');
});

test('D1: a turn is a person\'s only when every stretch in it is that person; missing ones are named', () => {
  const clock = { t: 0 };
  const f = createFusion({ now: () => clock.t });
  f.observeVoice({ seq: 10, verdict: 'recognized', profileId: 'A' });
  f.observeVoice({ seq: 11, verdict: 'recognized', profileId: 'A' });
  assert.equal(f.judgeTurn(10, 11).profileId, 'A');
  assert.deepEqual(f.judgeTurn(10, 12).missing, [12]);
  assert.equal(f.judgeTurn(10, 12).profileId, null);
  f.observeVoice({ seq: 12, verdict: 'recognized', profileId: 'B' });
  assert.equal(f.judgeTurn(10, 12).profileId, null, 'two people');
  assert.equal(f.judgeTurn(null, null).profileId, null, 'no stretches');
  assert.equal(f.judgeTurn(0, 1000).reason, 'too_long');
  // A number already held comes again: the engine started over; the earlier run's verdicts are never used.
  f.observeVoice({ seq: 10, verdict: 'unknown' });
  assert.equal(f.judgeTurn(10, 11).profileId, null);
  assert.deepEqual(f.judgeTurn(10, 11).missing, [11]);
  assert.equal(f.run(), 1);
});

test('within one engine run a lower number is not a restart: events out of order keep what was heard', () => {
  // speaker.py reports a stretch unprinted at once when its print queue is full (MAX_QUEUED_GROUPS),
  // ahead of the earlier stretches still waiting for their prints.
  const clock = { t: 0 };
  const f = createFusion({ now: () => clock.t });
  f.observeVoice({ seq: 4, verdict: 'recognized', profileId: 'A' });
  f.observeVoice({ seq: 9, verdict: 'unknown', printed: false });
  f.observeVoice({ seq: 5, verdict: 'recognized', profileId: 'A' });
  f.observeVoice({ seq: 6, verdict: 'recognized', profileId: 'A' });
  assert.equal(f.run(), 0, 'no restart');
  assert.equal(f.judgeTurn(5, 6).profileId, 'A');
  assert.equal(f.judgeTurn(4, 4).profileId, 'A');
  assert.equal(f.judgeTurn(9, 9).profileId, null);
});

test('a stretch older than the keep time is never evidence, even with no speech since', () => {
  const clock = { t: 0 };
  const f = createFusion({ now: () => clock.t });
  f.observeVoice({ seq: 1, verdict: 'recognized', profileId: 'A' });
  assert.equal(f.judgeTurn(1, 1).profileId, 'A');
  clock.t += STRETCH_KEEP_MS + 1;
  assert.deepEqual(f.judgeTurn(1, 1).missing, [1], 'gone, as one never heard');
  assert.equal(f.stretchCount(), 0);
  // A new run's stretch 1 after the old one expired is simply the new one, not a restart to undo.
  f.observeVoice({ seq: 1, verdict: 'recognized', profileId: 'B' });
  assert.equal(f.judgeTurn(1, 1).profileId, 'B');
});

test('the stretches kept are bounded in count and age', () => {
  const clock = { t: 0 };
  const f = createFusion({ now: () => clock.t });
  for (let seq = 0; seq < STRETCH_MAX * 4; seq += 1) f.observeVoice({ seq, verdict: 'recognized', profileId: 'A' });
  assert.ok(f.stretchCount() <= STRETCH_MAX);
  clock.t += 10 * 60_000;
  f.observeVoice({ seq: STRETCH_MAX * 4, verdict: 'recognized', profileId: 'A' });
  assert.equal(f.stretchCount(), 1, 'old ones are gone');
});

test('PAGE-04: a change that shows only at the screen is told too', () => {
  const clock = { t: 0 };
  const told = [];
  const f = createFusion({ now: () => clock.t, printsInUse: true, onChange: (voice, typed) => told.push([voice.state, typed.state]) });
  f.observeFace([{ verdict: 'recognized', profileId: 'A' }]);
  assert.deepEqual(told.at(-1), ['unknown', 'recognized']);
});

// ── the service ──────────────────────────────────────────────────────────────

test('CORE-15: before People was ever switched on nothing is made on the disk, and it can still be switched on', async () => {
  const ctx = setup();
  const status = ctx.service.status();
  assert.equal(status.enabled, false);
  assert.equal(status.available, true, 'the page still offers to switch it on');
  assert.equal(status.fault, '');
  assert.equal(ctx.service.isEnabled(), false);
  assert.equal(ctx.service.wantsSpeakerPrints(), false);
  assert.deepEqual(ctx.service.gateState(), { enabled: false, mode: 'log' });
  assert.deepEqual(ctx.service.answerTool({ action: 'delete_files', channel: 'voice' }), { effect: 'allow', mode: 'log', reason: 'identity_off', who: '' });
  assert.deepEqual(fs.readdirSync(ctx.dir), [], 'no folder, no database');
  const on = await settled(ctx.service.setEnabled({ enabled: true, ownerName: 'Owner', pin: PIN }));
  assert.equal(on.ok, true, on.reason);
  assert.ok(fs.existsSync(path.join(ctx.dir, 'acct1', 'identity.db')));
});

test('CORE-07: a store that cannot be opened while People was on is a fault, not "People off"', async () => {
  const ctx = await ready();
  const marker = path.join(ctx.dir, 'acct1', 'identity_state.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(marker, 'utf8')), { on: true, mode: 'log' });
  assert.equal(ctx.service.setPolicyMode({ mode: 'enforce' }).ok, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(marker, 'utf8')), { on: true, mode: 'enforce' });

  // The driver does not load any more (a broken install, a newer file).
  ctx.service.close();
  ctx.state.driver = null;
  const status = ctx.service.status();
  assert.equal(status.fault, 'cannot_open');
  assert.equal(status.policyMode, 'enforce');
  assert.deepEqual(ctx.service.gateState(), { enabled: true, mode: 'enforce' });
  ctx.audit.length = 0;
  assert.deepEqual(ctx.service.answerTool({ action: 'everyday', channel: 'voice' }), { effect: 'deny', mode: 'enforce', reason: 'store_fault', who: '' });
  assert.deepEqual(ctx.service.answerTool({ action: 'talk', channel: 'voice' }), { effect: 'allow', mode: 'enforce', reason: 'store_fault', who: '' });
  assert.equal(ctx.service.decide('payments', { channel: 'typed' }).effect, 'deny');
  for (let i = 0; i < 20; i += 1) ctx.service.answerTool({ action: 'payments', channel: 'typed' });
  assert.equal(ctx.audit.filter((e) => e.reason === 'store_fault').length, 1, 'written down at most once a minute');
  ctx.clock.t += 60_000;
  ctx.service.answerTool({ action: 'payments', channel: 'typed' });
  assert.equal(ctx.audit.filter((e) => e.reason === 'store_fault').length, 2);

  // In the log stage nothing is blocked: the answer says "log".
  fs.writeFileSync(marker, JSON.stringify({ on: true, mode: 'log' }));
  assert.equal(ctx.service.answerTool({ action: 'payments', channel: 'typed' }).mode, 'log');
  // Switched off before it broke: no fault, People is off.
  fs.writeFileSync(marker, JSON.stringify({ on: false, mode: 'log' }));
  assert.equal(ctx.service.status().fault, '');
  assert.equal(ctx.service.answerTool({ action: 'payments', channel: 'typed' }).effect, 'allow');
  // Back again: the store opens, no fault.
  ctx.state.driver = ShimDatabase;
  assert.equal(ctx.service.status().fault, '');
  assert.equal(ctx.service.isEnabled(), true);
});

test('CORE-13 / PAGE-12: looks are limited, a guess names nobody anywhere, and misses pause the looks', async () => {
  const ctx = await household();
  const { service } = ctx;
  service.endProof();
  assert.equal(look(ctx, ctx.kidFace).ok, true);
  const fast = service.observeFaces({ faces: [ctx.ownerFace(0.05, 3)] });
  assert.deepEqual(fast, { ok: false, reason: 'too_often' });
  assert.equal(service.status().state.profileId, ctx.kid.id, 'nothing changed');

  // A face near the Owner but below the accept line: a candidate, named nowhere.
  const near = ctx.ownerFace(0.05, 1)[0].map((v, i) => v + ctx.strangerFace(0, 1)[0][i] * 2.3);
  ctx.clock.t += 2001;
  const answer = service.observeFaces({ faces: [[near, near]] });
  const all = [answer.state, service.status().state, ctx.events.at(-1).status.state];
  for (const s of all) {
    assert.equal(s.state, 'candidate');
    assert.equal(s.profileId, null);
    assert.equal(s.name, '');
    assert.equal(s.role, 'guest');
    assert.equal(JSON.stringify(s).includes(ctx.owner.id), false);
  }
  assert.equal(service.decide('everyday', { channel: 'typed', quiet: true }).profileId, null);
  assert.equal(JSON.stringify(ctx.audit.filter((e) => e.kind === 'identity_state').at(-1) || {}).includes(ctx.owner.id), false);

  // Six looks in a row with faces and nobody recognised (the guess above was the first): looks pause.
  assert.equal(look(ctx, ctx.kidFace).ok, true, 'a recognised face starts the count again');
  for (let i = 0; i < 6; i += 1) assert.equal(look(ctx, ctx.strangerFace).ok, true, `miss ${i}`);
  assert.equal(look(ctx, ctx.ownerFace).reason, 'too_often', 'paused');
  ctx.clock.t += 60_000;
  assert.equal(look(ctx, ctx.ownerFace).ok, true, 'after the pause');
});

test('CORE-13: made-up face prints beside a real face are counted too, and pause the looks', async () => {
  const ctx = await household();
  const { service } = ctx;
  service.endProof();
  const lookWith = (i) => {
    ctx.clock.t += 2001;
    const faces = [ctx.kidFace(0.05, 2)];
    for (let k = 0; k < 7; k += 1) faces.push(person(1000 + i * 10 + k)(0.01, 2));
    return service.observeFaces({ faces });
  };
  for (let i = 0; i < 6; i += 1) assert.equal(lookWith(i).ok, true, `look ${i}`);
  assert.equal(lookWith(6).reason, 'too_often', '42 made-up prints in a minute: paused');
  assert.equal(ctx.audit.filter((e) => e.what === 'looks_paused').length, 1);

  // A guest beside the Owner, as the camera watch sees them for minutes: never paused.
  const other = await household();
  for (let i = 0; i < 25; i += 1) {
    other.clock.t += 10_000;
    assert.equal(other.service.observeFaces({ faces: [other.ownerFace(0.05, 2), other.strangerFace(0.05, 2)] }).ok, true, `watch look ${i}`);
  }
  assert.equal(other.audit.filter((e) => e.what === 'looks_paused').length, 0);
  assert.equal(other.service.status().state.authenticated, true, 'the Owner among the faces keeps the proof');
});

test('CORE-13: identity_state is written at most every few seconds and the last state is never lost', async () => {
  const ctx = await household();
  const { service, audit, timers } = ctx;
  service.endProof();
  ctx.clock.t += 10_000;
  const states = () => audit.filter((e) => e.kind === 'identity_state' && e.state);
  const before = states().length;
  for (let i = 0; i < 10; i += 1) {
    stretch(ctx, i, i % 2 ? ctx.kidVoice : ctx.ownerVoice);
  }
  stretch(ctx, 10, ctx.ownerVoice);
  assert.ok(states().length - before <= 1, 'one entry for the burst');
  ctx.clock.t += 3000;
  timers.run();
  const last = states().at(-1);
  assert.equal(last.profile, ctx.owner.id, 'the last state (the Owner speaking) is written');
});

test('D1 (voice-08, CORE-01): a spoken request is judged by its own stretches, waiting a moment for one not heard yet', async () => {
  const ctx = await household();
  const { service, timers } = ctx;
  // The Owner was proven at switch-on.
  stretch(ctx, 0, ctx.ownerVoice);
  stretch(ctx, 1, ctx.ownerVoice);
  let answer = await ask(ctx, { action: 'credentials', actions: ['credentials'], stretches: [0, 1] });
  assert.deepEqual(answer, { effect: 'allow', mode: 'log', reason: answer.reason, who: ctx.owner.id });

  // The kid speaks after the Owner: the Owner's request is still the Owner's, the kid's the kid's.
  stretch(ctx, 2, ctx.kidVoice);
  answer = await ask(ctx, { action: 'credentials', actions: ['credentials'], stretches: [0, 1] });
  assert.equal(answer.effect, 'allow');
  answer = await ask(ctx, { action: 'credentials', actions: ['credentials'], stretches: [2, 2] });
  assert.notEqual(answer.effect, 'allow');
  assert.equal(answer.who, ctx.kid.id);

  // A turn that mixes the Owner and somebody too short to print: nobody's.
  stretch(ctx, 3, ctx.ownerVoice);
  stretch(ctx, 4, null);
  answer = await ask(ctx, { stretches: [3, 4] });
  assert.deepEqual([answer.effect, answer.reason, answer.who], ['deny', 'speaker_unclear', '']);
  // No stretches at all: nobody's.
  answer = await ask(ctx, { stretches: null });
  assert.deepEqual([answer.effect, answer.reason, answer.who], ['deny', 'speaker_unclear', '']);

  // The last stretch is not heard yet: the answer waits for it, and uses it.
  stretch(ctx, 5, ctx.ownerVoice);
  const pending = ask(ctx, { action: 'credentials', actions: ['credentials'], stretches: [5, 6] });
  let done = null;
  pending.then((a) => { done = a; });
  await Promise.resolve();
  assert.equal(done, null, 'it waits');
  stretch(ctx, 6, ctx.ownerVoice);
  done = await pending;
  assert.equal(done.effect, 'allow');
  assert.equal(done.who, ctx.owner.id);

  // It never comes: after the wait it is nobody's.
  const lost = ask(ctx, { stretches: [7, 7] });
  const waiting = [...timers.timers].find((tm) => tm.ms === 1500);
  assert.ok(waiting && waiting.unrefd, 'the wait is one unref\'d timer');
  ctx.clock.t += 1500;
  timers.run();
  const after = await lost;
  assert.deepEqual([after.effect, after.reason], ['deny', 'speaker_unclear']);
});

test('D1 (voice-04, CORE-02): an unknown voice over Jarvis\'s names nobody, and the stretch after an engine restart is not the old one', async () => {
  const ctx = await household();
  stretch(ctx, 0, ctx.ownerVoice);
  const over = stretch(ctx, 1, ctx.strangerVoice, { overJarvis: true });
  assert.equal(over.ignored, undefined);
  assert.equal(over.state.state, 'unknown', 'the earlier speaker is not kept');
  assert.equal(ctx.service.status().heard.state, 'unknown');
  let answer = await ask(ctx, { stretches: [0, 1] });
  assert.equal(answer.who, '');

  // The engine starts again: stretch numbers start over; the old 0 and 1 are never used.
  ctx.service.voiceEngineStarted();
  answer = ctx.service.answerTool({ action: 'everyday', channel: 'voice', origin: 'spoken', stretches: [0, 0] });
  assert.equal(answer.who, '');
  stretch(ctx, 0, ctx.kidVoice);
  answer = await ask(ctx, { stretches: [0, 0] });
  assert.equal(answer.who, ctx.kid.id);
});

test('D1: a stretch heard long ago is never the evidence for a request, even when no speech came since', async () => {
  // E.g. the engine started again after a long silence and its first request comes before its
  // first speaker event: the old stretch 1 must not stand in for the new one.
  const ctx = await household();
  stretch(ctx, 1, ctx.ownerVoice);
  stretch(ctx, 2, ctx.ownerVoice);
  ctx.clock.t += 20 * 60_000;
  const pending = ask(ctx, { action: 'everyday', actions: ['everyday'], stretches: [1, 1] });
  ctx.clock.t += 1500;
  ctx.timers.run();
  const answer = await pending;
  assert.equal(answer.who, '', 'not the Owner of 20 minutes ago');
  assert.equal(answer.reason, 'speaker_unclear');
});

test('D1: speaker events out of order within one engine run keep the request the speaker\'s', async () => {
  const ctx = await household();
  stretch(ctx, 4, ctx.ownerVoice);
  const pending = ask(ctx, { action: 'everyday', actions: ['everyday'], stretches: [5, 6] });
  // Stretch 9 found the print queue full and was reported at once, before 5 and 6.
  stretch(ctx, 9, null, { reason: 'error' });
  stretch(ctx, 5, ctx.ownerVoice);
  stretch(ctx, 6, ctx.ownerVoice);
  const answer = await pending;
  assert.deepEqual([answer.effect, answer.who], ['allow', ctx.owner.id]);
  assert.equal(ctx.service.fusion.judgeTurn(4, 4).profileId, ctx.owner.id, 'stretch 4 of the same run is kept');
});

test('D1: the strictest answer over every kind a call touches wins', async () => {
  const ctx = await household();
  ctx.service.endProof();
  stretch(ctx, 0, ctx.ownerVoice);
  const answer = await ask(ctx, { action: 'credentials', actions: ['everyday', 'credentials'], stretches: [0, 0] });
  assert.equal(answer.effect, 'prove');
  assert.equal(answer.who, ctx.owner.id);
  const one = await ask(ctx, { action: 'everyday', actions: ['everyday'], stretches: [0, 0] });
  assert.equal(one.effect, 'allow');
  const unknown = await ask(ctx, { action: 'everyday', actions: ['everyday', 'format_the_disk'], stretches: [0, 0] });
  assert.equal(unknown.effect, 'deny', 'a kind main does not know is denied');
});

test('D1: a face at the screen that is clearly someone else makes a spoken request ambiguous', async () => {
  const ctx = await household();
  stretch(ctx, 0, ctx.ownerVoice);
  look(ctx, ctx.kidFace);
  const answer = await ask(ctx, { stretches: [0, 0] });
  assert.deepEqual([answer.effect, answer.reason, answer.who], ['deny', 'ambiguous_identity', '']);
  // PAGE-03: the page is told on the spoken side.
  assert.equal(ctx.service.status().heard.conflict, true);
});

test('voice-09 / CORE-19: consent alone does not switch speaker prints on, and no voice ends the proof', async () => {
  const ctx = await ready();
  const { service } = ctx;
  assert.equal(service.setConsent({ profileId: ctx.owner.id, modality: 'voice', granted: true, textVersion: CONSENT_TEXT_VERSION }).ok, true);
  assert.equal(service.wantsSpeakerPrints(), false, 'nobody has a voice sample yet');
  assert.equal(service.status().voiceReady, false);
  // D2: no prints, so speech is the active person's: the proof.
  let answer = await ask(ctx, { action: 'credentials', actions: ['credentials'] });
  assert.deepEqual([answer.effect, answer.who], ['allow', ctx.owner.id]);
  // Whatever stretch comes in, the typed proof stays.
  service.observeVoice({ seq: 0, probes: person(9, 192)(0.05, 1), model: VOICE_MODEL, printed: true });
  assert.equal(service.status().state.authenticated, true);

  enrolVoice(ctx, ctx.owner, person(1, 192));
  assert.equal(service.wantsSpeakerPrints(), true);
  assert.equal(service.status().voiceReady, true);
});

test('D2/D4: without speaker prints a spoken request is the proven person\'s, then the session\'s, never proven after', async () => {
  const ctx = await ready();
  const { service } = ctx;
  let answer = await ask(ctx, { action: 'credentials', actions: ['credentials'] });
  assert.equal(answer.effect, 'allow');
  ctx.clock.t += service.fusion.times.proofMs;
  answer = await ask(ctx, { action: 'credentials', actions: ['credentials'] });
  assert.deepEqual([answer.effect, answer.who], ['prove', ctx.owner.id], 'recognised from the session, a proof needed again');
  assert.equal(service.status().state.basis, 'session');
  assert.equal(service.status().state.authenticated, false);
  service.endProof();
  answer = await ask(ctx, { action: 'everyday', actions: ['everyday'] });
  assert.equal(answer.who, '', '"end proof" ends the session too');
});

test('D5: a scheduled request is the person who made it: recognised, never proven; else a guest', async () => {
  const ctx = await household();
  const scheduled = (who, action) => ctx.service.answerTool({ action, actions: [action], channel: 'voice', origin: 'scheduled', stretches: null, who });
  assert.deepEqual([scheduled(ctx.kid.id, 'everyday').effect, scheduled(ctx.kid.id, 'everyday').who], ['allow', ctx.kid.id]);
  assert.equal(scheduled(ctx.owner.id, 'credentials').effect, 'prove', 'the Owner is proven now, but a schedule never is');
  assert.deepEqual([scheduled('deadbeefdeadbeef', 'everyday').effect, scheduled('deadbeefdeadbeef', 'everyday').who], ['deny', '']);
  ctx.service.saveProfile({ id: ctx.kid.id, name: 'Kid', role: 'family', enabled: false });
  assert.equal(scheduled(ctx.kid.id, 'everyday').who, '', 'a disabled person is nobody');
});

test('D7: while there is one memory, own_memory is the Owner\'s alone', async () => {
  const ctx = await household();
  const { service } = ctx;
  stretch(ctx, 0, ctx.kidVoice);
  stretch(ctx, 1, ctx.ownerVoice);
  assert.equal(service.personMemory(), false);
  assert.equal((await ask(ctx, { action: 'own_memory', actions: ['own_memory'], stretches: [0, 0] })).effect, 'deny');
  assert.equal((await ask(ctx, { action: 'own_memory', actions: ['own_memory'], stretches: [1, 1] })).effect, 'allow');
  assert.equal(service.setPersonMemory({ on: true }).ok, true);
  assert.equal((await ask(ctx, { action: 'own_memory', actions: ['own_memory'], stretches: [0, 0] })).effect, 'allow');
});

test('D3 (CORE-03): a stranger at the screen ends the proof; a look showing nobody ends nothing; camera off drops the faces', async () => {
  const ctx = await household();
  const { service } = ctx;
  look(ctx);
  assert.equal(service.status().state.authenticated, true, 'nobody seen ends nothing');
  look(ctx, ctx.ownerFace, ctx.strangerFace);
  assert.equal(service.status().state.authenticated, true, 'the Owner is among the faces');
  look(ctx, ctx.strangerFace);
  assert.equal(service.status().state.authenticated, false, 'a stranger alone ends it');

  look(ctx, ctx.kidFace);
  assert.equal(service.status().state.profileId, ctx.kid.id);
  service.cameraOff();
  assert.equal(service.status().state.state, 'unknown', 'the camera is off: no face evidence at once');
  assert.equal(service.status().state.camera, false);
});

test('PAGE-04: the page is told when the state changes by time alone; one unref\'d timer, cleared on close', async () => {
  const ctx = await ready();
  const { service, timers, events, clock } = ctx;
  const armed = [...timers.timers].filter((tm) => !tm.ms || tm.ms > 3000);
  assert.ok(armed.length >= 1 && armed.every((tm) => tm.unrefd), 'a timer on the proof\'s end');
  const count = events.length;
  clock.t += service.fusion.times.proofMs;
  timers.run();
  assert.ok(events.length > count, 'an event when the proof ran out');
  assert.equal(events.at(-1).status.state.basis, 'session');
  service.close();
  assert.equal([...timers.timers].filter((tm) => tm.ms !== 3000).length, 0, 'nothing left to fire after close');
});

test('PAGE-03: status carries the spoken side, readiness, the watch, fault and keysLost', async () => {
  const ctx = await household();
  stretch(ctx, 0, ctx.kidVoice);
  const status = ctx.service.status();
  assert.deepEqual(status.heard, { state: 'recognized', name: 'Kid', conflict: false, basis: 'voice' });
  assert.equal(status.faceReady, true);
  assert.equal(status.voiceReady, true);
  assert.deepEqual(status.watch, { camera: false, everySec: 10 });
  assert.equal(status.fault, '');
  assert.equal(status.keysLost, false);
  assert.equal(status.state.profileId, ctx.owner.id, 'the typed side is the proven Owner');
});

test('watch (CORE-20): on needs a manager, off needs nothing; a look counts 2.5 periods within bounds', async () => {
  const ctx = await household();
  const { service } = ctx;
  assert.equal(service.fusion.times.faceFreshMs, 25_000);
  assert.equal(service.setWatch({ camera: true, everySec: 20 }).ok, true);
  assert.deepEqual(service.status().watch, { camera: true, everySec: 20 });
  assert.equal(service.fusion.times.faceFreshMs, 50_000);
  assert.equal(service.setWatch({ everySec: 7 }).reason, 'bad_input');
  service.endProof();
  assert.equal(service.setWatch({ camera: false }).ok, true, 'off needs nothing');
  const again = service.setWatch({ camera: true });
  assert.equal(again.ok, false);
  assert.equal(again.reason, 'prove_first');
  assert.equal(service.status().watch.camera, false);
  // Kept per account, in the store.
  ctx.state.account = 'acct2';
  ctx.service.accountChanged();
  assert.deepEqual(service.status().watch, { camera: false, everySec: 10 });
});

test('PAGE-04: a shorter watch period moves the timer, so the page hears of the stale face on time', async () => {
  const ctx = await household();
  const { service, timers, events } = ctx;
  assert.equal(service.setWatch({ camera: true, everySec: 20 }).ok, true);
  look(ctx, ctx.kidFace);
  const lookAt = ctx.clock.t;
  assert.equal(service.setWatch({ everySec: 10 }).ok, true);
  const next = [...timers.timers].map((tm) => tm.at - lookAt).filter((d) => d > 3000).sort((a, b) => a - b)[0];
  assert.equal(next, service.fusion.times.faceFreshMs + 1, 'due when the look stops counting (25 s), not at 50 s');
  const before = events.length;
  ctx.clock.t = lookAt + service.fusion.times.faceFreshMs + 1;
  timers.run();
  assert.ok(events.length > before, 'the page is told');
  assert.equal(events.at(-1).status.state.camera, false);
});

test('keysLost: two status() calls during one passing key-file failure do not make it definite', async () => {
  const files = new Map();
  const flaky = { fail: false };
  const keyStore = {
    readObject: (file) => (flaky.fail ? null : (files.has(file) ? JSON.parse(files.get(file)) : null)),
    writeObject: (file, data) => { files.set(file, JSON.stringify(data)); },
    exists: (file) => files.has(file),
  };
  const ctx = await ready({ keyStore });
  ctx.service.close(); // a new start: the key file is not read yet
  flaky.fail = true;
  assert.equal(ctx.service.status().keysLost, false);
  assert.equal(ctx.service.status().keysLost, false);
  ctx.service.endProof();
  assert.equal(ctx.service.resetAll({ confirm: true }).reason, 'not_allowed');
  flaky.fail = false;
  assert.equal(ctx.service.status().enabled, true);
  assert.equal(ctx.service.store.profiles.list().length, 1);
});

test('another account\'s evidence is not kept when the store is opened for a different account', async () => {
  const ctx = await household();
  stretch(ctx, 0, ctx.ownerVoice);
  ctx.state.account = 'acct2';
  ctx.service.status();
  assert.equal(ctx.service.fusion.snapshot('typed').authenticated, false);
  assert.equal(ctx.service.fusion.snapshot('voice').state, 'unknown');
});

test('nameVoices still names a meeting\'s speakers by the model\'s name alone', async () => {
  const ctx = await household();
  const named = ctx.service.nameVoices({ prints: ctx.kidVoice(0.05, 1), model: { name: VOICE_MODEL.name } });
  assert.equal(named.voices[0].profileId, ctx.kid.id);
  const other = ctx.service.nameVoices({ prints: ctx.kidVoice(0.05, 1), model: { name: 'other' } });
  assert.equal(other.voices[0].profileId, null);
});

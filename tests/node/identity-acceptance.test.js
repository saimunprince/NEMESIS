'use strict';
// People: the rows of the acceptance table (docs/MULTI_USER_IDENTITY_PLAN.md, section 9) that a
// machine can check. One group per row, named after the row, and then the plan's rules those rows
// lean on: consent (5.1), a model change (5.2), the end of a proof (3.1, 5.8), People switched off
// (3.2), no protected secret store (5.2).
//
// This file measures nothing. Its "people" are made-up directions in space, so it checks the
// decision rule (who is named, who stays unknown, when nobody is picked) and the rules around it.
// No false-accept or false-reject rate comes out of it, and none may be quoted from it.
//
// Rows that are NOT here, because they need real, consenting people or other computers:
//   - the rates themselves, per light, microphone, background noise and language
//   - a recorded voice played back, a printed photo, a video on a phone
//   - a meeting recording
//   - the hand checks on Windows, Ubuntu and macOS
//
// The service is the real one with stand-ins around it: the real SQL on node:sqlite
// (_memory-sqlite-shim.js), a key store in memory, a clock moved by hand, an audit log that is an
// array. No camera, no microphone, no network. What is "left on disk" is read from the database
// file itself through a second handle; it is not asked of the service.
//
// A test here that fails reports a gap between the product and the plan. It is not to be loosened.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { connect: connectUncut } = require('net');   // taken before anything is cut (withNetworkCut)
const { DatabaseSync } = require('node:sqlite');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { IdentityService, CONSENT_TEXT_VERSION } = require('../../electron/services/identity/service');
const { DEFAULT_TIMES } = require('../../electron/services/identity/fusion');
const match = require('../../electron/services/identity/match');
const policy = require('../../electron/services/identity/policy');
const roles = require('../../electron/services/identity/roles');

const PIN = '482915';
const PIN_B = '730264';
const MORE_PINS = ['918273', '564738', '203948', '675849', '391827'];
const WRONG_PIN = '000001';
const FACE_DIM = 128;
const VOICE_DIM = 192;
const MODEL = { name: 'made-up-speaker-model', version: String(VOICE_DIM) };
const ACCOUNT = 'acct1';

// ── made-up people ───────────────────────────────────────────────────────────

/** The same numbers on every run: a failure here must be repeatable. */
function numbers(seed) {
  let s = (seed * 2654435761) >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let x = Math.imul(s ^ (s >>> 15), s | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296 - 0.5;
  };
}

const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
const unit = (a) => { const n = Math.sqrt(dot(a, a)); return a.map((v) => v / n); };
/** ka times a, plus kb times b. */
const mix = (a, ka, b, kb) => a.map((v, i) => v * ka + b[i] * kb);
const copies = (vector, n) => Array.from({ length: n }, () => vector);

/** Readings of one direction: that direction plus a little noise, a different one each time. */
function around(base, seed) {
  const next = numbers(seed);
  return (n, noise = 0.2) => Array.from({ length: n }, () => unit(mix(base, 1, unit(Array.from({ length: base.length }, next)), noise)));
}

/** A made-up "person" is a direction in space. Two of them have nothing in common. */
function person(seed, dim) {
  const base = unit(Array.from({ length: dim }, numbers(seed)));
  return { base, readings: around(base, seed + 1000) };
}

/** A direction at exactly this cosine from `a`, leaning towards `b`. */
function at(cosine, a, b) {
  const side = unit(mix(b, 1, a, -dot(a, b)));
  return mix(a, cosine, side, Math.sqrt(1 - cosine * cosine));
}

// ── the service, as the app builds it ────────────────────────────────────────

/** The same database, not waiting for the disk after every write: no test here is about a power cut. */
class Driver extends ShimDatabase {
  constructor(file, options) {
    super(file, options);
    this.pragma('synchronous = off');
  }
}

function build(shared) {
  const made = { ...shared, audit: [], events: [] };
  made.service = new IdentityService({
    rootDir: shared.dir,
    ownerProvider: () => shared.state.account,
    loadDriver: () => Driver,
    keyStore: shared.keyStore,
    isProtected: () => shared.state.protected,
    audit: (kind, fields) => made.audit.push({ kind, ...fields }),
    send: (event) => made.events.push(event),
    now: () => shared.clock.t,
    log: { warn() {} },
  });
  shared.opened.push(made.service);
  return made;
}

function setup(t) {
  const files = new Map();
  const shared = {
    dir: fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-identity-accept-')),
    clock: { t: 1_800_000_000_000 },
    state: { protected: true, account: ACCOUNT },
    keyStore: {
      files,
      readObject: (file) => (files.has(file) ? JSON.parse(files.get(file)) : null),
      writeObject: (file, data) => { files.set(file, JSON.stringify(data)); },
    },
    opened: [],
  };
  t.after(() => {
    for (const service of shared.opened) { try { service.close(); } catch { /* already closed */ } }
    fs.rmSync(shared.dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return build(shared);
}

/** The next start of the app: a new service on the same folder, key store and clock. */
const again = (ctx) => build(ctx);

/** People switched on; the Owner has just proved themself with the PIN. */
function ready(t) {
  const ctx = setup(t);
  const on = ctx.service.setEnabled({ enabled: true, ownerName: 'Owner One', pin: PIN });
  assert.equal(on.ok, true, on.reason);
  ctx.owner = ctx.service.listProfiles().profiles[0];
  return ctx;
}

function addPerson(ctx, name, role = 'family', pin = '', more = {}) {
  const saved = ctx.service.saveProfile({ name, role, pin, ...more });
  assert.equal(saved.ok, true, saved.reason);
  return saved.profile;
}

function consent(ctx, profile, modality) {
  const r = ctx.service.setConsent({ profileId: profile.id, modality, granted: true, textVersion: CONSENT_TEXT_VERSION });
  assert.equal(r.ok, true, r.reason);
}

function enrolFace(ctx, profile, templates) {
  consent(ctx, profile, 'face');
  const r = ctx.service.enrollFace({ profileId: profile.id, templates });
  assert.equal(r.ok, true, r.reason);
}

function enrolVoice(ctx, profile, templates, model = MODEL) {
  consent(ctx, profile, 'voice');
  const r = ctx.service.enrollVoice({ profileId: profile.id, templates, model });
  assert.equal(r.ok, true, r.reason);
}

function prove(ctx, profile, pin = PIN) {
  const r = ctx.service.authenticate({ profileId: profile.id, pin });
  assert.equal(r.ok, true, r.reason);
}

/** The Owner and `n - 1` more, each with a face and a voice of their own. */
function crowd(ctx, n) {
  const people = [];
  for (let i = 0; i < n; i += 1) {
    const who = {
      profile: i === 0 ? ctx.owner : addPerson(ctx, `Person ${i + 1}`),
      face: person(1 + i, FACE_DIM),
      voice: person(11 + i, VOICE_DIM),
    };
    enrolFace(ctx, who.profile, who.face.readings(5));
    enrolVoice(ctx, who.profile, who.voice.readings(4));
    people.push(who);
  }
  return people;
}

/** Two enrolled people, `a` the Owner (just proven) and `b` a family member, and a stranger. */
function household(t, { pinForB = '' } = {}) {
  const ctx = ready(t);
  [ctx.a, ctx.b] = crowd(ctx, 2);
  if (pinForB) assert.equal(ctx.service.setPin({ profileId: ctx.b.profile.id, pin: pinForB }).ok, true);
  ctx.stranger = { face: person(90, FACE_DIM), voice: person(91, VOICE_DIM) };
  return ctx;
}

/**
 * One look of the camera, as the page sends it: at most one look every 2 s (identityWatch.ts and
 * service.js LOOK_MIN_GAP_MS), so the clock moves on 2 s before each.
 */
const look = (ctx, faces) => { ctx.clock.t += 2_000; return ctx.service.observeFaces({ faces }); };
/** What the camera reads: one list of face prints per face in the picture. */
const sees = (ctx, ...people) => look(ctx, people.map((p) => p.face.readings(3)));
/** One stretch of speech, as the engine sends it: numbered from 1 within one engine run. */
const hears = (ctx, who) => { ctx.seq = (ctx.seq || 0) + 1; return ctx.service.observeVoice({ seq: ctx.seq, probes: who.voice.readings(1), model: MODEL }); };
/** The stretches behind a spoken request: the last one heard (D1). */
const lastTurn = (ctx) => [ctx.seq || 0, ctx.seq || 0];

/** One reading by face or by voice: who is named (or nobody) and the state it gives. */
const BY = {
  face: {
    dim: FACE_DIM,
    lines: match.DEFAULTS.face,
    channel: 'typed',
    enrol: enrolFace,
    tryEnrol: (ctx, profile, templates) => ctx.service.enrollFace({ profileId: profile.id, templates }),
    read(ctx, vector) {
      const state = look(ctx, [[vector, vector]]).state;
      return { named: state.present[0] || null, state: state.state };
    },
  },
  voice: {
    dim: VOICE_DIM,
    lines: match.DEFAULTS.voice,
    channel: 'voice',
    enrol: enrolVoice,
    tryEnrol: (ctx, profile, templates) => ctx.service.enrollVoice({ profileId: profile.id, templates, model: MODEL }),
    read(ctx, vector) {
      const heard = ctx.service.observeVoice({ probes: [vector], model: MODEL });
      return { named: heard.profileId, state: heard.state.state };
    },
  },
};

/** Every kind of action gets the answer a guest gets: nothing that needs a known person passes. */
function assertGuestOnly(ctx, channel, { reason, nobodyNamed = true } = {}) {
  assert.notEqual(roles.effectFor('guest', 'own_memory'), 'allow', 'a guest has nothing personal');
  assert.notEqual(roles.effectFor('guest', 'payments'), 'allow');
  for (const action of roles.ACTIONS) {
    const answer = ctx.service.decide(action, { channel, quiet: true });
    assert.equal(answer.effect, roles.effectFor('guest', action), `${action} on ${channel}`);
    assert.equal(answer.role, 'guest', `${action} on ${channel}`);
    if (nobodyNamed) assert.equal(answer.profileId, null, `${action} on ${channel}: nobody is named`);
    if (reason && answer.effect !== 'allow') assert.equal(answer.reason, reason, `${action} on ${channel}`);
  }
}

// ── what is really there ─────────────────────────────────────────────────────

const dbFile = (ctx, account = ACCOUNT) => path.join(ctx.dir, account, 'identity.db');

/** Every row of every table in the database file, read through a second handle. */
function lookInside(ctx, account = ACCOUNT) {
  const db = new DatabaseSync(dbFile(ctx, account), { readOnly: true });
  try {
    const out = {};
    for (const { name } of db.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%'").all()) {
      out[name] = db.prepare(`select * from "${name}"`).all().map((row) => ({ ...row }));
    }
    return out;
  } finally {
    db.close();
  }
}

/** The tables with a row that names this id, in any column. */
function tablesNaming(tables, id) {
  const names = (value) => (typeof value === 'string' && value.includes(id)) || (value instanceof Uint8Array && Buffer.from(value).includes(id));
  return Object.keys(tables).filter((table) => tables[table].some((row) => Object.values(row).some(names))).sort();
}

/** Changes the database file behind the service's back; the service is closed first. */
function rewrite(ctx, sql, account = ACCOUNT) {
  const db = new DatabaseSync(dbFile(ctx, account));
  try { db.exec(sql); } finally { db.close(); }
}

/** The profile ids that have a key in the key store. */
function keysOf(ctx) {
  const ids = [];
  for (const text of ctx.keyStore.files.values()) ids.push(...Object.keys(JSON.parse(text).keys || {}));
  return ids;
}

/** Who was heard in the last hour, where the service keeps such a list in memory (fusion.heard). */
const heardLately = (ctx) => (typeof ctx.service.fusion?.heard === 'function' ? ctx.service.fusion.heard(60 * 60_000) : []);

/**
 * Whether a voice in a recorded meeting is named as this person, where the service names such
 * voices (nameVoices). A second way a voice is matched, so "no match" has to hold there too.
 */
function namedInMeeting(ctx, who) {
  if (typeof ctx.service.nameVoices !== 'function') return false;
  const answer = ctx.service.nameVoices({ prints: who.voice.readings(1), model: MODEL });
  return Boolean(answer && Array.isArray(answer.voices) && answer.voices.some((voice) => voice && voice.profileId === who.profile.id));
}

function filesUnder(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full));
    else out.push({ file: full, bytes: fs.readFileSync(full) });
  }
  return out;
}

/** A vector as the bytes it would have on disk if it were stored plain (float32, little endian). */
function plainBytes(vector) {
  const buf = Buffer.alloc(vector.length * 4);
  vector.forEach((v, i) => buf.writeFloatLE(v, i * 4));
  return buf;
}

/**
 * An audit entry holds words, yes or no, and whole numbers: never a list, a print, a score or a PIN.
 * `ids` are the profile ids in play: random letters and digits, left out of the search for a PIN.
 */
function assertPlainAudit(audit, pins, ids) {
  for (const entry of audit) {
    for (const [key, value] of Object.entries(entry)) {
      const where = `${entry.kind}.${key}`;
      assert.equal(/^(pin|pins|score|scores|template|templates|sealed|print|prints|probe|probes|vector|vectors)$/i.test(key), false, where);
      if (value == null || ids.includes(value)) continue;
      assert.ok(['string', 'boolean', 'number'].includes(typeof value), `${where} is a ${typeof value}`);
      if (typeof value === 'number') assert.ok(Number.isInteger(value), `${where} is a fraction (a score or a print value?)`);
      if (typeof value === 'string') {
        assert.ok(value.length <= 200, `${where} is ${value.length} characters long`);
        for (const pin of pins) assert.equal(value.includes(pin), false, `${where} holds a PIN`);
      }
    }
  }
}

/** For as long as `run` runs, every way out to the network is counted and fails. */
function withNetworkCut(run) {
  const calls = [];
  const targets = [
    [require('net').Socket.prototype, 'connect'],
    [require('dns'), 'lookup'],
    [require('dns').promises, 'lookup'],
    [require('http'), 'request'],
    [require('http'), 'get'],
    [require('https'), 'request'],
    [require('https'), 'get'],
    [require('dgram'), 'createSocket'],
    [globalThis, 'fetch'],
  ];
  const saved = targets.map(([target, name]) => target[name]);
  targets.forEach(([target, name]) => { target[name] = () => { calls.push(name); throw new Error(`the network is cut (${name})`); }; });
  try { run(); } finally { targets.forEach(([target, name], i) => { target[name] = saved[i]; }); }
  return calls;
}

// ═════════════════════════════════════════════════════════════════════════════
// Row: One enrolled person; several enrolled people; similar voices
//
// Made-up vectors. These tests check the decision rule at the lines the product ships with
// (match.DEFAULTS): above the accept line one person is named, between the lines nobody is, and
// two people too close together are never told apart by a pick. They are not an accuracy
// measurement: the rates of this row come from recordings and scans of real people.
// ═════════════════════════════════════════════════════════════════════════════

describe('One enrolled person; several enrolled people; similar voices (the decision rule on made-up vectors, not a rate)', () => {
  test('several enrolled people are each named by their own face and their own voice, never by another\'s', (t) => {
    const ctx = ready(t);
    const people = crowd(ctx, 6);
    ctx.service.reset();

    for (const who of people) {
      const seen = sees(ctx, who).state;
      assert.deepEqual(seen.present, [who.profile.id], who.profile.name);
      assert.equal(seen.state, 'recognized');
      assert.equal(seen.profileId, who.profile.id);
      assert.equal(seen.name, who.profile.name);
      assert.equal(seen.unknownFaces, 0);
    }
    // All of them in one picture: each is named as present, and nobody is picked as the one typing.
    const all = sees(ctx, ...people).state;
    assert.deepEqual([...all.present].sort(), people.map((who) => who.profile.id).sort());
    assert.equal(all.faceCount, people.length);
    assert.equal(all.profileId, null);

    ctx.service.reset();
    for (const who of people) {
      const heard = hears(ctx, who);
      assert.equal(heard.verdict, 'recognized', who.profile.name);
      assert.equal(heard.profileId, who.profile.id);
      assert.equal(heard.state.state, 'recognized');
      assert.equal(heard.state.profileId, who.profile.id);
      assert.equal(heard.state.name, who.profile.name);
    }
  });

  for (const kind of ['face', 'voice']) {
    const by = BY[kind];
    const { lines } = by;

    test(`a ${kind} close to an enrolled person but below the accept line is a candidate: a guest's rules, not that person's`, (t) => {
      const ctx = ready(t);
      assert.ok(lines.candidate < lines.accept && lines.accept < 0.9, 'the lines this test is built on');
      const a = person(1, by.dim);
      const elsewhere = person(50, by.dim).base;
      // Enrolled with no noise, so the score of a reading is its cosine to the person.
      by.enrol(ctx, ctx.owner, copies(a.base, 5));

      ctx.service.reset();
      const clear = by.read(ctx, at(lines.accept + 0.05, a.base, elsewhere));
      assert.equal(clear.named, ctx.owner.id, 'above the accept line they are named');

      ctx.service.reset();
      const near = by.read(ctx, at((lines.candidate + lines.accept) / 2, a.base, elsewhere));
      assert.equal(near.state, 'candidate');
      assert.equal(near.named, null);
      assertGuestOnly(ctx, by.channel, { reason: 'not_recognized', nobodyNamed: false });

      ctx.service.reset();
      const far = by.read(ctx, at(lines.candidate - 0.1, a.base, elsewhere));
      assert.equal(far.state, 'unknown');
      assert.equal(far.named, null);
    });

    test(`two near-identical people: a ${kind} that matches an enrolled person is not enrolled under a second name`, (t) => {
      const ctx = ready(t);
      assert.ok(lines.accept < 0.97, 'the line this test is built on');
      const a = person(1, by.dim);
      by.enrol(ctx, ctx.owner, a.readings(5));
      const twin = addPerson(ctx, 'Near Twin');
      consent(ctx, twin, kind);

      const tried = by.tryEnrol(ctx, twin, copies(at(0.97, a.base, person(51, by.dim).base), 5));
      assert.equal(tried.ok, false);
      assert.equal(tried.reason, 'already_enrolled');
      const stored = ctx.service.listProfiles().profiles.find((p) => p.id === twin.id);
      assert.equal(stored[`${kind}Samples`], 0, 'nothing was kept for the second name');
      assert.equal(lookInside(ctx).templates.some((row) => row.profile_id === twin.id), false);
    });

    test(`two similar people who are both enrolled: a ${kind} between them is ambiguous, and no reading goes to the farther one`, (t) => {
      const ctx = ready(t);
      const a = person(1, by.dim).base;
      // As alike as two people can be and still both enrol: half way between the two lines.
      const b = at((lines.candidate + lines.accept) / 2, a, person(2, by.dim).base);
      const second = addPerson(ctx, 'Similar Person');
      by.enrol(ctx, ctx.owner, copies(a, 5));
      by.enrol(ctx, second, copies(b, 5));

      for (let step = 0; step <= 10; step += 1) {
        ctx.service.reset();
        const got = by.read(ctx, unit(mix(a, (10 - step) / 10, b, step / 10)));
        const nearer = step < 5 ? ctx.owner.id : second.id;
        const where = `${step} tenths of the way from the first to the second`;
        if (step === 0 || step === 10) {
          assert.equal(got.named, nearer, `${where}: a clear reading is still told apart`);
        } else if (step === 5) {
          assert.equal(got.named, null, `${where}: nobody is picked`);
          assert.equal(got.state, 'ambiguous', where);
          assertGuestOnly(ctx, by.channel, { reason: 'ambiguous_identity' });
        } else if (got.named === null) {
          assert.equal(got.state, 'ambiguous', where);
        } else {
          assert.equal(got.named, nearer, `${where}: the farther person was named`);
        }
      }
    });
  }

  test('the rule itself: near-identical prints under two names give "ambiguous" for either person, never a pick', () => {
    for (const [kind, dim, perReading] of [['face', FACE_DIM, 3], ['voice', VOICE_DIM, 1]]) {
      const lines = match.DEFAULTS[kind];
      const first = person(1, dim).base;
      const second = at(1 - lines.margin / 4, first, person(2, dim).base);
      const stored = (vector) => match.prepareTemplates(copies(vector, 5), { dim: lines.dim }).templates;
      const enrolled = [{ id: 'A', templates: stored(first) }, { id: 'B', templates: stored(second) }];

      for (const [who, base] of [['A', first], ['B', second]]) {
        const readings = around(base, 700 + dim);
        for (let i = 0; i < 20; i += 1) {
          const got = match.identify(i === 0 ? copies(base, perReading) : readings(perReading), enrolled, lines);
          assert.equal(got.verdict, 'ambiguous', `${kind}, a reading of ${who}`);
          assert.equal(got.profileId, null, `${kind}, a reading of ${who}`);
        }
      }
    }
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// Row: Unknown speaker, unknown face
// ═════════════════════════════════════════════════════════════════════════════

describe('Unknown speaker, unknown face (the decision rule on made-up vectors, not a rate)', () => {
  test('people who are not enrolled stay unknown by face and by voice, and get a guest\'s rules', (t) => {
    const ctx = ready(t);
    const people = crowd(ctx, 6);

    for (let i = 0; i < 6; i += 1) {
      const stranger = { face: person(101 + i, FACE_DIM), voice: person(201 + i, VOICE_DIM) };
      ctx.service.reset();

      const seen = sees(ctx, stranger).state;
      assert.deepEqual(seen.present, [], `stranger ${i}`);
      assert.equal(seen.unknownFaces, 1);
      assert.equal(seen.state, 'unknown');
      assert.equal(seen.profileId, null);
      assert.equal(seen.name, '');
      assert.equal(seen.role, 'guest');
      assertGuestOnly(ctx, 'typed', { reason: 'not_recognized' });

      const heard = hears(ctx, stranger);
      assert.equal(heard.verdict, 'unknown', `stranger ${i}`);
      assert.equal(heard.profileId, null);
      assert.equal(heard.state.state, 'unknown');
      assert.equal(heard.state.name, '');
      assertGuestOnly(ctx, 'voice', { reason: 'not_recognized' });
    }

    // Six looks in a row that showed a face and recognised nobody: looks pause for a minute
    // (service.js; made-up prints tried one after another), and a look then changes nothing.
    assert.equal(sees(ctx, people[1]).reason, 'too_often');
    ctx.clock.t += 60_000;

    // A stranger beside an enrolled person: the one is named, the other is counted, nobody is picked.
    ctx.service.reset();
    const both = sees(ctx, people[1], { face: person(101, FACE_DIM) }).state;
    assert.deepEqual(both.present, [people[1].profile.id]);
    assert.equal(both.unknownFaces, 1);
    assert.equal(both.profileId, null);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// Row: Face and voice of different people
// ═════════════════════════════════════════════════════════════════════════════

describe('Face and voice of different people: reaches Ambiguous, never a guess', () => {
  test('spoken: the state is ambiguous, nobody is named, and only what a guest may do passes', (t) => {
    const ctx = household(t);
    const { service, a, b } = ctx;

    for (const [atScreen, speaking] of [[b, a], [a, b]]) {
      service.reset();
      sees(ctx, atScreen);
      const fused = hears(ctx, speaking).state;
      assert.equal(fused.state, 'ambiguous');
      assert.equal(fused.conflict, true);
      assert.equal(fused.profileId, null);
      assert.equal(fused.authenticated, false);
      assert.equal(fused.name, '');
      assert.equal(fused.role, 'guest');

      assertGuestOnly(ctx, 'voice', { reason: 'ambiguous_identity' });
      assert.equal(service.answerTool({ action: 'everyday', channel: 'voice', tool: 'Read' }).effect, 'deny');

      // What is written down about that moment names nobody either. identity_state is written at
      // most every 3 s; the entry waiting for that gap is written now, as its timer would.
      service._flushStateAudit();
      const written = ctx.audit.filter((entry) => entry.kind === 'identity_state').at(-1);
      assert.equal(written.state, 'ambiguous');
      assert.equal(written.conflict, true);
      assert.equal(written.profile, '');

      // Something typed in that moment is not handed to the person who is only heard, and is not proven.
      const typed = service.decide('payments', { channel: 'typed', quiet: true });
      assert.notEqual(typed.effect, 'allow');
      assert.notEqual(typed.profileId, speaking.profile.id);
    }
  });

  test('a proof does not carry a spoken request through the conflict', (t) => {
    const ctx = household(t);
    const { service, a, b } = ctx;

    // The Owner is proven and speaking; then the other person's face is the one at the screen.
    hears(ctx, a);
    assert.equal(service.decide('payments', { quiet: true }).effect, 'allow');
    sees(ctx, b);
    let spoken = service.decide('payments', { quiet: true });
    assert.equal(spoken.effect, 'deny');
    assert.equal(spoken.state, 'ambiguous');
    assert.equal(spoken.profileId, null);
    assert.equal(service.status().state.authenticated, false);

    // The other order: that face first, then the Owner's PIN, then the Owner's voice.
    service.reset();
    sees(ctx, b);
    prove(ctx, a.profile);
    hears(ctx, a);
    spoken = service.decide('payments', { quiet: true });
    assert.equal(spoken.effect, 'deny');
    assert.equal(spoken.state, 'ambiguous');
    assert.equal(spoken.profileId, null);
  });

  test('what the page is told carries the conflict: the status and the event behind the identity chip (plan 5.9)', (t) => {
    const ctx = household(t);
    const { service, a, b } = ctx;
    service.reset();
    sees(ctx, b);
    hears(ctx, a);

    const flagged = (state) => state.conflict === true || state.state === 'ambiguous';
    const said = (state) => `state "${state.state}", conflict ${state.conflict}, named ${state.profileId ? 'the person at the camera' : 'nobody'}`;
    const status = service.status().state;
    assert.ok(flagged(status), `the status says: ${said(status)}`);
    const event = ctx.events.at(-1).status.state;
    assert.ok(flagged(event), `the last event sent to the page says: ${said(event)}`);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// Row: Camera off; microphone off; offline
// ═════════════════════════════════════════════════════════════════════════════

describe('Camera off; microphone off; offline: restricted mode works, no error', () => {
  test('camera off: a voice still names the speaker, and a face seen earlier is no evidence from that moment', (t) => {
    const ctx = household(t);
    const { service, a, b } = ctx;
    service.reset();
    assert.doesNotThrow(() => service.cameraOff(), 'before anything was seen');

    // Microphone only: the speaker gets their own rules.
    const heard = hears(ctx, b);
    assert.equal(heard.state.state, 'recognized');
    assert.equal(heard.state.profileId, b.profile.id);
    assert.equal(service.decide('everyday', { quiet: true }).effect, 'allow');
    assert.equal(service.decide('delete_files', { quiet: true }).effect, 'deny', 'the family role');
    // With no camera, nobody is known to be at the keyboard.
    assertGuestOnly(ctx, 'typed', { reason: 'not_recognized' });

    // A face is seen, then the camera is switched off.
    assert.equal(sees(ctx, a).state.profileId, a.profile.id);
    assert.doesNotThrow(() => service.cameraOff());
    const after = service.status().state;
    assert.deepEqual(after.present, []);
    assert.equal(after.faceCount, 0);
    assert.equal(after.state, 'unknown');
    assert.equal(after.profileId, null);
    assertGuestOnly(ctx, 'typed', { reason: 'not_recognized' });
    assert.equal(service.decide('everyday', { quiet: true }).profileId, b.profile.id, 'the speaker is still the speaker');

    // The PIN still proves.
    prove(ctx, a.profile);
    assert.equal(service.status().state.state, 'authenticated');
    assert.equal(service.decide('payments', { channel: 'typed', quiet: true }).effect, 'allow');

    // Whatever a camera that is going off still sends does not throw and names nobody.
    for (const junk of [undefined, {}, { faces: null }, { faces: 'x' }, { faces: [null, [], [[1, 2, 3]]] }]) {
      let result;
      ctx.clock.t += 2_000;   // looks are at least 2 s apart
      assert.doesNotThrow(() => { result = service.observeFaces(junk); });
      assert.deepEqual(result.state.present, []);
    }
  });

  test('microphone off: a face says who is present, speech is a guest\'s until a PIN, and a voice heard earlier stops counting', (t) => {
    const ctx = household(t);
    const { service, clock, a, b } = ctx;
    service.reset();

    // Camera only. The one face at the screen is the person typing...
    assert.deepEqual(sees(ctx, a).state.present, [a.profile.id]);
    assert.equal(service.decide('everyday', { channel: 'typed', quiet: true }).effect, 'allow');
    assert.equal(service.decide('payments', { channel: 'typed', quiet: true }).effect, 'prove');
    // ...but a face never says who is speaking.
    assertGuestOnly(ctx, 'voice', { reason: 'not_recognized' });

    // Speaker prints are in use here (voice samples are stored): speech is judged by its prints
    // alone (D1), so with the microphone off a PIN does not make speech anybody's.
    prove(ctx, a.profile);
    assertGuestOnly(ctx, 'voice', { reason: 'not_recognized' });
    assert.equal(service.decide('payments', { channel: 'typed', quiet: true }).effect, 'allow', 'typed: the proven person');
    clock.t = service.status().state.proofUntil;
    assertGuestOnly(ctx, 'voice', { reason: 'not_recognized' });

    // A voice heard before the microphone went off is no evidence once it is old.
    assert.equal(hears(ctx, b).profileId, b.profile.id);
    assert.equal(service.decide('everyday', { quiet: true }).effect, 'allow');
    clock.t += DEFAULT_TIMES.voiceFreshMs + 1;
    assert.equal(service.status().state.microphone, false);
    assertGuestOnly(ctx, 'voice', { reason: 'not_recognized' });

    assert.doesNotThrow(() => service.observeVoice());
    assert.doesNotThrow(() => service.observeVoice({ probes: null, model: null }));
  });

  test('no speaker prints in use (nobody has voice samples): speech is the active person\'s, a proof first, then the session (D2, D4)', (t) => {
    const ctx = ready(t);
    const { service, clock } = ctx;
    const face = person(1, FACE_DIM);
    enrolFace(ctx, ctx.owner, face.readings(5));
    assert.equal(service.wantsSpeakerPrints(), false);

    // The Owner proved at switch-on: speech is theirs (plan 3.2), proven.
    const proven = service.decide('payments', { quiet: true });
    assert.equal(proven.effect, 'allow');
    assert.equal(proven.profileId, ctx.owner.id);
    assert.equal(proven.state, 'authenticated');
    // The proof runs out: still the Owner's, recognised from the session, never proven.
    clock.t = service.status().state.proofUntil;
    const after = service.decide('payments', { quiet: true });
    assert.equal(after.effect, 'prove');
    assert.equal(after.state, 'recognized');
    assert.equal(service.decide('everyday', { quiet: true }).effect, 'allow');
    // A stranger's face alone at the screen ends the session (D3): speech is a guest's again.
    sees(ctx, { face: person(90, FACE_DIM) });
    assertGuestOnly(ctx, 'voice', { reason: 'not_recognized' });
    // The session lasts 4 hours at most.
    prove(ctx, ctx.owner);
    clock.t = service.status().state.proofUntil + DEFAULT_TIMES.sessionMs;
    assertGuestOnly(ctx, 'voice', { reason: 'not_recognized' });
  });

  test('biometrics switched off: nothing is matched and nothing new is taken; the PIN and the rules go on working', (t) => {
    const ctx = household(t, { pinForB: PIN_B });
    const { service, a, b } = ctx;
    assert.equal(hears(ctx, b).profileId, b.profile.id);   // somebody is recognised
    service.endProof();   // a voice never ends a proof (D1): the Owner's ends by hand
    assert.equal(service.wantsSpeakerPrints(), true);
    const stored = lookInside(ctx).templates.length;

    // Anyone at the app may switch it off: stopping the camera and the microphone needs no proof.
    assert.equal(service.status().state.authenticated, false);
    const off = service.setBiometrics({ on: false });
    assert.equal(off.ok, true);
    assert.equal(off.status.biometrics, false);
    assert.equal(off.status.enabled, true);
    // What was known from a face or a voice is dropped with it.
    assertGuestOnly(ctx, 'voice', { reason: 'not_recognized' });

    for (const refused of [sees(ctx, a), hears(ctx, a)]) {
      assert.equal(refused.ok, false);
      assert.equal(refused.reason, 'disabled');
      assert.deepEqual(refused.state.present, []);
      assert.equal(refused.state.speaker, null);
      assert.equal(refused.state.profileId, null);
    }
    assert.equal(service.wantsSpeakerPrints(), false, 'the engine is told to make no prints');
    assert.equal(namedInMeeting(ctx, a), false, 'no voice of a recorded meeting is named either');
    assert.doesNotThrow(() => service.cameraOff());

    // The PIN still proves, and the rules follow the proof.
    prove(ctx, b.profile, PIN_B);
    assert.equal(service.decide('everyday', { quiet: true }).effect, 'allow');
    assert.equal(service.decide('delete_files', { quiet: true }).effect, 'deny');
    prove(ctx, a.profile);
    assert.equal(service.decide('payments', { quiet: true }).effect, 'allow');
    assert.equal(service.decide('payments', { channel: 'typed', quiet: true }).effect, 'allow');

    // Nothing new is taken while it is off, even by a proven Owner...
    assert.equal(service.enrollFace({ profileId: b.profile.id, templates: b.face.readings(5) }).reason, 'disabled');
    assert.equal(service.mayRecordVoice({ profileId: b.profile.id }).reason, 'disabled');
    assert.equal(service.addVoiceSample({ profileId: b.profile.id, probes: b.voice.readings(1), model: MODEL }).reason, 'disabled');
    // ...and what was stored stays: the switch is not a delete.
    assert.equal(lookInside(ctx).templates.length, stored);
    // People can still be managed.
    assert.equal(service.saveProfile({ name: 'Added While Off', role: 'trusted' }).ok, true);

    // Switched on again by the proven Owner, a voice is recognised as before.
    assert.equal(service.setBiometrics({ on: true }).ok, true);
    assert.equal(hears(ctx, b).profileId, b.profile.id);
  });

  // The identity service in the main process only. The face model runs in the page and the speaker
  // model in the engine: whether those work offline is not checked here.
  test('offline: switching on, enrolling, matching, proving, deciding and deleting ask the network for nothing', (t) => {
    // The cut itself works: a connection is counted, even through a function taken before the cut.
    assert.deepEqual(withNetworkCut(() => { try { connectUncut(9, '127.0.0.1'); } catch { /* cut, as meant */ } }), ['connect']);

    const calls = withNetworkCut(() => {
      const ctx = household(t, { pinForB: PIN_B });
      const { service, a, b } = ctx;
      sees(ctx, a, b);
      hears(ctx, b);
      service.decide('everyday');
      service.answerTool({ action: 'delete_files', channel: 'voice', tool: 'PowerShell' });
      service.authenticate({ profileId: a.profile.id, pin: WRONG_PIN });
      prove(ctx, a.profile);
      assert.equal(service.setConsent({ profileId: b.profile.id, modality: 'voice', granted: false }).ok, true);
      assert.equal(service.listProfiles().ok, true);
      assert.equal(service.deleteProfile({ id: b.profile.id }).ok, true);
      assert.equal(service.setEnabled({ enabled: false }).ok, true);
      assert.equal(service.status().enabled, false);
    });
    assert.deepEqual(calls, []);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// Row: Disabled user; deleted profile
// ═════════════════════════════════════════════════════════════════════════════

describe('Disabled user; deleted profile: no match; no data left on disk', () => {
  test('a disabled person is matched by neither face nor voice, though nothing of theirs was deleted', (t) => {
    const ctx = household(t, { pinForB: PIN_B });
    const { service, a, b } = ctx;
    const { id } = b.profile;

    // While enabled they are recognised both ways (and in a recorded meeting, where the service names those voices).
    assert.deepEqual(sees(ctx, b).state.present, [id]);
    assert.equal(hears(ctx, b).profileId, id);
    const inMeetings = namedInMeeting(ctx, b);

    prove(ctx, a.profile);
    const off = service.saveProfile({ id, name: b.profile.name, enabled: false });
    assert.equal(off.ok, true, off.reason);
    assert.equal(off.profile.enabled, false);
    // They were the speaker a moment ago: dropped at once.
    assert.notEqual(service.decide('everyday', { quiet: true }).profileId, id);
    assert.equal(service.status().state.present.includes(id), false);

    service.endProof();
    const seen = sees(ctx, b).state;
    assert.deepEqual(seen.present, []);
    assert.equal(seen.unknownFaces, 1);
    assert.equal(seen.state, 'unknown');
    assert.equal(seen.profileId, null);
    const heard = hears(ctx, b);
    assert.equal(heard.verdict, 'unknown');
    assert.equal(heard.profileId, null);
    assert.equal(namedInMeeting(ctx, b), false, 'nor is their voice named in a recorded meeting');
    assertGuestOnly(ctx, 'voice', { reason: 'not_recognized' });
    assert.equal(service.authenticate({ profileId: id, pin: PIN_B }).reason, 'profile_disabled');
    // The other person is still told apart.
    assert.equal(hears(ctx, a).profileId, a.profile.id);

    // Disabled is not deleted: their rows are all still there...
    const named = tablesNaming(lookInside(ctx), id);
    for (const table of ['profiles', 'consents', 'templates', 'credentials']) assert.ok(named.includes(table), table);
    prove(ctx, a.profile);   // the whole row is shown to a proven manager only (CORE-15)
    const kept = service.listProfiles().profiles.find((p) => p.id === id);
    assert.equal(kept.faceSamples, 5);
    assert.equal(kept.voiceSamples, 4);

    // ...and switching them back on brings them back.
    prove(ctx, a.profile);
    assert.equal(service.saveProfile({ id, name: b.profile.name, enabled: true }).profile.enabled, true);
    service.endProof();
    assert.deepEqual(sees(ctx, b).state.present, [id]);
    assert.equal(hears(ctx, b).profileId, id);
    assert.equal(namedInMeeting(ctx, b), inMeetings);
  });

  test('a deleted profile is matched by neither face nor voice, and no row, key or PIN record of it is left', (t) => {
    const ctx = household(t, { pinForB: PIN_B });
    const { service, a, b } = ctx;
    const { id } = b.profile;

    // A row in every table first, and the proof that this look finds them while they exist.
    assert.equal(service.setPermission({ profileId: id, action: 'delete_files', effect: 'confirm' }).ok, true);
    consent(ctx, b.profile, 'memory');
    const before = tablesNaming(lookInside(ctx), id);
    for (const table of ['profiles', 'permissions', 'consents', 'templates', 'credentials']) assert.ok(before.includes(table), table);
    assert.ok(keysOf(ctx).includes(id), 'they have a key');
    assert.deepEqual(sees(ctx, b).state.present, [id]);
    assert.equal(hears(ctx, b).profileId, id);

    prove(ctx, a.profile);
    assert.equal(service.deleteProfile({ id }).ok, true);

    // No match.
    service.endProof();
    const seen = sees(ctx, b).state;
    assert.deepEqual(seen.present, []);
    assert.equal(seen.unknownFaces, 1);
    assert.equal(seen.state, 'unknown');
    const heard = hears(ctx, b);
    assert.equal(heard.verdict, 'unknown');
    assert.equal(heard.profileId, null);
    assert.equal(namedInMeeting(ctx, b), false, 'nor is their voice named in a recorded meeting');
    assert.equal(service.authenticate({ profileId: id, pin: PIN_B }).reason, 'not_found');

    // Nothing left: no row in any table, no key, no PIN record.
    const after = lookInside(ctx);
    assert.deepEqual(tablesNaming(after, id), [], 'no row in any table names them');
    assert.equal(after.credentials.some((row) => row.profile_id === id), false, 'no PIN record');
    assert.equal(keysOf(ctx).includes(id), false, 'no key');
    assert.equal([...ctx.keyStore.files.values()].join('\n').includes(id), false, 'the key file does not name them');
    assert.equal(service.listProfiles().profiles.some((p) => p.id === id), false);
    assert.equal(heardLately(ctx).some((entry) => entry.profileId === id), false, 'nor are they named among those heard lately');
    assert.ok(ctx.audit.some((entry) => entry.kind === 'identity_change' && entry.what === 'profile_deleted' && entry.profile === id), 'the delete is written down');

    // Only that person went.
    const others = tablesNaming(after, a.profile.id);
    for (const table of ['profiles', 'consents', 'templates', 'credentials']) assert.ok(others.includes(table), table);
    assert.ok(keysOf(ctx).includes(a.profile.id));
    assert.equal(hears(ctx, a).profileId, a.profile.id);
  });

  test('the bytes of the file: nothing of a deleted person can be read in it, and no print that consent took back', (t) => {
    const ctx = ready(t);
    const { service } = ctx;
    const words = { name: 'Quillon Marrowby', nickname: 'Quillmar', relationship: 'made-up cousin' };
    const gone = addPerson(ctx, words.name, 'family', '', { nickname: words.nickname, relationship: words.relationship });
    enrolFace(ctx, gone, person(2, FACE_DIM).readings(5));
    enrolVoice(ctx, ctx.owner, person(11, VOICE_DIM).readings(4));
    const sealed = lookInside(ctx).templates.filter((row) => row.profile_id === ctx.owner.id && row.modality === 'voice').map((row) => Buffer.from(row.sealed));
    assert.equal(sealed.length, 4);

    assert.equal(service.deleteProfile({ id: gone.id }).ok, true);
    assert.equal(service.setConsent({ profileId: ctx.owner.id, modality: 'voice', granted: false }).ok, true);
    assert.deepEqual(tablesNaming(lookInside(ctx), gone.id), []);
    assert.equal(lookInside(ctx).templates.length, 0);
    service.close();

    const left = [];
    for (const { file, bytes } of filesUnder(ctx.dir)) {
      const name = path.basename(file);
      for (const [what, word] of Object.entries(words)) {
        if (bytes.includes(word)) left.push(`${name}: the ${what} of the deleted person`);
      }
      const prints = sealed.filter((blob) => bytes.includes(blob.subarray(40, 104))).length;
      if (prints) left.push(`${name}: ${prints} of ${sealed.length} sealed voice prints removed by a consent withdrawal${keysOf(ctx).includes(ctx.owner.id) ? ', and the key that opens them is still kept' : ''}`);
    }
    assert.deepEqual(left, [], 'the rows are gone, but this is still readable in the file');
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// Row: Unauthorized action; another person's memory
// ═════════════════════════════════════════════════════════════════════════════

describe('Unauthorized action; another person\'s memory: refused at execution; audit entry written', () => {
  const policyEntries = (ctx, from) => ctx.audit.slice(from).filter((entry) => entry.kind === 'identity_policy');

  test('an action the person may not do is refused, and the entry says who, what and why: no print and no PIN', (t) => {
    const ctx = household(t, { pinForB: PIN_B });
    const { service, audit, a, b } = ctx;
    assert.equal(service.setPolicyMode({ mode: 'enforce' }).ok, true);   // the rules apply; they are not only recorded
    assert.equal(service.authenticate({ profileId: a.profile.id, pin: WRONG_PIN }).reason, 'wrong_pin');

    // The family member speaks and asks for something their role does not allow.
    hears(ctx, b);
    let from = audit.length;
    const refused = service.answerTool({ action: 'delete_files', channel: 'voice', tool: 'PowerShell', stretches: lastTurn(ctx) });
    assert.equal(refused.effect, 'deny');
    assert.equal(refused.mode, 'enforce');
    let written = policyEntries(ctx, from);
    assert.equal(written.length, 1);
    assert.equal(written[0].action, 'delete_files');
    assert.equal(written[0].effect, 'deny');
    assert.equal(written[0].reason, 'role_denies');
    assert.equal(written[0].role, 'family');
    assert.equal(written[0].profile, b.profile.id);
    assert.equal(written[0].channel, 'voice');
    assert.equal(written[0].tool, 'PowerShell');
    assert.equal(written[0].mode, 'enforce');

    // The Owner speaks, recognised but not proven: what needs a proof waits.
    service.endProof();
    hears(ctx, a);
    from = audit.length;
    assert.equal(service.answerTool({ action: 'credentials', channel: 'voice', tool: 'key_reveal', stretches: lastTurn(ctx) }).effect, 'prove');
    written = policyEntries(ctx, from);
    assert.equal(written.length, 1);
    assert.equal(written[0].reason, 'proof_needed');
    assert.equal(written[0].profile, a.profile.id);

    // Somebody Jarvis does not know asks for an everyday thing.
    hears(ctx, ctx.stranger);
    from = audit.length;
    assert.equal(service.answerTool({ action: 'everyday', channel: 'voice', tool: 'open_app', stretches: lastTurn(ctx) }).effect, 'deny');
    written = policyEntries(ctx, from);
    assert.equal(written.length, 1);
    // D1: speech that names nobody is a guest's, and the reason says the speaker was not clear.
    assert.equal(written[0].reason, 'speaker_unclear');
    assert.equal(written[0].role, 'guest');
    assert.equal(written[0].profile, '');

    // The whole trail so far (switching on, consent, enrolment, PINs right and wrong, who was
    // recognised, the refusals): no print, no score, no PIN anywhere in it.
    for (const kind of ['identity_change', 'identity_auth', 'identity_state', 'identity_policy']) assert.ok(audit.some((entry) => entry.kind === kind), kind);
    assertPlainAudit(audit, [PIN, PIN_B, WRONG_PIN], [a.profile.id, b.profile.id]);
  });

  test('another person\'s data is denied for every role, in every state, whatever overrides are stored', (t) => {
    // The rule itself, for every role and every override that could be stored.
    for (const role of roles.ROLES) {
      for (const effect of roles.EFFECTS) {
        const overrides = { other_user_data: effect };
        assert.equal(roles.effectFor(role, 'other_user_data', overrides), 'deny', `${role} with "${effect}"`);
        assert.equal(roles.matrix(role, overrides).other_user_data, 'deny', `${role} with "${effect}"`);
        for (const state of ['recognized', 'authentication_required', 'authenticated']) {
          const actor = { enabled: true, state, authenticated: state === 'authenticated', profile: { id: 'x', role, enabled: true, overrides } };
          assert.equal(policy.decide(actor, 'other_user_data').effect, 'deny', `${role}, ${state}, with "${effect}"`);
        }
      }
    }

    // And through the service: one proven person of each role, the loosest override really stored.
    const ctx = ready(t);
    const { service } = ctx;
    const people = [{ profile: ctx.owner, pin: PIN }];
    roles.ROLES.filter((role) => role !== 'owner').forEach((role, i) => {
      people.push({ profile: addPerson(ctx, `The ${role}`, role, MORE_PINS[i]), pin: MORE_PINS[i] });
    });
    for (const who of people) {
      const set = service.setPermission({ profileId: who.profile.id, action: 'other_user_data', effect: 'allow' });
      assert.equal(set.ok, true, set.reason);
      assert.equal(set.profile.permissions.other_user_data, 'deny', 'the page is shown the real answer');
    }
    assert.equal(lookInside(ctx).permissions.filter((row) => row.action === 'other_user_data' && row.effect === 'allow').length, people.length, 'the overrides are really stored');

    for (const who of people) {
      prove(ctx, who.profile, who.pin);
      for (const channel of ['typed', 'voice']) {
        const answer = service.decide('other_user_data', { channel, quiet: true });
        assert.equal(answer.effect, 'deny', `${who.profile.role} on ${channel}`);
        assert.equal(answer.state, 'authenticated', `${who.profile.role} on ${channel}`);
        assert.equal(answer.profileId, who.profile.id);
      }
      const from = ctx.audit.length;
      assert.equal(service.answerTool({ action: 'other_user_data', channel: 'voice', tool: 'memory_search' }).effect, 'deny');
      const [entry] = policyEntries(ctx, from);
      assert.ok(entry, `${who.profile.role}: the refusal is written down`);
      assert.equal(entry.effect, 'deny');
      assert.equal(entry.profile, who.profile.id);
    }
  });

  test('nobody acts in another person\'s name: a name sent with the question changes nothing, and a PIN proves its owner only', (t) => {
    const ctx = household(t, { pinForB: PIN_B });
    const { service, a, b } = ctx;
    service.endProof();   // the Owner's proof from switching on is over
    hears(ctx, b);   // the family member is the speaker

    const asOwner = { enabled: true, state: 'authenticated', authenticated: true, profile: { id: a.profile.id, role: 'owner', enabled: true, overrides: {} } };
    const from = ctx.audit.length;
    const tool = service.answerTool({ action: 'delete_files', channel: 'voice', tool: 'PowerShell', stretches: lastTurn(ctx), profileId: a.profile.id, profile: asOwner.profile, actor: asOwner, role: 'owner', state: 'authenticated', authenticated: true });
    assert.equal(tool.effect, 'deny', 'the family rule, not the Owner\'s');
    assert.equal(policyEntries(ctx, from)[0].profile, b.profile.id);
    const answer = service.decide('delete_files', { channel: 'voice', quiet: true, profileId: a.profile.id, actor: asOwner });
    assert.equal(answer.effect, 'deny');
    assert.equal(answer.profileId, b.profile.id);

    // Their own PIN does not prove them as somebody else.
    assert.equal(service.authenticate({ profileId: a.profile.id, pin: PIN_B }).reason, 'wrong_pin');
    assert.equal(service.status().state.authenticated, false);
    assert.equal(service.decide('delete_files', { channel: 'typed', quiet: true }).effect, 'deny');
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// Plan 5.1: consent
// ═════════════════════════════════════════════════════════════════════════════

describe('Consent taken back (plan 5.1): those prints are removed at once', () => {
  test('withdrawing consent for a face or for a voice removes those prints and no others, and the person is no longer recognised that way', (t) => {
    const ctx = household(t);
    const { service, a, b } = ctx;
    const { id } = a.profile;
    const prints = (profileId) => {
      const rows = lookInside(ctx).templates.filter((row) => row.profile_id === profileId);
      return { face: rows.filter((row) => row.modality === 'face').length, voice: rows.filter((row) => row.modality === 'voice').length };
    };
    const lastAnswer = (modality) => lookInside(ctx).consents.filter((row) => row.profile_id === id && row.modality === modality).at(-1).granted;
    assert.deepEqual(prints(id), { face: 5, voice: 4 });
    assert.deepEqual(sees(ctx, a).state.present, [id]);
    assert.equal(hears(ctx, a).profileId, id);

    // The person's own "no": they have a PIN, so it needs their own proof (CORE-04: nobody takes
    // it back in their name).
    service.endProof();
    assert.equal(service.setConsent({ profileId: id, modality: 'face', granted: false }).reason, 'prove_first');
    prove(ctx, a.profile);

    // The face.
    let from = ctx.audit.length;
    const noFace = service.setConsent({ profileId: id, modality: 'face', granted: false });
    assert.equal(noFace.ok, true, noFace.reason);
    assert.equal(noFace.profile.faceSamples, 0);
    assert.equal(noFace.profile.voiceSamples, 4);
    assert.equal(noFace.profile.consent.face.granted, false);
    assert.deepEqual(prints(id), { face: 0, voice: 4 }, 'in the file');
    assert.equal(lastAnswer('face'), 0);
    let written = ctx.audit.slice(from).find((entry) => entry.kind === 'identity_change' && entry.what === 'consent_withdrawn');
    assert.equal(written.profile, id);
    assert.equal(written.modality, 'face');
    assert.equal(written.removed, 5);
    const seen = sees(ctx, a).state;
    assert.deepEqual(seen.present, [], 'no longer recognised by face');
    assert.equal(seen.unknownFaces, 1);
    assert.equal(hears(ctx, a).profileId, id, 'still recognised by voice');

    // The voice.
    from = ctx.audit.length;
    const noVoice = service.setConsent({ profileId: id, modality: 'voice', granted: false });
    assert.equal(noVoice.ok, true, noVoice.reason);
    assert.deepEqual(prints(id), { face: 0, voice: 0 }, 'in the file');
    assert.equal(lastAnswer('voice'), 0);
    written = ctx.audit.slice(from).find((entry) => entry.kind === 'identity_change' && entry.what === 'consent_withdrawn');
    assert.equal(written.modality, 'voice');
    assert.equal(written.removed, 4);
    const heard = hears(ctx, a);
    assert.equal(heard.verdict, 'unknown', 'no longer recognised by voice');
    assert.equal(heard.profileId, null);
    assert.equal(namedInMeeting(ctx, a), false, 'nor is their voice named in a recorded meeting');

    // The other person's prints were not touched.
    assert.deepEqual(prints(b.profile.id), { face: 5, voice: 4 });
    assert.equal(hears(ctx, b).profileId, b.profile.id);

    // And nothing is enrolled again without a new yes, even by the proven Owner.
    prove(ctx, a.profile);
    assert.equal(service.enrollFace({ profileId: id, templates: a.face.readings(5) }).reason, 'consent_needed');
    assert.equal(service.enrollVoice({ profileId: id, templates: a.voice.readings(4), model: MODEL }).reason, 'consent_needed');
    assert.equal(service.mayRecordVoice({ profileId: id }).reason, 'consent_needed');
    assert.deepEqual(prints(id), { face: 0, voice: 0 });
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// Plan 5.2: a model change
// ═════════════════════════════════════════════════════════════════════════════

describe('A model change (plan 5.2): a print stored under another model name or version is not used; the person enrols again', () => {
  test('voice: prints of one model name are not used once the engine runs another, until the person enrols again', (t) => {
    const ctx = ready(t);
    const { service } = ctx;
    const { id } = ctx.owner;
    const voice = person(11, VOICE_DIM);
    const old = { name: 'speaker-model-a', version: String(VOICE_DIM) };
    const now = { name: 'speaker-model-b', version: String(VOICE_DIM) };
    const heardBy = (model) => service.observeVoice({ probes: voice.readings(1), model });
    enrolVoice(ctx, ctx.owner, voice.readings(4), old);
    assert.equal(heardBy(old).profileId, id);

    // The engine runs another model now. It is the same voice: the old prints are not compared with it.
    const changed = heardBy(now);
    assert.equal(changed.verdict, 'unknown');
    assert.equal(changed.profileId, null);
    assertGuestOnly(ctx, 'voice', { reason: 'not_recognized' });

    // The same name with another version and another print size (the engine's version is the size).
    const resized = service.observeVoice({ probes: person(11, 256).readings(1), model: { name: old.name, version: '256' } });
    assert.equal(resized.verdict, 'unknown');

    // The person enrols again: the new prints take the place of the old ones.
    prove(ctx, ctx.owner);
    const redone = service.enrollVoice({ profileId: id, templates: voice.readings(4), model: now });
    assert.equal(redone.ok, true, redone.reason);
    const rows = lookInside(ctx).templates.filter((row) => row.profile_id === id && row.modality === 'voice');
    assert.deepEqual([...new Set(rows.map((row) => `${row.model}/${row.model_version}`))], [`${now.name}/${now.version}`]);
    assert.equal(heardBy(now).profileId, id);
    assert.equal(heardBy(old).verdict, 'unknown', 'the old model\'s prints are gone');
  });

  test('voice: prints of one model version are not used once only the version changes (same name, same print size)', (t) => {
    const ctx = ready(t);
    const { service } = ctx;
    const voice = person(11, VOICE_DIM);
    enrolVoice(ctx, ctx.owner, voice.readings(4), { name: 'speaker-model', version: '1' });
    assert.equal(service.observeVoice({ probes: voice.readings(1), model: { name: 'speaker-model', version: '1' } }).profileId, ctx.owner.id);

    const changed = service.observeVoice({ probes: voice.readings(1), model: { name: 'speaker-model', version: '2' } });
    assert.equal(changed.verdict, 'unknown', 'a print stored as version 1 was matched against a version 2 print');
    assert.equal(changed.profileId, null);
  });

  test('face: prints that another face model made are not used', (t) => {
    const ctx = ready(t);
    const face = person(1, FACE_DIM);
    enrolFace(ctx, ctx.owner, face.readings(5));
    assert.deepEqual(look(ctx, [face.readings(3)]).state.present, [ctx.owner.id]);

    // As after an update that brings another face model: the prints in the file are the old model's.
    ctx.service.close();
    rewrite(ctx, "update templates set model = 'face-model-before', model_version = '0' where modality = 'face'");
    const next = again(ctx);
    const seen = look(next, [face.readings(3)]);
    assert.equal(seen.ok, true, seen.reason);
    assert.deepEqual(seen.state.present, [], 'a print stored under another face model was matched');

    // The person enrols again, and is recognised again.
    prove(next, ctx.owner);
    assert.equal(next.service.enrollFace({ profileId: ctx.owner.id, templates: face.readings(5) }).ok, true);
    assert.deepEqual(look(next, [face.readings(3)]).state.present, [ctx.owner.id]);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// Plan 3.1 and 5.8: the end of a proof
// ═════════════════════════════════════════════════════════════════════════════

describe('A proof ends (plan 3.1, 5.8)', () => {
  // `credentials` is the Owner's only after a proof, and nobody else's at all.
  const answer = (ctx, channel) => ctx.service.decide('credentials', { channel, quiet: true });

  // Speech is judged by its prints here (D1): the spoken side is the Owner's only while the Owner
  // is the one heard, so each check hears the Owner first.
  function assertProven(ctx, when) {
    assert.equal(ctx.service.status().state.authenticated, true, when);
    hears(ctx, ctx.a);
    for (const channel of ['typed', 'voice']) assert.equal(answer(ctx, channel).effect, 'allow', `${when}, ${channel}`);
  }

  function assertProofOver(ctx, when) {
    assert.equal(ctx.service.status().state.authenticated, false, when);
    hears(ctx, ctx.a);
    for (const channel of ['typed', 'voice']) {
      const got = answer(ctx, channel);
      assert.notEqual(got.effect, 'allow', `${when}, ${channel}`);
      assert.notEqual(got.state, 'authenticated', `${when}, ${channel}`);
    }
  }

  test('when the screen locks, the PC sleeps or Jarvis locks (service.reset): what was seen and heard is dropped with it', (t) => {
    const ctx = household(t);
    const { service, a } = ctx;
    for (const reason of ['lock-screen', 'suspend', 'app_locked', undefined]) {
      prove(ctx, a.profile);
      sees(ctx, a);
      hears(ctx, a);
      assertProven(ctx, `before ${reason}`);

      service.reset(reason);
      const state = service.status().state;
      assert.equal(state.state, 'unknown', `after ${reason}`);
      assert.deepEqual(state.present, []);
      assert.equal(state.speaker, null);
      assertProofOver(ctx, `after ${reason}`);
    }
    prove(ctx, a.profile);
    assertProven(ctx, 'after a new PIN');
  });

  test('when the signed-in account changes, and it is not back when the first account returns', (t) => {
    const ctx = household(t);
    const { service, a } = ctx;
    assertProven(ctx, 'before');

    ctx.state.account = 'acct2';
    service.accountChanged();
    assert.equal(service.status().state.authenticated, false);
    assert.equal(service.status().hasOwner, false, 'the other account has its own people');

    ctx.state.account = ACCOUNT;
    service.accountChanged();
    assert.equal(service.status().enabled, true);
    assertProofOver(ctx, 'back on the first account');
    prove(ctx, a.profile);
    assertProven(ctx, 'after a new PIN');
  });

  // D1 and D3: a voice never ends a proof. What another voice says is judged as theirs (or a
  // guest's); the proof counts for speech again only when the proven person is the one heard.
  test('not when a different person speaks: their speech is theirs, the Owner\'s is still proven', (t) => {
    const ctx = household(t);
    const { a, b } = ctx;
    assertProven(ctx, 'the Owner speaking');

    const other = hears(ctx, b).state;
    assert.equal(other.state, 'recognized', 'the other person is recognised, not proven');
    assert.equal(other.authenticated, false);
    assert.equal(answer(ctx, 'voice').effect, 'deny', 'the other person\'s own rules (family)');
    assert.equal(answer(ctx, 'voice').profileId, b.profile.id);
    assert.equal(answer(ctx, 'typed').effect, 'allow', 'the person at the screen keeps the proof');

    assert.equal(hears(ctx, a).state.state, 'authenticated');
    assertProven(ctx, 'the Owner speaks again');
  });

  test('not when a voice Jarvis does not know is heard: that speech is a guest\'s', (t) => {
    const ctx = household(t);
    assertProven(ctx, 'before');
    assert.equal(hears(ctx, ctx.stranger).verdict, 'unknown');
    assert.equal(answer(ctx, 'voice').effect, 'deny');
    assert.equal(answer(ctx, 'voice').profileId, null);
    assert.equal(answer(ctx, 'typed').effect, 'allow');
    assertProven(ctx, 'the Owner speaks again');
  });

  test('when a different person\'s face is the one at the screen (the proven person\'s own face keeps it)', (t) => {
    const ctx = household(t);
    const { a, b } = ctx;
    sees(ctx, a);
    assertProven(ctx, 'their own face at the screen');

    const other = sees(ctx, b).state;
    assert.equal(other.authenticated, false);
    assert.equal(other.state, 'recognized', 'the other person is recognised, not proven');
    assert.equal(other.profileId, b.profile.id);
    assertProofOver(ctx, 'the other person alone at the screen');
  });

  test('when its time runs out, at the moment the page was told', (t) => {
    const ctx = household(t);
    const { service, clock, a } = ctx;
    prove(ctx, a.profile);
    const until = service.status().state.proofUntil;
    assert.ok(until > clock.t, 'the page is told when the proof ends');

    clock.t = until - 1;
    assertProven(ctx, 'one millisecond before the end');
    clock.t = until;
    assertProofOver(ctx, 'at the end');
    assert.equal(service.status().state.proofUntil, 0);

    prove(ctx, a.profile);
    assert.ok(service.status().state.proofUntil > until);
    assertProven(ctx, 'after a new PIN');
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// Plan 3.2: People switched off
// ═════════════════════════════════════════════════════════════════════════════

describe('People switched off (plan 3.2): the app behaves as it did before', () => {
  test('every question is answered "allow, identity_off", and what a camera or a microphone brings is not kept', (t) => {
    const ctx = household(t);
    const { service, a } = ctx;

    // In use: somebody is seen, heard and proven.
    assert.deepEqual(sees(ctx, a).state.present, [a.profile.id]);
    assert.equal(hears(ctx, a).profileId, a.profile.id);
    const off = service.setEnabled({ enabled: false });
    assert.equal(off.ok, true, off.reason);
    assert.equal(off.status.enabled, false);

    // What was known a moment ago is dropped.
    const idle = (state) => {
      assert.equal(state.state, 'unknown');
      assert.equal(state.profileId, null);
      assert.equal(state.authenticated, false);
      assert.deepEqual(state.present, []);
      assert.equal(state.faceCount, 0);
      assert.equal(state.speaker, null);
      assert.equal(state.name, '');
    };
    idle(service.status().state);

    const rows = JSON.stringify(lookInside(ctx));
    const from = ctx.audit.length;
    for (const action of [...roles.ACTIONS, 'not_an_action']) {
      for (const channel of ['voice', 'typed']) {
        const answer = service.decide(action, { channel });
        assert.equal(answer.effect, 'allow', `${action} on ${channel}`);
        assert.equal(answer.reason, 'identity_off', `${action} on ${channel}`);
        assert.equal(answer.profileId, null);
        assert.equal(service.answerTool({ action, channel, tool: 'x' }).effect, 'allow', `${action} on ${channel}`);
      }
    }

    // Evidence offered while it is off is refused and leaves nothing behind.
    for (let i = 0; i < 3; i += 1) {
      for (const refused of [sees(ctx, a), hears(ctx, a), sees(ctx, ctx.stranger), hears(ctx, ctx.stranger)]) {
        assert.equal(refused.ok, false);
        assert.equal(refused.reason, 'disabled');
        idle(refused.state);
      }
    }
    idle(service.status().state);
    assert.deepEqual(heardLately(ctx), [], 'nobody is listed as heard');
    assert.equal(namedInMeeting(ctx, a), false, 'no voice of a recorded meeting is named');
    assert.equal(service.wantsSpeakerPrints(), false, 'the engine is told to make no prints');
    assert.equal(service.enrollFace({ profileId: a.profile.id, templates: a.face.readings(5) }).reason, 'disabled');
    assert.equal(service.addVoiceSample({ profileId: a.profile.id, probes: a.voice.readings(1), model: MODEL }).reason, 'disabled');
    assert.equal(service.authenticate({ profileId: a.profile.id, pin: PIN }).reason, 'disabled');

    assert.equal(JSON.stringify(lookInside(ctx)), rows, 'no row was written or changed');
    assert.deepEqual(ctx.audit.slice(from), [], 'nothing was written down');
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// Plan 5.2: no protected secret store
// ═════════════════════════════════════════════════════════════════════════════

describe('No protected secret store (plan 5.2): nothing is switched on, enrolled or written in plain form', () => {
  test('People cannot be switched on, and nothing of the try is written', (t) => {
    const ctx = setup(t);
    ctx.state.protected = false;
    const name = 'Plainname Tester';

    const tried = ctx.service.setEnabled({ enabled: true, ownerName: name, pin: PIN });
    assert.equal(tried.ok, false);
    assert.equal(tried.reason, 'unsupported');
    const status = ctx.service.status();
    assert.equal(status.supported, false);
    assert.equal(status.enabled, false);
    assert.equal(status.hasOwner, false);
    assert.equal(ctx.service.decide('payments').reason, 'identity_off');

    for (const [table, rows] of Object.entries(lookInside(ctx))) {
      if (table !== 'meta') assert.deepEqual(rows, [], `a row in ${table}`);
    }
    assert.equal(ctx.keyStore.files.size, 0, 'no key file was written');
    ctx.service.close();
    for (const { file, bytes } of filesUnder(ctx.dir)) {
      assert.equal(bytes.includes(name), false, `the name is in ${path.basename(file)}`);
      assert.equal(bytes.includes(PIN), false, `the PIN is in ${path.basename(file)}`);
    }
  });

  test('enrolling is refused, and no print reaches the file or the key store, sealed or plain', (t) => {
    // Switched on while the store protected; then it no longer does (a Linux session with no keyring).
    const ctx = ready(t);
    const { service } = ctx;
    const second = addPerson(ctx, 'Second Person');
    consent(ctx, second, 'face');
    consent(ctx, second, 'voice');
    const keysBefore = JSON.stringify([...ctx.keyStore.files]);
    ctx.state.protected = false;
    assert.equal(service.status().supported, false);

    const face = person(2, FACE_DIM).readings(5);
    const voice = person(12, VOICE_DIM).readings(4);
    for (const refused of [
      service.enrollFace({ profileId: second.id, templates: face }),
      service.enrollVoice({ profileId: second.id, templates: voice, model: MODEL }),
      service.mayRecordVoice({ profileId: second.id }),
      service.addVoiceSample({ profileId: second.id, probes: [voice[0]], model: MODEL }),
    ]) {
      assert.equal(refused.ok, false);
      assert.equal(refused.reason, 'unsupported');
    }
    assert.equal(service.finishVoice({ profileId: second.id }).ok, false, 'nothing was waiting to be stored');

    assert.deepEqual(lookInside(ctx).templates, [], 'no print row');
    assert.equal(JSON.stringify([...ctx.keyStore.files]), keysBefore, 'no key was made for them');
    assert.equal(keysOf(ctx).includes(second.id), false);
    service.close();
    for (const { file, bytes } of filesUnder(ctx.dir)) {
      for (const vector of [...face, ...voice]) {
        const stored = match.unit(vector).map((v) => Math.round(v * 1e6) / 1e6);
        assert.equal(bytes.includes(plainBytes(vector).subarray(0, 64)), false, `a print as it was offered is in ${path.basename(file)}`);
        assert.equal(bytes.includes(plainBytes(stored).subarray(0, 64)), false, `a print as it would be stored is in ${path.basename(file)}`);
      }
    }
  });
});

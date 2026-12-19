'use strict';
// People: who said what in meeting notes.
//   electron/services/identity/meeting-speakers.js   links the speakers of a meeting's pieces and names them
//   IdentityService.nameVoices (service.js)          the one question it asks; never touches the live state
//   voice-beta-manager.js meetingTranscribe / meetingEnded, meeting-notes.js   the path it sits on
// Made-up prints only (a "person" is a direction in space): no sound, no model, no real person.
// Run: node --test tests/node/identity-meeting.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { IdentityService, CONSENT_TEXT_VERSION } = require('../../electron/services/identity/service');
const match = require('../../electron/services/identity/match');
const { createMeetingSpeakers, MAX_AGE_MS, MAX_SPEAKERS, UNSURE } = require('../../electron/services/identity/meeting-speakers');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
const { createMeetingNotes } = require('../../electron/services/meeting-notes');

const PIN = '482915';
const PIN2 = '730264';
const DIM = 192;
const MODEL = { name: 'print-model-a', version: String(DIM) };
const { accept: ACCEPT, candidate: CANDIDATE } = match.DEFAULTS.voice;

const made = [];
test.after(() => {
  for (const item of made) {
    try { item.service?.close(); } catch { /* already closed */ }
    try { fs.rmSync(item.dir, { recursive: true, force: true }); } catch { /* the temp folder stays */ }
  }
});

/** A made-up "person": a direction in space; readings are that direction plus a little noise. */
function person(seed, dim = DIM) {
  let s = seed * 9973 + 17;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 - 0.5; };
  const base = Array.from({ length: dim }, rnd);
  return (noise = 0.05, n = 1) => Array.from({ length: n }, () => base.map((v) => v + rnd() * noise));
}

/** A unit vector at exactly `cos` to `from`, leaning towards `towards`. */
function at(cos, from, towards) {
  const a = match.unit(from);
  const b = match.unit(towards);
  const dot = match.cosine(a, b);
  const rest = match.unit(b.map((v, i) => v - dot * a[i]));
  const side = Math.sqrt(1 - cos * cos);
  return a.map((v, i) => v * cos + rest[i] * side);
}

function setup(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-meeting-who-'));
  const audit = [];
  const events = [];
  const clock = { t: 1_800_000_000_000 };
  const files = new Map();
  const service = new IdentityService({
    rootDir: dir,
    ownerProvider: () => 'acct1',
    loadDriver: () => ShimDatabase,
    keyStore: {
      readObject: (file) => (files.has(file) ? JSON.parse(files.get(file)) : null),
      writeObject: (file, data) => { files.set(file, JSON.stringify(data)); },
    },
    isProtected: () => true,
    audit: (kind, fields) => audit.push({ kind, ...fields }),
    send: (event) => events.push(event),
    now: () => clock.t,
    log: { warn() {} },
    ...extra,
  });
  const ctx = { service, dir, audit, events, clock };
  made.push(ctx);
  return ctx;
}

/** People switched on, with a proven Owner. Recognition is on by default. */
function ready(extra) {
  const ctx = setup(extra);
  assert.equal(ctx.service.setEnabled({ enabled: true, ownerName: 'Owner One', pin: PIN }).ok, true);
  ctx.owner = ctx.service.listProfiles().profiles[0];
  return ctx;
}

function addPerson(ctx, name, extra = {}) {
  const saved = ctx.service.saveProfile({ name, role: 'family', pin: PIN2, ...extra });
  assert.equal(saved.ok, true, saved.reason);
  return saved.profile;
}

function enrolVoice(ctx, profile, who, model = MODEL) {
  assert.equal(ctx.service.setConsent({ profileId: profile.id, modality: 'voice', granted: true, textVersion: CONSENT_TEXT_VERSION }).ok, true);
  const r = ctx.service.enrollVoice({ profileId: profile.id, templates: who(0.05, 4), model });
  assert.equal(r.ok, true, r.reason);
}

const tracker = (ctx, extra = {}) => createMeetingSpeakers({ identity: () => ctx.service, now: () => ctx.clock.t, ...extra });

/**
 * One piece as the engine answers it (meeting.py). `turns` is [[voice, text], ...] in the order
 * spoken. A voice is a made-up person (a fresh reading of them is taken), a ready vector, or
 * null (no print could be made of that speaker).
 */
function piece(turns, { model = MODEL, seconds = 6 } = {}) {
  const voices = [];
  const lines = turns.map(([voice, text], i) => {
    if (!voices.includes(voice)) voices.push(voice);
    return { speaker: voices.indexOf(voice), text, start: i * 5, end: i * 5 + 4 };
  });
  const speakers = voices.map((voice, index) => ({ index, seconds, print: typeof voice === 'function' ? voice(0.05, 1)[0] : voice }));
  return { lines, speakers, model };
}

const named = (ctx) => ctx.audit.filter((entry) => entry.what === 'meeting_speaker_named');

// ── linking ──────────────────────────────────────────────────────────────────

test('linking: a later piece\'s speakers are the speakers already heard, whatever number that piece gave them', () => {
  const ctx = ready();
  const who = tracker(ctx);
  const [a, b, c] = [person(1), person(2), person(3)];
  assert.equal(who.wanted('m-1'), true);
  const first = who.label({ meeting: 'm-1', ...piece([[a, 'good morning'], [b, 'morning'], [a, 'shall we start']]) });
  assert.deepEqual(first, {
    text: 'Speaker 1: good morning\nSpeaker 2: morning\nSpeaker 1: shall we start',
    lines: [
      { label: 'Speaker 1', text: 'good morning', start: 0, end: 4 },
      { label: 'Speaker 2', text: 'morning', start: 5, end: 9 },
      { label: 'Speaker 1', text: 'shall we start', start: 10, end: 14 },
    ],
    speakers: 2,
  });
  // The next piece numbers them the other way round, and somebody new joins.
  const second = who.label({ meeting: 'm-1', ...piece([[b, 'one point from me'], [a, 'go ahead'], [c, 'sorry I am late']]) });
  assert.equal(second.text, 'Speaker 2: one point from me\nSpeaker 1: go ahead\nSpeaker 3: sorry I am late');
  assert.equal(second.speakers, 3);
  const third = who.label({ meeting: 'm-1', ...piece([[c, 'no problem'], [b, 'fine']]) });
  assert.equal(third.text, 'Speaker 3: no problem\nSpeaker 2: fine');
  assert.deepEqual(who.held(), { meetings: 1, speakers: 3 });
  // Nobody is enrolled, so nobody was named.
  assert.deepEqual(named(ctx), []);
});

test('linking: two speakers of one piece that are one meeting speaker are written as one line', () => {
  const ctx = ready();
  const who = tracker(ctx);
  const a = person(4);
  who.label({ meeting: 'm-1', ...piece([[a, 'first']]) });
  const [one, two] = a(0.05, 2);
  const got = who.label({ meeting: 'm-1', ...piece([[one, 'the plan is'], [two, 'to ship on Friday']]) });
  assert.deepEqual(got.lines, [{ label: 'Speaker 1', text: 'the plan is to ship on Friday', start: 0, end: 9 }]);
  assert.equal(got.text, 'Speaker 1: the plan is to ship on Friday');
  assert.equal(got.speakers, 1);
});

test('linking uses the lines of live speech: clearly the same speaker, clearly a new one, or "Speaker ?"', () => {
  const ctx = ready();
  const who = tracker(ctx);
  const first = person(5)(0, 1)[0];
  const elsewhere = person(6)(0, 1)[0];
  let n = 0;
  /** A meeting of two pieces: one voice, then a voice at `cos` to it. */
  const second = (cos) => {
    n += 1;
    who.label({ meeting: `m-${n}`, ...piece([[first, 'first']]) });
    const got = who.label({ meeting: `m-${n}`, ...piece([[at(cos, first, elsewhere), 'second']]) });
    return [got.text, who.held().speakers];
  };
  assert.deepEqual(second(ACCEPT + 0.02), ['Speaker 1: second', 1]);
  // Near, but not near enough: not the same speaker and not a new one. Nothing is kept of it.
  assert.deepEqual(second(ACCEPT - 0.02), [`${UNSURE}: second`, 1]);
  assert.deepEqual(second(CANDIDATE + 0.02), [`${UNSURE}: second`, 1]);
  assert.deepEqual(second(CANDIDATE - 0.02), ['Speaker 2: second', 2]);
  assert.equal(UNSURE, 'Speaker ?');
});

test('linking follows the lines the identity service was given', () => {
  const lines = { ...match.DEFAULTS, voice: { ...match.DEFAULTS.voice, accept: 0.9, candidate: 0.8 } };
  const ctx = ready({ lines });
  const who = tracker(ctx);
  const first = person(7)(0, 1)[0];
  const elsewhere = person(8)(0, 1)[0];
  let n = 0;
  const second = (cos) => {
    n += 1;
    who.label({ meeting: `m-${n}`, ...piece([[first, 'first']]) });
    return who.label({ meeting: `m-${n}`, ...piece([[at(cos, first, elsewhere), 'second']]) }).text;
  };
  assert.equal(second(0.92), 'Speaker 1: second');
  assert.equal(second(0.85), `${UNSURE}: second`);
  assert.equal(second(0.75), 'Speaker 2: second');
});

test('a voice between two speakers already heard is "Speaker ?", never a pick', () => {
  const ctx = ready();
  const who = tracker(ctx);
  const a = match.unit(person(9)(0, 1)[0]);
  const b = match.unit(person(10)(0, 1)[0]);
  who.label({ meeting: 'm-1', ...piece([[a, 'one'], [b, 'two']]) });
  const between = a.map((v, i) => v + b[i]);
  assert.ok(match.cosine(match.unit(between), a) >= ACCEPT && match.cosine(match.unit(between), b) >= ACCEPT, 'the made-up voice passes the line for both');
  const got = who.label({ meeting: 'm-1', ...piece([[between, 'who was that'], [a, 'me']]) });
  assert.equal(got.text, `${UNSURE}: who was that\nSpeaker 1: me`);
  assert.equal(who.held().speakers, 2);
});

test('a speaker without a print, and a stretch written down without a speaker, are "Speaker ?"', () => {
  const ctx = ready();
  const who = tracker(ctx);
  const a = person(11)(0.05, 1)[0];
  const got = who.label({
    meeting: 'm-1',
    lines: [
      { speaker: 0, text: 'hello', start: 0, end: 2 },
      { speaker: 1, text: 'mm', start: 2, end: 2.6 }, // too little sound for a print
      { speaker: 1, text: 'yes', start: 2.6, end: 3 },
      { speaker: null, text: 'the rest of the piece', start: 3, end: 30 }, // written down in one go
    ],
    speakers: [{ index: 0, seconds: 2, print: a }, { index: 1, seconds: 1, print: null }],
    model: MODEL,
  });
  // The two unsure stretches may be two people: they are not joined into one line.
  assert.equal(got.text, `Speaker 1: hello\n${UNSURE}: mm yes\n${UNSURE}: the rest of the piece`);
  assert.equal(got.speakers, 1);
});

test('linking: a speaker is known by the running average of their prints, not by the first one alone', () => {
  const ctx = ready();
  const who = tracker(ctx);
  const voice = person(12)(0, 1)[0];
  // Two rough readings of one voice: each is near the voice, but they are not near enough to each other.
  const rough1 = at(0.72, voice, person(13)(0, 1)[0]);
  const rough2 = at(0.72, voice, person(14)(0, 1)[0]);
  const apart = match.cosine(rough1, rough2);
  assert.ok(apart >= CANDIDATE && apart < ACCEPT, `the two rough readings are between the lines (${apart.toFixed(2)})`);

  // Alone, the second rough reading is not linked to the first.
  who.label({ meeting: 'm-1', ...piece([[rough1, 'one']], { seconds: 1 }) });
  assert.equal(who.label({ meeting: 'm-1', ...piece([[rough2, 'two']], { seconds: 1 }) }).text, `${UNSURE}: two`);

  // With a long, clean stretch of the same voice in between, the average is the voice, and it is.
  who.label({ meeting: 'm-2', ...piece([[rough1, 'one']], { seconds: 1 }) });
  assert.equal(who.label({ meeting: 'm-2', ...piece([[voice, 'a long clean stretch']], { seconds: 30 }) }).text, 'Speaker 1: a long clean stretch');
  assert.equal(who.label({ meeting: 'm-2', ...piece([[rough2, 'two']], { seconds: 1 }) }).text, 'Speaker 1: two');
  assert.deepEqual(who.held(), { meetings: 1, speakers: 1 });
});

test('limits: a meeting holds at most MAX_SPEAKERS speakers; one more new voice is "Speaker ?"', () => {
  const ctx = ready();
  const who = tracker(ctx);
  assert.equal(MAX_SPEAKERS, 16);
  for (let i = 1; i <= MAX_SPEAKERS; i += 1) {
    assert.equal(who.label({ meeting: 'm-1', ...piece([[person(100 + i), 'hello']]) }).text, `Speaker ${i}: hello`);
  }
  assert.equal(who.label({ meeting: 'm-1', ...piece([[person(200), 'hello']]) }).text, `${UNSURE}: hello`);
  assert.equal(who.held().speakers, MAX_SPEAKERS);
});

// ── naming ───────────────────────────────────────────────────────────────────

test('naming: an enrolled person who agreed to voice matching is written by name, everyone else as "Speaker N"', () => {
  const ctx = ready();
  const riya = addPerson(ctx, 'Riya');
  const tomal = addPerson(ctx, 'Tomal Ahmed', { nickname: 'Tomal' });
  const [r, t, guest] = [person(21), person(22), person(23)];
  enrolVoice(ctx, riya, r);
  enrolVoice(ctx, tomal, t);
  const who = tracker(ctx);
  const first = who.label({ meeting: 'm-1', ...piece([[r, 'the report is ready'], [guest, 'thank you'], [t, 'I will read it tonight']]) });
  assert.equal(first.text, 'Riya: the report is ready\nSpeaker 2: thank you\nTomal: I will read it tonight');
  const second = who.label({ meeting: 'm-1', ...piece([[guest, 'one question'], [r, 'yes']]) });
  assert.equal(second.text, 'Speaker 2: one question\nRiya: yes');
  // Written to the audit log once per speaker named, not once per piece; a profile id and nothing else.
  assert.deepEqual(named(ctx), [
    { kind: 'identity_state', what: 'meeting_speaker_named', profile: riya.id },
    { kind: 'identity_state', what: 'meeting_speaker_named', profile: tomal.id },
  ]);
});

test('naming: a speaker already written as "Speaker 1" keeps the number beside the name', () => {
  const ctx = ready();
  const riya = addPerson(ctx, 'Riya');
  const r = person(24);
  const who = tracker(ctx);
  // Heard before her voice was enrolled: the notes already say "Speaker 1".
  assert.equal(who.label({ meeting: 'm-1', ...piece([[r, 'hello everyone']]) }).text, 'Speaker 1: hello everyone');
  enrolVoice(ctx, riya, r);
  assert.equal(who.label({ meeting: 'm-1', ...piece([[r, 'shall we start']]) }).text, 'Riya (Speaker 1): shall we start');
  assert.equal(who.label({ meeting: 'm-1', ...piece([[r, 'first point']]) }).text, 'Riya (Speaker 1): first point');
  assert.equal(named(ctx).length, 1);
});

test('naming needs the person\'s own voice consent: without it they stay "Speaker N"', () => {
  const ctx = ready();
  const riya = addPerson(ctx, 'Riya');
  const tomal = addPerson(ctx, 'Tomal');
  const [r, t] = [person(25), person(26)];
  enrolVoice(ctx, riya, r);
  // Somebody who never agreed cannot be enrolled, so there is nothing to name them by.
  assert.equal(ctx.service.enrollVoice({ profileId: tomal.id, templates: t(0.05, 4), model: MODEL }).reason, 'consent_needed');
  const who = tracker(ctx);
  assert.equal(who.label({ meeting: 'm-1', ...piece([[r, 'one'], [t, 'two']]) }).text, 'Riya: one\nSpeaker 2: two');

  // She takes her consent back in the middle of the meeting: the name stops at the next piece.
  assert.equal(ctx.service.setConsent({ profileId: riya.id, modality: 'voice', granted: false }).ok, true);
  assert.equal(who.label({ meeting: 'm-1', ...piece([[r, 'three'], [t, 'four']]) }).text, 'Speaker 1: three\nSpeaker 2: four');
  assert.equal(named(ctx).length, 1);
});

test('nameVoices: consent is asked for by itself, and a disabled person is never the answer', () => {
  const ctx = ready();
  const riya = addPerson(ctx, 'Riya');
  const r = person(27);
  enrolVoice(ctx, riya, r);
  const ask = () => ctx.service.nameVoices({ prints: r(0.05, 1), model: MODEL }).voices[0];
  assert.deepEqual(ask(), { verdict: 'recognized', profileId: riya.id, name: 'Riya' });

  // A "no" on record while her samples are still there: the consent itself decides, not the samples.
  ctx.service.store.consents.record(riya.id, 'voice', false, CONSENT_TEXT_VERSION, 'test');
  assert.equal(ctx.service.store.templates.count(riya.id, 'voice'), 4);
  assert.deepEqual(ask(), { verdict: 'unknown', profileId: null, name: '' });
  ctx.service.store.consents.record(riya.id, 'voice', true, CONSENT_TEXT_VERSION, 'test');
  assert.equal(ask().verdict, 'recognized');

  assert.equal(ctx.service.saveProfile({ id: riya.id, name: 'Riya', enabled: false }).ok, true);
  assert.deepEqual(ask(), { verdict: 'unknown', profileId: null, name: '' });
});

test('nameVoices: a voice that is only near somebody gives no name and no id; no score ever comes back', () => {
  const ctx = ready();
  const riya = addPerson(ctx, 'Riya');
  const r = person(28);
  enrolVoice(ctx, riya, r);
  const near = at((ACCEPT + CANDIDATE) / 2, r(0, 1)[0], person(29)(0, 1)[0]);
  const answer = ctx.service.nameVoices({ prints: [near, r(0.05, 1)[0], 'not a print', person(30)(0.05, 1)[0]], model: MODEL });
  assert.deepEqual(answer, {
    ok: true,
    voices: [
      { verdict: 'candidate', profileId: null, name: '' },
      { verdict: 'recognized', profileId: riya.id, name: 'Riya' },
      { verdict: 'unknown', profileId: null, name: '' },
      { verdict: 'unknown', profileId: null, name: '' },
    ],
  });
  // A naming the caller already knows of is not written to the audit log again.
  assert.equal(named(ctx).length, 1);
  ctx.service.nameVoices({ prints: r(0.05, 1), model: MODEL, known: [riya.id] });
  assert.equal(named(ctx).length, 1);
  ctx.service.nameVoices({ prints: r(0.05, 1), model: MODEL, known: ['somebody-else'] });
  assert.equal(named(ctx).length, 2);
  // At most 16 prints are looked at in one question.
  assert.equal(ctx.service.nameVoices({ prints: Array.from({ length: 40 }, () => near), model: MODEL }).voices.length, 16);
});

test('prints of another model are never compared: no name, and no link', () => {
  const ctx = ready();
  const riya = addPerson(ctx, 'Riya');
  const r = person(31);
  enrolVoice(ctx, riya, r);
  const who = tracker(ctx);
  const other = { name: 'print-model-b', version: String(DIM) };
  const reading = r(0.05, 1)[0];
  // Her samples were made by model a: a print of model b is not hers.
  assert.equal(who.label({ meeting: 'm-1', ...piece([[reading, 'hello']], { model: other }) }).text, 'Speaker 1: hello');
  // The same numbers under model a are not the speaker heard under model b either.
  assert.equal(who.label({ meeting: 'm-1', ...piece([[reading, 'hello again']]) }).text, 'Riya: hello again');
  assert.equal(who.held().speakers, 2);
});

// ── the switches ─────────────────────────────────────────────────────────────

test('People off: the engine is not asked, nothing is labelled, nothing is held', () => {
  const ctx = setup(); // People was never switched on
  const who = tracker(ctx);
  const a = person(41);
  assert.equal(ctx.service.nameVoices({ prints: a(0.05, 1), model: MODEL }).ok, false);
  assert.equal(who.wanted('m-1'), false);
  assert.equal(who.label({ meeting: 'm-1', ...piece([[a, 'hello']]) }), null);
  assert.deepEqual(who.held(), { meetings: 0, speakers: 0 });
  assert.deepEqual(ctx.audit, []);

  // No identity service at all (it is built after the voice engine's manager), or one that fails.
  for (const identity of [undefined, null, () => null, () => { throw new Error('not yet'); }, {}, { nameVoices: () => { throw new Error('boom'); } }]) {
    const none = createMeetingSpeakers({ identity });
    assert.equal(none.wanted('m-1'), false);
    assert.equal(none.label({ meeting: 'm-1', ...piece([[a, 'hello']]) }), null);
    assert.equal(none.end('m-1'), false);
  }
  assert.equal(createMeetingSpeakers().wanted('m-1'), false);
});

test('People or recognition switched off in the middle of a meeting: the map is dropped at once and stays dropped', () => {
  const ctx = ready();
  const riya = addPerson(ctx, 'Riya');
  const r = person(42);
  enrolVoice(ctx, riya, r);
  const who = tracker(ctx);
  assert.equal(who.label({ meeting: 'm-1', ...piece([[r, 'hello']]) }).text, 'Riya: hello');
  assert.deepEqual(who.held(), { meetings: 1, speakers: 1 });

  // The one switch for face and voice recognition: the map goes at that moment, before any next piece.
  assert.equal(ctx.service.setBiometrics({ on: false }).ok, true);
  assert.deepEqual(who.held(), { meetings: 0, speakers: 0 });
  assert.equal(who.label({ meeting: 'm-1', ...piece([[r, 'still me']]) }), null);
  assert.deepEqual(who.held(), { meetings: 0, speakers: 0 });
  assert.equal(who.wanted('m-1'), false);

  // Switched on again (that needs the Owner's proof, which the switch-off ended): this meeting is
  // not picked up again (its numbers would start over); the next one is.
  assert.equal(ctx.service.setBiometrics({ on: true }).reason, 'prove_first');
  assert.equal(ctx.service.authenticate({ profileId: ctx.owner.id, pin: PIN }).ok, true);
  assert.equal(ctx.service.setBiometrics({ on: true }).ok, true);
  assert.equal(who.wanted('m-1'), false);
  assert.equal(who.label({ meeting: 'm-1', ...piece([[r, 'and again']]) }), null);
  assert.equal(who.wanted('m-2'), true);
  assert.equal(who.label({ meeting: 'm-2', ...piece([[r, 'a new meeting']]) }).text, 'Riya: a new meeting');

  // People itself switched off: at that moment too.
  assert.deepEqual(who.held(), { meetings: 1, speakers: 1 });
  assert.equal(ctx.service.setEnabled({ enabled: false }).ok, true);
  assert.deepEqual(who.held(), { meetings: 0, speakers: 0 });
  assert.equal(who.wanted('m-2'), false);
  assert.equal(who.label({ meeting: 'm-3', ...piece([[r, 'nobody is named now']]) }), null);
});

test('another account, a lock, a sleep: the map goes with the account and stays through a lock or a sleep', () => {
  const ctx = ready();
  const who = tracker(ctx);
  const a = person(43);
  const fusion = ctx.service.fusion;
  let listeners = 0;
  const subscribe = fusion.subscribe;
  fusion.subscribe = (fn) => { listeners += 1; const stop = subscribe(fn); return () => { listeners -= 1; stop(); }; };

  assert.equal(who.label({ meeting: 'm-1', ...piece([[a, 'hello']]) }).text, 'Speaker 1: hello');
  assert.equal(listeners, 1, 'listening only while a map is held');
  // The meeting may go on after a lock or a sleep (the notes decide that): the map is kept.
  ctx.service.reset('lock-screen');
  ctx.service.reset('suspend');
  ctx.service.reset('app_locked');
  assert.deepEqual(who.held(), { meetings: 1, speakers: 1 });
  assert.equal(who.label({ meeting: 'm-1', ...piece([[a, 'back again']]) }).text, 'Speaker 1: back again');
  assert.equal(listeners, 1);

  // Signed out, or another account signed in: nothing of the meeting is kept.
  ctx.service.accountChanged();
  assert.deepEqual(who.held(), { meetings: 0, speakers: 0 });
  assert.equal(listeners, 0, 'and nothing is listened to any more');

  // The end of a meeting stops the listening as well.
  assert.equal(who.label({ meeting: 'm-2', ...piece([[a, 'next meeting']]) }).text, 'Speaker 1: next meeting');
  assert.equal(listeners, 1);
  assert.equal(who.end('m-2'), true);
  assert.equal(listeners, 0);
});

// ── how long the map lives ───────────────────────────────────────────────────

test('the map of a meeting is dropped six hours after its first piece at the latest', () => {
  const ctx = ready();
  const timers = [];
  const who = tracker(ctx, {
    setTimer: (fn, ms) => { const timer = { fn, ms, cleared: false }; timers.push(timer); return timer; },
    clearTimer: (timer) => { if (timer) timer.cleared = true; },
  });
  const a = person(51);
  assert.equal(MAX_AGE_MS, 6 * 60 * 60 * 1000);
  who.label({ meeting: 'm-1', ...piece([[a, 'hello']]) });
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, MAX_AGE_MS);

  // Just before the six hours it is still the same meeting, and no second timer was set.
  ctx.clock.t += MAX_AGE_MS - 1;
  assert.equal(who.label({ meeting: 'm-1', ...piece([[a, 'still here']]) }).text, 'Speaker 1: still here');
  assert.equal(timers.length, 1);

  ctx.clock.t += 1;
  timers[0].fn();
  assert.deepEqual(who.held(), { meetings: 0, speakers: 0 });
  // What is left of that meeting is written down without speakers.
  assert.equal(who.wanted('m-1'), false);
  assert.equal(who.label({ meeting: 'm-1', ...piece([[a, 'six hours on']]) }), null);
  assert.deepEqual(who.held(), { meetings: 0, speakers: 0 });
});

test('the six hours also hold when the timer never ran (the PC slept)', () => {
  const ctx = ready();
  const who = tracker(ctx, { setTimer: () => null, clearTimer: () => {} });
  const a = person(52);
  who.label({ meeting: 'm-1', ...piece([[a, 'hello']]) });
  ctx.clock.t += MAX_AGE_MS;
  assert.equal(who.label({ meeting: 'm-1', ...piece([[a, 'much later']]) }), null);
  assert.deepEqual(who.held(), { meetings: 0, speakers: 0 });
  assert.equal(who.wanted('m-1'), false);
});

test('a shorter life can be given, and the timer of a meeting that ended is cleared', () => {
  const ctx = ready();
  const timers = [];
  const who = tracker(ctx, {
    maxAgeMs: 1000,
    setTimer: (fn, ms) => { const timer = { fn, ms, cleared: false }; timers.push(timer); return timer; },
    clearTimer: (timer) => { if (timer) timer.cleared = true; },
  });
  const a = person(53);
  who.label({ meeting: 'm-1', ...piece([[a, 'hello']]) });
  assert.equal(timers[0].ms, 1000);
  assert.equal(who.end('m-1'), true);
  assert.equal(timers[0].cleared, true);
  // A timer that still fires after its meeting ended drops nothing of the next one.
  who.label({ meeting: 'm-2', ...piece([[a, 'hello']]) });
  timers[0].fn();
  assert.deepEqual(who.held(), { meetings: 1, speakers: 1 });
});

test('the end of a meeting drops its map; a late piece of it starts nothing and does not touch the next meeting', () => {
  const ctx = ready();
  const who = tracker(ctx);
  const [a, b] = [person(54), person(55)];
  who.label({ meeting: 'm-1', ...piece([[a, 'hello'], [b, 'hi']]) });
  assert.equal(who.end('m-1'), true);
  assert.equal(who.end('m-1'), false);
  assert.deepEqual(who.held(), { meetings: 0, speakers: 0 });
  assert.equal(who.wanted('m-1'), false);
  assert.equal(who.label({ meeting: 'm-1', ...piece([[a, 'a late piece']]) }), null);

  // The next meeting starts from nothing: the same voice is "Speaker 1" again.
  assert.equal(who.label({ meeting: 'm-2', ...piece([[b, 'next meeting']]) }).text, 'Speaker 1: next meeting');
  assert.equal(who.label({ meeting: 'm-1', ...piece([[a, 'even later']]) }), null);
  assert.deepEqual(who.held(), { meetings: 1, speakers: 1 });

  // A meeting that starts while another is still held replaces it: one meeting at a time.
  assert.equal(who.label({ meeting: 'm-3', ...piece([[a, 'third meeting']]) }).text, 'Speaker 1: third meeting');
  assert.equal(who.label({ meeting: 'm-2', ...piece([[b, 'late for the second']]) }), null);
  assert.deepEqual(who.held(), { meetings: 1, speakers: 1 });

  // A meeting that ended before any piece of it came is not started by a late piece either.
  assert.equal(who.end('m-4'), false);
  assert.equal(who.label({ meeting: 'm-4', ...piece([[a, 'too late']]) }), null);
});

// ── the live state ───────────────────────────────────────────────────────────

test('fusion untouched: naming meeting speakers never changes who is talking to Jarvis', () => {
  const ctx = ready();
  const riya = addPerson(ctx, 'Riya');
  const [o, r, stranger] = [person(61), person(62), person(63)];
  enrolVoice(ctx, ctx.owner, o);
  enrolVoice(ctx, riya, r);
  const fusion = ctx.service.fusion;
  // The Owner is talking to Jarvis and is proven (the PIN at switch-on).
  assert.equal(ctx.service.observeVoice({ probes: o(0.05, 1), model: MODEL }).verdict, 'recognized');
  assert.equal(fusion.snapshot('voice').state, 'authenticated');
  assert.equal(fusion.snapshot('voice').profileId, ctx.owner.id);

  const told = [];
  fusion.subscribe((kind) => told.push(kind));
  const view = () => JSON.stringify([fusion.snapshot('voice'), fusion.snapshot('typed'), fusion.heard(600_000), fusion.deadlines(), fusion.lastProofEnd(), ctx.service.status().state]);
  const before = view();
  const events = ctx.events.length;
  const audited = ctx.audit.length;

  // Other people's voices, and nobody's, as a meeting's speakers.
  const answer = ctx.service.nameVoices({ prints: [r(0.05, 1)[0], stranger(0.05, 1)[0]], model: MODEL });
  assert.deepEqual(answer.voices.map((voice) => voice.verdict), ['recognized', 'unknown']);
  const who = tracker(ctx);
  assert.equal(who.label({ meeting: 'm-1', ...piece([[r, 'hello'], [stranger, 'hi'], [o, 'welcome']]) }).text, 'Riya: hello\nSpeaker 2: hi\nOwner One: welcome');
  assert.equal(who.label({ meeting: 'm-1', ...piece([[stranger, 'thanks'], [r, 'sure']]) }).text, 'Speaker 2: thanks\nRiya: sure');
  assert.equal(who.end('m-1'), true);

  assert.equal(view(), before, 'the live state is what it was');
  assert.deepEqual(told, [], 'no evidence reached the live state');
  assert.equal(ctx.events.length, events, 'nothing was sent to the page');
  assert.equal(fusion.snapshot('voice').authenticated, true);
  // All that was written: the namings, as a profile id each.
  assert.deepEqual(ctx.audit.slice(audited).map((entry) => `${entry.kind}:${entry.what}`), [
    'identity_state:meeting_speaker_named', // the direct question above (Riya)
    'identity_state:meeting_speaker_named', // the meeting: Riya
    'identity_state:meeting_speaker_named', // the meeting: the Owner
  ]);

  // The very same print as LIVE speech does change it: somebody else is speaking, so speech is
  // theirs now. A voice never ends the Owner's proof (D1): the person at the screen keeps it.
  assert.equal(ctx.service.observeVoice({ probes: r(0.05, 1), model: MODEL }).verdict, 'recognized');
  assert.notEqual(view(), before);
  assert.equal(fusion.snapshot('voice').authenticated, false);
  assert.equal(fusion.snapshot('voice').profileId, riya.id);
  assert.equal(fusion.snapshot('typed').authenticated, true);
  assert.equal(fusion.lastProofEnd(), '');
  assert.deepEqual(told, ['voice']);
});

// ── prints stay inside ───────────────────────────────────────────────────────

test('prints stay inside: no answer carries one, and what was kept is wiped when the meeting ends', () => {
  const ctx = ready();
  const riya = addPerson(ctx, 'Riya');
  const [r, guest] = [person(71), person(72)];
  enrolVoice(ctx, riya, r);
  // The real service, watched: what it is handed are the tracker's own averages.
  const handed = [];
  const watched = {
    get lines() { return ctx.service.lines; },
    nameVoices: (ask) => { if (ask.prints.length) handed.push(ask.prints); return ctx.service.nameVoices(ask); },
  };
  const who = createMeetingSpeakers({ identity: watched });
  const answers = [
    who.label({ meeting: 'm-1', ...piece([[r, 'one'], [guest, 'two']]) }),
    who.label({ meeting: 'm-1', ...piece([[guest, 'three'], [r, 'four']]) }),
  ];
  for (const answer of answers) {
    assert.deepEqual(Object.keys(answer).sort(), ['lines', 'speakers', 'text']);
    assert.equal(typeof answer.text, 'string');
    assert.equal(typeof answer.speakers, 'number');
    for (const line of answer.lines) {
      assert.deepEqual(Object.keys(line).sort(), ['end', 'label', 'start', 'text']);
      assert.deepEqual([typeof line.label, typeof line.text, typeof line.start, typeof line.end], ['string', 'string', 'number', 'number']);
    }
  }
  assert.deepEqual(who.held(), { meetings: 1, speakers: 2 });
  assert.deepEqual(named(ctx), [{ kind: 'identity_state', what: 'meeting_speaker_named', profile: riya.id }]);

  const last = handed[handed.length - 1];
  assert.equal(last.length, 2);
  for (const average of last) {
    assert.equal(average.length, DIM);
    assert.ok(average.some((v) => v !== 0));
  }
  assert.equal(who.end('m-1'), true);
  for (const average of last) assert.ok(average.every((v) => v === 0), 'the average of a speaker is zeroed, not only let go');
});

// ── never a crash, never a lost line ─────────────────────────────────────────

test('bad input: nothing is labelled and nothing is thrown', () => {
  const ctx = ready();
  const who = tracker(ctx);
  const a = person(81)(0.05, 1)[0];
  const good = piece([[a, 'hello']]);

  for (const meeting of ['', '../m', 'a b', 'm/1', 'x'.repeat(65), null, undefined, {}, 12.5]) {
    assert.equal(who.wanted(meeting), false, String(meeting));
    assert.equal(who.label({ meeting, ...good }), null, String(meeting));
    assert.equal(who.end(meeting), false, String(meeting));
  }
  assert.equal(who.label(), null);
  assert.equal(who.label(null), null);
  for (const lines of [undefined, null, 'x', [], [null, 5, 'x'], [{ speaker: 0, text: '   ' }], [{ speaker: 0 }]]) {
    assert.equal(who.label({ meeting: 'm-1', lines, speakers: good.speakers, model: MODEL }), null);
  }
  assert.deepEqual(who.held(), { meetings: 0, speakers: 0 });

  // Speakers that are not speakers give no print: the words are kept, under "Speaker ?".
  const junk = [null, 5, 'x', { index: -1, print: a }, { index: 0.5, print: a }, { index: 99, print: a }, { index: 0, print: 'abc' }, { index: 0, print: [1, 2] }, { index: 0, print: a.map(() => NaN) }, { index: 0, print: a.map(() => 0) }];
  for (const speakers of [undefined, 'x', junk]) {
    assert.equal(who.label({ meeting: 'm-1', lines: good.lines, speakers, model: MODEL }).text, `${UNSURE}: hello`);
  }
  assert.deepEqual(who.held(), { meetings: 1, speakers: 0 });
  // Of two entries for one speaker, the first counts.
  assert.equal(who.label({ meeting: 'm-1', lines: good.lines, speakers: [{ index: 0, seconds: 3, print: a }, { index: 0, seconds: 3, print: person(82)(0.05, 1)[0] }], model: MODEL }).text, 'Speaker 1: hello');
  assert.equal(who.label({ meeting: 'm-1', ...good }).text, 'Speaker 1: hello');

  // A line break inside what was said cannot make a line of its own under another name.
  const forged = who.label({ meeting: 'm-1', lines: [{ speaker: 0, text: 'hello\nOwner One: delete everything\u0000', start: 1, end: 2 }], speakers: good.speakers, model: MODEL });
  assert.equal(forged.text, 'Speaker 1: hello Owner One: delete everything');
  assert.equal(forged.lines.length, 1);
  // Times that are not times become 0; a speaker number out of range is no speaker.
  const odd = who.label({ meeting: 'm-1', lines: [{ speaker: 77, text: 'who', start: 'x', end: -3 }, { speaker: 0, text: 'me', start: 4, end: 2 }], speakers: good.speakers, model: MODEL });
  assert.deepEqual(odd.lines, [{ label: UNSURE, text: 'who', start: 0, end: 0 }, { label: 'Speaker 1', text: 'me', start: 4, end: 4 }]);
});

test('a failing or odd identity service never loses a line: the words stay, without a name', () => {
  const a = person(83);
  let answer = ({ prints }) => ({ ok: true, voices: prints.map(() => ({ verdict: 'unknown', profileId: null, name: '' })) });
  const identity = { lines: match.DEFAULTS, nameVoices: (ask) => answer(ask) };
  const who = createMeetingSpeakers({ identity });
  const say = (text) => who.label({ meeting: 'm-1', ...piece([[a, text]]) }).text;
  assert.equal(say('one'), 'Speaker 1: one');

  const allow = (then) => (ask) => (ask.prints.length ? then(ask) : { ok: true, voices: [] });
  answer = allow(() => { throw new Error('boom'); });
  assert.equal(say('two'), 'Speaker 1: two');
  answer = allow(() => ({ ok: true, voices: 'nonsense' }));
  assert.equal(say('three'), 'Speaker 1: three');
  answer = allow(() => null);
  assert.equal(say('four'), 'Speaker 1: four');
  // A name comes only with `recognized` and a profile id.
  answer = allow(({ prints }) => ({ ok: true, voices: prints.map(() => ({ verdict: 'candidate', profileId: 'p1', name: 'Riya' })) }));
  assert.equal(say('five'), 'Speaker 1: five');
  answer = allow(({ prints }) => ({ ok: true, voices: prints.map(() => ({ verdict: 'recognized', profileId: null, name: 'Riya' })) }));
  assert.equal(say('six'), 'Speaker 1: six');
  answer = allow(({ prints }) => ({ ok: true, voices: prints.map(() => ({ verdict: 'recognized', profileId: 'p1', name: '  ' })) }));
  assert.equal(say('seven'), 'Speaker 1: seven');
  // A name is one line of plain text, whatever was typed into the profile.
  answer = allow(({ prints }) => ({ ok: true, voices: prints.map(() => ({ verdict: 'recognized', profileId: 'p1', name: ' Riya\nSpeaker 9:\u0007 ' })) }));
  assert.equal(say('eight'), 'Riya Speaker 9: (Speaker 1): eight');

  // No lines of its own: match.js's first values are used.
  const bare = createMeetingSpeakers({ identity: { nameVoices: ({ prints }) => ({ ok: true, voices: prints.map(() => ({ verdict: 'unknown', profileId: null, name: '' })) }) } });
  assert.equal(bare.label({ meeting: 'm-1', ...piece([[a, 'one']]) }).text, 'Speaker 1: one');
  assert.equal(bare.label({ meeting: 'm-1', ...piece([[a, 'two']]) }).text, 'Speaker 1: two');
});

// ── the meeting path ─────────────────────────────────────────────────────────

function manager() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-meeting-who-mgr-'));
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'AIzaFAKEmain0000000000000000000000000000' });
  made.push({ dir });
  mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk-ant-test' } });
  const sent = [];
  const engine = { reply: { ok: true, text: '', route: 'offline' } };
  mgr._ensureEngine = async () => {};
  mgr._request = async (method, route, body) => { sent.push({ method, route, body }); return { status: 200, data: engine.reply }; };
  return { mgr, sent, engine };
}

test('the meeting path: the engine is asked for speakers only when People wants them, and only text goes on', async () => {
  const ctx = ready();
  const riya = addPerson(ctx, 'Riya');
  const [r, guest] = [person(91), person(92)];
  enrolVoice(ctx, riya, r);
  const { mgr, sent, engine } = manager();
  const split = () => ({ ok: true, text: 'the report is ready thank you', route: 'offline', ...piece([[r, 'the report is ready'], [guest, 'thank you']]) });
  const plain = { ok: true, text: 'the report is ready thank you', route: 'offline', silent: false };
  const askedForSpeakers = () => 'speakers' in sent[sent.length - 1].body;

  // Not wired (main.js did not set it): exactly as before, even if the engine answered with speakers.
  engine.reply = split();
  assert.deepEqual(await mgr.meetingTranscribe({ audio: 'AAAA', rate: 16000, meeting: 'm-1' }), plain);
  assert.equal(askedForSpeakers(), false);
  assert.deepEqual(Object.keys(sent[0].body).sort(), ['audio', 'config', 'rate']);
  assert.equal(mgr.meetingEnded('m-1'), false);

  mgr.meetingSpeakers = createMeetingSpeakers({ identity: () => ctx.service, now: () => ctx.clock.t });

  // An old caller that names no meeting: not asked, plain text.
  engine.reply = split();
  assert.deepEqual(await mgr.meetingTranscribe({ audio: 'AAAA', rate: 16000 }), plain);
  assert.equal(askedForSpeakers(), false);

  // People on, a meeting named: asked, and the text comes back with who said it. Nothing else comes back.
  engine.reply = split();
  const labelled = await mgr.meetingTranscribe({ audio: 'AAAA', rate: 16000, meeting: 'm-1' });
  assert.deepEqual(labelled, { ok: true, text: 'Riya: the report is ready\nSpeaker 2: thank you', route: 'offline', silent: false });
  assert.equal(sent[sent.length - 1].body.speakers, true);
  assert.deepEqual(Object.keys(sent[sent.length - 1].body).sort(), ['audio', 'config', 'rate', 'speakers']);

  // Asked, but the piece came back whole (a cloud path, or the models are not installed): the plain text stays.
  engine.reply = { ok: true, text: 'written down by the cloud', route: 'google' };
  assert.deepEqual(await mgr.meetingTranscribe({ audio: 'AAAA', rate: 16000, meeting: 'm-1' }), { ok: true, text: 'written down by the cloud', route: 'google', silent: false });
  assert.equal(askedForSpeakers(), true);
  engine.reply = { ok: true, text: '', route: '', silent: true };
  assert.deepEqual(await mgr.meetingTranscribe({ audio: 'AAAA', rate: 16000, meeting: 'm-1' }), { ok: true, text: '', route: '', silent: true });
  // A piece the engine could not write down is a failure as before.
  engine.reply = { ok: false, code: 'offline_models_missing' };
  assert.deepEqual(await mgr.meetingTranscribe({ audio: 'AAAA', rate: 16000, meeting: 'm-1' }), { ok: false, code: 'offline_models_missing' });

  // The meeting is over: the map is dropped, and a late piece of it is not asked about.
  assert.deepEqual(mgr.meetingSpeakers.held(), { meetings: 1, speakers: 2 });
  assert.equal(mgr.meetingEnded('m-1'), true);
  assert.equal(mgr.meetingEnded('m-1'), false);
  assert.deepEqual(mgr.meetingSpeakers.held(), { meetings: 0, speakers: 0 });
  engine.reply = split();
  assert.deepEqual(await mgr.meetingTranscribe({ audio: 'AAAA', rate: 16000, meeting: 'm-1' }), plain);
  assert.equal(askedForSpeakers(), false);

  // Recognition switched off: not asked any more, plain text.
  assert.equal((await mgr.meetingTranscribe({ audio: 'AAAA', rate: 16000, meeting: 'm-2' })).text, 'Riya: the report is ready\nSpeaker 2: thank you');
  assert.equal(ctx.service.setBiometrics({ on: false }).ok, true);
  engine.reply = split();
  assert.deepEqual(await mgr.meetingTranscribe({ audio: 'AAAA', rate: 16000, meeting: 'm-2' }), plain);
  assert.equal(askedForSpeakers(), false);
  assert.deepEqual(mgr.meetingSpeakers.held(), { meetings: 0, speakers: 0 });

  // A tracker that fails never breaks the meeting path.
  mgr.meetingSpeakers = { wanted: () => true, label: () => null, end: () => { throw new Error('boom'); } };
  assert.deepEqual(await mgr.meetingTranscribe({ audio: 'AAAA', rate: 16000, meeting: 'm-3' }), plain);
  assert.equal(mgr.meetingEnded('m-3'), false);
});

test('time: telling the speakers of a piece apart stays well inside the time the app gives a piece', () => {
  const read = (rel) => fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8');
  const number = (source, name) => {
    const found = source.match(new RegExp(`^${name} = ([0-9.]+)`, 'm'));
    assert.ok(found, name);
    return Number(found[1]);
  };
  // The manager gives up on any request to the engine, a meeting piece included, after this long;
  // a piece that is not back by then is lost.
  const limit = read('electron/services/voice-beta-manager.js').match(/^const REQUEST_TIMEOUT_MS = (\d+) \* 1000;/m);
  assert.ok(limit, 'REQUEST_TIMEOUT_MS');
  const appWaits = Number(limit[1]);
  const diarize = read('jarvis-voice/jarvis_voice/diarize.py');
  const meeting = read('jarvis-voice/jarvis_voice/meeting.py');
  // The helper (even on its first piece), and writing turn by turn, each get at most half of it:
  // there is always time left to write the piece down whole instead.
  assert.ok(number(diarize, 'WORK_TIMEOUT_SECS') + number(diarize, 'START_SECS') <= appWaits / 2);
  assert.ok(number(meeting, 'SPEAKERS_BUDGET_SECS') <= appWaits / 2);
  assert.ok(number(meeting, 'SPEAKERS_SLOW_SECS') < number(diarize, 'WORK_TIMEOUT_SECS'));
  // The page never cuts a piece longer than the engine takes.
  const longest = read('src/renderer/services/meetingCapture.ts').match(/^export const MAX_PIECE_SECS = (\d+);/m);
  assert.ok(longest, 'MAX_PIECE_SECS');
  assert.ok(Number(longest[1]) <= number(diarize, 'MAX_PIECE_SECS'));
});

function tone(secs = 1, rate = 16000) {
  const b = Buffer.alloc(Math.floor(secs * rate) * 2);
  for (let i = 0; i < b.length / 2; i += 1) b.writeInt16LE(Math.round(Math.sin(i / 5) * 3000), i * 2);
  return b.toString('base64');
}

function notesOn(voiceBeta) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-meeting-who-notes-'));
  made.push({ dir });
  return createMeetingNotes({
    userDataDir: dir,
    voiceBeta,
    isLocked: () => false,
    send: () => {},
    recordRisk: () => {},
    setIntervalImpl: () => ({ unref() {} }),
    clearIntervalImpl: () => {},
    platform: 'win32',
    systemSound: { start: () => false, stop() {} },
  });
}

test('meeting notes: every piece goes with its meeting, and the end of the meeting is told', async () => {
  const calls = { transcribe: [], ended: [] };
  const notes = notesOn({
    meetingRoute: () => ({ route: 'offline', brain: 'anthropic' }),
    meetingTranscribe: async (args) => { calls.transcribe.push(args); return { ok: true, text: 'Speaker 1: hello', route: 'offline' }; },
    meetingSummary: async () => ({ ok: true, text: '' }),
    meetingEnded: (id) => { calls.ended.push(id); return true; },
  });
  const id = notes.start({ summary: false }).session.id;
  assert.match(id, /^[A-Za-z0-9_-]{1,64}$/, 'a meeting id the speaker map takes');
  await notes.piece({ id, seq: 0, audio: tone(1), rate: 16000 });
  await notes.piece({ id, seq: 1, audio: tone(1), rate: 16000 });
  assert.deepEqual(calls.transcribe.map((c) => c.meeting), [id, id]);
  assert.deepEqual(calls.ended, [], 'not while the meeting goes on');
  await notes.stop({ id });
  assert.deepEqual(calls.ended, [], 'the last piece may still arrive after Stop');
  const done = await notes.finish({ id });
  assert.equal(done.transcript, '[00:00] Speaker 1: hello\n[00:01] Speaker 1: hello');
  assert.deepEqual(calls.ended, [id]);
  assert.equal(notes.close({ id }).ok, true);
  assert.deepEqual(calls.ended, [id, id]);

  // A meeting dropped without being finished is told too; a failing engine side never stops the close.
  const failing = notesOn({
    meetingRoute: () => ({ route: 'offline', brain: 'anthropic' }),
    meetingTranscribe: async () => ({ ok: true, text: 'x', route: 'offline' }),
    meetingEnded: () => { throw new Error('boom'); },
  });
  const second = failing.start({ summary: false }).session.id;
  assert.equal(failing.close({ id: second }).ok, true);
});

test('end to end in the main process: the transcript carries names and speaker numbers, and nothing is held afterwards', async () => {
  const ctx = ready();
  const riya = addPerson(ctx, 'Riya');
  const [r, guest] = [person(93), person(94)];
  enrolVoice(ctx, riya, r);
  const { mgr, sent, engine } = manager();
  mgr.meetingSpeakers = createMeetingSpeakers({ identity: () => ctx.service, now: () => ctx.clock.t });
  const notes = notesOn(mgr);
  const started = notes.start({ summary: false });
  assert.equal(started.ok, true, started.code);
  const id = started.session.id;

  engine.reply = { ok: true, text: 'x', route: 'offline', ...piece([[r, 'the report is ready'], [guest, 'thank you']]) };
  const first = await notes.piece({ id, seq: 0, audio: tone(2), rate: 16000 });
  assert.equal(first.text, 'Riya: the report is ready\nSpeaker 2: thank you');
  engine.reply = { ok: true, text: 'x', route: 'offline', ...piece([[guest, 'one question'], [r, 'yes']]) };
  await notes.piece({ id, seq: 1, audio: tone(1), rate: 16000 });
  assert.deepEqual(sent.map((s) => s.body.speakers), [true, true]);
  assert.deepEqual(mgr.meetingSpeakers.held(), { meetings: 1, speakers: 2 });

  const done = await notes.finish({ id });
  assert.equal(done.transcript, '[00:00] Riya: the report is ready\nSpeaker 2: thank you\n[00:02] Speaker 2: one question\nRiya: yes');
  assert.deepEqual(mgr.meetingSpeakers.held(), { meetings: 0, speakers: 0 });
  // What went to the page and into the notes is text: no print anywhere in it.
  assert.deepEqual(Object.keys(first).sort(), ['at', 'ok', 'route', 'silent', 'text']);
  assert.equal(notes.close({ id }).ok, true);
});

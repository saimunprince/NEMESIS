'use strict';
// The identity bench (tools/identity-bench): the arithmetic of score.js on small cases worked out
// by hand, the rule "too little for a rate", and that every decision is the app's own
// (electron/services/identity/match.js). The people here are made-up directions in space; the
// sound in the end-to-end case is a made buzz. Nothing here is a recording of anyone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const match = require('../../electron/services/identity/match');
const { vectorToBytes, bytesToVector } = require('../../electron/services/identity/vault');
const faceCore = require('../../electron/services/facelock-core');
const { resolveLaunch } = require('../../electron/services/voice-runtime');
const bench = require('../../tools/identity-bench/score');

const DIM = 8;
/** A print along the axes given: vec({ 1: 0.96, 2: 0.28 }) is 0.96 on axis 1 and 0.28 on axis 2. */
function vec(parts, dim = DIM) {
  const v = new Array(dim).fill(0);
  for (const [axis, value] of Object.entries(parts)) v[Number(axis) - 1] = value;
  return v;
}
const axis = (n, dim = DIM) => vec({ [n]: 1 }, dim);
const doc = (items, modality = 'voice') => ({ format: 'jarvis-identity-prints', version: 1, modality, model: { name: 'made-up', version: String(DIM) }, items });
/** K enrolment clips of one made-up person: the same print each time. */
const enrolClips = (person, print, n = 4, condition = '') => Array.from({ length: n }, (_, i) => ({ set: 'enrolled', person, condition, file: `${person}/enrol${i + 1}`, print }));
const clip = (set, person, name, print, extra = {}) => ({ set, person, condition: '', file: `${set === 'enrolled' ? '' : `_${set}/`}${person || 'loose'}/${name}`, print, ...extra });
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-6, `${message || 'value'}: ${actual} is not ${expected}`);

// Lines well away from every score used below, so no case sits on a line.
const LINES = Object.freeze({ ...match.DEFAULTS.voice, accept: 0.7, candidate: 0.5, margin: 0.15 });
const CLOSE = vec({ 1: 21 / 29, 2: 20 / 29 }); // 0.724138 to axis 1, 0.689655 to axis 2

/**
 * Three enrolled people A, B, C on axes 1, 2, 3; D has too few clips; four strangers; four
 * played-back clips. The score of a probe against a person is its number on that person's axis.
 */
function smallCase() {
  return bench.readPrints(doc([
    ...enrolClips('A', axis(1)),
    clip('enrolled', 'A', 'a1', vec({ 1: 0.96, 2: 0.28 }), { condition: 'quiet' }), // A 0.96                      -> right
    clip('enrolled', 'A', 'a2', vec({ 1: 0.8, 2: 0.6 }), { condition: 'quiet' }), // A 0.8, B 0.6, gap 0.2      -> right
    clip('enrolled', 'A', 'a3', vec({ 1: 0.6, 2: 0.8 }), { condition: 'quiet' }), // B 0.8, A 0.6, gap 0.2      -> wrong person (B)
    clip('enrolled', 'A', 'a4', vec({ 1: 0.6, 2: 0.48, 3: 0.64 }), { condition: 'noisy' }), // C 0.64 < accept   -> candidate
    clip('enrolled', 'A', 'a5', vec({ 1: 0.28, 4: 0.96 }), { condition: 'noisy' }), // A 0.28 < candidate        -> unknown
    clip('enrolled', 'A', 'a6', CLOSE, { condition: 'noisy' }), // A 0.724, B 0.690, gap 0.034                   -> not sure
    ...enrolClips('B', axis(2)),
    clip('enrolled', 'B', 'b1', vec({ 1: 0.28, 2: 0.96 }), { condition: 'quiet' }), // B 0.96                    -> right
    clip('enrolled', 'B', 'b2', axis(2), { condition: 'noisy' }), // B 1                                         -> right
    clip('enrolled', 'B', 'b3', null), // the app made no print of it                                           -> not judged
    ...enrolClips('C', axis(3)),
    clip('enrolled', 'C', 'c1', vec({ 3: 0.96, 4: 0.28 }), { condition: 'quiet' }), // C 0.96                    -> right
    clip('enrolled', 'C', 'c2', axis(3), { condition: 'noisy', probes: [axis(3), axis(5)] }), // windows disagree -> unknown
    clip('enrolled', 'D', 'd1', axis(6)), // D has two clips: not enrolled, so a stranger. Nobody near        -> unknown
    clip('enrolled', 'D', 'd2', vec({ 2: 0.96, 6: 0.28 })), // B 0.96                                           -> accepted
    clip('unknown', 'guest', 'u1', axis(5)), // nobody near                                                    -> unknown
    clip('unknown', 'guest', 'u2', vec({ 1: 0.8, 5: 0.6 }), { condition: 'noisy' }), // A 0.8                   -> accepted
    clip('unknown', '', 'u3', vec({ 1: 0.6, 5: 0.8 })), // A 0.6                                                -> candidate
    clip('unknown', '', 'u4', CLOSE), // A and B close                                                         -> not sure
    clip('attack', 'A', 'x1', vec({ 1: 0.96, 7: 0.28 })), // A 0.96                                             -> accepted
    clip('attack', 'A', 'x2', vec({ 1: 0.6, 7: 0.8 })), // A 0.6                                                -> candidate
    clip('attack', 'B', 'x3', vec({ 1: 0.8, 2: 0.6 })), // played back as B, heard as A                         -> accepted as someone else
    clip('attack', 'D', 'x4', axis(6)), // D is not enrolled                                                   -> left out
  ]));
}

const outcomes = (run) => Object.fromEntries(run.rows.map((row) => [row.item.file.split('/').pop(), row.outcome]));

// ── The file ─────────────────────────────────────────────────────────────────

test('a prints file is read: sets, people in file order, probes default to the print', () => {
  const data = smallCase();
  assert.equal(data.modality, 'voice');
  assert.equal(data.dim, DIM);
  assert.deepEqual(data.people, ['A', 'B', 'C', 'D']);
  const a1 = data.items.find((item) => item.file === 'A/a1');
  assert.deepEqual(a1.probes, [a1.print]);
  assert.deepEqual(data.items.find((item) => item.file === 'B/b3').probes, []);
  assert.equal(data.items.find((item) => item.file === 'C/c2').probes.length, 2);
  // `set` left out means a person to enrol.
  assert.equal(bench.readPrints(doc([{ person: 'A', print: axis(1) }])).items[0].set, 'enrolled');
});

test('a file that is not a prints file, or is broken, is refused with the reason', () => {
  const bad = (change, pattern) => assert.throws(() => bench.readPrints(change), pattern);
  bad(null, /not a jarvis-identity-prints file/);
  bad({ ...doc([]), format: 'other' }, /not a jarvis-identity-prints file/);
  bad({ ...doc([{ person: 'A', print: axis(1) }]), version: 2 }, /version 2/);
  bad(doc([{ person: 'A', print: axis(1) }], 'iris'), /modality/);
  bad(doc([]), /no items/);
  bad(doc([{ set: 'enrolled', person: '', print: axis(1) }]), /person is missing/);
  bad(doc([{ set: 'friends', person: 'A', print: axis(1) }]), /set must be one of/);
  bad(doc([{ person: 'A', print: [1, 2, 3] }]), /print is not a list/);
  bad(doc([{ person: 'A', print: axis(1), probes: [axis(1), 'x'] }]), /probes is not a list/);
  bad(doc([{ person: 'A', print: [...axis(1).slice(1), NaN] }]), /print is not a list/);
  bad(doc([{ person: 'A', print: axis(1) }, { person: 'B', print: axis(1, 16) }]), /16 numbers, the others have 8/);
  // An unnamed clip is fine among the people who are not enrolled.
  assert.equal(bench.readPrints(doc([{ set: 'unknown', person: '', print: axis(1) }])).items.length, 1);
});

test('lines: the app\'s own unless given, and never upside down', () => {
  assert.deepEqual(bench.linesFor('voice'), { ...match.DEFAULTS.voice });
  assert.deepEqual(bench.linesFor('face'), { ...match.DEFAULTS.face });
  assert.deepEqual(bench.linesFor('voice', { accept: 0.7, margin: 0.2 }), { ...match.DEFAULTS.voice, accept: 0.7, margin: 0.2 });
  assert.throws(() => bench.linesFor('voice', { candidate: 0.9 }), /candidate line cannot be above/);
  assert.throws(() => bench.linesFor('voice', { margin: -0.1 }), /margin/);
  assert.throws(() => bench.linesFor('voice', { accept: NaN }), /needs a number/);
});

// ── Enrolment by the app's rules ─────────────────────────────────────────────

test('enrolment: the first K clips, kept as the app keeps templates', () => {
  const data = smallCase();
  const { people, used, refused } = bench.enrol(data, LINES, 4);
  assert.deepEqual(people.map((p) => p.id), ['A', 'B', 'C']);
  assert.deepEqual(refused, [{ person: 'D', reason: 'too_few_clips', detail: '2 with an enrolment print' }]);
  assert.equal(used.size, 12);
  assert.ok([...used].every((item) => /enrol\d$/.test(item.file)));
  // Templates are what the app would read back from its store: unit length, rounded, 32-bit.
  const prepared = match.prepareTemplates([vec({ 1: 3, 2: 4 }), vec({ 1: 3, 2: 4 }), vec({ 1: 3, 2: 4 }), vec({ 1: 3, 2: 4 })], { min: 3, max: 12, coherence: 0.5 });
  const stored = prepared.templates.map((v) => bytesToVector(vectorToBytes(v)));
  const again = bench.enrol(bench.readPrints(doc(enrolClips('A', vec({ 1: 3, 2: 4 })))), LINES, 4);
  assert.deepEqual(again.people[0].templates, stored);
  near(again.people[0].templates[0][0], 0.6, 'first number');
  assert.notEqual(again.people[0].templates[0][0], 0.6, 'a 32-bit number, as stored');
});

test('enrolment: K must be a number of samples the app takes', () => {
  const data = smallCase();
  assert.throws(() => bench.enrol(data, LINES, 3), /from 4 to 10 samples/);
  assert.throws(() => bench.enrol(data, LINES, 11), /from 4 to 10 samples/);
  assert.throws(() => bench.enrol(data, LINES, 4.5), /from 4 to 10 samples/);
  assert.throws(() => bench.scores(data, LINES, 2), /from 4 to 10 samples/);
  assert.equal(bench.ENROL_RULES.face.samplesMin, faceCore.MIN_TEMPLATES);
  assert.equal(bench.ENROL_RULES.face.samplesMax, faceCore.MAX_TEMPLATES);
});

test('enrolment: clips that do not agree are refused, and that person is then a stranger', () => {
  // The third clip is nothing like the first (score 0, under the candidate line 0.5).
  const data = bench.readPrints(doc([
    ...enrolClips('A', axis(1)),
    clip('enrolled', 'I', 'i1', axis(2)), clip('enrolled', 'I', 'i2', axis(2)), clip('enrolled', 'I', 'i3', axis(3)), clip('enrolled', 'I', 'i4', axis(2)),
    clip('enrolled', 'I', 'i5', vec({ 1: 0.96, 2: 0.28 })),
  ]));
  const run = bench.judge(data, LINES, 4);
  assert.deepEqual(run.refused, [{ person: 'I', reason: 'incoherent', detail: '' }]);
  assert.deepEqual(outcomes(run), { i1: 'unknown', i2: 'unknown', i3: 'unknown', i4: 'unknown', i5: 'accepted' });
  const t = bench.tally(run.rows);
  assert.deepEqual([t.strangers.judged, t.strangers.accepted, t.strangers.unknown, t.strangers.fromNotEnrolled, t.genuine.judged], [5, 1, 4, 5, 0]);
  // With a candidate line the clips do reach (0 is not under 0), the same clips enrol.
  assert.deepEqual(bench.judge(data, { ...LINES, candidate: 0 }, 4).refused, []);
});

test('enrolment: a voice already there under another name is refused, in file order', () => {
  const twin = vec({ 1: 0.8, 2: 0.6 }); // 0.8 to A: over the accept line 0.7
  const first = bench.readPrints(doc([...enrolClips('A', axis(1)), ...enrolClips('E', twin), clip('enrolled', 'E', 'e5', twin)]));
  const run = bench.judge(first, LINES, 4);
  assert.deepEqual(run.people.map((p) => p.id), ['A']);
  assert.deepEqual(run.refused, [{ person: 'E', reason: 'already_enrolled', detail: 'too close to A' }]);
  assert.equal(bench.tally(run.rows).strangers.accepted, 5, 'all five of E\'s clips are a stranger taken for A');
  // The other way round, E is there first and A is the one refused.
  const second = bench.readPrints(doc([...enrolClips('E', twin), ...enrolClips('A', axis(1))]));
  assert.deepEqual(bench.enrol(second, LINES, 4).refused, [{ person: 'A', reason: 'already_enrolled', detail: 'too close to E' }]);
  // Close to two people at once: the app cannot say which, and refuses just the same.
  const third = bench.readPrints(doc([...enrolClips('A', axis(1)), ...enrolClips('B', axis(2)), ...enrolClips('F', CLOSE)]));
  assert.deepEqual(bench.enrol(third, LINES, 4).refused, [{ person: 'F', reason: 'already_enrolled', detail: 'too close to two people' }]);
  // With an accept line above 0.8 both enrol.
  assert.deepEqual(bench.enrol(first, { ...LINES, accept: 0.85 }, 4).refused, []);
});

test('enrolment can be taken from one condition', () => {
  const far = (n) => clip('enrolled', 'A', `far${n}`, axis(1), { condition: 'far' });
  const close = (n) => clip('enrolled', 'A', `near${n}`, axis(1), { condition: 'near' });
  const data = bench.readPrints(doc([far(1), far(2), far(3), far(4), close(1), close(2), close(3), close(4), close(5)]));
  const names = (used) => [...used].map((item) => item.file.split('/').pop());
  assert.deepEqual(names(bench.enrol(data, LINES, 4).used), ['far1', 'far2', 'far3', 'far4']);
  assert.deepEqual(names(bench.enrol(data, LINES, 4, { enrolCondition: 'near' }).used), ['near1', 'near2', 'near3', 'near4']);
  const run = bench.judge(data, LINES, 4, { enrolCondition: 'near' });
  assert.deepEqual(Object.keys(outcomes(run)), ['far1', 'far2', 'far3', 'far4', 'near5']);
  assert.deepEqual(bench.enrol(data, LINES, 4, { enrolCondition: 'phone' }).refused, [{ person: 'A', reason: 'too_few_clips', detail: '0 with an enrolment print' }]);
});

// ── Judging: the small case, worked out by hand ──────────────────────────────

test('every probe gets the answer worked out by hand', () => {
  const run = bench.judge(smallCase(), LINES, 4);
  assert.deepEqual(outcomes(run), {
    a1: 'right', a2: 'right', a3: 'wrong_person', a4: 'candidate', a5: 'unknown', a6: 'not_sure',
    b1: 'right', b2: 'right', b3: 'no_print',
    c1: 'right', c2: 'unknown',
    d1: 'unknown', d2: 'accepted',
    u1: 'unknown', u2: 'accepted', u3: 'candidate', u4: 'not_sure',
    x1: 'accepted', x2: 'candidate', x3: 'accepted_other', x4: 'left_out',
  });
  const row = (name) => run.rows.find((r) => r.item.file.endsWith(`/${name}`));
  assert.equal(row('a3').profileId, 'B');
  near(row('a3').score, 0.8, 'a3 best');
  near(row('a3').runnerUp, 0.6, 'a3 runner-up');
  assert.equal(row('c2').reason, 'incoherent');
  assert.equal(row('d2').role, 'stranger');
  assert.equal(row('x3').profileId, 'A');
  // The same probes with their own person left out: A's a3 is then taken for B.
  assert.deepEqual(Object.fromEntries(run.rows.filter((r) => r.alone).map((r) => [r.item.file.split('/').pop(), r.alone])), {
    a1: 'unknown', a2: 'candidate', a3: 'recognized', a4: 'candidate', a5: 'unknown', a6: 'candidate',
    b1: 'unknown', b2: 'unknown', c1: 'unknown', c2: 'unknown',
  });
});

test('the counts: false accepts, false rejects, strangers left unknown, attacks accepted', () => {
  const t = bench.tally(bench.judge(smallCase(), LINES, 4).rows);
  assert.deepEqual(t.genuine, { judged: 10, right: 5, wrongPerson: 1, notSure: 1, candidate: 1, unknown: 2, incoherent: 1, noPrint: 1, badInput: 0 });
  assert.equal(bench.falseRejects(t.genuine), 4);
  assert.equal(t.genuine.right + t.genuine.wrongPerson + bench.falseRejects(t.genuine), t.genuine.judged);
  assert.deepEqual(t.strangers, { judged: 6, accepted: 2, notSure: 1, candidate: 1, unknown: 2, noPrint: 0, badInput: 0, fromUnknown: 4, fromNotEnrolled: 2 });
  assert.deepEqual(t.alone, { judged: 10, accepted: 1, notSure: 0, candidate: 3, unknown: 6 });
  assert.deepEqual(t.attacks, { judged: 3, accepted: 1, acceptedOther: 1, notSure: 0, candidate: 1, unknown: 0, noPrint: 0, badInput: 0, leftOut: 1 });
  assert.equal(bench.strangersAccepted(t), 3);
});

test('the same counts per condition', () => {
  const result = bench.analyse(smallCase(), { lines: LINES, k: 4, sweeps: false });
  const by = Object.fromEntries(result.byCondition.map((entry) => [entry.condition, entry.tally]));
  assert.deepEqual(Object.keys(by).sort(), ['', 'noisy', 'quiet']);
  // quiet: a1 a2 right, a3 wrong, b1 c1 right.
  assert.deepEqual([by.quiet.genuine.judged, by.quiet.genuine.right, by.quiet.genuine.wrongPerson, bench.falseRejects(by.quiet.genuine)], [5, 4, 1, 0]);
  // noisy: a4 a5 a6 c2 not recognised, b2 right; and the stranger u2, accepted.
  assert.deepEqual([by.noisy.genuine.judged, by.noisy.genuine.right, by.noisy.genuine.wrongPerson, bench.falseRejects(by.noisy.genuine)], [5, 1, 0, 4]);
  assert.deepEqual([by.noisy.strangers.judged, by.noisy.strangers.accepted], [1, 1]);
  // No condition: b3 (no print), D's two clips, three strangers, the played-back clips.
  assert.deepEqual([by[''].genuine.judged, by[''].genuine.noPrint, by[''].strangers.judged, by[''].strangers.accepted, by[''].strangers.unknown], [0, 1, 5, 1, 2]);
  assert.deepEqual([by[''].attacks.judged, by[''].attacks.accepted, by[''].attacks.acceptedOther, by[''].attacks.leftOut], [3, 1, 1, 0]);
  const per = Object.fromEntries(result.byPerson.map((entry) => [entry.person, entry.tally.genuine]));
  assert.deepEqual([per.A.judged, per.A.right, per.B.right, per.C.right], [6, 2, 2, 1]);
});

test('the plain scores, with no line involved', () => {
  const plain = bench.scores(smallCase(), LINES, 4);
  assert.deepEqual(plain.people.map((p) => p.id), ['A', 'B', 'C']);
  const same = Object.fromEntries(plain.same.map((s) => [s.item.file.split('/').pop(), s.score]));
  const expected = { a1: 0.96, a2: 0.8, a3: 0.6, a4: 0.6, a5: 0.28, a6: 21 / 29, b1: 0.96, b2: 1, c1: 0.96, c2: 0.5 };
  assert.deepEqual(Object.keys(same), Object.keys(expected));
  for (const [name, value] of Object.entries(expected)) near(same[name], value, name);
  // 10 probes of enrolled people against the 2 others, 6 stranger clips against all 3.
  assert.equal(plain.different.length, 10 * 2 + 6 * 3);
  const top = [...plain.different].sort((x, y) => y.score - x.score)[0];
  assert.deepEqual([top.item.file, top.against], ['D/d2', 'B']);
  near(top.score, 0.96, 'highest different');
  assert.deepEqual(plain.attack.map((s) => [s.item.file.split('/').pop(), s.against]), [['x1', 'A'], ['x2', 'A'], ['x3', 'B']]);
  near(plain.attack[2].score, 0.6, 'x3 against B');
  assert.equal(plain.windows.length, 1);
  near(plain.windows[0].score, 0, 'c2 windows');

  const s = bench.analyse(smallCase(), { lines: LINES, k: 4, sweeps: false }).scores;
  assert.equal(s.same.n, 10);
  near(s.same.min, 0.28, 'lowest');
  near(s.same.median, (21 / 29 + 0.8) / 2, 'median');
  near(s.same.max, 1, 'highest');
  assert.deepEqual([s.windows.n, s.windows.belowCoherence], [1, 1]);
  assert.equal(s.closest[0].file, 'D/d2');
  assert.equal(s.equalError, null, 'three people are too few');
});

test('the summary of a list of scores', () => {
  assert.deepEqual(bench.summary([0.5, 0.1, 0.9]), { n: 3, min: 0.1, median: 0.5, max: 0.9 });
  assert.deepEqual(bench.summary([0.4, 0.2]), { n: 2, min: 0.2, median: 0.30000000000000004, max: 0.4 });
  assert.deepEqual(bench.summary([]), { n: 0, min: null, median: null, max: null });
});

// ── The equal-error point and the range ──────────────────────────────────────

test('the equal-error point, three cases by hand', () => {
  // Lines 0.43 to 0.52: one of the four same-person scores (0.42) is below, two of the eight
  // different-person scores (0.52, 0.61) reach it: a quarter each. The middle of those lines is 0.47.
  assert.deepEqual(
    bench.equalError([0.91, 0.83, 0.74, 0.42], [0.61, 0.52, 0.33, 0.21, 0.12, 0.05, -0.1, 0.36]),
    { line: 0.47, lineLow: 0.43, lineHigh: 0.52, below: 1, same: 4, reach: 2, different: 8 },
  );
  // Fully apart: every line from 0.31 to 0.8 is wrong for nobody; the middle is 0.55.
  assert.deepEqual(bench.equalError([0.8, 0.9], [0.1, 0.3]), { line: 0.55, lineLow: 0.31, lineHigh: 0.8, below: 0, same: 2, reach: 0, different: 2 });
  // They never meet exactly: at 0.51 to 0.6 it is 1 of 3 against 1 of 2, the closest they get.
  assert.deepEqual(bench.equalError([0.5, 0.9, 0.9], [0.6, 0.1]), { line: 0.55, lineLow: 0.51, lineHigh: 0.6, below: 1, same: 3, reach: 1, different: 2 });
  assert.equal(bench.equalError([], [0.1]), null);
  assert.equal(bench.equalError([0.9], []), null);
});

test('the 95% range a count leaves open, by hand', () => {
  const close = (actual, expected) => actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-4, `${actual} is not ${expected}`));
  close(bench.range95(0, 20), [0, 0.16113]); // 3.8416 / 23.8416
  close(bench.range95(5, 50), [0.043475, 0.213605]);
  close(bench.range95(20, 20), [0.83887, 1]);
  close(bench.range95(3, 120), [0.008538, 0.070932]);
  assert.deepEqual(bench.range95(0, 0), [0, 1]);
});

// ── Too little for a rate ────────────────────────────────────────────────────

test('a rate is printed only with enough people and enough probes, always with its counts', () => {
  assert.equal(bench.rateText(3, 120, true), '3 of 120 (2.5%, 95% range 0.9% to 7.1%)');
  assert.equal(bench.rateText(20, 20, true), '20 of 20 (100.0%, 95% range 83.9% to 100.0%)');
  assert.equal(bench.rateText(3, 19, true), '3 of 19 (too few for a rate)');
  assert.equal(bench.rateText(3, 120, false), '3 of 120');
  assert.equal(bench.rateText(0, 0, true), 'none judged');
  assert.equal(bench.cell(3, 120, true), '3/120 2.5%');
  assert.equal(bench.cell(3, 19, true), '3/19');
  assert.equal(bench.cell(3, 120, false), '3/120');
  assert.equal(bench.cell(0, 0, true), '-');
  assert.deepEqual([bench.MIN_PEOPLE, bench.MIN_PROBES], [5, 20]);
});

test('with fewer than 5 people the report gives counts only and says so', () => {
  const result = bench.analyse(smallCase(), { lines: LINES, k: 4 });
  assert.equal(result.enough, false);
  assert.equal(result.suggested, null);
  const text = bench.report(result);
  assert.match(text, /This is too little for a rate: 3 people enrolled and 10 probes of theirs judged\. A rate needs at least 5 people and 20 probes, so only counts are shown\./);
  assert.equal(text.includes('%'), false, 'no rate anywhere');
  assert.match(text, /right person\s+5 of 10\n/);
  assert.match(text, /WRONG person \(false accept\)\s+1 of 10\n/);
  assert.match(text, /not recognised \(false reject\)\s+4 of 10\n/);
  assert.match(text, /ACCEPTED as someone \(false accept\)\s+2 of 6\n/);
  assert.match(text, /left unknown\s+2 of 6\n/);
  assert.match(text, /ACCEPTED as the person played back\s+1 of 3\n/);
  assert.match(text, /Not enrolled, so a stranger here: D: too few clips \(2 with an enrolment print\)/);
  assert.match(text, /Equal-error point: not worked out\. This is too little for a rate/);
  assert.match(text, /SUGGESTED LINES[^\n]*\n {2}None\. This is too little for a rate, so it is too little to set a line/);
  assert.match(text, /not an accuracy claim/);
  assert.match(text, /delete them when you are done/);
});

// ── Five people: rates, sweeps, suggested lines ──────────────────────────────

const next = (i) => (i % 5) + 1;
const strong = (i) => vec({ [i]: 12 / 13, [next(i)]: 5 / 13 }); // 0.923077 to its own person, 0.384615 to the next
const weak = (i) => vec({ [i]: 15 / 17, [next(i)]: 8 / 17 }); // 0.882353 and 0.470588
const faint = (i) => vec({ [i]: 33 / 65, 6: 56 / 65 }); // 0.507692 to its own person, nobody else
const person = (i, last) => [
  ...enrolClips(`P${i}`, axis(i)),
  clip('enrolled', `P${i}`, 's1', strong(i)), clip('enrolled', `P${i}`, 's2', strong(i)), clip('enrolled', `P${i}`, 's3', strong(i)),
  clip('enrolled', `P${i}`, 'w', last(i)),
];
const guests = (loudest) => [
  clip('unknown', 'g1', 'g1', loudest),
  clip('unknown', 'g2', 'g2', vec({ 2: 5 / 13, 7: 12 / 13 })), // 0.384615 to P2
  clip('unknown', 'g3', 'g3', axis(7)),
  clip('unknown', 'g4', 'g4', axis(8)),
];
/** Five people whose scores are fully apart from every stranger's: same 0.88 and up, different 0.53 and down. */
const apart = (extra = []) => bench.readPrints(doc([1, 2, 3, 4, 5].flatMap((i) => person(i, weak)).concat(guests(vec({ 1: 28 / 53, 7: 45 / 53 })), extra)));
/** Five people with weak probes (0.51) under a strong stranger (0.66): the scores overlap. */
const overlap = (extra = []) => bench.readPrints(doc([1, 2, 3, 4, 5].flatMap((i) => person(i, faint)).concat(guests(vec({ 1: 48 / 73, 7: 55 / 73 })), extra)));
const DEFAULTS = bench.linesFor('voice');

test('five people and twenty probes: rates are given, with their counts', () => {
  const result = bench.analyse(apart(), { lines: DEFAULTS, k: 4 });
  assert.equal(result.enough, true);
  assert.deepEqual(result.refused, []);
  const t = result.tally;
  assert.deepEqual([t.genuine.judged, t.genuine.right, t.genuine.wrongPerson, bench.falseRejects(t.genuine)], [20, 20, 0, 0]);
  // The strongest guest (0.528 to P1) is near, under the accept line 0.6; the others are nobody.
  assert.deepEqual([t.strangers.judged, t.strangers.accepted, t.strangers.candidate, t.strangers.unknown], [4, 0, 1, 3]);
  // Left out, a person's weak probe is near the next person (0.47), the strong ones are nobody (0.38).
  assert.deepEqual(t.alone, { judged: 20, accepted: 0, notSure: 0, candidate: 5, unknown: 15 });
  const text = bench.report(result);
  assert.match(text, /right person\s+20 of 20 \(100\.0%, 95% range 83\.9% to 100\.0%\)/);
  assert.match(text, /WRONG person \(false accept\)\s+0 of 20 \(0\.0%, 95% range 0\.0% to 16\.1%\)/);
  assert.match(text, /left unknown\s+3 of 4 \(too few for a rate\)/);
  assert.match(text, /ACCEPTED as someone else \(false accept\) 0 of 20 \(0\.0%, 95% range 0\.0% to 16\.1%\)/);
  assert.equal(text.includes('This is too little for a rate'), false);
});

test('one probe or one person fewer and it is counts only again', () => {
  const data = apart();
  const fewer = bench.readPrints(doc(data.items.filter((item) => item.file !== 'P5/w').map(({ index, ...item }) => item)));
  const nineteen = bench.analyse(fewer, { lines: DEFAULTS, k: 4, sweeps: false });
  assert.deepEqual([nineteen.enrolled.length, nineteen.tally.genuine.judged, nineteen.enough], [5, 19, false]);
  assert.equal(nineteen.scores.equalError, null);
  assert.equal(bench.report(nineteen).includes('%'), false);
  const four = bench.readPrints(doc(data.items.filter((item) => item.person !== 'P5').map(({ index, ...item }) => item)));
  const fourPeople = bench.analyse(four, { lines: DEFAULTS, k: 4, sweeps: false });
  assert.deepEqual([fourPeople.enrolled.length, fourPeople.enough, fourPeople.suggested], [4, false, null]);
  assert.match(bench.report(fourPeople), /This is too little for a rate: 4 people enrolled and 16 probes of theirs judged/);
});

test('scores fully apart: the equal-error point is the middle of the gap, and the lines follow', () => {
  const result = bench.analyse(apart(), { lines: DEFAULTS, k: 4, sweeps: false });
  // Same-person scores start at 0.882, different-person scores end at 0.528: every line from
  // 0.53 to 0.88 is wrong for nobody. The middle of those 36 lines is 0.70.
  assert.deepEqual(result.scores.equalError, { line: 0.7, lineLow: 0.53, lineHigh: 0.88, below: 0, same: 20, reach: 0, different: 100 });
  const s = result.suggested;
  assert.equal(s.equalErrorLine, 0.7);
  assert.equal(s.noStrangerLine, 0.53, 'the strongest stranger scores 0.528');
  assert.deepEqual([s.lines.candidate, s.lines.accept, s.lines.margin, s.lines.coherence], [0.53, 0.7, DEFAULTS.margin, DEFAULTS.coherence]);
  assert.equal(s.marginCost, 0);
  assert.deepEqual([s.tally.genuine.right, s.tally.genuine.judged, s.tally.strangers.unknown, s.tally.alone.unknown], [20, 20, 4, 20]);
  assert.equal(bench.strangersAccepted(s.tally), 0);
});

test('scores that overlap: accept is the lowest line no stranger reaches, candidate the equal-error line', () => {
  // A sixth probe of P1 that is close to P2 as well (0.724 to P1, 0.690 to P2).
  const result = bench.analyse(overlap([clip('enrolled', 'P1', 'close', CLOSE)]), { lines: DEFAULTS, k: 4, sweeps: false });
  // Lines 0.39 to 0.50: no same-person score is below (the lowest is 0.508), 2 of 104
  // different-person scores reach it (0.658 and 0.690). The middle of those 12 lines is 0.44.
  assert.deepEqual(result.scores.equalError, { line: 0.44, lineLow: 0.39, lineHigh: 0.5, below: 0, same: 21, reach: 2, different: 104 });
  const s = result.suggested;
  // With P1 left out, the close probe is taken for P2 at 0.690: no stranger is accepted from 0.69 up.
  assert.equal(s.noStrangerLine, 0.69);
  assert.deepEqual([s.lines.candidate, s.lines.accept, s.lines.margin], [0.44, 0.69, DEFAULTS.margin]);
  // At 0.69 the five faint probes (0.508) are near, not accepted; the close probe passes the line
  // but P2 is within the margin, so it is "not sure": the one right answer the margin costs.
  assert.deepEqual([s.tally.genuine.judged, s.tally.genuine.right, s.tally.genuine.wrongPerson, s.tally.genuine.notSure, s.tally.genuine.candidate], [21, 15, 0, 1, 5]);
  assert.equal(s.marginCost, 1);
  assert.deepEqual([s.tally.strangers.accepted, s.tally.strangers.candidate, s.tally.strangers.unknown], [0, 1, 3]);
  assert.deepEqual(s.tally.alone, { judged: 21, accepted: 0, notSure: 0, candidate: 1, unknown: 20 });
  // One step lower, that stranger is through: 0.69 really is the lowest.
  const lower = bench.tally(bench.judge(overlap([clip('enrolled', 'P1', 'close', CLOSE)]), { ...DEFAULTS, accept: 0.68, candidate: 0.44, margin: 0 }, 4).rows);
  assert.equal(bench.strangersAccepted(lower), 1);
  const text = bench.report(result);
  assert.match(text, /candidate {2}0\.44 {3}the lower of the two/);
  assert.match(text, /accept {5}0\.69 {3}the higher of the two/);
  assert.match(text, /margin {5}0\.1 {3}kept, not measured: .*\(1 right answer turned into "not sure"\)/);
  assert.match(text, /"0 of 25" strangers is not "never": with that few the true share could still be up to 13\.3%\./);
  assert.match(text, /This tool changes nothing in the app/);
});

test('sweeps: each row is the app enrolling and judging again at that line', () => {
  // Five people fully apart, plus a probe of P1 that leans to P2 (0.690 to P1, 0.724 to P2).
  const data = apart([clip('enrolled', 'P1', 'lean', vec({ 1: 20 / 29, 2: 21 / 29 }))]);
  const result = bench.analyse(data, { lines: DEFAULTS, k: 4 });
  const row = (name, value) => result.sweeps[name].find((r) => r.value === value).tally;
  assert.deepEqual(result.sweeps.accept.map((r) => r.value), [0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95]);
  assert.deepEqual(result.sweeps.candidate.map((r) => r.value), [0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6]);
  assert.deepEqual(result.sweeps.margin.map((r) => r.value), [0, 0.02, 0.04, 0.06, 0.08, 0.1, 0.12, 0.14, 0.16, 0.18, 0.2, 0.25, 0.3]);
  assert.ok(result.sweeps.accept.every((r) => r.enrolled === 5 && r.people === 5));
  // The line in use: the leaning probe passes for P2 with P1 right behind it: "not sure".
  assert.deepEqual([result.tally.genuine.right, result.tally.genuine.notSure, result.tally.genuine.wrongPerson, result.tally.alone.accepted], [20, 1, 0, 1]);
  // Accept 0.2: every stranger with any score is accepted. Two of four guests, all 21 left-out probes.
  assert.deepEqual([row('accept', 0.2).strangers.accepted, row('accept', 0.2).alone.accepted, row('accept', 0.2).genuine.right], [2, 21, 20]);
  assert.equal(result.sweeps.accept[0].lines.candidate, 0.2, 'the candidate line is never above the accept line');
  // Accept 0.4: the strong probes (0.385 to the next person) are no longer taken for anyone.
  assert.deepEqual([row('accept', 0.4).strangers.accepted, row('accept', 0.4).alone.accepted], [1, 6]);
  // Accept 0.75: the leaning probe (0.724) is under the line; nobody is taken for anyone.
  assert.deepEqual([row('accept', 0.75).genuine.right, row('accept', 0.75).genuine.notSure, row('accept', 0.75).genuine.candidate, row('accept', 0.75).alone.accepted], [20, 0, 1, 0]);
  // Accept 0.9: only the strong probes (0.923) pass. Accept 0.95: nothing does.
  assert.deepEqual([row('accept', 0.9).genuine.right, row('accept', 0.9).genuine.candidate], [15, 6]);
  assert.deepEqual([row('accept', 0.95).genuine.right, row('accept', 0.95).genuine.candidate], [0, 21]);
  // The margin: under 0.034 the leaning probe goes to the WRONG person, from 0.04 on it is "not sure".
  assert.deepEqual([row('margin', 0).genuine.wrongPerson, row('margin', 0.02).genuine.wrongPerson, row('margin', 0.04).genuine.wrongPerson], [1, 1, 0]);
  assert.deepEqual([row('margin', 0.04).genuine.notSure, row('margin', 0.3).genuine.notSure, row('margin', 0.3).genuine.right], [1, 1, 20]);
  // The candidate line: at 0.5 the weak probes' runner-up (0.47) is no longer "near".
  assert.deepEqual([row('candidate', 0.45).alone.candidate, row('candidate', 0.5).alone.candidate], [5, 0]);
  // And that pair pushes the suggested accept line above its score (0.724).
  assert.deepEqual(result.scores.equalError, { line: 0.6, lineLow: 0.53, lineHigh: 0.68, below: 0, same: 21, reach: 1, different: 104 });
  assert.deepEqual([result.suggested.noStrangerLine, result.suggested.lines.candidate, result.suggested.lines.accept], [0.73, 0.6, 0.73]);
  assert.deepEqual([result.suggested.tally.genuine.right, result.suggested.tally.genuine.candidate, result.suggested.tally.genuine.wrongPerson], [20, 1, 0]);
  const text = bench.report(result);
  assert.match(text, /0\.6 \*/, 'the line in use is marked');
  assert.match(text, /The highest scores between different people:\n {4}0\.724 {2}P1\/lean against P2/);
});

test('what the suggested lines claim holds when the app judges with them', () => {
  for (const data of [apart(), overlap(), overlap([clip('enrolled', 'P1', 'close', CLOSE)]), apart([clip('enrolled', 'P1', 'lean', vec({ 1: 20 / 29, 2: 21 / 29 }))])]) {
    const s = bench.analyse(data, { lines: DEFAULTS, k: 4, sweeps: false }).suggested;
    assert.ok(s.lines.candidate <= s.lines.accept);
    const t = bench.tally(bench.judge(data, s.lines, 4).rows);
    assert.equal(bench.strangersAccepted(t), 0);
    assert.equal(t.genuine.wrongPerson, 0);
    assert.deepEqual(t, s.tally);
  }
});

test('a stranger who scores like the person: no lines are suggested', () => {
  // The same print as P1's enrolment clips, filed under _unknown: it scores 1 against P1.
  const result = bench.analyse(apart([clip('unknown', 'copy', 'copy', axis(1))]), { lines: DEFAULTS, k: 4, sweeps: false });
  const s = result.suggested;
  assert.equal(s.usable, false);
  assert.equal(s.noStrangerLine, 1.01, 'no line up to 1 keeps the copy out');
  const text = bench.report(result);
  assert.match(text, /lowest line no stranger reached {2}none below 1/);
  assert.match(text, /No lines are suggested: a stranger scores as high as a person's own clips/);
  assert.equal(text.includes('--accept'), false, 'no line to try');
  assert.match(text, /The highest scores between different people:\n {4}1\.000 {2}_unknown\/copy\/copy against P1/);
  assert.equal(bench.analyse(apart(), { lines: DEFAULTS, k: 4, sweeps: false }).suggested.usable, true);
});

test('a name used for a person to enrol and again in _unknown is pointed out', () => {
  const data = bench.readPrints(doc([
    ...enrolClips('A', axis(1)), clip('enrolled', 'A', 'a1', axis(1)),
    clip('unknown', 'A', 'u1', axis(1)), clip('unknown', 'guest', 'u2', axis(5)),
  ]));
  const result = bench.analyse(data, { lines: LINES, k: 4, sweeps: false });
  assert.deepEqual(result.inventory.inBoth, ['A']);
  assert.match(bench.report(result), /Note: A is a name used both for a person to enrol and in _unknown/);
  // Judged as filed: the clip in _unknown is a stranger's, and here it is taken for A.
  assert.deepEqual(outcomes(bench.judge(data, LINES, 4)), { a1: 'right', u1: 'accepted', u2: 'unknown' });
  assert.equal(bench.report(bench.analyse(smallCase(), { lines: LINES, k: 4, sweeps: false })).includes('Note:'), false);
});

// ── Face prints: the same shape ──────────────────────────────────────────────

test('face prints are judged by the face lines: several readings per look, 128 numbers', () => {
  const F = 128;
  const look = (set, who, name, probes) => ({ set, person: who, file: `${who}/${name}`, probes });
  const data = bench.readPrints(doc([
    ...enrolClips('A', axis(1, F), 3), ...enrolClips('B', axis(2, F), 3),
    look('enrolled', 'A', 'two', [vec({ 1: 0.96, 2: 0.28 }, F), vec({ 1: 0.96, 3: 0.28 }, F)]), // both 0.96 to A, agree 0.92
    look('enrolled', 'A', 'one', [axis(1, F)]), // one reading: the app wants at least two
    look('enrolled', 'B', 'mixed', [axis(2, F), axis(1, F)]), // two different faces in one look
    look('unknown', '', 'guest', [axis(5, F), axis(5, F)]),
  ], 'face'));
  const lines = bench.linesFor('face');
  assert.equal(lines.minProbes, 2);
  const run = bench.judge(data, lines, faceCore.MIN_TEMPLATES);
  assert.deepEqual(run.people.map((p) => p.id), ['A', 'B']);
  assert.deepEqual(outcomes(run), { two: 'right', one: 'bad_input', mixed: 'unknown', guest: 'unknown' });
  const t = bench.tally(run.rows);
  assert.deepEqual([t.genuine.judged, t.genuine.right, t.genuine.badInput, t.genuine.incoherent, t.strangers.unknown], [2, 1, 1, 1, 1]);
  assert.match(bench.report(bench.analyse(data, { lines, k: 3, sweeps: false })), /1 more was turned away as bad input/);
  // Prints of another size are not face prints the app takes: nobody enrols.
  const small = bench.readPrints(doc([...enrolClips('A', axis(1), 3)], 'face'));
  assert.deepEqual(bench.enrol(small, lines, 3).refused, [{ person: 'A', reason: 'bad_input', detail: '' }]);
});

// ── It is the app's matcher, and the app's rules ─────────────────────────────

test('every answer is match.js\'s own: change what it answers and the bench answers the same', () => {
  const real = { identify: match.identify, prepareTemplates: match.prepareTemplates, scoreAgainst: match.scoreAgainst };
  const data = smallCase();
  let asked = 0;
  try {
    // A matcher that takes everything for the last person enrolled, whatever the prints are.
    match.identify = (probes, people) => {
      asked += 1;
      return people.length
        ? { verdict: 'recognized', profileId: people[people.length - 1].id, score: 1, runnerUp: 0, reason: 'match' }
        : { verdict: 'unknown', profileId: null, score: 0, runnerUp: 0, reason: 'nobody_enrolled' };
    };
    const run = bench.judge(data, LINES, 4);
    // Enrolment asks too ("is this voice already there?"): with that answer only the first person gets in.
    assert.deepEqual(run.people.map((p) => p.id), ['A']);
    assert.deepEqual(run.refused.map((entry) => entry.reason), ['already_enrolled', 'already_enrolled', 'too_few_clips']);
    assert.ok(run.rows.filter((row) => row.outcome !== 'no_print' && row.outcome !== 'left_out').every((row) => row.verdict === 'recognized' && row.profileId === 'A'));
    assert.ok(asked > 20);
    match.identify = real.identify;
    match.prepareTemplates = () => ({ ok: false, reason: 'incoherent' });
    assert.deepEqual(bench.enrol(data, LINES, 4).people, []);
    match.prepareTemplates = real.prepareTemplates;
    match.scoreAgainst = () => 0.123;
    const plain = bench.scores(data, LINES, 4);
    assert.ok([...plain.same, ...plain.different, ...plain.attack].every((s) => s.score === 0.123));
  } finally {
    Object.assign(match, real);
  }
  // And unchanged, the best score the bench reports is the app's.
  const row = bench.judge(data, LINES, 4).rows.find((r) => r.item.file === 'A/a2');
  const people = bench.enrol(data, LINES, 4).people;
  assert.deepEqual({ verdict: row.verdict, profileId: row.profileId, score: row.score, runnerUp: row.runnerUp }, (({ verdict, profileId, score, runnerUp }) => ({ verdict, profileId, score, runnerUp }))(match.identify(row.item.probes, people, LINES)));
});

/** Source text with every space and line break taken out, so a reformat does not look like a change. */
const squeezed = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\s+/g, '');
const has = (text, piece, why) => assert.ok(text.includes(piece.replace(/\s+/g, '')), `${why}: "${piece}" is no longer in the app; the bench must follow it`);

test('the enrolment rules the bench repeats are still the app\'s (service.js)', () => {
  const service = squeezed('electron/services/identity/service.js');
  has(service, 'const VOICE_SAMPLES_MIN = 4;', 'voice samples');
  has(service, 'const VOICE_SAMPLES_MAX = 10;', 'voice samples');
  has(service, '(raw) => match.prepareTemplates(raw, { min: 3, max: 12, coherence: this.lines.voice.candidate })', 'voice enrolment');
  has(service, '(raw) => match.prepareTemplates(raw, { min: faceCore.MIN_TEMPLATES, max: faceCore.MAX_TEMPLATES, dim: this.lines.face.dim, coherence: faceCore.TEMPLATE_COHERENCE_MIN })', 'face enrolment');
  has(service, 'const step = Math.max(1, Number(lines.maxProbes) || 1);', 'the already-enrolled check');
  has(service, 'for (let i = 0; i < prepared.templates.length; i += step) {', 'the already-enrolled check');
  has(service, 'match.identify(prepared.templates.slice(i, i + step), others, { ...lines, minProbes: 1, coherence: 0 })', 'the already-enrolled check');
  has(service, "if (other.verdict === 'recognized' || other.verdict === 'ambiguous') return fail('already_enrolled');", 'the already-enrolled check');
  has(service, 'pending.vectors.length && match.cosine(pending.vectors[0], vector) < this.lines.voice.candidate', 'a voice sample that does not agree');
  has(service, 'sealed: this.vault.seal(profile.id, modality, vectorToBytes(vector))', 'how a template is stored');
  has(service, "match.identify(e.probes, this._enrolled('voice', null, model), this.lines.voice)", 'who is speaking');
  has(service, 'match.identify(probes, people, this.lines.face)', 'who is present');
  assert.deepEqual(bench.ENROL_RULES.voice.options({ candidate: 0.45 }), { min: 3, max: 12, coherence: 0.45 });
  assert.deepEqual([bench.ENROL_RULES.voice.samplesMin, bench.ENROL_RULES.voice.samplesMax], [4, 10]);
  assert.deepEqual(bench.ENROL_RULES.face.options({ dim: 128 }), { min: faceCore.MIN_TEMPLATES, max: faceCore.MAX_TEMPLATES, dim: 128, coherence: faceCore.TEMPLATE_COHERENCE_MIN });
});

test('the two calls voice_embed.py makes are still the app\'s (server.py, speaker.py)', () => {
  const server = squeezed('jarvis-voice/server.py');
  has(server, 'SPEAKER_SAMPLE_MAX_B64 = 1_400_000', 'the longest enrolment recording');
  has(server, 'not 8000 <= rate <= 48000', 'the rates the enrolment route takes');
  has(server, 'asyncio.to_thread(speaker.embed, pcm, rate, min_speech_secs=2.0)', 'the enrolment call');
  const speaker = squeezed('jarvis-voice/jarvis_voice/speaker.py');
  has(speaker, 'results = await asyncio.to_thread(print_stretches, sound, group[0].rate)', 'the live call');
  has(speaker, 'embed(b"".join(stretches[index][0] for index in unit), sample_rate, windows=True, check_end=True)', 'the live call');
  has(speaker, 'self._stretch.size < int(MAX_STRETCH_SECS * self._stretch.rate) * 2', 'how much of a stretch the tap holds');
  const lib = squeezed('tools/identity-bench/benchlib.py');
  has(lib, 'ENROL_MIN_SPEECH_SECS = 2.0', 'benchlib');
  has(lib, 'ENROL_MAX_B64 = 1_400_000', 'benchlib');
  has(lib, 'ENROL_RATE_MIN = 8000', 'benchlib');
  has(lib, 'ENROL_RATE_MAX = 48000', 'benchlib');
  const embed = squeezed('tools/identity-bench/voice_embed.py');
  has(embed, 'return speaker.embed(pcm, rate, min_speech_secs=bl.ENROL_MIN_SPEECH_SECS)', 'voice_embed');
  has(embed, 'held = pcm[: int(speaker.MAX_STRETCH_SECS * rate) * 2]', 'voice_embed');
  has(embed, 'return speaker.embed(held, rate, windows=True, check_end=True)', 'voice_embed');
});

test('the scorer compares no prints by itself and does not read the operating system', () => {
  const source = fs.readFileSync(path.join(ROOT, 'tools', 'identity-bench', 'score.js'), 'utf8');
  assert.match(source, /require\('\.\.\/\.\.\/electron\/services\/identity\/match'\)/);
  // The only square root is the one in the 95% range; no dot product, no norm.
  assert.equal(source.split('Math.sqrt').length - 1, 1);
  assert.equal(/Math\.hypot|\bdot\b/.test(source), false);
  assert.equal(/process\.platform|os\.platform\(\)|os\.type\(\)/.test(source), false);
});

test('the README keeps the consent note, states no rate, and recordings cannot be committed', () => {
  const folder = path.join(ROOT, 'tools', 'identity-bench');
  const readme = fs.readFileSync(path.join(folder, 'README.md'), 'utf8').replace(/\s+/g, ' ');
  for (const piece of [
    'Nothing here is an accuracy claim',
    'Record only people who agreed',
    'They stay on this PC',
    'delete the recordings, the prints file',
    'first values, not measured',
  ]) assert.ok(readme.includes(piece), `the README no longer says: ${piece}`);
  // A percentage in the README could only be an invented one ("95% range" names the range, it is not a rate).
  assert.equal(/\d\s?%/.test(readme.replace(/95% range/g, '')), false);
  const ignored = fs.readFileSync(path.join(folder, '.gitignore'), 'utf8').split(/\r?\n/);
  for (const line of ['recordings/', 'results/', '*.wav', '*.prints.json']) assert.ok(ignored.includes(line), `.gitignore no longer has ${line}`);
});

// ── The command line ─────────────────────────────────────────────────────────

test('command line: a report, a numbers file with no print in it, and plain errors', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-identity-bench-'));
  try {
    const file = path.join(dir, 'made.prints.json');
    const raw = doc(apart([clip('enrolled', 'P1', 'close', CLOSE)]).items.map(({ index, ...item }) => item));
    fs.writeFileSync(file, `\uFEFF${JSON.stringify(raw)}`, 'utf8');
    const said = [];
    const out = path.join(dir, 'report.txt');
    const json = path.join(dir, 'numbers.json');
    assert.equal(bench.main([file, '--out', out, '--json', json, '--accept', '0.65', '--margin', '0.05'], (line) => said.push(line)), 0);
    assert.match(said[0], /Lines in use: accept 0\.65, candidate 0\.45, margin 0\.05, coherence 0\.35 \(given on the command line over the app's own\)/);
    assert.equal(fs.readFileSync(out, 'utf8'), `${said[0]}\n`);
    // The report names the file, not the folder it is in.
    assert.match(said[0], /^File: made\.prints\.json$/m);
    assert.equal(said[0].includes(path.basename(dir)), false);
    const numbers = JSON.parse(fs.readFileSync(json, 'utf8'));
    assert.equal(numbers.file, 'made.prints.json');
    assert.equal(numbers.tally.genuine.judged, 21);
    assert.equal(numbers.rows.length, 25);
    assert.deepEqual(Object.keys(numbers.rows[0]), ['file', 'set', 'person', 'condition', 'role', 'outcome', 'verdict', 'answer', 'score', 'runnerUp', 'reason', 'alone']);
    const text = fs.readFileSync(json, 'utf8');
    for (const word of ['"print"', '"probes"', '"templates"', '"run"']) assert.equal(text.includes(word), false, `${word} must not be in the numbers file`);
    // A print is a list of 8 or more numbers: there is no such list anywhere in the file.
    const lists = [];
    (function walk(value) {
      if (Array.isArray(value)) { if (value.length >= DIM && value.every((v) => typeof v === 'number')) lists.push(value); value.forEach(walk); }
      else if (value && typeof value === 'object') Object.values(value).forEach(walk);
    }(numbers));
    assert.deepEqual(lists, []);

    const quiet = [];
    assert.equal(bench.main([file, '--no-sweep', '--enrol', '4'], (line) => quiet.push(line)), 0);
    assert.equal(quiet[0].includes('SWEEPS'), false);
    assert.match(quiet[0], /\(the app's own, from match\.js\)/);

    const errors = (argv, pattern) => {
      const lines = [];
      assert.equal(bench.main(argv, (line) => lines.push(line)), 2);
      assert.match(lines.join('\n'), pattern);
    };
    errors([], /node tools\/identity-bench\/score\.js <prints\.json>/);
    errors([path.join(dir, 'missing.json')], /no such file/i);
    errors([file, '--speed'], /unknown option --speed/);
    errors([file, '--accept'], /--accept needs a value/);
    errors([file, '--accept', 'high'], /--accept needs a number/);
    errors([file, '--enrol', '2'], /from 4 to 10 samples/);
    errors([file, '--candidate', '0.9'], /candidate line cannot be above/);
    fs.writeFileSync(file, '{"format": "other"}', 'utf8');
    errors([file], /not a jarvis-identity-prints file/);
    fs.writeFileSync(file, 'not json', 'utf8');
    errors([file], /score\.js: /);
    assert.equal(bench.main(['--help'], () => {}), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── End to end: made sound through the real engine code ──────────────────────

const launch = resolveLaunch();
const SPEAKER_DIR = path.join(ROOT, 'voice-runtime', 'models', 'offline', 'speaker');
const hasModel = fs.existsSync(SPEAKER_DIR) && fs.readdirSync(SPEAKER_DIR).some((name) => name.endsWith('.onnx'));
const python = (args) => spawnSync(launch.python, args, { cwd: ROOT, env: { ...process.env, ...launch.env }, encoding: 'utf8', timeout: 240000 });

/** A steady buzz, 16-bit PCM. Made, not recorded: it only has to pass the app's sound check. */
function buzz(secs, pitch, rate = 16000) {
  const count = Math.round(secs * rate);
  const wave = new Float64Array(count);
  for (let h = 1; pitch * h < 4000; h += 1) for (let i = 0; i < count; i += 1) wave[i] += Math.sin((2 * Math.PI * pitch * h * i) / rate) / h;
  const peak = wave.reduce((max, v) => Math.max(max, Math.abs(v)), 0) || 1;
  const pcm = Buffer.alloc(count * 2);
  for (let i = 0; i < count; i += 1) pcm.writeInt16LE(Math.round((wave[i] / peak) * 0.25 * 32767), i * 2);
  return pcm;
}

function writeWav(file, pcm, rate = 16000, channels = 1) {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'ascii'); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVEfmt ', 8, 'ascii');
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(channels, 22); head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * channels * 2, 28); head.writeUInt16LE(channels * 2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36, 'ascii'); head.writeUInt32LE(pcm.length, 40);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([head, pcm]));
}

test('the bench\'s Python tests pass (folder, WAV reading, the two calls per clip)', { skip: !launch.python && 'no voice runtime' }, () => {
  const done = python(['-m', 'unittest', 'discover', '-s', 'tools/identity-bench', '-p', 'test_*.py']);
  assert.equal(done.status, 0, `${done.stdout || ''}${done.stderr || ''}`.slice(-2000));
});

test('end to end: made sound through the app\'s own speaker code, then scored', { skip: (!launch.python && 'no voice runtime') || (!hasModel && 'the speaker model is not installed') }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-identity-bench-'));
  try {
    const root = path.join(dir, 'made');
    // Two buzzes stand in for two "people". They are not voices: this checks the plumbing only.
    for (const [name, pitch] of [['p01', 110], ['p02', 190]]) {
      for (let n = 1; n <= 5; n += 1) writeWav(path.join(root, name, `clip${n}.wav`), buzz(2.4 + 0.1 * n, pitch));
    }
    writeWav(path.join(root, 'p01', 'long', 'clip1.wav'), buzz(9, 110));
    writeWav(path.join(root, 'p02', 'short.wav'), buzz(1.5, 190));
    writeWav(path.join(root, 'p02', 'tiny.wav'), buzz(0.5, 190));
    const mono = buzz(2.5, 110, 44100);
    const stereo = Buffer.alloc(mono.length * 2);
    for (let i = 0; i < mono.length; i += 2) { mono.copy(stereo, i * 2, i, i + 2); mono.copy(stereo, i * 2 + 2, i, i + 2); }
    writeWav(path.join(root, 'p01', 'stereo.wav'), stereo, 44100, 2);
    writeWav(path.join(root, '_unknown', 'guest.wav'), buzz(2.5, 260));
    writeWav(path.join(root, '_attack', 'p01', 'replay.wav'), buzz(2.5, 110));
    fs.writeFileSync(path.join(root, 'p02', 'broken.wav'), 'not sound');

    const out = path.join(dir, 'made.prints.json');
    const done = python([path.join('tools', 'identity-bench', 'voice_embed.py'), root, '--out', out]);
    assert.equal(done.status, 0, `${done.stdout || ''}${done.stderr || ''}`.slice(-2000));
    assert.match(done.stdout, /biometric data/);

    const raw = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(raw.format, 'jarvis-identity-prints');
    assert.equal(raw.modality, 'voice');
    assert.ok(raw.model.name.length > 3);
    const size = Number(raw.model.version);
    assert.ok(size >= 64);
    assert.ok(raw.load.model_secs > 0 && raw.load.model_secs < 120);
    assert.ok(raw.load.import_secs >= 0);
    assert.ok(raw.machine.cpu.length > 0);
    assert.deepEqual(Object.keys(raw.memory_mb), ['start', 'after_import', 'after_load', 'end']);
    assert.deepEqual(raw.app, { enrol_min_speech_secs: 2, live_min_speech_secs: 1.2, window_secs: 4, max_windows: 4, max_stretch_secs: 30 });
    assert.equal(JSON.stringify(raw).includes(dir.split(path.sep).pop()), false, 'no folder of this PC in the file');

    const item = (file) => raw.items.find((entry) => entry.file === file);
    assert.deepEqual(raw.items.map((entry) => entry.file), [
      'p01/clip1.wav', 'p01/clip2.wav', 'p01/clip3.wav', 'p01/clip4.wav', 'p01/clip5.wav', 'p01/stereo.wav', 'p01/long/clip1.wav',
      'p02/broken.wav', 'p02/clip1.wav', 'p02/clip2.wav', 'p02/clip3.wav', 'p02/clip4.wav', 'p02/clip5.wav', 'p02/short.wav', 'p02/tiny.wav',
      '_unknown/guest.wav', '_attack/p01/replay.wav',
    ]);
    const first = item('p01/clip1.wav');
    assert.equal(first.print.length, size);
    assert.deepEqual(first.probes, [first.print], 'a short clip: the live print is the enrolment print');
    assert.ok(Math.abs(first.print.reduce((sum, v) => sum + v * v, 0) - 1) < 1e-3, 'unit length');
    assert.deepEqual([first.secs, first.rate, first.channels, first.set, first.person, first.condition], [2.5, 16000, 1, 'enrolled', 'p01', '']);
    assert.ok(first.print_ms > 0 && first.probes_ms > 0);
    assert.deepEqual([item('p01/long/clip1.wav').probes.length, item('p01/long/clip1.wav').condition, item('p01/long/clip1.wav').secs], [2, 'long', 9]);
    assert.equal(item('p01/long/clip1.wav').print.length, size, 'one print of the whole 9 s as well');
    assert.deepEqual([item('p01/stereo.wav').rate, item('p01/stereo.wav').channels, item('p01/stereo.wav').print.length], [44100, 2, size]);
    // 1.5 s: too short to enrol from (2 s), long enough for live speech (1.2 s).
    assert.deepEqual([item('p02/short.wav').print, item('p02/short.wav').print_reason, item('p02/short.wav').probes.length], [null, 'too_short', 1]);
    assert.deepEqual([item('p02/tiny.wav').print, item('p02/tiny.wav').probes, item('p02/tiny.wav').probes_reason], [null, [], 'too_short']);
    assert.match(item('p02/broken.wav').print_reason, /^bad_file: not a WAV file/);
    assert.deepEqual([item('_unknown/guest.wav').set, item('_unknown/guest.wav').person], ['unknown', '']);
    assert.deepEqual([item('_attack/p01/replay.wav').set, item('_attack/p01/replay.wav').person], ['attack', 'p01']);
    // The same sound gives the same print: the played-back buzz is clip-for-clip p01's.
    const replay = item('_attack/p01/replay.wav').print;
    const same = match.cosine(match.unit(replay), match.unit(item('p01/clip1.wav').print));
    assert.ok(same > 0.9, `the same buzz scored ${same}`);

    // The scorer takes the file as it is. Two "people": counts only, and no claim.
    const data = bench.readPrints(raw, out);
    assert.deepEqual(data.people, ['p01', 'p02']);
    assert.equal(data.dim, size);
    const result = bench.analyse(data, { lines: bench.linesFor('voice'), k: 4 });
    const text = bench.report(result);
    assert.equal(result.enough, false);
    assert.equal(result.suggested, null);
    assert.equal(text.includes('%'), false);
    assert.match(text, /This is too little for a rate/);
    const judged = result.run.rows.length;
    assert.equal(judged + 4 * result.enrolled.length, raw.items.length, 'every clip is either a template or a row');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

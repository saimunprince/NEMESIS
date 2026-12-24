'use strict';
// Clean-room black-box tests for electron/services/identity/match.js (docs/cleanroom/extras.md, section 3).
// The people are made-up directions in space; no real face or voice data.
const test = require('node:test');
const assert = require('node:assert/strict');
const match = require('../../electron/services/identity/match');

const { DEFAULTS, identify, prepareTemplates, unit, cosine, scoreAgainst, sameModel } = match;

/** A 128-number vector pointing mostly along axis `axis`, tilted by `tilt` toward axis `toward`. */
function dir(axis, tilt = 0, toward = (axis + 1) % 128, dim = 128) {
  const v = new Array(dim).fill(0);
  v[axis] = Math.cos(tilt);
  v[toward] += Math.sin(tilt);
  return v;
}
const near = (a, b) => Math.abs(a - b) < 1e-9;

test('exports exactly the members callers use', () => {
  for (const name of ['DEFAULTS', 'identify', 'prepareTemplates', 'unit', 'cosine', 'scoreAgainst', 'sameModel']) {
    assert.ok(name in match, name);
  }
});

test('DEFAULTS: face and voice lines, frozen', () => {
  assert.deepEqual({ ...DEFAULTS.face }, { dim: 128, accept: 0.5, candidate: 0.363, margin: 0.08, coherence: 0.45, minProbes: 2, maxProbes: 8 });
  assert.deepEqual({ ...DEFAULTS.voice }, { dim: 0, accept: 0.6, candidate: 0.45, margin: 0.1, coherence: 0.35, minProbes: 1, maxProbes: 4 });
  assert.ok(Object.isFrozen(DEFAULTS));
  assert.ok(Object.isFrozen(DEFAULTS.face));
  assert.ok(Object.isFrozen(DEFAULTS.voice));
});

test('unit: brings a vector to length 1, keeps direction', () => {
  const v = unit([3, 4, 0, 0, 0, 0, 0, 0]);
  assert.ok(near(v[0], 0.6) && near(v[1], 0.8));
  assert.ok(near(Math.hypot(...v), 1));
  assert.ok(Array.isArray(v));
});

test('unit: refuses bad input with null', () => {
  assert.equal(unit(null), null);
  assert.equal(unit([1, 2, 3]), null, 'fewer than 8 numbers');
  assert.equal(unit(new Array(4097).fill(1)), null, 'more than 4096 numbers');
  assert.equal(unit(new Array(8).fill(0)), null, 'zero length');
  assert.equal(unit([1, 2, 3, 4, 5, 6, 7, NaN]), null, 'not finite');
  assert.equal(unit([1, 2, 3, 4, 5, 6, 7, 8], 16), null, 'wrong dimension');
  assert.ok(unit(new Float32Array([1, 0, 0, 0, 0, 0, 0, 0])), 'typed arrays are fine');
  assert.ok(unit(['1', '0', '0', '0', '0', '0', '0', '0']), 'numeric strings are read as numbers');
});

test('cosine: dot product of equal-length vectors, -1 for different lengths', () => {
  assert.ok(near(cosine(unit(dir(0)), unit(dir(0))), 1));
  assert.ok(near(cosine(unit(dir(0)), unit(dir(1))), 0));
  assert.equal(cosine([1, 0], [1, 0, 0]), -1);
});

test('scoreAgainst: nearest template per reading, median over readings; -1 without templates', () => {
  const t = [unit(dir(0)), unit(dir(5))];
  const probes = [unit(dir(0)), unit(dir(5)), unit(dir(9))];
  // nearest per probe: 1, 1, 0 -> median 1
  assert.ok(near(scoreAgainst(probes, t), 1));
  assert.equal(scoreAgainst(probes, []), -1);
  // even count: mean of the two middle values (1 and 0)
  assert.ok(near(scoreAgainst([unit(dir(0)), unit(dir(9))], t), 0.5));
});

test('identify: recognized when one person passes the accept line clearly ahead', () => {
  const people = [{ id: 'ana', templates: [dir(0)] }, { id: 'bo', templates: [dir(40)] }];
  const r = identify([dir(0, 0.05), dir(0, 0.1)], people, DEFAULTS.face);
  assert.equal(r.verdict, 'recognized');
  assert.equal(r.profileId, 'ana');
  assert.equal(r.reason, 'match');
  assert.ok(r.score > 0.9);
  assert.ok(near(r.runnerUp, scoreAgainst([unit(dir(0, 0.05)), unit(dir(0, 0.1))], [unit(dir(40))])));
});

test('identify: ambiguous when the runner-up is past the candidate line and within the margin', () => {
  // Person B sits 0.1 rad from person A; the probe lies between them.
  const people = [{ id: 'a', templates: [dir(0)] }, { id: 'b', templates: [dir(0, 0.1)] }];
  const r = identify([dir(0, 0.05), dir(0, 0.05)], people, DEFAULTS.face);
  assert.deepEqual({ verdict: r.verdict, profileId: r.profileId, reason: r.reason }, { verdict: 'ambiguous', profileId: null, reason: 'two_people_close' });
});

test('identify: candidate below the accept line, unknown below the candidate line', () => {
  const people = [{ id: 'c', templates: [dir(0)] }];
  // cos(1.0) ~ 0.54 accept; cos(1.1) ~ 0.45 candidate; cos(1.3) ~ 0.27 none
  const cand = identify([dir(0, 1.1), dir(0, 1.1)], people, DEFAULTS.face);
  assert.equal(cand.verdict, 'candidate');
  assert.equal(cand.profileId, 'c');
  assert.equal(cand.reason, 'below_accept');
  const none = identify([dir(0, 1.3), dir(0, 1.3)], people, DEFAULTS.face);
  assert.equal(none.verdict, 'unknown');
  assert.equal(none.profileId, null);
  assert.equal(none.reason, 'no_match');
  assert.ok(none.score > 0.2 && none.score < 0.363);
  assert.equal(none.runnerUp, -1, 'no second person: runner-up -1');
});

test('identify: input problems are unknown with a reason, score 0', () => {
  const people = [{ id: 'a', templates: [dir(0)] }];
  assert.deepEqual(identify([dir(0)], people, DEFAULTS.face), { verdict: 'unknown', profileId: null, score: 0, runnerUp: 0, reason: 'bad_input' }, 'face needs 2 readings');
  assert.equal(identify(new Array(9).fill(dir(0)), people, DEFAULTS.face).reason, 'bad_input', 'more than 8 readings');
  assert.equal(identify([dir(0, 0, 1, 64), dir(0, 0, 1, 64)], people, DEFAULTS.face).reason, 'bad_input', 'face dim is 128');
  assert.equal(identify('nope', people, DEFAULTS.face).reason, 'bad_input');
  assert.equal(identify([dir(0), dir(60)], people, DEFAULTS.face).reason, 'incoherent', 'two readings that disagree');
  assert.equal(identify([dir(0), dir(0)], [], DEFAULTS.face).reason, 'nobody_enrolled');
  assert.equal(identify([dir(0), dir(0)], null, DEFAULTS.face).reason, 'nobody_enrolled');
  assert.equal(identify([dir(0), dir(0)], [{ id: 'x', templates: [] }, null, { id: 'y' }], DEFAULTS.face).reason, 'nobody_enrolled');
  assert.equal(identify([dir(0), dir(0)], [{ id: 'z', templates: [dir(0, 0, 1, 64)] }], DEFAULTS.face).reason, 'nobody_enrolled', 'templates of another size are skipped');
});

test('identify: voice takes any size that matches the templates, one reading is enough', () => {
  const v = (axis, tilt = 0) => dir(axis, tilt, axis + 1, 192);
  const r = identify([v(3, 0.05)], [{ id: 'vo', templates: [v(3)] }], DEFAULTS.voice);
  assert.equal(r.verdict, 'recognized');
  assert.equal(r.profileId, 'vo');
});

test('prepareTemplates: unit vectors rounded to 6 places; count and agreement checked', () => {
  const ok = prepareTemplates([dir(0, 0.01), dir(0, 0.02), dir(0, 0.03)], { dim: 128 });
  assert.equal(ok.ok, true);
  assert.equal(ok.templates.length, 3);
  for (const t of ok.templates) {
    assert.ok(near(Math.hypot(...t), 1) || Math.abs(Math.hypot(...t) - 1) < 1e-5);
    for (const x of t) assert.equal(Math.round(x * 1e6) / 1e6, x);
  }
  assert.deepEqual(prepareTemplates([dir(0), dir(0)]), { ok: false, reason: 'bad_input' }, 'fewer than 3 by default');
  assert.deepEqual(prepareTemplates(new Array(13).fill(dir(0))), { ok: false, reason: 'bad_input' }, 'more than 12 by default');
  assert.deepEqual(prepareTemplates([dir(0), dir(0), dir(70)]), { ok: false, reason: 'incoherent' });
  assert.equal(prepareTemplates([dir(0), dir(0)], { min: 2 }).ok, true);
  assert.equal(prepareTemplates([dir(0), dir(0), dir(0)], { dim: 64 }).ok, false);
});

test('sameModel: same non-empty name and same version only', () => {
  assert.equal(sameModel({ name: 'sface', version: '1' }, { name: 'sface', version: '1' }), true);
  assert.equal(sameModel({ name: ' sface ', version: '1 ' }, { name: 'sface', version: '1' }), true, 'trimmed');
  assert.equal(sameModel({ name: 'sface', version: '1' }, { name: 'sface', version: '2' }), false);
  assert.equal(sameModel({ name: 'sface', version: '1' }, { name: 'sface' }), false, 'missing version is another model');
  assert.equal(sameModel({ name: 'sface' }, { name: 'sface' }), true, 'both without version');
  assert.equal(sameModel({ name: '' }, { name: '' }), false, 'no name is no model');
  assert.equal(sameModel(null, { name: 'x' }), false);
  assert.equal(sameModel({ name: 'a', version: '1' }, { name: 'b', version: '1' }), false);
});

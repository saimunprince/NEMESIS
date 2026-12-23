'use strict';
// Clean-room black-box tests for electron/services/facelock-core.js (docs/cleanroom/services-a.md, section 1).
// Public API only.
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../../electron/services/facelock-core');

const DIM = 128;
const vec = (fn) => Array.from({ length: DIM }, (_, i) => fn(i));
const base = vec((i) => (i % 7) + 1);
const near = (n, d = 0.5) => base.map((v, i) => (i === n ? v + d : v));
// A vector orthogonal-ish to `base`: alternating signs.
const other = vec((i) => (i % 2 ? 1 : -1) * ((i % 5) + 1));

test('constants are the published limits', () => {
  assert.equal(core.EMBEDDING_DIM, 128);
  assert.equal(core.MIN_TEMPLATES, 3);
  assert.equal(core.MAX_TEMPLATES, 12);
  assert.equal(core.MIN_PROBES, 3);
  assert.equal(core.MAX_PROBES, 8);
  assert.equal(core.MATCH_THRESHOLD, 0.5);
  assert.equal(core.PROBE_COHERENCE_MIN, 0.45);
  assert.equal(core.TEMPLATE_COHERENCE_MIN, 0.3);
  assert.equal(core.PIN_LENGTH, 6);
  assert.equal(core.MAX_FREE_ATTEMPTS, 5);
  assert.deepEqual(core.LOCKOUT_STEPS_MS, [30000, 60000, 300000, 900000]);
  assert.equal(core.TICKET_TTL_MS, 120000);
  assert.deepEqual({ ...core.CLEAN_ATTEMPTS }, { failCount: 0, lockoutUntil: 0 });
  assert.ok(Object.isFrozen(core.CLEAN_ATTEMPTS));
});

test('normalizeEmbedding: unit length, null on any bad input', () => {
  const out = core.normalizeEmbedding(base);
  assert.equal(out.length, DIM);
  assert.ok(Math.abs(Math.hypot(...out) - 1) < 1e-9);
  assert.ok(Array.isArray(core.normalizeEmbedding(Float32Array.from(base))));
  assert.ok(core.normalizeEmbedding(base.map(String)), 'numeric strings are converted');
  assert.equal(core.normalizeEmbedding(base.slice(1)), null);
  assert.equal(core.normalizeEmbedding([...base, 1]), null);
  assert.equal(core.normalizeEmbedding(vec(() => 0)), null);
  assert.equal(core.normalizeEmbedding(base.map((v, i) => (i === 3 ? NaN : v))), null);
  assert.equal(core.normalizeEmbedding(base.map((v, i) => (i === 3 ? 'x' : v))), null);
  assert.equal(core.normalizeEmbedding(null), null);
  assert.equal(core.normalizeEmbedding('a'.repeat(128)), null);
});

test('cosine of two unit vectors is their dot product', () => {
  const a = core.normalizeEmbedding(base);
  assert.ok(Math.abs(core.cosine(a, a) - 1) < 1e-9);
  const e0 = vec((i) => (i === 0 ? 1 : 0));
  const e1 = vec((i) => (i === 1 ? 1 : 0));
  assert.equal(core.cosine(e0, e1), 0);
});

test('matchProbes: reasons bad_input, not_enrolled, incoherent, no_match, match', () => {
  const templates = [base, near(1), near(2)].map(core.normalizeEmbedding);
  assert.deepEqual(core.matchProbes([base, base], templates), { ok: false, score: 0, reason: 'bad_input' });
  assert.deepEqual(core.matchProbes(Array(9).fill(base), templates), { ok: false, score: 0, reason: 'bad_input' });
  assert.deepEqual(core.matchProbes([base, base, base], []), { ok: false, score: 0, reason: 'not_enrolled' });
  assert.deepEqual(core.matchProbes([base, base, base], null), { ok: false, score: 0, reason: 'not_enrolled' });

  const hit = core.matchProbes([base, near(5), near(9)], templates);
  assert.equal(hit.ok, true);
  assert.equal(hit.reason, 'match');
  assert.ok(hit.score > 0.99);

  const miss = core.matchProbes([other, other, other], templates);
  assert.equal(miss.ok, false);
  assert.equal(miss.reason, 'no_match');
  assert.ok(miss.score < 0.5);

  // Probes that do not agree among themselves: incoherent, even when the median matches.
  const mixed = core.matchProbes([base, base, other], templates);
  assert.equal(mixed.reason, 'incoherent');
  assert.equal(mixed.ok, false);
  assert.ok(mixed.score > 0.99, 'score is still reported');
});

test('matchProbes: the threshold argument is honoured', () => {
  const templates = [base, near(1), near(2)].map(core.normalizeEmbedding);
  const r = core.matchProbes([base, base, base], templates, 1.5);
  assert.equal(r.reason, 'no_match');
});

test('prepareTemplates: count, coherence with the first, 6-decimal rounding', () => {
  assert.deepEqual(core.prepareTemplates([base, base]), { ok: false, reason: 'bad_input' });
  assert.deepEqual(core.prepareTemplates(Array(13).fill(base)), { ok: false, reason: 'bad_input' });
  assert.deepEqual(core.prepareTemplates([base, base, base.slice(1)]), { ok: false, reason: 'bad_input' });
  assert.deepEqual(core.prepareTemplates([base, near(1), other]), { ok: false, reason: 'incoherent' });
  const ok = core.prepareTemplates([base, near(1), near(2)]);
  assert.equal(ok.ok, true);
  assert.equal(ok.templates.length, 3);
  for (const t of ok.templates) {
    assert.equal(t.length, DIM);
    for (const v of t) assert.equal(Math.round(v * 1e6) / 1e6, v);
  }
});

test('isValidPin: exactly 6 digits, not all the same, not a listed weak PIN', () => {
  for (const good of ['482915', '012345', '135790']) assert.equal(core.isValidPin(good), true, good);
  for (const bad of ['12345', '1234567', 'abcdef', '12345a', 482915, '', null, '000000', '999999', '123456', '654321', '123123', '112233', '121212']) {
    assert.equal(core.isValidPin(bad), false, String(bad));
  }
});

test('hashPin / verifyPin: scrypt record, salt reuse, wrong input refused', () => {
  const rec = core.hashPin('482915');
  assert.match(rec.salt, /^[0-9a-f]{32}$/);
  assert.match(rec.hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(core.hashPin('482915', rec.salt), rec);
  assert.notEqual(core.hashPin('482915').salt, rec.salt, 'a fresh salt each time');
  assert.equal(core.verifyPin('482915', rec), true);
  assert.equal(core.verifyPin('482916', rec), false);
  assert.equal(core.verifyPin('48291', rec), false);
  assert.equal(core.verifyPin(482915, rec), false);
  assert.equal(core.verifyPin('482915', null), false);
  assert.equal(core.verifyPin('482915', { salt: rec.salt }), false);
  assert.equal(core.verifyPin('482915', { salt: rec.salt, hash: 'zz' }), false);
  // The scrypt parameters are a stored-data contract: N=16384, r=8, p=1, 32-byte key.
  const crypto = require('crypto');
  const expected = crypto.scryptSync('482915', Buffer.from(rec.salt, 'hex'), 32, { N: 16384, r: 8, p: 1 }).toString('hex');
  assert.equal(rec.hash, expected);
});

test('attempts: five free, then 30 s, 1 min, 5 min, 15 min, and 15 min after that', () => {
  let s = { failCount: 0, lockoutUntil: 0 };
  const now = 1_000_000;
  const seen = [];
  for (let i = 0; i < 9; i += 1) {
    s = core.registerFailure(s, now);
    seen.push(s.lockoutUntil ? s.lockoutUntil - now : 0);
  }
  assert.deepEqual(seen, [0, 0, 0, 0, 30000, 60000, 300000, 900000, 900000]);
  assert.equal(core.attemptsLeft({ failCount: 2 }), 3);
  assert.equal(core.attemptsLeft({ failCount: 7 }), 0);
  assert.equal(core.attemptsLeft(null), 5);
  assert.deepEqual(core.registerFailure(undefined, now), { failCount: 1, lockoutUntil: 0 });
});

test('lockoutRemaining: 0 when over, capped at the longest step (clock set back)', () => {
  assert.equal(core.lockoutRemaining({ lockoutUntil: 0 }, 5), 0);
  assert.equal(core.lockoutRemaining({ lockoutUntil: 100 }, 100), 0);
  assert.equal(core.lockoutRemaining({ lockoutUntil: 130 }, 100), 30);
  assert.equal(core.lockoutRemaining({ lockoutUntil: 10 ** 12 }, 0), 900000);
  assert.equal(core.lockoutRemaining(null, 0), 0);
});

test('sanitizeState: anything incomplete is null (not enrolled); counters are cleaned', () => {
  const templates = [base, near(1), near(2)];
  const pin = core.hashPin('482915');
  const good = { enabled: true, templates, pin, createdAt: 5, updatedAt: '6', failCount: 2.7, lockoutUntil: -4, extra: 1 };
  const s = core.sanitizeState(good);
  assert.deepEqual(Object.keys(s).sort(), ['createdAt', 'enabled', 'failCount', 'lockoutUntil', 'pin', 'templates', 'updatedAt', 'version']);
  assert.equal(s.version, 1);
  assert.equal(s.enabled, true);
  assert.equal(s.createdAt, 5);
  assert.equal(s.updatedAt, 6);
  assert.equal(s.failCount, 2);
  assert.equal(s.lockoutUntil, 0);
  assert.deepEqual(s.pin, { salt: pin.salt, hash: pin.hash });
  assert.ok(Math.abs(Math.hypot(...s.templates[0]) - 1) < 1e-9);
  assert.equal(core.sanitizeState(null), null);
  assert.equal(core.sanitizeState({ ...good, enabled: 'true' }), null);
  assert.equal(core.sanitizeState({ ...good, templates: templates.slice(0, 2) }), null);
  assert.equal(core.sanitizeState({ ...good, pin: { salt: 'a' } }), null);
  assert.equal(core.sanitizeState({ ...good, pin: undefined }), null);
});

test('newTicket: 48 hex characters, valid for two minutes', () => {
  const t = core.newTicket(1000);
  assert.match(t.value, /^[0-9a-f]{48}$/);
  assert.equal(t.expiresAt, 1000 + 120000);
  assert.notEqual(core.newTicket(1000).value, t.value);
});

'use strict';
// Written from docs/cleanroom/services-a.md (clean-room, 24 Dec 2026).
//
// The arithmetic behind Face Lock. Nothing here touches Electron, the disk or the clock: callers
// hand in every timestamp. It compares face prints, vets an enrolment set, checks and hashes the
// PIN, runs the failure counter with its waiting ladder, cleans what came off disk and mints the
// short-lived tickets that management actions need.

const { randomBytes, scryptSync, timingSafeEqual } = require('crypto');

// Numbers published to the IPC layer, the People feature and the identity bench. Do not tune.
const NUMBERS = Object.freeze({
  TICKET_TTL_MS: 2 * 60 * 1000,
  PIN_LENGTH: 6,
  MAX_FREE_ATTEMPTS: 5,
  MIN_PROBES: 3,
  MAX_PROBES: 8,
  MIN_TEMPLATES: 3,
  MAX_TEMPLATES: 12,
  EMBEDDING_DIM: 128,
  // SFace crosses false accept and false reject near 0.363. A stranger let in is worse than an
  // owner asked twice, so the bar sits higher.
  MATCH_THRESHOLD: 0.5,
  TEMPLATE_COHERENCE_MIN: 0.3,
  PROBE_COHERENCE_MIN: 0.45,
});
const WAITS = [30, 60, 300, 900].map((s) => s * 1000);
const NO_FAILURES = Object.freeze({ failCount: 0, lockoutUntil: 0 });

const DIM = NUMBERS.EMBEDDING_DIM;
const CEILING_WAIT = Math.max(...WAITS);
const GUESSABLE = ['123456', '654321', '123123', '112233', '121212'];
// Stored-data contract: face_lock.json files on disk were hashed with exactly this.
const KDF = { keyLen: 32, cost: { N: 1 << 14, r: 8, p: 1 } };

function normalizeEmbedding(raw) {
  const ok = raw != null && typeof raw !== 'string' && raw.length === DIM;
  if (!ok) return null;
  const out = [];
  let energy = 0;
  for (let k = 0; k < DIM; k += 1) {
    const v = Number(raw[k]);
    if (!Number.isFinite(v)) return null;
    out.push(v);
    energy += v * v;
  }
  const norm = Math.sqrt(energy);
  return norm > 1e-6 ? out.map((v) => v / norm) : null;
}

function cosine(a, b) {
  let total = 0;
  for (let k = 0; k < DIM; k += 1) total += a[k] * b[k];
  return total;
}

function unitList(items, fewest, most) {
  if (!Array.isArray(items)) return null;
  if (items.length < fewest || items.length > most) return null;
  const out = items.map(normalizeEmbedding);
  return out.every(Boolean) ? out : null;
}

function middleValue(values) {
  const v = [...values].sort((p, q) => p - q);
  const half = Math.floor(v.length / 2);
  return v.length & 1 ? v[half] : (v[half - 1] + v[half]) / 2;
}

function lowestPairSimilarity(prints) {
  let low = Infinity;
  prints.forEach((p, i) => {
    for (const q of prints.slice(i + 1)) low = Math.min(low, cosine(p, q));
  });
  return low;
}

const verdict = (ok, score, reason) => ({ ok, score, reason });

function matchProbes(rawProbes, templates, threshold = NUMBERS.MATCH_THRESHOLD) {
  const shots = unitList(rawProbes, NUMBERS.MIN_PROBES, NUMBERS.MAX_PROBES);
  if (shots === null) return verdict(false, 0, 'bad_input');
  const enrolled = Array.isArray(templates) && templates.length > 0;
  if (!enrolled) return verdict(false, 0, 'not_enrolled');
  // One frame cannot decide alone: the attempt is the median of each frame's best similarity.
  const score = middleValue(shots.map((s) => Math.max(...templates.map((t) => cosine(s, t)))));
  // The frames of one attempt must show one face, whatever the score says.
  if (lowestPairSimilarity(shots) < NUMBERS.PROBE_COHERENCE_MIN) return verdict(false, score, 'incoherent');
  return score >= threshold ? verdict(true, score, 'match') : verdict(false, score, 'no_match');
}

function prepareTemplates(raw) {
  const set = unitList(raw, NUMBERS.MIN_TEMPLATES, NUMBERS.MAX_TEMPLATES);
  if (set === null) return { ok: false, reason: 'bad_input' };
  const [straight, ...turned] = set; // the first print faces the camera
  if (turned.some((p) => cosine(straight, p) < NUMBERS.TEMPLATE_COHERENCE_MIN)) return { ok: false, reason: 'incoherent' };
  const six = (v) => Math.round(v * 1e6) / 1e6;
  return { ok: true, templates: set.map((p) => p.map(six)) };
}

function isValidPin(pin) {
  if (typeof pin !== 'string' || pin.length !== NUMBERS.PIN_LENGTH || !/^[0-9]+$/.test(pin)) return false;
  if (new Set(pin).size === 1) return false; // 000000, 111111, ...
  return !GUESSABLE.includes(pin);
}

function hashPin(pin, saltHex) {
  const salt = typeof saltHex === 'string' ? Buffer.from(saltHex, 'hex') : randomBytes(16);
  const derived = scryptSync(String(pin), salt, KDF.keyLen, KDF.cost);
  return { salt: salt.toString('hex'), hash: derived.toString('hex') };
}

function verifyPin(pin, record) {
  const usable = record && typeof record.salt === 'string' && typeof record.hash === 'string';
  if (!usable || typeof pin !== 'string' || pin.length !== NUMBERS.PIN_LENGTH) return false;
  try {
    const expected = Buffer.from(record.hash, 'hex');
    const given = Buffer.from(hashPin(pin, record.salt).hash, 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected);
  } catch {
    return false;
  }
}

const countOf = (rec) => {
  const n = Number(rec ? rec.failCount : 0);
  return Number.isFinite(n) ? n : 0;
};

function attemptsLeft(rec) {
  return Math.max(0, NUMBERS.MAX_FREE_ATTEMPTS - countOf(rec));
}

function registerFailure(rec, nowMs) {
  const failCount = countOf(rec) + 1;
  const over = failCount - NUMBERS.MAX_FREE_ATTEMPTS;
  if (over < 0) return { failCount, lockoutUntil: 0 };
  return { failCount, lockoutUntil: nowMs + WAITS[Math.min(over, WAITS.length - 1)] };
}

function lockoutRemaining(rec, nowMs) {
  const until = Number(rec ? rec.lockoutUntil : 0);
  if (!(until > nowMs)) return 0;
  // A clock set backwards never stretches the wait beyond the longest rung.
  return Math.min(CEILING_WAIT, until - nowMs);
}

const finiteOrZero = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

// Damaged or partial data reads as "Face Lock not set up": a half-written file must never shut the
// owner out of their own app (and deleting the file is the documented way to remove the lock).
function sanitizeState(raw) {
  if (!raw || typeof raw !== 'object' || raw.enabled !== true) return null;
  const prints = unitList(raw.templates, NUMBERS.MIN_TEMPLATES, NUMBERS.MAX_TEMPLATES);
  const secret = raw.pin;
  const secretOk = secret && typeof secret === 'object' && typeof secret.salt === 'string' && typeof secret.hash === 'string';
  if (!prints || !secretOk) return null;
  const fails = finiteOrZero(raw.failCount);
  const until = finiteOrZero(raw.lockoutUntil);
  const clean = { version: 1, enabled: true, templates: prints };
  clean.pin = { hash: secret.hash, salt: secret.salt };
  clean.failCount = Math.max(0, Math.floor(fails));
  clean.lockoutUntil = Math.max(0, until);
  clean.createdAt = finiteOrZero(raw.createdAt);
  clean.updatedAt = finiteOrZero(raw.updatedAt);
  return clean;
}

function newTicket(nowMs) {
  return { expiresAt: nowMs + NUMBERS.TICKET_TTL_MS, value: randomBytes(24).toString('hex') };
}

module.exports = {
  ...NUMBERS,
  LOCKOUT_STEPS_MS: WAITS,
  CLEAN_ATTEMPTS: NO_FAILURES,
  attemptsLeft,
  cosine,
  hashPin,
  isValidPin,
  lockoutRemaining,
  matchProbes,
  newTicket,
  normalizeEmbedding,
  prepareTemplates,
  registerFailure,
  sanitizeState,
  verifyPin,
};

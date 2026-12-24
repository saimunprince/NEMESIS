'use strict';
// Written from docs/cleanroom/extras.md (clean-room, 24 Dec 2026).
//
// "Which enrolled person is this face or voice?" (docs/MULTI_USER_IDENTITY_PLAN.md 3.1).
// The answer is one of four verdicts and never a guess:
//   recognized - one person clears the accept line and nobody else is close behind
//   ambiguous  - the best clears the accept line, but a second person is within the margin
//   candidate  - the best only clears the lower candidate line (the caller may ask, not assume)
//   unknown    - bad readings, readings that disagree, nobody enrolled, or nobody near enough
// Works with any embedding model: every vector is scaled to length 1 and compared by cosine.
// Embeddings are biometric data, so this file writes nothing to any log.

const MIN_LEN = 8;
const MAX_LEN = 4096;
const TINY_NORM = 1e-6;

function freezeAll(obj) {
  for (const value of Object.values(obj)) {
    if (value && typeof value === 'object') freezeAll(value);
  }
  return Object.freeze(obj);
}

// First guesses, to be replaced by lines measured with tools/identity-bench.
const DEFAULTS = freezeAll({
  face: { dim: 128, accept: 0.5, candidate: 0.363, margin: 0.08, coherence: 0.45, minProbes: 2, maxProbes: 8 },
  // dim 0: any size; it only has to agree with the enrolled templates.
  voice: { dim: 0, accept: 0.6, candidate: 0.45, margin: 0.1, coherence: 0.35, minProbes: 1, maxProbes: 4 },
});

function isListLike(raw) {
  if (Array.isArray(raw)) return true;
  return ArrayBuffer.isView(raw) && !(raw instanceof DataView);
}

/** A fresh plain array of length 1 pointing the same way as `raw`, or null when it cannot be one. */
function unit(raw, dim) {
  if (!isListLike(raw)) return null;
  const size = raw.length;
  if (size < MIN_LEN || size > MAX_LEN) return null;
  if (dim && size !== dim) return null;
  const nums = new Array(size);
  let squares = 0;
  for (let i = 0; i < size; i += 1) {
    const n = Number(raw[i]);
    if (!Number.isFinite(n)) return null;
    nums[i] = n;
    squares += n * n;
  }
  const length = Math.sqrt(squares);
  if (!(length > TINY_NORM)) return null;
  for (let i = 0; i < size; i += 1) nums[i] /= length;
  return nums;
}

/** Dot product of two unit vectors of the same size; -1 when the sizes differ. */
function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return -1;
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += a[i] * b[i];
  return sum;
}

function median(values) {
  const sorted = [...values].sort((p, q) => p - q);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Per reading, the closest template; the person's score is the median of those. */
function scoreAgainst(probes, templates) {
  if (!Array.isArray(templates) || templates.length === 0) return -1;
  if (!Array.isArray(probes) || probes.length === 0) return -1;
  const nearest = probes.map((probe) => {
    let top = -Infinity;
    for (const t of templates) top = Math.max(top, cosine(probe, t));
    return top;
  });
  return median(nearest);
}

function verdict(kind, reason, profileId = null, score = 0, runnerUp = 0) {
  return { verdict: kind, profileId, score, runnerUp, reason };
}

function lowestPairCosine(vectors) {
  let lowest = Infinity;
  for (let i = 0; i < vectors.length; i += 1) {
    for (let j = i + 1; j < vectors.length; j += 1) lowest = Math.min(lowest, cosine(vectors[i], vectors[j]));
  }
  return lowest;
}

function readProbes(rawProbes, lines) {
  if (!Array.isArray(rawProbes)) return null;
  if (rawProbes.length < lines.minProbes || rawProbes.length > lines.maxProbes) return null;
  const first = rawProbes[0];
  const want = lines.dim || (isListLike(first) ? first.length : 0);
  const probes = [];
  for (const raw of rawProbes) {
    const v = unit(raw, want);
    if (!v) return null;
    probes.push(v);
  }
  return probes;
}

function identify(rawProbes, people, lines) {
  const probes = readProbes(rawProbes, lines);
  if (!probes) return verdict('unknown', 'bad_input');

  if (probes.length > 1 && lines.coherence > 0 && lowestPairCosine(probes) < lines.coherence) {
    return verdict('unknown', 'incoherent');
  }

  const size = probes[0].length;
  const enrolled = (Array.isArray(people) ? people : []).filter((p) => p
    && Array.isArray(p.templates)
    && p.templates.length > 0
    && p.templates[0]
    && p.templates[0].length === size);
  if (enrolled.length === 0) return verdict('unknown', 'nobody_enrolled');

  let best = null;
  let bestScore = -Infinity;
  let secondScore = -1;
  for (const person of enrolled) {
    const s = scoreAgainst(probes, person.templates);
    if (best === null || s > bestScore) {
      if (best !== null) secondScore = bestScore;
      best = person;
      bestScore = s;
    } else if (s > secondScore) {
      secondScore = s;
    }
  }

  if (bestScore >= lines.accept) {
    const close = secondScore >= lines.candidate && bestScore - secondScore < lines.margin;
    if (close) return verdict('ambiguous', 'two_people_close', null, bestScore, secondScore);
    return verdict('recognized', 'match', best.id, bestScore, secondScore);
  }
  if (bestScore >= lines.candidate) return verdict('candidate', 'below_accept', best.id, bestScore, secondScore);
  return verdict('unknown', 'no_match', null, bestScore, secondScore);
}

const round6 = (x) => Math.round(x * 1e6) / 1e6;

/** Enrolment samples to stored templates: unit vectors rounded to 6 places, or a refusal reason. */
function prepareTemplates(raw, { min = 3, max = 12, dim = 0, coherence = 0.3 } = {}) {
  if (!Array.isArray(raw) || raw.length < min || raw.length > max) return { ok: false, reason: 'bad_input' };
  const want = dim || (isListLike(raw[0]) ? raw[0].length : 0);
  const vectors = [];
  for (const sample of raw) {
    const v = unit(sample, want);
    if (!v) return { ok: false, reason: 'bad_input' };
    vectors.push(v);
  }
  for (const v of vectors) {
    if (cosine(vectors[0], v) < coherence) return { ok: false, reason: 'incoherent' };
  }
  return { ok: true, templates: vectors.map((v) => v.map(round6)) };
}

function trimmed(value) {
  return value == null ? '' : String(value).trim();
}

/** Same embedding model: equal non-empty names and equal versions (no version counts as ''). */
function sameModel(stored, given) {
  if (!stored || !given) return false;
  const name = trimmed(stored.name);
  if (!name || name !== trimmed(given.name)) return false;
  return trimmed(stored.version) === trimmed(given.version);
}

module.exports = { DEFAULTS, identify, prepareTemplates, unit, cosine, scoreAgainst, sameModel };

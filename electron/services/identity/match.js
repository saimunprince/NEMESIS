'use strict';
/**
 * "Whose face or voice is this?" among the enrolled people (docs/MULTI_USER_IDENTITY_PLAN.md 3.1).
 *
 * The answer is never a guess:
 *   recognized  one person passes the accept line, clearly ahead of everyone else
 *   ambiguous   someone passes, but a second person is too close behind
 *   candidate   the best person is near, below the accept line
 *   unknown     nobody is near, or the readings do not agree with each other
 *
 * Works for any model: vectors are compared by cosine after being brought to unit length.
 * The lines are handed in. The values in DEFAULTS are first values, not measured ones; they are
 * replaced by the numbers of tools/identity-bench once real, consenting people are recorded.
 */

/** SFace's makers give 0.363 as their balanced line; Face Lock opens at 0.5 (facelock-core.js). */
const DEFAULTS = Object.freeze({
  face: Object.freeze({ dim: 128, accept: 0.5, candidate: 0.363, margin: 0.08, coherence: 0.45, minProbes: 2, maxProbes: 8 }),
  // Speaker models differ in size; `dim` is checked against the enrolled templates instead.
  // `coherence`: the windows of one long stretch of speech must agree, or two people spoke in it.
  voice: Object.freeze({ dim: 0, accept: 0.6, candidate: 0.45, margin: 0.1, coherence: 0.35, minProbes: 1, maxProbes: 4 }),
});

function unit(raw, dim) {
  if (!raw || typeof raw.length !== 'number' || raw.length < 8 || raw.length > 4096) return null;
  if (dim && raw.length !== dim) return null;
  const out = new Array(raw.length);
  let sum = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const v = Number(raw[i]);
    if (!Number.isFinite(v)) return null;
    out[i] = v;
    sum += v * v;
  }
  const norm = Math.sqrt(sum);
  if (!(norm > 1e-6)) return null;
  for (let i = 0; i < out.length; i += 1) out[i] /= norm;
  return out;
}

function unitList(raw, min, max, dim) {
  if (!Array.isArray(raw) || raw.length < min || raw.length > max) return null;
  const out = [];
  for (const item of raw) {
    const vec = unit(item, dim || (out[0] && out[0].length));
    if (!vec) return null;
    out.push(vec);
  }
  return out;
}

function cosine(a, b) {
  if (a.length !== b.length) return -1;
  let dot = 0;
  for (let i = 0; i < a.length; i += 1) dot += a[i] * b[i];
  return dot;
}

function median(values) {
  const sorted = [...values].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function minPairwise(vectors) {
  let min = 1;
  for (let i = 0; i < vectors.length; i += 1) {
    for (let j = i + 1; j < vectors.length; j += 1) min = Math.min(min, cosine(vectors[i], vectors[j]));
  }
  return min;
}

/** One person's score: per reading the nearest template, then the median over the readings. */
function scoreAgainst(probes, templates) {
  if (!templates.length) return -1;
  return median(probes.map((probe) => {
    let best = -1;
    for (const t of templates) best = Math.max(best, cosine(probe, t));
    return best;
  }));
}

/**
 * @param {number[][]} rawProbes                         readings of ONE face or ONE stretch of speech
 * @param {{id: string, templates: number[][]}[]} people enrolled, consenting, enabled people only
 * @param {object} lines                                 DEFAULTS.face / DEFAULTS.voice or measured ones
 * @returns {{verdict: 'recognized'|'ambiguous'|'candidate'|'unknown', profileId: string|null, score: number, runnerUp: number, reason: string}}
 */
function identify(rawProbes, people, lines) {
  const none = (reason, score = 0, runnerUp = 0) => ({ verdict: 'unknown', profileId: null, score, runnerUp, reason });
  const probes = unitList(rawProbes, lines.minProbes, lines.maxProbes, lines.dim);
  if (!probes) return none('bad_input');
  if (probes.length > 1 && lines.coherence > 0 && minPairwise(probes) < lines.coherence) return none('incoherent');

  const scored = (people || [])
    .filter((p) => p && Array.isArray(p.templates) && p.templates.length && p.templates[0].length === probes[0].length)
    .map((p) => ({ id: p.id, score: scoreAgainst(probes, p.templates) }))
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return none('nobody_enrolled');

  const best = scored[0];
  const runnerUp = scored[1] ? scored[1].score : -1;
  if (best.score >= lines.accept) {
    if (runnerUp >= lines.candidate && best.score - runnerUp < lines.margin) {
      return { verdict: 'ambiguous', profileId: null, score: best.score, runnerUp, reason: 'two_people_close' };
    }
    return { verdict: 'recognized', profileId: best.id, score: best.score, runnerUp, reason: 'match' };
  }
  if (best.score >= lines.candidate) return { verdict: 'candidate', profileId: best.id, score: best.score, runnerUp, reason: 'below_accept' };
  return none('no_match', best.score, runnerUp);
}

/**
 * Prints are comparable only when the same model made them: the same name AND the same version
 * (a model's name with another version, or with no version, is another model). No name is no
 * model: never comparable.
 * @param {{name?: string, version?: string}|null} stored  as kept with the samples
 * @param {{name?: string, version?: string}|null} given   as the reading names it
 */
function sameModel(stored, given) {
  const name = (m) => String((m && m.name) ?? '').trim();
  const version = (m) => String((m && m.version) ?? '').trim();
  if (!name(stored) || !name(given)) return false;
  return name(stored) === name(given) && version(stored) === version(given);
}

/**
 * Enrolment samples: right shape, enough of them, and all one person. Returns unit vectors
 * rounded for storage.
 */
function prepareTemplates(raw, { min = 3, max = 12, dim = 0, coherence = 0.3 } = {}) {
  const templates = unitList(raw, min, max, dim);
  if (!templates) return { ok: false, reason: 'bad_input' };
  for (let i = 1; i < templates.length; i += 1) {
    if (cosine(templates[0], templates[i]) < coherence) return { ok: false, reason: 'incoherent' };
  }
  return { ok: true, templates: templates.map((t) => t.map((v) => Math.round(v * 1e6) / 1e6)) };
}

module.exports = { DEFAULTS, identify, prepareTemplates, unit, cosine, scoreAgainst, sameModel };

'use strict';
/**
 * Step 2 of the identity bench: a file of prints, judged by the app's own matcher.
 *
 *   node tools/identity-bench/score.js <prints.json> [--enrol K] [--enrol-condition <name>]
 *        [--accept 0.6] [--candidate 0.45] [--margin 0.1] [--coherence 0.35]
 *        [--no-sweep] [--out report.txt] [--json numbers.json]
 *
 * The prints file comes from voice_embed.py, or later from a face calibration with consenting
 * people: the shape is the same (README.md).
 *
 * Every decision is made by electron/services/identity/match.js, the file the app itself uses:
 * `prepareTemplates` and `identify` at enrolment, `identify` for every probe, `scoreAgainst` and
 * `cosine` for the plain scores. Nothing here compares two prints by its own arithmetic, so the
 * bench cannot drift from the app.
 *
 * For each person the first K clips that give an enrolment print enrol; every other clip is a
 * probe. A person the app would not enrol (too few clips, clips that do not agree, a voice or
 * face already enrolled under another name) is a stranger, and so are the people in _unknown.
 *
 * Every figure is printed with the counts it comes from. With fewer than 5 people enrolled or
 * fewer than 20 probes the report gives counts only: that is too little for a rate.
 * Nothing printed here is an accuracy claim about anyone who was not recorded.
 */
const fs = require('fs');
const path = require('path');

const match = require('../../electron/services/identity/match');
const { vectorToBytes, bytesToVector } = require('../../electron/services/identity/vault');
const faceCore = require('../../electron/services/facelock-core');

const FORMAT = 'jarvis-identity-prints';
const FORMAT_VERSION = 1;
const SETS = ['enrolled', 'unknown', 'attack'];
/** Below these the report gives counts only: too little for a rate. */
const MIN_PEOPLE = 5;
const MIN_PROBES = 20;

/**
 * The app's enrolment rules: electron/services/identity/service.js (`enrollVoice`, `enrollFace`,
 * and for the number of voice recordings VOICE_SAMPLES_MIN / VOICE_SAMPLES_MAX). They are not
 * exported there, so they are repeated here; tests/node/identity-bench.test.js reads service.js
 * and fails when the two stop matching.
 */
const ENROL_RULES = Object.freeze({
  voice: Object.freeze({
    samplesMin: 4,
    samplesMax: 10,
    options: (lines) => ({ min: 3, max: 12, coherence: lines.candidate }),
  }),
  face: Object.freeze({
    samplesMin: faceCore.MIN_TEMPLATES,
    samplesMax: faceCore.MAX_TEMPLATES,
    options: (lines) => ({ min: faceCore.MIN_TEMPLATES, max: faceCore.MAX_TEMPLATES, dim: lines.dim, coherence: faceCore.TEMPLATE_COHERENCE_MIN }),
  }),
});

function problem(message) {
  const err = new Error(message);
  err.code = 'identity_bench';
  return err;
}

// ── The prints file ──────────────────────────────────────────────────────────

function isVector(value) {
  return Array.isArray(value) && value.length >= 8 && value.length <= 4096 && value.every((v) => typeof v === 'number' && Number.isFinite(v));
}

/**
 * Checks a prints document and gives it back in the shape the rest of this file uses.
 * An item: { set, person, condition, file, print, probes }.
 *   print   one print of the whole sample: what enrolment would store (null when there is none)
 *   probes  the readings the app would judge together at recognition ([print] when left out)
 */
function readPrints(doc, source = '') {
  if (!doc || typeof doc !== 'object' || doc.format !== FORMAT) throw problem(`this is not a ${FORMAT} file`);
  if (doc.version !== FORMAT_VERSION) throw problem(`prints format version ${doc.version} is not known to this tool (it reads version ${FORMAT_VERSION})`);
  if (doc.modality !== 'voice' && doc.modality !== 'face') throw problem("modality must be 'voice' or 'face'");
  if (!Array.isArray(doc.items) || !doc.items.length) throw problem('the file has no items');
  const problems = [];
  let dim = 0;
  const items = doc.items.map((raw, index) => {
    const where = `item ${index}${raw && typeof raw.file === 'string' ? ` (${raw.file})` : ''}`;
    if (!raw || typeof raw !== 'object') { problems.push(`${where}: not an object`); return null; }
    const set = raw.set === undefined ? 'enrolled' : raw.set;
    if (!SETS.includes(set)) problems.push(`${where}: set must be one of ${SETS.join(', ')}`);
    const person = typeof raw.person === 'string' ? raw.person.trim() : '';
    if (!person && set !== 'unknown') problems.push(`${where}: person is missing`);
    const print = raw.print === undefined || raw.print === null ? null : raw.print;
    const probes = raw.probes === undefined || raw.probes === null ? (print ? [print] : []) : raw.probes;
    if (print && !isVector(print)) { problems.push(`${where}: print is not a list of 8 to 4096 numbers`); return null; }
    if (!Array.isArray(probes) || !probes.every(isVector)) { problems.push(`${where}: probes is not a list of prints`); return null; }
    for (const vector of print ? [print, ...probes] : probes) {
      if (!dim) dim = vector.length;
      else if (vector.length !== dim) { problems.push(`${where}: a print has ${vector.length} numbers, the others have ${dim}`); break; }
    }
    return {
      index,
      set,
      person,
      condition: typeof raw.condition === 'string' ? raw.condition.trim() : '',
      file: typeof raw.file === 'string' && raw.file ? raw.file : `item ${index}`,
      print,
      probes,
    };
  });
  if (problems.length) throw problem(`the prints file has problems: ${problems.slice(0, 8).join('; ')}${problems.length > 8 ? `; and ${problems.length - 8} more` : ''}`);
  return {
    source,
    modality: doc.modality,
    model: { name: String((doc.model && doc.model.name) || ''), version: String((doc.model && doc.model.version) || '') },
    dim,
    items,
    // People to enrol, in the order the file first names them.
    people: [...new Set(items.filter((item) => item.set === 'enrolled').map((item) => item.person))],
  };
}

/** The app's lines for this kind of print, with any given on the command line put over them. */
function linesFor(modality, given = {}) {
  const lines = { ...match.DEFAULTS[modality] };
  for (const key of ['accept', 'candidate', 'margin', 'coherence']) {
    if (given[key] === undefined) continue;
    if (typeof given[key] !== 'number' || !Number.isFinite(given[key])) throw problem(`--${key} needs a number`);
    lines[key] = given[key];
  }
  if (lines.candidate > lines.accept) throw problem('the candidate line cannot be above the accept line');
  if (lines.margin < 0) throw problem('the margin cannot be below 0');
  return lines;
}

// ── Enrolment and judging: the app's own functions ───────────────────────────

/** A template as the app keeps it: sealed as 32-bit numbers and read back (identity/vault.js). */
const asStored = (vector) => bytesToVector(vectorToBytes(vector));

function enrolmentClips(data, person, k, enrolCondition) {
  const own = data.items.filter((item) => item.set === 'enrolled' && item.person === person && item.print
    && (enrolCondition === null || enrolCondition === undefined || item.condition === enrolCondition));
  return { usable: own.length, first: own.length >= k ? own.slice(0, k) : null };
}

function checkK(modality, k) {
  const rules = ENROL_RULES[modality];
  if (!Number.isInteger(k) || k < rules.samplesMin || k > rules.samplesMax) {
    throw problem(`the app enrols a ${modality} from ${rules.samplesMin} to ${rules.samplesMax} samples, so --enrol must be in that range`);
  }
}

/**
 * Enrols everyone the app would enrol, in file order, at these lines.
 * Gives the people for `identify`, the items that became templates, and who was refused and why:
 *   too_few_clips     fewer than K clips with an enrolment print
 *   incoherent        the K clips do not agree with each other (the app asks to record again)
 *   bad_input         prints of the wrong size
 *   already_enrolled  the same voice or face is already there under another name
 */
function enrol(data, lines, k, { enrolCondition = null } = {}) {
  checkK(data.modality, k);
  const rules = ENROL_RULES[data.modality];
  const people = [];
  const used = new Set();
  const refused = [];
  for (const person of data.people) {
    const { usable, first } = enrolmentClips(data, person, k, enrolCondition);
    if (!first) { refused.push({ person, reason: 'too_few_clips', detail: `${usable} with an enrolment print` }); continue; }
    const prepared = match.prepareTemplates(first.map((item) => item.print), rules.options(lines));
    if (!prepared.ok) { refused.push({ person, reason: prepared.reason, detail: '' }); continue; }
    // The same check service.js makes before it stores anything: every new sample, in groups of
    // what one look may hold.
    const step = Math.max(1, Number(lines.maxProbes) || 1);
    let other = null;
    for (let i = 0; i < prepared.templates.length && !other; i += step) {
      const found = match.identify(prepared.templates.slice(i, i + step), people, { ...lines, minProbes: 1, coherence: 0 });
      if (found.verdict === 'recognized' || found.verdict === 'ambiguous') other = found;
    }
    if (other) {
      refused.push({ person, reason: 'already_enrolled', detail: other.profileId ? `too close to ${other.profileId}` : 'too close to two people' });
      continue;
    }
    people.push({ id: person, templates: prepared.templates.map(asStored) });
    for (const item of first) used.add(item);
  }
  return { people, used, refused };
}

const GENUINE = { recognized: 'right', ambiguous: 'not_sure', candidate: 'candidate', unknown: 'unknown' };

/**
 * Enrols, then hands every other clip to `identify` as the app would.
 * A row: { item, role, outcome, verdict, profileId, score, runnerUp, reason, alone }.
 *   role     genuine (an enrolled person's probe), stranger, attack
 *   outcome  genuine:  right | wrong_person | not_sure | candidate | unknown
 *            stranger: accepted | not_sure | candidate | unknown
 *            attack:   accepted | accepted_other | not_sure | candidate | unknown
 *            any:      no_print (the app would not have judged it) | bad_input | left_out
 *   alone    genuine rows only: the verdict when the probe's own person is left out of the
 *            enrolled people, so that the person is a stranger ('recognized' = taken for someone else)
 */
function judge(data, lines, k, options = {}) {
  const { people, used, refused } = enrol(data, lines, k, options);
  const enrolled = new Set(people.map((p) => p.id));
  const rows = [];
  for (const item of data.items) {
    if (used.has(item)) continue;
    let role = 'stranger';
    if (item.set === 'attack') role = 'attack';
    else if (item.set === 'enrolled' && enrolled.has(item.person)) role = 'genuine';
    const row = { item, role, outcome: '', verdict: '', profileId: null, score: 0, runnerUp: 0, reason: '', alone: null };
    rows.push(row);
    if (role === 'attack' && !enrolled.has(item.person)) { row.outcome = 'left_out'; continue; }
    if (!item.probes.length) { row.outcome = 'no_print'; continue; }
    const answer = match.identify(item.probes, people, lines);
    Object.assign(row, { verdict: answer.verdict, profileId: answer.profileId, score: answer.score, runnerUp: answer.runnerUp, reason: answer.reason });
    if (answer.reason === 'bad_input') { row.outcome = 'bad_input'; continue; }
    if (answer.verdict !== 'recognized') row.outcome = GENUINE[answer.verdict];
    else if (role === 'stranger') row.outcome = 'accepted';
    else if (role === 'attack') row.outcome = answer.profileId === item.person ? 'accepted' : 'accepted_other';
    else row.outcome = answer.profileId === item.person ? 'right' : 'wrong_person';
    if (role === 'genuine' && people.length > 1) {
      row.alone = match.identify(item.probes, people.filter((p) => p.id !== item.person), lines).verdict;
    }
  }
  return { lines, k, people, refused, rows };
}

const COUNT_KEY = { right: 'right', wrong_person: 'wrongPerson', not_sure: 'notSure', candidate: 'candidate', unknown: 'unknown', accepted: 'accepted', accepted_other: 'acceptedOther' };
const ALONE_KEY = { recognized: 'accepted', ambiguous: 'notSure', candidate: 'candidate', unknown: 'unknown' };

/** Counts over rows. `judged` leaves out clips with no print and bad input. */
function tally(rows) {
  const t = {
    genuine: { judged: 0, right: 0, wrongPerson: 0, notSure: 0, candidate: 0, unknown: 0, incoherent: 0, noPrint: 0, badInput: 0 },
    strangers: { judged: 0, accepted: 0, notSure: 0, candidate: 0, unknown: 0, noPrint: 0, badInput: 0, fromUnknown: 0, fromNotEnrolled: 0 },
    alone: { judged: 0, accepted: 0, notSure: 0, candidate: 0, unknown: 0 },
    attacks: { judged: 0, accepted: 0, acceptedOther: 0, notSure: 0, candidate: 0, unknown: 0, noPrint: 0, badInput: 0, leftOut: 0 },
  };
  for (const row of rows) {
    const group = row.role === 'genuine' ? t.genuine : row.role === 'stranger' ? t.strangers : t.attacks;
    if (row.outcome === 'left_out') { t.attacks.leftOut += 1; continue; }
    if (row.outcome === 'no_print') { group.noPrint += 1; continue; }
    if (row.outcome === 'bad_input') { group.badInput += 1; continue; }
    group.judged += 1;
    group[COUNT_KEY[row.outcome]] += 1;
    if (row.role === 'genuine' && row.reason === 'incoherent') t.genuine.incoherent += 1;
    if (row.role === 'stranger') t.strangers[row.item.set === 'unknown' ? 'fromUnknown' : 'fromNotEnrolled'] += 1;
    if (row.alone) { t.alone.judged += 1; t.alone[ALONE_KEY[row.alone]] += 1; }
  }
  return t;
}

/** An enrolled person's probe that was not given to them: "not sure", "near" or "nobody". */
const falseRejects = (genuine) => genuine.notSure + genuine.candidate + genuine.unknown;
/** Strangers taken for an enrolled person, of both kinds. */
const strangersAccepted = (t) => t.strangers.accepted + t.alone.accepted;

function groupBy(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    const name = key(row);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(row);
  }
  return groups;
}

// ── Plain scores: no line involved ───────────────────────────────────────────

/**
 * The score of every probe against every person, by the app's `scoreAgainst`.
 * Here everyone with K enrolment prints is enrolled, whatever the lines would say about them:
 * the scores describe the model on these recordings, not a choice of lines.
 */
function scores(data, lines, k, { enrolCondition = null } = {}) {
  checkK(data.modality, k);
  const people = [];
  const used = new Set();
  for (const person of data.people) {
    const { first } = enrolmentClips(data, person, k, enrolCondition);
    if (!first) continue;
    const prepared = match.prepareTemplates(first.map((item) => item.print), { min: k, max: k, dim: lines.dim, coherence: -2 });
    if (!prepared.ok) continue;
    people.push({ id: person, templates: prepared.templates.map(asStored) });
    for (const item of first) used.add(item);
  }
  const same = [];
  const different = [];
  const attack = [];
  const windows = [];
  for (const item of data.items) {
    if (used.has(item) || item.probes.length < lines.minProbes || item.probes.length > lines.maxProbes) continue;
    const units = item.probes.map((probe) => match.unit(probe, lines.dim));
    if (units.some((unit) => !unit)) continue;
    if (units.length > 1) {
      let lowest = 1;
      for (let i = 0; i < units.length; i += 1) for (let j = i + 1; j < units.length; j += 1) lowest = Math.min(lowest, match.cosine(units[i], units[j]));
      windows.push({ score: lowest, item });
    }
    const own = people.find((p) => p.id === item.person);
    if (item.set === 'attack') {
      if (own) attack.push({ score: match.scoreAgainst(units, own.templates), item, against: own.id });
      continue;
    }
    for (const p of people) {
      const entry = { score: match.scoreAgainst(units, p.templates), item, against: p.id };
      if (item.set === 'enrolled' && p === own) same.push(entry);
      else different.push(entry);
    }
  }
  return { people, same, different, attack, windows };
}

function summary(values) {
  if (!values.length) return { n: 0, min: null, median: null, max: null };
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return { n: sorted.length, min: sorted[0], median: sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2, max: sorted[sorted.length - 1] };
}

/**
 * The equal-error point: the line at which the share of same-person scores below it and the share
 * of different-person scores at or above it are as close as they get. Lines are tried in
 * hundredths; where several give the same counts the middle one is taken (`lineLow`..`lineHigh`).
 */
function equalError(same, different) {
  if (!same.length || !different.length) return null;
  let smallest = Infinity;
  let found = [];
  for (let step = -100; step <= 100; step += 1) {
    const line = step / 100;
    const below = same.reduce((n, s) => n + (s < line ? 1 : 0), 0);
    const reach = different.reduce((n, s) => n + (s >= line ? 1 : 0), 0);
    const gap = Math.abs(below / same.length - reach / different.length);
    if (gap < smallest - 1e-12) { smallest = gap; found = [{ line, below, reach }]; }
    else if (Math.abs(gap - smallest) <= 1e-12) found.push({ line, below, reach });
  }
  const pick = found[Math.floor((found.length - 1) / 2)];
  return { line: pick.line, lineLow: found[0].line, lineHigh: found[found.length - 1].line, below: pick.below, same: same.length, reach: pick.reach, different: different.length };
}

/** The 95% range (Wilson) a count leaves open for the share behind it: [low, high], each 0..1. */
function range95(x, n) {
  if (!n) return [0, 1];
  const z = 1.96;
  const p = x / n;
  const scale = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / scale;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / scale;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

// ── Sweeps and suggested lines ───────────────────────────────────────────────

function grid(from, to, step) {
  const out = [];
  for (let i = Math.round(from * 100); i <= Math.round(to * 100); i += Math.round(step * 100)) out.push(i / 100);
  return out;
}

const withValue = (values, value) => [...new Set([...values, value])].sort((a, b) => a - b);

/** One line moved over `values`, the others as in `base`. Each row is a full run of `judge`. */
function sweep(data, base, k, options, name, values) {
  return values.map((value) => {
    const lines = { ...base, [name]: value };
    // A candidate line is never above the accept line.
    if (lines.candidate > lines.accept) lines.candidate = lines.accept;
    const run = judge(data, lines, k, options);
    return { value, lines, enrolled: run.people.length, people: data.people.length, tally: tally(run.rows) };
  });
}

/**
 * Lines these recordings would support, each from a stated rule:
 *   equalErrorLine   where same-person and different-person scores are wrong equally often
 *   noStrangerLine   the lowest accept line at which no stranger is accepted, with no margin
 *                    (so the margin hides nothing). Strangers are the people in _unknown, the
 *                    people the app would not enrol, and every enrolled person with their own
 *                    enrolment left out.
 *   candidate        the lower of the two
 *   accept           the higher of the two (raised further if a stranger still gets through).
 *                    `usable` is false when that takes it to 1: a stranger scores like the
 *                    person's own clips, and no lines are suggested.
 *   margin           kept as it is. With an accept line no stranger reaches, no probe can go to
 *                    the wrong person either (the wrong person's score would have let the same
 *                    probe through as a stranger), so these recordings show only what the
 *                    margin costs: `marginCost` right answers that it turns into "not sure".
 */
function suggest(data, base, k, options, equal) {
  const at = (lines) => {
    const run = judge(data, lines, k, options);
    return { run, tally: tally(run.rows) };
  };
  const equalErrorLine = Math.min(1, Math.max(0, equal.line));
  let noStrangerLine = 1.01;
  for (let step = 0; step <= 101; step += 1) {
    const accept = step / 100;
    if (strangersAccepted(at({ ...base, accept, candidate: Math.min(equalErrorLine, accept), margin: 0 }).tally) === 0) { noStrangerLine = accept; break; }
  }
  const candidate = Math.min(equalErrorLine, noStrangerLine);
  let accept = 1.01;
  let plain = null;
  for (let step = Math.round(Math.max(equalErrorLine, noStrangerLine) * 100); step <= 101; step += 1) {
    plain = at({ ...base, accept: step / 100, candidate, margin: 0 }).tally;
    if (strangersAccepted(plain) === 0) { accept = step / 100; break; }
  }
  const lines = { ...base, accept, candidate };
  const final = at(lines);
  return {
    lines,
    // False when a stranger scores as high as a person's own clips: then no line keeps strangers out.
    usable: accept < 1,
    equalErrorLine,
    noStrangerLine,
    marginCost: plain.genuine.right - final.tally.genuine.right,
    enrolled: final.run.people.map((p) => p.id),
    refused: final.run.refused,
    tally: final.tally,
  };
}

// ── The whole analysis ───────────────────────────────────────────────────────

function inventory(data) {
  const of = (set) => data.items.filter((item) => item.set === set);
  const unknown = of('unknown');
  const attack = of('attack');
  const strangerNames = new Set(unknown.map((item) => item.person).filter(Boolean));
  return {
    // A name used both for a person to enrol and in _unknown: most likely a filing mistake.
    inBoth: data.people.filter((person) => strangerNames.has(person)),
    people: data.people.length,
    clips: of('enrolled').length,
    withPrint: of('enrolled').filter((item) => item.print).length,
    withProbes: of('enrolled').filter((item) => item.probes.length).length,
    unknownClips: unknown.length,
    unknownPeople: new Set(unknown.map((item) => item.person).filter(Boolean)).size,
    unknownUnnamed: unknown.filter((item) => !item.person).length,
    attackClips: attack.length,
    attackPeople: new Set(attack.map((item) => item.person)).size,
  };
}

const enoughFor = (people, probes) => people >= MIN_PEOPLE && probes >= MIN_PROBES;

function analyse(data, { lines, k, enrolCondition = null, sweeps = true, linesFrom = '' } = {}) {
  const options = { enrolCondition };
  const run = judge(data, lines, k, options);
  const counts = tally(run.rows);
  const plain = scores(data, lines, k, options);
  const scoresEnough = enoughFor(plain.people.length, plain.same.length) && plain.different.length >= MIN_PROBES;
  const equal = scoresEnough ? equalError(plain.same.map((s) => s.score), plain.different.map((s) => s.score)) : null;
  const judged = run.rows.filter((row) => row.outcome !== 'left_out');
  const result = {
    file: data.source,
    modality: data.modality,
    model: data.model,
    dim: data.dim,
    k,
    enrolCondition,
    lines,
    linesFrom,
    inventory: inventory(data),
    run,
    enrolled: run.people.map((p) => p.id),
    refused: run.refused,
    tally: counts,
    enough: enoughFor(run.people.length, counts.genuine.judged),
    byCondition: [...groupBy(judged, (row) => row.item.condition)].map(([condition, rows]) => ({ condition, tally: tally(rows) })),
    byPerson: [...groupBy(run.rows.filter((row) => row.role === 'genuine'), (row) => row.item.person)].map(([person, rows]) => ({ person, tally: tally(rows) })),
    scores: {
      people: plain.people.map((p) => p.id),
      enough: scoresEnough,
      same: summary(plain.same.map((s) => s.score)),
      different: summary(plain.different.map((s) => s.score)),
      attack: summary(plain.attack.map((s) => s.score)),
      windows: { ...summary(plain.windows.map((s) => s.score)), belowCoherence: plain.windows.filter((s) => s.score < lines.coherence).length },
      closest: [...plain.different].sort((a, b) => b.score - a.score).slice(0, 5).map((s) => ({ score: s.score, file: s.item.file, against: s.against })),
      equalError: equal,
    },
    sweeps: null,
    suggested: equal ? suggest(data, lines, k, options, equal) : null,
  };
  if (sweeps) {
    result.sweeps = {
      accept: sweep(data, lines, k, options, 'accept', withValue(grid(0.2, 0.95, 0.05), lines.accept)),
      candidate: sweep(data, lines, k, options, 'candidate', withValue(grid(0.2, 0.95, 0.05), lines.candidate).filter((value) => value <= lines.accept)),
      margin: sweep(data, lines, k, options, 'margin', withValue([...grid(0, 0.2, 0.02), 0.25, 0.3], lines.margin)),
    };
  }
  return result;
}

// ── The report ───────────────────────────────────────────────────────────────

const percent = (x, n) => `${((100 * x) / n).toFixed(1)}%`;
const score3 = (value) => (value === null ? '-' : value.toFixed(3));
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** "3 of 120 (2.5%, 95% range 0.9% to 7.1%)", or the count alone when it is too little for a rate. */
function rateText(x, n, enough) {
  if (!n) return 'none judged';
  const count = `${x} of ${n}`;
  if (!enough) return count;
  if (n < MIN_PROBES) return `${count} (too few for a rate)`;
  const [low, high] = range95(x, n);
  return `${count} (${percent(x, n)}, 95% range ${(100 * low).toFixed(1)}% to ${(100 * high).toFixed(1)}%)`;
}

/** For tables: "3/120 2.5%", or "3/120" when it is too little for a rate. */
function cell(x, n, enough) {
  if (!n) return '-';
  return enough && n >= MIN_PROBES ? `${x}/${n} ${percent(x, n)}` : `${x}/${n}`;
}

function table(head, rows) {
  const widths = head.map((title, i) => Math.max(title.length, ...rows.map((row) => String(row[i]).length)));
  const line = (cells) => `  ${cells.map((value, i) => String(value).padEnd(widths[i])).join('  ')}`.trimEnd();
  return [line(head), line(widths.map((width) => '-'.repeat(width))), ...rows.map(line)];
}

const TOO_LITTLE = 'This is too little for a rate';

function tooLittle(people, probes) {
  return `${TOO_LITTLE}: ${plural(people, 'person', 'people')} enrolled and ${plural(probes, 'probe', 'probes')} of theirs judged. A rate needs at least ${MIN_PEOPLE} people and ${MIN_PROBES} probes, so only counts are shown.`;
}

function notJudged(group) {
  const parts = [];
  if (group.noPrint) parts.push(`${group.noPrint} more gave no print, so the app would not have judged ${group.noPrint === 1 ? 'it' : 'them'}`);
  if (group.badInput) parts.push(`${group.badInput} more ${group.badInput === 1 ? 'was' : 'were'} turned away as bad input (the wrong number of readings, or a print of the wrong size)`);
  return parts.length ? `; ${parts.join('; ')}` : '';
}

function refusedText(entry) {
  const why = {
    too_few_clips: 'too few clips',
    incoherent: 'the clips do not agree with each other; the app would ask to record again',
    bad_input: 'the prints are not the size the app takes',
    already_enrolled: 'the app would answer "already enrolled"',
  }[entry.reason] || entry.reason;
  return `${entry.person}: ${why}${entry.detail ? ` (${entry.detail})` : ''}`;
}

function tallyText(t, enough) {
  const out = [];
  const g = t.genuine;
  out.push(`  Probes of enrolled people: ${g.judged} judged${notJudged(g)}`);
  if (g.judged) {
    out.push(`    right person                         ${rateText(g.right, g.judged, enough)}`);
    out.push(`    WRONG person (false accept)          ${rateText(g.wrongPerson, g.judged, enough)}`);
    out.push(`    not recognised (false reject)        ${rateText(falseRejects(g), g.judged, enough)}`);
    out.push(`      of these: "not sure", two people close ${g.notSure}; near, below the accept line ${g.candidate}; nobody near ${g.unknown}${g.incoherent ? ` (${g.incoherent} because the windows of one clip disagreed)` : ''}`);
  }
  const s = t.strangers;
  out.push(`  Probes of strangers: ${s.judged} judged (${s.fromUnknown} from _unknown, ${s.fromNotEnrolled} of people the app did not enrol)${notJudged(s)}`);
  if (s.judged) {
    out.push(`    left unknown                         ${rateText(s.unknown, s.judged, enough)}`);
    out.push(`    near someone, not accepted           ${rateText(s.notSure + s.candidate, s.judged, enough)}`);
    out.push(`    ACCEPTED as someone (false accept)   ${rateText(s.accepted, s.judged, enough)}`);
  }
  const a = t.alone;
  out.push(`  Enrolled people as strangers (each probe judged again with its own person left out): ${a.judged} judged`);
  if (a.judged) {
    out.push(`    left unknown                         ${rateText(a.unknown, a.judged, enough)}`);
    out.push(`    near someone, not accepted           ${rateText(a.notSure + a.candidate, a.judged, enough)}`);
    out.push(`    ACCEPTED as someone else (false accept) ${rateText(a.accepted, a.judged, enough)}`);
  }
  const x = t.attacks;
  out.push(`  Played-back clips: ${x.judged} judged${notJudged(x)}${x.leftOut ? `; ${x.leftOut} more ${x.leftOut === 1 ? 'is of a person who is not enrolled and was' : 'are of people who are not enrolled and were'} left out` : ''}`);
  if (x.judged) {
    out.push(`    ACCEPTED as the person played back   ${rateText(x.accepted, x.judged, enough)}`);
    out.push(`    accepted as someone else             ${rateText(x.acceptedOther, x.judged, enough)}`);
    out.push(`    not accepted                         ${rateText(x.judged - x.accepted - x.acceptedOther, x.judged, enough)}`);
  }
  return out;
}

function sweepTable(name, rows, inUse) {
  const head = [name, 'enrolled', 'right', 'wrong person', 'not sure', 'below the line', 'stranger accepted', 'as stranger accepted', 'played back accepted'];
  return table(head, rows.map((row) => {
    const t = row.tally;
    const enough = enoughFor(row.enrolled, t.genuine.judged);
    return [
      `${row.value}${row.value === inUse ? ' *' : ''}`,
      `${row.enrolled}/${row.people}`,
      cell(t.genuine.right, t.genuine.judged, enough),
      cell(t.genuine.wrongPerson, t.genuine.judged, enough),
      cell(t.genuine.notSure, t.genuine.judged, enough),
      cell(t.genuine.candidate + t.genuine.unknown, t.genuine.judged, enough),
      cell(t.strangers.accepted, t.strangers.judged, enough),
      cell(t.alone.accepted, t.alone.judged, enough),
      cell(t.attacks.accepted + t.attacks.acceptedOther, t.attacks.judged, enough),
    ];
  }));
}

function report(result) {
  const out = [];
  const say = (line = '') => out.push(line);
  const { lines, inventory: inv, tally: t, scores: sc } = result;
  const kind = result.modality;

  say(`Identity bench: ${kind} prints judged by the app's own matcher (electron/services/identity/match.js)`);
  if (result.file) say(`File: ${result.file}`);
  say(`Model: ${result.model.name || '(not named)'}, ${result.dim} numbers per print`);
  say('This describes these recordings only. It is not an accuracy claim about anyone else.');
  say();
  say(`Lines in use: accept ${lines.accept}, candidate ${lines.candidate}, margin ${lines.margin}, coherence ${lines.coherence}${result.linesFrom ? ` (${result.linesFrom})` : ''}`);
  say(`Enrolment: the first ${result.k} clips of each person${result.enrolCondition === null ? '' : ` in "${result.enrolCondition || '(no condition)'}"`} that give an enrolment print, by the app's own rules. Every other clip is a probe.`);
  say();

  say('IN THE FILE');
  say(`  People to enrol: ${inv.people}, with ${plural(inv.clips, 'clip', 'clips')} (${inv.withPrint} give an enrolment print, ${inv.withProbes} give live prints)`);
  say(`  Not enrolled (_unknown): ${plural(inv.unknownClips, 'clip', 'clips')}${inv.unknownClips ? `, ${inv.unknownClips - inv.unknownUnnamed} of ${plural(inv.unknownPeople, 'named person', 'named people')} and ${inv.unknownUnnamed} with no name` : ''}`);
  say(`  Played back (_attack): ${plural(inv.attackClips, 'clip', 'clips')}${inv.attackClips ? ` of ${plural(inv.attackPeople, 'person', 'people')}` : ''}`);
  if (inv.inBoth.length) say(`  Note: ${inv.inBoth.join(', ')} ${inv.inBoth.length === 1 ? 'is a name' : 'are names'} used both for a person to enrol and in _unknown. If that is one person, the _unknown clips are judged as a stranger's: move them or rename the folder.`);
  say();

  say('AT THE LINES IN USE');
  say(`  Enrolled: ${result.enrolled.length} of ${inv.people} people${result.enrolled.length ? ` (${result.enrolled.join(', ')})` : ''}`);
  for (const entry of result.refused) say(`  Not enrolled, so a stranger here: ${refusedText(entry)}`);
  if (!result.enough) say(`  ${tooLittle(result.enrolled.length, t.genuine.judged)}`);
  for (const line of tallyText(t, result.enough)) say(line);
  say();

  if (result.byCondition.length > 1 || (result.byCondition[0] && result.byCondition[0].condition)) {
    say('PER CONDITION (the same lines; a probe counts under the condition it was recorded in)');
    for (const line of table(
      ['condition', 'right', 'wrong person', 'not recognised', 'stranger left unknown', 'stranger accepted', 'as stranger accepted', 'played back accepted'],
      result.byCondition.map(({ condition, tally: c }) => [
        condition || '(none)',
        cell(c.genuine.right, c.genuine.judged, result.enough),
        cell(c.genuine.wrongPerson, c.genuine.judged, result.enough),
        cell(falseRejects(c.genuine), c.genuine.judged, result.enough),
        cell(c.strangers.unknown, c.strangers.judged, result.enough),
        cell(c.strangers.accepted, c.strangers.judged, result.enough),
        cell(c.alone.accepted, c.alone.judged, result.enough),
        cell(c.attacks.accepted + c.attacks.acceptedOther, c.attacks.judged, result.enough),
      ]),
    )) say(line);
    say();
  }

  if (result.byPerson.length) {
    say('PER PERSON (probes of enrolled people)');
    for (const line of table(
      ['person', 'right', 'wrong person', 'not recognised', 'accepted as someone else when left out'],
      result.byPerson.map(({ person, tally: p }) => [
        person,
        cell(p.genuine.right, p.genuine.judged, result.enough),
        cell(p.genuine.wrongPerson, p.genuine.judged, result.enough),
        cell(falseRejects(p.genuine), p.genuine.judged, result.enough),
        cell(p.alone.accepted, p.alone.judged, result.enough),
      ]),
    )) say(line);
    say();
  }

  say('SCORES (the plain scores behind the answers; no line is involved)');
  say(`  Here everyone with ${result.k} enrolment prints is enrolled, whatever the lines say: ${sc.people.length} people.`);
  const spread = (title, s) => say(`  ${title} ${plural(s.n, 'comparison', 'comparisons')}${s.n ? `: lowest ${score3(s.min)}, median ${score3(s.median)}, highest ${score3(s.max)}` : ''}`);
  spread('same person       ', sc.same);
  spread('different people  ', sc.different);
  spread('played back       ', sc.attack);
  if (sc.closest.length) {
    say('  The highest scores between different people:');
    for (const entry of sc.closest) say(`    ${score3(entry.score)}  ${entry.file} against ${entry.against}`);
  }
  if (sc.windows.n) {
    say(`  Clips cut into several windows: ${sc.windows.n}. The windows of one clip agree at least ${score3(sc.windows.min)} (median ${score3(sc.windows.median)}); ${sc.windows.belowCoherence} of ${sc.windows.n} fall below the coherence line ${lines.coherence}, and the app answers "unknown" for those.`);
  }
  if (sc.equalError) {
    const e = sc.equalError;
    say(`  Equal-error point: line ${e.line}${e.lineLow === e.lineHigh ? '' : ` (the same counts from ${e.lineLow} to ${e.lineHigh})`}. ${e.below} of ${e.same} same-person comparisons fall below it (${percent(e.below, e.same)}) and ${e.reach} of ${e.different} different-person comparisons reach it (${percent(e.reach, e.different)}).`);
  } else {
    say(`  Equal-error point: not worked out. ${TOO_LITTLE}: ${sc.people.length} people, ${sc.same.n} same-person and ${sc.different.n} different-person comparisons (at least ${MIN_PEOPLE} people and ${MIN_PROBES} of each are needed).`);
  }
  say();

  if (result.sweeps) {
    say('SWEEPS (one line moved, the others as in use; every row enrols and judges again; * is the line in use)');
    say(`  The accept line (candidate ${lines.candidate}, or the accept line where that is lower; margin ${lines.margin})`);
    for (const line of sweepTable('accept', result.sweeps.accept, lines.accept)) say(line);
    say();
    say(`  The candidate line (accept ${lines.accept}, margin ${lines.margin})`);
    for (const line of sweepTable('candidate', result.sweeps.candidate, lines.candidate)) say(line);
    say();
    say(`  The margin (accept ${lines.accept}, candidate ${lines.candidate})`);
    for (const line of sweepTable('margin', result.sweeps.margin, lines.margin)) say(line);
    say();
  }

  say('SUGGESTED LINES (from these recordings only)');
  if (!result.suggested) {
    say(`  None. ${TOO_LITTLE}, so it is too little to set a line: ${sc.people.length} people, ${sc.same.n} same-person and ${sc.different.n} different-person comparisons.`);
  } else if (!result.suggested.usable) {
    say(`  equal-error line                 ${result.suggested.equalErrorLine}`);
    say('  lowest line no stranger reached  none below 1');
    say('  No lines are suggested: a stranger scores as high as a person\'s own clips, so no accept line keeps every stranger out.');
    say('  Look at "The highest scores between different people" above. The same recording may be in two folders, or two folders may hold one person.');
  } else {
    const s = result.suggested;
    const strangers = s.tally.strangers.judged + s.tally.alone.judged;
    const enough = enoughFor(s.enrolled.length, s.tally.genuine.judged);
    say(`  equal-error line                 ${s.equalErrorLine}`);
    say(`  lowest line no stranger reached  ${s.noStrangerLine} (with no margin, so the margin hides nothing)`);
    say(`  candidate  ${s.lines.candidate}   the lower of the two`);
    say(`  accept     ${s.lines.accept}   ${s.lines.accept > Math.max(s.equalErrorLine, s.noStrangerLine) ? 'above both: with this candidate line a stranger still got through lower down' : 'the higher of the two'}`);
    say(`  margin     ${s.lines.margin}   kept, not measured: above a line no stranger reaches, no probe can go to the wrong person, so these recordings show only its cost (${plural(s.marginCost, 'right answer', 'right answers')} turned into "not sure")`);
    say(`  coherence  ${s.lines.coherence}   kept: this tool does not set it`);
    if (s.lines.candidate === s.lines.accept) say('  The two lines are the same: these recordings show no band between them. More people or harder recordings are needed to set them apart.');
    say('  With these lines:');
    say(`  Enrolled: ${s.enrolled.length} of ${inv.people} people`);
    for (const entry of s.refused) say(`  Not enrolled, so a stranger here: ${refusedText(entry)}`);
    if (!enough) say(`  ${tooLittle(s.enrolled.length, s.tally.genuine.judged)}`);
    for (const line of tallyText(s.tally, enough)) say(line);
    if (strangers >= MIN_PROBES && strangersAccepted(s.tally) === 0) {
      say(`  "0 of ${strangers}" strangers is not "never": with that few the true share could still be up to ${(100 * range95(0, strangers)[1]).toFixed(1)}%.`);
    }
    say(`  The whole report with them: node tools/identity-bench/score.js <file> --accept ${s.lines.accept} --candidate ${s.lines.candidate} --margin ${s.lines.margin}`);
    say('  This tool changes nothing in the app. The lines are in electron/services/identity/match.js (DEFAULTS) and are changed by hand.');
  }
  say();
  say('The recordings and the prints file are biometric data of the people who agreed: keep them on this PC and delete them when you are done.');
  return out.join('\n');
}

/** The numbers of the report without any print, for --json. */
function numbers(result) {
  const { run, ...rest } = result;
  return {
    ...rest,
    rows: run.rows.map((row) => ({
      file: row.item.file, set: row.item.set, person: row.item.person, condition: row.item.condition,
      role: row.role, outcome: row.outcome, verdict: row.verdict, answer: row.profileId, score: row.score, runnerUp: row.runnerUp, reason: row.reason, alone: row.alone,
    })),
  };
}

// ── Command line ─────────────────────────────────────────────────────────────

const USAGE = [
  'node tools/identity-bench/score.js <prints.json> [--enrol K] [--enrol-condition <name>]',
  '     [--accept N] [--candidate N] [--margin N] [--coherence N] [--no-sweep] [--out report.txt] [--json numbers.json]',
].join('\n');

function parseArgs(argv) {
  const args = { file: '', enrol: null, enrolCondition: null, lines: {}, sweeps: true, out: '', json: '', help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      i += 1;
      if (i >= argv.length) throw problem(`${arg} needs a value`);
      return argv[i];
    };
    if (arg === '--enrol') args.enrol = Number(value());
    else if (arg === '--enrol-condition') args.enrolCondition = value();
    else if (['--accept', '--candidate', '--margin', '--coherence'].includes(arg)) args.lines[arg.slice(2)] = Number(value());
    else if (arg === '--no-sweep') args.sweeps = false;
    else if (arg === '--out') args.out = value();
    else if (arg === '--json') args.json = value();
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg.startsWith('--')) throw problem(`unknown option ${arg}`);
    else if (!args.file) args.file = arg;
    else throw problem(`unexpected ${arg}`);
  }
  return args;
}

function main(argv, log = console.log) {
  let args;
  try {
    args = parseArgs(argv);
    if (args.help || !args.file) { log(USAGE); return args.help ? 0 : 2; }
    const doc = JSON.parse(fs.readFileSync(args.file, 'utf8').replace(/^\uFEFF/, ''));
    // The file's name only: a report that is kept or shown must not carry a folder of this PC.
    const data = readPrints(doc, path.basename(args.file));
    const given = Object.keys(args.lines).length > 0;
    const result = analyse(data, {
      lines: linesFor(data.modality, args.lines),
      k: args.enrol === null ? ENROL_RULES[data.modality].samplesMin : args.enrol,
      enrolCondition: args.enrolCondition,
      sweeps: args.sweeps,
      linesFrom: given ? 'given on the command line over the app\'s own' : 'the app\'s own, from match.js',
    });
    const text = report(result);
    log(text);
    if (args.out) fs.writeFileSync(args.out, `${text}\n`, 'utf8');
    if (args.json) fs.writeFileSync(args.json, `${JSON.stringify(numbers(result), null, 1)}\n`, 'utf8');
    return 0;
  } catch (err) {
    if (err && (err.code === 'identity_bench' || err.code === 'ENOENT' || err instanceof SyntaxError)) {
      log(`score.js: ${err.message}`);
      log(USAGE);
      return 2;
    }
    throw err;
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = {
  FORMAT, FORMAT_VERSION, MIN_PEOPLE, MIN_PROBES, ENROL_RULES,
  readPrints, linesFor, enrol, judge, tally, falseRejects, strangersAccepted,
  scores, summary, equalError, range95, sweep, suggest, analyse,
  rateText, cell, report, numbers, parseArgs, main,
};

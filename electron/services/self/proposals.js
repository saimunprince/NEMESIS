'use strict';
/**
 * Self-awareness SW-10 (docs/SELF_AWARENESS_PLAN.md): improvement proposals.
 *
 *   const proposals = createProposals({ getConfig, store, viewer, allowed, isLocked, redact, now, log });
 *
 *   proposals.candidates(parts)                 the fixed rules over the six parts; writes nothing
 *   proposals.review(parts, { profileId })      the same, and each new finding is kept as a record
 *   proposals.list({ channel, state, limit })   the records, newest first
 *   proposals.summary({ profileId })            how many are open and the newest of them (snapshot.js)
 *   proposals.decide(id, decision, { channel }) a person accepts or dismisses one
 *   proposals.remove(id, { channel })           a person deletes one
 *
 * WHAT A PROPOSAL IS. A record a person can read, accept or dismiss, and nothing more. It says
 * what was seen (with the numbers and the rows they came from), what is suggested, and where in
 * the app a person could act on it (`place`, one of PLACES). Accepting one changes its state and
 * writes one audit row. It changes NO setting, permission, key, rule, skill or code: this file
 * holds no way to do any of that. It requires nothing but ./read-guard, and the only thing it
 * calls that writes is store.js, which writes the self_* tables.
 *
 * WHERE THEY COME FROM. Fixed rules over facts the other parts already recorded. No model is
 * called and no sentence is invented: every number in a proposal is copied from a part, and a
 * finding whose numbers are missing is left out, never filled in.
 *
 *   tool_failing        behaviour.js pattern "tool_failing" (tool-stats.js: calls and errors)
 *   lesson_repeated     behaviour.js pattern "lesson_repeated" (lessons-store.js)
 *   memory_stale        memory-report.js: at least STALE_MIN stale candidates
 *   memory_conflicts    memory-report.js: at least one conflict candidate
 *   capability_missing  goals.js: an unfinished task blocked by "capability_missing", for a reason
 *                       a person can settle in the app (FIXABLE_REASONS)
 *
 * Never the subject of a proposal: code, the rule table, a permission, a key, People roles,
 * local-only mode. A capability that is missing for one of those reasons (needs_key,
 * needs_permission, not_allowed_for_person, rule_denies, local_only, ...) makes no proposal.
 *
 * WHAT IS KEPT. Tool names, failure classes, capability ids, item ids and counts. Never the words
 * of a memory, the title of a task or anything else the user wrote. Every text passes
 * ./redact.js here and again in store.js.
 *
 * STATES. open, accepted, dismissed (stored as store.js's proposed, approved, rejected). Only a
 * person changes a state, and only at the screen: `decide` refuses every channel but 'typed', so
 * the brain cannot accept its own proposal by voice or by tool.
 *
 * STILL TRUE? A proposal says what was seen when it was written. Every review looks again: an
 * open proposal whose source was read this time is marked "still found" (with what the finding
 * says now, when the numbers changed) or "no longer found", with the time of the look. One whose
 * source was not read keeps its last mark, or none ("not re-checked"). The state never changes by
 * this: only a person closes a proposal. A reader sees `stillFound`, `checkedAt` and `seenNow`.
 *
 * NO REPEATS, NO FLOOD. One record per kind, subject and profile while it is open; nothing new
 * for QUIET_MS after a person decided on the same one; at most MAX_OPEN open at a time and
 * MAX_NEW_PER_RUN new per review.
 *
 * Off unless "self.enabled" and "self.proposals.enabled" are both true (and the storage switch,
 * which store.js checks): then no part is looked at, no table is read or made, no row is written.
 * Nothing runs while the app is locked. People: only the Owner or an Admin, asked on the channel
 * the question came from.
 */

const { MASTER_SWITCH, redactor, warn } = require('./read-guard');

const SWITCH = 'self.proposals.enabled';
const TABLE = 'self_proposals';
const DAY_MS = 24 * 60 * 60 * 1000;

const KINDS = Object.freeze(['tool_failing', 'lesson_repeated', 'memory_stale', 'memory_conflicts', 'capability_missing']);
/** Which entry of `checked` says whether a kind's source was read in a review. */
const SOURCE_OF = Object.freeze({ tool_failing: 'tools', lesson_repeated: 'lessons', memory_stale: 'stale', memory_conflicts: 'conflicts', capability_missing: 'capabilities' });
/** This file's state names, and the names store.js keeps them under. */
const STATES = Object.freeze({ open: 'proposed', accepted: 'approved', dismissed: 'rejected' });
const STATE_NAMES = Object.freeze(Object.fromEntries(Object.entries(STATES).map(([name, stored]) => [stored, name])));
const DECISIONS = Object.freeze(['accepted', 'dismissed']);
/**
 * Where in the app a person could act. A pointer for the page to open, nothing else: there is no
 * value to set and no action to run in a proposal. 'none' = outside the app (install a program).
 */
const PLACES = Object.freeze(['tools', 'memory', 'connections', 'brain', 'settings', 'none']);
/** Reasons (capabilities.js REASONS) a person can settle in the app without a key, permission or rule. */
const FIXABLE_REASONS = Object.freeze({
  not_connected: { place: 'connections' },
  switched_off: { place: 'settings' },
  lite_mode: { place: 'brain' },
  model_limit: { place: 'brain' },
  needs_dependency: { place: 'none' },
});

// First values, not measured: change them when real use shows they are too loud or too quiet.
const STALE_MIN = 10; // this many stale candidates make a proposal
const MAX_OPEN = 20; // open proposals kept at one time
const MAX_NEW_PER_RUN = 5; // new proposals one review may write
const QUIET_MS = 30 * DAY_MS; // after a person decided, the same finding is not proposed again for this long
const EVIDENCE_ROWS = 10; // rows kept with one proposal
const DEDUPE_ROWS = 500; // records of one kind read to look for a repeat
const SUMMARY_ITEMS = 10;
const LIST_DEFAULT = 50;
const LIST_MAX = 200;
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;

/** A whole number >= 0, or null: a missing number is never a zero. */
const whole = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);

/**
 * @param {object} deps
 * @param {(key: string) => unknown} deps.getConfig   "self.enabled", "self.proposals.enabled"
 * @param {object} deps.store    self/store.js (createSelf's `self.store`)
 * @param {(channel: string) => ({ peopleOn: boolean, role: string | null, profileId: string | null } | null)} deps.viewer
 *        createSelf's `self.viewer`: who is asking on this channel; null = People could not be read
 * @param {(who: object | null) => boolean} deps.allowed   createSelf's `self.allowed`
 * @param {() => boolean} [deps.isLocked]   Face Lock / signed out. Not given, or a throw, counts as locked.
 * @param {(text: string) => string} [deps.redact]   default: ./redact.js
 * @param {() => number} [deps.now]
 * @param {{ warn?: Function }} [deps.log]
 */
/**
 * What a finding says, in English. This file reads no setting, so it does not know the interface
 * language: whoever builds it may hand in `words(key, vars)` (main passes services/notice-strings.js,
 * which has the same keys in English and Bangla); without it, or when it has no line, these are used.
 */
const WORDS = Object.freeze({
  'self.toolFailing.title': 'A tool keeps failing: {tool}',
  'self.toolFailing.seen': '{tool} failed {errors} of {calls} calls in the last {days} days ({pct} %).',
  'self.toolFailing.suggestion': 'Check what this tool needs (its account, its connection or its setting) before it is used again.',
  'self.lessonRepeated.title': 'The same failure keeps coming back: {tool}',
  'self.lessonRepeated.seen': '{tool} failed the same way ({failure}) {times} times, the first of them in the last {days} days.',
  'self.lessonRepeated.suggestion': 'Look at why this tool fails this way before it is used again.',
  'self.memoryStale.title': '{count} unconfirmed memories were not used for {days} days',
  'self.memoryStale.seen': '{count} memories are guesses nobody confirmed, and none of them was stored, mentioned or used in the last {days} days.',
  'self.memoryStale.suggestion': 'Open the Memory page and confirm or delete them. Nothing is deleted for you.',
  'self.memoryConflicts.title.one': '1 memory conflict is waiting',
  'self.memoryConflicts.title.many': '{n} memory conflicts are waiting',
  'self.memoryConflicts.seen': '{count} subject(s) have live memories that say different things.',
  'self.memoryConflicts.seenAll': '{count} subject(s) have live memories that say different things ({memories} memories in all).',
  'self.memoryConflicts.suggestion': 'Open the Memory page and settle each one: keep one, keep both, or correct it.',
  'self.capabilityMissing.title': 'Work is waiting for something that is not available: {id}',
  'self.capabilityMissing.seen': '{n} unfinished item(s) need {id}, which is not available ({reason}).',
  'self.fix.not_connected': 'Connect the account or service in Settings.',
  'self.fix.switched_off': 'It is switched off in Settings. Switch it on if this task should use it.',
  'self.fix.lite_mode': 'Lite mode leaves this out. Lite mode can be turned off in Settings > AI brain.',
  'self.fix.model_limit': 'The brain in use cannot do this. Another brain can be chosen in Settings > AI brain.',
  'self.fix.needs_dependency': 'A program this needs is not on this computer. It has to be installed by a person.',
});

function createProposals(deps = {}) {
  const now = typeof deps.now === 'function' ? deps.now : Date.now;
  const say = (key, vars = {}) => {
    try {
      const own = typeof deps.words === 'function' ? deps.words(key, vars) : null;
      if (typeof own === 'string' && own && own !== key) return own;
    } catch { /* the built-in English below */ }
    return String(WORDS[key] || key).replace(/\{(\w+)\}/g, (whole, name) => (Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole));
  };
  const redact = redactor(deps.redact);
  const store = deps.store;
  const fail = (at, reason, extra) => ({ at, ok: false, reason, ...extra });

  const enabled = () => {
    try { return typeof deps.getConfig === 'function' && deps.getConfig(MASTER_SWITCH) === true && deps.getConfig(SWITCH) === true; } catch { return false; }
  };
  const locked = () => { try { return typeof deps.isLocked !== 'function' || Boolean(deps.isLocked()); } catch { return true; } };
  /** Control characters out, redacted, then cut. Never throws: text that could not be redacted is dropped. */
  const clean = (value, max = 200) => {
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    const flat = String(value).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
    if (!flat) return null;
    try { return String(redact(flat)).slice(0, max) || null; } catch { return null; }
  };
  /** The asking person, when they may see self data; else the reason they may not. */
  function asker(channel) {
    let who = null;
    try { who = typeof deps.viewer === 'function' ? deps.viewer(channel === 'voice' ? 'voice' : 'typed') : null; } catch { who = null; }
    let ok = false;
    try { ok = Boolean(who) && typeof deps.allowed === 'function' && deps.allowed(who) === true; } catch { ok = false; }
    return ok ? { who } : { reason: 'not_allowed' };
  }
  const usable = () => store && typeof store.list === 'function' && typeof store.insertProposal === 'function';

  // ── the rules ──────────────────────────────────────────────────────────────

  /** Why a part's answer cannot be used, or null when it can. */
  const unread = (part) => (!obj(part) ? 'not_measured' : part.ok === true ? null : typeof part.reason === 'string' ? part.reason : 'error');

  function fromPatterns(parts, out, checked) {
    const behaviour = obj(parts.behaviour);
    const patterns = behaviour && behaviour.ok === true ? obj(behaviour.patterns) : null;
    const why = unread(behaviour) || unread(patterns);
    if (why || !Array.isArray(patterns.patterns)) { checked.tools = { ok: false, reason: why || 'error' }; checked.lessons = { ok: false, reason: why || 'error' }; return; }
    // behaviour.js says per rule whether its own source was read.
    const sourceOf = (name) => { const c = obj(patterns.checked) && obj(patterns.checked[name]); return c && c.ok === true ? { ok: true } : { ok: false, reason: c && typeof c.reason === 'string' ? c.reason : 'not_measured' }; };
    checked.tools = sourceOf('tools');
    checked.lessons = sourceOf('lessons');
    const windowDays = whole(patterns.windowDays);
    if (!windowDays) return; // without the window the numbers mean nothing: no proposal
    for (const p of patterns.patterns) {
      if (!obj(p)) continue;
      if (p.rule === 'tool_failing' && checked.tools.ok) {
        const tool = clean(p.subject, 64);
        const calls = whole(p.calls);
        const errors = whole(p.errors);
        if (!tool || !calls || errors == null || errors > calls) continue;
        const pct = Math.round((1000 * errors) / calls) / 10;
        out.push({
          kind: 'tool_failing',
          subject: tool,
          personal: false,
          place: 'tools',
          title: say('self.toolFailing.title', { tool }),
          seen: say('self.toolFailing.seen', { tool, errors, calls, days: windowDays, pct }),
          suggestion: say('self.toolFailing.suggestion'),
          measure: 'tool_fail_rate',
          beforeValue: pct,
          rule: 'tool_failing',
          rows: [{ source: 'tool-stats', tool, calls, errors, failRatePct: pct, windowDays }],
        });
      } else if (p.rule === 'lesson_repeated' && checked.lessons.ok) {
        const tool = clean(p.tool, 64);
        const failure = clean(p.kind, 40);
        const times = whole(p.count);
        if (!tool || !failure || !times) continue;
        const first = whole(p.first);
        const last = whole(p.last);
        out.push({
          kind: 'lesson_repeated',
          subject: `${tool}:${failure}`,
          personal: false,
          place: 'tools',
          title: say('self.lessonRepeated.title', { tool }),
          seen: say('self.lessonRepeated.seen', { tool, failure, times, days: windowDays }),
          suggestion: say('self.lessonRepeated.suggestion'),
          rule: 'lesson_repeated',
          rows: [{ source: 'lessons', tool, failure, times, firstAt: first || null, lastAt: last || null, windowDays }],
        });
      }
    }
  }

  function fromMemory(parts, out, checked) {
    const memory = obj(parts.memory);
    // The report is "not ok" when any one list failed; each list still says for itself.
    if (!memory) { checked.stale = { ok: false, reason: 'not_measured' }; checked.conflicts = { ok: false, reason: 'not_measured' }; return; }
    const stale = obj(memory.stale);
    const staleWhy = stale ? unread(stale) : unread(memory) || 'not_measured';
    checked.stale = staleWhy ? { ok: false, reason: staleWhy } : { ok: true };
    if (!staleWhy) {
      const count = whole(stale.count);
      const days = whole(stale.days);
      if (count != null && days && count >= STALE_MIN) {
        out.push({
          kind: 'memory_stale',
          subject: 'stale',
          personal: true,
          place: 'memory',
          title: say('self.memoryStale.title', { count, days }),
          seen: say('self.memoryStale.seen', { count, days }),
          suggestion: say('self.memoryStale.suggestion'),
          measure: 'memory_stale',
          beforeValue: count,
          rule: clean(stale.rule, 64) || 'unconfirmed_guess_idle',
          rows: [{ source: 'memory-report', list: 'stale', count, days, atLeast: STALE_MIN }],
        });
      }
    }
    const conflicts = obj(memory.conflicts);
    const conflictsWhy = conflicts ? unread(conflicts) : unread(memory) || 'not_measured';
    checked.conflicts = conflictsWhy ? { ok: false, reason: conflictsWhy } : { ok: true };
    if (!conflictsWhy) {
      const count = whole(conflicts.count);
      const memories = whole(conflicts.memories);
      if (count) {
        out.push({
          kind: 'memory_conflicts',
          subject: 'conflicts',
          personal: true,
          place: 'memory',
          title: count === 1 ? say('self.memoryConflicts.title.one') : say('self.memoryConflicts.title.many', { n: count }),
          seen: memories != null
            ? say('self.memoryConflicts.seenAll', { count, memories })
            : say('self.memoryConflicts.seen', { count }),
          suggestion: say('self.memoryConflicts.suggestion'),
          measure: 'memory_conflicts',
          beforeValue: count,
          rule: 'same_subject_different_value',
          // `truncated`: the report read only its first rows, so the count is "at least".
          rows: [{ source: 'memory-report', list: 'conflicts', count, memories, truncated: conflicts.truncated === true }],
        });
      }
    }
  }

  function fromGoals(parts, out, checked) {
    const goals = obj(parts.goals);
    const why = unread(goals);
    if (why || !Array.isArray(goals.items)) { checked.capabilities = { ok: false, reason: why || 'error' }; return; }
    checked.capabilities = { ok: true };
    // The registry's own word on each capability, where it was read.
    const registry = new Map();
    const caps = obj(parts.capabilities);
    if (caps && caps.ok === true && Array.isArray(caps.items)) for (const c of caps.items) if (obj(c) && typeof c.id === 'string') registry.set(c.id, c);
    const waiting = new Map(); // capability id -> { reason, goals: [] }
    for (const it of goals.items) {
      if (!obj(it) || it.state !== 'blocked' || it.blockedReason !== 'capability_missing' || typeof it.waitsOn !== 'string') continue;
      // goals.js writes "<capability id>: <reason>".
      const cut = it.waitsOn.indexOf(': ');
      const id = (cut < 0 ? it.waitsOn : it.waitsOn.slice(0, cut)).trim();
      if (!ID.test(id)) continue;
      const known = registry.get(id);
      // The registry is believed over the goal's note. It may also say the capability is back.
      if (known && known.available !== false) continue;
      const reason = known ? known.reason : cut < 0 ? null : it.waitsOn.slice(cut + 2).trim();
      if (typeof reason !== 'string' || !Object.prototype.hasOwnProperty.call(FIXABLE_REASONS, reason)) continue;
      if (!waiting.has(id)) waiting.set(id, { reason, goals: [] });
      const goalId = clean(it.id, 120);
      if (goalId) waiting.get(id).goals.push({ source: 'goals', goal: goalId, state: 'blocked', blockedReason: 'capability_missing' });
    }
    for (const [id, found] of waiting) {
      if (!found.goals.length) continue;
      const fix = FIXABLE_REASONS[found.reason];
      const n = found.goals.length;
      out.push({
        kind: 'capability_missing',
        subject: id,
        personal: true,
        place: fix.place,
        title: say('self.capabilityMissing.title', { id }),
        seen: say('self.capabilityMissing.seen', { n, id, reason: found.reason }),
        suggestion: say(`self.fix.${found.reason}`),
        rule: 'capability_missing',
        rows: [{ source: registry.has(id) ? 'capabilities' : 'goals', capability: id, available: false, reason: found.reason, waiting: n }, ...found.goals],
      });
    }
  }

  /**
   * The rules over the six parts (index.js `snapshotParts()`). Pure: nothing is read or written.
   * `checked` says for each rule whether its source was read; a rule whose source was not read
   * found nothing because it could not look, not because all is well.
   */
  function candidates(parts) {
    const found = [];
    const checked = {};
    const given = obj(parts) || {};
    for (const rule of [fromPatterns, fromMemory, fromGoals]) {
      try { rule(given, found, checked); } catch (err) { warn(deps.log, `[Self] proposals: a rule failed (${String(err && err.message).slice(0, 120)})`); }
    }
    // The subject is what a repeat is known by: it is redacted here exactly as the store will keep it.
    const kept = found.map((c) => ({ ...c, subject: clean(c.subject, 120), rows: c.rows.slice(0, EVIDENCE_ROWS) })).filter((c) => c.subject);
    return { candidates: kept, checked };
  }

  // ── the records ────────────────────────────────────────────────────────────

  /** A stored row as this file hands it out. */
  function shown(row) {
    const evidence = obj(row.evidence) || {};
    const change = obj(row.change) || {};
    const moves = Array.isArray(row.history) ? row.history : [];
    // The last look of a review (store.js `noteProposalCheck`), when there was one.
    const look = moves.filter((h) => obj(h) && (h.check === 'found' || h.check === 'not_found') && Number.isFinite(h.at)).pop() || null;
    return {
      id: row.id,
      uid: row.uid,
      kind: row.kind,
      subject: typeof evidence.subject === 'string' ? evidence.subject : null,
      // A state this file does not make (store.js also knows done and undone) is shown as stored.
      state: STATE_NAMES[row.state] || row.state,
      title: row.title,
      seen: row.seen,
      suggestion: row.suggestion,
      place: PLACES.includes(change.place) ? change.place : 'none',
      evidence: { rule: evidence.rule ?? null, readAt: evidence.readAt ?? null, rows: Array.isArray(evidence.rows) ? evidence.rows : [] },
      // Is what `title` and `seen` say still so? true / false as the last review found it; null =
      // no review has looked again since it was written (`stillFoundReason`). `seenNow`: what the
      // finding said at that look, when it differs from `seen`.
      stillFound: look ? look.check === 'found' : null,
      ...(look ? null : { stillFoundReason: 'not_rechecked' }),
      checkedAt: look ? look.at : null,
      seenNow: look && look.check === 'found' && typeof look.seen === 'string' && look.seen ? look.seen : null,
      personal: row.profileId != null,
      ts: row.ts,
      updatedAt: row.updatedAt,
      history: moves.filter((h) => obj(h) && typeof h.state === 'string').map((h) => ({ at: h.at, state: STATE_NAMES[h.state] || h.state, by: h.by })),
    };
  }

  /**
   * Looks again for the finding behind each open proposal (the device's, and `person`'s own). Only
   * where the kind's source was read in this review: a source that was not read says nothing.
   * Writes a mark, never a state. Returns how many were marked; an error marks none and is logged.
   */
  function recheck(found, checked, person, at) {
    if (typeof store.noteProposalCheck !== 'function') return 0;
    let marked = 0;
    try {
      const open = rowsFor(person, { state: STATES.open, limit: MAX_OPEN });
      if (!open.ok) return 0;
      for (const row of open.rows) {
        const source = SOURCE_OF[row.kind];
        if (!source || !obj(checked[source]) || checked[source].ok !== true) continue;
        const subject = obj(row.evidence) ? row.evidence.subject : null;
        if (typeof subject !== 'string') continue;
        // A person's own proposal is compared with a person's finding, the device's with the device's.
        const current = found.find((c) => c.kind === row.kind && c.subject === subject && (c.personal ? person : null) === (row.profileId ?? null));
        const said = current ? clean(current.seen, 2000) : null;
        const done = store.noteProposalCheck(row.id, { found: Boolean(current), ...(said && said !== row.seen ? { seen: said } : null) });
        if (done && done.ok === true) marked += 1;
      }
    } catch (err) {
      warn(deps.log, `[Self] proposals: the open ones were not re-checked (${String(err && err.message).slice(0, 120)})`);
    }
    return marked;
  }

  /**
   * Runs the rules and keeps each new finding as an open proposal. The loop's own work
   * (snapshot.js calls it with the parts it just read), so no person is asked; `profileId` is the
   * person those parts were read for ('' or none: the device).
   * Before that, every open proposal whose source was read is marked: still found, or no longer.
   * @returns {{ at, ok: true, found: number, added: object[], skipped: object[], checked: object, rechecked: number } | { at, ok: false, reason }}
   */
  function review(parts, { profileId } = {}) {
    const at = now();
    if (!enabled()) return fail(at, 'off');
    if (locked()) return fail(at, 'locked');
    if (!usable()) return fail(at, 'not_measured');
    if (!obj(parts) || parts.ok !== true) return fail(at, obj(parts) && typeof parts.reason === 'string' ? parts.reason : 'not_measured');
    try {
      const { candidates: found, checked } = candidates(parts);
      const person = typeof profileId === 'string' && profileId ? profileId : null;
      const added = [];
      const skipped = [];
      const rechecked = recheck(found, checked, person, at);
      if (!found.length) return { at, ok: true, found: 0, added, skipped, checked, rechecked };
      const openNow = store.list(TABLE, { state: STATES.open, limit: 1, system: true });
      if (!openNow.ok) return fail(at, openNow.reason || 'error');
      let open = openNow.total;
      for (const c of found) {
        const skip = (why) => skipped.push({ kind: c.kind, subject: c.subject, why });
        const owner = c.personal ? person : null;
        const earlier = store.list(TABLE, { kind: c.kind, profileId: owner, limit: DEDUPE_ROWS, system: true });
        if (!earlier.ok) { skip(earlier.reason || 'error'); continue; }
        const same = earlier.rows.filter((r) => obj(r.evidence) && r.evidence.subject === c.subject);
        if (same.some((r) => r.state === STATES.open)) { skip('already_open'); continue; }
        if (same.some((r) => Number(r.updatedAt) > at - QUIET_MS)) { skip('decided_recently'); continue; }
        if (open >= MAX_OPEN) { skip('too_many_open'); continue; }
        if (added.length >= MAX_NEW_PER_RUN) { skip('too_many_new'); continue; }
        const written = store.insertProposal({
          kind: c.kind,
          title: c.title,
          seen: c.seen,
          suggestion: c.suggestion,
          evidence: { subject: c.subject, rule: c.rule, readAt: at, rows: c.rows },
          // A pointer to a page. There is no value in it and nothing applies it.
          change: { type: 'pointer', place: c.place },
          ...(c.measure ? { measure: c.measure, beforeValue: c.beforeValue } : null),
          ...(owner ? { profileId: owner } : null),
        });
        if (!written.ok) { skip(written.reason || 'error'); continue; }
        open += 1;
        added.push({ id: written.id, kind: c.kind, subject: c.subject });
      }
      return { at, ok: true, found: found.length, added, skipped, checked, rechecked };
    } catch (err) {
      warn(deps.log, `[Self] proposals: the review failed (${String(err && err.message).slice(0, 120)})`);
      return fail(now(), 'error');
    }
  }

  /** The device's records and this person's own, newest first. */
  function rowsFor(person, { state, limit }) {
    const base = { limit, system: true, ...(state ? { state } : null) };
    const device = store.list(TABLE, { ...base, profileId: null });
    if (!device.ok) return device;
    if (!person) return { ok: true, rows: device.rows, total: device.total };
    const own = store.list(TABLE, { ...base, profileId: person });
    if (!own.ok) return own;
    const rows = [...device.rows, ...own.rows].sort((a, b) => b.ts - a.ts || b.id - a.id).slice(0, limit);
    return { ok: true, rows, total: device.total + own.total };
  }

  /**
   * The proposals, newest first.
   * @param {{ channel?: 'typed' | 'voice', state?: 'open' | 'accepted' | 'dismissed', limit?: number }} [opts]
   * @returns {{ at, ok: true, total: number, items: object[] } | { at, ok: false, reason }}
   *          `items` empty with ok true means nothing is recorded.
   */
  function list({ channel = 'typed', state, limit } = {}) {
    const at = now();
    if (!enabled()) return fail(at, 'off');
    if (locked()) return fail(at, 'locked');
    if (!usable()) return fail(at, 'not_measured');
    if (state !== undefined && !Object.prototype.hasOwnProperty.call(STATES, state)) return fail(at, 'invalid');
    const asked = asker(channel);
    if (!asked.who) return fail(at, asked.reason);
    const size = Number.isSafeInteger(limit) && limit >= 1 ? Math.min(limit, LIST_MAX) : LIST_DEFAULT;
    try {
      const got = rowsFor(asked.who.profileId, { state: state ? STATES[state] : undefined, limit: size });
      if (!got.ok) return fail(at, got.reason || 'error');
      return { at, ok: true, total: got.total, items: got.rows.map(shown) };
    } catch (err) {
      warn(deps.log, `[Self] proposals: the list failed (${String(err && err.message).slice(0, 120)})`);
      return fail(now(), 'error');
    }
  }

  /**
   * For the snapshot: how many are open and the newest of them. The loop's own read, for the
   * person the snapshot is built for; snapshot.js has checked who that is.
   */
  function summary({ profileId } = {}) {
    const at = now();
    if (!enabled()) return fail(at, 'off');
    if (locked()) return fail(at, 'locked');
    if (!usable()) return fail(at, 'not_measured');
    try {
      const got = rowsFor(typeof profileId === 'string' && profileId ? profileId : null, { state: STATES.open, limit: SUMMARY_ITEMS });
      if (!got.ok) return fail(at, got.reason || 'error');
      return { at, ok: true, open: got.total, items: got.rows.map(shown).map((p) => ({ id: p.id, kind: p.kind, subject: p.subject, title: p.title, place: p.place, ts: p.ts, stillFound: p.stillFound, checkedAt: p.checkedAt })) };
    } catch (err) {
      warn(deps.log, `[Self] proposals: the summary failed (${String(err && err.message).slice(0, 120)})`);
      return fail(now(), 'error');
    }
  }

  /** The row, when it is the device's or this person's own. */
  function mine(id, person) {
    const got = store.get(TABLE, id, { system: true });
    if (!got.ok) return got;
    if (got.row.profileId != null && got.row.profileId !== person) return { ok: false, reason: 'not_found' };
    return got;
  }

  /**
   * A person accepts or dismisses an open proposal (an accepted one may still be dismissed; a
   * dismissal is final: store.js PROPOSAL_MOVES). Only at the screen ('typed'), only the Owner
   * or an Admin while People is on. The state changes and one audit row is written; NOTHING else
   * happens: `applied` is always false, because there is nothing here that could apply it.
   * @param {number} id
   * @param {'accepted' | 'dismissed'} decision
   * @returns {{ at, ok: true, id, state, applied: false } | { at, ok: false, reason }}
   */
  function decide(id, decision, { channel } = {}) {
    const at = now();
    if (!enabled()) return fail(at, 'off');
    if (locked()) return fail(at, 'locked');
    if (!usable()) return fail(at, 'not_measured');
    if (!DECISIONS.includes(decision) || !Number.isSafeInteger(id) || id < 1) return fail(at, 'invalid');
    if (channel !== 'typed') return fail(at, 'not_allowed'); // a person's own click, never the brain's tool
    const asked = asker('typed');
    if (!asked.who) return fail(at, asked.reason);
    try {
      const found = mine(id, asked.who.profileId);
      if (!found.ok) return fail(at, found.reason || 'error');
      const moved = store.updateProposal(id, { state: STATES[decision], by: 'user' });
      if (!moved.ok) return fail(at, moved.reason || 'error', moved.from ? { from: STATE_NAMES[moved.from] || moved.from } : undefined);
      try { store.recordEvent({ kind: `proposal_${decision}`, actor: 'user', detail: { id, proposal: found.row.kind } }); } catch { /* the audit row is optional */ }
      return { at, ok: true, id, state: decision, applied: false };
    } catch (err) {
      warn(deps.log, `[Self] proposals: the decision was not kept (${String(err && err.message).slice(0, 120)})`);
      return fail(now(), 'error');
    }
  }

  /**
   * A person deletes one proposal. Works while the feature is off, like the store's own delete,
   * so records can be removed after it was switched off. Not while locked, and only at the screen.
   */
  function remove(id, { channel } = {}) {
    const at = now();
    if (locked()) return fail(at, 'locked');
    if (!store || typeof store.deleteProposal !== 'function') return fail(at, 'not_measured');
    if (!Number.isSafeInteger(id) || id < 1) return fail(at, 'invalid');
    if (channel !== 'typed') return fail(at, 'not_allowed');
    const asked = asker('typed');
    if (!asked.who) return fail(at, asked.reason);
    try {
      // On: another person's own record is "not found". Off: the store reads no row, and only the
      // Owner or an Admin got this far.
      if (enabled()) {
        const found = mine(id, asked.who.profileId);
        if (!found.ok && found.reason !== 'off') return fail(at, found.reason || 'error');
      }
      const gone = store.deleteProposal(id, { system: true });
      if (!gone.ok) return fail(at, gone.reason || 'error');
      return { at, ok: true, id, deleted: gone.deleted, recorded: gone.recorded === true };
    } catch (err) {
      warn(deps.log, `[Self] proposals: the record was not deleted (${String(err && err.message).slice(0, 120)})`);
      return fail(now(), 'error');
    }
  }

  return { candidates, review, list, summary, decide, remove };
}

module.exports = {
  WORDS,
  createProposals, SWITCH, KINDS, STATES, DECISIONS, PLACES, FIXABLE_REASONS, STALE_MIN, MAX_OPEN, MAX_NEW_PER_RUN, QUIET_MS,
};

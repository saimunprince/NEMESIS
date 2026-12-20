'use strict';
/**
 * Memory awareness (docs/SELF_AWARENESS_PLAN.md, SW-03): what is stored in memory, told from the
 * memory database itself.
 *
 * READ ONLY. This file has no insert, update or delete and calls no method of the store that
 * writes. It lists candidates; the user settles them on the Memory page, through the memory
 * service's own edit path. No model is involved anywhere here (the rule in memory/consolidate.js).
 *
 * Off unless both switches are on: app config `self.enabled` (the master) and
 * `self.memoryReport`. While off, nothing is read: not the access check, not the memory.
 *
 * Nothing pretends. A count comes from a query that ran. A part that was not read is
 * `{ ok: false, reason }` and its numbers are absent, never 0.
 *
 * People: this file never chooses whose memory it reads. `getMemory` hands in the one memory that
 * may be read now (the memory scope's `workMemory()`), and `access` says whether this person may
 * see self data at all (Owner and Admin). Without an `access` function the answer is no.
 *
 * Reasons a part can give:
 *   'off'           a switch is off
 *   'not_wired'     no `access` or no `getMemory` was handed in
 *   'not_allowed'   People: this person is not the Owner or an Admin
 *   'memory_off'    the memory database is not open (`detail` has the memory service's own reason)
 *   'paused'        memory is paused: counts are given, the words of a memory are not
 *   'sensitive'     the memory is marked sensitive: its words are not given
 *   'not_requested' the caller asked for no words (`texts: false`)
 *   'not_measured'  nothing was handed in to measure it with
 *   'error'         a read failed; it is logged
 *   and the memory scope's own: 'unknown_person', 'no_consent', 'not_private', 'unavailable'
 */
const { redact, redactThenCut } = require('./redact');
const { DAY, MEMORY_TYPES, MEMORY_SOURCES } = require('../memory/config');
const { isTentative } = require('../memory/store');

/** The two switches, as app config keys. Both must be exactly `true`. */
const SWITCHES = Object.freeze({ master: 'self.enabled', own: 'self.memoryReport' });

/**
 * First values. None of them is measured.
 *   staleDays      a guess nobody confirmed, not mentioned or used for this long, is a stale candidate
 *   lowConfidence  at or below this a memory counts as low confidence (a new guess starts at 0.6)
 *   ageDays        the edges of the age groups
 */
const THRESHOLDS = Object.freeze({ staleDays: 90, lowConfidence: 0.6, ageDays: Object.freeze([7, 30, 90, 365]) });

/** Lists are short: the report goes to a prompt and a page, not to an export. First values. */
const LIST_DEFAULT = 20;
const LIST_MAX = 100;
const TEXT_MAX = 200;
/** At most this many rows are read for the conflict rule; more is reported as `truncated`. */
const CONFLICT_ROWS_MAX = 5000;

const LIVE = `deleted = 0 and status in ('active', 'candidate')`;
const ITEM_COLUMNS = `id, uid, type, source, origin, status, confidence, pinned, sensitivity, subject_key, scope,
  recorded_at, mentioned_at, last_used_at, text_original, content_hash`;

const PARTS = ['memory', 'counts', 'pinned', 'lowConfidence', 'stale', 'conflicts'];
const SCOPE_REASONS = new Set(['unknown_person', 'no_consent', 'not_private', 'unavailable']);

/**
 * A count from a query. A value that is not a number is not a count of zero: it throws, and the
 * part that asked answers { ok: false, reason: 'error' }.
 */
const num = (value) => {
  const n = value == null || value === '' ? NaN : Number(value);
  if (!Number.isFinite(n)) throw new Error('a count was not a number');
  return n;
};
/** A number a row or a source may not have: the number, or null (the caller says why). */
const maybe = (value) => (value != null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null);
const flag = (value) => (value === 1 || value === true ? true : value === 0 || value === false ? false : null);
const stamp = (value) => (value == null || !Number.isFinite(Number(value)) ? null : Number(value));

const TERMS = Object.freeze({
  shortTerm: 'Short-term is this conversation: the messages the model can see right now. It ends when the conversation ends.',
  longTerm: 'Long-term is the memory database: facts that were saved, each with where it came from, how sure it is and when it was stored. They stay across conversations until the user changes or deletes them.',
  guidance: Object.freeze([
    'Something said earlier in this conversation is short-term. It is in long-term memory only if it was saved.',
    'An item whose source is "inferred" is a guess. Say "maybe", not "I know".',
    'When a fact is in neither place, say there is no record of it. Do not guess.',
  ]),
  paused: 'Memory is paused now: nothing is saved and nothing is recalled.',
  off: 'Long-term memory is not available now, so only this conversation can be used.',
});

/**
 * @param {object} deps
 * @param {(key: string) => any} deps.getConfig   app config getter; read for SWITCHES.master and SWITCHES.own
 * @param {() => boolean|{ok: boolean, reason?: string}} deps.access
 *   People: may the person at the screen see self data (Owner or Admin)? With People off: `() => true`.
 * @param {() => object|null} deps.getMemory
 *   The one memory that may be read now. Any of: a MemoryService; the memory scope's
 *   `workMemory()` answer (`{ ok: true, store: MemoryService }` or `{ ok: false, code, message }`);
 *   a MemoryStore.
 * @param {() => {turns?: number}|null} [deps.getConversation]  the open conversation, for the short-term line
 * @param {() => number} [deps.now]
 * @param {{warn?: Function}} [deps.log]
 * @param {{staleDays?: number, lowConfidence?: number}} [deps.thresholds]  overrides, for tests
 */
function createMemoryReport({
  getConfig = null,
  access = null,
  getMemory = null,
  getConversation = null,
  now = () => Date.now(),
  log = console,
  thresholds = {},
} = {}) {
  const limits = {
    staleDays: Number(thresholds.staleDays) > 0 ? Number(thresholds.staleDays) : THRESHOLDS.staleDays,
    lowConfidence: Number.isFinite(thresholds.lowConfidence) ? Number(thresholds.lowConfidence) : THRESHOLDS.lowConfidence,
  };

  const warn = (what, err) => {
    try { log.warn?.(redact(`[SelfMemoryReport] ${what}: ${err?.message || err}`)); } catch { /* a log must not break this */ }
  };
  const fail = (at, reason, extra) => ({ at, ok: false, reason, ...extra });

  function enabled() {
    if (typeof getConfig !== 'function') return false;
    return getConfig(SWITCHES.master) === true && getConfig(SWITCHES.own) === true;
  }

  /** The gates, in order: the switches, then who is asking, then which memory. Nothing is read before its gate. */
  function open(at) {
    try {
      if (!enabled()) return fail(at, 'off');
    } catch (err) { warn('switch not read', err); return fail(at, 'off'); }

    if (typeof access !== 'function' || typeof getMemory !== 'function') return fail(at, 'not_wired');
    try {
      const may = access();
      if (may !== true && !(may && may.ok === true)) return fail(at, 'not_allowed');
    } catch (err) { warn('access not read', err); return fail(at, 'not_allowed'); }

    try {
      let got = getMemory();
      if (got && got.ok === false) {
        const why = String(got.code || got.reason || '');
        return SCOPE_REASONS.has(why) ? fail(at, why) : fail(at, 'memory_off', why ? { detail: why } : {});
      }
      if (got && got.ok === true && got.store) got = got.store;
      if (got && typeof got.ensure === 'function') {
        if (!got.ensure()) return fail(at, 'memory_off', { detail: String(got.reason || 'not_started') });
        got = got.store;
      }
      if (!got || !got.db || typeof got.db.prepare !== 'function') return fail(at, 'memory_off', { detail: 'unavailable' });
      return { at, ok: true, store: got };
    } catch (err) { warn('memory not opened', err); return fail(at, 'error'); }
  }

  /** One read. Only a `select` is ever prepared here. */
  function rows(store, sql, ...args) {
    if (!/^\s*select\b/i.test(sql)) throw new Error('the memory report only reads');
    return store.db.prepare(sql).all(...args);
  }
  const row = (store, sql, ...args) => rows(store, sql, ...args)[0] || {};

  function part(at, name, read) {
    try { return { at, ok: true, ...read() }; } catch (err) { warn(`${name} not read`, err); return fail(at, 'error'); }
  }

  const clampList = (limit) => Math.max(0, Math.min(LIST_MAX, Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : LIST_DEFAULT));

  /** A memory as the report shows it. Its words pass the redaction, and are left out when they may not be shown. */
  function item(m, view) {
    let text = null;
    let textReason;
    if (!view.texts) textReason = 'not_requested';
    else if (view.paused) textReason = 'paused';
    else if (m.sensitivity === 'sensitive') textReason = 'sensitive';
    else text = redactThenCut(m.text_original, TEXT_MAX); // redacted first: a key cut in half has no shape left
    const out = {
      id: maybe(m.id),
      uid: String(m.uid || ''),
      kind: String(m.type || ''),
      source: String(m.source || ''),
      status: String(m.status || ''),
      // null when the row holds no number: never shown as a confidence of 0.
      confidence: maybe(m.confidence),
      pinned: flag(m.pinned),
      subjectKey: m.subject_key == null ? null : redact(String(m.subject_key)),
      recordedAt: stamp(m.recorded_at),
      mentionedAt: stamp(m.mentioned_at),
      lastUsedAt: stamp(m.last_used_at),
      text,
    };
    if (text == null) out.textReason = textReason;
    if (out.confidence == null) out.confidenceReason = 'not_measured';
    if (out.pinned == null) out.pinnedReason = 'not_measured';
    return out;
  }

  // ── the parts ──────────────────────────────────────────────────────────────

  function readState(store) {
    const paused = store.isPaused() === true;
    return { state: paused ? 'paused' : 'on', paused };
  }

  function readCounts(store, at) {
    const byStatus = {};
    for (const r of rows(store, 'select status, count(*) as n from memories where deleted = 0 group by status')) byStatus[String(r.status)] = num(r.n);
    const group = (column, known) => {
      const out = Object.fromEntries(known.map((k) => [k, 0]));
      for (const r of rows(store, `select ${column} as k, count(*) as n from memories where ${LIVE} group by ${column}`)) out[String(r.k)] = num(r.n);
      return out;
    };
    const [d7, d30, d90, d365] = THRESHOLDS.ageDays.map((days) => at - days * DAY);
    const age = row(store, `select
        count(*) as total,
        coalesce(sum(case when recorded_at >= ? then 1 else 0 end), 0) as a,
        coalesce(sum(case when recorded_at < ? and recorded_at >= ? then 1 else 0 end), 0) as b,
        coalesce(sum(case when recorded_at < ? and recorded_at >= ? then 1 else 0 end), 0) as c,
        coalesce(sum(case when recorded_at < ? and recorded_at >= ? then 1 else 0 end), 0) as d,
        coalesce(sum(case when recorded_at < ? then 1 else 0 end), 0) as e,
        min(recorded_at) as oldest, max(recorded_at) as newest
      from memories where ${LIVE}`, d7, d7, d30, d30, d90, d90, d365, d365);
    const active = byStatus.active || 0;
    const candidate = byStatus.candidate || 0;
    return {
      // "live" is what memory answers from: firm facts (active) and guesses (candidate).
      totals: { live: active + candidate, active, candidate, superseded: byStatus.superseded || 0, retracted: byStatus.retracted || 0 },
      byKind: group('type', MEMORY_TYPES),
      bySource: group('source', MEMORY_SOURCES),
      // By the day a memory was stored. Each live memory is in exactly one group.
      byAge: {
        last7Days: num(age.a), days8to30: num(age.b), days31to90: num(age.c), days91to365: num(age.d), olderThanYear: num(age.e),
        oldestAt: stamp(age.oldest), newestAt: stamp(age.newest),
      },
    };
  }

  function readPinned(store) {
    const use = store.pinnedUsage();
    // What the memory service did not say is null with a reason, not a limit of 0.
    const out = { count: maybe(use && use.count), chars: maybe(use && use.chars), max: maybe(use && use.max), maxChars: maybe(use && use.maxChars) };
    const unread = Object.fromEntries(Object.keys(out).filter((k) => out[k] == null).map((k) => [k, 'not_measured']));
    return Object.keys(unread).length ? { ...out, unread } : out;
  }

  function readLowConfidence(store, view) {
    const count = num(row(store, `select count(*) as n from memories where ${LIVE} and confidence <= ?`, limits.lowConfidence).n);
    const items = view.limit
      ? rows(store, `select ${ITEM_COLUMNS} from memories where ${LIVE} and confidence <= ?
          order by confidence, recorded_at, id limit ?`, limits.lowConfidence, view.limit).map((m) => item(m, view))
      : [];
    return { threshold: limits.lowConfidence, count, items };
  }

  /**
   * Stale candidates: a guess nobody confirmed (the store's own "tentative": a candidate, or
   * inferred), not pinned, still meant to be true now, and neither stored, mentioned again nor
   * used for `staleDays`. Confirming a guess makes it `user_said`, which takes it out of this rule.
   */
  function readStale(store, at, view) {
    const cutoff = at - limits.staleDays * DAY;
    const where = `${LIVE} and pinned = 0 and (status = 'candidate' or source = 'inferred' or origin = 'inferred')
      and (valid_to is null or valid_to > ?)
      and max(recorded_at, mentioned_at, coalesce(last_used_at, 0)) < ?`;
    const count = num(row(store, `select count(*) as n from memories where ${where}`, at, cutoff).n);
    const items = view.limit
      ? rows(store, `select ${ITEM_COLUMNS} from memories where ${where}
          order by max(recorded_at, mentioned_at, coalesce(last_used_at, 0)), id limit ?`, at, cutoff, view.limit)
        .map((m) => {
          // The newest of the times the row has. A row with none has no idle time to state.
          const times = [m.recorded_at, m.mentioned_at, m.last_used_at].map(maybe).filter((t) => t != null);
          return {
            ...item(m, view),
            ...(times.length ? { idleDays: Math.floor((at - Math.max(...times)) / DAY) } : { idleDays: null, idleDaysReason: 'not_measured' }),
          };
        })
      : [];
    return { rule: 'unconfirmed_guess_idle', days: limits.staleDays, count, items };
  }

  /**
   * Conflict candidates, by fixed rules only: live memories that are true now, share a subject
   * key and a scope, and say different things. The store normally settles this on save; what is
   * left is a guess beside a firm fact, an import, or a fact that was edited afterwards.
   *
   *   'newer_should_supersede'        the newest one is firm, and an older one is still live
   *   'same_subject_different_value'  anything else (the newest one is a guess)
   *
   * A memory without a subject key is not checked: no fixed rule can tell what it is about.
   */
  function readConflicts(store, at, view) {
    const found = rows(store, `select ${ITEM_COLUMNS} from memories where ${LIVE} and subject_key is not null
        and (valid_to is null or valid_to > ?) and (valid_from is null or valid_from <= ?)
        and (subject_key, scope) in (
          select subject_key, scope from memories where ${LIVE} and subject_key is not null
            and (valid_to is null or valid_to > ?) and (valid_from is null or valid_from <= ?)
          group by subject_key, scope having count(distinct content_hash) > 1)
      order by subject_key, scope, recorded_at, id limit ?`, at, at, at, at, CONFLICT_ROWS_MAX + 1);
    const truncated = found.length > CONFLICT_ROWS_MAX;
    const byKey = new Map();
    for (const m of found.slice(0, CONFLICT_ROWS_MAX)) {
      const key = `${m.scope}\u0000${m.subject_key}`;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(m);
    }
    const groups = [];
    let memories = 0;
    for (const list of byKey.values()) {
      // A group cut in two by the row limit can be left with one row: that is not a conflict to show.
      if (new Set(list.map((m) => m.content_hash)).size < 2) continue;
      memories += list.length;
      if (groups.length >= view.limit) continue;
      const newest = list[list.length - 1];
      groups.push({
        rule: isTentative(newest) ? 'same_subject_different_value' : 'newer_should_supersede',
        subjectKey: redact(String(newest.subject_key)),
        scope: String(newest.scope || ''),
        newestId: maybe(newest.id),
        items: list.map((m) => item(m, view)),
      });
    }
    const count = [...byKey.values()].filter((list) => new Set(list.map((m) => m.content_hash)).size > 1).length;
    return { rules: ['same_subject_different_value', 'newer_should_supersede'], count, memories, truncated, groups };
  }

  // ── what the callers get ───────────────────────────────────────────────────

  /** `{ texts?: boolean, limit?: number }` -> how much of each list is shown. */
  function viewOf(store, opts = {}) {
    return { texts: opts.texts !== false, limit: clampList(opts.limit), paused: store.isPaused() === true };
  }

  /** One part, behind the same gates as the whole report. */
  function single(name, read, opts) {
    const at = now();
    const gate = open(at);
    if (!gate.ok) return gate;
    return part(at, name, () => read(gate.store, at, viewOf(gate.store, opts)));
  }

  /**
   * Short-term and long-term, in plain words for the brain. It reads no memory. `stored` is the
   * count of live memories when the caller has it, else null.
   */
  function describeTerms(known = {}) {
    const at = now();
    try { if (!enabled()) return fail(at, 'off'); } catch (err) { warn('switch not read', err); return fail(at, 'off'); }
    const shortTerm = { description: TERMS.shortTerm, turns: null, turnsReason: 'not_measured' };
    if (typeof getConversation === 'function') {
      try {
        const talk = getConversation();
        if (talk && Number.isInteger(talk.turns) && talk.turns >= 0) { shortTerm.turns = talk.turns; delete shortTerm.turnsReason; }
      } catch (err) { warn('conversation not read', err); shortTerm.turnsReason = 'error'; }
    }
    const longTerm = { description: TERMS.longTerm, stored: null, storedReason: 'not_measured', state: 'unknown' };
    if (known.state === 'on' || known.state === 'paused' || known.state === 'off') longTerm.state = known.state;
    if (Number.isInteger(known.stored) && longTerm.state !== 'off') { longTerm.stored = known.stored; delete longTerm.storedReason; }
    if (longTerm.state === 'paused') longTerm.note = TERMS.paused;
    if (longTerm.state === 'off') { longTerm.note = TERMS.off; longTerm.storedReason = 'memory_off'; }
    return { at, ok: true, shortTerm, longTerm, guidance: [...TERMS.guidance] };
  }

  /**
   * The whole memory report.
   * @param {{ texts?: boolean, limit?: number }} [opts]
   *   texts:false leaves the words of every memory out (for a stored snapshot); limit: items per list (0 to 100).
   */
  function report(opts = {}) {
    const at = now();
    const gate = open(at);
    if (!gate.ok) {
      const out = { at, ok: false, reason: gate.reason };
      if (gate.detail) out.detail = gate.detail;
      for (const name of PARTS) out[name] = { ...gate };
      // The description needs no memory. It is still off while the switches are.
      out.terms = gate.reason === 'memory_off' ? describeTerms({ state: 'off' }) : fail(at, gate.reason);
      return out;
    }
    const { store } = gate;
    let view;
    try { view = viewOf(store, opts); } catch (err) {
      warn('memory state not read', err);
      const out = { at, ok: false, reason: 'error' };
      for (const name of PARTS) out[name] = fail(at, 'error');
      out.terms = describeTerms();
      return out;
    }
    const out = {
      at,
      ok: true,
      memory: part(at, 'memory', () => readState(store)),
      counts: part(at, 'counts', () => readCounts(store, at)),
      pinned: part(at, 'pinned', () => readPinned(store)),
      lowConfidence: part(at, 'lowConfidence', () => readLowConfidence(store, view)),
      stale: part(at, 'stale', () => readStale(store, at, view)),
      conflicts: part(at, 'conflicts', () => readConflicts(store, at, view)),
    };
    out.terms = describeTerms({
      state: out.memory.ok ? out.memory.state : undefined,
      stored: out.counts.ok ? out.counts.totals.live : undefined,
    });
    // The report is "ok" only when every part of it was read.
    if (PARTS.some((name) => !out[name].ok)) { out.ok = false; out.reason = 'error'; }
    return out;
  }

  return {
    report,
    state: () => single('memory', (store) => readState(store)),
    counts: () => single('counts', (store, at) => readCounts(store, at)),
    pinned: () => single('pinned', (store) => readPinned(store)),
    lowConfidence: (opts) => single('lowConfidence', (store, at, view) => readLowConfidence(store, view), opts),
    staleCandidates: (opts) => single('stale', (store, at, view) => readStale(store, at, view), opts),
    conflictCandidates: (opts) => single('conflicts', (store, at, view) => readConflicts(store, at, view), opts),
    describeTerms,
    thresholds: { ...limits },
  };
}

module.exports = { createMemoryReport, SWITCHES, THRESHOLDS };

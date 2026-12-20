'use strict';
/**
 * Self-awareness SW-08 (docs/SELF_AWARENESS_PLAN.md): how the assistant is doing, as numbers.
 *
 *   daily()      today's roll-up: one row per measure, shaped for the `self_metrics` table
 *                (memory/schema.js V5: day, ts, profile_id, measure, value, reason, sample, detail)
 *   writeDaily() the same rows handed to the injected store (self/store.js `upsertMetric(row)`:
 *                one row per day, profile and measure, replaced when the day is read again)
 *   patterns()   repeated failures found by fixed rules over the last 7 days
 *   read()       both, for the snapshot
 *
 * Nothing is counted here. Every number is read from a record another part of the app already
 * keeps, and every reader is injected:
 *
 *   tasks        the background tasks and workflows the app holds (voice-beta `tasksCommand`)
 *   toolStats    tool-stats.js `summary()`: calls, failures, time per tool per day
 *   usage        usage-log.js `tokenTotals()`: the engine's brain calls, tokens and cost
 *   lessons      lessons-store.js `list()`: the fixed-sentence lessons from failed tools
 *   dismissals   nudge-learning.js `dismissalsBetween()`: suggestions the user turned down
 *   suppressions nudge-learning.js `list()`: kinds silenced after three dismissals in a week
 *   honesty      claims held back and promises not kept. Today the engine only writes these to
 *                its own log (agent.py `_claims`, `_unkept_promise`): no event carries them to the
 *                app. Until a reader is wired, both rows are null with "not_measured".
 *   runs         tool calls the guards held for the user's yes or refused. The engine's "run"
 *                event carries them (voice-beta/runs.js `held`, `refused`), but nothing in the app
 *                adds them up per day yet. Same: null until a reader is wired.
 *   corrections  only clear signals (plan SW-08): undo, an edit of a memory the assistant wrote, a
 *                rejected draft. "Not helpful" is the dismissal above. The wording of a message is
 *                never read to guess a correction.
 *
 * A measure that was not read has value null and a reason ("not_measured", "error", "off"). A 0 is
 * always a measured zero. The total of corrections is null unless every part was read: a sum with
 * a part missing would be an undercount shown as a fact.
 *
 * The rows are for the whole device (profileId ''): none of the sources keeps its numbers per
 * person, and no row holds the content of anyone's task.
 *
 * Off unless app config "self.enabled" and "self.behaviour.enabled" are both true: then no reader
 * is called and no row is made or written. With People on, only the Owner and Admins get an answer
 * (read-guard.js). Read-only towards the app: nothing here changes a setting, a rule, a key or a
 * file, and nothing runs a command.
 */

const { gate, notRead, cleanText, redactor, warn } = require('./read-guard');

const SWITCH = 'self.behaviour.enabled';
const DETAIL_TEXT = 120; // one text inside a row's detail
const DETAIL_KEYS = 40; // keys of one object, entries of one list
const DETAIL_DEPTH = 3;

// The pattern rules. First values, not measured (plan SW-08): change them when real use shows
// they are too loud or too quiet.
const PATTERN_WINDOW_DAYS = 7;
const TOOL_FAIL_MIN_CALLS = 10; // a tool is judged only after this many calls in the window
const TOOL_FAIL_RATE = 0.3; // failing in MORE than this share of them is a pattern
const LESSON_REPEAT_COUNT = 3; // the same lesson recorded this many times inside the window
const LESSONS_SHOWN = 10; // first value: how many lessons the part lists, newest first

const DAY_MS = 24 * 60 * 60 * 1000;
const TASK_FINAL = { done: 'tasks_finished', failed: 'tasks_failed', cancelled: 'tasks_cancelled', stopped: 'tasks_stopped' };

/** A whole number >= 0, or null. */
const count = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);

/** The local day `ms` falls in: its key (tool-stats.js `dayKey` gives the same) and its bounds. */
function dayOf(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return {
    day: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    from: new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(),
    to: new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime(),
  };
}

/** A task's `updated` (the engine writes seconds; a page may hand on ms or a date text), as ms or null. */
function timeMs(v) {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v < 1e11 ? Math.round(v * 1000) : v;
  if (typeof v === 'string' && v.trim()) {
    const parsed = Date.parse(v);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * @param {object} deps  every reader is optional; a missing one makes its rows "not_measured"
 * @param {(key: string) => unknown} deps.getConfig  app config; "self.enabled", "self.behaviour.enabled"
 * @param {() => { enabled: boolean } | null} deps.people  the identity service's status()
 * @param {() => (object[] | { ok?: boolean, tasks?: object[] } | Promise<any>)} [deps.tasks]
 *        the app's task summaries (voice-beta/shared.js `taskSummary`): { id, status, updated }
 * @param {{ summary: (o: { days: number, limit: number }) => object }} [deps.toolStats]  tool-stats.js
 * @param {() => object} [deps.usage]  usage-log.js `tokenTotals({ documentsDir })`, all providers
 * @param {() => object} [deps.lessons]  lessons-store.js `list()`
 * @param {(from: number, to: number) => ({ count: number, byKind?: object } | null)} [deps.dismissals]
 *        nudge-learning.js `dismissalsBetween`
 * @param {() => object[]} [deps.suppressions]  nudge-learning.js `list()`
 * @param {(from: number, to: number) => ({ claimsHeld?: number, promisesNotKept?: number } | null)} [deps.honesty]
 * @param {(from: number, to: number) => ({ held?: number, refused?: number } | null)} [deps.runs]
 * @param {{ undo?: Function, memoryEdits?: Function, draftsRejected?: Function }} [deps.corrections]
 *        each `(from, to) => number | null`
 * @param {{ upsertMetric: (row: object) => unknown }} [deps.store]  self/store.js; only writeDaily uses it.
 *        A store that has `insertMetric` instead is used the same way.
 * @param {(text: string) => string} [deps.redact]  default: ./redact.js
 * @param {() => number} [deps.now]
 * @param {{ warn?: Function }} [deps.log]
 */
function createBehaviour(deps = {}) {
  const now = typeof deps.now === 'function' ? deps.now : Date.now;
  const redact = redactor(deps.redact);
  const blocked = (role) => gate({ getConfig: deps.getConfig, people: deps.people, switchKey: SWITCH, role });

  /** One source's answer: { ok: true, value } or { ok: false, reason }. Never throws. */
  async function ask(name, fn) {
    if (typeof fn !== 'function') return { ok: false, reason: 'not_measured', why: 'no_source' };
    try {
      const value = await fn();
      if (value == null) return { ok: false, reason: 'not_measured', why: 'no_answer' };
      if (typeof value === 'object' && value.ok === false) return { ok: false, reason: 'error', why: 'source_failed' };
      return { ok: true, value };
    } catch (err) {
      warn(deps.log, `[Self] behaviour: ${name} could not be read (${String(err && err.message).slice(0, 120)})`);
      return { ok: false, reason: 'error', why: 'source_threw' };
    }
  }

  /**
   * The detail column: a small plain object. Every key and every text in it goes through the
   * redaction here (the store redacts again when it writes); anything else than text, a finite
   * number, a boolean, a list or an object is dropped.
   */
  function detailOf(value, depth = 0) {
    if (value == null || typeof value !== 'object' || Array.isArray(value) || depth > DETAIL_DEPTH) return null;
    const out = {};
    for (const [key, v] of Object.entries(value).slice(0, DETAIL_KEYS)) {
      const name = cleanText(redact, key, 80);
      if (!name) continue;
      const leaf = (x) => (typeof x === 'string' ? cleanText(redact, x, DETAIL_TEXT) : (typeof x === 'number' && Number.isFinite(x)) || typeof x === 'boolean' ? x : null);
      if (Array.isArray(v)) out[name] = v.slice(0, DETAIL_KEYS).map(leaf).filter((x) => x != null);
      else if (v && typeof v === 'object') { const inner = detailOf(v, depth + 1); if (inner) out[name] = inner; }
      else if (leaf(v) != null) out[name] = leaf(v);
    }
    return Object.keys(out).length ? out : null;
  }

  function rowMaker(day, at) {
    const rows = [];
    const add = (measure, value, extra = {}) => {
      const known = typeof value === 'number' && Number.isFinite(value);
      rows.push({
        day,
        ts: at,
        profileId: '',
        measure,
        value: known ? value : null,
        reason: known ? null : extra.reason || 'not_measured',
        sample: count(extra.sample),
        detail: detailOf(extra.detail),
      });
    };
    /** The rows of a source that gave no answer. */
    const missing = (measures, got) => { for (const m of measures) add(m, null, { reason: got.reason, detail: { why: got.why } }); };
    return { rows, add, missing };
  }

  async function taskRows(out, from, to) {
    const measures = Object.values(TASK_FINAL);
    const got = await ask('tasks', deps.tasks);
    if (!got.ok) return out.missing(measures, got);
    const list = Array.isArray(got.value) ? got.value : Array.isArray(got.value.tasks) ? got.value.tasks : null;
    if (!list) return out.missing(measures, { reason: 'error', why: 'bad_shape' });
    const totals = Object.fromEntries(measures.map((m) => [m, 0]));
    let undated = 0;
    for (const task of list) {
      const measure = task && typeof task === 'object' ? TASK_FINAL[task.status] : null;
      if (!measure) continue;
      const at = timeMs(task.updated);
      if (at == null) { undated += 1; continue; }
      if (at >= from && at < to) totals[measure] += 1;
    }
    // `undated`: ended tasks whose time could not be read, so they are in no day's count.
    for (const m of measures) out.add(m, totals[m], { sample: list.length, detail: undated ? { undated } : null });
  }

  async function toolRows(out) {
    const measures = ['tool_calls', 'tool_errors', 'tool_success_rate'];
    const stats = deps.toolStats;
    const got = await ask('tool stats', stats && typeof stats.summary === 'function' ? () => stats.summary({ days: 1, limit: 200 }) : null);
    if (!got.ok) return out.missing(measures, got);
    const calls = count(got.value.calls);
    const errors = count(got.value.errors);
    if (calls == null || errors == null) return out.missing(measures, { reason: 'error', why: 'bad_shape' });
    out.add('tool_calls', calls);
    out.add('tool_errors', errors, { sample: calls });
    // Percent of calls that did not fail. No calls today: there is no rate, not a rate of 0 or 100.
    if (calls > 0) out.add('tool_success_rate', Math.round((1000 * (calls - Math.min(errors, calls))) / calls) / 10, { sample: calls });
    else out.add('tool_success_rate', null, { detail: { why: 'no_tool_calls' } });
  }

  async function usageRows(out) {
    const measures = ['brain_calls', 'brain_tokens', 'brain_cost_usd'];
    const got = await ask('usage', deps.usage);
    if (!got.ok) return out.missing(measures, got);
    const today = got.value.today;
    const calls = today && typeof today === 'object' ? count(today.calls) : null;
    if (calls == null) return out.missing(measures, { reason: 'error', why: 'bad_shape' });
    out.add('brain_calls', calls);
    // The usage log has tokens and cost only where the provider gave them (usage-log.js).
    const tokens = count(today.tokens);
    if (tokens != null && (tokens > 0 || calls === 0)) out.add('brain_tokens', tokens, { sample: calls });
    else out.add('brain_tokens', null, { sample: calls, detail: { why: 'provider_gave_no_tokens' } });
    const priced = count(today.costKnownCalls);
    if (calls === 0) out.add('brain_cost_usd', 0, { sample: 0 });
    else if (priced && typeof today.costUsd === 'number' && Number.isFinite(today.costUsd)) out.add('brain_cost_usd', today.costUsd, { sample: priced, detail: priced < calls ? { pricedCalls: priced, calls } : null });
    else out.add('brain_cost_usd', null, { sample: calls, detail: { why: 'provider_gave_no_cost' } });
  }

  async function lessonRows(out, from, to) {
    const measures = ['lessons_kept', 'lessons_seen_today'];
    const got = await ask('lessons', deps.lessons);
    if (!got.ok) return out.missing(measures, got);
    if (got.value.enabled === false) return out.missing(measures, { reason: 'off', why: 'lessons_off' });
    if (!Array.isArray(got.value.lessons)) return out.missing(measures, { reason: 'error', why: 'bad_shape' });
    const list = got.value.lessons;
    out.add('lessons_kept', list.length);
    out.add('lessons_seen_today', list.filter((l) => l && Number(l.last) >= from && Number(l.last) < to).length, { sample: list.length });
  }

  /** A reader that answers `(from, to) => { [field]: number }`, one row per field. */
  async function pairRows(out, name, fn, from, to, fields) {
    const measures = Object.values(fields);
    const got = await ask(name, typeof fn === 'function' ? () => fn(from, to) : null);
    if (!got.ok) return out.missing(measures, got);
    for (const [field, measure] of Object.entries(fields)) {
      const n = count(got.value[field]);
      if (n == null) out.add(measure, null, { detail: { why: 'no_answer' } });
      else out.add(measure, n);
    }
  }

  async function correctionRows(out, from, to) {
    const parts = {};
    const got = await ask('dismissals', typeof deps.dismissals === 'function' ? () => deps.dismissals(from, to) : null);
    const dismissed = got.ok ? count(got.value.count) : null;
    if (dismissed == null) out.add('suggestions_dismissed', null, got.ok ? { reason: 'error', detail: { why: 'bad_shape' } } : { reason: got.reason, detail: { why: got.why } });
    else out.add('suggestions_dismissed', dismissed, { detail: dismissed && got.value.byKind && typeof got.value.byKind === 'object' ? { byKind: got.value.byKind } : null });
    parts.suggestions_dismissed = dismissed;

    const readers = deps.corrections && typeof deps.corrections === 'object' ? deps.corrections : {};
    const named = { corrections_undo: readers.undo, corrections_memory_edits: readers.memoryEdits, corrections_drafts_rejected: readers.draftsRejected };
    for (const [measure, fn] of Object.entries(named)) {
      const one = await ask(measure, typeof fn === 'function' ? () => fn(from, to) : null);
      const n = one.ok ? count(one.value) : null;
      if (n == null) out.add(measure, null, one.ok ? { reason: 'error', detail: { why: 'bad_shape' } } : { reason: one.reason, detail: { why: one.why } });
      else out.add(measure, n);
      parts[measure] = n;
    }
    const notRead_ = Object.keys(parts).filter((k) => parts[k] == null);
    if (notRead_.length) out.add('corrections_total', null, { detail: { notRead: notRead_ } });
    else out.add('corrections_total', Object.values(parts).reduce((a, b) => a + b, 0));
  }

  /** Today's rows. `off` / `not_allowed`: no reader was called and there are no rows. */
  async function daily(opts = {}) {
    const at = now();
    const reason = blocked(opts && opts.role);
    if (reason) return { ...notRead(at, reason), day: null, rows: [] };
    const { day, from, to } = dayOf(at);
    const out = rowMaker(day, at);
    const steps = [
      () => taskRows(out, from, to),
      () => toolRows(out),
      () => usageRows(out),
      () => lessonRows(out, from, to),
      () => pairRows(out, 'honesty', deps.honesty, from, to, { claimsHeld: 'claims_held_back', promisesNotKept: 'promises_not_kept' }),
      () => pairRows(out, 'runs', deps.runs, from, to, { held: 'tool_calls_held', refused: 'tool_calls_refused' }),
      () => correctionRows(out, from, to),
    ];
    for (const step of steps) {
      try { await step(); } catch (err) { warn(deps.log, `[Self] behaviour: a part of the roll-up was skipped (${String(err && err.message).slice(0, 120)})`); }
    }
    return { at, ok: true, day, from, to, rows: out.rows, measured: out.rows.filter((r) => r.value != null).length };
  }

  /** daily(), then each row to the store. Off: nothing is read and nothing is written. */
  async function writeDaily(opts = {}) {
    const rollup = await daily(opts);
    if (!rollup.ok) return { at: rollup.at, ok: false, reason: rollup.reason, day: null, written: 0, failed: 0 };
    const store = deps.store;
    const write = store && (typeof store.upsertMetric === 'function' ? store.upsertMetric : store.insertMetric);
    if (typeof write !== 'function') return { at: rollup.at, ok: false, reason: 'error', day: rollup.day, written: 0, failed: rollup.rows.length };
    let written = 0;
    let failed = 0;
    for (const row of rollup.rows) {
      try {
        const res = await write.call(store, row);
        if (res && typeof res === 'object' && res.ok === false) failed += 1;
        else written += 1;
      } catch (err) {
        failed += 1;
        warn(deps.log, `[Self] behaviour: ${row.measure} was not written (${String(err && err.message).slice(0, 120)})`);
      }
    }
    return { at: rollup.at, ok: failed === 0, ...(failed ? { reason: 'error' } : null), day: rollup.day, written, failed };
  }

  /** Repeated failures, by fixed rules. `checked` says which rule could look at its source. */
  async function patterns(opts = {}) {
    const at = now();
    const reason = blocked(opts && opts.role);
    if (reason) return { ...notRead(at, reason), patterns: [] };
    const found = [];
    const checked = {};
    const windowFrom = at - PATTERN_WINDOW_DAYS * DAY_MS;

    const stats = deps.toolStats;
    const tools = await ask('tool stats', stats && typeof stats.summary === 'function' ? () => stats.summary({ days: PATTERN_WINDOW_DAYS, limit: 200 }) : null);
    if (tools.ok && Array.isArray(tools.value.tools)) {
      checked.tools = { ok: true };
      for (const t of tools.value.tools) {
        const calls = count(t && t.calls);
        const errors = count(t && t.errors);
        const name = cleanText(redact, t && t.name, 64);
        if (!name || calls == null || errors == null || calls < TOOL_FAIL_MIN_CALLS || errors / calls <= TOOL_FAIL_RATE) continue;
        found.push({ rule: 'tool_failing', subject: name, calls, errors, failRate: Math.round((1000 * errors) / calls) / 10 });
      }
    } else checked.tools = { ok: false, reason: tools.ok ? 'error' : tools.reason };

    const lessons = await ask('lessons', deps.lessons);
    if (lessons.ok && lessons.value.enabled === false) checked.lessons = { ok: false, reason: 'off' };
    else if (lessons.ok && Array.isArray(lessons.value.lessons)) {
      checked.lessons = { ok: true };
      for (const l of lessons.value.lessons) {
        const n = count(l && l.count);
        const first = Number(l && l.first);
        const tool = cleanText(redact, l && l.tool, 64);
        const kind = cleanText(redact, l && l.kind, 40);
        // A lesson keeps a count, its first time and its last time, not each time. So "three
        // times in a week" is certain only when the first of them is inside the week.
        if (!tool || !kind || n == null || n < LESSON_REPEAT_COUNT || !(first >= windowFrom)) continue;
        found.push({ rule: 'lesson_repeated', subject: `${tool}:${kind}`, tool, kind, count: n, first, last: Number(l.last) || first });
      }
    } else checked.lessons = { ok: false, reason: lessons.ok ? 'error' : lessons.reason };

    const silenced = await ask('suppressions', deps.suppressions);
    if (silenced.ok && Array.isArray(silenced.value)) {
      checked.suggestions = { ok: true };
      for (const s of silenced.value) {
        const kind = cleanText(redact, s && s.kind, 64);
        const until = Number(s && s.until);
        if (!kind || !(until > at)) continue;
        // nudge-learning.js's own rule and record: turned down three times inside a week.
        found.push({ rule: 'suggestion_silenced', subject: kind, count: count(s.count), until, openedAt: Number(s.openedAt) || null });
      }
    } else checked.suggestions = { ok: false, reason: silenced.ok ? 'error' : silenced.reason };

    return {
      at,
      ok: true,
      windowDays: PATTERN_WINDOW_DAYS,
      // First values, not measured: shown with the patterns so nobody reads them as tuned.
      thresholds: { firstValues: true, toolFailMinCalls: TOOL_FAIL_MIN_CALLS, toolFailRate: TOOL_FAIL_RATE, lessonRepeatCount: LESSON_REPEAT_COUNT },
      checked,
      patterns: found,
    };
  }

  /**
   * The lessons kept from failed tool calls (lessons-store.js `list()`), newest first: the record
   * behind "what was your last mistake, and what did you learn". A lesson is a tool name, a kind
   * of failure and how often and when; the error text and the user's words were never kept, so
   * they are not here either. The reflection log (plan SW-07) is not built yet: this is the only
   * record of mistakes there is, and `basis` says so.
   */
  async function lessonList(opts = {}) {
    const at = now();
    const reason = blocked(opts && opts.role);
    if (reason) return { ...notRead(at, reason), items: [] };
    const got = await ask('lessons', deps.lessons);
    if (!got.ok) return { ...notRead(at, got.reason), items: [] };
    if (got.value.enabled === false) return { ...notRead(at, 'off'), items: [] };
    if (!Array.isArray(got.value.lessons)) return { ...notRead(at, 'error'), items: [] };
    const items = [];
    for (const l of got.value.lessons) {
      const tool = cleanText(redact, l && l.tool, 64);
      const kind = cleanText(redact, l && l.kind, 40);
      if (!tool || !kind) continue;
      const first = Number(l.first) > 0 ? Number(l.first) : null;
      const last = Number(l.last) > 0 ? Number(l.last) : null;
      items.push({ tool, kind, times: count(l.count), firstAt: first, lastAt: last });
    }
    items.sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0));
    return {
      at,
      ok: true,
      basis: 'lessons_from_failed_tools',
      kept: items.length,
      // The newest one, when there is one: the last failure a lesson was kept for.
      ...(items.length ? { latest: items[0] } : null),
      items: items.slice(0, LESSONS_SHOWN),
    };
  }

  /** The parts, for the snapshot (SW-11). */
  async function read(opts = {}) {
    const at = now();
    const reason = blocked(opts && opts.role);
    if (reason) return { ...notRead(at, reason), today: { ...notRead(at, reason), day: null, rows: [] }, patterns: { ...notRead(at, reason), patterns: [] }, lessons: { ...notRead(at, reason), items: [] } };
    return { at, ok: true, today: await daily(opts), patterns: await patterns(opts), lessons: await lessonList(opts) };
  }

  return { daily, writeDaily, patterns, lessons: lessonList, read };
}

module.exports = { createBehaviour, SWITCH, PATTERN_WINDOW_DAYS, TOOL_FAIL_MIN_CALLS, TOOL_FAIL_RATE, LESSON_REPEAT_COUNT, dayOf };

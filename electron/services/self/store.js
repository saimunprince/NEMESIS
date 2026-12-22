'use strict';
/**
 * Self-awareness records: the only code that writes the six `self_*` tables
 * (docs/SELF_AWARENESS_PLAN.md SW-01). The tables are in the memory database and are made here,
 * by name, the first time this store is used while the switch is on (./tables.js says why they
 * are not a memory migration).
 *
 *   self_snapshots    one self-state snapshot as JSON, with a schema version
 *   self_decisions    decision records (SW-06)
 *   self_reflections  reflection records (SW-07), one per task
 *   self_metrics      daily roll-up per measure (SW-08)
 *   self_proposals    improvement proposals and their history (SW-10)
 *   self_events       small audit trail of what this system itself did
 *
 * Rules this file keeps:
 *
 *   1. OFF MEANS OFF. While `isEnabled()` is not true nothing is inserted, changed or pruned, no
 *      table is created, and reads answer { ok: false, reason: 'off' } without opening a
 *      statement. On an install that never switched the feature on, the memory database holds no
 *      `self_*` table at all. The one exception is the user's own delete (`clear`,
 *      `deleteProposal`): it works while off, so records can be removed after the feature is
 *      switched off; it then writes no audit row, and it never creates a table.
 *   2. NOTHING PRETENDS. A number that is NaN or infinite is refused, never stored as 0. A metric
 *      with no measurement is stored as value null with a reason, and a metric with a value may not
 *      carry a reason. Confidence is 'low' | 'medium' | 'high' with a reason: a percentage is refused.
 *   3. REDACTION ON WRITE. Every string, at any depth of a JSON value, passes through
 *      ../log-redact.js before it reaches a statement. In a JSON object, the value of a field whose
 *      NAME the redaction treats as a secret (key, api_key, token, secret, password, auth, sig, ...
 *      and any name ending in one, such as `subject_key` or `apiKey`) has every string and number
 *      under it replaced by '<redacted>'; true, false and null stay. Writers should not use such
 *      field names for ordinary text or numbers.
 *   4. THIS FILE ONLY KEEPS RECORDS. It runs no command and changes no setting, permission, key,
 *      rule or code. A proposal's `change` is stored text; applying it is someone else's job.
 *   5. PEOPLE. With People on, only the Owner and Admins read self data; anyone else may read only
 *      the decisions and reflections of their own tasks. No viewer answer means no access.
 *
 * Nothing is required at module top except Node's own `crypto`: the database handle, the switch,
 * the viewer and the clock are injected, so tests run on fakes.
 */
const crypto = require('crypto');
const { TABLES, ensureTables, tablesPresent } = require('./tables');

const DAY_MS = 86400 * 1000;

/**
 * How long rows are kept (plan section 7, decision 5, and the SW-01 table). First values, chosen
 * by the plan and not measured against real use. null = kept until the user deletes them.
 */
const RETENTION_MS = Object.freeze({
  self_snapshots: 30 * DAY_MS,
  self_decisions: 180 * DAY_MS,
  self_reflections: 180 * DAY_MS,
  self_metrics: 365 * DAY_MS,
  self_proposals: null,
  self_events: 90 * DAY_MS,
});

/** At most one snapshot per profile in this time (plan SW-01). First value, not measured. */
const SNAPSHOT_MIN_GAP_MS = 15 * 60 * 1000;

/** Version of the stored snapshot shape. Raise it when the snapshot object changes shape. */
const SNAPSHOT_SCHEMA_VERSION = 1;

/** Size limits. First values, not measured: large enough for a record, small enough to stop a runaway writer. */
const LIMITS = Object.freeze({
  id: 128,            // ids: task id, profile id
  short: 200,         // titles, one-line fields
  text: 2000,         // sentences: objective, outcome, summary
  listItems: 50,      // entries in a JSON list
  json: 32 * 1024,    // one JSON column, characters
  snapshot: 512 * 1024, // one snapshot, characters
  depth: 12,          // nesting of a JSON value
  pageDefault: 50,
  pageMax: 500,
});

const DECISION_KINDS = Object.freeze(['workflow_start', 'task_start', 'risky_step', 'fallback_choice']);
const CONFIDENCE = Object.freeze(['low', 'medium', 'high']);
/**
 * verify_done.py verdicts, and two more for a decision whose action did not run to an end
 * (decisions.js): 'not_run' = refused, declined or never asked, so nothing ran; 'stopped' = it ran
 * and was stopped or cancelled before it finished. Neither is a polite word for 'failed'.
 */
const DECISION_RESULTS = Object.freeze(['seen', 'receipt', 'asked', 'failed', 'not_run', 'stopped']);
/** 'unknown' = the steps could not be compared; it is not a polite word for 'none'. */
const ACHIEVED = Object.freeze(['all', 'some', 'none', 'unknown']);
const SUMMARY_SOURCES = Object.freeze(['rules', 'model']);
const PROPOSAL_STATES = Object.freeze(['proposed', 'approved', 'rejected', 'done', 'undone']);
/** From state -> states it may move to. */
const PROPOSAL_MOVES = Object.freeze({
  proposed: ['approved', 'rejected'],
  approved: ['done', 'rejected'],
  done: ['undone'],
  rejected: [],
  undone: [],
});
/** Moves only the user makes (plan rule 3: Jarvis may propose, only the user decides). */
const USER_ONLY_STATES = Object.freeze(['approved', 'rejected', 'undone']);
const HELPED = Object.freeze(['yes', 'no', 'unclear']);
const ACTORS = Object.freeze(['system', 'user']);
const MANAGER_ROLES = Object.freeze(['owner', 'admin']);
/** Tables whose rows belong to the person whose task it was. */
const PERSONAL_TABLES = Object.freeze(['self_decisions', 'self_reflections']);

const SLUG = /^[a-z][a-z0-9_.:-]{0,63}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const REDACTED = '<redacted>';

// ── Column maps: database column -> field in the returned row ───────────────
const JSON_COLUMNS = Object.freeze({
  self_snapshots: ['data'],
  self_decisions: ['facts', 'assumptions', 'unknowns', 'options', 'rules_checked'],
  self_reflections: ['actions', 'mistakes', 'remember'],
  self_metrics: ['detail'],
  self_proposals: ['evidence', 'change', 'old_value', 'history'],
  self_events: ['detail'],
});

const camel = (name) => name.replace(/_([a-z])/g, (_, c) => c.toUpperCase());

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

/** YYYY-MM-DD that is a real calendar day. */
function isRealDay(day) {
  if (typeof day !== 'string' || !DAY.test(day)) return false;
  const t = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === day;
}

/**
 * @param {object} deps
 * @param {() => object|null} deps.getDb      the open memory database (better-sqlite3 API), or null
 *   when memory is closed. Asked on every call: the file changes when another account signs in.
 * @param {() => boolean} deps.isEnabled      true only when `self.enabled` AND the storage
 *   sub-switch are on. Anything else, or a throw, counts as off. Missing = always off.
 * @param {() => ({ peopleOn: boolean, role?: string, profileId?: string }|null)} [deps.getViewer]
 *   who is asking, for People. Omit it only where People does not exist (tests, a build without
 *   it): then every read is allowed. When given, a null answer or a throw means no access.
 * @param {(text: string) => string} [deps.redact]  default: ./redact.js (the app's log redaction and more)
 * @param {() => number} [deps.now]
 * @param {() => string} [deps.newId]         default: crypto.randomUUID
 * @param {{ warn?: Function }} [deps.log]
 */
function createSelfStore({ getDb, isEnabled, getViewer, redact, now = () => Date.now(), newId = () => crypto.randomUUID(), log = null } = {}) {
  // The app's one redaction. Loaded here, not at module top, and never optional: a store without
  // redaction would be a store that can write keys.
  // eslint-disable-next-line global-require
  const scrub = typeof redact === 'function' ? redact : require('./redact').redact;
  const clean = (text) => scrub(String(text));

  const warn = (what, err) => {
    try { if (log && typeof log.warn === 'function') log.warn(`[Self] ${what}: ${clean(err && err.message ? err.message : err)}`); } catch { /* a log must not break a write */ }
  };

  const enabled = () => {
    try { return typeof isEnabled === 'function' && isEnabled() === true; } catch { return false; }
  };
  const database = () => {
    try { const db = typeof getDb === 'function' ? getDb() : null; return db && db.open !== false ? db : null; } catch { return null; }
  };

  const fail = (at, reason, extra = {}) => ({ at, ok: false, reason, ...extra });
  const invalid = (at, errors) => fail(at, 'invalid', { errors });

  // Databases whose six tables were made (or found) in this run. The file changes when another
  // account signs in, so it is kept per handle.
  const prepared = new WeakSet();

  /**
   * The tables exist in `db`. On: whatever is missing is created (once per handle; a failure
   * throws and the caller answers 'error'). Off: nothing is created; the answer says whether
   * they are there.
   */
  function ready(db, on) {
    if (prepared.has(db)) return true;
    if (!on) return tablesPresent(db);
    ensureTables(db);
    prepared.add(db);
    return true;
  }

  /**
   * Runs `fn(db, at, on, present)` when the feature is on and the database is open; turns a throw
   * into { ok: false, reason: 'error' }. `present` is false only for an `evenWhenOff` call on a
   * database that never got the tables.
   */
  function guarded(what, fn, { evenWhenOff = false } = {}) {
    const at = now();
    const on = enabled();
    if (!on && !evenWhenOff) return fail(at, 'off');
    const db = database();
    if (!db) return fail(at, 'no_database');
    try {
      return fn(db, at, on, ready(db, on));
    } catch (err) {
      warn(what, err);
      return fail(at, 'error', { error: clean(err && err.message ? err.message : err) });
    }
  }

  // ── People ─────────────────────────────────────────────────────────────────

  /**
   * @returns {{ all: true } | { own: string } | null}  null = no access
   */
  function reach(table, opts) {
    if (opts && opts.system === true) return { all: true };
    if (typeof getViewer !== 'function') return { all: true };
    let viewer = null;
    try { viewer = getViewer(); } catch { return null; }
    if (!viewer || typeof viewer !== 'object') return null;
    if (viewer.peopleOn !== true) return { all: true };
    if (MANAGER_ROLES.includes(viewer.role)) return { all: true };
    if (PERSONAL_TABLES.includes(table) && typeof viewer.profileId === 'string' && viewer.profileId) return { own: viewer.profileId };
    return null;
  }
  const isManager = (opts) => { const r = reach('self_events', opts); return Boolean(r && r.all); };

  // ── Validation ─────────────────────────────────────────────────────────────

  /** Collects problems; `v.errors` is empty when the input is good. */
  function validator(input, allowed) {
    const errors = [];
    const src = isPlainObject(input) ? input : null;
    if (!src) errors.push('input: must be an object');
    else for (const key of Object.keys(src)) if (!allowed.includes(key)) errors.push(`${key}: unknown field`);
    const raw = (key) => (src && src[key] !== undefined ? src[key] : undefined);
    const v = {
      errors,
      raw,
      text(key, { max = LIMITS.text, required = false, fallback = '' } = {}) {
        const value = raw(key);
        if (value === undefined || value === null) {
          if (required) errors.push(`${key}: required`);
          return fallback;
        }
        if (typeof value !== 'string') { errors.push(`${key}: must be text`); return fallback; }
        const out = clean(value.trim());
        if (required && !out) errors.push(`${key}: required`);
        if (out.length > max) errors.push(`${key}: longer than ${max} characters`);
        return out;
      },
      oneOf(key, choices, { required = false, fallback = null } = {}) {
        const value = raw(key);
        if (value === undefined || value === null) {
          if (required) errors.push(`${key}: required, one of ${choices.join(', ')}`);
          return fallback;
        }
        if (typeof value !== 'string' || !choices.includes(value)) { errors.push(`${key}: must be one of ${choices.join(', ')}`); return fallback; }
        return value;
      },
      slug(key, { required = false, fallback = null } = {}) {
        const value = raw(key);
        if (value === undefined || value === null) {
          if (required) errors.push(`${key}: required`);
          return fallback;
        }
        if (typeof value !== 'string' || !SLUG.test(value)) { errors.push(`${key}: must be a short lower-case name (a-z, 0-9, _ . : -)`); return fallback; }
        return clean(value);
      },
      /** A whole number of milliseconds, or the fallback when absent. */
      time(key, fallback) {
        const value = raw(key);
        if (value === undefined || value === null) return fallback;
        if (!Number.isSafeInteger(value) || value < 0) { errors.push(`${key}: must be a time in milliseconds`); return fallback; }
        return value;
      },
      int(key, { min = 0, required = false, fallback = null } = {}) {
        const value = raw(key);
        if (value === undefined || value === null) {
          if (required) errors.push(`${key}: required`);
          return fallback;
        }
        if (!Number.isSafeInteger(value) || value < min) { errors.push(`${key}: must be a whole number of at least ${min}`); return fallback; }
        return value;
      },
      /** A real number or null. NaN and infinity are refused: they are not measurements. */
      number(key) {
        const value = raw(key);
        if (value === undefined || value === null) return null;
        if (typeof value !== 'number' || !Number.isFinite(value)) { errors.push(`${key}: must be a finite number or null`); return null; }
        return value;
      },
      profile() {
        const value = raw('profileId');
        if (value === undefined || value === null || value === '') return '';
        if (typeof value !== 'string' || value.length > LIMITS.id) { errors.push(`profileId: must be text of at most ${LIMITS.id} characters`); return ''; }
        return clean(value);
      },
      /** JSON value -> redacted JSON text, or null when absent and not required. */
      json(key, { kind = 'any', required = false, fallback = null, max = LIMITS.json, each = null } = {}) {
        const value = raw(key);
        if (value === undefined || value === null) {
          if (required) errors.push(`${key}: required`);
          return fallback;
        }
        if (kind === 'list' && !Array.isArray(value)) { errors.push(`${key}: must be a list`); return fallback; }
        if (kind === 'object' && !isPlainObject(value)) { errors.push(`${key}: must be an object`); return fallback; }
        if (kind === 'list') {
          if (value.length > LIMITS.listItems) errors.push(`${key}: more than ${LIMITS.listItems} entries`);
          if (each) value.forEach((item, i) => { const problem = each(item); if (problem) errors.push(`${key}[${i}]: ${problem}`); });
        }
        const before = errors.length;
        const safe = redactDeep(value, key, errors, 0);
        if (errors.length > before) return fallback;
        const text = JSON.stringify(safe);
        if (text.length > max) { errors.push(`${key}: larger than ${max} characters as JSON`); return fallback; }
        return text;
      },
    };
    return v;
  }

  /** True when the redaction treats a field of this name as a secret. */
  const secretName = (name) => { const probe = `${name}=xxxxxxxx`; return clean(probe) !== probe; };

  /**
   * A JSON-safe copy with every string redacted. Pushes a problem for anything JSON cannot hold.
   * `secret`: the value sits under a field whose name the redaction treats as a secret; every
   * string and number below it is then replaced, at any depth. true, false and null are kept:
   * they cannot hold a secret, and `hasKey: true` is worth reading.
   */
  function redactDeep(value, path, errors, depth, secret = false) {
    if (depth > LIMITS.depth) { errors.push(`${path}: nested deeper than ${LIMITS.depth}`); return null; }
    if (value === null) return null;
    if (typeof value === 'string') return secret ? REDACTED : clean(value);
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) { errors.push(`${path}: holds a number that is not finite`); return null; }
      return secret ? REDACTED : value;
    }
    if (Array.isArray(value)) return value.map((item, i) => redactDeep(item, `${path}[${i}]`, errors, depth + 1, secret));
    if (isPlainObject(value)) {
      const out = {};
      for (const [name, item] of Object.entries(value)) {
        if (item === undefined) continue;
        out[clean(name)] = redactDeep(item, `${path}.${name}`, errors, depth + 1, secret || secretName(name));
      }
      return out;
    }
    errors.push(`${path}: holds a ${typeof value === 'object' ? 'non-plain object' : typeof value}, which is not JSON`);
    return null;
  }

  const textItem = (item) => (typeof item === 'string' && item.trim() ? null : 'must be non-empty text');
  const textOrObject = (item) => ((typeof item === 'string' && item.trim()) || isPlainObject(item) ? null : 'must be text or an object');
  /** A fact names where it came from; without a source it is an assumption (plan SW-06). */
  const factItem = (item) => {
    if (!isPlainObject(item)) return 'must be an object { text, source }';
    if (typeof item.text !== 'string' || !item.text.trim()) return 'text: required';
    if (typeof item.source !== 'string' || !item.source.trim()) return 'source: required (a fact with no source belongs in assumptions)';
    return null;
  };

  // ── Rows out ───────────────────────────────────────────────────────────────

  function toRow(table, record) {
    const out = {};
    const corrupt = [];
    for (const [column, value] of Object.entries(record)) {
      const name = camel(column);
      if (column === 'profile_id') { out.profileId = value === '' || value == null ? null : value; continue; }
      if (JSON_COLUMNS[table].includes(column)) {
        if (value == null) { out[name] = null; continue; }
        try { out[name] = JSON.parse(value); } catch { out[name] = null; corrupt.push(name); }
        continue;
      }
      out[name] = value === undefined ? null : value;
    }
    if (corrupt.length) out.corrupt = corrupt;
    return out;
  }

  function insertRow(db, table, values) {
    const columns = Object.keys(values);
    const sql = `insert into ${table}(${columns.join(', ')}) values (${columns.map(() => '?').join(', ')})`;
    return Number(db.prepare(sql).run(...columns.map((c) => values[c])).lastInsertRowid);
  }

  /** The audit row. Internal: no switch check, the caller has done it. */
  function writeEvent(db, at, { kind, actor = 'system', detail = {}, profileId = '' }) {
    const errors = [];
    const safe = redactDeep(detail, 'detail', errors, 0);
    return insertRow(db, 'self_events', {
      ts: at, profile_id: profileId, kind, actor, detail: JSON.stringify(errors.length ? {} : safe), created_at: at,
    });
  }

  // ── Writers ────────────────────────────────────────────────────────────────

  /**
   * One self-state snapshot. Refused (reason 'too_soon') when this profile's last snapshot is
   * younger than SNAPSHOT_MIN_GAP_MS.
   * @param {{ data: object, schemaVersion?: number, cause?: string, profileId?: string, ts?: number }} input
   */
  function insertSnapshot(input) {
    return guarded('insertSnapshot', (db, at) => {
      const v = validator(input, ['data', 'schemaVersion', 'cause', 'profileId', 'ts']);
      const ts = v.time('ts', at);
      const row = {
        ts,
        profile_id: v.profile(),
        schema_version: v.int('schemaVersion', { min: 1, fallback: SNAPSHOT_SCHEMA_VERSION }),
        cause: v.text('cause', { max: LIMITS.short }),
        data: v.json('data', { kind: 'object', required: true, max: LIMITS.snapshot }),
        created_at: at,
      };
      if (v.errors.length) return invalid(at, v.errors);
      const last = db.prepare('select max(ts) as ts from self_snapshots where profile_id = ?').get(row.profile_id);
      const lastTs = last && last.ts != null ? Number(last.ts) : null;
      if (lastTs != null && ts - lastTs < SNAPSHOT_MIN_GAP_MS) return fail(at, 'too_soon', { lastAt: lastTs, nextAt: lastTs + SNAPSHOT_MIN_GAP_MS });
      return { at, ok: true, table: 'self_snapshots', id: insertRow(db, 'self_snapshots', row), schemaVersion: row.schema_version };
    });
  }

  /**
   * A decision record (SW-06). The result is added later with setDecisionResult.
   * @param {{ kind: string, objective: string, facts?: Array<{text:string,source:string}>, assumptions?: string[],
   *   unknowns?: string[], options?: Array<string|object>, choice?: string, confidence: 'low'|'medium'|'high',
   *   confidenceReason: string, rulesChecked?: string[], taskId?: string, profileId?: string, ts?: number }} input
   */
  function insertDecision(input) {
    return guarded('insertDecision', (db, at) => {
      const v = validator(input, ['kind', 'objective', 'facts', 'assumptions', 'unknowns', 'options', 'choice', 'confidence', 'confidenceReason', 'rulesChecked', 'taskId', 'profileId', 'ts']);
      const taskId = v.text('taskId', { max: LIMITS.id, fallback: null });
      const row = {
        uid: clean(newId()),
        ts: v.time('ts', at),
        profile_id: v.profile(),
        task_id: taskId || null,
        kind: v.oneOf('kind', DECISION_KINDS, { required: true }),
        objective: v.text('objective', { required: true }),
        facts: v.json('facts', { kind: 'list', fallback: '[]', each: factItem }),
        assumptions: v.json('assumptions', { kind: 'list', fallback: '[]', each: textItem }),
        unknowns: v.json('unknowns', { kind: 'list', fallback: '[]', each: textItem }),
        options: v.json('options', { kind: 'list', fallback: '[]', each: textOrObject }),
        choice: v.text('choice'),
        confidence: v.oneOf('confidence', CONFIDENCE, { required: true }),
        confidence_reason: v.text('confidenceReason', { required: true }),
        rules_checked: v.json('rulesChecked', { kind: 'list', fallback: '[]', each: textItem }),
        created_at: at,
        updated_at: at,
      };
      if (v.errors.length) return invalid(at, v.errors);
      return { at, ok: true, table: 'self_decisions', id: insertRow(db, 'self_decisions', row), uid: row.uid };
    });
  }

  /**
   * Adds what verify_done found to a decision. A result is written once: a second call answers 'already_set'.
   * @param {number} id
   * @param {{ result: 'seen'|'receipt'|'asked'|'failed'|'not_run'|'stopped', detail?: string }} input
   */
  function setDecisionResult(id, input) {
    return guarded('setDecisionResult', (db, at) => {
      const v = validator(input, ['result', 'detail']);
      const result = v.oneOf('result', DECISION_RESULTS, { required: true });
      const detail = v.text('detail', { fallback: null });
      if (!Number.isSafeInteger(id) || id < 1) v.errors.push('id: must be a row id');
      if (v.errors.length) return invalid(at, v.errors);
      const found = db.prepare('select result from self_decisions where id = ?').get(id);
      if (!found) return fail(at, 'not_found');
      if (found.result != null) return fail(at, 'already_set', { result: found.result });
      db.prepare('update self_decisions set result = ?, result_detail = ?, result_at = ?, updated_at = ? where id = ?').run(result, detail || null, at, at, id);
      return { at, ok: true, table: 'self_decisions', id, result };
    });
  }

  /**
   * A reflection (SW-07). One per task id: a second one answers 'duplicate' and writes nothing.
   * @param {{ taskId: string, achieved: 'all'|'some'|'none'|'unknown', objective?: string, actions?: Array<string|object>,
   *   outcome?: string, mistakes?: Array<string|object>, remember?: Array<string|object>, summary?: string,
   *   summarySource?: 'rules'|'model', decisionId?: number, profileId?: string, ts?: number }} input
   */
  function insertReflection(input) {
    return guarded('insertReflection', (db, at) => {
      const v = validator(input, ['taskId', 'achieved', 'objective', 'actions', 'outcome', 'mistakes', 'remember', 'summary', 'summarySource', 'decisionId', 'profileId', 'ts']);
      const summary = v.text('summary', { fallback: null });
      const summarySource = v.oneOf('summarySource', SUMMARY_SOURCES);
      if (summary && !summarySource) v.errors.push('summarySource: required with a summary (rules or model)');
      if (!summary && summarySource) v.errors.push('summarySource: given without a summary');
      const row = {
        ts: v.time('ts', at),
        profile_id: v.profile(),
        task_id: v.text('taskId', { max: LIMITS.id, required: true }),
        decision_id: v.int('decisionId', { min: 1 }),
        objective: v.text('objective'),
        actions: v.json('actions', { kind: 'list', fallback: '[]', each: textOrObject }),
        outcome: v.text('outcome'),
        achieved: v.oneOf('achieved', ACHIEVED, { required: true }),
        mistakes: v.json('mistakes', { kind: 'list', fallback: '[]', each: textOrObject }),
        remember: v.json('remember', { kind: 'list', fallback: '[]', each: textOrObject }),
        summary: summary || null,
        summary_source: summary ? summarySource : null,
        created_at: at,
      };
      if (v.errors.length) return invalid(at, v.errors);
      const existing = db.prepare('select id from self_reflections where task_id = ?').get(row.task_id);
      if (existing) return fail(at, 'duplicate', { id: Number(existing.id) });
      return { at, ok: true, table: 'self_reflections', id: insertRow(db, 'self_reflections', row) };
    });
  }

  /**
   * One measure for one day (SW-08). Writing the same day, profile and measure again replaces it.
   * A measure that was not read is { value: null, reason: 'not_measured' | 'off' | 'error' | ... }.
   * @param {{ day: string, measure: string, value: number|null, reason?: string, sample?: number,
   *   detail?: object, profileId?: string, ts?: number }} input   day: 'YYYY-MM-DD'
   */
  function upsertMetric(input) {
    return guarded('upsertMetric', (db, at) => {
      const v = validator(input, ['day', 'measure', 'value', 'reason', 'sample', 'detail', 'profileId', 'ts']);
      const day = v.raw('day');
      if (!isRealDay(day)) v.errors.push('day: must be a real day as YYYY-MM-DD');
      if (v.raw('value') === undefined) v.errors.push('value: required (a number, or null with a reason)');
      const value = v.number('value');
      const reason = v.slug('reason');
      if (value === null && !reason) v.errors.push('reason: required when value is null (for example not_measured, off, error)');
      if (value !== null && reason) v.errors.push('reason: only for a value that is null');
      const row = {
        day,
        ts: v.time('ts', at),
        profile_id: v.profile(),
        measure: v.slug('measure', { required: true }),
        value,
        reason: value === null ? reason : null,
        sample: v.int('sample'),
        detail: v.json('detail', { kind: 'object' }),
        created_at: at,
        updated_at: at,
      };
      if (v.errors.length) return invalid(at, v.errors);
      const existing = db.prepare('select id from self_metrics where day = ? and profile_id = ? and measure = ?').get(row.day, row.profile_id, row.measure);
      if (existing) {
        db.prepare('update self_metrics set ts = ?, value = ?, reason = ?, sample = ?, detail = ?, updated_at = ? where id = ?')
          .run(row.ts, row.value, row.reason, row.sample, row.detail, at, existing.id);
        return { at, ok: true, table: 'self_metrics', id: Number(existing.id), replaced: true };
      }
      return { at, ok: true, table: 'self_metrics', id: insertRow(db, 'self_metrics', row), replaced: false };
    });
  }

  /**
   * A new proposal, always in state 'proposed' (SW-10).
   * @param {{ kind: string, title: string, seen?: string, evidence?: object, suggestion?: string,
   *   change?: object, measure?: string, beforeValue?: number|null, profileId?: string, ts?: number }} input
   */
  function insertProposal(input) {
    return guarded('insertProposal', (db, at) => {
      const v = validator(input, ['kind', 'title', 'seen', 'evidence', 'suggestion', 'change', 'measure', 'beforeValue', 'profileId', 'ts']);
      const row = {
        uid: clean(newId()),
        ts: v.time('ts', at),
        profile_id: v.profile(),
        kind: v.slug('kind', { required: true }),
        title: v.text('title', { max: LIMITS.short, required: true }),
        seen: v.text('seen'),
        evidence: v.json('evidence', { kind: 'object', fallback: '{}' }),
        suggestion: v.text('suggestion'),
        change: v.json('change', { kind: 'object' }),
        state: 'proposed',
        measure: v.slug('measure'),
        before_value: v.number('beforeValue'),
        history: JSON.stringify([{ at, state: 'proposed', by: 'system' }]),
        created_at: at,
        updated_at: at,
      };
      if (v.errors.length) return invalid(at, v.errors);
      return { at, ok: true, table: 'self_proposals', id: insertRow(db, 'self_proposals', row), uid: row.uid, state: 'proposed' };
    });
  }

  /**
   * Moves a proposal to another state and/or records what was measured. Allowed moves: PROPOSAL_MOVES.
   * 'approved', 'rejected' and 'undone' need by: 'user'. Every move is appended to the history.
   * @param {number} id
   * @param {{ state?: string, by?: 'user'|'system', oldValue?: any, beforeValue?: number|null,
   *   afterValue?: number|null, helped?: 'yes'|'no'|'unclear' }} input
   */
  function updateProposal(id, input) {
    return guarded('updateProposal', (db, at) => {
      const v = validator(input, ['state', 'by', 'oldValue', 'beforeValue', 'afterValue', 'helped']);
      const state = v.oneOf('state', PROPOSAL_STATES);
      const by = v.oneOf('by', ACTORS, { fallback: 'system' });
      const helped = v.oneOf('helped', HELPED);
      const sets = {};
      // oldValue may be any JSON value (a setting can be false, 0 or text), so it is wrapped.
      if (v.raw('oldValue') !== undefined) sets.old_value = v.raw('oldValue') === null ? 'null' : v.json('oldValue', { kind: 'any' });
      if (v.raw('beforeValue') !== undefined) sets.before_value = v.number('beforeValue');
      if (v.raw('afterValue') !== undefined) sets.after_value = v.number('afterValue');
      if (helped) sets.helped = helped;
      if (!Number.isSafeInteger(id) || id < 1) v.errors.push('id: must be a row id');
      if (state && USER_ONLY_STATES.includes(state) && by !== 'user') v.errors.push(`by: only the user moves a proposal to ${state}`);
      if (!state && !Object.keys(sets).length) v.errors.push('input: nothing to change');
      if (v.errors.length) return invalid(at, v.errors);
      const found = db.prepare('select state, history from self_proposals where id = ?').get(id);
      if (!found) return fail(at, 'not_found');
      if (state) {
        if (!PROPOSAL_MOVES[found.state] || !PROPOSAL_MOVES[found.state].includes(state)) return fail(at, 'bad_transition', { from: found.state, to: state });
        let history = [];
        try { const parsed = JSON.parse(found.history); if (Array.isArray(parsed)) history = parsed; } catch { /* a damaged history starts again */ }
        history.push({ at, state, by });
        sets.state = state;
        sets.history = JSON.stringify(history);
      }
      sets.updated_at = at;
      const columns = Object.keys(sets);
      db.prepare(`update self_proposals set ${columns.map((c) => `${c} = ?`).join(', ')} where id = ?`).run(...columns.map((c) => sets[c]), id);
      return { at, ok: true, table: 'self_proposals', id, state: state || found.state };
    });
  }

  /**
   * The loop looked again for the finding behind a proposal (proposals.js `review`). Only that is
   * noted: the state, the title and `updated_at` stay as they are, because only a person moves a
   * proposal. The note is one entry in the history, `{ at, check, by: 'system', seen? }`; an earlier
   * note is replaced, so the history does not grow with every look.
   * @param {number} id
   * @param {{ found: boolean, seen?: string }} input  `seen`: what the finding says now, when it differs
   */
  function noteProposalCheck(id, input) {
    return guarded('noteProposalCheck', (db, at) => {
      const v = validator(input, ['found', 'seen']);
      if (typeof v.raw('found') !== 'boolean') v.errors.push('found: must be true or false');
      const seen = v.text('seen');
      if (!Number.isSafeInteger(id) || id < 1) v.errors.push('id: must be a row id');
      if (v.errors.length) return invalid(at, v.errors);
      const found = db.prepare('select history from self_proposals where id = ?').get(id);
      if (!found) return fail(at, 'not_found');
      let history = [];
      try { const parsed = JSON.parse(found.history); if (Array.isArray(parsed)) history = parsed; } catch { /* a damaged history starts again */ }
      history = history.filter((h) => !(h && typeof h === 'object' && typeof h.check === 'string'));
      history.push({ at, check: v.raw('found') ? 'found' : 'not_found', by: 'system', ...(seen ? { seen } : null) });
      db.prepare('update self_proposals set history = ? where id = ?').run(JSON.stringify(history), id);
      return { at, ok: true, table: 'self_proposals', id, found: v.raw('found') };
    });
  }

  /**
   * The user deletes one proposal. Works while the feature is off; the audit row is written only while it is on.
   * @param {number} id
   * @param {{ system?: boolean }} [opts]
   */
  function deleteProposal(id, opts = {}) {
    return guarded('deleteProposal', (db, at, on, present) => {
      if (!isManager(opts)) return fail(at, 'not_allowed');
      if (!Number.isSafeInteger(id) || id < 1) return invalid(at, ['id: must be a row id']);
      if (!present) return fail(at, 'not_found'); // never switched on: there is no table and no row
      const run = db.transaction(() => {
        const deleted = Number(db.prepare('delete from self_proposals where id = ?').run(id).changes);
        if (deleted && on) writeEvent(db, at, { kind: 'proposal_deleted', actor: 'user', detail: { table: 'self_proposals', id } });
        return deleted;
      });
      const deleted = run();
      if (!deleted) return fail(at, 'not_found');
      return { at, ok: true, table: 'self_proposals', id, deleted, recorded: on };
    }, { evenWhenOff: true });
  }

  /**
   * One audit row: something this system itself did.
   * @param {{ kind: string, actor?: 'system'|'user', detail?: object, profileId?: string, ts?: number }} input
   */
  function recordEvent(input) {
    return guarded('recordEvent', (db, at) => {
      const v = validator(input, ['kind', 'actor', 'detail', 'profileId', 'ts']);
      const row = {
        ts: v.time('ts', at),
        profile_id: v.profile(),
        kind: v.slug('kind', { required: true }),
        actor: v.oneOf('actor', ACTORS, { fallback: 'system' }),
        detail: v.json('detail', { kind: 'object', fallback: '{}' }),
        created_at: at,
      };
      if (v.errors.length) return invalid(at, v.errors);
      return { at, ok: true, table: 'self_events', id: insertRow(db, 'self_events', row) };
    });
  }

  // ── Readers ────────────────────────────────────────────────────────────────

  /** Extra equality filters each table accepts: option name -> column. */
  const FILTERS = Object.freeze({
    self_snapshots: {},
    self_decisions: { taskId: 'task_id', kind: 'kind', confidence: 'confidence', result: 'result' },
    self_reflections: { taskId: 'task_id', achieved: 'achieved' },
    self_metrics: { measure: 'measure', day: 'day' },
    self_proposals: { state: 'state', kind: 'kind' },
    self_events: { kind: 'kind', actor: 'actor' },
  });

  function whereFor(table, opts, scope, errors) {
    const where = [];
    const args = [];
    if (scope.own) { where.push('profile_id = ?'); args.push(scope.own); }
    if (opts.profileId !== undefined) {
      if (opts.profileId !== null && typeof opts.profileId !== 'string') errors.push('profileId: must be text or null');
      else { where.push('profile_id = ?'); args.push(opts.profileId === null ? '' : opts.profileId); }
    }
    for (const [name, column] of Object.entries(FILTERS[table])) {
      if (opts[name] === undefined) continue;
      if (typeof opts[name] !== 'string') { errors.push(`${name}: must be text`); continue; }
      where.push(`${column} = ?`); args.push(opts[name]);
    }
    for (const [name, op] of [['since', '>='], ['until', '<']]) {
      if (opts[name] === undefined) continue;
      if (!Number.isSafeInteger(opts[name])) { errors.push(`${name}: must be a time in milliseconds`); continue; }
      where.push(`ts ${op} ?`); args.push(opts[name]);
    }
    if (table === 'self_metrics') {
      for (const [name, op] of [['dayFrom', '>='], ['dayTo', '<=']]) {
        if (opts[name] === undefined) continue;
        if (!isRealDay(opts[name])) { errors.push(`${name}: must be a real day as YYYY-MM-DD`); continue; }
        where.push(`day ${op} ?`); args.push(opts[name]);
      }
    }
    return { sql: where.length ? ` where ${where.join(' and ')}` : '', args };
  }

  /**
   * Rows of one table, newest first.
   * @param {string} table  one of TABLES
   * @param {{ limit?: number, offset?: number, order?: 'desc'|'asc', since?: number, until?: number,
   *   profileId?: string|null, system?: boolean, [filter: string]: any }} [opts]
   *   since <= ts < until. profileId null = rows of no person. Per-table filters: FILTERS above,
   *   and dayFrom / dayTo for self_metrics. system: true skips the People check (the loop's own reads).
   * @returns {{ at, ok: true, table, rows: object[], total: number, limit: number, offset: number } | { at, ok: false, reason }}
   */
  function list(table, opts = {}) {
    return guarded('list', (db, at) => {
      if (!TABLES.includes(table)) return invalid(at, [`table: must be one of ${TABLES.join(', ')}`]);
      if (!isPlainObject(opts)) return invalid(at, ['opts: must be an object']);
      const scope = reach(table, opts);
      if (!scope) return fail(at, 'not_allowed');
      const errors = [];
      const limit = opts.limit === undefined ? LIMITS.pageDefault : opts.limit;
      const offset = opts.offset === undefined ? 0 : opts.offset;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > LIMITS.pageMax) errors.push(`limit: must be 1 to ${LIMITS.pageMax}`);
      if (!Number.isSafeInteger(offset) || offset < 0) errors.push('offset: must be 0 or more');
      if (opts.order !== undefined && opts.order !== 'asc' && opts.order !== 'desc') errors.push('order: must be asc or desc');
      const where = whereFor(table, opts, scope, errors);
      if (errors.length) return invalid(at, errors);
      const direction = opts.order === 'asc' ? 'asc' : 'desc';
      const total = Number(db.prepare(`select count(*) as n from ${table}${where.sql}`).get(...where.args).n);
      const rows = db.prepare(`select * from ${table}${where.sql} order by ts ${direction}, id ${direction} limit ? offset ?`)
        .all(...where.args, limit, offset).map((r) => toRow(table, r));
      return { at, ok: true, table, rows, total, limit, offset };
    });
  }

  /**
   * One row by id.
   * @returns {{ at, ok: true, table, row: object } | { at, ok: false, reason: 'not_found' | ... }}
   */
  function get(table, id, opts = {}) {
    return guarded('get', (db, at) => {
      if (!TABLES.includes(table)) return invalid(at, [`table: must be one of ${TABLES.join(', ')}`]);
      if (!Number.isSafeInteger(id) || id < 1) return invalid(at, ['id: must be a row id']);
      const scope = reach(table, opts);
      if (!scope) return fail(at, 'not_allowed');
      const found = db.prepare(`select * from ${table} where id = ?`).get(id);
      // Someone else's row and no row look the same from outside.
      if (!found || (scope.own && found.profile_id !== scope.own)) return fail(at, 'not_found');
      return { at, ok: true, table, row: toRow(table, found) };
    });
  }

  /**
   * How many rows each table holds, and the oldest and newest time in it. A table that could not
   * be read is { ok: false, reason: 'error' } with rows null: never 0.
   * @returns {{ at, ok: boolean, reason?: string, enabled: boolean, snapshotSchemaVersion: number,
   *   tables: Object<string, { ok: boolean, reason?: string, rows: number|null, oldestAt: number|null, newestAt: number|null, keptForMs: number|null }> }}
   */
  function status(opts = {}) {
    const at = now();
    const on = enabled();
    const base = { enabled: on, snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION };
    const blank = (reason) => Object.fromEntries(TABLES.map((t) => [t, { ok: false, reason, rows: null, oldestAt: null, newestAt: null, keptForMs: RETENTION_MS[t] }]));
    if (!on) return { at, ok: false, reason: 'off', ...base, tables: blank('off') };
    if (!isManager(opts)) return { at, ok: false, reason: 'not_allowed', ...base, tables: blank('not_allowed') };
    const db = database();
    if (!db) return { at, ok: false, reason: 'no_database', ...base, tables: blank('no_database') };
    try { ready(db, true); } catch (err) { warn('status', err); return { at, ok: false, reason: 'error', ...base, tables: blank('error') }; }
    const tables = {};
    let allOk = true;
    for (const table of TABLES) {
      try {
        const r = db.prepare(`select count(*) as n, min(ts) as oldest, max(ts) as newest from ${table}`).get();
        tables[table] = { ok: true, rows: Number(r.n), oldestAt: r.oldest == null ? null : Number(r.oldest), newestAt: r.newest == null ? null : Number(r.newest), keptForMs: RETENTION_MS[table] };
      } catch (err) {
        warn(`status ${table}`, err);
        allOk = false;
        tables[table] = { ok: false, reason: 'error', rows: null, oldestAt: null, newestAt: null, keptForMs: RETENTION_MS[table] };
      }
    }
    return allOk ? { at, ok: true, ...base, tables } : { at, ok: false, reason: 'error', ...base, tables };
  }

  // ── Retention and clearing ─────────────────────────────────────────────────

  /**
   * Deletes rows older than RETENTION_MS. Run on demand (the wiring calls it; nothing here has a
   * timer). Proposals are never pruned. self_metrics goes by its `day` (compared as a UTC date),
   * the others by `ts`. One 'prune' audit row is written when anything was deleted.
   * @returns {{ at, ok: true, deleted: Object<string, number>, total: number } | { at, ok: false, reason }}
   */
  function prune() {
    return guarded('prune', (db, at) => {
      const run = db.transaction(() => {
        const deleted = {};
        let total = 0;
        for (const table of TABLES) {
          const keep = RETENTION_MS[table];
          if (keep == null) { deleted[table] = 0; continue; }
          const cutoff = at - keep;
          const n = table === 'self_metrics'
            ? db.prepare('delete from self_metrics where day < ?').run(new Date(cutoff).toISOString().slice(0, 10)).changes
            : db.prepare(`delete from ${table} where ts < ?`).run(cutoff).changes;
          deleted[table] = Number(n);
          total += Number(n);
        }
        if (total) writeEvent(db, at, { kind: 'prune', actor: 'system', detail: { deleted, total } });
        return { deleted, total };
      });
      return { at, ok: true, ...run() };
    });
  }

  /**
   * The user's "Clear": deletes every row of one table, or of all six with 'all'. Works while the
   * feature is off. While it is on, one 'clear' row is written to self_events after the delete
   * (so clearing self_events leaves exactly that row); while off, nothing is written and
   * `recorded` is false.
   * @param {string} table  one of TABLES, or 'all'
   * @param {{ actor?: 'user'|'system', system?: boolean }} [opts]
   * @returns {{ at, ok: true, table, deleted: Object<string, number>, total: number, recorded: boolean } | { at, ok: false, reason }}
   */
  function clear(table, opts = {}) {
    return guarded('clear', (db, at, on, present) => {
      if (table !== 'all' && !TABLES.includes(table)) return invalid(at, [`table: must be one of ${TABLES.join(', ')}, or all`]);
      if (!isPlainObject(opts)) return invalid(at, ['opts: must be an object']);
      const actor = opts.actor === undefined ? 'user' : opts.actor;
      if (!ACTORS.includes(actor)) return invalid(at, [`actor: must be one of ${ACTORS.join(', ')}`]);
      if (!isManager(opts)) return fail(at, 'not_allowed');
      const targets = table === 'all' ? TABLES : [table];
      // Off, on a database that never got the tables: there is nothing to delete and nothing is created.
      if (!present) return { at, ok: true, table, deleted: Object.fromEntries(targets.map((t) => [t, 0])), total: 0, recorded: false, tables: 'absent' };
      const run = db.transaction(() => {
        const deleted = {};
        let total = 0;
        for (const t of targets) {
          deleted[t] = Number(db.prepare(`delete from ${t}`).run().changes);
          total += deleted[t];
        }
        if (on) writeEvent(db, at, { kind: 'clear', actor, detail: { table, deleted, total } });
        return { deleted, total };
      });
      return { at, ok: true, table, ...run(), recorded: on };
    }, { evenWhenOff: true });
  }

  return {
    insertSnapshot,
    insertDecision,
    setDecisionResult,
    insertReflection,
    upsertMetric,
    insertProposal,
    updateProposal,
    noteProposalCheck,
    deleteProposal,
    recordEvent,
    list,
    get,
    status,
    prune,
    clear,
  };
}

module.exports = {
  createSelfStore,
  TABLES,
  RETENTION_MS,
  SNAPSHOT_MIN_GAP_MS,
  SNAPSHOT_SCHEMA_VERSION,
  LIMITS,
  DECISION_KINDS,
  CONFIDENCE,
  DECISION_RESULTS,
  ACHIEVED,
  SUMMARY_SOURCES,
  PROPOSAL_STATES,
  PROPOSAL_MOVES,
  HELPED,
};

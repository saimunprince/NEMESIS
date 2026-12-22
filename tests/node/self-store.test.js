'use strict';

// Self-awareness storage (SW-01): electron/services/self/store.js on the real schema
// (node:sqlite through _memory-sqlite-shim.js), with a fake clock, switch and viewer.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { migrate } = require('../../electron/services/memory/schema');
const { presentTables } = require('../../electron/services/self/tables');
const {
  createSelfStore, TABLES, RETENTION_MS, SNAPSHOT_MIN_GAP_MS, SNAPSHOT_SCHEMA_VERSION, LIMITS, PROPOSAL_MOVES,
} = require('../../electron/services/self/store');

const DAY = 86400 * 1000;
const T0 = Date.UTC(2026, 11, 20, 12, 0, 0);
const STORE_FILE = path.join(__dirname, '..', '..', 'electron', 'services', 'self', 'store.js');

function setup(t, extra = {}) {
  const db = new ShimDatabase(':memory:');
  migrate(db);
  t.after(() => db.close());
  const state = { now: T0, on: true, viewer: undefined, dbCalls: 0, warnings: [] };
  let n = 0;
  const deps = {
    getDb: () => { state.dbCalls += 1; return db; },
    isEnabled: () => state.on,
    now: () => state.now,
    newId: () => { n += 1; return `uid-${n}`; },
    log: { warn: (line) => state.warnings.push(line) },
    ...extra,
  };
  if (!('getViewer' in extra) && extra.people) deps.getViewer = () => state.viewer;
  delete deps.people;
  return { db, state, store: createSelfStore(deps) };
}

const count = (db, table) => Number(db.prepare(`select count(*) as n from ${table}`).get().n);
const counts = (db) => Object.fromEntries(TABLES.map((t) => [t, count(db, t)]));
const EMPTY = Object.fromEntries(TABLES.map((t) => [t, 0]));

const decision = (extra = {}) => ({
  kind: 'workflow_start',
  objective: 'Send the weekly report',
  facts: [{ text: 'The report file exists', source: 'tool:file_info' }],
  assumptions: ['The mail account is connected'],
  unknowns: ['Whether the client is in office'],
  options: ['send now', { label: 'send tomorrow', why: 'client is away' }],
  choice: 'send now',
  confidence: 'medium',
  confidenceReason: 'The file was seen, the account was not checked',
  rulesChecked: ['upload_approval'],
  taskId: 'task-1',
  ...extra,
});
const reflection = (extra = {}) => ({ taskId: 'task-1', achieved: 'some', objective: 'Send the weekly report', actions: ['read file', { tool: 'send_mail', ok: false }], outcome: 'mail failed', mistakes: [{ step: 2, error: 'not_connected' }], remember: ['reconnect mail first'], ...extra });
const metric = (extra = {}) => ({ day: '2026-12-20', measure: 'tasks_done', value: 3, sample: 5, ...extra });
const proposal = (extra = {}) => ({ kind: 'reconnect_service', title: 'Reconnect the mail account', seen: 'The mail tool failed 6 of 14 times this week', evidence: { failed: 6, calls: 14, days: 7 }, suggestion: 'Open Settings, Mail', change: { setting: 'mail.account', action: 'open' }, measure: 'tool_success.mail', beforeValue: 0.57, ...extra });

/** One write of each kind; the argument overrides fields of every record. */
function writeAll(store, extra = {}) {
  return [
    store.insertSnapshot({ data: { identity: { name: 'Jarvis' } }, cause: 'scheduled', ...extra }),
    store.insertDecision(decision(extra)),
    store.insertReflection(reflection(extra)),
    store.upsertMetric(metric(extra)),
    store.insertProposal(proposal(extra)),
    store.recordEvent({ kind: 'loop_started', detail: { parts: 3 }, ...extra }),
  ];
}

// ── The module itself ───────────────────────────────────────────────────────

test('the module requires nothing at top but crypto, reads no OS name, and runs nothing', () => {
  const src = fs.readFileSync(STORE_FILE, 'utf8');
  const top = src.split('\n').filter((l) => /^(const|let|var|import)\b.*\brequire\(/.test(l)).map((l) => l.trim());
  // Node's own crypto, and this folder's table list (tables.js requires nothing).
  assert.deepEqual(top, ["const crypto = require('crypto');", "const { TABLES, ensureTables, tablesPresent } = require('./tables');"]);
  const all = [...src.matchAll(/require\(([^)]*)\)/g)].map((m) => m[1]);
  assert.deepEqual(all.sort(), ["'./redact'", "'./tables'", "'crypto'"]);
  const tables = fs.readFileSync(path.join(path.dirname(STORE_FILE), 'tables.js'), 'utf8');
  assert.doesNotMatch(tables, /require\(/);
  assert.doesNotMatch(src, /process\.platform|os\.platform|child_process|\bexec(File|Sync)?\(|\bspawn\(|\bfetch\(|https?:\/\//);
  assert.doesNotMatch(src, /setInterval|setTimeout/);
});

test('retention matches the plan (first values)', () => {
  assert.deepEqual(RETENTION_MS, {
    self_snapshots: 30 * DAY, self_decisions: 180 * DAY, self_reflections: 180 * DAY, self_metrics: 365 * DAY, self_proposals: null, self_events: 90 * DAY,
  });
  assert.equal(SNAPSHOT_MIN_GAP_MS, 15 * 60 * 1000);
});

// ── Off means off ───────────────────────────────────────────────────────────

test('off: no writer writes, no reader reads, and the database is not even asked for', (t) => {
  const { db, state, store } = setup(t);
  state.on = false;
  for (const r of writeAll(store)) assert.deepEqual(r, { at: T0, ok: false, reason: 'off' });
  assert.deepEqual(store.setDecisionResult(1, { result: 'seen' }), { at: T0, ok: false, reason: 'off' });
  assert.deepEqual(store.updateProposal(1, { state: 'approved', by: 'user' }), { at: T0, ok: false, reason: 'off' });
  assert.deepEqual(store.prune(), { at: T0, ok: false, reason: 'off' });
  for (const table of TABLES) assert.deepEqual(store.list(table), { at: T0, ok: false, reason: 'off' });
  assert.deepEqual(store.get('self_events', 1), { at: T0, ok: false, reason: 'off' });
  const status = store.status();
  assert.equal(status.ok, false);
  assert.equal(status.reason, 'off');
  assert.equal(status.enabled, false);
  for (const table of TABLES) assert.deepEqual({ ok: status.tables[table].ok, reason: status.tables[table].reason, rows: status.tables[table].rows }, { ok: false, reason: 'off', rows: null });
  assert.equal(state.dbCalls, 0);
  // Off: not one self table was created in the memory database.
  assert.deepEqual(presentTables(db), []);
});

test('the switch counts as off when it is missing, throws, or answers anything but true', (t) => {
  const db = new ShimDatabase(':memory:');
  migrate(db);
  t.after(() => db.close());
  const switches = [undefined, () => { throw new Error('config not ready'); }, () => 'yes', () => 1, () => null];
  for (const isEnabled of switches) {
    const store = createSelfStore({ getDb: () => db, isEnabled, now: () => T0 });
    assert.equal(store.recordEvent({ kind: 'x' }).reason, 'off');
    assert.equal(store.list('self_events').reason, 'off');
  }
  assert.deepEqual(presentTables(db), []);
});

test('no database: every call says so and none throws', (t) => {
  for (const getDb of [() => null, undefined, () => { throw new Error('closed'); }, () => ({ open: false })]) {
    const store = createSelfStore({ getDb, isEnabled: () => true, now: () => T0 });
    for (const r of writeAll(store)) assert.deepEqual(r, { at: T0, ok: false, reason: 'no_database' });
    assert.equal(store.list('self_events').reason, 'no_database');
    assert.equal(store.prune().reason, 'no_database');
    assert.equal(store.clear('all').reason, 'no_database');
    const status = store.status();
    assert.equal(status.reason, 'no_database');
    assert.equal(status.tables.self_events.rows, null);
  }
  t.diagnostic('checked 4 ways the database can be absent');
});

test('a database without the tables gets them on the first call while on', (t) => {
  const bare = new ShimDatabase(':memory:');
  t.after(() => bare.close());
  const store = createSelfStore({ getDb: () => bare, isEnabled: () => true, now: () => T0 });
  assert.deepEqual(presentTables(bare), []);
  assert.equal(store.recordEvent({ kind: 'x' }).ok, true);
  assert.deepEqual(presentTables(bare), [...TABLES]);
  assert.equal(store.list('self_events').total, 1);
});

test('a database whose tables cannot be made or read answers reason "error", never a zero, and the message is redacted', (t) => {
  const real = new ShimDatabase(':memory:');
  t.after(() => real.close());
  // The tables are never made (exec does nothing), so every statement fails on the missing table.
  const bare = { open: true, exec() {}, prepare: (sql) => real.prepare(sql), transaction: (fn) => real.transaction(fn) };
  const warnings = [];
  const store = createSelfStore({ getDb: () => bare, isEnabled: () => true, now: () => T0, log: { warn: (l) => warnings.push(l) } });
  const written = store.recordEvent({ kind: 'x' });
  assert.equal(written.ok, false);
  assert.equal(written.reason, 'error');
  assert.match(written.error, /self_events/);
  const listed = store.list('self_events');
  assert.equal(listed.reason, 'error');
  assert.equal(listed.rows, undefined);
  const status = store.status();
  assert.equal(status.ok, false);
  assert.equal(status.reason, 'error');
  for (const table of TABLES) assert.deepEqual({ ok: status.tables[table].ok, rows: status.tables[table].rows }, { ok: false, rows: null });
  assert.ok(warnings.length > 0);
});

// ── Writing and reading back ────────────────────────────────────────────────

test('one row of each kind goes in and comes back as plain data with its time and profile', (t) => {
  const { db, store } = setup(t);
  const results = writeAll(store, { profileId: 'p-anna' });
  for (const r of results) { assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.at, T0); assert.equal(typeof r.id, 'number'); }
  assert.deepEqual(counts(db), Object.fromEntries(TABLES.map((x) => [x, 1])));

  const snap = store.list('self_snapshots');
  assert.deepEqual(snap, {
    at: T0, ok: true, table: 'self_snapshots', total: 1, limit: LIMITS.pageDefault, offset: 0,
    rows: [{ id: 1, ts: T0, profileId: 'p-anna', schemaVersion: SNAPSHOT_SCHEMA_VERSION, cause: 'scheduled', data: { identity: { name: 'Jarvis' } }, createdAt: T0 }],
  });
  assert.doesNotThrow(() => JSON.stringify(snap));

  const dec = store.list('self_decisions').rows[0];
  assert.deepEqual(dec, {
    id: 1, uid: 'uid-1', ts: T0, profileId: 'p-anna', taskId: 'task-1', kind: 'workflow_start', objective: 'Send the weekly report',
    facts: [{ text: 'The report file exists', source: 'tool:file_info' }], assumptions: ['The mail account is connected'],
    unknowns: ['Whether the client is in office'], options: ['send now', { label: 'send tomorrow', why: 'client is away' }], choice: 'send now',
    confidence: 'medium', confidenceReason: 'The file was seen, the account was not checked', rulesChecked: ['upload_approval'],
    result: null, resultDetail: null, resultAt: null, createdAt: T0, updatedAt: T0,
  });

  const ref = store.get('self_reflections', 1);
  assert.equal(ref.ok, true);
  assert.deepEqual(ref.row.mistakes, [{ step: 2, error: 'not_connected' }]);
  assert.equal(ref.row.summary, null);
  assert.equal(ref.row.summarySource, null);

  const met = store.list('self_metrics').rows[0];
  assert.deepEqual({ day: met.day, measure: met.measure, value: met.value, reason: met.reason, sample: met.sample, detail: met.detail }, { day: '2026-12-20', measure: 'tasks_done', value: 3, reason: null, sample: 5, detail: null });

  const prop = store.list('self_proposals').rows[0];
  assert.equal(prop.state, 'proposed');
  assert.deepEqual(prop.history, [{ at: T0, state: 'proposed', by: 'system' }]);
  assert.deepEqual(prop.evidence, { failed: 6, calls: 14, days: 7 });
  assert.equal(prop.afterValue, null);
  assert.equal(prop.helped, null);

  assert.deepEqual(store.list('self_events').rows[0], { id: 1, ts: T0, profileId: 'p-anna', kind: 'loop_started', actor: 'system', detail: { parts: 3 }, createdAt: T0 });
  assert.equal(store.get('self_events', 99).reason, 'not_found');
});

test('a row with no person has profileId null, and can be listed apart from a person\'s rows', (t) => {
  const { store } = setup(t);
  store.recordEvent({ kind: 'device_row' });
  store.recordEvent({ kind: 'person_row', profileId: 'p-anna' });
  assert.equal(store.list('self_events', { kind: 'device_row' }).rows[0].profileId, null);
  assert.deepEqual(store.list('self_events', { profileId: null }).rows.map((r) => r.kind), ['device_row']);
  assert.deepEqual(store.list('self_events', { profileId: 'p-anna' }).rows.map((r) => r.kind), ['person_row']);
  assert.equal(store.list('self_events').total, 2);
});

test('list: newest first, paging, time window, filters, and refused options', (t) => {
  const { state, store } = setup(t);
  for (let i = 0; i < 5; i += 1) { state.now = T0 + i * 1000; store.recordEvent({ kind: i % 2 ? 'odd' : 'even', detail: { i } }); }
  const all = store.list('self_events');
  assert.deepEqual(all.rows.map((r) => r.detail.i), [4, 3, 2, 1, 0]);
  assert.deepEqual(store.list('self_events', { order: 'asc', limit: 2, offset: 1 }).rows.map((r) => r.detail.i), [1, 2]);
  assert.equal(store.list('self_events', { limit: 2 }).total, 5);
  assert.deepEqual(store.list('self_events', { since: T0 + 1000, until: T0 + 3000 }).rows.map((r) => r.detail.i), [2, 1]);
  assert.deepEqual(store.list('self_events', { kind: 'odd' }).rows.map((r) => r.detail.i), [3, 1]);
  for (const bad of [{ limit: 0 }, { limit: LIMITS.pageMax + 1 }, { limit: 1.5 }, { offset: -1 }, { order: 'up' }, { since: 'yesterday' }, { kind: 7 }, { profileId: 7 }]) {
    const r = store.list('self_events', bad);
    assert.equal(r.reason, 'invalid', JSON.stringify(bad));
    assert.ok(r.errors.length > 0);
  }
  assert.equal(store.list('memories').reason, 'invalid');
  assert.equal(store.list('self_events; drop table self_events').reason, 'invalid');
  assert.equal(store.get('memories', 1).reason, 'invalid');
  assert.equal(store.list('self_metrics', { dayFrom: '2026-13-01' }).reason, 'invalid');
});

// ── Validation ──────────────────────────────────────────────────────────────

test('validation: bad input is refused with the reasons, and nothing is written', (t) => {
  const { db, store } = setup(t);
  const long = 'x'.repeat(LIMITS.text + 1);
  const circular = {}; circular.self = circular;
  let deep = { end: true };
  for (let i = 0; i < LIMITS.depth + 2; i += 1) deep = { deep };
  const cases = [
    ['not an object', () => store.insertDecision('send the report'), /input: must be an object/],
    ['unknown field', () => store.insertDecision(decision({ percent: 80 })), /percent: unknown field/],
    ['missing objective', () => store.insertDecision(decision({ objective: '  ' })), /objective: required/],
    ['unknown kind', () => store.insertDecision(decision({ kind: 'whim' })), /kind: must be one of/],
    ['confidence as a percentage', () => store.insertDecision(decision({ confidence: 0.8 })), /confidence: must be one of low, medium, high/],
    ['confidence as percent text', () => store.insertDecision(decision({ confidence: '80%' })), /confidence: must be one of/],
    ['confidence without a reason', () => store.insertDecision(decision({ confidenceReason: '' })), /confidenceReason: required/],
    ['fact without a source', () => store.insertDecision(decision({ facts: [{ text: 'It is raining' }] })), /facts\[0\]: source: required/],
    ['fact as bare text', () => store.insertDecision(decision({ facts: ['It is raining'] })), /facts\[0\]: must be an object/],
    ['list given as text', () => store.insertDecision(decision({ assumptions: 'none' })), /assumptions: must be a list/],
    ['too many list entries', () => store.insertDecision(decision({ unknowns: Array(LIMITS.listItems + 1).fill('x') })), /unknowns: more than/],
    ['text too long', () => store.insertDecision(decision({ objective: long })), /objective: longer than/],
    ['bad time', () => store.insertDecision(decision({ ts: -5 })), /ts: must be a time/],
    ['bad profile', () => store.insertDecision(decision({ profileId: 12 })), /profileId: must be text/],
    ['reflection without a task', () => store.insertReflection(reflection({ taskId: undefined })), /taskId: required/],
    ['reflection achieved as a number', () => store.insertReflection(reflection({ achieved: 1 })), /achieved: must be one of all, some, none, unknown/],
    ['reflection without achieved', () => store.insertReflection(reflection({ achieved: undefined })), /achieved: required/],
    ['summary without its source', () => store.insertReflection(reflection({ summary: 'It went fine.' })), /summarySource: required with a summary/],
    ['summary source without a summary', () => store.insertReflection(reflection({ summarySource: 'model' })), /summarySource: given without a summary/],
    ['metric: not a real day', () => store.upsertMetric(metric({ day: '2026-02-30' })), /day: must be a real day/],
    ['metric: day as a time', () => store.upsertMetric(metric({ day: T0 })), /day: must be a real day/],
    ['metric: NaN', () => store.upsertMetric(metric({ value: NaN })), /value: must be a finite number or null/],
    ['metric: infinity', () => store.upsertMetric(metric({ value: Infinity })), /value: must be a finite number or null/],
    ['metric: number as text', () => store.upsertMetric(metric({ value: '3' })), /value: must be a finite number or null/],
    ['metric: value left out', () => store.upsertMetric({ day: '2026-12-20', measure: 'tasks_done' }), /value: required/],
    ['metric: null with no reason', () => store.upsertMetric(metric({ value: null })), /reason: required when value is null/],
    ['metric: a value and a reason', () => store.upsertMetric(metric({ value: 0, reason: 'not_measured' })), /reason: only for a value that is null/],
    ['metric: bad measure name', () => store.upsertMetric(metric({ measure: 'Tasks Done' })), /measure: must be a short lower-case name/],
    ['metric: negative sample', () => store.upsertMetric(metric({ sample: -1 })), /sample: must be a whole number/],
    ['proposal without a title', () => store.insertProposal(proposal({ title: '' })), /title: required/],
    ['proposal may not set its own state', () => store.insertProposal(proposal({ state: 'approved' })), /state: unknown field/],
    ['proposal evidence as a list', () => store.insertProposal(proposal({ evidence: [1, 2] })), /evidence: must be an object/],
    ['proposal: NaN in evidence', () => store.insertProposal(proposal({ evidence: { rate: NaN } })), /evidence\.rate: holds a number that is not finite/],
    ['snapshot without data', () => store.insertSnapshot({ cause: 'scheduled' }), /data: required/],
    ['snapshot data as text', () => store.insertSnapshot({ data: '{}' }), /data: must be an object/],
    ['snapshot: bad schema version', () => store.insertSnapshot({ data: {}, schemaVersion: 0 }), /schemaVersion: must be a whole number/],
    ['snapshot: a function inside', () => store.insertSnapshot({ data: { read: () => 1 } }), /data\.read: holds a function/],
    ['snapshot: a Date inside', () => store.insertSnapshot({ data: { at: new Date(T0) } }), /data\.at: holds a non-plain object/],
    ['snapshot: circular', () => store.insertSnapshot({ data: circular }), /nested deeper than/],
    ['snapshot: too deep', () => store.insertSnapshot({ data: deep }), /nested deeper than/],
    ['snapshot: too large', () => store.insertSnapshot({ data: { blob: Array(600).fill('y'.repeat(1000)) } }), /data: larger than/],
    ['event: bad kind', () => store.recordEvent({ kind: 'Clear All!' }), /kind: must be a short lower-case name/],
    ['event: bad actor', () => store.recordEvent({ kind: 'x', actor: 'jarvis' }), /actor: must be one of system, user/],
    ['decision result: unknown verdict', () => store.setDecisionResult(1, { result: 'done' }), /result: must be one of seen, receipt, asked, failed, not_run, stopped/],
    ['decision result: bad id', () => store.setDecisionResult('1', { result: 'seen' }), /id: must be a row id/],
    ['proposal update: nothing given', () => store.updateProposal(1, {}), /nothing to change/],
    ['proposal update: unknown state', () => store.updateProposal(1, { state: 'applied', by: 'user' }), /state: must be one of/],
  ];
  for (const [name, run, expected] of cases) {
    const r = run();
    assert.equal(r.ok, false, name);
    assert.equal(r.reason, 'invalid', `${name}: ${JSON.stringify(r)}`);
    assert.equal(r.at, T0, name);
    assert.ok(r.errors.some((e) => expected.test(e)), `${name}: ${JSON.stringify(r.errors)}`);
  }
  assert.deepEqual(counts(db), EMPTY);
});

test('a metric that was not measured is stored as null with its reason, and a measured zero stays a zero', (t) => {
  const { store } = setup(t);
  assert.equal(store.upsertMetric({ day: '2026-12-20', measure: 'promises_broken', value: null, reason: 'not_measured' }).ok, true);
  assert.equal(store.upsertMetric({ day: '2026-12-20', measure: 'tasks_failed', value: 0, sample: 4 }).ok, true);
  const rows = Object.fromEntries(store.list('self_metrics').rows.map((r) => [r.measure, r]));
  assert.deepEqual({ value: rows.promises_broken.value, reason: rows.promises_broken.reason, sample: rows.promises_broken.sample }, { value: null, reason: 'not_measured', sample: null });
  assert.deepEqual({ value: rows.tasks_failed.value, reason: rows.tasks_failed.reason, sample: rows.tasks_failed.sample }, { value: 0, reason: null, sample: 4 });
});

test('a metric for the same day, person and measure replaces the earlier one', (t) => {
  const { db, state, store } = setup(t);
  const first = store.upsertMetric(metric({ value: null, reason: 'error', sample: undefined }));
  assert.equal(first.replaced, false);
  state.now = T0 + 5000;
  const second = store.upsertMetric(metric({ value: 7, sample: 9, detail: { done: 7, failed: 2 } }));
  assert.deepEqual({ id: second.id, replaced: second.replaced }, { id: first.id, replaced: true });
  assert.equal(store.upsertMetric(metric({ profileId: 'p-anna' })).replaced, false);
  assert.equal(store.upsertMetric(metric({ day: '2026-12-19' })).replaced, false);
  assert.equal(count(db, 'self_metrics'), 3);
  const row = store.get('self_metrics', first.id).row;
  assert.deepEqual({ value: row.value, reason: row.reason, sample: row.sample, detail: row.detail, createdAt: row.createdAt, updatedAt: row.updatedAt },
    { value: 7, reason: null, sample: 9, detail: { done: 7, failed: 2 }, createdAt: T0, updatedAt: T0 + 5000 });
  assert.deepEqual(store.list('self_metrics', { dayFrom: '2026-12-20', dayTo: '2026-12-20', profileId: null }).rows.map((r) => r.id), [first.id]);
});

// ── Snapshots ───────────────────────────────────────────────────────────────

test('a snapshot row carries the schema version, and a profile gets at most one per 15 minutes', (t) => {
  const { db, state, store } = setup(t);
  const first = store.insertSnapshot({ data: { a: 1 } });
  assert.equal(first.schemaVersion, SNAPSHOT_SCHEMA_VERSION);
  assert.equal(db.prepare('select schema_version from self_snapshots where id = ?').get(first.id).schema_version, SNAPSHOT_SCHEMA_VERSION);

  state.now = T0 + SNAPSHOT_MIN_GAP_MS - 1;
  assert.deepEqual(store.insertSnapshot({ data: { a: 2 } }), { at: state.now, ok: false, reason: 'too_soon', lastAt: T0, nextAt: T0 + SNAPSHOT_MIN_GAP_MS });
  // Another person's snapshot is not held back by this one.
  assert.equal(store.insertSnapshot({ data: { a: 3 }, profileId: 'p-anna' }).ok, true);
  assert.equal(count(db, 'self_snapshots'), 2);

  state.now = T0 + SNAPSHOT_MIN_GAP_MS;
  const later = store.insertSnapshot({ data: { a: 4 }, schemaVersion: 2 });
  assert.equal(later.ok, true);
  assert.equal(store.get('self_snapshots', later.id).row.schemaVersion, 2);
});

// ── Decisions, reflections, proposals ───────────────────────────────────────

test('a decision gets its result once', (t) => {
  const { state, store } = setup(t);
  const { id } = store.insertDecision(decision());
  state.now = T0 + 60000;
  assert.deepEqual(store.setDecisionResult(id, { result: 'receipt', detail: 'mail id seen in Sent' }), { at: T0 + 60000, ok: true, table: 'self_decisions', id, result: 'receipt' });
  const row = store.get('self_decisions', id).row;
  assert.deepEqual({ result: row.result, resultDetail: row.resultDetail, resultAt: row.resultAt, updatedAt: row.updatedAt, createdAt: row.createdAt },
    { result: 'receipt', resultDetail: 'mail id seen in Sent', resultAt: T0 + 60000, updatedAt: T0 + 60000, createdAt: T0 });
  assert.deepEqual(store.setDecisionResult(id, { result: 'failed' }), { at: T0 + 60000, ok: false, reason: 'already_set', result: 'receipt' });
  assert.equal(store.get('self_decisions', id).row.result, 'receipt');
  assert.equal(store.setDecisionResult(999, { result: 'seen' }).reason, 'not_found');
  assert.deepEqual(store.list('self_decisions', { taskId: 'task-1', result: 'receipt' }).rows.map((r) => r.id), [id]);
});

test('one reflection per task: the second is refused and the first is unchanged', (t) => {
  const { db, store } = setup(t);
  const first = store.insertReflection(reflection({ summary: 'Mail was not connected.', summarySource: 'rules' }));
  assert.equal(first.ok, true);
  assert.deepEqual(store.insertReflection(reflection({ achieved: 'all', outcome: 'rewritten' })), { at: T0, ok: false, reason: 'duplicate', id: first.id });
  assert.deepEqual(store.insertReflection(reflection({ profileId: 'p-anna' })).reason, 'duplicate');
  assert.equal(count(db, 'self_reflections'), 1);
  const row = store.get('self_reflections', first.id).row;
  assert.deepEqual({ achieved: row.achieved, outcome: row.outcome, summary: row.summary, summarySource: row.summarySource }, { achieved: 'some', outcome: 'mail failed', summary: 'Mail was not connected.', summarySource: 'rules' });
  assert.equal(store.insertReflection(reflection({ taskId: 'task-2', achieved: 'unknown' })).ok, true);
});

test('a proposal moves only along the allowed path, only the user decides, and every move is in its history', (t) => {
  const { state, store } = setup(t);
  const { id } = store.insertProposal(proposal());

  assert.match(store.updateProposal(id, { state: 'approved' }).errors[0], /only the user moves a proposal to approved/);
  assert.match(store.updateProposal(id, { state: 'rejected', by: 'system' }).errors[0], /only the user/);
  assert.deepEqual(store.updateProposal(id, { state: 'done', by: 'user' }), { at: T0, ok: false, reason: 'bad_transition', from: 'proposed', to: 'done' });
  assert.equal(store.get('self_proposals', id).row.state, 'proposed');

  state.now = T0 + 1000;
  assert.equal(store.updateProposal(id, { state: 'approved', by: 'user' }).state, 'approved');
  state.now = T0 + 2000;
  assert.equal(store.updateProposal(id, { state: 'done', oldValue: false }).state, 'done');
  state.now = T0 + 3000;
  assert.deepEqual(store.updateProposal(id, { afterValue: 0.93, helped: 'yes' }), { at: T0 + 3000, ok: true, table: 'self_proposals', id, state: 'done' });
  assert.match(store.updateProposal(id, { state: 'undone', by: 'system' }).errors[0], /only the user/);
  state.now = T0 + 4000;
  assert.equal(store.updateProposal(id, { state: 'undone', by: 'user' }).state, 'undone');
  assert.equal(store.updateProposal(id, { state: 'approved', by: 'user' }).reason, 'bad_transition');

  const row = store.get('self_proposals', id).row;
  assert.deepEqual(row.history, [
    { at: T0, state: 'proposed', by: 'system' }, { at: T0 + 1000, state: 'approved', by: 'user' },
    { at: T0 + 2000, state: 'done', by: 'system' }, { at: T0 + 4000, state: 'undone', by: 'user' },
  ]);
  assert.deepEqual({ oldValue: row.oldValue, beforeValue: row.beforeValue, afterValue: row.afterValue, helped: row.helped, updatedAt: row.updatedAt },
    { oldValue: false, beforeValue: 0.57, afterValue: 0.93, helped: 'yes', updatedAt: T0 + 4000 });

  const other = store.insertProposal(proposal()).id;
  assert.equal(store.updateProposal(other, { state: 'rejected', by: 'user' }).ok, true);
  assert.equal(store.updateProposal(other, { state: 'approved', by: 'user' }).reason, 'bad_transition');
  assert.equal(store.updateProposal(other, { afterValue: NaN }).reason, 'invalid');
  assert.equal(store.updateProposal(other, { helped: 'maybe' }).reason, 'invalid');
  assert.equal(store.updateProposal(other, { oldValue: null }).ok, true);
  assert.equal(store.get('self_proposals', other).row.oldValue, null);
  assert.equal(store.updateProposal(404, { helped: 'no' }).reason, 'not_found');
  assert.deepEqual(store.list('self_proposals', { state: 'rejected' }).rows.map((r) => r.id), [other]);
  // Every state has a row in the moves table, and no move leads back to 'proposed'.
  for (const moves of Object.values(PROPOSAL_MOVES)) assert.ok(!moves.includes('proposed'));
});

test('the user deletes a proposal: it is gone and the delete is in the audit trail', (t) => {
  const { db, store } = setup(t);
  const { id } = store.insertProposal(proposal());
  assert.deepEqual(store.deleteProposal(id), { at: T0, ok: true, table: 'self_proposals', id, deleted: 1, recorded: true });
  assert.equal(count(db, 'self_proposals'), 0);
  assert.deepEqual(store.list('self_events').rows.map((r) => [r.kind, r.actor, r.detail]), [['proposal_deleted', 'user', { table: 'self_proposals', id }]]);
  assert.equal(store.deleteProposal(id).reason, 'not_found');
  assert.equal(count(db, 'self_events'), 1);
  assert.equal(store.deleteProposal('1').reason, 'invalid');
});

// ── Retention ───────────────────────────────────────────────────────────────

test('prune removes only rows past their time, keeps proposals, and records what it removed', (t) => {
  const { db, state, store } = setup(t);
  const at = (ms, fn) => { state.now = ms; const r = fn(); assert.equal(r.ok, true, JSON.stringify(r)); return r; };
  const end = T0 + 400 * DAY; // the moment prune runs
  const old = (table) => end - RETENTION_MS[table] - 1;   // one millisecond too old
  const kept = (table) => end - RETENTION_MS[table];      // exactly on the line: stays

  at(old('self_snapshots'), () => store.insertSnapshot({ data: { n: 'old' } }));
  at(kept('self_snapshots'), () => store.insertSnapshot({ data: { n: 'kept' }, profileId: 'p-anna' })); // another person: not held back by the 15 minute rule
  at(old('self_decisions'), () => store.insertDecision(decision({ objective: 'old' })));
  at(kept('self_decisions'), () => store.insertDecision(decision({ objective: 'kept' })));
  at(old('self_reflections'), () => store.insertReflection(reflection({ taskId: 'old' })));
  at(kept('self_reflections'), () => store.insertReflection(reflection({ taskId: 'kept' })));
  at(old('self_events'), () => store.recordEvent({ kind: 'old' }));
  at(kept('self_events'), () => store.recordEvent({ kind: 'kept' }));
  at(T0, () => store.insertProposal(proposal({ title: 'four hundred days old' })));
  const cutoffDay = new Date(end - RETENTION_MS.self_metrics).toISOString().slice(0, 10);
  const dayBefore = new Date(end - RETENTION_MS.self_metrics - DAY).toISOString().slice(0, 10);
  at(end - 1000, () => store.upsertMetric(metric({ day: dayBefore, measure: 'old' })));
  at(end - 1000, () => store.upsertMetric(metric({ day: cutoffDay, measure: 'kept' })));

  state.now = end;
  const result = store.prune();
  assert.deepEqual(result, {
    at: end, ok: true, total: 5,
    deleted: { self_snapshots: 1, self_decisions: 1, self_reflections: 1, self_metrics: 1, self_proposals: 0, self_events: 1 },
  });
  assert.deepEqual(store.list('self_snapshots').rows.map((r) => r.data.n), ['kept']);
  assert.deepEqual(store.list('self_decisions').rows.map((r) => r.objective), ['kept']);
  assert.deepEqual(store.list('self_reflections').rows.map((r) => r.taskId), ['kept']);
  assert.deepEqual(store.list('self_metrics').rows.map((r) => r.measure), ['kept']);
  assert.deepEqual(store.list('self_proposals').rows.map((r) => r.title), ['four hundred days old']);
  const events = store.list('self_events').rows;
  assert.deepEqual(events.map((r) => r.kind), ['prune', 'kept']);
  assert.deepEqual(events[0].detail, { deleted: result.deleted, total: 5 });
  assert.equal(events[0].actor, 'system');

  // Nothing left to remove: nothing deleted, and no second audit row.
  assert.deepEqual(store.prune(), { at: end, ok: true, total: 0, deleted: { self_snapshots: 0, self_decisions: 0, self_reflections: 0, self_metrics: 0, self_proposals: 0, self_events: 0 } });
  assert.equal(count(db, 'self_events'), 2);
});

test('prune is all or nothing: a failure part-way leaves every row', (t) => {
  const real = new ShimDatabase(':memory:');
  migrate(real);
  t.after(() => real.close());
  let breakIt = false;
  const flaky = {
    open: true,
    exec: (sql) => real.exec(sql),
    prepare: (sql) => { if (breakIt && /delete from self_events/.test(sql)) throw new Error('disk full'); return real.prepare(sql); },
    transaction: (fn) => real.transaction(fn),
  };
  let clock = T0;
  const store = createSelfStore({ getDb: () => flaky, isEnabled: () => true, now: () => clock });
  store.insertSnapshot({ data: { n: 1 } });
  store.recordEvent({ kind: 'old' });
  clock = T0 + 200 * DAY;
  breakIt = true;
  const result = store.prune();
  assert.deepEqual({ ok: result.ok, reason: result.reason }, { ok: false, reason: 'error' });
  assert.equal(count(real, 'self_snapshots'), 1);
  assert.equal(count(real, 'self_events'), 1);
});

// ── Redaction ───────────────────────────────────────────────────────────────

// Key-shaped strings, built at run time so no real-looking key sits in the repository.
const SECRETS = {
  openai: `sk-${'a1B2c3D4'.repeat(4)}`,
  anthropic: `sk-ant-api03-${'Zx9'.repeat(10)}`,
  google: `AIza${'Sy0123456789abcdefghij'}XYZ`,
  github: `ghp_${'A1b2C3d4E5'.repeat(3)}`,
  groq: `gsk_${'q7W8e9R0'.repeat(3)}`,
  jwt: `eyJ${'hbGciOiJIUzI1'}.eyJ${'zdWIiOiIxMjM0'}.${'sig_part-123'}`,
  bearer: `tok_${'9f8e7d6c5b4a'}`,
  password: 'Hunter2-Correct-Horse',
  nested: `nested-secret-${'0123456789'}`,
  // Shapes the app's log redaction does not know; this folder's redact.js adds them.
  aws: `AKIA${'IOSFODNN7'}${'EXAMPLE'}`,
  hex: `${'a3f91c0d7e5b4a2f'}${'8c6d1e0b9a7f5c3d'}`,
  urlPassword: `S3cret${'Pass'}Word`,
  spoken: `Hunter2!${'xyz'}`,
  userFolder: `rahim${'uddin'}`,
};
const leak = () => `Called the API with ${SECRETS.openai} and ${SECRETS.anthropic}; google ${SECRETS.google}; ${SECRETS.github} ${SECRETS.groq} `
  + `${SECRETS.jwt} Authorization: Bearer ${SECRETS.bearer} password=${SECRETS.password} aws ${SECRETS.aws} digest ${SECRETS.hex} `
  + `https://bob:${SECRETS.urlPassword}@example.com/x my bank password is ${SECRETS.spoken} in C:\\Users\\${SECRETS.userFolder}\\notes.txt`;
const leakObject = () => ({ note: leak(), api_key: SECRETS.nested, list: [leak(), { token: SECRETS.nested, password: SECRETS.password }], auth: { deep: [SECRETS.nested, 12345678] } });

function dump(db) {
  return TABLES.map((table) => JSON.stringify(db.prepare(`select * from ${table}`).all())).join('\n');
}
function assertNoSecret(text, where) {
  for (const [name, secret] of Object.entries(SECRETS)) assert.ok(!text.includes(secret), `${where}: the ${name} secret was stored`);
}

test('redaction: key-shaped strings fed through every writer never reach a table or a read', (t) => {
  const { db, state, store } = setup(t);
  const results = [
    store.insertSnapshot({ data: leakObject(), cause: leak().slice(0, LIMITS.short) }),
    store.insertDecision({
      kind: 'risky_step', objective: leak(), facts: [{ text: leak(), source: leak() }], assumptions: [leak()], unknowns: [leak()],
      options: [leak(), leakObject()], choice: leak(), confidence: 'low', confidenceReason: leak(), rulesChecked: [leak()],
      taskId: SECRETS.openai, profileId: SECRETS.github,
    }),
    store.insertReflection({
      taskId: SECRETS.anthropic, achieved: 'none', objective: leak(), actions: [leak(), leakObject()], outcome: leak(),
      mistakes: [leakObject()], remember: [leak()], summary: leak(), summarySource: 'model', profileId: SECRETS.github,
    }),
    store.upsertMetric({ day: '2026-12-20', measure: 'tool_success', value: 0.5, detail: leakObject(), profileId: SECRETS.github }),
    store.insertProposal({ kind: 'reconnect_service', title: leak().slice(0, LIMITS.short), seen: leak(), evidence: leakObject(), suggestion: leak(), change: leakObject(), profileId: SECRETS.github }),
    store.recordEvent({ kind: 'note', detail: leakObject(), profileId: SECRETS.github }),
  ];
  for (const r of results) assert.equal(r.ok, true, JSON.stringify(r));
  const decisionId = results[1].id;
  const proposalId = results[4].id;
  assert.equal(store.setDecisionResult(decisionId, { result: 'failed', detail: leak() }).ok, true);
  assert.equal(store.updateProposal(proposalId, { state: 'approved', by: 'user', oldValue: leakObject() }).ok, true);
  state.now = T0 + 1;
  assert.equal(store.updateProposal(proposalId, { oldValue: SECRETS.openai }).ok, true);

  // Every table was written.
  for (const table of TABLES) assert.ok(count(db, table) >= 1, table);
  assertNoSecret(dump(db), 'tables');
  for (const table of TABLES) assertNoSecret(JSON.stringify(store.list(table)), `list ${table}`);

  // What is left says a secret was there, and ordinary words survive.
  const dec = store.get('self_decisions', decisionId).row;
  assert.match(dec.objective, /Called the API with <openai-key> and <anthropic-key>/);
  assert.match(dec.objective, /Bearer <token>/);
  assert.match(dec.objective, /password=<redacted>/);
  assert.match(dec.objective, /aws <aws-key-id> digest <hex-token> https:\/\/<redacted>@example\.com\/x my bank password is <redacted> in C:\\Users\\<user>\\notes\.txt/);
  assert.equal(dec.taskId, '<openai-key>');
  assert.equal(dec.profileId, '<github-token>');
  const event = store.list('self_events', { kind: 'note' }).rows[0];
  assert.equal(event.detail.api_key, '<redacted>');
  assert.deepEqual(event.detail.list[1], { token: '<redacted>', password: '<redacted>' });
  assert.deepEqual(event.detail.auth, { deep: ['<redacted>', '<redacted>'] });
  assert.equal(store.get('self_proposals', proposalId).row.oldValue, '<openai-key>');
});

test('redaction of a secret-named field keeps true, false and null; a field whose NAME holds a secret loses the secret and its value', (t) => {
  const { db, store } = setup(t);
  const r = store.recordEvent({ kind: 'note', detail: { hasApiKey: true, needsKey: false, token: null, tokens_used: 1200, [`k ${SECRETS.openai}`]: 'x' } });
  assert.equal(r.ok, true);
  const detail = store.get('self_events', r.id).row.detail;
  assert.deepEqual(detail, { hasApiKey: true, needsKey: false, token: null, tokens_used: 1200, 'k <openai-key>': '<redacted>' });
  assertNoSecret(dump(db), 'tables');
});

test('an error message that carries a secret is redacted in the answer and in the log', (t) => {
  const warnings = [];
  const broken = { open: true, exec() {}, prepare: () => { throw new Error(`cannot open with ${SECRETS.openai}`); }, transaction: (fn) => fn };
  const store = createSelfStore({ getDb: () => broken, isEnabled: () => true, now: () => T0, log: { warn: (l) => warnings.push(l) } });
  const r = store.recordEvent({ kind: 'x' });
  assert.equal(r.reason, 'error');
  assertNoSecret(JSON.stringify(r), 'answer');
  assertNoSecret(warnings.join('\n'), 'log');
  assert.match(r.error, /<openai-key>/);
  t.diagnostic(`${warnings.length} warning line(s) checked`);
});

test('the app\'s own redaction is the default, and an injected one is used for every string', (t) => {
  const seen = [];
  const { store } = setup(t, { redact: (text) => { seen.push(text); return text.replace(/apple/g, '<fruit>'); } });
  const r = store.recordEvent({ kind: 'note', detail: { a: 'apple pie', b: ['green apple'] } });
  assert.deepEqual(store.get('self_events', r.id).row.detail, { a: '<fruit> pie', b: ['green <fruit>'] });
  assert.ok(seen.includes('apple pie') && seen.includes('green apple'));
});

// ── Clear ───────────────────────────────────────────────────────────────────

test('clear(table) empties that table only and writes one self_events row', (t) => {
  const { db, state, store } = setup(t);
  writeAll(store);
  store.insertDecision(decision({ taskId: 'task-2' }));
  state.now = T0 + 9000;
  assert.deepEqual(store.clear('self_decisions'), { at: T0 + 9000, ok: true, table: 'self_decisions', deleted: { self_decisions: 2 }, total: 2, recorded: true });
  assert.deepEqual(counts(db), { self_snapshots: 1, self_decisions: 0, self_reflections: 1, self_metrics: 1, self_proposals: 1, self_events: 2 });
  assert.deepEqual(store.list('self_events').rows[0], { id: 2, ts: T0 + 9000, profileId: null, kind: 'clear', actor: 'user', detail: { table: 'self_decisions', deleted: { self_decisions: 2 }, total: 2 }, createdAt: T0 + 9000 });

  // An empty table: the clear is still recorded (the user asked for it).
  assert.deepEqual(store.clear('self_decisions', { actor: 'system' }).deleted, { self_decisions: 0 });
  assert.deepEqual(store.list('self_events').rows[0].actor, 'system');
  assert.equal(count(db, 'self_events'), 3);
});

test('clearing self_events leaves exactly the row that says it was cleared; "all" clears all six', (t) => {
  const { db, store } = setup(t);
  writeAll(store);
  store.recordEvent({ kind: 'second' });
  assert.deepEqual(store.clear('self_events').deleted, { self_events: 2 });
  assert.deepEqual(store.list('self_events').rows.map((r) => [r.kind, r.detail.total]), [['clear', 2]]);

  const all = store.clear('all');
  assert.deepEqual(all.deleted, { self_snapshots: 1, self_decisions: 1, self_reflections: 1, self_metrics: 1, self_proposals: 1, self_events: 1 });
  assert.equal(all.total, 6);
  assert.deepEqual(counts(db), { ...EMPTY, self_events: 1 });
  assert.deepEqual(store.list('self_events').rows[0].detail, { table: 'all', deleted: all.deleted, total: 6 });
});

test('clear refuses anything that is not one of the six tables, and memory tables are never touched', (t) => {
  const { db, store } = setup(t);
  db.prepare("insert into meta(key, value) values ('kept', '1')").run();
  for (const bad of ['memories', 'meta', 'turns', '', null, undefined, 'self_events; delete from meta', 'SELF_EVENTS']) {
    const r = store.clear(bad);
    assert.equal(r.reason, 'invalid', String(bad));
  }
  assert.equal(store.clear('self_events', { actor: 'jarvis' }).reason, 'invalid');
  assert.equal(count(db, 'meta'), 1);
  assert.equal(count(db, 'self_events'), 0);
});

test('off: the user can still clear and delete, and then nothing at all is written', (t) => {
  const { db, state, store } = setup(t);
  writeAll(store);
  const proposalId = store.list('self_proposals').rows[0].id;
  state.on = false;
  assert.deepEqual(store.deleteProposal(proposalId), { at: T0, ok: true, table: 'self_proposals', id: proposalId, deleted: 1, recorded: false });
  assert.deepEqual(store.clear('self_snapshots'), { at: T0, ok: true, table: 'self_snapshots', deleted: { self_snapshots: 1 }, total: 1, recorded: false });
  assert.deepEqual(counts(db), { self_snapshots: 0, self_decisions: 1, self_reflections: 1, self_metrics: 1, self_proposals: 0, self_events: 1 });
  const all = store.clear('all');
  assert.equal(all.recorded, false);
  assert.deepEqual(counts(db), EMPTY);
});

// ── People ──────────────────────────────────────────────────────────────────

test('People on: Owner and Admin read everything, others only the decisions and reflections of their own tasks', (t) => {
  const { state, store } = setup(t, { people: true });
  state.viewer = { peopleOn: false };
  writeAll(store, { profileId: 'p-anna' });
  store.insertDecision(decision({ profileId: 'p-ben', taskId: 'task-ben' }));
  store.insertReflection(reflection({ profileId: 'p-ben', taskId: 'task-ben' }));
  store.insertDecision(decision({ taskId: 'task-device' })); // no person

  for (const viewer of [{ peopleOn: false }, { peopleOn: true, role: 'owner', profileId: 'p-own' }, { peopleOn: true, role: 'admin', profileId: 'p-adm' }]) {
    state.viewer = viewer;
    for (const table of TABLES) assert.equal(store.list(table).ok, true, `${viewer.role} ${table}`);
    assert.equal(store.list('self_decisions').total, 3);
    assert.equal(store.status().ok, true);
  }

  for (const role of ['trusted', 'family', 'custom', 'guest']) {
    state.viewer = { peopleOn: true, role, profileId: 'p-ben' };
    for (const table of ['self_snapshots', 'self_metrics', 'self_proposals', 'self_events']) {
      assert.deepEqual(store.list(table), { at: T0, ok: false, reason: 'not_allowed' }, `${role} ${table}`);
      assert.equal(store.get(table, 1).reason, 'not_allowed');
    }
    assert.deepEqual(store.list('self_decisions').rows.map((r) => r.taskId), ['task-ben']);
    assert.equal(store.list('self_decisions').total, 1);
    assert.deepEqual(store.list('self_reflections').rows.map((r) => r.profileId), ['p-ben']);
    // Asking for someone else's rows by name gives nothing, and their row by id looks absent.
    assert.equal(store.list('self_decisions', { profileId: 'p-anna' }).total, 0);
    assert.equal(store.list('self_decisions', { profileId: null }).total, 0);
    assert.equal(store.get('self_decisions', 1).reason, 'not_found');
    assert.equal(store.get('self_decisions', 2).row.profileId, 'p-ben');
    const status = store.status();
    assert.equal(status.reason, 'not_allowed');
    assert.equal(status.tables.self_decisions.rows, null);
  }
});

test('People on: no viewer answer means no access, and only Owner and Admin clear or delete', (t) => {
  const { db, state, store } = setup(t, { people: true });
  state.viewer = { peopleOn: false };
  writeAll(store);
  const before = counts(db);

  const noAccess = [null, undefined, 'owner', { peopleOn: true }, { peopleOn: true, role: 'guest' }, { peopleOn: true, role: 'family', profileId: '' }];
  for (const viewer of noAccess) {
    state.viewer = viewer;
    for (const table of TABLES) assert.equal(store.list(table).reason, 'not_allowed', `${JSON.stringify(viewer)} ${table}`);
    assert.equal(store.clear('all').reason, 'not_allowed');
    assert.equal(store.clear('self_events').reason, 'not_allowed');
    assert.equal(store.deleteProposal(1).reason, 'not_allowed');
  }
  const throwing = createSelfStore({ getDb: () => db, isEnabled: () => true, now: () => T0, getViewer: () => { throw new Error('identity closed'); } });
  assert.equal(throwing.list('self_events').reason, 'not_allowed');
  assert.equal(throwing.clear('all').reason, 'not_allowed');
  assert.deepEqual(counts(db), before);

  // The loop's own read says so explicitly.
  state.viewer = { peopleOn: true, role: 'guest', profileId: 'p-ben' };
  assert.equal(store.list('self_events', { system: true }).ok, true);
  // Writing a record for a person's task does not depend on who is in front of the screen.
  assert.equal(store.insertDecision(decision({ profileId: 'p-ben' })).ok, true);

  state.viewer = { peopleOn: true, role: 'admin', profileId: 'p-adm' };
  assert.equal(store.deleteProposal(1).ok, true);
  assert.equal(store.clear('all').ok, true);
});

test('status: real counts and times per table, null where a table is empty', (t) => {
  const { state, store } = setup(t);
  store.recordEvent({ kind: 'a' });
  state.now = T0 + 500;
  store.recordEvent({ kind: 'b' });
  const status = store.status();
  assert.deepEqual({ at: status.at, ok: status.ok, enabled: status.enabled, snapshotSchemaVersion: status.snapshotSchemaVersion }, { at: T0 + 500, ok: true, enabled: true, snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION });
  assert.deepEqual(status.tables.self_events, { ok: true, rows: 2, oldestAt: T0, newestAt: T0 + 500, keptForMs: 90 * DAY });
  assert.deepEqual(status.tables.self_proposals, { ok: true, rows: 0, oldestAt: null, newestAt: null, keptForMs: null });
  assert.doesNotThrow(() => JSON.stringify(status));
});

test('a damaged JSON column comes back as null and is named, not guessed', (t) => {
  const { db, store } = setup(t);
  const { id } = store.recordEvent({ kind: 'note', detail: { a: 1 } });
  db.prepare("update self_events set detail = '{broken' where id = ?").run(id);
  const row = store.get('self_events', id).row;
  assert.equal(row.detail, null);
  assert.deepEqual(row.corrupt, ['detail']);
});

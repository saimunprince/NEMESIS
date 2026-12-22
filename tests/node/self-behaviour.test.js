'use strict';
// Self-awareness SW-08 (docs/SELF_AWARENESS_PLAN.md): the daily roll-up and the pattern rules.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createBehaviour, SWITCH, TOOL_FAIL_MIN_CALLS, TOOL_FAIL_RATE, LESSON_REPEAT_COUNT, dayOf } = require('../../electron/services/self/behaviour');
const { createToolStats } = require('../../electron/services/tool-stats');
const { createNudgeLearning } = require('../../electron/services/nudge-learning');
const { ShimDatabase } = require('./_memory-sqlite-shim');
const { migrate } = require('../../electron/services/memory/schema');
const { createSelfStore } = require('../../electron/services/self/store');

const DAY = 24 * 3600 * 1000;
const NOON = new Date(2026, 11, 18, 12).getTime();
const silent = { warn() {}, log() {} };
const on = (key) => key === 'self.enabled' || key === SWITCH;
const peopleOff = () => ({ enabled: false });

/** A behaviour module with every source faked; `over` replaces or removes sources. */
function setup(over = {}) {
  const calls = [];
  const spy = (name, fn) => (...args) => { calls.push(name); return fn(...args); };
  const deps = {
    getConfig: on,
    people: peopleOff,
    now: () => NOON,
    log: silent,
    tasks: spy('tasks', () => [
      { id: 't1', status: 'done', updated: NOON / 1000 - 60 },
      { id: 't2', status: 'failed', updated: NOON / 1000 - 120 },
      { id: 't3', status: 'cancelled', updated: NOON - 5 },
      { id: 't4', status: 'done', updated: (NOON - 2 * DAY) / 1000 }, // another day
      { id: 't5', status: 'running', updated: NOON / 1000 },
      { id: 't6', status: 'done', updated: 'not a date' },
    ]),
    toolStats: { summary: spy('toolStats', ({ days }) => (days === 1
      ? { ok: true, days: 1, calls: 8, errors: 2, tools: [] }
      : { ok: true, days, calls: 40, errors: 9, tools: [
        { name: 'send_mail', calls: 14, errors: 6 },
        { name: 'Read', calls: 20, errors: 3 },
        { name: 'rare', calls: 4, errors: 4 },
      ] })) },
    usage: spy('usage', () => ({ ok: true, provider: '', today: { calls: 5, tokens: 900, inputTokens: 800, outputTokens: 100, costUsd: 0.01, costKnownCalls: 2 }, month: {} })),
    lessons: spy('lessons', () => ({ ok: true, enabled: true, max: 30, lessons: [
      { tool: 'send_mail', kind: 'not_connected', count: 3, first: NOON - 2 * DAY, last: NOON - 1000 },
      { tool: 'Read', kind: 'not_found', count: 5, first: NOON - 20 * DAY, last: NOON - DAY },
      { tool: 'Bash', kind: 'timeout', count: 2, first: NOON - DAY, last: NOON - DAY },
    ] })),
    dismissals: spy('dismissals', () => ({ count: 2, byKind: { 'awareness:break': 2 } })),
    suppressions: spy('suppressions', () => [{ kind: 'awareness:break', until: NOON + 3 * DAY, count: 3, openedAt: NOON - DAY }]),
    honesty: spy('honesty', () => ({ claimsHeld: 1, promisesNotKept: 0 })),
    runs: spy('runs', () => ({ held: 4, refused: 1 })),
    corrections: { undo: spy('undo', () => 1), memoryEdits: spy('memoryEdits', () => 0), draftsRejected: spy('draftsRejected', () => 3) },
    ...over,
  };
  for (const key of Object.keys(deps)) if (deps[key] === undefined) delete deps[key];
  return { behaviour: createBehaviour(deps), calls };
}

const byMeasure = (rows) => Object.fromEntries(rows.map((r) => [r.measure, r]));

test('off: no source is called and there are no rows, for either switch', async () => {
  for (const getConfig of [() => false, (k) => k === 'self.enabled', (k) => k === SWITCH, () => { throw new Error('config'); }, () => 'true']) {
    const written = [];
    const { behaviour, calls } = setup({ getConfig, store: { insertMetric: (row) => written.push(row) } });
    const daily = await behaviour.daily();
    assert.deepEqual({ ok: daily.ok, reason: daily.reason, rows: daily.rows }, { ok: false, reason: 'off', rows: [] });
    assert.deepEqual(await behaviour.writeDaily(), { at: NOON, ok: false, reason: 'off', day: null, written: 0, failed: 0 });
    const patterns = await behaviour.patterns();
    assert.deepEqual({ ok: patterns.ok, reason: patterns.reason, patterns: patterns.patterns }, { ok: false, reason: 'off', patterns: [] });
    const all = await behaviour.read();
    assert.equal(all.ok, false);
    assert.equal(all.today.reason, 'off');
    assert.deepEqual(calls, []);
    assert.deepEqual(written, []);
  }
});

test('People on: only the Owner and Admins; a People status that cannot be read is refused', async () => {
  const people = () => ({ enabled: true });
  for (const role of ['guest', 'family', 'trusted', undefined]) {
    const { behaviour, calls } = setup({ people });
    assert.equal((await behaviour.daily({ role })).reason, 'not_allowed');
    assert.equal((await behaviour.patterns({ role })).reason, 'not_allowed');
    assert.deepEqual(calls, []);
  }
  for (const role of ['owner', 'admin']) assert.equal((await setup({ people }).behaviour.daily({ role })).ok, true);
  assert.equal((await setup({ people: () => { throw new Error('x'); } }).behaviour.daily({ role: 'owner' })).reason, 'not_allowed');
  assert.equal((await setup({ people: undefined }).behaviour.daily({ role: 'owner' })).reason, 'not_allowed');
});

test('the daily roll-up reads each number from its source', async () => {
  const { behaviour } = setup();
  const daily = await behaviour.daily();
  assert.equal(daily.ok, true);
  assert.equal(daily.day, '2026-12-18');
  const m = byMeasure(daily.rows);
  const value = (name) => m[name].value;
  assert.equal(value('tasks_finished'), 1);
  assert.equal(value('tasks_failed'), 1);
  assert.equal(value('tasks_cancelled'), 1);
  assert.equal(value('tasks_stopped'), 0);
  assert.equal(m.tasks_finished.sample, 6);
  assert.deepEqual(m.tasks_finished.detail, { undated: 1 });
  assert.equal(value('tool_calls'), 8);
  assert.equal(value('tool_errors'), 2);
  assert.equal(value('tool_success_rate'), 75);
  assert.equal(m.tool_success_rate.sample, 8);
  assert.equal(value('brain_calls'), 5);
  assert.equal(value('brain_tokens'), 900);
  assert.equal(value('brain_cost_usd'), 0.01);
  assert.deepEqual(m.brain_cost_usd.detail, { pricedCalls: 2, calls: 5 });
  assert.equal(value('lessons_kept'), 3);
  assert.equal(value('lessons_seen_today'), 1);
  assert.equal(value('claims_held_back'), 1);
  assert.equal(value('promises_not_kept'), 0);
  assert.equal(value('tool_calls_held'), 4);
  assert.equal(value('tool_calls_refused'), 1);
  assert.equal(value('suggestions_dismissed'), 2);
  assert.deepEqual(m.suggestions_dismissed.detail, { byKind: { 'awareness:break': 2 } });
  assert.equal(value('corrections_undo'), 1);
  assert.equal(value('corrections_memory_edits'), 0);
  assert.equal(value('corrections_drafts_rejected'), 3);
  assert.equal(value('corrections_total'), 6);
  // Every row has the table's shape; a measured row has no reason.
  for (const row of daily.rows) {
    assert.deepEqual(Object.keys(row), ['day', 'ts', 'profileId', 'measure', 'value', 'reason', 'sample', 'detail']);
    assert.equal(row.day, '2026-12-18');
    assert.equal(row.ts, NOON);
    assert.equal(row.profileId, '');
    assert.equal(row.reason, null);
  }
  assert.equal(new Set(daily.rows.map((r) => r.measure)).size, daily.rows.length);
  assert.equal(daily.measured, daily.rows.length);
  assert.doesNotThrow(() => JSON.stringify(daily));
});

test('a source that is not wired gives null with a reason, never a zero', async () => {
  const { behaviour } = setup({ tasks: undefined, toolStats: undefined, usage: undefined, lessons: undefined, dismissals: undefined, honesty: undefined, runs: undefined, corrections: undefined });
  const daily = await behaviour.daily();
  assert.equal(daily.ok, true);
  assert.equal(daily.measured, 0);
  assert.ok(daily.rows.length >= 18);
  for (const row of daily.rows) {
    assert.equal(row.value, null, row.measure);
    assert.equal(row.reason, 'not_measured', row.measure);
  }
  assert.deepEqual(byMeasure(daily.rows).claims_held_back.detail, { why: 'no_source' });
});

test('a source that throws, fails or answers in a wrong shape is "error" for its own rows only', async () => {
  const { behaviour } = setup({
    tasks: () => { throw new Error('boom sk-ant-api03-SECRETSECRETSECRET'); },
    usage: () => ({ ok: false, code: 'usage_unreadable' }),
    toolStats: { summary: () => ({ ok: true, calls: 'many', errors: 0 }) },
    honesty: async () => { throw new Error('later'); },
  });
  const m = byMeasure((await behaviour.daily()).rows);
  for (const name of ['tasks_finished', 'tasks_failed', 'brain_calls', 'brain_tokens', 'tool_calls', 'tool_success_rate', 'claims_held_back']) {
    assert.equal(m[name].value, null, name);
    assert.equal(m[name].reason, 'error', name);
  }
  assert.equal(m.lessons_kept.value, 3);
  assert.equal(m.tool_calls_held.value, 4);
});

test('no calls today: there is no success rate; tokens and cost the provider did not give are null', async () => {
  const { behaviour } = setup({
    toolStats: { summary: () => ({ ok: true, calls: 0, errors: 0, tools: [] }) },
    usage: () => ({ ok: true, today: { calls: 3, tokens: 0, costUsd: null, costKnownCalls: 0 } }),
  });
  const m = byMeasure((await behaviour.daily()).rows);
  assert.equal(m.tool_calls.value, 0);
  assert.equal(m.tool_errors.value, 0);
  assert.equal(m.tool_success_rate.value, null);
  assert.equal(m.tool_success_rate.reason, 'not_measured');
  assert.equal(m.brain_calls.value, 3);
  assert.equal(m.brain_tokens.value, null);
  assert.equal(m.brain_cost_usd.value, null);
  assert.deepEqual(m.brain_cost_usd.detail, { why: 'provider_gave_no_cost' });

  const idle = byMeasure((await setup({ usage: () => ({ ok: true, today: { calls: 0, tokens: 0, costUsd: null, costKnownCalls: 0 } }) }).behaviour.daily()).rows);
  assert.equal(idle.brain_tokens.value, 0);
  assert.equal(idle.brain_cost_usd.value, 0);
});

test('lessons switched off: the lesson rows say "off"', async () => {
  const { behaviour } = setup({ lessons: () => ({ ok: true, enabled: false, lessons: [] }) });
  const m = byMeasure((await behaviour.daily()).rows);
  assert.deepEqual([m.lessons_kept.value, m.lessons_kept.reason], [null, 'off']);
  assert.deepEqual((await behaviour.patterns()).checked.lessons, { ok: false, reason: 'off' });
});

test('corrections: the total is null while any part was not read', async () => {
  const { behaviour } = setup({ corrections: { undo: () => 2, memoryEdits: () => 1 } });
  const m = byMeasure((await behaviour.daily()).rows);
  assert.equal(m.corrections_undo.value, 2);
  assert.equal(m.corrections_drafts_rejected.value, null);
  assert.equal(m.corrections_total.value, null);
  assert.equal(m.corrections_total.reason, 'not_measured');
  assert.deepEqual(m.corrections_total.detail, { notRead: ['corrections_drafts_rejected'] });

  const bad = byMeasure((await setup({ corrections: { undo: () => -1, memoryEdits: () => 'two', draftsRejected: () => null } }).behaviour.daily()).rows);
  assert.deepEqual([bad.corrections_undo.value, bad.corrections_memory_edits.value, bad.corrections_drafts_rejected.value, bad.corrections_total.value], [null, null, null, null]);
});

test('text that reaches a row goes through the redaction', async () => {
  const key = 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWX';
  const { behaviour } = setup({ dismissals: () => ({ count: 1, byKind: { [`note ${key}`]: 1 } }) });
  const daily = await behaviour.daily();
  assert.equal(JSON.stringify(daily).includes(key), false);
  assert.deepEqual(byMeasure(daily.rows).suggestions_dismissed.detail, { byKind: { 'note <anthropic-key>': 1 } });

  // Every key and every text of a detail passes the injected redaction.
  const custom = await setup({ redact: (s) => `[${s.length}]`, dismissals: () => ({ count: 1, byKind: { abc: 1 } }), honesty: undefined }).behaviour.daily();
  const m = byMeasure(custom.rows);
  assert.deepEqual(m.suggestions_dismissed.detail, { '[6]': { '[3]': 1 } });
  assert.deepEqual(m.claims_held_back.detail, { '[3]': '[9]' });
  // A redaction that throws: the text is dropped, not passed on.
  const broken = await setup({ redact: () => { throw new Error('no'); } }).behaviour.daily();
  assert.ok(broken.rows.every((r) => r.detail === null));
});

test('writeDaily hands every row to the store, and says what was not written', async () => {
  const written = [];
  const { behaviour } = setup({ store: { insertMetric: (row) => { written.push(row); return { ok: true }; } } });
  const res = await behaviour.writeDaily();
  assert.equal(res.ok, true);
  assert.equal(res.day, '2026-12-18');
  assert.equal(res.written, written.length);
  assert.ok(written.some((r) => r.measure === 'tool_success_rate' && r.value === 75));

  const flaky = setup({ store: { insertMetric: (row) => { if (row.measure === 'tool_calls') throw new Error('db'); if (row.measure === 'tool_errors') return { ok: false }; return 1; } } });
  const partial = await flaky.behaviour.writeDaily();
  assert.deepEqual([partial.ok, partial.reason, partial.failed], [false, 'error', 2]);

  const none = await setup().behaviour.writeDaily();
  assert.deepEqual([none.ok, none.reason, none.written], [false, 'error', 0]);
});

test('patterns: a tool failing in more than 30 % of at least 10 calls, a lesson three times in a week, a silenced suggestion', async () => {
  const { behaviour } = setup();
  const res = await behaviour.patterns();
  assert.equal(res.ok, true);
  assert.deepEqual(res.thresholds, { firstValues: true, toolFailMinCalls: TOOL_FAIL_MIN_CALLS, toolFailRate: TOOL_FAIL_RATE, lessonRepeatCount: LESSON_REPEAT_COUNT });
  assert.deepEqual([TOOL_FAIL_MIN_CALLS, TOOL_FAIL_RATE, LESSON_REPEAT_COUNT, res.windowDays], [10, 0.3, 3, 7]);
  assert.deepEqual(res.checked, { tools: { ok: true }, lessons: { ok: true }, suggestions: { ok: true } });
  assert.deepEqual(res.patterns, [
    { rule: 'tool_failing', subject: 'send_mail', calls: 14, errors: 6, failRate: 42.9 },
    // Read: 5 times, but the first was 20 days ago, so "three in a week" is not certain. Bash: only 2.
    { rule: 'lesson_repeated', subject: 'send_mail:not_connected', tool: 'send_mail', kind: 'not_connected', count: 3, first: NOON - 2 * DAY, last: NOON - 1000 },
    { rule: 'suggestion_silenced', subject: 'awareness:break', count: 3, until: NOON + 3 * DAY, openedAt: NOON - DAY },
  ]);
});

test('patterns: the edges of the tool rule, and sources that cannot be read', async () => {
  const tools = (list) => setup({ toolStats: { summary: () => ({ ok: true, tools: list }) }, lessons: undefined, suppressions: () => { throw new Error('x'); } }).behaviour.patterns();
  assert.deepEqual((await tools([{ name: 'a', calls: 10, errors: 3 }])).patterns, []); // exactly 30 %: not more than
  assert.deepEqual((await tools([{ name: 'a', calls: 9, errors: 9 }])).patterns, []); // fewer than 10 calls
  const hit = await tools([{ name: 'a', calls: 10, errors: 4 }]);
  assert.deepEqual(hit.patterns, [{ rule: 'tool_failing', subject: 'a', calls: 10, errors: 4, failRate: 40 }]);
  assert.deepEqual(hit.checked, { tools: { ok: true }, lessons: { ok: false, reason: 'not_measured' }, suggestions: { ok: false, reason: 'error' } });
  // A silence that has ended is not a pattern.
  const past = await setup({ suppressions: () => [{ kind: 'follow_up', until: NOON - 1, count: 3 }], toolStats: undefined, lessons: undefined }).behaviour.patterns();
  assert.deepEqual(past.patterns, []);
});

test('with the real tool-stats and nudge-learning stores', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'self-behaviour-'));
  const clock = { t: NOON - 3 * DAY };
  const now = () => clock.t;
  const stats = createToolStats({ userDataDir: dir, now, log: silent, timers: { setTimeout: () => null, clearTimeout() {} } });
  const nudges = createNudgeLearning({ userDataDir: dir, now, log: silent });
  stats.record([{ name: 'send_mail', calls: 9, errors: 5, ms: 90 }]);
  nudges.recordDismissal('clipboard');
  clock.t = NOON;
  stats.record([{ name: 'send_mail', calls: 3, errors: 0, ms: 30 }, { name: 'Read', calls: 1, errors: 0, ms: 5 }]);
  nudges.recordDismissal('clipboard');
  nudges.recordDismissal('follow_up');

  const { from, to } = dayOf(NOON);
  assert.deepEqual(nudges.dismissalsBetween(from, to), { count: 2, byKind: { clipboard: 1, follow_up: 1 } });
  assert.deepEqual(nudges.dismissalsBetween(from - 3 * DAY, to), { count: 3, byKind: { clipboard: 2, follow_up: 1 } });
  assert.deepEqual(nudges.dismissalsBetween(to, to + DAY), { count: 0, byKind: {} });
  assert.equal(nudges.dismissalsBetween(to, from), null);
  assert.equal(nudges.dismissalsBetween('x', to), null);

  const behaviour = createBehaviour({ getConfig: on, people: peopleOff, now, log: silent, toolStats: stats, dismissals: nudges.dismissalsBetween, suppressions: nudges.list });
  const m = byMeasure((await behaviour.daily()).rows);
  assert.equal(m.tool_calls.value, 4);
  assert.equal(m.tool_success_rate.value, 100);
  assert.equal(m.suggestions_dismissed.value, 2);
  const res = await behaviour.patterns();
  assert.deepEqual(res.patterns, [{ rule: 'tool_failing', subject: 'send_mail', calls: 12, errors: 5, failRate: 41.7 }]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('writeDaily into the real self store: one row per measure, replaced on a second read, nothing while off', async (t) => {
  const db = new ShimDatabase(':memory:');
  migrate(db);
  t.after(() => db.close());
  const state = { on: true };
  const store = createSelfStore({ getDb: () => db, isEnabled: () => state.on, now: () => NOON, newId: () => 'uid', log: silent });
  const key = 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWX';
  const { behaviour } = setup({ store, honesty: undefined, dismissals: () => ({ count: 1, byKind: { [`note ${key}`]: 1 } }) });
  const rows = () => db.prepare('select * from self_metrics order by measure').all();

  const first = await behaviour.writeDaily();
  assert.deepEqual([first.ok, first.failed, first.day], [true, 0, '2026-12-18']);
  const stored = Object.fromEntries(rows().map((r) => [r.measure, r]));
  assert.equal(Object.keys(stored).length, first.written);
  assert.deepEqual([stored.tool_success_rate.value, stored.tool_success_rate.sample, stored.tool_success_rate.reason, stored.tool_success_rate.day], [75, 8, null, '2026-12-18']);
  // Not measured is stored as null with its reason, never as 0.
  assert.deepEqual([stored.claims_held_back.value, stored.claims_held_back.reason], [null, 'not_measured']);
  assert.deepEqual([stored.tasks_stopped.value, stored.tasks_stopped.reason], [0, null]);
  assert.equal(JSON.stringify(rows()).includes(key), false);

  const again = await behaviour.writeDaily();
  assert.equal(again.ok, true);
  assert.equal(rows().length, first.written);

  // The feature switched off: nothing is read and the table is not touched.
  const off = setup({ store, getConfig: () => false });
  db.exec('delete from self_metrics');
  assert.equal((await off.behaviour.writeDaily()).reason, 'off');
  assert.deepEqual(off.calls, []);
  assert.equal(rows().length, 0);
});

// ── the lessons themselves ("your last mistake", "what did you learn") ───────

test('lessons: the kept lessons are returned newest first, with the tool, the kind, how often and when', async () => {
  const { behaviour } = setup();
  const got = await behaviour.lessons();
  assert.deepEqual({ ok: got.ok, basis: got.basis, kept: got.kept }, { ok: true, basis: 'lessons_from_failed_tools', kept: 3 });
  assert.deepEqual(got.items.map((l) => l.tool), ['send_mail', 'Read', 'Bash']);
  assert.deepEqual(got.latest, { tool: 'send_mail', kind: 'not_connected', times: 3, firstAt: NOON - 2 * DAY, lastAt: NOON - 1000 });
  assert.deepEqual(got.items[0], got.latest);
  // The whole part carries them too: this is what self_state(part=behaviour) answers.
  const all = await behaviour.read();
  assert.deepEqual(all.lessons, got);
});

test('lessons: none kept is an empty list with no "latest"; unread, off and a bad answer say so', async () => {
  const none = await setup({ lessons: () => ({ ok: true, enabled: true, lessons: [] }) }).behaviour.lessons();
  assert.deepEqual({ ok: none.ok, kept: none.kept, items: none.items, hasLatest: 'latest' in none }, { ok: true, kept: 0, items: [], hasLatest: false });
  for (const [lessons, reason] of [[undefined, 'not_measured'], [() => { throw new Error('x'); }, 'error'], [() => ({ enabled: false, lessons: [] }), 'off'], [() => ({ enabled: true, lessons: 'three' }), 'error']]) {
    const got = await setup({ lessons }).behaviour.lessons();
    assert.deepEqual({ ok: got.ok, reason: got.reason, items: got.items }, { ok: false, reason, items: [] }, String(lessons));
    assert.equal('kept' in got, false);
  }
  const off = await setup({ getConfig: () => false }).behaviour.lessons();
  assert.deepEqual({ ok: off.ok, reason: off.reason, items: off.items }, { ok: false, reason: 'off', items: [] });
});

test('lessons: a key in a tool name or a kind is redacted, a row without both is left out, the list is capped', async () => {
  const key = `sk-ant-api03-${'B'.repeat(40)}`;
  const many = Array.from({ length: 14 }, (_, i) => ({ tool: `tool_${i}`, kind: 'timeout', count: 1, first: NOON - DAY, last: NOON - i * 1000 }));
  const got = await setup({ lessons: () => ({ enabled: true, lessons: [{ tool: `x ${key}`, kind: 'timeout', count: 'many', first: 0, last: NOON + 1 }, { tool: '', kind: 'timeout' }, null, ...many] }) }).behaviour.lessons();
  assert.equal(JSON.stringify(got).includes(key), false);
  assert.equal(got.kept, 15);
  assert.equal(got.items.length, 10);
  // A count or a time that is not a number is null, never 0.
  assert.deepEqual([got.latest.times, got.latest.firstAt], [null, null]);
});

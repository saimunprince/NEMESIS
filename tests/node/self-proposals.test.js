'use strict';

// Self-awareness SW-10: electron/services/self/proposals.js on the real store and schema
// (node:sqlite through _memory-sqlite-shim.js), with fake parts, a fake clock, switches and People.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { migrate } = require('../../electron/services/memory/schema');
const { presentTables, TABLES } = require('../../electron/services/self/tables');
const { createSelfStore } = require('../../electron/services/self/store');
const { REASONS } = require('../../electron/services/self/capabilities');
const { SUB_SWITCHES } = require('../../electron/services/self/config');
const {
  createProposals, SWITCH, KINDS, STATES, DECISIONS, PLACES, FIXABLE_REASONS, STALE_MIN, MAX_OPEN, MAX_NEW_PER_RUN, QUIET_MS,
} = require('../../electron/services/self/proposals');

const DAY = 86400 * 1000;
const T0 = Date.UTC(2026, 11, 20, 12, 0, 0);
const KEY = 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWX';
const FILE = path.join(__dirname, '..', '..', 'electron', 'services', 'self', 'proposals.js');
const GOAL_TITLE = 'Send the salary sheet to Rahim';
const MEMORY_WORDS = 'Likes mango lassi';

function setup(t, { master = true, own = true, storage = true, locked = false, who = { peopleOn: false, role: null, profileId: null } } = {}) {
  const db = new ShimDatabase(':memory:');
  migrate(db);
  t.after(() => db.close());
  const state = { now: T0, master, own, storage, locked, who, dbCalls: 0, viewerCalls: 0, warnings: [] };
  let n = 0;
  const store = createSelfStore({
    getDb: () => { state.dbCalls += 1; return db; },
    isEnabled: () => state.master && state.storage,
    // As in index.js: outside one of its own calls nobody is "asking", so only system reads pass.
    getViewer: () => null,
    now: () => state.now,
    newId: () => { n += 1; return `uid-${n}`; },
  });
  const proposals = createProposals({
    getConfig: (key) => (key === 'self.enabled' ? state.master : key === SWITCH ? state.own : undefined),
    store,
    viewer: (channel) => { state.viewerCalls += 1; return typeof state.who === 'function' ? state.who(channel) : state.who; },
    allowed: (w) => Boolean(w) && (!w.peopleOn || w.role === 'owner' || w.role === 'admin'),
    isLocked: () => state.locked,
    now: () => state.now,
    log: { warn: (line) => state.warnings.push(line) },
  });
  const rows = (table = 'self_proposals') => (presentTables(db).includes(table) ? db.prepare(`select * from ${table} order by id`).all() : []);
  return { db, state, store, proposals, rows };
}

const toolPattern = (name, extra = {}) => ({ rule: 'tool_failing', subject: name, calls: 14, errors: 6, failRate: 42.9, ...extra });

/** The six parts as index.js `snapshotParts()` hands them over, with one finding for every rule. */
function parts(extra = {}) {
  return {
    at: T0,
    ok: true,
    identity: { at: T0, ok: true },
    environment: { at: T0, ok: true },
    capabilities: { at: T0, ok: true, items: [{ id: 'tools.mail', group: 'tools', available: false, reason: 'not_connected', alternative: 'Connect a mail account in Settings.' }] },
    memory: {
      at: T0,
      ok: true,
      stale: { at: T0, ok: true, rule: 'unconfirmed_guess_idle', days: 90, count: 12, items: [{ id: 1, text: MEMORY_WORDS }] },
      conflicts: { at: T0, ok: true, count: 4, memories: 9, truncated: false, groups: [{ subjectKey: 'drink', items: [{ id: 2, text: MEMORY_WORDS }] }] },
    },
    behaviour: {
      at: T0,
      ok: true,
      patterns: {
        at: T0,
        ok: true,
        windowDays: 7,
        checked: { tools: { ok: true }, lessons: { ok: true } },
        patterns: [
          toolPattern('send_mail'),
          { rule: 'lesson_repeated', subject: 'open_app:timeout', tool: 'open_app', kind: 'timeout', count: 3, first: T0 - DAY, last: T0 },
          { rule: 'suggestion_silenced', subject: 'break', count: 3, until: T0 + DAY },
        ],
      },
    },
    goals: {
      at: T0,
      ok: true,
      items: [
        { id: 'workflow:wf-1', kind: 'workflow', title: GOAL_TITLE, state: 'blocked', blockedReason: 'capability_missing', waitsOn: 'tools.mail: not_connected' },
        { id: 'task:t-2', kind: 'task', title: GOAL_TITLE, state: 'blocked', blockedReason: 'capability_missing', waitsOn: 'tools.mail: not_connected' },
        { id: 'task:t-3', kind: 'task', title: 'Other', state: 'blocked', blockedReason: 'step_failed', waitsOn: 'Press Export' },
      ],
    },
    ...extra,
  };
}
const only = (patterns) => parts({
  memory: { at: T0, ok: false, reason: 'off' },
  goals: { at: T0, ok: true, items: [] },
  behaviour: { at: T0, ok: true, patterns: { at: T0, ok: true, windowDays: 7, checked: { tools: { ok: true }, lessons: { ok: true } }, patterns } },
});

// ── off, locked ──────────────────────────────────────────────────────────────

test('off: nothing is looked at, no table is made, no row is written', (t) => {
  for (const off of [{ master: false }, { own: false }]) {
    const { proposals, state, db } = setup(t, off);
    assert.deepEqual(proposals.review(parts()), { at: T0, ok: false, reason: 'off' });
    assert.deepEqual(proposals.list(), { at: T0, ok: false, reason: 'off' });
    assert.deepEqual(proposals.summary(), { at: T0, ok: false, reason: 'off' });
    assert.deepEqual(proposals.decide(1, 'accepted', { channel: 'typed' }), { at: T0, ok: false, reason: 'off' });
    assert.equal(state.dbCalls, 0);
    assert.equal(state.viewerCalls, 0);
    assert.deepEqual(presentTables(db), []);
  }
  // The storage switch alone off: the store refuses, and still nothing is made.
  const { proposals, db } = setup(t, { storage: false });
  assert.deepEqual(proposals.review(parts()), { at: T0, ok: false, reason: 'off' });
  assert.deepEqual(proposals.list(), { at: T0, ok: false, reason: 'off' });
  assert.deepEqual(presentTables(db), []);
});

test('the switch is one of the config file\'s own keys, on with the master unless set to false', () => {
  assert.equal(SUB_SWITCHES.proposals, SWITCH);
});

test('locked: nothing runs, nothing is read', (t) => {
  const { proposals, state, db } = setup(t, { locked: true });
  for (const answer of [proposals.review(parts()), proposals.list(), proposals.summary(), proposals.decide(1, 'accepted', { channel: 'typed' }), proposals.remove(1, { channel: 'typed' })]) {
    assert.deepEqual(answer, { at: T0, ok: false, reason: 'locked' });
  }
  assert.equal(state.dbCalls, 0);
  assert.equal(state.viewerCalls, 0);
  assert.deepEqual(presentTables(db), []);
  // No lock reader at all counts as locked.
  const blind = createProposals({ getConfig: () => true, store: {}, viewer: () => null, allowed: () => true });
  assert.equal(blind.list().reason, 'locked');
});

// ── the rules ────────────────────────────────────────────────────────────────

test('rules: each finding is kept with its numbers and the rows they came from', (t) => {
  const { proposals } = setup(t);
  const done = proposals.review(parts());
  assert.equal(done.ok, true);
  assert.equal(done.found, 5);
  assert.deepEqual(done.added.map((a) => [a.kind, a.subject]), [
    ['tool_failing', 'send_mail'], ['lesson_repeated', 'open_app:timeout'], ['memory_stale', 'stale'], ['memory_conflicts', 'conflicts'], ['capability_missing', 'tools.mail'],
  ]);
  assert.deepEqual(done.skipped, []);
  assert.deepEqual(done.checked, { tools: { ok: true }, lessons: { ok: true }, stale: { ok: true }, conflicts: { ok: true }, capabilities: { ok: true } });

  const listed = proposals.list();
  assert.equal(listed.ok, true);
  assert.equal(listed.total, 5);
  const by = Object.fromEntries(listed.items.map((p) => [p.kind, p]));
  assert.deepEqual(Object.keys(by).sort(), [...KINDS].sort());
  for (const p of listed.items) {
    assert.equal(p.state, 'open');
    assert.ok(PLACES.includes(p.place));
    assert.ok(p.evidence.rows.length >= 1, p.kind);
    assert.equal(p.evidence.readAt, T0);
    assert.deepEqual(p.history, [{ at: T0, state: 'open', by: 'system' }]);
  }
  assert.equal(by.tool_failing.seen, 'send_mail failed 6 of 14 calls in the last 7 days (42.9 %).');
  assert.deepEqual(by.tool_failing.evidence.rows, [{ source: 'tool-stats', tool: 'send_mail', calls: 14, errors: 6, failRatePct: 42.9, windowDays: 7 }]);
  assert.deepEqual(by.lesson_repeated.evidence.rows, [{ source: 'lessons', tool: 'open_app', failure: 'timeout', times: 3, firstAt: T0 - DAY, lastAt: T0, windowDays: 7 }]);
  assert.equal(by.memory_stale.title, '12 unconfirmed memories were not used for 90 days');
  assert.deepEqual(by.memory_stale.evidence.rows, [{ source: 'memory-report', list: 'stale', count: 12, days: 90, atLeast: STALE_MIN }]);
  assert.equal(by.memory_conflicts.title, '4 memory conflicts are waiting');
  assert.deepEqual(by.memory_conflicts.evidence.rows, [{ source: 'memory-report', list: 'conflicts', count: 4, memories: 9, truncated: false }]);
  assert.equal(by.capability_missing.place, 'connections');
  assert.deepEqual(by.capability_missing.evidence.rows, [
    { source: 'capabilities', capability: 'tools.mail', available: false, reason: 'not_connected', waiting: 2 },
    { source: 'goals', goal: 'workflow:wf-1', state: 'blocked', blockedReason: 'capability_missing' },
    { source: 'goals', goal: 'task:t-2', state: 'blocked', blockedReason: 'capability_missing' },
  ]);
  assert.deepEqual(proposals.summary().items.map((p) => Object.keys(p)), Array(5).fill(['id', 'kind', 'subject', 'title', 'place', 'ts', 'stillFound', 'checkedAt']));
  assert.equal(proposals.summary().open, 5);
});

test('rules: nothing recorded is an empty list that was read, not a refusal', (t) => {
  const { proposals } = setup(t);
  assert.deepEqual(proposals.list(), { at: T0, ok: true, total: 0, items: [] });
  assert.deepEqual(proposals.summary(), { at: T0, ok: true, open: 0, items: [] });
});

test('rules: a missing number or an unread source makes no proposal, and never a guessed one', (t) => {
  const { proposals } = setup(t);
  const none = (p) => proposals.candidates(p).candidates;
  // Under the first values.
  assert.deepEqual(none(parts({ behaviour: { at: T0, ok: true, patterns: { at: T0, ok: true, windowDays: 7, checked: { tools: { ok: true }, lessons: { ok: true } }, patterns: [] } }, goals: { at: T0, ok: true, items: [] }, memory: { stale: { ok: true, days: 90, count: STALE_MIN - 1 }, conflicts: { ok: true, count: 0, memories: 0 } } })), []);
  // Numbers missing, not finite, or impossible.
  for (const bad of [{ calls: undefined }, { errors: null }, { calls: NaN }, { calls: 0 }, { errors: 20 }, { subject: '' }, { subject: 7n }]) {
    assert.deepEqual(none(only([toolPattern('send_mail', bad)])), [], JSON.stringify(Object.keys(bad)));
  }
  // The window is not said: the counts mean nothing.
  const noWindow = only([toolPattern('send_mail')]);
  delete noWindow.behaviour.patterns.windowDays;
  assert.deepEqual(none(noWindow), []);
  // The rule's own source was not read.
  const unreadTools = only([toolPattern('send_mail')]);
  unreadTools.behaviour.patterns.checked.tools = { ok: false, reason: 'not_measured' };
  assert.deepEqual(proposals.candidates(unreadTools).checked.tools, { ok: false, reason: 'not_measured' });
  assert.deepEqual(none(unreadTools), []);
  // Parts that were not read say why; nothing is found in them.
  const dark = proposals.candidates({ at: T0, ok: true, behaviour: { at: T0, ok: false, reason: 'not_allowed' }, memory: { at: T0, ok: false, reason: 'off' }, goals: { at: T0, ok: false, reason: 'timeout' } });
  assert.deepEqual(dark.candidates, []);
  assert.deepEqual(dark.checked, { tools: { ok: false, reason: 'not_allowed' }, lessons: { ok: false, reason: 'not_allowed' }, stale: { ok: false, reason: 'off' }, conflicts: { ok: false, reason: 'off' }, capabilities: { ok: false, reason: 'timeout' } });
  assert.deepEqual(proposals.candidates(null), { candidates: [], checked: { tools: { ok: false, reason: 'not_measured' }, lessons: { ok: false, reason: 'not_measured' }, stale: { ok: false, reason: 'not_measured' }, conflicts: { ok: false, reason: 'not_measured' }, capabilities: { ok: false, reason: 'not_measured' } } });
  // The whole read was refused: no review.
  assert.deepEqual(proposals.review({ at: T0, ok: false, reason: 'off' }), { at: T0, ok: false, reason: 'off' });
  assert.deepEqual(proposals.review(undefined), { at: T0, ok: false, reason: 'not_measured' });
  // A stale list that failed while the conflicts list was read: one rule looks, the other says why not.
  const half = proposals.candidates(parts({ memory: { at: T0, ok: false, reason: 'error', stale: { at: T0, ok: false, reason: 'error' }, conflicts: { at: T0, ok: true, count: 1 } } }));
  assert.deepEqual(half.checked.stale, { ok: false, reason: 'error' });
  assert.deepEqual(half.candidates.filter((c) => c.kind.startsWith('memory')).map((c) => [c.kind, c.title, c.seen]), [['memory_conflicts', '1 memory conflict is waiting', '1 subject(s) have live memories that say different things.']]);
});

test('rules: a permission, a key, a rule, People or local-only is never the subject of a proposal', (t) => {
  const { proposals } = setup(t);
  // The reasons a proposal may be made for are a fixed list, and it holds none of the forbidden ones.
  assert.deepEqual(Object.keys(FIXABLE_REASONS).sort(), ['lite_mode', 'model_limit', 'needs_dependency', 'not_connected', 'switched_off']);
  assert.ok(Object.isFrozen(FIXABLE_REASONS));
  assert.deepEqual([...PLACES], ['tools', 'memory', 'connections', 'brain', 'settings', 'none']);
  assert.ok(Object.isFrozen(PLACES));
  for (const fix of Object.values(FIXABLE_REASONS)) assert.ok(PLACES.includes(fix.place));
  const forbidden = [REASONS.NEEDS_KEY, REASONS.NEEDS_PERMISSION, REASONS.NOT_ALLOWED, REASONS.RULE_DENIES, REASONS.LOCAL_ONLY, REASONS.NEEDS_SIGN_IN, REASONS.NOT_ON_THIS_OS, REASONS.NOT_BUILT, REASONS.NOT_PROVIDED, REASONS.OTHER];
  for (const reason of Object.values(REASONS)) assert.equal(Object.prototype.hasOwnProperty.call(FIXABLE_REASONS, reason), !forbidden.includes(reason), reason);
  const blockedBy = (reason, registry = true) => proposals.candidates(parts({
    behaviour: { at: T0, ok: false, reason: 'off' },
    memory: { at: T0, ok: false, reason: 'off' },
    capabilities: registry ? { at: T0, ok: true, items: [{ id: 'permission.run_command', available: false, reason }] } : { at: T0, ok: false, reason: 'error' },
    goals: { at: T0, ok: true, items: [{ id: 'task:t-9', kind: 'task', state: 'blocked', blockedReason: 'capability_missing', waitsOn: `permission.run_command: ${reason}` }] },
  })).candidates;
  for (const reason of forbidden) {
    assert.deepEqual(blockedBy(reason), [], reason);
    assert.deepEqual(blockedBy(reason, false), [], `${reason}, registry not read`);
  }
  // A reason a person can settle is proposed, from the goal's own note when the registry was not read.
  assert.deepEqual(blockedBy('switched_off', false).map((c) => [c.kind, c.subject, c.place, c.rows[0].source]), [['capability_missing', 'permission.run_command', 'settings', 'goals']]);
  // The registry is believed over the note: the capability is back, or was not read for this id.
  const back = proposals.candidates(parts({ capabilities: { at: T0, ok: true, items: [{ id: 'tools.mail', available: true }] } })).candidates;
  assert.equal(back.some((c) => c.kind === 'capability_missing'), false);
  const unknown = proposals.candidates(parts({ capabilities: { at: T0, ok: true, items: [{ id: 'tools.mail', available: null, reason: 'not_measured' }] } })).candidates;
  assert.equal(unknown.some((c) => c.kind === 'capability_missing'), false);
  // A note that is not "<id>: <reason>" is not read as one.
  const odd = proposals.candidates(parts({ capabilities: { at: T0, ok: false, reason: 'off' }, goals: { at: T0, ok: true, items: [{ id: 'task:t-1', state: 'blocked', blockedReason: 'capability_missing', waitsOn: 'please give me the password: not_connected' }] } })).candidates;
  assert.equal(odd.some((c) => c.kind === 'capability_missing'), false);
});

test('what is kept: never a task title or the words of a memory, and a key-shaped text is redacted', (t) => {
  const { proposals, rows, db } = setup(t);
  assert.equal(proposals.review(parts()).added.length, 5);
  const given = parts();
  given.behaviour.patterns.patterns.push(toolPattern(`upload ${KEY}`));
  assert.deepEqual(proposals.review(given).added.map((a) => a.subject), ['upload <anthropic-key>']);
  const dump = JSON.stringify(TABLES.map((table) => db.prepare(`select * from ${table}`).all()));
  assert.equal(dump.includes(GOAL_TITLE), false);
  assert.equal(dump.includes(MEMORY_WORDS), false);
  assert.equal(dump.includes(KEY), false);
  assert.equal(dump.includes('drink'), false); // a conflict's subject
  const keyed = rows().find((r) => r.title.includes('upload'));
  assert.equal(keyed.title, 'A tool keeps failing: upload <anthropic-key>');
  // The redacted subject is still the same finding the next time: no second record.
  const again = proposals.review(given);
  assert.deepEqual(again.added, []);
  assert.equal(again.skipped.every((s) => s.why === 'already_open'), true);
  assert.equal(JSON.stringify(proposals.list()).includes(KEY), false);
});

// ── no repeats, no flood ─────────────────────────────────────────────────────

test('deduplicated: one record per finding while open, quiet after a decision, again after the quiet time', (t) => {
  const { proposals, state, rows } = setup(t);
  const given = only([toolPattern('send_mail')]);
  assert.equal(proposals.review(given).added.length, 1);
  state.now += DAY;
  assert.deepEqual(proposals.review(given).skipped, [{ kind: 'tool_failing', subject: 'send_mail', why: 'already_open' }]);
  assert.equal(rows().length, 1);

  for (const decision of DECISIONS) {
    const id = rows().at(-1).id;
    assert.equal(proposals.decide(id, decision, { channel: 'typed' }).ok, true);
    const decidedAt = state.now;
    state.now = decidedAt + QUIET_MS - 1;
    assert.deepEqual(proposals.review(given).skipped, [{ kind: 'tool_failing', subject: 'send_mail', why: 'decided_recently' }], decision);
    state.now = decidedAt + QUIET_MS;
    assert.equal(proposals.review(given).added.length, 1, decision);
  }
  assert.deepEqual(rows().map((r) => r.state), ['approved', 'rejected', 'proposed']);
  // Another tool is another finding.
  assert.equal(proposals.review(only([toolPattern('send_mail'), toolPattern('read_file')])).added.length, 1);
});

test('capped: a few new ones per review and a fixed number open at a time', (t) => {
  const { proposals, state, rows } = setup(t);
  const many = only(Array.from({ length: 30 }, (_, i) => toolPattern(`tool_${i}`)));
  const first = proposals.review(many);
  assert.equal(first.found, 30);
  assert.equal(first.added.length, MAX_NEW_PER_RUN);
  assert.equal(first.skipped.filter((s) => s.why === 'too_many_new').length, 30 - MAX_NEW_PER_RUN);
  for (let i = 1; i < MAX_OPEN / MAX_NEW_PER_RUN; i += 1) { state.now += 1000; assert.equal(proposals.review(many).added.length, MAX_NEW_PER_RUN); }
  assert.equal(rows().length, MAX_OPEN);
  state.now += 1000;
  const full = proposals.review(many);
  assert.deepEqual(full.added, []);
  assert.equal(full.skipped.filter((s) => s.why === 'too_many_open').length, 30 - MAX_OPEN);
  assert.equal(rows().length, MAX_OPEN);
  // A person settles one: room for one more.
  assert.equal(proposals.decide(rows()[0].id, 'dismissed', { channel: 'typed' }).ok, true);
  assert.equal(proposals.review(many).added.length, 1);
  assert.equal(proposals.summary().open, MAX_OPEN);
});

// ── a person decides, and that is all that happens ───────────────────────────

test('decide: only a person at the screen, and accepting changes nothing but the record', (t) => {
  const { proposals, state, rows, db, store } = setup(t);
  proposals.review(only([toolPattern('send_mail')]));
  const id = rows()[0].id;
  const before = () => JSON.stringify([
    db.prepare("select name from sqlite_master where type = 'table' order by name").all(),
    ...TABLES.filter((x) => x !== 'self_proposals' && x !== 'self_events').map((x) => db.prepare(`select * from ${x}`).all()),
    db.prepare('select count(*) as n from memories').get(),
    db.pragma('user_version', { simple: true }),
  ]);
  const untouched = before();

  // Not the brain: a voice or tool channel, or no channel at all, is refused.
  for (const channel of ['voice', 'engine', undefined]) assert.deepEqual(proposals.decide(id, 'accepted', { channel }), { at: T0, ok: false, reason: 'not_allowed' });
  assert.deepEqual(proposals.decide(id, 'done', { channel: 'typed' }), { at: T0, ok: false, reason: 'invalid' });
  assert.deepEqual(proposals.decide('1', 'accepted', { channel: 'typed' }), { at: T0, ok: false, reason: 'invalid' });
  assert.deepEqual(proposals.decide(99, 'accepted', { channel: 'typed' }), { at: T0, ok: false, reason: 'not_found' });
  // The store itself refuses the system as the one who accepts.
  assert.equal(store.updateProposal(id, { state: 'approved', by: 'system' }).reason, 'invalid');
  assert.equal(store.updateProposal(id, { state: 'approved' }).reason, 'invalid');
  assert.equal(rows()[0].state, 'proposed');

  state.now += 5000;
  assert.deepEqual(proposals.decide(id, 'accepted', { channel: 'typed' }), { at: T0 + 5000, ok: true, id, state: 'accepted', applied: false });
  const row = rows()[0];
  assert.equal(row.state, 'approved');
  assert.deepEqual(JSON.parse(row.history), [{ at: T0, state: 'proposed', by: 'system' }, { at: T0 + 5000, state: 'approved', by: 'user' }]);
  // Nothing was applied: no old value, no result, no other table and no schema version changed.
  assert.deepEqual([row.old_value, row.after_value, row.helped], [null, null, null]);
  assert.deepEqual(JSON.parse(row.change), { type: 'pointer', place: 'tools' });
  assert.equal(before(), untouched);
  assert.deepEqual(rows('self_events').map((e) => [e.kind, e.actor, JSON.parse(e.detail)]), [['proposal_accepted', 'user', { id, proposal: 'tool_failing' }]]);
  assert.deepEqual(proposals.list({ state: 'accepted' }).items.map((p) => [p.id, p.state, p.history.at(-1)]), [[id, 'accepted', { at: T0 + 5000, state: 'accepted', by: 'user' }]]);
  assert.deepEqual(proposals.list({ state: 'open' }).items, []);
  assert.equal(proposals.list({ state: 'done' }).reason, 'invalid');
  // The person may still dismiss what they accepted (store.js PROPOSAL_MOVES); a dismissal is final.
  assert.deepEqual(proposals.decide(id, 'accepted', { channel: 'typed' }), { at: T0 + 5000, ok: false, reason: 'bad_transition', from: 'accepted' });
  assert.equal(proposals.decide(id, 'dismissed', { channel: 'typed' }).ok, true);
  assert.deepEqual(proposals.decide(id, 'accepted', { channel: 'typed' }), { at: T0 + 5000, ok: false, reason: 'bad_transition', from: 'dismissed' });
  assert.equal(before(), untouched);
});

test('the file can do nothing but keep records: it requires only read-guard and calls no setting, file or command', () => {
  const source = fs.readFileSync(FILE, 'utf8');
  assert.deepEqual([...source.matchAll(/require\(([^)]*)\)/g)].map((m) => m[1]), ["'./read-guard'"]);
  for (const banned of [/child_process/, /\bfs\b/, /config\.set/i, /setEnabled/, /setConfig/, /ipcMain/, /process\.platform/, /fetch\(/, /\beval\b/, /new Function/]) assert.equal(banned.test(source), false, String(banned));
  // The store's writers it calls: a new record, a state, the mark of a second look, an audit row, the user's delete.
  assert.deepEqual([...new Set([...source.matchAll(/store\.(\w+)\(/g)].map((m) => m[1]))].sort(), ['deleteProposal', 'get', 'insertProposal', 'list', 'noteProposalCheck', 'recordEvent', 'updateProposal']);
  assert.deepEqual({ ...STATES }, { open: 'proposed', accepted: 'approved', dismissed: 'rejected' });
});

// ── People ───────────────────────────────────────────────────────────────────

test('People: only the Owner or an Admin; a person\'s own findings are not another person\'s', (t) => {
  const owner = { peopleOn: true, role: 'owner', profileId: 'p-owner' };
  const admin = { peopleOn: true, role: 'admin', profileId: 'p-admin' };
  const { proposals, state, rows } = setup(t, { who: owner });
  proposals.review(parts(), { profileId: 'p-owner' });
  assert.deepEqual(rows().map((r) => [r.kind, r.profile_id]), [
    ['tool_failing', ''], ['lesson_repeated', ''], ['memory_stale', 'p-owner'], ['memory_conflicts', 'p-owner'], ['capability_missing', 'p-owner'],
  ]);
  assert.equal(proposals.list().items.length, 5);
  assert.deepEqual(proposals.list().items.map((p) => p.personal).sort(), [false, false, true, true, true]);
  const memoryId = rows().find((r) => r.kind === 'memory_stale').id;
  const toolId = rows().find((r) => r.kind === 'tool_failing').id;

  // The Admin sees the device's findings, not the Owner's own, and cannot decide on or delete those.
  state.who = admin;
  assert.deepEqual(proposals.list().items.map((p) => p.kind).sort(), ['lesson_repeated', 'tool_failing']);
  assert.equal(proposals.summary({ profileId: 'p-admin' }).open, 2);
  assert.deepEqual(proposals.decide(memoryId, 'dismissed', { channel: 'typed' }), { at: T0, ok: false, reason: 'not_found' });
  assert.deepEqual(proposals.remove(memoryId, { channel: 'typed' }), { at: T0, ok: false, reason: 'not_found' });
  assert.equal(proposals.decide(toolId, 'dismissed', { channel: 'typed' }).ok, true);
  // The Admin's own memory is its own finding: the Owner's record is no repeat of it.
  assert.deepEqual(proposals.review(parts(), { profileId: 'p-admin' }).added.map((a) => a.kind), ['memory_stale', 'memory_conflicts', 'capability_missing']);

  // Anybody else, and People that cannot be read, get nothing and change nothing.
  for (const who of [{ peopleOn: true, role: 'member', profileId: 'p-m' }, { peopleOn: true, role: 'guest', profileId: null }, null, () => { throw new Error('store fault'); }]) {
    state.who = who;
    assert.deepEqual(proposals.list(), { at: T0, ok: false, reason: 'not_allowed' });
    assert.deepEqual(proposals.decide(memoryId, 'accepted', { channel: 'typed' }), { at: T0, ok: false, reason: 'not_allowed' });
    assert.deepEqual(proposals.remove(memoryId, { channel: 'typed' }), { at: T0, ok: false, reason: 'not_allowed' });
  }
  assert.equal(rows().find((r) => r.id === memoryId).state, 'proposed');
  // The question is asked on the channel it came from.
  const seen = [];
  state.who = (channel) => { seen.push(channel); return owner; };
  proposals.list({ channel: 'voice' });
  proposals.list({ channel: 'typed' });
  proposals.list({});
  assert.deepEqual(seen, ['voice', 'typed', 'typed']);
});

// ── the user's delete ────────────────────────────────────────────────────────

test('remove: the person\'s own delete, at the screen, also after the feature was switched off', (t) => {
  const { proposals, state, rows } = setup(t);
  proposals.review(only([toolPattern('send_mail'), toolPattern('read_file')]));
  const [a, b] = rows().map((r) => r.id);
  assert.deepEqual(proposals.remove(a, { channel: 'voice' }), { at: T0, ok: false, reason: 'not_allowed' });
  assert.deepEqual(proposals.remove(0, { channel: 'typed' }), { at: T0, ok: false, reason: 'invalid' });
  assert.deepEqual(proposals.remove(a, { channel: 'typed' }), { at: T0, ok: true, id: a, deleted: 1, recorded: true });
  assert.deepEqual(proposals.remove(a, { channel: 'typed' }), { at: T0, ok: false, reason: 'not_found' });
  assert.deepEqual(rows('self_events').map((e) => e.kind), ['proposal_deleted']);
  state.master = false;
  assert.deepEqual(proposals.remove(b, { channel: 'typed' }), { at: T0, ok: true, id: b, deleted: 1, recorded: false });
  assert.equal(rows().length, 0);
  assert.equal(rows('self_events').length, 1); // off: no audit row
});

test('a store that fails is an answer, never a throw', (t) => {
  const { state } = setup(t);
  const broken = createProposals({
    getConfig: () => true,
    store: { list: () => { throw new Error(`boom ${KEY}`); }, insertProposal: () => ({ ok: false, reason: 'error' }), get: () => { throw new Error('boom'); }, deleteProposal: () => { throw new Error('boom'); } },
    viewer: () => ({ peopleOn: false, role: null, profileId: null }),
    allowed: () => true,
    isLocked: () => false,
    now: () => T0,
    log: { warn: (line) => state.warnings.push(line) },
  });
  assert.deepEqual(broken.review(only([toolPattern('send_mail')])), { at: T0, ok: false, reason: 'error' });
  assert.deepEqual(broken.list(), { at: T0, ok: false, reason: 'error' });
  assert.deepEqual(broken.summary(), { at: T0, ok: false, reason: 'error' });
  assert.deepEqual(broken.decide(1, 'accepted', { channel: 'typed' }), { at: T0, ok: false, reason: 'error' });
  assert.deepEqual(broken.remove(1, { channel: 'typed' }), { at: T0, ok: false, reason: 'error' });
  assert.equal(state.warnings.length, 5);
});

// ── review fix: an open proposal says whether it is still true ───────────────

test('an open proposal is looked at again on every review: still found, changed, or no longer found', (t) => {
  const { proposals, state, rows } = setup(t);
  const first = proposals.review(parts());
  assert.deepEqual([first.added.length, first.rechecked], [5, 0]);
  // Written, and no review has looked again: that is said, not assumed.
  for (const p of proposals.list().items) {
    assert.deepEqual([p.stillFound, p.stillFoundReason, p.checkedAt, p.seenNow], [null, 'not_rechecked', null, null], p.kind);
  }

  // A day later: the conflicts are settled, the tool recovered, the capability is back; the stale list grew.
  state.now = T0 + DAY;
  const later = parts({
    capabilities: { at: state.now, ok: true, items: [{ id: 'tools.mail', group: 'tools', available: true }] },
    memory: {
      at: state.now, ok: true,
      stale: { at: state.now, ok: true, rule: 'unconfirmed_guess_idle', days: 90, count: 15, items: [] },
      conflicts: { at: state.now, ok: true, count: 0, memories: 0, truncated: false, groups: [] },
    },
    behaviour: { at: state.now, ok: true, patterns: { at: state.now, ok: true, windowDays: 7, checked: { tools: { ok: true }, lessons: { ok: true } }, patterns: [{ rule: 'lesson_repeated', subject: 'open_app:timeout', tool: 'open_app', kind: 'timeout', count: 3, first: T0 - DAY, last: T0 }] } },
  });
  const second = proposals.review(later);
  assert.deepEqual([second.ok, second.added.length, second.rechecked], [true, 0, 5]);
  const by = Object.fromEntries(proposals.list().items.map((p) => [p.kind, p]));
  for (const gone of ['memory_conflicts', 'tool_failing', 'capability_missing']) {
    assert.deepEqual([by[gone].state, by[gone].stillFound, by[gone].checkedAt, by[gone].seenNow, 'stillFoundReason' in by[gone]], ['open', false, state.now, null, false], gone);
  }
  // The title and what was seen stay as they were written: a record of then.
  assert.equal(by.memory_conflicts.title, '4 memory conflicts are waiting');
  // Still found, same numbers: no second sentence. Still found, other numbers: what it says now.
  assert.deepEqual([by.lesson_repeated.stillFound, by.lesson_repeated.checkedAt, by.lesson_repeated.seenNow], [true, state.now, null]);
  assert.deepEqual([by.memory_stale.stillFound, by.memory_stale.seenNow], [true, '15 memories are guesses nobody confirmed, and none of them was stored, mentioned or used in the last 90 days.']);
  assert.match(by.memory_stale.seen, /^12 memories/);
  // Only a mark: no state moved, no "updated" time, and the moves a person made are the whole history.
  for (const r of rows()) assert.deepEqual([r.state, r.updated_at], ['proposed', T0]);
  for (const p of proposals.list().items) assert.deepEqual(p.history, [{ at: T0, state: 'open', by: 'system' }]);
  // The summary the snapshot keeps says it too.
  assert.deepEqual(proposals.summary().items.map((p) => [p.kind, p.stillFound]).sort(), [['capability_missing', false], ['lesson_repeated', true], ['memory_conflicts', false], ['memory_stale', true], ['tool_failing', false]]);

  // Found again later: the mark turns back, and there is still one mark per record.
  state.now = T0 + 2 * DAY;
  assert.equal(proposals.review(parts()).rechecked, 5);
  assert.equal(proposals.list().items.every((p) => p.stillFound === true && p.checkedAt === state.now), true);
  for (const r of rows()) assert.equal(JSON.parse(r.history).filter((h) => h.check).length, 1);
  assert.equal(rows().length, 5);
});

test('a source that was not read says nothing about an open proposal', (t) => {
  const { proposals, state } = setup(t);
  proposals.review(parts());
  state.now = T0 + DAY;
  // Memory was not read and the tool statistics were not read: those proposals keep "not re-checked".
  const blind = parts({
    memory: { at: state.now, ok: false, reason: 'error' },
    behaviour: { at: state.now, ok: true, patterns: { at: state.now, ok: true, windowDays: 7, checked: { tools: { ok: false, reason: 'not_measured' }, lessons: { ok: true } }, patterns: [] } },
  });
  const done = proposals.review(blind);
  assert.equal(done.rechecked, 2); // the repeated lesson (gone) and the missing capability (still there)
  const by = Object.fromEntries(proposals.list().items.map((p) => [p.kind, p]));
  for (const kind of ['memory_stale', 'memory_conflicts', 'tool_failing']) assert.deepEqual([by[kind].stillFound, by[kind].stillFoundReason], [null, 'not_rechecked'], kind);
  assert.equal(by.lesson_repeated.stillFound, false);
  assert.equal(by.capability_missing.stillFound, true);
  // A decided proposal is not looked at again.
  assert.equal(proposals.decide(by.lesson_repeated.id, 'dismissed', { channel: 'typed' }).ok, true);
  state.now = T0 + 2 * DAY;
  assert.equal(proposals.review(blind).rechecked, 1);
});

test('the mark is the loop\'s own and changes nothing else: off and locked write none', (t) => {
  const { proposals, state, store, rows } = setup(t);
  proposals.review(parts());
  const before = JSON.stringify(rows());
  state.now = T0 + DAY;
  state.locked = true;
  assert.equal(proposals.review(parts()).reason, 'locked');
  state.locked = false;
  state.own = false;
  assert.equal(proposals.review(parts()).reason, 'off');
  assert.equal(JSON.stringify(rows()), before);
  state.own = true;
  // The store's own check: only true or false, only a row that exists, nothing while storage is off.
  assert.equal(store.noteProposalCheck(1, { found: 'yes' }).reason, 'invalid');
  assert.equal(store.noteProposalCheck(1, { found: true, state: 'approved' }).reason, 'invalid');
  assert.equal(store.noteProposalCheck(999, { found: true }).reason, 'not_found');
  state.storage = false;
  assert.equal(store.noteProposalCheck(1, { found: true }).reason, 'off');
  assert.equal(JSON.stringify(rows()), before);
});

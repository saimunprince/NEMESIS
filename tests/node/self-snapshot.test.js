'use strict';

// Self-awareness SW-11: electron/services/self/snapshot.js. The real store and schema (node:sqlite
// through _memory-sqlite-shim.js) and the real proposals.js, with fake parts, a fake wall clock, a
// fake monotonic clock and timers that only run by hand. The last test builds one snapshot through
// the real createSelf (index.js) with fake sources and the machine's own clock, and reports how
// long it took: a number of this fake setup, not of the running app.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { migrate } = require('../../electron/services/memory/schema');
const { presentTables, TABLES } = require('../../electron/services/self/tables');
const { createSelfStore, RETENTION_MS, SNAPSHOT_MIN_GAP_MS, SNAPSHOT_SCHEMA_VERSION } = require('../../electron/services/self/store');
const { createSelfConfig, FILE_NAME, MASTER, SUB_SWITCHES } = require('../../electron/services/self/config');
const { createSelf } = require('../../electron/services/self');
const { createProposals, SWITCH: PROPOSALS_SWITCH } = require('../../electron/services/self/proposals');
const {
  createSnapshot, SWITCH, PARTS, GAP_MS, STOP_REST_MS, PRUNE_GAP_MS, MEMORY_ITEMS, GOAL_FIELDS, goalsForRecord,
} = require('../../electron/services/self/snapshot');

const DAY = 86400 * 1000;
const MIN = 60 * 1000;
const T0 = Date.UTC(2026, 11, 20, 12, 0, 0);
const KEY = 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWX';
const FILE = path.join(__dirname, '..', '..', 'electron', 'services', 'self', 'snapshot.js');
const GOAL_TITLE = 'Send the salary sheet to Rahim';
const READ_MS = 7.5; // what the fake monotonic clock moves during one read of the parts

const settle = () => new Promise((resolve) => setImmediate(resolve));

/** The six parts as index.js `snapshotParts()` hands them over. */
function parts(state) {
  const at = state.now;
  return {
    at,
    ok: true,
    identity: { at, ok: true, configured: { name: 'Nova' }, note: `seen ${KEY}` },
    environment: { at, ok: true, internet: { ok: false, reason: 'local_only' } },
    capabilities: { at, ok: true, items: [{ id: 'tools.mail', group: 'tools', available: false, reason: 'not_connected' }] },
    memory: { at, ok: false, reason: 'error', stale: { at, ok: true, days: 90, count: 12, rule: 'unconfirmed_guess_idle', items: [] }, conflicts: { at, ok: false, reason: 'error' } },
    behaviour: { at, ok: true, patterns: { at, ok: true, windowDays: 7, checked: { tools: { ok: true }, lessons: { ok: false, reason: 'not_measured' } }, patterns: [{ rule: 'tool_failing', subject: 'send_mail', calls: 14, errors: 6 }] } },
    goals: {
      at,
      ok: true,
      partial: false,
      unread: [],
      totals: { blocked: 1 },
      ownership: { checked: false, reason: 'not_measured', note: 'a long fixed sentence' },
      items: [{ id: 'workflow:wf-1', source: 'tasks', kind: 'workflow', title: GOAL_TITLE, state: 'blocked', verified: null, verifiedBy: null, priority: null, deadline: null, waitsOn: 'tools.mail: not_connected', blockedReason: 'capability_missing', nextStep: 'Write to Rahim', failure: null, updatedAt: at, profileId: null }],
    },
  };
}

function setup(t, { master = true, own = true, storage = true, locked = false, who = { peopleOn: false, role: null, profileId: null }, withProposals = true } = {}) {
  const db = new ShimDatabase(':memory:');
  migrate(db);
  t.after(() => db.close());
  const state = { now: T0, mono: 1000, master, own, storage, locked, who, dbCalls: 0, viewerCalls: 0, lockCalls: 0, reads: [], timers: [], warnings: [], during: null, give: null };
  let n = 0;
  const getConfig = (key) => (key === 'self.enabled' ? state.master : key === SWITCH || key === PROPOSALS_SWITCH ? state.own : undefined);
  const isLocked = () => { state.lockCalls += 1; return state.locked; };
  const viewer = (channel) => { state.viewerCalls += 1; return typeof state.who === 'function' ? state.who(channel) : state.who; };
  const allowed = (w) => Boolean(w) && (!w.peopleOn || w.role === 'owner' || w.role === 'admin');
  const log = { warn: (line) => state.warnings.push(line) };
  const store = createSelfStore({
    getDb: () => { state.dbCalls += 1; return db; },
    isEnabled: () => state.master && state.storage,
    getViewer: () => null, // as index.js outside its own calls: only system reads pass
    now: () => state.now,
    newId: () => { n += 1; return `uid-${n}`; },
  });
  const proposals = withProposals ? createProposals({ getConfig, store, viewer, allowed, isLocked, now: () => state.now, log }) : undefined;
  const snapshot = createSnapshot({
    getConfig,
    readParts: async (opts) => {
      state.reads.push(opts);
      state.mono += READ_MS;
      if (state.during) await state.during();
      return state.give ? state.give() : parts(state);
    },
    viewer,
    allowed,
    store,
    proposals,
    isLocked,
    now: () => state.now,
    clock: () => state.mono,
    timers: {
      setInterval: (fn, ms) => { const timer = { fn, ms, cleared: false }; state.timers.push(timer); return timer; },
      clearInterval: (timer) => { timer.cleared = true; },
    },
    log,
  });
  const live = () => state.timers.filter((timer) => !timer.cleared);
  const rows = (table = 'self_snapshots') => (presentTables(db).includes(table) ? db.prepare(`select * from ${table} order by id`).all() : []);
  return { db, state, store, proposals, snapshot, live, rows };
}

// ── costs nothing while off or locked ────────────────────────────────────────

test('off: no timer, no read, no person asked, no table; notify returns at once', async (t) => {
  for (const off of [{ master: false }, { own: false }]) {
    const { snapshot, state, live, db } = setup(t, off);
    assert.equal(snapshot.notify('run_ended'), false);
    assert.equal(snapshot.emergencyStop(), false);
    assert.deepEqual(await snapshot.take(), { at: T0, ok: false, reason: 'off' });
    assert.deepEqual(snapshot.latest(), { at: T0, ok: false, reason: 'off' });
    await settle();
    assert.deepEqual([state.reads.length, state.viewerCalls, state.lockCalls, state.dbCalls, state.timers.length, live().length], [0, 0, 0, 0, 0, 0]);
    assert.deepEqual(presentTables(db), []);
    assert.deepEqual(snapshot.stats(), {
      enabled: false, timer: false, dirty: false, running: false, runs: 0, lastAttemptAt: null, lastBuiltAt: null, lastStoredAt: null, lastPruneAt: null,
      lastReadMs: null, maxReadMs: null, lastStoreMs: null, lastReason: null,
    });
  }
  assert.equal(SUB_SWITCHES.snapshot, SWITCH);
});

test('switched off while the timer runs: the next tick removes the timer and drops the work', async (t) => {
  const { snapshot, state, live } = setup(t);
  assert.equal(snapshot.notify('run_ended'), true);
  await settle();
  assert.equal(state.reads.length, 1);
  assert.equal(live().length, 1);
  assert.equal(live()[0].ms, GAP_MS);
  snapshot.notify('task_changed'); // dirty, inside the gap
  state.master = false;
  live()[0].fn();
  await settle();
  assert.equal(live().length, 0);
  assert.equal(snapshot.stats().dirty, false);
  assert.equal(state.reads.length, 1);
});

test('locked: nothing is read or written; a tick only asks the lock', async (t) => {
  const { snapshot, state, live, db } = setup(t, { locked: true });
  assert.equal(snapshot.notify('run_ended'), true); // noted for later
  await settle();
  assert.deepEqual(await snapshot.take(), { at: T0, ok: false, reason: 'locked' });
  assert.deepEqual(snapshot.latest(), { at: T0, ok: false, reason: 'locked' });
  const before = state.lockCalls;
  state.now += GAP_MS;
  live()[0].fn();
  await settle();
  assert.equal(state.lockCalls, before + 1);
  assert.deepEqual([state.reads.length, state.viewerCalls, state.dbCalls], [0, 0, 0]);
  assert.deepEqual(presentTables(db), []);
  assert.equal(snapshot.stats().runs, 0);
  // Unlocked: the work that waited is done by the next tick.
  state.locked = false;
  state.now += GAP_MS;
  live()[0].fn();
  await settle();
  assert.equal(state.reads.length, 1);
  assert.equal(snapshot.stats().lastStoredAt, state.now);
  // No lock reader at all counts as locked.
  const blind = createSnapshot({ getConfig: () => true, readParts: async () => parts(state), viewer: () => ({ peopleOn: false }), allowed: () => true, store: {} });
  assert.equal((await blind.take()).reason, 'locked');
});

test('locked while the parts were being read: nothing is kept, and the work waits', async (t) => {
  const { snapshot, state, rows } = setup(t);
  state.during = async () => { state.locked = true; };
  snapshot.notify('run_ended');
  await settle();
  assert.equal(snapshot.stats().lastReason, 'locked');
  assert.equal(snapshot.stats().dirty, true);
  assert.deepEqual([rows().length, rows('self_proposals').length], [0, 0]);
});

// ── the loop: slow, and only when something changed ──────────────────────────

test('dirty only: a tick with nothing changed does nothing; events inside the gap wait for the timer', async (t) => {
  const { snapshot, state, live, rows } = setup(t);
  assert.equal(snapshot.stats().timer, false); // no event yet: no timer
  snapshot.notify('run_ended');
  await settle();
  assert.equal(state.reads.length, 1);
  assert.deepEqual(state.reads[0], { channel: 'typed', texts: false, limit: MEMORY_ITEMS });
  assert.equal(live().length, 1);
  assert.equal(rows().length, 1);
  assert.equal(rows()[0].cause, 'run_ended');

  // Nothing changed: ticks cost no read.
  for (let i = 0; i < 4; i += 1) { state.now += GAP_MS; live()[0].fn(); }
  await settle();
  assert.equal(state.reads.length, 1);

  // Many events inside the gap: one snapshot, at the next tick.
  state.now += GAP_MS;
  snapshot.notify('a');
  await settle();
  assert.equal(state.reads.length, 2);
  for (let i = 0; i < 20; i += 1) { state.now += 1000; snapshot.notify('tool_failed'); }
  await settle();
  assert.equal(state.reads.length, 2);
  assert.equal(snapshot.stats().dirty, true);
  assert.equal(live().length, 1); // still the one timer
  state.now += GAP_MS;
  live()[0].fn();
  await settle();
  assert.equal(state.reads.length, 3);
  assert.deepEqual(rows().map((r) => r.cause), ['run_ended', 'a', 'scheduled']);
  assert.equal(snapshot.stats().dirty, false);
  assert.equal(snapshot.stats().runs, 3);
  snapshot.stop();
  assert.equal(live().length, 0);
});

test('a second read while one is under way is refused, not queued', async (t) => {
  const { snapshot, state } = setup(t);
  let release;
  state.during = () => new Promise((resolve) => { release = resolve; });
  const first = snapshot.take();
  await settle();
  assert.deepEqual(await snapshot.take(), { at: T0, ok: false, reason: 'busy' });
  assert.equal(snapshot.notify('x'), true);
  release();
  assert.equal((await first).ok, true);
  assert.equal(state.reads.length, 1);
});

// ── the record ───────────────────────────────────────────────────────────────

test('on demand: one whole-state record of the six parts, what was not read named, the time measured', async (t) => {
  const { snapshot, state, rows, db } = setup(t);
  const got = await snapshot.take({ cause: 'page_opened' });
  assert.equal(got.ok, true);
  assert.deepEqual(got.stored, { ok: true, id: 1, schemaVersion: SNAPSHOT_SCHEMA_VERSION });
  const s = got.snapshot;
  assert.deepEqual(Object.keys(s), ['at', 'cause', 'parts', 'improving', 'review', 'unread', 'build']);
  assert.deepEqual(Object.keys(s.parts), [...PARTS]);
  assert.equal(s.cause, 'page_opened');
  for (const name of PARTS) assert.equal(s.parts[name].at, T0, name); // each part carries when it was read
  // A part that was not read stays not read, with its reason, and is named.
  assert.deepEqual([s.parts.memory.ok, s.parts.memory.reason], [false, 'error']);
  assert.deepEqual(s.unread, [{ part: 'memory', reason: 'error' }]);
  assert.deepEqual(s.parts.environment.internet, { ok: false, reason: 'local_only' });
  // What needs improving: the open proposals this very read led to.
  assert.equal(s.improving.ok, true);
  assert.equal(s.improving.open, 3);
  assert.deepEqual(s.improving.items.map((p) => p.kind).sort(), ['capability_missing', 'memory_stale', 'tool_failing']);
  assert.deepEqual(s.review, { at: T0, ok: true, found: 3, added: 3, skipped: 0, checked: { tools: { ok: true }, lessons: { ok: false, reason: 'not_measured' }, stale: { ok: true }, conflicts: { ok: false, reason: 'error' }, capabilities: { ok: true } } });
  // Measured with the monotonic clock, not the wall clock (which did not move).
  assert.deepEqual(s.build, { readMs: READ_MS });
  assert.equal(snapshot.stats().lastReadMs, READ_MS);
  assert.equal(snapshot.stats().maxReadMs, READ_MS);
  assert.equal(snapshot.stats().lastStoreMs, 0); // the fake clock stands still while the store writes
  assert.equal(snapshot.stats().lastReason, null);

  // The record keeps nothing the user wrote about a goal, and no key.
  assert.deepEqual(s.parts.goals.items, [{ id: 'workflow:wf-1', source: 'tasks', kind: 'workflow', state: 'blocked', verified: null, verifiedBy: null, priority: null, deadline: null, blockedReason: 'capability_missing', updatedAt: T0 }]);
  assert.deepEqual(Object.keys(s.parts.goals.items[0]), [...GOAL_FIELDS]);
  assert.deepEqual([s.parts.goals.texts, s.parts.goals.itemsLeftOut, s.parts.goals.totals], [false, 0, { blocked: 1 }]);
  assert.deepEqual(s.parts.goals.ownership, { checked: false, reason: 'not_measured' });
  const dump = JSON.stringify(TABLES.map((table) => db.prepare(`select * from ${table}`).all()));
  for (const secret of [GOAL_TITLE, 'Write to Rahim', KEY]) assert.equal(dump.includes(secret), false, secret);
  assert.equal(JSON.parse(rows()[0].data).parts.identity.note, 'seen <anthropic-key>');
  assert.equal(rows()[0].profile_id, '');

  // The newest kept record, as it was kept.
  const last = snapshot.latest();
  assert.deepEqual([last.ok, last.recorded, last.id, last.ts, last.cause, last.schemaVersion], [true, true, 1, T0, 'page_opened', SNAPSHOT_SCHEMA_VERSION]);
  assert.deepEqual(last.snapshot.unread, s.unread);
  assert.equal(JSON.stringify(last).includes(KEY), false);
});

test('nothing recorded is said as such; a part that is missing is "not_measured", never empty', async (t) => {
  const { snapshot, state } = setup(t, { withProposals: false });
  assert.deepEqual(snapshot.latest(), { at: T0, ok: true, recorded: false, snapshot: null });
  state.give = () => ({ at: T0, ok: true, identity: { at: T0, ok: true } });
  const got = await snapshot.take();
  assert.deepEqual(got.snapshot.parts.goals, { at: T0, ok: false, reason: 'not_measured' });
  assert.deepEqual(got.snapshot.unread.map((u) => u.part), ['environment', 'capabilities', 'memory', 'behaviour', 'goals', 'improving']);
  assert.deepEqual(got.snapshot.improving, { at: T0, ok: false, reason: 'not_measured' });
  assert.deepEqual(got.snapshot.review, { at: T0, ok: false, reason: 'not_measured' });
  // goalsForRecord leaves an unread part as it is, and says how many items it left out.
  assert.deepEqual(goalsForRecord({ at: 1, ok: false, reason: 'off' }), { at: 1, ok: false, reason: 'off' });
  assert.equal(goalsForRecord({ at: 1, ok: true, items: Array.from({ length: 60 }, (_, i) => ({ id: `task:${i}`, title: 'x' })) }).itemsLeftOut, 10);
});

test('a time the clock could not give is null with a reason, never 0', async (t) => {
  const { state, store } = setup(t);
  const snapshot = createSnapshot({
    getConfig: () => true, readParts: async () => parts(state), viewer: () => ({ peopleOn: false, role: null, profileId: null }), allowed: () => true, store, isLocked: () => false, now: () => state.now,
    clock: () => { throw new Error('no clock'); },
  });
  const got = await snapshot.take();
  assert.deepEqual(got.snapshot.build, { readMs: null, reason: 'not_measured' });
  assert.deepEqual([snapshot.stats().lastReadMs, snapshot.stats().maxReadMs, snapshot.stats().lastStoreMs], [null, null, null]);
});

test('at most one record of a profile in 15 minutes: the snapshot is still answered, and the timer keeps the work', async (t) => {
  const { snapshot, state, live, rows } = setup(t);
  assert.equal((await snapshot.take()).stored.ok, true);
  state.now += 5 * MIN;
  const second = await snapshot.take();
  assert.equal(second.ok, true);
  assert.equal(second.snapshot.at, T0 + 5 * MIN);
  assert.deepEqual(second.stored, { ok: false, reason: 'too_soon', nextAt: T0 + SNAPSHOT_MIN_GAP_MS });
  assert.equal(snapshot.stats().lastReason, 'not_stored:too_soon');
  assert.equal(snapshot.stats().dirty, false); // nothing changed: no work is left for the timer
  assert.equal(rows().length, 1);

  // A record kept before a restart (this run has made no attempt yet): the event's snapshot is
  // built, the store refuses it as too soon, and the work stays for the timer.
  const fresh = setup(t);
  assert.equal(fresh.store.insertSnapshot({ data: { earlier: true }, ts: T0 - 5 * MIN }).ok, true);
  fresh.snapshot.notify('run_ended');
  await settle();
  assert.equal(fresh.state.reads.length, 1);
  assert.equal(fresh.rows().length, 1);
  assert.equal(fresh.snapshot.stats().dirty, true);
  fresh.state.now += GAP_MS;
  fresh.live()[0].fn();
  await settle();
  assert.deepEqual(fresh.rows().map((r) => r.cause), ['', 'scheduled']);
  assert.equal(fresh.snapshot.stats().dirty, false);
  assert.equal(live().length, 0); // taken by hand only: this one never needed a timer
});

test('the storage switch off: the snapshot is built and answered, nothing is kept, no table is made', async (t) => {
  const { snapshot, db } = setup(t, { storage: false });
  const got = await snapshot.take();
  assert.equal(got.ok, true);
  assert.deepEqual(got.stored, { ok: false, reason: 'off' });
  assert.deepEqual(got.snapshot.improving, { at: T0, ok: false, reason: 'off' });
  assert.deepEqual(presentTables(db), []);
  assert.deepEqual(snapshot.latest(), { at: T0, ok: false, reason: 'off' });
});

test('the whole read refused or failed: nothing is kept and the reason is said', async (t) => {
  const { snapshot, state, rows } = setup(t);
  state.give = () => ({ at: T0, ok: false, reason: 'off' });
  assert.deepEqual(await snapshot.take(), { at: T0, ok: false, reason: 'off' });
  state.give = () => { throw new Error(`boom ${KEY}`); };
  assert.deepEqual(await snapshot.take(), { at: T0, ok: false, reason: 'error' });
  state.give = () => ({ at: T0, ok: true, identity: { at: T0, ok: true, big: 1n } }); // JSON cannot hold it
  assert.deepEqual(await snapshot.take(), { at: T0, ok: false, reason: 'error' });
  assert.equal(rows().length, 0);
  assert.equal(snapshot.stats().lastReason, 'error');
  assert.equal(snapshot.stats().running, false);
});

// ── retention ────────────────────────────────────────────────────────────────

test('retention: records past 30 days go when a new one is kept, at most once a day', async (t) => {
  const { snapshot, state, rows, store } = setup(t);
  assert.equal(RETENTION_MS.self_snapshots, 30 * DAY);
  assert.equal(store.insertSnapshot({ data: { old: true }, ts: T0 - 31 * DAY }).ok, true);
  assert.equal(store.insertSnapshot({ data: { kept: true }, ts: T0 - 29 * DAY }).ok, true);
  const first = await snapshot.take();
  assert.deepEqual(first.pruned.deleted.self_snapshots, 1);
  assert.deepEqual(rows().map((r) => r.ts), [T0 - 29 * DAY, T0]);
  assert.equal(snapshot.stats().lastPruneAt, T0);
  assert.deepEqual(rows('self_events').map((e) => e.kind), ['prune']);
  // Inside the day: no second retention run.
  state.now += PRUNE_GAP_MS - 1;
  assert.equal((await snapshot.take()).pruned, null);
  state.now += 1;
  state.now += GAP_MS;
  const later = await snapshot.take();
  assert.equal(later.pruned.ok, true);
  assert.equal(later.pruned.deleted.self_snapshots, 1); // the 29-day-old one is past 30 days now
  // Proposals are never pruned (kept until the user deletes them).
  state.now += 400 * DAY;
  const far = await snapshot.take();
  assert.equal(far.pruned.deleted.self_proposals, 0);
  assert.equal(rows('self_proposals').length > 0, true);
  assert.deepEqual(rows().map((r) => r.ts), [state.now]);
});

// ── the emergency stop ───────────────────────────────────────────────────────

test('emergency stop: the loop rests; events are only noted; a read under way keeps nothing', async (t) => {
  const { snapshot, state, live, rows } = setup(t);
  snapshot.notify('run_ended');
  await settle();
  assert.equal(rows().length, 1);
  state.now += GAP_MS;
  assert.equal(snapshot.emergencyStop(), true);
  assert.equal(snapshot.stats().dirty, false);
  snapshot.notify('task_changed');
  await settle();
  assert.deepEqual(await snapshot.take(), { at: state.now, ok: false, reason: 'stopped' });
  state.now += STOP_REST_MS - 1;
  live()[0].fn();
  await settle();
  assert.equal(state.reads.length, 1);
  // The rest is over: the event that was noted is picked up by the timer.
  state.now += 1;
  live()[0].fn();
  await settle();
  assert.equal(state.reads.length, 2);
  assert.equal(rows().length, 2);

  // Pressed while the parts are being read: the read ends, and no record and no proposal is written.
  const proposalsBefore = rows('self_proposals').length;
  state.now += GAP_MS;
  state.during = async () => { snapshot.emergencyStop(); };
  snapshot.notify('run_ended');
  await settle();
  assert.equal(state.reads.length, 3);
  assert.equal(rows().length, 2);
  assert.equal(rows('self_proposals').length, proposalsBefore);
  assert.equal(snapshot.stats().lastReason, 'stopped');
  assert.equal(snapshot.stats().dirty, false);
});

// ── People ───────────────────────────────────────────────────────────────────

test('People: only the Owner or an Admin, on the channel asked; each person\'s record is their own', async (t) => {
  const owner = { peopleOn: true, role: 'owner', profileId: 'p-owner' };
  const admin = { peopleOn: true, role: 'admin', profileId: 'p-admin' };
  const { snapshot, state, rows } = setup(t, { who: owner });
  assert.equal((await snapshot.take()).stored.ok, true);
  assert.equal(rows()[0].profile_id, 'p-owner');
  assert.deepEqual(rows('self_proposals').map((r) => [r.kind, r.profile_id]), [['tool_failing', ''], ['memory_stale', 'p-owner'], ['capability_missing', 'p-owner']]);

  // The Admin has no record yet, and is not shown the Owner's. Their own may be kept at once.
  state.who = admin;
  assert.deepEqual(snapshot.latest(), { at: T0, ok: true, recorded: false, snapshot: null });
  const mine = await snapshot.take();
  assert.equal(mine.stored.ok, true);
  assert.equal(snapshot.latest().id, mine.stored.id);
  assert.equal(mine.snapshot.improving.items.some((p) => p.kind === 'memory_stale' && p.id === 2), false);

  // Anybody else: nothing is read, by hand or by the loop, and the event stays noted.
  for (const who of [{ peopleOn: true, role: 'member', profileId: 'p-m' }, { peopleOn: true, role: 'guest', profileId: null }, null, () => { throw new Error('store fault'); }]) {
    state.who = who;
    const reads = state.reads.length;
    assert.deepEqual(await snapshot.take(), { at: state.now, ok: false, reason: 'not_allowed' });
    assert.deepEqual(snapshot.latest(), { at: state.now, ok: false, reason: 'not_allowed' });
    state.now += GAP_MS;
    snapshot.notify('run_ended');
    await settle();
    assert.equal(state.reads.length, reads);
    assert.equal(snapshot.stats().dirty, true);
  }
  assert.equal(rows().length, 2);

  const seen = [];
  state.who = (channel) => { seen.push(channel); return owner; };
  await snapshot.take({ channel: 'voice' });
  snapshot.latest({ channel: 'voice' });
  snapshot.latest();
  assert.deepEqual(seen.filter((c, i) => i === 0 || i >= seen.length - 2), ['voice', 'voice', 'typed']);
  assert.equal(state.reads.at(-1).channel, 'voice');
});

// ── what the file can do ─────────────────────────────────────────────────────

test('the file reads and keeps a record: it requires only read-guard, calls no model, command, file or setting', () => {
  const source = fs.readFileSync(FILE, 'utf8');
  assert.deepEqual([...source.matchAll(/require\(([^)]*)\)/g)].map((m) => m[1]), ["'./read-guard'"]);
  for (const banned of [/child_process/, /\bfs\b/, /config\.set/i, /setEnabled/, /setConfig/, /ipcMain/, /process\.platform/, /fetch\(/, /\beval\b/, /new Function/, /updateProposal|insertProposal|deleteProposal/]) assert.equal(banned.test(source), false, String(banned));
  assert.deepEqual([...new Set([...source.matchAll(/store\.(\w+)\(/g)].map((m) => m[1]))].sort(), ['insertSnapshot', 'list', 'prune']);
  assert.deepEqual([...new Set([...source.matchAll(/proposals\.(\w+)\(/g)].map((m) => m[1]))].sort(), ['review', 'summary']);
  assert.equal(GAP_MS, SNAPSHOT_MIN_GAP_MS);
});

// ── the real parts, and how long one snapshot takes here ─────────────────────

test('with the real createSelf and fake sources: one snapshot, and its measured time in this fake setup', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'self-snap-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, FILE_NAME);
  const db = new ShimDatabase(':memory:');
  migrate(db);
  t.after(() => db.close());
  const silent = { warn() {} };
  const state = { locked: false, calls: 0 };
  const counted = (fn) => (...args) => { state.calls += 1; return fn(...args); };
  const tools = Array.from({ length: 40 }, (_, i) => ({ name: `tool_${i}`, calls: 20, errors: i === 0 ? 9 : 1 }));
  const config = createSelfConfig({ file, log: silent });
  const self = createSelf({
    config,
    identity: () => null,
    sources: {
      identity: { assistantName: counted(() => 'Nova'), language: counted(() => 'en'), appVersion: counted(() => '1.2.3'), brain: counted(() => ({ provider: 'ollama', model: 'model-x', basis: 'config' })) },
      environment: { metrics: counted(async () => ({ at: Date.now(), cpu: { percent: 12, cores: 8 } })), database: counted(() => ({ enabled: true, ok: true, ready: true, paused: false })), localOnly: counted(() => true) },
      capabilities: { modelLimits: counted(() => ({ lite: false, seesImages: null })), localOnly: counted(() => true) },
      memory: { getMemory: counted(() => ({ ok: false, code: 'unavailable' })) },
      behaviour: { tasks: counted(() => [{ id: 't1', status: 'done', updated: Date.now() / 1000 }]), toolStats: { summary: counted(() => ({ calls: 800, errors: 48, tools })) } },
      goals: { tasks: counted(() => Array.from({ length: 30 }, (_, i) => ({ id: `t${i}`, agent: 'research', goal: `${GOAL_TITLE} ${i}`, status: 'running', updated: Date.now() / 1000 }))) },
    },
    getDb: () => db,
    isLocked: () => state.locked,
    log: silent,
    timers: { setInterval: () => ({}), clearInterval: () => {} },
  });
  const proposals = createProposals({ getConfig: config.get, store: self.store, viewer: self.viewer, allowed: self.allowed, isLocked: () => state.locked, log: silent });
  const snapshot = createSnapshot({
    getConfig: config.get, readParts: (opts) => self.snapshotParts(opts), viewer: self.viewer, allowed: self.allowed, store: self.store, proposals, isLocked: () => state.locked, log: silent,
    timers: { setInterval: () => ({}), clearInterval: () => {} },
  });

  // Off (a fresh install): no source is asked and the database is not touched.
  assert.equal(snapshot.notify('run_ended'), false);
  assert.equal((await snapshot.take()).reason, 'off');
  assert.equal(state.calls, 0);
  assert.deepEqual(presentTables(db), []);

  assert.equal(self.setEnabled(true).enabled, true);
  // Locked: still no source is asked.
  state.locked = true;
  assert.equal((await snapshot.take()).reason, 'locked');
  assert.equal(state.calls, 0);
  state.locked = false;

  const got = await snapshot.take({ cause: 'test' });
  assert.equal(got.ok, true);
  assert.equal(got.stored.ok, true);
  assert.equal(state.calls > 0, true);
  const s = got.snapshot;
  for (const name of ['identity', 'environment', 'capabilities', 'behaviour', 'goals']) assert.equal(s.parts[name].ok, true, `${name}: ${s.parts[name].reason}`);
  // The fake memory refuses: the record says so and guesses nothing.
  assert.equal(s.parts.memory.ok, false);
  assert.deepEqual(s.unread.map((u) => u.part), ['memory']);
  assert.equal(s.parts.goals.items.length, 30);
  assert.equal(JSON.stringify(s).includes(GOAL_TITLE), false);
  // The one tool that fails in 9 of 20 calls became one open proposal, with its numbers.
  assert.deepEqual(s.improving.items.map((p) => [p.kind, p.subject]), [['tool_failing', 'tool_0']]);
  assert.deepEqual(proposals.list().items[0].evidence.rows, [{ source: 'tool-stats', tool: 'tool_0', calls: 20, errors: 9, failRatePct: 45, windowDays: 7 }]);
  assert.equal(snapshot.latest().snapshot.build.readMs, s.build.readMs);
  // Memory's schema version is not changed by any of this.
  assert.equal(JSON.parse(db.prepare('select data from self_snapshots').get().data).cause, 'test');

  // Measured: a few more builds on the machine's own clock (the record of each is refused as
  // "too soon", so this times the read and the rules, and the store's refusal).
  const reads = [s.build.readMs];
  const stores = [snapshot.stats().lastStoreMs];
  for (let i = 0; i < 9; i += 1) {
    const again = await snapshot.take();
    assert.equal(again.stored.reason, 'too_soon');
    reads.push(again.snapshot.build.readMs);
    stores.push(snapshot.stats().lastStoreMs);
  }
  for (const ms of [...reads, ...stores]) assert.equal(typeof ms === 'number' && ms >= 0, true);
  const sorted = [...reads].sort((a, b) => a - b);
  t.diagnostic(`MEASURED in the tests' fake setup (fake sources, in-memory node:sqlite, this machine; not the running app): one snapshot build (six parts read + proposal rules) first ${reads[0]} ms, median of 10 ${sorted[5]} ms, max ${sorted[9]} ms; storing the first record ${stores[0]} ms. stats(): ${JSON.stringify({ lastReadMs: snapshot.stats().lastReadMs, maxReadMs: snapshot.stats().maxReadMs })}`);
  assert.equal(snapshot.stats().maxReadMs, sorted[9]);
  self.stop();
});

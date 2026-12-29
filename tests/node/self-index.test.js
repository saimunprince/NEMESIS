'use strict';

// Self-awareness wiring (docs/SELF_AWARENESS_PLAN.md): electron/services/self/config.js and index.js.
// The real parts and the real store (node:sqlite through _memory-sqlite-shim.js) with fake sources,
// a fake clock, fake timers and a fake People service.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { migrate } = require('../../electron/services/memory/schema');
const { createSelfConfig, FILE_NAME, MASTER, SUB_SWITCHES, KEYS } = require('../../electron/services/self/config');
const { createSelf, PARTS, ROLLUP_MIN_GAP_MS, PRUNE_GAP_MS, STOP_REST_MS } = require('../../electron/services/self');
const { TABLES, presentTables, ensureTables } = require('../../electron/services/self/tables');
const { openMemoryDb, closeMemoryDb } = require('../../electron/services/memory/db');
const { MemoryStore } = require('../../electron/services/memory/store');

const T0 = new Date(2026, 11, 20, 12, 0, 0).getTime();
const MIN = 60 * 1000;
const KEY = 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWX';
const silent = { warn() {} };

function tmpFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'self-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, FILE_NAME);
}

/** A world: the settings file, the database, every source counted, a clock and timers that only run by hand. */
function world(t, { on = true, people = null, sources = {}, locked = false } = {}) {
  const file = tmpFile(t);
  if (on) fs.writeFileSync(file, JSON.stringify({ [MASTER]: true }));
  const db = new ShimDatabase(':memory:');
  migrate(db);
  t.after(() => db.close());
  const state = { now: T0, locked, calls: 0, dbCalls: 0, changed: [], timers: [], people };
  const counted = (fn) => (...args) => { state.calls += 1; return fn(...args); };
  const given = {
    identity: {
      assistantName: counted(() => 'Nova'),
      character: counted(() => ({ id: 'calm', name: 'Calm', description: 'A calm butler who loves tea.' })),
      language: counted(() => 'en'),
      localOnly: counted(() => false),
      rulesMode: counted(() => 'log'),
      appVersion: counted(() => '1.2.3'),
      platform: counted(() => ({ os: 'windows', arch: 'x64', release: '10.0' })),
      brain: counted(() => ({ provider: 'anthropic', model: 'model-x', basis: 'config' })),
      voiceLane: counted(() => 'live'),
      engines: counted(() => [{ name: 'voice', state: 'running' }]),
    },
    environment: {
      metrics: counted(async () => ({ at: T0, cpu: { percent: 12, cores: 8 }, memory: { totalBytes: 16, usedBytes: 8 } })),
      engines: counted(() => [{ name: 'voice', state: 'running', restarts: 0 }]),
      database: counted(() => ({ enabled: true, ok: true, ready: true, paused: false })),
      localOnly: counted(() => false),
    },
    capabilities: {
      modelLimits: counted(() => ({ lite: false, seesImages: null })),
      localOnly: counted(() => false),
    },
    // The memory scope's own "no": the report is tested on a real memory in self-memory-report.test.js.
    memory: { getMemory: counted(() => ({ ok: false, code: 'unavailable' })) },
    behaviour: {
      tasks: counted(() => [{ id: 't1', status: 'done', updated: T0 / 1000 }]),
      toolStats: { summary: counted(() => ({ calls: 10, errors: 2, tools: [] })) },
      dismissals: counted(() => ({ count: 1, byKind: { [`note ${KEY}`]: 1 } })),
    },
    goals: {
      tasks: counted(() => [{ id: 't2', agent: 'research', goal: 'Find the report', status: 'running', updated: T0 / 1000 }]),
      todos: counted(() => ({ ok: false, reason: 'not_measured' })),
    },
  };
  for (const [part, extra] of Object.entries(sources)) given[part] = { ...given[part], ...extra };
  const identity = people ? {
    isEnabled: () => { if (people.broken) throw new Error('store fault'); return people.on !== false; },
    policyMode: () => 'log',
    actor: () => ({ state: 'recognized', profile: { id: 'p1', role: people.role, enabled: true } }),
    decide: () => ({ effect: 'allow' }),
  } : null;
  const self = createSelf({
    config: createSelfConfig({ file, log: silent }),
    identity: () => identity,
    look: () => (people && people.role !== 'guest' ? { known: true, profile: { id: 'p1', role: people.role } } : { known: false, profile: null }),
    sources: given,
    getDb: () => { state.dbCalls += 1; return db; },
    isLocked: () => state.locked,
    onChanged: (s) => state.changed.push(s.enabled),
    now: () => state.now,
    log: silent,
    timers: {
      setInterval: (fn, ms) => { const timer = { fn, ms, cleared: false }; state.timers.push(timer); return timer; },
      clearInterval: (timer) => { timer.cleared = true; },
    },
  });
  const live = () => state.timers.filter((timer) => !timer.cleared);
  // The self_* tables exist only once the feature wrote something: before that there are no rows.
  const rows = (table) => (presentTables(db).includes(table) ? db.prepare(`select * from ${table}`).all() : []);
  return { self, state, db, file, live, rows };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

// ── the switches ─────────────────────────────────────────────────────────────

test('config: everything is off on a fresh install and nothing is written until a switch is set', (t) => {
  const file = tmpFile(t);
  const config = createSelfConfig({ file, log: silent });
  assert.equal(config.get(MASTER), false);
  assert.deepEqual(config.all().enabled, false);
  for (const part of Object.keys(SUB_SWITCHES)) assert.equal(config.partOn(part), false, part);
  assert.equal(fs.existsSync(file), false);

  assert.deepEqual(config.set(MASTER, true), { ok: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { [MASTER]: true });
  // One switch in Settings is enough: a part's own switch that was never set counts as on.
  for (const part of Object.keys(SUB_SWITCHES)) assert.equal(config.partOn(part), true, part);
  // A part can be turned off by itself, and a new reader of the file sees it.
  assert.deepEqual(config.set(SUB_SWITCHES.environment, false), { ok: true });
  const again = createSelfConfig({ file, log: silent });
  assert.equal(again.partOn('environment'), false);
  assert.equal(again.partOn('identity'), true);
});

test('config: only the known switches, only booleans, and a bad file is "off"', (t) => {
  const file = tmpFile(t);
  const config = createSelfConfig({ file, log: silent });
  assert.deepEqual(config.set('self.rules', true), { ok: false, code: 'bad_request' });
  assert.deepEqual(config.set(MASTER, 'yes'), { ok: false, code: 'bad_request' });
  assert.equal(config.get('self.rules'), undefined);
  assert.equal(fs.existsSync(file), false);

  fs.writeFileSync(file, '{ not json');
  assert.equal(createSelfConfig({ file, log: silent }).get(MASTER), false);
  fs.writeFileSync(file, JSON.stringify({ [MASTER]: 'true', 'self.goals.enabled': 0, other: true }));
  const odd = createSelfConfig({ file, log: silent });
  assert.equal(odd.get(MASTER), false); // only exactly true turns it on
  // Every part's own key is one the parts themselves ask for.
  for (const file2 of ['identity', 'environment', 'capabilities', 'memory-report', 'behaviour', 'goals']) {
    const text = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'services', 'self', `${file2}.js`), 'utf8');
    assert.ok(KEYS.some((key) => key !== MASTER && text.includes(`'${key}'`)), `${file2}.js asks a switch config.js does not list`);
  }
});

// ── off ──────────────────────────────────────────────────────────────────────

test('off: nothing is asked, read, written or scheduled', async (t) => {
  const { self, state, rows, live, db } = world(t, { on: false });
  assert.equal(self.enabled(), false);
  for (const part of PARTS) assert.deepEqual(await self.read(part), { at: T0, ok: false, reason: 'off' }, part);
  const snap = await self.snapshotParts();
  assert.equal(snap.ok, false);
  assert.equal(snap.reason, 'off');
  for (const part of PARTS) assert.deepEqual(snap[part], { at: T0, ok: false, reason: 'off' });
  assert.deepEqual(await self.work(), { at: T0, ok: false, reason: 'off' });
  assert.deepEqual(await self.forEngine('state', { part: 'identity' }), { at: T0, ok: false, reason: 'off' });
  assert.deepEqual(await self.rollUp('test'), { at: T0, ok: false, reason: 'off' });
  assert.equal(self.notify('run'), false);
  await settle();
  assert.equal(state.calls, 0, 'a source was asked while off');
  assert.equal(state.dbCalls, 0, 'the database was asked while off');
  assert.equal(live().length, 0, 'a timer runs while off');
  for (const table of ['self_metrics', 'self_events', 'self_snapshots']) assert.equal(rows(table).length, 0);
  assert.deepEqual(presentTables(db), [], 'a table was made while off');
  assert.equal(db.pragma('user_version', { simple: true }), 4, 'the memory database version is the one every build knows');
  assert.equal(self.emergencyStop(), false);
  assert.equal(state.dbCalls, 0);
  assert.deepEqual(self.state(), { ok: true, enabled: false, parts: Object.fromEntries(Object.keys(SUB_SWITCHES).map((p) => [p, true])), job: { lastRollUpAt: null, lastPruneAt: null } });
});

// ── on ───────────────────────────────────────────────────────────────────────

test('snapshotParts: six parts, each with the time it was read; what has no source says so', async (t) => {
  const { self } = world(t);
  const snap = await self.snapshotParts();
  assert.equal(snap.ok, true);
  assert.deepEqual(Object.keys(snap).filter((k) => PARTS.includes(k)), [...PARTS]);
  for (const part of PARTS) assert.equal(typeof snap[part].at, 'number', part);

  // Identity: configured, actual and persona stay apart.
  assert.equal(snap.identity.configured.assistantName, 'Nova');
  assert.deepEqual(snap.identity.actual.brain, { provider: 'anthropic', model: 'model-x', basis: 'config' });
  assert.equal(snap.identity.persona.isRole, true);
  assert.equal(JSON.stringify([snap.identity.configured, snap.identity.actual]).includes('butler'), false);

  // Environment: a reading that was taken is there; a part with no source is not read, never 0.
  assert.equal(snap.environment.system.cpu.percent, 12);
  assert.equal(snap.environment.system.disk, null);
  assert.equal(snap.environment.system.unread.disk, 'not_measured');
  assert.deepEqual([snap.environment.providers.ok, snap.environment.providers.reason], [false, 'not_measured']);
  assert.deepEqual([snap.environment.internet.ok, snap.environment.internet.reason], [false, 'not_measured']);

  // Capabilities: "not known" is null with a reason, not false.
  const images = snap.capabilities.items.find((it) => it.id === 'model.images');
  assert.deepEqual([images.available, images.reason], [null, 'not_measured']);
  assert.equal(snap.capabilities.items.find((it) => it.id === 'model.full_toolset').available, true);

  // Memory: the memory could not be opened, and the report says so.
  assert.deepEqual([snap.memory.ok, snap.memory.reason], [false, 'unavailable']);
  assert.equal(snap.memory.counts.ok, false);

  // Behaviour: a measured number, and a measure nobody reads yet.
  const row = (m) => snap.behaviour.today.rows.find((r) => r.measure === m);
  assert.equal(row('tool_calls').value, 10);
  assert.deepEqual([row('claims_held_back').value, row('claims_held_back').reason], [null, 'not_measured']);

  // Goals: the running task, and the to-dos said as not measured.
  assert.equal(snap.goals.items[0].state, 'active');
  assert.deepEqual([snap.goals.sources.todos.ok, snap.goals.sources.todos.reason], [false, 'not_measured']);
  assert.equal(snap.goals.partial, true);
});

test('a source that throws stays inside its own part', async (t) => {
  const { self } = world(t, { sources: {
    identity: { brain: () => { throw new Error(`boom ${KEY}`); } },
    environment: { metrics: async () => { throw new Error('no metrics'); } },
    goals: { tasks: () => { throw new Error('engine gone'); } },
  } });
  const snap = await self.snapshotParts();
  assert.equal(snap.identity.actual.brain, null);
  assert.equal(snap.identity.actual.unread.brain, 'error');
  assert.equal(snap.identity.actual.appVersion, '1.2.3');
  assert.deepEqual([snap.environment.system.ok, snap.environment.system.reason], [false, 'error']);
  assert.equal(snap.environment.database.open, true);
  assert.deepEqual([snap.goals.sources.tasks.ok, snap.goals.sources.tasks.reason], [false, 'error']);
  assert.equal(snap.behaviour.ok, true);
  assert.equal(JSON.stringify(snap).includes(KEY), false);
});

test('one part switched off by itself: that part says "off", the others answer', async (t) => {
  const { self, file } = world(t);
  fs.writeFileSync(file, JSON.stringify({ [MASTER]: true, [SUB_SWITCHES.environment]: false, [SUB_SWITCHES.goals]: false }));
  const other = world(t); // a second service on its own file is not touched
  assert.equal((await other.self.read('environment')).ok, true);
  const config = createSelfConfig({ file, log: silent });
  const self2 = createSelf({ config, sources: { identity: { appVersion: () => '9' } }, now: () => T0, log: silent, timers: { setInterval: () => ({}), clearInterval() {} } });
  assert.deepEqual(await self2.read('environment'), { at: T0, ok: false, reason: 'off' });
  assert.equal((await self2.work()).reason, 'off');
  assert.equal((await self2.read('identity')).actual.appVersion, '9');
  self.stop();
});

// ── People ───────────────────────────────────────────────────────────────────

test('People on: the Owner and an Admin get every part, anyone else gets none', async (t) => {
  for (const role of ['owner', 'admin']) {
    const { self } = world(t, { people: { role } });
    const snap = await self.snapshotParts();
    for (const part of PARTS.filter((p) => p !== 'memory')) assert.equal(snap[part].ok, true, `${role} ${part}`);
    assert.equal(snap.memory.reason, 'unavailable'); // allowed in; the memory itself said no
    assert.equal((await self.work()).ok, true);
  }
  for (const role of ['trusted', 'family', 'guest']) {
    const { self, state } = world(t, { people: { role } });
    const snap = await self.snapshotParts();
    for (const part of PARTS) {
      assert.equal(snap[part].ok, false, `${role} ${part}`);
      assert.match(snap[part].reason, /^not_allowed/, `${role} ${part}`);
    }
    assert.equal((await self.work()).reason, 'not_allowed');
    assert.equal((await self.forEngine('state', { part: 'all', channel: 'voice' })).identity.reason, 'not_allowed');
    assert.equal(state.calls, 0, `${role}: a source was asked for somebody who may not see it`);
  }
});

test('the engine is told when a PIN could open it: nobody recognised, and still nothing is read', async (t) => {
  for (const [role, reason] of [['guest', /^prove_first$/], ['family', /^not_allowed/]]) {
    const { self, state } = world(t, { people: { role } });
    for (const [action, args] of [...PARTS.map((part) => ['state', { part, channel: 'typed' }]), ['work', { channel: 'typed' }]]) {
      const res = await self.forEngine(action, args);
      assert.equal(res.ok, false); assert.match(res.reason, reason, `${role} ${action} ${args.part || ''}`);
    }
    assert.equal(state.calls, 0, role);
  }
  assert.equal((await world(t, { people: { role: 'guest', broken: true } }).self.forEngine('work', { channel: 'typed' })).reason, 'not_allowed');
});

test('People that cannot be read: nobody is allowed; People off: everybody is', async (t) => {
  const broken = world(t, { people: { role: 'owner', broken: true } });
  for (const part of PARTS) assert.equal((await broken.self.read(part)).ok, false, part);
  assert.equal(broken.state.calls, 0);
  const off = world(t, { people: { role: 'guest', on: false } });
  assert.equal((await off.self.read('identity')).ok, true);
});

// ── the engine's questions ───────────────────────────────────────────────────

test('forEngine: locked reads nothing; a bad part or action is an error; "all" is the six parts', async (t) => {
  const { self, state } = world(t);
  state.locked = true;
  assert.deepEqual(await self.forEngine('state', { part: 'identity' }), { at: T0, ok: false, reason: 'locked' });
  assert.deepEqual(await self.forEngine('work', {}), { at: T0, ok: false, reason: 'locked' });
  assert.equal(state.calls, 0);
  state.locked = false;
  assert.deepEqual(await self.forEngine('state', { part: 'keys' }), { at: T0, ok: false, reason: 'error' });
  assert.deepEqual(await self.forEngine('set', { part: 'identity' }), { at: T0, ok: false, reason: 'error' });
  assert.deepEqual(await self.forEngine('state', null), { at: T0, ok: false, reason: 'error' });
  const all = await self.forEngine('state', { part: 'all', channel: 'typed' });
  for (const part of PARTS) assert.equal(typeof all[part].at, 'number');
  const work = await self.forEngine('work', { channel: 'voice' });
  assert.equal(work.workingOn[0].title, 'Find the report');
});

test('forEngine: the engine\'s own capability list becomes a source of the registry', async (t) => {
  const { self } = world(t);
  const before = await self.read('capabilities');
  assert.deepEqual(before.sources.engine, { ok: false, reason: 'not_measured' });
  const engine = [
    { id: 'pc_work', text: 'You can work on this PC.', available: true, reason: '' },
    { id: 'phone', text: 'You can message their phone.', available: false, reason: 'needs a Jarvis account sign-in' },
    { id: 'bad id!', text: 'x', available: true },
    'nonsense',
  ];
  const list = await self.forEngine('state', { part: 'capabilities', channel: 'typed', engine });
  assert.deepEqual(list.sources.engine, { ok: true, items: 2 });
  const phone = list.items.find((it) => it.id === 'engine.phone');
  assert.deepEqual([phone.available, phone.reason], [false, 'needs_sign_in']);
  assert.equal(list.items.find((it) => it.id === 'engine.pc_work').available, true);
});

// ── the daily roll-up and the retention job ──────────────────────────────────

test('rollUp: today\'s numbers go to self_metrics through the store, redacted; unread measures are null with a reason', async (t) => {
  const { self, rows } = world(t);
  const done = await self.rollUp('test');
  assert.equal(done.ok, true);
  assert.equal(done.written.failed, 0);
  const written = rows('self_metrics');
  assert.equal(written.length, done.written.written);
  assert.ok(written.length > 10);
  const by = Object.fromEntries(written.map((r) => [r.measure, r]));
  assert.equal(by.tool_calls.value, 10);
  assert.equal(by.tool_success_rate.value, 80);
  assert.equal(by.tasks_finished.value, 1);
  assert.deepEqual([by.claims_held_back.value, by.claims_held_back.reason], [null, 'not_measured']);
  for (const r of written) assert.ok(r.value !== null || r.reason, `${r.measure}: a null without a reason`);
  assert.equal(JSON.stringify(written).includes(KEY), false, 'a key reached the table');
  assert.equal(self.state().job.lastRollUpAt, T0);
  // The same day again replaces the rows; it does not add a second set.
  await self.rollUp('again');
  assert.equal(rows('self_metrics').length, written.length);
});

test('rollUp: the retention job runs at most once a day and removes only what is past its time', async (t) => {
  const { self, state, db, rows } = world(t);
  const old = T0 - 400 * 24 * 60 * MIN;
  ensureTables(db);
  db.prepare('insert into self_metrics (ts, profile_id, day, measure, value, reason, sample, detail, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(old, '', '2025-11-15', 'tool_calls', 3, null, null, null, old, old);
  const first = await self.rollUp('test');
  assert.equal(first.pruned.ok, true);
  assert.equal(first.pruned.deleted.self_metrics, 1);
  assert.equal(rows('self_metrics').some((r) => r.day === '2025-11-15'), false);
  assert.equal(rows('self_events').filter((r) => r.kind === 'prune').length, 1);
  state.now += ROLLUP_MIN_GAP_MS;
  assert.equal((await self.rollUp('test')).pruned, null); // not again today
  state.now += PRUNE_GAP_MS;
  assert.equal((await self.rollUp('test')).pruned.ok, true);
});

test('rollUp: nothing is written while locked, with storage off, or when a write fails', async (t) => {
  const locked = world(t, { locked: true });
  assert.deepEqual(await locked.self.rollUp('test'), { at: T0, ok: false, reason: 'locked' });
  assert.equal(locked.rows('self_metrics').length, 0);

  const noStore = world(t);
  fs.writeFileSync(noStore.file, JSON.stringify({ [MASTER]: true, [SUB_SWITCHES.storage]: false }));
  const config = createSelfConfig({ file: noStore.file, log: silent });
  const self = createSelf({ config, getDb: () => noStore.db, now: () => T0, log: silent, timers: { setInterval: () => ({}), clearInterval() {} } });
  assert.deepEqual(await self.rollUp('test'), { at: T0, ok: false, reason: 'off' });
  assert.equal(noStore.rows('self_metrics').length, 0);

  // No database: the roll-up says it failed and does not claim a time.
  const file = tmpFile(t);
  fs.writeFileSync(file, JSON.stringify({ [MASTER]: true }));
  const broken = createSelf({ config: createSelfConfig({ file, log: silent }), getDb: () => null, now: () => T0, log: silent, timers: { setInterval: () => ({}), clearInterval() {} } });
  const res = await broken.rollUp('test');
  assert.equal(res.ok, false);
  assert.equal(broken.state().job.lastRollUpAt, null);
});

test('notify: an event runs the roll-up at once, then at most once per gap; the timer works only when something happened', async (t) => {
  const { self, state, rows, live } = world(t);
  assert.equal(live().length, 1, 'one slow timer while on');
  assert.equal(live()[0].ms, ROLLUP_MIN_GAP_MS);
  assert.ok(ROLLUP_MIN_GAP_MS >= 15 * MIN, 'never a fast timer');

  // Nothing happened: a tick does nothing.
  live()[0].fn();
  await settle();
  assert.equal(rows('self_metrics').length, 0);

  assert.equal(self.notify('run'), true);
  await settle();
  const first = rows('self_metrics').length;
  assert.ok(first > 0);
  const stamp = () => Math.max(...rows('self_metrics').map((r) => Number(r.updated_at)));
  assert.equal(stamp(), T0);

  // A second event inside the gap does not run it again; the timer picks it up.
  state.now += 5 * MIN;
  self.notify('task');
  await settle();
  assert.equal(stamp(), T0);
  state.now += 10 * MIN;
  live()[0].fn();
  await settle();
  assert.equal(stamp(), T0 + 15 * MIN);
  // And with nothing new, the next tick is idle again.
  state.now += 15 * MIN;
  live()[0].fn();
  await settle();
  assert.equal(stamp(), T0 + 15 * MIN);
});

test('the tables: none while off, all six with the first write once on, and the database version is not touched', async (t) => {
  const { self, db, rows } = world(t, { on: false });
  assert.deepEqual(presentTables(db), []);
  await self.snapshotParts();
  await self.rollUp('test');
  assert.deepEqual(presentTables(db), []);
  self.setEnabled(true);
  await self.rollUp('test');
  assert.deepEqual([...presentTables(db)].sort(), [...TABLES].sort());
  assert.ok(rows('self_metrics').length > 0);
  assert.equal(db.pragma('user_version', { simple: true }), 4);
});

test('emergency stop: the roll-up rests, writes nothing, and picks up again after the rest', async (t) => {
  const { self, state, rows, live } = world(t);
  assert.ok(STOP_REST_MS >= 15 * MIN);
  assert.equal(self.emergencyStop(), true);
  assert.deepEqual(await self.rollUp('test'), { at: T0, ok: false, reason: 'stopped' });
  assert.equal(self.notify('run'), true);
  await settle();
  live()[0].fn();
  await settle();
  assert.equal(rows('self_metrics').length, 0);
  assert.equal(self.state().job.lastRollUpAt, null);
  // Reading is not stopped: a question is still answered.
  assert.equal((await self.read('identity')).ok, true);

  state.now += STOP_REST_MS - 1;
  assert.equal((await self.rollUp('test')).reason, 'stopped');
  state.now += 1;
  const done = await self.rollUp('test');
  assert.equal(done.ok, true);
  assert.ok(rows('self_metrics').length > 0);
});

test('clearRecords: the Owner or an Admin only; one table or all; the person asked is the one on the channel', async (t) => {
  const { self, rows } = world(t);
  await self.rollUp('test');
  assert.ok(rows('self_metrics').length > 0);
  const one = self.clearRecords('self_metrics');
  assert.equal(one.ok, true);
  assert.equal(one.deleted.self_metrics > 0, true);
  assert.equal(rows('self_metrics').length, 0);
  assert.equal(self.clearRecords('memories').ok, false);
  assert.equal(self.clearRecords().ok, true);

  for (const [role, ok] of [['owner', true], ['admin', true], ['trusted', false], ['family', false], ['guest', false]]) {
    const w = world(t, { people: { role } });
    await w.self.rollUp('test');
    const before = w.rows('self_metrics').length;
    const res = w.self.clearRecords('all');
    assert.equal(res.ok, ok, role);
    if (!ok) {
      assert.equal(res.reason, 'not_allowed', role);
      assert.equal(w.rows('self_metrics').length, before, role);
    } else {
      assert.equal(w.rows('self_metrics').length, 0, role);
    }
  }
  const broken = world(t, { people: { role: 'owner', broken: true } });
  assert.equal(broken.self.clearRecords('all').reason, 'not_allowed');
});

// ── who asked: the channel reaches the memory and the personal lists ─────────

test('the asking channel is passed to the memory and to the commitments and follow-ups, for a read, the work view and the engine', async (t) => {
  const seen = [];
  const { self } = world(t, { sources: {
    memory: { getMemory: (channel) => { seen.push(['memory', channel]); return { ok: false, code: 'not_private' }; } },
    goals: {
      commitments: (opts) => { seen.push(['commitments', opts && opts.channel]); return []; },
      followUps: (opts) => { seen.push(['followUps', opts && opts.channel]); return []; },
    },
  } });
  const sorted = () => seen.splice(0).map((s) => s.join(':')).sort();
  await self.read('memory', { channel: 'voice' });
  await self.read('memory', { channel: 'typed' });
  await self.read('memory');
  assert.deepEqual(sorted(), ['memory:typed', 'memory:typed', 'memory:voice']);
  await self.read('goals', { channel: 'voice' });
  assert.deepEqual(sorted(), ['commitments:voice', 'followUps:voice']);
  await self.read('goals');
  assert.deepEqual(sorted(), ['commitments:typed', 'followUps:typed']);
  await self.work({ channel: 'voice' });
  assert.deepEqual(sorted(), ['commitments:voice', 'followUps:voice']);
  // The engine speaks for the voice unless it says the question was typed.
  await self.forEngine('work', {});
  assert.deepEqual(sorted(), ['commitments:voice', 'followUps:voice']);
  await self.forEngine('state', { part: 'memory', channel: 'typed' });
  assert.deepEqual(sorted(), ['memory:typed']);
  await self.forEngine('state', { part: 'all' });
  assert.deepEqual(sorted(), ['commitments:voice', 'followUps:voice', 'memory:voice']);
  // Two questions at once keep their own channel.
  await Promise.all([self.read('memory', { channel: 'voice' }), self.read('memory', { channel: 'typed' })]);
  assert.deepEqual(sorted(), ['memory:typed', 'memory:voice']);
});

test('the memory scope\'s refusal for the asking person: no memory content and no personal list', async (t) => {
  const { self } = world(t, { sources: {
    memory: { getMemory: (channel) => (channel === 'voice' ? { ok: false, code: 'not_private' } : { ok: false, code: 'unknown_person' }) },
    goals: {
      commitments: ({ channel }) => ({ ok: false, reason: channel === 'voice' ? 'not_private' : 'unknown_person' }),
      followUps: () => ({ ok: false, reason: 'no_consent' }),
    },
  } });
  const memory = await self.forEngine('state', { part: 'memory' });
  assert.equal(memory.ok, false);
  const goals = await self.forEngine('state', { part: 'goals' });
  assert.deepEqual([goals.sources.commitments.ok, goals.sources.commitments.reason, goals.sources.commitments.why], [false, 'not_allowed', 'not_private']);
  assert.deepEqual([goals.sources.followUps.reason, goals.sources.followUps.why], ['not_allowed', 'no_consent']);
  assert.equal(goals.items.some((it) => it.kind === 'commitment' || it.kind === 'follow_up'), false);
});

// ── the plan's questions, asked the way the brain asks them (the tool path) ──

/** A world whose memory is the real memory store with facts in it. */
function withMemory(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'self-q-'));
  const { db } = openMemoryDb(dir, { driver: ShimDatabase });
  process.on('exit', () => { try { closeMemoryDb(db); } catch { /* closed */ } try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* in use */ } });
  const store = new MemoryStore(db, { now: () => T0 });
  const add = (input) => { const made = store.addMemory(input); assert.equal(made.ok, true, made.reason); return made.id; };
  add({ text: 'The owner drinks green tea every morning', type: 'preference', origin: 'stated' });
  add({ text: 'The owner works at a bank', type: 'identity', origin: 'stated' });
  add({ text: `Maybe the owner likes jazz, heard near ${KEY}`, type: 'preference', origin: 'inferred', confidence: 0.3 });
  return world(t, { ...extra, sources: { memory: { getMemory: () => store }, ...(extra.sources || {}) } });
}

test('"What do you remember?": real counts, sources and the unsure items reach the tool, with the words redacted', async (t) => {
  const { self } = withMemory(t);
  const got = await self.forEngine('state', { part: 'memory' });
  assert.equal(got.ok, true);
  assert.deepEqual([got.counts.totals.live, got.counts.byKind.preference, got.counts.byKind.identity], [3, 2, 1]);
  assert.deepEqual([got.counts.bySource.user_said, got.counts.bySource.inferred], [2, 1]);
  assert.equal(got.lowConfidence.count, 1);
  const unsure = got.lowConfidence.items[0];
  assert.match(unsure.text, /Maybe the owner likes jazz/);
  assert.equal(unsure.source, 'inferred');
  assert.equal(unsure.confidence, 0.3);
  assert.equal(unsure.recordedAt, T0, 'when it was stored');
  assert.equal(JSON.stringify(got).includes(KEY), false, 'a key reached the tool answer');
  assert.equal(got.terms.longTerm.stored, 3);
  assert.deepEqual([got.terms.shortTerm.turns, got.terms.shortTerm.turnsReason], [null, 'not_measured']);
  // A stored snapshot leaves the words out.
  const snap = await self.snapshotParts();
  assert.equal(JSON.stringify(snap.memory).includes('jazz'), false);
  assert.equal(snap.memory.lowConfidence.count, 1);
});

test('"Who are you, which model, what is your purpose?": the identity part through the tool', async (t) => {
  const { self } = world(t, { sources: { identity: { purpose: () => 'A voice-first assistant for this PC.' } } });
  const got = await self.forEngine('state', { part: 'identity' });
  assert.equal(got.ok, true);
  assert.equal(got.configured.assistantName, 'Nova');
  assert.deepEqual(got.configured.purpose, { text: 'A voice-first assistant for this PC.', basis: 'product_description' });
  assert.deepEqual([got.actual.brain.provider, got.actual.brain.model, got.actual.brain.basis], ['anthropic', 'model-x', 'config']);
  assert.equal(got.actual.appVersion, '1.2.3');
  assert.deepEqual([got.actual.os.name, got.actual.os.arch, got.actual.os.sessionType], ['windows', 'x64', null]);
  assert.equal(got.actual.unread['os.sessionType'], 'not_measured');
  assert.equal(got.persona.isRole, true);
  assert.equal(got.persona.name, 'Calm');
  // Nothing in the answer claims an inner life.
  assert.doesNotMatch(JSON.stringify(got), /conscious|sentient|\bfeel(?:s|ing)?\b|alive/i);

  // No purpose text in the app: null with a reason, not a made-up sentence.
  const bare = await world(t).self.forEngine('state', { part: 'identity' });
  assert.equal(bare.configured.purpose, null);
  assert.equal(bare.configured.unread.purpose, 'not_measured');
});

test('"How healthy is your system?": the environment part through the tool, measured numbers only', async (t) => {
  const { self } = world(t);
  const got = await self.forEngine('state', { part: 'environment' });
  assert.equal(got.ok, true);
  assert.deepEqual([got.system.cpu.percent, got.system.cpu.cores], [12, 8]);
  assert.equal(got.system.disk, null);
  assert.equal(got.system.unread.disk, 'not_measured');
  assert.equal(got.engines.items[0].state, 'running');
  assert.equal(got.database.ok, true);
  // No doctor, provider or internet source in this world: each says so.
  for (const part of ['doctor', 'providers']) assert.deepEqual([got[part].ok, got[part].reason], [false, 'not_measured'], part);
});

test('"Your last mistake, what did you learn?": the kept lessons through the tool; none kept is said plainly', async (t) => {
  const lessons = () => ({ ok: true, enabled: true, lessons: [
    { tool: 'send_mail', kind: 'not_connected', count: 3, first: T0 - 9000, last: T0 - 1000 },
    { tool: 'Read', kind: 'not_found', count: 1, first: T0 - 8000, last: T0 - 8000 },
  ] });
  const got = await world(t, { sources: { behaviour: { lessons } } }).self.forEngine('state', { part: 'behaviour' });
  assert.equal(got.ok, true);
  assert.deepEqual(got.lessons.latest, { tool: 'send_mail', kind: 'not_connected', times: 3, firstAt: T0 - 9000, lastAt: T0 - 1000 });
  assert.equal(got.lessons.kept, 2);
  assert.equal(got.lessons.basis, 'lessons_from_failed_tools');

  const none = await world(t, { sources: { behaviour: { lessons: () => ({ enabled: true, lessons: [] }) } } }).self.forEngine('state', { part: 'behaviour' });
  assert.deepEqual([none.lessons.ok, none.lessons.kept, none.lessons.items.length, 'latest' in none.lessons], [true, 0, 0, false]);
  const unread = await world(t).self.forEngine('state', { part: 'behaviour' });
  assert.deepEqual([unread.lessons.ok, unread.lessons.reason], [false, 'not_measured']);
});

test('"What are you working on, what is unfinished, what stops you?": my_work through the tool', async (t) => {
  const tasks = () => [
    { id: 't2', agent: 'research', goal: 'Find the report', status: 'running', updated: T0 / 1000 },
    { id: 'wf1', agent: 'workflow', goal: 'File the tax form', status: 'queued', question: 'Here is the plan. Approve?', workflow: { approved: false }, updated: T0 / 1000 },
    { id: 't3', agent: 'research', goal: 'Compare the phones', status: 'done', updated: T0 / 1000 },
  ];
  const { self } = world(t, { sources: { goals: { tasks, todos: () => [{ id: 7, title: 'Pay rent', status: 'done' }, { id: 8, title: 'Call the bank', status: 'open' }] } } });
  const got = await self.forEngine('work', {});
  assert.equal(got.ok, true);
  assert.deepEqual(got.workingOn.map((it) => it.title), ['Find the report']);
  assert.deepEqual(got.blocked.map((it) => [it.title, it.blockedReason]), [['File the tax form', 'waiting_for_approval']]);
  // Finished without a check, and a to-do nobody is recorded to have ticked: not called done.
  assert.deepEqual(got.finishedUnverified.map((it) => it.title).sort(), ['Compare the phones', 'Pay rent']);
  assert.equal(got.totals.done, 0);
  assert.equal(got.unfinished.some((it) => it.title === 'Call the bank'), true);
  assert.deepEqual(got.ownership, { checked: false, reason: 'off', deviceWide: null });
});

test('People on, through the tool: an Admin is told the lists are device-wide, and nobody else gets a part', async (t) => {
  const admin = await world(t, { people: { role: 'admin' } }).self.forEngine('state', { part: 'goals' });
  assert.equal(admin.ok, true);
  assert.equal(admin.hiddenOtherPerson, null);
  assert.deepEqual([admin.ownership.checked, admin.ownership.reason, admin.ownership.deviceWide], [false, 'not_measured', 1]);
  assert.ok(typeof admin.ownership.note === 'string' && admin.ownership.note.length > 20);
  for (const role of ['trusted', 'family', 'guest']) {
    const w = withMemory(t, { people: { role } });
    for (const part of PARTS) {
      const got = await w.self.forEngine('state', { part });
      assert.equal(got.ok, false, `${role} ${part}`);
      assert.equal(JSON.stringify(got).includes('green tea'), false);
    }
    assert.equal((await w.self.forEngine('work', {})).ok, false, role);
  }
});

// ── the switch ───────────────────────────────────────────────────────────────

test('setEnabled: saved, passed on, written down, and the timer follows it', async (t) => {
  const { self, state, file, live, rows } = world(t, { on: false });
  assert.deepEqual(self.setEnabled('yes'), { ok: false, code: 'bad_request' });
  const on = self.setEnabled(true);
  assert.equal(on.enabled, true);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))[MASTER], true);
  assert.deepEqual(state.changed, [true]);
  assert.equal(live().length, 1);
  assert.deepEqual(rows('self_events').map((r) => [r.kind, r.actor]), [['switched_on', 'user']]);
  assert.equal((await self.read('identity')).ok, true);

  self.setEnabled(true); // no change: not passed on again
  assert.deepEqual(state.changed, [true]);

  const off = self.setEnabled(false);
  assert.equal(off.enabled, false);
  assert.deepEqual(state.changed, [true, false]);
  assert.equal(live().length, 0);
  assert.deepEqual(rows('self_events').map((r) => r.kind), ['switched_on', 'switched_off']);
  assert.deepEqual(await self.read('identity'), { at: T0, ok: false, reason: 'off' });
  const calls = state.calls;
  self.notify('run');
  await settle();
  assert.equal(state.calls, calls);
});

test('the service has no way to run a command or change a setting other than its own switch', () => {
  for (const name of ['index.js', 'config.js']) {
    const text = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'services', 'self', name), 'utf8');
    assert.doesNotMatch(text, /child_process|\bexec(?:File|Sync)?\(|\bspawn\(|key-store|safety-rules|setPolicyMode|shell\.open/);
    assert.doesNotMatch(text, /process\.platform/); // platform checks live in electron/platform
  }
});

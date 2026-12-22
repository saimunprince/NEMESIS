'use strict';

// Self-awareness over IPC and to the engine (docs/SELF_AWARENESS_PLAN.md):
// electron/main/ipc/self-handlers.js, the preload allowlist, and the voice manager's `self` bridge.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { registerSelf, PARTS, CLEARABLE, RECORDS, DECISIONS } = require('../../electron/main/ipc/self-handlers');
const { TABLES } = require('../../electron/services/self/tables');
const { createSelf, createSelfConfig, MASTER } = require('../../electron/services/self');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
const { taskSummary, plainTask } = require('../../electron/services/voice-beta/shared');

const ROOT = path.join(__dirname, '..', '..');
const T0 = new Date(2026, 11, 20, 12, 0, 0).getTime();
const silent = { warn() {} };
const CHANNELS = ['self:clear', 'self:get-state', 'self:proposal-decide', 'self:read', 'self:records', 'self:set-enabled', 'self:snapshot-now'];

function fakeIpc() {
  const handlers = new Map();
  return { handlers, handle: (ch, fn) => handlers.set(ch, fn), call: (ch, arg) => handlers.get(ch)({}, arg) };
}

/**
 * People as the ipc-gate and the service see it. `role`: who is at the screen; `proven`: they
 * proved it; `mode`: 'log' | 'enforce'. The effects follow identity/roles.js for the two kinds asked.
 */
function people({ on = true, role = 'owner', proven = false, mode = 'enforce' } = {}) {
  const asked = [];
  const effect = (action) => {
    if (role === 'guest') return 'deny';
    if (action === 'own_memory') return 'allow';
    if (action === 'system_settings') return ['owner', 'admin', 'trusted'].includes(role) ? (proven ? 'confirm' : 'prove') : 'deny';
    return 'deny';
  };
  return {
    asked,
    service: {
      isEnabled: () => on,
      policyMode: () => mode,
      gateState: () => ({ enabled: on, mode }),
      answerTool: (ask) => { asked.push(ask.action); return on ? { mode, effect: effect(ask.action), reason: role === 'guest' ? 'not_recognized' : 'role_denies' } : { mode: 'log', effect: 'allow', reason: '' }; },
      actor: () => ({ state: 'recognized', profile: { id: 'p1', role, enabled: true } }),
      decide: () => ({ effect: 'allow' }),
    },
    look: () => (on && role !== 'guest' ? { known: true, profile: { id: 'p1', role } } : { known: false, profile: null }),
  };
}

function setup(t, { on = false, who = null, locked = false, db = undefined } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'self-ipc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'self-awareness.json');
  if (on) fs.writeFileSync(file, JSON.stringify({ [MASTER]: true }));
  const state = { locked, calls: 0 };
  const self = createSelf({
    config: createSelfConfig({ file, log: silent }),
    identity: () => (who ? who.service : null),
    look: who ? who.look : undefined,
    sources: { identity: { appVersion: () => { state.calls += 1; return '1.2.3'; } } },
    getDb: db === undefined ? undefined : () => db,
    now: () => T0,
    log: silent,
    timers: { setInterval: () => ({}), clearInterval() {} },
  });
  const ipc = fakeIpc();
  registerSelf({ getSelf: () => self, getIdentity: () => (who ? who.service : null), isLocked: () => state.locked, ipcMain: ipc, log: silent });
  return { ipc, self, state, file };
}

// ── the channels ─────────────────────────────────────────────────────────────

test('the seven channels are registered, allowlisted, typed and documented', () => {
  const ipc = fakeIpc();
  registerSelf({ getSelf: () => null, ipcMain: ipc, log: silent });
  assert.deepEqual([...ipc.handlers.keys()].sort(), CHANNELS);
  const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
  const types = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'types', 'ipc.ts'), 'utf8');
  const docs = fs.readFileSync(path.join(ROOT, 'docs', 'IPC_CHANNELS.md'), 'utf8');
  for (const channel of CHANNELS) {
    assert.match(preload, new RegExp(`^\\s+'${channel}',\\r?$`, 'm'), `${channel} is not in the preload allowlist`);
    assert.ok(types.includes(`'${channel}':`), `${channel} is not in types/ipc.ts`);
    assert.ok(docs.includes(`\`${channel}\``), `${channel} is not in docs/IPC_CHANNELS.md`);
  }
  // Read channels, the one switch, and one that deletes the feature's own records: nothing here
  // writes a setting, a permission, a key or a rule, or runs anything.
  assert.deepEqual(PARTS, ['identity', 'environment', 'capabilities', 'memory', 'behaviour', 'goals']);
  assert.deepEqual(CLEARABLE, [...TABLES, 'all']);
  for (const name of CLEARABLE) if (name !== 'all') assert.match(name, /^self_[a-z]+$/);
});

test('no service: every channel says not_ready', async () => {
  const ipc = fakeIpc();
  registerSelf({ getSelf: () => null, ipcMain: ipc, log: silent });
  assert.equal((await ipc.call('self:get-state')).code, 'not_ready');
  assert.equal((await ipc.call('self:set-enabled', { enabled: true })).code, 'not_ready');
  assert.equal((await ipc.call('self:read', { part: 'identity' })).code, 'not_ready');
  assert.equal((await ipc.call('self:clear', {})).code, 'not_ready');
  assert.equal((await ipc.call('self:records', { kind: 'decisions' })).code, 'not_ready');
  assert.equal((await ipc.call('self:proposal-decide', { id: 1, decision: 'accepted' })).code, 'not_ready');
  assert.equal((await ipc.call('self:snapshot-now')).code, 'not_ready');
});

test('off by default; the switch turns it on and off; a read answers "off" until then', async (t) => {
  const { ipc, state, file } = setup(t);
  const before = await ipc.call('self:get-state');
  assert.equal(before.ok, true);
  assert.equal(before.enabled, false);
  assert.deepEqual(before.job, { lastRollUpAt: null, lastPruneAt: null });
  assert.deepEqual(await ipc.call('self:read', { part: 'identity' }), { ok: true, part: 'identity', data: { at: T0, ok: false, reason: 'off' } });
  assert.equal(state.calls, 0);
  assert.equal(fs.existsSync(file), false);

  assert.equal((await ipc.call('self:set-enabled', { enabled: true })).enabled, true);
  const read = await ipc.call('self:read', { part: 'identity' });
  assert.equal(read.data.ok, true);
  assert.equal(read.data.actual.appVersion, '1.2.3');
  // What has no source is null with its reason, never a made-up value.
  assert.equal(read.data.actual.brain, null);
  assert.equal(read.data.actual.unread.brain, 'not_measured');

  assert.equal((await ipc.call('self:set-enabled', { enabled: false })).enabled, false);
  assert.equal((await ipc.call('self:read', { part: 'identity' })).data.reason, 'off');
});

test('arguments are checked', async (t) => {
  const { ipc, self } = setup(t, { on: true });
  for (const bad of [undefined, null, 'on', true, {}, { enabled: 'true' }, { enabled: 1 }, []]) {
    assert.equal((await ipc.call('self:set-enabled', bad)).code, 'bad_request', JSON.stringify(bad));
  }
  for (const bad of [undefined, {}, { part: 'keys' }, { part: 'all' }, { part: ['identity'] }, { part: 'store' }, 'identity']) {
    assert.equal((await ipc.call('self:read', bad)).code, 'bad_request', JSON.stringify(bad));
  }
  assert.equal(self.enabled(), true);
});

test('locked: nothing is shown or changed', async (t) => {
  const { ipc, self, state } = setup(t, { on: true, locked: true });
  assert.equal((await ipc.call('self:get-state')).code, 'locked');
  assert.equal((await ipc.call('self:set-enabled', { enabled: false })).code, 'locked');
  assert.equal((await ipc.call('self:read', { part: 'identity' })).code, 'locked');
  assert.equal((await ipc.call('self:clear', {})).code, 'locked');
  assert.equal(self.enabled(), true);
  assert.equal(state.calls, 0);
});

// ── People ───────────────────────────────────────────────────────────────────

test('People enforced: only a proven Owner or Admin changes the switch', async (t) => {
  const cases = [
    [{ role: 'owner', proven: true }, null],
    [{ role: 'admin', proven: true }, null],
    [{ role: 'owner', proven: false }, 'prove_first'],
    [{ role: 'trusted', proven: true }, 'not_allowed'], // the rules would let a yes through; self data is not theirs
    [{ role: 'family', proven: true }, 'not_allowed'],
    [{ role: 'guest' }, 'prove_first'],
  ];
  for (const [person, code] of cases) {
    const who = people(person);
    const { ipc, self } = setup(t, { who });
    const res = await ipc.call('self:set-enabled', { enabled: true });
    if (code) {
      assert.deepEqual([res.ok, res.code], [false, code], JSON.stringify(person));
      assert.equal(self.enabled(), false, JSON.stringify(person));
    } else {
      assert.equal(res.enabled, true, JSON.stringify(person));
    }
    assert.deepEqual(who.asked, ['system_settings']);
  }
});

test('People enforced: a read is for the Owner and Admins; People is not asked while the feature is off', async (t) => {
  for (const role of ['owner', 'admin']) {
    const who = people({ role });
    const { ipc } = setup(t, { on: true, who });
    const res = await ipc.call('self:read', { part: 'identity' });
    assert.equal(res.data.ok, true, role);
    assert.deepEqual(who.asked, ['own_memory']);
  }
  for (const role of ['trusted', 'family']) {
    const { ipc, state } = setup(t, { on: true, who: people({ role }) });
    const res = await ipc.call('self:read', { part: 'identity' });
    assert.deepEqual([res.ok, res.data.ok, res.data.reason], [true, false, 'not_allowed'], role);
    assert.equal(state.calls, 0);
  }
  const guest = people({ role: 'guest' });
  const refused = await setup(t, { on: true, who: guest }).ipc.call('self:read', { part: 'goals' });
  // Nobody in particular: the gate's own word for it (a proof would open the question).
  assert.deepEqual([refused.ok, refused.code], [false, 'prove_first']);

  const off = people({ role: 'guest' });
  const quiet = await setup(t, { who: off }).ipc.call('self:read', { part: 'identity' });
  assert.equal(quiet.data.reason, 'off');
  assert.deepEqual(off.asked, []);
});

test('People in the log stage: the rules only write down, and the Owner / Admin check still holds', async (t) => {
  const trusted = setup(t, { on: true, who: people({ role: 'trusted', mode: 'log' }) });
  assert.equal((await trusted.ipc.call('self:read', { part: 'identity' })).data.reason, 'not_allowed');
  assert.equal((await trusted.ipc.call('self:set-enabled', { enabled: false })).code, 'not_allowed');
  assert.equal(trusted.self.enabled(), true);
  const owner = setup(t, { on: true, who: people({ role: 'owner', mode: 'log' }) });
  assert.equal((await owner.ipc.call('self:read', { part: 'identity' })).data.ok, true);
});

test('People enforced: the state (which parts are on, the last roll-up) is for the Owner and Admins only', async (t) => {
  for (const role of ['owner', 'admin']) {
    const res = await setup(t, { on: true, who: people({ role }) }).ipc.call('self:get-state');
    assert.deepEqual([res.ok, res.enabled], [true, true], role);
  }
  for (const role of ['trusted', 'family', 'guest']) {
    for (const on of [true, false]) {
      const res = await setup(t, { on, who: people({ role }) }).ipc.call('self:get-state');
      assert.deepEqual([res.ok, res.code], [false, 'not_allowed'], `${role} ${on}`);
      for (const key of ['enabled', 'parts', 'job', 'switches']) assert.equal(key in res, false, key);
    }
  }
  // People off: as before, the person at the screen sees it.
  assert.equal((await setup(t, { on: true }).ipc.call('self:get-state')).ok, true);
  assert.equal((await setup(t, { on: true, who: people({ on: false, role: 'guest' }) }).ipc.call('self:get-state')).ok, true);
});

// ── clearing the records ─────────────────────────────────────────────────────

/** A real database (the tests' SQLite) holding the six tables with one row in two of them. */
function recordsDb(t) {
  const { ShimDatabase } = require('./_memory-sqlite-shim');
  const { ensureTables } = require('../../electron/services/self/tables');
  const db = new ShimDatabase(':memory:');
  t.after(() => { try { db.close(); } catch { /* closed */ } });
  ensureTables(db);
  db.prepare("insert into self_metrics (day, ts, measure, value, created_at, updated_at) values ('2026-12-20', ?, 'tool_calls', 3, ?, ?)").run(T0, T0, T0);
  db.prepare("insert into self_events (ts, kind, created_at) values (?, 'roll_up', ?)").run(T0, T0);
  return db;
}
const rows = (db, table) => db.prepare(`select count(*) as n from ${table}`).get().n;

test('self:clear: the Owner or an Admin deletes the records, one table or all; nothing else is touched', async (t) => {
  const db = recordsDb(t);
  db.exec('create table keep_me (id integer primary key); insert into keep_me default values;');
  const { ipc } = setup(t, { on: true, db });
  const one = await ipc.call('self:clear', { table: 'self_metrics' });
  assert.deepEqual([one.ok, one.table, one.total, one.deleted.self_metrics], [true, 'self_metrics', 1, 1]);
  assert.deepEqual([rows(db, 'self_metrics'), rows(db, 'keep_me')], [0, 1]);
  assert.equal(rows(db, 'self_events') >= 1, true);

  const all = await ipc.call('self:clear');
  assert.deepEqual([all.ok, all.table], [true, 'all']);
  for (const table of TABLES) assert.ok(rows(db, table) <= 1, table); // at most the one line that says "cleared"
  assert.equal(rows(db, 'self_metrics'), 0);
  assert.equal(rows(db, 'keep_me'), 1);

  for (const badArg of [{ table: 'memories' }, { table: 'self_metrics; drop table keep_me' }, { table: 5 }, 'all', { table: null }]) {
    assert.equal((await ipc.call('self:clear', badArg)).code, 'bad_request', JSON.stringify(badArg));
  }
  assert.equal(rows(db, 'keep_me'), 1);
});

test('self:clear: works with the switch off (the records can always be removed), and makes no table', async (t) => {
  const db = recordsDb(t);
  const { ipc } = setup(t, { on: false, db });
  const res = await ipc.call('self:clear', {});
  assert.equal(res.ok, true);
  assert.equal(rows(db, 'self_metrics') + rows(db, 'self_events'), 0);

  // A database that never had the tables: nothing is created by asking.
  const { ShimDatabase } = require('./_memory-sqlite-shim');
  const { presentTables } = require('../../electron/services/self/tables');
  const empty = new ShimDatabase(':memory:');
  t.after(() => empty.close());
  const none = await setup(t, { on: false, db: empty }).ipc.call('self:clear', {});
  assert.deepEqual([none.ok, none.total], [true, 0]);
  assert.deepEqual(presentTables(empty), []);

  // No database open (memory off): said so, not "0 deleted".
  const closed = await setup(t, { on: true, db: null }).ipc.call('self:clear', {});
  assert.deepEqual([closed.ok, closed.code], [false, 'not_ready']);
});

test('self:clear: People enforced, only a proven Owner or Admin', async (t) => {
  const cases = [
    [{ role: 'owner', proven: true }, null],
    [{ role: 'admin', proven: true }, null],
    [{ role: 'owner', proven: false }, 'prove_first'],
    [{ role: 'trusted', proven: true }, 'not_allowed'],
    [{ role: 'family', proven: true }, 'not_allowed'],
    [{ role: 'guest' }, 'prove_first'],
  ];
  for (const [person, code] of cases) {
    const db = recordsDb(t);
    const who = people(person);
    const res = await setup(t, { on: true, who, db }).ipc.call('self:clear', {});
    if (code) {
      assert.deepEqual([res.ok, res.code], [false, code], JSON.stringify(person));
      assert.equal(rows(db, 'self_metrics'), 1, JSON.stringify(person));
    } else {
      assert.equal(res.ok, true, JSON.stringify(person));
      assert.equal(rows(db, 'self_metrics'), 0);
    }
    assert.deepEqual(who.asked, ['system_settings']);
  }
});

// ── the kept records: read, a person's own decision, a snapshot now ─────────

/** One open proposal, written the way the loop writes it: the rules over a prepared behaviour part. */
function withProposal(self) {
  const parts = { ok: true, behaviour: { ok: true, patterns: { ok: true, windowDays: 7, checked: { tools: { ok: true } }, patterns: [{ rule: 'tool_failing', subject: 'send_mail', calls: 14, errors: 6 }] } } };
  const done = self.recordParts.proposals.review(parts);
  assert.equal(done.ok, true, done.reason);
  return done.added[0].id;
}

test('self:records: the four kinds, read-only; off says "off"; a bad kind is refused', async (t) => {
  assert.deepEqual(RECORDS, ['decisions', 'reflections', 'proposals', 'snapshot']);
  assert.deepEqual(DECISIONS, ['accepted', 'dismissed']);
  const db = recordsDb(t);
  const { ipc, self } = setup(t, { on: true, db });
  const before = TABLES.map((table) => rows(db, table));
  for (const kind of RECORDS) {
    const res = await ipc.call('self:records', { kind });
    assert.deepEqual([res.ok, res.kind, res.data.ok], [true, kind, true], kind);
  }
  assert.deepEqual((await ipc.call('self:records', { kind: 'snapshot' })).data.recorded, false);
  assert.deepEqual((await ipc.call('self:records', { kind: 'decisions' })).data.total, 0);
  assert.deepEqual(TABLES.map((table) => rows(db, table)), before, 'a read wrote something');
  for (const badArg of [{ kind: 'memories' }, { kind: 'self_proposals' }, {}, 'proposals', { kind: 3 }]) {
    assert.equal((await ipc.call('self:records', badArg)).code, 'bad_request', JSON.stringify(badArg));
  }
  const id = withProposal(self);
  const list = await ipc.call('self:records', { kind: 'proposals' });
  assert.deepEqual(list.data.items.map((p) => [p.id, p.state, p.kind]), [[id, 'open', 'tool_failing']]);

  const off = setup(t, { on: false, db: recordsDb(t) });
  for (const kind of RECORDS) assert.equal((await off.ipc.call('self:records', { kind })).data.reason, 'off', kind);
});

test('self:proposal-decide: a person accepts or dismisses; the state and one audit row change, nothing else', async (t) => {
  const db = recordsDb(t);
  const { ipc, self, file } = setup(t, { on: true, db });
  const id = withProposal(self);
  const settings = fs.readFileSync(file, 'utf8');
  for (const badArg of [{ id, decision: 'approved' }, { id: 0, decision: 'accepted' }, { id: 1.5, decision: 'accepted' }, { id: '1', decision: 'accepted' }, { decision: 'accepted' }, { id }, 'accepted']) {
    assert.equal((await ipc.call('self:proposal-decide', badArg)).code, 'bad_request', JSON.stringify(badArg));
  }
  assert.equal((await ipc.call('self:proposal-decide', { id: 999, decision: 'accepted' })).code, 'not_found');
  const events = rows(db, 'self_events');
  const done = await ipc.call('self:proposal-decide', { id, decision: 'accepted' });
  assert.deepEqual(done, { ok: true, id, state: 'accepted', applied: false });
  assert.equal(rows(db, 'self_events'), events + 1);
  assert.equal(fs.readFileSync(file, 'utf8'), settings, 'the switches file was written');
  assert.equal((await ipc.call('self:proposal-decide', { id, decision: 'accepted' })).code, 'already_decided');
  // An accepted one may still be dismissed; a dismissal is final.
  assert.equal((await ipc.call('self:proposal-decide', { id, decision: 'dismissed' })).state, 'dismissed');
  assert.equal((await ipc.call('self:proposal-decide', { id, decision: 'accepted' })).code, 'already_decided');

  const off = setup(t, { on: false, db: recordsDb(t) });
  assert.equal((await off.ipc.call('self:proposal-decide', { id: 1, decision: 'accepted' })).code, 'off');
});

test('self:snapshot-now: one record is kept; a second inside 15 minutes is not, and says so', async (t) => {
  const db = recordsDb(t);
  const { ipc } = setup(t, { on: true, db });
  const kept = rows(db, 'self_snapshots');
  const first = await ipc.call('self:snapshot-now');
  assert.deepEqual([first.ok, first.stored.ok], [true, true]);
  assert.ok(Array.isArray(first.unread) && first.unread.some((u) => u.part === 'memory'), 'what could not be read is named');
  assert.equal(rows(db, 'self_snapshots'), kept + 1);
  const second = await ipc.call('self:snapshot-now');
  assert.deepEqual([second.ok, second.stored.ok, second.stored.reason], [true, false, 'too_soon']);
  assert.equal(rows(db, 'self_snapshots'), kept + 1);
  const shown = await ipc.call('self:records', { kind: 'snapshot' });
  assert.deepEqual([shown.data.recorded, shown.data.ts, shown.data.cause], [true, T0, 'manual']);

  assert.equal((await setup(t, { on: false, db: recordsDb(t) }).ipc.call('self:snapshot-now')).code, 'off');
});

test('the record channels: locked shows and changes nothing; People enforced, only a proven Owner or Admin decides', async (t) => {
  const db = recordsDb(t);
  const lockedSetup = setup(t, { on: true, db });
  const id = withProposal(lockedSetup.self);
  lockedSetup.state.locked = true;
  assert.equal((await lockedSetup.ipc.call('self:records', { kind: 'proposals' })).code, 'locked');
  assert.equal((await lockedSetup.ipc.call('self:proposal-decide', { id, decision: 'accepted' })).code, 'locked');
  assert.equal((await lockedSetup.ipc.call('self:snapshot-now')).code, 'locked');
  assert.equal(db.prepare('select state from self_proposals where id = ?').get(id).state, 'proposed');

  const cases = [
    [{ role: 'owner', proven: true }, null],
    [{ role: 'admin', proven: true }, null],
    [{ role: 'owner', proven: false }, 'prove_first'],
    [{ role: 'trusted', proven: true }, 'not_allowed'],
    [{ role: 'family', proven: true }, 'not_allowed'],
    [{ role: 'guest' }, 'prove_first'],
  ];
  for (const [person, code] of cases) {
    const who = people(person);
    const own = recordsDb(t);
    const { ipc, self } = setup(t, { on: true, who, db: own });
    const pid = withProposal(self);
    const res = await ipc.call('self:proposal-decide', { id: pid, decision: 'accepted' });
    assert.deepEqual(who.asked, ['system_settings'], JSON.stringify(person));
    if (code) {
      assert.deepEqual([res.ok, res.code], [false, code], JSON.stringify(person));
      assert.equal(own.prepare('select state from self_proposals where id = ?').get(pid).state, 'proposed', JSON.stringify(person));
    } else assert.deepEqual([res.ok, res.state, res.applied], [true, 'accepted', false], JSON.stringify(person));
  }
  for (const role of ['trusted', 'family']) {
    const { ipc } = setup(t, { on: true, who: people({ role }), db: recordsDb(t) });
    for (const kind of RECORDS) assert.equal((await ipc.call('self:records', { kind })).data.reason, 'not_allowed', `${role} ${kind}`);
    assert.equal((await ipc.call('self:snapshot-now')).code, 'not_allowed', role);
  }
  const guest = setup(t, { on: true, who: people({ role: 'guest' }), db: recordsDb(t) });
  assert.equal((await guest.ipc.call('self:records', { kind: 'decisions' })).code, 'prove_first');
  assert.equal((await guest.ipc.call('self:snapshot-now')).code, 'prove_first');
});

// ── the engine ───────────────────────────────────────────────────────────────

function manager(t, selfService) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'self-mgr-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mgr = new VoiceBetaManager({ userDataDir: dir });
  const posts = [];
  mgr._request = async (method, route, body) => { posts.push([method, route, body]); return { status: 200, data: { ok: true } }; };
  if (selfService) mgr.setSelf(selfService);
  return { mgr, posts };
}

test('the voice manager: the engine is told `self: true` only while the switch is on', (t) => {
  let on = false;
  const { mgr } = manager(t, { enabled: () => on, forEngine: async () => ({}) });
  assert.equal(mgr._selfOn(), false);
  on = true;
  assert.equal(mgr._selfOn(), true);
  // A service that cannot say, or none at all, is off.
  assert.equal(manager(t, { enabled: () => { throw new Error('x'); }, forEngine: async () => ({}) }).mgr._selfOn(), false);
  assert.equal(manager(t, null).mgr._selfOn(), false);
  const source = fs.readFileSync(path.join(ROOT, 'electron', 'services', 'voice-beta-manager.js'), 'utf8');
  assert.match(source, /if \(this\._selfOn\(\)\) payload\.self = true;/);
});

test('the voice manager: a `self` event is answered with POST /self/result, read-only', async (t) => {
  const asked = [];
  const { mgr, posts } = manager(t, { enabled: () => true, forEngine: async (action, args) => { asked.push([action, args]); return { at: T0, ok: true, part: args.part }; } });
  await mgr._onSelf({ id: 'a1', action: 'state', args: { part: 'identity', channel: 'typed' } });
  await mgr._onSelf({ id: 'a2', action: 'work', args: { channel: 'voice' } });
  assert.deepEqual(asked, [['state', { part: 'identity', channel: 'typed' }], ['work', { channel: 'voice' }]]);
  assert.deepEqual(posts[0], ['POST', '/self/result', { id: 'a1', result: { at: T0, ok: true, part: 'identity' } }]);

  // Anything else than the two reads is refused without asking the service.
  await mgr._onSelf({ id: 'a3', action: 'set', args: { enabled: true } });
  await mgr._onSelf({ id: 'a4', action: 'clear', args: {} });
  assert.equal(asked.length, 2);
  assert.equal(posts[2][2].result.ok, false);
  assert.equal(posts[2][2].result.reason, 'error');
  // A bad id is dropped; bad args become an empty object.
  await mgr._onSelf({ id: 'not ok!', action: 'state', args: {} });
  assert.equal(posts.length, 4);
  await mgr._onSelf({ id: 'a5', action: 'state', args: 'x' });
  assert.deepEqual(asked.at(-1), ['state', {}]);
});

test('the voice manager: no service is "off", and a service that throws is an error, never a made-up answer', async (t) => {
  const none = manager(t, null);
  await none.mgr._onSelf({ id: 'b1', action: 'state', args: { part: 'identity' } });
  assert.deepEqual([none.posts[0][2].result.ok, none.posts[0][2].result.reason], [false, 'off']);
  const broken = manager(t, { enabled: () => true, forEngine: async () => { throw new Error('sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWX'); } });
  await broken.mgr._onSelf({ id: 'b2', action: 'work', args: {} });
  assert.deepEqual([broken.posts[0][2].result.ok, broken.posts[0][2].result.reason], [false, 'error']);
  assert.equal(JSON.stringify(broken.posts).includes('sk-ant'), false);
});

test('the voice manager: the switch is pushed to a running engine, and provider health is only a running engine\'s', async (t) => {
  const { mgr, posts } = manager(t, { enabled: () => false, forEngine: async () => ({}) });
  assert.deepEqual(await mgr.pushSelf(), { ok: false, code: 'engine_stopped' });
  assert.equal(mgr.brainHealth(), null);
  mgr._brainHealth = { at: T0, providers: { anthropic: { state: 'closed' } } };
  assert.equal(mgr.brainHealth(), null); // no engine runs: an old reading is not shown as current
  mgr.child = {}; mgr.port = 1;
  assert.deepEqual(await mgr.pushSelf(), { ok: true });
  assert.deepEqual(posts.at(-1), ['POST', '/self/config', { on: false }]);
  assert.deepEqual(mgr.brainHealth(), { at: T0, providers: { anthropic: { state: 'closed' } } });
  mgr.child = null;
});

test('task summaries carry a step\'s check and the plan\'s approval only with the switch on, and only when the engine sent them', () => {
  const plain = taskSummary({ id: 'task-1', agent: 'research', goal: 'x', status: 'running', steps: [{ text: 'a', status: 'done' }] }, { self: true });
  assert.deepEqual(plain.steps, [{ text: 'a', status: 'done' }]);
  assert.equal('workflow' in plain, false);
  const raw = { id: 'wf-1', agent: 'workflow', goal: 'x', status: 'done', steps: [{ text: 'a', status: 'done', check: 'seen' }, { text: 'b', status: 'done', check: '' }], workflow: { approved: true, origin: 'voice' } };
  const flow = taskSummary(raw, { self: true });
  assert.deepEqual(flow.steps, [{ text: 'a', status: 'done', check: 'seen' }, { text: 'b', status: 'done' }]);
  assert.deepEqual(flow.workflow, { approved: true });
  assert.equal('workflow' in taskSummary({ id: 'wf-2', agent: 'workflow', goal: 'x', status: 'needs_input', workflow: { approved: null } }, { self: true }), false);

  // Off (the default): what the page and the phone receive is what it was before this feature.
  for (const off of [taskSummary(raw), taskSummary(raw, {}), taskSummary(raw, { self: false }), taskSummary(raw, { self: 'true' }), taskSummary(raw, { self: 1 })]) {
    assert.deepEqual(off.steps, [{ text: 'a', status: 'done' }, { text: 'b', status: 'done' }]);
    assert.equal('workflow' in off, false);
    assert.equal(JSON.stringify(off).includes('check'), false);
  }
  const { workflow: _w, steps: _s, ...restOn } = flow;
  const { steps: _s2, ...restOff } = taskSummary(raw);
  assert.deepEqual(restOff, restOn);

  // A summary kept from while the switch was on goes out plain once it is off.
  assert.deepEqual(plainTask(flow), taskSummary(raw));
  const untouched = taskSummary(raw);
  assert.equal(plainTask(untouched), untouched);
  assert.equal(plainTask(null), null);
});

test('the voice manager: a task update reaches the page with the extra fields only while the switch is on', (t) => {
  const raw = { id: 'wf-9', agent: 'workflow', goal: 'x', status: 'queued', steps: [{ text: 'a', status: 'done', check: 'seen' }], workflow: { approved: false } };
  for (const on of [false, true]) {
    const { mgr } = manager(t, { enabled: () => on, forEngine: async () => ({ ok: false }) });
    try { mgr._onTask({ task: raw }); } catch { /* the page side is not under test */ }
    const kept = mgr._tasks.get('wf-9');
    assert.ok(kept, 'the task is kept');
    assert.equal('workflow' in kept, on);
    assert.equal('check' in kept.steps[0], on);
  }
});

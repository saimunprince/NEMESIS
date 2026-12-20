'use strict';

// Self-awareness storage (SW-01): the six self_* tables (electron/services/self/tables.js).
// They are in the memory database but are NOT a memory migration: the store makes them by name
// the first time it is used while the switch is on. So: with the switch off the memory database is
// exactly what it was (same version, no backup, no self table), an older build still opens it
// afterwards, and a database another branch took to a higher version still gets the tables.
// Runs the real db.js / schema.js / store.js on node:sqlite (see _memory-sqlite-shim.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { openMemoryDb, closeMemoryDb } = require('../../electron/services/memory/db');
const { MIGRATIONS, SCHEMA_VERSION, migrate } = require('../../electron/services/memory/schema');
const { TABLES, TABLES_SQL, ensureTables, presentTables, tablesPresent } = require('../../electron/services/self/tables');
const { createSelfStore, TABLES: STORE_TABLES } = require('../../electron/services/self/store');
const { createSelf, createSelfConfig, MASTER } = require('../../electron/services/self');

const silent = { warn() {} };
// Removed when the run ends: a test's database is still open while its own hooks run.
const made = [];
process.on('exit', () => { for (const dir of made) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* a leftover temp folder is harmless */ } } });
const tmpDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-self-schema-'));
  made.push(dir);
  return dir;
};
const open = (dir, extra = {}) => openMemoryDb(dir, { driver: ShimDatabase, ...extra });
const version = (db) => Number(db.pragma('user_version', { simple: true }));
const columns = (db, table) => db.prepare(`pragma table_info(${table})`).all();
const names = (db, type) => db.prepare('select name from sqlite_master where type = ? order by name').all(type).map((r) => r.name);
const selfTables = (db) => names(db, 'table').filter((n) => n.startsWith('self_'));
const otherSql = (db) => db.prepare("select name, sql from sqlite_master where name not like 'self_%' and sql is not null order by name").all();
const noTimers = { setInterval: () => ({}), clearInterval() {} };

function memoryDb(t) {
  const db = new ShimDatabase(':memory:');
  migrate(db);
  t.after(() => db.close());
  return db;
}

// ── the tables are not a memory migration ────────────────────────────────────

test('the memory migrations do not know the self tables, and this build adds no migration for them', () => {
  // The self tables must not claim a place in the numbered list.
  for (const step of MIGRATIONS) assert.doesNotMatch(String(step), /self_/);
  assert.equal(SCHEMA_VERSION, MIGRATIONS.length);
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'services', 'memory', 'schema.js'), 'utf8');
  assert.doesNotMatch(src, /self_(snapshots|decisions|reflections|metrics|proposals|events)/);
});

test('tables.js names exactly the six tables the store uses, and only adds', () => {
  assert.deepEqual([...TABLES], [...STORE_TABLES]);
  const created = [...TABLES_SQL.matchAll(/create table if not exists (\w+)/g)].map((m) => m[1]).sort();
  assert.deepEqual(created, [...TABLES].sort());
  assert.equal(created.length, 6);
  const sql = TABLES_SQL.replace(/--.*$/gm, '');
  assert.doesNotMatch(sql, /\b(drop|rename|alter|update|delete|insert|replace|pragma)\b/i);
  // Every statement is a guarded create, and it names only self_ tables.
  for (const statement of sql.split(';').map((s) => s.trim()).filter(Boolean)) {
    assert.match(statement, /^create (unique )?(table|index) if not exists self_/i, statement.slice(0, 60));
  }
  for (const m of sql.matchAll(/\bon\s+(\w+)\s*\(/g)) assert.match(m[1], /^self_/, m[0]);
  assert.doesNotMatch(sql, /references/i);
  assert.doesNotMatch(sql, /user_version/i);
});

// ── finding 1: off means the memory database is not changed ──────────────────

test('OFF: opening an existing memory database with this build changes nothing (same version, no backup, no self table)', async (t) => {
  const dir = tmpDir(t);
  const first = open(dir);
  const at = version(first.db);
  const before = otherSql(first.db);
  closeMemoryDb(first.db);

  // This build again, self-awareness never switched on (no settings file).
  const again = open(dir);
  t.after(() => closeMemoryDb(again.db));
  assert.deepEqual(again.migrated, { from: at, to: at, applied: 0 });
  assert.equal(again.preMigrationBackup, null);
  assert.equal(fs.readdirSync(dir).filter((f) => f.includes('.bak-v')).length, 0);

  const file = path.join(dir, 'self-awareness.json');
  let asked = 0;
  const self = createSelf({ config: createSelfConfig({ file, log: silent }), getDb: () => { asked += 1; return again.db; }, log: silent, timers: noTimers });
  await self.forEngine('state', { part: 'all' });
  await self.rollUp('test');
  self.notify('task');
  self.store.recordEvent({ kind: 'k' });
  self.store.list('self_events');
  self.store.status();
  assert.equal(asked, 0, 'the database is not even asked for while off');
  assert.deepEqual(selfTables(again.db), []);
  assert.equal(version(again.db), at);
  assert.deepEqual(otherSql(again.db), before);
  assert.equal(fs.existsSync(file), false);
});

test('OFF: a build that knows only the memory migrations still opens the database afterwards', (t) => {
  const dir = tmpDir(t);
  closeMemoryDb(open(dir).db);
  closeMemoryDb(open(dir).db); // this build, switch off
  const older = open(dir, { migrations: MIGRATIONS }); // the list main has today
  t.after(() => closeMemoryDb(older.db));
  assert.equal(older.migrated.applied, 0);
});

test('the user\'s Clear while off never creates a table: there is nothing to delete', (t) => {
  const db = memoryDb(t);
  const store = createSelfStore({ getDb: () => db, isEnabled: () => false, log: silent });
  const cleared = store.clear('all');
  assert.equal(cleared.ok, true);
  assert.equal(cleared.total, 0);
  assert.equal(cleared.recorded, false);
  assert.equal(cleared.tables, 'absent');
  assert.equal(store.deleteProposal(1).reason, 'not_found');
  assert.deepEqual(selfTables(db), []);
});

// ── the tables appear on first use while on ──────────────────────────────────

test('ON: the first store call creates the six tables, leaves the version and every other table as they were', (t) => {
  const dir = tmpDir(t);
  const opened = open(dir);
  t.after(() => closeMemoryDb(opened.db));
  const before = otherSql(opened.db);
  const at = version(opened.db);
  let on = false;
  const store = createSelfStore({ getDb: () => opened.db, isEnabled: () => on, log: silent });
  assert.equal(store.recordEvent({ kind: 'k' }).reason, 'off');
  assert.deepEqual(selfTables(opened.db), []);

  on = true;
  assert.equal(store.recordEvent({ kind: 'switched_on' }).ok, true);
  assert.deepEqual(selfTables(opened.db).sort(), [...TABLES].sort());
  assert.equal(version(opened.db), at, 'user_version is not touched');
  assert.deepEqual(otherSql(opened.db), before);
  assert.equal(fs.readdirSync(dir).filter((f) => f.includes('.bak-v')).length, 0);
  assert.equal(opened.db.prepare('select count(*) as n from self_events').get().n, 1);

  // Off again: the rows stay, nothing is written, and Clear still works.
  on = false;
  assert.equal(store.recordEvent({ kind: 'k' }).reason, 'off');
  const cleared = store.clear('self_events');
  assert.equal(cleared.ok, true);
  assert.equal(cleared.total, 1);
  assert.equal(cleared.recorded, false);
});

test('ON: a read is enough to create the tables, and status answers real zeros for them', (t) => {
  const db = memoryDb(t);
  const store = createSelfStore({ getDb: () => db, isEnabled: () => true, log: silent });
  const status = store.status();
  assert.equal(status.ok, true);
  for (const table of TABLES) assert.equal(status.tables[table].rows, 0, table);
  assert.equal(tablesPresent(db), true);
});

test('an older build opens a database that holds the self tables, and leaves them and their rows alone', (t) => {
  const dir = tmpDir(t);
  const here = open(dir);
  const store = createSelfStore({ getDb: () => here.db, isEnabled: () => true, log: silent });
  assert.equal(store.recordEvent({ kind: 'kept' }).ok, true);
  closeMemoryDb(here.db);

  const older = open(dir, { migrations: MIGRATIONS });
  t.after(() => closeMemoryDb(older.db));
  assert.equal(older.migrated.applied, 0);
  assert.equal(older.db.prepare('select kind from self_events').get().kind, 'kept');
});

// ── finding 2: no place in a numbered list, so no merge-order risk ───────────

test('a database another branch took to a higher version with its own step still gets the self tables', (t) => {
  const dir = tmpDir(t);
  const theirs = [...MIGRATIONS, 'create table if not exists arduino_boards (id integer primary key);'];
  closeMemoryDb(open(dir, { migrations: theirs }).db);

  const merged = open(dir, { migrations: theirs }); // the merged build knows their step too
  t.after(() => closeMemoryDb(merged.db));
  assert.equal(merged.migrated.applied, 0);
  assert.deepEqual(selfTables(merged.db), []);
  const store = createSelfStore({ getDb: () => merged.db, isEnabled: () => true, log: silent });
  assert.equal(store.upsertMetric({ day: '2026-12-20', measure: 'x', value: 1 }).ok, true);
  assert.equal(store.status().ok, true);
  assert.deepEqual(selfTables(merged.db).sort(), [...TABLES].sort());
  assert.equal(version(merged.db), theirs.length);
  assert.ok(names(merged.db, 'table').includes('arduino_boards'));
});

test('a database where some self tables already exist gets only the missing ones, and keeps its rows', (t) => {
  const db = memoryDb(t);
  db.exec("create table self_events (id integer primary key, ts integer not null, profile_id text not null default '', kind text not null, actor text not null default 'system', detail text not null default '{}', created_at integer not null)");
  db.prepare("insert into self_events(ts, kind, created_at) values (5, 'kept', 5)").run();
  assert.deepEqual(presentTables(db), ['self_events']);
  assert.equal(tablesPresent(db), false);
  const store = createSelfStore({ getDb: () => db, isEnabled: () => true, log: silent });
  assert.equal(store.list('self_events').rows[0].kind, 'kept');
  assert.equal(tablesPresent(db), true);
  // Running the statements again changes nothing.
  ensureTables(db);
  ensureTables(db);
  assert.equal(db.prepare('select count(*) as n from self_events').get().n, 1);
});

test('tables that cannot be created: the store answers "error", never a zero', (t) => {
  const db = memoryDb(t);
  const broken = new Proxy(db, { get: (target, prop) => (prop === 'exec' ? () => { throw new Error('disk is full'); } : typeof target[prop] === 'function' ? target[prop].bind(target) : target[prop]) });
  const store = createSelfStore({ getDb: () => broken, isEnabled: () => true, log: silent });
  const written = store.recordEvent({ kind: 'k' });
  assert.equal(written.ok, false);
  assert.equal(written.reason, 'error');
  const status = store.status();
  assert.equal(status.ok, false);
  assert.equal(status.reason, 'error');
  for (const table of TABLES) assert.equal(status.tables[table].rows, null, table);
});

// ── the shape ────────────────────────────────────────────────────────────────

test('every self table has a time, a profile and a written-at column, and indexes on time', (t) => {
  const db = memoryDb(t);
  ensureTables(db);
  const indexes = names(db, 'index');
  for (const table of TABLES) {
    const byName = Object.fromEntries(columns(db, table).map((c) => [c.name, c]));
    for (const c of ['id', 'ts', 'profile_id', 'created_at']) assert.ok(byName[c], `${table}.${c}`);
    assert.equal(byName.ts.notnull, 1, `${table}.ts not null`);
    assert.equal(byName.created_at.notnull, 1, `${table}.created_at not null`);
    assert.equal(byName.profile_id.notnull, 1, `${table}.profile_id not null`);
    assert.equal(byName.profile_id.dflt_value, "''", `${table}.profile_id defaults to no person`);
    assert.ok(indexes.some((i) => i.startsWith(`${table}_`)), `${table} has an index`);
  }
  for (const i of ['self_snapshots_ts', 'self_snapshots_profile', 'self_decisions_ts', 'self_decisions_profile', 'self_decisions_task',
    'self_reflections_task', 'self_reflections_ts', 'self_reflections_profile', 'self_metrics_day', 'self_metrics_measure',
    'self_proposals_state', 'self_proposals_profile', 'self_events_ts', 'self_events_kind']) assert.ok(indexes.includes(i), i);
  assert.ok(columns(db, 'self_snapshots').some((c) => c.name === 'schema_version' && c.notnull === 1));
  for (const table of ['self_decisions', 'self_metrics', 'self_proposals']) assert.ok(columns(db, table).some((c) => c.name === 'updated_at'), table);
  // A metric with no measurement is a null, so the column must allow it.
  assert.equal(columns(db, 'self_metrics').find((c) => c.name === 'value').notnull, 0);
});

test('the database itself refuses a second reflection for a task and a second row for a day and measure', (t) => {
  const db = memoryDb(t);
  ensureTables(db);
  const reflect = () => db.prepare("insert into self_reflections(ts, task_id, achieved, created_at) values (1, 'task-1', 'all', 1)").run();
  reflect();
  assert.throws(reflect, /UNIQUE/i);
  const metric = (profile) => db.prepare("insert into self_metrics(day, ts, profile_id, measure, value, created_at, updated_at) values ('2026-12-20', 1, ?, 'tasks_done', 3, 1, 1)").run(profile);
  metric('');
  assert.throws(() => metric(''), /UNIQUE/i);
  metric('p1'); // another person's row for the same day is its own row
});

test('switching it on in Settings is what creates the tables: the switch is saved, then written to self_events', (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, 'self-awareness.json');
  const db = memoryDb(t);
  const self = createSelf({ config: createSelfConfig({ file, log: silent }), getDb: () => db, log: silent, timers: noTimers });
  assert.deepEqual(selfTables(db), []);
  assert.equal(self.setEnabled(true).enabled, true);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))[MASTER], true);
  assert.deepEqual(selfTables(db).sort(), [...TABLES].sort());
  assert.equal(db.prepare("select count(*) as n from self_events where kind = 'switched_on'").get().n, 1);
  self.stop();
});

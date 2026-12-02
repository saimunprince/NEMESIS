'use strict';

// Memory schema versioning (B8): fresh create, upgrade from v1 with a backup,
// refusal of a newer file, idempotent steps, and rollback of a failed step.
// Runs the real db.js/schema.js on node:sqlite (see _memory-sqlite-shim.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { openMemoryDb, closeMemoryDb, dbPath } = require('../../electron/services/memory/db');
const { MIGRATIONS, SCHEMA_VERSION, SchemaTooNewError, migrate } = require('../../electron/services/memory/schema');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mem-mig-'));
const open = (dir, extra = {}) => openMemoryDb(dir, { driver: ShimDatabase, ...extra });
const columns = (db, table) => db.prepare(`pragma table_info(${table})`).all().map((c) => c.name);
const version = (db) => Number(db.pragma('user_version', { simple: true }));

function insertV1Memory(db, text) {
  db.prepare(`insert into memories(uid, type, text_original, fold, skel, origin, mentioned_at, recorded_at,
    content_hash, updated_at) values (?, 'preference', ?, ?, '', 'stated', 1, 1, ?, 1)`)
    .run(`m_${Math.random().toString(16).slice(2, 14)}`, text, text.toLowerCase(), `h-${text}`);
}

test('schema version equals the number of migrations and is at least 2', () => {
  assert.equal(SCHEMA_VERSION, MIGRATIONS.length);
  assert.ok(SCHEMA_VERSION >= 2);
});

test('fresh create: runs every step, adds provenance columns, makes no backup', () => {
  const dir = tmpDir();
  const opened = open(dir);
  try {
    assert.deepEqual(opened.migrated, { from: 0, to: SCHEMA_VERSION, applied: SCHEMA_VERSION });
    assert.equal(opened.preMigrationBackup, null);
    assert.equal(version(opened.db), SCHEMA_VERSION);
    const cols = columns(opened.db, 'memories');
    for (const c of ['source', 'source_ref', 'subject_key']) assert.ok(cols.includes(c), c);
  } finally { closeMemoryDb(opened.db); }

  // Opening again is a no-op.
  const again = open(dir);
  try {
    assert.equal(again.migrated.applied, 0);
    assert.equal(again.preMigrationBackup, null);
  } finally { closeMemoryDb(again.db); }
});

test('upgrade from v1: backup <db>.bak-v1 first, old rows become source=legacy', () => {
  const dir = tmpDir();
  const v1 = open(dir, { migrations: [MIGRATIONS[0]] });
  insertV1Memory(v1.db, 'I like green tea');
  assert.equal(version(v1.db), 1);
  closeMemoryDb(v1.db);

  const up = open(dir);
  try {
    assert.equal(up.migrated.from, 1);
    assert.equal(up.migrated.to, SCHEMA_VERSION);
    assert.equal(up.preMigrationBackup, `${dbPath(dir)}.bak-v1`);
    assert.ok(fs.existsSync(up.preMigrationBackup));
    const row = up.db.prepare('select text_original, source, source_ref, subject_key from memories').get();
    assert.deepEqual(row, { text_original: 'I like green tea', source: 'legacy', source_ref: null, subject_key: null });
  } finally { closeMemoryDb(up.db); }

  // The backup is the untouched v1 file.
  const bak = new ShimDatabase(`${dbPath(dir)}.bak-v1`, { readonly: true, fileMustExist: true });
  try {
    assert.equal(version(bak), 1);
    assert.ok(!columns(bak, 'memories').includes('source'));
    assert.equal(bak.prepare('select count(*) as n from memories').get().n, 1);
  } finally { bak.close(); }
});

test('a second backup for the same old version does not overwrite the first', () => {
  const dir = tmpDir();
  const file = dbPath(dir);
  const v1 = open(dir, { migrations: [MIGRATIONS[0]] });
  closeMemoryDb(v1.db);
  fs.writeFileSync(`${file}.bak-v1`, 'older copy');
  const up = open(dir, { now: new Date(2026, 0, 2, 3, 4, 5).getTime() });
  try {
    assert.match(up.preMigrationBackup, /\.bak-v1-20260102-030405$/);
    assert.equal(fs.readFileSync(`${file}.bak-v1`, 'utf8'), 'older copy');
  } finally { closeMemoryDb(up.db); }
});

test('refuses a database newer than the code knows, says so, and leaves the file alone', () => {
  const dir = tmpDir();
  const first = open(dir);
  first.db.pragma('user_version = 99');
  closeMemoryDb(first.db);
  const before = fs.readFileSync(dbPath(dir));

  assert.throws(() => open(dir), (err) => {
    assert.ok(err instanceof SchemaTooNewError);
    assert.equal(err.code, 'MEMORY_SCHEMA_TOO_NEW');
    assert.equal(err.found, 99);
    assert.equal(err.known, SCHEMA_VERSION);
    assert.match(err.message, /version 99/);
    assert.match(err.message, /Update the app/);
    return true;
  });
  assert.deepEqual(fs.readFileSync(dbPath(dir)), before);
  assert.ok(!fs.existsSync(`${dbPath(dir)}-wal`) || fs.statSync(`${dbPath(dir)}-wal`).size === 0);
});

test('migrate() itself also refuses a newer version', () => {
  const db = new ShimDatabase(':memory:');
  db.pragma('user_version = 7');
  assert.throws(() => migrate(db, [MIGRATIONS[0]]), SchemaTooNewError);
  db.close();
});

test('steps are idempotent: v2 still applies when a column already exists', () => {
  const db = new ShimDatabase(':memory:');
  migrate(db, [MIGRATIONS[0]]);
  db.exec("alter table memories add column source text not null default 'legacy'");
  const r = migrate(db);
  assert.equal(r.to, SCHEMA_VERSION);
  assert.ok(columns(db, 'memories').includes('subject_key'));
  db.close();
});

test('a failing step rolls back completely and keeps the old version', () => {
  const db = new ShimDatabase(':memory:');
  migrate(db, [MIGRATIONS[0]]);
  const broken = [MIGRATIONS[0], 'create table half_done(a integer); this is not sql;'];
  assert.throws(() => migrate(db, broken));
  assert.equal(version(db), 1);
  const exists = db.prepare("select count(*) as n from sqlite_master where name = 'half_done'").get().n;
  assert.equal(exists, 0);
  db.close();
});

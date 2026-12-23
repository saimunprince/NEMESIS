'use strict';

// Clean-room acceptance tests for electron/services/memory/db.js (docs/cleanroom/memory.md, B2).
// Black-box: public exports only, temp folders, node:sqlite through the test shim, and a fake
// database object where only `backup(file)` is needed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const memDb = require('../../electron/services/memory/db');

const {
  openMemoryDb, closeMemoryDb, quickCheck, dbPath, backupDir, memoryDir, listBackups, pruneBackups,
  backupNow, mirrorBackup, verifyBackup, backupDue, loadDriver, getDriverError,
} = memDb;

const made = [];
process.on('exit', () => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* leftover */ } } });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-cr-db-')); made.push(d); return d; };
const local = (y, mo, d, h = 12, mi = 0, s = 0) => new Date(y, mo - 1, d, h, mi, s).getTime();
const p2 = (n) => String(n).padStart(2, '0');
const nameAt = (t) => { const d = new Date(t); return `memory-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}.db`; };
const putBackup = (base, t, body = 'x') => { fs.mkdirSync(backupDir(base), { recursive: true }); fs.writeFileSync(path.join(backupDir(base), nameAt(t)), body); };
const HOUR = 3600 * 1000;

test('path helpers: the folder is the given base, file memory.db, backups in backups/', () => {
  const base = path.join('x', 'acct');
  assert.equal(memoryDir(base), base);
  assert.equal(dbPath(base), path.join(base, 'memory.db'));
  assert.equal(backupDir(base), path.join(base, 'backups'));
});

test('openMemoryDb on an empty folder: creates folders and file, migrates, sets the pragmas', (t) => {
  const base = path.join(tmp(), 'nested', 'acct');
  const out = openMemoryDb(base, { driver: ShimDatabase });
  t.after(() => closeMemoryDb(out.db));
  assert.equal(out.file, dbPath(base));
  assert.ok(fs.existsSync(out.file));
  assert.ok(fs.statSync(backupDir(base)).isDirectory());
  assert.equal(out.preMigrationBackup, null);
  assert.deepEqual(out.migrated, { from: 0, to: 4, applied: 4 });
  assert.equal(String(out.db.pragma('journal_mode', { simple: true })).toLowerCase(), 'wal');
  assert.equal(Number(out.db.pragma('foreign_keys', { simple: true })), 1);
  assert.equal(Number(out.db.pragma('busy_timeout', { simple: true })), 5000);
  assert.equal(Number(out.db.pragma('synchronous', { simple: true })), 1);
});

test('reopening a current file applies nothing and makes no pre-upgrade copy', (t) => {
  const base = tmp();
  closeMemoryDb(openMemoryDb(base, { driver: ShimDatabase }).db);
  const again = openMemoryDb(base, { driver: ShimDatabase });
  t.after(() => closeMemoryDb(again.db));
  assert.deepEqual(again.migrated, { from: 4, to: 4, applied: 0 });
  assert.equal(again.preMigrationBackup, null);
  assert.deepEqual(fs.readdirSync(base).filter((n) => n.includes('.bak-')), []);
});

test('without a driver option and no loadable native driver, open throws a clear error', () => {
  if (loadDriver()) return; // the native driver loads here: nothing to check
  assert.ok(getDriverError() instanceof Error);
  assert.throws(() => openMemoryDb(tmp()), /Memory database driver did not load/);
  assert.deepEqual(verifyBackup(path.join(tmp(), 'none.db')), { ok: false, error: 'driver' });
});

test('quickCheck is true for a healthy open database and false when the check throws', (t) => {
  const { db } = openMemoryDb(tmp(), { driver: ShimDatabase });
  assert.equal(quickCheck(db), true);
  closeMemoryDb(db);
  assert.equal(quickCheck(db), false);
  assert.equal(quickCheck({ pragma() { throw new Error('x'); } }), false);
});

test('closeMemoryDb tolerates null, an already closed handle and a second call', () => {
  closeMemoryDb(null);
  const { db } = openMemoryDb(tmp(), { driver: ShimDatabase });
  closeMemoryDb(db);
  closeMemoryDb(db);
  assert.equal(db.open, false);
});

test('listBackups: only memory-YYYYMMDD-HHMMSS.db names, newest first, with at and size; no folder = []', () => {
  const base = tmp();
  assert.deepEqual(listBackups(base), []);
  putBackup(base, local(2026, 3, 1, 9, 5, 7), 'abc');
  putBackup(base, local(2026, 3, 2, 9));
  fs.writeFileSync(path.join(backupDir(base), 'memory-2026.db'), 'x');
  fs.writeFileSync(path.join(backupDir(base), 'notes.txt'), 'x');
  const list = listBackups(base);
  assert.deepEqual(list.map((b) => b.name), [nameAt(local(2026, 3, 2, 9)), 'memory-20260301-090507.db']);
  assert.equal(list[1].at, local(2026, 3, 1, 9, 5, 7));
  assert.equal(list[1].size, 3);
  assert.equal(list[1].file, path.join(backupDir(base), 'memory-20260301-090507.db'));
});

test('pruneBackups: one backup is never pruned; several on one day keep only the newest', () => {
  const base = tmp();
  putBackup(base, local(2026, 5, 10, 8));
  assert.deepEqual(pruneBackups(base), []);
  putBackup(base, local(2026, 5, 10, 12));
  putBackup(base, local(2026, 5, 10, 18));
  fs.writeFileSync(path.join(backupDir(base), 'keep-me.txt'), 'x');
  const pruned = pruneBackups(base).sort();
  assert.deepEqual(pruned, [nameAt(local(2026, 5, 10, 8)), nameAt(local(2026, 5, 10, 12))].sort());
  assert.deepEqual(listBackups(base).map((b) => b.name), [nameAt(local(2026, 5, 10, 18))]);
  assert.ok(fs.existsSync(path.join(backupDir(base), 'keep-me.txt')));
});

test('pruneBackups: one backup per month for 14 months keeps the newest 12', () => {
  const base = tmp();
  // 2025-01 .. 2025-12, then 2026-01 and 2026-02, each on the 15th
  for (let i = 0; i < 14; i += 1) putBackup(base, local(2025 + Math.floor(i / 12), (i % 12) + 1, 15));
  const pruned = pruneBackups(base).sort();
  assert.deepEqual(pruned, [nameAt(local(2025, 1, 15)), nameAt(local(2025, 2, 15))].sort());
  assert.equal(listBackups(base).length, 12);
});

test('backupNow: names the file by local time, replaces a same-name file, reports size, prunes, mirrors', async () => {
  const base = tmp();
  const mirror = path.join(tmp(), 'mirror');
  const now = local(2026, 1, 15, 10, 20, 30);
  const fake = { backup: async (file) => { fs.writeFileSync(file, 'hello'); } };
  putBackup(base, now, 'old-content-longer');
  const out = await backupNow(fake, base, now, mirror);
  assert.equal(out.file, path.join(backupDir(base), 'memory-20260115-102030.db'));
  assert.equal(out.size, 5);
  assert.equal(fs.readFileSync(out.file, 'utf8'), 'hello');
  assert.deepEqual(out.pruned, []);
  assert.equal(out.mirrored, path.join(mirror, 'memory-20260115-102030.db'));
  assert.equal(fs.readFileSync(out.mirrored, 'utf8'), 'hello');
  const noMirror = await backupNow(fake, base, now + HOUR);
  assert.equal(noMirror.mirrored, null);
  assert.deepEqual(noMirror.pruned, ['memory-20260115-102030.db']);
});

test('mirrorBackup keeps only the newest two backup copies and returns null on failure', () => {
  const src = tmp();
  const mirror = path.join(tmp(), 'm');
  const names = [local(2026, 1, 1), local(2026, 1, 2), local(2026, 1, 3)].map(nameAt);
  for (const n of names) {
    fs.writeFileSync(path.join(src, n), n);
    assert.equal(mirrorBackup(path.join(src, n), mirror), path.join(mirror, n));
  }
  fs.writeFileSync(path.join(mirror, 'other.txt'), 'x');
  mirrorBackup(path.join(src, names[2]), mirror);
  assert.deepEqual(fs.readdirSync(mirror).sort(), [names[1], names[2], 'other.txt'].sort());
  const blocker = path.join(tmp(), 'file');
  fs.writeFileSync(blocker, 'x');
  assert.equal(mirrorBackup(path.join(src, names[0]), path.join(blocker, 'sub')), null);
});

test('verifyBackup opens the copy read-only and reports counts and version; a bad file gives ok:false', () => {
  const base = tmp();
  const { db } = openMemoryDb(base, { driver: ShimDatabase });
  db.prepare("insert into sessions(id, channel, started_at, last_turn_at) values ('voice:a', 'voice', 1, 1)").run();
  db.prepare(`insert into turns(session_id, ts, speaker, channel, text, fold, skel, created_at)
    values ('voice:a', 1, 'user', 'voice', 'hi', 'hi', 'h', 1)`).run();
  closeMemoryDb(db);
  const before = fs.readFileSync(dbPath(base));
  assert.deepEqual(verifyBackup(dbPath(base), { driver: ShimDatabase }), { ok: true, turns: 1, memories: 0, version: 4 });
  assert.ok(before.equals(fs.readFileSync(dbPath(base))));
  const missing = verifyBackup(path.join(base, 'nope.db'), { driver: ShimDatabase });
  assert.equal(missing.ok, false);
  assert.equal(typeof missing.error, 'string');
  const junk = path.join(base, 'junk.db');
  fs.writeFileSync(junk, 'this is not sqlite at all, just text'.repeat(50));
  assert.equal(verifyBackup(junk, { driver: ShimDatabase }).ok, false);
});

test('backupDue: true with no backup, false within 20 hours of the newest, true from 20 hours', () => {
  const base = tmp();
  const t0 = local(2026, 4, 1, 6);
  assert.equal(backupDue(base, t0), true);
  putBackup(base, t0);
  assert.equal(backupDue(base, t0 + 19 * HOUR), false);
  assert.equal(backupDue(base, t0 + 20 * HOUR), true);
});

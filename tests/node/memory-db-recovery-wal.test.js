'use strict';
// electron/services/memory/db.js recoverDamagedDb: the journal files (-wal, -shm) of the damaged
// database must leave with it. If one of them cannot be moved, nothing is restored and nothing is
// moved: a restored backup must never sit beside the old database's journal.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { dbPath, backupDir, recoverDamagedDb } = require('../../electron/services/memory/db');
const { MemoryService } = require('../../electron/services/memory/service');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mem-wal-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mem-wal-src-'));
  const svc = new MemoryService({ baseDir: src, driver: ShimDatabase });
  assert.deepEqual(svc.init(), { ok: true });
  svc.remember({ text: 'My sister lives in Dhaka', source: 'voice' });
  svc.shutdown();
  fs.mkdirSync(backupDir(dir), { recursive: true });
  fs.copyFileSync(dbPath(src), path.join(backupDir(dir), 'memory-20261210-100000.db'));
  fs.rmSync(src, { recursive: true, force: true });
  const file = dbPath(dir);
  fs.writeFileSync(file, Buffer.alloc(8192, 0x41));
  fs.writeFileSync(`${file}-wal`, 'old journal');
  fs.writeFileSync(`${file}-shm`, 'old index');
  return { dir, file };
}

function renameRefusing(t, tailToRefuse) {
  const real = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (String(from).endsWith(tailToRefuse)) throw Object.assign(new Error('EBUSY: held by another program'), { code: 'EBUSY' });
    return real(from, to);
  };
  t.after(() => { fs.renameSync = real; });
  return () => { fs.renameSync = real; };
}

test('the journal cannot be moved: nothing is restored, the damaged database and its journal stay together', (t) => {
  const { dir, file } = setup(t);
  const heal = renameRefusing(t, '-wal');
  const r = recoverDamagedDb(dir, { now: Date.UTC(2026, 11, 23), driver: ShimDatabase });
  heal();
  assert.equal(r.ok, false);
  assert.equal(fs.readFileSync(file).length, 8192, 'the damaged database is where it was, no backup was copied over it');
  assert.equal(fs.readFileSync(`${file}-wal`, 'utf8'), 'old journal');
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((n) => n.includes('.damaged-')), [], 'nothing was moved aside');
});

test('the database itself cannot be moved: the journal is put back', (t) => {
  const { dir, file } = setup(t);
  const heal = renameRefusing(t, 'memory.db');
  const r = recoverDamagedDb(dir, { now: Date.UTC(2026, 11, 23), driver: ShimDatabase });
  heal();
  assert.equal(r.ok, false);
  assert.equal(fs.readFileSync(`${file}-wal`, 'utf8'), 'old journal');
  assert.equal(fs.readFileSync(file).length, 8192);
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((n) => n.includes('.damaged-')), []);
});

test('everything moves: the backup is restored with no old journal beside it', (t) => {
  const { dir, file } = setup(t);
  const r = recoverDamagedDb(dir, { now: Date.UTC(2026, 11, 23), driver: ShimDatabase });
  assert.equal(r.ok, true);
  assert.equal(r.restoredFrom, 'memory-20261210-100000.db');
  assert.equal(fs.existsSync(`${file}-wal`), false);
  assert.equal(fs.existsSync(`${file}-shm`), false);
  assert.equal(fs.readFileSync(`${file}-wal${r.movedTo.slice(file.length)}`, 'utf8'), 'old journal');
});

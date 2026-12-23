'use strict';
// PS-03: a damaged memory database is detected at open, moved aside (never deleted), the newest good
// backup is put in its place (else memory starts empty), and the status carries a notice for the page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { openMemoryDb, closeMemoryDb, dbPath, backupDir, recoverDamagedDb } = require('../../electron/services/memory/db');
const { MemoryService } = require('../../electron/services/memory/service');

const tmpDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mem-recover-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** A real, healthy memory database with one memory in it, saved as a backup named for `at`. */
function makeBackup(dir, name, text) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mem-src-'));
  const svc = new MemoryService({ baseDir: tmp, driver: ShimDatabase });
  assert.deepEqual(svc.init(), { ok: true });
  assert.equal(svc.remember({ text, source: 'voice' }).ok, true);
  svc.shutdown();
  fs.mkdirSync(backupDir(dir), { recursive: true });
  fs.copyFileSync(dbPath(tmp), path.join(backupDir(dir), name));
  fs.rmSync(tmp, { recursive: true, force: true });
}

const garbage = (dir) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(dbPath(dir), Buffer.alloc(8192, 0x41));
};

test('recoverDamagedDb: moves the bad file aside and restores the newest backup that opens', (t) => {
  const dir = tmpDir(t);
  makeBackup(dir, 'memory-20261201-100000.db', 'My sister lives in Dhaka');
  makeBackup(dir, 'memory-20261210-100000.db', 'My favourite colour is green');
  // The newest file in the folder is itself broken: it is skipped.
  fs.writeFileSync(path.join(backupDir(dir), 'memory-20261220-100000.db'), 'not a database');
  garbage(dir);
  const r = recoverDamagedDb(dir, { now: Date.UTC(2026, 11, 23), driver: ShimDatabase });
  assert.equal(r.ok, true);
  assert.equal(r.restoredFrom, 'memory-20261210-100000.db');
  assert.ok(fs.existsSync(r.movedTo), 'the damaged file is kept, not deleted');
  assert.equal(fs.readFileSync(r.movedTo).length, 8192);
  const { db } = openMemoryDb(dir, { driver: ShimDatabase });
  assert.equal(db.prepare('select text_original as t from memories').get().t, 'My favourite colour is green');
  closeMemoryDb(db);
});

test('recoverDamagedDb: no good backup → nothing copied, the caller starts empty', (t) => {
  const dir = tmpDir(t);
  garbage(dir);
  const r = recoverDamagedDb(dir, { driver: ShimDatabase });
  assert.equal(r.ok, true);
  assert.equal(r.restoredFrom, null);
  assert.equal(fs.existsSync(dbPath(dir)), false);
  assert.ok(fs.existsSync(r.movedTo));
});

test('MemoryService.init: a file that is not a database is recovered from a backup and the status says so', (t) => {
  const dir = tmpDir(t);
  makeBackup(dir, 'memory-20261210-100000.db', 'I work at the hospital');
  garbage(dir);
  const logs = [];
  const svc = new MemoryService({ baseDir: dir, driver: ShimDatabase, log: (lvl, msg) => logs.push(msg) });
  assert.deepEqual(svc.init(), { ok: true });
  const status = svc.status();
  assert.equal(status.ready, true);
  assert.equal(status.stats.memories, 1);
  assert.equal(status.recovery.restoredFrom, 'memory-20261210-100000.db');
  assert.equal(status.recovery.cause, 'open_failed');
  assert.ok(fs.existsSync(status.recovery.movedTo));
  assert.ok(logs.some((m) => /moved to/.test(m)));
  svc.shutdown?.();
});

test('MemoryService.init: no backup → memory starts empty, with a notice; a healthy file gets no notice', (t) => {
  const dir = tmpDir(t);
  garbage(dir);
  const svc = new MemoryService({ baseDir: dir, driver: ShimDatabase });
  assert.deepEqual(svc.init(), { ok: true });
  const status = svc.status();
  assert.equal(status.ready, true);
  assert.equal(status.stats.memories, 0);
  assert.equal(status.recovery.restoredFrom, null);
  svc.shutdown?.();

  const fine = tmpDir(t);
  const ok = new MemoryService({ baseDir: fine, driver: ShimDatabase });
  assert.deepEqual(ok.init(), { ok: true });
  assert.equal(ok.status().recovery, undefined);
  ok.shutdown?.();
});

test('MemoryService.init: a file that cannot be opened for another reason (locked, upgrade step) is NOT swapped for a backup', (t) => {
  const dir = tmpDir(t);
  makeBackup(dir, 'memory-20261210-100000.db', 'Old backup memory');
  fs.writeFileSync(dbPath(dir), 'placeholder');
  class Locked {
    constructor() { const e = new Error('unable to open database file'); e.code = 'SQLITE_CANTOPEN'; throw e; }
  }
  const svc = new MemoryService({ baseDir: dir, driver: Locked });
  const r = svc.init();
  assert.equal(r.ok, false);
  assert.equal(svc.status().recovery, undefined);
  assert.equal(fs.readFileSync(dbPath(dir), 'utf8'), 'placeholder', 'the file was left where it was');
});

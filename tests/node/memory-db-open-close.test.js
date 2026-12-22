'use strict';
// PS-04: when the memory database cannot be opened (not a database, a failing upgrade step), the
// handle is closed before the error goes on, so the broken file is not left locked.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { openMemoryDb, dbPath } = require('../../electron/services/memory/db');

const tmpDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mem-close-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** A driver that records close() on every handle it hands out. */
function countingDriver(Base, closes) {
  return class Counting extends Base {
    close() { closes.push(1); return super.close(); }
  };
}

test('a file that is not a database: the error goes on and the handle is closed', (t) => {
  const dir = tmpDir(t);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(dbPath(dir), Buffer.alloc(8192, 0x41)); // made-up garbage, not SQLite
  const closes = [];
  assert.throws(() => openMemoryDb(dir, { driver: countingDriver(ShimDatabase, closes) }), /not a database|file is (?:encrypted|not)/i);
  assert.ok(closes.length >= 1, 'the handle was closed');
  // With the handle closed the broken file can be removed (Windows: EPERM while it is open).
  fs.rmSync(dbPath(dir), { force: true });
  assert.equal(fs.existsSync(dbPath(dir)), false);
});

test('an upgrade step that fails: the error goes on and the handle is closed', (t) => {
  const dir = tmpDir(t);
  const closes = [];
  const bad = [(db) => db.exec('create table ok_one(x)'), () => { throw new Error('made-up step failure'); }];
  assert.throws(() => openMemoryDb(dir, { driver: countingDriver(ShimDatabase, closes), migrations: bad }), /made-up step failure/);
  assert.ok(closes.length >= 1, 'the handle was closed');
  fs.rmSync(dbPath(dir), { force: true });
  assert.equal(fs.existsSync(dbPath(dir)), false);
});

test('a handle whose pragma throws is closed (driver-level proof, any OS)', (t) => {
  const dir = tmpDir(t);
  const events = [];
  class Broken {
    constructor() { events.push('open'); }
    pragma() { throw new Error('file is not a database'); }
    close() { events.push('close'); }
  }
  assert.throws(() => openMemoryDb(dir, { driver: Broken }), /not a database/);
  assert.deepEqual(events, ['open', 'close']);
});

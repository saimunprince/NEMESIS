'use strict';
// The People store checks its file on open (SQLite quick_check, as workspaces/store.js does) and says
// so in Status, Problems. A damaged file is never upgraded, never wiped, and never reads as "People off".
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ShimDatabase } = require('./_memory-sqlite-shim');
const { createStore, checkIntegrity, StoreDamagedError } = require('../../electron/services/identity/store');
const { MIGRATIONS, LATEST } = require('../../electron/services/identity/schema');
const { IdentityService } = require('../../electron/services/identity/service');

const PIN = '246810';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-identity-check-'));

function memoryKeyStore() {
  const files = new Map();
  return {
    readObject: (file) => (files.has(file) ? { ...files.get(file) } : {}),
    writeObject: (file, value) => { files.set(file, { ...value }); return true; },
    readKey: (file, fields) => { const o = files.get(file) || {}; for (const f of fields) if (o[f]) return { saved: true, value: o[f] }; return { saved: files.has(file), value: '' }; },
    writeKeys: (file, patch) => { files.set(file, { ...(files.get(file) || {}), ...patch }); return true; },
  };
}

function service(dir, extra = {}) {
  const problems = [];
  const audit = [];
  const svc = new IdentityService({
    rootDir: dir,
    ownerProvider: () => 'acct1',
    loadDriver: () => ShimDatabase,
    keyStore: memoryKeyStore(),
    isProtected: () => true,
    audit: (kind, fields) => audit.push({ kind, ...fields }),
    now: () => 1_800_000_000_000,
    log: { warn() {} },
    reportProblem: (entry) => problems.push(entry),
    ...extra,
  });
  return { svc, problems, audit };
}

test('store: a healthy file opens with healthy true', () => {
  const db = new ShimDatabase(path.join(tmp(), 'identity.db'));
  assert.equal(checkIntegrity(db), true);
  assert.equal(createStore(db).healthy, true);
  db.close();
});

test('store: a file whose pages were overwritten fails the check, and its rows are not wiped', () => {
  const file = path.join(tmp(), 'identity.db');
  let db = new ShimDatabase(file);
  const store = createStore(db);
  for (let i = 0; i < 200; i += 1) store.profiles.insert({ name: `Person ${i} ${'x'.repeat(200)}`, role: 'family' });
  db.close();
  const size = fs.statSync(file).size;
  assert.ok(size > 4096 * 6, 'the file has several pages');
  // Garbage over the pages after the first three (the header and the schema stay readable).
  const fd = fs.openSync(file, 'r+');
  fs.writeSync(fd, Buffer.alloc(size - 4096 * 3, 0x5a), 0, size - 4096 * 3, 4096 * 3);
  fs.closeSync(fd);
  db = new ShimDatabase(file);
  assert.equal(checkIntegrity(db), false);
  const opened = createStore(db);                      // at the current version: still opens, and says so
  assert.equal(opened.healthy, false);
  db.close();
  assert.equal(fs.statSync(file).size, size, 'nothing was truncated or replaced');
});

test('store: a damaged file with an upgrade waiting is refused before anything is written', () => {
  const file = path.join(tmp(), 'identity.db');
  const db = new ShimDatabase(file);
  db.transaction(() => { db.exec(MIGRATIONS[0].sql); db.pragma('user_version = 1'); })();
  assert.ok(LATEST > 1);
  assert.throws(() => createStore(db, { check: () => false }), (err) => err instanceof StoreDamagedError && err.code === 'identity_store_damaged');
  assert.equal(Number(db.pragma('user_version', { simple: true })), 1, 'the file was not upgraded');
  // The same file, healthy: upgraded as before (the step is run once; opening again changes nothing).
  assert.equal(createStore(db).healthy, true);
  assert.equal(Number(db.pragma('user_version', { simple: true })), LATEST);
  assert.equal(createStore(db).healthy, true);
  db.close();
});

test('service: a store that fails the check still opens, is reported once, and status says so', () => {
  const dir = tmp();
  const first = service(dir);
  assert.equal(first.svc.setEnabled({ enabled: true, ownerName: 'Owner One', pin: PIN }).ok, true);
  assert.equal(first.svc.status().storeDamaged, false);
  assert.deepEqual(first.problems, []);
  first.svc.close();

  const second = service(dir, { checkStore: () => false });
  const status = second.svc.status();
  assert.equal(status.enabled, true, 'People stays on');
  assert.equal(status.hasOwner, true, 'nothing was wiped');
  assert.equal(status.storeDamaged, true);
  second.svc.status();
  second.svc.close();
  second.svc.status();                                 // opened again in the same run: not said twice
  assert.equal(second.problems.length, 1);
  assert.equal(second.problems[0].kind, 'warning');
  assert.equal(second.problems[0].where, 'people');
  assert.match(second.problems[0].title, /People database failed its health check/);
  assert.doesNotMatch(`${second.problems[0].title} ${second.problems[0].detail}`, /Jarvis/);
  assert.equal(second.audit.filter((a) => a.kind === 'identity_store_damaged').length, 1);
  second.svc.close();
});

test('service: damaged with an upgrade waiting: not opened, reported as failed, and People is not "off"', () => {
  const dir = tmp();
  const first = service(dir);
  assert.equal(first.svc.setEnabled({ enabled: true, ownerName: 'Owner One', pin: PIN }).ok, true);
  first.svc.close();
  // Put the file back one schema step, as a file of an older build would be.
  const file = path.join(dir, 'acct1', 'identity.db');
  const db = new ShimDatabase(file);
  db.pragma(`user_version = ${LATEST - 1}`);
  db.close();

  const second = service(dir, { checkStore: () => false });
  const status = second.svc.status();
  assert.equal(status.available, false);
  assert.equal(status.reason, 'identity_store_damaged');
  assert.equal(status.fault, 'cannot_open', 'the marker says People was on: a fault, not "off"');
  assert.equal(status.storeDamaged, true);
  assert.equal(second.problems.length, 1);
  assert.equal(second.problems[0].kind, 'failed');
  const again = new ShimDatabase(file);
  assert.equal(Number(again.pragma('user_version', { simple: true })), LATEST - 1, 'nothing was written to the damaged file');
  again.close();
  second.svc.close();
});

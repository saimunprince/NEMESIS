'use strict';
// Plan R3: a copy of the user's data before a new version opens it, and a trial until it runs well.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createUpdateGuard, BACKUP_DIR } = require('../../electron/services/update-guard');

function profile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-update-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const backups = (dir) => {
  try { return fs.readdirSync(path.join(dir, BACKUP_DIR)).sort(); } catch { return []; }
};

test('a first install makes no copy and starts no trial', (t) => {
  const dir = profile(t);
  const s = createUpdateGuard({ userDataDir: dir, version: '1.0.0' }).prepare();
  assert.equal(s.trial, null);
  assert.deepEqual(backups(dir), []);
});

test('a new version copies settings, memory and engine data before running on trial', (t) => {
  const dir = profile(t);
  createUpdateGuard({ userDataDir: dir, version: '1.0.0' }).prepare();
  fs.writeFileSync(path.join(dir, 'chats.json'), '{"a":1}');
  fs.mkdirSync(path.join(dir, 'memory', 'owner'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'memory', 'owner', 'memory.sqlite'), 'db');
  fs.mkdirSync(path.join(dir, 'voice-beta-pycache'));
  fs.writeFileSync(path.join(dir, 'voice-beta-pycache', 'x.pyc'), 'cache');

  const guard = createUpdateGuard({ userDataDir: dir, version: '1.1.0', now: () => new Date(2026, 11, 15, 9, 30).getTime() });
  const s = guard.prepare();
  assert.equal(s.trial.version, '1.1.0');
  assert.equal(s.trial.from, '1.0.0');
  const [copy] = backups(dir);
  assert.match(copy, /^before-1\.1\.0-20261215-093000$/);
  const root = path.join(dir, BACKUP_DIR, copy);
  assert.equal(fs.readFileSync(path.join(root, 'chats.json'), 'utf8'), '{"a":1}');
  assert.equal(fs.readFileSync(path.join(root, 'memory', 'owner', 'memory.sqlite'), 'utf8'), 'db');
  assert.equal(fs.existsSync(path.join(root, 'voice-beta-pycache')), false, 'caches are not copied');
  assert.equal(fs.existsSync(path.join(root, 'version-state.json')), false);

  assert.equal(guard.confirm(), true);
  assert.equal(guard.status().trial, null);
  assert.equal(guard.status().lastGood, '1.1.0');
});

test('restarts during a trial are counted; the same version makes no second copy', (t) => {
  const dir = profile(t);
  createUpdateGuard({ userDataDir: dir, version: '1.0.0' }).prepare();
  createUpdateGuard({ userDataDir: dir, version: '2.0.0' }).prepare();
  const s = createUpdateGuard({ userDataDir: dir, version: '2.0.0' }).prepare();
  assert.equal(s.trial.starts, 2);
  assert.equal(backups(dir).length, 1);
});

test('data from a version without this file counts as an upgrade', (t) => {
  const dir = profile(t);
  fs.writeFileSync(path.join(dir, 'app-config.json'), '{}');
  const s = createUpdateGuard({ userDataDir: dir, version: '1.2.0' }).prepare();
  assert.equal(s.trial.from, null);
  assert.equal(backups(dir).length, 1);
});

test('only the newest two copies are kept', (t) => {
  const dir = profile(t);
  let clock = new Date(2026, 0, 1).getTime();
  createUpdateGuard({ userDataDir: dir, version: '1.0.0' }).prepare();
  fs.writeFileSync(path.join(dir, 'chats.json'), '{}');
  for (const v of ['1.1.0', '1.2.0', '1.3.0']) {
    clock += 86_400_000;
    createUpdateGuard({ userDataDir: dir, version: v, now: () => clock }).prepare();
    const latest = backups(dir).find((n) => n.includes(v));
    const when = new Date(clock);
    fs.utimesSync(path.join(dir, BACKUP_DIR, latest), when, when);
  }
  const left = backups(dir);
  assert.equal(left.length, 2);
  assert.ok(left.every((n) => !n.includes('1.1.0')));
});

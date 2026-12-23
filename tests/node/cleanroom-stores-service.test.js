'use strict';
// Clean-room stage 1 (docs/cleanroom/stores.md, section "file-memory/service"): the service the
// rest of the app talks to. Black-box with temp folders; no Electron.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { FileMemoryService, memoryRootFor } = require('../../electron/services/file-memory/service');
const official = require('../../electron/services/file-memory/official');

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-cr-fmsvc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function service(t, opts = {}) {
  const rootDir = path.join(tmp(t), 'Memory');
  const svc = new FileMemoryService({ rootDir, ownerProvider: () => 'u-1', watch: false, legacy: {}, ...opts });
  t.after(() => svc.close());
  return svc;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('memoryRootFor: <appData>/Jarvis/Memory', () => {
  assert.equal(memoryRootFor(path.join('C:', 'AppData')), path.join('C:', 'AppData', 'Jarvis', 'Memory'));
});

test('one folder per account; nothing while signed out or switched off', (t) => {
  let owner = 'u-1';
  const svc = service(t, { ownerProvider: () => owner });
  const a = svc.current();
  assert.equal(a.dir, path.join(svc.rootDir, 'u-1'));
  assert.equal(fs.existsSync(a.dir), true);
  assert.equal(svc.current(), a, 'the same store while the account is the same');
  assert.equal(svc.folder(), a.dir);
  owner = 'u-2';
  assert.equal(svc.current().dir, path.join(svc.rootDir, 'u-2'));
  owner = '';
  assert.equal(svc.current(), null);
  assert.equal(svc.folder(), '');
  const throwing = service(t, { ownerProvider: () => { throw new Error('x'); } });
  assert.equal(throwing.current(), null);
  const off = service(t, { enabled: false });
  assert.equal(off.enabled, false);
  assert.equal(off.current(), null);
  assert.equal(fs.existsSync(off.rootDir), false, 'switched off: no folder is made');
});

test('signed out and switched off: the exact replies', async (t) => {
  const out = service(t, { ownerProvider: () => '' });
  assert.deepEqual(out.status(), { ok: false, enabled: false, reason: 'signed_out' });
  assert.deepEqual(out.list(), { ok: false, enabled: false, reason: 'signed_out', notes: [] });
  assert.deepEqual(out.read('/memories/a.md'), { ok: false, text: '' });
  assert.deepEqual(await out.save('/memories/a.md', 'x'), { ok: false, text: 'Memory is not available.' });
  assert.deepEqual(await out.remove('/memories/a.md'), { ok: false, text: 'Memory is not available.' });
  assert.deepEqual(await out.agentSetup(), { ok: false, enabled: false, reason: 'signed_out' });
  assert.equal(await out.ready(), false);
  const off = service(t, { enabled: false });
  assert.deepEqual(off.status(), { ok: false, enabled: false, reason: 'disabled' });
  assert.deepEqual(off.list(), { ok: false, enabled: false, reason: 'disabled', notes: [] });
  assert.deepEqual(await off.agentSetup(), { ok: false, enabled: false, reason: 'disabled' });
});

test('the Memory page: save, list, read, remove through the account folder; changes announced', async (t) => {
  const svc = service(t);
  const events = [];
  svc.on('changed', (e) => events.push(e));
  const saved = await svc.save('/memories/exam.md', 'Chemistry exam on Friday.');
  assert.deepEqual(saved, { ok: true, text: 'Saved /memories/exam.md.', changed: '/memories/exam.md' });
  const listed = svc.list();
  assert.equal(listed.ok, true);
  assert.equal(listed.enabled, true);
  assert.equal(listed.dir, path.join(svc.rootDir, 'u-1'));
  assert.deepEqual(listed.notes.map((n) => [n.path, n.name, n.description]), [['/memories/exam.md', 'exam', 'Chemistry exam on Friday.']]);
  assert.deepEqual(svc.read('/memories/exam.md'), { ok: true, text: 'Chemistry exam on Friday.' });
  assert.deepEqual(await svc.remove('/memories/exam.md'), { ok: true, text: 'Successfully deleted /memories/exam.md', changed: '/memories/exam.md' });
  assert.deepEqual(events, [{ op: 'create', path: '/memories/exam.md' }, { op: 'delete', path: '/memories/exam.md' }]);
});

test('status: folder, migration flag and counts', async (t) => {
  const svc = service(t);
  const before = svc.status();
  assert.deepEqual(before, { ok: true, enabled: true, dir: path.join(svc.rootDir, 'u-1'), migrated: false, notes: 0, bytes: 0 });
  assert.equal(await svc.ready(), true);
  await svc.save('/memories/a.md', 'abc');
  const after = svc.status();
  assert.equal(after.migrated, true);
  assert.equal(after.notes, 1);
  assert.equal(after.bytes, 3);
});

test('ready: the migration runs once per account and its promise is shared', async (t) => {
  const svc = service(t);
  const p1 = svc.ready();
  const p2 = svc.ready();
  assert.equal(p1, p2);
  assert.equal(await p1, true);
  const dir = path.join(svc.rootDir, 'u-1');
  const marker = JSON.parse(fs.readFileSync(path.join(dir, '.migration.json'), 'utf8'));
  assert.equal(marker.done, true);
  assert.equal(fs.readdirSync(path.join(dir, '.old-memory-backup')).length, 1);
  assert.equal(await svc.whenReady(), true);
  assert.equal(await svc.whenReady(10), true);
});

test('ready: the old sources are found from the legacy options', async (t) => {
  const old = tmp(t);
  fs.mkdirSync(path.join(old, 'hermes', 'memories'), { recursive: true });
  fs.writeFileSync(path.join(old, 'hermes', 'memories', 'USER.md'), 'Prefers short answers');
  fs.mkdirSync(path.join(old, 'core', 'u-1'), { recursive: true });
  fs.writeFileSync(path.join(old, 'core', 'u-1', 'memory.db'), 'DB');
  fs.writeFileSync(path.join(old, 'profile.md'), 'Lives in Lahore');
  fs.writeFileSync(path.join(old, 'memories.json'), JSON.stringify([{ content: 'Plays cricket' }]));
  const opened = [];
  const openSqlite = (file) => {
    opened.push(file);
    return { prepare: () => ({ get: () => undefined, all: () => [] }), close() {} };
  };
  const svc = service(t, {
    openSqlite,
    legacy: { memoryRoot: path.join(old, 'core'), legacyHermesDir: () => path.join(old, 'hermes'), bootstrapMemory: path.join(old, 'profile.md'), memoriesJson: path.join(old, 'memories.json') },
  });
  assert.equal(await svc.ready(), true);
  assert.equal(opened.length, 1);
  const dir = path.join(svc.rootDir, 'u-1');
  const marker = JSON.parse(fs.readFileSync(path.join(dir, '.migration.json'), 'utf8'));
  assert.deepEqual(marker.copied, ['memory.db', 'hermes-USER.md', 'jarvis-data-MEMORY.md', 'memories.json']);
  assert.deepEqual(svc.list().notes.map((n) => n.path).sort(), ['/memories/lives-lahore.md', '/memories/plays-cricket.md', '/memories/prefers-short-answers.md']);
});

test('ready: a migration that must be retried runs again on the next call', async (t) => {
  const old = tmp(t);
  fs.mkdirSync(path.join(old, 'u-1'), { recursive: true });
  fs.writeFileSync(path.join(old, 'u-1', 'memory.db'), 'DB');
  const svc = service(t, { legacy: { memoryRoot: old } });
  assert.equal(await svc.ready(), false, 'no database driver');
  assert.equal(await svc.ready(), false);
  const marker = JSON.parse(fs.readFileSync(path.join(svc.rootDir, 'u-1', '.migration.json'), 'utf8'));
  assert.equal(marker.attempts, 2);
  assert.equal(svc.status().migrated, false);
});

test('agentSetup: the folder with a final separator, the memory rules and the note count; the index is backfilled', async (t) => {
  const svc = service(t);
  const dir = svc.current().dir;
  fs.writeFileSync(path.join(dir, 'a.md'), '---\ndescription: First\n---\n');
  const setup = await svc.agentSetup();
  const withSep = official.dirForPrompt(dir);
  assert.deepEqual(setup, { ok: true, enabled: true, dir: withSep, rules: `${official.memorySection({ dir: withSep })}\n\n${official.SYSTEM_REMINDER_NOTE}`, notes: 1 });
  assert.ok(setup.dir.endsWith(path.sep));
  assert.equal(fs.readFileSync(path.join(dir, 'MEMORY.md'), 'utf8'), '- [a](a.md) — First\n');
});

test('watching: a change made from outside becomes one "external" event; hidden files and the database are not news', async (t) => {
  const svc = service(t, { watch: true });
  const dir = svc.current().dir;
  const events = [];
  svc.on('changed', (e) => events.push(e));
  await sleep(150);
  fs.writeFileSync(path.join(dir, '.tmp-x'), 'x');
  fs.writeFileSync(path.join(dir, 'memory.db'), 'x');
  fs.writeFileSync(path.join(dir, 'memory.db-wal'), 'x');
  fs.mkdirSync(path.join(dir, 'backups'));
  fs.writeFileSync(path.join(dir, 'backups', 'b1.db'), 'x');
  await sleep(900);
  assert.deepEqual(events, [], 'nothing for hidden files, memory.db and backups');
  fs.writeFileSync(path.join(dir, 'sdk-note.md'), 'one');
  fs.writeFileSync(path.join(dir, 'MEMORY.md'), '- [sdk-note](sdk-note.md)\n');
  await sleep(1200);
  assert.deepEqual(events, [{ op: 'external' }], 'several changes, one event');
  svc.close();
  fs.writeFileSync(path.join(dir, 'later.md'), 'x');
  await sleep(700);
  assert.equal(events.length, 1, 'closed: no more events');
});

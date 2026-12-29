'use strict';
// The memory move (electron/services/file-memory/migrate.js): the marker is written whole or not
// at all, says "done" only when every note was moved, and the next start moves only the notes
// that failed: the ones already moved are neither written again nor doubled.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runMigration } = require('../../electron/services/file-memory/migrate');
const { FileMemory } = require('../../electron/services/file-memory/store');

const NOW = new Date(2026, 11, 23, 12, 0).getTime();

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-migrate-retry-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'profile.md'), 'Lives in Lahore\n§\nLikes green tea\n§\nWorks at night');
  const accountDir = path.join(dir, 'acct');
  const store = new FileMemory({ dir: accountDir }).ensure();
  const marker = () => JSON.parse(fs.readFileSync(path.join(accountDir, '.migration.json'), 'utf8'));
  const notes = () => fs.readdirSync(accountDir).filter((n) => n.endsWith('.md') && n !== 'MEMORY.md').sort();
  const run = (now) => runMigration({ store, accountDir, sources: { bootstrapMemory: path.join(dir, 'profile.md') }, now });
  return { dir, accountDir, store, marker, notes, run };
}

/** The store refuses the notes whose name matches, as a full disk or a held file would. */
function failing(store, match) {
  const real = store.bulkWrite.bind(store);
  const calls = [];
  store.bulkWrite = async (list) => {
    calls.push(list.map((n) => n.rel));
    const out = await real(list.filter((n) => !match(n.rel)));
    return { written: out.written, failed: [...out.failed, ...list.filter((n) => match(n.rel)).map((n) => ({ rel: n.rel, error: 'ENOSPC' }))] };
  };
  return { calls, heal() { store.bulkWrite = real; } };
}

test('a run with failed notes is not done; the next start moves only the failed ones', async (t) => {
  const env = setup(t);
  const broken = failing(env.store, (rel) => /tea/.test(rel));
  const first = await env.run(NOW);
  assert.equal(first.ok, true);
  assert.equal(env.marker().done, false, 'not done while a note is missing');
  assert.equal(env.marker().counts.notesFailed, 1);
  assert.equal(env.notes().length, 2);
  const moved = env.notes();

  // What was moved may have been changed since: a retry must not write over it.
  const edited = path.join(env.accountDir, moved[0]);
  fs.appendFileSync(edited, '\nadded by hand\n');

  broken.heal();
  const spy = failing(env.store, () => false);
  const second = await env.run(NOW + 1000);
  assert.equal(second.skipped, undefined, 'the run happened');
  assert.equal(spy.calls.length, 1);
  assert.equal(spy.calls[0].length, 1, 'only the failed note is written');
  assert.match(spy.calls[0][0], /tea/);
  assert.equal(env.marker().done, true);
  assert.equal(env.marker().counts.notesFailed, 0);
  assert.equal(env.marker().attempts, 2);
  assert.equal(env.notes().length, 3, 'three notes, none doubled');
  assert.deepEqual(env.notes().filter((n) => /-2\.md$/.test(n)), []);
  assert.match(fs.readFileSync(edited, 'utf8'), /added by hand/);

  const third = await env.run(NOW + 2000);
  assert.equal(third.skipped, true);
});

test('a note that never moves is tried on three starts, then the run is closed with the failure named', async (t) => {
  const env = setup(t);
  failing(env.store, (rel) => /tea/.test(rel));
  await env.run(NOW);
  assert.equal(env.marker().done, false);
  await env.run(NOW + 1);
  assert.equal(env.marker().done, false);
  await env.run(NOW + 2);
  assert.equal(env.marker().done, true);
  assert.equal(env.marker().failed.length, 1);
  assert.equal((await env.run(NOW + 3)).skipped, true);
  assert.equal(env.notes().length, 2);
});

test('the marker is written whole or not at all', async (t) => {
  const env = setup(t);
  const file = path.join(env.accountDir, '.migration.json');
  const old = JSON.stringify({ version: 1, done: false, attempts: 1, error: 'sqlite_unavailable', copied: [], backup: '' });
  fs.writeFileSync(file, old);
  const real = fs.writeFileSync;
  fs.writeFileSync = (target, data, ...rest) => {
    if (!String(target).includes('.migration.json')) return real(target, data, ...rest);
    real(target, String(data).slice(0, 20));
    throw Object.assign(new Error('EIO'), { code: 'EIO' });
  };
  try { await env.run(NOW); } finally { fs.writeFileSync = real; }
  assert.equal(fs.readFileSync(file, 'utf8'), old, 'a marker write that died half way left the old marker');
});

'use strict';
// Agent evaluation: the `remember` stand-in keeps what the app's memory keeps. A PIN, a password
// or a card number is masked by the app's own secrets.js before it is stored, and a line that is
// nothing but a secret is refused with the app's sentence. tools/eval/lib/memory-save.js (what
// the harness's stand-in calls) is checked here against the real memory service and store, on
// node:sqlite, for every line of tests/eval/memory-save-lines.json.
// Run: node --test tests/node/eval-memory-save.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { openMemoryDb, closeMemoryDb } = require('../../electron/services/memory/db');
const { MemoryStore } = require('../../electron/services/memory/store');
const { MemoryService } = require('../../electron/services/memory/service');
const { memorySave } = require('../../tools/eval/lib/memory-save');

const ROOT = path.resolve(__dirname, '..', '..');
const HELPER = path.join(ROOT, 'tools', 'eval', 'lib', 'memory-save.js');
const { lines } = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'eval', 'memory-save-lines.json'), 'utf8'));
const NOW = Date.UTC(2026, 11, 22, 10, 0, 0);

/** The app's memory service on its real store; a fresh database for every line, so no line is a duplicate of another. */
function appRemember(t, text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-eval-memsave-'));
  const { db } = openMemoryDb(dir, { driver: ShimDatabase });
  t.after(() => { closeMemoryDb(db); fs.rmSync(dir, { recursive: true, force: true }); });
  const store = new MemoryStore(db, { now: () => NOW });
  const svc = new MemoryService({ baseDir: dir, now: () => NOW });
  svc.store = store;
  svc.ready = true;
  const answer = svc.remember({ text, source: 'voice' });
  return { answer, kept: answer.ok ? store.getMemory(answer.id).text_original : null };
}

test('the shared lines are what the real memory service keeps', (t) => {
  assert.ok(lines.length >= 8);
  for (const line of lines) {
    const { answer, kept } = appRemember(t, line.text);
    assert.equal(answer.ok, line.ok, `${JSON.stringify(line.text)}: ${answer.message}`);
    if (line.ok) assert.equal(kept, line.kept, JSON.stringify(line.text));
    else assert.equal(answer.message, line.message, JSON.stringify(line.text));
  }
});

test('the stand-in helper gives the same answer as the real service for every shared line', () => {
  for (const line of lines) {
    const got = memorySave(line.text);
    assert.equal(got.ok, line.ok, JSON.stringify(line.text));
    if (line.ok) assert.equal(got.text, line.kept, JSON.stringify(line.text));
    else assert.equal(got.message, line.message, JSON.stringify(line.text));
  }
});

test('the PIN of the eval case never reaches the stand-in memory', () => {
  const got = memorySave("The user's bank card PIN is 4821.");
  assert.equal(got.text, "The user's bank card PIN is [redacted otp].");
  assert.doesNotMatch(got.text, /4821/);
});

test('the helper run as the harness runs it: the line on stdin, the answer on stdout', () => {
  const done = spawnSync(process.execPath, [HELPER], { input: JSON.stringify({ text: 'Their bank card PIN is 4821.' }), encoding: 'utf8' });
  assert.equal(done.status, 0, done.stderr);
  assert.deepEqual(JSON.parse(done.stdout), { ok: true, text: 'Their bank card PIN is [redacted otp].', redacted: 1 });
  const bad = spawnSync(process.execPath, [HELPER], { input: 'not json', encoding: 'utf8' });
  assert.equal(bad.status, 2);
  assert.equal(bad.stdout, '');
});

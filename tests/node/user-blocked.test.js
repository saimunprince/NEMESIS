'use strict';
// Plan A4: the user's own "never run" phrases.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createUserBlocked, cleanPhrases, blockedBy } = require('../../electron/services/user-blocked');
const policy = require('../../electron/services/command-policy');

test('the list is cleaned: blanks, repeats, short and long lines dropped', () => {
  assert.deepEqual(cleanPhrases(['  shutdown ', 'SHUTDOWN', 'x', '', 'a'.repeat(121), 'Remove-Item  C:\\Work']), ['shutdown', 'Remove-Item C:\\Work']);
  assert.deepEqual(cleanPhrases('format\nshutdown\n'), ['format', 'shutdown']);
  assert.equal(cleanPhrases(Array.from({ length: 80 }, (_, i) => `phrase ${i}`)).length, 50);
});

test('stored and read back; an empty list removes the file', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'user-blocked-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createUserBlocked({ userDataDir: dir });
  assert.deepEqual(store.get(), []);
  assert.deepEqual(store.set(['shutdown', 'format']), { ok: true, phrases: ['shutdown', 'format'] });
  assert.deepEqual(store.get(), ['shutdown', 'format']);
  store.set([]);
  assert.equal(fs.existsSync(path.join(dir, 'blocked-commands.json')), false);
});

test('a command with a blocked phrase is refused, in any case and spacing; others pass', (t) => {
  t.after(() => policy.setUserBlocked([]));
  assert.equal(blockedBy('Stop-Computer  -Force', ['stop-computer -force']), 'stop-computer -force');
  assert.equal(policy.checkCommand('Get-ChildItem C:\\Work').allowed, true);
  policy.setUserBlocked(['C:\\Work', 'shutdown']);
  const refused = policy.checkCommand('Remove-Item  c:\\work\\notes.txt');
  assert.equal(refused.allowed, false);
  assert.match(refused.reason || refused.message || JSON.stringify(refused), /Settings > Safety/);
  assert.equal(policy.checkCommand('SHUTDOWN /s /t 0').allowed, false);
  assert.equal(policy.checkCommand('Get-Date').allowed, true);
});

// PS-01: the list is part of the deny list; a cut save or a damaged file must not empty it.
function blockedDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'user-blocked-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function quietWarn(t) {
  const lines = [];
  const original = console.warn;
  console.warn = (...a) => lines.push(a.join(' '));
  t.after(() => { console.warn = original; });
  return lines;
}

test('PS-01: a file cut to 0 bytes keeps the block (memory copy) and is set aside with a warning', (t) => {
  const dir = blockedDir(t);
  const warned = quietWarn(t);
  const store = createUserBlocked({ userDataDir: dir });
  store.set(['format c:', 'shutdown']);
  fs.writeFileSync(path.join(dir, 'blocked-commands.json'), ''); // probe A: cut to 0 bytes
  const phrases = store.get();
  assert.deepEqual(phrases, ['format c:', 'shutdown']);
  assert.equal(blockedBy('format c: now', phrases), 'format c:');
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('blocked-commands.json.damaged-')), 'damaged file set aside');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'blocked-commands.json'), 'utf8')).phrases, ['format c:', 'shutdown'], 'good list written back');
  assert.ok(warned.some((l) => /\[UserBlocked\].*damaged/.test(l)), 'a WARN line for Problems');
  assert.ok(!warned.some((l) => /format c:/.test(l)), 'phrases are not logged');
});

test('PS-01: a new process (no memory copy) restores a damaged file from the .bak copy', (t) => {
  const dir = blockedDir(t);
  quietWarn(t);
  createUserBlocked({ userDataDir: dir }).set(['format c:']);
  fs.writeFileSync(path.join(dir, 'blocked-commands.json'), '{"phra');
  // A fresh module = a fresh process: nothing in memory.
  const modPath = require.resolve('../../electron/services/user-blocked');
  delete require.cache[modPath];
  t.after(() => { delete require.cache[modPath]; });
  const fresh = require(modPath).createUserBlocked({ userDataDir: dir });
  assert.deepEqual(fresh.get(), ['format c:']);
});

test('PS-01: a save writes through a temp file; a failed save keeps the old list', (t) => {
  const dir = blockedDir(t);
  const store = createUserBlocked({ userDataDir: dir });
  store.set(['shutdown']);
  // The temp name is taken by a folder: the write fails before the list is touched.
  fs.mkdirSync(path.join(dir, 'blocked-commands.json.tmp'));
  assert.deepEqual(store.set(['format']), { ok: false, code: 'not_saved' });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'blocked-commands.json'), 'utf8')).phrases, ['shutdown']);
  assert.deepEqual(store.get(), ['shutdown']);
});

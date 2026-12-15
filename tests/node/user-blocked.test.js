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

'use strict';
// Clean-room black-box tests: the shared hard-deny list as the app applies it
// (electron/services/command-policy.js checkCommand; docs/cleanroom/command-rules.md, "Rule categories").
// The cases live in jarvis-voice/tests/fixtures/cleanroom_rules_cases.json and are also run against the
// engine (jarvis-voice/tests/test_cleanroom_rules_review.py). Commands are text only; nothing runs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { checkCommand } = require('../../electron/services/command-policy');

const ROOT = path.join(__dirname, '..', '..');
const RULES = JSON.parse(fs.readFileSync(path.join(ROOT, 'jarvis-voice', 'jarvis_voice', 'command_rules.json'), 'utf8')).rules;
const CASES = JSON.parse(fs.readFileSync(path.join(ROOT, 'jarvis-voice', 'tests', 'fixtures', 'cleanroom_rules_cases.json'), 'utf8'));
const WHY = Object.fromEntries(RULES.map((r) => [r.id, r.why]));

test('every rule id in the file has at least one deny case here', () => {
  const covered = new Set(CASES.deny.map((c) => c.rule));
  for (const rule of RULES) assert.ok(covered.has(rule.id), `no case for ${rule.id}`);
});

for (const c of CASES.deny) {
  test(`denied by ${c.rule}: ${c.command}`, () => {
    const v = checkCommand(c.command, { bash: c.bash });
    assert.equal(v.allowed, false);
    assert.equal(v.rule, c.rule);
    assert.equal(typeof v.reason, 'string');
    assert.ok(!v.reason.startsWith('@'), 'a named reason is worded, never shown as @key');
    if (!WHY[c.rule].startsWith('@')) assert.equal(v.reason, WHY[c.rule]);
  });
}

for (const c of CASES.allow) {
  test(`allowed: ${c.command}`, () => {
    assert.deepEqual(checkCommand(c.command, { bash: c.bash }), { allowed: true });
  });
}

test('named reasons: face prints and core folders are worded by the app', () => {
  const face = checkCommand('dir "E:\\x\\Jarvis AI\\faces"');
  assert.equal(face.rule, 'face-prints');
  assert.equal(face.reason, 'that folder holds face prints, which stay on this PC and are never read into a conversation');
  const owner = checkCommand('chown -R me /etc', { bash: true });
  assert.equal(owner.rule, 'posix-ownership');
  assert.match(owner.reason, /^it would delete (or take over )?an entire core folder of this PC/);
});

test('rules apply to the de-obfuscated reading too (escapes, empty quotes, joined strings)', () => {
  for (const command of ['v`ssadmin delete shadows /all', "vss''admin delete shadows /all", "('vss'+'admin') delete shadows /all"]) {
    const v = checkCommand(command);
    assert.equal(v.allowed, false, command);
    assert.equal(v.rule, 'backups', command);
  }
});

test('rules are case-blind and the first matching rule in file order names the verdict', () => {
  assert.equal(checkCommand('VSSADMIN DELETE SHADOWS /ALL').rule, 'backups');
  // Both the disk and the format rule could match; the file lists disk first.
  const ids = RULES.map((r) => r.id);
  assert.ok(ids.indexOf('disk') < ids.indexOf('format'));
  assert.equal(checkCommand('diskpart; format e:').rule, 'disk');
});

test('POSIX rules are checked even when the caller did not say Bash', () => {
  const v = checkCommand('sudo ufw disable');
  assert.equal(v.allowed, false);
  assert.equal(v.rule, 'posix-protection');
});

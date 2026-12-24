'use strict';
// Clean-room black-box tests for the shared hard-deny list jarvis-voice/jarvis_voice/command_rules.json
// (docs/cleanroom/command-rules.md, "File format" and "Pattern dialect"). They read the file as data;
// they do not depend on how any pattern is written.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const FILE = path.join(ROOT, 'jarvis-voice', 'jarvis_voice', 'command_rules.json');
const DOC = JSON.parse(fs.readFileSync(FILE, 'utf8'));

// The rule ids other files name (the shared case files, the app's verdict.rule). A re-authored file
// may add rules, but every one of these must stay, with this meaning (spec, "Rule categories").
const REQUIRED_IDS = [
  'scheduled-task', 'disk', 'format', 'backups', 'login-secrets', 'face-prints', 'defender', 'firewall',
  'accounts', 'account-password', 'execution-policy', 'autorun', 'credential-store', 'registry-hive',
  'env-secrets', 'remote-code', 'posix-disk', 'fork-bomb', 'posix-autorun', 'posix-accounts',
  'posix-protection', 'posix-secrets', 'posix-ownership', 'posix-find-delete', 'posix-core-packages',
  'posix-core-services',
];
const NAMED_REASONS = new Set(['@core-folder', '@face-prints']);

test('top level: about text, version 1, a non-empty rules array', () => {
  assert.equal(typeof DOC.about, 'string');
  assert.ok(DOC.about.length > 0);
  assert.equal(DOC.version, 1);
  assert.ok(Array.isArray(DOC.rules));
  assert.ok(DOC.rules.length >= REQUIRED_IDS.length);
});

test('every rule has id, why and pattern as strings; flags, when present, only i, m, s', () => {
  for (const rule of DOC.rules) {
    assert.equal(typeof rule.id, 'string', JSON.stringify(rule).slice(0, 80));
    assert.match(rule.id, /^[a-z][a-z0-9-]*$/, rule.id);
    assert.equal(typeof rule.why, 'string', rule.id);
    assert.ok(rule.why.trim().length > 0, rule.id);
    assert.equal(typeof rule.pattern, 'string', rule.id);
    assert.ok(rule.pattern.length > 0, rule.id);
    if (rule.flags !== undefined) assert.match(rule.flags, /^[ims]*$/, rule.id);
  }
});

test('ids are unique and every required id is present', () => {
  const ids = DOC.rules.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of REQUIRED_IDS) assert.ok(ids.includes(id), `missing rule ${id}`);
});

test('a why starting with @ is one of the two named reasons', () => {
  for (const rule of DOC.rules) {
    if (rule.why.startsWith('@')) assert.ok(NAMED_REASONS.has(rule.why), `${rule.id}: ${rule.why}`);
  }
  assert.equal(DOC.rules.find((r) => r.id === 'face-prints').why, '@face-prints');
  assert.equal(DOC.rules.find((r) => r.id === 'posix-ownership').why, '@core-folder');
  assert.equal(DOC.rules.find((r) => r.id === 'posix-find-delete').why, '@core-folder');
});

test('every pattern compiles as a JavaScript RegExp with its flags', () => {
  for (const rule of DOC.rules) assert.doesNotThrow(() => new RegExp(rule.pattern, rule.flags || ''), rule.id);
});

test('patterns avoid syntax only one of the two engines reads', () => {
  for (const rule of DOC.rules) {
    assert.ok(!/\(\?P[<=]/.test(rule.pattern), `${rule.id}: Python-only named group`);
    assert.ok(!/\(\?<[A-Za-z]/.test(rule.pattern), `${rule.id}: named group (spelled differently in the two engines)`);
    assert.ok(!/\\[pP]\{/.test(rule.pattern), `${rule.id}: Unicode property class (not in Python re)`);
    assert.ok(!/\(\?[aiLmsux]+\)/.test(rule.pattern), `${rule.id}: inline flag group; use the flags field`);
  }
});

test('the reasons that other code compares are worded as before', () => {
  const why = Object.fromEntries(DOC.rules.map((r) => [r.id, r.why]));
  // Same text as the code-level constants in safety.py / command-policy.js and existing tests.
  assert.equal(why['credential-store'], 'it reads saved passwords, cookies, keys or other secrets');
  assert.equal(why['posix-secrets'], 'it reads saved passwords, cookies, keys or other secrets');
  assert.equal(why['env-secrets'], 'it reads API keys or tokens from the environment');
  assert.equal(why['remote-code'], 'it runs code downloaded from the internet, from a network share, or hidden in an encoded command');
  assert.equal(why.format, 'it would format a drive');
});

test('no pattern takes long on large hostile text', () => {
  const inputs = ['env '.repeat(1900), ':'.repeat(7900), `${' '.repeat(7900)}x`, 'net user '.repeat(850), `${'find '.repeat(1500)}/`, 'sudo '.repeat(1500)];
  for (const rule of DOC.rules) {
    const re = new RegExp(rule.pattern, rule.flags || '');
    for (const text of inputs) {
      const start = process.hrtime.bigint();
      re.test(text);
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      assert.ok(ms < 1000, `${rule.id} took ${ms.toFixed(0)} ms on ${text.slice(0, 12)}...`);
    }
  }
});

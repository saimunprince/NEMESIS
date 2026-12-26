'use strict';
// Plan F3: one hard-deny list (jarvis-voice/jarvis_voice/command_rules.json) for the engine and the
// app. The same cases run in jarvis-voice/tests/test_command_rules.py against safety.py; a command
// the two judge differently fails one of the two tests. engine-policy.js makes connectors use the
// engine's own check, the stricter verdict winning.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const RULES = JSON.parse(fs.readFileSync(path.join(ROOT, 'jarvis-voice', 'jarvis_voice', 'command_rules.json'), 'utf8')).rules;
const CASES = JSON.parse(fs.readFileSync(path.join(ROOT, 'jarvis-voice', 'tests', 'command_rule_cases.json'), 'utf8'));
const { checkCommand } = require('../../electron/services/command-policy');
const { createEnginePolicy } = require('../../electron/services/engine-policy');
const { resolveLaunch } = require('../../electron/services/voice-runtime');

test('every shared rule compiles as a JavaScript pattern, ids unique', () => {
  const ids = RULES.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const rule of RULES) {
    assert.match(rule.flags || '', /^[ims]*$/, rule.id);
    assert.doesNotThrow(() => new RegExp(rule.pattern, rule.flags), rule.id);
  }
});

test('every deny case is refused by the rule it names', () => {
  for (const c of CASES.deny) {
    const v = checkCommand(c.command, { bash: c.bash });
    assert.equal(v.allowed, false, c.command);
    assert.equal(v.rule, c.rule, c.command);
    assert.ok(!String(v.reason).startsWith('@'), 'named reasons are worded, not left as @keys');
  }
});

test('every allow case is allowed', () => {
  for (const c of CASES.allow) assert.equal(checkCommand(c.command, { bash: c.bash }).allowed, true, c.command);
});

test('engine policy: the stricter verdict wins', () => {
  const answer = (action, reason = '') => () => ({ status: 0, stdout: JSON.stringify({ action, reason }) });
  const where = () => ({ python: 'py', env: {}, cwd: '.' });
  const allowApp = () => ({ allowed: true });
  let p = createEnginePolicy({ launch: where, spawnSync: answer('deny', 'no'), fallback: allowApp, log: {} });
  assert.deepEqual(p.check('x'), { allowed: false, rule: 'engine', reason: 'no' });
  p = createEnginePolicy({ launch: where, spawnSync: answer('allow'), fallback: allowApp, log: {} });
  assert.deepEqual(p.check('x'), { allowed: true });
  let ran = false;
  p = createEnginePolicy({ launch: where, spawnSync: () => { ran = true; return answer('allow')(); }, fallback: () => ({ allowed: false, rule: 'disk', reason: 'r' }), log: {} });
  assert.equal(p.check('x').allowed, false);
  assert.equal(ran, false, 'an app refusal needs no engine run');
});

test('engine policy: without Python the app decides alone, and says so once', () => {
  const warnings = [];
  const log = { warn: (m) => warnings.push(m) };
  const allowApp = () => ({ allowed: true });
  let p = createEnginePolicy({ launch: () => ({ python: null, env: {}, cwd: null }), fallback: allowApp, log });
  assert.equal(p.check('x').allowed, true);
  p.check('y');
  assert.equal(warnings.length, 1);
  p = createEnginePolicy({ launch: () => ({ python: 'py', env: {}, cwd: '.' }), spawnSync: () => ({ status: 0, stdout: 'garbage' }), fallback: allowApp, log: {} });
  assert.equal(p.check('x').allowed, true);
  p = createEnginePolicy({ launch: () => ({ python: 'py', env: {}, cwd: '.' }), spawnSync: () => ({ error: new Error('timeout') }), fallback: allowApp, log: {} });
  assert.equal(p.check('x').allowed, true);
});

test('engine policy end to end: the real engine refuses what only it catches', { skip: !resolveLaunch().python && 'no voice runtime' }, () => {
  // The engine guards the system folders of the OS it runs on, so each OS gets its own example.
  const windows = process.platform === 'win32';
  const missed = windows ? "& 'Remove-Item' C:\\Windows -Recurse" : 'cd /etc && rm -rf *';
  const fine = windows ? 'npx -y @modelcontextprotocol/server-filesystem C:\\work' : 'npx -y @modelcontextprotocol/server-filesystem /tmp/work';
  const p = createEnginePolicy({ log: {} });
  assert.equal(checkCommand(missed).allowed, true, 'the app port alone misses this one');
  const v = p.check(missed);
  assert.equal(v.allowed, false);
  assert.equal(v.rule, 'engine');
  assert.equal(p.check(fine).allowed, true);
});

test('the rule file format version is checked: any other version is refused, so the app fails closed', () => {
  const { loadRules, RULES_FORMAT_VERSION } = require('../../electron/services/command-policy');
  const os = require('os');
  const real = JSON.parse(fs.readFileSync(path.join(ROOT, 'jarvis-voice', 'jarvis_voice', 'command_rules.json'), 'utf8'));
  assert.equal(real.version, RULES_FORMAT_VERSION);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rules-version-'));
  try {
    for (const version of [2, '1', undefined, 0]) {
      const file = path.join(dir, 'command_rules.json');
      fs.writeFileSync(file, JSON.stringify({ ...real, version }));
      assert.throws(() => loadRules(file), /version/, String(version));
    }
    const ok = path.join(dir, 'ok.json');
    fs.writeFileSync(ok, JSON.stringify(real));
    assert.equal(loadRules(ok).length, real.rules.length);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('macOS keychain reads are refused as saved secrets on the app side', () => {
  for (const command of ['security find-generic-password -s x -w', 'security find-internet-password -s x', 'security dump-keychain']) {
    const v = checkCommand(command, { bash: true });
    assert.equal(v.rule, 'posix-secrets', command);
  }
  assert.deepEqual(checkCommand('security list-keychains', { bash: true }), { allowed: true });
});

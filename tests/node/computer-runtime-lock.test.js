'use strict';
// INS-07 (final QA): the computer runtime is installed from its hashed lock
// (jarvis-computer/requirements.lock.txt, made by tools/py-lock.js), not from the open >= ranges of
// jarvis-computer/requirements.txt. Pure: nothing is installed and nothing is downloaded.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const setup = require('../../tools/setup-runtimes');

const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
const LOCK_REL = 'jarvis-computer/requirements.lock.txt';

test('INS-07: every system installs the computer runtime from the hashed lock', () => {
  for (const sys of [{ os: 'windows', arch: 'x64' }, { os: 'linux', arch: 'x64' }, { os: 'macos', arch: 'arm64', release: '24.0.0' }]) {
    const plan = setup.planRuntimes(sys);
    assert.equal(rel(plan.computer.lock), LOCK_REL, sys.os);
    const steps = setup.computerInstall(plan, 'PY');
    assert.deepEqual(steps, [['pip', 'install', '--python', 'PY', '--no-deps', '--require-hashes', '-r', plan.computer.lock]], sys.os);
    for (const args of steps) {
      assert.ok(args.includes('--require-hashes'), `${sys.os}: every install step checks hashes`);
      const files = args.filter((_, i) => args[i - 1] === '-r').map(rel);
      assert.deepEqual(files, [LOCK_REL], `${sys.os}: no step installs the open ranges`);
    }
  }
});

test('INS-07: the setup script never installs requirements.txt or requirements-nodeps.txt directly', () => {
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'setup-runtimes.js'), 'utf8');
  assert.doesNotMatch(src, /'-r',\s*plan\.computer\.(requirements|nodeps)/);
  assert.match(src, /computerLockProblem\(\)/, 'a stale lock stops the computer setup');
});

/** Requirement blocks of a uv-compiled lock: { name, version, hashes }. */
function lockBlocks(text) {
  const out = [];
  for (const block of text.split(/\r?\n(?=[A-Za-z0-9])/)) {
    const first = block.split(/\r?\n/)[0];
    if (!first || first.startsWith('#')) continue;
    const m = /^([A-Za-z0-9._-]+)==([^\s;\\]+)/.exec(first);
    assert.ok(m, `not an exact pin: ${first}`);
    out.push({ name: m[1].toLowerCase(), version: m[2], hashes: (block.match(/--hash=sha256:[0-9a-f]{64}/g) || []).length });
  }
  return out;
}

test('INS-07: the lock pins every package exactly and carries a sha256 for each', () => {
  const blocks = lockBlocks(fs.readFileSync(path.join(ROOT, LOCK_REL), 'utf8'));
  assert.ok(blocks.length >= 40, `lock has ${blocks.length} packages`);
  for (const b of blocks) assert.ok(b.hashes >= 1, `${b.name} has no hash`);
  const names = new Set(blocks.map((b) => b.name));
  // Everything the two input files name is in the lock (gui-agents from requirements-nodeps.txt).
  for (const file of ['requirements.txt', 'requirements-nodeps.txt']) {
    const lines = fs.readFileSync(path.join(ROOT, 'jarvis-computer', file), 'utf8').split(/\r?\n/)
      .map((l) => l.replace(/#.*$/, '').trim()).filter(Boolean);
    for (const l of lines) {
      const n = l.split(/[<>=!~;\s]/)[0].toLowerCase().replace(/_/g, '-');
      assert.ok(names.has(n), `${file}: ${n} is not in the lock`);
    }
  }
  assert.ok(blocks.some((b) => b.name === 'gui-agents' && b.version === '0.3.2'));
});

test('INS-07: the lock matches its inputs today, and a changed input or a missing lock stops the setup', () => {
  assert.equal(setup.computerLockProblem(), '');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ins07-'));
  try {
    fs.mkdirSync(path.join(tmp, 'jarvis-computer'));
    fs.mkdirSync(path.join(tmp, 'jarvis-voice'));
    for (const f of ['jarvis-computer/requirements.txt', 'jarvis-computer/requirements-nodeps.txt', LOCK_REL, 'jarvis-voice/requirements.txt', 'jarvis-voice/requirements.lock.txt']) {
      fs.copyFileSync(path.join(ROOT, f), path.join(tmp, f));
    }
    assert.equal(setup.computerLockProblem(tmp), '');
    fs.appendFileSync(path.join(tmp, 'jarvis-computer', 'requirements.txt'), 'requests>=2\n');
    assert.match(setup.computerLockProblem(tmp), /py-lock\.js computer/);
    fs.rmSync(path.join(tmp, LOCK_REL));
    assert.match(setup.computerLockProblem(tmp), /requirements\.lock\.txt/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

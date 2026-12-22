'use strict';
// The computer runtime venv that ships holds only what jarvis-computer/requirements.lock.txt names:
// tools/check-package.js fails on a package the lock left out, or on files no package owns (a venv
// built from an older lock kept gui-agents, pyautogui, openai and comtypes/gen after they were
// taken out). Files only; nothing is installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { lockNames, venvExtras } = require('../../tools/check-package');
const setup = require('../../tools/setup-runtimes');

function fakeVenv(packages, extra = []) {
  const venv = fs.mkdtempSync(path.join(os.tmpdir(), 'venv-extras-'));
  const sp = path.join(venv, 'Lib', 'site-packages');
  fs.mkdirSync(sp, { recursive: true });
  for (const [dist, top] of packages) {
    fs.mkdirSync(path.join(sp, dist));
    fs.mkdirSync(path.join(sp, top));
    fs.writeFileSync(path.join(sp, dist, 'RECORD'), `${top}/__init__.py,sha256=x,1\n${dist}/RECORD,,\n`);
  }
  for (const e of [...extra, '__pycache__', '_virtualenv.py']) fs.mkdirSync(path.join(sp, e));
  return venv;
}

const LOCK = 'numpy==2.4.6 \\\n    --hash=sha256:aa \\\npillow==13.0.0 \\\n    --hash=sha256:bb\n';

test('lockNames reads the pinned names of a uv-compiled lock', () => {
  assert.deepEqual([...lockNames(LOCK)].sort(), ['numpy', 'pillow']);
  const real = lockNames(fs.readFileSync(path.join(__dirname, '..', '..', 'jarvis-computer', 'requirements.lock.txt'), 'utf8'));
  assert.ok(real.has('numpy') && real.has('pillow'));
});

test('a venv that holds exactly the lock (plus pip, setuptools, wheel) passes', () => {
  const venv = fakeVenv([['numpy-2.4.6.dist-info', 'numpy'], ['pillow-13.0.0.dist-info', 'PIL'], ['pip-26.3.1.dist-info', 'pip']]);
  try { assert.deepEqual(venvExtras(venv, lockNames(LOCK)), []); } finally { fs.rmSync(venv, { recursive: true, force: true }); }
});

test('a package the lock does not name, and files no package owns, are reported', () => {
  const venv = fakeVenv([['numpy-2.4.6.dist-info', 'numpy'], ['gui_agents-0.3.2.dist-info', 'gui_agents']], ['comtypes']);
  try {
    const found = venvExtras(venv, lockNames(LOCK));
    assert.ok(found.includes('package gui-agents is not in the lock'), found.join('; '));
    assert.ok(found.includes('comtypes belongs to no installed package'), found.join('; '));
    assert.equal(found.length, 2, found.join('; '));
  } finally { fs.rmSync(venv, { recursive: true, force: true }); }
});

test('setup makes the computer venv again when it was made from another lock', () => {
  assert.equal(setup.venvFromOtherLock(null, 'abc'), true, 'no runtime.json: made again');
  assert.equal(setup.venvFromOtherLock({ requirements: 'x' }, 'abc'), true, 'an older setup recorded no lock');
  assert.equal(setup.venvFromOtherLock({ lockSha256: 'old' }, 'abc'), true);
  assert.equal(setup.venvFromOtherLock({ lockSha256: 'abc' }, 'abc'), false);
  assert.match(setup.lockDigest(setup.COMPUTER_LOCK), /^[0-9a-f]{64}$/);
});

'use strict';
// Linux / macOS: the stand-in venv that lets a shipped Python environment run from a read-only
// install (python-runtime.js standInVenv). Everything is built in a temp folder.
// Run: node --test tests/node/python-standin.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { standInVenv, standInBase } = require('../../electron/services/python-runtime');

const posix = path.sep === '/';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'standin-'));

function shippedVenv(dir, name = 'voice-runtime') {
  const root = path.join(dir, name);
  const site = path.join(root, 'venv', 'lib', 'python3.11', 'site-packages');
  fs.mkdirSync(site, { recursive: true });
  fs.writeFileSync(path.join(site, 'jarvis_marker.py'), 'VALUE = 41 + 1\n');
  return root;
}

test('the state folder follows XDG_STATE_HOME', () => {
  assert.equal(standInBase({ XDG_STATE_HOME: path.join('x', 'state') }), path.join('x', 'state', 'jarvis', 'venvs'));
  assert.ok(standInBase({}).endsWith(path.join('.local', 'state', 'jarvis', 'venvs')));
});

test('the stand-in has three entries, and follows the app when it moves', { skip: !posix }, () => {
  const dir = tmp();
  const root = shippedVenv(dir);
  const base = path.join(dir, 'state');
  const home1 = path.join(dir, 'mount1', 'bin');
  const home2 = path.join(dir, 'mount2', 'bin');
  for (const h of [home1, home2]) { fs.mkdirSync(h, { recursive: true }); fs.writeFileSync(path.join(h, 'python3'), ''); }

  const py = standInVenv(root, home1, { base });
  const standin = path.dirname(path.dirname(py));
  assert.equal(path.dirname(standin), base);
  assert.match(path.basename(standin), /^voice-runtime-[0-9a-f]{8}$/);
  assert.equal(py, path.join(standin, 'bin', 'python'));
  assert.equal(fs.readlinkSync(py), path.join(home1, 'python3'));
  assert.equal(fs.readlinkSync(path.join(standin, 'lib')), path.join(root, 'venv', 'lib'));
  assert.match(fs.readFileSync(path.join(standin, 'pyvenv.cfg'), 'utf8'), new RegExp(`^home = ${home1.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
  assert.deepEqual(fs.readdirSync(standin).sort(), ['bin', 'lib', 'pyvenv.cfg']);

  // The app is mounted somewhere else on the next start.
  standInVenv(root, home2, { base });
  assert.equal(fs.readlinkSync(py), path.join(home2, 'python3'));
  assert.match(fs.readFileSync(path.join(standin, 'pyvenv.cfg'), 'utf8'), /mount2/);
  // Nothing was written into the shipped venv.
  assert.deepEqual(fs.readdirSync(path.join(root, 'venv')), ['lib']);

  // A second installed copy (another folder) gets its own stand-in, so the two never repoint each other.
  const other = shippedVenv(path.join(dir, 'copy2'));
  const py2 = standInVenv(other, home1, { base });
  assert.notEqual(path.dirname(path.dirname(py2)), standin);
  assert.equal(fs.readlinkSync(path.join(standin, 'lib')), path.join(root, 'venv', 'lib'));
});

test('missing pieces are refused with the reason', { skip: !posix }, () => {
  const dir = tmp();
  const root = shippedVenv(dir);
  const emptyHome = path.join(dir, 'nohome');
  fs.mkdirSync(emptyHome);
  assert.throws(() => standInVenv(root, emptyHome, { base: path.join(dir, 's') }), /no interpreter/);
  const home = path.join(dir, 'bin');
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, 'python3'), '');
  assert.throws(() => standInVenv(path.join(dir, 'nothing'), home, { base: path.join(dir, 's') }), /is missing/);
});

// A real interpreter: the repo's own (pnpm engines:setup), else the system one.
const REAL = [path.join(__dirname, '..', '..', 'python-runtime', 'python', 'bin'), '/usr/bin'].find((h) => fs.existsSync(path.join(h, 'python3')));

test('a real Python started through the stand-in imports from the shipped site-packages', { skip: !posix || !REAL }, () => {
  const dir = tmp();
  const ver = spawnSync(path.join(REAL, 'python3'), ['-c', 'import sys; print("python%d.%d" % sys.version_info[:2])'], { encoding: 'utf8' }).stdout.trim();
  const root = shippedVenv(dir);
  if (ver !== 'python3.11') fs.renameSync(path.join(root, 'venv', 'lib', 'python3.11'), path.join(root, 'venv', 'lib', ver));
  const py = standInVenv(root, REAL, { base: path.join(dir, 'state') });
  const env = { ...process.env };
  delete env.PYTHONPATH; delete env.PYTHONHOME; delete env.VIRTUAL_ENV;
  const r = spawnSync(py, ['-c', 'import sys, jarvis_marker; print(jarvis_marker.VALUE, sys.prefix != sys.base_prefix)'], { encoding: 'utf8', env, cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '42 True');
});

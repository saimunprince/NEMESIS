'use strict';
// Clean-room black-box tests for electron/services/python-runtime.js (docs/cleanroom/services-b.md, section 2).
// The Windows modes, over a fake runtime folder (empty files stand in for python.exe). Nothing is run.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Windows is decided when the module loads.
Object.defineProperty(process, 'platform', { value: 'win32' });
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-sb-pyrt-'));
const resources = path.join(root, 'resources');
const home = path.join(resources, 'python-runtime', 'python');
fs.mkdirSync(home, { recursive: true });
fs.writeFileSync(path.join(home, 'python.exe'), '');
Object.defineProperty(process, 'resourcesPath', { value: resources, configurable: true, writable: true });

const { venvLaunch, pythonSpawnEnv } = require('../../electron/services/python-runtime');

test.after(() => {
  for (const f of walk(root)) { try { fs.chmodSync(f, 0o666); } catch { /* */ } }
  fs.rmSync(root, { recursive: true, force: true });
});
function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p)); else out.push(p);
  }
  return out;
}

let n = 0;
/** A venv folder `<name>/venv/Scripts/python.exe` with the given pyvenv.cfg text (or none). */
function venv(cfg, name = `rt${n += 1}`) {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, 'venv', 'Scripts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'venv', 'Scripts', 'python.exe'), '');
  if (cfg !== null) fs.writeFileSync(path.join(dir, 'venv', 'pyvenv.cfg'), cfg, 'utf8');
  return dir;
}
const muted = async (fn) => {
  const { log, warn } = console;
  const lines = [];
  console.log = (...a) => lines.push(a.join(' '));
  console.warn = (...a) => lines.push(a.join(' '));
  try { return { result: await fn(), lines }; } finally { console.log = log; console.warn = warn; }
};

test('a stale home is rewritten to the bundled interpreter (UTF-8, literally) and the venv runs as is', async () => {
  const dir = venv('home = C:\\build\\machine\\python\nversion_info = 3.12.4\ninclude-system-site-packages = false\n');
  const { result, lines } = await muted(() => venvLaunch(dir, 'Test'));
  const venvPython = path.join(dir, 'venv', 'Scripts', 'python.exe');
  assert.deepEqual(result, { python: venvPython, env: {}, mode: 'venv', venvPython, problem: null });
  const cfg = fs.readFileSync(path.join(dir, 'venv', 'pyvenv.cfg'), 'utf8');
  assert.equal(cfg, `home = ${home}\nversion_info = 3.12.4\ninclude-system-site-packages = false\n`);
  assert.ok(lines.some((l) => l.includes('[Test] pyvenv.cfg home →')));

  const again = await muted(() => venvLaunch(dir, 'Test'));
  assert.equal(again.result.mode, 'venv');
  assert.equal(again.lines.length, 0, 'an up-to-date home is not written again');
});

test('a home that differs only in letter case counts as the same on Windows; a missing home line is added first', async () => {
  const same = venv(`home = ${home.toUpperCase()}\n`);
  const before = fs.readFileSync(path.join(same, 'venv', 'pyvenv.cfg'), 'utf8');
  assert.equal((await muted(() => venvLaunch(same, 'T'))).result.mode, 'venv');
  assert.equal(fs.readFileSync(path.join(same, 'venv', 'pyvenv.cfg'), 'utf8'), before);

  const none = venv('version = 3.12.4\n');
  assert.equal((await muted(() => venvLaunch(none, 'T'))).result.mode, 'venv');
  assert.equal(fs.readFileSync(path.join(none, 'venv', 'pyvenv.cfg'), 'utf8'), `home = ${home}\nversion = 3.12.4\n`);
});

test('missing pieces are reported, never thrown', async () => {
  const empty = path.join(root, 'empty');
  fs.mkdirSync(empty);
  const a = (await muted(() => venvLaunch(empty, 'T'))).result;
  assert.equal(a.python, null);
  assert.equal(a.mode, null);
  assert.equal(a.problem, `${path.join(empty, 'venv', 'Scripts', 'python.exe')} not found`);
  assert.equal(a.venvPython, path.join(empty, 'venv', 'Scripts', 'python.exe'));

  const noCfg = venv(null);
  const b = (await muted(() => venvLaunch(noCfg, 'T'))).result;
  assert.equal(b.python, null);
  assert.equal(b.problem, `${path.join(noCfg, 'venv', 'pyvenv.cfg')} could not be read`);
});

test('a read-only install folder: launcher mode with __PYVENV_LAUNCHER__, remembered and copied each time', { skip: process.getuid?.() === 0 && 'root writes any file' }, async () => {
  const dir = venv('home = D:\\elsewhere\n');
  const cfgPath = path.join(dir, 'venv', 'pyvenv.cfg');
  fs.chmodSync(cfgPath, 0o444);
  const venvPython = path.join(dir, 'venv', 'Scripts', 'python.exe');
  const first = await muted(() => venvLaunch(dir, 'RO'));
  assert.deepEqual(first.result, { python: path.join(home, 'python.exe'), env: { __PYVENV_LAUNCHER__: venvPython }, mode: 'launcher', venvPython, problem: null });
  assert.ok(first.lines.some((l) => l.includes('[RO] pyvenv.cfg could not be written')));
  assert.ok(first.lines.some((l) => l.includes('[RO] Install folder is not writable — the venv runs straight from the bundled Python (__PYVENV_LAUNCHER__).')));
  first.result.env.__PYVENV_LAUNCHER__ = 'mutated';
  const second = await muted(() => venvLaunch(dir, 'RO'));
  assert.equal(second.result.mode, 'launcher');
  assert.equal(second.result.env.__PYVENV_LAUNCHER__, venvPython, 'each answer has its own env object');
  assert.equal(second.lines.length, 0, 'no new write attempt and no new log line');
});

test('no bundled interpreter: python.exe missing from the runtime folder', async () => {
  const dir = venv('home = x\n');
  fs.renameSync(path.join(home, 'python.exe'), path.join(home, 'python.exe.bak'));
  try {
    const r = (await muted(() => venvLaunch(dir, 'T'))).result;
    assert.equal(r.python, null);
    assert.equal(r.problem, 'bundled Python (python-runtime) not found');
  } finally {
    fs.renameSync(path.join(home, 'python.exe.bak'), path.join(home, 'python.exe'));
  }
});

test('pythonSpawnEnv: an old launcher variable is dropped, launch.env goes on top, Windows adds nothing else', () => {
  const base = { PATH: 'p', __PYVENV_LAUNCHER__: 'old', KEEP: '1' };
  assert.deepEqual(pythonSpawnEnv(base, { env: { __PYVENV_LAUNCHER__: 'new' } }, { desc: { os: 'windows' } }), { PATH: 'p', KEEP: '1', __PYVENV_LAUNCHER__: 'new' });
  assert.deepEqual(pythonSpawnEnv(base, { env: {} }, { desc: { os: 'windows' } }), { PATH: 'p', KEEP: '1' });
  assert.deepEqual(pythonSpawnEnv(base, null, { desc: { os: 'windows' } }), { PATH: 'p', KEEP: '1' });
  assert.equal(base.__PYVENV_LAUNCHER__, 'old', 'the base env is not changed');
});

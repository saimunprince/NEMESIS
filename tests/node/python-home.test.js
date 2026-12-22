// INS-06: the build must never link or stage a virtual environment as the bundled Python.
// Run: node --test tests/node/python-home.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const { pythonFindArgs, pythonHomeProblem } = require('../../tools/python-home');

function tree(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-pyhome-'));
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), '');
  }
  return dir;
}

test('INS-06: uv is asked for its own managed CPython, with venvs skipped', () => {
  const args = pythonFindArgs('3.11');
  assert.deepEqual(args.slice(0, 2), ['python', 'find']);
  assert.ok(args.includes('--system'), 'without --system uv answers an active venv first');
  assert.ok(args.includes('--managed-python'));
  assert.equal(args[args.length - 1], '3.11');
});

test('INS-06: a full Windows Python passes; a venv root or its Scripts folder does not', () => {
  const real = tree(['python.exe', 'python311.dll', 'Lib/os.py']);
  const venv = tree(['pyvenv.cfg', 'Scripts/python.exe', 'Lib/site-packages/x.py']);
  try {
    assert.equal(pythonHomeProblem(real, { win: true }), '');
    assert.match(pythonHomeProblem(venv, { win: true }), /virtual environment/);
    // What the old setup linked: dirname of `<venv>\Scripts\python.exe`.
    assert.match(pythonHomeProblem(path.join(venv, 'Scripts'), { win: true }), /virtual environment/);
  } finally {
    fs.rmSync(real, { recursive: true, force: true });
    fs.rmSync(venv, { recursive: true, force: true });
  }
});

test('INS-06: Linux and macOS layout: prefix with bin/python3 and lib/python3.11', () => {
  const real = tree(['bin/python3', 'lib/python3.11/os.py']);
  const venv = tree(['pyvenv.cfg', 'bin/python3', 'lib/python3.11/site-packages/x.py']);
  const bare = tree(['bin/python3']);
  try {
    assert.equal(pythonHomeProblem(real, { win: false }), '');
    assert.match(pythonHomeProblem(venv, { win: false }), /virtual environment/);
    assert.match(pythonHomeProblem(bare, { win: false }), /standard library/);
    assert.match(pythonHomeProblem(path.join(real, 'nope'), { win: false }), /does not exist/);
  } finally {
    for (const d of [real, venv, bare]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('INS-06: setup-runtimes finds Python with these arguments and checks the folder before linking', () => {
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'setup-runtimes.js'), 'utf8');
  assert.match(src, /require\('\.\/python-home'\)/);
  assert.match(src, /out\('uv', pythonFindArgs\(PY\)\)/);
  assert.doesNotMatch(src, /\['python', 'find', PY\]/, 'the plain find answers a venv when one is active');
  assert.match(src, /pythonHomeProblem\(home/);
  assert.match(src, /pythonHomeProblem\(dest/);
});

test('INS-06: prepare-dist checks the linked Python and the staged copy, not only that python.exe exists', () => {
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'prepare-dist.js'), 'utf8');
  assert.match(src, /require\('\.\/python-home'\)/);
  assert.match(src, /pythonHomeProblem\(src/);
  assert.match(src, /pythonHomeProblem\(dest/);
});

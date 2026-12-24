'use strict';
// Clean-room black-box tests for electron/services/voice-runtime.js (docs/cleanroom/services-b.md, section 3).
// Only the parts that do not depend on what is installed on this machine: the override, the bytecode marker
// and the shape of describeRuntime().
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vr = require('../../electron/services/voice-runtime');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-sb-voicert-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

function withEnv(name, value, fn) {
  const had = Object.prototype.hasOwnProperty.call(process.env, name);
  const old = process.env[name];
  if (value === undefined) delete process.env[name]; else process.env[name] = value;
  try { return fn(); } finally { if (had) process.env[name] = old; else delete process.env[name]; }
}

test('the exports', () => {
  for (const name of ['resolveLaunch', 'resolvePython', 'resolveServerScript', 'findVoiceRuntimeRoot', 'readShippedBytecode', 'describeRuntime']) {
    assert.equal(typeof vr[name], 'function', name);
  }
});

test('JARVIS_VOICE_PYTHON that exists wins over everything; one that does not is ignored', () => {
  const fake = path.join(root, 'my-python.exe');
  fs.writeFileSync(fake, '');
  withEnv('JARVIS_VOICE_PYTHON', fake, () => {
    assert.deepEqual(vr.resolveLaunch(), { python: fake, env: {}, mode: 'override', venvPython: fake, problem: null });
    assert.equal(vr.resolvePython(), fake);
    const d = vr.describeRuntime();
    assert.equal(d.python, fake);
    assert.equal(d.launchMode, 'override');
    assert.deepEqual(d.env, {});
    assert.equal(d.bytecode, null, 'an override Python outside the runtime never uses the shipped bytecode');
    assert.deepEqual(Object.keys(d).sort(), ['bytecode', 'env', 'launchMode', 'missing', 'ok', 'python', 'root', 'server']);
    assert.equal(d.ok, d.missing.length === 0);
    if (!d.server) assert.ok(d.missing.includes('server.py: jarvis-voice/server.py not found.'));
  });
  withEnv('JARVIS_VOICE_PYTHON', path.join(root, 'nope.exe'), () => {
    assert.notEqual(vr.resolveLaunch().mode, 'override');
  });
});

test('describeRuntime explains a missing Python with the way to fix it', () => {
  withEnv('JARVIS_VOICE_PYTHON', undefined, () => {
    const d = vr.describeRuntime();
    if (d.python) return; // this machine has a voice runtime: nothing to explain
    assert.equal(d.ok, false);
    const line = d.missing[0];
    assert.match(line, /^Python \(voice-runtime\): .+\. Run `npm run engines:setup`, or set JARVIS_VOICE_PYTHON\. In dev these were also checked: /);
  });
});

test('readShippedBytecode: only a complete marker for this very Python', () => {
  let i = 0;
  const make = (marker, cfg) => {
    const dir = path.join(root, `rt${i += 1}`);
    fs.mkdirSync(path.join(dir, 'venv'), { recursive: true });
    if (marker !== null) fs.writeFileSync(path.join(dir, 'bytecode.json'), typeof marker === 'string' ? marker : JSON.stringify(marker));
    if (cfg !== null) fs.writeFileSync(path.join(dir, 'venv', 'pyvenv.cfg'), cfg);
    return dir;
  };
  const good = { format: 1, invalidation: 'unchecked-hash', compiled: 1234, cacheTag: 'cpython-312' };
  assert.deepEqual(vr.readShippedBytecode(make(good, 'home = x\nversion_info = 3.12.7\n')), { cacheTag: 'cpython-312', compiled: 1234 });
  assert.deepEqual(vr.readShippedBytecode(make({ ...good, compiled: '9' }, 'version = 3.12.1\n')), { cacheTag: 'cpython-312', compiled: 9 });
  assert.equal(vr.readShippedBytecode(null), null);
  assert.equal(vr.readShippedBytecode(make(null, 'version = 3.12.1\n')), null);
  assert.equal(vr.readShippedBytecode(make('{broken', 'version = 3.12.1\n')), null);
  assert.equal(vr.readShippedBytecode(make({ ...good, format: 2 }, 'version = 3.12.1\n')), null);
  assert.equal(vr.readShippedBytecode(make({ ...good, invalidation: 'timestamp' }, 'version = 3.12.1\n')), null);
  assert.equal(vr.readShippedBytecode(make({ ...good, compiled: 0 }, 'version = 3.12.1\n')), null);
  assert.equal(vr.readShippedBytecode(make(good, null)), null);
  assert.equal(vr.readShippedBytecode(make(good, 'version = 3.11.9\n')), null, 'another Python version');
  assert.equal(vr.readShippedBytecode(make(good, 'home = x\n  version = 3.12.1\n')), null, 'the line must start the row');
});

test('the fix the voice-runtime error names is a real npm script (owner finding 3)', () => {
  const py = require('../../electron/services/python-runtime');
  const realLaunch = py.venvLaunch;
  const hadRes = Object.prototype.hasOwnProperty.call(process, 'resourcesPath');
  const oldRes = process.resourcesPath;
  py.venvLaunch = () => ({ python: null, venvPython: null, problem: 'test: no venv' });
  process.resourcesPath = root; // a shipped app with no runtime: no dev fallback
  try {
    withEnv('JARVIS_VOICE_PYTHON', undefined, () => {
      const d = vr.describeRuntime();
      if (d.python) return; // the platform layer refused the engine before the venv step
      const named = /`npm run ([\w:-]+)`/.exec(d.missing[0]);
      assert.ok(named, d.missing[0]);
      const scripts = require('../../package.json').scripts;
      assert.ok(Object.hasOwn(scripts, named[1]), `package.json has no script ${named[1]}`);
    });
  } finally {
    py.venvLaunch = realLaunch;
    if (hadRes) process.resourcesPath = oldRes; else delete process.resourcesPath;
  }
});

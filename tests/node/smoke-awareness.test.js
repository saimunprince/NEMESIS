'use strict';
// Smoke runs (AXE_SMOKE=1) do not start Awareness unless AXE_SMOKE_AWARENESS=1: its thoughts are
// real model calls on the test profile's key. Outside smoke runs nothing changes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('./_ipc-electron-stub');
const { smokeHoldsAwareness } = require('../../electron/services/smoke-gates');
const { AwarenessManager } = require('../../electron/services/awareness-manager');

test('outside a smoke run Awareness is never held, whatever the env says', () => {
  assert.equal(smokeHoldsAwareness({ smoke: false, env: {} }), false);
  assert.equal(smokeHoldsAwareness({ smoke: false, env: { AXE_SMOKE_AWARENESS: '0' } }), false);
  assert.equal(smokeHoldsAwareness({ smoke: 'true', env: {} }), false);
  assert.equal(smokeHoldsAwareness(), false);
});

test('a smoke run holds Awareness unless AXE_SMOKE_AWARENESS=1 asks for it', () => {
  assert.equal(smokeHoldsAwareness({ smoke: true, env: {} }), true);
  assert.equal(smokeHoldsAwareness({ smoke: true, env: { AXE_SMOKE_AWARENESS: '0' } }), true);
  assert.equal(smokeHoldsAwareness({ smoke: true, env: { AXE_SMOKE_AWARENESS: 'yes' } }), true);
  assert.equal(smokeHoldsAwareness({ smoke: true, env: { AXE_SMOKE_AWARENESS: '1' } }), false);
});

/** A manager whose start/stop only record the call (the real ones start timers and a PowerShell watcher). */
function manager(held) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aware-smoke-'));
  const mgr = new AwarenessManager({ userDataDir: dir, ...(held ? { held } : {}) });
  const calls = [];
  mgr.start = () => { calls.push('start'); mgr.running = true; };
  mgr.stop = () => { calls.push('stop'); mgr.running = false; };
  mgr._dropStaleDiary = () => calls.push('drop');
  return { mgr, calls, dir };
}

test('held: switching Awareness on does not start it, and the reply says why', () => {
  const { mgr, calls, dir } = manager(() => 'smoke');
  const out = mgr.configure({ enabled: true });
  assert.deepEqual(calls, []);
  assert.equal(out.running, false);
  assert.equal(out.held, 'smoke');
  assert.equal(mgr.running, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('held: switching Awareness off still stops it and drops an old diary', () => {
  const { mgr, calls, dir } = manager(() => 'smoke');
  const out = mgr.configure({ enabled: false });
  assert.deepEqual(calls, ['stop', 'drop']);
  assert.equal(out.held, undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('not held (default, and a smoke run with AXE_SMOKE_AWARENESS=1): Awareness starts as before', () => {
  for (const held of [null, () => '', () => (smokeHoldsAwareness({ smoke: true, env: { AXE_SMOKE_AWARENESS: '1' } }) ? 'smoke' : '')]) {
    const { mgr, calls, dir } = manager(held);
    const out = mgr.configure({ enabled: true });
    assert.deepEqual(calls, ['start']);
    assert.equal(out.running, true);
    assert.equal(out.held, undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

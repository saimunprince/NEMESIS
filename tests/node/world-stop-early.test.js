// UI-03: leaving the World page while its brief is still starting (the engine is waking up) must
// not let the brief start a minute later. The stop is remembered and the run never reaches the engine.
// Run: node --test tests/node/world-stop-early.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

function manager({ engineReady = false, answer } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-world-stop-'));
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test' });
  const saved = mgr.saveConfig({ mode: 'custom', provider: 'ollama', ollamaUrl: 'http://127.0.0.1:11434', models: { ollama: 'test-model:latest' } });
  assert.equal(saved.ok, true);
  let wake;
  const engine = new Promise((resolve) => { wake = resolve; });
  mgr._ensureEngine = () => (engineReady ? Promise.resolve() : engine);
  mgr._idleAfterVisual = () => {};
  mgr._cancelIdleStop = () => {};
  mgr.fileMemory = { folder: () => '' };
  if (engineReady) {
    mgr.child = {};
    mgr.state = 'ready';
  }
  const calls = [];
  mgr._request = async (method, route, body) => {
    calls.push([route, body && body.run]);
    return answer ? answer(route, body) : { status: 200, data: { ok: true, stopped: true, memory: false } };
  };
  return { mgr, dir, calls, wake: () => wake() };
}

async function quiet(fn) {
  const log = console.log;
  const warn = console.warn;
  console.log = () => {};
  console.warn = () => {};
  try { return await fn(); } finally { console.log = log; console.warn = warn; }
}

test('UI-03: a stop sent while the engine is still waking up keeps the brief from starting', async () => {
  const { mgr, dir, calls, wake } = manager();
  try {
    await quiet(async () => {
      const pending = mgr.worldRun({ run: 'world-a-1', system: 'sys', prompt: 'brief' });
      await new Promise((r) => setImmediate(r));
      const stop = await mgr.worldStop({ run: 'world-a-1' });
      assert.deepEqual(stop, { ok: true, stopped: true });
      wake();
      const result = await pending;
      assert.deepEqual(result, { ok: false, code: 'stopped' });
    });
    assert.deepEqual(calls.filter(([route]) => route === '/world/run'), []);
    assert.equal(mgr._worldRuns.size, 0);
    assert.equal(mgr._worldStarting?.size ?? 0, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('UI-03: a stop that comes while the engine is taking the run is sent again once it answers', async () => {
  let accept;
  const { mgr, dir, calls } = manager({
    engineReady: true,
    answer: (route) => (route === '/world/run'
      ? new Promise((resolve) => { accept = () => resolve({ status: 200, data: { ok: true, memory: false } }); })
      : { status: 200, data: { ok: true, stopped: false } }),
  });
  try {
    await quiet(async () => {
      const pending = mgr.worldRun({ run: 'world-b-1', system: 'sys', prompt: 'brief' });
      while (!accept) await new Promise((r) => setImmediate(r));
      await mgr.worldStop({ run: 'world-b-1' });
      accept();
      const result = await pending;
      assert.equal(result.ok, true);
    });
    assert.deepEqual(calls.map(([route]) => route), ['/world/run', '/world/stop', '/world/stop']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a brief with no stop starts as before, and a later stop goes to the engine', async () => {
  const { mgr, dir, calls } = manager({ engineReady: true });
  try {
    await quiet(async () => {
      const result = await mgr.worldRun({ run: 'world-c-1', system: 'sys', prompt: 'brief' });
      assert.equal(result.ok, true);
      assert.equal(result.run, 'world-c-1');
      const stop = await mgr.worldStop({ run: 'world-c-1' });
      assert.deepEqual(stop, { ok: true, stopped: true });
    });
    assert.deepEqual(calls.map(([route]) => route), ['/world/run', '/world/stop']);
    assert.equal(mgr._worldStarting?.size ?? 0, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a stop for a run main never heard of still answers plainly', async () => {
  const { mgr, dir, calls } = manager();
  try {
    assert.deepEqual(await mgr.worldStop({ run: 'world-d-1' }), { ok: true, stopped: false });
    assert.deepEqual(calls, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Background jobs on a local (Ollama) brain give way to the user's turn (engine bg_gate.py):
// the main process logs one plain "skipped" line for the engine's refusal codes.
// Run: node --test tests/node/local-brain-background.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { VoiceBetaManager, localBrainSkipLine } = require('../../electron/services/voice-beta-manager');

function ollamaManager(engineAnswer) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-bg-'));
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test' });
  const saved = mgr.saveConfig({ mode: 'custom', provider: 'ollama', ollamaUrl: 'http://192.168.10.249:11434', models: { ollama: 'hunter-fast:latest' } });
  assert.equal(saved.ok, true);
  mgr._ensureEngine = async () => {};
  mgr._idleAfterVisual = () => {};
  mgr.fileMemory = { agentSetup: async () => ({ ok: true, dir, rules: '' }), folder: () => '' };
  mgr._memoryDir = (value) => value;
  const calls = [];
  mgr._request = async (method, route, body) => {
    calls.push(route);
    return engineAnswer(route, body);
  };
  return { mgr, dir, calls };
}

function captureLogs(fn) {
  const lines = [];
  const log = console.log;
  const warn = console.warn;
  console.log = (...args) => lines.push(['log', args.join(' ')]);
  console.warn = (...args) => lines.push(['warn', args.join(' ')]);
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      console.log = log;
      console.warn = warn;
    })
    .then((result) => ({ result, lines }));
}

test('localBrainSkipLine names the job for the two engine codes only', () => {
  assert.match(localBrainSkipLine('world brief', 'local_brain_busy'), /background world brief skipped — local brain busy/);
  assert.match(localBrainSkipLine('soul moment', 'local_brain_off'), /background soul moment skipped — local brain slow/);
  assert.equal(localBrainSkipLine('world brief', 'busy'), null);
  assert.equal(localBrainSkipLine('world brief', undefined), null);
});

test('world brief held by the local brain: one "skipped" log line, no warning, code passed on', async () => {
  const { mgr, dir } = ollamaManager(() => ({ status: 200, data: { ok: false, code: 'local_brain_busy' } }));
  try {
    const { result, lines } = await captureLogs(() => mgr.worldRun({ run: 'w-1', system: 'sys', prompt: 'brief' }));
    assert.deepEqual(result, { ok: false, code: 'local_brain_busy' });
    assert.equal(lines.length, 1);
    assert.equal(lines[0][0], 'log');
    assert.match(lines[0][1], /background world brief skipped — local brain busy/);
    assert.equal(mgr._worldRuns.size, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('soul moment held by the local brain: one "skipped" log line, no warning', async () => {
  const { mgr, dir } = ollamaManager(() => ({ status: 200, data: { ok: false, code: 'local_brain_off' } }));
  try {
    const { result, lines } = await captureLogs(() => mgr.soulThink({ run: 's-1', mode: 'moment', system: 'sys', prompt: 'now' }));
    assert.equal(result.ok, false);
    assert.equal(result.code, 'local_brain_off');
    assert.equal(lines.length, 1);
    assert.match(lines[0][1], /background soul moment skipped — local brain slow/);
    assert.equal(mgr._soulRuns.size, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('visual page held by the local brain logs the line; other refusals still warn as before', async () => {
  const { mgr, dir } = ollamaManager((route) => (route === '/visual/run'
    ? { status: 200, data: { ok: false, code: 'local_brain_busy' } }
    : { status: 200, data: { ok: false, code: 'something_else' } }));
  try {
    const visual = await captureLogs(() => mgr.visualRun({ run: 'v-1', kind: 'page', system: 'sys', prompt: 'draw' }));
    assert.equal(visual.result.code, 'local_brain_busy');
    assert.equal(visual.lines.length, 1);
    assert.match(visual.lines[0][1], /background visual page skipped/);
    const world = await captureLogs(() => mgr.worldRun({ run: 'w-2', system: 'sys', prompt: 'brief' }));
    assert.equal(world.result.code, 'something_else');
    assert.equal(world.lines[0][0], 'warn');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

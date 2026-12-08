// A finished run's counts go to the `recordRun` the app passes in; with none, they are dropped quietly.
// Run: node --test tests/node/voice-beta-run-record.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

const RUN = {
  mode: 'new', status: 'completed', trigger: 'user', steps: 3, tool_calls: 2, tool_errors: 0,
  duration_ms: 1200, tools: [{ name: 'recall', calls: 2, errors: 0 }],
};

function withManager(opts, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-run-'));
  const warned = [];
  const realWarn = console.warn;
  console.warn = (...args) => warned.push(args.join(' '));
  try {
    body(new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test', ...opts }), warned);
  } finally {
    console.warn = realWarn;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('a run is dropped quietly when no recordRun is given', () => {
  withManager({}, (mgr, warned) => {
    assert.doesNotThrow(() => mgr._onRun(RUN));
    assert.deepEqual(warned, [], 'no warning: nothing was loaded and nothing failed');
  });
});

test('the old telemetry module is gone and nothing in the manager asks for it', () => {
  const services = path.join(__dirname, '..', '..', 'electron', 'services');
  assert.equal(fs.existsSync(path.join(services, 'telemetry.js')), false);
  const source = fs.readFileSync(path.join(services, 'voice-beta-manager.js'), 'utf8');
  assert.equal(/require\(['"]\.\/telemetry['"]\)/.test(source), false);
});

test('a given recordRun gets the cleaned counts and tool names', () => {
  const seen = [];
  withManager({ recordRun: (run) => seen.push(run) }, (mgr, warned) => {
    mgr._onRun(RUN);
    mgr._onRun({ mode: 'bogus', status: 'completed' });
    assert.equal(seen.length, 1, 'an unknown mode is not recorded');
    assert.equal(seen[0].mode, 'new');
    assert.equal(seen[0].status, 'completed');
    assert.equal(seen[0].steps, 3);
    assert.equal(seen[0].toolCalls, 2);
    assert.equal(seen[0].durationMs, 1200);
    assert.deepEqual(seen[0].tools, [{ name: 'recall', calls: 2, errors: 0 }]);
    assert.deepEqual(warned, []);
  });
});

test('a recordRun that throws never reaches the engine output reader', () => {
  withManager({ recordRun: () => { throw new Error('boom'); } }, (mgr, warned) => {
    assert.doesNotThrow(() => mgr._onRun(RUN));
    assert.equal(warned.length, 1);
  });
});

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
  // The manager and its parts (voice-beta/).
  const parts = fs.readdirSync(path.join(services, 'voice-beta')).map((f) => path.join(services, 'voice-beta', f));
  const source = [path.join(services, 'voice-beta-manager.js'), ...parts].map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.equal(/require\(['"](\.\.?)\/telemetry['"]\)/.test(source), false);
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
    // `ms`: the time the tool took, summed (0 when the engine did not send it).
    assert.deepEqual(seen[0].tools, [{ name: 'recall', calls: 2, errors: 0, ms: 0 }]);
    assert.deepEqual(warned, []);
  });
});

test('a recordRun that throws never reaches the engine output reader', () => {
  withManager({ recordRun: () => { throw new Error('boom'); } }, (mgr, warned) => {
    assert.doesNotThrow(() => mgr._onRun(RUN));
    assert.equal(warned.length, 1);
  });
});

// Plan D4: a New-lane run names the chat its conversation was opened for, so memory's look back reads
// that chat when several are open. The name is kept in main; the engine is never sent it.
test('a conversation opened for a chat tags its runs with that chat until hang-up; Classic runs never', async () => {
  const seen = [];
  const sent = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-run-chat-'));
  try {
    const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test', recordRun: (run) => seen.push(run) });
    mgr._ensureEngine = async () => { mgr.child = mgr.child || { fake: true }; mgr.state = 'ready'; mgr.port = 1; };
    mgr._enginePayload = () => ({ mode: 'custom' });
    mgr._pushMouse = async () => {};
    mgr._request = async (method, route, body) => { sent.push({ route, body }); return { status: 200, data: { config: { agent: { on: true } } } }; };
    const res = await mgr.start({ character: { prompt: 'You are Jarvis.' }, agent: { chat: 'chat-abc-1' } });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(JSON.stringify(sent).includes('chat-abc-1'), false, 'the chat id is not sent to the engine');
    assert.equal(JSON.stringify(mgr._agentPayload({ chat: 'chat-abc-1' })).includes('chat-abc-1'), false, 'nor put in the engine\'s agent config');
    mgr._onRun(RUN);
    mgr._onRun({ ...RUN, mode: 'classic' });
    assert.equal(seen[0].chat, 'chat-abc-1');
    assert.equal('chat' in seen[1], false, 'a Classic run is not tied to the voice chat');
    await mgr.hangup();
    mgr._onRun(RUN);
    assert.equal('chat' in seen[2], false, 'after hang-up a late run names no chat');
    // A malformed id is not kept.
    await mgr.start({ character: { prompt: 'You are Jarvis.' }, agent: { chat: 'bad id/..' } });
    mgr._onRun(RUN);
    assert.equal('chat' in seen[3], false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

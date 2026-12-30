'use strict';
// Round 3 (outbound data): the memory digest sends conversation text to a cloud model with whichever
// key is saved (Gemini first), on a timer, without a question. A user whose brain is a model on
// their own PC or network (Ollama) chose to keep their conversations there: a Gemini key saved for
// speech or pictures must not carry them to the cloud behind their back.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createDirectLlm } = require('../../electron/services/memory/llm-direct');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

// Made-up key strings, built so no scanner mistakes them for real ones.
const KEYS = { gemini: () => ['g', 'key'].join('-'), openrouter: () => ['or', 'key'].join('-'), anthropic: () => ['an', 'key'].join('-') };
const dirs = [];
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

function fakeFetch() {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    return { status: 200, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) };
  };
  return { impl, calls };
}

test('a local brain: the digest makes no cloud call, whatever keys are saved', async () => {
  const net = fakeFetch();
  const llm = createDirectLlm({ keys: KEYS, fetchImpl: net.impl, localBrain: () => true });
  await assert.rejects(llm({ system: 's', user: 'what we talked about' }), (err) => err.code === 'no_key_local');
  assert.deepEqual(net.calls, []);
});

test('a brain setting that cannot be read is not a yes to the cloud', async () => {
  const net = fakeFetch();
  const llm = createDirectLlm({ keys: KEYS, fetchImpl: net.impl, localBrain: () => { throw new Error('unreadable'); } });
  await assert.rejects(llm({ system: 's', user: 'what we talked about' }), (err) => err.code === 'no_key_local');
  assert.deepEqual(net.calls, []);
});

test('a cloud brain: the digest runs as before', async () => {
  const net = fakeFetch();
  const llm = createDirectLlm({ keys: KEYS, fetchImpl: net.impl, localBrain: () => false });
  const out = await llm({ system: 's', user: 'what we talked about' });
  assert.equal(out.text, 'ok');
  assert.equal(net.calls.length, 1);
});

test('the digest service waits on that answer, it does not count it as a failed try', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../electron/services/memory/service.js'), 'utf8');
  // startsWith matching: "no_key_local" is waited out like "no_key".
  assert.match(source, /const WAIT_OUT = \[[^\]]*'no_key'/);
  assert.match(source, /const startsWithAny = \(code, list\) => code !== null && list\.some\(\(w\) => code\.startsWith\(w\)\)/);
});

test('the voice settings say when the brain is a local model', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-r3-digest-'));
  dirs.push(dir);
  const mgr = new VoiceBetaManager({ userDataDir: dir });
  mgr.saveConfig({ provider: 'ollama', ollamaUrl: 'http://127.0.0.1:11434' });
  assert.equal(mgr.brainIsLocal(), true);
  mgr.saveConfig({ provider: 'gemini' });
  assert.equal(mgr.brainIsLocal(), false);
  mgr._read = () => { throw new Error('x'); };
  assert.equal(mgr.brainIsLocal(), true);
});

test('main hands the digest the brain setting', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../electron/main.js'), 'utf8');
  const at = source.indexOf('services.memory.setLlm(createDirectLlm({');
  assert.ok(at > 0);
  assert.match(source.slice(at, at + 900), /localBrain: \(\) => services\.voiceBeta\.brainIsLocal\(\)/);
});

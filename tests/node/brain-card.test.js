'use strict';
// VoiceBetaManager.ollamaModels / saveConfig rules for the AI brain settings; the manager runs for real on a temp dir.
// Run: node --test tests/node/brain-card.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const { VoiceBetaManager, cleanOllamaUrl } = require('../../electron/services/voice-beta-manager');

const plain = (v) => JSON.parse(JSON.stringify(v));

function manager(fetchImpl) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-brain-'));
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test', fetchImpl });
  return { mgr, dir, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const CONFIG = {
  provider: 'gemini',
  availableProviders: ['anthropic', 'openrouter', 'gemini'],
  keys: { gemini: { set: true }, anthropic: { set: false }, openrouter: { set: true } },
  models: { openrouter: 'anthropic/claude-haiku-5-5', ollama: 'hunter-fast:latest' },
};

test('ollamaModels: GET {url}/api/tags, names only, deduped; bad / missing URL refused before any fetch', async () => {
  const calls = [];
  const { mgr, done } = manager(async (url, opts) => {
    calls.push({ url, method: opts.method, hasSignal: Boolean(opts.signal) });
    return { ok: true, status: 200, json: async () => ({ models: [{ name: 'hunter-fast:latest', size: 1 }, { model: 'qwen3:4b' }, { name: 'hunter-fast:latest' }, { name: 'bad name with spaces' }, { name: 'nomic-embed-text:latest' }, null] }) };
  });
  try {
    assert.deepEqual(await mgr.ollamaModels({}), { ok: false, code: 'ollama_url_missing' });
    assert.deepEqual(await mgr.ollamaModels({ url: 'http://u:p@h' }), { ok: false, code: 'ollama_bad_url' });
    assert.equal(calls.length, 0);
    assert.deepEqual(await mgr.ollamaModels({ url: 'http://192.168.10.249:11434/v1/' }), { ok: true, url: 'http://192.168.10.249:11434', models: ['hunter-fast:latest', 'qwen3:4b'] });
    assert.deepEqual(calls, [{ url: 'http://192.168.10.249:11434/api/tags', method: 'GET', hasSignal: true }]);
    // Empty url = the saved server.
    mgr.saveConfig({ ollamaUrl: 'http://saved:11434' });
    await mgr.ollamaModels({});
    assert.equal(calls[1].url, 'http://saved:11434/api/tags');
  } finally { done(); }
});

test('ollamaModels: timeout, unreachable, HTTP error and non-Ollama answers become codes, never throws', async () => {
  const cases = [
    [async (_u, { signal }) => new Promise((_r, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))), 'ollama_timeout'],
    [async () => { throw new TypeError('fetch failed'); }, 'ollama_unreachable'],
    [async () => ({ ok: false, status: 404, json: async () => ({}) }), 'ollama_http'],
    [async () => ({ ok: true, status: 200, json: async () => ({ hello: 1 }) }), 'ollama_not_ollama'],
    [async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('x'); } }), 'ollama_not_ollama'],
  ];
  for (const [impl, code] of cases) {
    const { mgr, done } = manager(impl);
    try {
      const started = Date.now();
      const result = await mgr.ollamaModels({ url: 'http://10.0.0.9:11434' });
      assert.equal(result.ok, false);
      assert.equal(result.code, code);
      if (code === 'ollama_timeout') assert.ok(Date.now() - started < 4500, 'times out near 3 s');
    } finally { done(); }
  }
});

test('saveConfig: Ollama as main brain needs an address; the main brain is dropped from the ladder', () => {
  const { mgr, done } = manager();
  try {
    assert.deepEqual(mgr.saveConfig({ provider: 'ollama' }), { ok: false, code: 'ollama_url_missing' });
    const saved = mgr.saveConfig({ mode: 'custom', provider: 'ollama', ollamaUrl: 'http://h:11434', models: { ollama: 'hunter-fast:latest' }, fallback: ['ollama', 'gemini'] });
    assert.equal(saved.ok, true);
    assert.deepEqual(saved.fallback, ['gemini']);
    // Clearing the address while Ollama is the brain is refused (the brain would have nowhere to go).
    assert.deepEqual(mgr.saveConfig({ ollamaUrl: '' }), { ok: false, code: 'ollama_url_missing' });
    assert.equal(mgr.getConfig().ollama.url, 'http://h:11434');
    // Switching to Gemini drops Gemini from the spare list.
    assert.deepEqual(mgr.saveConfig({ provider: 'gemini' }).fallback, []);
  } finally { done(); }
});

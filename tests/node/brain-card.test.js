'use strict';
// "AI brain" card (electron/preload.js) + VoiceBetaManager.ollamaModels / saveConfig rules.
// The card's pure helpers are evaluated from the marked block; the manager runs for real on a temp dir.
// Run: node --test tests/node/brain-card.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const { VoiceBetaManager, cleanOllamaUrl } = require('../../electron/services/voice-beta-manager');

const SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'preload.js'), 'utf8');
const H = (() => {
  const m = /\/\/ @brain-helpers:start[^\n]*\n([\s\S]*?)\/\/ @brain-helpers:end/.exec(SRC);
  assert.ok(m, 'brain helpers block markers missing');
  return vm.runInNewContext(`${m[1]}\nBRAIN_HELPERS;`, { URL });
})();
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

test('card cleanUrl matches the manager cleanOllamaUrl', () => {
  for (const v of ['http://192.168.10.249:11434/', 'http://host:11434/v1', '', '  https://x.lan/ollama/ ', 'http://user:pass@host', 'http://tok@host', 'ftp://host', 'host:11434', 'http://host/?a=1', 'http://host/#x', 'nonsense']) {
    assert.equal(H.cleanUrl(v), cleanOllamaUrl(v), v);
  }
});

test('main choices: available providers with a key, plus Ollama; keys never needed for Ollama', () => {
  assert.deepEqual(plain(H.mainChoices(CONFIG, '')), ['openrouter', 'gemini', 'ollama']);
  // OpenRouter without a Claude model is not a working brain.
  assert.deepEqual(plain(H.mainChoices({ ...CONFIG, models: { openrouter: 'openai/gpt-5' } }, '')), ['gemini', 'ollama']);
  // The saved brain stays listed even if its key is gone.
  assert.deepEqual(plain(H.mainChoices({ ...CONFIG, provider: 'anthropic' }, '')), ['anthropic', 'openrouter', 'gemini', 'ollama']);
  assert.deepEqual(plain(H.mainChoices({}, '')), ['ollama']);
});

test('spare choices: configured only, never the main one or one already in the ladder', () => {
  assert.deepEqual(plain(H.spareChoices(CONFIG, 'ollama', [], 'http://h:11434')), ['openrouter', 'gemini']);
  assert.deepEqual(plain(H.spareChoices(CONFIG, 'gemini', ['openrouter'], 'http://h:11434')), ['ollama']);
  assert.deepEqual(plain(H.spareChoices(CONFIG, 'gemini', [], '')), ['openrouter']);
});

test('ladder: dedupe, drop main and unknown names, at most 3; move keeps bounds', () => {
  assert.deepEqual(plain(H.cleanLadder(['gemini', 'ollama', 'gemini', 'nope', 'anthropic', 'openrouter'], 'ollama')), ['gemini', 'anthropic', 'openrouter']);
  assert.deepEqual(plain(H.cleanLadder('x', 'gemini')), []);
  assert.deepEqual(plain(H.move(['a', 'b', 'c'], 2, -1)), ['a', 'c', 'b']);
  assert.deepEqual(plain(H.move(['a', 'b'], 0, -1)), ['a', 'b']);
});

test('buildPatch: Ollama needs an address and a model; the patch uses the manager field names', () => {
  assert.match(H.buildPatch({ main: 'ollama', url: '', model: 'm', ladder: [] }).error, /address/);
  assert.match(H.buildPatch({ main: 'ollama', url: 'http://u:p@h', model: 'm', ladder: [] }).error, /plain server address/);
  assert.match(H.buildPatch({ main: 'ollama', url: 'http://h:11434', model: '', ladder: [] }).error, /model/);
  assert.deepEqual(plain(H.buildPatch({ main: 'ollama', url: 'http://192.168.10.249:11434/', model: 'hunter-fast:latest', ladder: ['gemini', 'ollama'] }).patch), {
    mode: 'custom', provider: 'ollama', fallback: ['gemini'], ollamaUrl: 'http://192.168.10.249:11434', models: { ollama: 'hunter-fast:latest' },
  });
  // No Ollama anywhere: no model needed, no models field sent.
  assert.deepEqual(plain(H.buildPatch({ main: 'gemini', url: '', model: '', ladder: ['openrouter'] }).patch), { mode: 'custom', provider: 'gemini', fallback: ['openrouter'] });
});

test('healthLine reads the brain_health summary', () => {
  assert.match(H.healthLine(null, 'ollama'), /no answers/);
  assert.equal(H.healthLine({ providers: { ollama: { state: 'closed', avg_latency_ms: 1530, calls: 3, fail: 0 } } }, 'ollama'), 'Health: OK · 1.5 s');
  assert.equal(H.healthLine({ providers: { gemini: { state: 'open', latency_ms: 820, calls: 4, fail: 2 } } }, 'gemini'), 'Health: resting after errors · 820 ms · 2 failed of 4');
  assert.equal(H.errorText({ code: 'ollama_timeout' }).startsWith('No answer within 3 seconds'), true);
  assert.equal(H.errorText({}), 'Something went wrong — try again.');
});

test('the card is wired to allowlisted channels and its anchor; no key fields', () => {
  const allowed = new Set([...SRC.matchAll(/^\s+'([a-zA-Z0-9:_-]+)',$/gm)].map((m) => m[1]));
  for (const ch of ['voice-beta:ollama-models', 'voice-beta:save-config', 'voice-beta:get-config']) assert.ok(allowed.has(ch), ch);
  const block = SRC.slice(SRC.indexOf('// ---- AI brain (roadmap W1 settings)'));
  assert.ok(block.includes("getElementById('jv-speech-card')"));
  assert.equal(/type\s*=\s*'password'|keys\s*:/.test(block.replace(/config\.keys/g, '')), false);
  const handlers = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main', 'ipc', 'voice-beta-handlers.js'), 'utf8');
  assert.match(handlers, /'voice-beta:ollama-models', withManager\(\(mgr, args\) => mgr\.ollamaModels\(args\), \{ needsAccess: true \}\)/);
});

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

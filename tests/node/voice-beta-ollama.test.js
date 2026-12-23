// Roadmap W1: Ollama brain + fallback ladder plumbing in VoiceBetaManager.
// Run: node --test tests/node/voice-beta-ollama.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { VoiceBetaManager, cleanOllamaUrl, cleanFallback } = require('../../electron/services/voice-beta-manager');

function manager() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-w1-'));
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test' });
  return { mgr, dir };
}

test('cleanOllamaUrl keeps plain server addresses and refuses the rest', () => {
  assert.equal(cleanOllamaUrl('http://192.168.10.249:11434/'), 'http://192.168.10.249:11434');
  assert.equal(cleanOllamaUrl('http://host:11434/v1'), 'http://host:11434');
  assert.equal(cleanOllamaUrl(''), '');
  for (const bad of ['http://user:pass@host', 'http://tok@host', 'ftp://host', 'host:11434', 'http://host/?a=1', 'http://host/#x']) {
    assert.equal(cleanOllamaUrl(bad), null, bad);
  }
});

test('cleanFallback dedupes, caps and refuses unknown providers', () => {
  assert.deepEqual(cleanFallback(['Ollama', 'gemini', 'ollama']), ['ollama', 'gemini']);
  assert.equal(cleanFallback(['nope']), null);
  assert.equal(cleanFallback('ollama'), null);
  assert.equal(cleanFallback(['anthropic', 'gemini', 'ollama', 'openrouter']).length, 3);
});

test('save-config selects Ollama with a URL and model; get-config reports it', () => {
  const { mgr, dir } = manager();
  try {
    assert.deepEqual(mgr.saveConfig({ ollamaUrl: 'http://a:b@host' }), { ok: false, code: 'bad_ollama_url' });
    assert.deepEqual(mgr.saveConfig({ fallback: ['bogus'] }), { ok: false, code: 'bad_fallback' });
    const saved = mgr.saveConfig({
      mode: 'custom',
      provider: 'ollama',
      ollamaUrl: 'http://192.168.10.249:11434/',
      models: { ollama: 'hunter-fast:latest' },
      fallback: ['gemini'],
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.provider, 'ollama');
    assert.deepEqual(saved.ollama, { url: 'http://192.168.10.249:11434', set: true });
    assert.equal(saved.models.ollama, 'hunter-fast:latest');
    assert.deepEqual(saved.fallback, ['gemini']);
    assert.deepEqual(saved.missing, []);
    assert.equal(saved.ready, true);
    // The prebuilt Settings screen's list is unchanged.
    assert.equal(saved.availableProviders.includes('ollama'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('engine payload carries the Ollama URL, no screen hands, and the fallback ladder with only needed keys', () => {
  const { mgr, dir } = manager();
  try {
    mgr.saveConfig({
      mode: 'custom',
      provider: 'ollama',
      ollamaUrl: 'http://192.168.10.249:11434',
      models: { ollama: 'hunter-fast:latest' },
      keys: { anthropic: 'sk-ant-test', groq: 'gsk-test' },
      fallback: ['anthropic', 'gemini', 'openrouter'],
    });
    // Groq cannot drive the agent, so it cannot be a rung.
    assert.deepEqual(mgr.saveConfig({ fallback: ['groq'] }), { ok: false, code: 'bad_fallback' });
    const payload = mgr._enginePayload(mgr._read(), { id: 'jarvis', name: 'Jarvis', gender: 'male', prompt: 'You are Jarvis.' });
    assert.deepEqual(payload.brain, { provider: 'ollama', model: 'hunter-fast:latest', thinking: 'low', url: 'http://192.168.10.249:11434' });
    assert.equal(payload.screen.aim, 'off');
    // OpenRouter has no key: dropped from the ladder. Groq's saved key is not sent (no rung uses it).
    assert.deepEqual(payload.fallback, [
      { provider: 'anthropic', model: 'claude-haiku-5-5' },
      { provider: 'gemini', model: 'gemini-3.5-flash-lite' },
    ]);
    assert.equal(payload.keys.anthropic, 'sk-ant-test');
    assert.equal(payload.keys.groq, '');
    assert.equal(payload.keys.gemini, 'g-test');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('no fallback saved = payload exactly as before (no fallback field, only the brain key)', () => {
  const { mgr, dir } = manager();
  try {
    mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk-ant-test', groq: 'gsk-test' } });
    const payload = mgr._enginePayload(mgr._read(), { id: 'jarvis', prompt: 'x' });
    assert.equal('fallback' in payload, false);
    assert.equal('url' in payload.brain, false);
    assert.equal(payload.keys.groq, '');
    assert.equal(payload.screen.aim, 'off', 'screen control is off until the user turns it on (QA-INV-06)');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('check-provider for Ollama asks the engine with the URL, never needs a key', async () => {
  const { mgr, dir } = manager();
  try {
    const calls = [];
    mgr._ensureEngine = async () => {};
    mgr._request = async (method, route, body) => { calls.push({ method, route, body }); return { data: { ok: true, models: [] } }; };
    assert.deepEqual(await mgr.checkProvider({ provider: 'ollama' }), { ok: false, code: 'ollama_url_missing' });
    assert.deepEqual(await mgr.checkProvider({ provider: 'ollama', url: 'http://u:p@h' }), { ok: false, code: 'ollama_bad_url' });
    assert.deepEqual(await mgr.checkProvider({ provider: 'ollama', url: 'http://192.168.10.249:11434/' }), { ok: true, models: [] });
    assert.deepEqual(calls, [{ method: 'POST', route: '/beta/models', body: { provider: 'ollama', url: 'http://192.168.10.249:11434' } }]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

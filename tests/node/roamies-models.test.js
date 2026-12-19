// Roamies ideas plan R9 / R10 / R11 / R16 in the main process: the model settings (voice-beta/config.js),
// the engine payload, a retired model, model sizes from Ollama, and token use from the usage log.
// Fakes only: temp folders, no engine, no network.
// Run: node --test tests/node/roamies-models.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
const { modelExtras, modelKind } = require('../../electron/services/voice-beta/config');
const { parameterBillions } = require('../../electron/services/voice-beta/providers');
const { tokenTotals, monthFile } = require('../../electron/services/usage-log');
const localOnly = require('../../electron/services/local-only');

const CHARACTER = { id: 'jarvis', name: 'Jarvis', gender: 'male', prompt: 'You are Jarvis.' };

function manager() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-rmx-'));
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test' });
  const sent = [];
  mgr._sendToWindow = (channel, payload) => sent.push({ channel, payload });
  return { mgr, dir, sent, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function withLocalOnly(on, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-rmx-lo-'));
  try {
    localOnly.load(dir);
    localOnly.set(on);
    return fn();
  } finally {
    localOnly.set(false);
    localOnly.load('');
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ── settings ─────────────────────────────────────────────────────────────────

test('all four are off / not set by default, and a broken stored value is the default', () => {
  assert.deepEqual(modelExtras({}), { lite: false, liteSuggestB: 8, localVision: { ollama: 'unset' }, replaceRetired: false, tokensOnHome: false });
  assert.deepEqual(modelExtras({ lite: 'yes', liteSuggestB: 9000, localVision: { ollama: 'maybe' }, replaceRetired: 1, tokensOnHome: 'true' }),
    { lite: false, liteSuggestB: 8, localVision: { ollama: 'unset' }, replaceRetired: false, tokensOnHome: false });
  const { mgr, done } = manager();
  try {
    const config = mgr.getConfig();
    assert.equal(config.lite, false);
    assert.equal(config.liteSuggestB, 8);
    assert.deepEqual(config.localVision, { ollama: 'unset' });
    assert.equal(config.replaceRetired, false);
    assert.equal(config.tokensOnHome, false);
  } finally { done(); }
});

test('save-config keeps the new settings and refuses bad values', () => {
  const { mgr, done } = manager();
  try {
    assert.deepEqual(mgr.saveConfig({ lite: 'on' }), { ok: false, code: 'bad_lite' });
    assert.deepEqual(mgr.saveConfig({ liteSuggestB: 0 }), { ok: false, code: 'bad_lite_suggest' });
    assert.deepEqual(mgr.saveConfig({ liteSuggestB: '8' }), { ok: false, code: 'bad_lite_suggest' });
    assert.deepEqual(mgr.saveConfig({ localVision: { ollama: 'maybe' } }), { ok: false, code: 'bad_local_vision' });
    assert.deepEqual(mgr.saveConfig({ localVision: { lmstudio: 'yes' } }), { ok: false, code: 'bad_local_vision' });
    const saved = mgr.saveConfig({ lite: true, liteSuggestB: 12.5, localVision: { ollama: 'no' }, replaceRetired: true, tokensOnHome: true });
    assert.equal(saved.ok, true);
    assert.equal(saved.lite, true);
    assert.equal(saved.liteSuggestB, 12.5);
    assert.deepEqual(saved.localVision, { ollama: 'no' });
    // Another save leaves them as they were (they live in the same settings file).
    const again = mgr.saveConfig({ thinking: 'medium' });
    assert.equal(again.lite, true);
    assert.equal(again.replaceRetired, true);
    assert.equal(again.tokensOnHome, true);
    assert.deepEqual(again.localVision, { ollama: 'no' });
  } finally { done(); }
});

test('a model ID the server did not list can be saved for Ollama', () => {
  const { mgr, done } = manager();
  try {
    const saved = mgr.saveConfig({ mode: 'custom', provider: 'ollama', ollamaUrl: 'http://127.0.0.1:11434', models: { ollama: 'my-own/model:7b-q4' } });
    assert.equal(saved.ok, true);
    assert.equal(saved.models.ollama, 'my-own/model:7b-q4');
    assert.deepEqual(mgr.saveConfig({ models: { ollama: 'has spaces' } }), { ok: false, code: 'bad_model' });
  } finally { done(); }
});

// ── engine payload (R9, R10) ─────────────────────────────────────────────────

test('the engine payload is unchanged while Lite mode is off and vision is not set', () => {
  const { mgr, done } = manager();
  try {
    mgr.saveConfig({ mode: 'custom', provider: 'ollama', ollamaUrl: 'http://127.0.0.1:11434', models: { ollama: 'qwen3:4b' } });
    const payload = mgr._enginePayload(mgr._read(), CHARACTER);
    assert.deepEqual(payload.brain, { provider: 'ollama', model: 'qwen3:4b', thinking: 'low', url: 'http://127.0.0.1:11434' });
  } finally { done(); }
});

test('Lite mode and a text-only server reach the engine; screen hands go off in Lite mode', () => {
  const { mgr, done } = manager();
  try {
    mgr.saveConfig({ mode: 'custom', provider: 'ollama', ollamaUrl: 'http://127.0.0.1:11434', models: { ollama: 'qwen3:4b' }, lite: true, localVision: { ollama: 'no' } });
    const payload = mgr._enginePayload(mgr._read(), CHARACTER);
    assert.equal(payload.brain.lite, true);
    assert.equal(payload.brain.sees_images, false);
    assert.deepEqual(payload.screen, { aim: 'off' });
    mgr.saveConfig({ localVision: { ollama: 'yes' }, lite: false });
    const seeing = mgr._enginePayload(mgr._read(), CHARACTER);
    assert.equal(seeing.brain.sees_images, true);
    assert.equal('lite' in seeing.brain, false);
  } finally { done(); }
});

test('a text-only Ollama spare on the fallback ladder is marked for the engine too', () => {
  const { mgr, done } = manager();
  try {
    mgr.saveConfig({
      mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk-ant-test' }, ollamaUrl: 'http://127.0.0.1:11434',
      models: { ollama: 'qwen3:4b' }, fallback: ['ollama'], localVision: { ollama: 'no' },
    });
    const payload = mgr._enginePayload(mgr._read(), CHARACTER);
    assert.equal(payload.brain.provider, 'anthropic');
    assert.equal('sees_images' in payload.brain, false);
    assert.equal(payload.fallback.length, 1);
    assert.equal(payload.fallback[0].provider, 'ollama');
    assert.equal(payload.fallback[0].sees_images, false);
    mgr.saveConfig({ localVision: { ollama: 'unset' } });
    const unset = mgr._enginePayload(mgr._read(), CHARACTER);
    assert.equal('sees_images' in unset.fallback[0], false);
  } finally { done(); }
});

test('the vision tick never reaches a cloud brain', () => {
  const { mgr, done } = manager();
  try {
    mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk-ant-test' }, localVision: { ollama: 'no' } });
    const payload = mgr._enginePayload(mgr._read(), CHARACTER);
    assert.equal(payload.brain.provider, 'anthropic');
    assert.equal('sees_images' in payload.brain, false);
  } finally { done(); }
});

// ── a retired model (R11) ────────────────────────────────────────────────────

test('modelKind reads Claude tiers and Gemini lines only', () => {
  assert.equal(modelKind('anthropic', 'claude-haiku-4-5'), 'haiku');
  assert.equal(modelKind('openrouter', 'anthropic/claude-sonnet-5.5'), 'sonnet');
  assert.equal(modelKind('gemini', 'gemini-3.5-flash-lite'), 'flash-lite');
  assert.equal(modelKind('gemini', 'gemini-3.8-flash'), 'flash');
  assert.equal(modelKind('anthropic', 'claude-instant'), '');
  assert.equal(modelKind('ollama', 'qwen3:4b'), '');
});

test('a retired model is not replaced while the switch is off', () => {
  const { mgr, sent, done } = manager();
  try {
    mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk' }, models: { anthropic: 'claude-haiku-4-5' } });
    const result = mgr._onModelMissing({ provider: 'anthropic', model: 'claude-haiku-4-5', using: 'claude-haiku-5-5' });
    assert.deepEqual(result, { ok: false, code: 'replace_off' });
    assert.equal(mgr._read().models.anthropic, 'claude-haiku-4-5');
    assert.equal(sent.length, 0);
  } finally { done(); }
});

test('with the switch on, the nearest model of the same kind is saved and the user is told once', () => {
  const { mgr, sent, done } = manager();
  const told = [];
  mgr.onModelReplaced = (notice) => told.push(notice);
  try {
    mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk' }, models: { anthropic: 'claude-haiku-4-5' }, replaceRetired: true });
    const result = mgr._onModelMissing({ provider: 'anthropic', model: 'claude-haiku-4-5', using: 'claude-haiku-5-5' });
    assert.deepEqual(result, { ok: true, provider: 'anthropic', from: 'claude-haiku-4-5', to: 'claude-haiku-5-5' });
    assert.equal(mgr._read().models.anthropic, 'claude-haiku-5-5');
    assert.deepEqual(told, [{ provider: 'anthropic', from: 'claude-haiku-4-5', to: 'claude-haiku-5-5' }]);
    assert.deepEqual(sent.filter((s) => s.channel === 'voice-beta:model-replaced').map((s) => s.payload), told);
    // The same event again: the saved model is no longer the retired one, nothing more is told.
    assert.equal(mgr._onModelMissing({ provider: 'anthropic', model: 'claude-haiku-4-5', using: 'claude-haiku-5-5' }).ok, false);
    assert.equal(told.length, 1);
  } finally { done(); }
});

test('never another kind, never a local brain, never a model that is not the saved one', () => {
  const { mgr, done } = manager();
  try {
    mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk' }, models: { anthropic: 'claude-haiku-4-5', gemini: 'gemini-2.0-flash' }, replaceRetired: true });
    assert.equal(mgr._onModelMissing({ provider: 'anthropic', model: 'claude-haiku-4-5', using: 'claude-opus-5-5' }).code, 'other_kind');
    assert.equal(mgr._onModelMissing({ provider: 'gemini', model: 'gemini-2.0-flash', using: 'claude-haiku-5-5' }).code, 'bad_model');
    assert.equal(mgr._onModelMissing({ provider: 'ollama', model: 'qwen3:4b', using: 'qwen3:8b' }).code, 'bad_provider');
    assert.equal(mgr._onModelMissing({ provider: 'anthropic', model: 'claude-sonnet-4-5', using: 'claude-sonnet-5-5' }).code, 'not_the_saved_model');
    assert.equal(mgr._read().models.anthropic, 'claude-haiku-4-5');
  } finally { done(); }
});

test('never in local-only mode', () => {
  const { mgr, done } = manager();
  try {
    mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk' }, models: { anthropic: 'claude-haiku-4-5' }, replaceRetired: true });
    const result = withLocalOnly(true, () => mgr._onModelMissing({ provider: 'anthropic', model: 'claude-haiku-4-5', using: 'claude-haiku-5-5' }));
    assert.deepEqual(result, { ok: false, code: 'local_only' });
    assert.equal(mgr._read().models.anthropic, 'claude-haiku-4-5');
  } finally { done(); }
});

// ── model sizes (R9 suggestion) ──────────────────────────────────────────────

test('parameterBillions reads what Ollama reports', () => {
  assert.equal(parameterBillions('4.0B'), 4);
  assert.equal(parameterBillions('671M'), 0.671);
  assert.equal(parameterBillions('8x7B'), 56);
  assert.equal(parameterBillions(''), null);
  assert.equal(parameterBillions('big'), null);
  assert.equal(parameterBillions(undefined), null);
});

test('the Ollama model list carries each model size where the server gave one', async () => {
  const { mgr, done } = manager();
  mgr._fetch = async () => ({
    ok: true,
    json: async () => ({ models: [
      { name: 'qwen3:4b', details: { parameter_size: '4.0B' } },
      { name: 'mystery:latest', details: {} },
      { name: 'nomic-embed-text:latest', details: { parameter_size: '137M' } },
    ] }),
  });
  try {
    const result = await mgr.ollamaModels({ url: 'http://127.0.0.1:11434' });
    assert.equal(result.ok, true);
    assert.deepEqual(result.models, ['qwen3:4b', 'mystery:latest']);
    assert.deepEqual(result.sizes, { 'qwen3:4b': 4 });
  } finally { done(); }
});

// ── token use (R16) ──────────────────────────────────────────────────────────

function usageFolder(lines, at) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-rmx-usage-'));
  fs.writeFileSync(path.join(dir, monthFile(new Date(at))), lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
  return dir;
}

test('tokenTotals sums today and this month for one provider, skipping torn lines', () => {
  const now = new Date(2026, 11, 19, 15, 0, 0).getTime();
  const sec = (d) => d.getTime() / 1000;
  const dir = usageFolder([
    { ts: sec(new Date(2026, 11, 19, 9)), provider: 'anthropic', input_tokens: 1000, output_tokens: 200, cost_usd: 0.01 },
    { ts: sec(new Date(2026, 11, 19, 10)), provider: 'anthropic', input_tokens: 500, output_tokens: null, cost_usd: 0.005 },
    { ts: sec(new Date(2026, 11, 3, 10)), provider: 'anthropic', input_tokens: 4000, output_tokens: 300, cost_usd: 0.02 },
    { ts: sec(new Date(2026, 11, 19, 11)), provider: 'gemini', input_tokens: 9999, output_tokens: 1, cost_usd: null },
    '{"ts": 1, "provider": "anth',
    'not json',
  ], now);
  try {
    const result = tokenTotals({ dir, provider: 'anthropic', now });
    assert.equal(result.ok, true);
    assert.equal(result.today.calls, 2);
    assert.equal(result.today.tokens, 1700);
    assert.equal(result.today.costUsd, 0.015);
    assert.equal(result.today.costKnownCalls, 2);
    assert.equal(result.month.calls, 3);
    assert.equal(result.month.tokens, 6000);
    assert.equal(result.month.costUsd, 0.035);
    const gemini = tokenTotals({ dir, provider: 'gemini', now });
    assert.equal(gemini.today.tokens, 10000);
    assert.equal(gemini.today.costUsd, null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('tokenTotals with no log yet is zero, not an error', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-rmx-usage-'));
  try {
    const result = tokenTotals({ dir, provider: 'anthropic' });
    assert.equal(result.ok, true);
    assert.equal(result.month.calls, 0);
    assert.equal(result.month.costUsd, null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('token use is hidden while the setting is off, for a local brain and in local-only mode', () => {
  const { mgr, done } = manager();
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-rmx-docs-'));
  mgr.documentsDir = data;
  try {
    mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk' } });
    assert.deepEqual(mgr.tokenUse(), { ok: true, show: false, reason: 'off' });
    mgr.saveConfig({ tokensOnHome: true });
    const shown = mgr.tokenUse();
    assert.equal(shown.ok, true);
    assert.equal(shown.show, true);
    assert.equal(shown.provider, 'anthropic');
    assert.equal(shown.today.calls, 0);
    assert.deepEqual(withLocalOnly(true, () => mgr.tokenUse()), { ok: true, show: false, reason: 'local' });
    mgr.saveConfig({ provider: 'ollama', ollamaUrl: 'http://127.0.0.1:11434', models: { ollama: 'qwen3:4b' } });
    assert.deepEqual(mgr.tokenUse(), { ok: true, show: false, reason: 'local' });
  } finally {
    done();
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test('token use reads the engine usage folder under the documents folder', () => {
  const { mgr, done } = manager();
  const docs = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-rmx-docs-'));
  const usage = path.join(docs, 'Jarvis Data', 'usage');
  fs.mkdirSync(usage, { recursive: true });
  fs.writeFileSync(path.join(usage, monthFile(new Date())), `${JSON.stringify({ ts: Date.now() / 1000 - 5, provider: 'anthropic', input_tokens: 10, output_tokens: 5, cost_usd: 0.001 })}\n`);
  mgr.documentsDir = docs;
  const saved = process.env.JARVIS_DATA_DIR;
  delete process.env.JARVIS_DATA_DIR;
  try {
    mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk' }, tokensOnHome: true });
    const shown = mgr.tokenUse();
    assert.equal(shown.today.tokens, 15);
    assert.equal(shown.month.costUsd, 0.001);
  } finally {
    if (saved !== undefined) process.env.JARVIS_DATA_DIR = saved;
    done();
    fs.rmSync(docs, { recursive: true, force: true });
  }
});

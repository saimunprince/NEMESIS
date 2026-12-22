'use strict';
// Plan I4 and I10 (docs/INTELLIGENCE_UPGRADE_PLAN.md), the app side.
// I4: the memory digest's own model calls reach the usage log (numbers only), in the engine's line shape.
// I10: the "strong brain" and "meeting summaries on the local brain" settings, both off by default.
// Run: node --test tests/node/usage-routing.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const usageLog = require('../../electron/services/usage-log');
const { createDirectLlm } = require('../../electron/services/memory/llm-direct');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `jarvis-${name}-`));
const reply = (status, data) => async () => ({ status, text: async () => JSON.stringify(data) });
const NOW = new Date(2026, 11, 20, 12, 0, 0).getTime();

function lines(dir) {
  return fs.readdirSync(dir).filter((file) => file.endsWith('.jsonl')).sort()
    .flatMap((file) => fs.readFileSync(path.join(dir, file), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)));
}

// ── I4: the writer ───────────────────────────────────────────────────────────

test('record appends one line with exactly the engine\'s fields', () => {
  const dir = tmp('usage');
  try {
    const entry = usageLog.record({
      dir, provider: 'Gemini', model: 'gemini-3.5-flash-lite', inputTokens: 1200, outputTokens: 85, durationMs: 640, now: NOW,
    });
    assert.deepEqual(Object.keys(entry).sort(), [
      'cache_read_tokens', 'cost_usd', 'duration_ms', 'input_tokens', 'kind', 'model', 'ok', 'output_tokens', 'provider', 'rung', 'ts',
    ]);
    assert.deepEqual(lines(dir), [entry]);
    assert.equal(fs.existsSync(path.join(dir, 'usage-2026-12.jsonl')), true);
    assert.equal(entry.provider, 'gemini');
    assert.equal(entry.kind, 'memory_digest');
    assert.equal(entry.ts, NOW / 1000);
    // No price was reported: null, never 0.
    assert.equal(entry.cost_usd, null);
    assert.equal(entry.cache_read_tokens, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('record never stores free text, and unknown numbers are null', () => {
  const dir = tmp('usage');
  try {
    const secret = 'my prompt says hello world';
    const entry = usageLog.record({ dir, provider: secret, model: secret, kind: secret, inputTokens: 'lots', outputTokens: -4, costUsd: '?', now: NOW });
    const raw = fs.readFileSync(path.join(dir, 'usage-2026-12.jsonl'), 'utf8');
    assert.equal(raw.includes('hello world'), false);
    assert.equal(entry.kind, 'other');
    assert.equal(/\s/.test(entry.model), false);
    assert.deepEqual([entry.input_tokens, entry.output_tokens, entry.cost_usd], [null, null, null]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('record never throws and writes nothing without a place or a provider', () => {
  const saved = process.env.JARVIS_DATA_DIR;
  delete process.env.JARVIS_DATA_DIR;
  try {
    assert.equal(usageLog.record({ provider: 'gemini', model: 'm' }), null);
    assert.equal(usageLog.record({ dir: 'x', provider: '', model: 'm' }), null);
    assert.equal(usageLog.record({ dir: 'x', provider: 'gemini', model: 'm', mkdir: () => { throw new Error('disk'); } }), null);
    assert.equal(usageLog.record(), null);
  } finally {
    if (saved !== undefined) process.env.JARVIS_DATA_DIR = saved;
  }
});

test('the reader counts a line the writer wrote', () => {
  const dir = tmp('usage');
  try {
    usageLog.record({ dir, provider: 'openrouter', model: 'anthropic/claude-haiku-5.5', inputTokens: 10, outputTokens: 5, costUsd: 0.0042, now: NOW });
    const totals = usageLog.tokenTotals({ dir, provider: 'openrouter', now: NOW + 1000 });
    assert.equal(totals.ok, true);
    assert.deepEqual([totals.month.calls, totals.month.tokens, totals.month.costUsd], [1, 15, 0.0042]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── I4: the digest tells the log ─────────────────────────────────────────────

test('a Gemini digest call reports its model and tokens, and no cost of its own', async () => {
  const seen = [];
  const llm = createDirectLlm({
    keys: { gemini: () => 'k' },
    onUsage: (use) => seen.push(use),
    fetchImpl: reply(200, {
      candidates: [{ content: { parts: [{ text: 'ok' }] } }],
      usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 200, thoughtsTokenCount: 100 },
    }),
  });
  const out = await llm({ system: 'SYSTEM TEXT', user: 'USER TEXT' });
  assert.equal(out.text, 'ok');
  assert.equal(seen.length, 1);
  const { durationMs, ...rest } = seen[0];
  assert.deepEqual(rest, { provider: 'gemini', model: 'gemini-3.5-flash-lite', inputTokens: 1000, outputTokens: 300 });
  assert.equal(Number.isFinite(durationMs) && durationMs >= 0, true);
  // The digest's own figure (from its price table) is an estimate: it is not passed on as a cost.
  assert.equal('costUsd' in seen[0], false);
  assert.equal(JSON.stringify(seen).includes('TEXT'), false);
});

test("OpenRouter's reported cost is passed on; Claude's cached tokens are counted apart", async () => {
  const seen = [];
  const router = createDirectLlm({
    keys: { openrouter: () => 'k' },
    onUsage: (use) => seen.push(use),
    fetchImpl: reply(200, { choices: [{ message: { content: 'x' } }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.0042 } }),
  });
  await router({ system: 's', user: 'u' });
  assert.deepEqual([seen[0].provider, seen[0].model, seen[0].costUsd], ['openrouter', 'anthropic/claude-haiku-5.5', 0.0042]);

  const claude = createDirectLlm({
    keys: { anthropic: () => 'k' },
    onUsage: (use) => seen.push(use),
    fetchImpl: reply(200, { content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: 100, cache_read_input_tokens: 900, output_tokens: 50 } }),
  });
  const out = await claude({ system: 's', user: 'u' });
  assert.equal(out.usage.input, 1000); // what the digest's own cap counts is unchanged
  assert.deepEqual([seen[1].provider, seen[1].model, seen[1].inputTokens, seen[1].cacheReadTokens, seen[1].outputTokens],
    ['anthropic', 'claude-haiku-5-5', 100, 900, 50]);
  assert.equal('costUsd' in seen[1], false);
});

test('a failed call reports nothing, and a throwing listener never breaks the digest', async () => {
  const seen = [];
  const failing = createDirectLlm({ keys: { gemini: () => 'k' }, onUsage: (use) => seen.push(use), fetchImpl: reply(401, { error: { message: 'API key not valid' } }) });
  await assert.rejects(() => failing({ system: 's', user: 'u' }), (err) => err.code === 'auth');
  assert.deepEqual(seen, []);
  const noisy = createDirectLlm({
    keys: { gemini: () => 'k' },
    onUsage: () => { throw new Error('log is broken'); },
    fetchImpl: reply(200, { candidates: [{ content: { parts: [{ text: 'ok' }] } }] }),
  });
  assert.equal((await noisy({ system: 's', user: 'u' })).text, 'ok');
});

test('the digest call lands in the usage log through the writer', async () => {
  const dir = tmp('usage');
  try {
    const llm = createDirectLlm({
      keys: { gemini: () => 'k' },
      onUsage: (use) => usageLog.record({ dir, kind: 'memory_digest', ...use, now: NOW }),
      fetchImpl: reply(200, { candidates: [{ content: { parts: [{ text: 'ok' }] } }], usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 8 } }),
    });
    await llm({ system: 's', user: 'u' });
    const [line] = lines(dir);
    assert.deepEqual([line.provider, line.model, line.kind, line.ok, line.input_tokens, line.output_tokens, line.cost_usd],
      ['gemini', 'gemini-3.5-flash-lite', 'memory_digest', true, 40, 8, null]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── I10: the settings ────────────────────────────────────────────────────────

const CHARACTER = { id: 'jarvis', name: 'Jarvis', gender: 'male', prompt: 'You are Jarvis.' };

function manager() {
  const dir = tmp('i10');
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test' });
  mgr.saveConfig({
    mode: 'custom', provider: 'gemini', keys: { anthropic: 'sk-ant-test' },
    ollamaUrl: 'http://192.168.10.249:11434', models: { ollama: 'qwen3:8b' }, fallback: ['anthropic', 'ollama'],
  });
  return { mgr, dir };
}

test('both routing settings are off by default and add nothing to the engine payload', () => {
  const { mgr, dir } = manager();
  try {
    const config = mgr.getConfig();
    assert.deepEqual([config.strongBrain, config.summaryLocal], ['', false]);
    const payload = mgr._enginePayload(mgr._read(), CHARACTER);
    assert.equal('strong_brain' in payload, false);
    assert.equal('summary_local' in payload, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a spare brain can be marked strong; anything else is refused', () => {
  const { mgr, dir } = manager();
  try {
    for (const bad of ['gemini', 'openrouter', 'bogus', 5, null, ['anthropic']]) {
      assert.deepEqual(mgr.saveConfig({ strongBrain: bad }), { ok: false, code: 'bad_strong_brain' }, String(bad));
    }
    const saved = mgr.saveConfig({ strongBrain: 'Anthropic' });
    assert.equal(saved.strongBrain, 'anthropic');
    assert.equal(mgr._enginePayload(mgr._read(), CHARACTER).strong_brain, 'anthropic');
    assert.equal(mgr.saveConfig({ strongBrain: '' }).strongBrain, '');
    assert.equal('strong_brain' in mgr._enginePayload(mgr._read(), CHARACTER), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a strong brain that leaves the ladder is no longer strong', () => {
  const { mgr, dir } = manager();
  try {
    mgr.saveConfig({ strongBrain: 'anthropic' });
    assert.equal(mgr.saveConfig({ fallback: ['ollama'] }).strongBrain, '');
    mgr.saveConfig({ fallback: ['anthropic', 'ollama'], strongBrain: 'anthropic' });
    // Made the main brain: it is not a spare any more.
    assert.equal(mgr.saveConfig({ provider: 'anthropic' }).strongBrain, '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a strong brain that cannot run now is not sent to the engine', () => {
  const { mgr, dir } = manager();
  try {
    mgr.saveConfig({ strongBrain: 'anthropic' });
    mgr.saveConfig({ keys: { anthropic: '' } }); // its key is gone: it drops off the payload's ladder
    const payload = mgr._enginePayload(mgr._read(), CHARACTER);
    assert.equal((payload.fallback || []).some((rung) => rung.provider === 'anthropic'), false);
    assert.equal('strong_brain' in payload, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('summaryLocal takes only a boolean and reaches the engine as summary_local', () => {
  const { mgr, dir } = manager();
  try {
    assert.deepEqual(mgr.saveConfig({ summaryLocal: 'yes' }), { ok: false, code: 'bad_summaryLocal' });
    assert.equal(mgr.saveConfig({ summaryLocal: true }).summaryLocal, true);
    assert.equal(mgr._enginePayload(mgr._read(), CHARACTER).summary_local, true);
    // The same payload is what the meeting summary's request carries (voice-beta/visual.js).
    assert.equal(mgr._enginePayload(mgr._read(), null, null, null).summary_local, true);
    assert.equal(mgr.saveConfig({ summaryLocal: false }).summaryLocal, false);
    assert.equal('summary_local' in mgr._enginePayload(mgr._read(), CHARACTER), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

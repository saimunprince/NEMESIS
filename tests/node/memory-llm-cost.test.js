'use strict';
// Plan R6: the digest's model call reports real token use, turned into money.
const test = require('node:test');
const assert = require('node:assert');
const { createDirectLlm, costOf } = require('../../electron/services/memory/llm-direct');
const { DIGEST } = require('../../electron/services/memory/config');

const reply = (status, data) => async () => ({ status, text: async () => JSON.stringify(data) });

test('Gemini usage becomes a cost from the price table, thinking tokens counted as output', async () => {
  const llm = createDirectLlm({
    keys: { gemini: () => 'k' },
    fetchImpl: reply(200, {
      candidates: [{ content: { parts: [{ text: 'ok' }] } }],
      usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 200, thoughtsTokenCount: 100 },
    }),
  });
  const out = await llm({ system: 's', user: 'u' });
  assert.strictEqual(out.text, 'ok');
  assert.deepStrictEqual(out.usage, { provider: 'gemini', input: 1000, output: 300 });
  const p = DIGEST.pricesPerMTok.default;
  assert.ok(Math.abs(out.costUsd - (1000 * p.input + 300 * p.output) / 1e6) < 1e-12);
});

test('Claude usage counts cached input too', async () => {
  const llm = createDirectLlm({
    keys: { anthropic: () => 'k' },
    fetchImpl: reply(200, {
      content: [{ type: 'text', text: 'hi' }],
      usage: { input_tokens: 100, cache_read_input_tokens: 900, output_tokens: 50 },
    }),
  });
  const out = await llm({ system: 's', user: 'u' });
  const p = DIGEST.pricesPerMTok.anthropic;
  assert.strictEqual(out.usage.input, 1000);
  assert.ok(Math.abs(out.costUsd - (1000 * p.input + 50 * p.output) / 1e6) < 1e-12);
});

test("OpenRouter's own cost wins", async () => {
  let body;
  const llm = createDirectLlm({
    keys: { openrouter: () => 'k' },
    fetchImpl: async (_url, init) => {
      body = JSON.parse(init.body);
      return { status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: "x" } }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.0042 } }) };
    },
  });
  const out = await llm({ system: 's', user: 'u' });
  assert.deepStrictEqual(body.usage, { include: true });
  assert.strictEqual(out.costUsd, 0.0042);
});

test('no usage in the reply: no cost, so the digest falls back to its flat guess', async () => {
  const llm = createDirectLlm({
    keys: { gemini: () => 'k' },
    fetchImpl: reply(200, { candidates: [{ content: { parts: [{ text: 'ok' }] } }] }),
  });
  const out = await llm({ system: 's', user: 'u' });
  assert.strictEqual(out.costUsd, undefined);
  assert.strictEqual(costOf('gemini', null), undefined);
});

'use strict';
// Clean-room black-box tests for electron/services/memory/llm-direct.js (docs/cleanroom/extras.md, section 6).
// A fake fetch stands in for the network; no request leaves the machine.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createDirectLlm, classify, costOf } = require('../../electron/services/memory/llm-direct');
const { GEMINI_SEARCH_MODELS, OPENROUTER_SEARCH_MODEL, ANTHROPIC_SEARCH_MODEL } = require('../../electron/services/web-search');
const { DIGEST } = require('../../electron/services/memory/config');

// Made-up key strings, built so no scanner mistakes them for real ones.
const KEY_G = ['g', 'key', 'one'].join('-');
const KEY_G2 = ['g', 'key', 'two'].join('-');
const KEY_OR = ['or', 'key'].join('-');
const KEY_AN = ['an', 'key'].join('-');

function fakeFetch(handler) {
  const calls = [];
  const impl = async (url, init) => {
    const call = { url, init, body: JSON.parse(init.body), headers: init.headers };
    calls.push(call);
    const out = await handler(call, calls.length);
    if (out instanceof Error) throw out;
    return { status: out.status, text: async () => (typeof out.body === 'string' ? out.body : JSON.stringify(out.body)) };
  };
  return { impl, calls };
}
const geminiOk = (text, usage) => ({ status: 200, body: { candidates: [{ content: { parts: [{ text: 'hidden', thought: true }, { text }] } }], ...(usage ? { usageMetadata: usage } : {}) } });
const keys = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, () => v]));

test('classify: status and error text to the codes the digest service acts on', () => {
  assert.equal(classify(-2, null), 'aborted');
  assert.equal(classify(-1, null), 'timeout');
  assert.equal(classify(0, null), 'network');
  assert.equal(classify(429, null), 'blocked');
  assert.equal(classify(402, null), 'blocked');
  assert.equal(classify(500, { error: { status: 'RESOURCE_EXHAUSTED' } }), 'blocked');
  assert.equal(classify(500, { error: { message: 'Quota exceeded' } }), 'blocked');
  assert.equal(classify(401, null), 'auth');
  assert.equal(classify(403, null), 'auth');
  assert.equal(classify(400, { error: { message: 'API key not valid. Please pass a valid API key.' } }), 'auth');
  assert.equal(classify(400, { error: { reason: 'API_KEY_INVALID' } }), 'auth');
  assert.equal(classify(404, null), 'model');
  assert.equal(classify(500, null), 'error');
});

test('costOf: provider figure wins, else the price table per million tokens', () => {
  assert.equal(costOf('gemini', undefined), undefined);
  assert.equal(costOf('openrouter', { costUsd: 0.25, input: 1, output: 1 }), 0.25);
  const p = DIGEST.pricesPerMTok.default;
  assert.ok(Math.abs(costOf('gemini', { input: 1e6, output: 2e6 }) - (p.input + 2 * p.output)) < 1e-12);
  const a = DIGEST.pricesPerMTok.anthropic;
  assert.ok(Math.abs(costOf('anthropic', { input: 1e6, output: 1e6 }) - (a.input + a.output)) < 1e-12);
  assert.equal(costOf('gemini', { input: 'x', output: 1 }), undefined);
});

test('no saved key: fails with code no_key and sends nothing', async () => {
  const f = fakeFetch(() => geminiOk('x'));
  const llm = createDirectLlm({ keys: keys({ gemini: '', openrouter: '  ' }), fetchImpl: f.impl });
  await assert.rejects(llm({ system: 's', user: 'u' }), (e) => e.code === 'no_key');
  assert.equal(f.calls.length, 0);
});

test('empty user text: fails with code error before any call', async () => {
  const f = fakeFetch(() => geminiOk('x'));
  const llm = createDirectLlm({ keys: keys({ gemini: KEY_G }), fetchImpl: f.impl });
  await assert.rejects(llm({ system: 's', user: '   ' }), (e) => e instanceof Error && e.code === 'error');
  assert.equal(f.calls.length, 0);
});

test('a key getter that throws counts as no key', async () => {
  const llm = createDirectLlm({ keys: { gemini: () => { throw new Error('locked'); } }, fetchImpl: async () => { throw new Error('no'); } });
  await assert.rejects(llm({ user: 'u' }), (e) => e.code === 'no_key');
});

test('Gemini: request shape, key in a header, thought parts dropped, usage and cost', async () => {
  const f = fakeFetch(() => geminiOk('  kept facts  ', { promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 5 }));
  const llm = createDirectLlm({ keys: keys({ gemini: KEY_G }), fetchImpl: f.impl });
  const out = await llm({ system: 'SYS', user: 'USER', maxOutputTokens: 300 });
  assert.equal(out.text, 'kept facts');
  assert.deepEqual(out.usage, { provider: 'gemini', input: 100, output: 25 });
  assert.equal(typeof out.costUsd, 'number');
  const c = f.calls[0];
  assert.equal(c.url, `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_SEARCH_MODELS[0].model}:generateContent`);
  assert.equal(c.init.method, 'POST');
  assert.equal(c.headers['x-goog-api-key'], KEY_G);
  assert.equal(c.headers['content-type'], 'application/json');
  assert.ok(!c.url.includes(KEY_G), 'the key is never in the address');
  assert.deepEqual(c.body.systemInstruction, { parts: [{ text: 'SYS' }] });
  assert.deepEqual(c.body.contents, [{ role: 'user', parts: [{ text: 'USER' }] }]);
  assert.equal(c.body.generationConfig.maxOutputTokens, 300);
  assert.deepEqual(c.body.generationConfig.thinkingConfig, GEMINI_SEARCH_MODELS[0].thinkingConfig);
});

test('default output cap is 2000 tokens; a fractional cap is floored', async () => {
  const f = fakeFetch(() => geminiOk('ok'));
  const llm = createDirectLlm({ keys: keys({ gemini: KEY_G }), fetchImpl: f.impl });
  await llm({ user: 'u' });
  await llm({ user: 'u', maxOutputTokens: 99.7 });
  assert.equal(f.calls[0].body.generationConfig.maxOutputTokens, 2000);
  assert.equal(f.calls[1].body.generationConfig.maxOutputTokens, 99);
});

test('Gemini: 404 tries the next model in order; a wrong key stops the model loop', async () => {
  const f = fakeFetch((call, n) => (n === 1 ? { status: 404, body: {} } : geminiOk('second')));
  const llm = createDirectLlm({ keys: keys({ gemini: KEY_G }), fetchImpl: f.impl });
  assert.equal((await llm({ user: 'u' })).text, 'second');
  assert.ok(f.calls[1].url.includes(GEMINI_SEARCH_MODELS[1].model));

  const g = fakeFetch(() => ({ status: 401, body: {} }));
  const llm2 = createDirectLlm({ keys: keys({ gemini: KEY_G }), fetchImpl: g.impl });
  await assert.rejects(llm2({ user: 'u' }), (e) => e.code === 'auth');
  assert.equal(g.calls.length, 1);
});

test('order: Gemini key, spare Gemini key, OpenRouter, Claude; the spare is skipped when equal', async () => {
  const seen = [];
  const f = fakeFetch((call) => {
    seen.push(call.headers['x-goog-api-key'] || call.headers.authorization || call.headers['x-api-key']);
    return { status: 429, body: {} };
  });
  const llm = createDirectLlm({ keys: keys({ gemini: KEY_G, geminiBackup: KEY_G2, openrouter: KEY_OR, anthropic: KEY_AN }), fetchImpl: f.impl });
  await assert.rejects(llm({ user: 'u' }), (e) => e.code === 'blocked');
  assert.deepEqual(seen, [KEY_G, KEY_G2, `Bearer ${KEY_OR}`, KEY_AN]);

  const h = fakeFetch(() => ({ status: 429, body: {} }));
  const same = createDirectLlm({ keys: keys({ gemini: KEY_G, geminiBackup: KEY_G }), fetchImpl: h.impl });
  await assert.rejects(same({ user: 'u' }));
  assert.equal(h.calls.length, 1);
});

test('OpenRouter: request shape and its own cost figure', async () => {
  const f = fakeFetch(() => ({ status: 200, body: { choices: [{ message: { content: ' answer ' } }], usage: { prompt_tokens: 10, completion_tokens: 4, cost: 0.002 } } }));
  const usage = [];
  const llm = createDirectLlm({ keys: keys({ openrouter: KEY_OR }), fetchImpl: f.impl, onUsage: (u) => usage.push(u) });
  const out = await llm({ system: 'S', user: 'U', maxOutputTokens: 50 });
  assert.equal(out.text, 'answer');
  assert.equal(out.costUsd, 0.002);
  assert.deepEqual(out.usage, { provider: 'openrouter', input: 10, output: 4 });
  const c = f.calls[0];
  assert.equal(c.url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(c.headers.authorization, `Bearer ${KEY_OR}`);
  assert.equal(c.headers['X-Title'], 'Jarvis');
  assert.deepEqual(c.body, { model: OPENROUTER_SEARCH_MODEL, max_tokens: 50, usage: { include: true }, messages: [{ role: 'system', content: 'S' }, { role: 'user', content: 'U' }] });
  assert.equal(usage.length, 1);
  assert.equal(usage[0].provider, 'openrouter');
  assert.equal(usage[0].model, OPENROUTER_SEARCH_MODEL);
  assert.equal(usage[0].costUsd, 0.002);
  assert.equal(usage[0].inputTokens, 10);
  assert.equal(usage[0].outputTokens, 4);
  assert.equal(typeof usage[0].durationMs, 'number');
});

test('Claude: request shape, cache tokens, and 400 "credit balance" is blocked', async () => {
  const f = fakeFetch(() => ({ status: 200, body: { content: [{ type: 'text', text: 'a' }, { type: 'tool_use' }, { type: 'text', text: 'b' }], usage: { input_tokens: 5, cache_read_input_tokens: 7, cache_creation_input_tokens: 3, output_tokens: 2 } } }));
  const usage = [];
  const llm = createDirectLlm({ keys: keys({ anthropic: KEY_AN }), fetchImpl: f.impl, onUsage: (u) => usage.push(u) });
  const out = await llm({ system: 'S', user: 'U', maxOutputTokens: 40 });
  assert.equal(out.text, 'ab');
  assert.deepEqual(out.usage, { provider: 'anthropic', input: 15, output: 2 });
  const c = f.calls[0];
  assert.equal(c.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(c.headers['x-api-key'], KEY_AN);
  assert.equal(c.headers['anthropic-version'], '2023-06-01');
  assert.deepEqual(c.body, { model: ANTHROPIC_SEARCH_MODEL, max_tokens: 40, system: 'S', messages: [{ role: 'user', content: 'U' }] });
  assert.equal(usage[0].inputTokens, 8, 'input without the cached part');
  assert.equal(usage[0].cacheReadTokens, 7);

  const g = fakeFetch(() => ({ status: 400, body: { error: { message: 'Your credit balance is too low' } } }));
  const llm2 = createDirectLlm({ keys: keys({ anthropic: KEY_AN }), fetchImpl: g.impl });
  await assert.rejects(llm2({ user: 'u' }), (e) => e.code === 'blocked');
});

test('an answer without text is code empty, and the next provider is tried', async () => {
  const f = fakeFetch((call, n) => (n <= GEMINI_SEARCH_MODELS.length && call.url.includes('generativelanguage') ? geminiOk('   ') : { status: 200, body: { choices: [{ message: { content: 'from or' } }] } }));
  const llm = createDirectLlm({ keys: keys({ gemini: KEY_G, openrouter: KEY_OR }), fetchImpl: f.impl });
  const out = await llm({ user: 'u' });
  assert.equal(out.text, 'from or');
  assert.equal(f.calls.length, 2, 'empty from Gemini does not try more Gemini models');
  assert.equal(out.usage, undefined, 'no usage block when the provider sent none');
  assert.equal(out.costUsd, undefined);
});

test('network failure and timeout codes', async () => {
  const f = fakeFetch(() => new Error('ECONNRESET'));
  const llm = createDirectLlm({ keys: keys({ openrouter: KEY_OR }), fetchImpl: f.impl });
  await assert.rejects(llm({ user: 'u' }), (e) => e.code === 'network');

  const slow = (url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new Error('aborted')));
  });
  const llm2 = createDirectLlm({ keys: keys({ openrouter: KEY_OR }), fetchImpl: slow, timeoutMs: 20 });
  await assert.rejects(llm2({ user: 'u' }), (e) => e.code === 'timeout');
});

test("the caller's AbortSignal stops at once with code aborted, no further provider", async () => {
  const ctrl = new AbortController();
  ctrl.abort();
  const f = fakeFetch(() => geminiOk('x'));
  const llm = createDirectLlm({ keys: keys({ gemini: KEY_G, openrouter: KEY_OR }), fetchImpl: f.impl });
  await assert.rejects(llm({ user: 'u', signal: ctrl.signal }), (e) => e.code === 'aborted');
  assert.equal(f.calls.length, 0);

  const ctrl2 = new AbortController();
  let n = 0;
  const hang = (url, init) => { n += 1; setTimeout(() => ctrl2.abort(), 5); return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('x')))); };
  const llm2 = createDirectLlm({ keys: keys({ gemini: KEY_G, openrouter: KEY_OR }), fetchImpl: hang });
  await assert.rejects(llm2({ user: 'u', signal: ctrl2.signal }), (e) => e.code === 'aborted');
  assert.equal(n, 1);
});

test('onUsage that throws never breaks the answer; it never sees any text', async () => {
  const f = fakeFetch(() => geminiOk('secret words', { promptTokenCount: 1, candidatesTokenCount: 1 }));
  let seen;
  const llm = createDirectLlm({ keys: keys({ gemini: KEY_G }), fetchImpl: f.impl, onUsage: (u) => { seen = u; throw new Error('log full'); } });
  assert.equal((await llm({ user: 'u' })).text, 'secret words');
  assert.ok(!JSON.stringify(seen).includes('secret words'));
  assert.equal(seen.costUsd, undefined, 'only a provider-reported cost is passed to the usage log');
});

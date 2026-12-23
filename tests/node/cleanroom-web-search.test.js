'use strict';
// Clean-room pilot (docs/cleanroom/pilot.md, section "web-search"): black-box tests of the public
// API of electron/services/web-search.js. Network is a fake fetch that records every request.
// The module remembers per-key state for the whole process, so every test uses its own key.
// Run: node --test tests/node/cleanroom-web-search.test.js
const test = require('node:test');
const assert = require('node:assert/strict');

const ws = require('../../electron/services/web-search');

let keySeq = 0;
const freshKey = (p = 'k') => `${p}-${process.pid}-${(keySeq += 1)}-${Math.random().toString(36).slice(2)}`;

function res(status, body) {
  return { status, ok: status >= 200 && status < 300, text: async () => (body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)) };
}

function fakeFetch(responder) {
  const calls = [];
  const fn = async (url, init) => {
    const call = { url, init, body: init && init.body ? JSON.parse(init.body) : null, headers: (init && init.headers) || {} };
    calls.push(call);
    return responder(call, calls.length);
  };
  fn.calls = calls;
  return fn;
}

const geminiOk = (text = 'Answer.', chunks = []) => res(200, {
  candidates: [{ content: { parts: [{ text: 'thinking...', thought: true }, { text }] }, groundingMetadata: { groundingChunks: chunks } }],
});

// ── exports ─────────────────────────────────────────────────────────

test('exported constants: model list, Claude model names, query cap', () => {
  assert.deepEqual(ws.GEMINI_SEARCH_MODELS.map((m) => m.model), ['gemini-3.5-flash-lite', 'gemini-2.5-flash', 'gemini-3.8-flash']);
  for (const m of ws.GEMINI_SEARCH_MODELS) assert.equal(typeof m.thinkingConfig, 'object');
  assert.deepEqual(ws.GEMINI_SEARCH_MODELS[0].thinkingConfig, { thinkingLevel: 'minimal' });
  assert.deepEqual(ws.GEMINI_SEARCH_MODELS[1].thinkingConfig, { thinkingBudget: 0 });
  assert.deepEqual(ws.GEMINI_SEARCH_MODELS[2].thinkingConfig, { thinkingLevel: 'low' });
  assert.equal(ws.ANTHROPIC_SEARCH_MODEL, 'claude-haiku-5-5');
  assert.equal(ws.OPENROUTER_SEARCH_MODEL, 'anthropic/claude-haiku-5.5');
  assert.equal(ws.MAX_QUERY_CHARS, 500);
});

// ── cleanQuery / formatResult / failureText ─────────────────────────

test('cleanQuery: whitespace collapsed and trimmed, capped at 500, nullish → ""', () => {
  assert.equal(ws.cleanQuery('  who   won\n\tthe match  '), 'who won the match');
  assert.equal(ws.cleanQuery(null), '');
  assert.equal(ws.cleanQuery(undefined), '');
  assert.equal(ws.cleanQuery(42), '42');
  assert.equal(ws.cleanQuery('a'.repeat(900)).length, 500);
});

test('formatResult: text, then a Sources list of at most 5 entries with uri (title falls back to uri)', () => {
  const sources = [
    { title: 'One', uri: 'https://a.example/1' },
    { uri: 'https://b.example/2' },
    { title: 'No uri' },
    null,
    { title: 'Three', uri: 'https://c.example/3' },
    { title: 'Four', uri: 'https://d.example/4' },
    { title: 'Five', uri: 'https://e.example/5' },
    { title: 'Six', uri: 'https://f.example/6' },
  ];
  const out = ws.formatResult({ text: '  The answer.  ', sources });
  assert.equal(out, [
    'The answer.',
    '',
    'Sources:',
    '• One: https://a.example/1',
    '• https://b.example/2: https://b.example/2',
    '• Three: https://c.example/3',
    '• Four: https://d.example/4',
    '• Five: https://e.example/5',
  ].join('\n'));
  assert.equal(ws.formatResult({ text: ' only text ', sources: [] }), 'only text');
  assert.equal(ws.formatResult({ text: undefined }), '');
});

test('formatResult: longer than 3000 characters is cut and marked', () => {
  const out = ws.formatResult({ text: 'x'.repeat(5000), sources: [] });
  assert.equal(out, `${'x'.repeat(3000)}\n[...truncated]`);
});

test('failureText: one instruction per failure code; unknown codes read as a network retry', () => {
  const codes = ['cloud_no_plan', 'cloud_limit', 'cloud_signin', 'search_no_key', 'search_unavailable'];
  const texts = codes.map((code) => ws.failureText({ code, reason: 'R-DETAIL' }));
  assert.equal(new Set(texts).size, codes.length);
  for (const t of texts) assert.ok(t.length > 20);
  assert.match(texts[0], /plan/i);
  assert.match(texts[1], /limit/i);
  assert.match(texts[2], /sign in/i);
  assert.match(texts[3], /key/i);
  assert.match(texts[4], /R-DETAIL/);
  const net = ws.failureText({ code: 'search_network' });
  assert.match(net, /network/i);
  assert.equal(ws.failureText({ code: 'anything-else' }), net);
});

test('failureText: the reason inside search_unavailable is whitespace-collapsed and capped at 400', () => {
  const t = ws.failureText({ code: 'search_unavailable', reason: `a\n\nb ${'z'.repeat(1000)}` });
  assert.ok(t.includes('a b '));
  assert.ok(t.includes(`a b ${'z'.repeat(396)}. `)); // 4 + 396 = 400 characters
});

// ── searchCloud ─────────────────────────────────────────────────────

test('searchCloud: POST <url>/v1/search with bearer token and { query }', async () => {
  const f = fakeFetch(() => res(200, { text: ' Result ', sources: [{ title: 'T', uri: 'https://x.example' }, { title: 'no uri' }, { uri: 'https://y.example' }] }));
  const r = await ws.searchCloud({ url: 'https://gw.example', token: 'tok', query: 'q1', fetchImpl: f });
  assert.equal(f.calls[0].url, 'https://gw.example/v1/search');
  assert.equal(f.calls[0].init.method, 'POST');
  assert.equal(f.calls[0].headers.authorization, 'Bearer tok');
  assert.equal(f.calls[0].headers['content-type'], 'application/json');
  assert.deepEqual(f.calls[0].body, { query: 'q1' });
  assert.deepEqual(r, { ok: true, via: 'cloud', text: 'Result', sources: [{ title: 'T', uri: 'https://x.example' }, { title: 'https://y.example', uri: 'https://y.example' }] });
});

test('searchCloud: empty text becomes "No results found."; source titles capped at 80', async () => {
  const f = fakeFetch(() => res(200, { text: '', sources: [{ title: 't'.repeat(200), uri: 'https://x.example' }] }));
  const r = await ws.searchCloud({ url: 'u', token: 't', query: 'q', fetchImpl: f });
  assert.equal(r.text, 'No results found.');
  assert.equal(r.sources[0].title.length, 80);
});

test('searchCloud: failure codes by status / error message', async () => {
  const cases = [
    [res(402, {}), { ok: false, code: 'cloud_no_plan', permanent: true }],
    [res(400, { error: { message: 'insufficient_balance' } }), { ok: false, code: 'cloud_no_plan', permanent: true }],
    [res(400, { error: { message: 'plan_required' } }), { ok: false, code: 'cloud_no_plan', permanent: true }],
    [res(429, {}), { ok: false, code: 'cloud_limit', permanent: true }],
    [res(401, {}), { ok: false, code: 'cloud_signin', permanent: true }],
    [res(403, {}), { ok: false, code: 'cloud_signin', permanent: true }],
    [res(500, 'oops not json'), { ok: false, code: 'cloud_unavailable', permanent: false, detail: 'HTTP 500' }],
  ];
  for (const [reply, expected] of cases) {
    const r = await ws.searchCloud({ url: 'u', token: 't', query: 'q', fetchImpl: fakeFetch(() => reply) });
    assert.deepEqual(r, expected);
  }
});

test('searchCloud: network failure → cloud_unavailable with the error as detail', async () => {
  const r = await ws.searchCloud({ url: 'u', token: 't', query: 'q', fetchImpl: async () => { throw new Error('ECONNREFUSED'); } });
  assert.deepEqual(r, { ok: false, code: 'cloud_unavailable', permanent: false, detail: 'ECONNREFUSED' });
});

test('searchCloud: no answer within 35 s → cloud_unavailable "timed out"', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hang = (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  });
  const p = ws.searchCloud({ url: 'u', token: 't', query: 'q', fetchImpl: hang });
  await Promise.resolve();
  t.mock.timers.tick(34_999);
  await Promise.resolve();
  t.mock.timers.tick(1);
  const r = await p;
  assert.deepEqual(r, { ok: false, code: 'cloud_unavailable', permanent: false, detail: 'timed out' });
});

// ── searchGemini ────────────────────────────────────────────────────

test('searchGemini: first model, API key header, Google Search tool, thought parts dropped, sources from grounding', async () => {
  const key = freshKey('g');
  const f = fakeFetch(() => geminiOk('Paris.', [{ web: { uri: 'https://w.example', title: 'Wiki' } }, { web: {} }, { other: 1 }]));
  const r = await ws.searchGemini({ key, query: 'capital of France', fetchImpl: f });
  assert.equal(f.calls.length, 1);
  const c = f.calls[0];
  assert.equal(c.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
  assert.equal(c.headers['x-goog-api-key'], key);
  assert.deepEqual(c.body.contents, [{ role: 'user', parts: [{ text: 'capital of France' }] }]);
  assert.deepEqual(c.body.tools, [{ googleSearch: {} }]);
  assert.deepEqual(c.body.generationConfig, { thinkingConfig: { thinkingLevel: 'minimal' } });
  assert.deepEqual(r, { ok: true, via: 'gemini-3.5-flash-lite', text: 'Paris.', sources: [{ title: 'Wiki', uri: 'https://w.example' }] });
});

test('searchGemini: a failing model moves on to the next; the working model is tried first next time', async () => {
  const key = freshKey('g');
  const f = fakeFetch((call) => (call.url.includes('gemini-2.5-flash:') ? geminiOk('ok') : res(404, { error: { message: 'no longer available to new users' } })));
  const r = await ws.searchGemini({ key, query: 'q', fetchImpl: f });
  assert.equal(r.ok, true);
  assert.equal(r.via, 'gemini-2.5-flash');
  assert.equal(f.calls.length, 2);
  const f2 = fakeFetch(() => geminiOk('again'));
  await ws.searchGemini({ key, query: 'q', fetchImpl: f2 });
  assert.ok(f2.calls[0].url.includes('/models/gemini-2.5-flash:'));
});

test('searchGemini: empty answer counts as a model failure', async () => {
  const key = freshKey('g');
  const f = fakeFetch((_c, n) => (n === 1 ? geminiOk('   ') : geminiOk('second')));
  const r = await ws.searchGemini({ key, query: 'q', fetchImpl: f });
  assert.equal(r.via, 'gemini-2.5-flash');
});

test('searchGemini: all models fail → reasons joined, key skipped for 10 minutes (no requests, skipped:true)', async () => {
  const key = freshKey('g');
  let clock = 1_000_000;
  const now = () => clock;
  const f = fakeFetch(() => res(400, { error: { message: 'Search not available' } }));
  const r = await ws.searchGemini({ key, query: 'q', fetchImpl: f, now });
  assert.equal(f.calls.length, 3);
  assert.equal(r.ok, false);
  assert.equal(r.badKey, false);
  assert.equal(r.reason, 'gemini-3.5-flash-lite: 400 Search not available | gemini-2.5-flash: 400 Search not available | gemini-3.8-flash: 400 Search not available');
  clock += 9 * 60_000;
  const skipped = await ws.searchGemini({ key, query: 'q', fetchImpl: f, now });
  assert.deepEqual(skipped, { ok: false, skipped: true, badKey: false, reason: r.reason });
  assert.equal(f.calls.length, 3);
  clock += 2 * 60_000;
  await ws.searchGemini({ key, query: 'q', fetchImpl: f, now });
  assert.equal(f.calls.length, 6);
});

test('searchGemini: an invalid key stops after the first model and is reported as badKey', async () => {
  for (const message of ['API key not valid. Please pass a valid API key.', 'API key expired', 'Your key was reported as leaked']) {
    const key = freshKey('bad');
    const f = fakeFetch(() => res(400, { error: { status: 'INVALID_ARGUMENT', message } }));
    const r = await ws.searchGemini({ key, query: 'q', fetchImpl: f });
    assert.equal(f.calls.length, 1, message);
    assert.equal(r.badKey, true);
  }
  const key = freshKey('bad');
  const f = fakeFetch(() => res(400, { error: { message: 'x', details: [{ reason: 'API_KEY_INVALID' }] } }));
  assert.equal((await ws.searchGemini({ key, query: 'q', fetchImpl: f })).badKey, true);
});

test('searchGemini: no answer from Google → network:true, nothing remembered (next call tries again)', async () => {
  const key = freshKey('net');
  const f = fakeFetch(() => { throw new Error('getaddrinfo ENOTFOUND'); });
  const r = await ws.searchGemini({ key, query: 'q', fetchImpl: f });
  assert.equal(f.calls.length, 1);
  assert.equal(r.ok, false);
  assert.equal(r.network, true);
  assert.match(r.reason, /^Google did not answer \(getaddrinfo ENOTFOUND\)$/);
  await ws.searchGemini({ key, query: 'q', fetchImpl: f });
  assert.equal(f.calls.length, 2);
});

test('searchGemini: the key itself is not used as the memory handle visible anywhere in results', async () => {
  const key = freshKey('secret-value');
  const f = fakeFetch(() => res(400, { error: { message: 'nope' } }));
  const r = await ws.searchGemini({ key, query: 'q', fetchImpl: f });
  assert.ok(!JSON.stringify(r).includes(key));
});

// ── searchAnthropic ─────────────────────────────────────────────────

const anthropicOk = (overrides = {}) => res(200, {
  content: [
    { type: 'server_tool_use', name: 'web_search' },
    { type: 'web_search_tool_result', content: [{ url: 'https://a.example', title: 'A' }, { url: 'https://a.example', title: 'dup' }, { url: 'https://b.example' }] },
    { type: 'text', text: 'Part one. ' },
    { type: 'text', text: 'Part two.' },
  ],
  usage: { server_tool_use: { web_search_requests: 1 } },
  ...overrides,
});

test('searchAnthropic: request shape (URL, headers, model, web search tool, system instruction with today)', async () => {
  const f = fakeFetch(() => anthropicOk());
  const day = new Date(2026, 11, 23, 9, 0, 0);
  const r = await ws.searchAnthropic({ key: 'sk-ant', query: 'q', fetchImpl: f, now: () => day });
  const c = f.calls[0];
  assert.equal(c.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(c.headers['x-api-key'], 'sk-ant');
  assert.equal(c.headers['anthropic-version'], '2023-06-01');
  assert.equal(c.body.model, 'claude-haiku-5-5');
  assert.equal(c.body.max_tokens, 2048);
  assert.deepEqual(c.body.output_config, { effort: 'low' });
  assert.deepEqual(c.body.tools, [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3 }]);
  assert.deepEqual(c.body.messages, [{ role: 'user', content: 'q' }]);
  assert.match(c.body.system, /Wednesday, December 23, 2026/);
  assert.deepEqual(r, {
    ok: true,
    via: 'claude-haiku-5-5',
    text: 'Part one. Part two.',
    sources: [{ title: 'A', uri: 'https://a.example' }, { title: 'https://b.example', uri: 'https://b.example' }],
  });
});

test('searchAnthropic: a text answer without any search is a failure; search error codes are reported', async () => {
  const noSearch = fakeFetch(() => res(200, { content: [{ type: 'text', text: 'From memory.' }], usage: {} }));
  assert.deepEqual(await ws.searchAnthropic({ key: 'k', query: 'q', fetchImpl: noSearch }), { ok: false, reason: 'Claude web search: no search result' });
  const errored = fakeFetch(() => res(200, {
    content: [{ type: 'web_search_tool_result', content: { type: 'web_search_tool_result_error', error_code: 'max_uses_exceeded' } }, { type: 'text', text: 'Hmm.' }],
    usage: {},
  }));
  assert.deepEqual(await ws.searchAnthropic({ key: 'k', query: 'q', fetchImpl: errored }), { ok: false, reason: 'Claude web search: max_uses_exceeded' });
  const counted = fakeFetch(() => res(200, { content: [{ type: 'text', text: 'Found.' }], usage: { server_tool_use: { web_search_requests: 2 } } }));
  assert.equal((await ws.searchAnthropic({ key: 'k', query: 'q', fetchImpl: counted })).ok, true);
});

test('searchAnthropic: HTTP error and network failure', async () => {
  const http = await ws.searchAnthropic({ key: 'k', query: 'q', fetchImpl: fakeFetch(() => res(401, { error: { message: 'invalid x-api-key' } })) });
  assert.deepEqual(http, { ok: false, network: false, reason: 'Claude: 401 invalid x-api-key' });
  const net = await ws.searchAnthropic({ key: 'k', query: 'q', fetchImpl: async () => { throw new Error('offline'); } });
  assert.deepEqual(net, { ok: false, network: true, reason: 'Claude:  offline' });
});

// ── searchOpenRouter ────────────────────────────────────────────────

test('searchOpenRouter: request shape and url_citation sources (deduped)', async () => {
  const f = fakeFetch(() => res(200, {
    choices: [{
      message: {
        content: ' The answer. ',
        annotations: [
          { type: 'url_citation', url_citation: { url: 'https://a.example', title: 'A' } },
          { type: 'url_citation', url_citation: { url: 'https://a.example', title: 'A again' } },
          { type: 'other' },
          { type: 'url_citation', url_citation: { url: 'https://b.example' } },
        ],
      },
    }],
  }));
  const r = await ws.searchOpenRouter({ key: 'or-key', query: 'q', fetchImpl: f });
  const c = f.calls[0];
  assert.equal(c.url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(c.headers.authorization, 'Bearer or-key');
  assert.equal(c.headers['X-Title'], 'Jarvis');
  assert.equal(typeof c.headers['HTTP-Referer'], 'string');
  assert.equal(c.body.model, 'anthropic/claude-haiku-5.5');
  assert.equal(c.body.max_tokens, 2048);
  assert.deepEqual(c.body.plugins, [{ id: 'web', max_results: 5 }]);
  assert.equal(c.body.messages[0].role, 'system');
  assert.deepEqual(c.body.messages[1], { role: 'user', content: 'q' });
  assert.deepEqual(r, {
    ok: true,
    via: 'anthropic/claude-haiku-5.5',
    text: 'The answer.',
    sources: [{ title: 'A', uri: 'https://a.example' }, { title: 'https://b.example', uri: 'https://b.example' }],
  });
});

test('searchOpenRouter: empty answer, HTTP error, network failure', async () => {
  const empty = await ws.searchOpenRouter({ key: 'k', query: 'q', fetchImpl: fakeFetch(() => res(200, { choices: [{ message: { content: '' } }] })) });
  assert.deepEqual(empty, { ok: false, reason: 'OpenRouter web search: empty answer' });
  const http = await ws.searchOpenRouter({ key: 'k', query: 'q', fetchImpl: fakeFetch(() => res(402, { error: { message: 'Insufficient credits' } })) });
  assert.deepEqual(http, { ok: false, network: false, reason: 'OpenRouter: 402 Insufficient credits' });
  const net = await ws.searchOpenRouter({ key: 'k', query: 'q', fetchImpl: async () => { throw new Error('offline'); } });
  assert.equal(net.network, true);
});

// ── searchWithOwnKeys ───────────────────────────────────────────────

test('searchWithOwnKeys: no usable key → search_no_key (permanent), no request', async () => {
  const f = fakeFetch(() => res(200, {}));
  assert.deepEqual(await ws.searchWithOwnKeys({ keys: {}, query: 'q', fetchImpl: f }), { ok: false, code: 'search_no_key', permanent: true, reason: 'no Gemini or Claude key' });
  assert.deepEqual(await ws.searchWithOwnKeys({ query: 'q', fetchImpl: f }), { ok: false, code: 'search_no_key', permanent: true, reason: 'no Gemini or Claude key' });
  assert.equal(f.calls.length, 0);
});

test('searchWithOwnKeys: Gemini first; success returns the Gemini result', async () => {
  const f = fakeFetch(() => geminiOk('G'));
  const r = await ws.searchWithOwnKeys({ keys: { gemini: freshKey('g'), anthropic: 'a' }, query: 'q', fetchImpl: f });
  assert.equal(r.ok, true);
  assert.equal(r.via, 'gemini-3.5-flash-lite');
  assert.equal(f.calls.length, 1);
});

test('searchWithOwnKeys: Gemini fails → Claude on the Anthropic key (preferred over OpenRouter)', async () => {
  const logs = [];
  const f = fakeFetch((call) => (call.url.includes('googleapis') ? res(400, { error: { message: 'no search' } }) : anthropicOk()));
  const r = await ws.searchWithOwnKeys({ keys: { gemini: freshKey('g'), anthropic: 'a', openrouter: 'o' }, query: 'q', fetchImpl: f, log: (l) => logs.push(l) });
  assert.equal(r.ok, true);
  assert.equal(r.via, 'claude-haiku-5-5');
  assert.ok(f.calls.some((c) => c.url === 'https://api.anthropic.com/v1/messages'));
  assert.ok(!f.calls.some((c) => c.url.includes('openrouter')));
  assert.ok(logs.length >= 1);
});

test('searchWithOwnKeys: OpenRouter key alone is used for Claude search', async () => {
  const f = fakeFetch(() => res(200, { choices: [{ message: { content: 'OR answer' } }] }));
  const r = await ws.searchWithOwnKeys({ keys: { openrouter: 'o' }, query: 'q', fetchImpl: f });
  assert.equal(r.ok, true);
  assert.equal(r.via, 'anthropic/claude-haiku-5.5');
});

test('searchWithOwnKeys: Gemini network failure → Claude is not tried; search_network (not permanent)', async () => {
  const f = fakeFetch(() => { throw new Error('offline'); });
  const r = await ws.searchWithOwnKeys({ keys: { gemini: freshKey('g'), anthropic: 'a' }, query: 'q', fetchImpl: f });
  assert.equal(f.calls.length, 1);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'search_network');
  assert.equal(r.permanent, false);
  assert.match(r.reason, /^Gemini key — Google did not answer/);
});

test('searchWithOwnKeys: everything fails → search_unavailable (permanent) with both reasons', async () => {
  const f = fakeFetch((call) => (call.url.includes('googleapis') ? res(400, { error: { message: 'no search' } }) : res(500, { error: { message: 'overloaded' } })));
  const r = await ws.searchWithOwnKeys({ keys: { gemini: freshKey('g'), anthropic: 'a' }, query: 'q', fetchImpl: f });
  assert.equal(r.code, 'search_unavailable');
  assert.equal(r.permanent, true);
  assert.match(r.reason, /^Gemini key — gemini-3\.5-flash-lite: 400 no search/);
  assert.match(r.reason, / \| Claude: 500 overloaded$/);
});

test('searchWithOwnKeys: Claude network failure after a Gemini refusal → search_network', async () => {
  const f = fakeFetch((call) => { if (call.url.includes('googleapis')) return res(400, { error: { message: 'no' } }); throw new Error('offline'); });
  const r = await ws.searchWithOwnKeys({ keys: { gemini: freshKey('g'), anthropic: 'a' }, query: 'q', fetchImpl: f });
  assert.equal(r.code, 'search_network');
  assert.equal(r.permanent, false);
});

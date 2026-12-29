'use strict';
// Conversations saved by the interface reach the memory store as turns (CA-18), and the digest's
// model call is made with the user's own key. The store is the real one on node:sqlite; the model
// endpoint is a fake fetch. Nothing goes to the network.
// Run: node --test tests/node/memory-chat-feed.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { openMemoryDb, closeMemoryDb } = require('../../electron/services/memory/db');
const { MemoryStore } = require('../../electron/services/memory/store');
const { createChatFeed, RECENT_MS, MAX_TURNS } = require('../../electron/services/memory/chat-feed');
const { createDirectLlm } = require('../../electron/services/memory/llm-direct');

const NOW = Date.UTC(2026, 11, 14, 10, 0, 0);

function freshStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mem-feed-'));
  const { db } = openMemoryDb(dir, { driver: ShimDatabase });
  const store = new MemoryStore(db, { now: () => NOW });
  t.after(() => { closeMemoryDb(db); fs.rmSync(dir, { recursive: true, force: true }); });
  return store;
}
const turnsIn = (store) => store.q('select speaker, text, source_ref from turns order by id').all();
const chat = (id, messages, timestamp = NOW - 1000, extra = {}) => ({ id, title: 'A chat', timestamp, ui: 'next', messages, ...extra });
const msg = (id, role, text, timestamp = NOW - 2000) => ({ id, role, text, timestamp, source: 'chat' });

test('a saved chat becomes turns in the store: what the user said and what Jarvis answered', (t) => {
  const store = freshStore(t);
  const feed = createChatFeed({ appendTurns: (i) => store.appendTurns(i), now: () => NOW });
  const result = feed.feed([chat('c1', [msg('m1', 'user', 'My sister Rina lives in Sylhet.'), msg('m2', 'assistant', 'Noted, Sir.')])]);
  assert.deepEqual(result, { fed: 1, turns: 2 });
  assert.deepEqual(turnsIn(store).map((r) => [r.speaker, r.text, r.source_ref]), [
    ['user', 'My sister Rina lives in Sylhet.', 'c1:m1'],
    ['assistant', 'Noted, Sir.', 'c1:m2'],
  ]);
  const session = store.getSession('voice:c1') || store.q('select * from sessions').get();
  assert.ok(session, 'the conversation has a session the digest can pick up');
});

test('saving the same chat again adds nothing; a new message adds only itself', (t) => {
  const store = freshStore(t);
  const feed = createChatFeed({ appendTurns: (i) => store.appendTurns(i), now: () => NOW });
  const first = [msg('m1', 'user', 'I start work at nine.'), msg('m2', 'assistant', 'Understood.')];
  feed.feed([chat('c1', first, NOW - 5000)]);
  // Same timestamp: not even handed to the store.
  assert.deepEqual(feed.feed([chat('c1', first, NOW - 5000)]), { fed: 0, turns: 0 });
  // A newer save of the same chat with one more message.
  feed.feed([chat('c1', [...first, msg('m3', 'user', 'And I stop at six.')], NOW - 1000)]);
  assert.deepEqual(turnsIn(store).map((r) => r.source_ref), ['c1:m1', 'c1:m2', 'c1:m3']);
});

test('an answer that grew while it streamed replaces its shorter self', (t) => {
  const store = freshStore(t);
  const feed = createChatFeed({ appendTurns: (i) => store.appendTurns(i), now: () => NOW });
  feed.feed([chat('c1', [msg('m1', 'user', 'What is the plan?'), msg('m2', 'assistant', 'First we')], NOW - 3000)]);
  feed.feed([chat('c1', [msg('m1', 'user', 'What is the plan?'), msg('m2', 'assistant', 'First we check the logs, then we fix the test.')], NOW - 1000)]);
  const rows = turnsIn(store);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].text, 'First we check the logs, then we fix the test.');
});

test('old chats in the file are not re-read at start-up; one that changes later is', (t) => {
  const seen = [];
  const feed = createChatFeed({ appendTurns: (i) => { seen.push(i.sessionId); return { ok: true }; }, now: () => NOW });
  const old = chat('old', [msg('m1', 'user', 'Something from last week.')], NOW - RECENT_MS - 60000);
  const fresh = chat('new', [msg('m1', 'user', 'Something from just now.')], NOW - 60000);
  feed.feed([fresh, old]);
  assert.deepEqual(seen, ['new']);
  // The old chat is continued today: now it counts.
  feed.feed([fresh, { ...old, timestamp: NOW, messages: [...old.messages, msg('m2', 'user', 'One more thing.', NOW)] }]);
  assert.deepEqual(seen, ['new', 'old']);
});

test('only user and assistant words go in: no tool output, no empty or unnamed messages', (t) => {
  const store = freshStore(t);
  const feed = createChatFeed({ appendTurns: (i) => store.appendTurns(i), now: () => NOW });
  feed.feed([chat('c1', [
    msg('m1', 'user', 'Count the files.'),
    msg('m2', 'tool', 'C:\\Users\\someone\\secret-listing.txt'),
    msg('m3', 'system', 'internal note'),
    msg('m4', 'assistant', '   '),
    { role: 'assistant', text: 'no id on this one', timestamp: NOW },
    msg('m6', 'assistant', 'There are 336.'),
  ])]);
  assert.deepEqual(turnsIn(store).map((r) => r.text), ['Count the files.', 'There are 336.']);
});

test('a chat with no user message, or a list that is not a list, feeds nothing and never throws', () => {
  let calls = 0;
  const feed = createChatFeed({ appendTurns: () => { calls += 1; }, now: () => NOW });
  assert.deepEqual(feed.feed([chat('c1', [msg('m1', 'assistant', 'Good morning, Sir.')])]), { fed: 0, turns: 0 });
  for (const bad of [null, undefined, 'text', 7, {}, [null, 3, 'x', {}, { id: '' }, { id: 'c9' }]]) assert.deepEqual(feed.feed(bad), { fed: 0, turns: 0 });
  assert.equal(calls, 0);
  const broken = createChatFeed({ appendTurns: () => { throw new Error('store is closed'); }, now: () => NOW });
  assert.doesNotThrow(() => broken.feed([chat('c1', [msg('m1', 'user', 'hello')])]));
});

test('a very long chat hands over only its newest messages', () => {
  let got = null;
  const feed = createChatFeed({ appendTurns: (i) => { got = i; }, now: () => NOW });
  const many = Array.from({ length: MAX_TURNS + 25 }, (_, i) => msg(`m${i}`, i % 2 ? 'assistant' : 'user', `line ${i}`));
  feed.feed([chat('c1', many)]);
  assert.equal(got.turns.length, MAX_TURNS);
  assert.equal(got.turns.at(-1).text, `line ${MAX_TURNS + 24}`);
});

test('secrets in a message are stripped by the store, and nothing is kept while memory is paused', (t) => {
  const store = freshStore(t);
  const feed = createChatFeed({ appendTurns: (i) => store.appendTurns(i), now: () => NOW });
  feed.feed([chat('c1', [msg('m1', 'user', 'my key is sk-ant-api03-Zx9Qw3Lm7Pk2Vt8Rb5Nc1Hd6Jf4Gs0Ya keep it safe')])]);
  // A made-up key in the shape of a real one.
  assert.doesNotMatch(turnsIn(store)[0].text, /Zx9Qw3Lm7Pk2/);
  assert.match(turnsIn(store)[0].text, /keep it safe/);
  store.setPaused(true);
  feed.feed([chat('c2', [msg('m1', 'user', 'this must not be kept')])]);
  assert.equal(turnsIn(store).some((r) => r.text.includes('must not be kept')), false);
});

// ── the digest's model call ─────────────────────────────────────────────────────────────────

function fakeFetch(answers) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return { status: next.status, text: async () => JSON.stringify(next.body || {}) };
  };
  return { impl, calls };
}
const geminiOk = (text) => ({ status: 200, body: { candidates: [{ content: { parts: [{ text }] } }] } });
const REQ = { system: 'Keep what matters.', user: 'user: my sister lives in Sylhet', maxOutputTokens: 900 };

test('with a Gemini key the call goes to Google with that key in a header, never in the address', async () => {
  const net = fakeFetch([geminiOk('{"memories":[]}')]);
  const llm = createDirectLlm({ keys: { gemini: () => 'g-test-key' }, fetchImpl: net.impl });
  assert.deepEqual(await llm(REQ), { text: '{"memories":[]}' });
  assert.equal(net.calls.length, 1);
  assert.match(net.calls[0].url, /^https:\/\/generativelanguage\.googleapis\.com\//);
  assert.doesNotMatch(net.calls[0].url, /g-test-key/);
  assert.equal(net.calls[0].headers['x-goog-api-key'], 'g-test-key');
  assert.equal(net.calls[0].body.systemInstruction.parts[0].text, REQ.system);
  assert.equal(net.calls[0].body.contents[0].parts[0].text, REQ.user);
  assert.equal(net.calls[0].body.generationConfig.maxOutputTokens, 900);
});

test('no saved key: nothing is sent and the service is told so', async () => {
  const net = fakeFetch([]);
  const llm = createDirectLlm({ keys: { gemini: () => '', openrouter: () => '  ' }, fetchImpl: net.impl });
  await assert.rejects(() => llm(REQ), (err) => err.code === 'no_key');
  assert.equal(net.calls.length, 0);
});

test('a refused key is not tried on other models; the spare key and OpenRouter are tried next', async () => {
  const net = fakeFetch([
    { status: 403, body: { error: { message: 'API key not valid' } } },
    { status: 429, body: { error: { status: 'RESOURCE_EXHAUSTED' } } },
    { status: 200, body: { choices: [{ message: { content: 'from openrouter' } }] } },
  ]);
  const llm = createDirectLlm({ keys: { gemini: () => 'bad', geminiBackup: () => 'used-up', openrouter: () => 'or-key' }, fetchImpl: net.impl });
  assert.deepEqual(await llm(REQ), { text: 'from openrouter' });
  assert.equal(net.calls.length, 3);
  assert.match(net.calls[2].url, /openrouter\.ai/);
  assert.equal(net.calls[2].headers.authorization, 'Bearer or-key');
});

test('with only a Claude key the call goes to Anthropic with that key in a header', async () => {
  const net = fakeFetch([{ status: 200, body: { content: [{ type: 'thinking', thinking: 'x' }, { type: 'text', text: 'from claude' }] } }]);
  const llm = createDirectLlm({ keys: { gemini: () => '', openrouter: () => '', anthropic: () => 'ant-test-key' }, fetchImpl: net.impl });
  assert.deepEqual(await llm(REQ), { text: 'from claude' });
  assert.equal(net.calls.length, 1);
  assert.equal(net.calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(net.calls[0].headers['x-api-key'], 'ant-test-key');
  assert.ok(net.calls[0].headers['anthropic-version']);
  assert.equal(net.calls[0].body.system, REQ.system);
  assert.deepEqual(net.calls[0].body.messages, [{ role: 'user', content: REQ.user }]);
  assert.equal(net.calls[0].body.max_tokens, 900);
});

test('Claude is the last resort after Gemini and OpenRouter, and an empty account waits like a used-up key', async () => {
  const net = fakeFetch([
    { status: 429, body: {} },
    { status: 402, body: {} },
    { status: 400, body: { error: { type: 'invalid_request_error', message: 'Your credit balance is too low' } } },
  ]);
  const llm = createDirectLlm({ keys: { gemini: () => 'g', openrouter: () => 'o', anthropic: () => 'a' }, fetchImpl: net.impl });
  await assert.rejects(() => llm(REQ), (err) => err.code === 'blocked');
  assert.deepEqual(net.calls.map((c) => new URL(c.url).hostname), ['generativelanguage.googleapis.com', 'openrouter.ai', 'api.anthropic.com']);
});

test('a model this key does not have is skipped for the next model', async () => {
  const net = fakeFetch([{ status: 404, body: { error: { message: 'model not found' } } }, geminiOk('second model answered')]);
  const llm = createDirectLlm({ keys: { gemini: () => 'g' }, fetchImpl: net.impl });
  assert.deepEqual(await llm(REQ), { text: 'second model answered' });
  assert.notEqual(net.calls[0].url, net.calls[1].url);
});

test('failures carry the code the service waits on: network, auth, blocked, timeout', async () => {
  const cases = [
    [[new Error('getaddrinfo')], 'network'],
    [[{ status: 401, body: {} }], 'auth'],
    [[{ status: 429, body: {} }], 'blocked'],
  ];
  for (const [answers, code] of cases) {
    const llm = createDirectLlm({ keys: { gemini: () => 'g' }, fetchImpl: fakeFetch(answers).impl });
    await assert.rejects(() => llm(REQ), (err) => err.code === code, code);
  }
  const hang = (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  const slow = createDirectLlm({ keys: { gemini: () => 'g' }, fetchImpl: hang, timeoutMs: 20 });
  await assert.rejects(() => slow(REQ), (err) => err.code === 'timeout');
});

test('an empty request is refused before any call, and no error text carries the key', async () => {
  const net = fakeFetch([{ status: 500, body: { error: { message: 'boom g-test-key' } } }, { status: 500, body: {} }, { status: 500, body: {} }]);
  const llm = createDirectLlm({ keys: { gemini: () => 'g-test-key' }, fetchImpl: net.impl });
  await assert.rejects(() => llm({ system: 's', user: '   ' }), (err) => err.code === 'error');
  assert.equal(net.calls.length, 0);
  await assert.rejects(() => llm(REQ), (err) => !String(err.message).includes('g-test-key'));
});

// ── SEC-15, the memory side (29 Dec 2026) ───────────────────────────────────
test('a PIN or one-time code typed in answer to a prompt for it never reaches the memory store, nor its export', (t) => {
  const store = freshStore(t);
  const feed = createChatFeed({ appendTurns: (i) => store.appendTurns(i), now: () => NOW });
  const typed = chat('c-pin', [
    msg('m1', 'user', 'Open my bank page, account 20451.'),
    msg('m2', 'assistant', 'The page asks for a one-time code. What is the OTP?'),
    msg('m3', 'user', 'it is 482 913'),
    msg('m4', 'assistant', 'Thank you. And what is your PIN?'),
    msg('m5', 'user', '7391'),
    msg('m6', 'assistant', 'Done, Sir.'),
    msg('m7', 'user', 'Remind me at 1830 to call 01711000000.'),
  ]);
  const before = JSON.stringify(typed);
  assert.deepEqual(feed.feed([typed]), { fed: 1, turns: 7 });
  assert.equal(JSON.stringify(typed), before, 'the chat handed in is not changed');
  const kept = turnsIn(store);
  const all = JSON.stringify(kept);
  for (const secret of ['482 913', '482913', '7391']) assert.equal(all.includes(secret), false, 'no code in a turn');
  assert.deepEqual(kept.filter((r) => r.speaker === 'user').map((r) => r.text), [
    'Open my bank page, account 20451.',
    'it is ••••',
    '••••',
    'Remind me at 1830 to call 01711000000.',
  ]);
  // Whatever the store holds anywhere (turns, search index, sessions) is without the codes.
  for (const { name } of store.q("select name from sqlite_master where type = 'table'").all()) {
    let rows = [];
    try { rows = store.q(`select * from "${name}"`).all(); } catch { rows = []; }
    const text = JSON.stringify(rows);
    for (const secret of ['482 913', '482913', '7391']) assert.equal(text.includes(secret), false, `${name} holds no code`);
  }
});

test('the prompt just before the newest turns still counts, and each person\'s own memory gets the masked turns too', (t) => {
  const store = freshStore(t);
  const feed = createChatFeed({ appendTurns: (i) => store.appendTurns(i), now: () => NOW });
  const filler = Array.from({ length: MAX_TURNS - 1 }, (_, i) => msg(`f${i}`, i % 2 ? 'assistant' : 'user', `line ${i} of the talk`));
  feed.feed([chat('c-long', [msg('p1', 'assistant', 'Please enter your PIN.'), msg('p2', 'user', '5521'), ...filler])]);
  assert.equal(JSON.stringify(turnsIn(store)).includes('5521'), false);
  assert.equal(turnsIn(store)[0].text, '••••');

  const filed = [];
  const routedFeed = createChatFeed({ appendTurns: () => { throw new Error('the one store is not used'); }, now: () => NOW });
  routedFeed.setRouter({ active: () => true, fileTurns: (job) => { filed.push(job); return { stores: 1, turns: job.turns.length, waitMs: 0 }; } });
  routedFeed.feed([chat('c-person', [msg('a1', 'assistant', 'What is the verification code?'), msg('a2', 'user', '90 41 77')])]);
  assert.equal(JSON.stringify(filed).includes('90 41 77'), false);
  assert.deepEqual(filed[0].turns.map((x) => x.text), ['What is the verification code?', '••••']);
});

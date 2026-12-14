'use strict';
const test = require('node:test');
const assert = require('node:assert');
const kp = require('../../electron/services/key-proxy');

const { PLACEHOLDERS: P } = kp;
const REAL = { gemini: 'AIzaRealPrimary_aaaaaaaaaaaaaaaaaaaaaaaaaaa', geminiBackup: 'AIzaRealBackup_bbbbbbbbbbbbbbbbbbbbbbbbbbbb', openrouter: 'sk-or-v1-realrealreal' };
const ON = { trusted: true, realKeys: REAL };
const LIVE = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

test('placeholders have the shape the page checks for', () => {
  assert.match(P.gemini, /^AIza[\w-]{35}$/);
  assert.match(P.geminiBackup, /^AIza[\w-]{35}$/);
  assert.notStrictEqual(P.gemini, P.geminiBackup);
  assert.ok(P.openrouter.startsWith('sk-or-'));
  // The bundle patch recognises the Gemini placeholders by this pattern.
  const bundleTest = /^AIzaJarvisKeyProxy(Primary|Backup)Slot0+$/;
  assert.ok(bundleTest.test(P.gemini) && bundleTest.test(P.geminiBackup));
  assert.ok(/Backup/.test(P.geminiBackup) && !/Backup/.test(P.gemini));
});

test('placeholderFor: placeholder only when a real key is saved', () => {
  assert.strictEqual(kp.placeholderFor('gemini', REAL.gemini), P.gemini);
  assert.strictEqual(kp.placeholderFor('geminiBackup', REAL.geminiBackup), P.geminiBackup);
  assert.strictEqual(kp.placeholderFor('openrouter', REAL.openrouter), P.openrouter);
  assert.strictEqual(kp.placeholderFor('gemini', ''), '');
  assert.strictEqual(kp.placeholderFor('gemini', '   '), '');
  assert.strictEqual(kp.placeholderFor('openrouter', null), '');
  assert.throws(() => kp.placeholderFor('groq', 'x'));
});

test('isPlaceholder', () => {
  assert.ok(kp.isPlaceholder(P.gemini));
  assert.ok(kp.isPlaceholder(` ${P.openrouter} `));
  assert.ok(!kp.isPlaceholder(REAL.gemini));
  assert.ok(!kp.isPlaceholder(''));
  assert.ok(!kp.isPlaceholder(undefined));
});

test('providerFor: exact hosts and schemes only', () => {
  assert.strictEqual(kp.providerFor('https://generativelanguage.googleapis.com/v1beta/models'), 'gemini');
  assert.strictEqual(kp.providerFor(LIVE), 'gemini');
  assert.strictEqual(kp.providerFor('https://openrouter.ai/api/v1/chat/completions'), 'openrouter');
  assert.strictEqual(kp.providerFor('http://generativelanguage.googleapis.com/x'), null);
  assert.strictEqual(kp.providerFor('https://generativelanguage.googleapis.com.evil.com/x'), null);
  assert.strictEqual(kp.providerFor('https://evil.com/?h=generativelanguage.googleapis.com'), null);
  assert.strictEqual(kp.providerFor('https://api.openrouter.ai.evil/x'), null);
  assert.strictEqual(kp.providerFor('wss://openrouter.ai/x'), null);
  assert.strictEqual(kp.providerFor('not a url'), null);
});

test('x-goog-api-key placeholder becomes the real key (primary and backup)', () => {
  const url = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1';
  let out = kp.rewriteHeaders(url, { 'x-goog-api-key': P.gemini, Origin: 'http://127.0.0.1:1' }, ON);
  assert.ok(out.changed);
  assert.strictEqual(out.headers['x-goog-api-key'], REAL.gemini);
  assert.strictEqual(out.headers.Origin, 'http://127.0.0.1:1');
  out = kp.rewriteHeaders(url, { 'X-Goog-Api-Key': P.geminiBackup }, ON);
  assert.strictEqual(out.headers['X-Goog-Api-Key'], REAL.geminiBackup);
});

test('Bearer placeholder: OpenRouter and the Gemini OpenAI-compatible endpoint', () => {
  let out = kp.rewriteHeaders('https://openrouter.ai/api/v1/chat/completions', { Authorization: `Bearer ${P.openrouter}` }, ON);
  assert.strictEqual(out.headers.Authorization, `Bearer ${REAL.openrouter}`);
  out = kp.rewriteHeaders('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', { authorization: `Bearer ${P.gemini}` }, ON);
  assert.strictEqual(out.headers.authorization, `Bearer ${REAL.gemini}`);
});

test('a placeholder is only swapped on its own provider', () => {
  let out = kp.rewriteHeaders('https://openrouter.ai/api/v1/chat/completions', { Authorization: `Bearer ${P.gemini}` }, ON);
  assert.ok(!out.changed);
  assert.strictEqual(out.headers.Authorization, `Bearer ${P.gemini}`);
  out = kp.rewriteHeaders('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', { Authorization: `Bearer ${P.openrouter}` }, ON);
  assert.ok(!out.changed);
  out = kp.rewriteHeaders('https://example.com/api', { Authorization: `Bearer ${P.openrouter}`, 'x-goog-api-key': P.gemini }, ON);
  assert.ok(!out.changed);
  assert.strictEqual(out.headers['x-goog-api-key'], P.gemini);
});

test('untrusted senders keep the placeholder', () => {
  const out = kp.rewriteHeaders('https://generativelanguage.googleapis.com/v1beta/models', { 'x-goog-api-key': P.gemini }, { trusted: false, realKeys: REAL });
  assert.ok(!out.changed);
  assert.strictEqual(out.headers['x-goog-api-key'], P.gemini);
  const live = kp.rewriteHeaders(`${LIVE}?prettyPrint=false`, {}, { trusted: false, realKeys: REAL });
  assert.ok(!live.changed);
  assert.ok(!('x-goog-api-key' in live.headers));
});

test('non-placeholder values and other tokens are left alone', () => {
  const url = 'https://openrouter.ai/api/v1/chat/completions';
  const out = kp.rewriteHeaders(url, { Authorization: 'Bearer sk-or-v1-userTypedKey' }, ON);
  assert.ok(!out.changed);
  assert.strictEqual(out.headers.Authorization, 'Bearer sk-or-v1-userTypedKey');
  // A prefix match is not enough.
  const out2 = kp.rewriteHeaders(url, { Authorization: `Bearer ${P.openrouter}x` }, ON);
  assert.ok(!out2.changed);
});

test('a placeholder whose real key was removed is not swapped', () => {
  const out = kp.rewriteHeaders('https://generativelanguage.googleapis.com/v1beta/models', { 'x-goog-api-key': P.geminiBackup }, { trusted: true, realKeys: { ...REAL, geminiBackup: '' } });
  assert.ok(!out.changed);
  assert.strictEqual(out.headers['x-goog-api-key'], P.geminiBackup);
});

test('the input header map is not mutated', () => {
  const input = { 'x-goog-api-key': P.gemini };
  kp.rewriteHeaders('https://generativelanguage.googleapis.com/v1beta/models', input, ON);
  assert.strictEqual(input['x-goog-api-key'], P.gemini);
});

test('Live socket: a URL that only names a slot gets no key, even from the app page', () => {
  // The Gemini Live slot logic (prettyPrint=false / true) left with the page that used it.
  let out = kp.rewriteHeaders(`${LIVE}?prettyPrint=false`, { Origin: 'http://127.0.0.1:1', Upgrade: 'websocket' }, ON);
  assert.ok(!out.changed);
  assert.ok(!('x-goog-api-key' in out.headers));
  out = kp.rewriteHeaders(`${LIVE}?prettyPrint=true`, { 'X-Goog-Api-Key': 'stale' }, ON);
  assert.ok(!out.changed);
  assert.strictEqual(out.headers['X-Goog-Api-Key'], 'stale');
  assert.strictEqual(kp.liveSlotFromUrl, undefined);
});

test('carriesPlaceholder', () => {
  assert.ok(kp.carriesPlaceholder('https://generativelanguage.googleapis.com/v1beta/models', { 'x-goog-api-key': P.gemini }));
  assert.ok(kp.carriesPlaceholder(`https://generativelanguage.googleapis.com/v1beta/models?key=${P.gemini}`, {}));
  assert.ok(kp.carriesPlaceholder('https://openrouter.ai/api/v1/key', { Authorization: `Bearer ${P.openrouter}` }));
  assert.ok(!kp.carriesPlaceholder(`${LIVE}?prettyPrint=false`, {}));
  assert.ok(!kp.carriesPlaceholder('https://generativelanguage.googleapis.com/v1beta/models', { 'x-goog-api-key': REAL.gemini }));
  assert.ok(!kp.carriesPlaceholder('https://example.com/', { 'x-goog-api-key': P.gemini }));
});

test('originHeader is case-insensitive', () => {
  assert.strictEqual(kp.originHeader({ origin: 'http://127.0.0.1:5' }), 'http://127.0.0.1:5');
  assert.strictEqual(kp.originHeader({ Origin: 'null' }), 'null');
  assert.strictEqual(kp.originHeader({}), '');
});

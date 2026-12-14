'use strict';
// Unit tests for electron/main/ipc/channel-checks.js: argument checks for the IPC channels that
// used to take their payload unchecked (docs/IPC_CHANNELS.md "no") and the riskiest "partial" ones.
// Every "valid" case below is a payload the vendor bundle or src/renderer really sends.
const test = require('node:test');
const assert = require('node:assert');

const c = require('../../electron/main/ipc/channel-checks');
const { ValidationError } = require('../../electron/main/ipc/validate');

const WIN = process.platform === 'win32';
const abs = WIN ? 'C:\\Users\\me\\Documents\\Project' : '/home/me/Documents/Project';

const code = (fn) => {
  try { fn(); } catch (err) {
    assert.ok(err instanceof ValidationError, `expected ValidationError, got ${err && err.name}: ${err && err.message}`);
    return err.code;
  }
  assert.fail('expected a ValidationError');
  return null;
};
const proto = (json) => JSON.parse(json); // JSON.parse makes "__proto__" an own key, like IPC does

// ─── JSON stores (save-* channels in main.js) ────────────────────────────────

test('JSON stores: every save-* channel of jsonPair has a rule', () => {
  for (const ch of ['save-user-profile']) {
    assert.ok(c.JSON_STORES[ch], ch);
  }
  assert.strictEqual(code(() => c.checkJsonStore('save-anything', [])), 'unknown_store');
});

test('JSON stores: payloads the renderer sends pass unchanged', () => {
  const profile = { location: '', name: 'Alex', age: '', profession: 'dev', bio: '' };
  assert.strictEqual(c.checkJsonStore('save-user-profile', profile), profile);
  // null / undefined: main.js writes the default.
  assert.strictEqual(c.checkJsonStore('save-user-profile', null), null);
  assert.strictEqual(c.checkJsonStore('save-user-profile', undefined), undefined);
});

test('JSON stores: wrong shape, prototype keys and oversize payloads are refused', () => {
  assert.strictEqual(code(() => c.checkJsonStore('save-user-profile', [1])), 'not_object');
  assert.strictEqual(code(() => c.checkJsonStore('save-user-profile', 'x')), 'not_object');
  assert.strictEqual(code(() => c.checkJsonStore('save-user-profile', proto('{"__proto__":{"admin":true}}'))), 'forbidden_key');
  // Deep inside a list item, past any depth limit.
  const deep = proto('{"list":[{"a":{"b":{"c":{"d":{"e":{"f":{"__proto__":{}}}}}}}}]}');
  assert.strictEqual(code(() => c.checkJsonStore('save-user-profile', deep)), 'forbidden_key');
  assert.strictEqual(code(() => c.checkJsonStore('save-user-profile', { x: 'y'.repeat(600_000) })), 'too_large');
  const cyclic = {}; cyclic.self = cyclic;
  assert.strictEqual(code(() => c.checkJsonStore('save-user-profile', cyclic)), 'not_json');
  assert.strictEqual(code(() => c.checkJsonStore('save-user-profile', { f: 1n })), 'not_json');
});

test('JSON stores: a large but ordinary list has no node limit', () => {
  const many = { items: Array.from({ length: 8_000 }, (_, i) => ({ id: String(i), content: 'x', tags: ['a'] })) };
  assert.strictEqual(c.checkJsonStore('save-user-profile', many), many);
});

// ─── main.js account, keys and settings ──────────────────────────────────────

test('keyText: string or { key } / { token }; outer space trimmed, inner breaks refused', () => {
  assert.strictEqual(c.keyText('AIzaSyX'), 'AIzaSyX');
  assert.strictEqual(c.keyText('  sk-or-1\n'), 'sk-or-1');
  assert.strictEqual(c.keyText(''), '');
  assert.strictEqual(c.keyText(undefined), '');
  assert.strictEqual(c.keyText({ key: 'k1' }), 'k1');
  assert.strictEqual(c.keyText({ token: 't1' }), 't1');
  assert.strictEqual(code(() => c.keyText('a\nb')), 'bad_format');
  assert.strictEqual(code(() => c.keyText(12345)), 'not_string');
  assert.strictEqual(code(() => c.keyText('k'.repeat(5000))), 'too_long');
  assert.strictEqual(code(() => c.keyText(proto('{"__proto__":{},"key":"k"}'))), 'forbidden_key');
});

test('wakeName: short values, plain or wrapped', () => {
  assert.strictEqual(c.wakeName(' Jarvis '), 'Jarvis');
  assert.strictEqual(c.wakeName({ name: 'Jaan' }), 'Jaan');
  assert.strictEqual(c.wakeName(null), '');
  assert.strictEqual(code(() => c.wakeName('a\u0007b')), 'bad_format');
  assert.strictEqual(code(() => c.wakeName('x'.repeat(201))), 'too_long');
});

test('open-info-panel / open-neural-browser / phone:revoke', () => {
  const panel = { panelId: 'recipe', title: 'Dal', content: '# Dal', theme: 'cyan' };
  assert.deepStrictEqual(c.infoPanelArgs(panel), { data: panel, panelId: 'recipe' });
  assert.strictEqual(c.infoPanelArgs({ id: 7, title: 't' }).panelId, '7');
  assert.strictEqual(code(() => c.infoPanelArgs({ title: 't' })), 'required');
  assert.strictEqual(code(() => c.infoPanelArgs({ panelId: '   ' })), 'bad_format');
  assert.strictEqual(code(() => c.infoPanelArgs({ panelId: 'a', content: 'x'.repeat(2_000_001) })), 'too_large');

  assert.strictEqual(c.browserUrl('https://example.com/'), 'https://example.com/');
  assert.strictEqual(c.browserUrl({ url: 'http://example.com' }), 'http://example.com');
  assert.strictEqual(c.browserUrl(undefined), '');
  assert.strictEqual(code(() => c.browserUrl('javascript:alert(1)')), 'protocol_refused');
  assert.strictEqual(code(() => c.browserUrl('file:///C:/x')), 'protocol_refused');

  assert.strictEqual(c.phoneId('3f2a-11'), '3f2a-11');
  assert.strictEqual(code(() => c.phoneId('')), 'too_short');
  assert.strictEqual(code(() => c.phoneId({ id: 'x' })), 'not_string');
  assert.strictEqual(code(() => c.phoneId('a b')), 'bad_format');
});

// ─── system-handlers.js ──────────────────────────────────────────────────────

test('clipboard-write / send-notification', () => {
  assert.deepStrictEqual(c.clipboardArgs({ text: 'hello' }), { text: 'hello', html: undefined, image: undefined });
  assert.ok(c.clipboardArgs({ image: 'data:image/png;base64,iVBORw0KGgo=' }).image);
  assert.strictEqual(code(() => c.clipboardArgs(undefined)), 'required');
  assert.strictEqual(code(() => c.clipboardArgs({ text: 5 })), 'not_string');
  assert.strictEqual(code(() => c.clipboardArgs({ image: 'https://evil/x.png' })), 'bad_format');

  const n = c.notificationArgs({ title: 'Hi', body: 'There' });
  assert.deepStrictEqual(n, { title: 'Hi', body: 'There', icon: undefined });
  assert.strictEqual(c.notificationArgs({ title: 't'.repeat(500) }).title.length, 256);
  assert.strictEqual(code(() => c.notificationArgs({ title: {} })), 'not_string');
  assert.strictEqual(code(() => c.notificationArgs({ body: 'x'.repeat(100_001) })), 'too_long');
});

test('visual-hub-capture / visual-hub-capture-page', () => {
  assert.deepStrictEqual(c.captureRect({ x: 10.5, y: -2, width: 300, height: 200 }), { x: 10.5, y: -2, width: 300, height: 200 });
  assert.strictEqual(code(() => c.captureRect({ x: 'a', y: 0, width: 1, height: 1 })), 'not_number');
  assert.strictEqual(code(() => c.captureRect({ x: 0, y: 0, width: -1, height: 1 })), 'out_of_range');
  assert.strictEqual(code(() => c.captureRect(undefined)), 'required');

  const page = c.capturePageArgs({ html: '<p>x</p>', width: 1200, height: 800, title: 'Mars' });
  assert.deepStrictEqual(page, { html: '<p>x</p>', width: 1200, height: 800, title: 'Mars' });
  assert.strictEqual(code(() => c.capturePageArgs({ html: '' })), 'too_short');
  assert.strictEqual(code(() => c.capturePageArgs({ html: 'x'.repeat(1_500_001) })), 'too_long');
  assert.strictEqual(code(() => c.capturePageArgs({ html: 'x', width: Infinity })), 'not_number');
});

// ─── voice-beta-handlers.js ───────────────────────────────────────────────────

test('voiceBetaArgs: payloads the renderer sends pass', () => {
  const ok = (ch, a) => assert.strictEqual(c.voiceBetaArgs(ch, a), a);
  ok('voice-beta:work-task', { desk: 'classic', task: 'task-abc', text: 'open notepad', userName: '', intent: 'task' });
  ok('voice-beta:start', { character: { id: 'jarvis', prompt: 'You are Jarvis' }, agent: { tools: [] }, startedAt: Date.now() });
  ok('voice-beta:web-search', { query: 'news' });
  ok('voice-beta:stage-files', { files: [{ name: 'image.png', mimeType: 'image/png', data: 'data:image/png;base64,AAAA' }] });
  ok('voice-beta:check-provider', { provider: 'openrouter', key: 'sk-or' });
  ok('voice-beta:ollama-models', { url: 'http://127.0.0.1:11434' });
  ok('voice-beta:soul-think', { run: 'r1', mode: 'reflect', system: 's', prompt: 'p', images: ['data:image/jpeg;base64,AA'] });
  ok('voice-beta:visual-run', { run: 'v1', kind: 'page', system: 's', prompt: 'p' });
  ok('voice-beta:world-run', { run: 'w1', system: 's', prompt: 'p' });
  ok('voice-beta:tasks', { action: 'list' });
  ok('voice-beta:save-config', { keys: { anthropic: 'k' } });
  assert.deepStrictEqual(c.voiceBetaArgs('voice-beta:status', undefined), {});
});

test('voiceBetaArgs: wrong shapes are refused before the manager sees them', () => {
  assert.strictEqual(code(() => c.voiceBetaArgs('voice-beta:tasks', 'list')), 'not_object');
  assert.strictEqual(code(() => c.voiceBetaArgs('voice-beta:save-config', proto('{"__proto__":{"x":1}}'))), 'forbidden_key');
  assert.strictEqual(code(() => c.voiceBetaArgs('voice-beta:work-task', { desk: 'd', text: { cmd: 'x' } })), 'not_string');
  assert.strictEqual(code(() => c.voiceBetaArgs('voice-beta:work-task', { desk: 'd', text: 'x'.repeat(200_001) })), 'too_long');
  assert.strictEqual(code(() => c.voiceBetaArgs('voice-beta:stage-files', { files: new Array(6).fill({ data: 'AA' }) })), 'too_many');
  assert.strictEqual(code(() => c.voiceBetaArgs('voice-beta:stage-files', { files: [{ data: 5 }] })), 'not_string');
  assert.strictEqual(code(() => c.voiceBetaArgs('voice-beta:stage-files', {})), 'required');
  assert.strictEqual(code(() => c.voiceBetaArgs('voice-beta:start', { character: 'x' })), 'not_object');
  assert.strictEqual(code(() => c.voiceBetaArgs('voice-beta:web-search', { query: ['a'] })), 'not_string');
  assert.strictEqual(code(() => c.voiceBetaArgs('voice-beta:soul-think', { images: new Array(9).fill('a') })), 'too_many');
});

test('invalidReply: no stack, only field and code', () => {
  const reply = c.invalidReply(new ValidationError('too_long', 'text'));
  assert.deepStrictEqual(reply, { success: false, error: 'invalid_input', field: 'text', code: 'too_long' });
});

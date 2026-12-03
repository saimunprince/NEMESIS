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
  for (const ch of ['save-memories', 'save-user-profile', 'save-dashboard-settings', 'save-history', 'save-history-settings',
    'save-contacts', 'save-notes', 'save-tasks', 'save-imported-folders', 'save-custom-models', 'save-sub-agent-config']) {
    assert.ok(c.JSON_STORES[ch], ch);
  }
  assert.strictEqual(code(() => c.checkJsonStore('save-anything', [])), 'unknown_store');
});

test('JSON stores: payloads the renderer sends pass unchanged', () => {
  const memories = [{ id: '1', content: 'likes tea', category: 'personal', timestamp: Date.now() }];
  assert.strictEqual(c.checkJsonStore('save-memories', memories), memories);
  const profile = { location: '', name: 'Prince', age: '', profession: 'dev', bio: '' };
  assert.strictEqual(c.checkJsonStore('save-user-profile', profile), profile);
  assert.ok(c.checkJsonStore('save-dashboard-settings', { interests: ['Tech'], refreshInterval: 60 }));
  assert.ok(c.checkJsonStore('save-history', [{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'hello' }]));
  assert.ok(c.checkJsonStore('save-history-settings', { maxContextMessages: 20, storeHistory: true }));
  assert.ok(c.checkJsonStore('save-notes', [{ id: 'n', title: 't', content: 'c' }]));
  assert.ok(c.checkJsonStore('save-tasks', []));
  assert.ok(c.checkJsonStore('save-contacts', [{ name: 'A', phone: '1' }]));
  assert.ok(c.checkJsonStore('save-custom-models', { openRouter: [], gemini: [], openai: [] }));
  assert.ok(c.checkJsonStore('save-sub-agent-config', { enabled: true, modelId: 'x' }));
  // null / undefined: main.js writes the default.
  assert.strictEqual(c.checkJsonStore('save-user-profile', null), null);
  assert.strictEqual(c.checkJsonStore('save-notes', undefined), undefined);
});

test('JSON stores: wrong shape, prototype keys and oversize payloads are refused', () => {
  assert.strictEqual(code(() => c.checkJsonStore('save-notes', { not: 'a list' })), 'not_array');
  assert.strictEqual(code(() => c.checkJsonStore('save-notes', 'text')), 'not_array');
  assert.strictEqual(code(() => c.checkJsonStore('save-user-profile', [1])), 'not_object');
  assert.strictEqual(code(() => c.checkJsonStore('save-user-profile', 'x')), 'not_object');
  assert.strictEqual(code(() => c.checkJsonStore('save-user-profile', proto('{"__proto__":{"admin":true}}'))), 'forbidden_key');
  // Deep inside a list item, past any depth limit.
  const deep = proto('[{"a":{"b":{"c":{"d":{"e":{"f":{"__proto__":{}}}}}}}}]');
  assert.strictEqual(code(() => c.checkJsonStore('save-memories', deep)), 'forbidden_key');
  assert.strictEqual(code(() => c.checkJsonStore('save-history-settings', { x: 'y'.repeat(60_000) })), 'too_large');
  assert.strictEqual(code(() => c.checkJsonStore('save-tasks', new Array(50_001).fill(0))), 'too_many');
  const cyclic = {}; cyclic.self = cyclic;
  assert.strictEqual(code(() => c.checkJsonStore('save-dashboard-settings', cyclic)), 'not_json');
  assert.strictEqual(code(() => c.checkJsonStore('save-sub-agent-config', { f: 1n })), 'not_json');
});

test('JSON stores: a large but ordinary list has no node limit', () => {
  const many = Array.from({ length: 30_000 }, (_, i) => ({ id: String(i), content: 'x', tags: ['a'] }));
  assert.strictEqual(c.checkJsonStore('save-memories', many), many);
});

test('save-imported-folders: absolute paths or { path, name } only', () => {
  const list = [abs, { path: abs, name: 'Project' }];
  assert.strictEqual(c.checkJsonStore('save-imported-folders', list), list);
  assert.strictEqual(code(() => c.checkJsonStore('save-imported-folders', ['relative\\folder'])), 'not_absolute');
  const dotted = WIN ? 'C:\\Users\\me\\..\\..\\Windows' : '/home/me/../../etc';
  assert.strictEqual(code(() => c.checkJsonStore('save-imported-folders', [dotted])), 'traversal');
  assert.strictEqual(code(() => c.checkJsonStore('save-imported-folders', [42])), 'not_object');
  assert.strictEqual(code(() => c.checkJsonStore('save-imported-folders', [{ name: 'no path' }])), 'required');
  assert.strictEqual(code(() => c.checkJsonStore('save-imported-folders', new Array(201).fill(abs))), 'too_many');
  if (WIN) {
    assert.ok(['unc_refused', 'invalid_path'].includes(code(() => c.checkJsonStore('save-imported-folders', ['\\\\evil\\share']))));
  }
});

// ─── main.js account, keys and settings ──────────────────────────────────────

test('auth-save: the stored view + approved passes; junk is refused', () => {
  const patch = { email: 'me@local', approved: true, authenticatedAt: 1, token: 'local', hasRefreshToken: true, local: true };
  assert.strictEqual(c.authPatch(patch), patch);
  assert.deepStrictEqual(c.authPatch(undefined), {});
  assert.strictEqual(code(() => c.authPatch('x')), 'not_object');
  assert.strictEqual(code(() => c.authPatch({ email: 5 })), 'not_string');
  assert.strictEqual(code(() => c.authPatch(proto('{"__proto__":{"x":1}}'))), 'forbidden_key');
  assert.strictEqual(code(() => c.authPatch({ blob: 'x'.repeat(30_000) })), 'too_large');
});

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

test('settingWord / wakeName: short values, plain or wrapped', () => {
  assert.strictEqual(c.settingWord('unified', 'mode'), 'unified');
  assert.strictEqual(c.settingWord({ provider: 'gemini' }, 'provider'), 'gemini');
  assert.strictEqual(c.settingWord(undefined, 'mode'), undefined);
  assert.strictEqual(c.settingWord('', 'mode'), undefined);
  assert.strictEqual(code(() => c.settingWord('a b', 'mode')), 'bad_format');
  assert.strictEqual(code(() => c.settingWord('x'.repeat(41), 'mode')), 'too_long');
  assert.strictEqual(code(() => c.settingWord(7, 'mode')), 'not_string');
  assert.strictEqual(c.wakeName(' Jarvis '), 'Jarvis');
  assert.strictEqual(c.wakeName({ name: 'Jaan' }), 'Jaan');
  assert.strictEqual(c.wakeName(null), '');
  assert.strictEqual(code(() => c.wakeName('a\u0007b')), 'bad_format');
  assert.strictEqual(code(() => c.wakeName('x'.repeat(201))), 'too_long');
});

test('write-bootstrap-file: filename + content strings, content capped', () => {
  assert.deepStrictEqual(c.bootstrapFile({ filename: 'MEMORY.md', content: '# m' }), { filename: 'MEMORY.md', content: '# m' });
  assert.deepStrictEqual(c.bootstrapFile({ filename: 'SOUL.md' }), { filename: 'SOUL.md', content: '' });
  assert.strictEqual(code(() => c.bootstrapFile(undefined)), 'required');
  assert.strictEqual(code(() => c.bootstrapFile({ filename: 'SOUL.md', content: { x: 1 } })), 'not_string');
  assert.strictEqual(code(() => c.bootstrapFile({ filename: 'SOUL.md', content: 'x'.repeat(2_000_001) })), 'too_long');
});

test('open-info-panel / open-neural-browser / phone:revoke / fetch-dashboard-data', () => {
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

  assert.strictEqual(c.dashboardTopics({ interests: ['Tech', 'Bangladesh'] }), 'Tech, Bangladesh');
  assert.strictEqual(c.dashboardTopics({}), 'Tech');
  assert.strictEqual(c.dashboardTopics({ interests: 'AI' }), 'AI');
  assert.strictEqual(code(() => c.dashboardTopics({ interests: new Array(51).fill('a') })), 'too_many');
  assert.strictEqual(code(() => c.dashboardTopics({ interests: [{}] })), 'not_string');
});

// ─── system-handlers.js ──────────────────────────────────────────────────────

test('system-exec-command / system-cancel-command / web-search', () => {
  assert.deepStrictEqual(c.execArgs({ command: 'dir', commandId: 'cmd-1', workingDir: abs, timeout: 30000 }),
    { command: 'dir', commandId: 'cmd-1', workingDir: abs, timeout: 30000 });
  assert.strictEqual(c.execArgs({ command: 'dir', workingDir: '' }).workingDir, undefined);
  assert.strictEqual(code(() => c.execArgs(undefined)), 'required');
  assert.strictEqual(code(() => c.execArgs({ command: '' })), 'too_short');
  assert.strictEqual(code(() => c.execArgs({ command: ['dir'] })), 'not_string');
  assert.strictEqual(code(() => c.execArgs({ command: 'dir\0x' })), 'bad_format');
  assert.strictEqual(code(() => c.execArgs({ command: 'x'.repeat(32_001) })), 'too_long');
  assert.strictEqual(code(() => c.execArgs({ command: 'dir', commandId: 'a b' })), 'bad_format');
  assert.strictEqual(code(() => c.execArgs({ command: 'dir', timeout: 'soon' })), 'not_number');
  assert.strictEqual(code(() => c.execArgs({ command: 'dir', workingDir: 5 })), 'not_string');

  assert.deepStrictEqual(c.cancelArgs({ commandId: 'cmd-1' }), { commandId: 'cmd-1' });
  assert.strictEqual(code(() => c.cancelArgs(undefined)), 'required');
  assert.strictEqual(code(() => c.cancelArgs({})), 'required');

  assert.deepStrictEqual(c.webSearchArgs({ query: ' weather Dhaka ' }), { query: 'weather Dhaka' });
  assert.strictEqual(code(() => c.webSearchArgs({ query: '  ' })), 'required');
  assert.strictEqual(code(() => c.webSearchArgs({ query: 'x'.repeat(2001) })), 'too_long');
  assert.strictEqual(code(() => c.webSearchArgs(null)), 'required');
});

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

test('save-image: only real images, with the matching extension', () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16)]);
  assert.strictEqual(c.imageArgs({ base64Data: `data:image/png;base64,${png.toString('base64')}` }).ext, 'png');
  assert.strictEqual(c.imageArgs({ base64Data: jpg.toString('base64') }).ext, 'jpg');
  assert.ok(c.imageArgs({ base64Data: png.toString('base64') }).buffer.equals(png));
  assert.strictEqual(code(() => c.imageArgs({ base64Data: Buffer.from('MZ\x90\x00 not an image').toString('base64') })), 'not_image');
  assert.strictEqual(code(() => c.imageArgs({ base64Data: 'not base64 !!' })), 'bad_format');
  assert.strictEqual(code(() => c.imageArgs({})), 'required');
  assert.strictEqual(code(() => c.imageArgs(undefined)), 'required');
});

test('visual-hub-capture / visual-hub-capture-page / window-control', () => {
  assert.deepStrictEqual(c.captureRect({ x: 10.5, y: -2, width: 300, height: 200 }), { x: 10.5, y: -2, width: 300, height: 200 });
  assert.strictEqual(code(() => c.captureRect({ x: 'a', y: 0, width: 1, height: 1 })), 'not_number');
  assert.strictEqual(code(() => c.captureRect({ x: 0, y: 0, width: -1, height: 1 })), 'out_of_range');
  assert.strictEqual(code(() => c.captureRect(undefined)), 'required');

  const page = c.capturePageArgs({ html: '<p>x</p>', width: 1200, height: 800, title: 'Mars' });
  assert.deepStrictEqual(page, { html: '<p>x</p>', width: 1200, height: 800, title: 'Mars' });
  assert.strictEqual(code(() => c.capturePageArgs({ html: '' })), 'too_short');
  assert.strictEqual(code(() => c.capturePageArgs({ html: 'x'.repeat(1_500_001) })), 'too_long');
  assert.strictEqual(code(() => c.capturePageArgs({ html: 'x', width: Infinity })), 'not_number');

  assert.strictEqual(c.windowAction({ action: 'minimize' }), 'minimize');
  assert.strictEqual(code(() => c.windowAction({ action: 'destroy' })), 'not_allowed');
  assert.strictEqual(code(() => c.windowAction(undefined)), 'required');
});

// ─── desktop-manager.js ───────────────────────────────────────────────────────

test('desktop mouse / scroll: numbers in range, known buttons and directions', () => {
  assert.deepStrictEqual(c.desktop.move({ x: 100, y: -50, smooth: true }), { x: 100, y: -50, smooth: true });
  assert.strictEqual(code(() => c.desktop.move({ x: 'a', y: 1 })), 'not_number');
  assert.strictEqual(code(() => c.desktop.move({ x: 1 })), 'required');
  assert.strictEqual(code(() => c.desktop.move({ x: 1e9, y: 1 })), 'out_of_range');
  assert.strictEqual(code(() => c.desktop.move(undefined)), 'required');
  assert.strictEqual(code(() => c.desktop.move({ x: 1, y: 1, smooth: 'yes' })), 'not_boolean');

  assert.deepStrictEqual(c.desktop.click({}), { x: undefined, y: undefined, button: 'left', doubleClick: false });
  assert.deepStrictEqual(c.desktop.click({ x: 5, y: 6, button: 'right', doubleClick: true }), { x: 5, y: 6, button: 'right', doubleClick: true });
  assert.strictEqual(code(() => c.desktop.click({ x: 5 })), 'required');
  assert.strictEqual(code(() => c.desktop.click({ button: 'side' })), 'not_allowed');

  assert.strictEqual(c.desktop.drag({ startX: 0, startY: 0, endX: 10, endY: 10 }).button, 'left');
  assert.strictEqual(code(() => c.desktop.drag({ startX: 0, startY: 0, endX: 10 })), 'required');

  assert.deepStrictEqual(c.desktop.toggle({ down: true }), { down: true, button: 'left' });
  assert.deepStrictEqual(c.desktop.toggle(undefined), { down: false, button: 'left' });

  assert.deepStrictEqual(c.desktop.scroll({ direction: 'down' }), { direction: 'down', amount: 5, x: undefined, y: undefined });
  assert.strictEqual(c.desktop.scroll({ direction: 'up', amount: 3, x: 1, y: 2 }).amount, 3);
  assert.strictEqual(code(() => c.desktop.scroll({ direction: 'sideways' })), 'not_allowed');
  assert.strictEqual(code(() => c.desktop.scroll({ direction: 'up', amount: 1000 })), 'out_of_range');
  assert.strictEqual(code(() => c.desktop.scroll({ direction: 'up', amount: 1.5 })), 'not_integer');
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
  ok('voice-beta:forget-session', { id: 'chat-1' });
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

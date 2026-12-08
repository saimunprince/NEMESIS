'use strict';
// Handler-level tests for the IPC argument checks (channel-checks.js) as wired into
// voice-beta-handlers.js, system-handlers.js and desktop-manager.js: a refused call answers in
// the channel's usual reply shape and never reaches the service (manager, shell, robotjs, disk).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const stub = require('./_ipc-electron-stub');

const { handlers, invoke, electronStub, defaultSender } = stub;
const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-checked-'));
// Pieces of Electron the system and desktop handlers touch; nothing here does real work.
const clipboardWrites = [];
electronStub.app.getPath = (name) => (name === 'downloads' ? downloads : os.tmpdir());
electronStub.clipboard = {
  writeText: (t) => clipboardWrites.push(['text', t]),
  writeHTML: (h) => clipboardWrites.push(['html', h]),
  writeImage: () => clipboardWrites.push(['image']),
};
electronStub.nativeImage.createFromDataURL = () => ({});
const notifications = [];
electronStub.Notification = class { constructor(o) { this.o = o; } show() { notifications.push(this.o); } };
electronStub.BrowserWindow.getFocusedWindow = () => null;
electronStub.desktopCapturer = { getSources: async () => [] };
electronStub.dialog = {};

// ─── voice-beta ─────────────────────────────────────────────────────────────────

const calls = [];
const fakeManager = new Proxy({ isAllowed: () => true }, {
  get(target, prop) {
    if (prop in target) return target[prop];
    return (args) => { calls.push([prop, args]); return { ok: true, prop }; };
  },
});
require('../../electron/main/ipc/voice-beta-handlers').registerVoiceBetaHandlers({ getVoiceBetaManager: () => fakeManager });

test('voice-beta: valid calls reach the manager with the same arguments', async () => {
  calls.length = 0;
  const args = { desk: 'classic', task: 'task-1', text: 'open notepad', userName: '', intent: 'task' };
  assert.deepStrictEqual(await invoke('voice-beta:work-task', args), { ok: true, prop: 'workTask' });
  assert.deepStrictEqual(calls[0], ['workTask', args]);
  assert.deepStrictEqual(await invoke('voice-beta:tasks', { action: 'list' }), { ok: true, prop: 'tasksCommand' });
  // No argument at all is still an empty object for the manager, as before.
  await invoke('voice-beta:usage', undefined);
  assert.deepStrictEqual(calls.at(-1), ['usage', {}]);
});

test('voice-beta: refused calls answer bad_request and never reach the manager', async () => {
  calls.length = 0;
  const r1 = await invoke('voice-beta:work-task', { desk: 'classic', text: { evil: true } });
  assert.strictEqual(r1.ok, false);
  assert.strictEqual(r1.code, 'bad_request');
  assert.match(r1.message, /text: not_string/);
  const r2 = await invoke('voice-beta:save-config', JSON.parse('{"__proto__":{"polluted":1}}'));
  assert.strictEqual(r2.code, 'bad_request');
  const r3 = await invoke('voice-beta:tasks', 'list');
  assert.strictEqual(r3.code, 'bad_request');
  const r4 = await invoke('voice-beta:stage-files', { files: new Array(6).fill({ data: 'AA' }) });
  assert.strictEqual(r4.code, 'bad_request');
  assert.strictEqual(calls.length, 0);
});

// ─── system-handlers ──────────────────────────────────────────────────────────

require('../../electron/main/ipc/system-handlers').registerSystemHandlers();

test('system-exec-command: a bad payload runs nothing', async () => {
  for (const bad of [undefined, 'dir', { command: '' }, { command: ['dir'] }, { command: 'dir', commandId: 'a b' }]) {
    const r = await invoke('system-exec-command', bad);
    assert.strictEqual(r.success, false, JSON.stringify(bad));
    assert.match(r.error, /^invalid input/);
    assert.strictEqual(r.exitCode, 1);
  }
});

test('system-cancel-command / web-search: no payload no longer throws', async () => {
  assert.match((await invoke('system-cancel-command', undefined)).error, /required/);
  assert.deepStrictEqual(await invoke('system-cancel-command', { commandId: 'cmd-unknown' }), { success: false, commandId: 'cmd-unknown', alreadyFinished: true });
  assert.match((await invoke('web-search', undefined)).error, /required/);
  assert.match((await invoke('web-search', { query: 'x'.repeat(3000) })).error, /query: too_long/);
});

test('clipboard-write: text from the renderer is written; junk is not', async () => {
  clipboardWrites.length = 0;
  assert.deepStrictEqual(await invoke('clipboard-write', { text: 'hello' }), { success: true });
  assert.deepStrictEqual(clipboardWrites, [['text', 'hello']]);
  assert.ok((await invoke('clipboard-write', undefined)).error);
  assert.ok((await invoke('clipboard-write', { image: 'https://x/y.png' })).error);
  assert.strictEqual(clipboardWrites.length, 1);
});

test('save-image: only a real image lands in Downloads, with its own extension', async () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
  const saved = await invoke('save-image', { base64Data: `data:image/png;base64,${png.toString('base64')}` });
  assert.strictEqual(path.dirname(saved), downloads);
  assert.ok(saved.endsWith('.png'));
  assert.ok(fs.readFileSync(saved).equals(png));
  const before = fs.readdirSync(downloads).length;
  const refused = await invoke('save-image', { base64Data: Buffer.from('#!/bin/sh\nrm -rf ~').toString('base64') });
  assert.strictEqual(refused.success, false);
  assert.match(refused.error, /not_image/);
  assert.strictEqual((await invoke('save-image', undefined)).success, false);
  assert.strictEqual(fs.readdirSync(downloads).length, before);
});

test('send-notification / window-control / visual-hub-capture', async () => {
  notifications.length = 0;
  assert.deepStrictEqual(await invoke('send-notification', { title: 'Hi', body: 'There' }), { success: true });
  assert.strictEqual(notifications[0].title, 'Hi');
  assert.ok((await invoke('send-notification', { title: { x: 1 } })).error);
  assert.strictEqual(notifications.length, 1);
  assert.match((await invoke('window-control', { action: 'explode' })).error, /not_allowed/);
  assert.match((await invoke('window-control', undefined)).error, /required/);
  const cap = await invoke('visual-hub-capture', { x: 'a', y: 0, width: 1, height: 1 });
  assert.strictEqual(cap.success, false);
  const page = await invoke('visual-hub-capture-page', { html: 5 });
  assert.strictEqual(page.success, false);
});

// ─── desktop-manager ──────────────────────────────────────────────────────────

const { registerDesktopHandlers } = require('../../electron/services/desktop-manager');

registerDesktopHandlers();

test('desktop mouse / scroll: refused before robotjs is loaded', async () => {
  const cases = [
    ['desktop-mouse-move', undefined],
    ['desktop-mouse-move', { x: 'a', y: 1 }],
    ['desktop-mouse-click', { x: 5 }],
    ['desktop-mouse-click', { button: 'side' }],
    ['desktop-mouse-drag', { startX: 0 }],
    ['desktop-mouse-toggle', { button: 'nope' }],
    ['desktop-scroll', { direction: 'up', amount: 1e6 }],
    ['desktop-scroll', undefined],
  ];
  for (const [channel, args] of cases) {
    assert.ok(handlers.has(channel), channel);
    const r = await invoke(channel, args);
    assert.strictEqual(r.success, false, `${channel} ${JSON.stringify(args)}`);
    // The refusal names the field; it is not a robotjs load error.
    assert.doesNotMatch(r.error, /RobotJS/, channel);
  }
});

test.after(() => { fs.rmSync(downloads, { recursive: true, force: true }); });

test('pick-and-read-files: at most 5 files, a bad file is skipped, data only where it is used', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-pick-'));
  const put = (name, text) => { const p = path.join(dir, name); fs.writeFileSync(p, text); return p; };
  const picked = [put('a.png', 'PNG'), path.join(dir, 'gone.png'), put('b.txt', 'hello'), put('c.pdf', 'PDF'), put('d.jpg', 'JPG'), put('e.png', 'six')];
  const seen = [];
  const win = { id: 'win' };
  electronStub.BrowserWindow.fromWebContents = (sender) => (sender === defaultSender ? win : null);
  electronStub.dialog.showOpenDialog = async (...args) => { seen.push(args); return { canceled: false, filePaths: picked }; };
  try {
    // The chat box (anyType false): the classic Gemini Live page sends every file's bytes to the model.
    const classic = await invoke('pick-and-read-files', { anyType: false });
    assert.strictEqual(seen[0][0], win, 'the dialog belongs to the asking window');
    assert.deepStrictEqual(seen[0][1].properties, ['openFile', 'multiSelections']);
    assert.deepStrictEqual(classic.map((f) => f.name), ['a.png', 'b.txt', 'c.pdf', 'd.jpg'], 'first five picked, the missing one skipped');
    assert.deepStrictEqual(classic[0], { name: 'a.png', data: Buffer.from('PNG').toString('base64'), mimeType: 'image/png', path: picked[0] });
    assert.strictEqual(classic[1].data, Buffer.from('hello').toString('base64'));

    // Jarvis Voice (anyType true) opens files by path: only pictures are read (preview / staging).
    const voice = await invoke('pick-and-read-files', { anyType: true });
    assert.deepStrictEqual(voice.map((f) => [f.name, f.data]), [
      ['a.png', Buffer.from('PNG').toString('base64')], ['b.txt', ''], ['c.pdf', ''], ['d.jpg', Buffer.from('JPG').toString('base64')],
    ]);
    assert.deepStrictEqual(voice.map((f) => f.path), [picked[0], picked[2], picked[3], picked[4]]);

    // No window for the sender: the dialog still opens, without a parent.
    seen.length = 0;
    await invoke('pick-and-read-files', undefined, { id: 'other' });
    assert.strictEqual(seen[0].length, 1);

    electronStub.dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
    assert.deepStrictEqual(await invoke('pick-and-read-files', {}), []);
  } finally {
    delete electronStub.BrowserWindow.fromWebContents;
    electronStub.dialog = {};
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

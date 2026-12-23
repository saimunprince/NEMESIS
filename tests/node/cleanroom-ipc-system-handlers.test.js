'use strict';
// Clean-room stage 1 (docs/cleanroom/ipc-misc.md, "system channels"): black-box tests that add to
// tests/node/ipc-checked-handlers.test.js and attached-files.test.js: the Visual Hub capture
// maths and file, clipboard read / write shapes, the notification text and icon rules, and the
// file picker's cancel path. Fake ipcMain and fake Electron pieces only.
// Run: node --test tests/node/cleanroom-ipc-system-handlers.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const stub = require('./_ipc-electron-stub');

const { invoke, electronStub, handlers } = stub;
const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-cr-sys-'));
electronStub.app.getPath = (name) => (name === 'downloads' ? downloads : os.tmpdir());
const writes = [];
let clipText = 'clip text';
electronStub.clipboard = {
  readText: async () => clipText,
  read: async () => [],
  writeText: async (t) => writes.push(['text', t]),
  write: async (items) => writes.push(['rich', items]),
};
electronStub.ClipboardItem = class { constructor(parts) { this.parts = parts; } };
electronStub.nativeImage.createEmpty = () => ({ isEmpty: () => true });
electronStub.nativeImage.createFromDataURL = () => ({ toPNG: () => Buffer.from('PNG') });
const notes = [];
electronStub.Notification = class { constructor(o) { this.o = o; } show() { notes.push(this.o); } };
let picked = { canceled: true, filePaths: [] };
electronStub.dialog = { showOpenDialog: async () => picked };
electronStub.BrowserWindow.fromWebContents = () => null;

require('../../electron/main/ipc/system-handlers').registerSystemHandlers();
test.after(() => fs.rmSync(downloads, { recursive: true, force: true }));

const CHANNELS = ['visual-hub-capture', 'visual-hub-capture-page', 'pick-and-read-files', 'clipboard-read', 'clipboard-write', 'send-notification'];

test('registers the six system channels (and no screen-source channel)', () => {
  for (const ch of CHANNELS) assert.ok(handlers.has(ch), ch);
  assert.equal(handlers.has('get-screen-sources'), false);
});

function captureSender(zoom, { empty = false } = {}) {
  const s = { areas: [] };
  s.getZoomFactor = () => zoom;
  s.capturePage = async (area) => { s.areas.push(area); return { isEmpty: () => empty, toPNG: () => Buffer.from('PNGDATA') }; };
  return s;
}

test('visual-hub-capture: CSS px times the page zoom, x / y never below 0, PNG in Downloads', async () => {
  const s = captureSender(1.25);
  const r = await invoke('visual-hub-capture', { x: 10.4, y: -5, width: 100, height: 50 }, s);
  assert.deepEqual(s.areas[0], { x: 13, y: 0, width: 125, height: 63 });
  assert.equal(r.success, true);
  assert.equal(path.dirname(r.path), downloads);
  assert.match(path.basename(r.path), /^jarvis_visual_\d+\.png$/);
  assert.equal(fs.readFileSync(r.path, 'utf8'), 'PNGDATA');
  // A zoom of 0 counts as 1.
  const s2 = captureSender(0);
  await invoke('visual-hub-capture', { x: 1, y: 2, width: 3, height: 4 }, s2);
  assert.deepEqual(s2.areas[0], { x: 1, y: 2, width: 3, height: 4 });
});

test('visual-hub-capture: an empty area, an empty picture and bad input are replies', async () => {
  assert.deepEqual(await invoke('visual-hub-capture', { x: 0, y: 0, width: 0, height: 10 }, captureSender(1)), { success: false, error: 'invalid_area' });
  assert.deepEqual(await invoke('visual-hub-capture', { x: 0, y: 0, width: 10, height: 10 }, captureSender(1, { empty: true })), { success: false, error: 'empty_capture' });
  for (const bad of [undefined, { x: 0, y: 0, width: -1, height: 1 }, { x: 0, y: 0, width: 1, height: 100_001 }, { x: 'a', y: 0, width: 1, height: 1 }]) {
    const r = await invoke('visual-hub-capture', bad, captureSender(1));
    assert.equal(r.success, false);
    assert.equal(typeof r.error, 'string');
  }
});

test('visual-hub-capture-page: the HTML must be a non-empty string', async () => {
  for (const bad of [{ html: '' }, { html: 5 }, undefined, { html: 'x', width: 'wide' }]) {
    const r = await invoke('visual-hub-capture-page', bad);
    assert.equal(r.success, false);
    assert.equal(typeof r.error, 'string');
  }
});

test('clipboard-read: text, html and the picture (null when there is none)', async () => {
  assert.deepEqual(await invoke('clipboard-read'), { text: 'clip text', html: '', image: null });
});

test('clipboard-write: plain text alone; html or a picture as one rich entry', async () => {
  writes.length = 0;
  assert.deepEqual(await invoke('clipboard-write', { text: 'only text' }), { success: true });
  assert.deepEqual(await invoke('clipboard-write', { text: 't', html: '<b>t</b>' }), { success: true });
  assert.deepEqual(await invoke('clipboard-write', { image: 'data:image/png;base64,AAAA' }), { success: true });
  assert.deepEqual(await invoke('clipboard-write', {}), { success: true });
  assert.deepEqual(writes[0], ['text', 'only text']);
  assert.equal(writes[1][0], 'rich');
  assert.deepEqual(Object.keys(writes[1][1][0].parts).sort(), ['text/html', 'text/plain']);
  assert.deepEqual(Object.keys(writes[2][1][0].parts), ['image/png']);
  assert.equal(writes.length, 3, 'an empty write writes nothing');
  const bad = await invoke('clipboard-write', { image: 'data:text/html;base64,AAAA' });
  assert.equal(typeof bad.error, 'string');
  assert.equal(bad.success, undefined);
});

test('send-notification: default title, text cut for display, no icon unless the read policy allows it', async () => {
  notes.length = 0;
  assert.deepEqual(await invoke('send-notification', {}), { success: true });
  assert.equal(notes[0].title, 'Jarvis');
  assert.equal(notes[0].body, '');
  assert.equal(notes[0].icon, undefined);
  await invoke('send-notification', { title: 'T'.repeat(300), body: 'B'.repeat(5000) });
  assert.equal(notes[1].title.length, 256);
  assert.equal(notes[1].body.length, 4000);
  // App data and network paths are never used as an icon; the notice still shows.
  for (const icon of [path.join(os.homedir(), 'AppData', 'Roaming', 'x.png'), '\\\\server\\share\\x.png', 'relative.png']) {
    assert.deepEqual(await invoke('send-notification', { title: 'a', icon }), { success: true });
    assert.equal(notes.at(-1).icon, undefined, icon);
  }
  const bad = await invoke('send-notification', 'hello');
  assert.equal(typeof bad.error, 'string');
});

test('pick-and-read-files: a cancelled dialog gives an empty list', async () => {
  picked = { canceled: true, filePaths: ['C:\\x.png'] };
  assert.deepEqual(await invoke('pick-and-read-files', {}), []);
  picked = { canceled: false, filePaths: null };
  assert.deepEqual(await invoke('pick-and-read-files', undefined), []);
});

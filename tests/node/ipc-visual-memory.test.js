'use strict';
// visual-memory:* (electron/main/ipc/visual-memory-handlers.js): a picture file path must be a
// safe absolute local path (no UNC / device / ADS / traversal), base64 is size-capped, and the
// payload shape is checked before the service sees it.
const test = require('node:test');
const assert = require('node:assert');

const { invoke } = require('./_ipc-electron-stub');
const { registerVisualMemoryHandlers, imageArg, MAX_IMAGE_CHARS } = require('../../electron/main/ipc/visual-memory-handlers');

const WIN = process.platform === 'win32';
const winOnly = { skip: !WIN && 'Windows path syntax' };

const mainContents = { id: 'main' };
const svc = {
  calls: [],
  savePhoto(a) { this.calls.push(['savePhoto', a]); return { ok: true, text: 'saved' }; },
  thumbnail(rel, side) { this.calls.push(['thumbnail', rel, side]); return { ok: true }; },
  openPhoto(rel) { this.calls.push(['openPhoto', rel]); return { ok: true }; },
  updatePhoto(rel, patch) { this.calls.push(['updatePhoto', rel, patch]); return { ok: true }; },
  forgetPhoto(rel) { this.calls.push(['forgetPhoto', rel]); return { ok: true }; },
  identify(frames) { this.calls.push(['identify', frames]); return { ok: true }; },
  renameFace(name) { this.calls.push(['renameFace', name]); return { ok: false }; },
  status: () => ({ ok: true }),
};
registerVisualMemoryHandlers({
  getVisualMemoryService: () => svc,
  getMainWindow: () => ({ isDestroyed: () => false, webContents: mainContents }),
});
const call = (channel, args, sender = mainContents) => invoke(channel, args, sender);
const reset = () => { svc.calls = []; };

test('save: camera data URL, clipboard and a local file path pass through unchanged', winOnly, async () => {
  reset();
  await call('visual-memory:save', { image: { data: 'data:image/jpeg;base64,QUJD' }, title: 'Day 1', people: ['Ali'], source: 'camera' });
  await call('visual-memory:save', { image: { clipboard: true }, title: 't', source: 'clipboard' });
  await call('visual-memory:save', { image: { path: 'C:\\Users\\me\\Pictures\\cake.jpg' }, title: 't', source: 'attachment' });
  assert.strictEqual(svc.calls.length, 3);
  assert.deepStrictEqual(svc.calls[0][1].image, { data: 'data:image/jpeg;base64,QUJD' });
  assert.deepStrictEqual(svc.calls[0][1].people, ['Ali']);
  assert.deepStrictEqual(svc.calls[1][1].image, { clipboard: true });
  assert.deepStrictEqual(svc.calls[2][1].image, { path: 'C:\\Users\\me\\Pictures\\cake.jpg' });
});

test('save: UNC, device, ADS, traversal and relative picture paths are refused', winOnly, async () => {
  reset();
  for (const p of ['\\\\attacker\\share\\x.jpg', '//attacker/share/x.jpg', '\\\\?\\C:\\x.jpg', '\\\\.\\pipe\\x.png',
    'C:\\x.jpg:hidden', 'C:\\Users\\me\\..\\..\\Windows\\x.png', 'pictures\\x.jpg', 'C:\\temp\\aux.png']) {
    const r = await call('visual-memory:save', { image: { path: p }, title: 't' });
    assert.strictEqual(r.ok, false, p);
    assert.strictEqual(r.reason, 'bad_input', p);
    assert.match(r.text, /not usable/);
  }
  assert.deepStrictEqual(svc.calls, []);
});

test('save: oversized base64 through the channel', async () => {
  reset();
  const huge = 'A'.repeat(MAX_IMAGE_CHARS + 1);
  const r = await call('visual-memory:save', { image: { data: huge }, title: 't' });
  assert.deepStrictEqual([r.ok, r.reason], [false, 'bad_input']);
  assert.match(r.text, /too large/);
  assert.deepStrictEqual(svc.calls, []);
});

test('forbidden keys and non-object payloads are refused', async () => {
  reset();
  for (const args of [JSON.parse('{"__proto__":{"x":1},"path":"a.md"}'), { image: { constructor: 1 } }, 'path', 5, [1]]) {
    const r = await call('visual-memory:save', args);
    assert.strictEqual(r.reason, 'bad_input');
  }
  const r = await call('visual-memory:open', { path: 'x.md', prototype: 1 });
  assert.strictEqual(r.reason, 'bad_input');
  assert.deepStrictEqual(svc.calls, []);
});

test('album paths stay the old clipped strings; side is clamped', async () => {
  reset();
  await call('visual-memory:thumb', { path: '2026-12-01-cake.md', side: 5000 });
  await call('visual-memory:thumb', { path: 42, side: -1 });
  await call('visual-memory:open', { path: 'a'.repeat(600) });
  assert.deepStrictEqual(svc.calls[0], ['thumbnail', '2026-12-01-cake.md', 800]);
  assert.deepStrictEqual(svc.calls[1], ['thumbnail', '', undefined]);
  assert.strictEqual(svc.calls[2][1].length, 512);
});

test('face channels: main window only; frames shape kept', async () => {
  reset();
  const r = await call('visual-memory:face-rename', { name: 'Ali' }, { id: 'player' });
  assert.deepStrictEqual(r, { ok: false, reason: 'forbidden' });
  const emb = Array.from({ length: 128 }, () => 0.1);
  await call('visual-memory:face-identify', { frames: [[{ embedding: emb, clear: true }, { embedding: [1] }]] });
  assert.strictEqual(svc.calls[0][0], 'identify');
  assert.strictEqual(svc.calls[0][1][0].length, 1);
});

test('service errors never leak messages or stacks', async () => {
  reset();
  const orig = svc.openPhoto;
  svc.openPhoto = () => { const e = new Error('C:\\Users\\me\\secret'); e.code = 'EACCES'; throw e; };
  const r = await call('visual-memory:open', { path: 'x.md' });
  svc.openPhoto = orig;
  assert.deepStrictEqual(r, { ok: false, reason: 'error', text: 'EACCES' });
});

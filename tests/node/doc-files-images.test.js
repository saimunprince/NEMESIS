'use strict';
// B6 pictures: the chat card's preview / copy / open of a PNG Jarvis made (electron/services/doc-files.js,
// electron/main/ipc/docs-handlers.js), and the picture model saved in Settings reaching the engine
// (electron/services/voice-beta-manager.js imageModel -> payload images.model). No network, fake keys.
// Run: node --test tests/node/doc-files-images.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { checkDocPath, createDocFiles } = require('../../electron/services/doc-files');
const { registerDocs } = require('../../electron/main/ipc/docs-handlers');

// A real 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function setup() {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-pics-')));
  const documents = path.join(base, 'Documents');
  const images = path.join(documents, 'Jarvis', 'Images');
  fs.mkdirSync(images, { recursive: true });
  const put = (p, data = PNG) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); return p; };
  return { base, documents, images, put, done: () => fs.rmSync(base, { recursive: true, force: true }) };
}

test('checkDocPath: a PNG only inside Documents\\Jarvis\\Images', () => {
  const t = setup();
  try {
    const opts = { documentsDir: t.documents };
    const made = t.put(path.join(t.images, 'Logo idea.png'));
    assert.equal(checkDocPath(made, opts).ok, true);
    assert.deepEqual(checkDocPath(t.put(path.join(t.documents, 'Jarvis', 'loose.png')), opts), { ok: false, code: 'outside' });
    assert.deepEqual(checkDocPath(t.put(path.join(t.documents, 'holiday.png')), opts), { ok: false, code: 'outside' });
    assert.deepEqual(checkDocPath(t.put(path.join(t.documents, 'Jarvis', 'Images2', 'x.png')), opts), { ok: false, code: 'outside' });
    assert.deepEqual(checkDocPath(path.join(t.images, '..', '..', 'x.png'), opts), { ok: false, code: 'outside' });
    assert.deepEqual(checkDocPath(t.put(path.join(t.images, 'x.jpg')), opts), { ok: false, code: 'not_document' });
  } finally { t.done(); }
});

test('preview: a data URL of the PNG; refused while locked, for a fake PNG, outside, or too large', () => {
  const t = setup();
  try {
    let locked = false;
    const docs = createDocFiles({ getDocumentsDir: () => t.documents, openPath: async () => '', showItemInFolder() {}, isLocked: () => locked });
    const made = t.put(path.join(t.images, 'Fox.png'));
    const res = docs.preview(made);
    assert.equal(res.ok, true);
    assert.equal(res.dataUrl, `data:image/png;base64,${PNG.toString('base64')}`);
    assert.deepEqual(docs.preview(t.put(path.join(t.images, 'fake.png'), Buffer.from('<svg onload=alert(1)>'))), { ok: false, code: 'not_picture' });
    assert.deepEqual(docs.preview(t.put(path.join(t.documents, 'Jarvis', 'Report.docx'), 'x')), { ok: false, code: 'not_picture' });
    assert.deepEqual(docs.preview(path.join(t.images, 'gone.png')), { ok: false, code: 'missing' });
    assert.deepEqual(docs.preview(t.put(path.join(t.documents, 'mine.png'))), { ok: false, code: 'outside' });
    locked = true;
    assert.deepEqual(docs.preview(made), { ok: false, code: 'locked' });
    locked = false;
    const big = createDocFiles({ getDocumentsDir: () => t.documents, openPath: async () => '', showItemInFolder() {} });
    t.put(path.join(t.images, 'big.png'), Buffer.alloc(16 * 1024 * 1024));
    assert.deepEqual(big.preview(path.join(t.images, 'big.png')), { ok: false, code: 'too_large' });
  } finally { t.done(); }
});

test('copyImage: the checked path goes to the clipboard; locked / outside / no clipboard say so', async () => {
  const t = setup();
  try {
    const copied = [];
    let locked = false;
    let works = true;
    const docs = createDocFiles({
      getDocumentsDir: () => t.documents, openPath: async () => '', showItemInFolder() {}, isLocked: () => locked,
      copyImage: (p) => { copied.push(p); return works; },
    });
    const made = t.put(path.join(t.images, 'Fox.png'));
    assert.deepEqual(await docs.copyImage(made), { ok: true });
    assert.deepEqual(copied, [made]);
    works = false;
    assert.deepEqual(await docs.copyImage(made), { ok: false, code: 'copy_failed' });
    locked = true;
    assert.deepEqual(await docs.copyImage(made), { ok: false, code: 'locked' });
    locked = false;
    assert.deepEqual(await docs.copyImage(t.put(path.join(t.documents, 'mine.png'))), { ok: false, code: 'outside' });
    assert.equal(copied.length, 2);
    const throws = createDocFiles({ getDocumentsDir: () => t.documents, openPath: async () => '', showItemInFolder() {}, copyImage: async () => { throw new Error('no'); }, log: { warn() {} } });
    assert.deepEqual(await throws.copyImage(made), { ok: false, code: 'copy_failed' });
    const none = createDocFiles({ getDocumentsDir: () => t.documents, openPath: async () => '', showItemInFolder() {} });
    assert.deepEqual(await none.copyImage(made), { ok: false, code: 'not_allowed' });
  } finally { t.done(); }
});

test('registerDocs: docs:preview and docs:copy-image check their input', async () => {
  const t = setup();
  try {
    const handlers = new Map();
    const copied = [];
    registerDocs({
      ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
      getDocumentsDir: () => t.documents,
      openPath: async () => '',
      showItemInFolder() {},
      isLocked: () => false,
      copyImage: (p) => { copied.push(p); return true; },
      log: { warn() {} },
    });
    const made = t.put(path.join(t.images, 'Fox.png'));
    assert.equal((await handlers.get('docs:preview')({}, { path: made })).ok, true);
    assert.deepEqual(await handlers.get('docs:copy-image')({}, { path: made }), { ok: true });
    assert.deepEqual(await handlers.get('docs:copy-image')({}, { path: 7 }), { ok: false, code: 'bad_request' });
    assert.deepEqual(await handlers.get('docs:preview')({}, null), { ok: false, code: 'bad_request' });
    assert.deepEqual(copied, [made]);
  } finally { t.done(); }
});

test('Settings picture model: saved, checked, sent to the engine; cleared = catalogue default', () => {
  const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-imgmodel-'));
  try {
    const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'AIzaFAKE0000000000000000000000000000000' });
    assert.equal(mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk-ant-test' } }).ok, true);
    assert.equal(mgr.getConfig().imageModel, '');
    assert.deepEqual(mgr._enginePayload(mgr._read(), { id: 'jarvis', prompt: 'x' }).images, { model: '' });
    const saved = mgr.saveConfig({ imageModel: 'Some-Image-Model' });
    assert.equal(saved.imageModel, 'some-image-model');
    assert.deepEqual(mgr._enginePayload(mgr._read(), { id: 'jarvis', prompt: 'x' }).images, { model: 'some-image-model' });
    for (const bad of ['../x', 'a b', 5, null, 'x'.repeat(100)]) {
      assert.deepEqual(mgr.saveConfig({ imageModel: bad }), { ok: false, code: 'bad_image_model' }, String(bad));
    }
    assert.equal(mgr.saveConfig({ imageModel: '' }).imageModel, '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

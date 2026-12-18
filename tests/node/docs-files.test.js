'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { checkDocPath, createDocFiles } = require('../../electron/services/doc-files');
const { registerDocs } = require('../../electron/main/ipc/docs-handlers');

function setup() {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-docs-')));
  const documents = path.join(base, 'Documents');
  const jarvis = path.join(documents, 'Jarvis');
  fs.mkdirSync(jarvis, { recursive: true });
  const put = (p, text = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; };
  return { base, documents, jarvis, put, done: () => fs.rmSync(base, { recursive: true, force: true }) };
}

test('checkDocPath: a made file inside Documents\\Jarvis passes, with its size', () => {
  const t = setup();
  try {
    const file = t.put(path.join(t.jarvis, 'Report.docx'), 'hello');
    const res = checkDocPath(file, { documentsDir: t.documents });
    assert.deepEqual(res, { ok: true, path: file, size: 5 });
    const nested = t.put(path.join(t.jarvis, 'old', 'Deck (2).pptx'));
    assert.equal(checkDocPath(nested, { documentsDir: t.documents }).ok, true);
  } finally { t.done(); }
});

test('checkDocPath: everything else is refused', () => {
  const t = setup();
  try {
    const opts = { documentsDir: t.documents };
    const elsewhere = t.put(path.join(t.documents, 'Mine.docx'));
    const exe = t.put(path.join(t.jarvis, 'run.exe'));
    const sibling = t.put(path.join(t.documents, 'Jarvis Data', 'a.xlsx'));
    assert.deepEqual(checkDocPath(elsewhere, opts), { ok: false, code: 'outside' });
    assert.deepEqual(checkDocPath(sibling, opts), { ok: false, code: 'outside' });
    assert.deepEqual(checkDocPath(path.join(t.jarvis, '..', 'Mine.docx'), opts), { ok: false, code: 'outside' });
    assert.deepEqual(checkDocPath(exe, opts), { ok: false, code: 'not_document' });
    assert.deepEqual(checkDocPath(path.join(t.jarvis, 'gone.xlsx'), opts), { ok: false, code: 'missing' });
    assert.deepEqual(checkDocPath('Report.docx', opts), { ok: false, code: 'bad_path' });
    assert.deepEqual(checkDocPath('', opts), { ok: false, code: 'bad_path' });
    assert.deepEqual(checkDocPath(null, opts), { ok: false, code: 'bad_path' });
    assert.deepEqual(checkDocPath(path.join(t.jarvis, 'x'.repeat(1100) + '.docx'), opts), { ok: false, code: 'bad_path' });
    assert.deepEqual(checkDocPath(path.join(t.jarvis, 'a.docx'), { documentsDir: '' }), { ok: false, code: 'outside' });
    fs.mkdirSync(path.join(t.jarvis, 'folder.docx'));
    assert.deepEqual(checkDocPath(path.join(t.jarvis, 'folder.docx'), opts), { ok: false, code: 'not_document' });
  } finally { t.done(); }
});

test('checkDocPath: Windows-only path tricks are refused', { skip: process.platform !== 'win32' }, () => {
  const t = setup();
  try {
    const opts = { documentsDir: t.documents };
    assert.equal(checkDocPath('\\\\server\\share\\Jarvis\\a.docx', opts).code, 'bad_path');
    assert.equal(checkDocPath(path.join(t.jarvis, 'a.docx:evil'), opts).ok, false);
    assert.equal(checkDocPath(path.join(t.jarvis, 'CON.docx'), opts).code, 'bad_path');
    const file = t.put(path.join(t.jarvis, 'Case.XLSX'));
    assert.equal(checkDocPath(file.toLowerCase(), opts).ok, true);
  } finally { t.done(); }
});

test('checkDocPath: a link inside the folder that leads out is refused', () => {
  const t = setup();
  try {
    const outside = t.put(path.join(t.base, 'secret', 'a.docx'));
    const link = path.join(t.jarvis, 'linked');
    try {
      fs.symlinkSync(path.dirname(outside), link, process.platform === 'win32' ? 'junction' : 'dir');
    } catch {
      return; // no right to make links here
    }
    assert.deepEqual(checkDocPath(path.join(link, 'a.docx'), { documentsDir: t.documents }), { ok: false, code: 'outside' });
  } finally { t.done(); }
});

test('createDocFiles: open / reveal / stat use the checked path; locked = nothing opens', async () => {
  const t = setup();
  try {
    const file = t.put(path.join(t.jarvis, 'Budget.xlsx'), 'abc');
    const opened = [];
    const shown = [];
    let locked = false;
    const docs = createDocFiles({
      getDocumentsDir: () => t.documents,
      openPath: async (p) => { opened.push(p); return ''; },
      showItemInFolder: (p) => shown.push(p),
      isLocked: () => locked,
      log: { warn() {} },
    });
    assert.equal(docs.folder(), t.jarvis);
    assert.deepEqual(await docs.open(file), { ok: true });
    assert.deepEqual(docs.reveal(file), { ok: true });
    assert.deepEqual(opened, [file]);
    assert.deepEqual(shown, [file]);
    assert.deepEqual(docs.stat(file), { ok: true, exists: true, size: 3 });
    assert.deepEqual(docs.stat(path.join(t.jarvis, 'gone.docx')), { ok: true, exists: false, size: 0 });
    assert.deepEqual(docs.stat(path.join(t.documents, 'x.docx')), { ok: false, code: 'outside' });
    assert.deepEqual(await docs.open(path.join(t.documents, 'x.docx')), { ok: false, code: 'outside' });
    locked = true;
    assert.deepEqual(await docs.open(file), { ok: false, code: 'locked' });
    assert.deepEqual(docs.reveal(file), { ok: false, code: 'locked' });
    assert.equal(opened.length, 1);
    assert.equal(shown.length, 1);
  } finally { t.done(); }
});

test('createDocFiles: a failed open says so', async () => {
  const t = setup();
  try {
    const file = t.put(path.join(t.jarvis, 'Deck.pptx'));
    const docs = createDocFiles({ getDocumentsDir: () => t.documents, openPath: async () => 'No app is associated', showItemInFolder() {}, log: { warn() {} } });
    assert.deepEqual(await docs.open(file), { ok: false, code: 'open_failed', message: 'No app is associated' });
  } finally { t.done(); }
});

test('registerDocs: five channels, input checked before anything runs', async () => {
  const t = setup();
  try {
    const file = t.put(path.join(t.jarvis, 'Notes.docx'));
    const handlers = new Map();
    const opened = [];
    registerDocs({
      ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
      getDocumentsDir: () => t.documents,
      openPath: async (p) => { opened.push(p); return ''; },
      showItemInFolder() {},
      isLocked: () => false,
      log: { warn() {} },
    });
    assert.deepEqual([...handlers.keys()].sort(), ['docs:copy-image', 'docs:open', 'docs:preview', 'docs:reveal', 'docs:stat']);
    assert.deepEqual(await handlers.get('docs:open')({}, { path: file }), { ok: true });
    assert.deepEqual(await handlers.get('docs:open')({}, null), { ok: false, code: 'bad_request' });
    assert.deepEqual(await handlers.get('docs:open')({}, { path: 42 }), { ok: false, code: 'bad_request' });
    assert.deepEqual(await handlers.get('docs:reveal')({}, { path: '' }), { ok: false, code: 'bad_request' });
    assert.deepEqual(await handlers.get('docs:stat')({}, { path: file }), { ok: true, exists: true, size: 1 });
    assert.deepEqual(opened, [file]);
  } finally { t.done(); }
});

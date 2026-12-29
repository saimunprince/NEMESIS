'use strict';
// Main-side messages were English only (FEATURES_A open item 4). The album's refusals now leave main
// with a code as well as their sentence; the page has English and Bangla words for every code.
// Run: node --test tests/node/visual-memory-codes.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { handlers } = require('./_ipc-electron-stub');
const { registerVisualMemoryHandlers } = require('../../electron/main/ipc/visual-memory-handlers');
const { codeOf, withCode, CODES } = require('../../electron/services/visual-memory/codes');
const { SAY } = require('../../electron/services/visual-memory/service');
const { TEXT } = require('../../electron/services/visual-memory/photos');

test('every album refusal sentence has a code', () => {
  for (const sentence of [...Object.values(SAY), ...Object.values(TEXT)]) assert.ok(codeOf(sentence), sentence);
  assert.equal(codeOf('Some other text'), '');
  assert.equal(codeOf(undefined), '');
});

test('withCode adds the code to a refusal and leaves the rest alone', () => {
  assert.deepEqual(withCode({ ok: false, text: SAY.emptyClipboard }), { ok: false, text: SAY.emptyClipboard, code: 'emptyClipboard' });
  assert.deepEqual(withCode({ ok: false, text: 'unknown words' }), { ok: false, text: 'unknown words' });
  assert.deepEqual(withCode({ ok: true, text: 'Saved.' }), { ok: true, text: 'Saved.' });
  assert.deepEqual(withCode({ ok: false, reason: 'error' }), { ok: false, reason: 'error' });
  assert.equal(withCode(null), null);
});

test('the IPC answer carries the code', async () => {
  const main = { id: 'main' };
  const svc = { openPhoto: () => ({ ok: false, text: TEXT.gone }), listPhotos: () => ({ ok: true, photos: [] }) };
  registerVisualMemoryHandlers({ getVisualMemoryService: () => svc, getMainWindow: () => ({ isDestroyed: () => false, webContents: main }) });
  const open = await handlers.get('visual-memory:open')({ sender: main }, { path: 'a/b.md' });
  assert.deepEqual(open, { ok: false, text: TEXT.gone, code: 'gone' });
  assert.deepEqual(await handlers.get('visual-memory:photos')({ sender: main }, undefined), { ok: true, photos: [] });
});

test('the page has English and Bangla words for every code', () => {
  for (const file of ['en.ts', 'bn.ts']) {
    const table = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'i18n', file), 'utf8');
    for (const code of CODES) assert.ok(table.includes(`'photos.err.${code}':`), `${file}: photos.err.${code}`);
  }
});

test('the stored face caption does not carry the factory name', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'services', 'visual-memory', 'service.js'), 'utf8');
  assert.ok(!/captured by the webcam so Jarvis/.test(src));
});

'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { isInside } = require('../../electron/services/path-guard');

const root = path.resolve('/app/dist');

test('isInside: files under the root', () => {
  assert.equal(isInside(root, path.join(root, 'index.html')), true);
  assert.equal(isInside(root, path.join(root, 'assets', 'a.js')), true);
  assert.equal(isInside(root, root), true);
});

test('isInside: a sibling folder that shares the prefix is outside (dist vs dist-src)', () => {
  assert.equal(isInside(root, path.resolve('/app/dist-src/index.deob.js')), false);
  assert.equal(isInside(root, path.join(root, '..', 'dist-src', 'x.js')), false);
});

test('isInside: traversal and odd input', () => {
  assert.equal(isInside(root, path.join(root, '..', '..', 'Windows', 'win.ini')), false);
  assert.equal(isInside(root, path.join(root, 'a\0b')), false);
  assert.equal(isInside(root, ''), false);
  assert.equal(isInside('', path.join(root, 'x')), false);
  assert.equal(isInside(root, null), false);
});

test('isInside: Windows paths compare without case', { skip: process.platform !== 'win32' }, () => {
  assert.equal(isInside('C:\\App\\Dist', 'c:\\app\\dist\\index.html'), true);
  assert.equal(isInside('C:\\App\\Dist', 'D:\\app\\dist\\index.html'), false);
});

test('static server: /%2e%2e/dist-src/ is refused', async () => {
  // Reproduce the static server's own path steps on the reported request.
  const decoded = decodeURIComponent('/%2e%2e/dist-src/index-jctDx1f9.deob.js');
  const filePath = path.join(root, decoded);
  assert.equal(filePath.startsWith(root), true, 'the old check let this through');
  assert.equal(isInside(root, filePath), false);
});

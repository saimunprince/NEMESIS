'use strict';
// Clean-room black-box tests for electron/services/file-content-search.js (docs/cleanroom/extras.md, section 4).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { listFiles, LIMITS } = require('../../electron/services/file-content-search');

const dirs = [];
function tree(spec) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-cr-walk-'));
  dirs.push(root);
  for (const rel of spec) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, 'x');
  }
  return root;
}
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const names = (res, root) => res.files.map((f) => path.relative(root, f.path).split(path.sep).join('/')).sort();

test('LIMITS: depth 5, at most 5000 files', () => {
  assert.deepEqual(LIMITS, { maxDepth: 5, maxFilesScanned: 5000 });
});

test('lists files with the wanted extensions (any case), with size and mtime; reads no content', () => {
  const root = tree(['a.pdf', 'b.TXT', 'c.png', 'sub/d.txt']);
  const res = listFiles({ basePath: root, exts: ['.txt', '.PDF'] });
  assert.deepEqual(names(res, root), ['a.pdf', 'b.TXT', 'sub/d.txt']);
  assert.equal(res.truncated, false);
  for (const f of res.files) {
    assert.equal(f.size, 1);
    assert.equal(typeof f.mtimeMs, 'number');
    assert.ok(path.isAbsolute(f.path));
  }
});

test('skips dot entries, node_modules and __pycache__', () => {
  const root = tree(['.hidden/a.txt', '.b.txt', 'node_modules/p/c.txt', '__pycache__/d.txt', 'ok/e.txt']);
  assert.deepEqual(names(listFiles({ basePath: root, exts: ['.txt'] }), root), ['ok/e.txt']);
});

test('every file goes through isReadable; refused files are left out', () => {
  const root = tree(['keep.txt', '.env.txt', 'secret.txt']);
  const asked = [];
  const res = listFiles({ basePath: root, exts: ['.txt'], isReadable: (p) => { asked.push(path.basename(p)); return !p.endsWith('secret.txt'); } });
  assert.deepEqual(names(res, root), ['keep.txt']);
  assert.deepEqual(asked.sort(), ['keep.txt', 'secret.txt'], 'dot files are skipped before the policy is asked');
});

test('depth: the base folder is depth 0; folders deeper than maxDepth are not entered', () => {
  const root = tree(['l0.txt', 'a/l1.txt', 'a/b/l2.txt', 'a/b/c/l3.txt']);
  assert.deepEqual(names(listFiles({ basePath: root, exts: ['.txt'], maxDepth: 1 }), root), ['a/l1.txt', 'l0.txt']);
  assert.deepEqual(names(listFiles({ basePath: root, exts: ['.txt'], maxDepth: 0 }), root), ['l0.txt']);
});

test('maxFiles caps the list and sets truncated', () => {
  const root = tree(['1.txt', '2.txt', '3.txt', '4.txt']);
  const res = listFiles({ basePath: root, exts: ['.txt'], maxFiles: 2 });
  assert.equal(res.files.length, 2);
  assert.equal(res.truncated, true);
});

test('shouldStop ends the walk early and sets truncated', () => {
  const root = tree(['1.txt', '2.txt', '3.txt']);
  let n = 0;
  const res = listFiles({ basePath: root, exts: ['.txt'], shouldStop: () => ++n > 1 });
  assert.equal(res.truncated, true);
  assert.ok(res.files.length < 3);
});

test('a missing or unreadable base folder gives an empty list, never throws', () => {
  assert.deepEqual(listFiles({ basePath: path.join(os.tmpdir(), 'jarvis-cr-walk-none-' + process.pid), exts: ['.txt'] }), { files: [], truncated: false });
  assert.deepEqual(listFiles({ basePath: tree(['a.txt']), exts: [] }), { files: [], truncated: false }, 'no extensions wanted, nothing listed');
});

test('symlinks and junctions are not followed', (t) => {
  const outside = tree(['out.txt']);
  const root = tree(['in.txt']);
  try {
    fs.symlinkSync(outside, path.join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch {
    t.skip('cannot create a link here');
    return;
  }
  assert.deepEqual(names(listFiles({ basePath: root, exts: ['.txt'] }), root), ['in.txt']);
});

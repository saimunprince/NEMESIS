'use strict';
// tools/build-linux.js: the Linux package build keeps its temporary files on the disk, not in a
// small in-memory /tmp (the deb step failed there with "Disk quota exceeded", 16 Dec 2026).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { tempDir } = require('../../tools/build-linux');

test('temporary files go to release/.tmp, unless the builder asks to keep its own TMPDIR', () => {
  assert.equal(tempDir({}, '/repo'), path.join('/repo', 'release', '.tmp'));
  assert.equal(tempDir({ TMPDIR: '/tmp' }, '/repo'), path.join('/repo', 'release', '.tmp'), 'a small /tmp is not used by default');
  assert.equal(tempDir({ TMPDIR: '/big/scratch', JARVIS_KEEP_TMPDIR: '1' }, '/repo'), '/big/scratch');
});

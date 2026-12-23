'use strict';
// DUP-04 (CODE_CLEANUP_REPORT): the MCP connector's process-tree kill on Windows is the app's one
// (computer-runtime.js killProcessTree), not a second copy of the taskkill call.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

test('stdio.js has no taskkill of its own; it calls the shared killProcessTree', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../electron/services/mcp/stdio.js'), 'utf8');
  assert.doesNotMatch(src, /execFile\(\s*'taskkill'/);
  assert.match(src, /require\('\.\.\/computer-runtime'\)\.killProcessTree\(child\.pid\)/);
  assert.match(src, /SIGKILL/, 'the POSIX path stays SIGTERM then SIGKILL');
});

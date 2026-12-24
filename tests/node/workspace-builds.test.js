'use strict';
// Production readiness housekeeping: every package allowed to run install scripts
// (pnpm-workspace.yaml allowBuilds) is really a dependency in the lock file. A stale entry would
// silently allow scripts for a package if it ever came back as a dependency of a dependency.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');

test('allowBuilds names only packages that are in pnpm-lock.yaml', () => {
  const yaml = fs.readFileSync(path.join(root, 'pnpm-workspace.yaml'), 'utf8');
  const lock = fs.readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8');
  const block = yaml.split(/\r?\n/);
  const start = block.findIndex((l) => /^allowBuilds:\s*$/.test(l));
  assert.ok(start >= 0, 'allowBuilds block');
  const names = [];
  for (const line of block.slice(start + 1)) {
    const m = /^\s+'?([@\w./-]+)'?:\s*true\s*$/.exec(line);
    if (!m) break;
    names.push(m[1]);
  }
  assert.ok(names.length > 0);
  const stale = names.filter((n) => !lock.includes(`${n}@`));
  assert.deepEqual(stale, []);
});

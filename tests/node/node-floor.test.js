'use strict';
// Version 1: Node 24 is the stated minimum. On Node 22, 18 Node tests in three files end as "cancelled"
// (2 Jan 2027), and CI runs Node 24 only, so 24 is the version this tree is known to work on.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

test('package.json, the README and CI name the same Node version', () => {
  const floor = /^>=(\d+)$/.exec(JSON.parse(read('package.json')).engines.node);
  assert.ok(floor, 'engines.node is ">=N"');
  const major = Number(floor[1]);
  assert.equal(major, 24);

  const readme = read('README.md');
  const named = [...readme.matchAll(/\bNode (\d+)(?: or newer|\+)/g)].map((m) => Number(m[1]));
  assert.ok(named.length >= 2, 'the README says which Node is needed, for Windows and for Linux');
  assert.deepEqual([...new Set(named)], [major]);

  const ci = read('.github', 'workflows', 'ci.yml');
  const used = [...ci.matchAll(/node-version: (\S+)/g)].map((m) => Number(m[1]));
  assert.ok(used.length > 0);
  assert.deepEqual([...new Set(used)], [major], 'every CI job runs the stated version');
});

test('this run is on a Node the tree says it supports', () => {
  assert.ok(Number(process.versions.node.split('.')[0]) >= 24, `Node ${process.versions.node}`);
});

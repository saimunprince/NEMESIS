'use strict';
// BL-03 (production readiness): the wake-word listener is stopped with a tree kill through the
// platform layer, because a venv python.exe is only a launcher for the real interpreter.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { stopWakeChild } = require('../../electron/services/wake-stop');

test('the whole process tree is ended, the restart timer is cleared, the child is forgotten', () => {
  const kills = [];
  let plain = 0;
  const timer = setTimeout(() => { throw new Error('restart must not run'); }, 50);
  const wake = { timer, child: { pid: 4321, kill: () => { plain += 1; } } };
  stopWakeChild(wake, { killTree: (pid, opts) => { kills.push([pid, opts]); return true; } });
  assert.deepEqual(kills, [[4321, { sync: false }]]);
  assert.equal(plain, 0);
  assert.equal(wake.child, null);
  assert.equal(wake.timer, null);
});

test('on quit the tree kill is synchronous', () => {
  const kills = [];
  const wake = { timer: null, child: { pid: 7, kill() {} } };
  stopWakeChild(wake, { killTree: (pid, opts) => { kills.push([pid, opts]); return true; }, sync: true });
  assert.deepEqual(kills, [[7, { sync: true }]]);
});

test('a tree kill that could not be sent falls back to the plain kill; nothing throws', () => {
  let plain = 0;
  const wake = { timer: null, child: { pid: 9, kill: () => { plain += 1; } } };
  stopWakeChild(wake, { killTree: () => false });
  assert.equal(plain, 1);
  const throwing = { timer: null, child: { pid: 10, kill: () => { throw new Error('gone'); } } };
  assert.doesNotThrow(() => stopWakeChild(throwing, { killTree: () => { throw new Error('no taskkill'); } }));
  assert.equal(throwing.child, null);
  // No child, no pid: nothing to do.
  assert.doesNotThrow(() => stopWakeChild({ timer: null, child: null }, { killTree: () => assert.fail('not called') }));
});

test('the platform layer offers the tree kill, and main stops the wake word through it', () => {
  const plat = require('../../electron/platform/process-tree');
  assert.equal(typeof plat.killProcessTree, 'function');
  const main = fs.readFileSync(path.join(__dirname, '../../electron/main.js'), 'utf8');
  const body = main.slice(main.indexOf('function stopWakeWord('), main.indexOf('function startWakeWord('));
  assert.match(body, /stopWakeChild\(wake, \{ killTree: require\('\.\/platform\/process-tree'\)\.killProcessTree/);
  assert.doesNotMatch(body, /child\.kill\(\)/);
});

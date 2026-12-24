'use strict';
// Clean-room black-box tests for electron/services/computer-runtime.js (docs/cleanroom/services-b.md, section 4).
// Windows path with a fake child_process: nothing is killed for real.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

Object.defineProperty(process, 'platform', { value: 'win32' });
const calls = [];
let throwOn = null;
const realLoad = Module._load;
Module._load = function load(request, parent, ...rest) {
  if (request === 'child_process' && parent?.filename?.endsWith('computer-runtime.js')) {
    return {
      execFileSync: (file, args, opts) => { calls.push({ how: 'sync', file, args, opts }); if (throwOn === 'sync') throw new Error('not found'); return Buffer.alloc(0); },
      spawn: (file, args, opts) => {
        calls.push({ how: 'async', file, args, opts });
        if (throwOn === 'async') throw new Error('spawn failed');
        return { on: (ev, fn) => { calls.push({ how: 'listener', ev, fn }); } };
      },
    };
  }
  return realLoad.call(this, request, parent, ...rest);
};
const cr = require('../../electron/services/computer-runtime');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-sb-comprt-'));
test.after(() => { Module._load = realLoad; fs.rmSync(root, { recursive: true, force: true }); });

test('exports', () => {
  assert.deepEqual(Object.keys(cr).sort(), ['killProcessTree', 'resolveLaunch', 'resolveOverlayScript']);
  const script = cr.resolveOverlayScript();
  assert.ok(script === null || script.endsWith(path.join('jarvis-computer', 'overlay_hud.py')));
});

test('JARVIS_COMPUTER_PYTHON that exists is used as is', () => {
  const fake = path.join(root, 'py.exe');
  fs.writeFileSync(fake, '');
  const old = process.env.JARVIS_COMPUTER_PYTHON;
  process.env.JARVIS_COMPUTER_PYTHON = fake;
  try {
    assert.deepEqual(cr.resolveLaunch(), { python: fake, env: {}, mode: 'override', problem: null });
    process.env.JARVIS_COMPUTER_PYTHON = path.join(root, 'missing.exe');
    const r = cr.resolveLaunch();
    assert.notEqual(r.mode, 'override');
    if (!r.python) assert.equal(typeof r.problem, 'string');
  } finally {
    if (old === undefined) delete process.env.JARVIS_COMPUTER_PYTHON; else process.env.JARVIS_COMPUTER_PYTHON = old;
  }
});

test('killProcessTree on Windows: taskkill over the whole tree, async by default, sync on quit', () => {
  calls.length = 0;
  assert.equal(cr.killProcessTree(0), false);
  assert.equal(cr.killProcessTree(null), false);
  assert.equal(calls.length, 0);

  assert.equal(cr.killProcessTree(4321), true);
  const spawned = calls.find((c) => c.how === 'async');
  assert.equal(spawned.file, 'taskkill');
  assert.deepEqual(spawned.args, ['/PID', '4321', '/T', '/F']);
  assert.equal(spawned.opts.stdio, 'ignore');
  assert.equal(spawned.opts.windowsHide, true);
  const listener = calls.find((c) => c.how === 'listener');
  assert.equal(listener.ev, 'error', 'a spawn error is swallowed');
  assert.doesNotThrow(() => listener.fn(new Error('gone')));

  calls.length = 0;
  assert.equal(cr.killProcessTree(99, { sync: true }), true);
  assert.equal(calls[0].how, 'sync');
  assert.deepEqual(calls[0].args, ['/PID', '99', '/T', '/F']);
  assert.equal(calls[0].opts.timeout, 5000);
  assert.equal(calls[0].opts.windowsHide, true);
});

test('killProcessTree answers false when the kill itself throws (the process is usually gone)', () => {
  throwOn = 'sync';
  try { assert.equal(cr.killProcessTree(5, { sync: true }), false); } finally { throwOn = null; }
  throwOn = 'async';
  try { assert.equal(cr.killProcessTree(5), false); } finally { throwOn = null; }
});

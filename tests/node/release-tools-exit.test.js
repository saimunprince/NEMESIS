'use strict';
// Release tools fail loudly: check-native when Electron crashes or cannot run, prepare-dist with its
// "run pnpm engines:setup" message (not a stack trace) on a tree without the runtimes.
// Run: node --test tests/node/release-tools-exit.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TOOLS = path.join(__dirname, '..', '..', 'tools');

/** Runs tools/check-native.js with require('electron') answering `binary`. */
function checkNative(binary) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-native-'));
  const preload = path.join(dir, 'fake-electron.js');
  fs.writeFileSync(preload, `
    const Module = require('module');
    const load = Module._load;
    Module._load = function (request, ...rest) { return request === 'electron' ? ${JSON.stringify(binary)} : load.call(this, request, ...rest); };
  `);
  const r = spawnSync(process.execPath, ['-r', preload, path.join(TOOLS, 'check-native.js')], { encoding: 'utf8' });
  fs.rmSync(dir, { recursive: true, force: true });
  return r;
}

test('check-native fails when Electron cannot be started', () => {
  const r = checkNative(path.join(os.tmpdir(), 'no-such-electron-binary'));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /could not run Electron/);
});

test('check-native fails when Electron crashes', { skip: process.platform === 'win32' && 'needs a POSIX shell' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-crash-'));
  const crash = path.join(dir, 'electron');
  fs.writeFileSync(crash, '#!/bin/sh\nkill -SEGV $$\n', { mode: 0o755 });
  const r = checkNative(crash);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /crashed .*SIGSEGV/);
});

test('check-native passes on the probe\'s own exit code', { skip: process.platform === 'win32' && 'needs a POSIX shell' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-ok-'));
  const bin = path.join(dir, 'electron');
  fs.writeFileSync(bin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  assert.equal(checkNative(bin).status, 0);
  fs.writeFileSync(bin, '#!/bin/sh\nexit 3\n', { mode: 0o755 });
  assert.equal(checkNative(bin).status, 3);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('prepare-dist on a tree without the runtimes says what to run', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-dist-'));
  fs.mkdirSync(path.join(root, 'tools'));
  fs.mkdirSync(path.join(root, 'electron'));
  fs.copyFileSync(path.join(TOOLS, 'prepare-dist.js'), path.join(root, 'tools', 'prepare-dist.js'));
  fs.writeFileSync(path.join(root, 'electron', 'platform.js'), "module.exports = { current: () => ({ os: 'linux' }) };\n");
  const r = spawnSync(process.execPath, [path.join(root, 'tools', 'prepare-dist.js')], { encoding: 'utf8' });
  fs.rmSync(root, { recursive: true, force: true });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /missing: .*pnpm engines:setup/);
  assert.doesNotMatch(r.stderr, /ENOENT/);
});

'use strict';
// Clean-room black-box tests for electron/platform/adapters/macos/windows.js (docs/cleanroom/extras.md,
// section 1). child_process.exec is replaced before the module loads; nothing is run.
const test = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('child_process');

const MODULE = require.resolve('../../electron/platform/adapters/macos/windows');

function load(answer) {
  const calls = [];
  const original = childProcess.exec;
  childProcess.exec = (command, options, cb) => {
    calls.push({ command, options });
    const out = answer(command);
    setImmediate(() => (out instanceof Error ? cb(out, '', '') : cb(null, out, '')));
  };
  delete require.cache[MODULE];
  let mod;
  try {
    mod = require(MODULE);
  } finally {
    childProcess.exec = original;
  }
  return { mod, calls };
}

test('exports macGetActiveWindow only', () => {
  const { mod } = load(() => '');
  assert.deepEqual(Object.keys(mod), ['macGetActiveWindow']);
});

test('asks System Events through osascript, with a timeout, and parses the seven fields', async () => {
  const { mod, calls } = load(() => 'Safari||Apple – Start||4242||10||20||1280||800\n');
  const w = await mod.macGetActiveWindow();
  assert.deepEqual(w, { title: 'Apple – Start', processName: 'Safari', pid: 4242, x: 10, y: 20, width: 1280, height: 800 });
  assert.equal(calls.length, 1);
  assert.match(calls[0].command, /^osascript -e '/);
  assert.match(calls[0].command, /System Events/);
  assert.match(calls[0].command, /frontmost/);
  assert.equal(calls[0].options.timeout, 10000);
});

test('the script is passed as one single-quoted argument (no stray quote)', async () => {
  const { mod, calls } = load(() => 'a||b||1||0||0||0||0');
  await mod.macGetActiveWindow();
  const cmd = calls[0].command;
  assert.ok(cmd.endsWith("'"));
  // Inside the argument a single quote can only appear as the '\'' sequence.
  const body = cmd.slice("osascript -e '".length, -1);
  assert.ok(!/'(?!\\'')/.test(body.replace(/'\\''/g, '')), 'no unescaped single quote inside');
});

test('no window title: the app name is the title; missing numbers are 0', async () => {
  const { mod } = load(() => 'Finder||||abc||||||||');
  const w = await mod.macGetActiveWindow();
  assert.deepEqual(w, { title: 'Finder', processName: 'Finder', pid: 0, x: 0, y: 0, width: 0, height: 0 });
});

test('a failing osascript (no Accessibility permission) rejects', async () => {
  const { mod } = load(() => new Error('execution error: not allowed assistive access'));
  await assert.rejects(mod.macGetActiveWindow(), /assistive/);
});

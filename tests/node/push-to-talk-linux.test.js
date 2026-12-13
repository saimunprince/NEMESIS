'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawn } = require('child_process');
const { xdgTrigger, DEFAULT_SHORTCUT, FALLBACK_SHORTCUT } = require('../../electron/services/push-to-talk-keys');

test('push-to-talk: shortcuts in the portal spelling', () => {
  assert.strictEqual(xdgTrigger(DEFAULT_SHORTCUT), 'grave');
  assert.strictEqual(xdgTrigger(FALLBACK_SHORTCUT), 'CTRL+space');
  assert.strictEqual(xdgTrigger({ code: 'KeyJ', mods: ['ctrl', 'alt'] }), 'CTRL+ALT+j');
  assert.strictEqual(xdgTrigger({ code: 'F9', mods: ['shift'] }), 'SHIFT+F9');
  assert.strictEqual(xdgTrigger({ code: 'Digit5', mods: ['win'] }), 'LOGO+5');
  assert.strictEqual(xdgTrigger({ code: 'IntlBackslash', mods: [] }), '');
});

test('push-to-talk: the Linux helper command has no shell and carries the trigger', () => {
  const Module = require('module');
  const realLoad = Module._load;
  Module._load = function load(request, parent, ...rest) {
    if (request === 'electron') return { ipcMain: { handle() {}, on() {} }, BrowserWindow: class {}, app: { getPath: () => '' } };
    return realLoad.call(this, request, parent, ...rest);
  };
  let ptt;
  try { ptt = require('../../electron/services/push-to-talk'); } finally { Module._load = realLoad; }
  assert.strictEqual(ptt.supportedPlatform('linux'), true);
  assert.strictEqual(ptt.supportedPlatform('win32'), true);
  assert.strictEqual(ptt.supportedPlatform('darwin'), false);
  const cmd = ptt.linuxHelperCommand({ code: 'Space', mods: ['ctrl'] }, { pid: 42, script: '/x/portal_shortcut.py' });
  assert.deepStrictEqual(cmd, { command: '/usr/bin/python3', args: ['-I', '/x/portal_shortcut.py', '--trigger', 'CTRL+space', '--parent-pid', '42'] });
  assert.deepStrictEqual(ptt.linuxHelperCommand({ code: 'IntlBackslash', mods: [] }, { pid: 1, script: '/x' }).args, ['-I', '/x', '--parent-pid', '1']);
});

test('push-to-talk: the helper file is valid Python and answers in the helper protocol when there is no desktop', { skip: process.platform !== 'linux' }, async () => {
  const script = path.join(__dirname, '..', '..', 'jarvis-computer', 'portal_shortcut.py');
  // No session bus: the helper must say so in one "ready" line and exit, never hang.
  const env = { PATH: process.env.PATH, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent/bus' };
  const out = await new Promise((resolve) => {
    const child = spawn('/usr/bin/python3', ['-I', script, '--trigger', 'CTRL+space'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let text = '';
    child.stdout.on('data', (c) => { text += c; });
    child.on('error', () => resolve(null));
    child.on('exit', (code) => resolve({ code, text }));
    setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, 15000).unref();
  });
  if (out === null) return; // no system Python on this machine
  const first = JSON.parse(out.text.trim().split('\n')[0]);
  assert.strictEqual(first.ev, 'ready');
  assert.strictEqual(first.ok, 0);
  assert.strictEqual(out.code, 1);
});

'use strict';
// EL-16: the login-shell PATH for programs the app starts (MCP connectors, the voice engine) on Linux and
// macOS; Windows unchanged. Pure: the shell is a stand-in, nothing is run.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const lp = require('../../electron/platform/adapters/posix/login-path');
const shellEnv = require('../../electron/platform/shell-env');
const { describe } = require('../../electron/platform');

const MAC = describe({ platform: 'darwin', arch: 'arm64', env: {} });
const WIN = describe({ platform: 'win32', arch: 'x64', env: {} });
const LINUX = describe({ platform: 'linux', arch: 'x64', env: { XDG_SESSION_TYPE: 'x11' } });

const answer = (p, noise = '') => `${noise}${lp.MARK_START}${p}${lp.MARK_END}`;

test('the PATH is read between the markers, around whatever rc files print', () => {
  assert.equal(lp.parseLoginPath(answer('/opt/homebrew/bin:/usr/bin', 'Welcome!\n')), '/opt/homebrew/bin:/usr/bin');
  assert.equal(lp.parseLoginPath('no markers here'), '');
  assert.equal(lp.parseLoginPath(`${lp.MARK_END}x${lp.MARK_START}`), '');
});

test('merge keeps order and drops repeats and empty parts', () => {
  assert.equal(lp.mergePaths('/opt/homebrew/bin:/usr/bin', '/usr/bin:/bin::'), '/opt/homebrew/bin:/usr/bin:/bin');
});

test('the login shell is asked once, as -ilc, with a time limit and no app secrets in its environment', () => {
  const calls = [];
  const run = (file, args, opts) => { calls.push({ file, args, opts }); return answer('/opt/homebrew/bin:/Users/a/.nvm/bin:/usr/bin'); };
  const got = lp.resolveLoginPath({ env: { SHELL: '/bin/zsh', HOME: '/Users/a', PATH: '/usr/bin:/bin', ANTHROPIC_API_KEY: 'secret' }, run, exists: () => true });
  assert.deepEqual(got, { ok: true, path: '/opt/homebrew/bin:/Users/a/.nvm/bin:/usr/bin', source: '/bin/zsh', reason: '' });
  assert.equal(calls[0].file, '/bin/zsh');
  assert.equal(calls[0].args[0], '-ilc');
  assert.equal(calls[0].opts.timeout, lp.TIMEOUT_MS);
  assert.equal(calls[0].opts.env.ANTHROPIC_API_KEY, undefined);
});

test('a shell that fails, hangs or is unknown keeps the app PATH, with the reason (nothing guessed)', () => {
  const env = { SHELL: '/bin/zsh', PATH: '/usr/bin:/bin' };
  const timedOut = lp.resolveLoginPath({ env, run: () => { throw Object.assign(new Error('t'), { code: 'ETIMEDOUT' }); }, exists: () => true });
  assert.equal(timedOut.ok, false);
  assert.match(timedOut.reason, /ETIMEDOUT/);
  assert.deepEqual(lp.withLoginPath(env, timedOut), env);
  assert.equal(lp.resolveLoginPath({ env: { SHELL: '/usr/local/bin/fish' }, run: () => '', exists: () => true }).ok, false);
  assert.equal(lp.resolveLoginPath({ env, run: () => 'nothing', exists: () => true }).reason, 'the login shell printed no PATH');
  assert.equal(lp.resolveLoginPath({ env, run: () => answer('/x'), exists: () => false }).ok, false);
});

test('the platform API: login PATH first on macOS and Linux, Windows untouched', () => {
  const env = { SHELL: '/bin/zsh', PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: '/Users/a' };
  let runs = 0;
  const run = () => { runs += 1; return answer('/opt/homebrew/bin:/usr/bin'); };
  shellEnv._reset();
  assert.equal(shellEnv.loginEnv(env, { desc: MAC, run, exists: () => true }).PATH, '/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin');
  shellEnv.loginEnv(env, { desc: MAC, run, exists: () => true });
  assert.equal(runs, 1, 'asked once per process');
  shellEnv._reset();
  assert.equal(shellEnv.loginEnv(env, { desc: LINUX, run, exists: () => true }).PATH.split(':')[0], '/opt/homebrew/bin');
  shellEnv._reset();
  const win = { Path: 'C:\\Windows', SHELL: '/bin/zsh' };
  assert.deepEqual(shellEnv.loginEnv(win, { desc: WIN, run: () => { throw new Error('never run on Windows'); } }), win);
  shellEnv._reset();
});

test('the MCP connector and the engine take their PATH from the platform API; connectors get the desktop variables and a family kill', () => {
  const stdio = fs.readFileSync(path.join(__dirname, '../../electron/services/mcp/stdio.js'), 'utf8');
  assert.match(stdio, /baseEnv\(shellEnv\.loginEnv\(process\.env\)\)/);
  assert.match(stdio, /killTreePosix\(child\.pid/);
  const { PASS_ENV } = require('../../electron/services/mcp/stdio');
  for (const name of ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_CONFIG_HOME', 'TMPDIR']) assert.ok(PASS_ENV.includes(name), name);
  const manager = fs.readFileSync(path.join(__dirname, '../../electron/services/voice-beta-manager.js'), 'utf8');
  assert.match(manager, /platform\/shell-env'\)\.loginEnv\(env\)/);
});

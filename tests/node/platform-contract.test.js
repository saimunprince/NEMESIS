'use strict';
// The Platform API contract (electron/platform): the result shape, the error codes, act()'s
// "no success without the effect" rule, the resolver over every OS and session, and the capability
// answers. Pure functions and a fake adapter only: these tests prove the contract, not any OS.
const test = require('node:test');
const assert = require('node:assert/strict');

const C = require('../../electron/platform/contract');
const { describe: describePc } = require('../../electron/platform/index');
const { which } = require('../../electron/platform/probes/tools');
const { secretsStatus } = require('../../electron/platform/probes/secrets');
const { resolveCapabilities } = require('../../electron/platform/capabilities');
const { fakeCapability, recordingTransport } = require('../../electron/platform/adapters/fake');

// ── result shape ─────────────────────────────────────────────────────────────

test('ok() and fail() carry every field and keep the contract', () => {
  const good = C.ok({ capability: 'tray', platform: 'windows', executionMethod: 'x', result: 1 });
  assert.deepEqual(C.problems(good), []);
  assert.equal(good.verificationStatus, 'unverified', 'never verified on trust');
  for (const code of C.ERROR_CODES) {
    const r = C.fail({ capability: 'tray', platform: 'linux-x11', errorCode: code, errorMessage: 'Install the thing.' });
    assert.deepEqual(C.problems(r), [], code);
    assert.equal(r.recoverable, C.CONTRACT.errorCodes[code].recoverable, code);
  }
  assert.equal(C.ERROR_CODES.length, 10);
});

test('the contract refuses what it forbids', () => {
  assert.throws(() => C.ok({ capability: 'x', platform: 'windows', verificationStatus: 'failed' }));
  assert.throws(() => C.fail({ capability: 'x', platform: 'windows', errorCode: 'OOPS' }));
  const bad = { ...C.ok({ capability: 'x', platform: 'windows' }), verificationStatus: 'failed' };
  assert.ok(C.problems(bad).includes('success with a failed verification'));
  const noFix = C.fail({ capability: 'x', platform: 'macos', errorCode: 'PERMISSION_DENIED', errorMessage: 'No.' });
  assert.ok(C.problems(noFix).some((p) => /without a fix/.test(p)));
  assert.equal(C.ok({ capability: 'x', platform: 'beos' }).platform, 'unknown');
  const missing = { success: true };
  assert.ok(C.problems(missing).length > 3);
});

// ── act(): no fake success ───────────────────────────────────────────────────

test('act(): an effect that is seen is verified; one that cannot be checked stays unverified', async () => {
  const t = recordingTransport();
  const r = await fakeCapability({ capability: 'input.desktop', platform: 'windows', transport: t })({ x: 1 });
  assert.equal(r.success, true);
  assert.equal(r.verificationStatus, 'verified');
  assert.deepEqual(C.problems(r), []);

  const blind = await fakeCapability({ capability: 'input.desktop', transport: { send: () => 'done' } })();
  assert.equal(blind.success, true);
  assert.equal(blind.verificationStatus, 'unverified');
});

test('act(): a transport that swallows the action never comes back as a success', async () => {
  const r = await fakeCapability({ capability: 'input.desktop', platform: 'linux-wayland-portal', transport: recordingTransport({ swallow: true }) })({ x: 1 });
  assert.equal(r.success, false);
  assert.equal(r.errorCode, 'VERIFICATION_FAILED');
  assert.equal(r.verificationStatus, 'failed');
  assert.deepEqual(C.problems(r), []);
});

test('act(): throws never cross the boundary; a PlatformError keeps its code', async () => {
  const typed = await C.act({ capability: 'capture.screen', platform: 'macos', run: () => { throw new C.PlatformError('PERMISSION_DENIED', 'Allow Screen Recording in System Settings.'); } });
  assert.equal(typed.errorCode, 'PERMISSION_DENIED');
  assert.equal(typed.recoverable, true);
  const plain = await C.act({ capability: 'capture.screen', platform: 'linux-x11', run: async () => { throw new Error('boom'); }, onError: 'TIMED_OUT' });
  assert.equal(plain.errorCode, 'TIMED_OUT');
  assert.equal(plain.errorMessage, 'boom');
  const badVerify = await C.act({ capability: 'tray', platform: 'windows', run: () => 1, verify: () => { throw new Error('x'); } });
  assert.equal(badVerify.success, true);
  assert.equal(badVerify.verificationStatus, 'unverified', 'a check that breaks is "cannot tell", not "seen"');
});

// ── the resolver ─────────────────────────────────────────────────────────────

test('describe(): every OS and Linux session maps to one environment', () => {
  const cases = [
    [{ platform: 'win32', env: {} }, 'windows'],
    [{ platform: 'darwin', env: {} }, 'macos'],
    [{ platform: 'linux', env: { XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' } }, 'linux-x11'],
    [{ platform: 'linux', env: { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' } }, 'linux-wayland-portal'],
    [{ platform: 'linux', env: { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'COSMIC' } }, 'linux-wayland-portal'],
    [{ platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 'abc' } }, 'linux-wayland-wlroots'],
    [{ platform: 'linux', env: { XDG_SESSION_TYPE: 'wayland', SWAYSOCK: '/run/user/1000/sway.sock' } }, 'linux-wayland-wlroots'],
    [{ platform: 'linux', env: { DISPLAY: ':1' } }, 'linux-x11'],
    [{ platform: 'linux', env: {} }, 'unknown'],
    [{ platform: 'freebsd', env: {} }, 'unknown'],
  ];
  for (const [input, want] of cases) assert.equal(describePc({ arch: 'x64', ...input }).environment, want, JSON.stringify(input));
  const d = describePc({ platform: 'linux', arch: 'x64', env: { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'ubuntu:GNOME', APPIMAGE: '/opt/J.AppImage' } });
  assert.deepEqual(d, { os: 'linux', arch: 'x64', sessionType: 'wayland', desktop: 'ubuntu:GNOME', packageKind: 'appimage', environment: 'linux-wayland-portal' });
  assert.equal(describePc({ platform: 'win32', arch: 'x64', env: { XDG_CURRENT_DESKTOP: 'x' } }).desktop, '', 'desktop names are a Linux fact only');
});

test('which(): PATH lookup without starting anything, Windows extensions included', () => {
  const files = new Set(['/usr/bin/gdbus', 'C:\\Windows\\System32\\schtasks.exe']);
  const exists = (p) => files.has(p);
  assert.equal(which('gdbus', { os: 'linux', env: { PATH: '/usr/local/bin:/usr/bin' }, exists }), '/usr/bin/gdbus');
  assert.equal(which('playerctl', { os: 'linux', env: { PATH: '/usr/bin' }, exists }), '');
  const winExists = (p) => files.has(p.replace(/EXE$/, 'exe')); // Windows file names ignore case
  assert.equal(which('schtasks', { os: 'windows', env: { Path: 'C:\\Windows\\System32', PATHEXT: '.COM;.EXE' }, exists: winExists }), 'C:\\Windows\\System32\\schtasks.EXE');
  assert.equal(which('../gdbus', { os: 'linux', env: { PATH: '/usr/bin' }, exists }), '', 'a path is not a program name');
  assert.equal(which('', { os: 'linux', env: { PATH: '/usr/bin' }, exists }), '');
});

// ── secrets and the capability answers ───────────────────────────────────────

test('secretsStatus(): basic_text and unknown are not protected, a real keyring is', () => {
  const linux = (backend, available = true) => secretsStatus({ os: 'linux', encryptionAvailable: () => available, storageBackend: () => backend });
  assert.deepEqual(linux('gnome_libsecret'), { available: true, backend: 'gnome_libsecret', protected: true });
  assert.equal(linux('kwallet6').protected, true);
  assert.equal(linux('basic_text').protected, false);
  assert.equal(linux('unknown').protected, false);
  assert.equal(linux('').protected, false);
  assert.equal(linux('gnome_libsecret', false).protected, false);
  assert.equal(secretsStatus({ os: 'windows', encryptionAvailable: () => true }).protected, true);
  assert.equal(secretsStatus({ os: 'windows', encryptionAvailable: () => { throw new Error('x'); } }).available, false);
});

const ENVS = {
  windows: { platform: 'win32', env: {} },
  macos: { platform: 'darwin', env: {} },
  x11: { platform: 'linux', env: { XDG_SESSION_TYPE: 'x11' } },
  gnome: { platform: 'linux', env: { XDG_SESSION_TYPE: 'wayland' } },
  hyprland: { platform: 'linux', env: { XDG_SESSION_TYPE: 'wayland', HYPRLAND_INSTANCE_SIGNATURE: 'a' } },
  cosmic: { platform: 'linux', env: { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'COSMIC' } },
};
function answer(name, { backend = 'gnome_libsecret', tools = ['gdbus', 'systemctl'], files = ['/usr/bin/python3'], packaged = true, available = true } = {}) {
  const desc = describePc({ arch: 'x64', ...ENVS[name] });
  const secrets = secretsStatus({ os: desc.os, encryptionAvailable: () => available, storageBackend: () => backend });
  return resolveCapabilities({ desc, secrets, packaged, which: (n) => (tools.includes(n) ? `/usr/bin/${n}` : ''), exists: (p) => files.includes(p) }).capabilities;
}

test('capabilities: every capability answers in every environment, never "Verified", and every dependency or permission says what fixes it', () => {
  for (const name of Object.keys(ENVS)) {
    for (const opts of [{}, { backend: 'basic_text', tools: [], files: [], packaged: false }]) {
      const caps = answer(name, opts);
      assert.deepEqual(Object.keys(caps).sort(), [...C.CAPABILITIES].sort(), name);
      for (const [id, a] of Object.entries(caps)) {
        assert.ok(C.CAPABILITY_STATUSES.includes(a.status), `${name} ${id}: ${a.status}`);
        assert.notEqual(a.status, 'Verified');
        assert.ok(a.reason, `${name} ${id} has a reason`);
        if (a.status === 'Requires dependency' || a.status === 'Requires permission') assert.ok(a.fix, `${name} ${id} has a fix`);
      }
    }
  }
});

test('capabilities: Linux secrets and Face Lock follow the keyring', () => {
  assert.equal(answer('gnome').secrets.status, 'Implemented but not manually verified');
  const weak = answer('gnome', { backend: 'basic_text' });
  assert.equal(weak.secrets.status, 'Partially supported');
  assert.match(weak.secrets.reason, /fixed password/);
  assert.equal(weak.faceLock.status, 'Requires dependency');
  assert.equal(answer('gnome').faceLock.status, 'Implemented but not manually verified');
  assert.equal(answer('macos').faceLock.status, 'Pending');
});

test('capabilities: missing tools and the session type change the answer', () => {
  assert.equal(answer('gnome', { tools: [] })['session.lock'].status, 'Requires dependency');
  assert.equal(answer('gnome')['session.lock'].status, 'Implemented but not manually verified');
  assert.equal(answer('cosmic')['session.lock'].status, 'Partially supported');
  assert.match(answer('cosmic')['session.lock'].reason, /COSMIC/);
  assert.equal(answer('gnome')['input.desktop'].status, 'Requires permission');
  assert.equal(answer('gnome', { files: [] })['input.desktop'].status, 'Requires dependency');
  assert.equal(answer('x11')['input.desktop'].status, 'Implemented but not manually verified');
  assert.equal(answer('hyprland')['input.desktop'].status, 'Pending');
  assert.equal(answer('windows')['input.desktop'].status, 'Implemented but not manually verified');
  assert.equal(answer('gnome', { packaged: false })['reminders.closed'].status, 'Partially supported');
  assert.equal(answer('gnome', { tools: ['gdbus'] })['reminders.closed'].status, 'Requires dependency');
  assert.equal(answer('windows').tray.status, 'Pending');
  assert.equal(answer('gnome').tray.status, 'Partially supported');
});

// ── paths ────────────────────────────────────────────────────────────────────

test('pathKey(): case is ignored on Windows only; everywhere else a path is compared exactly', () => {
  const { pathKey, foldsCase } = require('../../electron/platform/paths');
  assert.equal(foldsCase('win32'), true);
  assert.equal(foldsCase('linux'), false);
  assert.equal(foldsCase('darwin'), false, 'kept exact until a real macOS run decides it');
  assert.equal(pathKey('C:\\Users\\Someone\\Notes', 'win32'), 'c:\\users\\someone\\notes');
  assert.equal(pathKey('/home/someone/Notes', 'linux'), '/home/someone/Notes');
  assert.notEqual(pathKey('/home/someone/Notes', 'linux'), pathKey('/home/someone/notes', 'linux'));
});

test('path-guard: inside and outside, and case follows the file system', () => {
  const path = require('path');
  const { isInside } = require('../../electron/services/path-guard');
  const { foldsCase } = require('../../electron/platform/paths');
  const root = path.resolve('some-root', 'Notes');
  assert.equal(isInside(root, path.join(root, 'a.md')), true);
  assert.equal(isInside(root, path.resolve('some-root', 'Other', 'a.md')), false);
  assert.equal(isInside(root, path.join(root, '..', 'x.md')), false);
  // A folder that differs only by case: the same folder on Windows, another one elsewhere.
  assert.equal(isInside(root, path.resolve('some-root', 'notes', 'a.md')), foldsCase());
});

test('supports(): the gates services ask instead of the OS name', () => {
  const { supports } = require('../../electron/platform/supports');
  assert.equal(supports('computer.hud', { platform: 'win32' }), true);
  assert.equal(supports('computer.hud', { platform: 'linux' }), false);
  assert.equal(supports('notifications.readMissed', { platform: 'win32' }), true);
  assert.equal(supports('notifications.readMissed', { platform: 'darwin' }), false);
  assert.equal(answer('macos')['notifications.readMissed'].status, 'Unsupported by platform');
  // A capability that needs a keyring or tool probe is not answered from the description alone.
  assert.throws(() => supports('secrets'));
});

test('venvPython(): where a virtual environment keeps its interpreter', () => {
  const { venvPython } = require('../../electron/platform/paths');
  assert.equal(venvPython('.venv', 'win32'), '.venv\\Scripts\\python.exe');
  assert.equal(venvPython('.venv', 'linux'), '.venv/bin/python');
  assert.equal(venvPython('venv', 'darwin'), 'venv/bin/python');
  assert.equal(venvPython('.venv'), require('path').join('.venv', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python'));
});

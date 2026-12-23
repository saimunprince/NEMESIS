'use strict';
// Linux computer control: the HUD launch (electron/platform/hud.js), its use in computer-overlay.js,
// the capability answers for the screen hands and the HUD, and the X11 push-to-talk helper choice.
// Everything runs on any OS with injected facts: no X display, no Tk, no xdotool.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const Module = require('module');

const { describe } = require('../../electron/platform');
const { hudRoute } = require('../../electron/platform/hud');
const { RULES } = require('../../electron/platform/capabilities');
const { ComputerOverlay } = require('../../electron/services/computer-overlay');

const X11 = describe({ platform: 'linux', env: { XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' }, arch: 'x64' });
const GNOME = describe({ platform: 'linux', env: { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0', XDG_CURRENT_DESKTOP: 'GNOME' }, arch: 'x64' });
const SWAY = describe({ platform: 'linux', env: { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-1', SWAYSOCK: '/run/sway' }, arch: 'x64' });
const WIN = describe({ platform: 'win32', env: {}, arch: 'x64' });
const MAC = describe({ platform: 'darwin', env: {}, arch: 'arm64' });

// ── hud.js ───────────────────────────────────────────────────────────────────

test('hud route: Windows keeps the layered window on the computer runtime', () => {
  assert.deepEqual(hudRoute({ desc: WIN, env: {} }), { ok: true, kind: 'windows-layered', engineRuntime: true });
});

test('hud route: X11 runs linux_hud.py on the system Python, with the Esc watch', () => {
  const r = hudRoute({ desc: X11, env: { DISPLAY: ':0' }, exists: () => true, resourcesPath: '' });
  assert.equal(r.ok, true);
  assert.equal(r.kind, 'linux-tk');
  assert.equal(r.command, '/usr/bin/python3');
  assert.equal(r.args[0], '-I');
  assert.match(r.args[1], /linux_hud\.py$/);
  assert.equal(r.escWatch, true);
});

test('hud route: Wayland uses XWayland and has no Esc watch; without XWayland it says why', () => {
  const r = hudRoute({ desc: GNOME, env: { DISPLAY: ':0' }, exists: () => true, resourcesPath: '' });
  assert.equal(r.kind, 'linux-tk');
  assert.equal(r.escWatch, false);
  const none = hudRoute({ desc: SWAY, env: {}, exists: () => true });
  assert.equal(none.ok, false);
  assert.match(none.reason, /^unavailable: .*XWayland/);
});

test('hud route: a missing system Python or script is named, never faked', () => {
  assert.match(hudRoute({ desc: X11, env: { DISPLAY: ':0' }, exists: () => false }).reason, /^unavailable: .*python3/);
  const noScript = hudRoute({ desc: X11, env: { DISPLAY: ':0' }, exists: (p) => p === '/usr/bin/python3', resourcesPath: '' });
  assert.match(noScript.reason, /linux_hud\.py/);
  const mac = hudRoute({ desc: MAC, env: {}, exists: () => true, resourcesPath: '' });
  assert.equal(mac.ok, true);
  assert.equal(mac.kind, 'macos-tk');
  assert.equal(mac.engineRuntime, true, 'the computer runtime (Tk and pyobjc), not a system Python');
  assert.match(mac.script, /mac_hud\.py$/);
  assert.equal(mac.escWatch, 'permission', 'Esc rests on Input Monitoring, read by the helper');
  assert.match(hudRoute({ desc: MAC, env: {}, exists: () => false }).reason, /^unavailable: .*mac_hud\.py/);
});

// ── computer-overlay.js with the Linux route ─────────────────────────────────

function overlayOn(route) {
  const spawned = [];
  const lines = [];
  const { PassThrough } = require('stream');
  const fakeChild = {
    pid: 7, stdout: new PassThrough(), stderr: new PassThrough(), on() {},
    stdin: { on() {}, writable: true, write: (line) => { lines.push(JSON.parse(line)); return true; }, end() {} },
  };
  const overlay = new ComputerOverlay({
    lookSign: { setSteady() {} },
    spawnProcess: (cmd, args, opts) => { spawned.push({ cmd, args, opts }); return fakeChild; },
    runtime: { resolveLaunch: () => ({ python: 'py', env: {} }), resolveOverlayScript: () => path.join('x', 'overlay_hud.py'), killProcessTree() {} },
    route: () => route,
  });
  return { overlay, spawned, lines, fakeChild };
}

test('overlay: on Linux the HUD helper starts on the system Python without the engine runtime environment', () => {
  const prev = process.env.PYTHONPATH;
  process.env.PYTHONPATH = '/somewhere';
  try {
    const { overlay, spawned } = overlayOn({ ok: true, kind: 'linux-tk', command: '/usr/bin/python3', args: ['-I', '/r/jarvis-computer/linux_hud.py'], script: '/r/jarvis-computer/linux_hud.py' });
    overlay._ensureProcess();
    assert.equal(spawned.length, 1);
    assert.equal(spawned[0].cmd, '/usr/bin/python3');
    assert.deepEqual(spawned[0].args, ['-I', '/r/jarvis-computer/linux_hud.py']);
    assert.equal(spawned[0].opts.env.PYTHONPATH, undefined);
    overlay.destroy();
  } finally {
    if (prev === undefined) delete process.env.PYTHONPATH; else process.env.PYTHONPATH = prev;
  }
});

test('overlay: on macOS the HUD helper is mac_hud.py on the computer runtime', () => {
  const { overlay, spawned } = overlayOn({ ok: true, kind: 'macos-tk', engineRuntime: true, script: path.join('r', 'jarvis-computer', 'mac_hud.py'), escWatch: 'permission' });
  overlay._ensureProcess();
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].cmd, 'py');
  assert.deepEqual(spawned[0].args, [path.join('r', 'jarvis-computer', 'mac_hud.py')]);
  overlay.destroy();
});

test('overlay: no route, no process; the Windows route is unchanged', () => {
  const none = overlayOn({ ok: false, reason: 'unavailable: no X display for the HUD window' });
  none.overlay._ensureProcess();
  assert.equal(none.spawned.length, 0);
  const win = overlayOn({ ok: true, kind: 'windows-layered', engineRuntime: true });
  win.overlay._ensureProcess();
  assert.equal(win.spawned[0].cmd, 'py');
  assert.deepEqual(win.spawned[0].args, [path.join('x', 'overlay_hud.py')]);
  win.overlay.destroy();
});

test('overlay: a helper that says it cannot draw is not started again', () => {
  const { overlay, spawned, fakeChild } = overlayOn({ ok: true, kind: 'linux-tk', command: '/usr/bin/python3', args: ['-I', '/s/linux_hud.py'], script: '/s/linux_hud.py' });
  overlay._ensureProcess();
  overlay._onLine(fakeChild, JSON.stringify({ event: 'unavailable', reason: 'Tk is not installed' }));
  overlay._onExit(fakeChild, 'exit 3');
  overlay._ensureProcess();
  assert.equal(spawned.length, 1);
  assert.match(overlay._unavailable, /Tk/);
});

test('overlay: the Linux HUD\'s Esc reaches the one emergency stop', () => {
  const stops = [];
  const { overlay, fakeChild } = overlayOn({ ok: true, kind: 'linux-tk', command: '/usr/bin/python3', args: ['-I', '/s/linux_hud.py'], script: '/s/linux_hud.py' });
  overlay.onStop = (id, via) => stops.push([id, via]);
  overlay._ensureProcess();
  overlay._onLine(fakeChild, JSON.stringify({ event: 'stop', id: 't1', via: 'esc' }));
  assert.deepEqual(stops, [['t1', 'esc']]);
  overlay.destroy();
});

// ── capability answers ───────────────────────────────────────────────────────

test('screen hands: X11 through xdotool, named when xdotool is missing; wlroots stays Pending with the reason', () => {
  assert.equal(RULES['screen.hands']({ desc: X11 }).status, 'Implemented but not manually verified');
  assert.equal(RULES['screen.hands']({ desc: X11, which: (n) => (n === 'xdotool' ? '/usr/bin/xdotool' : '') }).status, 'Implemented but not manually verified');
  const missing = RULES['screen.hands']({ desc: X11, which: () => '' });
  assert.equal(missing.status, 'Requires dependency');
  assert.match(missing.fix, /xdotool/);
  assert.equal(RULES['screen.hands']({ desc: SWAY }).status, 'Pending');
});

test('computer HUD: never "Implemented" on Linux, so features that need the Windows HUD stay off there', () => {
  assert.equal(RULES['computer.hud']({ desc: WIN }).status, 'Implemented but not manually verified');
  assert.equal(RULES['computer.hud']({ desc: X11 }).status, 'Requires dependency');
  assert.equal(RULES['computer.hud']({ desc: GNOME }).status, 'Partially supported');
  assert.match(RULES['computer.hud']({ desc: GNOME }).reason, /No Esc-to-stop on Wayland/);
  assert.doesNotMatch(RULES['computer.hud']({ desc: X11 }).reason + RULES['computer.hud']({ desc: GNOME }).reason, /Jarvis/);
  const { supports } = require('../../electron/platform/supports');
  assert.equal(supports('computer.hud', { platform: 'linux' }), false);
});

test('free drawing is offered to the brain only where the HUD draws it', () => {
  const { DrawPart } = require('../../electron/services/voice-beta/draw');
  const { supports } = require('../../electron/platform/supports');
  const p = Object.create(DrawPart.prototype);
  const out = p._drawPayload({ screen: { aim: 'claude' } }, { drawOnScreen: true });
  assert.equal(out.screen.draw, supports('computer.hud') ? true : undefined);
});

// ── push-to-talk on X11 ──────────────────────────────────────────────────────

function loadPtt() {
  const realLoad = Module._load;
  Module._load = function load(request, parent, ...rest) {
    if (request === 'electron') return { ipcMain: { handle() {}, on() {} }, BrowserWindow: class { static getAllWindows() { return []; } }, app: { getPath: () => '' } };
    return realLoad.call(this, request, parent, ...rest);
  };
  try { return require('../../electron/services/push-to-talk'); } finally { Module._load = realLoad; }
}

test('push-to-talk: X11 tries the X key grab first, then the portal; Wayland only the portal', () => {
  const ptt = loadPtt();
  assert.deepEqual(ptt.linuxBackends(X11), ['x11', 'portal']);
  assert.deepEqual(ptt.linuxBackends(GNOME), ['portal']);
  const cmd = ptt.linuxHelperCommand({ code: 'Space', mods: ['ctrl'] }, { pid: 9, backend: 'x11' });
  assert.equal(cmd.command, '/usr/bin/python3');
  assert.match(cmd.args[1], /x11_shortcut\.py$/);
  assert.deepEqual(cmd.args.slice(2), ['--trigger', 'CTRL+space', '--parent-pid', '9']);
  assert.match(ptt.linuxHelperCommand({ code: 'Space', mods: ['ctrl'] }, { pid: 9 }).args[1], /portal_shortcut\.py$/);
});

test('push-to-talk: a helper that cannot run here hands over to the next one', () => {
  const ptt = loadPtt();
  const p = Object.create(ptt.PushToTalk.prototype);
  p.backendIndex = 0;
  p.readyTimer = null;
  p.status = { state: 'starting', error: null };
  const calls = [];
  p._stopHelper = (keep) => calls.push(['stop', keep]);
  p._sync = () => calls.push(['sync']);
  p._setStatus = (s, e) => calls.push(['status', s, e]);
  p.gesture = { setTiming() {} };
  const realBackends = ptt.linuxBackends;
  // Two helpers to try, as on X11.
  p._onHelper.call(Object.assign(p, {}), { ev: 'ready', ok: 0, error: 1, fallback: 1, why: 'python-xlib is not installed' });
  if (realBackends().length > 1) {
    assert.equal(p.backendIndex, 1);
    assert.deepEqual(calls, [['stop', true], ['sync']]);
  } else {
    // Not an X11 session here: there is no next helper, so it is an error with its reason.
    assert.equal(p.backendIndex, 0);
    assert.deepEqual(calls.at(-1), ['status', 'error', 'register']);
  }
});

'use strict';
// Roamies idea R1 (docs/ROAMIES_IDEAS_PLAN.md): Jarvis's own floating windows kept out of screen
// pictures through the platform layer (electron/platform/floating-windows.js, capability
// capture.exclude). The look sign (electron/services/look-sign.js) is left out on purpose.
// Stand-in windows only: nothing is shown and no picture is taken, so whether a real picture
// leaves the window out is NOT tested here (a manual check on Windows 11 is needed).
const test = require('node:test');
const assert = require('node:assert/strict');

const C = require('../../electron/platform/contract');
const { describe } = require('../../electron/platform/index');
const { resolveCapabilities } = require('../../electron/platform/capabilities');
const F = require('../../electron/platform/floating-windows');
const { LookSign } = require('../../electron/services/look-sign');
const { fakeScreen } = require('./_monitors-fixtures');

const WIN = describe({ platform: 'win32', env: {}, arch: 'x64' });
const MAC = describe({ platform: 'darwin', env: {}, arch: 'arm64' });
const X11 = describe({ platform: 'linux', env: { XDG_SESSION_TYPE: 'x11' }, arch: 'x64' });
const GNOME = describe({ platform: 'linux', env: { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'GNOME' }, arch: 'x64' });
const OTHER = describe({ platform: 'freebsd', env: {}, arch: 'x64' });
const WIN11 = '10.0.26300';
const WIN10_1909 = '10.0.18363';

/** A stand-in BrowserWindow with Electron's two calls; `sticky` makes it ignore the change. */
function fakeWin({ sticky = false, throws = false, destroyed = false, readBack = true } = {}) {
  const w = {
    calls: [],
    flag: false,
    destroyed,
    isDestroyed: () => w.destroyed,
    setContentProtection(on) {
      if (throws) throw new Error('no window handle');
      w.calls.push(on);
      if (!sticky) w.flag = on;
    },
  };
  if (readBack) w.isContentProtected = () => w.flag;
  return w;
}

test('windowsBuild reads the build number of os.release()', () => {
  assert.equal(F.windowsBuild(WIN11), 26300);
  assert.equal(F.windowsBuild('10.0.19041'), 19041);
  assert.equal(F.windowsBuild('6.1.7601'), 7601);
  assert.equal(F.windowsBuild(''), 0);
  assert.equal(F.windowsBuild(undefined), 0);
  assert.equal(F.windowsBuild('5.15.0-91-generic'), 0);
});

test('the mode per system: left out on Windows 10 2004 and later, black before, NSWindowSharingNone on macOS, nothing on Linux', () => {
  assert.equal(F.captureExclusionMode({ desc: WIN, release: WIN11 }), 'left-out');
  assert.equal(F.captureExclusionMode({ desc: WIN, release: '10.0.19041' }), 'left-out');
  assert.equal(F.captureExclusionMode({ desc: WIN, release: WIN10_1909 }), 'black');
  assert.equal(F.captureExclusionMode({ desc: WIN, release: 'garbage' }), 'black', 'an unreadable version is treated as old: never risk a black box');
  assert.equal(F.captureExclusionMode({ desc: MAC, release: '24.0.0' }), 'sharing-none');
  assert.equal(F.captureExclusionMode({ desc: X11, release: '6.8.0' }), 'none');
  assert.equal(F.captureExclusionMode({ desc: GNOME, release: '6.8.0' }), 'none');
  assert.equal(F.captureExclusionMode({ desc: OTHER, release: '14.0' }), 'none');
});

test('Windows 11: the call is Electron setContentProtection, read back, and never reported as "verified"', () => {
  const win = fakeWin();
  const on = F.setCaptureExclusion(win, true, { desc: WIN, release: WIN11 });
  assert.deepEqual(C.problems(on), []);
  assert.equal(on.success, true);
  assert.equal(on.capability, 'capture.exclude');
  assert.equal(on.platform, 'windows');
  assert.equal(on.executionMethod, 'BrowserWindow.setContentProtection');
  assert.equal(on.verificationStatus, 'unverified', 'the flag reads back, but no picture was looked at');
  assert.deepEqual(on.result, { mode: 'left-out', protected: true });
  assert.deepEqual(win.calls, [true]);

  const off = F.setCaptureExclusion(win, false, { desc: WIN, release: WIN11 });
  assert.equal(off.success, true);
  assert.deepEqual(win.calls, [true, false]);
  assert.equal(win.flag, false);
});

test('only a real true turns it on', () => {
  for (const bad of ['true', 1, {}, null, undefined]) {
    const win = fakeWin();
    F.setCaptureExclusion(win, bad, { desc: WIN, release: WIN11 });
    assert.deepEqual(win.calls, [false], JSON.stringify(bad));
  }
});

test('a window that does not take the change is a failed check, not a success', () => {
  const r = F.setCaptureExclusion(fakeWin({ sticky: true }), true, { desc: WIN, release: WIN11 });
  assert.deepEqual(C.problems(r), []);
  assert.equal(r.success, false);
  assert.equal(r.errorCode, 'VERIFICATION_FAILED');
  // No read-back function: it cannot tell, so it stays unverified.
  const blind = F.setCaptureExclusion(fakeWin({ readBack: false }), true, { desc: WIN, release: WIN11 });
  assert.equal(blind.success, true);
  assert.equal(blind.verificationStatus, 'unverified');
});

test('a throw, a destroyed window or no window never crosses the call', () => {
  const thrown = F.setCaptureExclusion(fakeWin({ throws: true }), true, { desc: WIN, release: WIN11 });
  assert.deepEqual(C.problems(thrown), []);
  assert.equal(thrown.errorCode, 'DEPENDENCY_MISSING');
  const gone = F.setCaptureExclusion(fakeWin({ destroyed: true }), true, { desc: WIN, release: WIN11 });
  assert.equal(gone.errorCode, 'APPLICATION_NOT_FOUND');
  assert.equal(F.setCaptureExclusion(null, true, { desc: WIN, release: WIN11 }).errorCode, 'APPLICATION_NOT_FOUND');
  assert.equal(F.setCaptureExclusion({}, true, { desc: WIN, release: WIN11 }).errorCode, 'APPLICATION_NOT_FOUND');
});

test('older Windows: left alone (a black box would be worse than the window)', () => {
  const win = fakeWin();
  const r = F.setCaptureExclusion(win, true, { desc: WIN, release: WIN10_1909 });
  assert.deepEqual(C.problems(r), []);
  assert.equal(r.errorCode, 'PLATFORM_RESTRICTION');
  assert.deepEqual(win.calls, []);
});

test('Linux and unknown systems: unsupported, and the window is not touched', () => {
  for (const desc of [X11, GNOME, OTHER]) {
    const win = fakeWin();
    const r = F.setCaptureExclusion(win, true, { desc, release: '6.8.0' });
    assert.deepEqual(C.problems(r), []);
    assert.equal(r.success, false);
    assert.equal(r.errorCode, 'UNSUPPORTED_CAPABILITY');
    assert.equal(r.executionMethod, 'none');
    assert.deepEqual(win.calls, [], desc.environment);
  }
});

test('macOS: the same call (never run on a Mac)', () => {
  const win = fakeWin();
  const r = F.setCaptureExclusion(win, true, { desc: MAC, release: '24.0.0' });
  assert.equal(r.success, true);
  assert.deepEqual(r.result, { mode: 'sharing-none', protected: true });
  assert.deepEqual(win.calls, [true]);
});

test('the capability answer: Windows implemented, macOS partial, Linux unsupported, never "Verified"', () => {
  const secrets = { available: true, protected: true, backend: 'test' };
  const at = (desc) => resolveCapabilities({ desc, secrets }).capabilities['capture.exclude'];
  assert.ok(C.CAPABILITIES.includes('capture.exclude'));
  assert.equal(at(WIN).status, 'Implemented but not manually verified');
  assert.match(at(WIN).reason, /WDA_EXCLUDEFROMCAPTURE/);
  assert.match(at(WIN).reason, /black/);
  assert.equal(at(MAC).status, 'Partially supported');
  assert.match(at(MAC).reason, /NSWindowSharingNone/);
  assert.match(at(MAC).reason, /Never run on a Mac/);
  // Nothing beyond Electron's own notes is claimed, and the earlier black-window finding is named.
  assert.doesNotMatch(at(MAC).reason, /ScreenCaptureKit/);
  assert.match(at(WIN).reason, /not checked again by hand/);
  assert.equal(at(X11).status, 'Unsupported by platform');
  assert.equal(at(GNOME).status, 'Unsupported by platform');
  assert.equal(at(OTHER).status, 'Pending');
});

test('canFollowPointer: Windows and macOS (click-through with pointer moves), not Linux', () => {
  assert.equal(F.canFollowPointer({ desc: WIN }), true);
  assert.equal(F.canFollowPointer({ desc: MAC }), true);
  assert.equal(F.canFollowPointer({ desc: X11 }), false);
  assert.equal(F.canFollowPointer({ desc: GNOME }), false);
  assert.equal(F.canFollowPointer({ desc: OTHER }), false);
});

// ── the look sign: left out of R1 on purpose ─────────────────────────────────
// It is already kept out of Jarvis's own pictures by order (beforeCapture closes it, flash shows it
// after the picture). As a full-screen see-through window it could come out as a black screen in
// the user's shares if protected (computer-overlay.js records such a black window), so R1 does
// not touch it.

function sign() {
  const made = [];
  class FakeWindow {
    constructor(opts) { this.opts = opts; this.protectCalls = []; made.push(this); }
    setIgnoreMouseEvents() {}
    setAlwaysOnTop() {}
    setBounds(b) { this.bounds = b; }
    setContentProtection(on) { this.protectCalls.push(on); }
    once() {}
    loadURL() { return Promise.resolve(); }
    showInactive() {}
    isDestroyed() { return this.destroyed === true; }
    destroy() { this.destroyed = true; }
  }
  const s = new LookSign({
    BrowserWindow: FakeWindow,
    screen: fakeScreen('ownerPc'),
    app: { once() {} },
    setTimeout: (fn) => { fn(); return {}; },
    clearTimeout: () => {},
  });
  return { s, made };
}

test('look sign: has no capture-exclusion switch and never protects its windows', () => {
  assert.equal(typeof LookSign.prototype.setCaptureExclusion, 'undefined');
  const { s, made } = sign();
  s._windows.clear();
  // flash() with a timer that fires at once would close it immediately; keep it showing instead.
  s._deps.setTimeout = () => ({});
  s.flash([2720137810, 1931309731]);
  assert.equal(made.length, 2);
  assert.ok(made.every((w) => w.protectCalls.length === 0));
});

test('look sign: still kept out of Jarvis\'s own pictures by order (closed before a picture)', async () => {
  const { s, made } = sign();
  s._deps.setTimeout = () => ({});
  s.flash([1931309731]);
  assert.equal(s.showing, true);
  s._deps.setTimeout = (fn) => { fn(); return {}; };
  await s.beforeCapture();
  assert.equal(s.showing, false);
  assert.ok(made.every((w) => w.destroyed === true));
});

'use strict';
// The Linux way of taking a screen picture: the desktop portal (linux-desktop.js), not
// desktopCapturer, which opens a "share your screen" dialog on Wayland. This file sets
// process.platform to 'linux' before the services load, so the same branch is exercised on
// every OS the suite runs on. Stand-ins only: no portal is called and no screen is pictured.
// It proves the branch's logic, not that a real portal answers; that needs a real Linux desktop.
Object.defineProperty(process, 'platform', { value: 'linux' });

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { ARRANGEMENTS, fakeScreen } = require('./_monitors-fixtures');
const { electronStub, invoke } = require('./_ipc-electron-stub');

const servicesDir = path.join(__dirname, '..', '..', 'electron', 'services');
const indexPath = path.join(__dirname, '..', '..', 'electron', 'main', 'ipc', 'index.js');
const IDS = ARRANGEMENTS.ownerPc.displays.map((d) => String(d.id));

function fakeImage(width, height) {
  return {
    isEmpty: () => width === 0 || height === 0,
    getSize: () => ({ width, height }),
    resize: ({ width: w, height: h }) => fakeImage(w, h),
    toJPEG: () => Buffer.from(`jpeg:${width}x${height}`),
  };
}

// One stand-in for everything the two services ask Electron for.
const capturer = { calls: 0, async getSources() { this.calls += 1; return []; } };
Object.assign(electronStub, {
  screen: fakeScreen('ownerPc'),
  desktopCapturer: capturer,
  nativeImage: { createFromBuffer: () => fakeImage(3840, 1080) },
  BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
  powerMonitor: { on() {}, removeListener() {}, getSystemIdleTime: () => 0 },
});

let locked = false;
let focus = null;
require.cache[indexPath] = {
  id: indexPath, filename: indexPath, loaded: true,
  exports: {
    getFaceLockManager: () => ({ isLocked: () => locked }),
    getAwarenessManager: () => ({ currentFocus: () => focus }),
  },
};

const linuxDesktop = require(path.join(servicesDir, 'linux-desktop'));
const portal = { calls: 0, fail: false };
linuxDesktop.screenshotPng = async () => {
  portal.calls += 1;
  if (portal.fail) throw new Error('portal refused');
  return Buffer.from('png');
};

const { getLookSign } = require(path.join(servicesDir, 'look-sign'));
const order = [];
const sign = getLookSign();
sign.beforeCapture = async () => { order.push('clear'); };
sign.flash = (ids) => { order.push(['flash', ids.map(String)]); return ids; };

test('the platform switch took: the services see Linux', () => {
  assert.equal(require(path.join(__dirname, '..', '..', 'electron', 'platform')).current().os, 'linux');
});

test('desktop-screenshot on Linux: the portal picture, the sign on every screen, no share dialog', async () => {
  require(path.join(servicesDir, 'desktop-manager')).registerDesktopHandlers();
  order.length = 0;
  const r = await invoke('desktop-screenshot', {});
  assert.equal(r.success, true);
  assert.equal(r.mimeType, 'image/jpeg');
  assert.deepEqual(r.resolution, { width: 1280, height: 360 });
  assert.equal(portal.calls, 1);
  assert.equal(capturer.calls, 0, 'desktopCapturer is not asked: it would open a share dialog');
  assert.deepEqual(order, ['clear', ['flash', IDS]]);
});

test('desktop-screenshot on Linux: refused while Jarvis is locked, and nothing is pictured', async () => {
  const before = portal.calls;
  locked = true;
  try {
    const r = await invoke('desktop-screenshot', {});
    assert.equal(r.code, 'LOCKED');
    assert.equal(portal.calls, before);
  } finally { locked = false; }
});

test('desktop-screenshot on Linux: a private window in front means no picture', async () => {
  const before = portal.calls;
  focus = { private: true };
  try {
    const r = await invoke('desktop-screenshot', {});
    assert.equal(r.success, false);
    assert.equal(r.code, 'PRIVATE_WINDOW');
    assert.equal(portal.calls, before);
  } finally { focus = null; }
});

test('awareness look on Linux: the portal picture and the sign on every screen; refused while locked', async () => {
  const { AwarenessManager } = require(path.join(servicesDir, 'awareness-manager'));
  const mgr = new AwarenessManager({ userDataDir: require('os').tmpdir() });
  mgr.running = true;
  order.length = 0;
  const before = portal.calls;

  const r = await mgr.captureScreen();
  assert.equal(r.ok, true);
  assert.match(r.dataUrl, /^data:image\/jpeg;base64,/);
  assert.equal(portal.calls, before + 1);
  assert.deepEqual(order, ['clear', ['flash', IDS]]);

  // A private window in front: no picture at all.
  mgr._focus = { private: true };
  assert.deepEqual(await mgr.captureScreen(), { ok: false, error: 'private_window' });
  mgr._focus = null;

  // The portal failing is reported as a failure, never as a picture.
  portal.fail = true;
  const failed = await mgr.captureScreen();
  portal.fail = false;
  assert.equal(failed.ok, false);
  assert.match(failed.error, /portal refused/);

  locked = true;
  try {
    order.length = 0;
    assert.deepEqual(await mgr.captureScreen(), { ok: false, error: 'app_locked' });
    assert.deepEqual(order, []);
    assert.equal(portal.calls, before + 2);
  } finally { locked = false; }
});

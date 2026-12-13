'use strict';
// The screenshot tool's picture over every screen (electron/services/screen-shots.js and the
// `desktop-screenshot` handler): which screens, the words that say so, privacy, lock, and the
// "Jarvis is looking" sign taken down before the picture and shown on the pictured screens after.
// Stand-ins only: no real screen is pictured.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { ARRANGEMENTS, fakeScreen } = require('./_monitors-fixtures');
const { electronStub, invoke } = require('./_ipc-electron-stub');

const shots = require('../../electron/services/screen-shots');

// ── stand-ins ───────────────────────────────────────────────────────────────

/** A tiny nativeImage: a solid BGRA picture that knows its size. */
function fakeImage(width, height, fill = 7) {
  return {
    fill,
    isEmpty: () => width === 0 || height === 0,
    getSize: () => ({ width, height }),
    resize: ({ width: w, height: h }) => fakeImage(w, h, fill),
    toBitmap: () => Buffer.alloc(width * height * 4, fill),
    toJPEG: () => Buffer.from(`jpeg:${width}x${height}`),
  };
}
const fakeNative = {
  createFromBitmap: (buf, { width, height }) => ({ ...fakeImage(width, height), bitmap: buf }),
};

function fakeCapturer(name, { windows = [], missing = [] } = {}) {
  const calls = [];
  return {
    calls,
    async getSources({ types, thumbnailSize }) {
      calls.push({ types, thumbnailSize });
      if (types.includes('window')) return windows.map((title) => ({ name: title }));
      return ARRANGEMENTS[name].displays
        .filter((d) => !missing.includes(d.id))
        .map((d, i) => ({ display_id: String(d.id), name: `Screen ${i + 1}`, thumbnail: fakeImage(thumbnailSize.width, thumbnailSize.height, 10 + i) }));
    },
  };
}

function fakeSign(log) {
  return {
    async beforeCapture() { log.push('clear'); },
    flash(ids) { log.push(['flash', ids.map(String)]); return ids; },
  };
}

function deps(name, extra = {}) {
  const log = [];
  const capturer = fakeCapturer(name, extra);
  const realGet = capturer.getSources.bind(capturer);
  capturer.getSources = async (opts) => { if (opts.types.includes('screen')) log.push('picture'); return realGet(opts); };
  return {
    log,
    capturer,
    d: { desktopCapturer: capturer, screen: fakeScreen(name), nativeImage: fakeNative, lookSign: fakeSign(log), isLocked: () => false, focus: () => null, ...extra.d },
  };
}

// ── order, words, layout ────────────────────────────────────────────────────

test('screens are numbered like the computer agents: main first, then left to right', () => {
  const { displays, primaryId } = ARRANGEMENTS.threeInRow;
  assert.deepEqual(shots.orderDisplays(displays, primaryId).map((s) => [s.number, s.display.id, s.primary]), [[1, 2, true], [2, 1, false], [3, 3, false]]);
  const owner = shots.orderDisplays(ARRANGEMENTS.ownerPc.displays, ARRANGEMENTS.ownerPc.primaryId);
  assert.equal(shots.describe(owner), 'screen 1 (main, 1920x1080) and screen 2 (1920x1080, left of screen 1)');
});

test('words: real pixels at any scale, portrait above-left, three screens', () => {
  const mixed = shots.orderDisplays(ARRANGEMENTS.mixedDpi.displays, 1, fakeScreen('mixedDpi'));
  assert.equal(shots.describe(mixed), 'screen 1 (main, 2560x1440) and screen 2 (1920x1080, right of screen 1)');
  const portrait = shots.orderDisplays(ARRANGEMENTS.portraitAbove.displays, 1);
  assert.match(shots.describe(portrait), /screen 2 \(1080x1920, above and left of screen 1\)/);
});

test('layout keeps the arrangement and the long side within the size the tool always sent', () => {
  const owner = shots.orderDisplays(ARRANGEMENTS.ownerPc.displays, ARRANGEMENTS.ownerPc.primaryId);
  const out = shots.layoutPicture(owner, 1280);
  assert.equal(out.width, 1280);
  assert.equal(out.height, Math.round(1128 * (1280 / 3840)));
  const main = out.rects.find((r) => r.screen.primary);
  const left = out.rects.find((r) => !r.screen.primary);
  assert.ok(left.x < main.x, 'the left screen is drawn on the left');
  assert.ok(main.y > left.y, 'the main screen sits 48 px lower');
  const portrait = shots.layoutPicture(shots.orderDisplays(ARRANGEMENTS.portraitAbove.displays, 1), 1280);
  assert.ok(Math.max(portrait.width, portrait.height) <= 1280);
});

test('picking: screen number, the old 0-based displayId, every screen, or a clear error', () => {
  const owner = shots.orderDisplays(ARRANGEMENTS.ownerPc.displays, ARRANGEMENTS.ownerPc.primaryId);
  assert.equal(shots.pickTargets(owner, { screen: 2 }).targets[0].display.id, 2720137810);
  assert.equal(shots.pickTargets(owner, { displayId: 0 }).targets[0].primary, true);
  assert.equal(shots.pickTargets(owner, {}).targets.length, 2);
  assert.match(shots.pickTargets(owner, { screen: 3 }).error, /There is no screen 3\. This PC has screen 1 \(main/);
});

test('privacy: private browsing and password managers by title', () => {
  assert.deepEqual(shots.privateTitles(['Inbox - Outlook', 'New Incognito tab - Google Chrome', 'Vault - KeePassXC', 'InPrivate - Microsoft Edge', 'Bitwarden']).length, 4);
  assert.deepEqual(shots.privateTitles(['Passwords and keys', 'keepassing notes']), []);
});

// ── the capture ─────────────────────────────────────────────────────────────

test('owner PC: one picture of both screens, the words say so, sign after the picture on both', async () => {
  const { d, log, capturer } = deps('ownerPc');
  const r = await shots.captureScreens(d, {});
  assert.equal(r.success, true);
  assert.deepEqual(r.resolution, { width: 1280, height: 376 });
  assert.match(r.note, /^It shows all 2 screens in one picture, side by side as they stand: screen 1 \(main, 1920x1080\) and screen 2 \(1920x1080, left of screen 1\)\./);
  assert.deepEqual(r.screens.map((s) => s.number), [1, 2]);
  // Order: no old sign in the picture, the new sign only after it.
  assert.deepEqual(log, ['clear', 'picture', ['flash', ['1931309731', '2720137810']]]);
  // Window titles are read without pictures of them.
  assert.deepEqual(capturer.calls[0], { types: ['window'], thumbnailSize: { width: 0, height: 0 } });
});

test('the picture really holds both screens where they stand (left screen pixels on the left)', async () => {
  const { d } = deps('ownerPc');
  let made;
  d.nativeImage = { createFromBitmap: (buf, size) => { made = { buf, size }; return fakeImage(size.width, size.height); } };
  await shots.captureScreens(d, {});
  const at = (x, y) => made.buf[(y * made.size.width + x) * 4];
  assert.equal(at(5, 5), 10, 'left screen (listed first by Windows) at the left');
  assert.equal(at(1275, 370), 11, 'main screen at the right');
  assert.equal(at(1275, 2), 0, 'above the main screen: black, no screen there');
});

test('one screen by number: only that screen, its sign only', async () => {
  const { d, log } = deps('ownerPc');
  const r = await shots.captureScreens(d, { screen: 2 });
  assert.equal(r.success, true);
  assert.match(r.note, /^It shows only screen 2 \(1920x1080, left of screen 1\), one of 2 screens\./);
  assert.deepEqual(log.at(-1), ['flash', ['2720137810']]);
});

test('a one-screen PC keeps the old words (no note)', async () => {
  const { d } = deps('single');
  const r = await shots.captureScreens(d, {});
  assert.equal(r.success, true);
  assert.equal(r.note, '');
  assert.deepEqual(r.resolution, { width: 1280, height: 720 });
});

test('three screens and mixed scaling: every screen in, within the size', async () => {
  for (const name of ['threeInRow', 'mixedDpi', 'portraitAbove']) {
    const { d, log } = deps(name);
    const r = await shots.captureScreens(d, {});
    assert.equal(r.success, true, name);
    assert.ok(Math.max(r.resolution.width, r.resolution.height) <= 1280, name);
    assert.equal(log.at(-1)[1].length, ARRANGEMENTS[name].displays.length, name);
  }
});

test('a screen that cannot be read is named, black, and gets no sign', async () => {
  const { d, log } = deps('ownerPc', { missing: [2720137810] });
  const r = await shots.captureScreens(d, {});
  assert.equal(r.success, true);
  assert.match(r.note, /screen 2 \(1920x1080, left of screen 1\) could not be read and is black\./);
  assert.deepEqual(log.at(-1), ['flash', ['1931309731']]);
});

test('a private window anywhere: no picture, no sign, and the tool says why', async () => {
  const { d, log } = deps('ownerPc', { windows: ['Notes', 'Bank - Google Chrome (Incognito)'] });
  const r = await shots.captureScreens(d, {});
  assert.deepEqual(r, { success: false, code: 'PRIVATE_WINDOW', error: shots.PRIVATE });
  assert.deepEqual(log, []);
  const focused = deps('ownerPc', { d: { focus: () => ({ private: true }) } });
  assert.equal((await shots.captureScreens(focused.d, {})).code, 'PRIVATE_WINDOW');
});

test('Jarvis locked: nothing is read at all', async () => {
  const { d, log, capturer } = deps('ownerPc', { d: { isLocked: () => true } });
  const r = await shots.captureScreens(d, {});
  assert.equal(r.code, 'LOCKED');
  assert.deepEqual(capturer.calls, []);
  assert.deepEqual(log, []);
});

// ── the IPC handler ─────────────────────────────────────────────────────────

test('desktop-screenshot handler: every screen, and refused while Jarvis is locked', { skip: process.platform === 'linux' && 'desktopCapturer path; the Linux portal path is in screens-linux-portal.test.js' }, async () => {
  // Jarvis's lock lives in the IPC registry; a stand-in for it.
  let locked = false;
  const indexPath = path.join(__dirname, '..', '..', 'electron', 'main', 'ipc', 'index.js');
  require.cache[indexPath] = { id: indexPath, filename: indexPath, loaded: true, exports: { getFaceLockManager: () => ({ isLocked: () => locked }), getAwarenessManager: () => null } };
  const screen = fakeScreen('ownerPc');
  const capturer = fakeCapturer('ownerPc');
  Object.assign(electronStub, { screen, desktopCapturer: capturer, nativeImage: { ...fakeNative, createFromBuffer: () => fakeImage(0, 0) } });
  const { getLookSign } = require('../../electron/services/look-sign');
  const flashed = [];
  getLookSign().flash = (ids) => { flashed.push(ids.map(String)); return ids; };
  require('../../electron/services/desktop-manager').registerDesktopHandlers();

  const r = await invoke('desktop-screenshot', {});
  assert.equal(r.success, true);
  assert.match(r.note, /all 2 screens/);
  assert.deepEqual(flashed, [['1931309731', '2720137810']]);

  locked = true;
  const before = capturer.calls.length;
  const refused = await invoke('desktop-screenshot', {});
  assert.equal(refused.code, 'LOCKED');
  assert.equal(capturer.calls.length, before);
});

test('Linux: one screen is cut out of the whole-desktop picture, or the picture is kept whole', () => {
  const { cropForScreen, orderDisplays: order } = require('../../electron/services/screen-shots');
  const d = (id, x, y, width, height, scaleFactor = 1) => ({ id, bounds: { x, y, width, height }, scaleFactor });
  // Two screens side by side, the second one to the left of the main one.
  const two = order([d(1, 0, 0, 1920, 1080), d(2, -1280, 0, 1280, 1024)], 1);
  const picture = { width: 3200, height: 1080 };
  assert.deepEqual(cropForScreen(two, two[0], picture), { x: 1280, y: 0, width: 1920, height: 1080 });
  assert.deepEqual(cropForScreen(two, two[1], picture), { x: 0, y: 0, width: 1280, height: 1024 });
  // The same desktop pictured at twice the size (a 200% desktop).
  assert.deepEqual(cropForScreen(two, two[1], { width: 6400, height: 2160 }), { x: 0, y: 0, width: 2560, height: 2048 });
  // One above the other.
  const stacked = order([d(1, 0, 1080, 1920, 1080), d(2, 0, 0, 1920, 1080)], 1);
  assert.deepEqual(cropForScreen(stacked, stacked[0], { width: 1920, height: 2160 }), { x: 0, y: 1080, width: 1920, height: 1080 });
  // A picture whose shape does not fit the layout (screens at different scales): not cut.
  assert.equal(cropForScreen(two, two[0], { width: 3200, height: 1500 }), null);
  // One screen only, or nothing to go by: not cut.
  const one = order([d(1, 0, 0, 1920, 1080)], 1);
  assert.equal(cropForScreen(one, one[0], { width: 1920, height: 1080 }), null);
  assert.equal(cropForScreen(two, null, picture), null);
  assert.equal(cropForScreen(two, two[0], { width: 0, height: 0 }), null);
});

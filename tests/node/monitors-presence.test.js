'use strict';
// Living wallpaper and floating window with several screens (electron/services/desktop-presence.js).
// The wallpaper is ONE window over every screen; the page gets each screen's place as a fraction.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ARRANGEMENTS, fakeScreen, stubElectron } = require('./_monitors-fixtures');

const servicesDir = path.join(__dirname, '..', '..', 'electron', 'services');
const screen = fakeScreen('ownerPc');
const ipc = new Map();
stubElectron(servicesDir, {
  app: { isPackaged: false, getAppPath: () => servicesDir, getPath: () => os.tmpdir(), on: () => {} },
  BrowserWindow: class {},
  ipcMain: { handle: (channel, fn) => ipc.set(channel, fn), on: (channel, fn) => ipc.set(channel, fn) },
  powerMonitor: { on: () => {}, isOnBatteryPower: () => false },
  screen,
});
const { DesktopPresence, overlayBox, wallpaperLayout, fractionIn } = require('../../electron/services/desktop-presence');

const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-9, `${what || ''} ${a} vs ${b}`);
const real = (name) => ARRANGEMENTS[name].displays.map((d) => ({ ...d.real, primary: d.id === ARRANGEMENTS[name].primaryId }));

function fakeWin(bounds) {
  const sent = [];
  return {
    sent,
    bounds,
    isDestroyed: () => false,
    getBounds: () => bounds,
    getNormalBounds: () => bounds,
    setBounds(b) { this.bounds = bounds = b; },
    getNativeWindowHandle: () => Buffer.alloc(8),
    webContents: { send: (channel, payload) => sent.push({ channel, payload }) },
    last(channel) { return sent.filter((m) => m.channel === channel).pop()?.payload; },
    count(channel) { return sent.filter((m) => m.channel === channel).length; },
  };
}

function presence(name) {
  screen.set(name);
  const p = new DesktopPresence({ userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-presence-')), loadPage: () => {} });
  p.native = { place: async () => ({ ok: true }), acquire: async () => true, release: () => {}, stop: () => {}, on: () => {} };
  p.wallpaper = fakeWin({ x: 0, y: 0, width: 64, height: 64 });
  p.wallpaperStatus = 'on';
  return p;
}

// Every screen must be a box inside 0..1, no two may overlap, and exactly one is the primary.
function checkTiles(layout, name) {
  const { displays } = layout;
  assert.equal(displays.filter((d) => d.primary).length, 1, `${name}: one primary`);
  for (const d of displays) {
    for (const v of [d.x, d.y, d.width, d.height]) assert.ok(Number.isFinite(v) && v >= 0 && v <= 1 + 1e-9, `${name}: ${v}`);
    assert.ok(d.x + d.width <= 1 + 1e-9 && d.y + d.height <= 1 + 1e-9, `${name}: inside the window`);
  }
  for (let i = 0; i < displays.length; i += 1) {
    for (let j = i + 1; j < displays.length; j += 1) {
      const a = displays[i];
      const b = displays[j];
      const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      assert.ok(!(w > 1e-9 && h > 1e-9), `${name}: screens ${i} and ${j} overlap`);
    }
  }
}

test('wallpaperLayout: the owner\'s PC (second screen on the left, 48 px higher)', () => {
  const layout = wallpaperLayout(real('ownerPc'));
  assert.equal(layout.width, 3840);
  assert.equal(layout.height, 1128);
  const [left, primary] = layout.displays;
  assert.deepEqual(left, { x: 0, y: 0, width: 0.5, height: 1080 / 1128, primary: false });
  // The primary is the RIGHT half of the window and starts 48 px down: not at the window's corner.
  near(primary.x, 0.5);
  near(primary.y, 48 / 1128);
  near(primary.width, 0.5);
  near(primary.y + primary.height, 1);
  assert.equal(primary.primary, true);
  checkTiles(layout, 'ownerPc');
});

test('wallpaperLayout: every arrangement gives screens that tile the window without overlap', () => {
  for (const name of Object.keys(ARRANGEMENTS)) {
    const layout = wallpaperLayout(real(name));
    assert.equal(layout.displays.length, ARRANGEMENTS[name].displays.length);
    checkTiles(layout, name);
    // Fractions times the window size give back each screen's real size.
    layout.displays.forEach((d, i) => {
      near(d.width * layout.width, ARRANGEMENTS[name].displays[i].real.width, name);
      near(d.height * layout.height, ARRANGEMENTS[name].displays[i].real.height, name);
    });
  }
});

test('wallpaperLayout: portrait screen above-left, and three screens with the primary in the middle', () => {
  const portrait = wallpaperLayout(real('portraitAbove'));
  assert.equal(portrait.width, 3000);
  assert.equal(portrait.height, 3000);
  near(portrait.displays[0].x, 1080 / 3000); // the primary: right of and below the portrait screen
  near(portrait.displays[0].y, 1920 / 3000);
  assert.deepEqual(portrait.displays[1], { x: 0, y: 0, width: 0.36, height: 0.64, primary: false });

  const three = wallpaperLayout(real('threeInRow'));
  assert.equal(three.width, 5760);
  assert.equal(three.height, 1440);
  assert.deepEqual(three.displays.map((d) => d.primary), [false, true, false]);
  near(three.displays[1].x, 1920 / 5760);
  near(three.displays[2].x, 4480 / 5760);
  near(three.displays[2].y, 200 / 1440);
});

test('wallpaperLayout: empty and broken input', () => {
  assert.deepEqual(wallpaperLayout([]), { width: 0, height: 0, displays: [] });
  assert.deepEqual(wallpaperLayout(null), { width: 0, height: 0, displays: [] });
  assert.equal(wallpaperLayout([{ x: 0, y: 0, width: 0, height: 10 }, { x: 0, y: 0, width: 10, height: 10, primary: true }]).displays.length, 1);
});

test('the layout sent to the page is measured in REAL pixels (screens at 150% and 100%)', () => {
  const p = presence('mixedDpi');
  p._sendWallpaperLayout();
  const layout = p.wallpaper.last('presence:wallpaper-layout');
  // The window is 4480 real pixels wide: 2560 of them are the primary. In DIP it would be
  // 1707 of 3627 (47%) and the world would be drawn 10% of the window too narrow.
  assert.equal(layout.width, 4480);
  assert.equal(layout.height, 1440);
  near(layout.displays[0].width, 2560 / 4480);
  near(layout.displays[1].x, 2560 / 4480);
  near(layout.displays[1].height, 1080 / 1440);
  checkTiles(layout, 'mixedDpi');
});

test('the layout on the owner\'s PC: same answer as the pure maths', () => {
  const p = presence('ownerPc');
  p._sendWallpaperLayout();
  assert.deepEqual(p.wallpaper.last('presence:wallpaper-layout'), wallpaperLayout(real('ownerPc')));
});

test('a screen added, removed or changed while the wallpaper runs: window placed again and a new layout sent', async () => {
  const p = presence('ownerPc');
  let placed = 0;
  p.native.place = async () => { placed += 1; return { ok: true }; };
  p.registerIpc();
  for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) assert.equal(screen.listenerCount(event), 1, event);

  screen.set('single'); // the left monitor is unplugged
  screen.emit('display-removed');
  assert.equal(placed, 1);
  assert.deepEqual(p.wallpaper.last('presence:wallpaper-layout'), { width: 1920, height: 1080, displays: [{ x: 0, y: 0, width: 1, height: 1, primary: true }] });

  screen.set('threeInRow'); // two more are plugged in and the primary changes
  screen.emit('display-added');
  assert.equal(placed, 2);
  assert.equal(p.wallpaper.last('presence:wallpaper-layout').displays.length, 3);
  assert.equal(p.wallpaper.count('presence:wallpaper-layout'), 2);

  // Wallpaper off: nothing is sent and nothing is placed.
  p.wallpaperStatus = 'off';
  screen.emit('display-metrics-changed');
  assert.equal(placed, 2);
});

test('the floating window sits top-centre of the work area of the screen Jarvis is on', () => {
  const p = presence('ownerPc');
  const box = overlayBox('m');
  // No main window yet: the primary screen (work area starts at x 48: the taskbar is on the left).
  assert.deepEqual(p._overlayPosition(box), { x: 48 + (1872 - box.width) / 2, y: 0 });
  // Jarvis on the left screen (negative coordinates): the floating window goes there too.
  p.main = fakeWin({ x: -1700, y: 20, width: 1300, height: 900 });
  assert.deepEqual(p._overlayPosition(box), { x: -1872 + (1872 - box.width) / 2, y: -48 });
  // That screen goes away and Windows moves Jarvis to the primary: the next placement follows.
  screen.set('single');
  p.main = fakeWin({ x: 100, y: 100, width: 1300, height: 900 });
  assert.deepEqual(p._overlayPosition(box), { x: (1920 - box.width) / 2, y: 0 });
});

test('a display change moves a floating window that is on screen to its new place', () => {
  const p = presence('ownerPc');
  p.main = fakeWin({ x: -1700, y: 20, width: 1300, height: 900 });
  p.overlay = fakeWin({ x: 0, y: 0, width: 10, height: 10 });
  p.overlayOnScreen = true;
  p.registerIpc();
  screen.set('single');
  p.main = fakeWin({ x: 100, y: 100, width: 1300, height: 900 });
  screen.emit('display-removed');
  const box = overlayBox('m');
  assert.deepEqual(p.overlay.bounds, { x: (1920 - box.width) / 2, y: 0, width: box.width, height: box.height });
});

test('the glow follows the floating window on any screen, also at mixed scale factors', () => {
  const box = overlayBox('m');
  // Owner's PC, floating window on the left screen.
  let p = presence('ownerPc');
  p.overlay = fakeWin({ x: -1872 + (1872 - box.width) / 2, y: -48, width: box.width, height: box.height });
  p.overlayOnScreen = true;
  p._sendWallpaperFocus();
  let focus = p.wallpaper.last('presence:wallpaper-focus');
  assert.equal(focus.present, true);
  near(focus.x, (48 + 1872 / 2) / 3840); // the middle of the left screen's work area
  near(focus.y, (box.stage * 0.5) / 1128);

  // 150% primary + 100% monitor, floating window on the 100% monitor (DIP x from 1707).
  p = presence('mixedDpi');
  p.overlay = fakeWin({ x: 1707 + (1920 - box.width) / 2, y: 0, width: box.width, height: box.height });
  p.overlayOnScreen = true;
  p._sendWallpaperFocus();
  focus = p.wallpaper.last('presence:wallpaper-focus');
  near(focus.x, (2560 + 960) / 4480); // the middle of the second monitor, in real pixels
  near(focus.y, (box.stage * 0.5) / 1440);

  // ...and on the 150% primary the offset inside the window is scaled with it.
  p.overlay = fakeWin({ x: (1707 - box.width) / 2, y: 0, width: box.width, height: box.height });
  p._sendWallpaperFocus();
  focus = p.wallpaper.last('presence:wallpaper-focus');
  assert.ok(Math.abs(focus.x - 1280 / 4480) < 0.001, String(focus.x));
  assert.ok(Math.abs(focus.y - (box.stage * 0.5 * 1.5) / 1440) < 0.001, String(focus.y));
});

test('no floating window: the light rests on the primary screen wherever that is in the window', () => {
  const p = presence('ownerPc');
  p._sendWallpaperFocus();
  const focus = p.wallpaper.last('presence:wallpaper-focus');
  assert.equal(focus.present, false);
  near(focus.x, (1920 + 1920 * 0.7) / 3840);
  near(focus.y, (48 + 1080 * 0.42) / 1128);
  assert.deepEqual(fractionIn([{ x: -10, y: -10, width: 20, height: 20 }], { x: 0, y: 0 }), { x: 0.5, y: 0.5 });
});

test('the light moves to the notch the moment the notch shows, and back when it hides', () => {
  const p = presence('ownerPc');
  p.main = fakeWin({ x: -1700, y: 20, width: 1300, height: 900 }); // Jarvis on the left screen
  const win = fakeWin({ x: 0, y: 0, width: 10, height: 10 });
  win.showInactive = () => {};
  win.setAlwaysOnTop = () => {};
  win.setIgnoreMouseEvents = () => {};
  win.hide = () => {};
  p.overlay = win;
  p.overlayLoaded = true;
  p.wantOverlay = true;
  p.prefs.show = 'always';
  p._syncOverlay();
  assert.equal(p.overlayOnScreen, true);
  let focus = p.wallpaper.last('presence:wallpaper-focus');
  assert.equal(focus.present, true);
  near(focus.x, (48 + 1872 / 2) / 3840); // under the notch on the left screen, not the primary
  p.prefs.show = 'active';
  p._syncOverlay();
  assert.equal(p.overlayOnScreen, false);
  focus = p.wallpaper.last('presence:wallpaper-focus');
  assert.equal(focus.present, false);
});

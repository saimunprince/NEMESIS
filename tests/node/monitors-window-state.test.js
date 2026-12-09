'use strict';
// The main window's saved place against the screens that exist now (electron/services/window-state.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { fitToDisplays, restoreWindowState, trackWindowState, besideWindow, readState, cleanState } = require('../../electron/services/window-state');
const { ARRANGEMENTS, fakeScreen } = require('./_monitors-fixtures');

const DEFAULTS = { width: 1280, height: 820, minWidth: 1100, minHeight: 640 };
const fit = (saved, name) => fitToDisplays(saved, ARRANGEMENTS[name].displays, ARRANGEMENTS[name].primaryId, DEFAULTS);
const inside = (b, area) => b.x >= area.x && b.y >= area.y && b.x + b.width <= area.x + area.width && b.y + b.height <= area.y + area.height;
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-winstate-')), 'window-state.json');

test('nothing saved: centred on the primary screen, inside its work area', () => {
  const out = fit(null, 'ownerPc');
  // Exactly where Electron itself opens an unplaced 1280x820 window on this PC.
  assert.deepEqual(out, { bounds: { x: 344, y: 130, width: 1280, height: 820 }, maximized: false, restored: false });
});

test('saved on the screen to the LEFT of the primary (negative x and y): it goes back there unchanged', () => {
  const saved = { x: -1700, y: 20, width: 1300, height: 900, maximized: false };
  const out = fit(saved, 'ownerPc');
  assert.equal(out.restored, true);
  assert.deepEqual(out.bounds, { x: -1700, y: 20, width: 1300, height: 900 });
  assert.ok(inside(out.bounds, ARRANGEMENTS.ownerPc.displays[0].workArea));
});

test('saved on a portrait screen above the primary: kept there, narrowed to that screen (never under the minimum)', () => {
  const out = fit({ x: -1000, y: -1500, width: 1000, height: 900 }, 'portraitAbove');
  assert.equal(out.restored, true);
  // That screen is 1080 wide and the window may not be narrower than 1100: it starts at the screen's left edge.
  assert.deepEqual(out.bounds, { x: -1080, y: -1500, width: 1100, height: 900 });
});

test('the screen it was on is gone (monitor unplugged between runs): centred on the primary, size kept, maximised kept', () => {
  const saved = { x: -1700, y: 20, width: 1300, height: 900, maximized: true };
  const out = fit(saved, 'single');
  assert.equal(out.restored, false);
  assert.equal(out.maximized, true);
  assert.deepEqual(out.bounds, { x: 310, y: 70, width: 1300, height: 900 });
  assert.ok(inside(out.bounds, ARRANGEMENTS.single.displays[0].workArea));
});

test('a place no screen covers at all is never used', () => {
  for (const name of Object.keys(ARRANGEMENTS)) {
    const { displays, primaryId } = ARRANGEMENTS[name];
    const out = fit({ x: 50000, y: 30000, width: 1280, height: 820 }, name);
    const primary = displays.find((d) => d.id === primaryId);
    assert.equal(out.restored, false, name);
    assert.ok(out.bounds.x >= primary.workArea.x && out.bounds.y >= primary.workArea.y, name);
    assert.ok(out.bounds.x < primary.workArea.x + primary.workArea.width, name);
  }
});

test('only a sliver left on a screen does not count as being there', () => {
  // 40 px of the window's right edge on the left screen, the rest off every screen.
  const out = fit({ x: -1920 - 1240, y: 100, width: 1280, height: 820 }, 'ownerPc');
  assert.equal(out.restored, false);
  assert.deepEqual(out.bounds, { x: 344, y: 130, width: 1280, height: 820 });
});

test('partly off the edge of its screen: pulled fully inside the work area of that same screen', () => {
  const out = fit({ x: 1500, y: 700, width: 1280, height: 820 }, 'ownerPc'); // hanging off the primary's right and bottom
  assert.equal(out.restored, true);
  assert.deepEqual(out.bounds, { x: 640, y: 260, width: 1280, height: 820 });
  // Under the taskbar strip on the left of the secondary: moved out from under it.
  assert.equal(fit({ x: -1920, y: 0, width: 1280, height: 820 }, 'ownerPc').bounds.x, -1872);
});

test('straddling two screens: the one that holds most of the window wins', () => {
  const out = fit({ x: -300, y: 100, width: 1280, height: 820 }, 'ownerPc'); // 980 px on the primary, 300 on the left one
  assert.equal(out.restored, true);
  assert.equal(out.bounds.x, 48);
});

test('a window larger than the screen it returns to is made to fit', () => {
  const out = fit({ x: 2600, y: 250, width: 2400, height: 1300 }, 'threeInRow'); // third screen is 1280x1024
  assert.equal(out.restored, true);
  assert.deepEqual(out.bounds, { x: 2560, y: 200, width: 1280, height: 1024 });
});

test('screens with different scale factors: the place is in DIP and stays on its screen', () => {
  const out = fit({ x: 1800, y: 60, width: 1400, height: 900 }, 'mixedDpi');
  assert.equal(out.restored, true);
  assert.deepEqual(out.bounds, { x: 1800, y: 60, width: 1400, height: 900 });
  // The 150% panel has 1707 x 912 DIP of room: a window from the big monitor shrinks to it.
  const small = fit({ x: 100, y: 0, width: 1700, height: 1000 }, 'mixedDpi');
  assert.deepEqual(small.bounds, { x: 7, y: 0, width: 1700, height: 912 });
});

test('broken or partial files are ignored', () => {
  for (const bad of [null, 'x', {}, { x: 1, y: 2 }, { x: 'a', y: 0, width: 10, height: 10 }, { x: 0, y: 0, width: 0, height: 10 }, { x: NaN, y: 0, width: 5, height: 5 }]) {
    assert.equal(cleanState(bad), null);
    assert.equal(fit(bad, 'ownerPc').restored, false);
  }
  const file = tmpFile();
  fs.writeFileSync(file, '{not json');
  assert.equal(readState(file), null);
});

test('no screens reported: still a usable size', () => {
  const out = fitToDisplays(null, [], undefined, DEFAULTS);
  assert.deepEqual(out.bounds, { x: 0, y: 0, width: 1280, height: 820 });
});

test('restoreWindowState reads the file and the live screens', () => {
  const file = tmpFile();
  fs.writeFileSync(file, JSON.stringify({ x: -1700, y: 20, width: 1300, height: 900, maximized: true }));
  const screen = fakeScreen('ownerPc');
  assert.deepEqual(restoreWindowState({ file, screen, defaults: DEFAULTS }), { bounds: { x: -1700, y: 20, width: 1300, height: 900 }, maximized: true, restored: true });
  screen.set('single'); // the left monitor is unplugged before the next start
  assert.equal(restoreWindowState({ file, screen, defaults: DEFAULTS }).restored, false);
});

function fakeWindow(bounds) {
  const win = new EventEmitter();
  Object.assign(win, {
    normal: { ...bounds }, maximized: false, minimized: false, visible: true, fullScreen: false, destroyed: false, maximizeCalls: 0,
    isDestroyed: () => win.destroyed,
    getNormalBounds: () => win.normal,
    getBounds: () => win.normal,
    isMaximized: () => win.maximized && !win.minimized,
    isMinimized: () => win.minimized,
    isFullScreen: () => win.fullScreen,
    isVisible: () => win.visible,
    maximize: () => { win.maximizeCalls += 1; win.maximized = true; win.emit('maximize'); },
  });
  return win;
}

test('trackWindowState: moves and resizes are saved, the normal place is kept while maximised', () => {
  const file = tmpFile();
  const win = fakeWindow({ x: 100, y: 100, width: 1280, height: 820 });
  const tracker = trackWindowState(win, { file });
  win.normal = { x: -1700, y: 20, width: 1300, height: 900 };
  win.emit('move');
  tracker.save();
  assert.deepEqual(readState(file), { x: -1700, y: 20, width: 1300, height: 900, maximized: false });
  win.maximize();
  win.emit('close');
  assert.deepEqual(readState(file), { x: -1700, y: 20, width: 1300, height: 900, maximized: true });
});

test('trackWindowState: closed while minimised keeps "maximised"; a full-screen window is not saved', () => {
  const file = tmpFile();
  const win = fakeWindow({ x: 60, y: 60, width: 1280, height: 820 });
  trackWindowState(win, { file });
  win.maximize();
  win.minimized = true; // minimised to the floating window, then the app is quit
  win.emit('close');
  assert.equal(readState(file).maximized, true);

  const file2 = tmpFile();
  const full = fakeWindow({ x: 0, y: 0, width: 1920, height: 1080 });
  full.fullScreen = true;
  trackWindowState(full, { file: file2 }).save();
  assert.equal(readState(file2), null);
});

test('trackWindowState: a saved "maximised" waits for the first show of a hidden window, and is not lost before it', () => {
  const file = tmpFile();
  const win = fakeWindow({ x: 344, y: 130, width: 1280, height: 820 });
  win.visible = false; // quiet start
  const tracker = trackWindowState(win, { file, maximized: true });
  assert.equal(win.maximizeCalls, 0);
  tracker.save(); // quit before the window was ever opened
  assert.equal(readState(file).maximized, true);
  win.visible = true;
  win.emit('show');
  assert.equal(win.maximizeCalls, 1);
  win.emit('show');
  assert.equal(win.maximizeCalls, 1);
});

test('besideWindow: a side window opens centred on the screen Jarvis is on, not always on the primary', () => {
  const screen = fakeScreen('ownerPc');
  const onLeft = fakeWindow({ x: -1700, y: 20, width: 1300, height: 900 });
  assert.deepEqual(besideWindow(onLeft, screen, { width: 560, height: 720 }), { x: -1872 + (1872 - 560) / 2, y: -48 + 180, width: 560, height: 720 });
  const onPrimary = fakeWindow({ x: 344, y: 130, width: 1280, height: 820 });
  assert.deepEqual(besideWindow(onPrimary, screen, { width: 1100, height: 760 }), { x: 48 + 386, y: 160, width: 1100, height: 760 });
  // Larger than that screen: made to fit.
  screen.set('portraitAbove');
  const onPortrait = fakeWindow({ x: -1000, y: -1500, width: 900, height: 900 });
  assert.deepEqual(besideWindow(onPortrait, screen, { width: 1100, height: 760 }), { x: -1080, y: -1920 + 560, width: 1080, height: 760 });
  // No window, or a closed one: Electron decides.
  assert.deepEqual(besideWindow(null, screen, { width: 560, height: 720 }), {});
  onLeft.destroyed = true;
  assert.deepEqual(besideWindow(onLeft, screen, { width: 560, height: 720 }), {});
});

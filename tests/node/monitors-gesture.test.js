'use strict';
// Gesture control with several screens (electron/services/gesture-control.js + gesture-motor.js):
// the hand controls the screen the pointer is on, and the mouse library's idea of the desktop is
// refreshed when the screens change.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const { fakeScreen, stubElectron } = require('./_monitors-fixtures');

const servicesDir = path.join(__dirname, '..', '..', 'electron', 'services');
// This file tests the robotjs path with a stub; on a Wayland session the app would take the portal robot instead.
delete process.env.WAYLAND_DISPLAY;
const screen = fakeScreen('ownerPc');
let cursor = { x: 500, y: 500 };
screen.getCursorScreenPoint = () => cursor;

class FakeHud {
  constructor(opts) { this.opts = opts; this.sent = []; this.position = null; this.webContents = { send: (_c, m) => this.sent.push(m), setWindowOpenHandler() {}, on() {}, once() {} }; }
  isDestroyed() { return false; }
  destroy() {}
  on() {}
  setAlwaysOnTop() {}
  setIgnoreMouseEvents() {}
  setPosition(x, y) { this.position = { x, y }; }
}
stubElectron(servicesDir, {
  BrowserWindow: FakeHud,
  ipcMain: { handle() {}, on() {} },
  screen,
  globalShortcut: { register: () => true, unregister() {} },
  powerMonitor: { on() {} },
});

// A stand-in for the mouse library, loaded in place of the native one.
const robot = { moves: [], measured: 0, moveMouse(x, y) { this.moves.push({ x, y }); }, mouseToggle() {}, updateScreenMetrics() { this.measured += 1; } };
const robotPath = require.resolve('@jitsi/robotjs', { paths: [servicesDir] });
require.cache[robotPath] = { id: robotPath, filename: robotPath, loaded: true, exports: robot };

const { GestureControl } = require('../../electron/services/gesture-control');
const { GestureMotor } = require('../../electron/services/gesture-motor');

function started() {
  const g = new GestureControl({ userDataDir: os.tmpdir(), loadPage: () => {} });
  g.start();
  clearTimeout(g.startTimer);
  return g;
}

test('the hand controls the screen the pointer is on, also one left of the primary (negative coordinates)', () => {
  screen.set('ownerPc');
  cursor = { x: -412, y: 649 }; // on the left screen, as on the owner's PC when this was read
  const g = started();
  assert.deepEqual(g.motor.display, { x: -1920, y: -48, width: 1920, height: 1080 });
  const info = g._pickDisplay();
  assert.equal(info.aspect, 1920 / 1080);
  assert.ok(Math.abs(info.cursor.x - (1920 - 412) / 1919) < 1e-9);
  assert.ok(Math.abs(info.cursor.y - (649 + 48) / 1079) < 1e-9);
  // The hand's reach is that screen only: its corners map to that screen's corners.
  assert.deepEqual(g.motor.toDip(0, 0), { x: -1920, y: -48 });
  assert.deepEqual(g.motor.toDip(1, 1), { x: -1, y: 1031 });
  // The camera window is centred on the pointer, on that screen.
  assert.deepEqual(g.hud.opts.x, -412 - 160);
  g.stop();

  cursor = { x: 900, y: 300 }; // pointer on the primary: the next raised hand controls the primary
  const h = started();
  assert.deepEqual(h.motor.display, { x: 0, y: 0, width: 1920, height: 1080 });
  h.stop();
});

test('the mouse library measures the desktop at start and again when the screens change', () => {
  screen.set('ownerPc');
  cursor = { x: -412, y: 649 };
  robot.measured = 0;
  const g = started();
  assert.equal(robot.measured, 1);
  for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) assert.ok(screen.listenerCount(event) >= 1, event);

  // The left monitor is unplugged while a hand is in control; Windows puts the pointer on the primary.
  g.motor.engage(true);
  screen.set('single');
  cursor = { x: 960, y: 540 };
  g.hud.sent.length = 0;
  screen.emit('display-removed');
  assert.equal(robot.measured, 2);
  assert.equal(g.motor.engaged, false, 'the hand lets go');
  assert.deepEqual(g.motor.display, { x: 0, y: 0, width: 1920, height: 1080 });
  assert.deepEqual(g.hud.sent.map((m) => m.t), ['yield', 'cursor']);
  assert.deepEqual(g.hud.position, { x: 960 - 160, y: 540 - 160 });
  g.stop();

  // Off: a display change does nothing.
  screen.emit('display-added');
  assert.equal(robot.measured, 2);
});

test('pointer positions are converted per screen: 150% panel and 100% monitor', () => {
  screen.set('mixedDpi');
  const moves = [];
  const motor = new GestureMotor({
    robot: { moveMouse: (x, y) => moves.push({ x, y }), mouseToggle() {} },
    platform: 'win32',
    toPhysical: (p) => screen.dipToScreenPoint(p),
    getCursor: () => ({ x: 0, y: 0 }),
    setTimer: () => 1,
    clearTimer() {},
  });
  motor.engage(true);
  motor.setDisplay({ x: 0, y: 0, width: 1707, height: 960 }); // the 150% panel
  motor.down('left', 1, 1);
  assert.deepEqual(moves.pop(), { x: 2559, y: 1439 }); // its last real pixel
  motor.up('left');
  motor.setDisplay({ x: 1707, y: 0, width: 1920, height: 1080 }); // the 100% monitor to its right
  motor.down('left', 0, 0);
  assert.deepEqual(moves.pop(), { x: 2560, y: 0 }); // its first real pixel, not 1707
  motor.down('left', 1, 1);
  assert.deepEqual(moves.pop(), { x: 4479, y: 1079 });
});

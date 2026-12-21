'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const path = require('path');
const { createWaylandRobot, loadRobot, keysymForKey, helperPath } = require('../../electron/services/wayland-robot');

function fakeHelper(hello) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stdin = new EventEmitter();
  child.sent = [];
  child.stdin.write = (line) => { child.sent.push(JSON.parse(line)); return true; };
  child.stdin.end = () => {};
  const start = () => { setImmediate(() => child.stdout.emit('data', `${JSON.stringify(hello)}\n`)); return child; };
  return { child, start };
}
const READY = { ready: true, streams: [{ node: 7, x: 0, y: 0, width: 1920, height: 1080 }] };

test('wayland robot: key names become keysyms', () => {
  assert.strictEqual(keysymForKey('enter'), 0xff0d);
  assert.strictEqual(keysymForKey('control'), 0xffe3);
  assert.strictEqual(keysymForKey('command'), 0xffeb);
  assert.strictEqual(keysymForKey('f12'), 0xffc9);
  assert.strictEqual(keysymForKey('A'), 'a'.charCodeAt(0));
  assert.strictEqual(keysymForKey('audio_vol_up'), 0x1008ff13);
  assert.strictEqual(keysymForKey('no_such_key'), null);
});

test('wayland robot: robotjs calls become helper commands, in order', async () => {
  const { child, start } = fakeHelper(READY);
  const robot = createWaylandRobot({ start });
  await robot.whenReady();
  assert.deepStrictEqual(robot.getScreenSize(), { width: 1920, height: 1080 });
  assert.deepStrictEqual(robot.getMousePos(), { x: 960, y: 540 });
  robot.moveMouse(10.6, 20.2);
  robot.mouseClick('right', true);
  robot.scrollMouse(0, -3);
  robot.keyTap('t', ['control', 'shift']);
  robot.typeString('Hi');
  assert.deepStrictEqual(robot.getMousePos(), { x: 11, y: 20 });
  assert.deepStrictEqual(child.sent[0], { op: 'move', x: 11, y: 20 });
  assert.deepStrictEqual(child.sent.slice(1, 5).map((c) => [c.button, c.down]), [['right', true], ['right', false], ['right', true], ['right', false]]);
  assert.deepStrictEqual(child.sent[5], { op: 'scroll', dx: 0, dy: -3 });
  assert.deepStrictEqual(child.sent.slice(6, 12).map((c) => [c.keysym, c.down]), [[0xffe3, true], [0xffe1, true], [116, true], [116, false], [0xffe1, false], [0xffe3, false]]);
  assert.deepStrictEqual(child.sent.slice(12).map((c) => c.keysym), [72, 72, 105, 105]);
});

test('wayland robot: a drag holds the button between toggle calls', async () => {
  const { child, start } = fakeHelper(READY);
  const robot = createWaylandRobot({ start });
  await robot.whenReady();
  robot.mouseToggle('down', 'left');
  robot.dragMouse(50, 60);
  robot.mouseToggle('up', 'left');
  assert.deepStrictEqual(child.sent.map((c) => c.op), ['button', 'move', 'button']);
  assert.ok(child.sent[0].down && !child.sent[2].down);
});

test('wayland robot: a refusal rejects whenReady and every later call throws the reason', async () => {
  const { start } = fakeHelper({ ready: false, error: 'remote control was not allowed', denied: true });
  const robot = createWaylandRobot({ start });
  await assert.rejects(robot.whenReady(), /not allowed/);
  assert.throws(() => robot.moveMouse(1, 1), /not allowed/);
  assert.throws(() => robot.keyTap('enter'), /not allowed/);
});

test('wayland robot: unknown keys and buttons are refused; a helper that cannot start is reported', async () => {
  const { start } = fakeHelper(READY);
  const robot = createWaylandRobot({ start });
  await robot.whenReady();
  assert.throws(() => robot.keyTap('no_such_key'), /unknown key/);
  assert.throws(() => robot.mouseClick('fourth'), /unknown mouse button/);
  const broken = createWaylandRobot({ start: () => { throw new Error('ENOENT'); } });
  await assert.rejects(broken.whenReady(), /did not start/);
});

test('wayland robot: only a Linux Wayland session gets the portal robot', () => {
  assert.strictEqual(loadRobot({ platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0' } }).isWaylandPortal, true);
});

test('wayland robot: it runs the engine\'s one shared screen helper, not a session of its own', () => {
  assert.strictEqual(path.basename(helperPath()), 'linux_screen_helper.py');
  assert.ok(helperPath().includes(path.join('jarvis-voice', 'jarvis_voice')));
  const seen = [];
  const { start } = fakeHelper(READY);
  createWaylandRobot({ start: (python, args) => { seen.push([python, ...args]); return start(); }, helper: '/x/linux_screen_helper.py' }).whenReady();
  assert.deepStrictEqual(seen, [['/usr/bin/python3', '-I', '/x/linux_screen_helper.py', '--serve']]);
});

test('wayland robot: after the shared session ends, the next call starts the helper again', async () => {
  const first = fakeHelper(READY);
  const second = fakeHelper(READY);
  const starts = [first.start, second.start];
  const robot = createWaylandRobot({ start: () => starts.shift()() });
  await robot.whenReady();
  robot.moveMouse(1, 2);
  first.child.emit('exit', 0);   // the owner left, or the desktop closed the sharing
  robot.moveMouse(3, 4);
  await robot.whenReady();
  assert.deepStrictEqual(first.child.sent, [{ op: 'move', x: 1, y: 2 }]);
  assert.deepStrictEqual(second.child.sent, [{ op: 'move', x: 3, y: 4 }]);
});

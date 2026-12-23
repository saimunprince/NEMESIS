'use strict';
// Clean-room black-box tests for electron/services/gesture-motor.js (docs/cleanroom/services-a.md, section 11).
const test = require('node:test');
const assert = require('node:assert/strict');
const { GestureMotor, KEYS, YIELD_DIP, BUTTON_WATCHDOG_MS } = require('../../electron/services/gesture-motor');

function rig({ platform = 'win32', cursor = { x: 100, y: 100 } } = {}) {
  const calls = [];
  const state = { cursor };
  // The fake pointer follows what the motor sets (as the real one does).
  const robot = {
    moveMouse: (x, y) => { calls.push(['move', x, y]); state.cursor = { x, y }; },
    dragMouse: (x, y, b) => { calls.push(['drag', x, y, b]); state.cursor = { x, y }; },
    mouseToggle: (d, b) => calls.push(['toggle', d, b]),
    scrollMouse: (x, y) => calls.push(['scroll', x, y]),
    keyTap: (...a) => calls.push(['key', ...a]),
  };
  const clock = { t: 1000 };
  const timers = { set: 0, cleared: 0, fn: null };
  const moved = [];
  let yields = 0;
  const motor = new GestureMotor({
    robot, platform,
    getCursor: () => state.cursor,
    onMove: (p) => moved.push(p),
    onYield: () => { yields += 1; },
    now: () => clock.t,
    setTimer: (fn, ms) => { timers.set += 1; timers.fn = fn; timers.ms = ms; return timers.set; },
    clearTimer: () => { timers.cleared += 1; },
  });
  motor.setDisplay({ x: 0, y: 0, width: 1001, height: 501 });
  return { motor, calls, clock, timers, state, moved, yields: () => yields };
}

test('exports', () => {
  assert.equal(YIELD_DIP, 10);
  assert.equal(BUTTON_WATCHDOG_MS, 1500);
  assert.deepEqual(Object.keys(KEYS).sort(), ['darwin', 'linux', 'win32']);
  for (const os of Object.keys(KEYS)) {
    assert.deepEqual(Object.keys(KEYS[os]).sort(), ['back', 'desktop', 'forward', 'playpause', 'screenshot', 'taskview', 'vol_down', 'vol_up']);
  }
  assert.deepEqual(KEYS.win32.taskview, ['tab', ['command']]);
  assert.deepEqual(KEYS.win32.screenshot, ['s', ['command', 'shift']]);
  assert.deepEqual(KEYS.darwin.taskview, ['up', ['control']]);
  assert.deepEqual(KEYS.darwin.back, ['[', ['command']]);
  assert.deepEqual(KEYS.linux.taskview, ['command', []]);
  assert.deepEqual(KEYS.linux.screenshot, ['printscreen', []]);
});

test('toDip maps 0..1 onto the screen, clamped', () => {
  const { motor } = rig();
  motor.setDisplay({ x: -1920, y: -48, width: 1920, height: 1080 });
  assert.deepEqual(motor.toDip(0, 0), { x: -1920, y: -48 });
  assert.deepEqual(motor.toDip(1, 1), { x: -1, y: 1031 });
  assert.deepEqual(motor.toDip(-3, 7), { x: -1920, y: 1031 });
  motor.setDisplay({ x: 0, y: 0, width: 0, height: 10 });
  assert.deepEqual(motor.toDip(0, 0), { x: -1920, y: -48 }, 'a screen with no size is ignored');
});

test('nothing happens until engaged; target glides on a 16 ms timer', () => {
  const { motor, calls, timers, clock, moved } = rig();
  motor.target(0.5, 0.5);
  motor.down('left', 0.5, 0.5);
  motor.scroll(1, 1);
  assert.deepEqual(calls, []);
  motor.engage(true);
  motor.target(0.5, 0.5);
  assert.equal(timers.ms, 16);
  clock.t += 16; motor.tick();
  const [kind, x, y] = calls.at(-1);
  assert.equal(kind, 'move');
  assert.ok(x > 100 && x < 500 && y > 100 && y < 250, 'part of the way, not a jump');
  for (let i = 0; i < 100; i += 1) { clock.t += 16; motor.tick(); }
  assert.deepEqual(calls.at(-1), ['move', 500, 250]);
  assert.deepEqual(moved.at(-1), { x: 500, y: 250 });
  assert.ok(timers.cleared >= 1, 'the timer stops once settled');
  motor.target(NaN, 0.5);
});

test('down presses at the exact spot; up releases only a held button; only left and right', () => {
  const { motor, calls } = rig();
  motor.engage(true);
  motor.down('middle', 0, 0);
  assert.deepEqual(calls, []);
  motor.down('left', 1, 1);
  assert.deepEqual(calls, [['move', 1000, 500], ['toggle', 'down', 'left']]);
  motor.up('right');
  assert.equal(calls.length, 2);
  motor.up('left');
  assert.deepEqual(calls.at(-1), ['toggle', 'up', 'left']);
  motor.down('right');
  assert.deepEqual(calls.at(-1), ['toggle', 'down', 'right'], 'no position: press where the cursor is');
});

test('macOS drags with a button held', () => {
  const { motor, calls, clock } = rig({ platform: 'darwin' });
  motor.engage(true);
  motor.down('left', 0, 0);
  motor.target(1, 1);
  clock.t += 16; motor.tick();
  assert.equal(calls.at(-1)[0], 'drag');
  assert.equal(calls.at(-1)[3], 'left');
});

test('the real mouse moving more than 10 DIP takes control back', () => {
  const r = rig();
  r.motor.engage(true);
  r.motor.down('left', 0.5, 0.5);
  r.motor.target(0.6, 0.6);
  r.state.cursor = { x: 900, y: 50 };
  r.clock.t += 16; r.motor.tick();
  assert.equal(r.yields(), 1);
  assert.equal(r.motor.engaged, false);
  assert.deepEqual(r.calls.at(-1), ['toggle', 'up', 'left'], 'a held button is released');
});

test('a held button is released when the HUD goes quiet for 1.5 s; touch() keeps it', () => {
  const r = rig();
  r.motor.engage(true);
  r.motor.down('left', 0.5, 0.5);
  r.clock.t += 1400; r.motor.touch(); r.motor.tick();
  assert.equal(r.calls.filter((c) => c[1] === 'up').length, 0);
  r.clock.t += 1501; r.motor.tick();
  assert.deepEqual(r.calls.at(-1), ['toggle', 'up', 'left']);
});

test('engage(false) and dispose release every held button', () => {
  const r = rig();
  r.motor.engage(true);
  r.motor.down('left', 0, 0);
  r.motor.down('right', 0, 0);
  r.motor.dispose();
  assert.deepEqual(r.calls.filter((c) => c[0] === 'toggle' && c[1] === 'up').map((c) => c[2]).sort(), ['left', 'right']);
  assert.equal(r.motor.engaged, false);
});

test('scroll: notches per system, halves add up, clamped to ±40', () => {
  const w = rig();
  w.motor.engage(true);
  w.motor.scroll(0, 1);
  assert.deepEqual(w.calls.at(-1), ['scroll', 0, 120]);
  w.motor.scroll(-100, 0);
  assert.deepEqual(w.calls.at(-1), ['scroll', -4800, 0]);
  const l = rig({ platform: 'linux' });
  l.motor.engage(true);
  l.motor.scroll(0, 0.5);
  assert.equal(l.calls.length, 0);
  l.motor.scroll(0, 0.5);
  assert.deepEqual(l.calls.at(-1), ['scroll', 0, 1]);
  const m = rig({ platform: 'darwin' });
  m.motor.engage(true);
  m.motor.scroll(1, -1);
  assert.deepEqual(m.calls.at(-1), ['scroll', 24, -24]);
  m.motor.scroll(Infinity, 1);
  assert.equal(m.calls.length, 1);
});

test('action: only the fixed list; modifiers passed only when there are any', () => {
  const r = rig();
  assert.equal(r.motor.action('taskview'), true);
  assert.deepEqual(r.calls.at(-1), ['key', 'tab', ['command']]);
  assert.equal(r.motor.action('vol_up'), true);
  assert.deepEqual(r.calls.at(-1), ['key', 'audio_vol_up']);
  assert.equal(r.motor.action('toString'), false);
  assert.equal(r.motor.action('rm -rf'), false);
  const u = rig({ platform: 'freebsd' });
  assert.equal(u.motor.action('desktop'), true);
  assert.deepEqual(u.calls.at(-1), ['key', 'd', ['command']], 'an unknown system uses the Windows keys');
  const t = rig();
  t.motor.robot.keyTap = () => { throw new Error('x'); };
  assert.equal(t.motor.action('back'), false);
});

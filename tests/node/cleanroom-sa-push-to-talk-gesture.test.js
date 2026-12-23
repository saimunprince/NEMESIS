'use strict';
// Clean-room black-box tests for electron/services/push-to-talk-gesture.js (docs/cleanroom/services-a.md, section 13).
const test = require('node:test');
const assert = require('node:assert/strict');
const { PttGesture, FIRST_REPEAT_MARGIN_MS } = require('../../electron/services/push-to-talk-gesture');

function rig() {
  const timers = new Map();
  let id = 0;
  const g = new PttGesture({
    setTimer: (fn, ms) => { id += 1; timers.set(id, { fn, ms }); return id; },
    clearTimer: (h) => { timers.delete(h); },
  });
  const events = [];
  for (const e of ['press', 'hold', 'release', 'tap']) g.on(e, () => events.push(e));
  const fire = (ms) => { for (const [h, t] of [...timers]) if (t.ms === ms) { timers.delete(h); t.fn(); } };
  return { g, timers, events, fire };
}

test('defaults: 500 ms delay, 33 ms interval, release gap 143 ms, margin 220 ms', () => {
  const { g } = rig();
  assert.equal(FIRST_REPEAT_MARGIN_MS, 220);
  assert.equal(g.delayMs, 500);
  assert.equal(g.intervalMs, 33);
  assert.equal(g.releaseGapMs, 143);
});

test('setTiming: accepted only inside 100..2000 and 10..500; gap clamped to 120..600', () => {
  const { g } = rig();
  g.setTiming(50, 5);
  assert.equal(g.delayMs, 500);
  assert.equal(g.intervalMs, 33);
  g.setTiming('750', '10');
  assert.equal(g.delayMs, 750);
  assert.equal(g.intervalMs, 10);
  assert.equal(g.releaseGapMs, 120);
  g.setTiming(1000, 500);
  assert.equal(g.releaseGapMs, 600);
  g.setTiming(2001, 501);
  assert.equal(g.delayMs, 1000);
  assert.equal(g.intervalMs, 500);
});

test('one hotkey with no repeat: press, then tap after delay + 220 ms', () => {
  const { g, events, fire } = rig();
  g.hotkey();
  assert.deepEqual(events, ['press']);
  fire(720);
  assert.deepEqual(events, ['press', 'tap']);
  assert.equal(g.state, 'idle');
});

test('repeats: press, hold on the second, release when they stop for the gap', () => {
  const { g, events, fire, timers } = rig();
  g.hotkey();
  g.hotkey();
  assert.deepEqual(events, ['press', 'hold']);
  g.hotkey();
  g.hotkey();
  assert.deepEqual(events, ['press', 'hold'], 'later repeats only re-arm the gap');
  assert.equal([...timers.values()].filter((t) => t.ms === 143).length, 1);
  fire(143);
  assert.deepEqual(events, ['press', 'hold', 'release']);
  assert.equal(timers.size, 0);
});

test('reset: a pressed or held key counts as released; idle stays silent', () => {
  const a = rig();
  a.g.reset();
  assert.deepEqual(a.events, []);
  a.g.hotkey();
  a.g.reset();
  assert.deepEqual(a.events, ['press', 'release']);
  assert.equal(a.timers.size, 0);
  const b = rig();
  b.g.hotkey(); b.g.hotkey();
  b.g.reset();
  assert.deepEqual(b.events, ['press', 'hold', 'release']);
});

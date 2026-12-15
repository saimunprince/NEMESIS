'use strict';
// Plan S8: a real key-up ends a hold at once, without waiting for the repeat gap.
const test = require('node:test');
const assert = require('node:assert');
const { PttGesture } = require('../../electron/services/push-to-talk-gesture');

function clock() {
  let now = 0;
  const timers = new Map();
  let next = 1;
  return {
    setTimer: (fn, ms) => { const id = next++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimer: (id) => { timers.delete(id); },
    advance(ms) {
      now += ms;
      for (const [id, t] of [...timers]) if (t.at <= now) { timers.delete(id); t.fn(); }
    },
    pending: () => timers.size,
  };
}

function record(g) {
  const events = [];
  for (const type of ['press', 'hold', 'release', 'tap']) g.on(type, () => events.push(type));
  return events;
}

test('a held key released by key-up ends at once and leaves no timer', () => {
  const c = clock();
  const g = new PttGesture({ setTimer: c.setTimer, clearTimer: c.clearTimer });
  const events = record(g);
  g.hotkey();
  c.advance(500);
  g.hotkey();
  g.keyUp();
  assert.deepStrictEqual(events, ['press', 'hold', 'release']);
  assert.strictEqual(c.pending(), 0);
  c.advance(2000);
  assert.deepStrictEqual(events, ['press', 'hold', 'release']);
});

test('a short press with key-up is a tap right away', () => {
  const c = clock();
  const g = new PttGesture({ setTimer: c.setTimer, clearTimer: c.clearTimer });
  const events = record(g);
  g.hotkey();
  g.keyUp();
  assert.deepStrictEqual(events, ['press', 'tap']);
  assert.strictEqual(c.pending(), 0);
});

test('key-up when idle does nothing; without key-up the gap still releases', () => {
  const c = clock();
  const g = new PttGesture({ setTimer: c.setTimer, clearTimer: c.clearTimer });
  const events = record(g);
  g.keyUp();
  assert.deepStrictEqual(events, []);
  g.hotkey();
  c.advance(500);
  g.hotkey();
  c.advance(1000);
  assert.deepStrictEqual(events, ['press', 'hold', 'release']);
});

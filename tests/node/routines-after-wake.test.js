'use strict';
// "After I wake up" routines (routines.js `afterWake`, main.js learned wake time).
const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanSchedule, nextSlot, dueSlot, effectiveSchedule } = require('../../electron/services/routines');

const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime();

test('afterWake is kept only for daily and weekdays, and only when true', () => {
  assert.deepEqual(cleanSchedule({ type: 'daily', time: '08:00', afterWake: true }).value, { type: 'daily', time: '08:00', afterWake: true });
  assert.deepEqual(cleanSchedule({ type: 'weekdays', time: '08:00', afterWake: 'yes' }).value, { type: 'weekdays', time: '08:00' });
  assert.deepEqual(cleanSchedule({ type: 'weekly', time: '08:00', day: 1, afterWake: true }).value, { type: 'weekly', time: '08:00', day: 1 });
});

test('the learned wake time is used when there is one, the routine\'s own time otherwise', () => {
  const r = { schedule: { type: 'daily', time: '08:00', afterWake: true }, createdAt: at(1, 0) };
  assert.equal(nextSlot(r, at(18, 6), '07:15'), at(18, 7, 15));
  assert.equal(nextSlot(r, at(18, 6), null), at(18, 8));
  assert.equal(nextSlot(r, at(18, 6), 'garbage'), at(18, 8));
  // A routine without afterWake ignores the wake time.
  assert.equal(effectiveSchedule({ type: 'daily', time: '08:00' }, '07:15').time, '08:00');
});

test('a later wake time the same day never runs the routine twice', () => {
  const r = { schedule: { type: 'daily', time: '08:00', afterWake: true }, createdAt: at(1, 0), lastSlot: at(18, 7, 15) };
  assert.equal(dueSlot(r, at(18, 10), '08:30'), null);
  assert.equal(dueSlot(r, at(19, 9), '08:30'), at(19, 8, 30));
});

test('weekdays after wake skips the weekend', () => {
  const r = { schedule: { type: 'weekdays', time: '08:00', afterWake: true }, createdAt: at(1, 0) };
  // 19 Dec 2026 is a Saturday: the next slot is Monday the 21st.
  assert.equal(nextSlot(r, at(18, 12), '07:30'), at(21, 7, 30));
});

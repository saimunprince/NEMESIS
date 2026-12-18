'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { learnQuietHours, userTimestamps, findNights, MIN_NIGHTS } = require('../../electron/services/sleep-inference');

// Local time, like the user's clock.
const at = (day, h, m = 0) => new Date(2026, 11, day, h, m, 0, 0).getTime();
const NOW = at(20, 12);

/** One chat holding user messages at the given times (and an assistant reply after each). */
function chatsOf(times) {
  const messages = [];
  times.forEach((ts, i) => {
    messages.push({ id: `u${i}`, role: 'user', text: 'hi', timestamp: ts });
    messages.push({ id: `a${i}`, role: 'assistant', text: 'hello', timestamp: ts + 1000 });
  });
  return [{ id: 'c1', title: 't', messages, timestamp: NOW }];
}

/** A day of talk: every two hours from `wake` to `bed` (hour numbers; bed may be past 24). */
function day(d, wakeH, wakeM, bedH, bedM) {
  const out = [];
  const wake = at(d, wakeH, wakeM);
  const bed = bedH >= 24 ? at(d + 1, bedH - 24, bedM) : at(d, bedH, bedM);
  for (let t = wake; t < bed; t += 2 * 3600 * 1000) out.push(t);
  out.push(bed);
  return out;
}

test('learns a window that crosses midnight, without the noon mistake', () => {
  // Bedtimes 23:30 and 00:30 alternate: the plain median of minutes-of-day would be about noon.
  const times = [];
  for (let d = 10; d <= 19; d += 1) times.push(...day(d, 8, 0, d % 2 ? 24 : 23, 30));
  const r = learnQuietHours({ chats: chatsOf(times), now: NOW, current: { enabled: true, start: '22:00', end: '07:00' } });
  assert.equal(r.ok, true);
  assert.ok(['23:30', '00:00', '00:30'].includes(r.start), `start ${r.start}`);
  assert.equal(r.end, '08:00');
  assert.ok(r.nights >= MIN_NIGHTS);
  assert.equal(r.matches, false);
  assert.ok(r.driftMinutes >= 60);
});

test('matches when the settings already fit', () => {
  const times = [];
  for (let d = 10; d <= 19; d += 1) times.push(...day(d, 7, 0, 22, 0));
  const r = learnQuietHours({ chats: chatsOf(times), now: NOW, current: { enabled: true, start: '22:00', end: '07:00' } });
  assert.equal(r.ok, true);
  assert.equal(r.start, '22:00');
  assert.equal(r.end, '07:00');
  assert.equal(r.driftMinutes, 0);
  assert.equal(r.matches, true);
});

test('quiet hours switched off never "match"', () => {
  const times = [];
  for (let d = 10; d <= 19; d += 1) times.push(...day(d, 7, 0, 22, 0));
  const r = learnQuietHours({ chats: chatsOf(times), now: NOW, current: { enabled: false, start: '22:00', end: '07:00' } });
  assert.equal(r.matches, false);
});

test('an afternoon away is not a night, and only the longest silence of a night counts', () => {
  // 13:00 -> 18:00 is 5 h of silence but does not cover 03:30.
  const nights = findNights([at(10, 13), at(10, 18), at(10, 23), at(11, 2), at(11, 7)]);
  assert.equal(nights.length, 1);
  // 02:00 -> 07:00 (5 h) covers 03:30 and beats nothing else covering it.
  assert.equal(nights[0].start, at(11, 2));
});

test('a two-day absence is not a night', () => {
  assert.equal(findNights([at(10, 22), at(12, 9)]).length, 0);
});

test('too little history says so instead of guessing', () => {
  assert.equal(learnQuietHours({ chats: [], now: NOW }).reason, 'too_few_messages');
  const times = [];
  for (let d = 17; d <= 19; d += 1) times.push(...day(d, 8, 0, 23, 0));
  const r = learnQuietHours({ chats: chatsOf(times), now: NOW });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'too_few_nights');
});

test('only the user\'s own messages count, malformed entries are skipped', () => {
  const chats = [
    { id: 'a', messages: [{ role: 'user', timestamp: 5 }, { role: 'assistant', timestamp: 6 }, { role: 'user', timestamp: 'x' }, null] },
    null,
    { id: 'b' },
    { id: 'c', messages: [{ role: 'user', timestamp: 5 }, { role: 'user', timestamp: 3 }] },
  ];
  assert.deepEqual(userTimestamps(chats, 0), [3, 5]);
  assert.deepEqual(userTimestamps(chats, 4), [5]);
  assert.deepEqual(userTimestamps('nope', 0), []);
});

test('messages older than the window are left out', () => {
  const times = [];
  for (let d = 1; d <= 9; d += 1) times.push(...day(d, 7, 0, 22, 0));
  const r = learnQuietHours({ chats: chatsOf(times), now: NOW, days: 7 });
  assert.equal(r.ok, false);
});

test('now is required', () => {
  assert.throws(() => learnQuietHours({ chats: [] }));
});

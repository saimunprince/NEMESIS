'use strict';
// Clean-room acceptance tests for electron/services/memory/timefmt.js (docs/cleanroom/memory.md, A4).
// All times are built in local time, like the module.
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../../electron/services/memory/timefmt');

const D = 24 * 60 * 60 * 1000;
const MIN = 60 * 1000;
const at = (y, m, d, h = 0, mi = 0) => new Date(y, m, d, h, mi, 0).getTime();
const NOW = at(2026, 9, 7, 14, 30); // Wed 7 Oct 2026, 14:30 local

test('constants', () => {
  assert.equal(T.DAY, D);
  assert.deepEqual(T.WEEKDAY_NAMES, ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
});

test('startOfDay, absoluteDate, clockText', () => {
  assert.equal(T.startOfDay(NOW), at(2026, 9, 7));
  assert.equal(T.absoluteDate(at(2026, 8, 12, 18)), '12 Sep 2026');
  assert.equal(T.absoluteDate(at(2027, 0, 1)), '1 Jan 2027');
  assert.equal(T.clockText(at(2026, 1, 1, 0, 5)), '12:05 AM');
  assert.equal(T.clockText(at(2026, 1, 1, 12, 0)), '12:00 PM');
  assert.equal(T.clockText(at(2026, 1, 1, 17, 0)), '5:00 PM');
});

test('relativeTime counts calendar days and uses fixed bands', () => {
  const cases = [[0, 'today'], [-1, 'tomorrow'], [1, 'yesterday'], [2, '2 days ago'], [13, '13 days ago'], [14, '2 weeks ago'],
    [20, '3 weeks ago'], [59, '8 weeks ago'], [60, '2 months ago'], [100, '3 months ago'], [329, '11 months ago'],
    [330, 'about a year ago'], [549, 'about a year ago'], [550, '2 years ago'], [800, '2 years ago'], [-3, 'in 3 days'], [-20, 'in 3 weeks']];
  for (const [days, want] of cases) assert.equal(T.relativeTime(at(2026, 9, 7 - days, 12), NOW), want, String(days));
  // 23:00 last night seen at 09:00 is "yesterday", although only 10 hours passed.
  assert.equal(T.relativeTime(at(2026, 9, 6, 23), at(2026, 9, 7, 9)), 'yesterday');
  for (const bad of [0, -5, NaN, Infinity, undefined]) assert.equal(T.relativeTime(bad, NOW), '');
});

test('whenText adds the date only from 7 days away', () => {
  assert.equal(T.whenText(at(2026, 9, 4, 12), NOW), '3 days ago');
  assert.equal(T.whenText(at(2026, 8, 30, 12), NOW), '7 days ago (30 Sep 2026)');
  assert.equal(T.whenText(at(2026, 9, 17, 12), NOW), 'in 10 days (17 Oct 2026)');
  assert.equal(T.whenText(0, NOW), '');
});

test('dueText', () => {
  assert.equal(T.dueText(NOW + 10 * MIN, NOW), 'in 10 minutes (2:40 PM)');
  assert.equal(T.dueText(NOW + 12 * 1000, NOW), 'in 1 minute (2:30 PM)');
  assert.equal(T.dueText(NOW + 89 * MIN, NOW), 'in 89 minutes (3:59 PM)');
  assert.equal(T.dueText(NOW + 90 * MIN, NOW), 'today at 4:00 PM');
  assert.equal(T.dueText(NOW - 5 * MIN, NOW), 'today at 2:25 PM');
  assert.equal(T.dueText(at(2026, 9, 8, 9), NOW), 'tomorrow at 9:00 AM');
  assert.equal(T.dueText(at(2026, 9, 9, 17), NOW), 'on Fri 9 Oct 2026 at 5:00 PM');
});

test('parseWhen: accepted forms', () => {
  const cases = [
    ['+10m', NOW + 10 * MIN], ['+2h', NOW + 120 * MIN], ['+3d', NOW + 3 * D], ['in 5 minutes', NOW + 5 * MIN], ['+1.5h', NOW + 90 * MIN],
    ['17:00', at(2026, 9, 7, 17)], ['5pm', at(2026, 9, 7, 17)], ['5:30 pm', at(2026, 9, 7, 17, 30)],
    ['14:00', at(2026, 9, 8, 14)],                     // passed today -> tomorrow
    ['0:30', at(2026, 9, 8, 0, 30)], ['12am', at(2026, 9, 8, 0)], ['12pm', at(2026, 9, 8, 12)],
    ['today 17:00', at(2026, 9, 7, 17)],
    ['today', NOW + 60 * MIN],                         // morning passed -> one hour from now
    ['tomorrow', at(2026, 9, 8, 9)], ['tomorrow 9am', at(2026, 9, 8, 9)], ['tomorrow at 5pm', at(2026, 9, 8, 17)],
    ['Tomorrow   17:00', at(2026, 9, 8, 17)],
    ['fri', at(2026, 9, 9, 9)], ['friday 15:00', at(2026, 9, 9, 15)],
    ['wed 15:00', at(2026, 9, 7, 15)],                 // today's weekday, time still ahead
    ['wed', at(2026, 9, 14, 9)], ['wed 10:00', at(2026, 9, 14, 10)],
    ['2026-10-12', at(2026, 9, 12, 9)], ['2026-10-12 10:00', at(2026, 9, 12, 10)], ['2026-10-12T10:00', at(2026, 9, 12, 10)],
  ];
  for (const [text, want] of cases) assert.equal(T.parseWhen(text, NOW), want, text);
});

test('parseWhen: refused forms give null', () => {
  for (const bad of ['', null, undefined, 'soon', '5', '13pm', '24:00', 'today 10:00', '2020-01-01', '2040-01-01', '+2000d', 'next week']) {
    assert.equal(T.parseWhen(bad, NOW), null, String(bad));
  }
});

test('parseFactTime: numbers, words, offsets and dates; past allowed', () => {
  assert.equal(T.parseFactTime(1e11, NOW), null);
  assert.equal(T.parseFactTime(1e11 + 1, NOW), 1e11 + 1);
  assert.equal(T.parseFactTime(1.5e12 + 0.4, NOW), 1.5e12);
  assert.equal(T.parseFactTime(NaN, NOW), null);
  assert.equal(T.parseFactTime('now', NOW), NOW);
  assert.equal(T.parseFactTime('today', NOW), NOW);
  assert.equal(T.parseFactTime('yesterday', NOW), at(2026, 9, 6));
  assert.equal(T.parseFactTime('tomorrow', NOW), at(2026, 9, 8));
  assert.equal(T.parseFactTime('2 mo ago', NOW), NOW - 60 * D);
  assert.equal(T.parseFactTime('next week', NOW), NOW + 7 * D);
  assert.equal(T.parseFactTime('in 3 yrs', NOW), NOW + 3 * 365 * D);
  assert.equal(T.parseFactTime('2026-10-12 10:00:30', NOW), at(2026, 9, 12, 10));
  assert.equal(T.parseFactTime('2026-10-12T10:00:00+05:00', NOW), Date.parse('2026-10-12T10:00:00+05:00'));
  for (const bad of [null, '1000 days ago', '3 hours ago', '2026-10-12 24:00', '2026-02-30', 'next day']) {
    assert.equal(T.parseFactTime(bad, NOW), null, String(bad));
  }
});

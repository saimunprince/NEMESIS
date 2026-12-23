'use strict';
// Clean-room black-box tests for electron/services/awareness-timeline.js (docs/cleanroom/services-a.md, section 8).
// Times are built in local time, as the module formats local clock times.
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../../electron/services/awareness-timeline');

const MIN = 60 * 1000;
const at = (h, m = 0, day = 15) => new Date(2026, 5, day, h, m, 0, 0).getTime();

test('constants', () => {
  assert.equal(T.MIN_SEGMENT_MS, 45000);
  assert.equal(T.TITLE_SETTLE_MS, 15000);
  assert.equal(T.KEEP_MS, 18 * 60 * MIN);
  assert.equal(T.DAY_CUT_HOURS, 5);
  assert.ok(T.PRIVATE_APPS instanceof Set);
  for (const a of ['keepass', 'keepassxc', '1password', 'bitwarden', 'lastpass', 'dashlane', 'nordpass', 'enpass']) assert.ok(T.PRIVATE_APPS.has(a), a);
});

test('sanitizeFocus: .exe dropped, whitespace folded, titles cut at 110 with an ellipsis, private hidden', () => {
  assert.deepEqual(T.sanitizeFocus('Code.EXE', '  main.js \n — Visual   Studio Code '), { app: 'Code', title: 'main.js — Visual Studio Code', private: false });
  assert.deepEqual(T.sanitizeFocus('', ''), { app: 'unknown', title: '', private: false });
  assert.equal(T.sanitizeFocus('x'.repeat(80), 't').app.length, 60);
  const long = T.sanitizeFocus('chrome', 'a'.repeat(200));
  assert.equal(long.title, `${'a'.repeat(110)}…`);
  for (const title of ['InPrivate - Microsoft Edge', 'New Incognito tab', 'Private Browsing — Firefox', 'Mozilla Firefox Private Window']) {
    assert.deepEqual(T.sanitizeFocus('msedge.exe', title), { app: 'msedge', title: '(private)', private: true }, title);
  }
  assert.deepEqual(T.sanitizeFocus('KeePassXC.exe', 'Database'), { app: 'KeePassXC', title: '(private)', private: true });
  assert.deepEqual(T.sanitizeFocus('', 'incognito'), { app: 'unknown', title: '(private)', private: true });
  assert.equal(T.PRIVATE_TITLE.test('privately'), false, 'whole words only');
});

test('humanMinutes', () => {
  assert.equal(T.humanMinutes(0), '<1m');
  assert.equal(T.humanMinutes(29 * 1000), '<1m');
  assert.equal(T.humanMinutes(7 * MIN), '7m');
  assert.equal(T.humanMinutes(60 * MIN), '1h');
  assert.equal(T.humanMinutes(95 * MIN), '1h 35m');
});

test('dayKey: the day turns at 05:00 local time', () => {
  assert.equal(T.dayKey(at(4, 59, 16)), '2026-06-15');
  assert.equal(T.dayKey(at(5, 0, 16)), '2026-06-16');
  assert.equal(T.dayKey(at(23, 0, 16)), '2026-06-16');
});

test('Timeline.noteFocus: same app and title is no news; a quick title change edits the last entry', () => {
  const tl = new T.Timeline();
  const t0 = at(9);
  assert.equal(tl.noteFocus({ app: 'Code', title: 'a.js', private: false }, t0), true);
  assert.equal(tl.noteFocus({ app: 'Code', title: 'a.js', private: false }, t0 + MIN), false);
  assert.equal(tl.noteFocus({ app: 'Code', title: 'b.js', private: false }, t0 + 5000), true);
  assert.equal(tl.toJSON().length, 1);
  assert.equal(tl.toJSON()[0].title, 'b.js');
  assert.equal(tl.noteFocus({ app: 'Code', title: 'c.js', private: false }, t0 + 20000), true);
  assert.equal(tl.toJSON().length, 2);
  assert.deepEqual(tl.toJSON()[1], { t: t0 + 20000, kind: 'app', app: 'Code', title: 'c.js', private: false });
});

test('Timeline.add keeps time order; at most 600 entries', () => {
  const tl = new T.Timeline();
  tl.add({ t: 30, kind: 'start' });
  tl.add({ t: 10, kind: 'away' });
  tl.add({ t: 20, kind: 'back', mins: 1 });
  tl.add({ t: NaN, kind: 'x' });
  tl.add(null);
  assert.deepEqual(tl.toJSON().map((e) => e.t), [10, 20, 30]);
  for (let i = 0; i < 700; i += 1) tl.add({ t: 100 + i, kind: 'lock' });
  assert.equal(tl.toJSON().length, 600);
  assert.equal(tl.toJSON()[0].t, 200);
});

test('Timeline.load drops bad, future and older-than-18h entries; prune drops old ones', () => {
  const now = at(20);
  const tl = new T.Timeline();
  tl.load([
    { t: now - 19 * 60 * MIN, kind: 'start' },
    { t: now - 60 * MIN, kind: 'lock' },
    { t: now - 120 * MIN, kind: 'unlock' },
    { t: now + MIN, kind: 'wake' },
    { t: 'x', kind: 'app' },
    { t: now - MIN },
    null,
  ], now);
  assert.deepEqual(tl.toJSON().map((e) => e.kind), ['unlock', 'lock']);
  tl.load('nope', now);
  assert.deepEqual(tl.toJSON(), []);
  tl.add({ t: now - 10 * MIN, kind: 'lock' });
  assert.equal(tl.prune(now), false);
  assert.equal(tl.prune(now + 18 * 60 * MIN), true);
  assert.deepEqual(tl.toJSON(), []);
});

test('Timeline.digest: one line per app stretch, top two titles, events in words, the current app to "now"', () => {
  const tl = new T.Timeline();
  tl.add({ t: at(9, 0), kind: 'start' });
  tl.noteFocus({ app: 'Code', title: 'main.js', private: false }, at(9, 2));
  tl.noteFocus({ app: 'Code', title: 'util.js', private: false }, at(9, 30));
  tl.noteFocus({ app: 'Code', title: 'main.js', private: false }, at(9, 40));
  tl.noteFocus({ app: 'Explorer', title: 'Downloads', private: false }, at(10, 40)); // 20 s only
  tl.noteFocus({ app: 'chrome', title: 'Mail', private: false }, at(10, 40) + 20000);
  tl.add({ t: at(11, 0), kind: 'away' });
  tl.add({ t: at(11, 30), kind: 'back', mins: 30 });
  tl.add({ t: at(11, 31), kind: 'lock' });
  tl.add({ t: at(11, 32), kind: 'unlock' });
  tl.add({ t: at(11, 33), kind: 'sleep' });
  tl.add({ t: at(12, 33), kind: 'wake', mins: 60 });
  tl.add({ t: at(12, 34), kind: 'back' });
  tl.noteFocus({ app: 'Word', title: '', private: false }, at(12, 35));
  const lines = tl.digest(at(13, 0));
  assert.deepEqual(lines, [
    '09:00 Jarvis was opened',
    '09:02–10:40 (1h 38m) Code — "main.js"; "util.js"',
    '10:40–11:00 (20m) chrome — "Mail"',
    '11:00 stepped away from the computer',
    '11:30 came back after 30m',
    '11:31 locked the computer',
    '11:32 unlocked the computer',
    '11:33 computer went to sleep',
    '12:33 computer woke up after 1h',
    '12:34 came back',
    '12:35–now (25m) Word',
  ]);
});

test('Timeline.digest: only the last 12 h by default, and too many lines fold into one note', () => {
  const tl = new T.Timeline();
  const now = at(22);
  tl.add({ t: now - 13 * 60 * MIN, kind: 'start' });
  for (let i = 0; i < 20; i += 1) tl.add({ t: now - (20 - i) * MIN, kind: i % 2 ? 'unlock' : 'lock' });
  const lines = tl.digest(now);
  assert.equal(lines.length, 14);
  assert.equal(lines[0], '(earlier today: 7 more entries, not shown)');
  assert.ok(!lines.some((l) => l.includes('Jarvis was opened')));
  assert.equal(tl.digest(now, { maxLines: 30, sinceMs: 14 * 60 * 60 * 1000 }).length, 21);
});

test('DayLedger: active time and apps per 05:00 day; top apps without Jarvis and under 5 min', () => {
  const led = new T.DayLedger();
  const now = at(15, 0);
  led.note(now - 60 * MIN, 'Code', 40 * MIN);
  led.note(now - 10 * MIN, 'Jarvis', 30 * MIN);
  led.note(now - 5 * MIN, 'chrome', 10 * MIN);
  led.note(now - 4 * MIN, 'Notepad', 4 * MIN);
  led.note(now, '', 5 * MIN);
  led.note(now, 'x', 0);
  led.note(NaN, 'x', 5);
  assert.deepEqual(led.today(now), { activeMinutes: 89, firstSeenAt: now - 100 * MIN });
  assert.deepEqual(led.topApps(now), [{ name: 'Code', minutes: 40 }, { name: 'chrome', minutes: 10 }]);
  assert.deepEqual(led.topApps(now, 1), [{ name: 'Code', minutes: 40 }]);
  assert.equal(led.today(at(15, 0, 20)), null);
  assert.deepEqual(led.topApps(at(15, 0, 20)), []);
  const json = led.toJSON();
  assert.deepEqual(Object.keys(json), ['2026-06-15']);
  assert.deepEqual(Object.keys(json['2026-06-15']).sort(), ['activeMs', 'apps', 'first', 'last']);
});

test('DayLedger: at most 16 apps per day (the smallest goes), 8 days kept', () => {
  const led = new T.DayLedger();
  const t = at(12);
  for (let i = 0; i < 17; i += 1) led.note(t, `app${i}`, (i + 1) * MIN);
  const apps = Object.keys(led.toJSON()['2026-06-15'].apps);
  assert.equal(apps.length, 16);
  assert.ok(!apps.includes('app0'));
  for (let d = 1; d <= 10; d += 1) led.note(at(12, 0, d), 'a', MIN);
  assert.equal(Object.keys(led.toJSON()).length, 8);
});

test('DayLedger.lines: earlier days, newest first, "Yesterday", days under 5 active minutes skipped', () => {
  const led = new T.DayLedger();
  led.note(at(23, 30, 14), 'Code', 120 * MIN); // Sunday 14 June 2026 (21:30–23:30)
  led.note(at(2, 0, 15), 'chrome', 30 * MIN); // 02:00 on the 15th still belongs to the 14th
  led.note(at(10, 0, 12), 'Word', 3 * MIN); // too short
  led.note(at(18, 0, 11), 'Excel', 60 * MIN); // Thursday 11 June
  led.note(at(9, 0, 15), 'Code', 10 * MIN); // today (15th): not listed
  const lines = led.lines(at(12, 0, 15));
  assert.deepEqual(lines, [
    'Yesterday (Sun): at the computer 21:30–02:00, about 2h 30m of it active — mostly Code, chrome.',
    'Thu 11 Jun: at the computer 17:00–18:00, about 1h of it active — mostly Excel.',
  ]);
  assert.equal(led.lines(at(12, 0, 15), { max: 1 }).length, 1);
});

test('DayLedger.load: bad keys and entries dropped, future days dropped, last capped at now', () => {
  const led = new T.DayLedger();
  const now = at(12, 0, 15);
  led.load({
    '2026-06-14': { first: at(9, 0, 14), last: now + 60 * MIN, activeMs: -5, apps: { Code: 5 * MIN, bad: -1, zero: 0, ['y'.repeat(70)]: MIN } },
    '2026-6-14': { first: 1, last: 2, activeMs: 3 },
    '2026-06-16': { first: now + 1, last: now + 2, activeMs: 3 },
    '2026-06-13': { first: 'x', last: 2, activeMs: 3 },
  }, now);
  const days = led.toJSON();
  assert.deepEqual(Object.keys(days), ['2026-06-14']);
  assert.equal(days['2026-06-14'].last, now);
  assert.equal(days['2026-06-14'].activeMs, 0);
  assert.deepEqual(Object.keys(days['2026-06-14'].apps), ['Code', 'y'.repeat(60)]);
  led.load(null, now);
  assert.deepEqual(led.toJSON(), {});
});

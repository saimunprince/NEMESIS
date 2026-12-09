'use strict';
// B3 .ics calendars: the RFC 5545 parser, time zones (IANA, Windows, VTIMEZONE, DST gap / overlap)
// and recurrence (RRULE / RDATE / EXDATE / RECURRENCE-ID). No network, no files.
// The PC's zone is pinned so floating times and all-day events give the same answer everywhere.
// Run: node --test tests/node/mail-calendar-ics.test.js
process.env.TZ = 'America/New_York';

const test = require('node:test');
const assert = require('node:assert/strict');

const { parseIcs, expandEvents, parseLine, parseDuration, parseDateValue } = require('../../electron/services/mail-calendar/ics');
const { parseRrule, expandRule } = require('../../electron/services/mail-calendar/ics-rrule');
const { resolveZone } = require('../../electron/services/mail-calendar/ics-zones');

const Z = (s) => Date.parse(s);
const cal = (body, head = '') => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//test//EN\r\n${head}${body}END:VCALENDAR\r\n`;
const ev = (lines) => `BEGIN:VEVENT\r\n${lines.join('\r\n')}\r\nEND:VEVENT\r\n`;
const run = (text, from, to) => expandEvents(parseIcs(text), { fromMs: Z(from), toMs: Z(to) });
const iso = (list) => list.map((e) => new Date(e.start).toISOString());

const US_EASTERN_VTZ = [
  'BEGIN:VTIMEZONE', 'TZID:My Office Zone',
  'BEGIN:DAYLIGHT', 'TZOFFSETFROM:-0500', 'TZOFFSETTO:-0400', 'DTSTART:20070311T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU', 'END:DAYLIGHT',
  'BEGIN:STANDARD', 'TZOFFSETFROM:-0400', 'TZOFFSETTO:-0500', 'DTSTART:20071104T020000', 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU', 'END:STANDARD',
  'END:VTIMEZONE', '',
].join('\r\n');

// ── lines and values ──

test('content lines: quoted parameters may hold ":" ";" ","; several values; names upper-cased', () => {
  const p = parseLine('attendee;CN="Doe, Jane: PM";ROLE=REQ-PARTICIPANT;MEMBER="a@x.com","b@x.com":mailto:jane@x.com');
  assert.equal(p.name, 'ATTENDEE');
  assert.deepEqual(p.params.CN, ['Doe, Jane: PM']);
  assert.deepEqual(p.params.MEMBER, ['a@x.com', 'b@x.com']);
  assert.equal(p.value, 'mailto:jane@x.com');
  assert.equal(parseLine('no colon here'), null);
});

test('folded lines are joined, text escapes undone, the calendar name read', () => {
  const text = cal(ev(['UID:1', 'DTSTART:20261210T150000Z', 'DTEND:20261210T160000Z', 'SUMMARY:Budget\\, Q1\\; final\\nreview', 'DESCRIPTION:Line one of a long\r\n  description that was folded']), 'X-WR-CALNAME:Team\\, shared\r\n');
  const parsed = parseIcs(text);
  assert.equal(parsed.name, 'Team, shared');
  const { events } = expandEvents(parsed, { fromMs: Z('2026-12-10T00:00:00Z'), toMs: Z('2026-12-11T00:00:00Z') });
  assert.equal(events.length, 1);
  assert.equal(events[0].title, 'Budget, Q1; final review');
  assert.equal(events[0].notes, 'Line one of a long description that was folded');
  assert.equal(events[0].start, Z('2026-12-10T15:00:00Z'));
  assert.equal(events[0].end, Z('2026-12-10T16:00:00Z'));
});

test('a file that is not a calendar is refused', () => {
  assert.equal(parseIcs('<html>login</html>').ok, false);
  assert.equal(parseIcs('').ok, false);
});

test('DATE / DATE-TIME / DURATION values', () => {
  assert.deepEqual(parseDateValue('20261231'), { date: true, wall: Date.UTC(2026, 11, 31) });
  assert.deepEqual(parseDateValue('20261231T235900Z'), { wall: Date.UTC(2026, 11, 31, 23, 59), utc: true });
  assert.deepEqual(parseDateValue('20261231T235900'), { wall: Date.UTC(2026, 11, 31, 23, 59) });
  assert.equal(parseDateValue('20260230'), null);
  assert.equal(parseDateValue('2026-12-31'), null);
  assert.deepEqual(parseDuration('PT1H30M'), { nominalDays: 0, exactMs: 5400000 });
  assert.deepEqual(parseDuration('P1W'), { nominalDays: 7, exactMs: 0 });
  assert.deepEqual(parseDuration('P1DT12H'), { nominalDays: 1, exactMs: 43200000 });
  assert.equal(parseDuration('P'), null);
  assert.equal(parseDuration('PT'), null);
});

// ── time zones ──

test('TZID: IANA, Windows (Outlook) and vendor-prefixed names give the same instant', () => {
  for (const tzid of ['America/New_York', 'Eastern Standard Time', '/mozilla.org/20050126_1/America/New_York']) {
    const { events } = run(cal(ev(['UID:z', `DTSTART;TZID="${tzid}":20260715T090000`, `DTEND;TZID="${tzid}":20260715T100000`, 'SUMMARY:x'])), '2026-07-15T00:00:00Z', '2026-07-16T00:00:00Z');
    assert.equal(events[0].start, Z('2026-07-15T13:00:00Z'), tzid);
    assert.equal(events[0].end, Z('2026-07-15T14:00:00Z'), tzid);
  }
  const { events } = run(cal(ev(['UID:w', 'DTSTART;TZID=W. Europe Standard Time:20260115T090000', 'DURATION:PT30M', 'SUMMARY:x'])), '2026-01-15T00:00:00Z', '2026-01-16T00:00:00Z');
  assert.equal(events[0].start, Z('2026-01-15T08:00:00Z'));
  assert.equal(events[0].end, Z('2026-01-15T08:30:00Z'));
  // Asia/Dhaka: no daylight saving, +06:00.
  const d = run(cal(ev(['UID:d', 'DTSTART;TZID=Bangladesh Standard Time:20261210T100000', 'SUMMARY:x'])), '2026-12-10T00:00:00Z', '2026-12-11T00:00:00Z');
  assert.equal(d.events[0].start, Z('2026-12-10T04:00:00Z'));
});

test('a zone only the file defines (VTIMEZONE) follows its own daylight-saving rules', () => {
  const text = cal(ev(['UID:v', 'DTSTART;TZID=My Office Zone:20260115T090000', 'DTEND;TZID=My Office Zone:20260115T100000', 'RRULE:FREQ=MONTHLY;COUNT=8', 'SUMMARY:x']), US_EASTERN_VTZ);
  const { events, notes } = run(text, '2026-01-01T00:00:00Z', '2026-09-01T00:00:00Z');
  assert.deepEqual(notes, []);
  assert.deepEqual(iso(events), [
    '2026-01-15T14:00:00.000Z', '2026-02-15T14:00:00.000Z', '2026-03-15T13:00:00.000Z', '2026-04-15T13:00:00.000Z',
    '2026-05-15T13:00:00.000Z', '2026-06-15T13:00:00.000Z', '2026-07-15T13:00:00.000Z', '2026-08-15T13:00:00.000Z',
  ]);
});

test('an unknown zone with no VTIMEZONE uses the PC clock and says so', () => {
  const { events, notes } = run(cal(ev(['UID:u', 'DTSTART;TZID=Mars/Olympus:20261210T090000', 'SUMMARY:x'])), '2026-12-10T00:00:00Z', '2026-12-11T00:00:00Z');
  assert.equal(events[0].start, Z('2026-12-10T14:00:00Z')); // the PC (New York here)
  assert.deepEqual(notes, ['zone']);
});

test('DST gap: a time that does not exist uses the offset from before the gap (RFC 5545 3.3.5)', () => {
  const ny = resolveZone('America/New_York').zone;
  // 2026-03-08 02:30 does not exist in New York → 07:30Z (= 03:30 EDT).
  assert.equal(ny.toUtc(Date.UTC(2026, 2, 8, 2, 30)), Z('2026-03-08T07:30:00Z'));
  // 2026-11-01 01:30 happens twice → the first (EDT) = 05:30Z.
  assert.equal(ny.toUtc(Date.UTC(2026, 10, 1, 1, 30)), Z('2026-11-01T05:30:00Z'));
  assert.equal(ny.toUtc(Date.UTC(2026, 10, 1, 2, 30)), Z('2026-11-01T07:30:00Z'));
  // The same from a VTIMEZONE.
  const own = parseIcs(cal('', US_EASTERN_VTZ)).zones['My Office Zone']();
  assert.equal(own.toUtc(Date.UTC(2026, 2, 8, 2, 30)), Z('2026-03-08T07:30:00Z'));
  assert.equal(own.toUtc(Date.UTC(2026, 10, 1, 1, 30)), Z('2026-11-01T05:30:00Z'));
});

test('a weekly 09:00 meeting stays at 09:00 local across both clock changes', () => {
  const text = cal(ev(['UID:wk', 'DTSTART;TZID=America/New_York:20260302T090000', 'DTEND;TZID=America/New_York:20260302T093000', 'RRULE:FREQ=WEEKLY', 'SUMMARY:standup']));
  assert.deepEqual(iso(run(text, '2026-03-01T00:00:00Z', '2026-03-17T00:00:00Z').events), ['2026-03-02T14:00:00.000Z', '2026-03-09T13:00:00.000Z', '2026-03-16T13:00:00.000Z']);
  const fall = run(text, '2026-10-25T00:00:00Z', '2026-11-10T00:00:00Z').events;
  assert.deepEqual(iso(fall), ['2026-10-26T13:00:00.000Z', '2026-11-02T14:00:00.000Z', '2026-11-09T14:00:00.000Z']);
  assert.equal(fall[1].end - fall[1].start, 30 * 60000);
});

test('an overnight event that crosses the spring-forward change keeps its wall end time', () => {
  const text = cal(ev(['UID:on', 'DTSTART;TZID=America/New_York:20260307T220000', 'DTEND;TZID=America/New_York:20260308T060000', 'SUMMARY:night shift']));
  const [e] = run(text, '2026-03-07T00:00:00Z', '2026-03-09T00:00:00Z').events;
  assert.equal(e.start, Z('2026-03-08T03:00:00Z'));
  assert.equal(e.end, Z('2026-03-08T10:00:00Z')); // 06:00 EDT: 7 real hours
});

// ── recurrence ──

const rule = (text, start, endWall, extra = {}) => {
  const r = parseRrule(text);
  Object.assign(r, extra);
  return expandRule(r, start, { endWall }).map((w) => new Date(w).toISOString().slice(0, 16));
};

test('DAILY with INTERVAL and COUNT (DTSTART counts as the first)', () => {
  assert.deepEqual(rule('FREQ=DAILY;INTERVAL=2;COUNT=4', Date.UTC(2026, 0, 30, 9), Date.UTC(2027, 0, 1)), ['2026-01-30T09:00', '2026-02-01T09:00', '2026-02-03T09:00', '2026-02-05T09:00']);
});

test('WEEKLY BYDAY with UNTIL (inclusive)', () => {
  const out = rule('FREQ=WEEKLY;BYDAY=MO,WE,FR', Date.UTC(2026, 11, 7, 8), Date.UTC(2027, 0, 1), { untilWall: Date.UTC(2026, 11, 14, 8) });
  assert.deepEqual(out, ['2026-12-07T08:00', '2026-12-09T08:00', '2026-12-11T08:00', '2026-12-14T08:00']);
});

test('WEEKLY INTERVAL=2 depends on WKST (RFC 5545 example)', () => {
  const start = Date.UTC(1997, 7, 5, 9);
  assert.deepEqual(rule('FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST=MO', start, Date.UTC(1998, 0, 1)).map((s) => s.slice(0, 10)), ['1997-08-05', '1997-08-10', '1997-08-19', '1997-08-24']);
  assert.deepEqual(rule('FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST=SU', start, Date.UTC(1998, 0, 1)).map((s) => s.slice(0, 10)), ['1997-08-05', '1997-08-17', '1997-08-19', '1997-08-31']);
});

test('MONTHLY: last Friday, second Tuesday, the 31st (short months skipped), last weekday (BYSETPOS)', () => {
  assert.deepEqual(rule('FREQ=MONTHLY;BYDAY=-1FR;COUNT=3', Date.UTC(2026, 0, 30, 10), Date.UTC(2027, 0, 1)).map((s) => s.slice(0, 10)), ['2026-01-30', '2026-02-27', '2026-03-27']);
  assert.deepEqual(rule('FREQ=MONTHLY;BYDAY=2TU;COUNT=3', Date.UTC(2026, 0, 13, 10), Date.UTC(2027, 0, 1)).map((s) => s.slice(0, 10)), ['2026-01-13', '2026-02-10', '2026-03-10']);
  assert.deepEqual(rule('FREQ=MONTHLY;COUNT=4', Date.UTC(2026, 0, 31, 10), Date.UTC(2027, 0, 1)).map((s) => s.slice(0, 10)), ['2026-01-31', '2026-03-31', '2026-05-31', '2026-07-31']);
  assert.deepEqual(rule('FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3', Date.UTC(2026, 0, 31, 10), Date.UTC(2027, 0, 1)).map((s) => s.slice(0, 10)), ['2026-01-31', '2026-02-28', '2026-03-31']);
  assert.deepEqual(rule('FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=3', Date.UTC(2026, 0, 30, 17), Date.UTC(2027, 0, 1)).map((s) => s.slice(0, 10)), ['2026-01-30', '2026-02-27', '2026-03-31']);
  assert.deepEqual(rule('FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=1,15;COUNT=4', Date.UTC(2026, 0, 1, 9), Date.UTC(2027, 0, 1)).map((s) => s.slice(0, 10)), ['2026-01-01', '2026-01-15', '2026-04-01', '2026-04-15']);
});

test('YEARLY: 29 February only in leap years; 4th Thursday of November; BYYEARDAY', () => {
  assert.deepEqual(rule('FREQ=YEARLY;COUNT=3', Date.UTC(2024, 1, 29, 12), Date.UTC(2040, 0, 1)).map((s) => s.slice(0, 10)), ['2024-02-29', '2028-02-29', '2032-02-29']);
  assert.deepEqual(rule('FREQ=YEARLY;BYMONTH=11;BYDAY=4TH;COUNT=3', Date.UTC(2026, 10, 26, 12), Date.UTC(2040, 0, 1)).map((s) => s.slice(0, 10)), ['2026-11-26', '2027-11-25', '2028-11-23']);
  assert.deepEqual(rule('FREQ=YEARLY;BYYEARDAY=1,-1;COUNT=3', Date.UTC(2026, 0, 1, 0), Date.UTC(2040, 0, 1)).map((s) => s.slice(0, 10)), ['2026-01-01', '2026-12-31', '2027-01-01']);
  assert.deepEqual(rule('FREQ=YEARLY;BYDAY=1MO;COUNT=2', Date.UTC(2026, 0, 5, 9), Date.UTC(2040, 0, 1)).map((s) => s.slice(0, 10)), ['2026-01-05', '2027-01-04']);
});

test('BYHOUR adds times of day; unsupported rules give the first occurrence only', () => {
  assert.deepEqual(rule('FREQ=DAILY;BYHOUR=9,17;COUNT=3', Date.UTC(2026, 0, 1, 9), Date.UTC(2027, 0, 1)), ['2026-01-01T09:00', '2026-01-01T17:00', '2026-01-02T09:00']);
  assert.deepEqual(rule('FREQ=HOURLY;COUNT=5', Date.UTC(2026, 0, 1, 9), Date.UTC(2027, 0, 1)), ['2026-01-01T09:00']);
  assert.deepEqual(parseRrule('FREQ=YEARLY;BYWEEKNO=20').unsupported, ['BYWEEKNO']);
  const { events, notes } = run(cal(ev(['UID:h', 'DTSTART:20261210T090000Z', 'RRULE:FREQ=HOURLY;COUNT=5', 'SUMMARY:x'])), '2026-12-10T00:00:00Z', '2026-12-11T00:00:00Z');
  assert.equal(events.length, 1);
  assert.deepEqual(notes, ['rule']);
});

test('COUNT is counted from DTSTART even when the window starts later', () => {
  const text = cal(ev(['UID:c', 'DTSTART:20260101T090000Z', 'RRULE:FREQ=DAILY;COUNT=10', 'SUMMARY:x']));
  assert.equal(run(text, '2026-01-05T00:00:00Z', '2026-02-01T00:00:00Z').events.length, 6);
  assert.equal(run(text, '2026-01-11T00:00:00Z', '2026-02-01T00:00:00Z').events.length, 0);
});

test('a daily event from years ago still expands into today (no COUNT, no UNTIL)', () => {
  const text = cal(ev(['UID:old', 'DTSTART;TZID=America/New_York:20100104T083000', 'DURATION:PT15M', 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', 'SUMMARY:x']));
  const { events } = run(text, '2026-12-07T00:00:00Z', '2026-12-12T00:00:00Z');
  assert.deepEqual(iso(events), ['2026-12-07T13:30:00.000Z', '2026-12-08T13:30:00.000Z', '2026-12-09T13:30:00.000Z', '2026-12-10T13:30:00.000Z', '2026-12-11T13:30:00.000Z']);
});

test('UTC UNTIL against a zoned DTSTART (Google style) is inclusive', () => {
  const text = cal(ev(['UID:u2', 'DTSTART;TZID=America/New_York:20261201T090000', 'RRULE:FREQ=DAILY;UNTIL=20261203T140000Z', 'SUMMARY:x']));
  assert.deepEqual(iso(run(text, '2026-12-01T00:00:00Z', '2026-12-10T00:00:00Z').events), ['2026-12-01T14:00:00.000Z', '2026-12-02T14:00:00.000Z', '2026-12-03T14:00:00.000Z']);
});

test('EXDATE (zoned, several, and as a DATE) and RDATE', () => {
  const text = cal(ev([
    'UID:x', 'DTSTART;TZID=Europe/London:20261201T100000', 'DTEND;TZID=Europe/London:20261201T110000', 'RRULE:FREQ=DAILY;COUNT=6',
    'EXDATE;TZID=Europe/London:20261202T100000,20261203T100000', 'EXDATE;VALUE=DATE:20261205', 'RDATE;TZID=Europe/London:20261220T150000', 'SUMMARY:x',
  ]));
  assert.deepEqual(iso(run(text, '2026-12-01T00:00:00Z', '2026-12-31T00:00:00Z').events), ['2026-12-01T10:00:00.000Z', '2026-12-04T10:00:00.000Z', '2026-12-06T10:00:00.000Z', '2026-12-20T15:00:00.000Z']);
});

test('RECURRENCE-ID: a moved occurrence replaces the original; a cancelled one is gone', () => {
  const text = cal([
    ev(['UID:m1', 'DTSTART;TZID=America/New_York:20261207T100000', 'DTEND;TZID=America/New_York:20261207T110000', 'RRULE:FREQ=DAILY;COUNT=5', 'SUMMARY:sync']),
    ev(['UID:m1', 'RECURRENCE-ID;TZID=America/New_York:20261208T100000', 'DTSTART;TZID=America/New_York:20261208T150000', 'DTEND;TZID=America/New_York:20261208T153000', 'SUMMARY:sync (moved)']),
    ev(['UID:m1', 'RECURRENCE-ID:20261209T150000Z', 'DTSTART:20261209T150000Z', 'STATUS:CANCELLED', 'SUMMARY:sync']),
  ].join(''));
  const { events } = run(text, '2026-12-07T00:00:00Z', '2026-12-12T00:00:00Z');
  assert.deepEqual(events.map((e) => [new Date(e.start).toISOString(), e.title]), [
    ['2026-12-07T15:00:00.000Z', 'sync'],
    ['2026-12-08T20:00:00.000Z', 'sync (moved)'],
    ['2026-12-10T15:00:00.000Z', 'sync'],
    ['2026-12-11T15:00:00.000Z', 'sync'],
  ]);
});

test('all-day events: local midnight, DTEND not included, multi-day, yearly birthdays', () => {
  const text = cal([
    ev(['UID:a1', 'DTSTART;VALUE=DATE:20261224', 'DTEND;VALUE=DATE:20261227', 'SUMMARY:Holiday', 'TRANSP:TRANSPARENT']),
    ev(['UID:a2', 'DTSTART;VALUE=DATE:19900311', 'RRULE:FREQ=YEARLY', 'SUMMARY:Birthday']),
  ].join(''));
  const dec = run(text, '2026-12-25T05:00:00Z', '2026-12-26T05:00:00Z').events;
  assert.equal(dec.length, 1);
  assert.equal(dec[0].allDay, true);
  assert.equal(dec[0].start, new Date(2026, 11, 24).getTime());
  assert.equal(dec[0].end, new Date(2026, 11, 27).getTime());
  assert.equal(dec[0].busy, false);
  const b = run(text, '2027-03-01T00:00:00Z', '2027-04-01T00:00:00Z').events;
  assert.deepEqual(b.map((e) => [e.title, e.start]), [['Birthday', new Date(2027, 2, 11).getTime()]]);
  assert.equal(b[0].end, new Date(2027, 2, 12).getTime());
});

test('cancelled events are skipped; free / busy, organiser and attendees are read', () => {
  const text = cal([
    ev(['UID:k1', 'DTSTART:20261210T150000Z', 'STATUS:CANCELLED', 'SUMMARY:gone']),
    ev(['UID:k2', 'DTSTART:20261210T160000Z', 'DTEND:20261210T170000Z', 'SUMMARY:Review', 'LOCATION:Room 4',
      'ORGANIZER;CN=Rahim Khan:mailto:Rahim@Example.com',
      'ATTENDEE;CN="Ali, A";PARTSTAT=ACCEPTED:mailto:ali@example.com',
      'ATTENDEE;CUTYPE=ROOM;CN=Room 4:mailto:room4@example.com',
      'X-MICROSOFT-CDO-BUSYSTATUS:BUSY']),
    ev(['UID:k3', 'DTSTART:20261210T180000Z', 'SUMMARY:maybe', 'X-MICROSOFT-CDO-BUSYSTATUS:FREE']),
  ].join(''));
  const { events } = run(text, '2026-12-10T00:00:00Z', '2026-12-11T00:00:00Z');
  assert.deepEqual(events.map((e) => e.title), ['Review', 'maybe']);
  assert.equal(events[0].organizer, 'Rahim Khan');
  assert.equal(events[0].organizerEmail, 'rahim@example.com');
  assert.deepEqual(events[0].attendees, [{ name: 'Ali, A', email: 'ali@example.com', self: false, response: 'accepted' }]);
  assert.equal(events[0].location, 'Room 4');
  assert.equal(events[0].busy, true);
  assert.equal(events[1].busy, false);
});

test('floating times use the calendar zone (X-WR-TIMEZONE) when given, else the PC clock', () => {
  const body = ev(['UID:f', 'DTSTART:20261210T090000', 'SUMMARY:x']);
  assert.equal(run(cal(body), '2026-12-10T00:00:00Z', '2026-12-11T00:00:00Z').events[0].start, Z('2026-12-10T14:00:00Z'));
  assert.equal(run(cal(body, 'X-WR-TIMEZONE:Asia/Tokyo\r\n'), '2026-12-09T00:00:00Z', '2026-12-11T00:00:00Z').events[0].start, Z('2026-12-10T00:00:00Z'));
});

test('control characters and huge text from the file are cut and made plain', () => {
  const text = cal(ev(['UID:t', 'DTSTART:20261210T150000Z', `SUMMARY:\u0007Hi‮ there ${'x'.repeat(500)}`, 'DESCRIPTION:<b>bold</b> &amp; more']));
  const [e] = run(text, '2026-12-10T00:00:00Z', '2026-12-11T00:00:00Z').events;
  assert.ok(e.title.length <= 200);
  assert.ok(!/[\u0007‮]/.test(e.title));
  assert.equal(e.notes, 'bold & more');
});

test('jumping ahead to the window keeps the rhythm of INTERVAL (same result as walking from the start)', () => {
  for (const text of ['FREQ=WEEKLY;INTERVAL=3;BYDAY=TU,TH', 'FREQ=DAILY;INTERVAL=5', 'FREQ=MONTHLY;INTERVAL=7;BYDAY=-1MO', 'FREQ=YEARLY;INTERVAL=3;BYMONTH=6;BYMONTHDAY=15']) {
    const start = Date.UTC(2009, 4, 12, 9);
    const fromWall = Date.UTC(2026, 0, 1);
    const endWall = Date.UTC(2031, 0, 1);
    const all = expandRule(parseRrule(text), start, { endWall, max: 100000 }).filter((w) => w >= fromWall);
    const jumped = expandRule(parseRrule(text), start, { endWall, fromWall, max: 100000 });
    assert.deepEqual(jumped, all, text);
    assert.ok(all.length > 0, text);
  }
});

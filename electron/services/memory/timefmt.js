'use strict';
// Written from docs/cleanroom/memory.md (clean-room, 24 Dec 2026).
//
// Time wording for prompts ("3 weeks ago (12 Sep 2026)", "tomorrow at 5:00 PM") and the reverse:
// reading the short time phrases a model writes ("+10m", "fri 15:00", "3 days ago") into epoch
// milliseconds. Everything is in the machine's local time zone; day arithmetic goes through
// local calendar dates so daylight-saving changes do not shift results.

const DAY = 86400000;
const MINUTE = 60000;
const HOUR_MS = 3600000;
// Three-letter English names, cut from one string each (Sunday first, January first).
const threes = (s) => s.match(/.{3}/g);
const WEEKDAY_NAMES = threes('SunMonTueWedThuFriSat');
const MONTH_SHORT = threes('JanFebMarAprMayJunJulAugSepOctNovDec');
const FIVE_YEARS = 5 * 365 * DAY;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function startOfDay(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// Local midnight `offset` calendar days away from the day of ts.
function shiftDays(ts, offset) {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset).getTime();
}

// Signed number of calendar days from ts to now (positive = ts is in the past).
function calendarGap(ts, now) {
  return Math.round((startOfDay(now) - startOfDay(ts)) / DAY);
}

function absoluteDate(ts) {
  const d = new Date(ts);
  return `${d.getDate()} ${MONTH_SHORT[d.getMonth()]} ${d.getFullYear()}`;
}

function clockText(ts) {
  const d = new Date(ts);
  const h24 = d.getHours();
  const suffix = h24 < 12 ? 'AM' : 'PM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(d.getMinutes()).padStart(2, '0')} ${suffix}`;
}

function spanWords(n) {
  if (n < 14) return `${n} days`;
  if (n < 60) return `${Math.round(n / 7)} weeks`;
  if (n < 330) return `${Math.round(n / 30)} months`;
  if (n < 550) return 'about a year';
  return `${Math.round(n / 365)} years`;
}

function relativeTime(ts, now = Date.now()) {
  if (!isNum(ts) || ts <= 0) return '';
  const gap = calendarGap(ts, now);
  if (gap === 0) return 'today';
  if (gap === 1) return 'yesterday';
  if (gap === -1) return 'tomorrow';
  const words = spanWords(Math.abs(gap));
  return gap > 0 ? `${words} ago` : `in ${words}`;
}

function whenText(ts, now = Date.now()) {
  const rel = relativeTime(ts, now);
  if (!rel) return '';
  return Math.abs(calendarGap(ts, now)) >= 7 ? `${rel} (${absoluteDate(ts)})` : rel;
}

function dueText(ts, now = Date.now()) {
  const ahead = ts - now;
  if (ahead >= 0 && ahead < 90 * MINUTE) {
    const mins = Math.max(1, Math.round(ahead / MINUTE));
    return `in ${mins} ${mins === 1 ? 'minute' : 'minutes'} (${clockText(ts)})`;
  }
  const gap = calendarGap(ts, now);
  if (gap === 0) return `today at ${clockText(ts)}`;
  if (gap === -1) return `tomorrow at ${clockText(ts)}`;
  return `on ${WEEKDAY_NAMES[new Date(ts).getDay()]} ${absoluteDate(ts)} at ${clockText(ts)}`;
}

function tidy(value) {
  return String(value).trim().toLowerCase().replace(/\s+/g, ' ');
}

// "17:00", "5pm", "5:30 pm" -> { h, m }; undefined when the text is not a clock; null when it
// looks like a clock but is out of range.
function readClock(text) {
  let m = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (m) {
    const h = Number(m[1]);
    const mi = Number(m[2]);
    return h > 23 || mi > 59 ? null : { h, m: mi };
  }
  m = /^(\d{1,2})(?::(\d{2}))?\s?(am|pm)$/.exec(text);
  if (m) {
    let h = Number(m[1]);
    const mi = m[2] ? Number(m[2]) : 0;
    if (h < 1 || h > 12 || mi > 59) return null;
    if (h === 12) h = 0;
    if (m[3] === 'pm') h += 12;
    return { h, m: mi };
  }
  return undefined;
}

function atClock(dayTs, clock) {
  const d = new Date(dayTs);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), clock.h, clock.m, 0, 0).getTime();
}

// Unit spellings -> milliseconds, from "<spellings>" lists.
function unitTable(pairs) {
  const table = {};
  for (const [ms, spellings] of pairs) for (const w of spellings.split(' ')) table[w] = ms;
  return table;
}

// Short offsets of a follow-up ("+10m", "in 2 hours").
const UNIT_MS = unitTable([[DAY, 'days day d'], [HOUR_MS, 'hours hour hrs hr h'], [MINUTE, 'minutes minute mins min m']]);

const WEEKDAY_PREFIX = WEEKDAY_NAMES.map((n) => n.toLowerCase());

// Optional "[at] <clock>" tail: undefined tail -> fallback clock; bad clock -> null.
function tailClock(tail, fallback) {
  if (tail == null || tail === '') return fallback;
  const c = readClock(tail.replace(/^at /, ''));
  return c || null;
}

function readWhen(text, now) {
  let m = /^(?:\+|in ?)(\d+(?:\.\d+)?) ?([a-z]+)$/.exec(text);
  if (m) {
    const unit = UNIT_MS[m[2]];
    return unit ? Math.round(now + Number(m[1]) * unit) : null;
  }

  const bare = readClock(text);
  if (bare === null) return null;
  if (bare) {
    const today = atClock(now, bare);
    return today > now ? today : atClock(shiftDays(now, 1), bare);
  }

  m = /^today(?: (.+))?$/.exec(text);
  if (m) {
    if (!m[1]) return Math.max(atClock(now, { h: 9, m: 0 }), now + HOUR_MS);
    const c = tailClock(m[1]);
    return c ? atClock(now, c) : null;
  }

  m = /^tomorrow(?: (.+))?$/.exec(text);
  if (m) {
    const c = tailClock(m[1], { h: 9, m: 0 });
    return c ? atClock(shiftDays(now, 1), c) : null;
  }

  m = /^(\d{4})-(\d{2})-(\d{2})(?:[ t](.+))?$/.exec(text);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]) - 1;
    const d = Number(m[3]);
    const c = tailClock(m[4], { h: 9, m: 0 });
    if (!c) return null;
    const ts = new Date(y, mo, d, c.h, c.m, 0, 0);
    if (ts.getFullYear() !== y || ts.getMonth() !== mo || ts.getDate() !== d) return null;
    return ts.getTime();
  }

  m = /^([a-z]+)(?: (.+))?$/.exec(text);
  if (m) {
    const idx = WEEKDAY_PREFIX.indexOf(m[1].slice(0, 3));
    if (idx < 0) return null;
    const c = tailClock(m[2], { h: 9, m: 0 });
    if (!c) return null;
    const ahead = (idx - new Date(now).getDay() + 7) % 7;
    let ts = atClock(shiftDays(now, ahead), c);
    if (ts <= now) ts = atClock(shiftDays(now, ahead + 7), c);
    return ts;
  }
  return null;
}

// The "when" of a follow-up: strictly in the future and within five years, else null.
function parseWhen(value, now = Date.now()) {
  if (value == null) return null;
  const text = tidy(value);
  if (!text) return null;
  const ts = readWhen(text, now);
  if (!isNum(ts) || ts <= now || ts > now + FIVE_YEARS) return null;
  return ts;
}

// Coarser units for fact times ("3 weeks ago", "next month"); a month is 30 days, a year 365.
const FACT_UNIT = unitTable([
  [DAY * 365, 'years year yrs yr y'], [DAY * 30, 'months month mo'],
  [DAY * 7, 'weeks week wks wk w'], [DAY, 'days day d'],
]);

// When a fact started or stops being true. Past and future are both fine.
function parseFactTime(value, now = Date.now()) {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 1e11 ? Math.round(value) : null;
  }
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  const text = tidy(raw);
  if (!text) return null;

  if (text === 'now' || text === 'today') return now;
  if (text === 'yesterday') return startOfDay(now) - DAY;
  if (text === 'tomorrow') return startOfDay(now) + DAY;

  let m = /^(\d{1,3}) ?([a-z]+) ago$/.exec(text);
  if (m && FACT_UNIT[m[2]]) return now - Number(m[1]) * FACT_UNIT[m[2]];
  m = /^(?:\+|in ?)(\d{1,3}) ?([a-z]+)$/.exec(text);
  if (m && FACT_UNIT[m[2]]) return now + Number(m[1]) * FACT_UNIT[m[2]];
  m = /^(next|last) (week|month|year)$/.exec(text);
  if (m) return now + (m[1] === 'next' ? 1 : -1) * FACT_UNIT[m[2]];

  m = /^(\d{4})-(\d{2})-(\d{2})(?:[t ](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?(z|[+-]\d{2}:?\d{2})?$/.exec(text);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  if (m[6]) {
    let iso = raw;
    if (/[+-]\d{4}$/.test(iso)) iso = `${iso.slice(0, -2)}:${iso.slice(-2)}`;
    const parsed = Date.parse(iso);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const h = m[4] === undefined ? 0 : Number(m[4]);
  const mi = m[5] === undefined ? 0 : Number(m[5]);
  if (h > 23 || mi > 59) return null;
  const local = new Date(y, mo - 1, d, h, mi, 0, 0);
  if (local.getFullYear() !== y || local.getMonth() !== mo - 1 || local.getDate() !== d) return null;
  return local.getTime();
}

module.exports = {
  DAY, WEEKDAY_NAMES,
  startOfDay, absoluteDate, clockText, relativeTime, whenText, dueText, parseWhen, parseFactTime,
};

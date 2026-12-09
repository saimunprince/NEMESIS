'use strict';
/**
 * RFC 5545 recurrence rules (RRULE) for .ics calendars.
 *
 * Works on "wall" numbers (Date.UTC of the clock time in the event's own zone), so a weekly 09:00
 * meeting stays at 09:00 across a daylight-saving change; ics.js turns each wall time into a real
 * instant with the event's zone afterwards.
 *
 * Supported: FREQ = DAILY / WEEKLY / MONTHLY / YEARLY, INTERVAL, COUNT, UNTIL, BYDAY (with ordinals
 * such as 2MO or -1FR in MONTHLY / YEARLY), BYMONTHDAY (negative = from the end), BYMONTH,
 * BYYEARDAY, BYSETPOS, BYHOUR / BYMINUTE / BYSECOND (extra times of day), WKST.
 * Not supported: FREQ = HOURLY / MINUTELY / SECONDLY and BYWEEKNO. Such a rule gives only its first
 * occurrence and `unsupported` names the part, so the caller can say so instead of guessing.
 *
 * DTSTART always counts as the first occurrence (RFC 5545 §3.8.5.3), even when it does not match.
 */

const DAY = 86400000;
const WEEKDAYS = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
const FREQS = new Set(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']);
const MAX_PERIODS = 200000;

const ints = (text, min, max, { zero = false } = {}) => String(text || '')
  .split(',')
  .map((x) => Number.parseInt(x.trim(), 10))
  .filter((n) => Number.isInteger(n) && Math.abs(n) >= (zero ? 0 : 1) && Math.abs(n) <= max && n >= min);

/**
 * "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE" → rule object. UNTIL is left as text; the caller turns it
 * into a wall number (it may be a DATE, a UTC time or a floating time) and sets `untilWall`.
 */
function parseRrule(text) {
  const rule = { freq: '', interval: 1, count: null, untilText: '', untilWall: null, byday: [], bymonthday: [], bymonth: [], byyearday: [], bysetpos: [], byhour: [], byminute: [], bysecond: [], wkst: 1, unsupported: [] };
  for (const part of String(text || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 1) continue;
    const key = part.slice(0, eq).trim().toUpperCase();
    const value = part.slice(eq + 1).trim().toUpperCase();
    switch (key) {
      case 'FREQ': rule.freq = value; break;
      case 'INTERVAL': { const n = Number.parseInt(value, 10); rule.interval = Number.isInteger(n) && n >= 1 && n <= 10000 ? n : 1; break; }
      case 'COUNT': { const n = Number.parseInt(value, 10); rule.count = Number.isInteger(n) && n >= 1 ? Math.min(n, 100000) : null; break; }
      case 'UNTIL': rule.untilText = value; break;
      case 'BYDAY':
        rule.byday = value.split(',').map((x) => {
          const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(x.trim());
          if (!m) return null;
          const n = m[1] ? Number.parseInt(m[1], 10) : 0;
          return Math.abs(n) <= 53 ? { n, wd: WEEKDAYS[m[2]] } : null;
        }).filter(Boolean);
        break;
      case 'BYMONTHDAY': rule.bymonthday = ints(value, -31, 31); break;
      case 'BYMONTH': rule.bymonth = ints(value, 1, 12); break;
      case 'BYYEARDAY': rule.byyearday = ints(value, -366, 366); break;
      case 'BYSETPOS': rule.bysetpos = ints(value, -366, 366); break;
      case 'BYHOUR': rule.byhour = ints(value, 0, 23, { zero: true }); break;
      case 'BYMINUTE': rule.byminute = ints(value, 0, 59, { zero: true }); break;
      case 'BYSECOND': rule.bysecond = ints(value, 0, 60, { zero: true }); break;
      case 'WKST': if (value in WEEKDAYS) rule.wkst = WEEKDAYS[value]; break;
      case 'BYWEEKNO': rule.unsupported.push('BYWEEKNO'); break;
      default: break;
    }
  }
  if (!FREQS.has(rule.freq)) rule.unsupported.push(rule.freq ? `FREQ=${rule.freq}` : 'FREQ');
  return rule;
}

// ── calendar arithmetic on wall numbers (UTC fields, no zone) ──

const dayStart = (w) => Math.floor(w / DAY) * DAY;
const fields = (w) => { const d = new Date(w); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), wd: d.getUTCDay() }; };
const dateOf = (y, m, d) => Date.UTC(y, m - 1, d);
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const daysInYear = (y) => ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 366 : 365);
const yearDay = (w) => { const f = fields(w); return Math.round((dayStart(w) - dateOf(f.y, 1, 1)) / DAY) + 1; };

function monthDayOk(rule, day) {
  if (!rule.bymonthday.length) return true;
  const f = fields(day);
  const dim = daysInMonth(f.y, f.m);
  return rule.bymonthday.some((n) => (n > 0 ? n : dim + 1 + n) === f.d);
}
function yearDayOk(rule, day) {
  if (!rule.byyearday.length) return true;
  const f = fields(day);
  const diy = daysInYear(f.y);
  const yd = yearDay(day);
  return rule.byyearday.some((n) => (n > 0 ? n : diy + 1 + n) === yd);
}
const monthOk = (rule, day) => !rule.bymonth.length || rule.bymonth.includes(fields(day).m);
const weekdayOk = (rule, day) => !rule.byday.length || rule.byday.some((b) => b.wd === fields(day).wd);

/** Days in [firstDay, lastDay] that match BYDAY with ordinals counted inside that span. */
function bydayInSpan(rule, firstDay, lastDay) {
  const out = new Set();
  for (const b of rule.byday) {
    const all = [];
    const first = fields(firstDay).wd;
    for (let d = firstDay + (((b.wd - first) + 7) % 7) * DAY; d <= lastDay; d += 7 * DAY) all.push(d);
    if (b.n === 0) all.forEach((d) => out.add(d));
    else {
      const pick = b.n > 0 ? all[b.n - 1] : all[all.length + b.n];
      if (pick !== undefined) out.add(pick);
    }
  }
  return [...out];
}

/** The days of one month that the rule names (MONTHLY, and YEARLY with BYMONTH). */
function monthDays(rule, y, m, startDayOfMonth) {
  const first = dateOf(y, m, 1);
  const dim = daysInMonth(y, m);
  const last = dateOf(y, m, dim);
  let days;
  if (rule.bymonthday.length) {
    days = rule.bymonthday.map((n) => (n > 0 ? n : dim + 1 + n)).filter((d) => d >= 1 && d <= dim).map((d) => dateOf(y, m, d));
    if (rule.byday.length) days = days.filter((d) => weekdayOk(rule, d));
  } else if (rule.byday.length) {
    days = bydayInSpan(rule, first, last);
  } else {
    days = startDayOfMonth <= dim ? [dateOf(y, m, startDayOfMonth)] : [];
  }
  return days.filter((d) => yearDayOk(rule, d));
}

/** The candidate days of one period, sorted, de-duplicated. */
function periodDays(rule, freq, periodStart, start) {
  const s = fields(start);
  let days = [];
  if (freq === 'DAILY') {
    const d = periodStart;
    if (monthOk(rule, d) && monthDayOk(rule, d) && yearDayOk(rule, d) && weekdayOk(rule, d)) days = [d];
  } else if (freq === 'WEEKLY') {
    const wanted = rule.byday.length ? rule.byday.map((b) => b.wd) : [s.wd];
    for (let i = 0; i < 7; i += 1) {
      const d = periodStart + i * DAY;
      if (wanted.includes(fields(d).wd) && monthOk(rule, d)) days.push(d);
    }
  } else if (freq === 'MONTHLY') {
    const f = fields(periodStart);
    if (!rule.bymonth.length || rule.bymonth.includes(f.m)) days = monthDays(rule, f.y, f.m, s.d);
  } else if (freq === 'YEARLY') {
    const y = fields(periodStart).y;
    if (rule.bymonth.length) {
      for (const m of rule.bymonth) days.push(...monthDays(rule, y, m, s.d));
    } else if (rule.byyearday.length) {
      const diy = daysInYear(y);
      days = rule.byyearday.map((n) => (n > 0 ? n : diy + 1 + n)).filter((n) => n >= 1 && n <= diy).map((n) => dateOf(y, 1, 1) + (n - 1) * DAY)
        .filter((d) => monthDayOk(rule, d) && weekdayOk(rule, d));
    } else if (rule.bymonthday.length) {
      for (let m = 1; m <= 12; m += 1) days.push(...monthDays(rule, y, m, s.d));
    } else if (rule.byday.length) {
      days = bydayInSpan(rule, dateOf(y, 1, 1), dateOf(y, 12, 31));
    } else if (s.d <= daysInMonth(y, s.m)) {
      days = [dateOf(y, s.m, s.d)]; // 29 February: leap years only
    }
  }
  return [...new Set(days)].sort((a, b) => a - b);
}

/** The times of day (ms after midnight): BYHOUR × BYMINUTE × BYSECOND, else DTSTART's own. */
function timesOfDay(rule, start) {
  const t = start - dayStart(start);
  const h0 = Math.floor(t / 3600000);
  const mi0 = Math.floor((t % 3600000) / 60000);
  const s0 = Math.floor((t % 60000) / 1000);
  const ms0 = t % 1000;
  const hs = rule.byhour.length ? rule.byhour : [h0];
  const ms = rule.byminute.length ? rule.byminute : [mi0];
  const ss = rule.bysecond.length ? rule.bysecond : [s0];
  const out = [];
  for (const h of hs) for (const m of ms) for (const s of ss) out.push(((h * 60 + m) * 60 + s) * 1000 + ms0);
  return [...new Set(out)].sort((a, b) => a - b);
}

function periodStartOf(freq, start, wkst) {
  const day = dayStart(start);
  const f = fields(day);
  if (freq === 'WEEKLY') return day - (((f.wd - wkst) + 7) % 7) * DAY;
  if (freq === 'MONTHLY') return dateOf(f.y, f.m, 1);
  if (freq === 'YEARLY') return dateOf(f.y, 1, 1);
  return day;
}

function nextPeriod(freq, periodStart, interval) {
  if (freq === 'DAILY') return periodStart + interval * DAY;
  if (freq === 'WEEKLY') return periodStart + interval * 7 * DAY;
  const f = fields(periodStart);
  if (freq === 'MONTHLY') { const idx = (f.y * 12 + (f.m - 1)) + interval; return dateOf(Math.floor(idx / 12), (idx % 12) + 1, 1); }
  return dateOf(f.y + interval, 1, 1);
}

/** The last period start (whole INTERVALs from `period`) at least one interval before `target`. */
function skipTo(rule, period, target) {
  const { freq, interval } = rule;
  if (freq === 'DAILY' || freq === 'WEEKLY') {
    const step = interval * (freq === 'WEEKLY' ? 7 : 1) * DAY;
    const k = Math.floor((target - period) / step) - 1;
    return k > 0 ? period + k * step : period;
  }
  const a = fields(period);
  const b = fields(target);
  if (freq === 'MONTHLY') {
    const months = (b.y * 12 + b.m) - (a.y * 12 + a.m);
    const k = Math.floor(months / interval) - 1;
    if (k <= 0) return period;
    const idx = (a.y * 12 + (a.m - 1)) + k * interval;
    return dateOf(Math.floor(idx / 12), (idx % 12) + 1, 1);
  }
  const k = Math.floor((b.y - a.y) / interval) - 1;
  return k > 0 ? dateOf(a.y + k * interval, 1, 1) : period;
}

/**
 * The occurrences of a rule, as wall numbers, in order. DTSTART is the first.
 * @param {object} rule      parseRrule() result, with `untilWall` set by the caller (or null)
 * @param {number} start     DTSTART as a wall number
 * @param {object} o
 * @param {number} o.endWall stop after this (exclusive upper bound of what the caller needs)
 * @param {number} [o.fromWall] occurrences before this are counted (COUNT) but not returned
 * @param {number} [o.max]   return at most this many
 * @returns {number[]}
 */
function expandRule(rule, start, { endWall, fromWall = -Infinity, max = 2000 } = {}) {
  const out = [];
  const take = (w) => { if (w >= fromWall) out.push(w); };
  if (!(start <= endWall)) return out;
  take(start);
  if (rule.unsupported.length) return out;
  let count = 1;
  if (rule.count !== null && count >= rule.count) return out;
  const times = timesOfDay(rule, start);
  let period = periodStartOf(rule.freq, start, rule.wkst);
  // Without COUNT nothing before the window matters: jump to just before it (whole intervals, so
  // the rhythm stays the same). An event that began years ago then costs no more than a new one.
  if (rule.count === null && Number.isFinite(fromWall) && fromWall > period) period = skipTo(rule, period, fromWall);
  for (let i = 0; i < MAX_PERIODS; i += 1) {
    if (period > endWall) break;
    if (rule.untilWall !== null && period > rule.untilWall) break;
    let set = [];
    for (const d of periodDays(rule, rule.freq, period, start)) for (const t of times) set.push(d + t);
    if (rule.bysetpos.length && set.length) {
      const n = set.length;
      set = [...new Set(rule.bysetpos.map((p) => (p > 0 ? set[p - 1] : set[n + p])).filter((x) => x !== undefined))].sort((a, b) => a - b);
    }
    for (const w of set) {
      if (w <= start) continue;
      if (rule.untilWall !== null && w > rule.untilWall) return out;
      if (w > endWall) return out;
      take(w);
      count += 1;
      if (out.length >= max) return out;
      if (rule.count !== null && count >= rule.count) return out;
    }
    period = nextPeriod(rule.freq, period, rule.interval);
  }
  return out;
}

module.exports = { parseRrule, expandRule, WEEKDAYS, DAY };

// Dependency-free 5-field cron, local time — the format the voice brain's
// harness (Claude Code CronCreate) writes to `~/.claude/scheduled_tasks.json`.
//
//   minute hour day-of-month month day-of-week
//
// Each field: `*`, a number, a range `a-b`, a step `*/n`, `a-b/n` or `a/n`
// (a up to the field's max), and comma lists of those. Month and weekday also
// accept three-letter names (JAN, MON). Sunday is 0 or 7.
// When both day-of-month and day-of-week are restricted (not `*`) a day
// matches if EITHER matches (standard cron OR rule); otherwise both must.
//
// One-shot reminders: the harness pins minute / hour / day / month and leaves
// the weekday `*` ("30 14 28 2 *"); the year is the first such date at or
// after the reminder was created — `oneShotTime` (same rule as
// jarvis-voice/jarvis_voice/schedules.py `one_shot_time`).

const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'dom', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12, names: ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'], base: 1 },
  { name: 'dow', min: 0, max: 7, names: ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'], base: 0 },
];

const MINUTE_MS = 60 * 1000;
// Enough days to reach the next 29 February restricted to a weekday (up to 28 years apart).
const MAX_SCAN_DAYS = 366 * 29;
const cache = new Map();

function toNumber(token, field) {
  if (/^\d{1,2}$/.test(token)) return Number(token);
  if (field.names) {
    const index = field.names.indexOf(token.toUpperCase());
    if (index >= 0) return index + field.base;
  }
  return NaN;
}

function parseField(text, field) {
  const values = new Set();
  for (const part of text.split(',')) {
    const match = /^(\*|[A-Za-z0-9]+(?:-[A-Za-z0-9]+)?)(?:\/(\d{1,2}))?$/.exec(part);
    if (!match) return null;
    const step = match[2] !== undefined ? Number(match[2]) : 1;
    if (!(step >= 1)) return null;
    let from = field.min;
    let to = field.max;
    if (match[1] !== '*') {
      const [a, b] = match[1].split('-');
      from = toNumber(a, field);
      // "a/n" runs from a to the field's max; a bare "a" is a single value.
      to = b !== undefined ? toNumber(b, field) : match[2] !== undefined ? field.max : from;
    }
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < field.min || to > field.max || from > to) return null;
    for (let v = from; v <= to; v += step) values.add(v);
  }
  return values;
}

/** Parsed expression, or null when it is not a valid 5-field cron. */
function parse(expr) {
  const key = String(expr ?? '').trim().replace(/\s+/g, ' ');
  if (cache.has(key)) return cache.get(key);
  const parts = key.split(' ');
  let result = null;
  if (parts.length === 5) {
    const sets = parts.map((part, i) => parseField(part, FIELDS[i]));
    if (sets.every(Boolean)) {
      const dow = new Set([...sets[4]].map((d) => d % 7));
      result = {
        minutes: [...sets[0]].sort((a, b) => a - b),
        hours: [...sets[1]].sort((a, b) => a - b),
        dom: sets[2],
        months: sets[3],
        dow,
        domStar: parts[2] === '*',
        dowStar: parts[4] === '*',
      };
    }
  }
  if (cache.size > 500) cache.clear();
  cache.set(key, result);
  return result;
}

function dayMatches(spec, date) {
  if (!spec.months.has(date.getMonth() + 1)) return false;
  const domHit = spec.dom.has(date.getDate());
  const dowHit = spec.dow.has(date.getDay());
  if (spec.domStar && spec.dowStar) return true;
  if (spec.domStar) return dowHit;
  if (spec.dowStar) return domHit;
  return domHit || dowHit;
}

/** Does `date` (local time, to the minute) match the expression? */
function matches(expr, date) {
  const spec = parse(expr);
  const d = date instanceof Date ? date : new Date(date);
  if (!spec || Number.isNaN(d.getTime())) return false;
  return dayMatches(spec, d) && spec.hours.includes(d.getHours()) && spec.minutes.includes(d.getMinutes());
}

/** First matching minute strictly after `date` (a Date), or null (invalid / never). */
function nextAfter(expr, date) {
  const spec = parse(expr);
  const from = date instanceof Date ? date : new Date(date);
  if (!spec || Number.isNaN(from.getTime())) return null;
  const after = from.getTime();
  for (let offset = 0; offset <= MAX_SCAN_DAYS; offset += 1) {
    const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() + offset);
    if (!dayMatches(spec, day)) continue;
    for (const hour of spec.hours) {
      for (const minute of spec.minutes) {
        const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute);
        // A local time skipped by a daylight-saving jump does not exist: no slot.
        if (at.getHours() !== hour || at.getMinutes() !== minute) continue;
        if (at.getTime() > after) return at;
      }
    }
  }
  return null;
}

/**
 * Time (epoch ms) of a one-shot reminder whose minute / hour / day / month are
 * pinned and weekday is `*`: the first such date at or after its creation
 * (2 minutes of slack — the harness may write a :00 / :30 slot just before it).
 * Any other shape → null (use nextAfter from the creation time instead).
 */
function oneShotTime(expr, createdAtMs, nowMs = Date.now()) {
  const parts = String(expr ?? '').trim().split(/\s+/);
  if (parts.length !== 5 || parts[4] !== '*' || !parts.slice(0, 4).every((p) => /^\d{1,2}$/.test(p))) return null;
  const [minute, hour, day, month] = parts.slice(0, 4).map(Number);
  if (minute > 59 || hour > 23 || day < 1 || day > 31 || month < 1 || month > 12) return null;
  const base = new Date(createdAtMs > 0 ? createdAtMs : nowMs);
  for (const year of [base.getFullYear(), base.getFullYear() + 1]) {
    const at = new Date(year, month - 1, day, hour, minute);
    if (at.getMonth() !== month - 1 || at.getDate() !== day) continue; // 31 Nov / 29 Feb in a common year
    if (at.getTime() >= base.getTime() - 2 * MINUTE_MS) return at.getTime();
  }
  return null;
}

module.exports = { parse, matches, nextAfter, oneShotTime };

'use strict';
// Ported from the owner's Zoya repo (backend/sleep_inference.py; the "five real nights" rule from
// backend/zoya_quiet.py).
/**
 * Learned quiet hours: when the user is really asleep, read from when they stop and start talking.
 *
 * Quiet hours (notify-center.js) are typed by hand once ("22:00 to 07:00") and then nobody changes
 * them when life changes. This reads the user's own message times in the chat file (chats.json,
 * `role: 'user'`, `timestamp` in ms) and finds the long silence of each night. The median of those
 * nights is a SUGGESTION. It is never applied by itself: Settings shows it with a button, and the
 * user decides.
 *
 * What changed from Zoya, on purpose:
 *   - One night per night. Zoya kept every silence of 4 h or more, so a long afternoon away counted
 *     as a night too. Here a silence counts only when it covers 03:30 local time, and of the
 *     silences covering the same 03:30 only the longest is kept.
 *   - Bedtimes on both sides of midnight. Zoya took the plain median of minutes-of-day, so 23:30
 *     and 00:30 gave 12:00 (noon). Here a bedtime before noon counts as "after midnight" (minute
 *     + 24 h) before the median is taken.
 *   - A silence longer than 16 h is time away (a trip, a closed laptop), not a night, and is left out.
 *   - Five nights before any answer (Zoya's quiet rule), and the window rounded to 15 minutes.
 *
 * Pure: no files, no clock of its own. main.js hands in the chats and the time.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DEFAULT_DAYS = 14;
const MAX_DAYS = 60;
/** A silence shorter than this is a pause, not a night. */
const MIN_NIGHT_HOURS = 4;
/** A silence longer than this is time away, not a night. */
const MAX_NIGHT_HOURS = 16;
/** A learned window longer than this reads as absence, not sleep (Zoya measured a "23-hour night"). */
const MAX_WINDOW_HOURS = 12;
/** Fewer nights than this and the answer is "not yet". */
const MIN_NIGHTS = 5;
/** Settings already within this many minutes (both ends together) count as matching. */
const MATCH_MINUTES = 30;
const ROUND_MINUTES = 15;
/** The moment of the night a silence has to cover to count as sleep. */
const ANCHOR_MINUTES = 3 * 60 + 30;
const NOON = 12 * 60;
const MAX_STAMPS = 20000;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * The times (ms) of the user's own messages since `sinceMs`, oldest first, without repeats.
 * `chats` is what chats.json holds; anything malformed is skipped.
 * @param {unknown} chats
 * @param {number} sinceMs
 * @returns {number[]}
 */
function userTimestamps(chats, sinceMs = 0) {
  const out = new Set();
  if (!Array.isArray(chats)) return [];
  for (const chat of chats) {
    const messages = chat && typeof chat === 'object' && Array.isArray(chat.messages) ? chat.messages : [];
    for (const m of messages) {
      if (!m || typeof m !== 'object' || m.role !== 'user') continue;
      const ts = Number(m.timestamp);
      if (Number.isFinite(ts) && ts > sinceMs) out.add(ts);
      if (out.size >= MAX_STAMPS) break;
    }
  }
  return [...out].sort((a, b) => a - b);
}

function minuteOfDay(ms) {
  const d = new Date(ms);
  return d.getHours() * 60 + d.getMinutes();
}

/** 03:30 local on the day of `ms` and on the day after; the first one inside (a, b), or null. */
function anchorInside(a, b) {
  for (let i = 0; i < 2; i += 1) {
    const d = new Date(a);
    d.setDate(d.getDate() + i);
    d.setHours(Math.floor(ANCHOR_MINUTES / 60), ANCHOR_MINUTES % 60, 0, 0);
    const t = d.getTime();
    if (t > a && t < b) return t;
  }
  return null;
}

/**
 * The nights in a sorted list of message times: [{ start, end }] in ms, one per night.
 * @param {number[]} stamps
 */
function findNights(stamps) {
  const byAnchor = new Map();
  for (let i = 0; i + 1 < stamps.length; i += 1) {
    const a = stamps[i];
    const b = stamps[i + 1];
    const gap = b - a;
    if (gap < MIN_NIGHT_HOURS * HOUR_MS || gap > MAX_NIGHT_HOURS * HOUR_MS) continue;
    const anchor = anchorInside(a, b);
    if (anchor == null) continue;
    const prev = byAnchor.get(anchor);
    if (!prev || gap > prev.end - prev.start) byAnchor.set(anchor, { start: a, end: b });
  }
  return [...byAnchor.values()].sort((x, y) => x.start - y.start);
}

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const n = s.length;
  if (!n) return 0;
  return n % 2 ? s[(n - 1) / 2] : Math.round((s[n / 2 - 1] + s[n / 2]) / 2);
}

function roundMinutes(m) {
  return (((Math.round(m / ROUND_MINUTES) * ROUND_MINUTES) % 1440) + 1440) % 1440;
}

function fmt(m) {
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

function toMinutes(hhmm) {
  const m = typeof hhmm === 'string' ? TIME_RE.exec(hhmm) : null;
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Distance between two times of day, the short way round the clock. */
function clockDistance(a, b) {
  const d = Math.abs(a - b) % 1440;
  return Math.min(d, 1440 - d);
}

/**
 * Learn the sleep window.
 * @param {{ chats: unknown, now: number, days?: number,
 *   current?: { enabled?: boolean, start?: string, end?: string } | null }} input
 * @returns {{ ok: true, start: string, end: string, nights: number, days: number,
 *     current: { enabled: boolean, start: string, end: string } | null, driftMinutes: number | null, matches: boolean }
 *   | { ok: false, reason: 'too_few_messages' | 'too_few_nights' | 'looks_like_absence', nights: number, days: number }}
 */
function learnQuietHours({ chats, now, days = DEFAULT_DAYS, current = null } = {}) {
  const span = Math.max(1, Math.min(MAX_DAYS, Math.round(Number(days)) || DEFAULT_DAYS));
  const t = Number(now);
  if (!Number.isFinite(t)) throw new Error('sleep-inference: now is required');
  const stamps = userTimestamps(chats, t - span * DAY_MS).filter((s) => s <= t);
  if (stamps.length < MIN_NIGHTS + 1) return { ok: false, reason: 'too_few_messages', nights: 0, days: span };
  const nights = findNights(stamps);
  if (nights.length < MIN_NIGHTS) return { ok: false, reason: 'too_few_nights', nights: nights.length, days: span };

  // A bedtime before noon is "after midnight": counted as minute + 24 h so 23:30 and 00:30 sit together.
  const starts = nights.map((n) => {
    const m = minuteOfDay(n.start);
    return m < NOON ? m + 1440 : m;
  });
  const ends = nights.map((n) => minuteOfDay(n.end));
  const start = roundMinutes(median(starts));
  const end = roundMinutes(median(ends));
  const length = (end - start + 1440) % 1440;
  if (length === 0 || length > MAX_WINDOW_HOURS * 60) return { ok: false, reason: 'looks_like_absence', nights: nights.length, days: span };

  let cur = null;
  let driftMinutes = null;
  const cs = toMinutes(current?.start);
  const ce = toMinutes(current?.end);
  if (cs != null && ce != null) {
    cur = { enabled: current.enabled === true, start: current.start, end: current.end };
    driftMinutes = clockDistance(cs, start) + clockDistance(ce, end);
  }
  return {
    ok: true,
    start: fmt(start),
    end: fmt(end),
    nights: nights.length,
    days: span,
    current: cur,
    driftMinutes,
    matches: Boolean(cur && cur.enabled && driftMinutes <= MATCH_MINUTES),
  };
}

module.exports = { learnQuietHours, userTimestamps, findNights, MIN_NIGHTS, MATCH_MINUTES, DEFAULT_DAYS };

'use strict';
/**
 * Reading .ics calendars (RFC 5545): a private subscription link (Google "secret address in iCal
 * format", an Outlook published calendar, ...) or a local .ics file. Read-only.
 *
 *   parseIcs(text)                      → { name, events: [VEVENT], zones: { tzid: builder }, problems }
 *   expandEvents(parsed, { fromMs, toMs }) → the plain events in that window, the same shape the
 *                                          Google / Microsoft providers give (providers.js)
 *
 * What is handled: line folding, quoted parameters, text escapes, DATE / DATE-TIME (UTC, floating,
 * TZID — IANA, Windows or the file's own VTIMEZONE, see ics-zones.js), DTEND or DURATION, all-day
 * events, RRULE (ics-rrule.js), RDATE, EXDATE, RECURRENCE-ID (a changed or cancelled single
 * occurrence), STATUS:CANCELLED, TRANSP:TRANSPARENT (free), ORGANIZER / ATTENDEE.
 * Everything in the file is someone else's text: it is cut and made plain (text.js).
 */
const { line, htmlToText } = require('./text');
const { parseRrule, expandRule, DAY } = require('./ics-rrule');
const { resolveZone, vtimezoneZone, utcOffsetMs, UTC_ZONE, localZone } = require('./ics-zones');

const MAX_LINES = 400000;
const MAX_EVENTS_IN_FILE = 20000;
const MAX_OUT = 2000;
const MAX_COLLECT = 20000; // occurrences gathered before the earliest `max` are kept
const MAX_ATTENDEES = 30;
const NOTES_CHARS = 600;

// ── lines and properties ──

/** "NAME;P=a;Q=\"x:y\":value" → { name, params: { P: ['a'], Q: ['x:y'] }, value } */
function parseLine(raw) {
  let inQuote = false;
  let colon = -1;
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw[i];
    if (c === '"') inQuote = !inQuote;
    else if (c === ':' && !inQuote) { colon = i; break; }
  }
  if (colon < 1) return null;
  const head = raw.slice(0, colon);
  const value = raw.slice(colon + 1);
  const pieces = [];
  let cur = '';
  inQuote = false;
  for (const c of head) {
    if (c === '"') { inQuote = !inQuote; cur += c; } else if (c === ';' && !inQuote) { pieces.push(cur); cur = ''; } else cur += c;
  }
  pieces.push(cur);
  const name = pieces.shift().trim().toUpperCase();
  if (!/^[A-Z0-9-]{1,80}$/.test(name)) return null;
  const params = {};
  for (const p of pieces) {
    const eq = p.indexOf('=');
    if (eq < 1) continue;
    const key = p.slice(0, eq).trim().toUpperCase();
    const vals = [];
    let v = '';
    let q = false;
    for (const c of p.slice(eq + 1)) {
      if (c === '"') q = !q; else if (c === ',' && !q) { vals.push(v); v = ''; } else v += c;
    }
    vals.push(v);
    params[key] = vals;
  }
  return { name, params, value };
}

const param = (prop, key) => (prop?.params?.[key] ? String(prop.params[key][0] ?? '') : '');

/** TEXT value escapes: \n \N \, \; \\ */
const unescapeText = (v) => String(v || '').replace(/\\([nN,;\\])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));

/**
 * The file → components. Each component: { type, props: [{ name, params, value }], children }.
 */
function parseIcs(text) {
  const src = String(text || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '');
  const lines = src.split('\n');
  const problems = [];
  if (lines.length > MAX_LINES) problems.push('too_long');
  const root = { type: 'ROOT', props: [], children: [] };
  const stack = [root];
  let events = 0;
  for (const raw of lines.slice(0, MAX_LINES)) {
    if (!raw.trim()) continue;
    const prop = parseLine(raw);
    if (!prop) continue;
    if (prop.name === 'BEGIN') {
      const comp = { type: prop.value.trim().toUpperCase(), props: [], children: [] };
      if (comp.type === 'VEVENT') {
        events += 1;
        if (events > MAX_EVENTS_IN_FILE) { if (!problems.includes('too_many_events')) problems.push('too_many_events'); stack.push({ type: 'SKIP', props: [], children: [] }); continue; }
      }
      stack[stack.length - 1].children.push(comp);
      stack.push(comp);
      if (stack.length > 12) { problems.push('too_deep'); break; }
    } else if (prop.name === 'END') {
      if (stack.length > 1) stack.pop();
    } else {
      stack[stack.length - 1].props.push(prop);
    }
  }
  const cal = root.children.find((c) => c.type === 'VCALENDAR');
  if (!cal) return { ok: false, name: '', events: [], zones: {}, problems: [...problems, 'not_calendar'] };
  const get = (comp, name) => comp.props.find((p) => p.name === name);
  const name = line(unescapeText(get(cal, 'X-WR-CALNAME')?.value || get(cal, 'NAME')?.value || ''), 120);
  const zones = {};
  for (const tz of cal.children.filter((c) => c.type === 'VTIMEZONE')) {
    const id = String(get(tz, 'TZID')?.value || '').trim();
    if (id && !zones[id]) zones[id] = vtimezoneBuilder(id, tz);
  }
  const calZone = String(get(cal, 'X-WR-TIMEZONE')?.value || '').trim();
  return { ok: true, name, events: cal.children.filter((c) => c.type === 'VEVENT'), zones, calZone, problems };
}

// ── values ──

/**
 * A DATE or DATE-TIME text → { date: true, wall } | { wall, utc: true } | { wall } (floating), or null.
 * `wall` is Date.UTC(fields) of the written clock time.
 */
function parseDateValue(text, valueType = '') {
  const s = String(text || '').trim();
  const d = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (d) {
    const [y, m, day] = d.slice(1).map(Number);
    const wall = Date.UTC(y, m - 1, day);
    return new Date(wall).getUTCDate() === day ? { date: true, wall } : null;
  }
  const t = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/i.exec(s);
  if (!t || String(valueType).toUpperCase() === 'DATE') return null;
  const [y, m, day, h, mi, sec] = t.slice(1, 7).map((x) => Number(x || 0));
  if (h > 23 || mi > 59 || sec > 60) return null;
  const wall = Date.UTC(y, m - 1, day, h, mi, Math.min(sec, 59));
  if (new Date(wall).getUTCDate() !== day) return null;
  return t[7] ? { wall, utc: true } : { wall };
}

/** "P1D", "PT1H30M", "-P1W", "P1DT12H" → { nominalDays, exactMs, sign } or null. */
function parseDuration(text) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(String(text || '').trim());
  if (!m || String(text).trim().toUpperCase().replace(/^[+-]/, '') === 'P' || /T$/i.test(String(text).trim())) return null;
  const sign = m[1] === '-' ? -1 : 1;
  const days = (Number(m[2] || 0) * 7) + Number(m[3] || 0);
  const exact = ((Number(m[4] || 0) * 60 + Number(m[5] || 0)) * 60 + Number(m[6] || 0)) * 1000;
  return { nominalDays: sign * days, exactMs: sign * exact };
}

function vtimezoneBuilder(id, tz) {
  let built;
  return () => {
    if (built !== undefined) return built;
    const observances = tz.children.filter((c) => c.type === 'STANDARD' || c.type === 'DAYLIGHT').map((o) => {
      const get = (n) => o.props.find((p) => p.name === n);
      const start = parseDateValue(get('DTSTART')?.value);
      const offsetFrom = utcOffsetMs(get('TZOFFSETFROM')?.value);
      const offsetTo = utcOffsetMs(get('TZOFFSETTO')?.value);
      let rule = null;
      const rr = get('RRULE');
      if (rr) {
        rule = parseRrule(rr.value);
        const until = parseDateValue(rule.untilText);
        // A VTIMEZONE UNTIL is UTC: as the onset's wall time before the change.
        rule.untilWall = until ? (until.utc ? until.wall + offsetFrom : until.date ? until.wall + DAY - 1 : until.wall) : null;
      }
      const rdates = o.props.filter((p) => p.name === 'RDATE').flatMap((p) => p.value.split(',')).map((v) => parseDateValue(v)?.wall).filter(Number.isFinite);
      return { offsetFrom, offsetTo, startWall: start ? start.wall : NaN, rule, rdates };
    });
    built = vtimezoneZone(id, observances, expandRule) || localZone();
    return built;
  };
}

// ── events ──

const mailto = (v) => line(String(v || '').replace(/^mailto:/i, ''), 254).toLowerCase();

function personOf(prop) {
  if (!prop) return null;
  return { name: line(unescapeText(param(prop, 'CN')).replace(/^"|"$/g, ''), 120), email: mailto(prop.value) };
}

/**
 * A DATE / DATE-TIME property → a time point with its zone:
 * { allDay: true, wall } | { allDay: false, wall, zone, zoneKnown }
 */
function timeOf(prop, zones, fallbackZone) {
  if (!prop) return null;
  const v = parseDateValue(prop.value, param(prop, 'VALUE'));
  if (!v) return null;
  if (v.date) return { allDay: true, wall: v.wall };
  if (v.utc) return { allDay: false, wall: v.wall, zone: UTC_ZONE, zoneKnown: true };
  const tzid = param(prop, 'TZID');
  if (tzid) { const r = resolveZone(tzid, zones); return { allDay: false, wall: v.wall, zone: r.zone, zoneKnown: r.known }; }
  return { allDay: false, wall: v.wall, zone: fallbackZone.zone, zoneKnown: fallbackZone.known };
}

/** A local calendar date (wall of midnight) → the PC's local midnight, as the providers do. */
const localMidnight = (wall) => { const d = new Date(wall); return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()).getTime(); };

/** One instance's real start / end (ms). */
function instance(startTp, wall, length) {
  if (startTp.allDay) {
    const start = localMidnight(wall);
    return { start, end: localMidnight(wall + Math.max(1, Math.round(length.wallMs / DAY)) * DAY) };
  }
  const start = startTp.zone.toUtc(wall);
  // The wall part (DTEND in the same zone, or whole days) is read on the clock; the rest is exact.
  const end = (length.wallMs ? startTp.zone.toUtc(wall + length.wallMs) : start) + length.exactMs;
  return { start, end: Math.max(start, end) };
}

/** The key that matches a RECURRENCE-ID or an EXDATE to an occurrence. */
const keyOf = (tp) => (tp.allDay ? `d${tp.wall}` : `t${tp.zone.toUtc(tp.wall)}`);
const dayKeyOf = (wall) => `d${Math.floor(wall / DAY) * DAY}`;

function plainEvent(comp, inst, uid, allDay) {
  const get = (n) => comp.props.find((p) => p.name === n);
  const transp = String(get('TRANSP')?.value || '').trim().toUpperCase();
  const organizer = personOf(get('ORGANIZER'));
  const attendees = comp.props.filter((p) => p.name === 'ATTENDEE')
    .filter((p) => String(param(p, 'CUTYPE') || 'INDIVIDUAL').toUpperCase() !== 'RESOURCE' && String(param(p, 'CUTYPE')).toUpperCase() !== 'ROOM')
    .slice(0, MAX_ATTENDEES)
    .map((p) => ({ ...personOf(p), self: false, response: line(param(p, 'PARTSTAT').toLowerCase().replace(/-/g, '_'), 20) }))
    .filter((a) => a.email || a.name);
  return {
    id: line(`${uid}@${inst.start}`, 400),
    title: line(unescapeText(get('SUMMARY')?.value), 200) || '(no title)',
    start: inst.start,
    end: inst.end,
    allDay,
    location: line(unescapeText(get('LOCATION')?.value), 200),
    organizer: organizer ? (organizer.name || organizer.email) : '',
    // "Show as free": TRANSP:TRANSPARENT, or Outlook's own busy status FREE.
    busy: transp !== 'TRANSPARENT' && String(get('X-MICROSOFT-CDO-BUSYSTATUS')?.value || '').trim().toUpperCase() !== 'FREE',
    organizerEmail: organizer ? organizer.email : '',
    attendees,
    notes: line(htmlToText(unescapeText(get('DESCRIPTION')?.value)), NOTES_CHARS),
  };
}

/**
 * The events of a parsed calendar that overlap [fromMs, toMs).
 * @returns {{ events: object[], notes: string[] }}  notes: plain words about what could not be read exactly
 */
function expandEvents(parsed, { fromMs, toMs, max = MAX_OUT } = {}) {
  const notes = new Set();
  if (!parsed?.ok) return { events: [], notes: [] };
  const zones = parsed.zones || {};
  // Floating times (no zone written) are the PC's own clock (RFC 5545), unless the calendar names
  // its zone (X-WR-TIMEZONE, what Google writes).
  const named = parsed.calZone ? resolveZone(parsed.calZone, zones) : null;
  const floatingZone = named && named.known ? named : { zone: localZone(), known: true };
  const overlaps = (i) => (i.end > i.start ? i.start < toMs && i.end > fromMs : i.start >= fromMs && i.start < toMs);
  const out = [];

  // Changed or cancelled single occurrences, per UID.
  const overrides = new Map();
  const masters = [];
  for (const comp of parsed.events) {
    const get = (n) => comp.props.find((p) => p.name === n);
    const uid = line(get('UID')?.value || '', 300);
    const rid = get('RECURRENCE-ID');
    if (rid && uid) {
      const tp = timeOf(rid, zones, floatingZone);
      if (!tp) continue;
      if (!overrides.has(uid)) overrides.set(uid, new Set());
      overrides.get(uid).add(keyOf(tp));
      masters.push({ comp, uid, single: true });
    } else masters.push({ comp, uid, single: false });
  }

  for (const { comp, uid, single } of masters) {
    if (out.length >= MAX_COLLECT) { notes.add('cut'); break; }
    const get = (n) => comp.props.find((p) => p.name === n);
    if (String(get('STATUS')?.value || '').trim().toUpperCase() === 'CANCELLED') continue;
    const startTp = timeOf(get('DTSTART'), zones, floatingZone);
    if (!startTp) continue;
    if (!startTp.allDay && !startTp.zoneKnown) notes.add('zone');
    // Length: DTEND, else DURATION, else one day (all-day) or none.
    let length = { wallMs: startTp.allDay ? DAY : 0, exactMs: 0 };
    const endTp = timeOf(get('DTEND'), zones, floatingZone);
    const dur = parseDuration(get('DURATION')?.value);
    if (endTp && endTp.allDay === startTp.allDay) {
      if (startTp.allDay) length = { wallMs: Math.max(1, Math.round((endTp.wall - startTp.wall) / DAY)) * DAY, exactMs: 0 };
      // Same zone: each occurrence ends at the written clock time after its start (DST-safe).
      else if (endTp.zone === startTp.zone || endTp.zone.id === startTp.zone.id) length = { wallMs: Math.max(0, endTp.wall - startTp.wall), exactMs: 0 };
      else length = { wallMs: 0, exactMs: Math.max(0, endTp.zone.toUtc(endTp.wall) - startTp.zone.toUtc(startTp.wall)) };
    } else if (dur) {
      // DURATION: days are on the clock, hours / minutes are exact (RFC 5545 3.3.6).
      length = startTp.allDay
        ? { wallMs: Math.max(1, dur.nominalDays + Math.ceil(dur.exactMs / DAY)) * DAY, exactMs: 0 }
        : { wallMs: Math.max(0, dur.nominalDays) * DAY, exactMs: Math.max(0, dur.exactMs) };
    }

    const rrules = comp.props.filter((p) => p.name === 'RRULE');
    const rdates = comp.props.filter((p) => p.name === 'RDATE');
    if (single || (!rrules.length && !rdates.length)) {
      const inst = instance(startTp, startTp.wall, length);
      if (overlaps(inst)) out.push(plainEvent(comp, inst, uid || 'event', startTp.allDay));
      continue;
    }

    // Recurring: walls in the event's own zone, then real instants.
    const margin = length.wallMs + 2 * DAY + length.exactMs;
    const wallOf = (ms) => (startTp.allDay ? localZone().toWall(ms) : startTp.zone.toWall(ms));
    const fromWall = wallOf(fromMs) - margin;
    const endWall = wallOf(toMs) + DAY;
    let walls = [];
    for (const rr of rrules.slice(0, 3)) {
      const rule = parseRrule(rr.value);
      if (rule.unsupported.length) notes.add('rule');
      const until = parseDateValue(rule.untilText);
      if (until) {
        if (startTp.allDay) rule.untilWall = until.wall;
        else if (until.utc) rule.untilWall = startTp.zone.toWall(until.wall);
        else if (until.date) rule.untilWall = until.wall + DAY - 1;
        else rule.untilWall = until.wall;
      }
      walls.push(...expandRule(rule, startTp.wall, { endWall, fromWall, max: 5000 }));
    }
    if (!rrules.length) walls.push(startTp.wall);
    for (const rd of rdates) {
      for (const v of String(rd.value).split(',')) {
        const tp = timeOf({ ...rd, value: v.split('/')[0] }, zones, floatingZone);
        if (!tp) continue;
        if (startTp.allDay) walls.push(Math.floor(tp.wall / DAY) * DAY);
        else if (tp.allDay) walls.push(tp.wall + (startTp.wall - Math.floor(startTp.wall / DAY) * DAY)); // that day, at the event's time
        else walls.push(startTp.zone.toWall(tp.zone.toUtc(tp.wall)));
      }
    }
    walls = [...new Set(walls)].sort((a, b) => a - b);

    // EXDATE (each with its own TZID / VALUE=DATE) and the occurrences that were changed
    // (RECURRENCE-ID: the changed copy is its own VEVENT, shown on its own above).
    const excluded = new Set(overrides.get(uid) || []);
    const excludedDays = new Set();
    for (const ex of comp.props.filter((p) => p.name === 'EXDATE')) {
      for (const v of String(ex.value).split(',')) {
        const tp = timeOf({ ...ex, value: v.trim() }, zones, floatingZone);
        if (!tp) continue;
        if (tp.allDay) excludedDays.add(dayKeyOf(tp.wall));
        else if (startTp.allDay) excludedDays.add(dayKeyOf(startTp.zone ? tp.wall : localZone().toWall(tp.zone.toUtc(tp.wall))));
        else excluded.add(keyOf(tp));
      }
    }
    for (const w of walls) {
      // An EXDATE written as a DATE removes that day's occurrence.
      if (excludedDays.has(dayKeyOf(w))) continue;
      if (excluded.has(keyOf({ ...startTp, wall: w }))) continue;
      const inst = instance(startTp, w, length);
      if (!overlaps(inst)) continue;
      out.push(plainEvent(comp, inst, uid || 'event', startTp.allDay));
      if (out.length >= MAX_COLLECT) break;
    }
  }
  out.sort((a, b) => a.start - b.start || a.end - b.end);
  // The earliest ones: read_calendar shows the first events of the range.
  return { events: out.slice(0, max), notes: [...notes], total: out.length };
}

/** Is this text a calendar at all? (Cheap check before a full parse.) */
const looksLikeIcs = (text) => /BEGIN:VCALENDAR/i.test(String(text || '').slice(0, 2000));

module.exports = { parseIcs, expandEvents, parseLine, parseDateValue, parseDuration, unescapeText, looksLikeIcs };

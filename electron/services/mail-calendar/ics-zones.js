'use strict';
/**
 * Time zones for .ics calendars (RFC 5545 TZID).
 *
 * A calendar file names a zone with TZID. It can be an IANA name ("Europe/London"), a Windows
 * name ("W. Europe Standard Time", what Outlook writes), an IANA name behind a vendor prefix
 * ("/mozilla.org/20050126_1/America/New_York"), or anything else, defined only by a VTIMEZONE
 * block in the same file. Resolution order:
 *   1. a name the platform's time-zone database knows (Intl, full history),
 *   2. the Windows name → IANA table below (the CLDR "001" mapping),
 *   3. the last two or three "/" parts of a prefixed name,
 *   4. the file's own VTIMEZONE (its STANDARD / DAYLIGHT rules, expanded with ics-rrule.js),
 *   5. otherwise the PC's own zone ("floating"), and the event says the zone was not known.
 *
 * Times are handled as "wall" numbers: Date.UTC(y, m, d, h, mi, s) of the clock on the wall in
 * that zone. `toUtc(wall)` follows RFC 5545 §3.3.5: a time that does not exist (the spring-forward
 * gap) uses the offset from before the gap; a time that happens twice (fall back) is the first.
 */

const HOUR = 3600 * 1000;

// Windows zone id → IANA (CLDR windowsZones, territory 001).
const WINDOWS_TO_IANA = {
  'Dateline Standard Time': 'Etc/GMT+12',
  'UTC-11': 'Etc/GMT+11',
  'Aleutian Standard Time': 'America/Adak',
  'Hawaiian Standard Time': 'Pacific/Honolulu',
  'Marquesas Standard Time': 'Pacific/Marquesas',
  'Alaskan Standard Time': 'America/Anchorage',
  'UTC-09': 'Etc/GMT+9',
  'Pacific Standard Time (Mexico)': 'America/Tijuana',
  'UTC-08': 'Etc/GMT+8',
  'Pacific Standard Time': 'America/Los_Angeles',
  'US Mountain Standard Time': 'America/Phoenix',
  'Mountain Standard Time (Mexico)': 'America/Mazatlan',
  'Mountain Standard Time': 'America/Denver',
  'Yukon Standard Time': 'America/Whitehorse',
  'Central America Standard Time': 'America/Guatemala',
  'Central Standard Time': 'America/Chicago',
  'Easter Island Standard Time': 'Pacific/Easter',
  'Central Standard Time (Mexico)': 'America/Mexico_City',
  'Canada Central Standard Time': 'America/Regina',
  'SA Pacific Standard Time': 'America/Bogota',
  'Eastern Standard Time (Mexico)': 'America/Cancun',
  'Eastern Standard Time': 'America/New_York',
  'Haiti Standard Time': 'America/Port-au-Prince',
  'Cuba Standard Time': 'America/Havana',
  'US Eastern Standard Time': 'America/Indiana/Indianapolis',
  'Turks And Caicos Standard Time': 'America/Grand_Turk',
  'Paraguay Standard Time': 'America/Asuncion',
  'Atlantic Standard Time': 'America/Halifax',
  'Venezuela Standard Time': 'America/Caracas',
  'Central Brazilian Standard Time': 'America/Cuiaba',
  'SA Western Standard Time': 'America/La_Paz',
  'Pacific SA Standard Time': 'America/Santiago',
  'Newfoundland Standard Time': 'America/St_Johns',
  'Tocantins Standard Time': 'America/Araguaina',
  'E. South America Standard Time': 'America/Sao_Paulo',
  'SA Eastern Standard Time': 'America/Cayenne',
  'Argentina Standard Time': 'America/Argentina/Buenos_Aires',
  'Greenland Standard Time': 'America/Godthab',
  'Montevideo Standard Time': 'America/Montevideo',
  'Magallanes Standard Time': 'America/Punta_Arenas',
  'Saint Pierre Standard Time': 'America/Miquelon',
  'Bahia Standard Time': 'America/Bahia',
  'UTC-02': 'Etc/GMT+2',
  'Mid-Atlantic Standard Time': 'Etc/GMT+2',
  'Azores Standard Time': 'Atlantic/Azores',
  'Cape Verde Standard Time': 'Atlantic/Cape_Verde',
  UTC: 'Etc/UTC',
  'Coordinated Universal Time': 'Etc/UTC',
  'GMT Standard Time': 'Europe/London',
  'Greenwich Standard Time': 'Atlantic/Reykjavik',
  'Sao Tome Standard Time': 'Africa/Sao_Tome',
  'Morocco Standard Time': 'Africa/Casablanca',
  'W. Europe Standard Time': 'Europe/Berlin',
  'Central Europe Standard Time': 'Europe/Budapest',
  'Romance Standard Time': 'Europe/Paris',
  'Central European Standard Time': 'Europe/Warsaw',
  'W. Central Africa Standard Time': 'Africa/Lagos',
  'Jordan Standard Time': 'Asia/Amman',
  'GTB Standard Time': 'Europe/Bucharest',
  'Middle East Standard Time': 'Asia/Beirut',
  'Egypt Standard Time': 'Africa/Cairo',
  'E. Europe Standard Time': 'Europe/Chisinau',
  'Syria Standard Time': 'Asia/Damascus',
  'West Bank Standard Time': 'Asia/Hebron',
  'South Africa Standard Time': 'Africa/Johannesburg',
  'FLE Standard Time': 'Europe/Kiev',
  'Israel Standard Time': 'Asia/Jerusalem',
  'South Sudan Standard Time': 'Africa/Juba',
  'Kaliningrad Standard Time': 'Europe/Kaliningrad',
  'Sudan Standard Time': 'Africa/Khartoum',
  'Libya Standard Time': 'Africa/Tripoli',
  'Namibia Standard Time': 'Africa/Windhoek',
  'Arabic Standard Time': 'Asia/Baghdad',
  'Turkey Standard Time': 'Europe/Istanbul',
  'Arab Standard Time': 'Asia/Riyadh',
  'Belarus Standard Time': 'Europe/Minsk',
  'Russian Standard Time': 'Europe/Moscow',
  'E. Africa Standard Time': 'Africa/Nairobi',
  'Volgograd Standard Time': 'Europe/Volgograd',
  'Iran Standard Time': 'Asia/Tehran',
  'Arabian Standard Time': 'Asia/Dubai',
  'Astrakhan Standard Time': 'Europe/Astrakhan',
  'Azerbaijan Standard Time': 'Asia/Baku',
  'Russia Time Zone 3': 'Europe/Samara',
  'Mauritius Standard Time': 'Indian/Mauritius',
  'Saratov Standard Time': 'Europe/Saratov',
  'Georgian Standard Time': 'Asia/Tbilisi',
  'Caucasus Standard Time': 'Asia/Yerevan',
  'Afghanistan Standard Time': 'Asia/Kabul',
  'West Asia Standard Time': 'Asia/Tashkent',
  'Qyzylorda Standard Time': 'Asia/Qyzylorda',
  'Ekaterinburg Standard Time': 'Asia/Yekaterinburg',
  'Pakistan Standard Time': 'Asia/Karachi',
  'India Standard Time': 'Asia/Kolkata',
  'Sri Lanka Standard Time': 'Asia/Colombo',
  'Nepal Standard Time': 'Asia/Kathmandu',
  'Central Asia Standard Time': 'Asia/Almaty',
  'Bangladesh Standard Time': 'Asia/Dhaka',
  'Omsk Standard Time': 'Asia/Omsk',
  'Myanmar Standard Time': 'Asia/Yangon',
  'SE Asia Standard Time': 'Asia/Bangkok',
  'Altai Standard Time': 'Asia/Barnaul',
  'W. Mongolia Standard Time': 'Asia/Hovd',
  'North Asia Standard Time': 'Asia/Krasnoyarsk',
  'N. Central Asia Standard Time': 'Asia/Novosibirsk',
  'Tomsk Standard Time': 'Asia/Tomsk',
  'China Standard Time': 'Asia/Shanghai',
  'North Asia East Standard Time': 'Asia/Irkutsk',
  'Singapore Standard Time': 'Asia/Singapore',
  'W. Australia Standard Time': 'Australia/Perth',
  'Taipei Standard Time': 'Asia/Taipei',
  'Ulaanbaatar Standard Time': 'Asia/Ulaanbaatar',
  'Aus Central W. Standard Time': 'Australia/Eucla',
  'Transbaikal Standard Time': 'Asia/Chita',
  'Tokyo Standard Time': 'Asia/Tokyo',
  'North Korea Standard Time': 'Asia/Pyongyang',
  'Korea Standard Time': 'Asia/Seoul',
  'Yakutsk Standard Time': 'Asia/Yakutsk',
  'Cen. Australia Standard Time': 'Australia/Adelaide',
  'AUS Central Standard Time': 'Australia/Darwin',
  'E. Australia Standard Time': 'Australia/Brisbane',
  'AUS Eastern Standard Time': 'Australia/Sydney',
  'West Pacific Standard Time': 'Pacific/Port_Moresby',
  'Tasmania Standard Time': 'Australia/Hobart',
  'Vladivostok Standard Time': 'Asia/Vladivostok',
  'Lord Howe Standard Time': 'Australia/Lord_Howe',
  'Bougainville Standard Time': 'Pacific/Bougainville',
  'Russia Time Zone 10': 'Asia/Srednekolymsk',
  'Magadan Standard Time': 'Asia/Magadan',
  'Norfolk Standard Time': 'Pacific/Norfolk',
  'Sakhalin Standard Time': 'Asia/Sakhalin',
  'Central Pacific Standard Time': 'Pacific/Guadalcanal',
  'Russia Time Zone 11': 'Asia/Kamchatka',
  'Kamchatka Standard Time': 'Asia/Kamchatka',
  'New Zealand Standard Time': 'Pacific/Auckland',
  'UTC+12': 'Etc/GMT-12',
  'Fiji Standard Time': 'Pacific/Fiji',
  'Chatham Islands Standard Time': 'Pacific/Chatham',
  'UTC+13': 'Etc/GMT-13',
  'Tonga Standard Time': 'Pacific/Tongatapu',
  'Samoa Standard Time': 'Pacific/Apia',
  'Line Islands Standard Time': 'Pacific/Kiritimati',
};
const WINDOWS_LOWER = new Map(Object.entries(WINDOWS_TO_IANA).map(([k, v]) => [k.toLowerCase(), v]));

const formatters = new Map();
function formatterFor(iana) {
  if (formatters.has(iana)) return formatters.get(iana);
  let f = null;
  try {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: iana, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
  } catch { f = null; }
  if (formatters.size > 500) formatters.clear();
  formatters.set(iana, f);
  return f;
}

/** The wall clock of `utcMs` in an IANA zone, as a wall number. */
function intlWall(f, utcMs) {
  const parts = {};
  for (const p of f.formatToParts(new Date(utcMs))) parts[p.type] = p.value;
  const sec = Math.floor(utcMs / 1000) * 1000;
  return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute), Number(parts.second)) + (utcMs - sec);
}

/** Wall → UTC for any zone with offsetMs(utc) (RFC 5545 §3.3.5 gap / overlap rules). */
function wallToUtc(zone, wall) {
  const before = zone.offsetMs(wall - 12 * HOUR);
  const after = zone.offsetMs(wall + 12 * HOUR);
  const candidates = [...new Set([wall - before, wall - after])].filter((c) => c + zone.offsetMs(c) === wall).sort((a, b) => a - b);
  if (candidates.length) return candidates[0]; // the first of two (fall back), or the only one
  return wall - before; // in the gap: the offset from before it
}

function makeZone(id, offsetMs, kind) {
  const zone = { id, kind, offsetMs };
  zone.toUtc = (wall) => wallToUtc(zone, wall);
  zone.toWall = (utc) => utc + zone.offsetMs(utc);
  return zone;
}

const UTC_ZONE = makeZone('UTC', () => 0, 'utc');

function localZone() {
  return makeZone('local', (utc) => -new Date(utc).getTimezoneOffset() * 60000, 'local');
}

function ianaZone(name) {
  const f = formatterFor(name);
  if (!f) return null;
  return makeZone(name, (utc) => intlWall(f, utc) - utc, 'iana');
}

/** Is this a zone name the platform knows? */
const knownIana = (name) => Boolean(name) && /^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(name) && Boolean(formatterFor(name));

/** "+0530" / "-0800" / "+053000" → ms, or NaN. */
function utcOffsetMs(text) {
  const m = /^([+-])(\d{2})(\d{2})(\d{2})?$/.exec(String(text || '').trim());
  if (!m) return NaN;
  const ms = (Number(m[2]) * 3600 + Number(m[3]) * 60 + Number(m[4] || 0)) * 1000;
  return m[1] === '-' ? -ms : ms;
}

/**
 * A zone from a VTIMEZONE block. `observances`: [{ offsetFrom, offsetTo, startWall, rule, rdates }]
 * `expand(rule, startWall, { endWall })` is ics-rrule.js's expander (passed in to keep this file
 * free of a cycle). The zone's transitions are worked out once per year range and kept.
 */
function vtimezoneZone(id, observances, expand) {
  const list = observances.filter((o) => Number.isFinite(o.offsetTo) && Number.isFinite(o.offsetFrom) && Number.isFinite(o.startWall));
  if (!list.length) return null;
  let doneUntilYear = -Infinity;
  let transitions = []; // { utc, offset } sorted
  const build = (year) => {
    const endWall = Date.UTC(year + 2, 0, 1);
    const all = [];
    for (const o of list) {
      const walls = [o.startWall];
      if (o.rule) {
        try { walls.push(...expand(o.rule, o.startWall, { endWall, max: 2000 }).slice(1)); } catch { /* a broken rule: the first onset only */ }
      }
      for (const r of o.rdates || []) if (Number.isFinite(r)) walls.push(r);
      for (const w of walls) all.push({ utc: w - o.offsetFrom, offset: o.offsetTo, from: o.offsetFrom });
    }
    all.sort((a, b) => a.utc - b.utc);
    transitions = all;
    doneUntilYear = year + 1;
  };
  const offsetMs = (utc) => {
    const year = new Date(utc).getUTCFullYear();
    if (!(year <= doneUntilYear)) build(Math.max(year, new Date().getUTCFullYear()));
    let current = null;
    for (const t of transitions) { if (t.utc <= utc) current = t; else break; }
    return current ? current.offset : transitions[0].from;
  };
  return makeZone(id, offsetMs, 'vtimezone');
}

/**
 * TZID → zone. `vtimezones` is { [tzid]: zone-or-builder } from the file.
 * Returns { zone, known } (known false = the PC's own zone was used because nothing matched).
 */
function resolveZone(tzid, vtimezones = {}) {
  const raw = String(tzid || '').trim().replace(/^"|"$/g, '');
  if (!raw) return { zone: localZone(), known: false };
  if (/^(utc|gmt|z|etc\/utc|etc\/gmt)$/i.test(raw)) return { zone: UTC_ZONE, known: true };
  if (knownIana(raw)) return { zone: ianaZone(raw), known: true };
  const win = WINDOWS_LOWER.get(raw.toLowerCase());
  if (win && knownIana(win)) return { zone: ianaZone(win), known: true };
  // "/mozilla.org/20050126_1/America/New_York", "/softwarestudio.org/Olson_20011030_5/America/New_York"
  const parts = raw.split('/').filter(Boolean);
  for (const n of [3, 2]) {
    if (parts.length > n) {
      const tail = parts.slice(-n).join('/');
      if (knownIana(tail)) return { zone: ianaZone(tail), known: true };
    }
  }
  const own = vtimezones[raw];
  if (own) return { zone: typeof own === 'function' ? own() : own, known: true };
  return { zone: localZone(), known: false };
}

module.exports = { resolveZone, localZone, ianaZone, vtimezoneZone, makeZone, wallToUtc, utcOffsetMs, knownIana, UTC_ZONE, WINDOWS_TO_IANA };

'use strict';
// Written from docs/cleanroom/services-a.md (clean-room, 24 Dec 2026).
//
// Awareness keeps two records, both free of Electron:
//   - Timeline: what happened at the computer during the last 18 hours, readable for the model as
//     a handful of lines such as  09:02–10:40 (1h 38m) Code — "main.js".
//   - DayLedger: the last 8 days reduced to four facts each (first seen, last seen, active time,
//     time per app). It never holds a window title.
// Days turn over at 05:00 local time, so a session that runs past midnight stays with its evening.

const M = 60 * 1000;
const H = 60 * M;

const DAY_CUT_HOURS = 5; // 05:00
const KEEP_MS = 18 * H; // the diary horizon
const TITLE_SETTLE_MS = M / 4; // a title change this soon after a switch edits the line
const MIN_SEGMENT_MS = 0.75 * M; // shorter app stretches are dropped from the digest

const LIMIT = { entries: 600, appName: 60, title: 110, days: 8, appsPerDay: 16, notableMs: 5 * M };

// Password managers: their window titles are never written down.
// jarvis-voice/jarvis_voice/desktop.py keeps the same list for screenshots; tests/test_screens.py checks both agree.
const PRIVATE_APPS = new Set(['nordpass', 'lastpass', 'keepassxc', 'keepass', 'enpass', 'dashlane', 'bitwarden', '1password']);
// Window titles that mark a private browser window.
const privateWindowWords = 'inprivate|incognito|private browsing|private window';
const PRIVATE_TITLE = new RegExp(`\\b(?:${privateWindowWords})\\b`, 'i');

const toMinutes = (ms) => Math.round(ms / M);
const pad2 = (n) => (n < 10 ? `0${n}` : `${n}`);

function hhmm(t) {
  const d = new Date(t);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function dayKey(t) {
  const shifted = new Date(t - DAY_CUT_HOURS * H);
  return [shifted.getFullYear(), pad2(shifted.getMonth() + 1), pad2(shifted.getDate())].join('-');
}

function humanMinutes(ms) {
  const mins = toMinutes(ms);
  if (mins < 1) return '<1m';
  const h = Math.floor(mins / 60);
  const m = mins - h * 60;
  if (!h) return `${m}m`;
  return m ? `${h}h ${m}m` : `${h}h`;
}

function sanitizeFocus(rawApp, rawTitle) {
  const named = rawApp == null ? '' : String(rawApp);
  const app = named.replace(/\.exe$/i, '').trim().substring(0, LIMIT.appName) || 'unknown';
  const words = rawTitle == null ? [] : String(rawTitle).split(/\s+/);
  const title = words.filter(Boolean).join(' ');
  if (PRIVATE_TITLE.test(title) || PRIVATE_APPS.has(app.toLowerCase())) {
    return { app, private: true, title: '(private)' };
  }
  const fits = title.length <= LIMIT.title;
  return { app, private: false, title: fits ? title : `${title.substring(0, LIMIT.title).trimEnd()}…` };
}

const awayFor = (mins) => (mins ? ` after ${humanMinutes(mins * M)}` : '');

// How each non-app diary entry reads; a kind not listed here gives no line.
const SAYS = new Map();
SAYS.set('unlock', () => 'unlocked the computer');
SAYS.set('start', () => 'Jarvis was opened');
SAYS.set('sleep', () => 'computer went to sleep');
SAYS.set('away', () => 'stepped away from the computer');
SAYS.set('wake', (rec) => `computer woke up${awayFor(rec.mins)}`);
SAYS.set('lock', () => 'locked the computer');
SAYS.set('back', (rec) => `came back${awayFor(rec.mins)}`);

class Timeline {
  constructor() {
    this.items = [];
  }

  toJSON() {
    return this.items; // the saved form is the plain array
  }

  load(list, when = Date.now()) {
    const fit = (x) =>
      x !== null && typeof x === 'object' && Number.isFinite(x.t) && typeof x.kind === 'string' && x.t <= when && when - x.t < KEEP_MS;
    const kept = Array.isArray(list) ? list.filter(fit) : [];
    this.items = kept.sort((a, b) => a.t - b.t).slice(-LIMIT.entries);
  }

  add(entry) {
    if (!entry || !Number.isFinite(entry.t)) return;
    // After every entry at or before this time: time order, stable for ties.
    const spot = this.items.findIndex((x) => x.t > entry.t);
    if (spot === -1) this.items.push(entry);
    else this.items.splice(spot, 0, entry);
    const extra = this.items.length - LIMIT.entries;
    if (extra > 0) this.items.splice(0, extra);
  }

  noteFocus(focus, t = Date.now()) {
    const tail = this.items.length ? this.items[this.items.length - 1] : null;
    const sameApp = tail !== null && tail.kind === 'app' && tail.app === focus.app;
    if (sameApp && tail.title === focus.title) return false;
    if (sameApp && t - tail.t < TITLE_SETTLE_MS) {
      // A title that changes right after a switch is the window settling: fix the line in place.
      Object.assign(tail, { title: focus.title, private: focus.private });
      return true;
    }
    this.add({ kind: 'app', t, private: focus.private === true, title: focus.title, app: focus.app });
    return true;
  }

  prune(when = Date.now()) {
    const count = this.items.length;
    this.items = this.items.filter((x) => when - x.t < KEEP_MS);
    return count !== this.items.length;
  }

  digest(when = Date.now(), { maxLines = 14, sinceMs = 12 * H } = {}) {
    const window = this.items.filter((x) => x.t >= when - sinceMs);
    const out = [];
    let run = null;

    const finish = (endAt, openEnded) => {
      if (run === null) return;
      const length = endAt - run.from;
      if (openEnded || length >= MIN_SEGMENT_MS) {
        const ranked = [...run.titleTime].sort((x, y) => y[1] - x[1]).slice(0, 2);
        const titles = ranked.length ? ` — ${ranked.map(([name]) => `"${name}"`).join('; ')}` : '';
        out.push(`${hhmm(run.from)}–${openEnded ? 'now' : hhmm(endAt)} (${humanMinutes(length)}) ${run.app}${titles}`);
      }
      run = null;
    };

    for (let i = 0; i < window.length; i += 1) {
      const x = window[i];
      const nextAt = i + 1 < window.length ? window[i + 1].t : when;
      if (x.kind !== 'app') {
        finish(x.t, false);
        const say = SAYS.get(x.kind);
        if (say) out.push(`${hhmm(x.t)} ${say(x)}`);
        continue;
      }
      if (run !== null && run.app !== x.app) finish(x.t, false);
      if (run === null) run = { app: x.app, from: x.t, titleTime: new Map() };
      if (x.title) run.titleTime.set(x.title, (run.titleTime.get(x.title) || 0) + nextAt - x.t);
    }
    finish(when, true);

    if (out.length <= maxLines) return out;
    const dropped = out.length - maxLines + 1;
    return [`(earlier today: ${dropped} more entries, not shown)`].concat(out.slice(dropped));
  }
}

// Short English names ('Sun', 'Jun') of the calendar date the key names.
const shortName = (date, part) => date.toLocaleDateString('en-US', { [part]: 'short' });

function labelOf(key, yesterday) {
  const [y, mo, d] = key.split('-').map(Number);
  const date = new Date(y, mo - 1, d);
  const dow = shortName(date, 'weekday');
  return key === yesterday ? `Yesterday (${dow})` : `${dow} ${date.getDate()} ${shortName(date, 'month')}`;
}

const byTimeDesc = (x, y) => y[1] - x[1];

class DayLedger {
  constructor() {
    this.book = {};
  }

  toJSON() {
    return this.book;
  }

  load(raw, when = Date.now()) {
    const fresh = {};
    for (const [key, rec] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || !rec || typeof rec !== 'object') continue;
      const { first, last, activeMs } = rec;
      if (!Number.isFinite(first) || !Number.isFinite(last) || !Number.isFinite(activeMs) || first > when) continue;
      const apps = {};
      for (const [name, ms] of Object.entries(rec.apps && typeof rec.apps === 'object' ? rec.apps : {})) {
        if (Number.isFinite(ms) && ms > 0) apps[name.slice(0, LIMIT.appName)] = ms;
      }
      fresh[key] = { apps, activeMs: Math.max(activeMs, 0), first, last: Math.min(last, when) };
    }
    this.book = fresh;
    this.prune();
  }

  note(t, app, deltaMs) {
    const key = deltaMs > 0 && Number.isFinite(t) ? dayKey(t) : '';
    if (!key) return;
    if (!this.book[key]) {
      this.book[key] = { apps: {}, activeMs: 0, last: t, first: t - deltaMs };
      this.prune();
    }
    const slot = this.book[key];
    if (t > slot.last) slot.last = t;
    slot.activeMs += deltaMs;
    if (!app) return;
    slot.apps[app] = (slot.apps[app] || 0) + deltaMs;
    const names = Object.keys(slot.apps);
    if (names.length > LIMIT.appsPerDay) {
      let least = names[0];
      for (const n of names) if (slot.apps[n] < slot.apps[least]) least = n;
      delete slot.apps[least];
    }
  }

  prune() {
    const keys = Object.keys(this.book).sort();
    while (keys.length > LIMIT.days) delete this.book[keys.shift()];
  }

  today(when) {
    const slot = this.book[dayKey(when)];
    return slot ? { firstSeenAt: slot.first, activeMinutes: toMinutes(slot.activeMs) } : null;
  }

  topApps(when, max = 3) {
    const slot = this.book[dayKey(when)];
    if (!slot) return [];
    const worth = ([name, ms]) => Boolean(name) && name !== 'Jarvis' && ms >= LIMIT.notableMs;
    return Object.entries(slot.apps)
      .filter(worth)
      .sort(byTimeDesc)
      .slice(0, max)
      .map((pair) => ({ minutes: toMinutes(pair[1]), name: pair[0] }));
  }

  lines(when, { max = 3 } = {}) {
    const todayKey = dayKey(when);
    const yesterday = dayKey(when - 24 * H);
    const earlier = Object.keys(this.book)
      .filter((k) => k < todayKey && this.book[k].activeMs >= LIMIT.notableMs)
      .sort((a, b) => (a < b ? 1 : -1))
      .slice(0, max);
    return earlier.map((key) => {
      const rec = this.book[key];
      const leaders = Object.entries(rec.apps).sort(byTimeDesc).slice(0, 3).map(([name]) => name);
      const tail = leaders.length ? ` — mostly ${leaders.join(', ')}` : '';
      const span = `${hhmm(rec.first)}–${hhmm(rec.last)}`;
      const active = humanMinutes(rec.activeMs);
      return `${labelOf(key, yesterday)}: at the computer ${span}, about ${active} of it active${tail}.`;
    });
  }
}

module.exports = {
  KEEP_MS,
  MIN_SEGMENT_MS,
  TITLE_SETTLE_MS,
  DAY_CUT_HOURS,
  PRIVATE_APPS,
  PRIVATE_TITLE,
  Timeline,
  DayLedger,
  dayKey,
  humanMinutes,
  sanitizeFocus,
};

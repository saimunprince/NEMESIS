'use strict';
const { named } = require('./assistant-name');
/**
 * Notification centre: the single place every alert goes through.
 *
 *   notify({ key, title, body, priority, phone })
 *     - per-key cooldown (30 min by default): the same key never fires twice inside the window
 *     - quiet hours (may cross midnight): a normal alert is held and delivered when they end
 *       (at most MAX_HELD are kept, oldest dropped); an urgent alert always passes
 *     - phone: an alert also goes to the phone when the user turned phone alerts on and the
 *       caller asked for it (`phone: true`) or it is urgent
 *
 *     - timed quiet ("be quiet", "chup thako"; ported from the owner's Zoya repo, backend/zoya_quiet.py):
 *       hush({ hours }) makes Jarvis quiet for a while (6 h by default, 24 h at most). It works like
 *       quiet hours (normal alerts held, urgent ones pass), survives a restart, and ends on its own;
 *       a restart after its end does not bring it back. explain() says why Jarvis is silent and until when.
 *
 * Settings live in <userData>/notify.json:
 *   { quietHours: { enabled, start: "22:00", end: "07:00" }, phoneAlerts: false, hardwareAlerts: true,
 *     hush: { until, reason, at } | null }
 * Writes are atomic (tmp + rename). A corrupt file is kept as notify.json.bad and defaults are used.
 */
const fs = require('fs');
const path = require('path');

const FILE_NAME = 'notify.json';
const DEFAULT_COOLDOWN_MS = 30 * 60 * 1000;
const MAX_HELD = 20;
const FLUSH_EVERY_MS = 60 * 1000;
const MAX_TITLE = 120;
const MAX_BODY = 500;
const MAX_KEY = 120;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
// "Be quiet" lasts this long when the user does not say. Long enough for a meeting or a nap, short
// enough that forgetting about it costs one evening, not two days.
const DEFAULT_HUSH_HOURS = 6;
// Nobody means "be quiet for a week" when they say be quiet.
const MAX_HUSH_HOURS = 24;
const MAX_REASON = 120;

const DEFAULTS = Object.freeze({
  quietHours: Object.freeze({ enabled: false, start: '22:00', end: '07:00' }),
  phoneAlerts: false,
  hardwareAlerts: true,
});

function defaults() {
  return { quietHours: { ...DEFAULTS.quietHours }, phoneAlerts: DEFAULTS.phoneAlerts, hardwareAlerts: DEFAULTS.hardwareAlerts };
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Strict check of a partial settings object. Returns { ok: true, value } with only known fields,
 * or { ok: false, error } on any unknown key or wrong type.
 */
function validatePartial(partial) {
  if (!isPlainObject(partial)) return { ok: false, error: 'settings_must_be_object' };
  const out = {};
  for (const k of Object.keys(partial)) {
    if (!['quietHours', 'phoneAlerts', 'hardwareAlerts'].includes(k)) return { ok: false, error: `unknown_field:${k}` };
  }
  if ('phoneAlerts' in partial) {
    if (typeof partial.phoneAlerts !== 'boolean') return { ok: false, error: 'phoneAlerts_must_be_boolean' };
    out.phoneAlerts = partial.phoneAlerts;
  }
  if ('hardwareAlerts' in partial) {
    if (typeof partial.hardwareAlerts !== 'boolean') return { ok: false, error: 'hardwareAlerts_must_be_boolean' };
    out.hardwareAlerts = partial.hardwareAlerts;
  }
  if ('quietHours' in partial) {
    const q = partial.quietHours;
    if (!isPlainObject(q)) return { ok: false, error: 'quietHours_must_be_object' };
    const qh = {};
    for (const k of Object.keys(q)) {
      if (!['enabled', 'start', 'end'].includes(k)) return { ok: false, error: `unknown_field:quietHours.${k}` };
    }
    if ('enabled' in q) {
      if (typeof q.enabled !== 'boolean') return { ok: false, error: 'quietHours.enabled_must_be_boolean' };
      qh.enabled = q.enabled;
    }
    for (const k of ['start', 'end']) {
      if (k in q) {
        if (typeof q[k] !== 'string' || !TIME_RE.test(q[k])) return { ok: false, error: `quietHours.${k}_must_be_HH:MM` };
        qh[k] = q[k];
      }
    }
    out.quietHours = qh;
  }
  return { ok: true, value: out };
}

/** Merge a validated partial onto full settings. */
function merge(base, partial) {
  return {
    quietHours: { ...base.quietHours, ...(partial.quietHours || {}) },
    phoneAlerts: 'phoneAlerts' in partial ? partial.phoneAlerts : base.phoneAlerts,
    hardwareAlerts: 'hardwareAlerts' in partial ? partial.hardwareAlerts : base.hardwareAlerts,
  };
}

/** A stored hush that is still running, or null. A lapsed or broken one is dropped (never resurrected). */
function liveHush(raw, nowMs) {
  if (!isPlainObject(raw)) return null;
  const until = Number(raw.until);
  if (!Number.isFinite(until) || until <= nowMs) return null;
  // A clock that jumped back must not stretch a hush past its ceiling.
  const capped = Math.min(until, nowMs + MAX_HUSH_HOURS * 3600 * 1000);
  return { until: capped, reason: clip(typeof raw.reason === 'string' ? raw.reason : '', MAX_REASON), at: Number(raw.at) || nowMs };
}

/** "21:30" (local time). */
function hhmm(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Lenient read of a stored file: keep valid fields, fall back to defaults for the rest. */
function fromStored(raw) {
  const s = defaults();
  if (!isPlainObject(raw)) return s;
  if (isPlainObject(raw.hush)) s.hush = raw.hush;
  if (typeof raw.phoneAlerts === 'boolean') s.phoneAlerts = raw.phoneAlerts;
  if (typeof raw.hardwareAlerts === 'boolean') s.hardwareAlerts = raw.hardwareAlerts;
  if (isPlainObject(raw.quietHours)) {
    if (typeof raw.quietHours.enabled === 'boolean') s.quietHours.enabled = raw.quietHours.enabled;
    for (const k of ['start', 'end']) if (typeof raw.quietHours[k] === 'string' && TIME_RE.test(raw.quietHours[k])) s.quietHours[k] = raw.quietHours[k];
  }
  return s;
}

function toMinutes(hhmm) {
  const m = TIME_RE.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
}

/** True when `date` (local time) is inside [start, end). Handles windows that cross midnight. start === end means no window. */
function inWindow(date, start, end) {
  const s = toMinutes(start);
  const e = toMinutes(end);
  if (s === e) return false;
  const m = date.getHours() * 60 + date.getMinutes();
  return s < e ? m >= s && m < e : m >= s || m < e;
}

function clip(v, max) {
  const s = typeof v === 'string' ? v : v == null ? '' : String(v);
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function createNotifyCenter({
  userDataDir,
  showNotification,
  sendToPhone = null,
  now = () => Date.now(),
  log = console,
  cooldownMs = DEFAULT_COOLDOWN_MS,
  timers = { setInterval, clearInterval },
} = {}) {
  if (!userDataDir) throw new Error('notify-center: userDataDir is required');
  if (typeof showNotification !== 'function') throw new Error('notify-center: showNotification is required');

  const file = path.join(userDataDir, FILE_NAME);
  const lastFired = new Map(); // key → ms
  let held = [];
  let settings = load();
  // The timed quiet is kept next to the settings but is not one of them (getSettings stays as it was).
  let hush = liveHush(settings.hush, now());
  const staleHush = Boolean(settings.hush) && !hush;
  delete settings.hush;
  let flushTimer = null;
  // A hush that ended while Jarvis was closed is dropped from the file, so it can never come back.
  if (staleHush) save();

  function warn(msg) {
    try { (log.warn || log.log || (() => {})).call(log, `[Notify] ${msg}`); } catch { /* ignore */ }
  }

  function load() {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { return defaults(); }
    try {
      return fromStored(JSON.parse(text));
    } catch {
      try { fs.copyFileSync(file, `${file}.bad`); } catch { /* ignore */ }
      warn('notify.json was unreadable; kept a .bad copy and using defaults');
      return defaults();
    }
  }

  function save() {
    try {
      fs.mkdirSync(userDataDir, { recursive: true });
      const tmp = `${file}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(hush ? { ...settings, hush } : settings, null, 2), 'utf8');
      fs.renameSync(tmp, file);
      return true;
    } catch (err) {
      warn(`could not save settings: ${err?.message || err}`);
      return false;
    }
  }

  function getSettings() {
    return { quietHours: { ...settings.quietHours }, phoneAlerts: settings.phoneAlerts, hardwareAlerts: settings.hardwareAlerts };
  }

  function setSettings(partial) {
    const v = validatePartial(partial);
    if (!v.ok) return { ok: false, error: v.error };
    settings = merge(settings, v.value);
    const saved = save();
    if (!isQuiet()) flushHeld();
    return { ok: saved, ...(saved ? {} : { error: 'save_failed' }), settings: getSettings() };
  }

  function inQuietHours(date) {
    const d = date instanceof Date ? date : new Date(now());
    const q = settings.quietHours;
    return Boolean(q.enabled) && inWindow(d, q.start, q.end);
  }

  /** The running hush, or null. One that has run out is forgotten here (and on disk). */
  function currentHush() {
    if (!hush) return null;
    if (hush.until > now()) return hush;
    hush = null;
    save();
    return null;
  }

  function isQuiet(date) {
    return Boolean(currentHush()) || inQuietHours(date);
  }

  /**
   * Go quiet for a while ("be quiet", "chup thako"). Hours are clamped to (0, 24]; 6 when not given.
   * @returns {{ ok: boolean, until: number, hours: number, reason: string, error?: string }}
   */
  function hushFor({ hours, reason = '' } = {}) {
    let h = hours == null || hours === '' ? DEFAULT_HUSH_HOURS : Number(hours);
    if (!Number.isFinite(h) || h <= 0) h = DEFAULT_HUSH_HOURS;
    h = Math.min(h, MAX_HUSH_HOURS);
    const t = now();
    hush = { until: t + Math.round(h * 3600 * 1000), reason: clip(typeof reason === 'string' ? reason.replace(/\s+/g, ' ').trim() : '', MAX_REASON), at: t };
    const saved = save();
    return { ok: saved, until: hush.until, hours: h, reason: hush.reason, ...(saved ? {} : { error: 'save_failed' }) };
  }

  /** Speak again now. What was held meanwhile is delivered (unless quiet hours are on). */
  function unhush() {
    const was = Boolean(currentHush());
    hush = null;
    const saved = save();
    if (!isQuiet()) flushHeld();
    return { ok: saved, ended: was };
  }

  /**
   * Why Jarvis is (or is not) quiet right now, for the indicator and for "why are you silent?".
   * @returns {{ quiet: boolean, hush: { until: number, reason: string, leftMs: number } | null,
   *   quietHours: { on: boolean, start: string, end: string, now: boolean }, text: string }}
   */
  function quietState() {
    const t = now();
    const h = currentHush();
    const q = settings.quietHours;
    const nowInHours = inQuietHours(new Date(t));
    let text;
    if (h) {
      const left = Math.max(0, h.until - t);
      const hours = left >= 3600 * 1000 ? `about ${Math.round(left / 360000) / 10} h` : `about ${Math.max(1, Math.round(left / 60000))} min`;
      text = `You asked me to stay quiet${h.reason ? ` (${h.reason})` : ''}, so I am not speaking up on my own until ${hhmm(h.until)} (${hours} left). Then I am back by myself. Urgent reminders still come through.`;
    } else if (nowInHours) {
      text = `It is inside your quiet hours (${q.start} to ${q.end}), so normal alerts and my own suggestions wait until ${q.end}. Urgent reminders still come through.`;
    } else {
      text = q.enabled ? `I am not keeping quiet right now. Your quiet hours are ${q.start} to ${q.end}.` : 'I am not keeping quiet right now.';
    }
    return {
      quiet: Boolean(h) || nowInHours,
      hush: h ? { until: h.until, reason: h.reason, leftMs: Math.max(0, h.until - t) } : null,
      quietHours: { on: Boolean(q.enabled), start: q.start, end: q.end, now: nowInHours },
      text,
    };
  }

  /** True when the alert went out somewhere: shown on the desktop, or handed to the phone. */
  function deliver(item) {
    let out = false;
    try { out = showNotification({ title: item.title, body: item.body, urgent: item.urgent === true }) !== false; } catch (err) { warn(`show failed: ${err?.message || err}`); }
    if (item.toPhone && settings.phoneAlerts && typeof sendToPhone === 'function') {
      try {
        const text = item.body ? `${item.title}: ${item.body}` : item.title;
        Promise.resolve(sendToPhone(text)).catch((err) => warn(`phone failed: ${err?.message || err}`));
        out = true;
      } catch (err) { warn(`phone failed: ${err?.message || err}`); }
    }
    return out;
  }

  /** Deliver everything held, if quiet hours are over. A long backlog becomes one summary. */
  function flushHeld() {
    if (!held.length || isQuiet()) return 0;
    const items = held;
    held = [];
    if (items.length <= 3) {
      for (const it of items) deliver(it);
    } else {
      const titles = items.map((it) => it.title).slice(0, 6).join(' · ');
      deliver({
        title: require('./notice-strings').notice('quiet.digest.title', { n: items.length }),
        body: clip(titles, MAX_BODY),
        toPhone: items.some((it) => it.toPhone),
      });
    }
    return items.length;
  }

  // Last 50 notifications (held or shown) for the status panel. Text only, no keys.
  const recentItems = [];
  const remember = (item, status, t) => {
    recentItems.push({ ts: t, title: item.title, body: item.body, urgent: item.urgent, status });
    if (recentItems.length > 50) recentItems.shift();
  };

  function notify(input = {}) {
    if (!isPlainObject(input)) return { ok: false, error: 'invalid' };
    const key = clip(input.key, MAX_KEY).trim();
    // Plan R9: the assistant's chosen name in place of "Jarvis" (assistant-name.js).
    const title = named(clip(input.title, MAX_TITLE).trim());
    if (!key) return { ok: false, error: 'key_required' };
    if (!title) return { ok: false, error: 'title_required' };
    const body = named(clip(input.body, MAX_BODY));
    const urgent = input.priority === 'urgent';
    const t = now();

    const last = lastFired.get(key);
    if (last != null && t - last < cooldownMs) return { ok: true, status: 'cooldown' };
    lastFired.set(key, t);

    const item = { key, title, body, urgent, toPhone: input.phone === true || urgent };
    if (!urgent && isQuiet(new Date(t))) {
      held = held.filter((h) => h.key !== key);
      held.push(item);
      if (held.length > MAX_HELD) held = held.slice(held.length - MAX_HELD);
      remember(item, 'held', t);
      return { ok: true, status: 'held' };
    }
    flushHeld();
    if (!deliver(item)) {
      // Not shown anywhere: no cooldown for this key, so the caller can try again.
      lastFired.delete(key);
      return { ok: false, error: 'not_delivered' };
    }
    remember(item, 'delivered', t);
    return { ok: true, status: 'delivered' };
  }

  /** Forget keys whose cooldown is over (the map would otherwise grow with every new key). */
  function pruneFired() {
    const t = now();
    for (const [key, at] of lastFired) if (t - at >= cooldownMs) lastFired.delete(key);
  }

  function start() {
    if (flushTimer) return;
    flushTimer = timers.setInterval(() => { try { flushHeld(); pruneFired(); } catch { /* never throw from a timer */ } }, FLUSH_EVERY_MS);
    try { flushTimer?.unref?.(); } catch { /* ignore */ }
  }

  function stop() {
    if (flushTimer) { try { timers.clearInterval(flushTimer); } catch { /* ignore */ } flushTimer = null; }
  }

  return { notify, getSettings, setSettings, isQuiet, inQuietHours, hush: hushFor, unhush, quietState, flushHeld, heldCount: () => held.length, firedCount: () => lastFired.size, recent: () => recentItems.slice(), start, stop };
}

module.exports = { createNotifyCenter, validatePartial, inWindow, DEFAULTS, MAX_HELD, DEFAULT_COOLDOWN_MS, DEFAULT_HUSH_HOURS, MAX_HUSH_HOURS };

'use strict';
// Ported from the owner's red-hawk repo (actions/email_followup.py, actions/email_snooze.py, actions/vip_inbox.py).
/**
 * Mail reminders on top of the mail-calendar service (never a second mail stack: every read goes
 * through the service's own searchMail / readMail, so the privacy strip shows "Reading mail" while
 * it runs and Face Lock is checked before and after).
 *
 *   - Follow-up ("remind me if Rahim doesn't reply in 3 days"): when the time is up, ONE search for
 *     mail from that person since the request. A reply closes it silently; no reply = one
 *     notification. Nothing is read before the time is up.
 *   - Snooze ("show me this mail again tomorrow 9am"): kept here, on this PC only (nothing changes in
 *     the mailbox). At that time one notification brings it back; the list keeps its id so Jarvis can
 *     read it again. No mail is read for that.
 *   - VIP senders (Settings → Mail & calendar, OFF by default): every `intervalMin` minutes (10 at
 *     least, 15 by default) one look at the newest inbox mail; mail from a VIP gives
 *     "New mail from <name>" with the subject only, never the text. Only while an account is
 *     connected, never while Jarvis is locked (or signed out), never while Jarvis is told to be quiet
 *     (notify-center quiet hours / "be quiet"), never while the user silenced it (nudge learning kind
 *     'mail:vip', "stop telling me that").
 *
 * Nothing here writes to the security log: it only reads, and nothing it does sends anything.
 * Notifications go through the notification centre (cooldown, quiet hours, phone setting).
 *
 * State: <userData>/mail-watch.json (atomic write; a broken file is kept as .bad and defaults used)
 *   {
 *     version: 1,
 *     vip:   { enabled: false, senders: ["boss@acme.com", "rahim"], intervalMin: 15 },
 *     work:  { start: "09:00", end: "18:00", days: [0,1,2,3,4,5,6] },   // find_free_time
 *     seen:  { google: <ms>, microsoft: <ms> },   // VIP: newest mail time already looked at
 *     told:  ["g:…", …],                          // VIP: message ids already announced (last 200)
 *     lastVipCheck: <ms>,
 *     followUps: [{ id: "f1", provider: "google"|"microsoft"|null, who, subject, since, due,
 *                   state: "waiting"|"replied"|"reminded"|"unchecked", tries, lastTry, closedAt }],
 *     snoozes:   [{ id: "s1", provider, messageId, subject, from, until, state: "waiting"|"back", backAt }]
 *   }
 * Closed items are kept 7 days (so "did Rahim reply?" can be answered), then dropped. When a
 * provider's sign-in goes (Disconnect, ended at the provider, another client), its follow-ups,
 * snoozes and VIP marks are deleted at once; the VIP list itself is the user's setting and stays.
 */
const fs = require('fs');
const path = require('path');
const { line } = require('./text');
// The words of the notices, English and Bangla, by the interface language (services/notice-strings.js).
const { notice, currentLanguage } = require('../notice-strings');

const FILE_NAME = 'mail-watch.json';
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const TICK_MS = MINUTE_MS;
const MIN_INTERVAL_MIN = 10;
const MAX_INTERVAL_MIN = 120;
const DEFAULT_INTERVAL_MIN = 15;
const MAX_SENDERS = 30;
const MAX_OPEN = 50;
const KEEP_CLOSED_MS = 7 * DAY_MS;
const MAX_TOLD = 200;
const MAX_FOLLOW_UP_MS = 30 * DAY_MS;
const MAX_SINCE_MS = 14 * DAY_MS;
const MAX_SNOOZE_MS = 60 * DAY_MS;
// A follow-up whose check failed is tried again after this, at most MAX_TRIES times (about a day).
const RETRY_MS = 30 * MINUTE_MS;
const MAX_TRIES = 6;
const MAX_CHECKS_PER_TICK = 3;
const VIP_KIND = 'mail:vip';
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const PROVIDERS = ['google', 'microsoft'];
const PREFIX = { google: 'g', microsoft: 'm' };
const BY_PREFIX = { g: 'google', m: 'microsoft' };

const DEFAULT_WORK = Object.freeze({ start: '09:00', end: '18:00', days: Object.freeze([0, 1, 2, 3, 4, 5, 6]) });

function defaults() {
  return {
    version: 1,
    vip: { enabled: false, senders: [], intervalMin: DEFAULT_INTERVAL_MIN },
    work: { start: DEFAULT_WORK.start, end: DEFAULT_WORK.end, days: [...DEFAULT_WORK.days] },
    seen: {},
    told: [],
    lastVipCheck: 0,
    followUps: [],
    snoozes: [],
  };
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** A VIP entry: an address or a name fragment, lower case, 3..120 characters. '' when not one. */
function cleanSender(raw) {
  const s = line(raw, 121).toLowerCase();
  return s.length >= 3 && s.length <= 120 && !/[<>"]/.test(s) ? s : '';
}

function cleanSenders(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const s = cleanSender(raw);
    if (s && !out.includes(s)) out.push(s);
  }
  return out.slice(0, MAX_SENDERS);
}

/** red-hawk vip_inbox._is_vip: the roster token found in the From header (name or address), or ''. */
function vipMatch(from, senders) {
  const low = String(from || '').toLowerCase();
  return senders.find((t) => t && low.includes(t)) || '';
}

/** red-hawk email_followup._matches_reply: from that person, and (when known) the same subject. */
function matchesReply(rec, msg) {
  const who = String(rec.who || '').trim().toLowerCase();
  if (who && !String(msg.from || '').toLowerCase().includes(who)) return false;
  const subject = String(rec.subject || '').trim().toLowerCase().replace(/^(re|fwd?|aw|sv)\s*:\s*/i, '');
  if (!subject) return Boolean(who);
  return String(msg.subject || '').toLowerCase().includes(subject);
}

/** "Rahim Uddin <rahim@x.com>" → "Rahim Uddin"; a bare address stays. */
function displayName(from) {
  const s = line(from, 200);
  const m = /^\s*"?([^"<]+?)"?\s*<[^>]+>\s*$/.exec(s);
  return line(m ? m[1] : s, 60) || 'someone';
}

function cleanWork(raw, base = DEFAULT_WORK) {
  const w = isObj(raw) ? raw : {};
  const start = TIME_RE.test(String(w.start)) ? String(w.start) : base.start;
  const end = TIME_RE.test(String(w.end)) ? String(w.end) : base.end;
  const days = Array.isArray(w.days) ? [...new Set(w.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : [...base.days];
  return { start, end, days };
}

function fromStored(raw) {
  const d = defaults();
  if (!isObj(raw)) return d;
  if (isObj(raw.vip)) {
    d.vip.enabled = raw.vip.enabled === true;
    d.vip.senders = cleanSenders(raw.vip.senders);
    const iv = Math.round(num(raw.vip.intervalMin));
    d.vip.intervalMin = iv >= MIN_INTERVAL_MIN && iv <= MAX_INTERVAL_MIN ? iv : DEFAULT_INTERVAL_MIN;
  }
  if (isObj(raw.work)) d.work = cleanWork(raw.work);
  if (isObj(raw.seen)) for (const pid of PROVIDERS) if (num(raw.seen[pid]) > 0) d.seen[pid] = num(raw.seen[pid]);
  if (Array.isArray(raw.told)) d.told = raw.told.filter((x) => typeof x === 'string' && x.length < 700).slice(-MAX_TOLD);
  d.lastVipCheck = num(raw.lastVipCheck);
  const prov = (p) => (PROVIDERS.includes(p) ? p : null);
  if (Array.isArray(raw.followUps)) {
    d.followUps = raw.followUps.filter((f) => isObj(f) && /^f\d+$/.test(String(f.id)) && f.who && num(f.due) > 0).map((f) => ({
      id: String(f.id),
      provider: prov(f.provider),
      who: line(f.who, 120),
      subject: line(f.subject, 200),
      since: num(f.since),
      due: num(f.due),
      state: ['waiting', 'replied', 'reminded', 'unchecked'].includes(f.state) ? f.state : 'waiting',
      tries: num(f.tries),
      lastTry: num(f.lastTry),
      closedAt: num(f.closedAt),
    }));
  }
  if (Array.isArray(raw.snoozes)) {
    d.snoozes = raw.snoozes.filter((s) => isObj(s) && /^s\d+$/.test(String(s.id)) && prov(s.provider) && s.messageId && num(s.until) > 0).map((s) => ({
      id: String(s.id),
      provider: prov(s.provider),
      messageId: line(s.messageId, 700),
      subject: line(s.subject, 200),
      from: line(s.from, 200),
      until: num(s.until),
      state: s.state === 'back' ? 'back' : 'waiting',
      backAt: num(s.backAt),
    }));
  }
  return d;
}

/**
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {object} o.mail                      the mail-calendar service (searchMail, readMail, connected, ownAddresses)
 * @param {() => any} [o.getNotifyCenter]      notify-center (notify, isQuiet)
 * @param {() => any} [o.getNudges]            nudge-learning (isSuppressed)
 * @param {() => boolean} [o.isLocked]         Face Lock (or signed out)
 * @param {(event:object) => any} [o.emit]     → the window ('mail-calendar:event')
 */
function createMailWatch({
  userDataDir,
  mail,
  getNotifyCenter = () => null,
  getNudges = () => null,
  isLocked = () => false,
  emit = () => {},
  now = () => Date.now(),
  log = console,
  timers = { setInterval, clearInterval },
  tickMs = TICK_MS,
} = {}) {
  if (!userDataDir) throw new Error('mail-watch: userDataDir is required');
  if (!mail) throw new Error('mail-watch: the mail service is required');
  const file = path.join(userDataDir, FILE_NAME);
  let state = load();
  let timer = null;
  let ticking = null;

  function warn(msg) {
    try { (log.warn || log.log).call(log, `[MailWatch] ${msg}`); } catch { /* ignore */ }
  }

  function load() {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { return defaults(); }
    try {
      return fromStored(JSON.parse(text));
    } catch {
      try { fs.copyFileSync(file, `${file}.bad`); } catch { /* ignore */ }
      return defaults();
    }
  }

  function save() {
    try {
      fs.mkdirSync(userDataDir, { recursive: true });
      const tmp = `${file}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(state), 'utf8');
      fs.renameSync(tmp, file);
      return true;
    } catch (err) {
      warn(`could not save: ${err?.message || err}`);
      return false;
    }
  }

  const safe = (fn, fallback) => { try { return fn(); } catch { return fallback; } };
  const locked = () => safe(() => Boolean(isLocked()), true);
  const connected = () => safe(() => mail.connected(), []) || [];
  const center = () => safe(() => getNotifyCenter?.() || null, null);
  const quiet = () => safe(() => Boolean(center()?.isQuiet?.()), false);
  const silenced = () => safe(() => Boolean(getNudges?.()?.isSuppressed?.(VIP_KIND)), false);
  const changed = () => { try { emit({ type: 'changed' }); } catch { /* no window */ } };

  async function notify(alert) {
    const c = center();
    if (!c || typeof c.notify !== 'function') return false;
    try {
      const res = await c.notify(alert);
      return Boolean(res && res.ok !== false);
    } catch (err) {
      warn(`notify failed: ${err?.message || err}`);
      return false;
    }
  }

  const nextId = (list, letter) => `${letter}${list.reduce((m, x) => Math.max(m, Number(String(x.id).slice(1)) || 0), 0) + 1}`;

  /** Closed items older than a week go. */
  function prune() {
    const t = now();
    const before = state.followUps.length + state.snoozes.length;
    state.followUps = state.followUps.filter((f) => f.state === 'waiting' || t - (f.closedAt || f.due) < KEEP_CLOSED_MS);
    state.snoozes = state.snoozes.filter((s) => s.state === 'waiting' || t - (s.backAt || s.until) < KEEP_CLOSED_MS);
    return before !== state.followUps.length + state.snoozes.length;
  }

  // ── what the page and the tools see ──

  function publicState() {
    if (locked()) return { ok: false, code: 'locked' };
    if (prune()) save();
    const t = now();
    const vipHeld = !state.vip.enabled ? 'off' : !state.vip.senders.length ? 'no_senders' : !connected().length ? 'not_connected' : quiet() ? 'quiet' : silenced() ? 'silenced' : '';
    return {
      ok: true,
      connected: connected(),
      vip: { enabled: state.vip.enabled, senders: [...state.vip.senders], intervalMin: state.vip.intervalMin, lastCheck: state.lastVipCheck || 0, held: vipHeld },
      work: { ...state.work, days: [...state.work.days] },
      followUps: state.followUps.map((f) => ({ id: f.id, provider: f.provider, who: f.who, subject: f.subject, since: f.since, due: f.due, state: f.state, closedAt: f.closedAt })),
      snoozes: state.snoozes.map((s) => ({ id: s.id, provider: s.provider, messageId: `${PREFIX[s.provider]}:${s.messageId}`, subject: s.subject, from: s.from, until: s.until, state: s.state, backAt: s.backAt })),
      now: t,
    };
  }

  function setSettings(raw = {}) {
    if (locked()) return { ok: false, code: 'locked' };
    if (!isObj(raw)) return { ok: false, code: 'bad_request' };
    // Everything is checked first; nothing changes unless all of it is right.
    const vip = { ...state.vip, senders: [...state.vip.senders] };
    let work = state.work;
    let switched = null;
    if (raw.vip !== undefined) {
      if (!isObj(raw.vip)) return { ok: false, code: 'bad_request' };
      const v = raw.vip;
      if (v.senders !== undefined) {
        if (!Array.isArray(v.senders) || v.senders.length > MAX_SENDERS) return { ok: false, code: 'senders_invalid' };
        if (v.senders.some((x) => String(x ?? '').trim() && !cleanSender(x))) return { ok: false, code: 'sender_invalid' };
        vip.senders = cleanSenders(v.senders);
      }
      if (v.intervalMin !== undefined) {
        const iv = Math.round(Number(v.intervalMin));
        if (!Number.isFinite(iv) || iv < MIN_INTERVAL_MIN || iv > MAX_INTERVAL_MIN) return { ok: false, code: 'interval_invalid' };
        vip.intervalMin = iv;
      }
      if (v.enabled !== undefined) {
        if (typeof v.enabled !== 'boolean') return { ok: false, code: 'bad_request' };
        if (v.enabled !== state.vip.enabled) switched = v.enabled;
        vip.enabled = v.enabled;
      }
    }
    if (raw.work !== undefined) {
      if (!isObj(raw.work)) return { ok: false, code: 'bad_request' };
      const w = raw.work;
      if ((w.start !== undefined && !TIME_RE.test(String(w.start))) || (w.end !== undefined && !TIME_RE.test(String(w.end)))) return { ok: false, code: 'work_invalid' };
      if (w.days !== undefined && (!Array.isArray(w.days) || w.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6))) return { ok: false, code: 'work_days_invalid' };
      work = cleanWork({ ...state.work, ...w }, state.work);
      if (work.start >= work.end) return { ok: false, code: 'work_invalid' };
      if (!work.days.length) return { ok: false, code: 'work_days_invalid' };
    }
    const prev = { vip: state.vip, work: state.work, seen: state.seen, told: state.told, lastVipCheck: state.lastVipCheck };
    state.vip = vip;
    state.work = work;
    if (switched === true) {
      // Switched on: only mail from now on counts (nothing older is announced).
      const t = now();
      state.seen = Object.fromEntries(PROVIDERS.map((pid) => [pid, t]));
      state.told = [];
      state.lastVipCheck = t;
    } else if (switched === false) {
      state.seen = {};
      state.told = [];
      state.lastVipCheck = 0;
    }
    if (!save()) {
      Object.assign(state, prev);
      return { ok: false, code: 'not_saved' };
    }
    changed();
    return publicState();
  }

  /** "Remind me if <who> doesn't reply by <due>." */
  function trackReply({ who, subject, due, since, provider } = {}) {
    if (locked()) return { ok: false, code: 'locked' };
    const list = connected();
    if (!list.length) return { ok: false, code: 'not_connected' };
    if (provider && !list.includes(provider)) return { ok: false, code: 'not_connected' };
    const name = line(who, 121);
    if (name.length < 2 || name.length > 120 || /[<>"]/.test(name)) return { ok: false, code: 'who_invalid' };
    const t = now();
    const dueMs = Number(due);
    if (!Number.isFinite(dueMs) || dueMs <= t + MINUTE_MS || dueMs > t + MAX_FOLLOW_UP_MS) return { ok: false, code: 'due_invalid' };
    let sinceMs = since === undefined || since === null ? t : Number(since);
    if (!Number.isFinite(sinceMs) || sinceMs > t + MINUTE_MS || sinceMs < t - MAX_SINCE_MS) return { ok: false, code: 'since_invalid' };
    sinceMs = Math.min(sinceMs, t);
    prune();
    if (state.followUps.filter((f) => f.state === 'waiting').length >= MAX_OPEN) return { ok: false, code: 'too_many' };
    const rec = { id: nextId(state.followUps, 'f'), provider: provider || null, who: name, subject: line(subject, 200), since: sinceMs, due: dueMs, state: 'waiting', tries: 0, lastTry: 0, closedAt: 0 };
    state.followUps.push(rec);
    if (!save()) { state.followUps.pop(); return { ok: false, code: 'not_saved' }; }
    changed();
    return { ok: true, item: { id: rec.id, provider: rec.provider, who: rec.who, subject: rec.subject, since: rec.since, due: rec.due, state: rec.state } };
  }

  /** "Show me this mail again at <until>." The message is read once to be sure it exists (headers kept). */
  async function snooze({ id, until } = {}) {
    if (locked()) return { ok: false, code: 'locked' };
    const m = /^([gm]):(.+)$/.exec(String(id || ''));
    if (!m) return { ok: false, code: 'id_invalid' };
    const provider = BY_PREFIX[m[1]];
    if (!connected().includes(provider)) return { ok: false, code: 'not_connected' };
    const t = now();
    const at = Number(until);
    if (!Number.isFinite(at) || at <= t + MINUTE_MS || at > t + MAX_SNOOZE_MS) return { ok: false, code: 'until_invalid' };
    prune();
    if (state.snoozes.filter((s) => s.state === 'waiting').length >= MAX_OPEN) return { ok: false, code: 'too_many' };
    const res = await mail.readMail({ id: String(id) });
    if (!res || res.ok !== true) return { ok: false, code: res?.code || 'failed', message: res?.message };
    if (locked()) return { ok: false, code: 'locked' };
    // Only who and what: the text is not kept.
    state.snoozes = state.snoozes.filter((s) => !(s.state === 'waiting' && s.provider === provider && s.messageId === m[2]));
    const rec = { id: nextId(state.snoozes, 's'), provider, messageId: m[2], subject: line(res.message.subject, 200), from: line(res.message.from, 200), until: at, state: 'waiting', backAt: 0 };
    state.snoozes.push(rec);
    if (!save()) { state.snoozes.pop(); return { ok: false, code: 'not_saved' }; }
    changed();
    return { ok: true, item: { id: rec.id, provider, messageId: String(id), subject: rec.subject, from: rec.from, until: rec.until, state: rec.state } };
  }

  function cancel({ id } = {}) {
    if (locked()) return { ok: false, code: 'locked' };
    const key = String(id || '');
    const before = state.followUps.length + state.snoozes.length;
    state.followUps = state.followUps.filter((f) => f.id !== key);
    state.snoozes = state.snoozes.filter((s) => s.id !== key);
    if (before === state.followUps.length + state.snoozes.length) return { ok: false, code: 'not_found' };
    if (!save()) return { ok: false, code: 'not_saved' };
    changed();
    return publicState();
  }

  /** A provider's sign-in is gone: everything kept for it goes too. */
  function forgetProvider(pid) {
    if (!PROVIDERS.includes(pid)) return false;
    const left = connected().filter((p) => p !== pid);
    state.followUps = state.followUps.filter((f) => (f.provider ? f.provider !== pid : left.length > 0));
    state.snoozes = state.snoozes.filter((s) => s.provider !== pid);
    delete state.seen[pid];
    state.told = state.told.filter((x) => !x.startsWith(`${PREFIX[pid]}:`));
    const ok = save();
    changed();
    return ok;
  }

  // ── the checks ──

  async function backFromSnooze() {
    const t = now();
    let n = 0;
    for (const s of state.snoozes) {
      if (s.state !== 'waiting' || s.until > t) continue;
      if (locked()) break;
      const sent = await notify({
        key: `mail-snooze:${s.id}`,
        title: notice('mail.snooze.title'),
        body: notice('mail.snooze.body', { subject: line(s.subject, 120) || notice('mail.noSubject'), from: displayName(s.from) }),
        priority: 'normal',
        phone: false,
      });
      if (!sent) continue; // no notification centre yet: it waits for the next check
      s.state = 'back';
      s.backAt = now();
      n += 1;
    }
    return n;
  }

  /** One search per provider for mail from that person since the request. true / false / null (could not check). */
  async function replied(f, providers) {
    const secs = Math.floor(f.since / 1000);
    const who = f.who.replace(/["\\]/g, ' ').trim();
    let checked = 0;
    for (const pid of providers) {
      const query = pid === 'google' ? `from:${/\s/.test(who) ? `"${who}"` : who} after:${secs}` : who;
      const res = await mail.searchMail({ query, max: 20, provider: pid });
      if (!res || res.ok !== true) continue;
      checked += 1;
      if ((res.messages || []).some((msg) => Number(msg.date) >= f.since && matchesReply(f, msg))) return true;
    }
    return checked === providers.length ? false : null;
  }

  async function dueFollowUps() {
    const t = now();
    let checks = 0;
    let n = 0;
    for (const f of state.followUps) {
      if (f.state !== 'waiting' || f.due > t) continue;
      if (f.lastTry && t - f.lastTry < RETRY_MS) continue;
      if (checks >= MAX_CHECKS_PER_TICK || locked()) break;
      const list = connected();
      const providers = f.provider ? list.filter((p) => p === f.provider) : list;
      if (!providers.length) continue;
      checks += 1;
      f.tries += 1;
      f.lastTry = now();
      const answer = await replied(f, providers);
      if (locked()) break;
      const day = new Date(f.since).toLocaleDateString(currentLanguage() === 'bn' ? 'bn-BD' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
      const who = line(f.who, 60);
      const said = (kind) => ({
        title: notice(`mail.followup.${kind}.title`, { who }),
        body: f.subject ? notice(`mail.followup.${kind}.bodyAbout`, { who, subject: line(f.subject, 80), day }) : notice(`mail.followup.${kind}.body`, { who, day }),
      });
      if (answer === true) {
        f.state = 'replied';
        f.closedAt = now();
      } else if (answer === false) {
        const sent = await notify({ key: `mail-followup:${f.id}`, ...said('none'), priority: 'normal', phone: true });
        if (sent) { f.state = 'reminded'; f.closedAt = now(); n += 1; } else f.lastTry = 0;
      } else if (f.tries >= MAX_TRIES) {
        const sent = await notify({ key: `mail-followup:${f.id}`, ...said('unchecked'), priority: 'normal', phone: false });
        if (sent) { f.state = 'unchecked'; f.closedAt = now(); n += 1; }
      }
    }
    return { checks, n };
  }

  /** Why the VIP look waits ('' = it may run now). */
  function vipHeld() {
    if (!state.vip.enabled) return 'off';
    if (!state.vip.senders.length) return 'no_senders';
    if (locked()) return 'locked';
    if (!connected().length) return 'not_connected';
    if (quiet()) return 'quiet';
    if (silenced()) return 'silenced';
    if (state.lastVipCheck && now() - state.lastVipCheck < state.vip.intervalMin * MINUTE_MS) return 'gap';
    return '';
  }

  async function vipCheck() {
    const held = vipHeld();
    if (held) return { held, told: 0 };
    const t = now();
    state.lastVipCheck = t;
    const hits = [];
    for (const pid of connected()) {
      const since = state.seen[pid] || t;
      const query = pid === 'google' ? `in:inbox after:${Math.floor(since / 1000)}` : '';
      const res = await mail.searchMail({ query, max: 20, provider: pid });
      if (!res || res.ok !== true) { if (!state.seen[pid]) state.seen[pid] = t; continue; }
      let newest = since;
      for (const msg of res.messages || []) {
        const at = Number(msg.date) || 0;
        if (at <= since) continue;
        newest = Math.max(newest, at);
        const token = vipMatch(msg.from, state.vip.senders);
        if (token && !state.told.includes(msg.id)) hits.push({ id: msg.id, from: msg.from, subject: msg.subject, token });
      }
      state.seen[pid] = newest;
    }
    if (locked() || quiet()) return { held: locked() ? 'locked' : 'quiet', told: 0 };
    let told = 0;
    const tell = async (alert, ids, nudgeText) => {
      if (await notify(alert)) {
        state.told = [...state.told, ...ids].slice(-MAX_TOLD);
        told += ids.length;
        try { emit({ type: 'nudge', kind: VIP_KIND, text: nudgeText }); } catch { /* no window */ }
      }
    };
    if (hits.length > 3) {
      const names = [...new Set(hits.map((h) => displayName(h.from)))];
      await tell({ key: `mail-vip:${t}`, title: notice('mail.vip.many.title', { n: names.length }), body: line(names.join(', '), 300), priority: 'normal', phone: false }, hits.map((h) => h.id), notice('mail.vip.nudge'));
    } else {
      for (const h of hits) {
        const name = displayName(h.from);
        // The subject only: never the text of the mail.
        await tell({ key: `mail-vip:${h.id}`, title: notice('mail.vip.one.title', { name }), body: line(h.subject, 160) || notice('mail.noSubject'), priority: 'normal', phone: false }, [h.id], notice('mail.vip.one.title', { name }));
      }
    }
    return { held: '', told };
  }

  /** One round: snoozes coming back, due follow-ups, the VIP look. Never two at once. */
  async function tick() {
    if (ticking) return ticking;
    ticking = (async () => {
      if (locked()) return { held: 'locked' };
      const before = JSON.stringify(state);
      let out = {};
      try {
        const back = await backFromSnooze();
        const fu = await dueFollowUps();
        const vip = await vipCheck();
        out = { back, followUps: fu.n, vip };
      } catch (err) {
        warn(`check failed: ${err?.message || err}`);
        out = { error: true };
      }
      prune();
      if (JSON.stringify(state) !== before) {
        save();
        changed();
      }
      return out;
    })().finally(() => { ticking = null; });
    return ticking;
  }

  function start() {
    if (timer) return;
    timer = timers.setInterval(() => { tick().catch(() => {}); }, tickMs);
    try { timer?.unref?.(); } catch { /* ignore */ }
  }

  function stop() {
    if (timer) { try { timers.clearInterval(timer); } catch { /* ignore */ } timer = null; }
  }

  return { state: publicState, setSettings, trackReply, snooze, cancel, forgetProvider, tick, start, stop, vipHeld, work: () => ({ ...state.work, days: [...state.work.days] }) };
}

module.exports = { createMailWatch, vipMatch, matchesReply, displayName, cleanSenders, FILE_NAME, VIP_KIND, MIN_INTERVAL_MIN, MAX_INTERVAL_MIN, DEFAULT_INTERVAL_MIN };

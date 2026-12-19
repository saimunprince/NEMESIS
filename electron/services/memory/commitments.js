'use strict';
/**
 * Commitments: what the user said they would do (docs/ROAMIES_IDEAS_PLAN.md, R3).
 * Idea seen in Roamies (README only); no code or assets taken. Written from Jarvis's own memory.
 *
 * The memory digest already keeps such lines as "intentions" (digest.js) and the brain already sees
 * the open ones (context.js). This file adds the two missing pieces, both behind one switch that is
 * OFF until the user turns it on (<userData>/commitments.json { enabled }):
 *
 *   1. The list (Memory page, "Commitments"): every open intention with a time cue ('time'; the
 *      'event' ones are the "how did it go?" questions of follow-ups.js). Each shows when it is due
 *      and where it came from (which chat, which day), with Done, Change time and Forget.
 *      Forget is for good: the row is deleted, its history keeps no text, the line it came from is
 *      hidden from search, and the digest may not make it again from the same words.
 *
 *   2. The nudge: once, when a commitment the digest noticed falls due, through the notification
 *      centre, on the same terms as follow-ups.js:
 *        - never while Jarvis is locked or signed out, never in quiet hours or a timed "be quiet";
 *        - at most one at a time, and at least `gapMs` between two;
 *        - never when the user silenced the kind 'commitment' (nudge learning: turned down three
 *          times in a week);
 *        - nudged = marked; it is never nudged again (unless its time is changed);
 *        - a commitment that fell due more than `lateMs` ago, or before the switch was turned on,
 *          is not nudged (it stays in the list).
 *      While the switch is on, the reminder watch leaves the digest's commitments to this nudge
 *      (memory service `setCommitmentsGate`), so quiet hours hold them and nothing fires twice.
 *      Reminders the user asked for by name ("remind me…", the `follow_up` tool) stay with the
 *      reminder watch, as before.
 *
 * Whose: a commitment belongs to the memory it was said into. The list and its buttons go through
 * the memory scope (identity/memory-scope.js), so each person sees only their own. The nudge reads
 * only the memory of the person at the screen, and only while nobody else is there; while People
 * keeps a memory per person, the notification names no content at all ("open Memory").
 *
 * Default taken for the owner (plan section 4, item 3): kept silently, never "should I remind you?",
 * nudged once when due. The times below are first values, not measured.
 */
const fs = require('fs');
const path = require('path');
const { INTENTIONS } = require('./config');

const KIND = 'commitment';
const FILE_NAME = 'commitments.json';
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** First values, none measured. */
const DEFAULT_TIMES = Object.freeze({
  /** How often the nudge looks for a due commitment. */
  intervalMs: MIN,
  /** At least this long between two nudges. */
  gapMs: 10 * MIN,
  /** A commitment that fell due longer ago than this is not nudged any more (PC was off, quiet night). */
  lateMs: DAY,
  /** Nudged this long after its time or later: the nudge says when it was due. */
  missedAfterMs: 15 * MIN,
});

/** A new time may be at most this far ahead. */
const MAX_AHEAD_MS = 2 * 365 * DAY;
/** The tombstone of a forgotten commitment: its own prefix, so a forgotten memory never blocks one. */
const TOMB_PREFIX = 'i:';

const clean = (text) => String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
const clip = (text, limit) => {
  const flat = clean(text);
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1).trimEnd()}…`;
};
const toId = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : 0;
};

// ── the store side (a MemoryStore in, nothing else) ─────────────────────────

/** Open, with a time cue (or none yet), and not past its expiry. */
function isOpenCommitment(row, now) {
  return Boolean(row) && row.status === 'open' && row.cue_type === 'time'
    && (row.expiry_ts == null || Number(row.expiry_ts) > now);
}

/** Where it came from: the chat's title, its channel, and the day it was said. */
function originOf(store, row) {
  let session = null;
  let turn = null;
  try { session = row.source_session ? store.getSession(row.source_session) : null; } catch { session = null; }
  try { turn = row.source_turn ? store.getTurn(Number(row.source_turn)) : null; } catch { turn = null; }
  const day = Number(turn && turn.ts) || Number(session && session.started_at) || Number(row.created_at) || null;
  return {
    chat: session ? clip(session.title, 120) : '',
    channel: session ? String(session.channel || '') : '',
    day,
  };
}

/**
 * One commitment as the Memory page shows it. `by`: who noted it ('digest' = noticed in a chat,
 * 'voice' = the brain's follow_up tool, 'user' = typed by the user, others as stored).
 */
function viewOf(store, row, now) {
  const dueTs = row.due_ts == null ? null : Number(row.due_ts);
  return {
    id: Number(row.id),
    // The row's own random key: a button names it too, so an id read from one person's memory can
    // never reach a different row of another person's memory (both start counting at 1).
    uid: String(row.uid || ''),
    what: clean(row.what),
    whatEn: clean(row.what_en),
    whoFor: row.who_for ? clean(row.who_for) : '',
    dueTs,
    due: dueTs != null && dueTs <= now,
    nudged: Number(row.surfaced_count) > 0,
    by: String(row.created_by || ''),
    quote: clean(row.quote),
    createdAt: Number(row.created_at) || null,
    from: originOf(store, row),
  };
}

/** The open commitments, dated ones first (soonest first), then the undated ones (newest first). */
function listCommitments(store, { now = store.now(), limit = 100 } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 100, 1), 200);
  const rows = store.q(`select * from intentions where status = 'open' and cue_type = 'time'
      and (expiry_ts is null or expiry_ts > ?)
    order by case when due_ts is null then 1 else 0 end, due_ts, created_at desc limit ?`).all(now, lim);
  return rows.map((row) => viewOf(store, row, now));
}

/**
 * `uid` given (the Memory page always gives it): the row must be that very commitment. A list read
 * while one person was at the screen and clicked after another sat down goes to the other person's
 * memory, where the same number is a different row: it is refused, never acted on.
 */
const sameRow = (row, uid) => uid === undefined || uid === null || (typeof uid === 'string' && uid !== '' && String(row.uid || '') === uid);

function openRow(store, id, now, uid) {
  const key = toId(id);
  if (!key) return { ok: false, reason: 'bad_id' };
  const row = store.getIntention(key);
  if (!isOpenCommitment(row, now) || !sameRow(row, uid)) return { ok: false, reason: 'not_found' };
  return { ok: true, row, id: key };
}

/** Done: closed, kept in memory's history as done, never brought up again. */
function markDone(store, id, { now = store.now(), uid } = {}) {
  const found = openRow(store, id, now, uid);
  if (!found.ok) return found;
  return store.resolveIntention(found.id, 'done', { actor: 'user', cause: 'commitments' });
}

/**
 * Change time: a new due time, in the future and at most two years ahead. It may be nudged once more,
 * at the new time. Its expiry moves with it, as the digest sets it.
 */
function reschedule(store, id, dueTs, { now = store.now(), uid } = {}) {
  const found = openRow(store, id, now, uid);
  if (!found.ok) return found;
  const due = Number(dueTs);
  if (!Number.isFinite(due) || due <= now || due > now + MAX_AHEAD_MS) return { ok: false, reason: 'bad_time' };
  const at = Math.round(due);
  store.q(`update intentions set due_ts = ?, expiry_ts = ?, surfaced_count = 0, last_surfaced_at = null
    where id = ? and status = 'open'`).run(at, at + INTENTIONS.expiryAfterDueMs, found.id);
  // The history keeps the times only, never the words.
  store.audit('user', 'reschedule', 'intention', found.id, { due: found.row.due_ts == null ? null : Number(found.row.due_ts) }, { due: at }, 'commitments');
  return { ok: true, id: found.id, dueTs: at };
}

/**
 * Forget, for good: the row is deleted, the history of it keeps no words, the line it came from is
 * hidden from search (as a forgotten memory's is), and a tombstone stops the digest from making the
 * same commitment again from the same words. The brain's context reads open rows only, so it is gone
 * from there at the next read. Backups made before stay as they were.
 */
function forget(store, id, { uid } = {}) {
  const key = toId(id);
  if (!key) return { ok: false, reason: 'bad_id' };
  const row = store.getIntention(key);
  if (!row || row.cue_type !== 'time' || !sameRow(row, uid)) return { ok: false, reason: 'not_found' };
  const now = store.now();
  store.db.transaction(() => {
    if (row.content_hash) {
      store.q('insert or ignore into tombstones(content_hash, created_at, note) values (?, ?, ?)')
        .run(`${TOMB_PREFIX}${row.content_hash}`, now, 'intention');
    }
    if (row.source_turn) store.hideTurns([Number(row.source_turn)]);
    store.q(`update memory_events set before = null, after = null where target_kind = 'intention' and target_id = ?`).run(String(key));
    store.q('delete from intentions where id = ?').run(key);
    store.audit('user', 'hard_forget', 'intention', key, null, null, 'commitments');
  })();
  return { ok: true, id: key };
}

/** Was a commitment with these words forgotten? (digest.js through store.addIntention) */
function isForgotten(store, contentHash) {
  if (!contentHash) return false;
  return Boolean(store.q('select 1 from tombstones where content_hash = ?').get(`${TOMB_PREFIX}${contentHash}`));
}

/**
 * The commitment to nudge now, or null: noticed by the digest, due, never raised, not expired,
 * and due after `since` (the switch's start, or `lateMs` ago). Oldest first.
 */
function dueForNudge(store, { now = store.now(), since = 0 } = {}) {
  const row = store.q(`select * from intentions where status = 'open' and cue_type = 'time' and created_by = 'digest'
      and due_ts is not null and due_ts <= ? and due_ts >= ? and (expiry_ts is null or expiry_ts > ?)
      and coalesce(surfaced_count, 0) = 0
    order by due_ts limit 1`).get(now, Number(since) || 0, now);
  return row || null;
}

// ── the nudge ───────────────────────────────────────────────────────────────

/**
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {() => ({ memory: object, shared: boolean } | null)} o.getSource
 *   the memory of the person at the screen (null: nobody's may be used now). `shared`: People keeps
 *   a memory per person, so the notification carries no words. `memory` has commitmentDue(opts) and
 *   commitmentNudged(id).
 * @param {(alert: object) => any} o.notify   the notification centre's notify
 */
function createCommitmentNudge({
  userDataDir,
  getSource,
  notify,
  isLocked = () => false,
  isQuiet = () => false,
  isSuppressed = () => false,
  onNudged = () => {},
  now = () => Date.now(),
  log = console,
  times = {},
  timers = { setInterval, clearInterval },
} = {}) {
  if (!userDataDir) throw new Error('commitments: userDataDir is required');
  if (typeof notify !== 'function') throw new Error('commitments: notify is required');
  if (typeof getSource !== 'function') throw new Error('commitments: getSource is required');
  const t = { ...DEFAULT_TIMES, ...times };
  const file = path.join(userDataDir, FILE_NAME);
  let settings = load();
  let lastAt = 0;
  let timer = null;
  let ticking = false;

  function warn(msg) {
    try { (log.warn || log.log).call(log, `[Commitments] ${msg}`); } catch { /* a log must not break this */ }
  }

  function load() {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      const on = raw && raw.enabled === true;
      return { enabled: on, since: on && Number(raw.since) > 0 ? Number(raw.since) : 0 };
    } catch {
      return { enabled: false, since: 0 };
    }
  }

  function save(next) {
    try {
      fs.mkdirSync(userDataDir, { recursive: true });
      const tmp = `${file}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(next), 'utf8');
      fs.renameSync(tmp, file);
      return true;
    } catch (err) {
      warn(`could not save: ${err?.message || err}`);
      return false;
    }
  }

  const safe = (fn, fallback) => { try { return fn(); } catch { return fallback; } };

  function getSettings() {
    return { enabled: settings.enabled };
  }

  function setSettings(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.enabled !== 'boolean') return { ok: false, code: 'bad_request' };
    if (raw.enabled === settings.enabled) return { ok: true, settings: getSettings() };
    // Turned on now: commitments that fell due before this moment are listed, not nudged.
    const next = raw.enabled ? { enabled: true, since: now() } : { enabled: false, since: 0 };
    if (!save(next)) return { ok: false, code: 'not_saved' };
    settings = next;
    return { ok: true, settings: getSettings() };
  }

  /** Why nothing is nudged right now ('' = free to nudge). */
  function holdReason() {
    if (!settings.enabled) return 'off';
    if (safe(isLocked, true)) return 'locked';
    if (safe(isQuiet, false)) return 'quiet';
    if (safe(() => isSuppressed(KIND), false)) return 'silenced';
    if (lastAt && now() - lastAt < t.gapMs) return 'gap';
    return '';
  }

  function wording(row, shared, at) {
    if (shared) return { title: 'A commitment is due', body: 'One of your commitments is due. Open Memory to see it.' };
    const what = clip(row.what, 160);
    const due = Number(row.due_ts);
    const late = at - due >= t.missedAfterMs;
    const when = late ? ` It was due ${new Date(due).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}.` : '';
    return { title: 'You said you would do this', body: `${what}.${when}` };
  }

  /** One look: nudge the oldest due commitment, if everything allows it. */
  async function tick() {
    if (ticking) return { nudged: null, held: 'busy' };
    ticking = true;
    try {
      const held = holdReason();
      if (held) return { nudged: null, held };
      const source = safe(getSource, null);
      if (!source || !source.memory || typeof source.memory.commitmentDue !== 'function') return { nudged: null, held: 'nobody' };
      const at = now();
      const since = Math.max(settings.since, at - t.lateMs);
      const row = safe(() => source.memory.commitmentDue({ since }), null);
      if (!row) return { nudged: null, held: '' };
      // The lock may have come up while memory was read.
      if (safe(isLocked, true)) return { nudged: null, held: 'locked' };
      const words = wording(row, source.shared === true, at);
      let sent;
      try {
        sent = await notify({
          key: `commitment:${row.id}:${row.due_ts}`,
          title: words.title,
          body: words.body,
          priority: 'normal',
          // The phone is the account's: only while one memory serves the whole PC.
          phone: source.shared !== true,
        });
      } catch (err) {
        warn(`notify failed: ${err?.message || err}`);
        return { nudged: null, held: 'notify_failed' };
      }
      if (sent && sent.ok === false) return { nudged: null, held: 'notify_failed' };
      safe(() => source.memory.commitmentNudged(row.id), false);
      lastAt = now();
      safe(() => onNudged({ id: Number(row.id), kind: KIND }), null);
      log.log?.(`[Commitments] nudged #${row.id}`);
      return { nudged: Number(row.id), held: '' };
    } finally {
      ticking = false;
    }
  }

  function start() {
    if (timer) return;
    timer = timers.setInterval(() => { tick().catch(() => {}); }, t.intervalMs);
    try { timer?.unref?.(); } catch { /* ignore */ }
  }

  function stop() {
    if (timer) { try { timers.clearInterval(timer); } catch { /* ignore */ } timer = null; }
  }

  /** The lock was lifted or quiet ended: a due nudge need not wait for the next minute. */
  function poke() {
    tick().catch(() => {});
  }

  return { getSettings, setSettings, tick, start, stop, poke, holdReason, enabled: () => settings.enabled, KIND };
}

module.exports = {
  createCommitmentNudge,
  listCommitments,
  markDone,
  reschedule,
  forget,
  isForgotten,
  dueForNudge,
  KIND,
  FILE_NAME,
  DEFAULT_TIMES,
  MAX_AHEAD_MS,
};

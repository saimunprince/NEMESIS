'use strict';
/**
 * Self-awareness SW-11 (docs/SELF_AWARENESS_PLAN.md): the self-state snapshot and its loop.
 *
 *   const snapshot = createSnapshot({ getConfig, readParts, viewer, allowed, store, proposals,
 *                                     isLocked, now, clock, timers, log });
 *
 *   snapshot.take({ channel, cause })   on demand: reads the six parts now, keeps one record
 *   snapshot.latest({ channel })        the newest kept record of this person (or of the device)
 *   snapshot.notify(event)              an app event: something changed, the loop may run
 *   snapshot.emergencyStop()            the emergency stop was pressed: the loop stops and rests
 *   snapshot.stats()                    what the loop did and how long it took (measured)
 *   snapshot.stop()                     the app is closing: the timer goes
 *
 * ONE RECORD. A snapshot is the six parts index.js already reads (identity, environment,
 * capabilities, memory, behaviour, goals), each with the time it was read, plus what needs
 * improving (the open proposals, proposals.js). A part that was not read stays
 * `{ at, ok: false, reason }` and is named in `unread`: nothing is filled in. Nothing new is
 * measured here except how long the read took.
 *
 * WHAT IS KEPT. The record is stored for 30 days (store.js RETENTION_MS), so it holds less than
 * the live parts: memory is read without the words of any memory, a goal is kept as its id,
 * kind and state, without its title, what it waits on or its next step, and the character is kept
 * as its id and name, without its description (those are the user's own words). store.js redacts
 * every string again on the way in.
 *
 * THE LOOP. Driven by events, not by a clock: `notify()` marks the state dirty. A snapshot is
 * taken at once when the last attempt is at least GAP_MS old; otherwise a timer that ticks every
 * GAP_MS picks it up. A tick with nothing dirty does nothing. The store also refuses a second
 * record of one profile inside 15 minutes ("too_soon"); then the snapshot is still handed back,
 * with `stored: { ok: false, reason: 'too_soon' }`.
 *
 * WHAT IT COSTS WHILE IDLE.
 *   off      no timer exists, `notify()` returns at once, no part, person or table is asked.
 *   locked   nothing is read or written. The timer tick asks `isLocked()` and returns.
 *   resting  after the emergency stop nothing runs for STOP_REST_MS; a read that was under way
 *            finishes its read and keeps nothing.
 * `stats()` says how long each build took (`lastReadMs`, `maxReadMs`, `lastStoreMs`), measured
 * with a monotonic clock. A time that could not be measured is null, never 0.
 *
 * This file reads, and writes two things through store.js: the snapshot record and, at most once
 * a day, the retention job. It runs no command and changes no setting, permission, key, rule,
 * skill or code. No model is called.
 *
 * Off unless "self.enabled" and "self.snapshot.enabled" are both true. People: only the Owner or
 * an Admin, asked on the channel the question came from; the timer's own run reads for the person
 * at the screen, and takes nothing when that person may not see self data.
 */

const { MASTER_SWITCH, warn } = require('./read-guard');

const SWITCH = 'self.snapshot.enabled';
const TABLE = 'self_snapshots';
const PARTS = Object.freeze(['identity', 'environment', 'capabilities', 'memory', 'behaviour', 'goals']);

// First values, not measured (plan SW-11).
const GAP_MS = 15 * 60 * 1000; // the loop takes at most one snapshot in this time; the timer ticks this often
const STOP_REST_MS = 15 * 60 * 1000; // after an emergency stop the loop does nothing for this long (as index.js)
const PRUNE_GAP_MS = 24 * 60 * 60 * 1000; // the retention job runs at most once in this time
const MEMORY_ITEMS = 5; // items of each memory list kept in a record (without their words)
const GOAL_ITEMS = 50; // goals kept in a record
const CAUSE_MAX = 40;

/** What is kept of one goal: nothing the user wrote. */
const GOAL_FIELDS = Object.freeze(['id', 'source', 'kind', 'state', 'verified', 'verifiedBy', 'priority', 'deadline', 'blockedReason', 'updatedAt']);

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const tenth = (ms) => (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? Math.round(ms * 10) / 10 : null);

/** The goals part as it is kept: the totals and each item's id, kind and state. */
function goalsForRecord(goals) {
  if (!obj(goals) || goals.ok !== true || !Array.isArray(goals.items)) return goals;
  const { items, ownership, ...rest } = goals;
  const kept = items.slice(0, GOAL_ITEMS).map((it) => Object.fromEntries(GOAL_FIELDS.map((f) => [f, obj(it) && it[f] !== undefined ? it[f] : null])));
  const own = obj(ownership) ? Object.fromEntries(Object.entries(ownership).filter(([name]) => name !== 'note')) : ownership;
  return { ...rest, ownership: own, items: kept, itemsLeftOut: items.length - kept.length, texts: false };
}

/** The identity part as it is kept: the character's description (the user's own text) is left out. */
function identityForRecord(identity) {
  if (!obj(identity) || !obj(identity.persona) || !('description' in identity.persona)) return identity;
  const { description, ...persona } = identity.persona;
  const unread = obj(persona.unread) ? Object.fromEntries(Object.entries(persona.unread).filter(([name]) => name !== 'description')) : persona.unread;
  return { ...identity, persona: { ...persona, ...(unread === undefined ? null : { unread }), descriptionKept: false } };
}

/**
 * @param {object} deps
 * @param {(key: string) => unknown} deps.getConfig   "self.enabled", "self.snapshot.enabled"
 * @param {(opts: { channel: string, texts: boolean, limit: number }) => Promise<object>} deps.readParts
 *        createSelf's `self.snapshotParts`
 * @param {(channel: string) => ({ peopleOn: boolean, role: string | null, profileId: string | null } | null)} deps.viewer
 *        createSelf's `self.viewer`
 * @param {(who: object | null) => boolean} deps.allowed   createSelf's `self.allowed`
 * @param {object} deps.store        self/store.js (createSelf's `self.store`)
 * @param {object} [deps.proposals]  self/proposals.js; without it the record says "not_measured" there
 * @param {(what: 'snapshot' | 'proposals') => void} [deps.onChanged]  a record was kept, or proposals were
 *        added or re-checked (for the page). It is told nothing else and must not feed events back in.
 * @param {() => boolean} [deps.isLocked]   not given, or a throw, counts as locked
 * @param {() => number} [deps.now]         wall clock, ms
 * @param {() => number} [deps.clock]       monotonic clock, ms (default: performance.now)
 * @param {{ setInterval: Function, clearInterval: Function }} [deps.timers]
 * @param {{ warn?: Function }} [deps.log]
 */
function createSnapshot(deps = {}) {
  const now = typeof deps.now === 'function' ? deps.now : Date.now;
  const clock = typeof deps.clock === 'function' ? deps.clock : () => performance.now();
  const timers = deps.timers || { setInterval, clearInterval };
  const store = deps.store;
  const proposals = deps.proposals || null;
  const fail = (at, reason, extra) => ({ at, ok: false, reason, ...extra });
  const say = (what, err) => warn(deps.log, `[Self] snapshot: ${what} (${String(err && (err.code || err.message) ? err.code || err.message : err || 'failed').slice(0, 120)})`);

  const enabled = () => {
    try { return typeof deps.getConfig === 'function' && deps.getConfig(MASTER_SWITCH) === true && deps.getConfig(SWITCH) === true; } catch { return false; }
  };
  const locked = () => { try { return typeof deps.isLocked !== 'function' || Boolean(deps.isLocked()); } catch { return true; } };
  const tick = () => { try { return clock(); } catch { return NaN; } };

  /** The asking person, when they may see self data. */
  function asker(channel) {
    let who = null;
    try { who = typeof deps.viewer === 'function' ? deps.viewer(channel) : null; } catch { who = null; }
    let ok = false;
    try { ok = Boolean(who) && typeof deps.allowed === 'function' && deps.allowed(who) === true; } catch { ok = false; }
    return ok ? who : null;
  }

  const job = {
    timer: null, dirty: false, running: false, stoppedAt: null,
    runs: 0, lastAttemptAt: null, lastBuiltAt: null, lastStoredAt: null, lastPruneAt: null,
    lastReadMs: null, maxReadMs: null, lastStoreMs: null, lastReason: null,
  };
  const resting = () => job.stoppedAt != null && now() - job.stoppedAt < STOP_REST_MS;
  /** The page is told, on every path (a person's own snapshot, an event, the timer). Never a way back in. */
  const changed = (what) => {
    if (typeof deps.onChanged !== 'function') return;
    try { deps.onChanged(what); } catch (err) { say('the page was not told', err); }
  };

  /** The record: the six parts as kept, what needs improving, and what could not be read. */
  function compose(at, cause, parts, improving, reviewed, readMs) {
    const kept = {};
    const unread = [];
    for (const name of PARTS) {
      const part = obj(parts[name]) || fail(at, 'not_measured');
      kept[name] = name === 'goals' ? goalsForRecord(part) : name === 'identity' ? identityForRecord(part) : part;
      if (part.ok !== true) unread.push({ part: name, reason: typeof part.reason === 'string' ? part.reason : 'error' });
    }
    if (!obj(improving) || improving.ok !== true) unread.push({ part: 'improving', reason: obj(improving) && typeof improving.reason === 'string' ? improving.reason : 'not_measured' });
    return {
      at,
      cause,
      parts: kept,
      // What needs improving: the open proposals. A person decides on them; nothing here does.
      improving: obj(improving) || fail(at, 'not_measured'),
      // What this run's review of the rules did (proposals.js `review`), as counts.
      review: obj(reviewed) && reviewed.ok === true
        ? { at: reviewed.at, ok: true, found: reviewed.found, added: reviewed.added.length, skipped: reviewed.skipped.length, checked: reviewed.checked }
        : fail(at, obj(reviewed) && typeof reviewed.reason === 'string' ? reviewed.reason : 'not_measured'),
      unread,
      // How long reading the parts and running the rules took. null = the clock gave no number.
      build: readMs == null ? { readMs: null, reason: 'not_measured' } : { readMs },
    };
  }

  /**
   * Reads the parts and keeps one record. Never throws.
   * @returns {{ at, ok: true, snapshot: object, stored: object, pruned: object | null } | { at, ok: false, reason }}
   */
  async function run(cause, channel) {
    const at = now();
    if (!enabled()) return fail(at, 'off'); // nothing is asked, not even who is here
    if (locked()) return fail(at, 'locked');
    if (resting()) return fail(at, 'stopped');
    if (job.running) return fail(at, 'busy');
    if (!store || typeof store.insertSnapshot !== 'function' || typeof deps.readParts !== 'function') return fail(at, 'not_measured');
    const who = asker(channel);
    if (!who) return fail(at, 'not_allowed');
    const wasDirty = job.dirty;
    job.running = true;
    job.dirty = false;
    job.runs += 1;
    let reason = null;
    try {
      const started = tick();
      const parts = await deps.readParts({ channel, texts: false, limit: MEMORY_ITEMS });
      if (!obj(parts) || parts.ok !== true) { reason = obj(parts) && typeof parts.reason === 'string' ? parts.reason : 'error'; return fail(now(), reason); }
      // The emergency stop or the lock came while the parts were read: nothing more is done.
      if (resting()) { reason = 'stopped'; return fail(now(), reason); }
      if (locked()) { reason = 'locked'; job.dirty = wasDirty; return fail(now(), reason); }
      const person = typeof who.profileId === 'string' && who.profileId ? who.profileId : null;
      let reviewed = null;
      let improving = null;
      if (proposals) {
        try { reviewed = proposals.review(parts, { profileId: person }); } catch (err) { say('the proposals were not reviewed', err); }
        try { improving = proposals.summary({ profileId: person }); } catch (err) { say('the proposals were not read', err); }
        if (obj(reviewed) && reviewed.ok === true && ((Array.isArray(reviewed.added) && reviewed.added.length) || reviewed.rechecked > 0)) changed('proposals');
      }
      const readMs = tenth(tick() - started);
      const done = now();
      // Through JSON once: what is handed back is exactly what can be kept (a part's `undefined`
      // field is simply absent; a shape JSON cannot hold fails here and is reported, not stored).
      const snapshot = JSON.parse(JSON.stringify(compose(done, String(cause || 'manual').slice(0, CAUSE_MAX), parts, improving, reviewed, readMs)));
      job.lastBuiltAt = done;
      job.lastReadMs = readMs;
      if (readMs != null && (job.maxReadMs == null || readMs > job.maxReadMs)) job.maxReadMs = readMs;

      const storing = tick();
      const stored = store.insertSnapshot({ data: snapshot, cause: snapshot.cause, ...(person ? { profileId: person } : null) });
      job.lastStoreMs = tenth(tick() - storing);
      let pruned = null;
      if (stored && stored.ok === true) {
        job.lastStoredAt = now();
        changed('snapshot'); // only a record that was kept: "too_soon" tells the page nothing
        if (job.lastPruneAt == null || now() - job.lastPruneAt >= PRUNE_GAP_MS) {
          pruned = store.prune();
          if (pruned && pruned.ok) job.lastPruneAt = now();
        }
      } else if (stored && stored.reason === 'too_soon' && wasDirty) {
        job.dirty = true; // a record of this profile is younger than 15 minutes: the timer keeps it
      }
      const keptAs = stored && stored.ok === true
        ? { ok: true, id: stored.id, schemaVersion: stored.schemaVersion }
        : { ok: false, reason: (stored && stored.reason) || 'error', ...(stored && stored.nextAt ? { nextAt: stored.nextAt } : null) };
      if (!keptAs.ok) reason = `not_stored:${keptAs.reason}`;
      return { at: done, ok: true, snapshot, stored: keptAs, pruned };
    } catch (err) {
      say('the snapshot failed', err);
      reason = 'error';
      return fail(now(), reason);
    } finally {
      job.lastAttemptAt = now();
      job.lastReason = reason;
      job.running = false;
    }
  }

  /**
   * On demand: the state now, for the person asking on `channel` ('typed' or 'voice').
   * The record is kept when the storage switch is on and this profile's last one is old enough.
   */
  function take({ channel = 'typed', cause = 'manual' } = {}) {
    return run(cause, channel === 'voice' ? 'voice' : 'typed');
  }

  /**
   * The newest kept record of the asking person (People off: of the device).
   * @returns {{ at, ok: true, recorded: true, id, ts, cause, schemaVersion, snapshot } |
   *           { at, ok: true, recorded: false, snapshot: null } | { at, ok: false, reason }}
   *          `recorded: false` = nothing is recorded yet.
   */
  function latest({ channel = 'typed' } = {}) {
    const at = now();
    if (!enabled()) return fail(at, 'off');
    if (locked()) return fail(at, 'locked');
    if (!store || typeof store.list !== 'function') return fail(at, 'not_measured');
    const who = asker(channel === 'voice' ? 'voice' : 'typed');
    if (!who) return fail(at, 'not_allowed');
    try {
      const person = typeof who.profileId === 'string' && who.profileId ? who.profileId : null;
      const got = store.list(TABLE, { profileId: person, limit: 1, system: true });
      if (!got.ok) return fail(at, got.reason || 'error');
      const row = got.rows[0];
      if (!row) return { at, ok: true, recorded: false, snapshot: null };
      // A record whose JSON could not be read is not shown as an empty state.
      if (!obj(row.data)) return fail(at, 'error');
      return { at, ok: true, recorded: true, id: row.id, ts: row.ts, cause: row.cause, schemaVersion: row.schemaVersion, snapshot: row.data };
    } catch (err) {
      say('the last snapshot was not read', err);
      return fail(now(), 'error');
    }
  }

  // ── the loop ───────────────────────────────────────────────────────────────

  function stopTimer() {
    if (!job.timer) return;
    timers.clearInterval(job.timer);
    job.timer = null;
  }
  /** The timer's tick: off, the timer goes; locked, resting or nothing dirty, nothing happens. */
  function onTick() {
    if (!enabled()) { stopTimer(); job.dirty = false; return; }
    if (!job.dirty || locked() || resting()) return;
    void run('scheduled', 'typed');
  }
  function startTimer() {
    if (job.timer || !enabled()) return;
    job.timer = timers.setInterval(onTick, GAP_MS);
    if (job.timer && typeof job.timer.unref === 'function') job.timer.unref();
  }

  /**
   * An app event that changes the state (a run ended, a task changed, a tool failed, a provider's
   * health or a setting changed). Off: nothing happens and false is returned. On: the state is
   * dirty; a snapshot is taken now when the last attempt is old enough and the app is not locked
   * or resting, else the timer picks it up.
   */
  function notify(event = 'event') {
    if (!enabled()) { stopTimer(); return false; }
    job.dirty = true;
    startTimer();
    if (job.running || locked() || resting()) return true;
    if (job.lastAttemptAt == null || now() - job.lastAttemptAt >= GAP_MS) void run(String(event), 'typed');
    return true;
  }

  /**
   * The app's emergency stop was pressed: waiting work is dropped and nothing starts for
   * STOP_REST_MS. A read under way finishes its read and keeps nothing. Off: nothing happens.
   */
  function emergencyStop() {
    if (!enabled()) return false;
    job.stoppedAt = now();
    job.dirty = false;
    return true;
  }

  /** What the loop did. Times are measured; null = not measured (no run yet, or no clock). */
  function stats() {
    return {
      enabled: enabled(),
      timer: Boolean(job.timer),
      dirty: job.dirty,
      running: job.running,
      runs: job.runs,
      lastAttemptAt: job.lastAttemptAt,
      lastBuiltAt: job.lastBuiltAt,
      lastStoredAt: job.lastStoredAt,
      lastPruneAt: job.lastPruneAt,
      lastReadMs: job.lastReadMs,
      maxReadMs: job.maxReadMs,
      lastStoreMs: job.lastStoreMs,
      lastReason: job.lastReason,
    };
  }

  return { take, latest, notify, emergencyStop, stats, stop: stopTimer };
}

module.exports = { createSnapshot, SWITCH, PARTS, GAP_MS, STOP_REST_MS, PRUNE_GAP_MS, MEMORY_ITEMS, GOAL_ITEMS, GOAL_FIELDS, goalsForRecord, identityForRecord };

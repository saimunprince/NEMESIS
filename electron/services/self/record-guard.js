'use strict';
/**
 * Self-awareness (docs/SELF_AWARENESS_PLAN.md): what decisions.js (SW-06) and reflection.js (SW-07)
 * share. Both write records from events the engine and the app already send; this file holds the
 * checks every such write passes, and the small cleaners for what an event carries.
 *
 *   createWriteGate()  may a record be written now? The master switch, the module's own switch,
 *                      the lock, the rest after an emergency stop, and the hourly limit.
 *   text() / slug()    one value of an event as it may be stored: control characters out, the
 *                      redaction applied FIRST, then cut. Anything that is not text is null.
 *   count()            a whole number >= 0, or null. A count that was not sent is null, never 0.
 *   engineGone()       a "task" event the app made up itself when the engine process went away
 *   wordsKept()        may the words of a task (its goal, its plan steps) be kept at all?
 *
 * Nothing here reads a service, a file or the network, and nothing here writes: the caller writes
 * through store.js, which redacts every string again.
 */

const { MASTER_SWITCH, cleanText } = require('./read-guard');

// First values, not measured (plan SW-11).
const HOUR_MS = 60 * 60 * 1000;
const MAX_PER_HOUR = 20; // at most this many decision records, and this many reflections, an hour
const STOP_REST_MS = 15 * 60 * 1000; // the same rest as the roll-up job (index.js)

// How much of an event's own words a record keeps. The plan allows a redacted, shortened summary
// and nothing more: these are deliberately short.
const OBJECTIVE_MAX = 200; // a task's goal, an approval's question
const NOTE_MAX = 160; // a refusal's reason, a stop reason
const STEP_MAX = 120; // one plan step
const LABEL_MAX = 80; // a brain label, an agent name

const TASK_ID = /^[A-Za-z0-9_-]{4,64}$/; // what the app accepts as a task id (voice-beta shared.js)
const ENGINE_TASK_ID = /^t-[0-9a-f]{8}$/; // what the engine gives one (tasks/store.py `_ID`)
const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const SLUG = /^[a-z][a-z0-9_]{0,39}$/;

// voice-beta work.js `_endOpenTasks()` hands the task hook `{ status: 'stopped', reason: 'engine_stopped' }`
// for every open task when the engine process exits. The engine did not report that: it keeps the task
// and takes it up again at its next start. It is not an end, so no result and no reflection come from it.
const ENGINE_GONE_REASON = 'engine_stopped';
const engineGone = (task) => Boolean(task) && task.status === 'stopped' && task.reason === ENGINE_GONE_REASON;

// What a record says in place of words that were not kept.
const WORDS_NOT_KEPT = 'not kept: People is on, and the person here was not the Owner or an Admin';

/**
 * May the words of a task be kept? `ask` is the wiring's answer (index.js: People off, or the person
 * at the screen and the person last heard are both the Owner or an Admin). No function: yes (People
 * is not wired). A throw or anything but `true`: no.
 */
function wordsKept(ask) {
  if (typeof ask !== 'function') return true;
  try { return ask() === true; } catch { return false; }
}

/** A whole number >= 0, or null when the event did not carry one. */
const count = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);

/** A short lower-case name (an error class, a stop reason), or null. */
const slug = (v) => (typeof v === 'string' && SLUG.test(v) ? v : null);

/** A tool's name, or null. Never free text. */
const toolName = (v) => (typeof v === 'string' && TOOL_NAME.test(v) ? v : null);

/** A background task's id, or null. */
const taskId = (v) => (typeof v === 'string' && TASK_ID.test(v) ? v : null);

/**
 * The task a correlation id names, or null. An engine event's `cid` is the task's id inside a
 * background task and a turn's own id elsewhere: only the engine's exact task shape counts.
 */
const taskOfCid = (v) => (typeof v === 'string' && ENGINE_TASK_ID.test(v) ? v : null);

/**
 * @param {object} o
 * @param {(key: string) => any} o.getConfig
 * @param {string} o.switchKey          the module's own switch
 * @param {() => boolean} [o.isLocked]  Face Lock / signed out. Missing or throwing counts as locked.
 * @param {() => number} o.now
 */
function createWriteGate({ getConfig, switchKey, isLocked, now }) {
  let stoppedAt = null;

  const on = () => {
    try { return typeof getConfig === 'function' && getConfig(MASTER_SWITCH) === true && getConfig(switchKey) === true; } catch { return false; }
  };
  const locked = () => {
    try { return typeof isLocked !== 'function' || Boolean(isLocked()); } catch { return true; }
  };
  const resting = () => stoppedAt != null && now() - stoppedAt < STOP_REST_MS;

  /**
   * null when a record may be written, else why not: 'off' | 'locked' | 'stopped'.
   * Off is asked first and alone: while off, not even the lock is looked at.
   */
  function refusal() {
    if (!on()) return 'off';
    if (locked()) return 'locked';
    if (resting()) return 'stopped';
    return null;
  }

  /** The emergency stop was pressed: nothing is written for STOP_REST_MS. Off: nothing happens. */
  function emergencyStop() {
    if (!on()) return false;
    stoppedAt = now();
    return true;
  }

  /**
   * null when `table` has room for one more row, else why not: 'rate_limited' when it already got
   * MAX_PER_HOUR rows in the last hour, or the store's own reason ('off', 'no_database', 'error').
   * Counted from the table, so the limit holds across an app restart. A count that cannot be read
   * is 'error': a broken store must not become an unlimited writer.
   */
  function noRoom(store, table) {
    let recent;
    try { recent = store.list(table, { since: now() - HOUR_MS, limit: 1, system: true }); } catch { return 'error'; }
    if (!recent || recent.ok !== true) return recent && typeof recent.reason === 'string' ? recent.reason : 'error';
    if (!Number.isFinite(recent.total)) return 'error';
    return recent.total < MAX_PER_HOUR ? null : 'rate_limited';
  }

  return { on, refusal, emergencyStop, noRoom, resting };
}

/** Skips counted by reason, for a status line. Only numbers. */
function createTally() {
  const skipped = {};
  let written = 0;
  return {
    skip(reason) { const key = String(reason || 'error').slice(0, 40); skipped[key] = (skipped[key] || 0) + 1; },
    wrote() { written += 1; },
    read: () => ({ written, skipped: { ...skipped } }),
  };
}

/** A set of ids that forgets its oldest entries. */
function createRecent(max = 200) {
  const ids = new Map();
  return {
    has: (id) => ids.has(id),
    get: (id) => ids.get(id),
    set(id, value = true) {
      ids.delete(id);
      ids.set(id, value);
      if (ids.size > max) ids.delete(ids.keys().next().value);
    },
    delete: (id) => ids.delete(id),
    clear: () => ids.clear(),
  };
}

module.exports = {
  HOUR_MS, MAX_PER_HOUR, STOP_REST_MS, OBJECTIVE_MAX, NOTE_MAX, STEP_MAX, LABEL_MAX,
  ENGINE_GONE_REASON, WORDS_NOT_KEPT,
  count, slug, toolName, taskId, taskOfCid, engineGone, wordsKept, text: cleanText, createWriteGate, createTally, createRecent,
};

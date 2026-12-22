'use strict';
/**
 * Self-awareness SW-07 (docs/SELF_AWARENESS_PLAN.md): reflection.
 *
 * After a significant piece of work one reflection is written from the record of what ran, never
 * from a model's memory of it. This first version is rules only (plan section 7, decision 2): no
 * model is called, here or anywhere this file reaches. Every sentence is a fixed sentence with
 * counts and names from the event in it.
 *
 *   onTask(task)   the engine's "task" event (voice-beta `taskSummary`): a background task or a
 *                  workflow that ended (done, failed, stopped, cancelled) gets one reflection. The
 *                  "stopped, engine_stopped" the app makes up when the engine process goes away is
 *                  not an end (the engine takes the task up again) and gets none.
 *   onRun(run)     the engine's "run" event (voice-beta runs.js `_onRun`): a turn gets one when it
 *                  failed, a tool failed, a step was refused, the effect of a step was not found
 *                  or not checked, or a claim of done work was held back. A turn where everything
 *                  ran is not reflected on. An effect that was "not checked" (verify_done.py
 *                  "asked": a command moved to the background, an app that was started) makes the
 *                  turn worth a reflection and is counted in the outcome; it is NOT a mistake.
 *   read({ role }) the reflections of the last days and the newest one that holds a mistake
 *   lastMistake({ role })  only that one: "what was your last significant mistake?"
 *   list({ role, ... })    rows, newest first
 *   emergencyStop()        the emergency stop was pressed: nothing is written for a while
 *
 * Where each answer comes from (the plan's table):
 *
 *   objective   the task's decision record when there is one (decisions.js), else the task's goal,
 *               redacted and cut to 200 characters. For a turn it is empty: what the user said in
 *               a turn is not kept, and it is not guessed from the tools that ran.
 *   actions     a task: its plan steps (each cut to 120 characters) with their state and check;
 *               a turn: the tools that ran, by name, with calls and failures. Never an argument,
 *               an output or the text of a page or file.
 *   outcome     the end state and the counts, as one fixed sentence
 *   achieved    by rule, below
 *   mistakes    failed and unverified steps; a failed tool with its error class (lessons.py's
 *               classes, sent by the engine); steps the gates refused; effects that were not
 *               found; claims held back; the class of why the task or the turn ended badly. A
 *               reason given in words is not kept: it is the engine's or a page's own text.
 *   remember    the failed tool and error class the engine's lesson store was given. Whether that
 *               store kept it is read from the injected `lessons` reader; without one it is null
 *               ("not_measured"), never "yes". Nothing is written to memory or to the lessons.
 *
 * "Achieved" (ACHIEVED in store.js), first rules, not measured:
 *   a task     all   every step that was not skipped is done AND was checked after it ran
 *              some  at least one step was checked after it ran
 *              none  no step is done, or it failed without any plan step
 *              unknown  steps are done but nothing checked them, or there were no steps
 *   a turn     counted in steps = tool calls that ran + calls the gates refused
 *              none  no step, or every step failed, was refused or its effect was not found
 *              unknown  nothing went wrong, and the effect of at least one step was not checked
 *              some  otherwise (a significant turn is never "all")
 *
 * One reflection per task id (store.js refuses a second one); a turn has no id of its own, so it
 * gets "turn-<time>-<n>". A reflection never causes another: nothing here emits a task or a run,
 * and an event that arrives while one is being written is dropped. At most 20 an hour.
 *
 * Off unless "self.enabled" and "self.reflection.enabled" are both true (and the storage switch,
 * which store.js checks): then no event is looked at and nothing is written. Nothing is written
 * while the app is locked or resting after an emergency stop. This file only writes records
 * through store.js: it runs no command and changes no setting, permission, key, rule, skill or code.
 *
 * People: read by the Owner and Admins only (read-guard.js). Whose task or turn it was does not
 * reach the app today, so a row belongs to the device (profile '') unless `profileFor` names the
 * person. Until it does, a task's words (its goal, its plan steps) are kept only when `keepWords`
 * says so: while People is on, only when the person here is the Owner or an Admin. Otherwise a
 * step is kept as "step 3" and the objective as a fixed sentence.
 *
 * These records are read back to the brain (index.js `forEngine`). The engine treats that read as
 * outside content (taint.py `SELF_RECORDS`): a goal or a plan step may have been written after a
 * web page was read.
 */

const { gate, redactor, warn } = require('./read-guard');
const {
  OBJECTIVE_MAX, STEP_MAX, count, slug, toolName, taskId, engineGone, wordsKept, text, createWriteGate, createTally, createRecent,
} = require('./record-guard');

const SWITCH = 'self.reflection.enabled';
const TABLE = 'self_reflections';
const TASK_FINAL = Object.freeze(['done', 'failed', 'cancelled', 'stopped']);
const START_KINDS = Object.freeze(['task_start', 'workflow_start']);
const RUN_STATUSES = Object.freeze(['completed', 'failed', 'stopped']); // voice-beta shared.js RUN_STATUSES
const CHECK_NAMES = Object.freeze(['seen', 'receipt', 'asked', 'missing']); // verify_done.py

// First values, not measured.
const STEPS_KEPT = 30;
const TOOLS_KEPT = 20;
const FAILS_KEPT = 10;
const READ_DAYS = 7;
const READ_ROWS = 500;
const RECENT_SHOWN = 10;
const MISTAKE_LOOKBACK = 200; // how many of the newest reflections are searched for the last mistake
const DAY_MS = 24 * 60 * 60 * 1000;

const fail = (at, reason, extra) => ({ at, ok: false, reason, ...extra });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * @param {object} o
 * @param {(key: string) => any} o.getConfig
 * @param {() => ({ enabled: boolean })} o.people     People on or off (for reads)
 * @param {object} o.store                            self/store.js
 * @param {() => boolean} o.isLocked
 * @param {() => ({ ok?: boolean, lessons?: Array<{ tool: string, kind: string }> })} [o.lessons]
 *        lessons-store.js `list()`: to say whether a failure's lesson is kept. Optional.
 * @param {(info: { source: string, taskId: string|null }) => string|null} [o.profileFor]
 * @param {() => boolean} [o.keepWords]  may a task's words be kept now? (record-guard.js `wordsKept`)
 * @param {(table: string, id: number) => void} [o.onWritten]  a reflection was written (for the page). It must not feed events back in.
 * @param {(text: string) => string} [o.redact]
 * @param {() => number} [o.now]
 * @param {{ warn?: Function }} [o.log]
 */
function createReflection({ getConfig, people, store, isLocked, lessons = null, profileFor = null, keepWords = null, onWritten = null, redact, now = () => Date.now(), log = null } = {}) {
  const scrub = redactor(redact);
  const clean = (value, max) => text(scrub, value, max);
  const writeGate = createWriteGate({ getConfig, switchKey: SWITCH, isLocked, now });
  const tally = createTally();
  const reflected = createRecent(); // task ids that have their reflection
  let writing = false;
  let turns = 0;

  const skip = (at, reason, extra) => { tally.skip(reason); return fail(at, reason, extra); };

  function profileOf(source, task) {
    if (typeof profileFor !== 'function') return '';
    try {
      const id = profileFor({ source, taskId: task || null });
      return typeof id === 'string' && id && id.length <= 128 ? id : '';
    } catch (err) {
      warn(log, `[Self] reflection: the person could not be read (${err && err.code ? err.code : 'error'})`);
      return '';
    }
  }

  /** One reflection. Never throws. An event that comes while one is written is dropped, not queued. */
  function write(record) {
    const at = now();
    if (!store || typeof store.insertReflection !== 'function') return skip(at, 'error');
    if (writing) return skip(at, 'busy');
    writing = true;
    try {
      const full = writeGate.noRoom(store, TABLE);
      if (full) return skip(at, full);
      const done = store.insertReflection(record);
      if (!done || done.ok !== true) {
        if (done && done.reason === 'duplicate') { reflected.set(record.taskId); return fail(at, 'duplicate', { id: done.id }); }
        return skip(at, (done && done.reason) || 'error', done && done.errors ? { errors: done.errors } : undefined);
      }
      reflected.set(record.taskId);
      tally.wrote();
      if (typeof onWritten === 'function') { try { onWritten(TABLE, done.id); } catch { /* a listener changes nothing */ } }
      return { at, ok: true, id: done.id, taskId: record.taskId, achieved: record.achieved };
    } catch (err) {
      warn(log, `[Self] reflection: a record was not written (${err && err.code ? err.code : 'error'})`);
      return skip(at, 'error');
    } finally {
      writing = false;
    }
  }

  // ── a background task or a workflow ended ──────────────────────────────────

  /** The task's start decision (decisions.js), when one was recorded. Never throws. */
  function decisionOf(id) {
    try {
      const found = store.list('self_decisions', { taskId: id, order: 'asc', limit: 20, system: true });
      if (!found || found.ok !== true) return null;
      return found.rows.find((r) => START_KINDS.includes(r.kind)) || null;
    } catch { return null; }
  }

  function taskRecord(task, id) {
    const steps = (Array.isArray(task.steps) ? task.steps : []).filter((s) => s && typeof s === 'object').slice(0, STEPS_KEPT);
    const ran = steps.filter((s) => s.status !== 'skipped');
    const done = ran.filter((s) => s.status === 'done');
    const checked = done.filter((s) => s.check === 'seen');
    const failed = ran.filter((s) => s.status === 'failed');
    const unverified = ran.filter((s) => s.status === 'needs_verify');
    const words = wordsKept(keepWords);
    const stepText = (s) => (words ? clean(s.text, STEP_MAX) || 'a step with no text' : `step ${steps.indexOf(s) + 1}`);

    let achieved;
    if (!ran.length) achieved = task.status === 'failed' ? 'none' : 'unknown';
    else if (task.status === 'done' && checked.length === ran.length) achieved = 'all';
    else if (checked.length) achieved = 'some';
    else if (!done.length) achieved = 'none';
    else achieved = 'unknown';

    // Only a short class name is kept; a reason given in words is not.
    const reasonClass = slug(task.reason);
    const reasonInWords = !reasonClass && typeof task.reason === 'string' && task.reason.trim() !== '';
    const mistakes = [
      ...failed.map((s) => ({ kind: 'step_failed', step: stepText(s) })),
      ...unverified.map((s) => ({ kind: 'step_not_verified', step: stepText(s) })),
    ];
    if (task.status === 'failed') mistakes.push({ kind: 'task_failed', class: reasonClass || 'other' });
    // Stopped by a limit (time, rounds, tool calls) is a mistake of planning; stopped by the user is not one.
    if (task.status === 'stopped' && reasonClass && reasonClass.startsWith('budget_')) mistakes.push({ kind: 'ran_out', class: reasonClass });

    const decision = decisionOf(id);
    const rounds = count(task.rounds);
    const minutes = typeof task.minutes === 'number' && Number.isFinite(task.minutes) && task.minutes >= 0 ? task.minutes : null;
    const because = reasonClass || (reasonInWords ? 'the reason was given in words, which are not kept' : null);
    const stepsLine = ran.length
      ? `Of ${plural(ran.length, 'step')}: ${done.length} done, ${failed.length} failed, ${ran.length - done.length - failed.length} not finished; ${checked.length} checked after ${checked.length === 1 ? 'it' : 'they'} ran.`
      : 'No plan step was recorded.';
    const effort = rounds != null && minutes != null ? ` It took ${plural(rounds, 'round')} and ${minutes} minutes.` : '';
    const outcome = `The task ended as ${task.status}${because ? ` (${because})` : ''}. ${stepsLine}${effort}`;

    const verdict = {
      all: 'Every step was done and checked after it ran.',
      some: 'Some steps were checked after they ran, not all.',
      none: 'No step was finished.',
      unknown: ran.length ? 'Steps were reported done, and nothing checked them: whether the goal was reached is not known.' : 'There were no plan steps to compare, so whether the goal was reached is not known.',
    }[achieved];

    return {
      taskId: id,
      profileId: profileOf('task', id),
      decisionId: decision ? decision.id : undefined,
      objective: (decision && typeof decision.objective === 'string' && decision.objective) || (words ? clean(task.goal, OBJECTIVE_MAX) : null) || '',
      actions: steps.map((s) => ({ step: stepText(s), status: slug(s.status) || 'unknown', ...(s.check === 'seen' ? { check: 'seen' } : null) })),
      outcome,
      achieved,
      mistakes,
      remember: [],
      summary: `${verdict} ${mistakes.length ? `${plural(mistakes.length, 'mistake')} recorded.` : 'No mistake was recorded.'}`,
      summarySource: 'rules',
    };
  }

  /**
   * The engine's "task" event, as the app keeps it (voice-beta shared.js `taskSummary`).
   * @returns {{ at, ok: true, id, taskId, achieved } | { at, ok: false, reason }}
   */
  function onTask(task) {
    const at = now();
    const off = writeGate.refusal();
    if (off) return skip(at, off);
    const id = task && typeof task === 'object' ? taskId(task.id) : null;
    if (!id) return skip(at, 'invalid');
    if (!TASK_FINAL.includes(task.status)) return fail(at, 'not_significant');
    // The engine process went away: the app's own word, not an end the engine reported.
    if (engineGone(task)) return fail(at, 'not_significant');
    if (reflected.has(id)) return fail(at, 'duplicate');
    try {
      return write(taskRecord(task, id));
    } catch (err) {
      warn(log, `[Self] reflection: a task was not reflected on (${err && err.code ? err.code : 'error'})`);
      return skip(at, 'error');
    }
  }

  // ── a turn ended ───────────────────────────────────────────────────────────

  /** The engine's own facts of the run (shared.js `selfRunFacts`), or null when it sent none. */
  function runFacts(run) {
    const raw = run.self && typeof run.self === 'object' && !Array.isArray(run.self) ? run.self : null;
    if (!raw) return null;
    const src = raw.checks && typeof raw.checks === 'object' ? raw.checks : null;
    const checks = src ? Object.fromEntries(CHECK_NAMES.map((name) => [name, count(src[name])])) : null;
    const failKinds = (Array.isArray(raw.failKinds) ? raw.failKinds : []).slice(0, FAILS_KEPT)
      .map((f) => ({ tool: toolName(f && f.tool), class: slug(f && f.kind) }))
      .filter((f) => f.tool);
    return { checks: checks && CHECK_NAMES.every((name) => checks[name] != null) ? checks : null, failKinds, claimsHeld: count(raw.claimsHeld) };
  }

  /** Is the lesson for this tool and class in the lesson store? true | false | null (not measured). */
  function lessonKept(known, tool, cls) {
    if (!known || !cls) return null;
    return known.some((l) => l && typeof l.tool === 'string' && l.tool.toLowerCase() === tool.toLowerCase() && l.kind === cls);
  }

  function knownLessons() {
    if (typeof lessons !== 'function') return null;
    try {
      const got = lessons();
      return got && got.ok !== false && Array.isArray(got.lessons) ? got.lessons : null;
    } catch { return null; }
  }

  function runRecord(run, at) {
    const facts = runFacts(run);
    const calls = count(run.toolCalls) || 0;
    const errors = count(run.toolErrors) || 0;
    const refused = count(run.refused) || 0;
    const held = count(run.held) || 0;
    const checks = facts ? facts.checks : null;
    const missing = checks ? checks.missing : 0;
    const asked = checks ? checks.asked : 0;
    const claimsHeld = facts && facts.claimsHeld != null ? facts.claimsHeld : null;
    const significant = run.status === 'failed' || errors > 0 || refused > 0 || missing > 0 || asked > 0 || (claimsHeld || 0) > 0;
    if (!significant) return null;

    const tools = (Array.isArray(run.tools) ? run.tools : []).slice(0, TOOLS_KEPT)
      .map((t) => ({ tool: toolName(t && t.name), calls: count(t && t.calls), errors: count(t && t.errors) }))
      .filter((t) => t.tool);

    const mistakes = [];
    if (facts && facts.failKinds.length) {
      for (const f of facts.failKinds) mistakes.push({ kind: 'tool_failed', tool: f.tool, class: f.class || 'not_classified' });
    } else {
      // The engine sent no error class (self-awareness was off in the engine, or an older engine).
      for (const t of tools) if (t.errors) mistakes.push({ kind: 'tool_failed', tool: t.tool, times: t.errors, class: null, classReason: 'not_measured' });
    }
    if (refused) mistakes.push({ kind: 'step_refused', times: refused });
    if (missing) mistakes.push({ kind: 'effect_not_found', times: missing });
    // "asked" (verify_done.py): the call was accepted and its effect cannot be checked yet. It is
    // counted in the outcome below and is not a mistake.
    if (claimsHeld) mistakes.push({ kind: 'claim_held_back', times: claimsHeld });
    if (run.status === 'failed') mistakes.push({ kind: 'turn_failed', class: slug(run.errorKind) || 'unknown' });

    const known = knownLessons();
    const remember = (facts ? facts.failKinds : []).filter((f) => f.class)
      .map((f) => ({ kind: 'lesson', tool: f.tool, class: f.class, kept: lessonKept(known, f.tool, f.class), ...(known ? null : { keptReason: 'not_measured' }) }));

    const steps = calls + refused;
    const bad = errors + refused + missing;
    const wentWrong = run.status === 'failed' || bad > 0 || (claimsHeld || 0) > 0;
    const achieved = steps === 0 || bad >= steps ? 'none' : !wentWrong && asked > 0 ? 'unknown' : 'some';

    const status = RUN_STATUSES.includes(run.status) ? run.status : 'unknown';
    const checksLine = checks
      ? `Effects that were claimed: ${checks.seen} seen, ${checks.receipt} taken on the tool's word, ${checks.asked} not checked, ${checks.missing} not found.`
      : 'Whether the effects were there was not measured for this turn.';
    const outcome = `The turn ended as ${status}. ${plural(calls, 'tool call')} ran, ${errors} failed, ${refused} refused by the gates, ${held} held for the user's yes. ${checksLine}`;

    turns += 1;
    return {
      taskId: `turn-${at}-${turns}`,
      profileId: profileOf('run', null),
      objective: '', // what was said in a turn is not kept
      actions: tools,
      outcome,
      achieved,
      mistakes,
      remember,
      summary: `${achieved === 'none' ? 'Nothing in this turn went through.' : `${plural(Math.max(steps - bad, 0), 'step')} of ${steps} went through, by the tools' own results.`}${asked ? ` The effect of ${plural(asked, 'step')} was not checked.` : ''} ${mistakes.length ? `${plural(mistakes.length, 'mistake')} recorded.` : 'No mistake was recorded.'}`,
      summarySource: 'rules',
    };
  }

  /**
   * The engine's "run" event, as voice-beta hands it to `recordRun(run)`. With self-awareness on it
   * may carry `run.self` (the engine's checks, error classes and held claims).
   * @returns {{ at, ok: true, id, taskId, achieved } | { at, ok: false, reason }}
   */
  function onRun(run) {
    const at = now();
    const off = writeGate.refusal();
    if (off) return skip(at, off);
    if (!run || typeof run !== 'object' || Array.isArray(run)) return skip(at, 'invalid');
    try {
      const record = runRecord(run, at);
      if (!record) return fail(at, 'not_significant');
      return write(record);
    } catch (err) {
      warn(log, `[Self] reflection: a turn was not reflected on (${err && err.code ? err.code : 'error'})`);
      return skip(at, 'error');
    }
  }

  // ── reading ────────────────────────────────────────────────────────────────

  const short = (row) => ({
    id: row.id, ts: row.ts, taskId: row.taskId, decisionId: row.decisionId == null ? null : row.decisionId,
    objective: row.objective || null, outcome: row.outcome || null, achieved: row.achieved,
    mistakes: Array.isArray(row.mistakes) ? row.mistakes : null,
    remember: Array.isArray(row.remember) ? row.remember : null,
    summary: row.summary == null ? null : row.summary, summarySource: row.summarySource == null ? null : row.summarySource,
  });

  const hasMistake = (row) => Array.isArray(row.mistakes) && row.mistakes.length > 0;

  function allowed(role) {
    return gate({ getConfig, people, switchKey: SWITCH, role });
  }

  /**
   * The newest reflection that holds a mistake, or `found: false` when none of the newest
   * MISTAKE_LOOKBACK does. "No mistake recorded" is not "no mistake was made".
   */
  function lastMistake({ role } = {}) {
    const at = now();
    const refused = allowed(role);
    if (refused) return fail(at, refused);
    let found;
    try { found = store.list(TABLE, { limit: MISTAKE_LOOKBACK, system: true }); } catch { found = null; }
    if (!found || found.ok !== true) return fail(at, (found && found.reason) || 'error');
    const row = found.rows.find(hasMistake);
    return { at, ok: true, found: Boolean(row), searched: found.rows.length, reflection: row ? short(row) : null };
  }

  /** The reflections of the last `days` days: how many, by "achieved", the newest few, and the last mistake. */
  function read({ role, days = READ_DAYS, limit = RECENT_SHOWN } = {}) {
    const at = now();
    const refused = allowed(role);
    if (refused) return fail(at, refused);
    const span = Number.isFinite(days) && days >= 1 && days <= 180 ? Math.floor(days) : READ_DAYS;
    const shown = Number.isSafeInteger(limit) && limit >= 1 && limit <= 50 ? limit : RECENT_SHOWN;
    let found;
    try { found = store.list(TABLE, { since: at - span * DAY_MS, limit: READ_ROWS, system: true }); } catch { found = null; }
    if (!found || found.ok !== true) return fail(at, (found && found.reason) || 'error');
    const byAchieved = found.rows.reduce((out, row) => { out[row.achieved] = (out[row.achieved] || 0) + 1; return out; }, {});
    const mistake = lastMistake({ role });
    return {
      at,
      ok: true,
      days: span,
      total: found.total,
      counted: found.rows.length,
      partial: found.total > found.rows.length,
      byAchieved,
      withMistakes: found.rows.filter(hasMistake).length,
      recent: found.rows.slice(0, shown).map(short),
      lastMistake: mistake.ok ? mistake.reflection : null,
      ...(mistake.ok ? null : { lastMistakeReason: mistake.reason }),
    };
  }

  /** Rows, newest first. `taskId`, `achieved`, `limit`, `offset`, `since`, `until` as store.js `list`. */
  function list({ role, ...opts } = {}) {
    const at = now();
    const refused = allowed(role);
    if (refused) return fail(at, refused);
    try { return store.list(TABLE, { ...opts, system: true }); } catch { return fail(at, 'error'); }
  }

  /** The emergency stop: nothing is written for a while. */
  function emergencyStop() {
    return writeGate.emergencyStop();
  }

  /** Counts of this app run: written, and skipped by reason. No content. */
  const stats = () => ({ on: writeGate.on(), ...tally.read() });

  return { onTask, onRun, read, lastMistake, list, emergencyStop, stats };
}

module.exports = { createReflection, SWITCH };

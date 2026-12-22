'use strict';
/**
 * Self-awareness SW-06 (docs/SELF_AWARENESS_PLAN.md): decision records.
 *
 * A record is written for an important decision only, and only from an event the engine or the
 * app really sent. Nothing here asks a model, and nothing here makes up a reason: every field is
 * either copied from the event (redacted, shortened) or is a fixed sentence chosen by a rule.
 *
 *   onTask(task)             the engine's "task" event (voice-beta `taskSummary`):
 *                              first time it is running   -> 'task_start' or 'workflow_start'
 *                              done / failed / stopped / cancelled -> that record gets its result
 *                              (not the "stopped, engine_stopped" the app makes up when the engine
 *                              process goes away: the engine takes the task up again, so it is no end)
 *   onSecurity(kind, fields) the engine's "security" event (audit.py):
 *                              tool_denied, command_blocked -> 'risky_step', not run
 *                              approval                     -> 'risky_step', with the user's answer
 *   onFallback(fact)         the engine's "self_fact" event, kind "fallback" (self_state.py `fact`):
 *                              a brain failed and the next one was taken -> 'fallback_choice'
 *   read({ role, days })     the records of the last days, for the Self page's "Thinking" section
 *   list({ role, ... })      rows, newest first
 *   emergencyStop()          the emergency stop was pressed: nothing is written for a while
 *
 * What a record holds, and where each part comes from:
 *
 *   objective        the task's goal: at most 200 characters, redacted before it is cut. For a refused
 *                    tool only "Use the tool <name>": the command and the path the engine also sends
 *                    are not stored. For an approval only the KIND of step, as a fixed sentence
 *                    ("Ask before a shell command"): the question's own text is never stored. It
 *                    holds the command, the typed text, the goal or the prompt, which may be a
 *                    secret, and after outside content it is text the taint gate itself flagged.
 *                    The words of a failure (`reason` that is not a short class name) are not stored.
 *   facts            only what the event itself says, each with the event as its source
 *   assumptions      always empty: an event carries none, and none is invented
 *   unknowns         only what the event visibly lacks (no plan steps yet, no brain named)
 *   options          only where the code that decided really has two branches (an approval: run
 *                    or not; a fallback: the next brain or report the failure)
 *   confidence       low | medium | high by the fixed rules below, and the reason says which rule.
 *                    It is a label of how the decision was made, never the model's own feeling.
 *   rulesChecked     only the gates the event itself names (an approval, the taint gate, a skill's
 *                    permissions, the command rules). A refusal whose event names no gate lists none.
 *   result           added afterwards, once: seen | receipt | failed | stopped | not_run. A record
 *                    with no result means "no result was recorded", not "it went well".
 *
 * Confidence rules (first values, not measured):
 *   high    a refusal by a gate; the user's own answer to an approval; a workflow whose
 *           plan the user approved and that has plan steps
 *   low     a fallback (chosen after a failure, before the next brain answered); a start with two
 *           or more unknowns; an approval that could not be asked
 *   medium  everything else
 *
 * Off unless "self.enabled" and "self.decisions.enabled" are both true (and the storage switch,
 * which store.js checks): then no event is looked at and nothing is written. Nothing is written
 * while the app is locked or resting after an emergency stop, and at most 20 records an hour.
 * This file only writes records through store.js: it runs no command and changes no setting,
 * permission, key, rule, skill or code.
 *
 * People: the records are read by the Owner and Admins only (read-guard.js). Who started a task
 * does not reach the app today, so a row belongs to the device (profile '') unless `profileFor`
 * names the person. Until it does, a task's words (goal, deadline) are kept only when `keepWords`
 * says so: while People is on, only when the person here is the Owner or an Admin. Otherwise the
 * record is still written, with a fixed sentence in their place.
 *
 * These records are read back to the brain (index.js `forEngine`). The engine treats that read as
 * outside content (taint.py `SELF_RECORDS`): a goal or a refusal's reason may have been written
 * after a web page was read.
 */

const { gate, redactor, warn } = require('./read-guard');
const {
  OBJECTIVE_MAX, NOTE_MAX, LABEL_MAX, WORDS_NOT_KEPT, count, slug, toolName, taskId, taskOfCid, engineGone, wordsKept, text,
  createWriteGate, createTally, createRecent,
} = require('./record-guard');

const SWITCH = 'self.decisions.enabled';
const TABLE = 'self_decisions';
const START_KINDS = Object.freeze(['task_start', 'workflow_start']);
const TASK_FINAL = Object.freeze(['done', 'failed', 'cancelled', 'stopped']);
const SECURITY_KINDS = Object.freeze(['tool_denied', 'command_blocked', 'approval']);
// approval.py `outcome`. Anything else is not written: an answer that is not known is not guessed.
const APPROVAL_OUTCOMES = Object.freeze(['approved', 'declined', 'timeout', 'unreachable', 'error']);
const FALLBACK_WHERE = Object.freeze(['turn', 'task']);

const SOURCE = Object.freeze({ task: 'engine event "task"', security: 'engine event "security"', fact: 'engine event "self_fact"' });
const BY_RULE = 'Set by a fixed rule, not by the model: ';

/**
 * The kind of step an approval asked about, read from the fixed opening words the engine's taint
 * gate puts before the step (taint.py `summary` + `gated_action`). Only the kind is taken; what
 * follows the opening words (the command, the typed text, the goal, the prompt, the path) is never
 * read into a record. A question of another shape has no kind here.
 */
const WANTS = ' and now wants to ';
const APPROVAL_ACTIONS = Object.freeze([
  ['run: ', 'shell_command', 'a shell command'],
  ['start a background task: ', 'task_start', 'starting a background task'],
  ['give a running background task this instruction: ', 'task_note', 'a note to a running background task'],
  ['type on the screen: ', 'screen_typing', 'typing on the screen'],
  ['press keys on the screen: ', 'screen_keys', 'pressing keys on the screen'],
  ['schedule (', 'schedule', 'a scheduled prompt'],
  ['set pin ', 'board_pin', 'a pin write on a board'],
  ['write the note ', 'note_change', 'a change to a note'],
  ['add to the note ', 'note_change', 'a change to a note'],
  ['write the file ', 'file_change', 'a file change'],
  ['change the file ', 'file_change', 'a file change'],
  ['open the app ', 'app_start', 'opening an app'],
]);
function approvalAction(summary) {
  if (typeof summary !== 'string') return null;
  const at = summary.indexOf(WANTS);
  if (at < 0) return null;
  const rest = summary.slice(at + WANTS.length);
  const found = APPROVAL_ACTIONS.find(([opening]) => rest.startsWith(opening));
  return found ? { id: found[1], words: found[2] } : null;
}

// First values, not measured.
const READ_DAYS = 7;
const READ_ROWS = 500; // the most rows one read counts
const RECENT_SHOWN = 10;
const UNKNOWNS_SHOWN = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

const fail = (at, reason, extra) => ({ at, ok: false, reason, ...extra });

/**
 * @param {object} o
 * @param {(key: string) => any} o.getConfig
 * @param {() => ({ enabled: boolean })} o.people     People on or off (for reads)
 * @param {object} o.store                            self/store.js
 * @param {() => boolean} o.isLocked
 * @param {(info: { source: string, taskId: string|null }) => string|null} [o.profileFor]
 *        the People profile a record belongs to; missing or null = the device
 * @param {() => boolean} [o.keepWords]  may a task's words be kept now? (record-guard.js `wordsKept`)
 * @param {(tool: string) => 'low'|'medium'|'high'|null} [o.riskOf]  the rule table's rating of a tool, when the wiring has one
 * @param {(table: string, id: number) => void} [o.onWritten]  a record was written (for the page). It must not feed events back in.
 * @param {(text: string) => string} [o.redact]
 * @param {() => number} [o.now]
 * @param {{ warn?: Function }} [o.log]
 */
function createDecisions({ getConfig, people, store, isLocked, profileFor = null, keepWords = null, riskOf = null, onWritten = null, redact, now = () => Date.now(), log = null } = {}) {
  const scrub = redactor(redact);
  const clean = (value, max) => text(scrub, value, max);
  const writeGate = createWriteGate({ getConfig, switchKey: SWITCH, isLocked, now });
  const tally = createTally();
  const started = createRecent(); // task id -> row id of its start record
  const settled = createRecent(); // task ids whose start record got its result
  let writing = false;

  const skip = (at, reason, extra) => { tally.skip(reason); return fail(at, reason, extra); };

  function profileOf(source, task) {
    if (typeof profileFor !== 'function') return '';
    try {
      const id = profileFor({ source, taskId: task || null });
      return typeof id === 'string' && id && id.length <= 128 ? id : '';
    } catch (err) {
      warn(log, `[Self] decisions: the person could not be read (${err && err.code ? err.code : 'error'})`);
      return '';
    }
  }

  /** One record, and its result when it is known at once. Never throws. */
  function write(record, result = null) {
    const at = now();
    const why = writeGate.refusal();
    if (why) return skip(at, why);
    if (!store || typeof store.insertDecision !== 'function') return skip(at, 'error');
    if (writing) return skip(at, 'busy');
    writing = true;
    try {
      const full = writeGate.noRoom(store, TABLE);
      if (full) return skip(at, full);
      const done = store.insertDecision(record);
      if (!done || done.ok !== true) return skip(at, (done && done.reason) || 'error', done && done.errors ? { errors: done.errors } : undefined);
      let resultSet = null;
      if (result) {
        const set = store.setDecisionResult(done.id, result);
        resultSet = set && set.ok === true ? result.result : null;
      }
      tally.wrote();
      if (typeof onWritten === 'function') { try { onWritten(TABLE, done.id); } catch { /* a listener changes nothing */ } }
      return { at, ok: true, id: done.id, kind: record.kind, result: resultSet };
    } catch (err) {
      warn(log, `[Self] decisions: a record was not written (${err && err.code ? err.code : 'error'})`);
      return skip(at, 'error');
    } finally {
      writing = false;
    }
  }

  // ── a task or a workflow starts, and ends ──────────────────────────────────

  const stepsOf = (task) => (Array.isArray(task.steps) ? task.steps.filter((s) => s && typeof s === 'object') : []);

  function startRecord(task, id) {
    const isWorkflow = Boolean(task.workflow && typeof task.workflow === 'object');
    const approved = isWorkflow ? task.workflow.approved === true : null;
    const steps = stepsOf(task);
    const agent = clean(task.agent, LABEL_MAX);
    const brain = clean(task.brain, LABEL_MAX);
    const what = isWorkflow ? 'workflow' : 'background task';
    const words = wordsKept(keepWords);
    const goal = words ? clean(task.goal, OBJECTIVE_MAX) : null;
    const facts = [];
    const fact = (line) => facts.push({ text: line, source: SOURCE.task });
    if (agent) fact(`Agent: ${agent}`);
    if (brain) fact(`Brain: ${brain}`);
    if (['low', 'normal', 'high'].includes(task.priority)) fact(`Priority: ${task.priority}`);
    const deadline = words ? clean(task.deadline, 40) : null;
    if (deadline) fact(`Deadline: ${deadline}`);
    const rounds = count(task.maxRounds);
    const minutes = count(task.maxMinutes);
    if (rounds != null && minutes != null) fact(`Budget: at most ${rounds} rounds and ${minutes} minutes`);
    if (steps.length) fact(`The plan has ${steps.length} step${steps.length === 1 ? '' : 's'}`);
    if (isWorkflow) fact(approved ? 'The user approved the plan' : 'The user had not approved the plan when it started running');

    const unknowns = [];
    if (!steps.length) unknowns.push('No plan steps were recorded when it started');
    if (!brain) unknowns.push('Which brain runs it was not in the event');
    if (isWorkflow && !approved) unknowns.push('Whether the user approves the plan');

    let confidence = 'medium';
    let reason = 'a start with a plan or a named brain, and no check of the result yet.';
    if (isWorkflow && approved && steps.length) { confidence = 'high'; reason = 'the user approved the plan, and the plan has steps.'; } else if (unknowns.length >= 2) { confidence = 'low'; reason = `${unknowns.length} things were not known at the start.`; }

    return {
      kind: isWorkflow ? 'workflow_start' : 'task_start',
      taskId: id,
      profileId: profileOf('task', id),
      objective: goal || `A ${what} (its goal was ${words ? 'not in the event' : WORDS_NOT_KEPT})`,
      facts,
      unknowns,
      choice: `Start the ${what}${agent ? ` with the agent "${agent}"` : ''}${brain ? ` on ${brain}` : ''}`,
      confidence,
      confidenceReason: `${BY_RULE}${reason}`,
      rulesChecked: isWorkflow && approved ? ['workflow plan approval'] : [],
    };
  }

  /** The result of a task that ended, in the store's words. */
  function taskResult(task) {
    // Only a short class name is kept. A reason given in words is the engine's or a page's own text.
    const reason = slug(task.reason);
    const because = reason ? ` (${reason})` : typeof task.reason === 'string' && task.reason.trim() ? ' (the reason was given in words, which are not kept)' : '';
    if (task.status === 'failed') return { result: 'failed', detail: `The task failed${because}.` };
    if (task.status === 'cancelled') return { result: 'stopped', detail: 'The task was cancelled before it finished.' };
    if (task.status === 'stopped') return { result: 'stopped', detail: `The task was stopped before it finished${because}.` };
    const ran = stepsOf(task).filter((s) => s.status !== 'skipped');
    const seen = ran.filter((s) => s.status === 'done' && s.check === 'seen').length;
    if (ran.length && seen === ran.length) return { result: 'seen', detail: `Every step (${ran.length}) was checked after it ran.` };
    // The engine's own word that it finished: a receipt, not a check of the result.
    return { result: 'receipt', detail: ran.length ? `The engine reported it finished; ${seen} of ${ran.length} steps were checked after they ran.` : 'The engine reported it finished; no step was recorded, so nothing was checked.' };
  }

  /** The start record of this task that still has no result, or null. */
  function openStart(id) {
    const found = store.list(TABLE, { taskId: id, order: 'asc', limit: 20, system: true });
    if (!found || found.ok !== true) return { error: (found && found.reason) || 'error' };
    const rows = found.rows.filter((r) => START_KINDS.includes(r.kind));
    return { any: rows.length > 0, row: rows.find((r) => r.result == null) || null };
  }

  /**
   * The engine's "task" event, as the app keeps it (voice-beta shared.js `taskSummary`).
   * @returns {{ at, ok: true, id, kind?, result? } | { at, ok: false, reason }}
   */
  function onTask(task) {
    const at = now();
    const off = writeGate.refusal();
    if (off) return skip(at, off);
    const id = task && typeof task === 'object' ? taskId(task.id) : null;
    if (!id) return skip(at, 'invalid');
    try {
      if (task.status === 'running') {
        if (started.has(id)) return fail(at, 'duplicate');
        const before = openStart(id);
        if (before.error) return skip(at, before.error);
        if (before.any) { started.set(id); return fail(at, 'duplicate'); }
        const done = write(startRecord(task, id));
        if (done.ok) started.set(id, done.id);
        return done;
      }
      if (TASK_FINAL.includes(task.status)) {
        // The engine process went away: the app's own word, not an end the engine reported.
        if (engineGone(task)) return fail(at, 'not_significant');
        if (settled.has(id)) return fail(at, 'duplicate');
        const open = openStart(id);
        if (open.error) return skip(at, open.error);
        if (!open.row) { settled.set(id); return fail(at, open.any ? 'duplicate' : 'no_decision'); }
        const result = taskResult(task);
        const set = store.setDecisionResult(open.row.id, result);
        if (!set || set.ok !== true) return skip(at, (set && set.reason) || 'error');
        settled.set(id);
        if (typeof onWritten === 'function') { try { onWritten(TABLE, open.row.id); } catch { /* a listener changes nothing */ } }
        return { at, ok: true, id: open.row.id, result: result.result };
      }
      return fail(at, 'not_significant');
    } catch (err) {
      warn(log, `[Self] decisions: a task event was not recorded (${err && err.code ? err.code : 'error'})`);
      return skip(at, 'error');
    }
  }

  // ── a step the gates stopped, or asked about ───────────────────────────────

  function riskFact(tool) {
    if (typeof riskOf !== 'function' || !tool) return null;
    try {
      const risk = riskOf(tool);
      return ['low', 'medium', 'high'].includes(risk) ? { text: `The rule table rates this kind of step ${risk} risk`, source: 'rule table' } : null;
    } catch { return null; }
  }

  function refusalRecord(kind, fields) {
    const tool = toolName(fields.tool);
    const reason = clean(fields.reason, NOTE_MAX);
    const skill = clean(fields.skill, LABEL_MAX);
    const task = taskOfCid(fields.cid);
    // "tool_denied" comes from several gates (the tool rules, a skill's permissions, the character's
    // tool limit, People's speaker rule, the launch tool). The event does not name the gate, so the
    // record does not either: it says what the event says, and lists only a gate the event shows.
    const facts = [{ text: reason ? `It was refused before it ran: ${reason}` : 'It was refused before it ran (the event gave no reason)', source: SOURCE.security }];
    const rated = riskFact(tool);
    if (rated) facts.push(rated);
    const rules = [];
    if (kind === 'command_blocked') rules.push('command rules');
    else if (skill) rules.push('skill permissions');
    return {
      kind: 'risky_step',
      taskId: task || undefined,
      profileId: profileOf('security', task),
      objective: tool ? `Use the tool ${tool}` : 'Use a tool (its name was not in the event)',
      facts,
      choice: kind === 'command_blocked' ? 'Not run: the command was blocked by the command rules' : 'Not run: refused before it ran',
      confidence: 'high',
      confidenceReason: `${BY_RULE}a refusal by a gate does not depend on the model.`,
      ...(rules.length ? null : { unknowns: ['Which gate refused it was not in the event'] }),
      rulesChecked: rules,
    };
  }

  const APPROVAL = Object.freeze({
    approved: { choice: 'Run it: the user approved', confidence: 'high', reason: "the user's own answer decided it.", result: null },
    declined: { choice: 'Not run: the user declined', confidence: 'high', reason: "the user's own answer decided it.", result: { result: 'not_run', detail: 'The user declined, so it did not run.' } },
    timeout: { choice: 'Not run: no answer came in time', confidence: 'high', reason: 'no answer in time always counts as no.', result: { result: 'not_run', detail: 'No answer came in time, so it did not run.' } },
    unreachable: { choice: 'Not run: the question could not be shown', confidence: 'low', reason: 'the user was never asked; it was refused because nobody could answer.', result: { result: 'not_run', detail: 'The question could not be shown, so it did not run.' } },
    error: { choice: 'Not run: asking failed', confidence: 'low', reason: 'the user was never asked; it was refused because asking failed.', result: { result: 'not_run', detail: 'Asking failed, so it did not run.' } },
  });

  function approvalRecord(fields) {
    const said = APPROVAL[fields.outcome];
    const task = taskOfCid(fields.cid);
    // Only the kind of step. The question's text is not read into the record (see the header).
    const action = approvalAction(fields.summary);
    const taint = clean(fields.taint, LABEL_MAX);
    const facts = [{ text: "The step needed the user's yes before it could run", source: SOURCE.security }];
    if (action) facts.push({ text: `Kind of step: ${action.id}`, source: SOURCE.security });
    if (taint) facts.push({ text: `It was asked because content from outside was read in the same turn (${taint})`, source: SOURCE.security });
    return {
      record: {
        kind: 'risky_step',
        taskId: task || undefined,
        profileId: profileOf('security', task),
        objective: action ? `Ask before ${action.words}` : 'Ask before a step (what kind of step is not kept)',
        facts,
        options: ['run it after a yes', 'do not run it'],
        choice: said.choice,
        confidence: said.confidence,
        confidenceReason: `${BY_RULE}${said.reason}`,
        rulesChecked: taint ? ['approval', 'taint gate'] : ['approval'],
      },
      result: said.result,
    };
  }

  /**
   * The engine's "security" event (audit.py), as voice-beta hands it to `onSecurity(kind, fields)`.
   * Only tool_denied, command_blocked and approval are looked at.
   */
  function onSecurity(kind, fields) {
    const at = now();
    const off = writeGate.refusal();
    if (off) return skip(at, off);
    if (!SECURITY_KINDS.includes(kind)) return fail(at, 'not_significant');
    const f = fields && typeof fields === 'object' && !Array.isArray(fields) ? fields : null;
    if (!f) return skip(at, 'invalid');
    try {
      if (kind === 'approval') {
        if (!APPROVAL_OUTCOMES.includes(f.outcome)) return skip(at, 'invalid');
        const { record, result } = approvalRecord(f);
        return write(record, result);
      }
      return write(refusalRecord(kind, f), { result: 'not_run', detail: 'It was refused before it ran.' });
    } catch (err) {
      warn(log, `[Self] decisions: a security event was not recorded (${err && err.code ? err.code : 'error'})`);
      return skip(at, 'error');
    }
  }

  // ── a brain failed and the next one was taken ──────────────────────────────

  /**
   * The engine's "self_fact" event, kind "fallback" (voice-beta shared.js `selfFact`):
   *   { kind: 'fallback', where: 'turn' | 'task', failed, using, reason, task? }
   */
  function onFallback(fact) {
    const at = now();
    const off = writeGate.refusal();
    if (off) return skip(at, off);
    const f = fact && typeof fact === 'object' && !Array.isArray(fact) ? fact : null;
    if (!f || f.kind !== 'fallback' || !FALLBACK_WHERE.includes(f.where)) return skip(at, 'invalid');
    const failed = clean(f.failed, LABEL_MAX);
    const using = clean(f.using, LABEL_MAX);
    // Without both names there is no choice to record.
    if (!failed || !using) return skip(at, 'invalid');
    const why = slug(f.reason);
    const task = f.where === 'task' ? taskId(f.task) : null;
    try {
      return write({
        kind: 'fallback_choice',
        taskId: task || undefined,
        profileId: profileOf('fallback', task),
        objective: f.where === 'task' ? 'Keep a background task going after its brain failed' : 'Answer the turn after the brain failed',
        facts: [{ text: `The brain "${failed}" failed${why ? ` (${why})` : ''}`, source: SOURCE.fact }],
        unknowns: ['Whether the next brain would answer was not known when it was chosen'],
        options: [`switch to "${using}"`, 'report the failure'],
        choice: `Switch to "${using}"`,
        confidence: 'low',
        confidenceReason: `${BY_RULE}it was chosen after a failure, before the next brain had answered.`,
        rulesChecked: ['brain ladder order'],
      });
    } catch (err) {
      warn(log, `[Self] decisions: a fallback was not recorded (${err && err.code ? err.code : 'error'})`);
      return skip(at, 'error');
    }
  }

  // ── reading ────────────────────────────────────────────────────────────────

  const short = (row) => ({
    id: row.id, ts: row.ts, kind: row.kind, taskId: row.taskId || null, objective: row.objective, choice: row.choice,
    confidence: row.confidence, confidenceReason: row.confidenceReason,
    facts: Array.isArray(row.facts) ? row.facts.length : null,
    unknowns: Array.isArray(row.unknowns) ? row.unknowns : null,
    rulesChecked: Array.isArray(row.rulesChecked) ? row.rulesChecked : null,
    // null = no result was recorded. It is not "fine" and it is not "failed".
    result: row.result == null ? null : row.result, resultDetail: row.resultDetail == null ? null : row.resultDetail,
  });

  /**
   * The records of the last `days` days: how many, by kind, by confidence and by result, the open
   * unknowns, and the newest few. `partial: true` when there were more rows than one read counts.
   */
  function read({ role, days = READ_DAYS, limit = RECENT_SHOWN } = {}) {
    const at = now();
    const refused = gate({ getConfig, people, switchKey: SWITCH, role });
    if (refused) return fail(at, refused);
    const span = Number.isFinite(days) && days >= 1 && days <= 180 ? Math.floor(days) : READ_DAYS;
    const shown = Number.isSafeInteger(limit) && limit >= 1 && limit <= 50 ? limit : RECENT_SHOWN;
    let found;
    try { found = store.list(TABLE, { since: at - span * DAY_MS, limit: READ_ROWS, system: true }); } catch { found = null; }
    if (!found || found.ok !== true) return fail(at, (found && found.reason) || 'error');
    const tallyOf = (pick) => found.rows.reduce((out, row) => { const key = pick(row); out[key] = (out[key] || 0) + 1; return out; }, {});
    const open = found.rows.filter((r) => r.result == null && Array.isArray(r.unknowns) && r.unknowns.length > 0);
    return {
      at,
      ok: true,
      days: span,
      total: found.total,
      counted: found.rows.length,
      partial: found.total > found.rows.length,
      byKind: tallyOf((r) => r.kind),
      byConfidence: tallyOf((r) => r.confidence),
      // 'none' = no result was recorded for the record.
      byResult: tallyOf((r) => (r.result == null ? 'none' : r.result)),
      openUnknowns: { records: open.length, items: open.slice(0, UNKNOWNS_SHOWN).map((r) => ({ id: r.id, objective: r.objective, unknowns: r.unknowns })) },
      recent: found.rows.slice(0, shown).map(short),
    };
  }

  /** Rows, newest first. `taskId`, `kind`, `result`, `limit`, `offset`, `since`, `until` as store.js `list`. */
  function list({ role, ...opts } = {}) {
    const at = now();
    const refused = gate({ getConfig, people, switchKey: SWITCH, role });
    if (refused) return fail(at, refused);
    try { return store.list(TABLE, { ...opts, system: true }); } catch { return fail(at, 'error'); }
  }

  /** The emergency stop: nothing is written for a while. What is being written finishes. */
  function emergencyStop() {
    return writeGate.emergencyStop();
  }

  /** Counts of this app run: written, and skipped by reason. No content. */
  const stats = () => ({ on: writeGate.on(), ...tally.read() });

  return { onTask, onSecurity, onFallback, read, list, emergencyStop, stats };
}

module.exports = { createDecisions, SWITCH, START_KINDS, SECURITY_KINDS, APPROVAL_OUTCOMES, APPROVAL_ACTIONS, approvalAction };

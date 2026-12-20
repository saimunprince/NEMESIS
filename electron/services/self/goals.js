'use strict';
/**
 * Self-awareness SW-09 (docs/SELF_AWARENESS_PLAN.md): one read-only view of the work in hand.
 *
 * Seven sources, each read the way the app already reads it, each injected:
 *
 *   tasks        background tasks and workflows: the engine's task summaries (voice-beta
 *                `tasksCommand({ action: 'list' })`, shared.js `taskSummary`). A workflow is a task
 *                whose agent is "workflow" (tasks/workflow.py).
 *   todos        the to-do rows (local-data.js `rows('tasks')`; signed in, they live in the
 *                account and the main process cannot read them: the caller then gives no reader)
 *   commitments  memory `listCommitments()` (memory/commitments.js `viewOf`)
 *   followUps    memory `listIntentions({ status: 'open' })`; the rows with cue_type 'event' are the
 *                "how did it go?" questions (follow-ups.js)
 *   routines     routines.js `list()` (`publicRoutine`)
 *   reminders    voice-reminders.js `readReminders()` plus reminder-watch.js `kept()`
 *   contextReminders  context-reminders.js `list()`
 *
 * Every item has one state:
 *
 *   active               running now
 *   pending              waiting for its time, its turn or the user (the reason is in `waitsOn`)
 *   blocked              cannot go on, for exactly one of BLOCKED_REASONS
 *   done                 finished AND verified: every workflow step was checked after it ran
 *                        (verify_done.py "seen"), or a to-do whose row says the user ticked it
 *   finished_unverified  the source says finished, and nothing checked the result. It is never
 *                        shown as done. A ticked to-do is here too: the assistant's own tool can
 *                        tick one (manage_tasks), and the row does not record who did.
 *   failed               ended without finishing (failed, or stopped by a limit or the stop key)
 *   cancelled            the user ended it, or it lapsed
 *
 * The plan names five states. `finished_unverified` and `cancelled` are here because folding them
 * into "done" or "failed" would state something no record says.
 *
 * A source that could not be read is `{ ok: false, reason }` in `sources` and contributes no
 * items: the totals then say they are partial. Nothing is filled in.
 *
 * Off unless app config "self.enabled" and "self.goals.enabled" are both true: then no reader is
 * called. With People on, only the Owner and Admins get an answer (read-guard.js).
 *
 * Whose work it is ("a task's records belong to its person"):
 *   - Commitments and follow-ups come from memory, and every reader is called with
 *     `{ channel }`, the channel of the person asking. The caller hands in that person's own
 *     memory (the memory scope), so these two lists are the asking person's.
 *   - An item that carries a `profileId` of somebody else is left out and counted.
 *   - Tasks, workflows, to-dos, routines and reminders carry NO person today: the engine's task
 *     store and the app's lists keep none. They are lists of this device, and the view says so
 *     (`ownership`): `hiddenOtherPerson` is then null with the reason "not_measured", never 0,
 *     because nothing could be checked. They are shown to the Owner and to Admins, who are the
 *     only people who get this view at all (plan section 7, decision 6).
 * Read-only: nothing here changes a task, a setting, a rule, a key or a file.
 */

const { gate, notRead, cleanText, redactor, timed, failureReason, warn } = require('./read-guard');

const SWITCH = 'self.goals.enabled';
const STATES = Object.freeze(['active', 'pending', 'blocked', 'done', 'finished_unverified', 'failed', 'cancelled']);
// The four meanings the plan gives "blocked", and the engine's own fifth: a task that asked the
// user a question (ask_user) and waits for the answer.
const BLOCKED_REASONS = Object.freeze(['waiting_for_approval', 'waiting_for_unlock', 'step_failed', 'capability_missing', 'waiting_for_answer']);
const SOURCES = Object.freeze(['tasks', 'todos', 'commitments', 'followUps', 'routines', 'reminders', 'contextReminders']);
const ORDER = Object.fromEntries(['blocked', 'active', 'pending', 'failed', 'finished_unverified', 'done', 'cancelled'].map((s, i) => [s, i]));

const TITLE_MAX = 200;
const NOTE_MAX = 300;
const MAX_PER_SOURCE = 200;
// How long one source may take. First value, not measured.
const READ_TIMEOUT_MS = 5000;
const PRIORITIES = ['low', 'normal', 'high'];
// Read from the asking person's own memory (the caller's memory scope), so theirs by construction.
const PERSONAL_SOURCES = Object.freeze(['commitments', 'followUps']);
// The memory scope's refusals (identity/memory-scope.js): this person's memory may not be used now.
const PERSON_REFUSALS = Object.freeze(['unknown_person', 'no_consent', 'not_private', 'owner_only', 'prove_first']);
const OWNERSHIP_NOTE = 'Tasks, workflows, to-dos, routines and reminders are kept for this device, not per person: they may be anybody\'s who uses it.';

/** Seconds (the engine), ms, or a date text, as ms; null when it is none of them. */
function timeMs(v) {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v < 1e11 ? Math.round(v * 1000) : v;
  if (typeof v === 'string' && v.trim()) {
    const parsed = Date.parse(v);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** The list inside a reader's answer: the answer itself, or its first array under one of `keys`. */
function listOf(value, keys) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') for (const k of keys) if (Array.isArray(value[k])) return value[k];
  return null;
}

/**
 * @param {object} deps  every reader is optional; a missing one makes its source "not_measured".
 *        Each reader is called with `{ channel }`: 'typed' (the person at the screen) or 'voice'
 *        (the person speaking), so that a reader of personal data can pick the asking person's.
 * @param {(key: string) => unknown} deps.getConfig  app config; "self.enabled", "self.goals.enabled"
 * @param {() => { enabled: boolean } | null} deps.people  the identity service's status()
 * @param {() => any} [deps.tasks]        task summaries. Besides `taskSummary`'s fields a task may carry
 *        `steps[].check` (workflow.py: 'seen' when the step was checked after it ran),
 *        `workflow: { approved }` (true once the user approved the plan), `profileId`,
 *        `needs: string[]` (capability ids, for `deps.capability`)
 * @param {() => any} [deps.todos]        rows { id, title, status: 'open' | 'done', due_at, focus, completed_at, archived_at };
 *        `completed_by: 'user'` marks a tick the user made themself (no source writes it yet)
 * @param {() => any} [deps.commitments]  { ok, items: [{ id, uid, what, dueTs, due, nudged, by, createdAt }] }
 * @param {() => any} [deps.followUps]    { ok, items: intentions rows }; only cue_type 'event' is used
 * @param {() => any} [deps.routines]     { ok, routines: publicRoutine[] }
 * @param {() => any} [deps.reminders]    { ok, items: [{ id, cron, prompt, recurring, createdAt, kept? }] }
 * @param {() => any} [deps.contextReminders]  { ok, items: [{ id, kind, text, app?, createdAt, due? }] }
 * @param {() => boolean} [deps.isLocked]  Face Lock / signed out: a due follow-up is not asked while locked
 * @param {(id: string) => ({ available: boolean, reason?: string } | null)} [deps.capability]
 *        the capability registry (SW-05), asked only for the ids a task lists in `needs`
 * @param {(text: string) => string} [deps.redact]  default: ./redact.js
 * @param {() => number} [deps.now]
 * @param {number} [deps.timeoutMs]
 * @param {{ warn?: Function }} [deps.log]
 */
function createGoals(deps = {}) {
  const now = typeof deps.now === 'function' ? deps.now : Date.now;
  const redact = redactor(deps.redact);
  const timeoutMs = Number.isFinite(deps.timeoutMs) && deps.timeoutMs > 0 ? deps.timeoutMs : READ_TIMEOUT_MS;
  const text = (value, max = TITLE_MAX) => cleanText(redact, typeof value === 'number' ? String(value) : value, max);
  const blocked = (role) => gate({ getConfig: deps.getConfig, people: deps.people, switchKey: SWITCH, role });

  /** An item, with every field present (null when the source has none). */
  function item(source, kind, id, title, fields) {
    return {
      id: `${kind}:${text(id, 80)}`,
      source,
      kind,
      title: text(title),
      state: 'pending',
      verified: null, // true only with `verifiedBy`; null where "verified" has no meaning (not finished)
      verifiedBy: null,
      unverified: null, // why a finished item is not "done"
      priority: null,
      deadline: null, // ms
      waitsOn: null,
      blockedReason: null,
      nextStep: null,
      failure: null,
      updatedAt: null,
      profileId: null,
      ...fields,
    };
  }

  function lockedNow() {
    if (typeof deps.isLocked !== 'function') return null; // not known
    try { return Boolean(deps.isLocked()); } catch { return null; }
  }

  // ── tasks and workflows ───────────────────────────────────────────────────

  /** The first need the registry says is not available, as text; null when none (or nothing to ask). */
  function missingCapability(task) {
    if (typeof deps.capability !== 'function' || !Array.isArray(task.needs)) return null;
    for (const need of task.needs.slice(0, 20)) {
      const id = text(need, 80);
      if (!id) continue;
      let found;
      try { found = deps.capability(id); } catch { found = null; }
      if (found && found.available === false) return [id, text(found.reason, 120)].filter(Boolean).join(': ');
    }
    return null;
  }

  function taskItem(task) {
    const workflow = task.agent === 'workflow';
    const steps = Array.isArray(task.steps) ? task.steps.filter((s) => s && typeof s === 'object') : [];
    const stepText = (s) => text(s.text, 160);
    const out = item('tasks', workflow ? 'workflow' : 'task', task.id, task.goal, {
      priority: PRIORITIES.includes(task.priority) ? task.priority : null,
      deadline: timeMs(task.deadline),
      updatedAt: timeMs(task.updated),
      profileId: text(task.profileId, 80),
    });
    const started = steps.find((s) => s.status === 'started');
    const failedStep = steps.find((s) => s.status === 'failed');
    const toCheck = steps.find((s) => s.status === 'needs_verify');
    const upcoming = steps.find((s) => s.status === 'pending');
    const open = ['queued', 'running', 'paused', 'needs_input'].includes(task.status);
    const nextOf = () => (toCheck ? `check whether this already happened: ${stepText(toCheck) || 'a step'}` : stepText(started || upcoming || {}));

    if (open) {
      const lacking = missingCapability(task);
      // workflow.py: a workflow whose plan the user has not approved runs no step, whatever its
      // status. It is needs_input when first asked; asked again after a restart or a steer note it
      // stays queued (store.TRANSITIONS has no queued -> needs_input, _await_plan), and _advance
      // waits for the same yes while running. The engine says so with `workflow.approved: false`.
      const unapproved = workflow && task.status !== 'paused' && Boolean(task.workflow) && typeof task.workflow === 'object' && task.workflow.approved === false;
      if (unapproved || task.status === 'needs_input') {
        // A workflow becomes needs_input only for its plan. A background task gets there by asking
        // a question (ask_user).
        const plan = unapproved || (workflow && !(task.workflow && typeof task.workflow === 'object' && task.workflow.approved === true));
        out.state = 'blocked';
        out.blockedReason = plan ? 'waiting_for_approval' : 'waiting_for_answer';
        out.waitsOn = plan ? 'the user approving the plan' : text(task.question, NOTE_MAX) || 'the user answering a question';
        out.nextStep = nextOf();
      } else if (failedStep) {
        out.state = 'blocked';
        out.blockedReason = 'step_failed';
        out.waitsOn = stepText(failedStep);
        out.nextStep = nextOf();
      } else if (lacking) {
        out.state = 'blocked';
        out.blockedReason = 'capability_missing';
        out.waitsOn = lacking;
      } else if (task.status === 'running') {
        out.state = 'active';
        out.nextStep = nextOf();
      } else {
        out.state = 'pending';
        out.waitsOn = task.status === 'paused' ? 'being resumed' : 'its turn to run';
        out.nextStep = nextOf();
      }
      return out;
    }
    if (task.status === 'done') {
      const ran = steps.filter((s) => s.status === 'done');
      // workflow.py claims a step only when its effect was looked at afterwards (check "seen").
      const allSeen = workflow && ran.length > 0 && ran.every((s) => s.check === 'seen') && !steps.some((s) => s.status === 'failed' || s.status === 'needs_verify');
      if (allSeen) {
        out.state = 'done';
        out.verified = true;
        out.verifiedBy = 'steps_checked';
      } else {
        out.state = 'finished_unverified';
        out.verified = false;
        out.unverified = workflow ? (ran.some((s) => 'check' in s) ? 'steps_not_all_checked' : 'no_check_recorded') : 'no_check_recorded';
      }
      return out;
    }
    if (task.status === 'cancelled') {
      out.state = 'cancelled';
      return out;
    }
    // failed, or stopped by a limit / the emergency stop / the engine going away.
    out.state = 'failed';
    out.failure = text(task.reason, 120) || (task.status === 'stopped' ? 'stopped' : null);
    if (failedStep) out.waitsOn = stepText(failedStep);
    return out;
  }

  // ── the user's own lists ──────────────────────────────────────────────────

  function todoItem(row) {
    if (row.archived_at) return null;
    const done = row.status === 'done';
    // A tick is "done" only when the row says the user made it. The assistant's own tool can tick
    // a to-do too (manage_tasks), and a row without an author cannot tell the two apart: a tool's
    // own word is never a verified result.
    const byUser = done && (row.completed_by === 'user' || row.completedBy === 'user');
    return item('todos', 'todo', row.id, row.title, {
      state: !done ? 'pending' : byUser ? 'done' : 'finished_unverified',
      verified: !done ? null : byUser,
      verifiedBy: byUser ? 'user_marked' : null,
      unverified: done && !byUser ? 'author_not_recorded' : null,
      priority: row.focus === true ? 'focus' : null,
      deadline: timeMs(row.due_at),
      waitsOn: done ? null : 'the user',
      updatedAt: timeMs(row.completed_at),
      profileId: text(row.profileId, 80),
    });
  }

  function commitmentItem(row, at) {
    const due = timeMs(row.dueTs);
    return item('commitments', 'commitment', row.uid || row.id, row.what, {
      deadline: due,
      waitsOn: 'the user',
      nextStep: due == null ? null : due <= at ? (row.nudged ? null : 'one nudge, when nothing holds it') : 'one nudge when it is due',
      updatedAt: timeMs(row.createdAt),
      profileId: text(row.profileId, 80),
    });
  }

  function followUpItem(row, at, locked) {
    if (row.cue_type !== 'event') return null; // the 'time' rows are the commitments above
    const due = timeMs(row.due_ts);
    const out = item('followUps', 'follow_up', row.uid || row.id, row.what, {
      deadline: due,
      updatedAt: timeMs(row.last_surfaced_at) || timeMs(row.created_at),
      profileId: text(row.profileId, 80),
    });
    if (row.status === 'done') {
      // Closed by the user or by the digest; the row does not say which, so it is not "done".
      out.state = 'finished_unverified';
      out.verified = false;
      out.unverified = 'closed_without_check';
    } else if (row.status === 'dismissed' || row.status === 'expired') {
      out.state = 'cancelled';
    } else if (Number(row.surfaced_count) > 0) {
      out.waitsOn = 'the user saying how it went';
    } else if (due != null && due <= at && locked === true) {
      out.state = 'blocked';
      out.blockedReason = 'waiting_for_unlock';
      out.waitsOn = 'the app being unlocked';
      out.nextStep = 'ask once how it went';
    } else {
      out.waitsOn = due != null && due > at ? 'the event being over' : null;
      out.nextStep = 'ask once how it went';
    }
    return out;
  }

  function routineItem(r, at) {
    const out = item('routines', 'routine', r.id, r.name, {
      deadline: timeMs(r.nextAt),
      updatedAt: timeMs(r.lastRunAt),
      profileId: text(r.profileId, 80),
    });
    const rest = r.backoff && typeof r.backoff === 'object' && Number(r.backoff.until) > at ? r.backoff : null;
    if (r.running === true) {
      out.state = 'active';
    } else if (r.waiting === 'locked') {
      out.state = 'blocked';
      out.blockedReason = 'waiting_for_unlock';
      out.waitsOn = 'the app being unlocked';
      out.nextStep = 'run once after unlock';
    } else if (rest) {
      // routines.js circuit breaker: runs failed in a row, so it rests before trying again.
      out.state = 'blocked';
      out.blockedReason = 'step_failed';
      // The count is said only when the routine gave one: a missing count is not "0 failed runs".
      const failures = typeof rest.failures === 'number' && Number.isFinite(rest.failures) && rest.failures > 0 ? Math.floor(rest.failures) : null;
      out.waitsOn = failures == null ? 'a rest after failed runs' : `a rest after ${failures} failed ${failures === 1 ? 'run' : 'runs in a row'}`;
      out.deadline = Number(rest.until);
      out.failure = text(r.lastError, 120);
      out.nextStep = 'try again after the rest';
    } else if (r.done === true) {
      // A one-time routine that ran. Its own "ok" is a receipt, not a check of the result.
      if (r.lastStatus === 'error') {
        out.state = 'failed';
        out.failure = text(r.lastError, 120);
      } else {
        out.state = 'finished_unverified';
        out.verified = false;
        out.unverified = 'receipt_only';
      }
      out.deadline = null;
    } else if (r.paused === true) {
      out.waitsOn = 'being resumed';
      out.deadline = null;
    } else {
      out.waitsOn = 'its next time';
      out.nextStep = 'run at its next time';
      if (r.lastStatus === 'error') out.failure = text(r.lastError, 120);
    }
    return out;
  }

  function reminderItem(r) {
    return item('reminders', 'reminder', r.id, r.prompt, {
      waitsOn: 'its time',
      nextStep: text(r.cron, 80) ? `fire on schedule ${text(r.cron, 80)}${r.recurring === true ? ' (repeats)' : ''}` : null,
      updatedAt: timeMs(r.createdAt),
      profileId: text(r.profileId, 80),
    });
  }

  function contextReminderItem(r) {
    return item('contextReminders', 'context_reminder', r.id, r.text, {
      waitsOn: r.due === true ? 'a moment to say it' : text(r.app, 80) ? `the app ${text(r.app, 80)} coming to the front` : 'its moment',
      nextStep: 'say it once',
      updatedAt: timeMs(r.createdAt),
      profileId: text(r.profileId, 80),
    });
  }

  const SHAPES = {
    tasks: { keys: ['tasks', 'items'], make: (row) => taskItem(row) },
    todos: { keys: ['rows', 'items'], make: (row) => todoItem(row) },
    commitments: { keys: ['items'], make: (row, ctx) => commitmentItem(row, ctx.at) },
    followUps: { keys: ['items'], make: (row, ctx) => followUpItem(row, ctx.at, ctx.locked) },
    routines: { keys: ['routines', 'items'], make: (row, ctx) => routineItem(row, ctx.at) },
    reminders: { keys: ['items'], make: (row) => reminderItem(row) },
    contextReminders: { keys: ['items'], make: (row) => contextReminderItem(row) },
  };

  /** One source: its part and its items. Never throws. */
  async function readSource(name, ctx) {
    const at = now();
    const reader = deps[name];
    if (typeof reader !== 'function') return { part: notRead(at, 'not_measured'), items: [] };
    let answer;
    try {
      answer = await timed(() => reader({ channel: ctx.channel }), timeoutMs);
    } catch (err) {
      warn(deps.log, `[Self] goals: ${name} could not be read (${String(err && err.message).slice(0, 120)})`);
      return { part: notRead(at, failureReason(err)), items: [] };
    }
    if (answer && typeof answer === 'object' && !Array.isArray(answer) && answer.ok === false) {
      // The source's own "no": memory off or paused, the engine not running, and so on.
      const why = text(answer.reason || answer.code, 60);
      // 'not_measured': the caller has no way to read this source now (to-dos kept in the account).
      // 'not_allowed': the memory scope will not use this person's memory now (nobody recognised,
      // no consent, or somebody else may be here).
      const reason = why === 'off' || why === 'not_measured' ? why : PERSON_REFUSALS.includes(why) ? 'not_allowed' : 'error';
      return { part: { ...notRead(at, reason), ...(why ? { why } : null) }, items: [] };
    }
    const rows = listOf(answer, SHAPES[name].keys);
    if (!rows) return { part: notRead(at, 'error'), items: [] };
    const items = [];
    let skipped = 0;
    for (const row of rows.slice(0, MAX_PER_SOURCE)) {
      let made = null;
      try {
        if (row && typeof row === 'object' && row.id != null && text(row.id, 80)) made = SHAPES[name].make(row, ctx);
      } catch { made = null; }
      if (made && made.title) items.push(made);
      else skipped += 1;
    }
    return { part: { at, ok: true, count: items.length, ...(rows.length > MAX_PER_SOURCE ? { truncated: true } : null), ...(skipped ? { skipped } : null) }, items };
  }

  /**
   * Everything, most pressing first.
   * @param {{ role?: string, profileId?: string, channel?: 'typed' | 'voice' }} [opts]
   *        `profileId`: the asking person (People on); `channel`: where they ask, handed to every reader
   */
  async function view(opts = {}) {
    const at = now();
    const reason = blocked(opts && opts.role);
    if (reason) return { ...notRead(at, reason), sources: {}, items: [], totals: null };
    let peopleOn = false;
    try { peopleOn = Boolean(deps.people().enabled); } catch { peopleOn = true; }
    const me = text(opts && opts.profileId, 80);
    const ctx = { at, locked: lockedNow(), channel: opts && opts.channel === 'voice' ? 'voice' : 'typed' };
    const sources = {};
    const items = [];
    let hidden = 0;
    let unowned = 0; // items of the device-wide lists: no person recorded
    for (const name of SOURCES) {
      const got = await readSource(name, ctx);
      sources[name] = got.part;
      for (const it of got.items) {
        // The memory lists are the asking person's own by the way they were read (see the header).
        if (!it.profileId && !PERSONAL_SOURCES.includes(name)) unowned += 1;
        // People on: another person's item is not shown, whoever asks.
        if (peopleOn && it.profileId && it.profileId !== me) { hidden += 1; continue; }
        items.push(it);
      }
    }
    // "Nobody else's item was hidden" can be said only when every item said whose it is.
    const ownership = !peopleOn
      ? { checked: false, reason: 'off', deviceWide: null }
      : unowned > 0
        // `hiddenAtLeast`: the items that did name another person and were left out.
        ? { checked: false, reason: 'not_measured', deviceWide: unowned, hiddenAtLeast: hidden, note: OWNERSHIP_NOTE }
        : { checked: true, deviceWide: 0 };
    items.sort((a, b) => ORDER[a.state] - ORDER[b.state] || (a.deadline ?? Infinity) - (b.deadline ?? Infinity) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    const totals = Object.fromEntries(STATES.map((s) => [s, 0]));
    for (const it of items) totals[it.state] += 1;
    const unread = SOURCES.filter((name) => !sources[name].ok);
    return {
      at,
      ok: true,
      sources,
      // `partial`: a source was not read, so the totals are of what was read, not of everything.
      partial: unread.length > 0,
      unread,
      totals,
      // A number only when every item read carried its person; else null, and `ownership.reason`
      // says why ("off": People is off, there is no other person; "not_measured": see the header).
      hiddenOtherPerson: ownership.checked ? hidden : null,
      ownership,
      items,
    };
  }

  /**
   * The three questions of the `my_work` tool: what is being worked on, what is unfinished, what
   * stops it. Built from one view().
   * @param {{ role?: string, profileId?: string, limit?: number }} [opts]
   */
  async function brief(opts = {}) {
    const all = await view(opts);
    if (!all.ok) return { at: all.at, ok: false, reason: all.reason, workingOn: [], unfinished: [], blocked: [] };
    const limit = Math.max(1, Math.min(50, Number(opts && opts.limit) || 10));
    const short = (it) => ({ id: it.id, kind: it.kind, title: it.title, state: it.state, deadline: it.deadline, waitsOn: it.waitsOn, blockedReason: it.blockedReason, nextStep: it.nextStep });
    const of = (states) => all.items.filter((it) => states.includes(it.state));
    const unfinished = of(['blocked', 'active', 'pending']);
    return {
      at: all.at,
      ok: true,
      partial: all.partial,
      unread: all.unread,
      totals: all.totals,
      ownership: all.ownership,
      workingOn: of(['active']).slice(0, limit).map(short),
      unfinished: unfinished.slice(0, limit).map(short),
      unfinishedCount: unfinished.length,
      blocked: of(['blocked']).slice(0, limit).map(short),
      finishedUnverified: of(['finished_unverified']).slice(0, limit).map(short),
    };
  }

  return { view, brief };
}

module.exports = { createGoals, SWITCH, STATES, BLOCKED_REASONS, SOURCES };

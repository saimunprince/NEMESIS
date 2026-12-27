'use strict';
/**
 * One risk-based permission table (remediation plan S05; desktop agent plan T-047 and section 5).
 *
 * The table is data: for every kind of action (the People kinds, identity/roles.js ACTIONS, the
 * same names as the engine's identity_gate.py KINDS) a risk level and one effect per origin.
 * `decide(kind, ctx)` reads it; it is pure (no clock, no file, no state) and never throws.
 *
 *   kind     one of KINDS (talk, everyday, own_memory, change_files, delete_files, run_command, ...)
 *   ctx      { origin, taint, workflow, risk }
 *     origin   local_voice   the person at this PC, by voice
 *              local_typed   the person at this PC, typed or clicked in the app
 *              remote_phone  an enrolled phone (devices/, docs/DEVICE_PROTOCOL.md)
 *              background    a scheduled job or background task, nobody asked just now
 *              screen_only   the desktop screen gateway: a step the screen hands take inside screen
 *                            work, chosen from what the screen shows, no new words from a person
 *              (missing or unknown: the strictest effect of all origins for that kind)
 *     taint    none | screen (the turn read only the screen, taint.py "screen alone")
 *                   | untrusted (the turn read a web page, mail, a file, text read off the screen, ...)
 *              (missing: none; anything else: untrusted)
 *     workflow true when the call is a step of a planned workflow (engine tasks/)
 *     risk     the step's own risk, low | medium | high (a workflow step carries { kind, risk });
 *              it can raise the kind's risk, never lower it (unknown text counts as high)
 *
 * Answer (frozen): { effect, risk, dryRun, kind, origin, taint, workflow, notes }
 *   effect   allow | confirm (a yes on an approval surface) | prove (the person proves who they
 *            are, People) | deny
 *   dryRun   true for a medium or high risk workflow step (owner decision, 19 Dec 2026: dry-run on
 *            by default for medium and high risk workflows): "show the plan and wait for yes
 *            before doing". A denied step is never dry-run (it does not run at all).
 *   notes    why: row, taint, workflow_high, step_high, unknown_origin, unknown_taint, unknown_kind
 *
 * Rules on top of the rows:
 *   - taint: after untrusted content every kind except talk, everyday and own_memory is at least
 *     confirm (SA-02); after the screen alone, screen control is not (owner, 9 Dec 2026).
 *   - a workflow step of high risk is asked every time (at least confirm: plan section 5);
 *   - a call its caller marks risk high (e.g. typing with a shell in front, action_checks.py) is at
 *     least confirm, workflow or not.
 *
 * The rows are FIRST VALUES (19 Dec 2026), chosen from the plans' safe defaults, not from use:
 *   irreversible or sensitive kinds ask, anything remote asks for every kind but talk and everyday,
 *   harmless local stays fast, background jobs never touch the screen (owner decision), nobody
 *   reaches another person's data. One exception kept on purpose: a local run_command (a shell
 *   command not on the harmless list) is `allow`, the owner's decision of 3 Nov 2026 ("a clear
 *   order runs at once; only the never-list refuses"); taint, a workflow or a high step risk still
 *   make it ask.
 *
 * This table is added to the other gates (deny list, taint gate SA-02, upload approval SA-04,
 * approvals, People rules, local-only mode, device trust); it never replaces one. While
 * `safety.rules_mode` is 'log' (the default) it only writes down where it disagrees (audit.js);
 * 'enforce' takes the stricter of today's answer and the table's (`outcome`), so it can only
 * refuse more than today, never less.
 *
 * The engine reads the same data from jarvis-voice/jarvis_voice/rules_table.json (written by
 * tools/gen-rules-table.js from `toJSON()`; tests/node/safety-export.test.js fails when it is not in sync).
 */
const roles = require('../identity/roles');

const VERSION = 1;
const KINDS = Object.freeze([...roles.ACTIONS]);
const EFFECTS = Object.freeze([...roles.EFFECTS]);
const STRICTNESS = Object.freeze({ ...roles.STRICTNESS });
const ORIGINS = Object.freeze(['local_voice', 'local_typed', 'remote_phone', 'background', 'screen_only']);
const LOCAL_ORIGINS = Object.freeze(['local_voice', 'local_typed']);
const TAINTS = Object.freeze(['none', 'screen', 'untrusted']);
const RISKS = Object.freeze(['low', 'medium', 'high']);
const RISK_ORDER = Object.freeze({ low: 0, medium: 1, high: 2 });
const MODES = Object.freeze(['log', 'enforce']);

const row = (risk, local, remote, background, screen) => Object.freeze({
  risk,
  effects: Object.freeze({ local_voice: local, local_typed: local, remote_phone: remote, background, screen_only: screen }),
});

// kind: risk, then the effect for: the person at this PC (voice and typed), a phone, a background
// job, the screen gateway. First values (see the header).
const ROWS = Object.freeze({
  // row(risk, local voice and typed, remote phone, background, screen gateway)
  talk: row('low', 'allow', 'allow', 'allow', 'allow'),
  everyday: row('low', 'allow', 'allow', 'allow', 'allow'),
  own_memory: row('low', 'allow', 'confirm', 'allow', 'allow'),
  // Background jobs never touch the screen (owner decision, 19 Dec 2026).
  control_screen: row('low', 'allow', 'confirm', 'deny', 'allow'),
  change_files: row('medium', 'allow', 'confirm', 'confirm', 'confirm'),
  personal_accounts: row('medium', 'allow', 'confirm', 'confirm', 'confirm'),
  files_confidential: row('medium', 'confirm', 'prove', 'prove', 'confirm'),
  // Local allow: the owner's decision of 3 Nov 2026 (header).
  run_command: row('high', 'allow', 'confirm', 'confirm', 'confirm'),
  delete_files: row('high', 'confirm', 'prove', 'prove', 'confirm'),
  system_settings: row('high', 'confirm', 'prove', 'prove', 'confirm'),
  install_software: row('high', 'confirm', 'prove', 'prove', 'confirm'),
  remote_control: row('high', 'confirm', 'prove', 'prove', 'confirm'),
  payments: row('high', 'confirm', 'prove', 'deny', 'confirm'),
  privileged_command: row('high', 'confirm', 'deny', 'deny', 'prove'),
  credentials: row('high', 'confirm', 'deny', 'deny', 'prove'),
  change_permissions: row('high', 'prove', 'deny', 'deny', 'deny'),
  manage_people: row('high', 'prove', 'deny', 'deny', 'deny'),
  other_user_data: row('high', 'deny', 'deny', 'deny', 'deny'),
  // A pin write on a board on USB (docs/ARDUINO_SENSORS_PLAN.md A3, section 7 decision 2: it asks
  // every time, from anywhere; a routine step that writes a pin still asks). First values.
  device_control: row('high', 'confirm', 'confirm', 'confirm', 'confirm'),
});

/** Taint raises an effect to at least `atLeast`, except for the kinds in `unless` (SA-02; owner, 9 Dec 2026). */
const TAINT_RULES = Object.freeze({
  none: null,
  screen: Object.freeze({ atLeast: 'confirm', unless: Object.freeze(['talk', 'everyday', 'own_memory', 'control_screen']) }),
  untrusted: Object.freeze({ atLeast: 'confirm', unless: Object.freeze(['talk', 'everyday', 'own_memory']) }),
});

/** Workflow steps: which risks are dry-run first, and which are asked every time (plan section 5). */
const WORKFLOW = Object.freeze({ dryRunRisks: Object.freeze(['medium', 'high']), askEveryTimeRisk: 'high', askEveryTimeAtLeast: 'confirm' });
/** A call its caller marks high risk is at least this, workflow or not. */
const STEP_HIGH_AT_LEAST = 'confirm';

/**
 * Remote (phone) request kinds (devices/protocol.js KIND_PERMISSION) to table kinds.
 * `approve` with approved: true stands in for the person at the PC saying yes to an action the
 * engine is waiting on: remote_control. A "no" only refuses, so it is talk (`deviceKind`).
 * `character` changes which character (and so which tool limits) is in use: a setting.
 */
const DEVICE_KINDS = Object.freeze({
  session: 'talk', offer: 'talk', ice: 'talk', hangup: 'talk', chat: 'talk',
  character: 'system_settings',
  approve: 'remote_control',
  computer: 'remote_control',
  // The phone's own to-do list (as reminders of their own) and notes.
  todo: 'everyday',
  note: 'own_memory',
});

/** The device permission (devices/protocol.js PERMISSIONS) a phone needs to answer an approval. */
const DEVICE_APPROVE_PERMISSION = 'approve';

/** The engine's `identity_ask` origin (identity_gate.py) to a table origin. */
const ENGINE_ORIGINS = Object.freeze({ spoken: 'local_voice', typed: 'local_typed', scheduled: 'background' });

const isKind = (v) => KINDS.includes(v);
const isEffect = (v) => EFFECTS.includes(v);
const isOrigin = (v) => ORIGINS.includes(v);
const strictness = (e) => (Object.prototype.hasOwnProperty.call(STRICTNESS, e) ? STRICTNESS[e] : STRICTNESS.deny);
/** The stricter of two effects (an unknown effect counts as deny). */
const stricter = (a, b) => (strictness(a) >= strictness(b) ? (isEffect(a) ? a : 'deny') : (isEffect(b) ? b : 'deny'));
const higherRisk = (a, b) => (RISK_ORDER[a] >= RISK_ORDER[b] ? a : b);

function blank(v) {
  return v === undefined || v === null || v === '';
}

/** The table's answer for one kind. Never throws. */
function decide(kind, ctx = {}) {
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  const notes = [];
  const origin = isOrigin(c.origin) ? c.origin : null;
  if (!origin) notes.push('unknown_origin');
  let taint = 'none';
  if (!blank(c.taint)) {
    if (TAINTS.includes(c.taint)) taint = c.taint;
    else { taint = 'untrusted'; notes.push('unknown_taint'); }
  }
  const workflow = c.workflow === true;
  const stepRisk = blank(c.risk) ? null : (RISKS.includes(c.risk) ? c.risk : 'high');

  if (!isKind(kind)) {
    return Object.freeze({
      effect: 'deny', risk: 'high', dryRun: false, kind: typeof kind === 'string' ? kind.slice(0, 40) : '',
      origin: origin || 'unknown', taint, workflow, notes: Object.freeze([...notes, 'unknown_kind']),
    });
  }
  const r = ROWS[kind];
  let effect = origin ? r.effects[origin] : ORIGINS.map((o) => r.effects[o]).reduce(stricter);
  notes.push('row');

  const t = TAINT_RULES[taint];
  if (t && !t.unless.includes(kind) && strictness(t.atLeast) > strictness(effect)) {
    effect = t.atLeast;
    notes.push('taint');
  }
  const risk = stepRisk ? higherRisk(r.risk, stepRisk) : r.risk;
  if (workflow && risk === WORKFLOW.askEveryTimeRisk && strictness(WORKFLOW.askEveryTimeAtLeast) > strictness(effect)) {
    effect = WORKFLOW.askEveryTimeAtLeast;
    notes.push('workflow_high');
  }
  if (stepRisk === 'high' && strictness(STEP_HIGH_AT_LEAST) > strictness(effect)) {
    effect = STEP_HIGH_AT_LEAST;
    notes.push('step_high');
  }
  const dryRun = workflow && WORKFLOW.dryRunRisks.includes(risk) && effect !== 'deny';
  return Object.freeze({ effect, risk, dryRun, kind, origin: origin || 'unknown', taint, workflow, notes: Object.freeze(notes) });
}

/** The strictest answer over every kind a call touches (People's _judgeAll does the same). */
function decideAll(kinds, ctx = {}) {
  const list = [];
  for (const k of Array.isArray(kinds) ? kinds : [kinds]) {
    const one = typeof k === 'string' ? k.slice(0, 40) : '';
    if (!list.includes(one)) list.push(one);
    if (list.length >= 16) break;
  }
  if (!list.length) list.push('');
  let worst = null;
  let risk = 'low';
  let dry = false;
  for (const k of list) {
    const d = decide(k, ctx);
    if (!worst || strictness(d.effect) > strictness(worst.effect)) worst = d;
    risk = higherRisk(risk, d.risk);
    dry = dry || d.dryRun;
  }
  return Object.freeze({ ...worst, risk, dryRun: dry && worst.effect !== 'deny', kinds: Object.freeze(list) });
}

/** The table's answer against today's: 'same' | 'stricter' | 'looser' (the table's side), or 'unknown'. */
function compare(today, table) {
  if (!isEffect(today) || !isEffect(table)) return 'unknown';
  if (STRICTNESS[table] === STRICTNESS[today]) return 'same';
  return STRICTNESS[table] > STRICTNESS[today] ? 'stricter' : 'looser';
}

/**
 * What runs: in 'log' today's answer, unchanged; in 'enforce' the stricter of the two. Never looser
 * than today. An unknown `today` counts as deny here (the caller keeps its own answer anyway).
 */
function outcome(mode, today, table) {
  const t = isEffect(today) ? today : 'deny';
  return mode === 'enforce' ? stricter(t, isEffect(table) ? table : t) : t;
}

/** True only in 'enforce' when the table is stricter than today's answer. */
function refusesMore(mode, today, table) {
  return mode === 'enforce' && compare(today, table) === 'stricter';
}

/** The table kind of a checked phone request (devices/protocol.js kinds). Unknown → '' (deny). */
function deviceKind(kind, body) {
  if (kind === 'approve' && !(body && body.approved === true)) return 'talk';
  return Object.prototype.hasOwnProperty.call(DEVICE_KINDS, kind) ? DEVICE_KINDS[kind] : '';
}

/**
 * What main does today with a checked phone request, in the table's words. A "yes" to an approval
 * is only answered for a request the device gate passed (devices/registry.js verify: an enrolled,
 * unrevoked device of this account, its signature, counter, time and session) from a device that
 * holds the `approve` permission. That signed request is the proof the table asks of a phone for
 * remote_control, so today's answer is 'prove', not 'allow', and 'enforce' does not refuse it.
 * Without both facts from the gate the caller's own word stands (and 'enforce' refuses the yes).
 */
function deviceToday(kind, body, device, today = 'allow') {
  const yes = kind === 'approve' && Boolean(body) && body.approved === true;
  const proved = Boolean(device) && device.verified === true && Array.isArray(device.permissions) && device.permissions.includes(DEVICE_APPROVE_PERMISSION);
  return yes && proved && today === 'allow' ? 'prove' : today;
}

/** The table as plain data, for the engine (jarvis-voice/jarvis_voice/rules_table.json). */
function toJSON() {
  const rows = {};
  for (const k of KINDS) rows[k] = { risk: ROWS[k].risk, effects: { ...ROWS[k].effects } };
  return {
    version: VERSION,
    about: 'One risk-based permission table (S05 / T-047). Written by tools/gen-rules-table.js from electron/services/safety/rules.js: do not edit by hand.',
    kinds: [...KINDS],
    origins: [...ORIGINS],
    taints: [...TAINTS],
    risks: [...RISKS],
    effects: [...EFFECTS],
    strictness: { ...STRICTNESS },
    rows,
    taint_rules: {
      screen: { at_least: TAINT_RULES.screen.atLeast, unless: [...TAINT_RULES.screen.unless] },
      untrusted: { at_least: TAINT_RULES.untrusted.atLeast, unless: [...TAINT_RULES.untrusted.unless] },
    },
    workflow: { dry_run_risks: [...WORKFLOW.dryRunRisks], ask_every_time_risk: WORKFLOW.askEveryTimeRisk, ask_every_time_at_least: WORKFLOW.askEveryTimeAtLeast },
    step_high_at_least: STEP_HIGH_AT_LEAST,
    unknown: { kind: 'deny', origin: 'strictest_of_all_origins', taint: 'untrusted', risk: 'high' },
  };
}

module.exports = {
  VERSION, KINDS, EFFECTS, STRICTNESS, ORIGINS, LOCAL_ORIGINS, TAINTS, RISKS, RISK_ORDER, MODES,
  ROWS, TAINT_RULES, WORKFLOW, STEP_HIGH_AT_LEAST, DEVICE_KINDS, ENGINE_ORIGINS,
  isKind, isEffect, isOrigin, stricter,
  decide, decideAll, compare, outcome, refusesMore, deviceKind, deviceToday, DEVICE_APPROVE_PERMISSION, toJSON,
};

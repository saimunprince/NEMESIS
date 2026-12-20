'use strict';
// ═══════════════════════════════════════════════════════════════
//  Overlay marks — what the HUD draws around one screen action, from real engine events only
//
//  The engine's screen tools (jarvis-voice/jarvis_voice/screen.py) send, per action:
//    target   right before the action's checks: where the input aims (desktop real pixels)
//    check    one check's outcome (action_checks.CheckRecord.event); ok false = refused
//    acted    the input ran
//  voice-beta/screen.js hands them on as `screen_mark` events; computer-overlay.js keeps the
//  marks with this reducer and sends them to the HUD process (`{"cmd":"marks"}`,
//  jarvis-computer/overlay_hud.py), which draws a box, a ripple and a refusal marker.
//
//  Nothing is drawn unless an event says so: no event = no box; a refusal shows only from a
//  check with ok === false; a ripple only from `acted` (and only for a pointer input that had a
//  target). A check that could not run (ok null) is not a refusal and draws nothing.
//
//  Pure: no I/O, no timers. Times come in as `now`; the HUD fades marks by their own clock.
//
//  Roamies plan R4 ("Show me how", jarvis-voice walkthrough.py) adds one kind, additive only:
//    ring     one step of a guided walkthrough: a ring round the control (rect) and a card with the
//             step, or the card alone when the control was not found (rect null). From the engine's
//             `guide` event only (cleanRing); it never sends input. A screen run's `clear` leaves it;
//             `ring_clear` takes it down. marksForHud carries `ring` only while there is one.
// ═══════════════════════════════════════════════════════════════

// The engine's input tools that press a mouse button at a place (screen.py CLICKS, click_element,
// left_click_drag). Only these get a click ripple; a scroll or a pointer move has a target box only.
const CLICK_TOOLS = new Set(['left_click', 'right_click', 'double_click', 'triple_click', 'click_element', 'left_click_drag']);
// action_checks.CheckRecord.check values.
const CHECKS = new Set(['fresh', 'focus', 'password', 'refind', 'effect', 'stuck']);

const MAX_POINTS = 2;            // a drag has two (start, end); every other input one
const MAX_COORD = 100000;        // same bound as the "show me how" pointer
const REASON_CHARS = 120;
const MAX_PART = 10000;          // a type / key call sent in parts (screen.py _in_parts): far more parts than any call has
// R4 ring: the same limits as the engine (walkthrough.py) and the HUD (overlay_marks.py).
const RING_LABEL_CHARS = 60;
const RING_SAY_CHARS = 240;
const RING_MAX_STEPS = 99;

function cleanText(value, max) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanPoints(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const p of raw.slice(0, MAX_POINTS)) {
    const x = Math.round(Number(Array.isArray(p) ? p[0] : p?.x));
    const y = Math.round(Number(Array.isArray(p) ? p[1] : p?.y));
    if (Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) <= MAX_COORD && Math.abs(y) <= MAX_COORD) out.push([x, y]);
  }
  return out;
}

/**
 * One engine screen event (phase target | acted | check) cut to the fields the overlay and the
 * page use. Anything else is dropped: a check's window title or program name never leaves here.
 * Returns null for a phase this file does not know.
 */
function cleanScreenMark(phase, message = {}) {
  const step = Number.isInteger(message.step) && message.step >= 0 ? message.step : 0;
  const tool = cleanText(message.tool, 40).replace(/[^a-z_]/gi, '');
  if (phase === 'target') return { phase, step, tool, points: cleanPoints(message.points) };
  if (phase === 'acted') return { phase, step, tool };
  if (phase === 'check') {
    const check = CHECKS.has(message.check) ? message.check : 'other';
    const ok = message.ok === true ? true : message.ok === false ? false : null;
    const out = { phase, step, tool, check, ok, reason: ok === false ? cleanText(message.reason, REASON_CHARS) : '' };
    // `part`: the check ran before a later part of a type / key call (screen.py _check_part), so the
    // part(s) before it were already sent. Kept: a refusal there means "partly done", not "not done".
    if (Number.isInteger(message.part) && message.part >= 1 && message.part <= MAX_PART) out.part = message.part;
    return out;
  }
  return null;
}

/**
 * R4: one engine `guide` event (phase ring | missing) cut to what the HUD draws: the step's place
 * (rect [left, top, right, bottom] in real desktop pixels, or null when the control was not found),
 * its number, its label and the step in words. Returns null when there is nothing to draw.
 */
function cleanRing(message = {}) {
  const phase = message.phase;
  if (phase !== 'ring' && phase !== 'missing') return null;
  const label = cleanText(message.label, RING_LABEL_CHARS);
  if (!label) return null;
  const total = Number.isInteger(message.total) ? Math.min(Math.max(message.total, 1), RING_MAX_STEPS) : 1;
  const index = Number.isInteger(message.index) ? Math.min(Math.max(message.index, 0), total - 1) : 0;
  let rect = null;
  if (phase === 'ring' && Array.isArray(message.rect) && message.rect.length === 4) {
    const r = message.rect.map((v) => Math.round(Number(v)));
    if (r.every((v) => Number.isFinite(v) && Math.abs(v) <= MAX_COORD) && r[2] > r[0] && r[3] > r[1]) rect = r;
  }
  return { index, total, rect, label, say: cleanText(message.say, RING_SAY_CHARS) };
}

/** A refusal that came after part of the call was already sent (screen.py _PartDone). */
function isPartRefusal(ev) {
  return Boolean(ev) && ev.phase === 'check' && ev.ok === false && Number.isInteger(ev.part) && ev.part >= 1;
}

/**
 * No marks: nothing on screen. `seq` carries on across runs so a ripple / refusal id is never
 * reused. `active`: this run sent at least one engine mark (the HUD then draws only real ripples).
 */
function emptyMarks(seq = 0) {
  return { seq, active: false, target: null, ripple: null, refused: null };
}

/**
 * The step's result for the action timeline (the HUD's details panel, computer-overlay.js
 * `state.history`):
 *   running    target sent, the input is about to run
 *   ran        acted: the input ran
 *   refused    a check before the input said no: nothing was sent
 *   partly     a check before a LATER part of a type / key call said no: the earlier part(s) were sent
 *   no_change  it ran, then the screen did not change (effect) or made no progress (stuck)
 *   stopped    the run was stopped while the step was still running (resultOfStop)
 * `prior` is the step's current result (resultFor). "effect" / "stuck" mean "it ran, nothing
 * changed" only after the step really ran: screen.py also records "stuck" ("the screen never
 * settled") right after a refusal BEFORE the input, and that must not turn "refused" into
 * "no visible change". Null = this event says nothing new about the result.
 */
function resultOf(ev, prior = null) {
  if (!ev || ev.event !== 'screen_mark') return null;
  if (ev.phase === 'target' && ev.points && ev.points.length) return { result: 'running', reason: '' };
  if (ev.phase === 'acted') return { result: 'ran', reason: '' };
  if (ev.phase === 'check' && ev.ok === false) {
    if (ev.check === 'effect' || ev.check === 'stuck') return prior === 'ran' ? { result: 'no_change', reason: ev.reason || '' } : null;
    return { result: isPartRefusal(ev) ? 'partly' : 'refused', reason: ev.reason || '' };
  }
  return null;
}

/** One step's current result in the timeline rows, or null (no row, or no result yet). */
function resultFor(history, step) {
  if (!Array.isArray(history)) return null;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    if (history[i] && history[i].step === step) return typeof history[i].result === 'string' ? history[i].result : null;
  }
  return null;
}

/** History rows (oldest first) with one step's result set; a step with no row gets none (nothing invented). */
function withResult(history, step, res) {
  if (!res || !Array.isArray(history)) return history;
  let hit = false;
  const rows = history.map((row) => {
    if (row.step !== step) return row;
    hit = true;
    return { ...row, result: res.result, reason: res.reason };
  });
  return hit ? rows : history;
}

/**
 * Rows still marked "running" once nothing more will be reported for them: a new step began (the
 * input never said it ran: a HandsError, the user taking the mouse), or the run was stopped / ended.
 * `res` null drops the result (the row shows none, as a step the engine never reported on);
 * otherwise it is set (e.g. { result: 'stopped', reason: '' }). Same array back when nothing changed.
 */
function settleRunning(history, res = null) {
  if (!Array.isArray(history) || !history.some((row) => row && row.result === 'running')) return history;
  return history.map((row) => {
    if (!row || row.result !== 'running') return row;
    if (res) return { ...row, result: res.result, reason: res.reason || '' };
    const { result, reason, ...rest } = row;   // eslint-disable-line no-unused-vars
    return rest;
  });
}

/**
 * The next marks after one event. Events:
 *   { event: 'step', step }                     a new screen step: the last step's box goes
 *   { event: 'screen_mark', phase, step, ... }  cleanScreenMark output
 *   { event: 'clear' }                          the run ended or was stopped: everything goes
 * `seq` goes up whenever something to draw changed, so the HUD can tell a new ripple from the same one.
 */
function reduceMarks(marks, ev, now = 0) {
  const m = marks || emptyMarks();
  if (!ev || typeof ev !== 'object') return m;
  const seq = m.seq + 1;
  if (ev.event === 'ring') {
    // R4: a walkthrough's step (cleanRing output). `id` tells the HUD a new step from the same one.
    const ring = ev.ring && typeof ev.ring === 'object' && ev.ring.label ? ev.ring : null;
    if (!ring) return m;
    return { ...m, seq, ring: { ...ring, rect: ring.rect ? [...ring.rect] : null, id: seq, at: now } };
  }
  if (ev.event === 'ring_clear') return m.ring ? { ...m, seq, ring: null } : m;
  if (ev.event === 'clear') {
    if (!m.target && !m.ripple && !m.refused) return m;
    return { ...m, seq, target: null, ripple: null, refused: null };
  }
  if (ev.event === 'step') {
    // A new step: the previous step's box is no longer "about to run".
    return m.target ? { ...m, seq, target: null } : m;
  }
  if (ev.event !== 'screen_mark') return m;
  if (!m.active) return reduceMarks({ ...m, active: true }, ev, now);
  if (ev.phase === 'target') {
    if (!ev.points || !ev.points.length) return m;
    return {
      ...m, seq, refused: null,
      target: { step: ev.step, tool: ev.tool, points: ev.points.map((p) => [p[0], p[1]]), at: now },
    };
  }
  if (ev.phase === 'acted') {
    const target = m.target && m.target.step === ev.step ? m.target : null;
    // The ripple is where the button went down last: a drag ends on its second point.
    const point = target && CLICK_TOOLS.has(ev.tool) ? target.points[target.points.length - 1] : null;
    return {
      ...m, seq, target: null,
      // `id`: the HUD starts the ripple once per id (a later marks message repeats it).
      ripple: point ? { x: point[0], y: point[1], at: now, id: seq } : m.ripple,
    };
  }
  if (ev.phase === 'check') {
    // ok null = the check could not run: not a refusal, nothing drawn.
    if (ev.ok !== false) return m;
    // "effect" and "stuck" come after the input ran (the screen did not change): a timeline result
    // (resultOf), not a refusal of the input.
    if (ev.check === 'effect' || ev.check === 'stuck') return m;
    // A refusal before the input: drawn where this step's box was, with the engine's reason. A
    // refusal with no place (typing, a key press) has no marker; its timeline row says it. A refusal
    // after part of the call was sent gets no "not done" marker either: part of it was done.
    const target = m.target && m.target.step === ev.step ? m.target : null;
    if (!target || isPartRefusal(ev)) return { ...m, seq, target: null };
    const point = target.points[0];
    return { ...m, seq, target: null, refused: { check: ev.check, reason: ev.reason, x: point[0], y: point[1], at: now, id: seq } };
  }
  return m;
}

/** The marks as the HUD process gets them (`{"cmd":"marks","marks":...}`): plain JSON, times dropped. */
function marksForHud(marks) {
  const m = marks || emptyMarks();
  return {
    seq: m.seq,
    active: m.active === true,
    target: m.target ? { tool: m.target.tool, points: m.target.points } : null,
    ripple: m.ripple ? { id: m.ripple.id, x: m.ripple.x, y: m.ripple.y } : null,
    refused: m.refused ? { id: m.refused.id, check: m.refused.check, reason: m.refused.reason, x: m.refused.x, y: m.refused.y } : null,
    // R4: only while a walkthrough shows a step (the other fields stay exactly as they were).
    ...(m.ring ? { ring: { id: m.ring.id, index: m.ring.index, total: m.ring.total, rect: m.ring.rect, label: m.ring.label, say: m.ring.say } } : null),
  };
}

// ── Recording sign (R6 teach by showing) ──────────────────────────────────────
// While the user records a skill (services/teach/recorder.js) the HUD shows a red dot and a timer
// (overlay_hud.RecordingSign; rules in overlay_marks.py). Sent as {"cmd":"recording","recording":...}.

const MAX_RECORD_MS = 24 * 60 * 60 * 1000;

/** The recording as kept here: { since, steps } (since = when it started, epoch ms), or null. */
function cleanRecording(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const since = Number(raw.since);
  if (!Number.isFinite(since) || since <= 0) return null;
  const steps = Number.isInteger(raw.steps) && raw.steps >= 0 ? Math.min(raw.steps, 9999) : 0;
  return { since, steps };
}

/** The recording as the HUD gets it: { elapsed_ms, steps } (the HUD counts on with its own clock), or null. */
function recordingForHud(rec, now = Date.now()) {
  const r = cleanRecording(rec);
  if (!r) return null;
  return { elapsed_ms: Math.min(Math.max(0, Math.round(now - r.since)), MAX_RECORD_MS), steps: r.steps };
}

module.exports = {
  cleanScreenMark, emptyMarks, reduceMarks, marksForHud, resultOf, resultFor, withResult, settleRunning, isPartRefusal, CLICK_TOOLS,
  cleanRecording, recordingForHud,
  cleanRing,
};

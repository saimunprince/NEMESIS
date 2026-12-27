'use strict';
/**
 * The one rule table (S05 / T-047) where main already decides. See rules.js for the table and
 * audit.js for how a disagreement is written down.
 *
 *   configure({ file, record })   main.js, once: the mode file and the security log's record()
 *   mode()                        'log' | 'enforce' (safety.rules_mode; default 'log')
 *
 * The mode lives in `<userData>/safety-rules.json` as { "rules_mode": "log" | "enforce" } (not a
 * secret; read once at start; a leading UTF-8 BOM, as Windows PowerShell 5.1 writes, is accepted).
 * Missing, unreadable or any other value is 'log'. There is no 'off': the file can only make the
 * table stricter, never turn a gate off. When main gives the file, the mode in use is written once
 * to the console and to the security log (area 'safety_rules', point 'config', with what the file
 * held: missing | log | enforce | unreadable | other), so a switch that did not take is visible.
 *
 * Where it is consulted (each never throws, each keeps today's answer in 'log'):
 *   observeIpc(...)            People's ipc-gate (identity/ipc-gate.js), log-only in every mode
 *   observeEngineAsk(ask, a)   the engine's question before a tool call (identity_ask, answered by
 *                              People); returns the answer untouched, log-only in every mode. Only
 *                              asked while People is on (the engine asks nothing while it is off),
 *                              and main does not know the turn's taint here (logged as none).
 *                              A spoken ask while a phone call is open (below) is judged as
 *                              remote_phone, with via: 'phone_call' in the log entry.
 *   observeScreenCheck(m)      the engine's screen check event marked risk 'high' (a window that
 *                              runs commands in front of typing or keys), log-only in every mode
 *   observeBoardSet({origin})  a pin write on a board (boards/service.js), asked on the banner
 *                              every time; log-only in every mode
 *   checkDeviceRequest(...)    every checked phone request (main.js devices:verify); in 'enforce'
 *                              a request the table refuses more strictly than today is refused
 *                              with code 'rules_refused'.
 *
 * The phone call window. A call from the phone feeds the phone's microphone into the voice session
 * exactly like this PC's microphone (renderer remoteLink.ts), so the engine's identity_ask says
 * origin 'spoken' either way. Main is not told when the renderer starts or ends the call; what it
 * does see is every checked phone request. So: a checked `offer` opens the window (its callId), a
 * checked `hangup` from the phone with that callId closes it, a checked `ice` for it keeps it
 * fresh, and it closes on its own PHONE_CALL_MAX_MS after the last of those. This is an
 * approximation that leans strict: a call the desktop ended itself (locked, network, timeout,
 * revoked, no voice) is still counted as open until the phone hangs up or the time runs out, so
 * local speech in that time is judged as remote (stricter, written down only). Typed turns are
 * never counted as the phone's (the phone sends no typed text over this channel).
 */
const fs = require('fs');
const rules = require('./rules');
const { createRulesObserver } = require('./audit');

const FILE_NAME = 'safety-rules.json';
const REFUSED = 'rules_refused';
// First value (19 Dec 2026), not measured: how long after the last checked offer / ice of a call
// main still counts it as open when the phone never sent its hangup.
const PHONE_CALL_MAX_MS = 4 * 60 * 60 * 1000;

const state = { mode: 'log', record: null, file: '', now: () => Date.now() };
const phoneCall = { id: '', since: 0, last: 0 };
const observer = createRulesObserver({
  getMode: () => state.mode,
  record: (kind, fields) => (typeof state.record === 'function' ? state.record(kind, fields) : undefined),
});

/** What a settings file holds: { mode, held } with held missing | log | enforce | unreadable | other. */
function readModeFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    return { mode: 'log', held: err && err.code === 'ENOENT' ? 'missing' : 'unreadable' };
  }
  try {
    const value = JSON.parse(text.replace(/^﻿/, ''));
    const said = value && typeof value === 'object' && !Array.isArray(value) ? value.rules_mode : undefined;
    if (said === 'enforce') return { mode: 'enforce', held: 'enforce' };
    return { mode: 'log', held: said === 'log' ? 'log' : 'other' };
  } catch {
    return { mode: 'log', held: 'unreadable' };
  }
}

/**
 * main.js, once. `record(kind, fields)` is the security log's. Returns the mode in use.
 * With a `file`, the mode in use is announced once (console `log` and one security-log entry).
 */
function configure({ file = '', record = null, now = null, log = console } = {}) {
  state.file = typeof file === 'string' ? file : '';
  state.record = typeof record === 'function' ? record : null;
  state.now = typeof now === 'function' ? now : () => Date.now();
  const read = state.file ? readModeFile(state.file) : { mode: 'log', held: '' };
  state.mode = read.mode;
  observer.reset();
  closePhoneCall();
  if (state.file) {
    try {
      const odd = read.held === 'unreadable' || read.held === 'other';
      const line = `[Safety] rule table mode: ${state.mode} (${FILE_NAME}: ${read.held})`;
      if (odd && log && typeof log.warn === 'function') log.warn(`${line}; only {"rules_mode":"enforce"} enforces`);
      else if (log && typeof log.info === 'function') log.info(line);
    } catch { /* a broken console never changes the mode */ }
    try {
      if (state.record) state.record('risky_action', { area: 'safety_rules', point: 'config', mode: state.mode, held: read.held });
    } catch { /* a broken log never changes the mode */ }
  }
  return state.mode;
}

function closePhoneCall() {
  phoneCall.id = '';
  phoneCall.since = 0;
  phoneCall.last = 0;
}

/** Whether main counts a phone call as holding the voice now (see the header). */
function phoneCallOpen() {
  if (!phoneCall.id) return false;
  if (state.now() - phoneCall.last > PHONE_CALL_MAX_MS) {
    closePhoneCall();
    return false;
  }
  return true;
}

/** A checked phone request that went through: opens, refreshes or closes the call window. */
function notePhoneRequest(kind, body) {
  const callId = body && typeof body.callId === 'string' ? body.callId.slice(0, 80) : '';
  if (!callId) return;
  const t = state.now();
  if (kind === 'offer') {
    phoneCall.id = callId;
    phoneCall.since = t;
    phoneCall.last = t;
  } else if (kind === 'ice' && callId === phoneCall.id) {
    phoneCall.last = t;
  } else if (kind === 'hangup' && callId === phoneCall.id && body.from === 'phone') {
    closePhoneCall();
  }
}

/** Tests: the mode without a file. Anything but 'enforce' is 'log'. */
function setMode(mode) {
  state.mode = mode === 'enforce' ? 'enforce' : 'log';
  return state.mode;
}

const mode = () => state.mode;

/**
 * People's ipc-gate: what the channel does today, with the table's answer beside it. Log-only.
 *   answer: the identity service's { effect, mode } (mode 'enforce' = followed)
 *   ownYes: the channel asks the person for a yes of its own (a confirm dialog)
 */
function observeIpc({ action, channel, name, ownYes = false, answer } = {}) {
  try {
    const binding = answer && answer.mode === 'enforce' && rules.isEffect(answer.effect) ? answer.effect : 'allow';
    // Today: confirm without the channel's own yes is refused (confirm_needed); its own yes is a confirm.
    let today = binding;
    if (binding === 'confirm' && ownYes !== true) today = 'deny';
    else if (ownYes === true) today = rules.stricter(binding, 'confirm');
    observer.consult({
      point: 'ipc', kinds: [String(action || '')], origin: channel === 'voice' ? 'local_voice' : 'local_typed',
      taint: 'none', today, tool: String(name || ''), enforceable: false,
    });
  } catch { /* never part of the decision */ }
}

/**
 * The engine's identity_ask and People's answer to it (a value or a promise). Returns the answer
 * exactly as given; the table is only written down beside it.
 */
function observeEngineAsk(ask, given) {
  const look = (answer) => {
    try {
      const q = ask && typeof ask === 'object' ? ask : {};
      const kinds = Array.isArray(q.actions) && q.actions.length ? q.actions : [q.action];
      let origin = rules.ENGINE_ORIGINS[q.origin] || (q.channel === 'typed' ? 'local_typed' : 'local_voice');
      let via = '';
      // Spoken while a phone call holds the voice: the words came from the phone (see the header).
      if (origin === 'local_voice' && q.origin !== 'typed' && phoneCallOpen()) {
        origin = 'remote_phone';
        via = 'phone_call';
      }
      const today = answer && answer.mode === 'enforce' && rules.isEffect(answer.effect) ? answer.effect : 'allow';
      observer.consult({ point: 'engine_tool', kinds, origin, today, tool: String(q.tool || ''), enforceable: false, via });
    } catch { /* never part of the decision */ }
    return answer;
  };
  if (given && typeof given.then === 'function') return given.then(look);
  return look(given);
}

/**
 * The engine's screen `check` event (screen.py _check_focus; voice-beta/screen.js) marked
 * risk 'high': a window that runs commands is in front when typing or keys would go to it. The
 * table is written down beside what the hands did (ok false = refused, else went ahead), log-only
 * in every mode: the gate that acts on it is not built (docs/DESKTOP_AGENT_PLAN.md). Any other
 * check event is ignored. The window title and program name are never read here.
 */
function observeScreenCheck(message) {
  try {
    const m = message && typeof message === 'object' ? message : {};
    if (m.phase !== 'check' || m.risk !== 'high') return;
    const remote = phoneCallOpen();
    observer.consult({
      point: 'screen_check', kinds: ['control_screen'], origin: remote ? 'remote_phone' : 'local_voice', taint: 'none',
      risk: 'high', today: m.ok === false ? 'deny' : 'allow', tool: String(m.tool || '').replace(/[^a-z_]/gi, '').slice(0, 40),
      enforceable: false, via: remote ? 'phone_call' : '',
    });
  } catch { /* never part of the decision */ }
}

/**
 * A pin write on a board on USB (boards/service.js `set`, docs/ARDUINO_SENSORS_PLAN.md A3): the
 * board service asks the user on the approval banner every time (today = confirm); the table's
 * device_control row is written down beside it, log-only in every mode. `origin` is the engine's
 * word for the turn (spoken | typed | scheduled); anything else counts as an unknown origin.
 */
function observeBoardSet(opts) {
  try {
    const { origin = '', tool = 'board_set' } = opts && typeof opts === 'object' ? opts : {};
    const known = Object.prototype.hasOwnProperty.call(rules.ENGINE_ORIGINS, origin) ? rules.ENGINE_ORIGINS[origin] : undefined;
    observer.consult({
      point: 'board', kinds: ['device_control'], ...(known ? { origin: known } : {}), taint: 'none',
      today: 'confirm', tool: String(tool || '').replace(/[^a-z_]/gi, '').slice(0, 40), enforceable: false,
    });
  } catch { /* never part of the decision */ }
}

/**
 * A phone request that passed the device checks (devices/ verify). `today` is what main does with
 * it now ('allow', or 'deny' for the reserved `computer`). `device`: { verified: true, permissions }
 * as the gate gave them; with it a signed "yes" from a device that holds `approve` counts as proved
 * (rules.deviceToday), so 'enforce' accepts it. → { ok: true } | { ok: false, code }.
 */
function checkDeviceRequest({ kind, body, today = 'allow', device = null } = {}) {
  try {
    const seen = observer.consult({
      point: 'device', kinds: [rules.deviceKind(kind, body)], origin: 'remote_phone', taint: 'none',
      today: rules.deviceToday(kind, body, device, today), tool: typeof kind === 'string' ? kind : '',
    });
    if (seen.refusesMore) return { ok: false, code: REFUSED };
    try { notePhoneRequest(kind, body); } catch { /* never part of the decision */ }
    return { ok: true };
  } catch {
    return { ok: true };
  }
}

module.exports = {
  FILE_NAME, REFUSED, PHONE_CALL_MAX_MS,
  configure, setMode, mode, phoneCallOpen,
  observeIpc, observeEngineAsk, observeScreenCheck, observeBoardSet, checkDeviceRequest,
  rules, decide: rules.decide, decideAll: rules.decideAll,
};

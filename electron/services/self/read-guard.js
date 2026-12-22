'use strict';
/**
 * Self-awareness (docs/SELF_AWARENESS_PLAN.md): what identity.js and environment.js share.
 *
 *   gate()       may this read run at all? The master switch, the module's own switch, and People.
 *   notRead()    the part that says "this was not read, and why" (never a zero, never a guess)
 *   cleanText()  every text that leaves these modules: control characters out, the existing log
 *                redaction applied, then cut to a length. A snapshot of these parts is stored
 *                later (SW-01), so a key must not get this far.
 *   timed()      a source that does not answer in time is "timeout", not a hang
 *
 * Nothing here reads a service, a file or the network.
 */

const MASTER_SWITCH = 'self.enabled';
// People on: the self data is for the Owner and Admins (plan section 7, decision 6).
const ROLES_ALLOWED = Object.freeze(['owner', 'admin']);
// Why a value is missing. A part or a field carries exactly one of these.
const REASONS = Object.freeze(['off', 'not_allowed', 'not_measured', 'error', 'timeout', 'local_only']);

/**
 * null when the read may run, else the reason it may not.
 * Off unless both switches are exactly `true`; a config getter that throws counts as off.
 * People: `people()` must answer `{ enabled: boolean }` (the identity service's status, or
 * `{ enabled: false }` when there is no People service). No answer, or an error, is refused: the
 * check fails closed. With People on, only `role` 'owner' or 'admin' passes.
 */
function gate({ getConfig, people, switchKey, role }) {
  let on = false;
  try {
    on = typeof getConfig === 'function' && getConfig(MASTER_SWITCH) === true && getConfig(switchKey) === true;
  } catch {
    on = false;
  }
  if (!on) return 'off';
  let state;
  try { state = typeof people === 'function' ? people() : null; } catch { return 'not_allowed'; }
  if (!state || typeof state.enabled !== 'boolean') return 'not_allowed';
  if (state.enabled && !ROLES_ALLOWED.includes(role)) return 'not_allowed';
  return null;
}

/** A part that was not read. */
function notRead(at, reason) {
  return { at, ok: false, reason: REASONS.includes(reason) ? reason : 'error' };
}

/** A cleaned, redacted, cut text, or null when there is none. */
function cleanText(redact, value, max = 200) {
  if (typeof value !== 'string') return null;
  const flat = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  if (!flat) return null;
  let safe;
  try { safe = String(redact(flat)); } catch { return null; } // unredacted text is never passed on
  return safe.slice(0, max) || null;
}

const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The redaction to use: the injected one, else this folder's (redact.js: the app's log redaction and more). */
function redactor(injected) {
  if (typeof injected === 'function') return injected;
  return require('./redact').redact;
}

class TimeoutError extends Error {
  constructor() { super('timed out'); this.code = 'timeout'; }
}

/** The source's answer, or a TimeoutError after `ms`. The source runs inside, so a throw is caught too. */
function timed(fn, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError()), ms);
    if (timer && typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([Promise.resolve().then(fn), timeout]).finally(() => clearTimeout(timer));
}

const failureReason = (err) => (err && err.code === 'timeout' ? 'timeout' : 'error');

function warn(log, message) {
  try { if (log && typeof log.warn === 'function') log.warn(message); } catch { /* a broken log changes nothing */ }
}

module.exports = { MASTER_SWITCH, ROLES_ALLOWED, REASONS, gate, notRead, cleanText, finite, redactor, timed, failureReason, warn };

'use strict';
/**
 * The main process's own sensitive channels ask the People rules (docs/MULTI_USER_IDENTITY_PLAN.md
 * 5.7: "main's handlers for sensitive IPC channels ask the same function"; review finding CORE-10).
 *
 *   mayRun({ getService, action, channel = 'typed', name, ownYes = false }) → { ok: true } | { ok: false, reason }
 *
 * It asks the same answer the engine's tool calls get, `service.answerTool(...)`, as the person at
 * the screen (channel and origin 'typed'), so the service writes the same `identity_policy` entry.
 *
 *   - No service, People off, or the rules in the "log" stage: { ok: true }. Nothing is blocked;
 *     in the log stage the service has written down what it would have done.
 *   - The rules enforced:
 *       allow    → ok
 *       confirm  → ok only when the channel itself asks the person for a yes (`ownYes`, e.g. the key
 *                  reveal's own confirm dialog); otherwise refused with `confirm_needed` (a yes
 *                  would open it, but this channel has no way to ask for one)
 *       prove    → `prove_first`  (a proof would open it)
 *       deny     → by the service's reason (D10):
 *                    not_recognized, ambiguous_identity, speaker_unclear (the asker is nobody in
 *                    particular, so guest rules gave the deny) → `prove_first` when a proven person
 *                    of some role may do this kind at all (a proof would open it), else `not_allowed`;
 *                    store_fault → `store_fault`;
 *                    role_denies, profile_disabled, unknown_action, anything else → `not_allowed`
 *                    (this person may not, proven or not)
 *   - The service throws or answers nonsense: the plan says sensitive classes are refused when
 *     the rules cannot be asked, but a fault here must never turn People OFF into a refusal. So
 *     the stage is read again now (gateState(), else isEnabled() + policyMode()): enforced →
 *     `store_fault`; off, log, or the service cannot say → ok. No stage remembered from an earlier
 *     call is used: People may have been switched off since. (The real service never throws here:
 *     its answerTool refuses with store_fault itself while enforced and its store is broken.)
 *
 * Refusal words for the page (refusal()): prove_first, not_allowed, confirm_needed, store_fault.
 */

const OK = Object.freeze({ ok: true });
const REASONS = ['prove_first', 'not_allowed', 'confirm_needed', 'store_fault'];

const MESSAGES = Object.freeze({
  prove_first: 'Prove who you are first (People), then try again.',
  not_allowed: 'This person may not do this.',
  confirm_needed: 'This needs a yes that this screen cannot ask for.',
  store_fault: 'People could not check who is asking, so this is refused for now.',
});

/** A deny for these reasons came from the guest rules: the asker is nobody in particular. */
const NOBODY_REASONS = new Set(['not_recognized', 'ambiguous_identity', 'speaker_unclear']);

/** Whether a proven person of some role may do `action` at all (roles.js tables), i.e. a proof could open it. */
function proofCouldOpen(action) {
  try {
    const roles = require('./roles');
    return roles.ROLES.some((role) => role !== 'guest' && roles.provenEffect(role, action) !== 'deny');
  } catch { return false; }
}

/** The refusal word for an enforced deny (D10). */
function denyReason(reason, action) {
  if (reason === 'store_fault') return 'store_fault';
  if (NOBODY_REASONS.has(reason) && proofCouldOpen(action)) return 'prove_first';
  return 'not_allowed';
}

/** The rules' stage now: { enabled, mode } or null when the service cannot say. */
function readStage(svc) {
  try {
    if (typeof svc.gateState === 'function') {
      const g = svc.gateState();
      if (g && typeof g === 'object' && typeof g.enabled === 'boolean') {
        return { enabled: g.enabled, mode: g.enabled && g.mode === 'enforce' ? 'enforce' : 'log' };
      }
    }
  } catch { /* try the older questions */ }
  try {
    if (typeof svc.isEnabled === 'function') {
      const enabled = svc.isEnabled() === true;
      const mode = enabled && typeof svc.policyMode === 'function' && svc.policyMode() === 'enforce' ? 'enforce' : 'log';
      return { enabled, mode };
    }
  } catch { /* nothing more to ask */ }
  return null;
}

function onFault(svc, log, name, err) {
  const stage = readStage(svc);
  const enforced = !!stage && stage.enabled && stage.mode === 'enforce';
  try { log?.warn?.(`[Identity] could not ask the rules for ${String(name || 'a channel').slice(0, 80)}:`, err?.message || err || 'bad answer', enforced ? '(refused)' : '(not enforced: let through)'); } catch { /* */ }
  return enforced ? { ok: false, reason: 'store_fault' } : OK;
}

/**
 * @param {object} o
 * @param {(() => any) | any} o.getService   the IdentityService (or a getter for it); none = ok
 * @param {string} o.action                  a kind from roles.js (credentials, payments, remote_control, ...)
 * @param {'typed'|'voice'} [o.channel]
 * @param {string} [o.name]                  the IPC channel, for the audit entry
 * @param {boolean} [o.ownYes]               the channel asks the person for a yes of its own
 * @param {object} [o.log]
 */
function mayRun({ getService, action, channel = 'typed', name = '', ownYes = false, log = console } = {}) {
  let svc = null;
  try { svc = typeof getService === 'function' ? getService() : getService; } catch { svc = null; }
  if (!svc || typeof svc !== 'object' || typeof svc.answerTool !== 'function') return OK;
  const ch = channel === 'voice' ? 'voice' : 'typed';
  try {
    const answer = svc.answerTool({
      action: String(action || ''),
      actions: [String(action || '')],
      channel: ch,
      origin: ch === 'voice' ? 'spoken' : 'typed',
      tool: String(name || '').slice(0, 80),
      stretches: null,
      who: '',
    });
    // A promise or a shapeless answer is not an answer (answerTool is the synchronous one).
    if (!answer || typeof answer !== 'object' || typeof answer.then === 'function' || typeof answer.mode !== 'string' || typeof answer.effect !== 'string') {
      return onFault(svc, log, name, null);
    }
    // The service answers mode 'log' with People off too; which of the two is not needed here.
    // S05: the one rule table (services/safety) is written down beside this answer; log-only here, never part of it.
    try { require('../safety').observeIpc({ action, channel: ch, name, ownYes, answer }); } catch { /* never part of the answer */ }
    if (answer.mode !== 'enforce') return OK;
    switch (answer.effect) {
      case 'allow': return OK;
      case 'confirm': return ownYes === true ? OK : { ok: false, reason: 'confirm_needed' };
      case 'prove': return { ok: false, reason: 'prove_first' };
      case 'deny': return { ok: false, reason: denyReason(answer.reason, String(action || '')) };
      default: return { ok: false, reason: 'store_fault' };
    }
  } catch (err) {
    return onFault(svc, log, name, err);
  }
}

/**
 * A refusal in the shape the channel uses for its other refusals.
 *   'ok'      → { ok: false, code, message }            (keys:*, voice-beta:*, phone-link:info)
 *   'success' → { success: false, code, error: message } (save-*-token, payment-claim-submit)
 */
function refusal(reason, shape = 'ok') {
  const code = REASONS.includes(reason) ? reason : 'not_allowed';
  const message = MESSAGES[code];
  return shape === 'success' ? { success: false, code, error: message } : { ok: false, code, message };
}

/** Runs `run()` when mayRun says ok; otherwise the refusal in `shape`. */
function guardCall(opts, run, shape = 'ok') {
  const may = mayRun(opts);
  return may.ok ? run() : refusal(may.reason, shape);
}

/** voice-beta:save-config: true when the patch saves or removes at least one provider key. */
function touchesKeys(patch) {
  const keys = patch && typeof patch === 'object' ? patch.keys : null;
  if (!keys || typeof keys !== 'object' || Array.isArray(keys)) return false;
  return Object.keys(keys).some((k) => typeof keys[k] === 'string');
}

module.exports = { mayRun, refusal, guardCall, touchesKeys, REASONS, MESSAGES };

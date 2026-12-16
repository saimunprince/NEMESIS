'use strict';
/**
 * Proof by the operating system's own prompt (docs/MULTI_USER_IDENTITY_PLAN.md 5.8): a second
 * way to prove beside the PIN. Off by default (identity meta `os_proof`).
 *
 * What such a prompt proves: the holder of this computer account is at the keyboard. For Jarvis
 * that is the Owner and nobody else, so this can only ever prove the Owner profile; everyone
 * else keeps their PIN. With it on, whoever can pass the system's prompt is the Owner for
 * Jarvis, so it belongs on a PC whose sign-in is the Owner's alone.
 *
 * Nothing about any OS is in this file. The prompt is the platform layer's
 * (electron/platform/os-auth.js) and is handed in; a test hands in a fake and no prompt is ever
 * shown. Nothing from the page or from a profile reaches the prompt: `prove` takes no input.
 *
 * The proof it gives is the one a PIN gives (service.proveBy, fusion.prove): it lasts as long
 * and it ends on the same things.
 */

const META_KEY = 'os_proof';
/** How this proof is named in the state and in the audit log. */
const METHOD = 'os';
/** An answer to "is it there" is reused for this long before the system is asked again. */
const CHECK_FRESH_MS = 30_000;

/** Why the system's prompt cannot be used now, as the platform layer names it. */
const NOT_READY = new Set(['not_set_up', 'no_device', 'policy', 'busy', 'not_ready']);

/** A failed prompt, as the page is told. A code that is not listed is `not_proved`. */
const REFUSED = new Map([
  ['USER_CANCELLED', 'cancelled'],
  ['TIMED_OUT', 'timeout'],
  ['DEVICE_UNAVAILABLE', 'unavailable'],
  ['DEPENDENCY_MISSING', 'unavailable'],
  ['PLATFORM_RESTRICTION', 'unavailable'],
  ['UNSUPPORTED_CAPABILITY', 'not_offered'],
]);

const fail = (reason) => ({ ok: false, reason });

/** Only this is a yes: the platform layer's success, with the system's own "verified" seen. */
function isProved(answer) {
  return Boolean(answer) && answer.success === true && answer.verificationStatus === 'verified'
    && Boolean(answer.result) && answer.result.verified === true;
}

/**
 * @param {object} service        the IdentityService this belongs to
 * @param {object} [o]
 * @param {object} [o.osAuth]     electron/platform/os-auth.js createOsAuth(), or a fake; none means "not offered"
 */
function createOsProof(service, { osAuth = null } = {}) {
  let prompting = false;
  /** The "is it there" question in flight, so that two callers share one. */
  let asking = null;
  /** The last answer to it: { available, reason, at }. In memory only. */
  let known = null;

  const offered = () => Boolean(osAuth) && osAuth.supported === true && typeof osAuth.prompt === 'function' && typeof osAuth.availability === 'function';
  const switchedOn = () => {
    try { return service.isEnabled() && service.store.meta.get(META_KEY, '0') === '1'; } catch { return false; }
  };
  const refusedTry = (ownerId) => service.audit('identity_auth', { ok: false, profile: ownerId, method: METHOD });

  /** For status(): what is known now. It starts nothing; `available` is the last answer `status` got. */
  function info() {
    const supported = offered();
    let reason = '';
    if (!supported) reason = 'not_offered';
    else if (!known) reason = 'not_checked';
    else reason = known.reason;
    return { supported, available: supported && Boolean(known) && known.available === true, on: switchedOn(), reason };
  }

  async function ask() {
    let answer = null;
    try { answer = await osAuth.availability(); } catch { answer = null; }
    let available = false;
    let reason = 'error';
    if (answer && answer.success === true && answer.result) {
      // The two fields must agree; an answer that contradicts itself is no answer.
      if (answer.result.available === true && answer.result.state === 'available') { available = true; reason = ''; }
      else if (answer.result.available === false && NOT_READY.has(answer.result.state)) reason = answer.result.state;
    } else if (answer && answer.errorCode === 'TIMED_OUT') {
      reason = 'timeout';
    }
    known = { available, reason, at: service.now() };
  }

  /**
   * Asks the system whether its prompt can be used and remembers the answer. Nothing is shown.
   * While People is off nothing is started, not even this question.
   */
  async function status() {
    if (offered() && service.isEnabled() && !prompting) {
      const stale = !known || service.now() - known.at >= CHECK_FRESH_MS;
      if (stale && !asking) asking = ask().finally(() => { asking = null; });
      if (asking) await asking;
    }
    return { ok: true, osProof: info() };
  }

  /**
   * The switch. The Owner's alone and only after the Owner's PIN: it decides what else can prove
   * the Owner, so neither an Admin nor a proof made by the prompt itself may change it.
   */
  function set({ on } = {}) {
    if (!service.isEnabled()) return fail('disabled');
    if (typeof on !== 'boolean') return fail('bad_input');
    if (!service._mayManage()) return fail('prove_first');
    const owner = service.store.profiles.owner();
    const view = service.fusion.snapshot('typed');
    if (!owner || view.profileId !== owner.id) return fail('owner_only');
    if (view.proofMethod !== 'pin') return fail('pin_needed');
    if (on && !offered()) return fail('not_offered');
    if (switchedOn() !== on) {
      service.store.meta.set(META_KEY, on ? '1' : '0');
      service.audit('identity_change', { what: on ? 'os_proof_on' : 'os_proof_off', by: owner.id });
      service._emit('changed');
    }
    return { ok: true, status: service.status() };
  }

  /** What must hold for the prompt to be shown, and again for its answer to count. */
  function gate() {
    if (!service.isEnabled()) return fail('disabled');
    if (service.store.meta.get(META_KEY, '0') !== '1') return fail('os_proof_off');
    if (!offered()) return fail('not_offered');
    const owner = service.store.profiles.owner();
    if (!owner || owner.enabled === false) return fail('not_found');
    // Someone else is recognised at the keyboard. The prompt would prove the computer account,
    // not the person sitting there, so it is not shown and its answer does not count.
    const view = service.fusion.snapshot('typed');
    const recognised = view.state === 'recognized' || view.state === 'authenticated';
    if (recognised && view.profileId && view.profileId !== owner.id) {
      refusedTry(owner.id);
      return fail('other_person');
    }
    return { ok: true, ownerId: owner.id, account: service.openedFor };
  }

  /**
   * Shows the system's prompt and, when the system itself says yes, proves the Owner. It takes
   * no input: who is proved is never chosen by the caller.
   */
  async function prove() {
    const before = gate();
    if (!before.ok) return before;
    if (prompting) return fail('busy');
    prompting = true;
    let answer = null;
    try { answer = await osAuth.prompt(); } catch { answer = null; } finally { prompting = false; }

    // The prompt was open for a while: everything is asked again before its answer counts.
    const after = gate();
    if (!after.ok) return after;
    if (after.ownerId !== before.ownerId || after.account !== before.account) return fail('interrupted');

    if (!isProved(answer)) {
      refusedTry(after.ownerId);
      const reason = (answer && answer.success === false && REFUSED.get(answer.errorCode)) || 'not_proved';
      // "Cannot be used" may have changed since it was last asked: ask again next time.
      if (reason === 'unavailable') known = null;
      return fail(reason);
    }
    return service.proveBy({ profileId: after.ownerId, method: METHOD });
  }

  return { info, status, set, prove };
}

module.exports = { createOsProof, META_KEY, METHOD, CHECK_FRESH_MS };

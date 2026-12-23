'use strict';
// The system's own "is it you" prompt (capability auth.osPrompt; docs/MULTI_USER_IDENTITY_PLAN.md
// 5.8): Windows Hello on Windows, Touch ID on macOS. One adapter per system; the resolver's
// description picks it, so a caller never asks which OS this is.
//
// Both calls answer with the platform contract's result and never throw:
//   availability()  a question, nothing is shown. `result` is { available, state }.
//   prompt()        shows the prompt. `success` only when the system itself said the person is
//                   verified; any other answer, a timeout or a broken adapter is a failure.
// Neither takes an argument: there is nothing a caller could put into a prompt.
//
// Linux: a fingerprint through fprintd (adapters/linux/os-auth.js), offered only where its tools
// are installed. polkit is not used: its stock actions prove an administrator, not the person
// signed in. The capability rule says so.

const { ok, fail, act, PlatformError, ERROR_CODES } = require('./contract');
const { current } = require('./index');
const { RULES } = require('./capabilities');
const { which: whichTool } = require('./probes/tools');

const CAPABILITY = 'auth.osPrompt';
const IMPLEMENTED = 'Implemented but not manually verified';

/** What an adapter may answer to "is it there". */
const STATES = Object.freeze(['available', 'not_set_up', 'no_device', 'policy', 'busy', 'not_ready']);

const ADAPTERS = Object.freeze({
  windows: () => require('./adapters/windows/os-auth'),
  macos: () => require('./adapters/macos/os-auth'),
  linux: () => require('./adapters/linux/os-auth'),
});

const NO_ANSWER = 'The system gave no answer that could be read, so nothing is proved.';

/**
 * @param {object} [o]
 * @param {object} [o.desc]      the resolver's description (tests pass one per OS)
 * @param {object} [o.adapters]  { os: () => module with createAdapter } (tests pass fakes)
 * @param {object} [o.options]   handed to the adapter's createAdapter (a fake runner in tests)
 */
function createOsAuth({ desc = current(), adapters = ADAPTERS, options = {}, which = null } = {}) {
  const rule = RULES[CAPABILITY]({ desc, which: which || ((name) => whichTool(name, { os: desc.os })) });
  const load = Object.prototype.hasOwnProperty.call(adapters, desc.os) ? adapters[desc.os] : null;
  // Offered only where the capability rule and an adapter both say so: the two cannot disagree.
  const supported = rule.status === IMPLEMENTED && typeof load === 'function';

  let adapter = null;
  const use = () => {
    if (!adapter) adapter = load().createAdapter(options);
    return adapter;
  };
  const who = (method) => ({ capability: CAPABILITY, platform: desc.environment, executionMethod: method });
  const notOffered = () => fail({ ...who('none'), errorCode: 'UNSUPPORTED_CAPABILITY', errorMessage: rule.reason });
  /** Only the adapters' own typed failures keep their words; anything else gets a fixed sentence. */
  const typed = (err) => (err instanceof PlatformError && ERROR_CODES.includes(err.code) ? err : new PlatformError('VERIFICATION_FAILED', NO_ANSWER));

  async function availability() {
    if (!supported) return notOffered();
    let method = 'none';
    try {
      method = use().method;
      const answer = await use().availability();
      const state = answer && STATES.includes(answer.state) ? answer.state : '';
      if (!state) throw new PlatformError('VERIFICATION_FAILED', NO_ANSWER);
      return ok({ ...who(method), result: { available: state === 'available', state }, verificationStatus: 'not-applicable' });
    } catch (err) {
      const failure = typed(err);
      return fail({ ...who(method), errorCode: failure.code, errorMessage: failure.message, recoverable: failure.recoverable });
    }
  }

  async function prompt() {
    if (!supported) return notOffered();
    let method = 'none';
    try { method = use().method; } catch { /* reported by run() below */ }
    return act({
      ...who(method),
      run: async () => {
        try { return await use().prompt(); } catch (err) { throw typed(err); }
      },
      // No success without the system's own yes: an adapter that answers anything else fails here.
      verify: (payload) => Boolean(payload) && payload.verified === true,
      onError: 'VERIFICATION_FAILED',
    });
  }

  return { capability: CAPABILITY, supported, reason: supported ? '' : rule.reason, availability, prompt };
}

module.exports = { createOsAuth, CAPABILITY, STATES, ADAPTERS };

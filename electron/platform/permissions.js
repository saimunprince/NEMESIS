'use strict';
// The system's privacy permissions (capability permissions.os; docs/MACOS_SUPPORT.md section 4):
// read each one, ask for one, open its System Settings page, and gate a feature on one. One
// adapter per system that has such permissions (adapters/macos/permissions.js); the resolver's
// description picks it, so a caller never asks which OS this is. Windows and Linux have no
// per-app permission of this kind for these features: there every gate is open and status()
// says the question does not apply.
//
// Every call answers with the platform contract's result and never throws. gate() is the one
// synchronous call: null when the feature may go ahead, else a PERMISSION_DENIED result with the
// fix, so a screenshot without Screen Recording, or a key press without Accessibility, fails out
// loud instead of "succeeding" with the wallpaper or with nothing (EL-13, EL-11, EL-06).
//
// Nothing here is called on its own: request() runs only from the user's press in Settings.

const { ok, fail, PlatformError, ERROR_CODES } = require('./contract');
const { current } = require('./index');
const { PERMISSION_GUIDE } = require('./probes/macos');

const CAPABILITY = 'permissions.os';
const IDS = Object.freeze(PERMISSION_GUIDE.map((p) => p.id));

/** The permission's name as System Settings shows it. */
const LABELS = Object.freeze({
  microphone: 'Microphone',
  screen: 'Screen Recording',
  accessibility: 'Accessibility',
  camera: 'Camera',
  automation: 'Automation',
  inputMonitoring: 'Input Monitoring',
});

const ADAPTERS = Object.freeze({
  macos: () => require('./adapters/macos/permissions'),
});

/** States a gate lets through: granted, or a state that cannot be read (the call itself then shows what happens). */
const OPEN_STATES = new Set(['granted', 'unknown', 'cannot-check']);

/**
 * @param {object} [o]
 * @param {object} [o.desc]      the resolver's description (tests pass one per OS)
 * @param {object} [o.adapters]  { os: () => module with createAdapter } (tests pass fakes)
 * @param {object} [o.options]   handed to the adapter's createAdapter (fake systemPreferences in tests)
 */
function createPermissions({ desc = current(), adapters = ADAPTERS, options = {} } = {}) {
  const load = Object.prototype.hasOwnProperty.call(adapters, desc.os) ? adapters[desc.os] : null;
  const applies = typeof load === 'function';
  let adapter = null;
  const use = () => {
    if (!adapter) adapter = load().createAdapter(options);
    return adapter;
  };
  const who = (method = 'none') => ({ capability: CAPABILITY, platform: desc.environment, executionMethod: method });
  const method = () => { try { return use().method; } catch { return 'none'; } };
  const failure = (err) => {
    const typed = err instanceof PlatformError && ERROR_CODES.includes(err.code);
    return fail({ ...who(method()), errorCode: typed ? err.code : 'PLATFORM_RESTRICTION', errorMessage: typed ? err.message : 'The permission state could not be read.' });
  };
  const unknownId = (id) => fail({ ...who(), errorCode: 'UNSUPPORTED_CAPABILITY', errorMessage: `No permission is called "${String(id).slice(0, 40)}".` });
  const notHere = () => fail({ ...who(), errorCode: 'UNSUPPORTED_CAPABILITY', errorMessage: 'This system has no per-app privacy permission to ask for here.' });
  const guide = (id) => PERMISSION_GUIDE.find((p) => p.id === id);

  /** { applies, permissions: { id: { state, label, neededFor, fix, canRead, canAsk } } }. Shows nothing. */
  function status() {
    if (!applies) return ok({ ...who(), result: { applies: false, permissions: {} }, verificationStatus: 'not-applicable' });
    try {
      const states = use().status();
      const permissions = {};
      for (const p of PERMISSION_GUIDE) {
        permissions[p.id] = { state: states[p.id] || 'unknown', label: LABELS[p.id], neededFor: p.neededFor, fix: p.fix, canRead: Boolean(p.check), canAsk: Boolean(p.ask) };
      }
      return ok({ ...who(method()), result: { applies: true, permissions }, verificationStatus: 'not-applicable' });
    } catch (err) {
      return failure(err);
    }
  }

  /** Ask the system for one permission; success only when the state read back afterwards is granted. */
  async function request(id) {
    if (!IDS.includes(id)) return unknownId(id);
    if (!applies) return notHere();
    try {
      const { state } = await use().request(id);
      if (state === 'granted') return ok({ ...who(method()), result: { id, state }, verificationStatus: 'verified' });
      return fail({ ...who(method()), errorCode: 'PERMISSION_DENIED', errorMessage: `${LABELS[id]} is not allowed (${state || 'unknown'}). ${guide(id).fix}` });
    } catch (err) {
      return failure(err);
    }
  }

  /** Open the system's settings page for one permission. */
  async function openSettings(id) {
    if (!IDS.includes(id)) return unknownId(id);
    if (!applies) return notHere();
    try {
      return ok({ ...who(method()), result: await use().openSettings(id), verificationStatus: 'unverified' });
    } catch (err) {
      return failure(err);
    }
  }

  /**
   * null when a feature that needs `id` may go ahead; a PERMISSION_DENIED result (with the fix)
   * when the system says the permission is not granted. `what` names the feature in the message.
   */
  function gate(id, what = '') {
    if (!applies || !IDS.includes(id)) return null;
    let state = 'unknown';
    try { state = use().stateOf(id); } catch { return null; }
    if (OPEN_STATES.has(state)) return null;
    const lead = what ? `${what} needs` : 'This needs';
    // Never asked: the app is not in System Settings' list yet, so the way in is the Ask button.
    const first = state === 'not-determined' && guide(id).ask ? ' macOS has not asked yet: open Settings > Safety > macOS permissions and press Ask.' : '';
    return fail({ ...who(method()), errorCode: 'PERMISSION_DENIED', errorMessage: `${lead} the macOS ${LABELS[id]} permission, which is not granted (${state}).${first} ${guide(id).fix}` });
  }

  return { capability: CAPABILITY, applies, ids: IDS, status, request, openSettings, gate };
}

let live = null;
/** The permissions of this running app, made once. */
function livePermissions() {
  if (!live) live = createPermissions();
  return live;
}

/** livePermissions().gate(), for services: null, or a PERMISSION_DENIED result. Never throws. */
function permissionGate(id, what) {
  try { return livePermissions().gate(id, what); } catch { return null; }
}

module.exports = { createPermissions, livePermissions, permissionGate, CAPABILITY, IDS, LABELS, ADAPTERS };

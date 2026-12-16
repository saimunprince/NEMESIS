'use strict';
// macOS adapter for the system's own "is it you" prompt (capability auth.osPrompt): Touch ID,
// through Electron's systemPreferences (canPromptTouchID, promptTouchID).
//
// Written from Electron's documentation and never run on a Mac (docs/MACOS_SUPPORT.md): it stays
// "not verified" until someone does.
//
// Rules of this file:
//   - The sentence the prompt shows is fixed. Nothing is ever put into it.
//   - Only a promise that resolves is a yes. A refusal, a closed prompt, a prompt nobody answers
//     and an answer that arrives after the wait ended are all "not proved".

const { PlatformError } = require('../../contract');

const METHOD = 'electron.systemPreferences.promptTouchID';

/** macOS shows it as: "<app name>" is trying to <this>. Fixed: never built from anything. */
const REASON = 'make sure it is you';

const PROMPT_WAIT_MS = 75_000;

/**
 * @param {object} [o]
 * @param {object} [o.systemPreferences]  a fake, for tests; Electron's own in the app
 * @param {number} [o.timeoutMs]
 */
function createAdapter({ systemPreferences = null, timeoutMs = PROMPT_WAIT_MS } = {}) {
  function prefs() {
    let found = systemPreferences;
    if (!found) {
      try { found = require('electron').systemPreferences; } catch { found = null; }
    }
    if (!found || typeof found.canPromptTouchID !== 'function' || typeof found.promptTouchID !== 'function') {
      throw new PlatformError('PLATFORM_RESTRICTION', 'Touch ID is reached from the running app only.');
    }
    return found;
  }

  return {
    method: METHOD,

    /** `{ state }`: available, or not_ready (no sensor, no fingerprint, or the lid is closed: macOS does not say which). Shows nothing. */
    async availability() {
      return { state: prefs().canPromptTouchID() === true ? 'available' : 'not_ready' };
    },

    /** Resolves `{ verified: true }` only when macOS itself confirmed the person. */
    async prompt() {
      const system = prefs();
      if (system.canPromptTouchID() !== true) throw new PlatformError('DEVICE_UNAVAILABLE', 'Touch ID cannot be used on this Mac right now.');
      let timer = null;
      const tooLate = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new PlatformError('TIMED_OUT', 'The Touch ID prompt was not answered in time.')), timeoutMs);
      });
      const asked = Promise.resolve()
        .then(() => system.promptTouchID(REASON))
        // Electron rejects with the system's own words, which change with the Mac's language, so
        // a closed prompt and a failed check cannot be told apart here.
        .catch(() => { throw new PlatformError('PERMISSION_DENIED', 'Touch ID did not confirm you. Start the prompt again.'); });
      try {
        await Promise.race([asked, tooLate]);
      } finally {
        clearTimeout(timer);
      }
      return { verified: true };
    },
  };
}

module.exports = { createAdapter, REASON, METHOD, PROMPT_WAIT_MS };

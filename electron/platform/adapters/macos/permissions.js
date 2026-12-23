'use strict';
// macOS adapter for the privacy permissions (TCC): read each one, ask for one when the user presses
// Ask in Settings, and open the matching System Settings page (docs/MACOS_SUPPORT.md section 4).
//
// Written from Electron's documentation and never run on a Mac: every answer stays "not verified"
// until someone does (PLATFORM_COMPATIBILITY_MATRIX.md, row "macOS privacy permissions").
//
// Rules of this file:
//   - Reading never asks: getMediaAccessStatus() and isTrustedAccessibilityClient(false) only.
//   - Asking happens only in request(), which the shared API calls for one fixed id from the
//     user's own press. Nothing here grants anything: macOS decides, and the state is read back.
//   - The System Settings page is a fixed URL per permission; nothing from a caller goes into it.

const { PlatformError } = require('../../contract');
const { PERMISSION_GUIDE, readState } = require('../../probes/macos');

const METHOD = 'electron.systemPreferences';
const PANE_URL = 'x-apple.systempreferences:com.apple.preference.security?';

/**
 * @param {object} [o]
 * @param {object} [o.systemPreferences]  a fake, for tests; Electron's own in the app
 * @param {object} [o.desktopCapturer]    a fake, for tests; Electron's own in the app
 * @param {(url: string) => Promise<void>} [o.openExternal]  a fake, for tests; shell.openExternal in the app
 */
function createAdapter({ systemPreferences = null, desktopCapturer = null, openExternal = null } = {}) {
  const electron = (name) => {
    try { return require('electron')[name] || null; } catch { return null; }
  };
  function prefs() {
    const found = systemPreferences || electron('systemPreferences');
    if (!found || typeof found.getMediaAccessStatus !== 'function' || typeof found.isTrustedAccessibilityClient !== 'function') {
      throw new PlatformError('PLATFORM_RESTRICTION', 'macOS permissions are read from the running app only.');
    }
    return found;
  }
  const guide = (id) => PERMISSION_GUIDE.find((p) => p.id === id) || null;

  /** One permission's state: granted, denied, not-determined, not-granted, restricted, unknown, cannot-check. */
  function stateOf(id) {
    const p = guide(id);
    if (!p) throw new PlatformError('UNSUPPORTED_CAPABILITY', `No macOS permission is called "${id}".`);
    return p.check ? readState(p.check, prefs()) : 'cannot-check';
  }

  return {
    method: METHOD,

    /** { id: state } for every permission in the guide. Shows nothing. */
    status() {
      const system = prefs();
      const out = {};
      for (const p of PERMISSION_GUIDE) out[p.id] = p.check ? readState(p.check, system) : 'cannot-check';
      return out;
    },

    stateOf,

    /**
     * Ask macOS for one permission. Resolves { state } read back afterwards; macOS alone decides.
     * Throws PLATFORM_RESTRICTION when macOS gives apps no way to ask for it.
     */
    async request(id) {
      const p = guide(id);
      if (!p) throw new PlatformError('UNSUPPORTED_CAPABILITY', `No macOS permission is called "${id}".`);
      const system = prefs();
      if (p.ask === 'media') {
        // Resolves false at once, with no prompt, when the user already said no: the read-back says so.
        await system.askForMediaAccess(p.check.slice(6));
      } else if (p.ask === 'accessibility') {
        // true opens macOS's own prompt when Jarvis is not trusted yet; it does not wait for the answer.
        system.isTrustedAccessibilityClient(true);
      } else if (p.ask === 'screen') {
        // Electron has no "ask" call for Screen Recording: macOS shows its prompt the first time the
        // app lists screens. When and how often it shows is to be seen on a real Mac.
        const capturer = desktopCapturer || electron('desktopCapturer');
        if (!capturer || typeof capturer.getSources !== 'function') throw new PlatformError('PLATFORM_RESTRICTION', 'Screen Recording is asked for from the running app only.');
        await capturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }).catch(() => []);
      } else {
        throw new PlatformError('PLATFORM_RESTRICTION', `macOS gives apps no way to ask for ${id}: ${p.fix}`);
      }
      return { state: readState(p.check, system) };
    },

    /** Open the System Settings page of one permission. Resolves { opened: url }. */
    async openSettings(id) {
      const p = guide(id);
      if (!p) throw new PlatformError('UNSUPPORTED_CAPABILITY', `No macOS permission is called "${id}".`);
      const open = openExternal || ((url) => electron('shell').openExternal(url));
      const url = PANE_URL + p.pane;
      await open(url);
      return { opened: url };
    },
  };
}

module.exports = { createAdapter, METHOD, PANE_URL };

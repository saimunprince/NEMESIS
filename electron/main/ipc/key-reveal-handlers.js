'use strict';
/**
 * Settings › AI keys › Show / Copy saved key (electron/services/key-reveal.js).
 *
 *   keys:show-saved  { slot, confirmed: true } → { ok: true, key } | { ok: false, code, message }
 *   keys:copy-saved  { slot, confirmed: true } → { ok: true, clearsInMs } | { ok: false, code, message }
 *
 * Codes: bad_request, not_confirmed, locked (Face Lock on, or signed out), not_set, unavailable, failed,
 * and, only while People's rules are enforced (services/identity/ipc-gate.js, action `credentials`):
 * prove_first (a proof would open it), not_allowed (this person may not, proven or not),
 * store_fault (the rules could not be asked). People off or in the log stage: answers as before.
 * Returns the reveal object so main.js can call `clearNow()` when Jarvis locks or quits.
 */
const { ipcMain: electronIpcMain } = require('electron');
const { createKeyReveal } = require('../../services/key-reveal');
const ipcGate = require('../../services/identity/ipc-gate');
const { objectArg, guard } = require('./validate');

const bad = (err) => ({ ok: false, code: 'bad_request', message: `invalid input (${err.field}: ${err.code})` });

/** The People service main.js hands to the IPC index; read when asked, as it is made after this file loads. */
const identityFromIndex = () => require('./index').getIdentityService();

/**
 * @param {object} o
 * @param {() => any} o.getVoiceBeta      the VoiceBetaManager (its savedKey(name))
 * @param {() => boolean} [o.isLocked]    main.js: heldOrLocked
 * @param {() => any} [o.getSecurityLog]
 * @param {() => any} [o.getIdentity]     the People service (identity/service.js); default: the IPC index's
 */
function registerKeyReveal({ getVoiceBeta, isLocked, getSecurityLog, getIdentity = identityFromIndex, ipcMain = electronIpcMain, clipboard = null, timers, log = console } = {}) {
  let clip = clipboard;
  if (!clip) {
    try { clip = require('../../services/clipboard-compat').createClipboard(require('electron')); } catch { clip = null; }
  }
  const reveal = createKeyReveal({
    readSavedKey: (slot) => {
      const vb = getVoiceBeta?.();
      return vb && typeof vb.savedKey === 'function' ? vb.savedKey(slot) : '';
    },
    isLocked,
    getSecurityLog,
    clipboard: clip,
    ...(timers ? { timers } : null),
    log,
  });
  const arg = (raw) => objectArg(raw, { optional: false, depth: 1 });
  // A saved key is a credential: People's rules are asked as for the person at the screen. The
  // page's own confirm dialog (`confirmed: true`, checked by key-reveal.js) is this channel's yes.
  const gated = (channel, run) => (_e, raw) => {
    const args = arg(raw);
    return ipcGate.guardCall({ getService: getIdentity, action: 'credentials', name: channel, ownYes: true, log }, () => run(args));
  };
  ipcMain.handle('keys:show-saved', guard(gated('keys:show-saved', (args) => reveal.show(args)), bad));
  ipcMain.handle('keys:copy-saved', guard(gated('keys:copy-saved', (args) => reveal.copy(args)), bad));
  return reveal;
}

module.exports = { registerKeyReveal };

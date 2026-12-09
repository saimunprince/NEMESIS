'use strict';
/**
 * Settings › AI keys › Show / Copy saved key (electron/services/key-reveal.js).
 *
 *   keys:show-saved  { slot, confirmed: true } → { ok: true, key } | { ok: false, code, message }
 *   keys:copy-saved  { slot, confirmed: true } → { ok: true, clearsInMs } | { ok: false, code, message }
 *
 * Codes: bad_request, not_confirmed, locked (Face Lock on, or signed out), not_set, unavailable, failed.
 * Returns the reveal object so main.js can call `clearNow()` when Jarvis locks or quits.
 */
const { ipcMain: electronIpcMain } = require('electron');
const { createKeyReveal } = require('../../services/key-reveal');
const { objectArg, guard } = require('./validate');

const bad = (err) => ({ ok: false, code: 'bad_request', message: `invalid input (${err.field}: ${err.code})` });

/**
 * @param {object} o
 * @param {() => any} o.getVoiceBeta      the VoiceBetaManager (its savedKey(name))
 * @param {() => boolean} [o.isLocked]    main.js: heldOrLocked
 * @param {() => any} [o.getSecurityLog]
 */
function registerKeyReveal({ getVoiceBeta, isLocked, getSecurityLog, ipcMain = electronIpcMain, clipboard = null, timers, log = console } = {}) {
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
  ipcMain.handle('keys:show-saved', guard((_e, raw) => reveal.show(arg(raw)), bad));
  ipcMain.handle('keys:copy-saved', guard((_e, raw) => reveal.copy(arg(raw)), bad));
  return reveal;
}

module.exports = { registerKeyReveal };

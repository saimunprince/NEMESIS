'use strict';
/**
 * Web agent safety settings and the security log check (P3 / P4 ports).
 *
 *   web-safety:get   → { ok, settings: { askBeforeImportant, redactPageText } }
 *   web-safety:set   { askBeforeImportant?, redactPageText? } → { ok, settings } | { ok:false, code, message }
 *   security:verify  → { ok, intact, entries, chained, legacy, brokenAt?, ts?, reason? }
 *
 * The settings object is returned so main.js can hand `settings.get` to the WebAgent.
 */
const { ipcMain: electronIpcMain } = require('electron');
const { createWebSafetySettings } = require('../../services/web-safety');
const { objectArg, guard } = require('./validate');

const bad = (err) => ({ ok: false, code: 'bad_request', message: `invalid input (${err.field}: ${err.code})` });

/**
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {() => any} o.getSecurityLog   the log main.js created (security-log.js createSecurityLog)
 * @param {() => boolean} [o.isLocked]   Face Lock: no changes while locked
 */
function registerWebSafety({ userDataDir, getSecurityLog, isLocked, ipcMain = electronIpcMain } = {}) {
  const settings = createWebSafetySettings({ userDataDir });
  const locked = () => { try { return Boolean(isLocked?.()); } catch { return true; } };

  ipcMain.handle('web-safety:get', () => ({ ok: true, settings: settings.get() }));
  ipcMain.handle('web-safety:set', guard((_e, raw) => {
    if (locked()) return { ok: false, code: 'locked', message: 'Jarvis is locked.' };
    return settings.set(objectArg(raw, { optional: false, depth: 1 }));
  }, bad));
  ipcMain.handle('security:verify', () => {
    const log = getSecurityLog?.();
    if (!log || typeof log.verify !== 'function') return { ok: false, code: 'unavailable', message: 'The security log is not available.' };
    return log.verify();
  });
  return settings;
}

module.exports = { registerWebSafety };

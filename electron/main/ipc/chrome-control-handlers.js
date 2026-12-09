'use strict';
/**
 * Chrome control (B9): Settings → Safety → Chrome control, the privacy flag, and the brain's chrome_* tools
 * (through voice-beta-manager, which calls `run`).
 *
 *   chrome:status                         → status (chrome-control.js status())
 *   chrome:set          { enabled }       → status | { ok:false, code: locked }
 *   chrome:add-site     { site }          → status | { ok:false, code: bad_site|exists|too_many|locked }
 *   chrome:remove-site  { site }          → status | { ok:false, code: unknown_site|locked }
 *   chrome:pair                           → { ok, code, status } | { ok:false, code: off|locked|secure_storage_unavailable|port_busy|listen_failed }
 *   chrome:unpair                         → status
 *   chrome:stop                           → status (every handed tab is let go)
 *   chrome:open-extension-folder          → { ok } | { ok:false, code: missing }   (for chrome://extensions → Load unpacked)
 *
 *   event 'chrome:event' { type: 'changed', status } → the main window
 */
const { ipcMain: electronIpcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const { createChromeControl } = require('../../services/chrome-control');
const { objectArg, stringArg, boolArg, guard } = require('./validate');

const bad = (err) => ({ ok: false, code: 'bad_request', message: `invalid input (${err.field}: ${err.code})` });
const LOCKED = { ok: false, code: 'locked', message: 'Jarvis is locked.' };

/** Where the unpacked extension is: beside the app when installed (resources/jarvis-chrome), in the repo when run from source. */
function extensionFolder({ resourcesPath = process.resourcesPath, repoRoot = path.join(__dirname, '..', '..', '..'), exists = fs.existsSync } = {}) {
  const candidates = [
    resourcesPath ? path.join(resourcesPath, 'jarvis-chrome') : null,
    path.join(repoRoot, 'extensions', 'jarvis-chrome'),
  ].filter(Boolean);
  return candidates.find((dir) => exists(path.join(dir, 'manifest.json'))) || '';
}

/**
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {() => boolean} o.isLocked                 Face Lock and the sign-in hold (main: heldOrLocked)
 * @param {(q) => Promise<boolean>} [o.askUser]      the approval banner (voice-beta-manager askUser)
 * @param {() => any} [o.getWindow]
 * @param {(dir:string) => Promise<string>} [o.openPath]  tests; default: shell.openPath
 */
function registerChromeControl({ userDataDir, isLocked, askUser, getWindow, openPath, ipcMain = electronIpcMain, log = console, ...rest } = {}) {
  const emit = (event) => {
    try {
      const win = getWindow?.();
      if (!win || win.isDestroyed()) return;
      win.webContents.send('chrome:event', event);
    } catch { /* window gone */ }
  };
  const locked = () => { try { return Boolean(isLocked?.()); } catch { return true; } };
  const control = createChromeControl({ userDataDir, isLocked: locked, askUser, emit, log, ...rest });
  const safely = (fn) => async (...args) => {
    try {
      return await fn(...args);
    } catch (err) {
      log.warn?.('[ChromeControl] failed:', err?.message || err);
      return { ok: false, code: 'failed', message: 'It did not work.' };
    }
  };

  ipcMain.handle('chrome:status', safely(() => control.status()));
  ipcMain.handle('chrome:set', safely(guard((_e, raw) => {
    if (locked()) return LOCKED;
    const a = objectArg(raw, { optional: false, depth: 1 });
    return control.setEnabled(boolArg(a.enabled, { field: 'enabled', optional: false }));
  }, bad)));
  ipcMain.handle('chrome:add-site', safely(guard((_e, raw) => {
    if (locked()) return LOCKED;
    const a = objectArg(raw, { optional: false, depth: 1 });
    return control.addSite(stringArg(a.site, { field: 'site', max: 300, min: 1 }));
  }, bad)));
  ipcMain.handle('chrome:remove-site', safely(guard((_e, raw) => {
    if (locked()) return LOCKED;
    const a = objectArg(raw, { optional: false, depth: 1 });
    return control.removeSite(stringArg(a.site, { field: 'site', max: 300, min: 1 }));
  }, bad)));
  ipcMain.handle('chrome:pair', safely(() => (locked() ? LOCKED : control.pair())));
  ipcMain.handle('chrome:unpair', safely(() => (locked() ? LOCKED : control.unpair())));
  // Stop works even while locked (it only takes control away).
  ipcMain.handle('chrome:stop', safely(() => control.stop('user_in_jarvis')));
  ipcMain.handle('chrome:open-extension-folder', safely(async () => {
    if (locked()) return LOCKED;
    const dir = extensionFolder();
    if (!dir) return { ok: false, code: 'missing', message: 'The extension folder is not part of this installation.' };
    const open = openPath || ((p) => require('electron').shell.openPath(p));
    const err = await open(dir);
    return err ? { ok: false, code: 'failed', message: String(err).slice(0, 200) } : { ok: true, path: dir };
  }));

  return control;
}

module.exports = { registerChromeControl, extensionFolder };

'use strict';
/**
 * Add-ons the installer does not carry (electron/services/addons): the brain's program (Claude
 * Code CLI) and the offline speech packs. Settings > Brain and Settings > Voice.
 *
 *   addons:list                          → { ok: true, addons: AddonState[] }
 *   addons:install { id, consent: true } → { ok: true } | { ok: false, code }   (resolves when done)
 *   addons:cancel  { id }                → { ok: true } | { ok: false, code }
 *   addons:remove  { id }                → { ok: true } | { ok: false, code }
 *   event addons:changed                 AddonState (progress while installing)
 *
 * Codes: locked, bad_request, consent_required, local_only, busy, requires, unsupported,
 * not_running, unknown, failed, and the download codes of services/addons/download.js
 * (network, http_error, integrity, cancelled, host_refused, ...).
 * install never starts without `consent: true`, which the page sends only from the card that
 * showed the source, size and licence terms.
 */
const { ipcMain: electronIpcMain } = require('electron');
const { objectArg, boolArg, enumArg, guard } = require('./validate');
const { IDS, publicState } = require('../../services/addons');

const bad = (err) => ({ ok: false, code: 'bad_request', message: `invalid input (${err.field}: ${err.code})` });
const LOCKED = { ok: false, code: 'locked', message: 'The app is locked.' };

/**
 * @param {object} o
 * @param {() => import('../../services/addons').Addons|null} o.getAddons
 * @param {() => boolean} [o.isLocked]
 * @param {() => Electron.BrowserWindow|null} [o.getMainWindow]
 */
function registerAddons({ getAddons, isLocked, ipcMain = electronIpcMain } = {}) {
  const locked = () => { try { return Boolean(isLocked?.()); } catch { return true; } };
  const svc = () => (typeof getAddons === 'function' ? getAddons() : null);
  const idOf = (raw) => enumArg(objectArg(raw, { optional: false, depth: 1 }).id, IDS, { field: 'id' });

  ipcMain.handle('addons:list', () => {
    const a = svc();
    if (!a) return { ok: false, code: 'failed' };
    return { ok: true, addons: a.list().map(publicState) };
  });
  ipcMain.handle('addons:install', guard(async (_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    const id = enumArg(args.id, IDS, { field: 'id' });
    const consent = boolArg(args.consent, { field: 'consent', optional: true });
    if (locked()) return LOCKED;
    const a = svc();
    if (!a) return { ok: false, code: 'failed' };
    return a.install(id, { consent: consent === true });
  }, bad));
  ipcMain.handle('addons:cancel', guard((_e, raw) => {
    const id = idOf(raw);
    const a = svc();
    return a ? a.cancel(id) : { ok: false, code: 'failed' };
  }, bad));
  ipcMain.handle('addons:remove', guard((_e, raw) => {
    const id = idOf(raw);
    if (locked()) return LOCKED;
    const a = svc();
    return a ? a.remove(id) : { ok: false, code: 'failed' };
  }, bad));
}

module.exports = { registerAddons };

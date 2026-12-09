'use strict';
/**
 * "My documents" meaning search (electron/services/doc-index.js): Settings → Brain, the brain's
 * search_my_documents tool, and the privacy flag.
 *
 *   docindex:status                       → status (see doc-index.js status())
 *   docindex:set           { enabled?, allowRemote? }  → status | { ok:false, code }
 *   docindex:add-folder                   → status | { ok:false, code: cancelled|refused|not_folder|drive_root|already_covered|too_many|locked }
 *                                           (the folder comes from the main-process picker; no path is accepted from the page)
 *   docindex:remove-folder { path }       → status | { ok:false, code: unknown_folder|locked }
 *   docindex:reindex       { full? }      → { ok, started } | { ok:false, code }
 *   docindex:search        { query, limit? } → { ok, mode, reason, partial, sentTo, lastRun, results[] } | { ok:false, code }
 *
 *   event 'docindex:event' { type: 'busy', reading, sending } | { type: 'changed' } → the main window
 */
const { ipcMain: electronIpcMain } = require('electron');
const path = require('path');
const { createDocIndex } = require('../../services/doc-index');
const { objectArg, stringArg, numberArg, boolArg, guard } = require('./validate');

const bad = (err) => ({ ok: false, code: 'bad_request', message: `invalid input (${err.field}: ${err.code})` });
const LOCKED = { ok: false, code: 'locked', message: 'Jarvis is locked.' };

function defaultPolicy() {
  const { app } = require('electron');
  const { buildFsPolicy } = require('./system-handlers');
  const { createPaths } = require('../shared/paths');
  return buildFsPolicy(app, createPaths(app));
}

/**
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {() => boolean} o.isLocked                 Face Lock (and the sign-in hold)
 * @param {() => { url?: string, model?: string }} o.getEmbedder  the user's own embedding server (voice brain's Ollama URL + memory's model)
 * @param {() => any} [o.getWindow]
 * @param {() => Promise<string|null>} [o.pickFolder] tests; default: Electron's folder dialog
 * @param {object} [o.policy]                         tests; default: the read policy of system-handlers.js
 */
function registerDocIndex({
  userDataDir, isLocked, getEmbedder, getWindow, pickFolder, policy, openDb, embed, fetchImpl, extract, limits,
  ipcMain = electronIpcMain, log = console,
} = {}) {
  const emit = (event) => {
    try {
      const win = getWindow?.();
      if (!win || win.isDestroyed()) return;
      win.webContents.send('docindex:event', event);
    } catch { /* window gone */ }
  };
  const locked = () => { try { return Boolean(isLocked?.()); } catch { return true; } };
  const index = createDocIndex({
    dir: path.join(String(userDataDir || ''), 'doc-index'),
    policy: policy || defaultPolicy(),
    isLocked: locked,
    getEmbedder,
    emit,
    log,
    ...(openDb ? { openDb } : null),
    ...(embed ? { embed } : null),
    ...(fetchImpl ? { fetchImpl } : null),
    ...(extract ? { extract } : null),
    ...(limits ? { limits } : null),
  });
  const pick = pickFolder || (async () => {
    const { dialog } = require('electron');
    const win = getWindow?.();
    const r = await dialog.showOpenDialog(win && !win.isDestroyed() ? win : undefined, { properties: ['openDirectory'], title: 'Choose a folder for Jarvis to search' });
    return r.canceled || !r.filePaths?.length ? null : r.filePaths[0];
  });
  const safely = (fn) => async (...args) => {
    try {
      return await fn(...args);
    } catch (err) {
      log.warn?.('[DocIndex] failed:', err?.message || err);
      return { ok: false, code: 'failed', message: 'It did not work.' };
    }
  };

  ipcMain.handle('docindex:status', safely(() => (locked() ? { ...LOCKED, status: null } : index.status())));
  ipcMain.handle('docindex:set', safely(guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    const enabled = boolArg(args.enabled, { field: 'enabled' });
    const allowRemote = boolArg(args.allowRemote, { field: 'allowRemote' });
    if (locked()) return LOCKED;
    let out = null;
    if (enabled !== undefined) out = index.setEnabled(enabled);
    if (allowRemote !== undefined) out = index.allowRemote(allowRemote);
    return out || index.status();
  }, bad)));
  ipcMain.handle('docindex:add-folder', safely(async () => {
    if (locked()) return LOCKED;
    const picked = await pick();
    if (!picked) return { ok: false, code: 'cancelled' };
    // The picker may stay open for a while: the lock may have come on meanwhile.
    if (locked()) return LOCKED;
    return index.addFolder(picked);
  }));
  ipcMain.handle('docindex:remove-folder', safely(guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    const folder = stringArg(args.path, { field: 'path', max: 1024, min: 1 });
    if (locked()) return LOCKED;
    return index.removeFolder(folder);
  }, bad)));
  ipcMain.handle('docindex:reindex', safely(guard((_e, raw) => {
    const args = objectArg(raw ?? {}, { depth: 1 });
    const full = boolArg(args.full, { field: 'full' }) === true;
    if (locked()) return LOCKED;
    const st = index.status();
    if (!st.enabled) return { ok: false, code: 'off' };
    if (!st.folders.length) return { ok: false, code: 'no_folders' };
    index.run({ full }).catch(() => {});
    return { ok: true, started: true };
  }, bad)));
  ipcMain.handle('docindex:search', safely(guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    const query = stringArg(args.query, { field: 'query', max: 500, min: 1 });
    const limit = numberArg(args.limit, { field: 'limit', optional: true, min: 1, max: 10 });
    return index.search(query, limit);
  }, bad)));
  return index;
}

module.exports = { registerDocIndex };

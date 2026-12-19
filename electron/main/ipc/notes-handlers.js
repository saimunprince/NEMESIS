'use strict';
/**
 * Your own notes folder (electron/services/notes-folder.js, plan R19): Settings > Memory.
 *
 *   notes:status                         → status (see notes-folder.js status())
 *   notes:set   { enabled?, readOnly?, writeFolder? }  → status | { ok:false, code }
 *                 readOnly: folder names inside the notes folder ("_raw", "Archive/Old"), at most 20
 *                 writeFolder: one such name, or null (no writing at all)
 *   notes:pick-folder                    → status | { ok:false, code: cancelled|locked|owner_only|bad_path|missing|
 *                                           not_folder|drive_root|system_folder|too_broad|app_data|refused }
 *                                          (the folder comes from the main-process picker; no path is accepted from the page)
 *   notes:remove                         → status (cleared) | { ok:false, code: locked|owner_only|index_not_deleted }
 *
 *   event 'notes:event' { type: 'changed' } | { type: 'index', index } → the main window
 *
 * The brain searches the notes through the engine (voice-beta bridges.js `_onNotes`), not through
 * the page: no search channel is offered here.
 */
const { ipcMain: electronIpcMain } = require('electron');
const { createNotesFolder, LIMITS } = require('../../services/notes-folder');
const { objectArg, stringArg, boolArg, arrayArg, guard } = require('./validate');

const bad = (err) => ({ ok: false, code: 'bad_request', message: `invalid input (${err.field}: ${err.code})` });
const LOCKED = { ok: false, code: 'locked', message: 'The app is locked.' };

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
 * @param {() => boolean} [o.peopleOn]               People is switched on
 * @param {(channel: 'typed'|'voice') => boolean} [o.isOwner]  the Owner is the one at the screen / speaking
 * @param {() => { url?: string, model?: string }} [o.getEmbedder]
 * @param {() => any} [o.getWindow]
 * @param {() => Promise<string|null>} [o.pickFolder] tests; default: Electron's folder dialog
 * @param {object} [o.policy]                         tests; default: the read policy of system-handlers.js
 * @param {() => void} [o.onChanged]                 the setting changed (on/off, folder, Remove): main.js pushes
 *                                                    it to a running engine (voice-beta bridges.js pushNotes)
 */
function registerNotes({
  userDataDir, isLocked, peopleOn, isOwner, getEmbedder, getWindow, pickFolder, policy, createIndex, indexOptions, home, env, system,
  onChanged, ipcMain = electronIpcMain, log = console,
} = {}) {
  const emit = (event) => {
    if (event && event.type === 'changed') {
      try { onChanged?.(); } catch { /* the engine is optional */ }
    }
    try {
      const win = getWindow?.();
      if (!win || win.isDestroyed()) return;
      win.webContents.send('notes:event', event);
    } catch { /* window gone */ }
  };
  const locked = () => { try { return Boolean(isLocked?.()); } catch { return true; } };
  const notes = createNotesFolder({
    userDataDir,
    policy: policy || defaultPolicy(),
    isLocked: locked,
    peopleOn,
    isOwner,
    getEmbedder,
    emit,
    log,
    ...(createIndex ? { createIndex } : null),
    ...(indexOptions ? { indexOptions } : null),
    ...(home ? { home } : null),
    ...(env ? { env } : null),
    ...(system ? { system } : null),
  });
  const pick = pickFolder || (async () => {
    const { dialog } = require('electron');
    const win = getWindow?.();
    const r = await dialog.showOpenDialog(win && !win.isDestroyed() ? win : undefined, { properties: ['openDirectory'], title: 'Choose your notes folder' });
    return r.canceled || !r.filePaths?.length ? null : r.filePaths[0];
  });
  const safely = (fn) => async (...args) => {
    try {
      return await fn(...args);
    } catch (err) {
      log.warn?.('[Notes] failed:', err?.message || err);
      return { ok: false, code: 'failed', message: 'It did not work.' };
    }
  };

  ipcMain.handle('notes:status', safely(() => (locked() ? { ...LOCKED, status: null } : notes.status())));
  ipcMain.handle('notes:set', safely(guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 2 });
    for (const key of Object.keys(args)) {
      if (!['enabled', 'readOnly', 'writeFolder'].includes(key)) return { ok: false, code: 'bad_request', message: `invalid input (${key}: unknown_field)` };
    }
    const enabled = boolArg(args.enabled, { field: 'enabled' });
    let readOnly;
    if (args.readOnly !== undefined) {
      readOnly = arrayArg(args.readOnly, { field: 'readOnly', max: LIMITS.readOnly }).map((item, i) => stringArg(item, { field: `readOnly[${i}]`, min: 1, max: LIMITS.subPathChars }));
    }
    let writeFolder;
    if (args.writeFolder !== undefined) {
      writeFolder = args.writeFolder === null ? null : stringArg(args.writeFolder, { field: 'writeFolder', min: 1, max: LIMITS.subPathChars });
    }
    if (locked()) return LOCKED;
    let out = null;
    // Folders first, then the switch, so one call can set both.
    if (readOnly !== undefined) { out = notes.setReadOnly(readOnly); if (!out.ok) return out; }
    if (writeFolder !== undefined) { out = notes.setWriteFolder(writeFolder); if (!out.ok) return out; }
    if (enabled !== undefined) { out = notes.setEnabled(enabled); if (!out.ok) return out; }
    return out || notes.status();
  }, bad)));
  ipcMain.handle('notes:pick-folder', safely(async () => {
    if (locked()) return LOCKED;
    const picked = await pick();
    if (!picked) return { ok: false, code: 'cancelled' };
    // The picker may stay open for a while: the lock may have come on meanwhile.
    if (locked()) return LOCKED;
    return notes.setFolder(picked);
  }));
  ipcMain.handle('notes:remove', safely(async () => {
    if (locked()) return LOCKED;
    return notes.remove();
  }));
  return notes;
}

module.exports = { registerNotes };

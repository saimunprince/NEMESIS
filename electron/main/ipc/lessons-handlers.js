'use strict';
/**
 * Lessons from failures (electron/services/lessons-store.js): Settings → Brain.
 *
 *   lessons:list                → { ok, enabled, lessons: [{ tool, kind, count, first, last }], max,
 *                                   procedures: { enabled, count } }
 *   lessons:set   { enabled }   → the same | { ok:false, code }
 *   lessons:set   { procedures } → the same: the switch of "ways that worked" (off by default). One key per call.
 *   lessons:clear               → the same | { ok:false, code }
 *
 * Codes: locked (Face Lock is on: nothing is shown or changed), bad_request, failed.
 */
const { ipcMain: electronIpcMain } = require('electron');
const { createLessonsStore } = require('../../services/lessons-store');
const { objectArg, boolArg, guard } = require('./validate');

const bad = (err) => ({ ok: false, code: 'bad_request', message: `invalid input (${err.field}: ${err.code})` });
const LOCKED = { ok: false, code: 'locked', message: 'Jarvis is locked.' };

/**
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {() => boolean} [o.isLocked]
 */
function registerLessons({ userDataDir, isLocked, ipcMain = electronIpcMain, store = null, log = console } = {}) {
  const lessons = store || createLessonsStore({ userDataDir });
  const locked = () => { try { return Boolean(isLocked?.()); } catch { return true; } };
  const safely = (fn) => {
    try {
      return fn();
    } catch (err) {
      log.warn?.('[lessons] failed:', err?.message || err);
      return { ok: false, code: 'failed', message: 'The lessons file could not be read or written.' };
    }
  };

  ipcMain.handle('lessons:list', () => (locked() ? LOCKED : safely(() => lessons.list())));
  ipcMain.handle('lessons:set', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    const procedures = boolArg(args.procedures, { field: 'procedures' });
    const enabled = boolArg(args.enabled, { field: 'enabled', optional: procedures !== undefined });
    if (procedures !== undefined && enabled !== undefined) return { ok: false, code: 'bad_request', message: 'invalid input (one switch per call)' };
    if (locked()) return LOCKED;
    return safely(() => (procedures !== undefined ? lessons.setProceduresEnabled(procedures) : lessons.setEnabled(enabled)));
  }, bad));
  ipcMain.handle('lessons:clear', () => (locked() ? LOCKED : safely(() => lessons.clear())));
  return lessons;
}

module.exports = { registerLessons };

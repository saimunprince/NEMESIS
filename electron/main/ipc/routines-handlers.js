'use strict';
const { named } = require('../../services/assistant-name');
// The question's words, English and Bangla by the interface language.
const { notice } = require('../../services/notice-strings');
/**
 * Routines (electron/services/routines.js): the service, its IPC channels and the window event.
 *
 *   routines:list          → { ok, routines, settings, today, running, locked }
 *   routines:create        { routine, source? }      → { ok, routine } | { ok:false, code }
 *   routines:update        { id, patch, source? }    → { ok, routine } | { ok:false, code }
 *   routines:delete        { id }                    → { ok } | { ok:false, code }
 *   routines:run-now       { id }                    → { ok, started } | { ok:false, code }
 *   routines:set-settings  { maxRunsPerDay?, sensorTriggers? } → { ok, settings } | { ok:false, code }
 *                          (sensorTriggers: sensor routines, Arduino plan A4; off by default)
 *
 *   event 'routines:event' { type: 'changed' | 'running' | 'result', … } → the main window
 *
 * `source: 'tool'` = the brain asked (services/tools/routines.ts). A routine the brain sets up
 * that would send results to the phone is confirmed by the user in a dialog from here (main), so
 * no page code can answer for them.
 */
const { ipcMain: electronIpcMain } = require('electron');
const { createRoutines } = require('../../services/routines');
const { checkPage } = require('../../services/page-watch');
const { objectArg, stringArg, guard } = require('./validate');

const ID = /^r-[a-z0-9]{6,32}$/;
const bad = (err) => ({ ok: false, code: 'bad_request', message: `invalid input (${err.field}: ${err.code})` });
const SOURCES = new Set(['page', 'tool']);

function sourceOf(args) {
  return SOURCES.has(args.source) ? args.source : 'tool';
}

/**
 * Build the service and register its channels. Returns the service (start() is called here).
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {() => any} o.getVoiceBeta     VoiceBetaManager (its runRoutine)
 * @param {(alert) => any} o.notify      notify-center notify
 * @param {(text, opts) => Promise} [o.sendToPhone]
 * @param {() => boolean} [o.phoneReady]
 * @param {() => boolean} o.isLocked     Face Lock
 * @param {() => any} o.getWindow        the main BrowserWindow (or null)
 * @param {object} [o.dialog]            electron dialog (confirmation before phone delivery)
 * @param {() => string | null} [o.wakeTime]  learned wake time "HH:MM" for `afterWake` routines
 * @param {() => any} [o.getBoards]      the boards service (boards/service.js `run`), for sensor routines (A4)
 */
function registerRoutines({ userDataDir, getVoiceBeta, notify, sendToPhone, phoneReady, isLocked, getWindow, dialog, gatherContext = null, wakeTime = () => null, getBoards = () => null, ipcMain = electronIpcMain, log = console } = {}) {
  const emit = (type, payload) => {
    try {
      const win = getWindow?.();
      if (!win || win.isDestroyed()) return false;
      win.webContents.send('routines:event', { type, ...payload });
      return true;
    } catch {
      return false;
    }
  };

  const confirmOffPc = async ({ name, kind, what }) => {
    if (!dialog || typeof dialog.showMessageBox !== 'function') return false;
    const win = getWindow?.();
    const options = {
      type: 'question',
      buttons: [notice('routine.confirm.allow'), notice('routine.confirm.cancel')],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      title: named(notice('routine.push.title')),
      message: notice('routine.confirm.message'),
      // The routine's own name and words go in after named(), so they stay exactly as they were written.
      detail: named(notice('routine.confirm.detail', { kind: notice(kind === 'watch' ? 'routine.kind.watch' : kind === 'sensor' ? 'routine.kind.sensor' : 'routine.kind.request') }))
        .replace('{name}', () => String(name).slice(0, 80))
        .replace('{what}', () => String(what || '').slice(0, 200)),
    };
    const res = win && !win.isDestroyed() ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
    return res && res.response === 0;
  };

  const service = createRoutines({
    userDataDir,
    runBrain: (args) => {
      const mgr = getVoiceBeta?.();
      if (!mgr || typeof mgr.runRoutine !== 'function') return Promise.resolve({ ok: false, code: 'not_ready', message: 'The brain is not ready.' });
      return mgr.runRoutine(args);
    },
    checkPage: (url, previous) => checkPage(url, previous),
    notify,
    sendToPhone,
    phoneReady,
    emit,
    isLocked,
    confirmOffPc,
    gatherContext,
    wakeTime,
    // A4: one read through the boards service, as a scheduled job (its rule-table note says so).
    readSensor: (args) => {
      const boards = getBoards?.();
      if (!boards || typeof boards.run !== 'function') return Promise.resolve({ ok: false, code: 'unavailable' });
      return boards.run('read', args, { origin: 'scheduled' });
    },
    log,
  });

  ipcMain.handle('routines:list', () => service.list());
  ipcMain.handle('routines:create', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 4 });
    return service.create(objectArg(args.routine, { field: 'routine', optional: false, depth: 3 }), { source: sourceOf(args) });
  }, bad));
  ipcMain.handle('routines:update', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 4 });
    const id = stringArg(args.id, { field: 'id', max: 40, pattern: ID });
    return service.update(id, objectArg(args.patch, { field: 'patch', optional: false, depth: 3 }), { source: sourceOf(args) });
  }, bad));
  ipcMain.handle('routines:delete', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false });
    return service.remove(stringArg(args.id, { field: 'id', max: 40, pattern: ID }));
  }, bad));
  ipcMain.handle('routines:run-now', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false });
    return service.runNow(stringArg(args.id, { field: 'id', max: 40, pattern: ID }));
  }, bad));
  ipcMain.handle('routines:set-settings', guard((_e, raw) => service.setSettings(objectArg(raw, { optional: false, depth: 1 })), bad));

  service.start();
  return service;
}

module.exports = { registerRoutines };

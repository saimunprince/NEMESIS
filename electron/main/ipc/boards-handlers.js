'use strict';
/**
 * Boards on USB (electron/services/boards/service.js, docs/ARDUINO_SENSORS_PLAN.md A5): the service,
 * its IPC channels for Settings > Devices > Boards, and the window event.
 *
 *   boards:status        → { ok, available, enabled, homeAssistant, locked, maxBoards, staleMs, boards }
 *   boards:ports         → { ok, ports:[{ path, label, vendorId, productId, inUse }] }   (listed, never opened)
 *   boards:set-enabled   { enabled }                     → status | { ok:false, code }
 *   boards:set-home      { enabled }                     → status | { ok:false, code }   (A6, Home Assistant sensors)
 *   boards:add           { port, name? }                 → status | { ok:false, code }   (only a listed port)
 *   boards:update        { id, name?, writable? }        → status | { ok:false, code }
 *   boards:forget        { id }                          → status | { ok:false, code }
 *   boards:read-now      { id }                          → { ok, board } | { ok:false, code }
 *
 *   event 'boards:event'  { type: 'changed' } | { type: 'reading', id, readings, at } → the main window
 *
 * Arguments are checked here (type, size, shape); the service checks meaning. There is no channel
 * that writes a pin: only the engine's `board` event does, and only after the user's Approve on the
 * banner this service shows for that write.
 */
const { ipcMain: electronIpcMain } = require('electron');
const { createBoards } = require('../../services/boards/service');
const { objectArg, stringArg, arrayArg, boolArg, guard } = require('./validate');

const bad = (err) => ({ ok: false, code: 'bad_request', message: `invalid input (${err.field}: ${err.code})` });
const ID = /^b[0-9a-f]{8}$/;

/**
 * Build the service and register its channels. Returns the service.
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {() => boolean} o.isLocked
 * @param {(q:object) => Promise<boolean>} o.askUser   the approval banner
 * @param {() => any} o.getWindow
 * @param {() => object|null} [o.getHome]              home-assistant.js
 *
 * Every pin write waits for `askUser` (the service asks; there is no option to skip it).
 */
function registerBoards({ userDataDir, isLocked, askUser, getWindow, getHome, record, observe, ipcMain = electronIpcMain, openPort, listPorts, serialAvailable, log = console } = {}) {
  const emit = (event) => {
    try {
      const win = getWindow?.();
      if (!win || win.isDestroyed()) return false;
      win.webContents.send('boards:event', event);
      return true;
    } catch {
      return false;
    }
  };

  const service = createBoards({
    userDataDir,
    isLocked,
    askUser: async (q) => (typeof askUser === 'function' ? askUser(q) : false),
    emit,
    getHome: typeof getHome === 'function' ? getHome : () => null,
    ...(typeof record === 'function' ? { record } : null),
    ...(typeof observe === 'function' ? { observe } : null),
    ...(openPort ? { openPort } : null),
    ...(listPorts ? { listPorts } : null),
    ...(serialAvailable ? { serialAvailable } : null),
    log,
  });

  const idArg = (raw) => stringArg(objectArg(raw, { optional: false, depth: 1 }).id, { field: 'id', max: 9, pattern: ID });

  ipcMain.handle('boards:status', () => service.status());
  ipcMain.handle('boards:ports', () => service.ports());
  ipcMain.handle('boards:set-enabled', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    return service.setEnabled(boolArg(args.enabled, { field: 'enabled', optional: false }));
  }, bad));
  ipcMain.handle('boards:set-home', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    return service.setHomeAssistant(boolArg(args.enabled, { field: 'enabled', optional: false }));
  }, bad));
  ipcMain.handle('boards:add', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    return service.addBoard({
      port: stringArg(args.port, { field: 'port', max: 200 }),
      name: stringArg(args.name, { field: 'name', max: 60, optional: true }),
    });
  }, bad));
  ipcMain.handle('boards:update', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 2 });
    const out = { id: stringArg(args.id, { field: 'id', max: 9, pattern: ID }) };
    if (args.name !== undefined) out.name = stringArg(args.name, { field: 'name', max: 60 });
    if (args.writable !== undefined) out.writable = arrayArg(args.writable, { field: 'writable', max: 16 }).map((p, i) => stringArg(p, { field: `writable[${i}]`, max: 3, pattern: /^[AD][0-9]{1,2}$/ }));
    return service.updateBoard(out);
  }, bad));
  ipcMain.handle('boards:forget', guard((_e, raw) => service.forget(idArg(raw)), bad));
  ipcMain.handle('boards:read-now', guard((_e, raw) => service.readNow(idArg(raw)), bad));

  return service;
}

module.exports = { registerBoards };

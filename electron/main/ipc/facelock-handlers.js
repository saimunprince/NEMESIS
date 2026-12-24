'use strict';
// Written from docs/cleanroom/ipc-misc.md (clean-room, 24 Dec 2026).
//
// facelock:* channels. Anyone may read the lock status; everything that opens, changes or
// closes the lock is served only to the main window. A malformed request is refused here, so it
// never reaches the manager and never counts as a failed unlock attempt.

const electron = require('electron');
const V = require('./validate');

const PURPOSES = ['unlock', 'manage'];
const LOCKED_OUT = Object.freeze({ supported: false, enabled: false, locked: false });

const purposeOf = (args) => V.enumArg(args.purpose, PURPOSES, { field: 'purpose', optional: true });
const pinOf = (args) => V.stringArg(args.pin, { field: 'pin', max: 32 });
const ticketOf = (args) => V.stringArg(args.ticket, { field: 'ticket', max: 128, optional: true });
const argsOf = (raw) => V.objectArg(raw, { depth: 4 });

function cleanVerifyFace(raw) {
  const args = argsOf(raw);
  const embeddings = V.vectorListArg(args.embeddings, { field: 'embeddings', max: 8 });
  return { embeddings, purpose: purposeOf(args) };
}

function cleanVerifyPin(raw) {
  const args = argsOf(raw);
  return { pin: pinOf(args), purpose: purposeOf(args) };
}

function cleanEnroll(raw) {
  const args = argsOf(raw);
  const templates = V.vectorListArg(args.templates, { field: 'templates', max: 12 });
  return { templates, pin: pinOf(args), ticket: ticketOf(args) };
}

function cleanChangePin(raw) {
  const args = argsOf(raw);
  return { pin: pinOf(args), ticket: ticketOf(args) };
}

function cleanDisable(raw) {
  return { ticket: ticketOf(argsOf(raw)) };
}

function safeStatus(mgr) {
  try { return mgr.status(); } catch { return undefined; }
}

function isMainWindow(mgr, event) {
  const win = mgr.getWindow();
  return Boolean(win && !win.isDestroyed() && event?.sender === win.webContents);
}

function registerFaceLockHandlers({ getFaceLockManager } = {}) {
  const current = () => (typeof getFaceLockManager === 'function' ? getFaceLockManager() : null);

  // Order: manager present, main window, argument, manager call.
  const guarded = (clean, act) => async (event, raw) => {
    const mgr = current();
    if (!mgr) return { ok: false, reason: 'unavailable' };
    if (!isMainWindow(mgr, event)) return { ok: false, reason: 'forbidden' };
    let args;
    try {
      args = clean(raw);
    } catch {
      return { ok: false, reason: 'bad_input', status: safeStatus(mgr) };
    }
    try {
      return await act(mgr, args);
    } catch {
      return { ok: false, reason: 'error', status: safeStatus(mgr) };
    }
  };

  const { ipcMain } = electron;
  ipcMain.handle('facelock:status', () => {
    const mgr = current();
    return mgr ? mgr.status() : { ...LOCKED_OUT };
  });
  ipcMain.handle('facelock:verify-face', guarded(cleanVerifyFace, (m, a) => m.verifyFace(a)));
  ipcMain.handle('facelock:verify-pin', guarded(cleanVerifyPin, (m, a) => m.verifyPin(a)));
  ipcMain.handle('facelock:enroll', guarded(cleanEnroll, (m, a) => m.enroll(a)));
  ipcMain.handle('facelock:change-pin', guarded(cleanChangePin, (m, a) => m.changePin(a)));
  ipcMain.handle('facelock:disable', guarded(cleanDisable, (m, a) => m.disable(a)));
  ipcMain.handle('facelock:lock-now', guarded(() => null, (m) => ({ ok: m.lock('manual'), status: m.status() })));
}

module.exports = {
  registerFaceLockHandlers,
  cleanVerifyFace,
  cleanVerifyPin,
  cleanEnroll,
  cleanChangePin,
  cleanDisable,
};

const { ipcMain } = require('electron');
const {
  objectArg, stringArg, enumArg, vectorListArg, guard,
} = require('./validate');

// Shape limits (facelock-core.js has the exact rules: 3–8 probes, 3–12 templates, 6-digit PIN).
// These are only the outer bounds so a bad payload never reaches the manager.
const MAX_PROBES = 8;
const MAX_TEMPLATES = 12;
const PIN_MAX_CHARS = 32;
const TICKET_MAX_CHARS = 128;
const PURPOSES = ['unlock', 'manage'];

const cleanVerifyFace = (raw) => {
  const args = objectArg(raw);
  return {
    embeddings: vectorListArg(args.embeddings, { field: 'embeddings', max: MAX_PROBES }),
    purpose: enumArg(args.purpose, PURPOSES, { field: 'purpose', optional: true }),
  };
};

const cleanVerifyPin = (raw) => {
  const args = objectArg(raw);
  return {
    pin: stringArg(args.pin, { field: 'pin', max: PIN_MAX_CHARS }),
    purpose: enumArg(args.purpose, PURPOSES, { field: 'purpose', optional: true }),
  };
};

const ticketArg = (value) => stringArg(value, { field: 'ticket', max: TICKET_MAX_CHARS, optional: true });

const cleanEnroll = (raw) => {
  const args = objectArg(raw);
  return {
    templates: vectorListArg(args.templates, { field: 'templates', max: MAX_TEMPLATES }),
    pin: stringArg(args.pin, { field: 'pin', max: PIN_MAX_CHARS }),
    ticket: ticketArg(args.ticket),
  };
};

const cleanChangePin = (raw) => {
  const args = objectArg(raw);
  return {
    pin: stringArg(args.pin, { field: 'pin', max: PIN_MAX_CHARS }),
    ticket: ticketArg(args.ticket),
  };
};

const cleanDisable = (raw) => ({ ticket: ticketArg(objectArg(raw).ticket) });

// IPC surface for Face Lock (FaceLockManager — services/facelock-manager.js).
//
// The renderer does the seeing (camera, face mesh, the 128-number face print);
// every decision is made here. Stored face prints and the PIN hash never leave
// this process, and the lock only opens on a successful verify below.
//
// Only the MAIN window may call these: the player / info / browser sub-windows
// share the preload, and a locked app must not be unlockable from one of them.
//
// A malformed payload is answered with `{ ok:false, reason:'bad_input', status }` (the same
// reply the manager gives for a bad face print) and never counts as a failed attempt.
function registerFaceLockHandlers({ getFaceLockManager }) {
  const withManager = (fn, clean) => async (event, raw) => {
    const mgr = getFaceLockManager();
    if (!mgr) return { ok: false, reason: 'unavailable' };
    const win = mgr.getWindow();
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return { ok: false, reason: 'forbidden' };
    const run = guard(
      () => fn(mgr, clean ? clean(raw) : {}),
      () => ({ ok: false, reason: 'bad_input', status: safeStatus(mgr) }),
      () => ({ ok: false, reason: 'error', status: safeStatus(mgr) }),
    );
    return run();
  };

  // Status is read-only and every window needs it (voice must stay quiet in a
  // sub-window too), so it skips the main-window check.
  ipcMain.handle('facelock:status', () => {
    const mgr = getFaceLockManager();
    return mgr ? mgr.status() : { supported: false, enabled: false, locked: false };
  });

  ipcMain.handle('facelock:verify-face', withManager((mgr, args) => mgr.verifyFace(args), cleanVerifyFace));
  ipcMain.handle('facelock:verify-pin', withManager((mgr, args) => mgr.verifyPin(args), cleanVerifyPin));
  ipcMain.handle('facelock:enroll', withManager((mgr, args) => mgr.enroll(args), cleanEnroll));
  ipcMain.handle('facelock:change-pin', withManager((mgr, args) => mgr.changePin(args), cleanChangePin));
  ipcMain.handle('facelock:disable', withManager((mgr, args) => mgr.disable(args), cleanDisable));
  ipcMain.handle('facelock:lock-now', withManager((mgr) => ({ ok: mgr.lock('manual'), status: mgr.status() })));
}

function safeStatus(mgr) {
  try { return mgr.status(); } catch { return undefined; }
}

module.exports = {
  registerFaceLockHandlers, cleanVerifyFace, cleanVerifyPin, cleanEnroll, cleanChangePin, cleanDisable,
};

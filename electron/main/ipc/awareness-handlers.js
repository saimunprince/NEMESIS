'use strict';
// Written from docs/cleanroom/ipc-misc.md (clean-room, 24 Dec 2026).
//
// awareness:* channels. The manager watches focus and idle time; the page may switch it on or
// off, read a snapshot, ask for a screen picture and add a line to the awareness log. Every log
// entry is forced onto one line so a page cannot forge extra entries.

const electron = require('electron');
const V = require('./validate');

const TYPE_SHAPE = /^[A-Za-z0-9_.:-]{1,32}$/;

function detailsLine(details) {
  if (details === undefined || details === null) return details;
  if (typeof details === 'string') return V.logLine(details, 4000);
  let encoded;
  try {
    encoded = JSON.stringify(details);
  } catch {
    return '[unserialisable details]';
  }
  return V.logLine(encoded, 4000);
}

function cleanLogArgs(raw) {
  const args = V.objectArg(raw, { depth: 0 });
  return {
    type: typeof args.type === 'string' && TYPE_SHAPE.test(args.type) ? args.type : 'info',
    message: V.logLine(args.message, 300),
    details: detailsLine(args.details),
  };
}

function registerAwarenessHandlers({ getAwarenessManager } = {}) {
  const wrap = (body) => async (_event, raw) => {
    const mgr = typeof getAwarenessManager === 'function' ? getAwarenessManager() : null;
    if (!mgr) return { ok: false, error: 'Awareness manager not initialised' };
    try {
      return await body(mgr, raw);
    } catch (err) {
      if (err instanceof V.ValidationError) return { ok: false, error: `invalid input (${err.field}: ${err.code})` };
      return { ok: false, error: 'Awareness request failed' };
    }
  };

  const { ipcMain } = electron;
  ipcMain.handle('awareness:configure', wrap((mgr, raw) => {
    const args = V.objectArg(raw, { depth: 4 });
    return mgr.configure({ enabled: args.enabled === true });
  }));
  ipcMain.handle('awareness:snapshot', wrap((mgr) => mgr.snapshot()));
  ipcMain.handle('awareness:screenshot', wrap((mgr) => mgr.captureScreen()));
  ipcMain.handle('awareness:log', wrap((mgr, raw) => mgr.writeLog(cleanLogArgs(raw))));
}

module.exports = { registerAwarenessHandlers, cleanLogArgs };

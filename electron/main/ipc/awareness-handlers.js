const { ipcMain } = require('electron');
const { objectArg, logLine, guard } = require('./validate');

// Log entry types the renderer's awareness brain writes are short words ("info", "speak",
// "skip" ...). Anything else is written as "info".
const LOG_TYPE = /^[a-z0-9_.:-]{1,32}$/i;
const LOG_DETAILS_MAX = 4000;

/** awareness:log arguments → { type, message, details } safe to write as one log line. */
function cleanLogArgs(raw) {
  // `details` is free-form (trigger info, timings); only the top level is shape-checked.
  const args = objectArg(raw, { depth: 0 });
  const type = typeof args.type === 'string' && LOG_TYPE.test(args.type) ? args.type : 'info';
  const message = logLine(args.message, 300);
  let details = args.details;
  if (typeof details === 'string') {
    details = logLine(details, LOG_DETAILS_MAX);
  } else if (details !== undefined && details !== null) {
    try {
      details = logLine(JSON.stringify(details), LOG_DETAILS_MAX);
    } catch {
      details = '[unserialisable details]';
    }
  }
  return { type, message, details };
}

// IPC surface for Awareness (AwarenessManager — the "eyes" of Proactive
// Presence). The brain lives in the renderer (src/lib/awareness); it switches
// the senses on/off here and asks for a snapshot or a screenshot when it needs
// one. Live signals (came back, unlocked, woke up, tick) go the other way on
// the `awareness:event` channel.
function registerAwarenessHandlers({ getAwarenessManager }) {
  const withManager = (fn) => guard((_event, args) => {
    const mgr = getAwarenessManager();
    if (!mgr) return { ok: false, error: 'Awareness manager not initialised' };
    return fn(mgr, args);
  }, (err) => ({ ok: false, error: `invalid input (${err.field}: ${err.code})` }),
  () => ({ ok: false, error: 'Awareness request failed' }));

  ipcMain.handle('awareness:configure', withManager((mgr, raw) => {
    const args = objectArg(raw);
    return mgr.configure({ enabled: args.enabled === true });
  }));
  ipcMain.handle('awareness:snapshot', withManager((mgr) => mgr.snapshot()));
  ipcMain.handle('awareness:screenshot', withManager((mgr) => mgr.captureScreen()));
  // The brain's decisions ("stayed quiet", "speaking up", failures) — written
  // to userData/awareness/awareness.log so they can be read after the fact.
  // One entry is always one line: CR/LF and control characters are replaced.
  ipcMain.handle('awareness:log', withManager((mgr, raw) => mgr.writeLog(cleanLogArgs(raw))));
}

module.exports = { registerAwarenessHandlers, cleanLogArgs };

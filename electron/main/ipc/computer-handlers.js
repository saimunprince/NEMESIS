const { ipcMain } = require('electron');
const {
  ValidationError, objectArg, stringArg, numberArg, boolArg, urlArg, guard,
} = require('./validate');

// Caps for what the renderer may hand the computer-use sidecar.
const TASK_MAX_CHARS = 16000;
const API_KEY_MAX_CHARS = 4096;
const TASK_ID_MAX_CHARS = 128;
const SOURCE_PATTERN = /^[a-z0-9_.:-]{1,32}$/i;

/** computer:configure → { mode: 'byok' } or { baseUrl, apiKey } (http(s) gateway, no credentials in the URL). */
function cleanConfigureArgs(raw) {
  const args = objectArg(raw);
  if (args.mode !== undefined && args.mode !== null) {
    if (args.mode !== 'byok') throw new ValidationError('not_allowed', 'mode');
    return { mode: 'byok' };
  }
  const baseUrl = args.baseUrl === undefined || args.baseUrl === null || args.baseUrl === ''
    ? ''
    : urlArg(args.baseUrl, { field: 'baseUrl', max: 2048 });
  const apiKey = stringArg(args.apiKey, { field: 'apiKey', max: API_KEY_MAX_CHARS, optional: true }) || '';
  if (/[\r\n\0]/.test(apiKey)) throw new ValidationError('bad_format', 'apiKey');
  return { baseUrl, apiKey };
}

/** computer:run → only the fields runTask reads, each type-checked. */
function cleanRunArgs(raw) {
  const args = objectArg(raw);
  const task = stringArg(args.task, { field: 'task', max: TASK_MAX_CHARS });
  const maxSteps = numberArg(args.maxSteps, { field: 'maxSteps', min: 1, max: 1000, optional: true, allowString: true });
  const fast = boolArg(args.fast, { field: 'fast' });
  const overlay = boolArg(args.overlay, { field: 'overlay' });
  const source = typeof args.source === 'string' && SOURCE_PATTERN.test(args.source) ? args.source : 'voice';
  const out = { task, source };
  if (maxSteps !== undefined) out.maxSteps = maxSteps;
  if (fast !== undefined) out.fast = fast;
  if (overlay !== undefined) out.overlay = overlay;
  return out;
}

function taskIdArg(raw) {
  const args = objectArg(raw);
  return stringArg(args.taskId, { field: 'taskId', max: TASK_ID_MAX_CHARS, optional: true });
}

// IPC surface for the Agent S3 computer-use sidecar (ComputerManager).
// The renderer's `computer_task` tools and the takeover HUD talk to this;
// live progress comes back on the `computer:event` channel.
function registerComputerHandlers({ getComputerManager }) {
  const withManager = (fn) => guard((_event, args) => {
    const mgr = getComputerManager();
    if (!mgr) return { ok: false, error: 'Computer manager not initialised' };
    return fn(mgr, args);
  }, (err) => ({ ok: false, error: `invalid input (${err.field}: ${err.code})` }),
  () => ({ ok: false, error: 'Computer request failed' }));

  // Renderer resolves the cloud gateway + device key (it owns the login
  // session) and hands them here so the sidecar can call the models.
  ipcMain.handle('computer:configure', withManager((mgr, args) => mgr.configure(cleanConfigureArgs(args))));
  ipcMain.handle('computer:status', withManager((mgr) => ({ ok: true, ...mgr.getStatus() })));
  ipcMain.handle('computer:run', withManager((mgr, args) => mgr.runTask(cleanRunArgs(args))));
  ipcMain.handle('computer:stop', withManager((mgr, args) => mgr.stop(taskIdArg(args))));
  ipcMain.handle('computer:result', withManager((mgr, args) => {
    const result = mgr.getResult(taskIdArg(args));
    return result ? { ok: true, done: true, result } : { ok: true, done: false, task: mgr.getStatus().task };
  }));
}

module.exports = { registerComputerHandlers, cleanConfigureArgs, cleanRunArgs };

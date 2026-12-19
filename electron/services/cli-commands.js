'use strict';
// ═══════════════════════════════════════════════════════════════
//  Commands from a second start (docs/ROAMIES_IDEAS_PLAN.md, R13).
//
//  Some desktops (Linux on Wayland) do not let an app take a global hotkey. There the user binds
//  a key in the desktop's own shortcut settings to a command such as `jarvis --talk`. That second
//  start finds the running app through the single-instance lock; Electron hands its command line
//  to the running app ('second-instance'), and this module turns it into one action:
//
//    --talk   start or end a voice conversation (what the floating window's microphone does)
//    --ask    open the question box beside the mouse (R8; only while its own switch is on)
//    --area   ask about an area of the screen (R2; only while its own switch is on)
//    --show   bring the main window forward
//    --stop   the emergency stop (what Ctrl+Alt+Esc does)
//
//  Rules:
//  - Only these five exact flags count. Anything else on the line is ignored, and nothing from the
//    command line is ever run, opened, typed or sent to the brain.
//  - Each command does only what the matching button or hotkey already does, through the same
//    code (main.js wires them). Behind the lock screen the page refuses to start a conversation,
//    as it does for the floating window.
//  - The switch "Commands from the command line" is off by default. While it is off a second
//    start only brings the window forward, as it always did. --stop is the exception: stopping is
//    pure safety and works with the switch off.
//  - One action per command line (the first known flag), and the same action at most once per
//    REPEAT_MS, so a key that repeats does not toggle the voice on and off.
//  - One action per start: main.js asks for the lock twice (a closing app may still hold it) and
//    each refused ask reaches the running app. Both carry the same launch id (Electron's
//    additionalData), and a launch id already handled is not handled again.
// ═══════════════════════════════════════════════════════════════

const fs = require('fs');
const path = require('path');

const FILE = 'cli-commands.json';
const ACTIONS = Object.freeze(['talk', 'ask', 'area', 'show', 'stop']);
const FLAGS = new Map(ACTIONS.map((a) => [`--${a}`, a]));
/** Works with the switch off: it only stops. */
const ALWAYS = new Set(['stop']);
/** A repeat of the same command this soon is dropped. First value, not measured. */
const REPEAT_MS = 700;
/** Command lines longer than this are not read (Electron's own argv is a few dozen entries). */
const MAX_ARGS = 200;
const MAX_LAUNCHES = 16;

/** The launch id a second start sent with its lock request, or ''. */
function launchIdOf(data) {
  const id = data && typeof data === 'object' ? data.launch : null;
  return typeof id === 'string' && /^[0-9a-f]{8,64}$/.test(id) ? id : '';
}

/**
 * The action a command line asks for, or null. Exact flags only; the first one wins.
 * Electron (or Chromium) may add its own switches and, in development, the app path: all ignored.
 * @param {unknown} argv
 * @returns {'talk'|'ask'|'area'|'show'|'stop'|null}
 */
function actionFromArgv(argv) {
  if (!Array.isArray(argv)) return null;
  for (const arg of argv.slice(1, MAX_ARGS)) {
    if (typeof arg !== 'string') continue;
    const action = FLAGS.get(arg.trim().toLowerCase());
    if (action) return action;
  }
  return null;
}

function readPrefs(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { enabled: data?.enabled === true };
  } catch {
    return { enabled: false };
  }
}

/**
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {Partial<Record<'talk'|'ask'|'area'|'show'|'stop', () => any>>} [o.actions]  what each command runs
 * @param {() => void} [o.showMain]  the old second-start behaviour (bring the window forward)
 * @param {string|null} [o.program]  the installed program's full path (process.execPath when
 *   packaged), shown in Settings so the commands are written the way they really run; null in
 *   development, where a second start needs Electron and the app folder instead
 * @param {() => number} [o.now]
 * @param {Pick<Console, 'log' | 'warn'>} [o.log]
 */
function createCliCommands({ userDataDir, actions = {}, showMain, program = null, now = () => Date.now(), log = console } = {}) {
  const shownProgram = typeof program === 'string' && program.trim() && program.length <= 1024 ? program : null;
  const file = path.join(userDataDir || '.', FILE);
  let prefs = readPrefs(file);
  const handlers = new Map();
  for (const name of ACTIONS) if (typeof actions[name] === 'function') handlers.set(name, actions[name]);
  const lastRun = new Map();
  /** Launch ids already handled, newest last (a few are enough: they arrive seconds apart). */
  const launches = [];

  function state() {
    return { enabled: prefs.enabled, program: shownProgram, commands: ACTIONS.map((name) => ({ name, flag: `--${name}`, available: handlers.has(name) })) };
  }

  function setEnabled(on) {
    if (typeof on !== 'boolean') return { ok: false, code: 'bad_request', state: state() };
    const before = prefs.enabled;
    prefs = { enabled: on };
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ enabled: on }, null, 2));
      fs.renameSync(tmp, file);
    } catch (err) {
      prefs = { enabled: before };
      log.warn('[CliCommands] not saved:', err?.message || err);
      return { ok: false, code: 'not_saved', state: state() };
    }
    return { ok: true, state: state() };
  }

  /**
   * Another part of the app supplies an action later (R2's area, R8's ask box). Only the five
   * names are accepted; null takes it away.
   */
  function setAction(name, fn) {
    if (!ACTIONS.includes(name)) return false;
    if (typeof fn === 'function') handlers.set(name, fn);
    else handlers.delete(name);
    return true;
  }

  /**
   * A second start's command line. Returns what was done, for the log and tests.
   * @param {unknown} argv
   * @param {unknown} [additionalData]  `{ launch }` from the second start's lock request
   */
  function handle(argv, additionalData) {
    const launch = launchIdOf(additionalData);
    if (launch) {
      if (launches.includes(launch)) return { done: 'none', why: 'same_launch' };
      launches.push(launch);
      if (launches.length > MAX_LAUNCHES) launches.shift();
    }
    const action = actionFromArgv(argv);
    const plain = () => {
      try { showMain?.(); } catch (err) { log.warn('[CliCommands] show:', err?.message || err); }
    };
    if (!action) { plain(); return { done: 'show', why: 'no_command' }; }
    if (!prefs.enabled && !ALWAYS.has(action)) { plain(); return { done: 'show', why: 'off' }; }
    const at = now();
    const before = lastRun.get(action);
    if (before !== undefined && at - before < REPEAT_MS) return { done: 'none', why: 'repeat', action };
    lastRun.set(action, at);
    const fn = handlers.get(action);
    if (!fn) {
      log.log(`[CliCommands] --${action}: not available in this version`);
      return { done: 'none', why: 'not_available', action };
    }
    log.log(`[CliCommands] --${action}`);
    try {
      const out = fn();
      if (out && typeof out.catch === 'function') out.catch((err) => log.warn(`[CliCommands] --${action}:`, err?.message || err));
    } catch (err) {
      log.warn(`[CliCommands] --${action}:`, err?.message || err);
      return { done: 'none', why: 'failed', action };
    }
    return { done: action };
  }

  /** Settings: the switch. */
  function registerIpc(ipcMain) {
    ipcMain.handle('cli-commands:get-state', () => state());
    ipcMain.handle('cli-commands:set-enabled', (_event, on) => setEnabled(on));
  }

  return { handle, setAction, setEnabled, state, registerIpc };
}

module.exports = { createCliCommands, actionFromArgv, ACTIONS, REPEAT_MS, FILE };

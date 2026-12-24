'use strict';
// Written from docs/cleanroom/services-b.md (clean-room, 24 Dec 2026).
//
// Where the Python and the script of the on-screen HUD live, and one helper that ends an engine
// together with every process it started (a venv python.exe on Windows is only a launcher for
// the real interpreter, so killing the spawned pid alone would leave the real one running).

const { existsSync } = require('fs');
const { join } = require('path');
const pyRuntime = require('./python-runtime');

const IS_WIN = process.platform === 'win32';
const PROJECT = join(__dirname, '..', '..');

/** First of `<resources>/<rel>` (packaged app) and `<project>/<rel>` that exists, else null. */
function locate(...rel) {
  const homes = process.resourcesPath ? [process.resourcesPath, PROJECT] : [PROJECT];
  for (const home of homes) {
    const where = join(home, ...rel);
    if (existsSync(where)) return where;
  }
  return null;
}

function resolveLaunch() {
  const pinned = process.env.JARVIS_COMPUTER_PYTHON;
  if (pinned && existsSync(pinned)) return { mode: 'override', python: pinned, env: {}, problem: null };

  const runtimeDir = locate('computer-runtime');
  const viaVenv = runtimeDir ? pyRuntime.venvLaunch(runtimeDir, 'Computer Runtime') : null;
  if (viaVenv && viaVenv.python) return viaVenv;
  const problem = (viaVenv && viaVenv.problem) || 'computer-runtime folder not found';
  return { mode: null, python: null, env: {}, problem };
}

const resolveOverlayScript = () => locate('jarvis-computer', 'overlay_hud.py');

/**
 * End `pid` and everything it started. Pass `{ sync: true }` on the quit path, where async work
 * never gets to run. True when the kill was sent; false when there was nothing to do or it threw
 * (the process is then usually gone already).
 */
function killProcessTree(pid, { sync = false } = {}) {
  if (!pid) return false;
  try {
    if (!IS_WIN) {
      const ok = require('./process-tree').killTreePosix(pid);
      return ok !== false;
    }
    const childProcess = require('child_process');
    const taskkillArgs = ['/PID', `${pid}`, '/T', '/F'];
    const quiet = { stdio: 'ignore', windowsHide: true };
    if (sync) {
      childProcess.execFileSync('taskkill', taskkillArgs, { ...quiet, timeout: 5000 });
      return true;
    }
    childProcess.spawn('taskkill', taskkillArgs, quiet).on('error', () => {});
    return true;
  } catch {
    return false;
  }
}

module.exports = { killProcessTree, resolveOverlayScript, resolveLaunch };

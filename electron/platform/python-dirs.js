'use strict';
// Where the bundled Python may write, per system (PKG-03). python-runtime.js asks here instead of
// which OS this is. The rule on every system: nothing is written inside the installed app.
//
//   venvs     the folder for stand-in venvs (python-runtime.js standInVenv): small entries that
//             point at the shipped interpreter and site-packages, rewritten when the app moves.
//   pycache   PYTHONPYCACHEPREFIX for Python started by the app, or null to leave Python's default.
//             macOS: a .pyc written next to a module inside the .app would change the signed
//             bundle (and break its signature), so bytecode goes to ~/Library/Caches. Windows and
//             Linux: unchanged (null); the voice engine sets its own (voice-beta/shared.js).
//
// macOS is never run: Implemented, not verified.

const os = require('os');
const path = require('path');
const { current } = require('./index');

/** The data folder name main.js gives the app (USER_DATA_NAME 'jarvis'). */
const DATA_NAME = 'jarvis';

/**
 * @param {{ desc?: { os: string }, env?: object, home?: string }} [o]
 * @returns {{ venvs: string, pycache: string|null }}
 */
function pythonStateDirs({ desc = current(), env = process.env, home = os.homedir() } = {}) {
  if (desc.os === 'macos') {
    return {
      venvs: path.join(home, 'Library', 'Application Support', DATA_NAME, 'runtimes'),
      pycache: path.join(home, 'Library', 'Caches', DATA_NAME, 'pycache'),
    };
  }
  return { venvs: path.join(env.XDG_STATE_HOME || path.join(home, '.local', 'state'), DATA_NAME, 'venvs'), pycache: null };
}

/**
 * True when `p` lies inside a macOS app bundle (…/Name.app/Contents/…), where writing would change
 * the signed bundle. Always false on other systems.
 */
function insideAppBundle(p, { desc = current() } = {}) {
  return desc.os === 'macos' && /\.app[\\/]Contents[\\/]/.test(String(p || ''));
}

module.exports = { pythonStateDirs, insideAppBundle };

'use strict';
// Written from docs/cleanroom/services-b.md (clean-room, 24 Dec 2026).
//
// All bundled venvs sit on top of one shipped CPython (python-runtime/python). A venv remembers
// its interpreter folder as an absolute path in pyvenv.cfg, so on start we point that line at the
// installed copy. When the install folder cannot be written, the venv is started another way
// (Windows: __PYVENV_LAUNCHER__; Linux / macOS: a small stand-in venv in the user's state folder),
// so the app never depends on writing into its own install.

const path = require('path');
const fs = require('fs');
const { homedir } = require('os');
const { createHash } = require('crypto');
const pyDirs = require('../platform/python-dirs');
const { current } = require('../platform');

const ON_WINDOWS = process.platform === 'win32'; // decided once, at load
const REPO = path.join(__dirname, '..', '..');
const NO_RUNTIME = 'bundled Python (python-runtime) not found';

// Per process: venvs that already fell back to another way of starting (key: resolved venv root).
const fallbacks = new Map();

function errText(err) {
  return (err && (err.code || err.message)) || String(err);
}

function runtimeRoot() {
  const options = [];
  if (process.resourcesPath) options.push(path.join(process.resourcesPath, 'python-runtime'));
  options.push(path.join(REPO, 'python-runtime'));
  return options.find((dir) => fs.existsSync(path.join(dir, 'python'))) || null;
}

function interpreterHome() {
  const root = runtimeRoot();
  if (!root) return null;
  return ON_WINDOWS ? path.join(root, 'python') : path.join(root, 'python', 'bin');
}

function venvPythonOf(venvRoot) {
  return ON_WINDOWS
    ? path.join(venvRoot, 'venv', 'Scripts', 'python.exe')
    : path.join(venvRoot, 'venv', 'bin', 'python');
}

function samePath(a, b) {
  const x = path.resolve(a);
  const y = path.resolve(b);
  return ON_WINDOWS ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/** Point the venv's `home =` line at `home`. Answers 'ok', 'broken' or 'readonly'. */
function pointConfig(venvRoot, home, label) {
  if (!home) return 'broken';
  const cfgFile = path.join(venvRoot, 'venv', 'pyvenv.cfg');
  let text;
  try {
    text = fs.readFileSync(cfgFile, 'utf8');
  } catch {
    return 'broken';
  }

  const lines = text.split('\n');
  const at = lines.findIndex((line) => /^\s*home\s*=/.test(line));
  if (at >= 0) {
    const value = lines[at].slice(lines[at].indexOf('=') + 1).trim();
    if (value && samePath(value, home)) return 'ok';
    lines[at] = `home = ${home}`; // plain assignment: `$&` and friends stay literal
  } else {
    lines.unshift(`home = ${home}`);
  }

  try {
    fs.writeFileSync(cfgFile, lines.join('\n'), 'utf8');
  } catch (err) {
    console.warn(`[${label}] pyvenv.cfg could not be written (${errText(err)}).`);
    return 'readonly';
  }
  console.log(`[${label}] pyvenv.cfg home → ${home}`);
  return 'ok';
}

function launchCopy(saved) {
  return { ...saved, env: { ...saved.env } };
}

/** One launch answer. `python` null means "cannot start"; the reason is in `problem`. */
function answer(venvPython, python = null, mode = null, problem = null, env = {}) {
  return { python, env, mode, venvPython, problem };
}

function windowsLaunch(venvRoot, label) {
  const venvPython = venvPythonOf(venvRoot);
  const none = (problem) => answer(venvPython, null, null, problem);

  if (!fs.existsSync(venvPython)) return none(`${venvPython} not found`);
  const home = interpreterHome();
  const baseExe = home ? path.join(home, 'python.exe') : null;
  if (!baseExe || !fs.existsSync(baseExe)) return none(NO_RUNTIME);

  const key = path.resolve(venvRoot).toLowerCase();
  if (fallbacks.has(key)) return launchCopy(fallbacks.get(key));

  const state = pointConfig(venvRoot, home, label);
  if (state === 'ok') return answer(venvPython, venvPython, 'venv');
  if (state === 'broken') return none(`${path.join(venvRoot, 'venv', 'pyvenv.cfg')} could not be read`);

  // Read-only install: run the base interpreter and tell it which venv it stands for.
  const launcher = answer(venvPython, baseExe, 'launcher', null, { __PYVENV_LAUNCHER__: venvPython });
  fallbacks.set(key, launcher);
  console.warn(`[${label}] Install folder is not writable — the venv runs straight from the bundled Python (__PYVENV_LAUNCHER__).`);
  return launchCopy(launcher);
}

function posixLaunch(venvRoot, label) {
  const venvPython = venvPythonOf(venvRoot);
  const home = interpreterHome();
  if (!home) return answer(venvPython, null, null, NO_RUNTIME);

  // `existsSync` follows links, so a venv whose python is a link counts as present.
  const usable = fs.existsSync(venvPython) && !pyDirs.insideAppBundle(venvRoot);
  if (usable && pointConfig(venvRoot, home, label) === 'ok') return answer(venvPython, venvPython, 'venv');

  const key = path.resolve(venvRoot);
  const known = fallbacks.get(key);
  if (known) return launchCopy(known);

  let standIn;
  try {
    standIn = standInVenv(venvRoot, home);
  } catch (err) {
    return answer(venvPython, null, null, `the Python environment could not be set up (${errText(err)})`);
  }
  const made = answer(venvPython, standIn, 'standin');
  fallbacks.set(key, made);
  console.log(`[${label}] using a stand-in venv at ${path.dirname(path.dirname(standIn))}`);
  return launchCopy(made);
}

/** How to start the Python of the venv under `venvRoot` (`<venvRoot>/venv`). */
function venvLaunch(venvRoot, label) {
  return ON_WINDOWS ? windowsLaunch(venvRoot, label) : posixLaunch(venvRoot, label);
}

function standInBase(env = process.env, desc = current()) {
  return pyDirs.pythonStateDirs({ desc, env, home: homedir() }).venvs;
}

/** Make `link` a symlink to `target`, replacing it only when it points somewhere else. */
function ensureLink(target, link) {
  let existing = null;
  try { existing = fs.readlinkSync(link); } catch { /* absent or not a link */ }
  if (existing === target) return;
  fs.rmSync(link, { recursive: true, force: true });
  fs.symlinkSync(target, link);
}

/**
 * Linux / macOS: a tiny venv outside the install folder whose bin/python and lib point at the
 * shipped interpreter and the shipped venv's packages. Returns the stand-in's python path.
 */
function standInVenv(venvRoot, home, { base = standInBase() } = {}) {
  const interpreter = ['python3', 'python'].map((n) => path.join(home, n)).find((p) => fs.existsSync(p));
  if (!interpreter) throw new Error(`no interpreter in ${home}`);
  const lib = path.join(venvRoot, 'venv', 'lib');
  if (!fs.existsSync(lib)) throw new Error(`${lib} is missing`);

  const resolved = path.resolve(venvRoot);
  const digest = createHash('sha256').update(resolved).digest('hex').slice(0, 8);
  const dir = path.join(base, `${path.basename(resolved)}-${digest}`);
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });

  const python = path.join(dir, 'bin', 'python');
  ensureLink(interpreter, python);
  ensureLink(lib, path.join(dir, 'lib'));

  const cfgFile = path.join(dir, 'pyvenv.cfg');
  const wanted = `home = ${home}\ninclude-system-site-packages = false\n`;
  let have = null;
  try { have = fs.readFileSync(cfgFile, 'utf8'); } catch { /* first time */ }
  if (have !== wanted) fs.writeFileSync(cfgFile, wanted, 'utf8');
  return python;
}

/** The environment a bundled Python is spawned with. */
function pythonSpawnEnv(baseEnv, launch, { desc = current() } = {}) {
  const { __PYVENV_LAUNCHER__: _stale, ...env } = baseEnv || {};
  const cacheDir = pyDirs.pythonStateDirs({ desc, env, home: homedir() }).pycache;
  if (cacheDir && !env.PYTHONPYCACHEPREFIX) env.PYTHONPYCACHEPREFIX = cacheDir;
  return { ...env, ...(launch ? launch.env : null) };
}

module.exports = { standInBase, standInVenv, pythonSpawnEnv, venvLaunch };

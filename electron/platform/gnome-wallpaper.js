'use strict';
// The living wallpaper on GNOME (Linux). On GNOME an app cannot put its own window behind the
// desktop icons; a small GNOME Shell extension that ships with Jarvis does it
// (extensions/gnome-wallpaper, uuid below). This module is the app's side:
//
//   supportInfo()   can this session use it at all (GNOME, Wayland or X11, gnome-extensions there)
//   prepare()       install the extension for this user if needed (copy into
//                   ~/.local/share/gnome-shell/extensions/<uuid>/, then enable it), and say where it stands
//   readState()     'active' | 'needs-logout' | 'disabled' | 'error' | 'not-installed'
//   waitAttached()  after the wallpaper window opened: did the extension pick it up?
//
// Everything is user level: no sudo, no system folder. It never logs the user out and never
// restarts the shell. GNOME (on Wayland always, on X11 without a shell restart) only loads a newly
// installed extension at the next login: then the answer is 'needs-logout' and the app says, in
// the toggle's status line, "Log out and back in once to finish turning on the living wallpaper".
//
// The extension tells the app it holds the window by writing
// $XDG_RUNTIME_DIR/jarvis-wallpaper/state.json ({ attached, pid, at, version }); no D-Bus here
// (gnome-extensions itself asks the shell over D-Bus, that is its business).
//
// Pure over injected { desc, env, home, run, fs }, so every case is testable on any machine,
// and tests never touch the real home folder.

const fsReal = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { current } = require('./index');

const UUID = 'jarvis-wallpaper@nemesis.local';
/** The wallpaper window's title; the extension looks for exactly this (extension.js WALLPAPER_TITLE). */
const WINDOW_TITLE = 'Jarvis Living Wallpaper';
/** The files of the extension that are copied (nothing else in the folder is). */
const FILES = ['metadata.json', 'extension.js'];
const STATES = ['active', 'needs-logout', 'disabled', 'error', 'not-installed'];

/** Run a program, never throwing: { code, stdout, stderr } (code -1 when it could not start). */
function runReal(cmd, args, { timeout = 8000 } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0;
      resolve({ code, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

/** Is `name` an executable on PATH? */
function onPath(name, env, fs = fsReal) {
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    try {
      fs.accessSync(path.join(dir, name), fs.constants.X_OK);
      return true;
    } catch { /* next */ }
  }
  return false;
}

/**
 * Can this session use the GNOME wallpaper path?
 * @returns {{ supported: boolean, reason: '' | 'not-linux' | 'not-gnome' | 'no-session' | 'no-tool' }}
 */
function supportInfo({ desc = current(), env = process.env, fs = fsReal } = {}) {
  if (desc.os !== 'linux') return { supported: false, reason: 'not-linux' };
  if (!/(^|:)gnome(:|$)/i.test(String(desc.desktop || ''))) return { supported: false, reason: 'not-gnome' };
  if (desc.sessionType !== 'wayland' && desc.sessionType !== 'x11') return { supported: false, reason: 'no-session' };
  if (!onPath('gnome-extensions', env, fs)) return { supported: false, reason: 'no-tool' };
  return { supported: true, reason: '' };
}

/** Where GNOME Shell looks for this user's extensions (it honours XDG_DATA_HOME). */
function userExtensionDir({ env = process.env, home = os.homedir() } = {}) {
  const data = env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : path.join(home, '.local', 'share');
  return path.join(data, 'gnome-shell', 'extensions', UUID);
}

/** The extension's own folder in this build: packaged (resources/gnome-wallpaper) or the repo. */
function sourceDir({ resourcesPath = process.resourcesPath, appPath = '', fs = fsReal } = {}) {
  const candidates = [
    resourcesPath ? path.join(resourcesPath, 'gnome-wallpaper') : null,
    appPath ? path.join(appPath, 'extensions', 'gnome-wallpaper') : null,
    path.join(__dirname, '..', '..', 'extensions', 'gnome-wallpaper'),
  ].filter(Boolean);
  return candidates.find((dir) => fs.existsSync(path.join(dir, 'metadata.json'))) || null;
}

/** The state file the extension writes. */
function stateFile({ env = process.env } = {}) {
  const runtime = env.XDG_RUNTIME_DIR && path.isAbsolute(env.XDG_RUNTIME_DIR) ? env.XDG_RUNTIME_DIR : os.tmpdir();
  return path.join(runtime, 'jarvis-wallpaper', 'state.json');
}

/** Same bytes in both folders for every file? */
function sameFiles(from, to, fs) {
  return FILES.every((f) => {
    try { return fs.readFileSync(path.join(from, f)).equals(fs.readFileSync(path.join(to, f))); } catch { return false; }
  });
}

/**
 * Copy the extension into the user's extension folder when it is missing or differs.
 * @returns {{ ok: boolean, copied: boolean, dir: string, error?: string }}
 */
function installFiles({ source, env = process.env, home = os.homedir(), fs = fsReal } = {}) {
  const dir = userExtensionDir({ env, home });
  if (!source) return { ok: false, copied: false, dir, error: 'The extension is missing from this copy of Jarvis.' };
  if (sameFiles(source, dir, fs)) return { ok: true, copied: false, dir };
  try {
    fs.mkdirSync(dir, { recursive: true });
    for (const f of FILES) fs.copyFileSync(path.join(source, f), path.join(dir, f));
    return { ok: true, copied: true, dir };
  } catch (err) {
    return { ok: false, copied: false, dir, error: String(err && err.message || err) };
  }
}

/** The uuids in a gsettings `as` value ("['a', 'b']" or "@as []"). */
function parseStrv(text) {
  return [...String(text || '').matchAll(/'([^']*)'/g)].map((m) => m[1]);
}
const formatStrv = (list) => `[${list.map((s) => `'${s}'`).join(', ')}]`;

/**
 * Turn the extension on for this user. `gnome-extensions enable` asks the running shell, which
 * refuses an extension it has not loaded yet (one copied in this session); then the uuid is added
 * to org.gnome.shell enabled-extensions directly, so the shell turns it on at the next login.
 */
async function enable({ run = runReal } = {}) {
  const direct = await run('gnome-extensions', ['enable', UUID]);
  if (direct.code === 0) return { ok: true, via: 'gnome-extensions' };
  const got = await run('gsettings', ['get', 'org.gnome.shell', 'enabled-extensions']);
  if (got.code !== 0) return { ok: false, via: 'gsettings', error: got.stderr.trim() || 'gsettings is not available' };
  const enabled = parseStrv(got.stdout);
  if (!enabled.includes(UUID)) {
    const set = await run('gsettings', ['set', 'org.gnome.shell', 'enabled-extensions', formatStrv([...enabled, UUID])]);
    if (set.code !== 0) return { ok: false, via: 'gsettings', error: set.stderr.trim() || 'gsettings refused the change' };
  }
  // A uuid in disabled-extensions wins over enabled-extensions; take it out of there.
  const off = await run('gsettings', ['get', 'org.gnome.shell', 'disabled-extensions']);
  if (off.code === 0 && parseStrv(off.stdout).includes(UUID)) {
    await run('gsettings', ['set', 'org.gnome.shell', 'disabled-extensions', formatStrv(parseStrv(off.stdout).filter((u) => u !== UUID))]);
  }
  return { ok: true, via: 'gsettings' };
}

/**
 * Read `gnome-extensions info <uuid>` into one of STATES.
 *   ACTIVE (ENABLED before GNOME 45)          'active'
 *   ERROR, OUT OF DATE                        'error' (detail says which)
 *   known to the shell but not running        'disabled'
 *   unknown to the shell, files in place      'needs-logout'
 *   unknown, no files                         'not-installed'
 */
function stateFromInfo({ code, stdout, stderr }, { installed }) {
  const text = `${stdout}\n${stderr}`;
  const state = (/^\s*State:\s*(.+?)\s*$/mi.exec(stdout) || [])[1] || '';
  const enabled = (/^\s*Enabled:\s*(\w+)/mi.exec(stdout) || [])[1] || '';
  if (code !== 0 || !state) {
    if (/doesn.t exist|does not exist|not exist/i.test(text) || code === 2 || !state) {
      return installed ? { state: 'needs-logout', detail: '' } : { state: 'not-installed', detail: '' };
    }
  }
  const s = state.toUpperCase();
  if (s === 'ACTIVE' || s === 'ENABLED') return { state: 'active', detail: '' };
  if (s === 'ERROR') return { state: 'error', detail: 'error' };
  if (s === 'OUT OF DATE') return { state: 'error', detail: 'out-of-date' };
  if (/^no$/i.test(enabled) || s === 'INACTIVE' || s === 'DISABLED' || s === 'INITIALIZED') return { state: 'disabled', detail: s.toLowerCase() };
  // ACTIVATING / DEACTIVATING / DOWNLOADING: in between; treat as not on yet.
  return { state: 'disabled', detail: s.toLowerCase() };
}

async function readState({ run = runReal, env = process.env, home = os.homedir(), fs = fsReal } = {}) {
  const installed = fs.existsSync(path.join(userExtensionDir({ env, home }), 'metadata.json'));
  const info = await run('gnome-extensions', ['info', UUID]);
  return stateFromInfo(info, { installed });
}

/**
 * Make sure the extension is installed and turned on, then say where it stands.
 * `force` = the user just turned the wallpaper on: enable again even if it was turned off in the
 * Extensions app (that is what they asked for now).
 * @returns {Promise<{ state: string, detail: string, copied: boolean, error?: string }>}
 */
async function prepare({ source, run = runReal, env = process.env, home = os.homedir(), fs = fsReal, force = false } = {}) {
  const files = installFiles({ source, env, home, fs });
  if (!files.ok) return { state: 'error', detail: 'install', copied: false, error: files.error };
  let now = await readState({ run, env, home, fs });
  if (now.state === 'active' && !files.copied) return { ...now, copied: false };
  if (files.copied || now.state === 'needs-logout' || now.state === 'not-installed' || (force && now.state === 'disabled')) {
    const on = await enable({ run });
    if (!on.ok) return { state: 'error', detail: 'enable', copied: files.copied, error: on.error };
    now = await readState({ run, env, home, fs });
  }
  return { ...now, copied: files.copied };
}

/** Read the extension's state file; null when it is not there or not JSON. */
function readAttached({ env = process.env, fs = fsReal } = {}) {
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile({ env }), 'utf8'));
    return raw && typeof raw === 'object' ? raw : null;
  } catch {
    return null;
  }
}

/**
 * Did the extension take our window? True when the state file says attached for this process
 * (pid 0 = the shell could not tell the pid) and was written after `since`.
 */
function isAttached(state, { pid, since = 0 }) {
  if (!state || state.attached !== true) return false;
  if (Number(state.at) < since) return false;
  return !state.pid || !pid || state.pid === pid;
}

/** Poll the state file until the window is attached or `timeoutMs` passes. */
async function waitAttached({ pid = process.pid, since = 0, timeoutMs = 8000, everyMs = 250, env = process.env, fs = fsReal } = {}) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    if (isAttached(readAttached({ env, fs }), { pid, since })) return true;
    if (Date.now() >= end) return false;
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

module.exports = {
  UUID, WINDOW_TITLE, FILES, STATES,
  supportInfo, userExtensionDir, sourceDir, stateFile, installFiles, enable, stateFromInfo, readState, prepare,
  readAttached, isAttached, waitAttached, parseStrv, formatStrv, onPath,
};

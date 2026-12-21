'use strict';
/**
 * Linux desktop pieces the Windows code does through PowerShell, the registry and the Start menu:
 *
 *   screenshotPng()        the whole screen through the desktop portal (works on Wayland)
 *   listWindows()          open windows and the focused one, through the accessibility service: the
 *                          engine's screen helper in its read-only mode (`linux_screen_helper.py
 *                          --serve --reads`), the same AT-SPI reader the engine and the computer
 *                          sidecar use; it opens no screen sharing and asks the user nothing
 *   findDesktopApp(name)   an installed app by the name shown in the launcher (.desktop files);
 *                          the catalog itself is the platform layer's (electron/platform/apps.js)
 *   openApplication(name)  start it, without a shell
 *
 * The first two run a small script on the SYSTEM Python (/usr/bin/python3), because PyGObject
 * belongs to the desktop. They ship as plain files (jarvis-computer/, jarvis-voice/jarvis_voice/).
 */
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SYSTEM_PYTHON = '/usr/bin/python3';

function helperScript(name, { resourcesPath = process.resourcesPath, exists = fs.existsSync } = {}) {
  const candidates = [
    resourcesPath ? path.join(resourcesPath, 'jarvis-computer', name) : null,
    path.join(__dirname, '..', '..', 'jarvis-computer', name),
  ];
  return candidates.find((file) => file && exists(file)) || null;
}

/** Runs a helper and returns its JSON answer (the last line of stdout). Rejects with a plain reason. */
function runHelper(name, args = [], { timeout = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    const script = helperScript(name);
    if (!script) return reject(new Error(`${name} is missing from this copy of Jarvis`));
    if (!fs.existsSync(SYSTEM_PYTHON)) return reject(new Error(`${SYSTEM_PYTHON} not found`));
    // A clean environment for the system interpreter: nothing from a bundled venv leaks in.
    const env = { ...process.env };
    for (const key of ['PYTHONHOME', 'PYTHONPATH', 'VIRTUAL_ENV', '__PYVENV_LAUNCHER__']) delete env[key];
    execFile(SYSTEM_PYTHON, ['-I', script, ...args], { timeout, env, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const line = String(stdout || '').trim().split('\n').pop() || '';
      let answer = null;
      try { answer = JSON.parse(line); } catch { /* no answer */ }
      if (answer && answer.ok) return resolve(answer);
      reject(new Error((answer && answer.error) || String(stderr || err?.message || 'no answer').trim().slice(-300)));
    });
  });
}

/** PNG bytes of the whole screen. The portal's file in the Pictures folder is removed. */
async function screenshotPng() {
  const answer = await runHelper('portal_screenshot.py', ['--timeout', '15'], { timeout: 25000 });
  const file = String(answer.path || '');
  try { return await fs.promises.readFile(file); }
  finally { fs.promises.unlink(file).catch(() => { /* already gone */ }); }
}

/** The engine's screen helper (jarvis-voice/jarvis_voice/linux_screen_helper.py), or null. */
function screenHelperScript({ resourcesPath = process.resourcesPath, exists = fs.existsSync } = {}) {
  const rel = ['jarvis-voice', 'jarvis_voice', 'linux_screen_helper.py'];
  const candidates = [
    resourcesPath ? path.join(resourcesPath, ...rel) : null,
    path.join(__dirname, '..', '..', ...rel),
  ];
  return candidates.find((file) => file && exists(file)) || null;
}

/**
 * One read of the screen helper's read-only mode: starts `--serve --reads`, sends the command,
 * ends its stdin and resolves the answer. Rejects with a plain reason.
 */
function runReads(op, { timeout = 10000, start = spawn, script = screenHelperScript(), python = SYSTEM_PYTHON, exists = fs.existsSync } = {}) {
  return new Promise((resolve, reject) => {
    if (!script) return reject(new Error('linux_screen_helper.py is missing from this copy of Jarvis'));
    if (!exists(python)) return reject(new Error(`${python} not found`));
    const env = { ...process.env };
    for (const key of ['PYTHONHOME', 'PYTHONPATH', 'VIRTUAL_ENV', '__PYVENV_LAUNCHER__']) delete env[key];
    let child;
    try { child = start(python, ['-I', script, '--serve', '--reads'], { stdio: ['pipe', 'pipe', 'ignore'], env }); }
    catch (err) { return reject(new Error(`the window reader did not start (${err.message})`)); }
    let done = false;
    let rest = '';
    const lines = [];
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { child.stdin.end(); } catch { /* gone */ }
      if (err) { try { child.kill(); } catch { /* gone */ } reject(err); } else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error('the window reader did not answer in time')), timeout);
    child.on('error', (err) => finish(new Error(`the window reader did not start (${err.message})`)));
    child.on('exit', () => finish(new Error('the window reader stopped')));
    child.stdin.on?.('error', () => { /* the exit handler reports it */ });
    child.stdout.setEncoding?.('utf8');
    child.stdout.on('data', (chunk) => {
      const parts = (rest + chunk).split('\n');
      rest = parts.pop();
      for (const part of parts) {
        let msg;
        try { msg = JSON.parse(part); } catch { continue; }
        lines.push(msg);
        if (lines.length === 1) {
          if (!msg.ready) return finish(new Error(String(msg.error || 'the accessibility service is not available')));
          child.stdin.write(`${JSON.stringify({ op })}\n`);
        } else {
          return msg.ok ? finish(null, msg) : finish(new Error(String(msg.error || 'the window list could not be read')));
        }
      }
    });
  });
}

// The desktop's own surfaces: not windows a person would name (as linux_windows.py).
const SHELL_APPS = new Set(['gnome-shell', 'gjs', 'plasmashell', 'xdg-desktop-portal-gnome', 'xdg-desktop-portal-gtk', 'ibus-extension-gtk3', 'mutter-x11-frames']);

/** The helper's windows in this module's shape. No positions: Wayland gives none. */
function windowsFromReader(raw) {
  return (Array.isArray(raw) ? raw : [])
    .filter((w) => w && !SHELL_APPS.has(String(w.app || '')) && (w.title || w.active))
    .map((w) => ({
      title: String(w.title || ''), processName: String(w.app || ''), pid: Number(w.pid) || 0,
      active: Boolean(w.active), minimized: Boolean(w.iconified), x: 0, y: 0, width: 0, height: 0,
    }));
}

/** [{ title, processName, pid, active, minimized, x, y, width, height }] */
async function listWindows(options) {
  const answer = await runReads('windows', options);
  return windowsFromReader(answer.windows);
}

/** The focused window, or null. */
function pickActive(windows) {
  const active = windows.filter((w) => w.active);
  return active.find((w) => w.title) || active[0] || null;
}

// ── Installed apps: the platform layer's one catalog (electron/platform/apps.js) ──────────────

const {
  desktopDirs, parseDesktopEntry, execToArgv, readEntries, matchEntry, findDesktopApp, ALIASES,
} = require('../platform/apps');

/** Starts an installed app by name. Resolves '' on success, or a message. */
function openApplication(appName, { start = spawn } = {}) {
  const app = findDesktopApp(appName);
  if (!app) return Promise.resolve({ error: `Could not find an application called "${appName}" on this PC.` });
  return new Promise((resolve) => {
    let child;
    try { child = start(app.argv[0], app.argv.slice(1), { detached: true, stdio: 'ignore', cwd: os.homedir() }); }
    catch (err) { return resolve({ error: err?.message || 'failed' }); }
    let done = false;
    const finish = (value) => { if (!done) { done = true; resolve(value); } };
    child.once('error', (err) => finish({ error: err?.message || 'failed' }));
    child.once('spawn', () => { try { child.unref(); } catch { /* fine */ } finish({ name: app.name }); });
    setTimeout(() => finish({ name: app.name }), 1500);
  });
}

module.exports = {
  SYSTEM_PYTHON, helperScript, runHelper, screenshotPng, listWindows, pickActive, screenHelperScript, runReads, windowsFromReader,
  desktopDirs, parseDesktopEntry, execToArgv, readEntries, matchEntry, findDesktopApp, openApplication, ALIASES,
};

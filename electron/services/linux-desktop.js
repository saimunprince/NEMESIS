'use strict';
/**
 * Linux desktop pieces the Windows code does through PowerShell, the registry and the Start menu:
 *
 *   screenshotPng()        the whole screen through the desktop portal (works on Wayland)
 *   listWindows()          open windows and the focused one, through the accessibility service
 *   findDesktopApp(name)   an installed app by the name shown in the launcher (.desktop files);
 *                          the catalog itself is the platform layer's (electron/platform/apps.js)
 *   openApplication(name)  start it, without a shell
 *
 * The first two run a small script on the SYSTEM Python (/usr/bin/python3), because PyGObject
 * belongs to the desktop. The scripts live in jarvis-computer/ so they ship as plain files.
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

/** [{ title, processName, pid, active, x, y, width, height }] */
async function listWindows() {
  const answer = await runHelper('linux_windows.py', [], { timeout: 10000 });
  return Array.isArray(answer.windows) ? answer.windows : [];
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
  SYSTEM_PYTHON, helperScript, runHelper, screenshotPng, listWindows, pickActive,
  desktopDirs, parseDesktopEntry, execToArgv, readEntries, matchEntry, findDesktopApp, openApplication, ALIASES,
};

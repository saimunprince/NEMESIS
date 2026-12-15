'use strict';
/**
 * Linux desktop pieces the Windows code does through PowerShell, the registry and the Start menu:
 *
 *   screenshotPng()        the whole screen through the desktop portal (works on Wayland)
 *   listWindows()          open windows and the focused one, through the accessibility service
 *   findDesktopApp(name)   an installed app by the name shown in the launcher (.desktop files)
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

// ── Installed apps (.desktop entries) ────────────────────────────────────────

function desktopDirs({ env = process.env, home = os.homedir(), exists = fs.existsSync } = {}) {
  const dataHome = env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  const dataDirs = (env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':');
  const roots = [dataHome, ...dataDirs, '/var/lib/flatpak/exports/share', path.join(dataHome, 'flatpak', 'exports', 'share'), '/var/lib/snapd/desktop'];
  const out = [];
  for (const root of roots) {
    const dir = root ? path.join(root, 'applications') : '';
    if (dir && !out.includes(dir) && exists(dir)) out.push(dir);
  }
  return out;
}

/** Name / Exec of one .desktop file's [Desktop Entry] section, or null when it is not a launchable app. */
function parseDesktopEntry(text) {
  const entry = {};
  let section = '';
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('[')) { section = line; continue; }
    if (section !== '[Desktop Entry]' || !line || line.startsWith('#')) continue;
    const at = line.indexOf('=');
    if (at < 1) continue;
    const key = line.slice(0, at).trim();
    if (['Name', 'GenericName', 'Exec', 'Type', 'NoDisplay', 'Hidden'].includes(key) && !(key in entry)) entry[key] = line.slice(at + 1).trim();
  }
  if ((entry.Type || 'Application') !== 'Application' || !entry.Exec || !entry.Name) return null;
  if (/^true$/i.test(entry.Hidden || '') || /^true$/i.test(entry.NoDisplay || '')) return null;
  return entry;
}

/** The Exec line as program + arguments: quotes honoured, field codes (%U, %f …) dropped. No shell. */
function execToArgv(exec) {
  const out = [];
  let current = '';
  let quoted = false;
  let has = false;
  const text = String(exec || '');
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '\\' && i + 1 < text.length) { current += text[i + 1]; i += 1; }
      else if (ch === '"') quoted = false;
      else current += ch;
    } else if (ch === '"') { quoted = true; has = true; }
    else if (/\s/.test(ch)) { if (has || current) out.push(current); current = ''; has = false; }
    else current += ch;
  }
  if (has || current) out.push(current);
  return out
    .filter((part) => !/^%[a-zA-Z]$/.test(part))
    .map((part) => part.replace(/%%/g, '\0').replace(/%[a-zA-Z]/g, '').replace(/\0/g, '%'));
}

function readEntries(dirs, { readdir = fs.readdirSync, read = fs.readFileSync } = {}) {
  const entries = [];
  const seen = new Set();
  const walk = (dir, depth) => {
    let names = [];
    try { names = readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const item of names.sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(dir, item.name);
      if (item.isDirectory()) { if (depth < 3) walk(file, depth + 1); continue; }
      if (!item.name.endsWith('.desktop') || seen.has(item.name)) continue;
      seen.add(item.name); // the user's own folder comes first and wins
      let entry = null;
      try { entry = parseDesktopEntry(read(file, 'utf8')); } catch { /* unreadable */ }
      if (entry) entries.push({ file, id: item.name.slice(0, -'.desktop'.length), name: entry.Name, generic: entry.GenericName || '', exec: entry.Exec });
    }
  };
  for (const dir of dirs) walk(dir, 0);
  return entries;
}

// Names people say that are Windows apps, or generic, → what to look for here, best first.
const ALIASES = Object.freeze({
  'file explorer': ['files', 'nautilus', 'dolphin', 'thunar', 'nemo', 'file manager'],
  'explorer': ['files', 'nautilus', 'dolphin', 'thunar', 'nemo', 'file manager'],
  'file manager': ['files', 'nautilus', 'dolphin', 'thunar', 'nemo'],
  'notepad': ['text editor', 'gedit', 'kate', 'mousepad'],
  'cmd': ['terminal', 'console', 'konsole'], 'command prompt': ['terminal', 'console', 'konsole'],
  'powershell': ['terminal', 'console', 'konsole'], 'windows terminal': ['terminal', 'console', 'konsole'],
  'terminal': ['terminal', 'console', 'konsole', 'xterm'],
  'task manager': ['system monitor', 'resources', 'mission center'],
  'control panel': ['settings', 'system settings'], 'windows settings': ['settings', 'system settings'],
  'calc': ['calculator'], 'paint': ['drawing', 'kolourpaint', 'gimp'], 'mspaint': ['drawing', 'kolourpaint', 'gimp'],
  'chrome': ['google chrome', 'chromium'], 'edge': ['microsoft edge'],
  'vs code': ['visual studio code', 'code', 'vscodium'], 'vscode': ['visual studio code', 'code', 'vscodium'], 'code': ['visual studio code', 'code'],
  'word': ['libreoffice writer', 'writer'], 'microsoft word': ['libreoffice writer', 'writer'],
  'excel': ['libreoffice calc'], 'microsoft excel': ['libreoffice calc'],
  'powerpoint': ['libreoffice impress', 'impress'], 'microsoft powerpoint': ['libreoffice impress', 'impress'],
  'snipping tool': ['screenshot'], 'snip & sketch': ['screenshot'], 'snip and sketch': ['screenshot'],
  'obs': ['obs studio'], 'vlc': ['vlc media player', 'vlc'],
});

/** The running desktop's names, lower case: XDG_CURRENT_DESKTOP is a list ("ubuntu:GNOME", "COSMIC"). */
function currentDesktops(value = process.env.XDG_CURRENT_DESKTOP) {
  return String(value || '').split(':').map((d) => d.trim().toLowerCase()).filter(Boolean);
}

function matchEntry(entries, wanted, desktops = []) {
  const want = wanted.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!want) return null;
  const idOf = (e) => e.id.toLowerCase();
  return (
    entries.find((e) => e.name.toLowerCase() === want)
    || entries.find((e) => idOf(e) === want || idOf(e).split('.').pop() === want || idOf(e) === want.replace(/ /g, '-'))
    // The desktop's own app ("COSMIC Settings" on COSMIC) before another app's kind or a shorter partial name (Qt5 Settings).
    || entries.find((e) => desktops.some((d) => e.name.toLowerCase() === `${d} ${want}`))
    || entries.find((e) => e.generic.toLowerCase() === want)
    || entries.filter((e) => e.name.toLowerCase().includes(want) || (e.generic && e.generic.toLowerCase().includes(want)))
      .sort((a, b) => a.name.length - b.name.length)[0]
    || null
  );
}

/** { file, name, argv } for an app name, or null. `entries` is for tests. */
function findDesktopApp(appName, { entries = null, dirs = null, desktop = process.env.XDG_CURRENT_DESKTOP } = {}) {
  const raw = String(appName || '').replace(/\.exe$/i, '').trim();
  // A bare name: letters, digits, spaces and a few safe signs. Never a path or a command.
  if (!/^[\p{L}\p{N} ._+'()&-]{1,80}$/u.test(raw) || raw.includes('..')) return null;
  const list = entries || readEntries(dirs || desktopDirs());
  const key = raw.toLowerCase().replace(/\s+/g, ' ');
  const tries = [raw, ...(Object.prototype.hasOwnProperty.call(ALIASES, key) ? ALIASES[key] : [])];
  // An alias for a Windows-only name ("notepad") goes first: a partial match on the raw word would be a guess.
  const order = Object.prototype.hasOwnProperty.call(ALIASES, key) ? [...ALIASES[key], raw] : tries;
  for (const name of order) {
    const hit = matchEntry(list, name, currentDesktops(desktop));
    if (!hit) continue;
    const argv = execToArgv(hit.exec);
    if (argv.length) return { file: hit.file, name: hit.name, argv };
  }
  return null;
}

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

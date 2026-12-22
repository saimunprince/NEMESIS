'use strict';
// The installed apps, read one way for the Electron side: the one catalog function, findApp(),
// that every part of electron/ asks when it looks for an app by the name a person says
// (quick-actions.js through main.js, linux-desktop.js openApplication). The engine has its own
// catalog in Python (jarvis-voice/jarvis_voice/apps.py) with the same rules; the two sides are not
// joined (Electron does not call the engine for this).
//
//   Linux    the desktop's launcher entries (.desktop files: the user's, the system's, Flatpak,
//            Snap), matched by name, file id, the desktop's own app, kind (GenericName), then the
//            shortest partial name; Windows names people say ("notepad", "cmd") go through ALIASES.
//   Windows  the Start menu shortcuts (.lnk): all users first, then the user's own (apps.py
//            start_menu_shortcuts); started through explorer.exe, which follows the shortcut.
//   macOS    the .app bundles in /Applications, /System/Applications and ~/Applications, one level
//            of sub-folder (Utilities) (apps.py MacApps); started with `open`.
//   On Windows and macOS a name is matched as apps.py pick_app / best_app does: the app's own name
//   exactly, then a whole word of a name, then any part of one; the shortest name wins a tie.
//   Uninstallers are left out everywhere.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { current } = require('./index');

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

// ── Windows and macOS ───────────────────────────────────────────────────────

/** Lower case, letters and digits only, single spaces (apps.py normalise). */
const normalise = (text) => String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
const isUninstaller = (name) => normalise(name).replace(/ /g, '').includes('uninstall');
const SAFE_NAME = /^[\p{L}\p{N} ._+'()&-]{1,80}$/u;

/** The Start menu folders, all users first (apps.py start_menu_dirs). */
function startMenuDirs({ env = process.env } = {}) {
  return [env.ProgramData, env.APPDATA].filter(Boolean).map((base) => path.join(base, 'Microsoft', 'Windows', 'Start Menu', 'Programs'));
}

/** The Applications folders (apps.py mac_dirs). */
function macDirs({ home = os.homedir() } = {}) {
  return ['/Applications', '/System/Applications', path.join(home, 'Applications')];
}

/** Every Start menu shortcut under `dirs`: { name, file }, uninstallers left out. */
function readShortcuts(dirs, { readdir = fs.readdirSync } = {}) {
  const out = [];
  const walk = (dir, depth) => {
    let items = [];
    try { items = readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const item of items.sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(dir, item.name);
      if (item.isDirectory()) { if (depth < 4) walk(file, depth + 1); continue; }
      if (!/\.lnk$/i.test(item.name)) continue;
      const name = item.name.slice(0, -4);
      if (!isUninstaller(name)) out.push({ name, file });
    }
  };
  for (const dir of dirs) walk(dir, 0);
  return out;
}

/** Every .app bundle in `dirs` (and one level of sub-folder): { name, file }; the first of one name wins. */
function readBundles(dirs, { readdir = fs.readdirSync } = {}) {
  const out = [];
  const seen = new Set();
  const add = (dir, depth) => {
    let items = [];
    try { items = readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const item of items.sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(dir, item.name);
      if (item.name.endsWith('.app')) {
        const name = item.name.slice(0, -4);
        if (!seen.has(name.toLowerCase()) && !isUninstaller(name)) { seen.add(name.toLowerCase()); out.push({ name, file }); }
      } else if (depth === 0 && !item.name.startsWith('.') && item.isDirectory()) add(file, 1);
    }
  };
  for (const dir of dirs) add(dir, 0);
  return out;
}

/** The app a name means (apps.py best_app): own name exactly, whole word, any part; shortest in a tier. */
function pickApp(apps, query) {
  const wanted = normalise(query);
  if (!wanted) return null;
  const tiers = { 3: [], 2: [], 1: [] };
  for (const app of apps) {
    const text = normalise(app.name);
    if (!text) continue;
    if (text === wanted) tiers[3].push(app);
    else if (` ${text} `.includes(` ${wanted} `)) tiers[2].push(app);
    else if (text.includes(wanted)) tiers[1].push(app);
  }
  for (const tier of [3, 2, 1]) {
    if (tiers[tier].length) return tiers[tier].reduce((best, app) => (app.name.length < best.name.length ? app : best));
  }
  return null;
}

// Names people say → the app's name on that OS, tried after the name itself.
const OTHER_ALIASES = Object.freeze({
  windows: Object.freeze({
    chrome: ['google chrome'], edge: ['microsoft edge'], 'vs code': ['visual studio code'], vscode: ['visual studio code'],
    word: ['microsoft word'], excel: ['microsoft excel'], powerpoint: ['microsoft powerpoint'], vlc: ['vlc media player'], obs: ['obs studio'],
  }),
  macos: Object.freeze({
    notepad: ['textedit'], 'text editor': ['textedit'], 'task manager': ['activity monitor'], calc: ['calculator'],
    'control panel': ['system settings', 'system preferences'], settings: ['system settings', 'system preferences'],
    'snipping tool': ['screenshot'], chrome: ['google chrome'], edge: ['microsoft edge'],
    'vs code': ['visual studio code'], vscode: ['visual studio code'], code: ['visual studio code'],
    word: ['microsoft word'], excel: ['microsoft excel'], powerpoint: ['microsoft powerpoint'], 'file explorer': ['finder'], explorer: ['finder'],
  }),
});

/**
 * { file, name, argv } on Windows (a Start menu shortcut) or macOS (an .app bundle), or null.
 * `apps` / `dirs` / `env` / `home` / `readdir` are for tests.
 */
function findOtherApp(appName, { os: system, apps = null, dirs = null, env = process.env, home = os.homedir(), readdir = fs.readdirSync } = {}) {
  const raw = String(appName || '').replace(/\.(exe|app|lnk)$/i, '').trim();
  if (!SAFE_NAME.test(raw) || raw.includes('..')) return null;
  const list = apps || (system === 'windows'
    ? readShortcuts(dirs || startMenuDirs({ env }), { readdir })
    : readBundles(dirs || macDirs({ home }), { readdir }));
  const key = raw.toLowerCase().replace(/\s+/g, ' ');
  const aliases = OTHER_ALIASES[system] || {};
  const tries = [raw, ...(Object.prototype.hasOwnProperty.call(aliases, key) ? aliases[key] : [])];
  for (const name of tries) {
    const hit = pickApp(list, name);
    if (!hit) continue;
    // No shell: explorer.exe follows the shortcut as a double-click would; `open` starts the bundle.
    const argv = system === 'windows' ? ['explorer.exe', hit.file] : ['open', hit.file];
    return { file: hit.file, name: hit.name, argv };
  }
  return null;
}

/**
 * The one catalog function: { file, name, argv } for an app name on this OS, or null.
 * `os` and the rest are for tests; the running app passes only the name.
 */
function findApp(appName, { os: system = current().os, ...options } = {}) {
  if (system === 'linux') return findDesktopApp(appName, options);
  if (system === 'windows' || system === 'macos') return findOtherApp(appName, { ...options, os: system });
  return null;
}

module.exports = {
  findApp, findDesktopApp, findOtherApp, startMenuDirs, macDirs, readShortcuts, readBundles, pickApp, OTHER_ALIASES, desktopDirs, parseDesktopEntry, execToArgv, readEntries, matchEntry, currentDesktops, ALIASES,
};

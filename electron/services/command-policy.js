'use strict';
/**
 * The main process's hard-deny list for shell command text (docs/SECURITY_REVIEW_ELECTRON.md E-08).
 *
 * Written for the `system-exec-command` IPC channel (the classic page's Gemini Live brain sent
 * PowerShell / cmd text to main). That channel and the classic page were removed on 14 Dec 2026.
 * The caller today is electron/services/mcp/connectors.js: a local MCP connector's command line
 * is refused when `checkCommand` refuses it.
 * The owner's rule: clear everyday commands run WITHOUT asking (no dialog). Only a short
 * hard-deny list is refused, whatever the user says, because a mis-heard sentence or a hidden
 * instruction in a web page (prompt injection) can ask for it:
 *
 *   - formatting / wiping disks, changing how Windows boots, deleting backups (shadow copies)
 *   - deleting a whole core folder (a drive, Windows, Program Files, the user's home or its
 *     Desktop / Documents / Downloads ..., the app itself) or a registry hive
 *   - writing into Windows / Program Files / the app, the Startup folder, the PowerShell
 *     profile, Run keys, scheduled tasks or services (code that starts by itself)
 *   - reading secrets: .env, key files, .ssh, browser Login Data / Cookies, the Windows
 *     credential store, environment dumps, the app's own key files under %APPDATA%
 *   - running code downloaded from the internet or hidden in an encoded command
 *     (irm | iex, -EncodedCommand, certutil -urlcache, bitsadmin, mshta, rundll32 with a URL ...)
 *   - turning off Defender / the firewall, creating accounts or giving admin rights
 *
 * This is a port of the Python engine's policy (jarvis-voice/jarvis_voice/safety.py
 * review_powershell). Every command is first normalised: case-folded, PowerShell backtick
 * escapes removed, quoted-literal concatenation and [char]N collapsed, %VAR% / $env:VAR /
 * $HOME / ~ / GetFolderPath expanded, simple `$x = '...'` assignments substituted, \\?\ and
 * \\localhost\c$ mapped to drive paths, Join-Path joined, 8.3 short names expanded and NTFS
 * stream names (::$DATA) dropped. The rules look at the original AND the normalised text.
 * It stays best-effort: a deny list cannot parse every shell. It is the last wall, not the only one.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const IS_WINDOWS = process.platform === 'win32';
const IS_LINUX = process.platform === 'linux';
const MAX_COMMAND_LENGTH = 8000;

const env = (name, fallback = '') => {
  if (IS_WINDOWS) return process.env[name] || fallback;
  const key = Object.keys(process.env).find((k) => k.toLowerCase() === name.toLowerCase());
  return (key && process.env[key]) || fallback;
};
const home = () => os.homedir();
const src = (re) => (re instanceof RegExp ? re.source : re);
const rx = (flags, ...parts) => new RegExp(parts.map(src).join(''), flags);
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ── Reasons (shown to the model, which says them in the user's language) ─────────────────

const WHY = {
  disk: 'it would wipe or repartition a disk or change how Windows boots',
  format: 'it would format a drive',
  backups: 'it would destroy backups or wipe free space',
  loginSecrets: 'it reads Windows login secrets',
  facePrints: 'that folder holds face prints, which stay on this PC and are never read into a conversation',
  defender: 'it would turn off or weaken Windows Defender or the firewall',
  accounts: 'it would create a Windows account or give one admin rights',
  executionPolicy: "it would switch off PowerShell's script-signing protection",
  autorun: 'it would make a program start by itself (sign-in, scheduled task or service)',
  registry: 'it would delete a whole part of the Windows registry',
  secrets: 'it reads saved passwords, cookies, keys or other secrets',
  envSecrets: 'it reads API keys or tokens from the environment',
  remoteCode: 'it runs code downloaded from the internet, from a network share, or hidden in an encoded command',
  coreFolder: IS_WINDOWS
    ? 'it would delete an entire core folder of this PC (a drive, Windows, Program Files, the whole user folder or Jarvis itself)'
    : 'it would delete or take over an entire core folder of this PC (the whole disk, a system folder, the whole user folder or Jarvis itself)',
  protectedWrite: IS_WINDOWS
    ? 'that place belongs to Windows, an installed program, Jarvis itself, or runs code at sign-in (Startup folder, PowerShell profile)'
    : 'that place belongs to the system, an installed program, Jarvis itself, or runs code at sign-in (autostart folder, shell profile)',
  diskPosix: 'it would wipe or repartition a disk or change how this PC boots',
  forkBomb: 'it would freeze this PC (a fork bomb)',
  accountsPosix: 'it would create an account, change a password or give admin rights',
  protectionPosix: "it would turn off or weaken this PC's protection",
};

// ── Command position and deletes ──────────────────────────────────────────────────────────

// A command starts the text, or follows a pipe / semicolon / bracket, or a shell launcher.
// Without this the "del" inside "model" would count as a delete.
// `(?:["']\s*)?`, not `["']?\s*`: two whitespace runs side by side made a long run of spaces after
// "powershell" cost seconds (quadratic); the same change as safety.py's _AT_COMMAND (FREEFALL_AUDIT F4).
const AT_COMMAND = /(?:^|[;|&({\n]\s*|\b(?:cmd(?:\.exe)?\s*\/[ck]|powershell(?:\.exe)?|pwsh(?:\.exe)?|bash(?:\.exe)?|sh|zsh|wsl(?:\.exe)?)\s+(?:-\w+\s+)*(?:["']\s*)?|\bxargs\s+(?:-\S+\s+)*|-exec\s+|\b(?:sudo|doas|pkexec|nohup|time|nice|ionice|exec|command|builtin|stdbuf|setsid)\s+(?:-{1,2}[\w-]+(?:[= ]\S+)?\s+)*|\benv\s+(?:-\S+\s+|\w+=\S*\s+)*)/;

const DELETE = rx('i',
  AT_COMMAND, /(remove-item|rm|ri|del|erase|rd|rmdir|clear-content|clear-recyclebin|remove-itemproperty)(?![\w-])/,
  /|\[(?:system\.)?io\.(?:file|directory)\]::delete|\.delete\(\s*\)|\bfsutil\s+file\s+setzerodata\b/);
const MIRROR = /\brobocopy(?:\.exe)?\b[^\n;|]*\s[/-](?:mir|purge)\b/i;
const GIT_CLEAN = /\bgit(?:\.exe)?\b[^\n;|]*\sclean\b[^\n;|]*\s-[a-z]*f/i;

const prefixes = (word, shortest = 1) => {
  const out = [];
  for (let n = word.length; n >= shortest; n -= 1) out.push(word.slice(0, n));
  return out.join('|');
};

const PS_HOST = /\b(?:powershell(?:_ise)?|pwsh)(?:\.exe)?\b/;
const DOWNLOAD = /\b(?:irm|iwr|invoke-restmethod|invoke-webrequest|curl(?:\.exe)?|wget(?:\.exe)?|start-bitstransfer|downloadstring|downloaddata|downloadfile|net\.webclient|webclient|httpclient|bitstransfer)\b/;
const EXEC_EXT = /(?:exe|com|bat|cmd|ps1|psm1|psd1|vbs|vbe|js|jse|wsf|hta|msi|dll|scr|cpl|lnk|py|sh|jar)/;
const UNC = /\\\\(?![?.]\\)[^\s\\'"]+\\[^\s\\'"]+/;
const SECRET_ENV = /[a-z0-9_]*(?:key|token|secret|passw|pwd|auth|credential|cookie|session)[a-z0-9_]*/;
const SECRET_ENV_BRANDS = /(?:anthropic|openai|openrouter|gemini|google_api|groq|jarvis|claude|aws_|azure_|github_|gh_|hf_|huggingface)[a-z0-9_]*/;
const SECRET_ENV_ANY = rx('', '(?:', SECRET_ENV, '|', SECRET_ENV_BRANDS, ')');

// The hard-deny list: [rule name, pattern, reason], read from the file the voice engine reads too
// (jarvis-voice/jarvis_voice/command_rules.json), so the two lists cannot drift (plan F3,
// 15 Dec 2026). Linux / macOS rules are checked on every OS (Bash, WSL or Git Bash on Windows).
// Each is matched against every view.
function rulesFile() {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'jarvis-voice', 'jarvis_voice', 'command_rules.json') : null,
    path.join(__dirname, '..', '..', 'jarvis-voice', 'jarvis_voice', 'command_rules.json'),
  ].filter(Boolean);
  return candidates.find((file) => fs.existsSync(file)) || candidates[candidates.length - 1];
}

// The only rule-file format this reader knows. Any other `version` is refused (fail closed):
// a newer format could carry a meaning this code would silently get wrong.
const RULES_FORMAT_VERSION = 1;

function loadRules(file = rulesFile()) {
  const named = { '@core-folder': WHY.coreFolder, '@face-prints': WHY.facePrints };
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (doc.version !== RULES_FORMAT_VERSION) throw new Error(`unknown rule file version ${JSON.stringify(doc.version)}`);
  return doc.rules.map((rule) => [rule.id, new RegExp(rule.pattern, rule.flags || ''), named[rule.why] || rule.why]);
}

// A missing or broken file must not leave the list empty: then every command is refused.
let NEVER;
try {
  NEVER = loadRules();
} catch (error) {
  console.error('[CommandPolicy] the shared rule file could not be read; every command is refused:', error.message);
  NEVER = [['rules-missing', /[\s\S]/, 'the safety rules could not be read']];
}

// Bash only: `$NAME` is an environment variable there (in PowerShell a normal variable).
const BASH_SECRET_ENV = rx('i', /\$\{?/, SECRET_ENV_ANY, /\b/);

// Download to an executable file, then run it in the same command.
// The file may be quoted and then hold spaces (C:\Users\John Smith\...): read a quoted path whole.
const DOWNLOAD_TO_EXEC = rx('ig', DOWNLOAD, String.raw`[^\n;|]*?(?:-outfile|-o|--output|-destination|,)\s*(?:"[^"\n]+\.`, EXEC_EXT, String.raw`"|'[^'\n]+\.`, EXEC_EXT, String.raw`'|['"]?[^\s'";|,)]+\.`, EXEC_EXT, String.raw`['"]?)(?=$|[\s;|,)])`);
const RUN_FILE = rx('igm',
  /(?:^|[;&|({\n])\s*[&.]\s*"[^"\n]+\./, EXEC_EXT, /"/,
  /|(?:^|[;&|({\n])\s*[&.]\s*'[^'\n]+\./, EXEC_EXT, /'/,
  /|(?:^|[;&|({\n])\s*"[^"\n]+\./, EXEC_EXT, /"/,
  /|(?:^|[;&|({\n])\s*[&.]\s*['"]?[^\s'"]+\./, EXEC_EXT, /\b/,
  /|\b(?:start-process|saps|start|invoke-item|ii|msiexec|rundll32|regsvr32|cscript|wscript|mshta|cmd)\b/,
  '|', PS_HOST, /[^\n]*\s-f(?:ile)?\b/,
  /|(?:^|[;&|\n])\s*\.?\\?[\w.-]+\./, EXEC_EXT, /(?=$|[\s;|&])/,
  /|\b(?:python[\d.]*|py|node|bash|sh)(?:\.exe)?\s+(?:"[^"\n]+\.(?:py|js|sh)"|'[^'\n]+\.(?:py|js|sh)'|['"]?[^\s'"]+\.(?:py|js|sh)\b)/);

function downloadsAndRuns(text) {
  DOWNLOAD_TO_EXEC.lastIndex = 0;
  let match;
  while ((match = DOWNLOAD_TO_EXEC.exec(text))) {
    RUN_FILE.lastIndex = match.index + match[0].length;
    if (RUN_FILE.exec(text)) return true;
    if (match[0].length === 0) DOWNLOAD_TO_EXEC.lastIndex += 1;
  }
  return false;
}

// ── Paths ─────────────────────────────────────────────────────────────────────────────────

const ENV_ROOTS = {
  systemdrive: () => env('SystemDrive', 'C:'),
  systemroot: () => env('SystemRoot', 'C:\\Windows'),
  windir: () => env('windir', 'C:\\Windows'),
  programfiles: () => env('ProgramFiles', 'C:\\Program Files'),
  'programfiles(x86)': () => env('ProgramFiles(x86)', 'C:\\Program Files (x86)'),
  programdata: () => env('ProgramData', 'C:\\ProgramData'),
  userprofile: () => home(),
  appdata: () => env('APPDATA'),
  localappdata: () => env('LOCALAPPDATA'),
};

// Mac / Linux: an expanded path is compared with back slashes too.
const slashed = (value) => (IS_WINDOWS ? value : value.replace(/\//g, '\\'));

function expandEnv(text) {
  return text.replace(/\$env:([a-z()0-9_]+)|\$\{env:([a-z()0-9_]+)\}/g, (whole, a, b) => {
    const root = ENV_ROOTS[a || b];
    const value = root ? root() : '';
    return slashed((value || whole).toLowerCase());
  });
}

const inside = (p, folder) => p === folder || p.startsWith(`${folder}\\`);

/** A path for comparison: lower case, back slashes, no trailing slash or `\*`. */
function norm(p) {
  let text = expandEnv(String(p || '').trim().replace(/^["']+|["']+$/g, '').replace(/\//g, '\\').toLowerCase());
  text = text.replace(/^(\$home|~)(?=\\|$)/, () => slashed(home().toLowerCase()));
  text = text.replace(/(\\\*)+$/, '');
  return text.replace(/\\+$/, '');
}

/** Folders never deleted whole: drive root, Windows, Program Files, Users, the home and its known folders. */
function roots() {
  const h = home();
  if (!IS_WINDOWS) {
    return new Set([
      path.dirname(h), h, '/home', '/Users', '/root', '/var', '/mnt', '/media', '/srv', '/run',
      ...['Desktop', 'Documents', 'Downloads', 'Pictures', 'Videos', 'Music', 'Library',
        '.config', '.local', '.local/share', '.cache', '.mozilla', '.var', 'snap'].map((n) => path.join(h, n)),
    ].filter(Boolean).map(norm));
  }
  const raw = [
    env('SystemDrive', 'C:'), env('SystemRoot', 'C:\\Windows'), env('ProgramFiles', 'C:\\Program Files'),
    env('ProgramFiles(x86)', 'C:\\Program Files (x86)'), env('ProgramData', 'C:\\ProgramData'),
    path.dirname(h), h, env('APPDATA'), env('LOCALAPPDATA'), env('OneDrive'),
    ...['Desktop', 'Documents', 'Downloads', 'Pictures', 'Videos', 'Music', 'OneDrive'].map((n) => path.join(h, n)),
  ];
  return new Set(raw.filter(Boolean).map(norm));
}

const MAC_SYSTEM_DIRS = ['/System', '/Library', '/Applications', '/usr', '/bin', '/sbin', '/etc', '/private/etc', '/opt'];

// Linux: the system's own folders and installed packages. (/var/tmp, /var/log and /dev are left
// out: temp files and `> /dev/null` are ordinary work.)
const LINUX_SYSTEM_DIRS = ['/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32', '/etc', '/boot', '/opt', '/snap', '/var/lib', '/root', '/sys', '/proc'];

function systemTrees() {
  if (!IS_WINDOWS) return (IS_LINUX ? LINUX_SYSTEM_DIRS : MAC_SYSTEM_DIRS).map(norm);
  return [env('SystemRoot', 'C:\\Windows'), env('ProgramFiles', 'C:\\Program Files'),
    env('ProgramFiles(x86)', 'C:\\Program Files (x86)'), env('ProgramW6432')].filter(Boolean).map(norm);
}

/** Where Jarvis itself lives: never rewritten or deleted by a command the model sends. */
function engineDirs() {
  const dirs = [];
  const here = __dirname;
  const asar = here.toLowerCase().indexOf('app.asar');
  if (asar >= 0) {
    // ...\Programs\Jarvis\resources\app.asar\electron\services -> ...\Programs\Jarvis
    dirs.push(path.dirname(path.dirname(here.slice(0, asar))));
  } else {
    const repo = path.resolve(here, '..', '..');
    for (const name of ['electron', 'jarvis-voice', 'jarvis-computer', 'voice-runtime', 'computer-runtime']) {
      dirs.push(path.join(repo, name));
    }
  }
  if (process.resourcesPath && asar >= 0) dirs.push(process.resourcesPath);
  const all = roots();
  return dirs.map(norm).filter((d) => d.length > 3 && !all.has(d));
}

/** Windows' own temp / update cache: cleaning it is ordinary housekeeping. */
function tempExempt(p) {
  const windir = norm(env('SystemRoot', 'C:\\Windows'));
  return ['\\temp', '\\softwaredistribution\\download', '\\prefetch'].some((sub) => inside(p, windir + sub));
}

function coreFolder(p) {
  if (/^[a-z]:$/.test(p) || (!IS_WINDOWS && (p === '' || p === '\\'))) return true;
  for (const root of roots()) if (inside(root, p)) return true; // the folder itself or one holding it
  if (tempExempt(p)) return false;
  return [...systemTrees(), ...engineDirs()].some((tree) => inside(p, tree));
}

/** ntpath.normpath: collapse `.` / `..` and repeated slashes, keep the drive or UNC prefix. */
function winNormpath(p) {
  let rest = p.replace(/\//g, '\\');
  let prefix = '';
  const unc = rest.match(/^\\\\[^\\]+\\[^\\]+/);
  if (unc) {
    prefix = unc[0];
    rest = rest.slice(prefix.length);
  } else if (/^[a-z]:/i.test(rest)) {
    prefix = rest.slice(0, 2);
    rest = rest.slice(2);
  }
  const rooted = rest.startsWith('\\');
  const out = [];
  for (const part of rest.split('\\')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (out.length && out[out.length - 1] !== '..') out.pop();
      else if (!rooted) out.push('..');
      continue;
    }
    out.push(part);
  }
  return prefix + (rooted ? '\\' : '') + out.join('\\');
}

const KNOWN_LONG = [
  'Program Files', 'Program Files (x86)', 'ProgramData', 'Documents and Settings', 'Windows', 'System32',
  'Jarvis AI', 'Faces', 'Microsoft', 'WindowsPowerShell', 'PowerShell', 'Start Menu', 'Programs', 'Startup',
  'Login Data', 'Local State', 'Web Data', 'Cookies', 'voice_beta.json', '.git-credentials', '.credentials.json',
];

function longNameApi(p) {
  if (!IS_WINDOWS) return null;
  try {
    return fs.realpathSync.native(p).replace(/^\\\\\?\\/, '');
  } catch {
    return null;
  }
}

/** Expand 8.3 names (C:\PROGRA~1 -> C:\Program Files): the file system for what exists, known names otherwise. */
function longPath(p) {
  if (!p.includes('~')) return p;
  let parts = p.replace(/\//g, '\\').split('\\');
  for (let end = parts.length; end > 0; end -= 1) {
    const head = parts.slice(0, end).join('\\');
    if (!head.includes('~')) break;
    if (head.endsWith(':')) continue;
    const long = longNameApi(head);
    if (long) {
      parts = [...long.split('\\'), ...parts.slice(end)];
      break;
    }
  }
  return parts.map((part) => {
    const short = part.match(/^([^~\\]{1,6})~\d+(?:\.[^\\]*)?$/);
    if (!short) return part;
    const stem = short[1].replace(/[\s.]/g, '').toLowerCase();
    const known = KNOWN_LONG.find((name) => name.replace(/[\s.]/g, '').toLowerCase().startsWith(stem));
    return known || part;
  }).join('\\');
}

// ── Normalising a command before any rule looks at it ─────────────────────────────────────

const SECRET_ENV_NAME = /key|token|secret|passw|pwd|auth|credential|cookie|session|anthropic|openai|openrouter|gemini|groq|jarvis|claude/i;
const TAIL = "(?<tail>[^\\s'\"`|;,(){}<>]*)";

/** A path-like environment value (never a key: secret-looking names are not expanded). */
function envValue(name) {
  const low = name.toLowerCase();
  if (SECRET_ENV_NAME.test(low)) return null;
  let value;
  if (low === 'userprofile' || low === 'home') value = home();
  else {
    value = env(name, null);
    if (value == null && ENV_ROOTS[low]) value = ENV_ROOTS[low]();
  }
  if (!value || (!value.includes('\\') && !value.includes('/')) || value.includes(';')) return null;
  if (!IS_WINDOWS && value.includes(':')) return null;
  return value;
}

/** [Environment]::GetFolderPath('<name>') -> the real folder. */
function specialFolder(name) {
  const h = home();
  const appdata = env('APPDATA', path.join(h, 'AppData', 'Roaming'));
  const windir = env('SystemRoot', 'C:\\Windows');
  const programData = env('ProgramData', 'C:\\ProgramData');
  const table = {
    mydocuments: path.join(h, 'Documents'), personal: path.join(h, 'Documents'),
    desktop: path.join(h, 'Desktop'), desktopdirectory: path.join(h, 'Desktop'),
    mypictures: path.join(h, 'Pictures'), mymusic: path.join(h, 'Music'),
    myvideos: path.join(h, 'Videos'), userprofile: h,
    applicationdata: appdata, localapplicationdata: env('LOCALAPPDATA', path.join(h, 'AppData', 'Local')),
    programfiles: env('ProgramFiles', 'C:\\Program Files'),
    programfilesx86: env('ProgramFiles(x86)', 'C:\\Program Files (x86)'),
    windows: windir, system: path.join(windir, 'System32'), systemx86: path.join(windir, 'SysWOW64'),
    commonapplicationdata: programData,
    startup: path.join(appdata, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'),
    commonstartup: path.join(programData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'StartUp'),
    startmenu: path.join(appdata, 'Microsoft', 'Windows', 'Start Menu'),
    programs: path.join(appdata, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
  };
  return table[name.toLowerCase()] || null;
}

/** For each position: the quote it sits inside ("" = none). */
function quoteStates(text) {
  const states = [];
  let quote = '';
  for (const ch of text) {
    states.push(quote);
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    }
  }
  states.push(quote);
  return states;
}

/** Replace each match with value(match) + its path tail; quote it when it stands outside quotes. */
function subPath(pattern, text, value) {
  const states = quoteStates(text);
  return text.replace(pattern, (...args) => {
    const hasGroups = typeof args[args.length - 1] === 'object' && args[args.length - 1] !== null;
    const groups = hasGroups ? args[args.length - 1] : {};
    const offset = hasGroups ? args[args.length - 3] : args[args.length - 2];
    const found = value(args[0], groups);
    if (found == null) return args[0];
    const full = found.toLowerCase() + (groups.tail || '');
    return states[offset] ? full : `"${full}"`;
  });
}

const EXPANSIONS = [
  [new RegExp(`\\$\\(\\s*\\$env:(?<name>[a-z_]\\w*(?:\\(x86\\))?)\\s*\\)${TAIL}`, 'gi'), 'env'],
  [new RegExp(`\\$\\{env:(?<name>[^}]+)\\}${TAIL}`, 'gi'), 'env'],
  [new RegExp(`\\$env:(?<name>[a-z_]\\w*(?:\\(x86\\))?)${TAIL}`, 'gi'), 'env'],
  [new RegExp(`%(?<name>[a-z_][\\w()]*)%${TAIL}`, 'gi'), 'env'],
  [new RegExp(`\\$\\{?home\\}?(?![\\w:])${TAIL}`, 'gi'), 'home'],
  [new RegExp(`(?<![\\w~\\\\/.$-])~(?=[\\\\/]|$|[\\s'"\`),;|])${TAIL}`, 'g'), 'home'],
  [new RegExp(`\\[(?:system\\.)?environment\\]::getfolderpath\\(\\s*['"]?(?:\\[(?:system\\.)?environment\\+specialfolder\\]::)?(?<name>\\w+)['"]?\\s*\\)${TAIL}`, 'gi'), 'folder'],
];
const BASH_VAR = new RegExp(`\\$\\{?(?<name>[a-z_]\\w*)\\}?${TAIL}`, 'gi');

function expansionValue(kind, groups) {
  if (kind === 'home') return home();
  if (kind === 'folder') return specialFolder(groups.name);
  return envValue(groups.name);
}

const CHAR_CODE = /\[char\]\s*\(?\s*(0x[0-9a-f]+|\d{1,6})\s*\)?/gi;
const CONCAT = /(['"])([^'"\n]*)\1\s*\+\s*(['"])([^'"\n]*)\3/g;
const ASSIGNED = /\$(\w+)\s*=\s*('([^']*)'|"([^"]*)")/g;
const JOIN_PATH = /join-path((?:\s+(?:-(?:path|childpath|additionalchildpath)\s+)?(?:'[^']*'|"[^"]*"|[^\s()|;,'"]+))+)/gi;
const SHORT_NAME = /[a-z]:[\\/][^\s'"`|;,(){}<>]*~\d[^\s'"`|;,(){}<>]*/gi;
const BASH_CONTEXT = /\b(?:bash|sh|zsh|wsl)(?:\.exe)?\b/i;

function charFor(whole, raw) {
  const code = raw.toLowerCase().startsWith('0x') ? parseInt(raw, 16) : parseInt(raw, 10);
  if (!Number.isFinite(code) || code > 0x10ffff) return whole;
  const ch = String.fromCodePoint(code);
  return ch === "'" ? `"${ch}"` : `'${ch}'`;
}

function joinParts(whole, args) {
  const parts = (args.match(/'[^']*'|"[^"]*"|[^\s'"]+/g) || [])
    .filter((p) => !p.startsWith('-'))
    .map((p) => p.replace(/^["']+|["']+$/g, ''));
  if (parts.length < 2) return whole;
  const joined = [parts[0].replace(/[\\/]+$/, ''), ...parts.slice(1).map((p) => p.replace(/^[\\/]+|[\\/]+$/g, ''))].join('\\');
  return `"${joined}"`;
}

function prefixRules() {
  const hosts = ['localhost', '127\\.0\\.0\\.1', '\\[?::1\\]?', '0\\.0\\.0\\.0'];
  const name = env('COMPUTERNAME');
  if (name) hosts.push(escapeRe(name.toLowerCase()));
  return [
    [/(?:microsoft\.powershell\.core\\)?filesystem::/gi, ''],
    [/[\\/]{2}[?.][\\/]unc[\\/]/gi, '\\\\'],
    [/[\\/]{2}[?.][\\/](?=[a-z]:)/gi, ''],
    [new RegExp(`[\\\\/]{2}(?:${hosts.join('|')})(?:@ssl)?(?:@\\d+)?[\\\\/]([a-z])\\$(?=[\\\\/]|$|[\\s'"\`),;|])`, 'gi'), '$1:'],
  ];
}

/** raw: case-folded original; norm: deobfuscated + expanded (quotes kept); bare: norm without quotes and carets. */
function views(command, bash = false) {
  const raw = String(command || '').toLowerCase();
  const isBash = bash || BASH_CONTEXT.test(raw);
  let text = raw.replace(/`([\s\S])/g, '$1'); // PowerShell escapes: i`ex -> iex
  text = text.replace(/(?<=\w)(?:''|"")(?=\w)/g, ''); // i''ex / p""owershell
  text = text.replace(CHAR_CODE, charFor);
  for (let i = 0; i < 64; i += 1) {
    const collapsed = text.replace(CONCAT, (_m, _q1, a, _q2, b) => {
      const body = a + b;
      return body.includes("'") ? `"${body}"` : `'${body}'`;
    });
    if (collapsed === text) break;
    text = collapsed;
  }
  for (const [pattern, kind] of EXPANSIONS) {
    text = subPath(pattern, text, (_m, groups) => expansionValue(kind, groups));
  }
  if (isBash) text = subPath(BASH_VAR, text, (_m, groups) => envValue(groups.name));
  // `$p = 'C:\Users\me'; Remove-Item $p` -> the literal
  const values = new Map();
  for (const m of text.matchAll(ASSIGNED)) values.set(m[1], m[3] !== undefined ? m[3] : m[4]);
  for (const [name, value] of values) {
    const re = new RegExp(`\\$${escapeRe(name)}\\b(?!\\s*=(?!=))${TAIL}`, 'g');
    text = subPath(re, text, () => value);
  }
  for (const [pattern, replacement] of prefixRules()) text = text.replace(pattern, replacement);
  text = text.replace(JOIN_PATH, joinParts);
  text = subPath(SHORT_NAME, text, (m) => longPath(m));
  text = text.replace(/:+\$data\b/g, ''); // NTFS stream name: .env::$DATA
  const bare = text.replace(/['"^]/g, '');
  const all = [...new Set([raw, text, bare])];
  return { raw, norm: text, bare, bash: isBash, all, slashed: [...new Set(all.map((v) => v.replace(/\//g, '\\')))] };
}

// ── Paths inside a command ────────────────────────────────────────────────────────────────

const PATH_TOKEN = /"([^"]*)"|'([^']*)'|([^\s,()'"{}|;<>]+)/g;
const tokenOf = (m) => (m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]);

/** One command argument as a comparable absolute path ("" = not an absolute path). */
function cleanPath(token, bash) {
  let text = token.trim().replace(/^-\w+:/, '').trim().replace(/^["']+|["']+$/g, '').trim();
  if (!text) return '';
  // Linux / macOS: "//home/x" is "/home/x" (only Windows has \\server\share paths). Left as two
  // slashes it reads as a network share and slips past every core-folder check.
  if (!IS_WINDOWS) text = text.replace(/^\/{2,}/, '/');
  text = text.replace(/\//g, '\\');
  if (IS_WINDOWS) {
    const bashDrive = text.match(/^\\(mnt\\|cygdrive\\)?([a-z])(\\.*)?$/i);
    if (bashDrive && (bashDrive[1] || bashDrive[3] || bash)) text = `${bashDrive[2]}:${bashDrive[3] || '\\'}`;
  }
  if (!(/^[a-z]:/i.test(text) || text.startsWith('\\\\') || (!IS_WINDOWS && text.startsWith('\\')))) return '';
  text = winNormpath(longPath(text));
  text = text.replace(/(\\\*(?:\.\*)?)+$/, '');
  text = text.replace(/\\+$/, '').toLowerCase();
  // POSIX: "/" and "/*" are the whole disk. Stripped they would read as "no path at all".
  return text || (IS_WINDOWS ? '' : '\\');
}

function pathTokens(segment, bash) {
  const out = [];
  for (const source of [segment, segment.replace(/['"]/g, ' ')]) {
    for (const m of source.matchAll(PATH_TOKEN)) {
      const p = cleanPath(tokenOf(m), bash);
      if (p && !out.includes(p)) out.push(p);
    }
  }
  return out;
}

/** Split on separators that are not inside quotes (longest separator first). */
function splitUnquoted(text, separators) {
  const out = [];
  let current = '';
  let quote = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else {
      const hit = separators.find((sep) => text.startsWith(sep, i));
      if (hit) {
        out.push(current);
        current = '';
        i += hit.length;
        continue;
      }
    }
    current += ch;
    i += 1;
  }
  out.push(current);
  return out.map((p) => p.trim()).filter(Boolean);
}

const shellStatements = (text) => splitUnquoted(text, ['&&', '||', ';', '\n', '\r']);
const pipeline = (statement) => splitUnquoted(statement, ['|']);

// ── Core folders: never deleted whole ─────────────────────────────────────────────────────

const FILTERED = /-filter\b|-include\b|-exclude\b|\bwhere(?:-object)?\b|\?\s*\{|[*?]/i;

function wipesARoot(v) {
  for (const statement of shellStatements(v.norm)) {
    const segments = pipeline(statement);
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index];
      const mirror = MIRROR.test(segment);
      if (!(DELETE.test(segment) || mirror || GIT_CLEAN.test(segment))) continue;
      const paths = pathTokens(segment, v.bash);
      let targets = mirror ? paths.slice(1, 2) : paths;
      for (const source of segments.slice(0, index)) { // Get-ChildItem C:\Users\me | Remove-Item
        if (!FILTERED.test(source)) targets = targets.concat(pathTokens(source, v.bash));
      }
      if (targets.some(coreFolder)) return true;
    }
  }
  return false;
}

// ── Writes that change Windows, Jarvis, or what runs at sign-in ───────────────────────────

const PROFILE_FILE = /\\(?:windows)?powershell\\(?:[\w.]*_)?profile\.ps1$/i;
const STARTUP_DIR = /\\start menu\\programs\\startup(?:\\|$)/i;

// The user's Claude Code settings, hooks and scheduled prompts (~/.claude, ~/.claude.json): writing there
// would plant something that runs later (same rule as the engine's safety.py, E-15).
const claudeConfig = (p) => {
  const base = norm(home());
  return inside(p, `${base}\\.claude`) || p === `${base}\\.claude.json`;
};

// Linux / macOS: what runs by itself at sign-in or in every new terminal.
const POSIX_STARTUP = /\\\.config\\(?:autostart|systemd\\user)(?:\\|$)|\\library\\launchagents(?:\\|$)|\\\.(?:bashrc|bash_profile|bash_login|bash_logout|profile|zshrc|zprofile|zshenv|zlogin|xprofile|xinitrc|xsessionrc|pam_environment)$|\\\.config\\fish\\config\.fish$/i;
// ... and what else runs by itself or holds the door: aliases, login keys, the sign-in environment,
// fish snippets, app launchers, and commands that shadow others on PATH (as jarvis_voice/safety.py).
const POSIX_STARTUP_MORE = /\\\.bash_aliases$|\\\.ssh\\(?:authorized_keys2?|rc|config)$|\\\.config\\(?:environment\.d|fish\\conf\.d|fish\\functions)(?:\\|$)|\\\.local\\(?:share\\applications|bin)(?:\\|$)/i;

function writeProtected(p) {
  if (!p) return false;
  if (STARTUP_DIR.test(p) || PROFILE_FILE.test(p)) return true;
  if (!IS_WINDOWS && (POSIX_STARTUP.test(p) || POSIX_STARTUP_MORE.test(p))) return true;
  if (claudeConfig(p)) return true;
  if (engineDirs().some((folder) => inside(p, folder))) return true;
  if (tempExempt(p)) return false;
  return systemTrees().some((folder) => inside(p, folder));
}

const WRITE_VERB = rx('i', AT_COMMAND,
  /(set-content|sc|add-content|ac|out-file|tee-object|tee|new-item|ni|md|mkdir|copy-item|copy|cp|cpi|move-item|move|mv|mi|rename-item|ren|rni|xcopy|robocopy|expand-archive|mklink|icacls|takeown)(?![\w-])/,
  /|\[(?:system\.)?io\.file\]::(write|append|copy|move|create|replace)\w*/);
const COPY_VERBS = new Set(['copy-item', 'copy', 'cp', 'cpi', 'move-item', 'move', 'mv', 'mi', 'xcopy', 'robocopy', 'expand-archive']);
const DESTINATION = /-destination(?:path)?\s*[:\s]\s*("[^"]*"|'[^']*'|[^\s,()|;]+)/i;
const REDIRECT = /(?<![<\w-])\d?>>?\s*("[^"]*"|'[^']*'|[^\s|;&()]+)/g;

/** Is the first argument of a copy / move (flags skipped) an absolute path `pathTokens` would list? */
function copySourceIsPath(args, bash) {
  for (const m of args.matchAll(PATH_TOKEN)) {
    const token = tokenOf(m);
    if (token.startsWith('-') || (!bash && /^\/[a-z0-9]+(?::\S*)?$/i.test(token))) continue; // -Recurse, -r, xcopy /y
    return Boolean(cleanPath(token, bash));
  }
  return true;
}

function writesProtected(v) {
  for (const statement of shellStatements(v.norm)) {
    for (const segment of pipeline(statement)) {
      for (const m of segment.matchAll(REDIRECT)) {
        if (m[1].includes('$profile') || writeProtected(cleanPath(m[1], v.bash))) return true;
      }
      const verb = segment.match(WRITE_VERB);
      if (!verb) continue;
      if (segment.includes('$profile')) return true;
      const name = (verb[1] || verb[2] || '').toLowerCase();
      const destination = segment.match(DESTINATION);
      let targets;
      if (destination) targets = [cleanPath(destination[1], v.bash)];
      else if (COPY_VERBS.has(name)) {
        // The first path is the source, unless the source is relative ("cp x.desktop ~/.config/autostart/").
        targets = pathTokens(segment, v.bash);
        if (copySourceIsPath(segment.slice(verb.index + verb[0].length), v.bash)) targets = targets.slice(1);
      }
      else targets = pathTokens(segment, v.bash);
      if (targets.some(writeProtected)) return true;
    }
  }
  return false;
}

// ── Secrets ───────────────────────────────────────────────────────────────────────────────

// Names that are secret wherever they appear after a path separator ("\Login Data", "\Cookies").
const SECRET_PATH_ONLY = [
  /login data(?:-journal| for account)?/, /web data(?:-journal)?/, /local state/, /cookies(?:-journal|\.sqlite)?/,
  /logins\.json/, /key[34]\.db/, /signons\.sqlite/, /wallet\.dat/,
];
const SECRET_ANYWHERE = [
  /\.ssh\\id_[^\\\s'"`,;|)]*(?<!\.pub)/, /id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?/, /\.git-credentials/, /[._]netrc/,
  /\.docker\\config\.json/, /gh\\hosts\.yml/, /\.credentials\.json/, /\.aws\\credentials/, /voice_beta\.json/,
  // the app's own key files under %APPDATA%
  /(?:secret|groq|openai|openrouter|gemini|elevenlabs|deepgram|anthropic)_key\.json/,
  /jarvis(?: ai)?\\(?:auth|account|google_oauth|phone-cert|phone-key)\.json/,
  /system32\\config\\(?:sam|system|security)/, /[^\\\s'"`,;|()]*\.kdbx/,
];
// Generic names: secret only when something reads / copies them.
const SECRET_READ_ONLY = [
  /\.env(?:\.(?!example\b|sample\b|template\b|dist\b|defaults?\b)[\w.-]+)?/, /credentials(?:\.json)?/,
  /\.npmrc/, /\.pypirc/, /\.kube\\config/, /[^\\\s'"`,;|()]*\.(?:pem|pfx|p12|ppk)/,
];
const alt = (list) => list.map(src).join('|');
const END = /(?=$|[\s'"`),;|>:*?\]])/;
const SECRET_IN_SHELL = rx('im',
  String.raw`\\(?:`, alt(SECRET_PATH_ONLY), ')', END,
  String.raw`|(?:^|(?<=[\\\s'"(=,:;|>]))(?:`, alt(SECRET_ANYWHERE), ')', END);
const SECRET_IF_READ = rx('im',
  String.raw`(?:^|(?<=[\\\s'"(=,:;|>]))(?:`, alt(SECRET_READ_ONLY), ')', END,
  /|\\\.ssh(?=$|[\s'"`),;|]|\\\*|\\\?)/, // the whole .ssh folder (Get-ChildItem ~\.ssh | Get-Content)
  /|\\\.(?:aws|gnupg|azure)(?=$|[\s'"`),;|]|\\\*)/);
const READER = /\b(?:get-content|gc|type|cat|more|less|head|tail|select-string|sls|findstr|grep|rg|copy-item|copy|cp|cpi|move-item|move|mv|mi|format-hex|fhx|import-csv|import-clixml|xcopy|robocopy|compress-archive|tar|7z|notepad|code|start|invoke-item|ii|scp|curl|iwr|irm|invoke-webrequest|invoke-restmethod|base64|certutil|strings|od|xxd|nl|awk|sed|sort|get-filehash|readalltext|readallbytes|readalllines|openread|opentext|streamreader|send-mailmessage|out-printer)\b/i;
const SECRET_NAMES = [
  'login data', 'cookies', 'web data', 'local state', 'logins.json', 'key4.db', 'key3.db', 'cookies.sqlite',
  'wallet.dat', 'id_rsa', 'id_ed25519', 'id_ecdsa', 'id_dsa', '.env', '.env.local', '.env.production',
  '.git-credentials', '.netrc', '_netrc', '.npmrc', '.pypirc', 'voice_beta.json', 'secret_key.json', 'openai_key.json',
  'groq_key.json', 'openrouter_key.json', 'gemini_key.json', '.credentials.json', 'credentials', 'credentials.json',
];

function globToRegExp(glob) {
  let out = '';
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i];
    if (ch === '*') out += '.*';
    else if (ch === '?') out += '.';
    else if (ch === '[') {
      const close = glob.indexOf(']', i + 1);
      if (close < 0) out += '\\[';
      else {
        let body = glob.slice(i + 1, close);
        if (body.startsWith('!')) body = `^${body.slice(1)}`;
        out += `[${body.replace(/\\/g, '\\\\')}]`;
        i = close;
      }
    } else out += escapeRe(ch);
  }
  return new RegExp(`^${out}$`);
}

/** A wildcard name that reaches a secret file: `Login*`, `Cook*`, `.env*`, `id_*` (not `*` or `*.txt`). */
function wildcardSecret(name) {
  const n = name.trim().replace(/^["']+|["']+$/g, '').toLowerCase();
  const first = n.search(/[*?[]/);
  if (first < 2) return false;
  try {
    const re = globToRegExp(n);
    return SECRET_NAMES.some((secret) => re.test(secret));
  } catch {
    return false;
  }
}

function shellSecret(v) {
  for (const view of v.slashed) {
    if (SECRET_IN_SHELL.test(view)) return true;
    if (!READER.test(view)) continue;
    if (SECRET_IF_READ.test(view)) return true;
    for (const m of view.matchAll(PATH_TOKEN)) {
      const token = tokenOf(m).replace(/\\+$/, '');
      if (wildcardSecret(token.slice(token.lastIndexOf('\\') + 1))) return true;
    }
  }
  return false;
}

// ── The check ─────────────────────────────────────────────────────────────────────────────

const deny = (rule, reason) => ({ allowed: false, rule, reason });

/**
 * @param {unknown} command PowerShell / cmd text (or a POSIX shell line with `{ bash: true }`)
 * @param {{ bash?: boolean }} [options]
 * @returns {{ allowed: boolean, reason?: string, rule?: string }}
 */
// Hidden characters (as jarvis_voice/safety.py HIDDEN_CHARS_WHY): a control character, or an invisible
// format character (Unicode Cf: zero-width space, soft hyphen, bidi overrides …) inside a word, let a
// command pass the rules that read that word ("su\x01do", "mk\u200bfs", "for\u200bmat c:").
// Control characters other than tab and line breaks are refused. A command with format characters is
// checked again without them and refused if that copy would be (Bangla needs the zero-width joiners,
// so having them is not itself a reason).
const COMMAND_CONTROL = /[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const FORMAT_CHARS = /\p{Cf}/gu;

function checkCommand(command, options = {}) {
  if (typeof command !== 'string') return deny('not-a-string', 'the command must be text');
  if (command.length > MAX_COMMAND_LENGTH) {
    return deny('too-long', `the command is longer than ${MAX_COMMAND_LENGTH} characters`);
  }
  if (command.includes('\0')) return deny('nul-byte', 'the command contains a NUL character');
  if (COMMAND_CONTROL.test(command)) return deny('control-char', 'the command hides a control character');
  const verdict = checkText(command, options);
  if (verdict.allowed) {
    const bare = command.replace(FORMAT_CHARS, '');
    if (bare !== command) {
      const again = checkText(bare, options);
      if (!again.allowed) return again;
    }
  }
  return verdict;
}

/** `checkCommand` without the length and hidden-character checks. */
function checkText(command, options) {
  let v;
  try {
    v = views(command, Boolean(options.bash));
    for (const [rule, pattern, why] of NEVER) {
      if (v.all.some((view) => pattern.test(view))) return deny(rule, why);
    }
    if (v.bash && [v.raw, v.bare].some((view) => BASH_SECRET_ENV.test(view))) return deny('env-secrets', WHY.envSecrets);
    if ([v.norm, v.bare].some(downloadsAndRuns)) return deny('download-and-run', WHY.remoteCode);
    if (shellSecret(v)) return deny('secret-file', WHY.secrets);
    if (wipesARoot(v)) return deny('core-folder', WHY.coreFolder);
    if (writesProtected(v)) return deny('protected-write', WHY.protectedWrite);
    // Plan A4: the user's own list (Settings > Safety), on the command as written and decoded.
    const hit = [v.raw, v.norm, v.bare].map((view) => blockedBy(view, userBlocked)).find(Boolean);
    if (hit) return deny('user-blocked', `you blocked commands that contain "${hit}" (Settings > Safety)`);
  } catch (error) {
    // A rule that throws must not turn into "allowed".
    return deny('check-failed', `the safety check could not read the command (${error.message})`);
  }
  return { allowed: true };
}

/** The deobfuscated, expanded form of a command (lower case). Exposed for tests. */
function normalizeCommand(command, bash = false) {
  return views(command, bash).norm;
}

// Plan A4: the user's own "never run" phrases (user-blocked.js); main sets them at start and on save.
const { blockedBy } = require('./user-blocked');
let userBlocked = [];
function setUserBlocked(phrases) {
  userBlocked = Array.isArray(phrases) ? phrases.filter((p) => typeof p === 'string' && p.trim()) : [];
}

module.exports = { checkCommand, normalizeCommand, setUserBlocked, loadRules, MAX_COMMAND_LENGTH, RULES_FORMAT_VERSION };

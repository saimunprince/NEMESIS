'use strict';
/**
 * Path policy for the privileged file IPC channels (system-fs-op, system-open,
 * read-file-content, search-files-content, send-notification icon).
 *
 * The renderer can be driven by a prompt-injected model, so every path that comes from it is
 * treated as hostile:
 *   1. Syntax: no NUL, no UNC / device namespace (\\server\share, //host, \\?\, \\.\, \??\), no
 *      alternate data streams ("file.txt:stream"), no drive-relative "C:foo", no reserved device
 *      names (CON, NUL, COM1 ...), no segment ending in a dot or space (Windows silently strips
 *      them, so "evil.exe." would become "evil.exe").
 *   2. Resolution: path.resolve, then fs.realpathSync.native on the longest existing prefix. That
 *      follows symlinks and junctions to where they really point and expands 8.3 short names
 *      (PROGRA~1 -> Program Files), so the checks below see the real long path. A part of the
 *      path that does not exist yet must not look like a short name ("~1").
 *   3. Inside checks use path.relative, never startsWith ("Documents2" is not inside "Documents"),
 *      case-insensitively on Windows.
 *   4. Reads: user profile, the user folders, imported folders. Never the app's userData (keys,
 *      settings), AppData/Library, or secret files (.env, .ssh, browser Login Data/Cookies ...).
 *      Writes and deletes: only the user folders (Documents, Desktop, Downloads, Pictures, Music,
 *      Videos; Jarvis Data and Jarvis_Vault live in Documents). A delete never removes a root,
 *      a protected folder (Jarvis Data, Jarvis_Vault) or anything that contains one.
 */
const fs = require('fs');
const path = require('path');

const IS_WIN = process.platform === 'win32';

// Files that run code, or point somewhere else, when opened from Explorer / Finder.
const EXECUTABLE_EXTS = new Set([
  '.exe', '.bat', '.cmd', '.com', '.ps1', '.psm1', '.psd1', '.ps1xml', '.vbs', '.vbe', '.js', '.jse',
  '.wsf', '.wsh', '.wsc', '.msi', '.msp', '.mst', '.lnk', '.url', '.website', '.scr', '.hta', '.cpl',
  '.reg', '.msc', '.jar', '.jnlp', '.pif', '.application', '.appref-ms', '.gadget', '.chm', '.inf',
  '.scf', '.settingcontent-ms', '.library-ms', '.searchconnector-ms', '.diagcab', '.appx',
  '.appxbundle', '.msix', '.msixbundle', '.appinstaller', '.xbap', '.xll', '.iqy', '.slk', '.py',
  '.pyw', '.pyz', '.pyc', '.sh', '.bash', '.zsh', '.command', '.app', '.pkg', '.workflow',
  '.action', '.terminal', '.desktop', '.dll', '.sys', '.drv', '.ocx', '.vb', '.ws', '.mde', '.ade',
  '.adp', '.ins', '.isp', '.msh', '.msh1', '.msh2', '.mshxml', '.msh1xml', '.msh2xml',
]);
// Names Explorer acts on just by showing the folder (custom icons from a UNC path leak the
// NTLM hash, autorun).
const BLOCKED_WRITE_NAMES = new Set(['desktop.ini', 'autorun.inf', 'folder.htt', 'thumbs.db']);

// Secret material is refused wherever it is.
const DENY_DIR_NAMES = new Set([
  '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.gcloud', '.password-store', '.vault-token',
]);
const DENY_FILE_NAMES = new Set([
  '.env', '.npmrc', '.yarnrc', '.netrc', '_netrc', '.git-credentials', '.pypirc', '.pgpass',
  'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', 'login data', 'login data for account',
  'login data-journal', 'cookies', 'cookies-journal', 'web data', 'local state', 'key3.db', 'key4.db',
  'logins.json', 'cookies.sqlite', 'signons.sqlite', 'ntuser.dat', 'secret_key.json', 'groq_key.json',
  'openai_key.json', 'openrouter_key.json', 'google_oauth.json', 'credentials.json',
]);
const DENY_FILE_EXTS = new Set(['.pem', '.key', '.pfx', '.p12', '.kdbx', '.keychain', '.keychain-db', '.ppk']);

const RESERVED_DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$|clock\$)$/i;

class PolicyError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

function norm(p) {
  return IS_WIN ? p.toLowerCase() : p;
}

/** Is `target` the same as or below `root`? Both must be absolute, already resolved paths. */
function isInside(root, target) {
  if (!root || !target) return false;
  const rel = path.relative(norm(root), norm(target));
  if (rel === '') return true;
  if (path.isAbsolute(rel)) return false; // other drive
  const first = rel.split(/[\\/]/)[0];
  return first !== '..';
}

/** Rejects path syntax that is dangerous before touching the disk. Throws PolicyError. */
function checkSyntax(p) {
  if (typeof p !== 'string' || !p.trim() || p.length > 4096) throw new PolicyError('invalid_path', 'A path is required.');
  if (p.includes('\0')) throw new PolicyError('invalid_path', 'The path contains a NUL character.');
  if (IS_WIN) {
    if (/^[\\/]{2}/.test(p) || /^[\\/]\?\?[\\/]/.test(p)) {
      throw new PolicyError('unc_refused', 'Network (UNC) and device paths are not allowed.');
    }
    let rest = p;
    if (/^[a-zA-Z]:/.test(rest)) {
      if (rest.length > 2 && !/[\\/]/.test(rest[2])) throw new PolicyError('invalid_path', 'Drive-relative paths are not allowed.');
      rest = rest.slice(2);
    }
    if (rest.includes(':')) throw new PolicyError('ads_refused', 'Alternate data streams are not allowed.');
    for (const seg of rest.split(/[\\/]+/)) {
      if (!seg || seg === '.' || seg === '..') continue;
      if (/[. ]$/.test(seg)) throw new PolicyError('invalid_path', 'A path part may not end with a dot or a space.');
      const stem = seg.split('.')[0].trim();
      if (RESERVED_DEVICE.test(stem)) throw new PolicyError('device_refused', 'Device names are not allowed.');
      if (/[<>"|?*\x01-\x1f]/.test(seg)) throw new PolicyError('invalid_path', 'The path contains characters Windows does not allow.');
    }
  }
}

/**
 * path.resolve + realpath of the longest existing prefix. Returns { real, exists }.
 * The non-existing tail is appended as typed (and checked for short-name look-alikes).
 */
function resolveReal(p) {
  checkSyntax(p);
  const abs = path.resolve(p);
  const tail = [];
  let cur = abs;
  for (;;) {
    try {
      const real = fs.realpathSync.native(cur);
      const full = tail.length ? path.join(real, ...tail.reverse()) : real;
      // A link may point at a network share; the real path must pass the same syntax rules.
      checkSyntax(full);
      return { real: full, exists: tail.length === 0 };
    } catch (err) {
      if (err instanceof PolicyError) throw err;
      if (err && err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw new PolicyError('unreadable', err.message);
      const parent = path.dirname(cur);
      const leaf = path.basename(cur);
      if (IS_WIN && /~\d/.test(leaf)) throw new PolicyError('short_name_refused', 'Short (8.3) names are not allowed for new paths.');
      if (parent === cur) return { real: abs, exists: false };
      tail.push(leaf);
      cur = parent;
    }
  }
}

function isDeniedSecret(realPath) {
  const parts = realPath.split(/[\\/]+/).filter(Boolean).map((s) => s.toLowerCase());
  if (parts.some((s) => DENY_DIR_NAMES.has(s))) return true;
  const base = parts[parts.length - 1] || '';
  if (DENY_FILE_NAMES.has(base)) return true;
  if (base.startsWith('.env.') || base.endsWith('.env')) return true;
  if (DENY_FILE_EXTS.has(path.extname(base))) return true;
  return false;
}

function isExecutableExt(p) {
  const base = path.basename(p).toLowerCase();
  return EXECUTABLE_EXTS.has(path.extname(base));
}

function realRoot(p) {
  try {
    return resolveReal(p).real;
  } catch {
    return null;
  }
}

/**
 * @param {object} cfg
 * @param {string[]} cfg.writeRoots    folders where writes and deletes are allowed
 * @param {string[]} cfg.readRoots     extra folders where reads are allowed (write roots count too)
 * @param {string[]} [cfg.protectedRoots] folders that may never be deleted or contain a deleted path
 * @param {string[]} [cfg.denyRoots]   never readable or writable (userData, AppData ...)
 * @param {() => string[]} [cfg.extraReadRoots] read roots looked up per call (imported folders)
 */
function createFsPolicy(cfg) {
  const rootsOf = (list) => (list || []).map((p) => (typeof p === 'string' && p ? realRoot(p) : null)).filter(Boolean);

  function roots() {
    const write = rootsOf(cfg.writeRoots);
    const extra = rootsOf(typeof cfg.extraReadRoots === 'function' ? safeList(cfg.extraReadRoots) : []);
    return {
      write,
      read: [...write, ...rootsOf(cfg.readRoots), ...extra],
      protect: [...write, ...rootsOf(cfg.protectedRoots)],
      deny: rootsOf(cfg.denyRoots),
    };
  }

  function base(p) {
    const { real, exists } = resolveReal(p);
    const r = roots();
    if (r.deny.some((d) => isInside(d, real))) throw new PolicyError('denied', 'That location holds app settings or keys and is not accessible.');
    if (isDeniedSecret(real)) throw new PolicyError('denied', 'That file holds secrets and is not accessible.');
    let isDir = false;
    if (exists) {
      try { isDir = fs.statSync(real).isDirectory(); } catch { /* raced away */ }
    }
    return { real, exists, isDir, r };
  }

  function check(p, mode) {
    const info = base(p);
    const { real, r } = info;
    if (mode === 'read' || mode === 'open') {
      if (!r.read.some((root) => isInside(root, real))) {
        throw new PolicyError('outside_allowed', 'Only files in your user folders (Documents, Desktop, Downloads ...) or imported folders can be used.');
      }
      if (mode === 'open') {
        if (!info.exists) throw new PolicyError('not_found', 'The file or folder does not exist.');
        if (isExecutableExt(real)) throw new PolicyError('executable_refused', 'Programs, scripts and shortcuts are not opened from here.');
      }
    } else if (mode === 'write' || mode === 'delete') {
      if (!r.write.some((root) => isInside(root, real))) {
        throw new PolicyError('outside_allowed', 'Changes are only allowed in Documents, Desktop, Downloads, Pictures, Music and Videos.');
      }
      if (mode === 'write') {
        const leaf = path.basename(real).toLowerCase();
        if (isExecutableExt(real) || BLOCKED_WRITE_NAMES.has(leaf)) {
          throw new PolicyError('executable_refused', 'Writing programs, scripts or shortcuts is not allowed.');
        }
        if (r.protect.some((root) => norm(root) === norm(real))) throw new PolicyError('root_refused', 'That folder itself cannot be replaced.');
      } else if (r.protect.some((root) => isInside(real, root))) {
        throw new PolicyError('root_refused', 'That folder (or a folder it contains) is protected and cannot be deleted.');
      }
    } else {
      throw new PolicyError('invalid_mode', `Unknown mode ${mode}`);
    }
    return { path: real, exists: info.exists, isDir: info.isDir };
  }

  return { check, roots };
}

function safeList(fn) {
  try {
    const v = fn();
    return Array.isArray(v) ? v.filter((s) => typeof s === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Imported folders come from a JSON file the renderer writes, so they are only trusted as
 * READ roots, and never a drive root or a system folder.
 */
function filterImportedFolders(list, env = process.env) {
  const sys = [env.SystemRoot, env.windir, env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramData, '/System', '/usr', '/bin', '/etc', '/private']
    .filter(Boolean).map((p) => path.resolve(p));
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    const p = typeof item === 'string' ? item : (item && typeof item.path === 'string' ? item.path : null);
    if (!p) continue;
    try {
      checkSyntax(p);
      const abs = path.resolve(p);
      if (path.dirname(abs) === abs) continue; // a drive root
      if (sys.some((s) => isInside(s, abs) || isInside(abs, s))) continue;
      out.push(abs);
    } catch { /* skip bad entry */ }
  }
  return out;
}

/**
 * system-open (E-05): an https URL, or an existing file / folder the read policy allows whose
 * extension is not a program, script or shortcut. Anything with another scheme (file:, http:,
 * ms-msdt:, search-ms:, ms-settings: ...) is refused. Throws PolicyError.
 * @returns {{ kind: 'url'|'path', value: string }}
 */
function checkOpenTarget(target, policy) {
  if (typeof target !== 'string' || !target.trim()) throw new PolicyError('invalid_target', 'Nothing to open.');
  const t = target.trim();
  // A scheme is 2+ chars so "C:\..." stays a path.
  if (/^[a-z][a-z0-9+.-]+:/i.test(t)) {
    let u;
    try { u = new URL(t); } catch { throw new PolicyError('invalid_url', 'Invalid URL.'); }
    if (u.protocol !== 'https:') throw new PolicyError('protocol_refused', 'Only https links can be opened.');
    if (u.username || u.password) throw new PolicyError('credentials_refused', 'Links with credentials are not opened.');
    return { kind: 'url', value: u.href };
  }
  return { kind: 'path', value: policy.check(t, 'open').path };
}

module.exports = {
  checkOpenTarget,
  PolicyError,
  createFsPolicy,
  checkSyntax,
  resolveReal,
  isInside,
  isDeniedSecret,
  isExecutableExt,
  filterImportedFolders,
  EXECUTABLE_EXTS,
};

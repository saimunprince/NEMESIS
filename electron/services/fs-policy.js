'use strict';
/**
 * Path policy for reads that start from the page: the send-notification icon and the document
 * index (doc-index-handlers.js). Read rules only: the page's write / delete channel
 * (`system-fs-op`) and its open / read / search channels (system-open, read-file-content,
 * search-files-content) were removed on 14 Dec 2026, and their modes with them.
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
 *      With localDrives on (owner decision, Visual Hub), plain reads may also come from any local
 *      fixed or removable drive (C:, D:, USB ...; DriveType from Win32_LogicalDisk, cached and
 *      refreshed at most every 60 s). Network / CD / unknown drives, system and program folders
 *      (Windows, Program Files, ProgramData, $Recycle.Bin ...), any AppData folder, deny roots and
 *      secret files stay refused.
 */
const fs = require('fs');
const path = require('path');

const IS_WIN = process.platform === 'win32';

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

// ---- local drive reads ------------------------------------------------------------------
// Win32_LogicalDisk DriveType: 2 removable, 3 local disk, 4 network, 5 CD/DVD, 6 RAM disk.
const LOCAL_DRIVE_TYPES = new Set([2, 3]);
// Top-level folders / files on any drive that hold the system, installed programs or
// recovery data. Anything whose first segment starts with "$" ($Recycle.Bin, $WinREAgent ...)
// is refused too.
const DRIVE_SYSTEM_TOP = new Set([
  'windows', 'windows.old', 'program files', 'program files (x86)', 'programdata', 'system volume information',
  'recovery', 'config.msi', 'boot', 'msocache', 'perflogs', 'documents and settings', 'pagefile.sys',
  'hiberfil.sys', 'swapfile.sys', 'dumpstack.log', 'dumpstack.log.tmp', 'bootmgr', 'bootnxt',
]);
// Segments refused anywhere below a drive root: every user's (and app's) AppData.
const DRIVE_DENY_SEGMENTS = ['appdata'];

/**
 * Default drive lookup: PowerShell Get-CimInstance (no new dependency). Resolves to
 * [{ letter: 'C', type: 3 }, ...]; rejects on failure.
 */
function defaultDriveLookup() {
  const { execFile } = require('child_process');
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve, reject) => {
    execFile(ps, ['-NoProfile', '-NonInteractive', '-Command',
      "Get-CimInstance Win32_LogicalDisk | ForEach-Object { $_.DeviceID + '=' + $_.DriveType }"],
    { windowsHide: true, timeout: 15000 }, (err, stdout) => {
      if (err) return reject(err);
      resolve(parseDriveList(stdout));
    });
  });
}

function parseDriveList(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^\s*([a-zA-Z]):\s*=\s*(\d+)\s*$/.exec(line);
    if (m) out.push({ letter: m[1].toUpperCase(), type: Number(m[2]) });
  }
  return out;
}

/**
 * Drive letter -> DriveType cache. Loaded when created, refreshed at most every `ttlMs`
 * (a failed first load is retried after `retryMs`). `lookup` may return an array or a promise.
 * typeOf() never blocks: an unknown drive returns null (the caller refuses it).
 */
function createDriveTypeCache({ lookup = defaultDriveLookup, ttlMs = 60000, retryMs = 5000, now = Date.now } = {}) {
  let map = null;
  let loadedAt = 0;
  let attemptAt = -Infinity;
  let inflight = null;

  const apply = (list) => {
    if (!Array.isArray(list)) return;
    const next = new Map();
    for (const d of list) {
      if (d && typeof d.letter === 'string' && /^[a-zA-Z]:?$/.test(d.letter)) next.set(d.letter[0].toUpperCase(), Number(d.type));
    }
    map = next;
    loadedAt = now();
  };

  function refresh() {
    if (inflight) return inflight;
    attemptAt = now();
    let r;
    try { r = lookup(); } catch { r = null; }
    if (!r || typeof r.then !== 'function') {
      apply(r);
      return Promise.resolve();
    }
    inflight = r.then(apply, () => {}).finally(() => { inflight = null; });
    return inflight;
  }

  function maybeRefresh() {
    const t = now();
    if (t - attemptAt < retryMs) return;
    if (!map || t - loadedAt >= ttlMs) refresh();
  }

  refresh();
  return {
    typeOf(letter) {
      maybeRefresh();
      if (!map || typeof letter !== 'string' || !letter) return null;
      const v = map.get(letter[0].toUpperCase());
      return v === undefined ? null : v;
    },
    refresh,
  };
}

/**
 * Linux mount points of the user's own drives (platform/drives.js localMountSource), looked up at
 * most every `ttlMs`. `mounts()` never throws: a lookup that fails gives no mounts (nothing extra
 * is readable), never a guess.
 */
function createMountCache({ lookup, ttlMs = 60000, now = Date.now }) {
  let list = null;
  let at = -Infinity;
  return {
    mounts() {
      const t = now();
      if (!list || t - at >= ttlMs) {
        let found = [];
        try { found = lookup(); } catch { found = []; }
        list = (Array.isArray(found) ? found : [])
          .map((m) => (m && typeof m.mount === 'string' && path.isAbsolute(m.mount) ? realRoot(m.mount) : null))
          .filter((m) => m && path.dirname(m) !== m);
        at = t;
      }
      return list;
    },
  };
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
 * @param {string[]} cfg.writeRoots    the user folders (read roots; the name is from when writes existed)
 * @param {string[]} cfg.readRoots     extra folders where reads are allowed (write roots count too)
 * @param {string[]} [cfg.denyRoots]   never readable (userData, AppData ...)
 * @param {() => string[]} [cfg.extraReadRoots] read roots looked up per call (imported folders)
 * @param {boolean|object} [cfg.localDrives] Windows only. When set, 'read'
 *   is also allowed anywhere on a local fixed or removable drive (DriveType 3 / 2),
 *   except system folders, any AppData, deny roots and secret files. Object form:
 *   { lookup, ttlMs, retryMs, now, env, denySegments, enabled } — lookup/env are for tests.
 * @param {object|null} [cfg.localMounts] Linux: platform/drives.js localMountSource(), whose
 *   lookup() lists the user's mounted local drives ([{ mount }]). When given and supported,
 *   'read' is also allowed inside those mounts, except deny roots and secret files.
 */
function createFsPolicy(cfg) {
  const rootsOf = (list) => (list || []).map((p) => (typeof p === 'string' && p ? realRoot(p) : null)).filter(Boolean);

  const driveOpts = cfg.localDrives && typeof cfg.localDrives === 'object' ? cfg.localDrives : {};
  const drivesOn = !!cfg.localDrives && (IS_WIN || driveOpts.enabled === true);
  const drives = drivesOn ? createDriveTypeCache(driveOpts) : null;
  const mountOpts = cfg.localMounts && typeof cfg.localMounts === 'object' ? cfg.localMounts : null;
  const mounts = mountOpts && typeof mountOpts.lookup === 'function' && mountOpts.supported !== false
    ? createMountCache({ lookup: () => mountOpts.lookup(), ttlMs: mountOpts.ttlMs, now: mountOpts.now })
    : null;
  /**
   * Linux mounted drives: '' when the path is in none, 'system' when it is in a system, program or
   * AppData folder of that drive (a mounted Windows partition: the same folders as the drive rule
   * above), 'ok' otherwise.
   */
  function mountKind(real) {
    if (!mounts) return '';
    const root = mounts.mounts().find((m) => isInside(m, real));
    if (!root) return '';
    const parts = path.relative(root, real).split(/[\\/]+/).filter(Boolean).map((s) => s.toLowerCase());
    if (parts.length && (DRIVE_SYSTEM_TOP.has(parts[0]) || parts[0].startsWith('$'))) return 'system';
    if (parts.some((s) => driveDenySegments.has(s))) return 'system';
    return 'ok';
  }
  /** Read via a mounted drive (Linux). Returns false when the path is in none; throws when refused. */
  function mountRead(real) {
    const kind = mountKind(real);
    if (kind === 'system') throw new PolicyError('system_refused', 'System and program folders (Windows, Program Files, ProgramData, AppData) cannot be read.');
    return kind === 'ok';
  }
  const driveDenySegments = new Set((driveOpts.denySegments || DRIVE_DENY_SEGMENTS).map((s) => s.toLowerCase()));
  const sysEnv = driveOpts.env || process.env;
  const systemRoots = () => rootsOf([sysEnv.SystemRoot, sysEnv.windir, sysEnv.ProgramFiles, sysEnv['ProgramFiles(x86)'],
    sysEnv.ProgramW6432, sysEnv.ProgramData, sysEnv.ALLUSERSPROFILE]);

  /** Is this real path a system / program / recovery location (on any drive)? No disk access. */
  function isSystemPath(real, sysRoots) {
    const m = /^([a-zA-Z]):[\\/]?(.*)$/.exec(real);
    if (!m) return true; // not a drive path: refuse
    const parts = m[2].split(/[\\/]+/).filter(Boolean).map((s) => s.toLowerCase());
    if (parts.length && (DRIVE_SYSTEM_TOP.has(parts[0]) || parts[0].startsWith('$'))) return true;
    if (parts.some((s) => driveDenySegments.has(s))) return true;
    return (sysRoots || systemRoots()).some((s) => isInside(s, real));
  }

  /** Read via the local-drive rule. Returns false when the rule is off; throws when refused. */
  function localDriveRead(real) {
    if (!drives) return false;
    const m = /^([a-zA-Z]):[\\/]/.exec(real) || /^([a-zA-Z]):$/.exec(real);
    if (!m) throw new PolicyError('drive_refused', 'Only files on this PC\'s own drives can be read.');
    const type = drives.typeOf(m[1]);
    if (type === null) throw new PolicyError('drive_unknown', 'That drive could not be checked yet. Try again in a moment.');
    if (!LOCAL_DRIVE_TYPES.has(type)) throw new PolicyError('drive_refused', 'Network, CD and other non-local drives cannot be read.');
    if (isSystemPath(real)) throw new PolicyError('system_refused', 'System and program folders (Windows, Program Files, ProgramData, AppData) cannot be read.');
    return true;
  }

  function roots() {
    const write = rootsOf(cfg.writeRoots);
    const extra = rootsOf(typeof cfg.extraReadRoots === 'function' ? safeList(cfg.extraReadRoots) : []);
    return {
      write,
      read: [...write, ...rootsOf(cfg.readRoots), ...extra],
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
    if (mode === 'read') {
      if (!r.read.some((root) => isInside(root, real)) && !mountRead(real) && !localDriveRead(real)) {
        throw new PolicyError('outside_allowed', 'Only files in your user folders (Documents, Desktop, Downloads ...) or imported folders can be used.');
      }
    } else {
      throw new PolicyError('invalid_mode', `Unknown mode ${mode}`);
    }
    return { path: real, exists: info.exists, isDir: info.isDir };
  }

  /**
   * Cheap per-file filter for recursive walks (the document index) that already started from
   * a checked folder: no deny root, no secret, and (when the walk may be on a drive) no system
   * folder. Roots are resolved once per filter, not per file.
   */
  function readFilter() {
    const r = roots();
    const sys = drives ? systemRoots() : [];
    return (p) => {
      if (typeof p !== 'string' || !p) return false;
      const abs = path.resolve(p);
      if (r.deny.some((d) => isInside(d, abs))) return false;
      if (isDeniedSecret(abs)) return false;
      if (r.read.some((root) => isInside(root, abs))) return true;
      const kind = mountKind(abs);
      if (kind) return kind === 'ok';
      return !!drives && !isSystemPath(abs, sys);
    };
  }

  return { check, roots, readFilter };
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

module.exports = {
  PolicyError,
  createFsPolicy,
  checkSyntax,
  resolveReal,
  isInside,
  isDeniedSecret,
  filterImportedFolders,
  createDriveTypeCache,
  createMountCache,
  parseDriveList,
};

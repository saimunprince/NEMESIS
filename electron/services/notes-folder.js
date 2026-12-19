'use strict';
/**
 * Your own notes folder as a second brain (docs/ROAMIES_IDEAS_PLAN.md R19), main process side.
 *
 * The user points the app at a folder of notes they already keep (an Obsidian vault, any folder of
 * markdown). Off by default; chosen in Settings > Memory. Saved in `<userData>/notes.json` in the one
 * shape both sides use (the engine gets the same object as `notes` in its config):
 *
 *   { enabled: boolean (false), folder: string|null, readOnly: string[] (["_raw"]), writeFolder: string|null ("_jarvis") }
 *
 * `readOnly` and `writeFolder` are paths relative to `folder`, written with "/".
 *
 * Rules enforced here, in code:
 *   - The folder comes only from the main-process folder picker, and must exist, be a directory, pass
 *     the app's read policy (fs-policy.js: no AppData, no secrets, no network drives, no system or
 *     program folders), and be neither a drive root, the home folder itself, a system folder, nor the
 *     app's own data folder.
 *   - Every path is resolved with realpath (symlinks and junctions followed to where they really
 *     point) and compared with path.relative, case-insensitively on Windows. Anything that resolves
 *     outside the chosen folder (a ".." or a link that escapes) is refused, for reads and writes.
 *   - Writes only inside `writeFolder`, and never inside a read-only folder (checked on the lexical
 *     and the real path, so a link from the write folder into `_raw` is refused too).
 *   - Search reuses the document index (doc-index.js) with its own index folder
 *     `<userData>/notes-index/`, walking only the chosen folder. The meaning vectors go only to an
 *     embedding server on this PC (no "send to another computer" switch exists for notes), and
 *     embeddings.js refuses any non-local server in Local-only mode.
 *   - Notes clipped from the web (front matter `source: http…` / `url: http…`, or a "clipped from"
 *     line) are marked `web: true`, so the engine can count them as web content (taint).
 *   - People on: the folder belongs to the Owner. Nobody else's turn reads or changes it (`isOwner`).
 *   - Remove: the setting is cleared and the notes index is deleted, so no copy stays.
 *
 * No Electron here: the read policy, the lock, the owner check and the embedder come from outside.
 */
const fs = require('fs');
const path = require('path');
const { pathKey } = require('../platform/paths');

const FILE_NAME = 'notes.json';
const INDEX_DIR = 'notes-index';
const DEFAULT_READ_ONLY = Object.freeze(['_raw']);
const DEFAULT_WRITE_FOLDER = '_jarvis';
const LIMITS = Object.freeze({
  readOnly: 20,
  subPathChars: 200,
  subDepth: 6,
  subfolders: 200,
  headBytes: 4096,
  maxResults: 10,
  maxQueryChars: 500,
});

const RESERVED_DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$|clock\$)$/i;
// Folders that are the system itself, on Linux and macOS (Windows' are in fs-policy.js and below).
const UNIX_SYSTEM = ['/bin', '/boot', '/dev', '/etc', '/lib', '/lib64', '/opt', '/proc', '/root', '/run', '/sbin', '/srv', '/sys', '/usr', '/var', '/System', '/Library', '/Applications', '/private/etc', '/private/var/db'];

const fail = (code, extra) => ({ ok: false, code, ...extra });

/** Is `target` the same as or below `root`? Resolved paths, case-insensitive where the system is. */
function inside(root, target) {
  if (!root || !target) return false;
  const rel = path.relative(pathKey(path.resolve(root)), pathKey(path.resolve(target)));
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * The real path of `p`: realpath of the longest part that exists, with the rest appended as given.
 * A missing tail that tries ".." is refused by the callers' inside checks, since path.resolve has
 * already folded it.
 */
function realOf(p) {
  let cur = path.resolve(String(p));
  const tail = [];
  for (;;) {
    try {
      const real = fs.realpathSync.native(cur);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch (err) {
      if (err && err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(String(p));
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

/**
 * A folder inside the notes folder, as the user gives it: "_raw", "Archive/Old". Back slashes become
 * "/", outer slashes go. Null when it is not a plain relative path (absolute, a drive, "..", ".",
 * control characters, ":" streams, reserved device names, a part ending in a dot or space, too deep).
 */
function cleanSubPath(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!text || text.length > LIMITS.subPathChars) return null;
  if (/[\u0000-\u001f\u007f:*?"<>|]/.test(text)) return null;
  if (path.isAbsolute(raw.trim()) || /^[a-zA-Z]:/.test(raw.trim()) || raw.trim().startsWith('/') || raw.trim().startsWith('\\')) return null;
  const parts = text.split('/');
  if (parts.length > LIMITS.subDepth) return null;
  for (const part of parts) {
    if (!part || part === '.' || part === '..') return null;
    if (/[. ]$/.test(part)) return null;
    if (RESERVED_DEVICE.test(part.split('.')[0])) return null;
  }
  return parts.join('/');
}

/** The saved setting, cleaned into the shared shape. Missing keys get their defaults. */
function cleanConfig(raw) {
  const s = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const folder = typeof s.folder === 'string' && s.folder && path.isAbsolute(s.folder) && !s.folder.includes('\0') ? s.folder : null;
  let readOnly = [...DEFAULT_READ_ONLY];
  if (Array.isArray(s.readOnly)) {
    const seen = new Set();
    readOnly = [];
    for (const item of s.readOnly) {
      const sub = cleanSubPath(item);
      if (!sub || seen.has(pathKey(sub))) continue;
      seen.add(pathKey(sub));
      readOnly.push(sub);
      if (readOnly.length >= LIMITS.readOnly) break;
    }
  }
  let writeFolder = DEFAULT_WRITE_FOLDER;
  if (Object.prototype.hasOwnProperty.call(s, 'writeFolder')) writeFolder = s.writeFolder === null ? null : cleanSubPath(s.writeFolder);
  return { enabled: s.enabled === true && Boolean(folder), folder, readOnly, writeFolder };
}

/** Two relative sub paths overlap: one is the other or inside it. */
function overlaps(a, b) {
  const x = pathKey(a).split('/');
  const y = pathKey(b).split('/');
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i += 1) if (x[i] !== y[i]) return false;
  return true;
}

/** `platform`: a Node platform name, for tests; otherwise the running system's (the platform layer). */
function systemFolders(env = process.env, platform = null) {
  const { osName, current } = require('../platform');
  if ((platform ? osName(platform) : current().os) === 'windows') {
    return [env.SystemRoot, env.windir, env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramW6432, env.ProgramData, env.ALLUSERSPROFILE]
      .filter((p) => typeof p === 'string' && p);
  }
  return UNIX_SYSTEM;
}

/**
 * Can this picked folder be the notes folder? `policy` is the app's read policy (fs-policy.js).
 * @returns {{ ok: true, path: string } | { ok: false, code: string, message?: string }}
 */
function validateFolder(picked, { policy, userDataDir = '', home = require('os').homedir(), env = process.env, platform = null, system = null } = {}) {
  if (typeof picked !== 'string' || !picked.trim() || picked.includes('\0')) return fail('bad_path');
  if (!path.isAbsolute(picked)) return fail('bad_path');
  let checked;
  try {
    checked = policy.check(picked, 'read');
  } catch (err) {
    const code = String(err?.code || '');
    return fail(code === 'system_refused' ? 'system_folder' : 'refused', { message: String(err?.message || 'That folder cannot be used.').slice(0, 200) });
  }
  if (!checked.exists) return fail('missing');
  if (!checked.isDir) return fail('not_folder');
  const real = checked.path;
  if (path.dirname(real) === real) return fail('drive_root');
  if ((Array.isArray(system) ? system : systemFolders(env, platform)).some((s) => { const r = safeReal(s); return inside(r, real) || inside(real, r); })) return fail('system_folder');
  const homeReal = safeReal(home);
  if (homeReal && pathKey(path.resolve(homeReal)) === pathKey(path.resolve(real))) return fail('too_broad');
  const data = safeReal(userDataDir);
  if (data && (inside(data, real) || inside(real, data))) return fail('app_data');
  return { ok: true, path: real };
}

function safeReal(p) {
  if (typeof p !== 'string' || !p) return '';
  try { return realOf(p); } catch { return path.resolve(p); }
}

/** Front matter `source: http…` / `url: http…`, or a "clipped from" line: a note clipped from the web. */
function isWebClipped(text) {
  const head = String(text || '').slice(0, LIMITS.headBytes).replace(/^﻿/, '');
  const fm = /^---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)\s*(?:\r?\n|$)/.exec(head);
  if (fm && /^\s*(?:source|url|source_url|source-url|clipped_from|origin)\s*:\s*["']?https?:\/\//im.test(fm[1])) return true;
  return /\bclipped\s+from\b/i.test(head);
}

/**
 * @param {{
 *   userDataDir: string,
 *   policy: { check: Function, readFilter: () => (p: string) => boolean },
 *   isLocked?: () => boolean,
 *   isOwner?: (channel: 'typed'|'voice') => boolean,
 *   peopleOn?: () => boolean,
 *   getEmbedder?: () => { url?: string, model?: string },
 *   createIndex?: (o: object) => object,   tests; default doc-index.js createDocIndex
 *   indexOptions?: object,                  tests: openDb, embed, extract, limits
 *   emit?: (event: object) => void,
 *   log?: object, env?: object, home?: string, platform?: string,
 * }} o
 */
function createNotesFolder(o = {}) {
  const userDataDir = String(o.userDataDir || '');
  const file = path.join(userDataDir, FILE_NAME);
  const indexDir = path.join(userDataDir, INDEX_DIR);
  const log = o.log || console;
  const emit = (event) => { try { o.emit?.(event); } catch { /* window gone */ } };
  const locked = () => { try { return Boolean(o.isLocked?.()); } catch { return true; } };
  const peopleOn = () => { try { return Boolean(o.peopleOn?.()); } catch { return true; } };
  // With People off everyone at this PC is the account's owner. On: only the Owner. A failing check refuses.
  const owner = (channel = 'typed') => {
    if (!peopleOn()) return true;
    try { return o.isOwner?.(channel) === true; } catch { return false; }
  };
  const vopts = {
    policy: o.policy, userDataDir,
    ...(o.home ? { home: o.home } : null), ...(o.env ? { env: o.env } : null),
    ...(o.platform ? { platform: o.platform } : null), ...(Array.isArray(o.system) ? { system: o.system } : null),
  };

  let index = null;
  let indexFor = '';
  const clippedCache = new Map(); // path → { mtimeMs, web }

  // ── the setting ───────────────────────────────────────────────────────────
  function read() {
    try { return cleanConfig(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { return cleanConfig(null); }
  }
  function write(next) {
    const clean = cleanConfig(next);
    fs.mkdirSync(userDataDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(clean, null, 1), 'utf8');
    fs.renameSync(tmp, file);
    return clean;
  }

  /** The chosen folder's real path while it is still usable; '' otherwise. */
  function folderReal(cfg = read()) {
    if (!cfg.folder) return '';
    const v = validateFolder(cfg.folder, vopts);
    return v.ok ? v.path : '';
  }

  // ── path guards (reads and writes) ───────────────────────────────────────
  /** A path inside the notes folder, given relative to it or absolute. */
  function resolveInFolder(root, p) {
    if (typeof p !== 'string' || !p || p.includes('\0')) return fail('bad_path');
    const asked = path.isAbsolute(p) ? p : path.join(root, p);
    // ".." is folded by path.resolve; the inside checks then see where it really goes.
    if (!inside(root, path.resolve(asked))) return fail('outside_folder');
    let real;
    try { real = realOf(asked); } catch { return fail('unreadable'); }
    if (!inside(root, real)) return fail('outside_folder'); // a link or junction that leads out
    return { ok: true, path: real };
  }

  /** May this path be read as a note? */
  function canRead(p, { channel = 'typed' } = {}) {
    const cfg = read();
    if (!cfg.enabled) return fail('off');
    if (locked()) return fail('locked');
    if (!owner(channel)) return fail('owner_only');
    const root = folderReal(cfg);
    if (!root) return fail('folder_unavailable');
    const r = resolveInFolder(root, p);
    if (!r.ok) return r;
    try {
      if (!o.policy.readFilter()(r.path)) return fail('refused');
    } catch { return fail('refused'); }
    return r;
  }

  /**
   * May this path be written (created, changed, moved to, deleted)? Only inside the write folder,
   * never in a read-only folder: the read-only check runs on the lexical and the real path.
   */
  function canWrite(p, { channel = 'typed' } = {}) {
    const cfg = read();
    if (!cfg.enabled) return fail('off');
    if (locked()) return fail('locked');
    if (!owner(channel)) return fail('owner_only');
    const root = folderReal(cfg);
    if (!root) return fail('folder_unavailable');
    if (!cfg.writeFolder) return fail('no_write_folder');
    const r = resolveInFolder(root, p);
    if (!r.ok) return r;
    const lexical = path.resolve(path.isAbsolute(p) ? p : path.join(root, p));
    for (const sub of cfg.readOnly) {
      const ro = path.join(root, ...sub.split('/'));
      const roReal = safeReal(ro);
      if (inside(ro, lexical) || inside(ro, r.path) || (roReal && (inside(roReal, r.path) || inside(roReal, lexical)))) return fail('read_only');
    }
    const w = path.join(root, ...cfg.writeFolder.split('/'));
    const wReal = safeReal(w);
    if (!inside(root, wReal)) return fail('outside_folder'); // the write folder itself is a link out
    if (!inside(w, lexical) || !inside(wReal, r.path)) return fail('outside_write_folder');
    return r;
  }

  // ── the index (doc-index.js, reused) ─────────────────────────────────────
  function scopedPolicy() {
    return {
      check(p, mode) {
        const got = o.policy.check(p, mode);
        const root = folderReal();
        if (!root || !inside(root, got.path)) {
          const err = new Error('Only the chosen notes folder can be read.');
          err.code = 'outside_folder';
          throw err;
        }
        return got;
      },
      readFilter() {
        const base = o.policy.readFilter();
        const root = folderReal();
        return (p) => {
          if (!root || !base(p)) return false;
          let real;
          try { real = fs.realpathSync.native(p); } catch { return false; }
          return inside(root, real);
        };
      },
    };
  }

  function makeIndex() {
    const create = o.createIndex || require('./doc-index').createDocIndex;
    return create({
      dir: indexDir,
      policy: scopedPolicy(),
      isLocked: locked,
      getEmbedder: o.getEmbedder,
      emit: (event) => emit({ type: 'index', ...(event && typeof event === 'object' ? { index: event.type } : null) }),
      log,
      ...(o.indexOptions || {}),
    });
  }

  /** The index for the current folder: made when the feature is on, pointed at the folder. */
  function syncIndex() {
    const cfg = read();
    const root = cfg.enabled ? folderReal(cfg) : '';
    if (!root) {
      if (index) { try { index.setEnabled(false); } catch { /* closed */ } }
      return null;
    }
    if (!index) index = makeIndex();
    if (pathKey(indexFor) !== pathKey(root)) {
      let has = false;
      try {
        for (const f of index.status().folders || []) {
          if (pathKey(path.resolve(f.path)) === pathKey(path.resolve(root))) has = true;
          else index.removeFolder(f.path); // an older folder's entries go
        }
      } catch { /* fresh */ }
      const added = has ? null : index.addFolder(root);
      if (added && added.ok === false && added.code !== 'already_covered') {
        log.warn?.('[Notes] the notes folder could not be indexed:', added.code);
        return null;
      }
      indexFor = root;
    }
    let on = false;
    try { on = index.status().enabled === true; } catch { on = false; }
    if (!on) index.setEnabled(true);
    return index;
  }

  function indexStatus() {
    if (!index) return null;
    try {
      const s = index.status();
      return { files: s.files, chunks: s.chunks, running: s.running, mode: s.mode, lastRun: s.lastRun || null };
    } catch { return null; }
  }

  // ── status and changes ───────────────────────────────────────────────────
  function subfolders(root) {
    if (!root) return [];
    let entries = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
    return entries
      .filter((e) => e.isDirectory() && !e.isSymbolicLink() && !e.name.startsWith('.') && cleanSubPath(e.name) === e.name)
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b))
      .slice(0, LIMITS.subfolders);
  }

  function status() {
    const cfg = read();
    const root = cfg.folder ? folderReal(cfg) : '';
    let problem = '';
    if (cfg.folder && !root) {
      const v = validateFolder(cfg.folder, vopts);
      problem = v.ok ? '' : v.code;
    }
    return {
      ok: true,
      ...cfg,
      folderProblem: problem,
      subfolders: subfolders(root),
      people: peopleOn(),
      index: indexStatus(),
    };
  }

  const guardChange = () => {
    if (locked()) return fail('locked');
    if (!owner('typed')) return fail('owner_only');
    return null;
  };

  function setEnabled(on) {
    const refused = guardChange();
    if (refused) return refused;
    const cfg = read();
    if (on === true && !cfg.folder) return fail('no_folder');
    write({ ...cfg, enabled: on === true });
    syncIndex();
    emit({ type: 'changed' });
    return status();
  }

  function setReadOnly(list) {
    const refused = guardChange();
    if (refused) return refused;
    if (!Array.isArray(list) || list.length > LIMITS.readOnly) return fail('bad_read_only');
    const clean = [];
    for (const item of list) {
      const sub = cleanSubPath(item);
      if (!sub) return fail('bad_read_only');
      if (!clean.some((c) => pathKey(c) === pathKey(sub))) clean.push(sub);
    }
    const cfg = read();
    if (cfg.writeFolder && clean.some((sub) => overlaps(sub, cfg.writeFolder))) return fail('write_in_read_only');
    write({ ...cfg, readOnly: clean });
    emit({ type: 'changed' });
    return status();
  }

  function setWriteFolder(value) {
    const refused = guardChange();
    if (refused) return refused;
    let next = null;
    if (value !== null) {
      next = cleanSubPath(value);
      if (!next) return fail('bad_write_folder');
    }
    const cfg = read();
    if (next && cfg.readOnly.some((sub) => overlaps(sub, next))) return fail('write_in_read_only');
    write({ ...cfg, writeFolder: next });
    emit({ type: 'changed' });
    return status();
  }

  /** `picked` comes from the main-process folder dialog only. */
  async function setFolder(picked) {
    const refused = guardChange();
    if (refused) return refused;
    const v = validateFolder(picked, vopts);
    if (!v.ok) return v;
    const cfg = read();
    const changed = !cfg.folder || pathKey(path.resolve(cfg.folder)) !== pathKey(path.resolve(v.path));
    if (changed) await dropIndex(); // the old folder's index goes: no copy of it stays
    write({ ...cfg, folder: v.path, ...(changed ? { readOnly: [...DEFAULT_READ_ONLY], writeFolder: DEFAULT_WRITE_FOLDER } : null) });
    clippedCache.clear();
    syncIndex();
    emit({ type: 'changed' });
    return status();
  }

  /** Close the index (after a run in progress has stopped) and delete its folder. True when it is gone. */
  async function dropIndex() {
    const was = index;
    index = null;
    indexFor = '';
    clippedCache.clear();
    if (was) {
      try { was.stop(); } catch { /* closed */ }
      // stop() closes the database once a run in progress ends; run() on a stopped index hands back
      // that run (or ends at once), so the file is closed before it is deleted.
      try { await was.run?.(); } catch { /* stopped */ }
    }
    for (let i = 0; i < 5; i += 1) {
      try { fs.rmSync(indexDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch (err) {
        if (i === 4) log.warn?.('[Notes] the notes index could not be deleted:', err?.code || err?.message || err);
      }
      if (!fs.existsSync(indexDir)) return true;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return false;
  }

  /** Clear the setting and delete everything built from the folder. The user's notes are not touched. */
  async function remove() {
    const refused = guardChange();
    if (refused) return refused;
    const gone = await dropIndex();
    try { fs.rmSync(file, { force: true }); } catch { /* written below instead */ }
    if (fs.existsSync(file)) write(cleanConfig(null));
    emit({ type: 'changed' });
    return gone ? status() : fail('index_not_deleted');
  }

  // ── search, for the brain ────────────────────────────────────────────────
  function clipped(realPath) {
    let st;
    try { st = fs.statSync(realPath); } catch { return false; }
    const hit = clippedCache.get(realPath);
    if (hit && hit.mtimeMs === st.mtimeMs) return hit.web;
    let head = '';
    try {
      const fd = fs.openSync(realPath, 'r');
      try {
        const buf = Buffer.alloc(LIMITS.headBytes);
        const n = fs.readSync(fd, buf, 0, LIMITS.headBytes, 0);
        head = buf.subarray(0, n).toString('utf8');
      } finally { fs.closeSync(fd); }
    } catch { head = ''; }
    const web = isWebClipped(head);
    clippedCache.set(realPath, { mtimeMs: st.mtimeMs, web });
    return web;
  }

  /**
   * Search the notes (doc-index.js search, limited to the notes folder). Each passage names its note
   * (`note`, relative to the folder) and says whether the note was clipped from the web (`web`).
   */
  async function search(rawQuery, rawLimit, { channel = 'voice' } = {}) {
    const query = String(rawQuery ?? '').trim().slice(0, LIMITS.maxQueryChars);
    if (!query) return fail('no_query');
    const cfg = read();
    if (!cfg.enabled) return fail('off');
    if (locked()) return fail('locked');
    if (!owner(channel)) return fail('owner_only');
    const root = folderReal(cfg);
    if (!root) return fail('folder_unavailable');
    const idx = syncIndex();
    if (!idx) return fail('folder_unavailable');
    const limit = Math.max(1, Math.min(LIMITS.maxResults, Math.floor(Number(rawLimit) || 5)));
    const res = await idx.search(query, limit);
    if (!res || res.ok !== true) return fail(String(res?.code || 'failed'));
    // The lock or the owner may have changed while the search ran.
    if (locked()) return fail('locked');
    if (!owner(channel)) return fail('owner_only');
    const results = [];
    for (const r of res.results || []) {
      const allowed = resolveInFolder(root, r.path);
      if (!allowed.ok) continue;
      const note = path.relative(root, allowed.path).split(path.sep).join('/');
      results.push({ ...r, path: allowed.path, note, web: clipped(allowed.path) });
    }
    return { ok: true, mode: res.mode, reason: res.reason, partial: res.partial, lastRun: res.lastRun || null, results };
  }

  /**
   * The `notes` field of the engine's config: the shared shape, only while it is on, the folder is
   * still usable, the app is unlocked and (People on) the Owner is the one here. Null otherwise.
   */
  function forEngine() {
    const cfg = read();
    if (!cfg.enabled || !cfg.folder || locked()) return null;
    if (peopleOn() && !owner('voice') && !owner('typed')) return null;
    const root = folderReal(cfg);
    if (!root) return null;
    return { enabled: true, folder: root, readOnly: [...cfg.readOnly], writeFolder: cfg.writeFolder };
  }

  /**
   * People: whether the Owner is the one on each channel, for the engine (POST /notes/config "owner"),
   * so a turn by anyone else is refused there per channel. Null while People is off.
   */
  function ownerState() {
    if (!peopleOn()) return null;
    return { voice: owner('voice'), typed: owner('typed') };
  }

  /** At start: index the folder in the background when the feature is on. */
  function start() {
    try {
      const idx = syncIndex();
      idx?.start?.();
    } catch (err) { log.warn?.('[Notes] could not start:', err?.message || err); }
  }

  function stop() {
    if (index) { try { index.stop(); } catch { /* closed */ } }
    index = null;
    indexFor = '';
  }

  return {
    config: read, status, setEnabled, setFolder, setReadOnly, setWriteFolder, remove,
    canRead, canWrite, search, forEngine, ownerState, start, stop,
    _indexDir: indexDir, _file: file,
  };
}

module.exports = {
  createNotesFolder,
  cleanConfig,
  cleanSubPath,
  validateFolder,
  isWebClipped,
  DEFAULT_READ_ONLY,
  DEFAULT_WRITE_FOLDER,
  FILE_NAME,
  INDEX_DIR,
  LIMITS,
};

'use strict';
/**
 * "Delete all my data" (Settings > Account; REL-PRIVACY).
 *
 * Two steps, because a running app holds its own files open (the memory and People databases, the
 * logs, Chromium's storage), and Windows cannot delete an open file:
 *
 *   1. requestWipe(): the running app writes a marker file `<userData>/.erase-requested`, then quits
 *      and starts again (main.js does that after it signed out, removed the scheduled reminder tasks
 *      and turned "start at sign-in" off).
 *   2. runPendingWipe(): at the very start of the next launch, before any service or log opens a
 *      file, the marker is found and everything below is deleted. The app then shows its first-run
 *      screen, as on a new PC.
 *
 * What is deleted (wipeTargets):
 *   - the whole profile folder (userData: chats and their archive, the memory databases and their
 *     backups, saved keys, the account session, logs, People, reminders state, settings, the in-app
 *     browser's cookies, Chromium's storage);
 *   - <appData>/Jarvis/Memory and <appData>/Jarvis/Faces (the file memory and saved faces; on
 *     Windows that folder is the profile folder itself, elsewhere it is a separate one);
 *   - Documents/Jarvis Data (persona, memory notes, custom skills, research reports, task records,
 *     usage counts);
 *   - the reminders in the brain's harness file <home>/.claude/scheduled_tasks.json (the list is
 *     emptied; the file's other fields are kept), see INS-05;
 *   - the pre-rename profile <appData>/axe and a renamed leftover of it (axe.migrated-*), which a
 *     failed move can leave behind (main/bootstrap/legacy-profile.js);
 *   - extra files the platform layer names (the Linux screen-hands portal token);
 *   - the reminder timers registered with the OS (Linux systemd user units, macOS launch agents),
 *     through the remover main passes (platform/wipe-extras.js): the running app removes them
 *     before it restarts, and this start removes whatever that left;
 *   - a temp copy of the old memory database (<tmp>/jarvis-memory-move-*), which a kill in the
 *     middle of the memory move leaves behind;
 *   - a JARVIS_DATA_DIR folder (portable installs): only the entries Jarvis writes there (DATA_ENTRIES);
 *     the folder itself goes only when nothing else is left in it. A root, the home, Documents or
 *     appData is never accepted as that folder (safeDataOverride);
 *   - the OS key-store entry of the app's saved-key encryption (macOS Keychain, Linux Secret
 *     Service), through the remover main passes (platform/wipe-extras.js).
 *
 * Not deleted, and said so on screen: anything stored in the online account (notes and to-dos sync,
 * feedback, payment claims) - that needs the account to be deleted by support - and files the user
 * saved elsewhere (exports, downloads).
 *
 * A file that still cannot be removed is retried a few times and then left; the marker is removed
 * either way, so a stuck file never makes every later start wipe the profile again. What was left is
 * written to `<userData>/erase-result.json` (names only) and the log.
 */

const fs = require('fs');
const path = require('path');

const MARKER = '.erase-requested';
const RESULT = 'erase-result.json';
/** The word the page asks the user to type; main checks it too. */
const CONFIRM_TOKEN = 'erase-all-my-data';

/** What Jarvis (app and engine) writes into its data folder; nothing else there is touched. */
const DATA_ENTRIES = ['SOUL.md', 'MEMORY.md', 'skills', 'research', 'usage', 'tasks', 'agents', 'cache', 'effort', 'screen-timing'];
const LEGACY_PROFILE = 'axe';
const LEGACY_LEFTOVER = /^axe\.migrated-[\w-]{1,40}$/;
/** file-memory/migrate.js reads the old database through a copy in a temp folder of this name. */
const MEMORY_MOVE_SCRATCH = /^jarvis-memory-move-[\w-]{1,60}$/;

const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/**
 * A JARVIS_DATA_DIR value that is safe to empty of Jarvis's entries, or ''. Refused: a relative
 * path, a drive / file-system root, and the home, Documents, appData or profile folders themselves
 * (or a folder above one of them).
 */
function safeDataOverride(value, { userDataDir, appDataDir, documentsDir, homeDir } = {}) {
  const raw = String(value || '').trim();
  if (!raw || !path.isAbsolute(raw)) return '';
  const dir = path.resolve(raw);
  if (dir === path.parse(dir).root) return '';
  for (const guard of [homeDir, documentsDir, appDataDir, userDataDir]) {
    if (!guard) continue;
    const g = path.resolve(guard);
    const rel = path.relative(dir, g);
    // dir is the guard itself, or holds it.
    if (same(dir, g) || (rel && !rel.startsWith('..') && !path.isAbsolute(rel))) return '';
  }
  if (documentsDir && same(dir, path.join(documentsDir, 'Jarvis Data'))) return ''; // removed whole already
  return dir;
}

/** @param {{ userDataDir: string, appDataDir: string, documentsDir: string, homeDir: string, extraFiles?: string[], dataDirOverride?: string, tmpDir?: string }} dirs */
function wipeTargets(dirs) {
  const { userDataDir, appDataDir, documentsDir, homeDir, extraFiles, dataDirOverride, tmpDir } = dirs;
  const out = [];
  if (tmpDir) {
    let names = [];
    try { names = fs.readdirSync(tmpDir); } catch { names = []; }
    for (const name of names) if (MEMORY_MOVE_SCRATCH.test(name)) out.push({ kind: 'dir', path: path.join(tmpDir, name) });
  }
  if (appDataDir) {
    out.push({ kind: 'dir', path: path.join(appDataDir, 'Jarvis', 'Memory') });
    out.push({ kind: 'dir', path: path.join(appDataDir, 'Jarvis', 'Faces') });
    out.push({ kind: 'dir', path: path.join(appDataDir, LEGACY_PROFILE) });
    let names = [];
    try { names = fs.readdirSync(appDataDir); } catch { names = []; }
    for (const name of names) if (LEGACY_LEFTOVER.test(name)) out.push({ kind: 'dir', path: path.join(appDataDir, name) });
  }
  if (documentsDir) out.push({ kind: 'dir', path: path.join(documentsDir, 'Jarvis Data') });
  const override = safeDataOverride(dataDirOverride, dirs);
  if (override) out.push({ kind: 'data-entries', path: override });
  for (const file of Array.isArray(extraFiles) ? extraFiles : []) {
    if (typeof file === 'string' && file && path.isAbsolute(file)) out.push({ kind: 'file', path: file });
  }
  if (homeDir) out.push({ kind: 'harness-reminders', path: path.join(homeDir, '.claude', 'scheduled_tasks.json') });
  // Last: the profile's own contents (the folder itself stays, so the app can start in it).
  if (userDataDir) out.push({ kind: 'contents', path: userDataDir });
  return out;
}

/** What the page lists before it asks (paths for the user to read). */
function describeTargets(dirs) {
  return wipeTargets(dirs).map((t) => ({ kind: t.kind, path: t.path }));
}

function requestWipe(userDataDir, now = Date.now()) {
  fs.mkdirSync(userDataDir, { recursive: true });
  const file = path.join(userDataDir, MARKER);
  fs.writeFileSync(file, JSON.stringify({ requestedAt: now }), 'utf8');
  return file;
}

const pending = (userDataDir) => {
  try { return fs.existsSync(path.join(userDataDir, MARKER)); } catch { return false; }
};

const RM = { recursive: true, force: true, maxRetries: 6, retryDelay: 150 };

function removePath(p, failed) {
  try {
    fs.rmSync(p, RM);
  } catch (err) {
    failed.push({ path: p, code: err && err.code ? err.code : 'failed' });
  }
}

/** Empties the reminder list of the harness file; other fields stay. A missing file is fine. */
function clearHarnessReminders(file, failed) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) {
    if (err && err.code !== 'ENOENT') failed.push({ path: file, code: err.code || 'failed' });
    return;
  }
  let data;
  try { data = JSON.parse(text); } catch { data = null; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    // Not the harness's shape: not ours to touch.
    return;
  }
  if (!Array.isArray(data.tasks) || data.tasks.length === 0) return;
  try {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...data, tasks: [] }), 'utf8');
    fs.renameSync(tmp, file);
  } catch (err) {
    failed.push({ path: file, code: (err && err.code) || 'failed' });
  }
}

/**
 * Runs the wipe when the marker is there. Synchronous: it runs before the app opens anything.
 * @returns {{ ran: false } | { ran: true, failed: {path:string, code:string}[] }}
 */
function removeIfEmpty(dir) {
  try { fs.rmdirSync(dir); } catch { /* not empty, or gone: either way left as it is */ }
}

function runPendingWipe(dirs, { log = console, now = Date.now(), removeKey, removeSchedules, keep = [] } = {}) {
  // `keep`: plain names in the profile folder that stay (the single-instance lock's own files, main/bootstrap/wipe-gate.js).
  const kept = new Set((Array.isArray(keep) ? keep : []).filter((n) => typeof n === 'string' && /^[A-Za-z]+$/.test(n)));
  const { userDataDir } = dirs;
  if (!userDataDir || !pending(userDataDir)) return { ran: false };
  const failed = [];
  for (const target of wipeTargets(dirs)) {
    if (target.kind === 'dir') removePath(target.path, failed);
    else if (target.kind === 'file') {
      removePath(target.path, failed);
      removeIfEmpty(path.dirname(target.path));
    } else if (target.kind === 'data-entries') {
      for (const name of DATA_ENTRIES) removePath(path.join(target.path, name), failed);
      removeIfEmpty(target.path);
    }
    else if (target.kind === 'harness-reminders') clearHarnessReminders(target.path, failed);
    else if (target.kind === 'contents') {
      let names = [];
      try { names = fs.readdirSync(target.path); } catch { names = []; }
      for (const name of names) {
        if (name === MARKER || kept.has(name)) continue;
        removePath(path.join(target.path, name), failed);
      }
    }
  }
  if (typeof removeKey === 'function') {
    let answer;
    try { answer = removeKey(); } catch (err) { answer = { ok: false, code: (err && err.code) || 'failed' }; }
    if (answer && answer.ok === false) failed.push({ path: 'saved-key-store-entry', code: String(answer.code || 'failed').slice(0, 40) });
  }
  if (typeof removeSchedules === 'function') {
    let answer;
    try { answer = removeSchedules(); } catch { answer = { ok: false, left: ['reminder-timers'] }; }
    if (answer && answer.ok === false) {
      for (const name of (Array.isArray(answer.left) && answer.left.length ? answer.left : ['reminder-timers']).slice(0, 20)) failed.push({ path: String(name), code: 'failed' });
    }
  }
  // The marker goes last, and always: a file that would not go must not wipe every later start.
  try { fs.rmSync(path.join(userDataDir, MARKER), { force: true }); } catch { /* next start retries once more */ }
  try {
    fs.writeFileSync(path.join(userDataDir, RESULT), JSON.stringify({ at: now, left: failed.map((f) => path.basename(f.path)) }), 'utf8');
  } catch { /* the result note is optional */ }
  if (failed.length) log?.warn?.(`[Erase] all data erased except ${failed.length} item(s) that could not be removed: ${failed.map((f) => `${path.basename(f.path)} (${f.code})`).join(', ')}`);
  else log?.log?.('[Erase] all local data erased.');
  return { ran: true, failed };
}

/** The last erase, for the page (once): { at, left: [names] } or null. Reading it removes it. */
function takeResult(userDataDir) {
  const file = path.join(userDataDir, RESULT);
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    try { fs.rmSync(file, { force: true }); } catch { /* shown again next time */ }
    return data && typeof data === 'object' ? { at: Number(data.at) || 0, left: Array.isArray(data.left) ? data.left.map(String).slice(0, 20) : [] } : null;
  } catch {
    return null;
  }
}

module.exports = { wipeTargets, describeTargets, safeDataOverride, DATA_ENTRIES, requestWipe, runPendingWipe, takeResult, pending, MARKER, CONFIRM_TOKEN };

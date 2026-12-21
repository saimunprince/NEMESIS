'use strict';
// Plan R3, the part that does not need an updater: a copy of the user's data before a new
// version touches it, and a record of whether that version has run well.
//
// The app has no auto-update yet (shelved by the owner, CA-06): a new version arrives by a new
// installer. Its first start may migrate the memory database and the settings files. So, at the
// very start of main and before any service opens its files, prepare() compares the version with
// the one that ran last. When it changed, the data is copied to
// <userData>/backups/before-<version>-<stamp>/ and the new version runs "on trial". confirm()
// ends the trial once the app has been up and well for a while. Only the newest KEEP copies stay.
//
// What is copied: the top-level settings files (*.json), the memory folder, the engine's agent
// folder (its settings, skills state, receipts), the awareness folder and the workspaces folder
// (workspaces.db, docs/JARVIS_WORKSPACE_PLAN.md Phase B). Not copied: the
// browser caches, logs, attachments and the engine's Python cache, which the app rebuilds.
// The copy stays inside userData, so it has the same protection as the data itself.
//
// Rolling the program back needs the old installer; this only makes sure the data from before
// the update still exists. Nothing here deletes user data except older copies made by this file.

const fs = require('fs');
const path = require('path');

const STATE_FILE = 'version-state.json';
const BACKUP_DIR = 'backups';
const PREFIX = 'before-';
const KEEP = 2;
const FOLDERS = ['memory', 'voice-beta-agent', 'awareness', 'workspaces'];
/** Signs that a version without this file ran here before (an upgrade, not a first install). */
const OLD_DATA = ['memory', 'chats.json', 'voice_beta.json', 'app-config.json'];
const SKIP_JSON = new Set([STATE_FILE]);

function readState(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function writeState(file, state) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, file);
}

function stampOf(ms) {
  const d = new Date(ms);
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
}

const safeVersion = (v) => String(v || 'unknown').replace(/[^0-9A-Za-z.+-]/g, '_').slice(0, 40);

/** Copy the data that a new version may migrate. Returns the folder and what went in. */
function copyData(userDataDir, dest) {
  fs.mkdirSync(dest, { recursive: true });
  const copied = [];
  for (const name of fs.readdirSync(userDataDir)) {
    if (!name.endsWith('.json') || SKIP_JSON.has(name)) continue;
    const from = path.join(userDataDir, name);
    try {
      if (!fs.statSync(from).isFile()) continue;
      fs.copyFileSync(from, path.join(dest, name));
      copied.push(name);
    } catch { /* a file that vanished or is locked is skipped, not fatal */ }
  }
  for (const name of FOLDERS) {
    const from = path.join(userDataDir, name);
    if (!fs.existsSync(from)) continue;
    fs.cpSync(from, path.join(dest, name), { recursive: true, errorOnExist: false, force: true });
    copied.push(`${name}/`);
  }
  return copied;
}

/** Keep only the newest `keep` copies made by this file. */
function prune(root, keep) {
  let names = [];
  try { names = fs.readdirSync(root).filter((n) => n.startsWith(PREFIX)); } catch { return []; }
  const byAge = names
    .map((n) => { try { return { n, at: fs.statSync(path.join(root, n)).mtimeMs }; } catch { return null; } })
    .filter(Boolean)
    .sort((a, b) => b.at - a.at);
  const gone = [];
  for (const { n } of byAge.slice(keep)) {
    try { fs.rmSync(path.join(root, n), { recursive: true, force: true }); gone.push(n); } catch { /* try next start */ }
  }
  return gone;
}

/**
 * @param {{ userDataDir: string, version: string, now?: () => number, log?: (msg: string) => void, keep?: number }} opts
 */
function createUpdateGuard({ userDataDir, version, now = Date.now, log = () => {}, keep = KEEP }) {
  const file = path.join(userDataDir, STATE_FILE);
  let state = readState(file);

  return {
    /** Call once, first thing in main, before any service opens its files. */
    prepare() {
      state = readState(file);
      const last = typeof state.lastRun === 'string' ? state.lastRun : '';
      const upgradedFromUnknown = !last && OLD_DATA.some((n) => fs.existsSync(path.join(userDataDir, n)));
      const changed = (last && last !== version) || upgradedFromUnknown;
      if (changed) {
        const at = now();
        const root = path.join(userDataDir, BACKUP_DIR);
        const dir = path.join(root, `${PREFIX}${safeVersion(version)}-${stampOf(at)}`);
        let copied = [];
        try {
          copied = copyData(userDataDir, dir);
          log(`[Update] ${last || 'an older version'} -> ${version}: data copied before it is opened (${copied.length} items)`);
        } catch (err) {
          log(`[Update] the copy before ${version} could not be made: ${err && err.message ? err.message : err}`);
        }
        const gone = prune(root, keep);
        if (gone.length) log(`[Update] removed ${gone.length} older copy(ies)`);
        state = {
          ...state,
          lastRun: version,
          trial: { version, from: last || null, since: at, starts: 1, backup: copied.length ? path.basename(dir) : null },
        };
      } else if (state.trial && state.trial.version === version) {
        state = { ...state, lastRun: version, trial: { ...state.trial, starts: (Number(state.trial.starts) || 0) + 1 } };
      } else {
        state = { ...state, lastRun: version };
      }
      try { writeState(file, state); } catch (err) { log(`[Update] state not saved: ${err && err.message ? err.message : err}`); }
      return this.status();
    },

    /** The new version ran well: end its trial. */
    confirm() {
      if (!state.trial || state.trial.version !== version) return false;
      state = { ...state, lastGood: version, lastGoodAt: now(), trial: null };
      try { writeState(file, state); } catch { return false; }
      log(`[Update] ${version} ran well; trial over`);
      return true;
    },

    /** For diagnostics: versions and trial, never paths outside userData or file contents. */
    status() {
      return {
        version,
        lastGood: state.lastGood || null,
        trial: state.trial ? { ...state.trial } : null,
      };
    },
  };
}

module.exports = { createUpdateGuard, STATE_FILE, BACKUP_DIR };

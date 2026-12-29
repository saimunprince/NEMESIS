'use strict';
// Written from docs/cleanroom/memory.md (clean-room, 24 Dec 2026).
//
// File handling for memory.db: open + upgrade, health check, and the backup set (make, thin
// out, mirror, verify, restore after damage). The caller hands in the folder, so nothing here
// imports electron and tests can point it at a temp folder. The database stays plain SQLite;
// secrets are stripped before they are ever written, not encrypted afterwards.

const fs = require('fs');
const path = require('path');
const { MIGRATIONS, SchemaTooNewError, migrate } = require('./schema');
const { FILES, BACKUP, DAY } = require('./config');

// memory-YYYYMMDD-HHMMSS.db
const BACKUP_FILE = /^memory-(\d{8})-(\d{6})\.db$/;

// Connection settings applied on every open.
const PRAGMAS = ['foreign_keys = ON', 'busy_timeout = 5000', 'journal_mode = WAL', 'synchronous = NORMAL'];

// ── driver ─────────────────────────────────────────────────────────────────────────────────
// better-sqlite3 is required lazily and only once. Keep it on 12.x: 13.x fails to load under
// the Electron version the app ships.
const driver = { tried: false, mod: null, error: null };

function loadDriver() {
  if (!driver.tried) {
    driver.tried = true;
    try {
      // eslint-disable-next-line global-require
      driver.mod = require('better-sqlite3');
    } catch (err) {
      driver.error = err;
    }
  }
  return driver.mod;
}

const getDriverError = () => driver.error;

// ── paths and stamps ──────────────────────────────────────────────────────────────────────
const memoryDir = (base) => base;
const dbPath = (base) => path.join(base, FILES.dbName);
const backupDir = (base) => path.join(base, FILES.backupDirName);

// Local time as YYYYMMDD-HHMMSS.
function stamp(ts) {
  const d = new Date(ts);
  const pad = (n) => (n < 10 ? `0${n}` : String(n));
  const date = [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('');
  const time = [d.getHours(), d.getMinutes(), d.getSeconds()].map(pad).join('');
  return `${date}-${time}`;
}

function parseStamp(date, time) {
  const n = (s, a, b) => parseInt(s.slice(a, b), 10);
  return new Date(n(date, 0, 4), n(date, 4, 6) - 1, n(date, 6, 8), n(time, 0, 2), n(time, 2, 4), n(time, 4, 6)).getTime();
}

const shut = (handle) => {
  try { handle.close(); } catch { /* already closed */ }
};

const userVersion = (handle) => Number(handle.pragma('user_version', { simple: true }));

// ── open / close ───────────────────────────────────────────────────────────────────────────

// Copy taken right before an upgrade; an existing copy of the same version is never replaced.
function copyBeforeUpgrade(handle, file, version, now) {
  let target = `${file}.bak-v${version}`;
  if (fs.existsSync(target)) target += `-${stamp(now)}`;
  try {
    handle.exec(`VACUUM INTO '${target.split("'").join("''")}'`);
  } catch (err) {
    throw new Error(`Memory backup before upgrade failed, upgrade skipped: ${err.message}`);
  }
  return target;
}

function openMemoryDb(base, opts = {}) {
  const Sqlite = opts.driver || loadDriver();
  if (!Sqlite) {
    const why = driver.error ? driver.error.message : 'unknown';
    throw new Error(`Memory database driver did not load: ${why}`);
  }
  for (const dir of [base, backupDir(base)]) fs.mkdirSync(dir, { recursive: true });
  const file = dbPath(base);
  const hadFile = fs.existsSync(file);
  const steps = opts.migrations || MIGRATIONS;

  const handle = new Sqlite(file);
  try {
    const version = userVersion(handle) || 0;
    if (version > steps.length) throw new SchemaTooNewError(version, steps.length);
    for (const p of PRAGMAS) handle.pragma(p);
    const needsUpgrade = hadFile && version > 0 && version < steps.length;
    const preMigrationBackup = needsUpgrade ? copyBeforeUpgrade(handle, file, version, opts.now || Date.now()) : null;
    const migrated = migrate(handle, steps);
    return { db: handle, file, migrated, preMigrationBackup };
  } catch (err) {
    // On Windows a handle left open keeps the (possibly broken) file locked.
    shut(handle);
    throw err;
  }
}

function closeMemoryDb(handle) {
  if (!handle || handle.open === false) return;
  try { handle.pragma('wal_checkpoint(TRUNCATE)'); } catch { /* best effort */ }
  shut(handle);
}

function quickCheck(handle) {
  try {
    return handle.pragma('quick_check', { simple: true }) === 'ok';
  } catch {
    return false;
  }
}

// ── backups ────────────────────────────────────────────────────────────────────────────────

// Backups in the folder, newest first: { name, file, at, size }.
function listBackups(base) {
  const dir = backupDir(base);
  let entries = [];
  try { entries = fs.readdirSync(dir); } catch { return []; }
  const found = [];
  for (const name of entries) {
    const hit = name.match(BACKUP_FILE);
    if (!hit) continue;
    const file = path.join(dir, name);
    let size = 0;
    try { size = fs.statSync(file).size; } catch { /* unreadable: size 0 */ }
    found.push({ name, file, at: parseStamp(hit[1], hit[2]), size });
  }
  found.sort((x, y) => y.at - x.at);
  return found;
}

// Bucket keys for thinning: one kept per local day, per 7-day block, per local month.
const dayKey = (at) => new Date(at).toDateString();
const weekKey = (at) => `w${Math.floor(at / (DAY * 7))}`;
const monthKey = (at) => { const d = new Date(at); return `${d.getFullYear()}/${d.getMonth()}`; };

// Keeps the newest backup, plus the first one met (newest first) in each of the last
// BACKUP.keepDaily days, keepWeekly weeks and keepMonthly months; deletes the rest.
function pruneBackups(base) {
  const all = listBackups(base);
  if (all.length < 2) return [];
  const keep = new Set([all[0].name]);
  const plans = [[dayKey, BACKUP.keepDaily], [weekKey, BACKUP.keepWeekly], [monthKey, BACKUP.keepMonthly]];
  for (const [bucket, max] of plans) {
    const used = new Set();
    for (const b of all) {
      const k = bucket(b.at);
      if (used.has(k)) continue;
      if (used.size === max) break;
      used.add(k);
      keep.add(b.name);
    }
  }
  const removed = [];
  for (const b of all.filter((x) => !keep.has(x.name))) {
    try {
      fs.unlinkSync(b.file);
      removed.push(b.name);
    } catch { /* left in place, not reported */ }
  }
  return removed;
}

// Copies one backup to a second folder (another drive) and keeps the newest `keep` copies there.
function mirrorBackup(file, mirrorDir, keep = 2) {
  try {
    fs.mkdirSync(mirrorDir, { recursive: true });
    const copy = path.join(mirrorDir, path.basename(file));
    fs.copyFileSync(file, copy);
    const names = fs.readdirSync(mirrorDir).filter((n) => BACKUP_FILE.test(n));
    names.sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
    names.slice(keep).forEach((n) => {
      try { fs.unlinkSync(path.join(mirrorDir, n)); } catch { /* ignore */ }
    });
    return copy;
  } catch {
    return null;
  }
}

async function backupNow(db, base, now = Date.now(), mirrorDir = null) {
  const dir = backupDir(base);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `memory-${stamp(now)}.db`);
  if (fs.existsSync(file)) fs.unlinkSync(file);
  // SQLite's online backup gives a consistent copy that includes the WAL; copying the file would not.
  await db.backup(file);
  const result = { file, size: fs.statSync(file).size };
  result.pruned = pruneBackups(base);
  result.mirrored = mirrorDir ? mirrorBackup(file, mirrorDir) : null;
  return result;
}

// Opens a backup read-only and reports whether it is sound and what it holds.
function verifyBackup(file, { driver: given } = {}) {
  const Sqlite = given || loadDriver();
  if (!Sqlite) return { ok: false, error: 'driver' };
  let handle = null;
  try {
    handle = new Sqlite(file, { fileMustExist: true, readonly: true });
    const rows = (table) => handle.prepare(`SELECT COUNT(1) AS c FROM ${table}`).get().c;
    const verdict = handle.pragma('quick_check', { simple: true });
    return { ok: verdict === 'ok', version: userVersion(handle), memories: rows('memories'), turns: rows('turns') };
  } catch (err) {
    return { ok: false, error: (err && err.message) || String(err) };
  } finally {
    if (handle) shut(handle);
  }
}

// Moves a damaged file aside (it is never deleted) and puts the newest backup that passes
// verifyBackup in its place.
function recoverDamagedDb(base, { now = Date.now(), driver: given } = {}) {
  const file = dbPath(base);
  let aside = `${file}.damaged-${stamp(now)}`;
  if (fs.existsSync(aside)) aside += `-${process.pid}`;
  // The WAL and shared-memory files travel with it under the same suffix, and they go first: a
  // restored backup must never sit beside the old database's journal (SQLite would replay it into
  // the backup). If any of the three cannot be moved, what was moved is put back and nothing is restored.
  const tail = aside.slice(file.length);
  const moved = [];
  const putBack = () => { for (const [from, to] of moved.reverse()) { try { fs.renameSync(to, from); } catch { /* stays aside */ } } };
  for (const from of [`${file}-wal`, `${file}-shm`, file]) {
    if (!fs.existsSync(from)) continue;
    const to = from === file ? aside : from + tail;
    try {
      fs.renameSync(from, to);
      moved.push([from, to]);
    } catch (err) {
      putBack();
      return { ok: false, error: err.message };
    }
  }
  const outcome = { ok: true, movedTo: aside, restoredFrom: null, restoredAt: null };
  for (const b of listBackups(base)) {
    if (!verifyBackup(b.file, { driver: given }).ok) continue;
    try {
      fs.copyFileSync(b.file, file);
      return { ...outcome, restoredFrom: b.name, restoredAt: b.at };
    } catch { /* try an older one */ }
  }
  return outcome;
}

function backupDue(base, now = Date.now()) {
  const [latest] = listBackups(base);
  return latest ? now - latest.at >= BACKUP.minIntervalMs : true;
}

module.exports = {
  openMemoryDb, closeMemoryDb, quickCheck, loadDriver, getDriverError,
  dbPath, backupDir, memoryDir,
  listBackups, backupNow, backupDue, pruneBackups, mirrorBackup, verifyBackup, recoverDamagedDb,
};

'use strict';
// Written from docs/cleanroom/memory.md (clean-room, 24 Dec 2026).
//
// Idle-time housekeeping for memory.db ("sleep"). Pure rules, no model, nothing deleted:
// follow-ups past their date are closed, a guess that kept coming back across sessions is made
// a real memory, audit rows lose the words of memories the user erased for good, the file's
// health and the newest backup are checked, old finished jobs go, and the search indexes are
// compacted.

const db = require('./db');
const { DIGEST, DAY } = require('./config');

const BACKUP_VERIFY_EVERY = DAY * 30;
const FINISHED_JOBS_KEPT = DAY * 45;

// Every full-text index: turns and memories have three, episodes two (no trigram index).
const INDEXES = [];
for (const base of ['turns', 'memories', 'episodes']) {
  for (const kind of base === 'episodes' ? ['uni', 'skel'] : ['uni', 'tri', 'skel']) INDEXES.push(`${base}_${kind}`);
}

const quietly = (fn, fallback) => {
  try { return fn(); } catch { return fallback; }
};

// Guesses (candidates) that came up in enough separate sessions become active memories.
function promote(store, at) {
  const due = store.q("SELECT id FROM memories WHERE deleted = 0 AND status = 'candidate' AND session_count >= ?")
    .all(DIGEST.promoteAfterSessions);
  const lift = store.q("UPDATE memories SET updated_at = ?, status = 'active', confidence = MAX(0.9, confidence) WHERE id = ?");
  for (const { id } of due) {
    lift.run(at, id);
    const before = { status: 'candidate' };
    const after = { status: 'active' };
    store.audit('system', 'promote', 'memory', id, before, after, 'maintenance');
  }
  return due.length;
}

// Meta keys (stored in user files; names fixed).
const CHECKED_AT = 'last_backup_check_at';
const CHECKED_OK = 'last_backup_check_ok';
const MAINTAINED_AT = 'last_maintenance_at';

// Opens the newest backup read-only at most once a month and notes whether it was good.
function checkNewestBackup(store, baseDir, at) {
  if (!baseDir) return null;
  const previous = parseInt(store.getMeta(CHECKED_AT, '0'), 10);
  if (previous > 0 && at - previous < BACKUP_VERIFY_EVERY) return null;
  const [newest] = db.listBackups(baseDir);
  if (!newest) return null;
  const verdict = db.verifyBackup(newest.file);
  store.setMeta(CHECKED_OK, verdict.ok ? '1' : '0');
  store.setMeta(CHECKED_AT, at);
  return verdict;
}

function compactIndexes(store) {
  for (const name of INDEXES) quietly(() => store.db.exec(`INSERT INTO ${name}(${name}) VALUES('optimize')`));
  quietly(() => store.db.pragma('wal_checkpoint(PASSIVE)'));
}

function runMaintenance(store, jobs, baseDir, now = store.now()) {
  const report = {};
  report.expired = store.expireIntentions(now);
  report.promoted = promote(store, now);
  report.scrubbed = quietly(() => store.scrubForgottenAudit(), 0);
  report.healthy = db.quickCheck(store.db);
  // Only a healthy file is copied: a bad copy must never push the good old ones out of rotation.
  report.backupWanted = Boolean(report.healthy && baseDir && db.backupDue(baseDir, now));
  report.backupCheck = checkNewestBackup(store, baseDir, now);
  report.prunedJobs = jobs ? jobs.prune(now - FINISHED_JOBS_KEPT) : 0;
  compactIndexes(store);
  store.setMeta(MAINTAINED_AT, now);
  return report;
}

module.exports = { runMaintenance };

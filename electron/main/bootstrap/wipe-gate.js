'use strict';
/**
 * R1: who may run a pending "Delete all my data" (services/data-wipe.js).
 *
 * The request leaves a marker and the app starts again; the next start deletes the profile. That
 * start must be the only Jarvis running: a second start while the first is still closing (a
 * scheduled reminder task, start at sign-in, a double click) would delete against files the first
 * still holds open, leave some behind, and remove the marker, so the wipe would count as done.
 * So the wipe is decided after the single-instance lock: the holder runs it, anyone else leaves
 * the marker for the start that does hold the lock.
 */

/**
 * Chromium's own files for the single-instance lock, inside the profile folder (Windows: `lockfile`,
 * held open; Linux and macOS: the three Singleton links). The wipe now runs with the lock in hand,
 * so it leaves them: removing them would fail on Windows and drop the lock elsewhere. They hold no
 * user data and are made anew at every start.
 */
const LOCK_FILES = Object.freeze(['lockfile', 'SingletonLock', 'SingletonSocket', 'SingletonCookie']);

/**
 * @param {{ pending?: boolean, holdsLock?: boolean }} [state] pending: the marker is there; holdsLock: app.hasSingleInstanceLock()
 * @returns {'none' | 'run' | 'keep'} none: nothing was asked; run: wipe now; keep: not the lock holder, the marker stays
 */
function wipeDecision({ pending, holdsLock } = {}) {
  if (pending !== true) return 'none';
  return holdsLock === true ? 'run' : 'keep';
}

module.exports = { wipeDecision, LOCK_FILES };

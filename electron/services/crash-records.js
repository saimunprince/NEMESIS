'use strict';

/**
 * Crash records (plan R4). A short list of when something stopped without being asked to:
 *   app     the app itself did not close cleanly last time (found at the next start)
 *   window  the page process went away
 *   helper  another Electron child process went away
 *   engine  the voice engine's supervisor gave up
 * Only the time, the kind and a short fixed reason word are kept: never a message, path or text.
 *
 * `begin()` at start: if the "running" marker from last time is still there, the app did not
 * close cleanly, so that is recorded. `cleanExit()` on a normal quit removes the marker.
 * `loop()` tells whether the app is crashing again and again (default: 3 in 5 minutes).
 */

const fs = require('fs');
const path = require('path');

const KINDS = ['app', 'window', 'helper', 'engine'];
const KEEP = 20;
const REASON_RE = /^[a-z0-9_-]{1,40}$/;

function createCrashRecords({ dir, now = () => Date.now(), log = null }) {
  const file = path.join(dir, 'crashes.json');
  const marker = path.join(dir, 'running.marker');
  const resetFile = path.join(dir, 'crash-loop-reset');
  const say = (msg) => { try { log?.warn?.(`[Crash] ${msg}`); } catch { /* ignore */ } };

  function read() {
    try {
      const list = JSON.parse(fs.readFileSync(file, 'utf8'));
      return Array.isArray(list) ? list.filter((r) => r && Number.isFinite(r.at) && KINDS.includes(r.kind)) : [];
    } catch { return []; }
  }

  function write(list) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(list.slice(-KEEP)));
      fs.renameSync(`${file}.tmp`, file);
    } catch (err) { say(`could not save: ${err.message}`); }
  }

  function record(kind, reason = '') {
    const k = KINDS.includes(kind) ? kind : 'app';
    const r = REASON_RE.test(String(reason)) ? String(reason) : 'unknown';
    write([...read(), { at: now(), kind: k, reason: r }]);
  }

  /** Call once at start. Returns true when the last run did not close cleanly. */
  function begin() {
    let unclean = false;
    try { unclean = fs.existsSync(marker); } catch { /* ignore */ }
    if (unclean) record('app', 'unclean_exit');
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(marker, String(now())); } catch { /* ignore */ }
    return unclean;
  }

  function cleanExit() {
    try { fs.rmSync(marker, { force: true }); } catch { /* ignore */ }
  }

  function last() {
    const list = read();
    return list.length ? list[list.length - 1] : null;
  }

  function resetAt() {
    try { return Number(fs.readFileSync(resetFile, 'utf8')) || 0; } catch { return 0; }
  }

  /** How many crashes happened inside the last `windowMs` (and after the user last chose "start normally"). */
  function recent(windowMs = 5 * 60 * 1000) {
    const t = now();
    const from = Math.max(t - windowMs, resetAt());
    return read().filter((r) => r.at >= from).length;
  }

  /** True when `count` or more crashes happened inside the last `windowMs`. */
  function loop({ count = 3, windowMs = 5 * 60 * 1000 } = {}) {
    return recent(windowMs) >= count;
  }

  /** The user chose to start normally: crashes before now no longer count toward a loop (they stay listed). */
  function resetLoop() {
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(resetFile, String(now() + 1)); } catch (err) { say(`could not reset: ${err.message}`); }
  }

  return { begin, cleanExit, record, last, list: read, loop, recent, resetLoop };
}

/**
 * Read before the app is ready (no records object yet): did the last run end without a clean
 * quit, or are crashes piling up (2 or more in the last 10 minutes)? Never throws.
 */
function lastRunUnclean(dir, now = Date.now()) {
  try {
    if (fs.existsSync(path.join(dir, 'running.marker'))) return true;
    const list = JSON.parse(fs.readFileSync(path.join(dir, 'crashes.json'), 'utf8'));
    return Array.isArray(list) && list.filter((r) => r && Number.isFinite(r.at) && now - r.at < 10 * 60 * 1000).length >= 2;
  } catch { return false; }
}

/**
 * How many crashes this run had (records at or after `since`). The unclean end of the run before
 * is recorded at this run's start, so it is left out by its reason; a fault of this run's own main
 * process (also kind 'app') counts.
 */
function crashesThisRun(list, since) {
  if (!Array.isArray(list)) return 0;
  return list.filter((r) => r && Number(r.at) >= since && !(r.kind === 'app' && r.reason === 'unclean_exit')).length;
}

module.exports = { createCrashRecords, lastRunUnclean, crashesThisRun, KINDS };

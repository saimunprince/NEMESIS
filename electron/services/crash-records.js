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

  /** True when `count` or more crashes happened inside the last `windowMs`. */
  function loop({ count = 3, windowMs = 5 * 60 * 1000 } = {}) {
    const t = now();
    return read().filter((r) => t - r.at < windowMs).length >= count;
  }

  return { begin, cleanExit, record, last, list: read, loop };
}

module.exports = { createCrashRecords, KINDS };

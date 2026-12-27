'use strict';
/**
 * The app log's file writer: lines are queued and appended off the main thread, in order.
 *
 * Before, every console line was an appendFileSync plus a statSync on the main thread
 * (main.js setupFileLogging). Here a line only joins a queue; a short timer hands the queue to
 * fs.promises.appendFile as one write, and one write runs at a time, so the file keeps the order
 * the lines were written in.
 *
 * - Rotation is the same rule as before: when the file is larger than `maxBytes` it is renamed to
 *   `oldFile` before the next write. The size is read once at the start and counted from then on.
 * - `flush()` resolves when everything queued so far is in the file (a quit that still has time).
 * - `flushSync()` is for an uncaught error and the last moment of the process: what is queued is
 *   written at once with a blocking write. If a queued write is still running, the rest follows it
 *   the moment it ends, also blocking; with `{ final: true }` (the process is ending, nothing runs
 *   after this) it is written now, so no line is lost; only then can it land before that one write.
 * - A disk that does not take writes cannot grow the queue for ever: past `maxQueuedBytes` new
 *   lines are counted, not kept, and one line says how many were left out.
 * Never throws: logging must not break the app.
 */
const nodeFs = require('fs');

const FLUSH_MS = 100;
const MAX_QUEUED_BYTES = 8 * 1024 * 1024;

/**
 * @param {object} o
 * @param {string} o.file        the log file
 * @param {string} o.oldFile     where a full log is moved to
 * @param {number} o.maxBytes    rotate when the file is larger than this
 * @param {number} [o.flushMs]
 * @param {number} [o.maxQueuedBytes]
 * @param {typeof import('fs')} [o.fs]   stand-in (tests)
 */
function createLogWriter({ file, oldFile, maxBytes, flushMs = FLUSH_MS, maxQueuedBytes = MAX_QUEUED_BYTES, fs = nodeFs }) {
  let queue = [];
  let queuedBytes = 0;
  let dropped = 0;
  let timer = null;
  /** The running drain, or null. */
  let draining = null;
  /** A write is with the file system right now. */
  let inFlight = false;
  /** flushSync was asked for while a write was running: the rest is written blocking when it ends. */
  let syncNext = false;
  let size = 0;
  try { size = fs.statSync(file).size; } catch { size = 0; }

  function take() {
    if (dropped) {
      queue.push(`--- ${dropped} log lines were left out: the disk did not keep up ---\n`);
      dropped = 0;
    }
    const text = queue.join('');
    queue = [];
    queuedBytes = 0;
    return text;
  }

  function writeNow() {
    if (!queue.length && !dropped) return;
    const text = take();
    try {
      if (size > maxBytes) { fs.renameSync(file, oldFile); size = 0; }
    } catch { /* none yet */ }
    try { fs.appendFileSync(file, text); size += Buffer.byteLength(text); } catch { /* disk */ }
  }

  async function drain() {
    while (queue.length || dropped) {
      if (syncNext) { syncNext = false; writeNow(); break; }
      const text = take();
      inFlight = true;
      try {
        if (size > maxBytes) {
          try { await fs.promises.rename(file, oldFile); size = 0; } catch { /* none yet */ }
        }
        await fs.promises.appendFile(file, text);
        size += Buffer.byteLength(text);
      } catch { /* disk */ } finally { inFlight = false; }
    }
    syncNext = false;
    draining = null;
  }

  function start() {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!draining) draining = drain();
    return draining;
  }

  function write(line) {
    try {
      const text = String(line);
      if (queuedBytes > maxQueuedBytes) { dropped += 1; return; }
      queue.push(text);
      queuedBytes += text.length;
      if (!timer && !draining) {
        timer = setTimeout(() => { timer = null; start(); }, flushMs);
        if (typeof timer.unref === 'function') timer.unref();
      }
    } catch { /* never breaks the caller */ }
  }

  async function flush() {
    try {
      while (queue.length || dropped || draining) await start();
    } catch { /* disk */ }
  }

  function flushSync({ final = false } = {}) {
    try {
      if (timer) { clearTimeout(timer); timer = null; }
      if (inFlight && !final) { syncNext = true; return; }
      writeNow();
    } catch { /* disk */ }
  }

  return { write, flush, flushSync, queued: () => queue.length };
}

module.exports = { createLogWriter, FLUSH_MS, MAX_QUEUED_BYTES };

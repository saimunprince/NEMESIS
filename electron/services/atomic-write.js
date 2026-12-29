'use strict';
/**
 * The one whole-or-nothing file write of the main process (moved here from the notes store so the
 * small settings files can use it too): the bytes go to a scratch file beside the target, then
 * the scratch file is renamed over the target. A write that dies half way leaves the old file
 * whole; a reader never sees half a file. A rename that Windows refuses for a moment (an indexer
 * or a virus scanner holding the file) is tried again a few times.
 */
const nodeFs = require('fs');
const nodePath = require('path');
const { randomInt } = require('crypto');

const TEMP_TAG = '.tmp-';
const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES']);

function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * @param {string} file
 * @param {string | Buffer} data
 * @param {{ fs?: typeof import('fs'), mode?: number }} [o] `fs` for callers that take their file
 *   system as an argument; `mode` for files that hold a secret (0o600).
 */
function writeAtomic(file, data, { fs = nodeFs, mode } = {}) {
  const suffix = Date.now().toString(36) + randomInt(36 ** 4).toString(36).padStart(4, '0');
  const scratch = nodePath.join(nodePath.dirname(file), `.${nodePath.basename(file)}${TEMP_TAG}${process.pid}-${suffix}`);
  try {
    if (mode === undefined) fs.writeFileSync(scratch, data);
    else fs.writeFileSync(scratch, data, { mode });
  } catch (fault) {
    try { fs.unlinkSync(scratch); } catch { /* nothing to remove */ }
    throw fault;
  }
  let tries = 0;
  for (;;) {
    try {
      fs.renameSync(scratch, file);
      return;
    } catch (fault) {
      tries += 1;
      if (fault && RETRYABLE.has(fault.code) && tries <= 4) {
        pause(30 * tries); // an indexer or virus scanner may hold the file for a moment
        continue;
      }
      try { fs.unlinkSync(scratch); } catch { /* nothing to remove */ }
      throw fault;
    }
  }
}

module.exports = { writeAtomic, TEMP_TAG };

'use strict';
// Platform layer entry for ending a child process together with everything it started
// (Windows: taskkill /T; Linux and macOS: the process table, children first). The work is done by
// services/computer-runtime.js killProcessTree, which the engine already uses; callers outside the
// platform layer reach it here instead of choosing a kill per OS.

/** @param {number} pid  @param {{ sync?: boolean }} [opts]  @returns {boolean} the kill was sent */
function killProcessTree(pid, opts = {}) {
  return require('../services/computer-runtime').killProcessTree(pid, opts);
}

module.exports = { killProcessTree };

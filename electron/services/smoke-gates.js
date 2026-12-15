'use strict';
/**
 * Smoke runs of a development build (AXE_SMOKE=1, never in a packaged app) look at the app itself.
 * Some features would make real model calls in such a run, on the test profile's own key, so they
 * are held unless the run asks for them.
 *
 * Awareness: every thought goes to the user's AI brain (src/renderer/features/awareness/brain.ts),
 * and the thoughts are paced by the main process's tick, which only runs once Awareness is started.
 *   AXE_SMOKE_AWARENESS=1   Awareness starts as the saved setting says
 *   not set (or any other)  Awareness stays off for this run; the saved setting is not changed
 * Outside smoke runs nothing here holds anything.
 */
function smokeHoldsAwareness({ smoke, env = {} } = {}) {
  if (smoke !== true) return false;
  return env.AXE_SMOKE_AWARENESS !== '1';
}

module.exports = { smokeHoldsAwareness };

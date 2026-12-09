'use strict';
/**
 * The new interface opens only for a signed-in Jarvis account (src/renderer/features/signin).
 *
 * Smoke runs of a development build (AXE_SMOKE=1, never in a packaged app) look at the app itself,
 * so they skip that screen the same way they skip the first-run setup:
 *   AXE_SMOKE_SKIP_SIGNIN=1   skip it
 *   AXE_SMOKE_SKIP_SIGNIN=0   show it (to check the sign-in screen itself)
 *   not set                   follow AXE_SMOKE_SKIP_ONBOARDING=1, so existing smoke scripts reach home
 * Nothing here signs anybody in: the page is only told it may open without an account.
 */
function smokeSkipsSignIn({ smoke, env = {} } = {}) {
  if (smoke !== true) return false;
  if (env.AXE_SMOKE_SKIP_SIGNIN === '1') return true;
  if (env.AXE_SMOKE_SKIP_SIGNIN === '0') return false;
  return env.AXE_SMOKE_SKIP_ONBOARDING === '1';
}

/** `cloud-account:status` as the page gets it: the account's own state, plus `smoke: true` when a smoke run skips the screen. */
function statusForPage(status, opts) {
  if (!status || typeof status !== 'object') return status;
  return smokeSkipsSignIn(opts) ? { ...status, smoke: true } : status;
}

/**
 * Should the jobs Jarvis runs on its own wait? Yes while accounts exist in this build and nobody
 * is signed in (sign-in is required). A build without accounts never holds them.
 */
function heldWhileSignedOut(status) {
  return Boolean(status && status.configured && !status.signedIn);
}

module.exports = { smokeSkipsSignIn, statusForPage, heldWhileSignedOut };

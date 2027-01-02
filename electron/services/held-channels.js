'use strict';
/**
 * N8 (29 Dec 2026): what a page may ask while the app is held.
 *
 * "Held" is Face Lock closed, or accounts exist in this build and nobody is signed in (signin-gate.js).
 * Until then some handler files asked `isLocked` themselves and others did not: memory, People, picture
 * memory and file memory answered a page behind the lock screen. Now the question is asked once, in the
 * IPC sender gate (ipc-sender-gate.js, installed by main.js before any handler registers): while held,
 * only the channels below answer. Everything else is refused, whichever file registered it and whenever
 * it was added, so a new channel is closed until somebody puts it here on purpose.
 *
 * The list is what the lock screen and the sign-in screen themselves call (src/renderer/features/facelock,
 * features/signin), what every page of the app needs to load at all, the plumbing of the app's other
 * windows (so the floating orb never keeps swallowing clicks), every "stop", and one write that finishes
 * what was already running. Nothing here reads, exports, changes or deletes what the app keeps about
 * the person. tests/node/held-channels.test.js keeps it that way.
 */
const { named } = require('./assistant-name');

const WHILE_HELD = Object.freeze(new Set([
  // the lock screen (LockScreen.tsx, FaceUnlock.tsx, useFaceLock.ts)
  'facelock:status', 'facelock:verify-pin', 'facelock:verify-face', 'facelock:lock-now',
  // the sign-in screen (AccountGate.tsx, SignInScreen.tsx)
  'cloud-account:status', 'cloud-account:sign-in', 'cloud-account:sign-up', 'cloud-account:google', 'cloud-account:google-cancel',
  'auth-get-profile', 'language:get', 'language:set', 'legal:open',
  // what any page of the app needs before it can draw (preload.js, main.tsx)
  'app-config:sync', 'app-config:get', 'assistant-name:get', 'get-app-version', 'platform:capabilities',
  'safe-mode:status', 'safe-mode:leave',
  // the window's own buttons
  'close-window', 'minimize-window', 'close-info-panel',
  // the other windows' plumbing: each is answered to its own window only and carries no stored data
  'presence:overlay-ready', 'presence:wallpaper-ready', 'presence:host-ready', 'presence:hit', 'presence:open-main',
  'presence:snapshot', 'presence:frame', 'presence:command', 'presence:get-state',
  'gesture:hud-init', 'gesture:get-state', 'cards:get', 'cards:action', 'ask-overlay:page',
  // stopping is never held
  'voice-beta:hangup', 'voice-beta:turn-stop', 'voice-beta:work-stop', 'voice-beta:soul-stop', 'voice-beta:visual-stop', 'voice-beta:world-stop',
  'meeting:stop', 'teach:stop', 'gesture:stop', 'chrome:stop',
  // what was running when the lock closed is not lost: the turn being written (one chat, write only)
  // and a fault report (cut and redacted in services/problems.js)
  'chats:upsert', 'problems:add',
]));

/** Signing in is for the sign-in screen: behind the lock screen of an account that is signed in, nobody signs in as another. */
const SIGN_IN = Object.freeze(new Set(['cloud-account:sign-in', 'cloud-account:sign-up', 'cloud-account:google']));

const WORDS = Object.freeze({
  en: { locked: 'Jarvis is locked. Unlock it first.', signed_out: 'Sign in to Jarvis first.' },
  bn: { locked: 'Jarvis লক করা আছে। আগে আনলক করুন।', signed_out: 'আগে Jarvis-এ সাইন ইন করুন।' },
});

/** Both reply shapes the pages read: `{ ok: false, code, message }` and `{ success: false, error }`. */
function refusal(code, language = 'en') {
  const words = language === 'bn' ? WORDS.bn : WORDS.en;
  const message = named(words[code] || words.locked);
  return { ok: false, success: false, code, message, error: message };
}

/**
 * @param {object} o
 *   isLocked()     Face Lock is closed
 *   isSignedOut()  accounts exist and nobody is signed in (and no smoke run skips the screen)
 *   getLanguage()  'bn' for Bangla; anything else is English
 * A question that throws counts as held: when the lock cannot be asked, the answer is no.
 */
function createHeldGate({ isLocked = () => false, isSignedOut = () => false, getLanguage = () => 'en' } = {}) {
  const lockedNow = () => { try { return isLocked() === true; } catch { return true; } };
  const signedOutNow = () => { try { return isSignedOut() === true; } catch { return true; } };
  const state = () => (lockedNow() ? 'locked' : signedOutNow() ? 'signed_out' : '');
  return {
    state,
    /** null when the channel may answer now; else the refusal to answer with. */
    check(channel) {
      const listed = typeof channel === 'string' && WHILE_HELD.has(channel);
      if (listed && !(SIGN_IN.has(channel) && lockedNow() && !signedOutNow())) return null;
      const why = state();
      if (!why) return null;
      let language = 'en';
      try { language = getLanguage() === 'bn' ? 'bn' : 'en'; } catch { /* English */ }
      return refusal(why, language);
    },
  };
}

module.exports = { WHILE_HELD, SIGN_IN, WORDS, refusal, createHeldGate };

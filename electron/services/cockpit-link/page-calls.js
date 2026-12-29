'use strict';
/**
 * The few calls of the app's own page that the cockpit link may make too (services/cockpit-link).
 *
 * The windows of the link read through the very handlers the page uses, so argument checks, Face Lock,
 * sign-in and People's rules are the same ones and cannot drift apart. main.js offers every handler here
 * as it registers (in the IPC sender gate); only the names below are kept, everything else is dropped.
 * Nothing that sends, deletes, reads a key or answers an approval belongs in this list. Three of them act: a routine is run
 * now, a promise is marked done, and the wake word is switched (that one from the app's own cockpit window only).
 * Each stays behind mayAct and People's rules, as on the page.
 */
const ALLOWED = Object.freeze(new Set([
  'voice-beta:tasks', 'voice-beta:status', 'voice-beta:reminders',
  'commitments:list', 'commitments:done',
  'routines:list', 'routines:run-now',
  'mail-calendar:status', 'mail-calendar:calendar', 'mail-calendar:search',
  'world-feed:get', 'home:state',
  'get-wake-word-enabled', 'set-wake-word-enabled',
  'load-chats',
  'skills-get-all', 'connectors:list', 'home:status', 'boards:status', 'phone:devices',
]));
/** Of voice-beta:tasks only these: nothing here starts a task or gives one new words. */
const TASK_ACTIONS = new Set(['list', 'pause', 'resume', 'stop']);

function createPageCalls() {
  const kept = new Map();
  return {
    /** `run(event, ...args)`: the handler with People's rules already in front of it. */
    offer(channel, run) { if (ALLOWED.has(channel)) kept.set(channel, run); },
    async call(channel, args) {
      const run = ALLOWED.has(channel) ? kept.get(channel) : null;
      if (!run) return { ok: false, code: 'not_ready' };
      if (channel === 'voice-beta:tasks' && !TASK_ACTIONS.has(args?.action)) return { ok: false, code: 'bad_request' };
      // No sender: a handler that wants a window's own page (a dialog, a gesture) refuses.
      try { return (await run({ sender: null, senderFrame: null }, args)) ?? { ok: false, code: 'empty' }; } catch (err) { return { ok: false, code: 'failed', message: String(err?.message || err).slice(0, 200) }; }
    },
  };
}

module.exports = { createPageCalls, ALLOWED, TASK_ACTIONS };

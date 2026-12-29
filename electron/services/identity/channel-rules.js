'use strict';
/**
 * QA-SEC-06 (23 Dec 2026): People rules for the screens a person at the keyboard can open by hand.
 *
 * With People on and its rules enforced, mail (and its calendar), connectors, the chat list and the
 * settings that change how the assistant acts are the account owner's: they ask People's rules for
 * `personal_accounts` (roles.js: Owner and Admin allow; Trusted, Family and a Custom role without the
 * person's own permission deny; a guest is denied, with "prove who you are first" when a proof could
 * open it). The same rule style as keys (credentials), payments, the phone link and Self
 * (identity/ipc-gate.js). People off (the default) or in its "log" stage: nothing is blocked.
 *
 * main.js asks `actionFor(channel)` for every IPC request, in the IPC sender gate, so a channel added
 * later under one of the prefixes below is covered too. Reads the app needs to run (voice-beta:get-config,
 * local-only:get, web-safety:get, the language) are not in the list: a guest may still talk.
 */

const PERSONAL = 'personal_accounts';

/** Whole families of channels: every request under these prefixes. */
const PREFIXES = Object.freeze([
  'mail-calendar:', // reading, searching, drafting and sending mail; calendars and their files; the mail watch
  'connectors:',    // the user's own connectors (programs on this PC with the user's accounts)
]);

/** Single channels: the chat list and the settings that change how the assistant acts. */
const CHANNELS = Object.freeze(new Set([
  // the chat list (one per account; read, written whole or one chat at a time; one chat deleted or renamed)
  'load-chats', 'save-chats', 'chats:upsert', 'chats:delete', 'chats:rename',
  // Settings: voice and brain, approvals, Local-only, web safety, the never list, the name
  'voice-beta:save-config', 'local-only:set', 'web-safety:set', 'user-blocked:set', 'assistant-name:set',
  // Settings: start with the PC, the wake word, push-to-talk, the floating presence, gestures, sounds of notices
  'startup:set-enabled', 'set-wake-word-enabled', 'set-wake-word-name', 'ptt:set-prefs', 'presence:set-prefs',
  'gesture:set-prefs', 'notify:set-settings', 'cards:set-settings', 'ask-cursor:set', 'ask-area:set',
  // Settings: memory, lessons, routines, meetings, teach, boards, skills, the browser, Chrome, the map
  'memory:set-option', 'memory:set-paused', 'memory:set-review', 'memory:set-digest-cap',
  'lessons:set', 'lessons:clear', 'routines:set-settings', 'meeting:settings-set', 'teach:set-enabled',
  'boards:set-enabled', 'skills-toggle', 'skills-install-enable', 'skills-delete', 'skills-save',
  'browser:settings-set', 'browser:clear-data', 'browser:history-clear', 'chrome:set', 'chrome:remove-site',
  'chrome:add-site', 'chrome:pair', 'chrome:unpair',
  'geo:set-provider', 'geo:set-routing',
  // Settings: what the assistant may read or do on this PC
  'clipboard-actions:set', 'cli-commands:set-enabled', 'notif-reader:set', 'docindex:set', 'devices:set-permissions',
  'home:set-allow', 'home:set-connection', 'awareness:configure',
  'cockpit-link:set', 'cockpit-link:copy', 'cockpit-link:renew', 'cockpit-ui:set', 'cockpit-ui:restart',
]));

/** The People kind a channel asks for, or '' when it asks none here. */
function actionFor(channel) {
  const name = typeof channel === 'string' ? channel : '';
  if (!name) return '';
  if (CHANNELS.has(name) || PREFIXES.some((prefix) => name.startsWith(prefix))) return PERSONAL;
  return '';
}

/**
 * A refusal both reply shapes understand: `{ ok: false, code, message }` and `{ success: false, error }`.
 * The page's chat code treats anything that is not a list as "could not read", so nothing is written over.
 */
function refusal(reason) {
  const base = require('./ipc-gate').refusal(reason);
  return { ok: false, success: false, code: base.code, message: base.message, error: base.message };
}

/** null when the request may go on; else the refusal to answer with. */
function check(channel, getService, log = console) {
  const action = actionFor(channel);
  if (!action) return null;
  const may = require('./ipc-gate').mayRun({ getService, action, name: channel, log });
  return may.ok ? null : refusal(may.reason);
}

module.exports = { PERSONAL, PREFIXES, CHANNELS, actionFor, refusal, check };

'use strict';
// Meeting notes, "the others" (EL-07, UI-08): how this system lets the app record the computer's own
// sound. meeting-notes.js asks systemSoundRoute() instead of which OS this is.
//
//   'loopback'        Windows: getDisplayMedia with Electron's loopback audio.
//   'monitor-source'  Linux: linux-system-sound.js publishes the output as a named input
//                     (pw-loopback); the page opens it like a microphone. No screen request.
//   'none'            any other system: the meeting is recorded from the microphone only and the
//                     page says why.

const { current } = require('./index');

/** @param {{ os: string }} [desc] @returns {{ route: 'loopback'|'monitor-source'|'none', reason: string }} */
function systemSoundRoute(desc = current()) {
  if (desc.os === 'windows') return { route: 'loopback', reason: '' };
  if (desc.os === 'linux') return { route: 'monitor-source', reason: '' };
  return { route: 'none', reason: 'No way to record the computer\'s sound on this system; meeting notes record the microphone only.' };
}

module.exports = { systemSoundRoute };

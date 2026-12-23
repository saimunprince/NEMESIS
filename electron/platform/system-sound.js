'use strict';
// Meeting notes, "the others" (EL-07, UI-08): how this system lets the app record the computer's own
// sound. meeting-notes.js asks systemSoundRoute() instead of which OS this is.
//
//   'loopback'        Windows: getDisplayMedia with Electron's loopback audio.
//   'monitor-source'  Linux: linux-system-sound.js publishes the output as a named input
//                     (pw-loopback); the page opens it like a microphone. No screen request.
//   'none'            macOS: Electron 45 documents loopback audio as "currently only supported on
//                     Windows" (electron.d.ts, Streams.audio). The other routes need code Jarvis
//                     does not have: a ScreenCaptureKit helper (macOS 13+) or a virtual audio
//                     device the user installs (BlackHole). So the meeting is recorded from the
//                     microphone only and the page says why. Asking desktopCapturer for sources would
//                     also raise the Screen Recording prompt for a capture that brings no sound, so
//                     nothing is asked.

const { current } = require('./index');

const MAC_REASON = 'Electron records the computer\'s sound on Windows only; on macOS that needs a ScreenCaptureKit helper or a virtual audio device, which Jarvis does not have yet. Meeting notes record your microphone only.';

/** @param {{ os: string }} [desc] @returns {{ route: 'loopback'|'monitor-source'|'none', reason: string }} */
function systemSoundRoute(desc = current()) {
  if (desc.os === 'windows') return { route: 'loopback', reason: '' };
  if (desc.os === 'linux') return { route: 'monitor-source', reason: '' };
  if (desc.os === 'macos') return { route: 'none', reason: MAC_REASON };
  return { route: 'none', reason: 'No way to record the computer\'s sound on this system; meeting notes record the microphone only.' };
}

module.exports = { systemSoundRoute };

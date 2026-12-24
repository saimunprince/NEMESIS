'use strict';
// Written from docs/cleanroom/services-a.md (clean-room, 24 Dec 2026).
//
// The Visual Hub renders model-written HTML in a sandboxed srcdoc iframe. Sandbox and CSP stop
// everything but one move: the page pointing its own frame at another address. This answers
// Electron's will-frame-navigate with "block" or "let it go".
//
// Electron reports an empty URL for srcdoc frames, so a hub frame is known by its opaque origin
// (the string 'null'). The app's own embeds (the player's YouTube frame) also look opaque until
// their first load, but that load is started by the app's top window, which the sandboxed page
// cannot reach; so anything the top window starts is the app's own doing.

const OPAQUE_ORIGIN = 'null';

// Read origin and parent of a WebFrameMain-like object; a destroyed frame throws, which means "no".
function peek(frame) {
  return { origin: frame.origin, up: frame.parent };
}

function isHubPageFrame(frame) {
  if (!frame) return false;
  try {
    let here = peek(frame);
    if (here.origin !== OPAQUE_ORIGIN || !here.up) return false;
    // Climb: every frame between this one and the top window must be opaque as well.
    for (let above = peek(here.up); above.up; above = peek(above.up)) {
      if (above.origin !== OPAQUE_ORIGIN) return false;
      here = above;
    }
    return true;
  } catch {
    return false;
  }
}

function isAppTopFrame(frame) {
  if (!frame) return false;
  try {
    const seen = peek(frame);
    return !seen.up && seen.origin !== OPAQUE_ORIGIN;
  } catch {
    return false;
  }
}

function shouldBlockFrameNavigation(event) {
  if (!event) return false;
  const { isMainFrame, url, frame, initiator } = event;
  if (isMainFrame) return false;
  if (String(url || '').startsWith('about:')) return false; // about:srcdoc, about:blank
  if (isAppTopFrame(initiator)) return false;
  return [frame, initiator].some(isHubPageFrame);
}

module.exports = { shouldBlockFrameNavigation, isAppTopFrame, isHubPageFrame };

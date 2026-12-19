'use strict';
// Jarvis's own floating windows and the operating system (Roamies idea R1, R7;
// docs/ROAMIES_IDEAS_PLAN.md). Two questions that used to need the OS name:
//
//   setCaptureExclusion(win, on)  keep a window out of screen pictures (capability capture.exclude)
//   canFollowPointer()            may a floating window follow the mouse (the "beside the mouse" place)
//
// What Electron 45.6.0 does, from its own API notes (node_modules/electron/electron.d.ts,
// BrowserWindow.setContentProtection), not from a test on this PC:
//   Windows  SetWindowDisplayAffinity with WDA_EXCLUDEFROMCAPTURE. Windows 10 version 2004 (build
//            19041) and later leave the window out of the picture; older Windows behave as with
//            WDA_MONITOR and draw it black. The change takes effect with the next desktop
//            composition, so a picture taken right after the call can still hold the window. It
//            also applies in a remote session (remote-access tools that capture the desktop do not
//            see the window; a Remote Desktop client still does).
//   macOS    NSWindowSharingNone. The notes say nothing more; whether every macOS capture route
//            honours it is not known here (never run on a Mac).
//   Linux    no such call: nothing changes.
// A black box in a picture is worse than the window itself, so before build 19041 nothing is done.
//
// A warning from Jarvis's own past: computer-overlay.js and jarvis-computer/overlay_hud.py record a
// test, with an earlier Electron version, where a protected TRANSPARENT Electron window came out
// black in the agent's pictures (that is why the computer-use overlay is drawn by Python as a
// layered window). The floating window is a transparent Electron window. Whether Electron 45 leaves
// it out or draws it black on Windows 11 was not checked again: that is the first hand test of R1,
// and the reason the choice is off by default. The look sign (look-sign.js), a FULL-SCREEN
// transparent window, is deliberately not protected: its order rule already keeps it out of
// Jarvis's own pictures, and a black screen in the user's share would be far worse.
//
// Every call answers with the platform contract's result and never throws. A success is never
// "verified": isContentProtected() reading back true says the flag is set, not that a picture
// leaves the window out. Only a manual check can say that.

const os = require('os');
const { ok, fail } = require('./contract');
const { current } = require('./index');
const { RULES } = require('./capabilities');

const CAPABILITY = 'capture.exclude';
/** Windows 10 version 2004: the first build where WDA_EXCLUDEFROMCAPTURE leaves the window out. */
const FIRST_EXCLUDING_BUILD = 19041;
const OFFERED = new Set(['Implemented but not manually verified', 'Partially supported']);

/** The build number of a Windows release string ('10.0.26300' -> 26300); 0 when it cannot be read. */
function windowsBuild(release) {
  const m = /^\d+\.\d+\.(\d+)/.exec(String(release || ''));
  return m ? Number(m[1]) : 0;
}

/**
 * What a protected window looks like in a picture on this machine:
 *   'left-out'      Windows 10 2004 and later: not in the picture at all
 *   'black'         older Windows: a black box (Jarvis does not protect there)
 *   'sharing-none'  macOS: left out of the older capture routes only
 *   'none'          no such switch (Linux and the rest)
 */
function captureExclusionMode({ desc = current(), release = os.release() } = {}) {
  const rule = RULES[CAPABILITY]({ desc });
  if (!OFFERED.has(rule.status)) return 'none';
  if (desc.os === 'windows') return windowsBuild(release) >= FIRST_EXCLUDING_BUILD ? 'left-out' : 'black';
  if (desc.os === 'macos') return 'sharing-none';
  return 'none';
}

/**
 * Turn the exclusion on or off for one window. `on` is taken only as a real boolean.
 * @returns the contract result; `result` is { mode, protected } on success.
 */
function setCaptureExclusion(win, on, { desc = current(), release = os.release() } = {}) {
  const who = { capability: CAPABILITY, platform: desc.environment, executionMethod: 'BrowserWindow.setContentProtection' };
  const want = on === true;
  const mode = captureExclusionMode({ desc, release });
  if (mode === 'none') {
    return fail({ ...who, executionMethod: 'none', errorCode: 'UNSUPPORTED_CAPABILITY', errorMessage: RULES[CAPABILITY]({ desc }).reason });
  }
  if (mode === 'black' && want) {
    return fail({ ...who, executionMethod: 'none', errorCode: 'PLATFORM_RESTRICTION', errorMessage: 'This Windows is older than Windows 10 version 2004: a protected window would show as a black box in pictures, so it is left as it is.' });
  }
  if (!win || typeof win.setContentProtection !== 'function' || (typeof win.isDestroyed === 'function' && win.isDestroyed())) {
    return fail({ ...who, errorCode: 'APPLICATION_NOT_FOUND', errorMessage: 'The window is gone.' });
  }
  try {
    win.setContentProtection(want);
  } catch (err) {
    return fail({ ...who, errorCode: 'DEPENDENCY_MISSING', errorMessage: `The window did not take the change (${err?.message || err}). Close Jarvis, start it again and retry.` });
  }
  let back;
  try { back = typeof win.isContentProtected === 'function' ? win.isContentProtected() : undefined; } catch { back = undefined; }
  if (typeof back === 'boolean' && back !== want) {
    return fail({ ...who, errorCode: 'VERIFICATION_FAILED', errorMessage: `${CAPABILITY}: the window reports protection ${back ? 'on' : 'off'} after it was set ${want ? 'on' : 'off'}.` });
  }
  return ok({ ...who, result: { mode, protected: want }, verificationStatus: 'unverified' });
}

/**
 * The "beside the mouse" place needs a window that lets clicks through and still hears the
 * pointer move over it (Electron's setIgnoreMouseEvents `forward`, Windows and macOS only). On
 * Linux the floating window takes every click in its box, so a box that follows the pointer would
 * swallow the clicks meant for the app under it.
 */
function canFollowPointer({ desc = current() } = {}) {
  return desc.os === 'windows' || desc.os === 'macos';
}

module.exports = { CAPABILITY, FIRST_EXCLUDING_BUILD, windowsBuild, captureExclusionMode, setCaptureExclusion, canFollowPointer };

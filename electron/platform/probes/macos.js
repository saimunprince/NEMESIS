'use strict';
// macOS privacy permissions (TCC): what Jarvis needs, how to check each one without opening a
// prompt, and the words that tell the user where to allow it (docs/MACOS_SUPPORT.md section 4).
// Pure over an injected Electron `systemPreferences`, so it is tested on any OS with a fake.
// Never run on a Mac: every answer here is "Implemented, not verified".
//
// The check never asks: isTrustedAccessibilityClient(false) and getMediaAccessStatus() only read.
// Asking (askForMediaAccess, isTrustedAccessibilityClient(true)) is left to the feature that needs
// the permission, at the moment the user starts it.

const { ok, fail } = require('../contract');

const SETTINGS = 'System Settings > Privacy & Security';

/**
 * The onboarding text. `check` is how the state is read ('media:<type>', 'accessibility', or ''
 * when macOS gives apps no way to read it). `ask` is how the permissions adapter
 * (adapters/macos/permissions.js) asks for it when the user presses Ask: 'media' (askForMediaAccess),
 * 'accessibility' (isTrustedAccessibilityClient(true)), 'screen' (one screen listing through
 * desktopCapturer, which is when macOS shows its prompt), or '' (macOS gives apps no way to ask).
 * `pane` is the anchor of the System Settings page (x-apple.systempreferences URL).
 */
const PERMISSION_GUIDE = Object.freeze([
  { id: 'microphone', check: 'media:microphone', ask: 'media', pane: 'Privacy_Microphone', neededFor: 'talking to Jarvis, the wake word and meeting notes', fix: `Allow Jarvis in ${SETTINGS} > Microphone, then restart Jarvis.` },
  { id: 'screen', check: 'media:screen', ask: 'screen', pane: 'Privacy_ScreenCapture', neededFor: '"look at my screen", Awareness pictures and screen control', fix: `Allow Jarvis in ${SETTINGS} > Screen & System Audio Recording, then restart Jarvis.` },
  { id: 'accessibility', check: 'accessibility', ask: 'accessibility', pane: 'Privacy_Accessibility', neededFor: 'mouse and keyboard control and reading which window is in front', fix: `Allow Jarvis in ${SETTINGS} > Accessibility, then restart Jarvis.` },
  { id: 'camera', check: 'media:camera', ask: 'media', pane: 'Privacy_Camera', neededFor: 'camera tools, gesture control and Face Lock', fix: `Allow Jarvis in ${SETTINGS} > Camera, then restart Jarvis.` },
  { id: 'automation', check: '', ask: '', pane: 'Privacy_Automation', neededFor: 'asking System Events for the window list (osascript)', fix: `Allow Jarvis to control System Events in ${SETTINGS} > Automation when macOS asks.` },
  { id: 'inputMonitoring', check: '', ask: '', pane: 'Privacy_ListenEvent', neededFor: 'a stop key that listens to the keyboard (planned, not built)', fix: `If macOS asks, allow Jarvis in ${SETTINGS} > Input Monitoring.` },
]);

const MEDIA_STATES = new Set(['not-determined', 'granted', 'denied', 'restricted', 'unknown']);

function readState(check, systemPreferences) {
  try {
    if (check === 'accessibility') {
      const trusted = systemPreferences.isTrustedAccessibilityClient(false);
      return trusted === true ? 'granted' : trusted === false ? 'not-granted' : 'unknown';
    }
    if (check.startsWith('media:')) {
      const s = systemPreferences.getMediaAccessStatus(check.slice(6));
      return MEDIA_STATES.has(s) ? s : 'unknown';
    }
  } catch { return 'unknown'; }
  return 'cannot-check';
}

/**
 * { permissions: { id: { state, neededFor, fix } }, missing: [ids not granted] } as a contract result.
 * `missing` holds only permissions that can be read and are not granted.
 */
function probeMacPermissions({ desc, systemPreferences }) {
  const base = { capability: 'probe.macPermissions', platform: desc.environment, executionMethod: 'systemPreferences (read only)' };
  if (desc.os !== 'macos') return fail({ ...base, executionMethod: 'none', errorCode: 'UNSUPPORTED_CAPABILITY', errorMessage: 'macOS privacy permissions exist only on macOS.' });
  if (!systemPreferences || typeof systemPreferences.getMediaAccessStatus !== 'function') {
    return fail({ ...base, errorCode: 'DEPENDENCY_MISSING', errorMessage: 'Electron systemPreferences is not available here. Run the check inside the Jarvis app.' });
  }
  const permissions = {};
  const missing = [];
  for (const p of PERMISSION_GUIDE) {
    const state = p.check ? readState(p.check, systemPreferences) : 'cannot-check';
    permissions[p.id] = { state, neededFor: p.neededFor, fix: p.fix };
    if (state !== 'granted' && state !== 'cannot-check' && state !== 'unknown') missing.push(p.id);
  }
  return ok({ ...base, result: { permissions, missing }, verificationStatus: 'not-applicable' });
}

/** Plain-text onboarding lines for the diagnostics report and the CLI. */
function permissionOnboardingText(result) {
  const lines = ['macOS asks for each permission once, for Jarvis itself. What each one is for:'];
  for (const p of PERMISSION_GUIDE) {
    const state = result?.permissions?.[p.id]?.state;
    lines.push(`- ${p.id}${state ? ` (${state})` : ''}: ${p.neededFor}. ${p.fix}`);
  }
  return lines;
}

module.exports = { PERMISSION_GUIDE, probeMacPermissions, permissionOnboardingText, readState };

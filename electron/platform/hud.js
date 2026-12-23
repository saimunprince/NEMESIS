'use strict';
// The computer-control HUD's launch, one adapter per environment (docs/PLATFORM_ARCHITECTURE.md
// section 3). computer-overlay.js asks this module which HUD process to start and never reads the OS:
//
//   windows-layered  jarvis-computer/overlay_hud.py on the computer runtime: a Win32 layered window,
//                    left out of screen pictures, with the keyboard hook for Esc (esc_guard.py)
//   linux-tk         jarvis-computer/linux_hud.py on the system Python with Tk: small always-on-top
//                    windows over X11 (on Wayland through XWayland), Esc read with `xinput` on X11 only
//   macos-tk         jarvis-computer/mac_hud.py on the computer runtime (uv's CPython carries Tk): the
//                    same Tk windows made a Mac accessory, left out of screen pictures where macOS honours
//                    NSWindowSharingNone; Esc through a listen-only Quartz event tap, which needs the
//                    Input Monitoring permission (the helper reads it and says so in its ready line)
//
// All three speak the same line protocol. The answer rests on what is really there (an X display to draw
// on, the system Python, the script), not on the name of the desktop. Tk itself is checked by the
// helper when it starts: without it the helper says {"event":"unavailable","reason":...} and the app
// runs without a HUD, as it did before. Pure over injected facts, so every environment is testable.

const fs = require('fs');
const path = require('path');
const { current } = require('./index');

const SYSTEM_PYTHON = '/usr/bin/python3';
const REPO_ROOT = path.join(__dirname, '..', '..');

/** jarvis-computer/<name>: inside the packaged resources, else in the repository. */
function scriptPath(name, { resourcesPath = process.resourcesPath, exists = fs.existsSync } = {}) {
  const list = [resourcesPath ? path.join(resourcesPath, 'jarvis-computer', name) : null, path.join(REPO_ROOT, 'jarvis-computer', name)];
  return list.find((p) => p && exists(p)) || null;
}

/**
 * Which HUD process this machine can run.
 * { ok: true, kind: 'windows-layered', engineRuntime: true }      the caller starts overlay_hud.py on the computer runtime
 * { ok: true, kind: 'linux-tk', command, args, script, escWatch }  started as given (no shell)
 * { ok: true, kind: 'macos-tk', engineRuntime: true, script, escWatch: 'permission' }
 *                                                                  the caller starts `script` on the computer runtime
 * { ok: false, reason: 'unavailable: ...' }                         no HUD; the task runs without one
 */
function hudRoute({ desc = current(), env = process.env, exists = fs.existsSync, resourcesPath = process.resourcesPath } = {}) {
  if (desc.os === 'windows') return { ok: true, kind: 'windows-layered', engineRuntime: true };
  if (desc.os === 'linux') {
    if (!env.DISPLAY) {
      return { ok: false, reason: desc.sessionType === 'wayland'
        ? 'unavailable: this Wayland session has no XWayland display for the HUD window'
        : 'unavailable: no X display for the HUD window' };
    }
    if (!exists(SYSTEM_PYTHON)) return { ok: false, reason: `unavailable: the HUD runs on the system Python at ${SYSTEM_PYTHON}, which is missing (install python3 and python3-tk)` };
    const script = scriptPath('linux_hud.py', { resourcesPath, exists });
    if (!script) return { ok: false, reason: 'unavailable: jarvis-computer/linux_hud.py was not found' };
    // Esc is read from the X server's raw key events (linux_hud.py EscWatch): an X11 session only.
    return { ok: true, kind: 'linux-tk', command: SYSTEM_PYTHON, args: ['-I', script], script, escWatch: desc.sessionType === 'x11' };
  }
  if (desc.os === 'macos') {
    const script = scriptPath('mac_hud.py', { resourcesPath, exists });
    if (!script) return { ok: false, reason: 'unavailable: jarvis-computer/mac_hud.py was not found' };
    // Esc depends on the Input Monitoring permission, which only the helper can read (CGPreflightListenEventAccess).
    return { ok: true, kind: 'macos-tk', engineRuntime: true, script, escWatch: 'permission' };
  }
  return { ok: false, reason: 'unavailable: the on-screen HUD has no code for this system' };
}

module.exports = { hudRoute, scriptPath, SYSTEM_PYTHON };

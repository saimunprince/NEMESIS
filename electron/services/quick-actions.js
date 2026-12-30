'use strict';
/**
 * Quick actions: the few everyday commands that need no AI at all.
 *
 * "Volume up", "mute", "next song", "open YouTube", "open Notepad" are done here directly, in a
 * fraction of a second, the same way every time, and without a model call (plan S1 / D13: users
 * ask for "more features but less LLM"). The interface decides that a line is such a command
 * (src/renderer/services/quickCommands.ts) and asks for it through `quick:run`.
 *
 * Only a fixed list is understood here. Nothing typed by the user reaches a command line: an app
 * or a site is picked from the lists below by its id, never built from words. Anything not on the
 * lists goes to Jarvis as usual.
 */
const { execFile } = require('child_process');

/** Media and volume keys (the key names of the keyboard helper, see wayland-robot.js). */
const KEYS = Object.freeze({
  volume_up: 'audio_vol_up',
  volume_down: 'audio_vol_down',
  mute: 'audio_mute',
  play_pause: 'audio_play',
  next: 'audio_next',
  previous: 'audio_prev',
});
/** How many key presses "a little" and "a lot" are (each press is about 2% on Windows). */
const STEPS = Object.freeze({ one: 2, few: 5, lot: 10 });

/** Sites, by id: always these https addresses, nothing else. */
const SITES = Object.freeze({
  youtube: 'https://www.youtube.com/',
  google: 'https://www.google.com/',
  gmail: 'https://mail.google.com/',
  facebook: 'https://www.facebook.com/',
  whatsapp: 'https://web.whatsapp.com/',
  maps: 'https://www.google.com/maps',
  github: 'https://github.com/',
  chatgpt: 'https://chatgpt.com/',
  wikipedia: 'https://www.wikipedia.org/',
  netflix: 'https://www.netflix.com/',
  linkedin: 'https://www.linkedin.com/',
  x: 'https://x.com/',
  instagram: 'https://www.instagram.com/',
});

/**
 * Apps, by id, per OS: the program and its fixed arguments. `uri` opens through the system's own
 * handler (settings pages). Apps that are not standard parts of the OS are left out: they may not
 * be installed, and Jarvis can find them itself.
 */
const APPS = Object.freeze({
  windows: {
    notepad: { file: 'notepad.exe' },
    calculator: { file: 'calc.exe' },
    files: { file: 'explorer.exe' },
    paint: { file: 'mspaint.exe' },
    task_manager: { file: 'taskmgr.exe' },
    settings: { uri: 'ms-settings:' },
    terminal: { file: 'wt.exe', fallback: { file: 'cmd.exe', args: ['/c', 'start', 'cmd.exe'] } },
  },
  linux: {
    files: { file: 'xdg-open', args: ['.'] },
    calculator: { file: 'gnome-calculator' },
    settings: { file: 'gnome-control-center' },
    terminal: { file: 'x-terminal-emulator' },
    notepad: { file: 'gnome-text-editor' },
  },
  macos: {
    files: { file: 'open', args: ['-a', 'Finder'] },
    calculator: { file: 'open', args: ['-a', 'Calculator'] },
    notepad: { file: 'open', args: ['-a', 'TextEdit'] },
    settings: { file: 'open', args: ['-a', 'System Settings'] },
    terminal: { file: 'open', args: ['-a', 'Terminal'] },
  },
});

/**
 * Linux: the desktop's own app for each id, found by these fixed names in the installed apps
 * (electron/platform/apps.js findApp, the one app catalog: "text editor" is COSMIC Text Editor on COSMIC, Text Editor on GNOME, Kate's
 * kind on KDE). The GNOME programs in APPS.linux are the fallback when no app of that kind is found.
 */
const LINUX_LOOKUP = Object.freeze({
  notepad: 'text editor',
  calculator: 'calculator',
  files: 'file manager',
  settings: 'settings',
  terminal: 'terminal',
  task_manager: 'task manager',
  paint: 'paint',
});
/**
 * Locking the PC's screen ("lock the screen", "screen lock koro"), per OS: a fixed program with
 * fixed arguments. Linux asks logind for the session's lock (GNOME, KDE and most desktops listen
 * to it), else the freedesktop screensaver helper. macOS is not on the list yet: its ways need
 * Accessibility rights or depend on a password setting, and no Mac has checked one.
 * The helper exiting cleanly is the system accepting the request; whether the screen is locked is
 * not seen here, so the reply says "Locking the screen" (asked), not "locked".
 */
const LOCK = Object.freeze({
  windows: { file: 'rundll32.exe', args: ['user32.dll,LockWorkStation'] },
  linux: { file: 'loginctl', args: ['lock-session'], fallback: { file: 'xdg-screensaver', args: ['lock'] } },
});
/** How long the lock helper may take before it counts as failed. First value, not measured. */
const LOCK_WAIT_MS = 5000;
const ACTIONS = new Set(['key', 'open_site', 'open_app', 'lock']);

/**
 * @param {{ os: () => string, loadRobot?: () => any, openExternal: (url: string) => Promise<void>,
 *           run?: typeof execFile, isLocked?: () => boolean,
 *           findApp?: (name: string) => ({ name: string, argv: string[] } | null),
 *           permissionGate?: (id: string, what?: string) => (null | { errorMessage: string }) }} deps
 * `permissionGate` is electron/platform/permissions.js permissionGate: on macOS a key press without
 * the Accessibility permission does nothing, so it is refused with the reason instead (EL-06).
 */
function createQuickActions({ os, loadRobot, openExternal, run = execFile, isLocked = () => false, findApp = null, permissionGate = () => null }) {
  let robot = null;
  const keyboard = () => {
    if (!robot) robot = loadRobot();
    return robot;
  };

  const start = (entry) => new Promise((resolve) => {
    if (entry.uri) {
      openExternal(entry.uri).then(() => resolve(true), () => resolve(false));
      return;
    }
    try {
      const child = run(entry.file, entry.args || [], { windowsHide: false, detached: true, stdio: 'ignore' }, () => undefined);
      child.on('error', () => (entry.fallback ? start(entry.fallback).then(resolve) : resolve(false)));
      child.on('spawn', () => { try { child.unref(); } catch { /* */ } resolve(true); });
    } catch {
      if (entry.fallback) start(entry.fallback).then(resolve); else resolve(false);
    }
  });

  /** A short helper program run to its end: true only when it exits cleanly (its own receipt); else its fallback. */
  const finish = (entry) => new Promise((resolve) => {
    const next = () => (entry.fallback ? finish(entry.fallback).then(resolve) : resolve(false));
    try {
      run(entry.file, entry.args || [], { windowsHide: true, timeout: LOCK_WAIT_MS }, (error) => (error ? next() : resolve(true)));
    } catch {
      next();
    }
  });

  /** @returns {Promise<{ ok: true, name?: string } | { ok: false, code: string, message?: string }>} */
  async function runAction(input) {
    const action = input && typeof input === 'object' ? input.action : null;
    if (!ACTIONS.has(action)) return { ok: false, code: 'unknown' };
    if (isLocked()) return { ok: false, code: 'locked' };

    if (action === 'key') {
      const key = Object.prototype.hasOwnProperty.call(KEYS, input.id) ? KEYS[input.id] : null;
      if (!key) return { ok: false, code: 'unknown' };
      const times = input.id === 'volume_up' || input.id === 'volume_down' ? (STEPS[input.amount] || STEPS.few) : 1;
      const denied = permissionGate('accessibility', 'Pressing a key');
      if (denied) return { ok: false, code: 'permission_denied', message: denied.errorMessage };
      try {
        const r = keyboard();
        for (let i = 0; i < times; i += 1) r.keyTap(key);
        return { ok: true };
      } catch {
        return { ok: false, code: 'no_keyboard' };
      }
    }

    if (action === 'open_site') {
      const url = Object.prototype.hasOwnProperty.call(SITES, input.id) ? SITES[input.id] : null;
      if (!url) return { ok: false, code: 'unknown' };
      try { await openExternal(url); return { ok: true }; } catch { return { ok: false, code: 'failed' }; }
    }

    const system = os();
    if (action === 'lock') {
      if (input.id !== 'screen') return { ok: false, code: 'unknown' };
      const entry = Object.prototype.hasOwnProperty.call(LOCK, system) ? LOCK[system] : null;
      if (!entry) return { ok: false, code: 'unsupported' };
      return (await finish(entry)) ? { ok: true } : { ok: false, code: 'failed' };
    }
    const list = APPS[system] || {};
    const entry = Object.prototype.hasOwnProperty.call(list, input.id) ? list[input.id] : null;
    if (system === 'linux' && findApp && Object.prototype.hasOwnProperty.call(LINUX_LOOKUP, input.id)) {
      let hit = null;
      try { hit = findApp(LINUX_LOOKUP[input.id]); } catch { hit = null; }
      if (hit && Array.isArray(hit.argv) && hit.argv.length && (await start({ file: hit.argv[0], args: hit.argv.slice(1) }))) {
        return { ok: true, name: String(hit.name || '') };
      }
    }
    if (!entry) return { ok: false, code: 'unknown' };
    return (await start(entry)) ? { ok: true } : { ok: false, code: 'failed' };
  }

  return { run: runAction };
}

/** Every address this file hands to the system, letter for letter (main.js opens nothing else for it). */
const FIXED_ADDRESSES = Object.freeze([
  ...Object.values(SITES),
  ...Object.values(APPS).flatMap((apps) => Object.values(apps).map((entry) => entry.uri).filter(Boolean)),
]);

module.exports = { createQuickActions, KEYS, SITES, APPS, LINUX_LOOKUP, STEPS, LOCK, FIXED_ADDRESSES };

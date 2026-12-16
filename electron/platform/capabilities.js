'use strict';
// The capability service (docs/PLATFORM_ARCHITECTURE.md section 6): for each capability, what this
// machine can do with the code in the repository today, why, and what would fix it.
// Pure over injected facts, so every environment is testable anywhere.
//
// Rules: a status is one of CAPABILITY_STATUSES. "Verified" is never produced here: that needs a
// recorded real run (PLATFORM_COMPATIBILITY_MATRIX.md). Each answer below names the code it rests on.

const { CAPABILITIES, CAPABILITY_STATUSES } = require('./contract');

const IMPLEMENTED = 'Implemented but not manually verified';
const PARTIAL = 'Partially supported';
const PERMISSION = 'Requires permission';
const DEPENDENCY = 'Requires dependency';
const UNSUPPORTED = 'Unsupported by platform';
const PENDING = 'Pending';

const KEYRING_FIX = 'Install and start a desktop keyring (GNOME Keyring or KWallet), then restart Jarvis.';

function entry(status, reason, fix = '') {
  if (!CAPABILITY_STATUSES.includes(status)) throw new Error(`unknown status ${status}`);
  return { status, reason, fix };
}

const RULES = {
  // key-store.js over Electron safeStorage.
  secrets({ desc, secrets }) {
    if (desc.os === 'windows') return secrets.available ? entry(IMPLEMENTED, 'Windows DPAPI through safeStorage (key-store.js).') : entry(DEPENDENCY, 'Windows reports no encryption for this account.', 'Sign in to Windows with a normal user account and restart Jarvis.');
    if (desc.os === 'macos') return entry(IMPLEMENTED, 'macOS Keychain through safeStorage (key-store.js); never run on a Mac.');
    if (desc.os !== 'linux') return entry(PENDING, 'No secret store for this system.');
    if (!secrets.available) return entry(DEPENDENCY, 'No encryption is available for saved keys.', KEYRING_FIX);
    if (!secrets.protected) return entry(PARTIAL, `Saved keys use Chromium's built-in fixed password (${secrets.backend || 'unknown'} store), not a keyring.`, KEYRING_FIX);
    return entry(IMPLEMENTED, `Saved keys are protected by the ${secrets.backend} keyring.`);
  },

  // facelock-manager.js isSupported(): never with an unprotected store.
  faceLock({ desc, secrets }) {
    if (desc.os === 'windows') return secrets.available ? entry(IMPLEMENTED, 'Face numbers are written with DPAPI (facelock-manager.js).') : entry(DEPENDENCY, 'Windows reports no encryption for this account.', 'Sign in to Windows with a normal user account and restart Jarvis.');
    if (desc.os === 'linux') return secrets.protected ? entry(IMPLEMENTED, `Face numbers are written through the ${secrets.backend} keyring (facelock-manager.js).`) : entry(DEPENDENCY, 'Face Lock needs a keyring: face numbers are never written with a fixed password.', KEYRING_FIX);
    return entry(PENDING, 'Face Lock has no code for this system.');
  },

  // powerMonitor on Windows and macOS; linux-session-lock.js (gdbus monitor) on Linux.
  'session.lock'({ desc, which }) {
    if (desc.os === 'windows' || desc.os === 'macos') return entry(IMPLEMENTED, 'Electron powerMonitor lock and unlock events.');
    if (desc.os !== 'linux') return entry(PENDING, 'No lock watch for this system.');
    if (!which('gdbus')) return entry(DEPENDENCY, 'The screen-lock watch uses gdbus, which is not on PATH.', 'Install gdbus (package libglib2.0-bin on Ubuntu, glib2 on Arch).');
    // COSMIC owns org.freedesktop.ScreenSaver for Inhibit only and never sends ActiveChanged:
    // its locker runs from `loginctl lock-session`, so no lock reaches the watch there.
    if (/(^|:)cosmic(:|$)/i.test(desc.desktop || '')) return entry(PARTIAL, 'COSMIC does not announce its screen lock on the ScreenSaver signal that linux-session-lock.js watches, so locks are not seen; features that react to a lock behave as if the screen stays unlocked.');
    return entry(IMPLEMENTED, 'The desktop ScreenSaver signal through gdbus (linux-session-lock.js); GNOME and freedesktop names only.');
  },

  // desktop-manager.js through wayland-robot.js loadRobot().
  'input.desktop'({ desc, exists }) {
    if (desc.os === 'windows') return entry(IMPLEMENTED, 'robotjs (desktop-manager.js).');
    if (desc.os === 'macos') return entry(PERMISSION, 'robotjs needs the Accessibility permission; never run on a Mac.', 'Allow Jarvis in System Settings > Privacy & Security > Accessibility.');
    if (desc.environment === 'linux-x11') return entry(IMPLEMENTED, 'robotjs over the X display.');
    if (desc.environment === 'linux-wayland-portal') {
      if (!exists('/usr/bin/python3')) return entry(DEPENDENCY, 'Wayland input runs a helper on /usr/bin/python3, which is missing.', 'Install python3 and python3-gi.');
      return entry(PERMISSION, 'The RemoteDesktop portal (wayland-robot.js); the desktop asks once for consent.', 'Allow remote control when the desktop asks.');
    }
    if (desc.environment === 'linux-wayland-wlroots') return entry(PENDING, 'No input backend for wlroots compositors yet (virtual pointer or ydotool).');
    return entry(PENDING, 'No input backend for this session.');
  },

  // screen-shots.js (desktopCapturer) on Windows; linux-desktop.js screenshotPng() (portal) on Linux.
  'capture.screen'({ desc, exists }) {
    if (desc.os === 'windows') return entry(IMPLEMENTED, 'desktopCapturer, every screen (screen-shots.js).');
    if (desc.os === 'macos') return entry(PERMISSION, 'desktopCapturer needs the Screen Recording permission; never run on a Mac.', 'Allow Jarvis in System Settings > Privacy & Security > Screen Recording.');
    if (desc.os === 'linux' && desc.environment !== 'unknown') {
      if (!exists('/usr/bin/python3')) return entry(DEPENDENCY, 'The portal screenshot runs a helper on /usr/bin/python3, which is missing.', 'Install python3 and python3-gi.');
      return entry(IMPLEMENTED, 'The desktop Screenshot portal (linux-desktop.js); the whole desktop in one picture.');
    }
    return entry(PENDING, 'No screen capture for this session.');
  },

  // main.js createLinuxTray().
  tray({ desc }) {
    if (desc.os === 'linux') return entry(PARTIAL, 'A tray icon with Show and Quit (main.js); it shows only where the desktop has a StatusNotifier host (Ubuntu ships the AppIndicator extension).');
    return entry(PENDING, 'No tray icon is made on this system.');
  },

  // os-reminders.js: schtasks on Windows, systemd user timers on Linux; packaged builds only.
  'reminders.closed'({ desc, which, packaged }) {
    if (desc.os !== 'windows' && desc.os !== 'linux') return entry(PENDING, 'No scheduler for reminders while Jarvis is closed on this system.');
    if (!packaged) return entry(PARTIAL, 'Only the installed app schedules reminders for while it is closed; this run from source does not.');
    if (desc.os === 'windows') return entry(IMPLEMENTED, 'Windows Task Scheduler (os-reminders.js).');
    if (!which('systemctl')) return entry(DEPENDENCY, 'Reminders while closed use systemd user timers; systemctl is not on PATH.', 'Run Jarvis on a desktop that uses systemd.');
    return entry(IMPLEMENTED, 'systemd user timers (os-reminders.js).');
  },

  // computer-overlay.js: the on-screen HUD is a Windows layered window (jarvis-computer/overlay_hud.py).
  'computer.hud'({ desc }) {
    if (desc.os === 'windows') return entry(IMPLEMENTED, 'A Windows layered window (overlay_hud.py).');
    return entry(PENDING, 'The on-screen HUD for computer use is Windows only; tasks run without it and are stopped from the Jarvis window or the stop shortcut.');
  },

  // notification-reader.js: reads the Windows notification database; on Linux a watch on the
  // session bus stands in for it (linux-notification-watch.js).
  'notifications.readMissed'({ desc, which = () => '' }) {
    if (desc.os === 'windows') return entry(IMPLEMENTED, 'The Windows notification database, read-only (notification-reader.js).');
    if (desc.os === 'macos') return entry(UNSUPPORTED, 'macOS has no public way to read other apps\' notifications.');
    if (desc.os === 'linux') {
      if (!which('busctl')) return entry(DEPENDENCY, 'Notifications are watched with busctl, which is not on PATH.', 'Install systemd (busctl is part of it).');
      return entry(PARTIAL, 'A watch on the session bus (linux-notification-watch.js): only notifications that arrive while Jarvis runs with the reader switched on, not ones from before.');
    }
    return entry(PENDING, 'Reading missed notifications has no code for this system.');
  },

  // os-auth.js: the system's own "is it you" prompt, one adapter per system (adapters/windows/os-auth.js,
  // adapters/macos/os-auth.js). Whether Hello or Touch ID is set up is asked when it is used, not here.
  'auth.osPrompt'({ desc }) {
    if (desc.os === 'windows') return entry(IMPLEMENTED, 'Windows Hello through UserConsentVerifier, started with Windows PowerShell (adapters/windows/os-auth.js); the prompt itself has not been tried by hand.');
    if (desc.os === 'macos') return entry(IMPLEMENTED, 'Touch ID through Electron systemPreferences (adapters/macos/os-auth.js); never run on a Mac.');
    if (desc.os === 'linux') return entry(PENDING, 'Not offered on Linux in this version: the prompt a desktop has there (polkit) proves an administrator, not the person who is signed in.');
    return entry(PENDING, 'No system sign-in prompt for this system.');
  },
};

/** { environment, capabilities: { id: { status, reason, fix } } } for the injected facts. */
function resolveCapabilities({ desc, secrets, which = () => '', exists = () => false, packaged = false }) {
  const facts = { desc, secrets, which, exists, packaged };
  const capabilities = {};
  for (const id of CAPABILITIES) {
    const rule = RULES[id];
    capabilities[id] = rule ? rule(facts) : entry(PENDING, 'No rule for this capability yet.');
  }
  return { environment: desc.environment, capabilities };
}

module.exports = { resolveCapabilities, RULES };

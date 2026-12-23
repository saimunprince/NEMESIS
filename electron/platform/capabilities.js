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

/**
 * A backend probe's result (backends.js) when it was run, applies here and got an answer; null
 * otherwise. A timeout, or a check that had no bus tool to ask with, says nothing about the
 * backend, so the answer stays as it is without probes (the portal helpers do not use gdbus).
 */
function probed(backends, id) {
  const r = backends && backends[id];
  if (!r || typeof r !== 'object' || typeof r.success !== 'boolean') return null;
  if (!r.success && (r.errorCode === 'UNSUPPORTED_CAPABILITY' || r.errorCode === 'TIMED_OUT')) return null;
  if (!r.success && ['timeout', 'no-tool', 'unasked'].includes(r.details?.cause)) return null;
  return r;
}

/**
 * The lowered answer for a failed probe: "Requires permission" when the session bus refused the
 * question, "Requires dependency" when the probe found the backend missing or no session bus.
 */
function lowered(probe, missingReason) {
  const from = probe.details?.from;
  if (probe.errorCode === 'PERMISSION_DENIED') return entry(PERMISSION, `The session bus refused the check${from ? ` (${from.toLowerCase()})` : ''}; the backend could not be reached from Jarvis.`, probe.errorMessage);
  return entry(DEPENDENCY, from ? `${from} could not be reached, so this cannot work here.` : missingReason, probe.errorMessage);
}

/** A macOS permission state from the macPermissions probe, or '' when not probed. */
function macPermission(backends, id) {
  const r = probed(backends, 'macPermissions');
  return (r && r.success && r.result?.permissions?.[id]?.state) || '';
}

const RULES = {
  // key-store.js over Electron safeStorage.
  secrets({ desc, secrets }) {
    if (desc.os === 'windows') return secrets.available ? entry(IMPLEMENTED, 'Windows DPAPI through safeStorage (key-store.js).') : entry(DEPENDENCY, 'Windows reports no encryption for this account.', 'Sign in to Windows with a normal user account and restart Jarvis.');
    if (desc.os === 'macos') return entry(IMPLEMENTED, 'macOS Keychain through safeStorage (key-store.js); never run on a Mac.');
    if (desc.os !== 'linux') return entry(PENDING, 'No secret store for this system.');
    if (!secrets.available) return entry(DEPENDENCY, 'No encryption is available for saved keys.', KEYRING_FIX);
    // Remediation S01: such a store never gets a secret; keys typed in Settings last until Jarvis closes.
    if (!secrets.protected) return entry(PARTIAL, `No keyring answers (${secrets.backend || 'unknown'} store): secrets are refused and never written with Chromium's built-in fixed password. AI keys saved in Settings are kept only until Jarvis closes; other sign-ins and tokens are not saved. Files saved that way earlier still open, are listed under Settings > AI keys, and are encrypted again after a keyring is set up and the keys are saved again.`, KEYRING_FIX);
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

  // gesture-control.js and quick-actions.js through wayland-robot.js loadRobot().
  // With backend probes (backends.js), a missing route found on the machine overrides the answer
  // read from the session type alone; without them the answer is as before.
  'input.desktop'({ desc, exists, backends }) {
    if (desc.os === 'windows') return entry(IMPLEMENTED, 'robotjs (gesture-control.js, quick-actions.js).');
    if (desc.os === 'macos') {
      if (macPermission(backends, 'accessibility') === 'granted') return entry(IMPLEMENTED, 'robotjs; the Accessibility permission is granted (read with systemPreferences); never run on a Mac.');
      return entry(PERMISSION, 'robotjs needs the Accessibility permission; never run on a Mac.', 'Allow Jarvis in System Settings > Privacy & Security > Accessibility.');
    }
    const probe = probed(backends, 'input');
    if (desc.environment === 'linux-x11') {
      if (probe && !probe.success) return lowered(probe, 'The input probe found no X display to send input to.');
      return entry(IMPLEMENTED, 'robotjs over the X display.');
    }
    if (desc.environment === 'linux-wayland-portal') {
      if (!exists('/usr/bin/python3')) return entry(DEPENDENCY, 'Wayland input runs a helper on /usr/bin/python3, which is missing.', 'Install python3 and python3-gi.');
      if (probe && !probe.success) return lowered(probe, 'The input probe found no RemoteDesktop portal route on this machine.');
      return entry(PERMISSION, 'The RemoteDesktop portal, one session shared by the app and the engine (linux_screen_helper.py); the desktop asks once for consent.', 'Allow remote control when the desktop asks.');
    }
    if (desc.environment === 'linux-wayland-wlroots') return entry(PENDING, 'No input backend for wlroots compositors yet (virtual pointer or ydotool).');
    return entry(PENDING, 'No input backend for this session.');
  },

  // screen-shots.js (desktopCapturer) on Windows; linux-desktop.js screenshotPng() (portal) on Linux.
  'capture.screen'({ desc, exists, backends }) {
    if (desc.os === 'windows') return entry(IMPLEMENTED, 'desktopCapturer, every screen (screen-shots.js).');
    if (desc.os === 'macos') {
      if (macPermission(backends, 'screen') === 'granted') return entry(IMPLEMENTED, 'desktopCapturer; Screen Recording is granted (read with systemPreferences); never run on a Mac.');
      return entry(PERMISSION, 'desktopCapturer needs the Screen Recording permission; never run on a Mac.', 'Allow Jarvis in System Settings > Privacy & Security > Screen Recording.');
    }
    if (desc.os === 'linux' && desc.environment !== 'unknown') {
      if (!exists('/usr/bin/python3')) return entry(DEPENDENCY, 'The portal screenshot runs a helper on /usr/bin/python3, which is missing.', 'Install python3 and python3-gi.');
      const probe = probed(backends, 'capture');
      if (probe && !probe.success) return lowered(probe, 'The capture probe found no working screenshot route on this machine.');
      if (probe && probe.result?.route === 'x11-tool') return entry(PARTIAL, 'No Screenshot portal: only X11 screenshot tools were found, which the Jarvis screenshot tool falls back to (screenshot-desktop); on Wayland they see XWayland windows only.', 'Install xdg-desktop-portal and the backend for this desktop.');
      return entry(IMPLEMENTED, 'The desktop Screenshot portal (linux-desktop.js); the whole desktop in one picture.');
    }
    return entry(PENDING, 'No screen capture for this session.');
  },

  // The stop keys are Electron globalShortcut registrations (emergency-stop.js stop key,
  // gesture-control.js stop key); push-to-talk on Linux has its own GlobalShortcuts portal helper
  // (push-to-talk.js, portal_shortcut.py). On Wayland a key binds only through the GlobalShortcuts
  // portal; whether Chromium's own registration reaches it on each desktop is open (EL-04), so a
  // portal found is "Requires permission", never more.
  'shortcuts.global'({ desc, backends }) {
    if (desc.os === 'windows' || desc.os === 'macos') return entry(IMPLEMENTED, `Electron globalShortcut${desc.os === 'macos' ? '; never run on a Mac' : ''}.`);
    if (desc.environment === 'linux-x11') return entry(IMPLEMENTED, 'Electron globalShortcut through an X11 key grab.');
    if (desc.os === 'linux' && desc.sessionType === 'wayland') {
      const probe = probed(backends, 'shortcuts');
      if (probe && !probe.success) return lowered(probe, 'The shortcut probe found no GlobalShortcuts portal on this machine; a stop key cannot be bound.');
      if (probe && probe.success) return entry(PERMISSION, `The GlobalShortcuts portal answers (version ${probe.result.version ?? '?'}); the desktop asks once before a shortcut is bound.`, 'Allow the shortcut when the desktop asks.');
      return entry(PERMISSION, 'Through the GlobalShortcuts portal, if this desktop\'s portal backend has one (not probed); the desktop asks once.', 'Allow the shortcut when the desktop asks; if it never asks, install a portal backend that has GlobalShortcuts (GNOME, KDE, Hyprland).');
    }
    return entry(PENDING, 'No global shortcuts for this session.');
  },

  // main.js createTray() with platform/tray.js. With the tray probe (probes/linux.js probeTray, also run once by
  // main.js after the icon is made), the StatusNotifier host found or missing on the session bus
  // decides; without it the answer stays "Partially supported".
  tray({ desc, backends }) {
    if (desc.os === 'linux') {
      const probe = probed(backends, 'tray');
      if (probe && probe.success) return entry(IMPLEMENTED, 'A tray icon with Show and Quit (main.js); a StatusNotifier host answers on the session bus.');
      if (probe && !probe.success) return lowered(probe, 'No StatusNotifier host is on the session bus, so the tray icon is not shown.');
      return entry(PARTIAL, 'A tray icon with Show and Quit (main.js); it shows only where the desktop has a StatusNotifier host (GNOME: the AppIndicator extension, which Ubuntu ships switched on).');
    }
    if (desc.os === 'macos') return entry(IMPLEMENTED, 'A menu-bar icon with Show and Quit from a template image (main.js createTray, platform/tray.js); never run on a Mac.');
    return entry(PENDING, 'No tray icon is made on this system.');
  },

  // os-reminders.js: schtasks on Windows, systemd user timers on Linux, launchd user agents on
  // macOS (platform/reminders.js picks one); packaged builds only.
  'reminders.closed'({ desc, which, packaged }) {
    if (desc.os !== 'windows' && desc.os !== 'linux' && desc.os !== 'macos') return entry(PENDING, 'No scheduler for reminders while Jarvis is closed on this system.');
    if (!packaged) return entry(PARTIAL, 'Only the installed app schedules reminders for while it is closed; this run from source does not.');
    if (desc.os === 'windows') return entry(IMPLEMENTED, 'Windows Task Scheduler (os-reminders.js).');
    if (desc.os === 'macos') return entry(IMPLEMENTED, 'A launchd agent per reminder in ~/Library/LaunchAgents, user level only (adapters/macos/launchd-reminders.js); launchd starts a missed one when the Mac wakes from sleep, but not after the Mac was shut down at that time. Never run on a Mac.');
    if (!which('systemctl')) return entry(DEPENDENCY, 'Reminders while closed use systemd user timers; systemctl is not on PATH.', 'Run Jarvis on a desktop that uses systemd.');
    return entry(IMPLEMENTED, 'systemd user timers (os-reminders.js).');
  },

  // The voice engine's screen hands (jarvis-voice hands.py): Win32 on Windows; on a Linux Wayland
  // desktop the screen-sharing portal (linux_hands.py + linux_screen_helper.py: live PipeWire frames,
  // RemoteDesktop input, AT-SPI controls). The desktop asks the user once before the first action.
  // On an X11 session: xdotool for input, the X display for pictures, AT-SPI for controls by name
  // (linux_x11_desk.py). `which` is given by the capability service; supports() passes only the
  // description, and the engine checks xdotool itself and says "unavailable" without it.
  'screen.hands'({ desc, which }) {
    if (desc.os === 'windows') return entry(IMPLEMENTED, 'SendInput, ImageGrab and UI Automation (hands.py, uia.py).');
    if (desc.environment === 'linux-wayland-portal') return entry(IMPLEMENTED, 'The RemoteDesktop + ScreenCast portal: live frames over PipeWire, input, and controls by name through AT-SPI (linux_hands.py); the desktop asks once before the first action.');
    if (desc.environment === 'linux-wayland-wlroots') return entry(PENDING, 'wlroots desktops have no RemoteDesktop portal; the screen hands have no input route there yet (ydotool needs write access to /dev/uinput, which a normal user does not have).');
    if (desc.environment === 'linux-x11') {
      if (typeof which === 'function' && !which('xdotool')) return entry(DEPENDENCY, 'On X11 the screen hands send input with xdotool, which is not on PATH.', 'Install xdotool (package xdotool on Ubuntu and Arch).');
      return entry(IMPLEMENTED, 'xdotool on the X display, pictures of the X display, and controls by name through AT-SPI (linux_x11_desk.py); the pointer is read back, so moving the mouse stops the hands.');
    }
    return entry(PENDING, 'No screen hands on this system.');
  },

  // computer-overlay.js starts the HUD that electron/platform/hud.js picks: a Windows layered window
  // (overlay_hud.py), or Tk windows on the system Python on Linux (linux_hud.py). The Linux HUD is
  // never "Implemented" here: it needs Tk, and on Wayland the compositor decides where it goes.
  'computer.hud'({ desc }) {
    if (desc.os === 'windows') return entry(IMPLEMENTED, 'A Windows layered window (overlay_hud.py).');
    if (desc.environment === 'linux-x11') return entry(DEPENDENCY, 'Small always-on-top Tk windows on the system Python (linux_hud.py); Esc-to-stop reads the X server\'s raw keys with the xinput tool and ignores the hands\' own keys, but does not keep Esc from the app in front. The HUD shows in screen pictures: Linux cannot keep a window out of them.', 'Install python3-tk and xinput (Ubuntu) or tk and xorg-xinput (Arch).');
    if (desc.os === 'linux' && desc.sessionType === 'wayland') return entry(PARTIAL, 'Tk windows through XWayland (linux_hud.py, needs python3-tk): the compositor decides whether they stay on top and where they go. No Esc-to-stop on Wayland (no program may read the keyboard outside its own window): stop with Ctrl+Alt+Esc, from the app\'s window or by voice.', 'Install python3-tk (Ubuntu) or tk (Arch).');
    return entry(PENDING, 'The on-screen HUD for computer use has no code for this system; tasks run without it and are stopped from the app\'s window or the stop shortcut.');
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
  'auth.osPrompt'({ desc, which = () => '' }) {
    if (desc.os === 'windows') return entry(IMPLEMENTED, 'Windows Hello through UserConsentVerifier, started with Windows PowerShell (adapters/windows/os-auth.js); the prompt itself has not been tried by hand.');
    if (desc.os === 'macos') return entry(IMPLEMENTED, 'Touch ID through Electron systemPreferences (adapters/macos/os-auth.js); never run on a Mac.');
    if (desc.os === 'linux') {
      // polkit is not used: its stock actions ask for an administrator's password (auth_admin),
      // which proves an administrator, not the person signed in. fprintd checks the signed-in
      // user's own enrolled finger.
      if (!which('fprintd-verify') || !which('fprintd-list')) return entry(DEPENDENCY, 'On Linux the system prompt is a fingerprint through fprintd, and its tools (fprintd-list, fprintd-verify) are not installed. polkit is not used: it proves an administrator, not the person signed in.', 'Install fprintd and enrol a finger in the system settings (Users > Fingerprint Login).');
      return entry(IMPLEMENTED, 'A fingerprint through fprintd (adapters/linux/os-auth.js): only the signed-in user\'s own enrolled fingers count; whether a reader and a finger are there is asked when it is used. Never tried with a real reader.');
    }
    return entry(PENDING, 'No system sign-in prompt for this system.');
  },

  // "In a call / busy" in the main process: the Windows focus watcher (awareness-focus-watch.js);
  // on Linux busy-signals.js with adapters/linux/busy-signals.js (pactl or pw-dump; GNOME's idle
  // inhibitor through gdbus). The engine has its own copy (jarvis_voice/floor.py).
  'session.busy'({ desc, which = () => '' }) {
    if (desc.os === 'windows') return entry(IMPLEMENTED, 'The microphone users and the screen kept awake, read by the focus watcher (awareness-focus-watch.js).');
    if (desc.os === 'linux') {
      if (!which('pactl') && !which('pw-dump')) return entry(DEPENDENCY, 'Apps using the microphone are read with pactl or pw-dump; neither is on PATH.', 'Install pulseaudio-utils (Ubuntu) or libpulse (Arch), or pipewire-bin, which has pw-dump.');
      return entry(PARTIAL, 'Apps using the microphone are read from the sound server (pactl or pw-dump, busy-signals.js); "the screen is kept awake" is read only where GNOME\'s session manager answers on the session bus, and stays off elsewhere.');
    }
    if (desc.os === 'macos') return entry(PENDING, 'No call or busy signals are read on macOS yet.');
    return entry(PENDING, 'No call or busy signals for this system.');
  },

  // fs-policy.js local drive reads (Visual Hub): drive letters from Win32_LogicalDisk on Windows;
  // on Linux the user's mounted drives from /proc/mounts (drives.js, adapters/linux/drives.js).
  'files.localDrives'({ desc, exists = () => false }) {
    if (desc.os === 'windows') return entry(IMPLEMENTED, 'Local and removable drives from Win32_LogicalDisk (fs-policy.js); network and CD drives are refused.');
    if (desc.os === 'linux') {
      if (!exists('/proc/mounts')) return entry(DEPENDENCY, '/proc/mounts cannot be read, so mounted drives are not known; only the home folder can be read.', 'Run Jarvis on a system with /proc mounted.');
      return entry(IMPLEMENTED, 'Local and removable drives the user mounted under /media/<user>, /run/media/<user> or /mnt, read from /proc/mounts (drives.js); network, optical and system mounts are refused.');
    }
    return entry(PENDING, 'Reading from other drives has no code for this system; only the home folder can be read.');
  },

  // floating-windows.js setCaptureExclusion(): Jarvis's own floating windows left out of screen
  // pictures (Roamies idea R1), through Electron's BrowserWindow.setContentProtection. What it does
  // per system is quoted from Electron 45's own API notes (node_modules/electron/electron.d.ts).
  'capture.exclude'({ desc }) {
    if (desc.os === 'windows') return entry(IMPLEMENTED, 'Electron setContentProtection, which calls SetWindowDisplayAffinity with WDA_EXCLUDEFROMCAPTURE: on Windows 10 version 2004 and later the window is left out of pictures; older Windows would draw it black, so Jarvis leaves the window alone there (floating-windows.js). A picture taken right after the switch can still hold the window. An earlier test with an older Electron saw a protected transparent window come out black (computer-overlay.js); not checked again by hand with this Electron.');
    if (desc.os === 'macos') return entry(PARTIAL, 'Electron setContentProtection sets NSWindowSharingNone; Electron\'s notes say nothing more, and whether every macOS capture route honours it is not known. Never run on a Mac.');
    if (desc.os === 'linux') return entry(UNSUPPORTED, 'Linux has no switch that keeps a window out of screen pictures (Electron offers none there), so Jarvis\'s own floating windows show in them.');
    return entry(PENDING, 'No way to keep a window out of screen pictures on this system.');
  },

  // permissions.js with adapters/macos/permissions.js: the macOS privacy permissions read (never
  // asked) through systemPreferences, asked for from Settings, and the gates that make a feature
  // without its permission answer PERMISSION_DENIED. With the macPermissions probe, the ones not
  // granted are named; without it the answer stays general.
  'permissions.os'({ desc, backends }) {
    if (desc.os === 'macos') {
      const r = probed(backends, 'macPermissions');
      const missing = (r && r.success && Array.isArray(r.result?.missing)) ? r.result.missing : null;
      if (missing && missing.length === 0) return entry(IMPLEMENTED, 'Every macOS permission that can be read is granted (systemPreferences); Automation and Input Monitoring cannot be read by apps. Never run on a Mac.');
      if (missing) return entry(PERMISSION, `Not granted yet: ${missing.join(', ')}. Features that need them answer "permission denied" with where to allow them (permissions.js). Never run on a Mac.`, 'Open Settings > Safety > macOS permissions, press Ask, or allow Jarvis in System Settings > Privacy & Security.');
      return entry(IMPLEMENTED, 'Read with systemPreferences without a prompt, asked for from Settings, and checked before a screenshot or a key press (permissions.js, adapters/macos/permissions.js). Never run on a Mac.');
    }
    if (desc.os === 'windows' || desc.os === 'linux') return entry(UNSUPPORTED, 'This system has no per-app privacy permission for these features; Linux desktops ask through their portals instead (see the capture and input answers).');
    return entry(PENDING, 'No permission checks for this system.');
  },
};

/**
 * { environment, capabilities: { id: { status, reason, fix } } } for the injected facts.
 * `backends` (optional) is backends.js probeBackends().probes: where a probe ran, a route it did
 * not find lowers the answer. Without it every answer is read from the description and tools alone.
 */
function resolveCapabilities({ desc, secrets, which = () => '', exists = () => false, packaged = false, backends = null }) {
  const facts = { desc, secrets, which, exists, packaged, backends };
  const capabilities = {};
  for (const id of CAPABILITIES) {
    const rule = RULES[id];
    capabilities[id] = rule ? rule(facts) : entry(PENDING, 'No rule for this capability yet.');
  }
  return { environment: desc.environment, capabilities };
}

module.exports = { resolveCapabilities, RULES };

'use strict';
// The system packages Jarvis uses on Linux, by need, with the package names on Ubuntu / Debian
// (dpkg). One table for the diagnostics command (tools/linux-diagnostics.js) and the deb
// (`deb.depends`); tests/node/platform-packaging.test.js keeps the two in agreement.
//
// `any` lists alternatives: one of them installed is enough. Ubuntu 24.04 and later renamed some
// libraries with a `t64` suffix; both names are listed so either release is read correctly.
// Names were taken from the existing deb list and the Linux support notes section 5.

const NEEDS = Object.freeze([
  // Needed by the packaged app itself.
  { id: 'gtk', required: true, for: 'the window toolkit Electron uses', debian: ['libgtk-3-0t64', 'libgtk-3-0'] },
  { id: 'nss', required: true, for: 'Chromium\'s certificate store', debian: ['libnss3'] },
  { id: 'notify', required: true, for: 'desktop notifications', debian: ['libnotify4'] },
  { id: 'xss', required: true, for: 'Electron\'s idle detection', debian: ['libxss1'] },
  { id: 'xtst', required: true, for: 'robotjs (mouse and keyboard on X11) and the native probe', debian: ['libxtst6'] },
  { id: 'xdg-utils', required: true, for: 'opening files and links in their apps', debian: ['xdg-utils'] },
  { id: 'atspi', required: true, for: 'the accessibility bus (window names, Awareness)', debian: ['libatspi2.0-0t64', 'libatspi2.0-0'] },
  { id: 'uuid', required: true, for: 'Electron', debian: ['libuuid1'] },
  { id: 'secret', required: true, for: 'talking to the keyring (key storage)', debian: ['libsecret-1-0'] },
  { id: 'alsa', required: true, for: 'sound in Chromium', debian: ['libasound2t64', 'libasound2'] },
  { id: 'python', required: true, for: 'the portal helpers (screenshot, input, shortcuts) run on the system Python', debian: ['python3'] },
  { id: 'gi', required: true, for: 'PyGObject for the portal helpers', debian: ['python3-gi'] },
  { id: 'bubblewrap', required: true, for: 'the work desk\'s command sandbox', debian: ['bubblewrap'] },
  { id: 'socat', required: true, for: 'the work desk\'s command sandbox', debian: ['socat'] },
  { id: 'portal', required: true, for: 'screenshots, input and shortcuts on Wayland', debian: ['xdg-desktop-portal'] },
  // Electron itself loads libgbm (readelf, 20 Dec 2026).
  { id: 'gbm', required: false, for: 'GPU buffers for Electron (the app does not start without it)', debian: ['libgbm1'] },
  // The window list behind computer control's private-window check (linux_windows.py) needs the Atspi typelib.
  { id: 'atspi-gi', required: false, for: 'the window list computer control checks for private windows', debian: ['gir1.2-atspi-2.0'] },
  // Optional, by feature.
  { id: 'portal-backend', required: false, for: 'the portal backend for this desktop', debian: ['xdg-desktop-portal-gnome', 'xdg-desktop-portal-kde', 'xdg-desktop-portal-wlr', 'xdg-desktop-portal-gtk'] },
  { id: 'keyring', required: false, for: 'protected key storage (without a keyring keys are not saved)', debian: ['gnome-keyring', 'kwalletmanager', 'kwallet6', 'libkf5wallet-bin'] },
  { id: 'gdbus', required: false, for: 'the screen-lock watch and the backend probes', debian: ['libglib2.0-bin'] },
  { id: 'sound-server', required: false, for: 'the microphone and the wake word recorder', debian: ['pipewire-pulse', 'pulseaudio'] },
  { id: 'playerctl', required: false, for: 'media keys', debian: ['playerctl'] },
  { id: 'tesseract', required: false, for: 'reading text on screen in computer control', debian: ['tesseract-ocr'] },
  { id: 'clipboard', required: false, for: 'typing Bangla and other non-ASCII text in computer control', debian: ['wl-clipboard', 'xclip', 'xsel'] },
  { id: 'ydotool', required: false, for: 'input on wlroots compositors (no code uses it yet)', debian: ['ydotool'] },
]);

// The deb keeps its own reviewed list in electron-builder.yml; the test checks every name of it is known here.

module.exports = { NEEDS };

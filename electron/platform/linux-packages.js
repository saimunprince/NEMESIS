'use strict';
// The system packages Jarvis uses on Linux, by need, with the package names on Arch (pacman) and
// on Ubuntu / Debian (dpkg). One table for the diagnostics command (tools/linux-diagnostics.js),
// the Arch package (packaging/arch/PKGBUILD, electron-builder.yml `pacman.depends`) and the deb
// (`deb.depends`); tests/node/platform-packaging.test.js keeps the three in agreement.
//
// `any` lists alternatives: one of them installed is enough. Ubuntu 24.04 and later renamed some
// libraries with a `t64` suffix; both names are listed so either release is read correctly.
// Names were taken from the existing deb list, docs/LINUX_SUPPORT.md section 5 and the packaging
// audit's draft. None was checked against a live Arch mirror from this PC.

const NEEDS = Object.freeze([
  // Needed by the packaged app itself.
  { id: 'gtk', required: true, for: 'the window toolkit Electron uses', arch: ['gtk3'], debian: ['libgtk-3-0t64', 'libgtk-3-0'] },
  { id: 'nss', required: true, for: 'Chromium\'s certificate store', arch: ['nss'], debian: ['libnss3'] },
  { id: 'notify', required: true, for: 'desktop notifications', arch: ['libnotify'], debian: ['libnotify4'] },
  { id: 'xss', required: true, for: 'Electron\'s idle detection', arch: ['libxss'], debian: ['libxss1'] },
  { id: 'xtst', required: true, for: 'robotjs (mouse and keyboard on X11) and the native probe', arch: ['libxtst'], debian: ['libxtst6'] },
  { id: 'xdg-utils', required: true, for: 'opening files and links in their apps', arch: ['xdg-utils'], debian: ['xdg-utils'] },
  { id: 'atspi', required: true, for: 'the accessibility bus (window names, Awareness)', arch: ['at-spi2-core'], debian: ['libatspi2.0-0t64', 'libatspi2.0-0'] },
  { id: 'uuid', required: true, for: 'Electron', arch: ['util-linux-libs'], debian: ['libuuid1'] },
  { id: 'secret', required: true, for: 'talking to the keyring (key storage)', arch: ['libsecret'], debian: ['libsecret-1-0'] },
  { id: 'alsa', required: true, for: 'sound in Chromium', arch: ['alsa-lib'], debian: ['libasound2t64', 'libasound2'] },
  { id: 'python', required: true, for: 'the portal helpers (screenshot, input, shortcuts) run on the system Python', arch: ['python'], debian: ['python3'] },
  { id: 'gi', required: true, for: 'PyGObject for the portal helpers', arch: ['python-gobject'], debian: ['python3-gi'] },
  { id: 'bubblewrap', required: true, for: 'the work desk\'s command sandbox', arch: ['bubblewrap'], debian: ['bubblewrap'] },
  { id: 'socat', required: true, for: 'the work desk\'s command sandbox', arch: ['socat'], debian: ['socat'] },
  { id: 'portal', required: true, for: 'screenshots, input and shortcuts on Wayland', arch: ['xdg-desktop-portal'], debian: ['xdg-desktop-portal'] },
  // Electron itself loads libgbm (readelf, 20 Dec 2026); Arch's mesa is on every desktop, so it is not a hard Arch dependency.
  { id: 'gbm', required: false, for: 'GPU buffers for Electron (the app does not start without it)', arch: ['mesa'], debian: ['libgbm1'] },
  // The window list behind computer control's private-window check (linux_windows.py) needs the Atspi typelib.
  { id: 'atspi-gi', required: false, for: 'the window list computer control checks for private windows', arch: ['at-spi2-core'], debian: ['gir1.2-atspi-2.0'] },
  // Optional, by feature.
  { id: 'portal-backend', required: false, for: 'the portal backend for this desktop', arch: ['xdg-desktop-portal-gnome', 'xdg-desktop-portal-kde', 'xdg-desktop-portal-hyprland', 'xdg-desktop-portal-wlr', 'xdg-desktop-portal-gtk'], debian: ['xdg-desktop-portal-gnome', 'xdg-desktop-portal-kde', 'xdg-desktop-portal-wlr', 'xdg-desktop-portal-gtk'] },
  { id: 'keyring', required: false, for: 'protected key storage (without a keyring keys are not saved)', arch: ['gnome-keyring', 'kwallet'], debian: ['gnome-keyring', 'kwalletmanager', 'kwallet6', 'libkf5wallet-bin'] },
  { id: 'gdbus', required: false, for: 'the screen-lock watch and the backend probes', arch: ['glib2'], debian: ['libglib2.0-bin'] },
  { id: 'sound-server', required: false, for: 'the microphone and the wake word recorder', arch: ['pipewire-pulse', 'pulseaudio'], debian: ['pipewire-pulse', 'pulseaudio'] },
  { id: 'playerctl', required: false, for: 'media keys', arch: ['playerctl'], debian: ['playerctl'] },
  { id: 'tesseract', required: false, for: 'reading text on screen in computer control', arch: ['tesseract'], debian: ['tesseract-ocr'] },
  { id: 'clipboard', required: false, for: 'typing Bangla and other non-ASCII text in computer control', arch: ['wl-clipboard', 'xclip', 'xsel'], debian: ['wl-clipboard', 'xclip', 'xsel'] },
  { id: 'ydotool', required: false, for: 'input on wlroots compositors (no code uses it yet)', arch: ['ydotool'], debian: ['ydotool'] },
]);

/**
 * The Arch package names to declare as hard dependencies: the first name of each required need.
 * (The deb keeps its own reviewed list in electron-builder.yml; the test checks every name of it
 * is known here.)
 */
function archDepends() {
  return NEEDS.filter((n) => n.required).map((n) => n.arch[0]);
}

/** Arch optional dependencies in PKGBUILD form: 'name: what it is for'. */
function archOptdepends() {
  const out = [];
  for (const n of NEEDS.filter((x) => !x.required)) for (const name of n.arch) out.push(`${name}: ${n.for}`);
  return out;
}

module.exports = { NEEDS, archDepends, archOptdepends };

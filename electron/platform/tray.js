'use strict';
// Whether and how the app makes a tray (menu-bar) icon, per system. main.js createTray() asks
// trayPlan() and never which OS this is.
//
//   Linux:   the app's own picture at 22 px; Electron's tray is a StatusNotifierItem there, so
//            main.js asks once whether a host answers (live.js checkTrayHost).
//   macOS:   a menu-bar icon from a template image (black with transparency; macOS tints it for the
//            light and dark menu bar). electron/assets/trayTemplate.png and trayTemplate@2x.png,
//            written by tools/make-logo.py --mac. Never run on a Mac.
//   Windows: no tray icon (unchanged: the taskbar button and the floating bar are the way back).

const path = require('path');
const { current } = require('./index');

const TEMPLATE_IMAGE = path.join(__dirname, '..', 'assets', 'trayTemplate.png');

/**
 * @param {{ os: string }} [desc]
 * @returns {null | { image: 'app'|'template', file: string|null, size: number|null, template: boolean, probeHost: boolean }}
 *   null = no tray icon on this system. `file` null = the app's own icon (main.js APP_ICON).
 */
function trayPlan(desc = current()) {
  if (desc.os === 'linux') return { image: 'app', file: null, size: 22, template: false, probeHost: true };
  // nativeImage.createFromPath picks trayTemplate@2x.png on a Retina screen by itself; the
  // "Template" ending of the name makes it a template image.
  if (desc.os === 'macos') return { image: 'template', file: TEMPLATE_IMAGE, size: null, template: true, probeHost: false };
  return null;
}

module.exports = { trayPlan, TEMPLATE_IMAGE };

'use strict';
// Whether and how the app makes a tray icon, per system. main.js createTray() asks
// trayPlan() and never which OS this is.
//
//   Linux:   the app's own picture at 22 px; Electron's tray is a StatusNotifierItem there, so
//            main.js asks once whether a host answers (live.js checkTrayHost).
//   Windows: no tray icon (unchanged: the taskbar button and the floating bar are the way back).

const { current } = require('./index');

/**
 * @param {{ os: string }} [desc]
 * @returns {null | { image: 'app', file: string|null, size: number|null, template: boolean, probeHost: boolean }}
 *   null = no tray icon on this system. `file` null = the app's own icon (main.js APP_ICON).
 */
function trayPlan(desc = current()) {
  if (desc.os === 'linux') return { image: 'app', file: null, size: 22, template: false, probeHost: true };
  return null;
}

module.exports = { trayPlan };

'use strict';
/**
 * QA-SEC-07: one set of webPreferences for every side window that loads the app's preload (the ask
 * box, area select, answer cards, the presence overlay and wallpaper, the gesture HUD).
 *
 * Those windows get the whole page API (key reveal, approval answers). The main window already has
 * DevTools only in a development run (main.js baseWebPreferences, devTools: IS_DEV); the side windows
 * had no devTools setting, so Electron's default (on) applied, and the default application menu's
 * Ctrl+Shift+I could open DevTools on a focusable one in an installed build. Here DevTools follow the
 * same rule as the main window, and the safety settings cannot be overridden by a caller.
 */
const path = require('path');

const PRELOAD = path.join(__dirname, '..', 'preload.js');

/** The main window's rule (main.js IS_DEV): a development run of an unpackaged app. */
function devToolsAllowed({ app, env = process.env } = {}) {
  let electronApp = app;
  if (electronApp === undefined) {
    try { electronApp = require('electron').app; } catch { electronApp = null; }
  }
  // Outside Electron (node --test) there is no app: no DevTools.
  if (!electronApp || typeof electronApp !== 'object') return false;
  return !electronApp.isPackaged && env.NODE_ENV === 'development';
}

/**
 * @param {object} [extra]     window-specific settings (spellcheck, backgroundThrottling, preload)
 * @param {object} [o]
 * @param {boolean} [o.devTools]  for tests; normally the main window's rule
 */
function appWebPreferences(extra = {}, { devTools } = {}) {
  return {
    preload: PRELOAD,
    spellcheck: false,
    ...extra,
    // Never weaker than the main window, whatever `extra` says.
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webviewTag: false,
    devTools: typeof devTools === 'boolean' ? devTools : devToolsAllowed(),
  };
}

module.exports = { appWebPreferences, devToolsAllowed, PRELOAD };

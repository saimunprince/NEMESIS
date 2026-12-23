'use strict';
/**
 * QA-SEC-07, menu part (23 Dec 2026): the app menu of an installed (packaged) build has no
 * "Toggle Developer Tools", "Reload" or "Force Reload". Electron's default menu has all three
 * (Ctrl+Shift+I, Ctrl+R, Ctrl+Shift+R), and a reload of the page drops whatever is on screen.
 * The rest of the default stays: Edit (undo, cut, copy, paste, select all: needed for the keys
 * on macOS), zoom and full screen (F11), minimise and close (Ctrl+W), quit.
 *
 * A development run keeps Electron's default menu (DevTools there are a developer tool).
 */

/** The menu for an installed build, or null to keep Electron's default (a development run). */
function menuTemplate({ isPackaged, os = '', appName = '' } = {}) {
  if (!isPackaged) return null;
  const edit = {
    label: 'Edit',
    submenu: [
      { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
      { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
    ],
  };
  const view = {
    label: 'View',
    submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }],
  };
  const windowMenu = { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'close' }] };
  if (os === 'macos') {
    const name = String(appName || '').trim();
    return [
      { label: name || 'App', submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] },
      edit, view, windowMenu,
    ];
  }
  return [{ label: 'File', submenu: [{ role: 'quit' }] }, edit, view, windowMenu];
}

/** Roles an installed build must never have in its menu (any depth). */
const FORBIDDEN_ROLES = Object.freeze(['toggleDevTools', 'reload', 'forceReload']);

function rolesIn(template) {
  const out = [];
  const walk = (items) => {
    for (const item of items || []) {
      if (item && typeof item.role === 'string') out.push(item.role);
      if (item && Array.isArray(item.submenu)) walk(item.submenu);
    }
  };
  walk(template);
  return out;
}

/** Sets the menu of an installed build. Never throws; answers what was done. */
function applyAppMenu({ Menu, isPackaged, os, appName, log = console } = {}) {
  const template = menuTemplate({ isPackaged, os, appName });
  if (!template) return 'default';
  try {
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
    return 'packaged';
  } catch (err) {
    // No menu at all is still safe (no DevTools, no reload): better than the default one.
    try { Menu.setApplicationMenu(null); } catch { /* */ }
    try { log?.warn?.('[Main] app menu:', err?.message || err); } catch { /* */ }
    return 'none';
  }
}

module.exports = { menuTemplate, applyAppMenu, rolesIn, FORBIDDEN_ROLES };

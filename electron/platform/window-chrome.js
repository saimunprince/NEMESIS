'use strict';
// The main window's frame per system (UI-10). Shared code asks windowChrome() and never which OS
// this is; the page gets `controls` through app-config:sync so it knows which side of the top strip
// the window buttons take.
//
//   Windows, Linux: no system title bar; the page draws the strip and Electron's title bar overlay
//                   puts the window buttons on the right (the page keeps 146 px free there).

const { current } = require('./index');

/**
 * @param {{ os: string }} [desc]  the resolver's description (tests pass one per OS)
 * @returns {{ windowOptions: object, controls: 'right'|'system' }}
 */
function windowChrome(desc = current()) {
  if (desc.os === 'windows' || desc.os === 'linux') {
    return {
      windowOptions: {
        titleBarStyle: 'hidden', titleBarOverlay: { color: '#00000000', symbolColor: '#8c8c8c', height: 32 },
        // COSMIC: the shadow Electron draws counts as part of the window there, so its size was 32 x 42 px off after every time it was hidden.
        ...(desc.os === 'linux' && /COSMIC/i.test(desc.desktop || '') ? { hasShadow: false } : {}),
      },
      controls: 'right',
    };
  }
  return { windowOptions: { titleBarStyle: 'default' }, controls: 'system' };
}

/** Takes the window's own buttons away while it stands in the cockpit (they would lie over the page's Close), and gives them back. */
function showWindowButtons(win, on, desc = current()) {
  const overlay = windowChrome(desc).windowOptions.titleBarOverlay;
  // The overlay cannot be switched off once a window has it; one pixel high there is nothing left to see or press.
  if (overlay) win.setTitleBarOverlay(on ? overlay : { color: '#00000000', symbolColor: '#00000000', height: 1 });
}

module.exports = { windowChrome, showWindowButtons };

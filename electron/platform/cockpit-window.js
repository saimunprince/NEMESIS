'use strict';
// The cockpit's window and the operating system (services/cockpit-ui.js). The cockpit is one transparent window over a whole
// monitor that stays above the other windows and lets every click through, except on its own cards. Whether a session can give
// it that, and how, is answered here, so the service never asks which OS this is.
//
//   Windows, macOS   Electron's own setIgnoreMouseEvents(true, { forward: true }): the page still hears the mouse it lets through.
//   Linux, X11       `forward` does not exist there. The X server is told the rectangles that take the mouse instead
//                    (the cockpit's shape.ts, the SHAPE extension's input shape); the rest belongs to the apps below.
//   Linux, Wayland   Electron 45 is a native Wayland client there. Such a client cannot place its own window, cannot keep it above
//                    the others, has no input shape to give to an X server, and is not told where the mouse is outside its own
//                    windows. The cockpit would be a monitor-sized invisible window that takes every click, so it does not open
//                    in such a process. While the cockpit is the chosen interface the app therefore starts as an X11 client
//                    (startSwitches below: --ozone-platform=x11, under XWayland) and the X11 way applies. Chosen in a run that
//                    is a Wayland client, the choice is kept and the app has to start again (`restart`).
//   COSMIC           pays no attention to an X window that asks to stay above the others and hands no keys to an X11 program
//                    that is not in front: the cockpit's cosmic.ts asks COSMIC itself for both (`cosmic`).
//
// Read from Electron's and the compositors' documentation and from the cockpit's own Linux run (COSMIC, XWayland, Electron 34);
// nothing of this was run on Linux with this app. docs/LINUX_SUPPORT.md, "The cockpit on Linux".

const fs = require('fs');
const path = require('path');
const { current } = require('./index');

/** Where the choice of interface is kept, in the profile folder (services/cockpit-ui.js writes it). */
const FILE_NAME = 'cockpit-ui.json';

/**
 * @param {object} [o]
 *   desc   the resolver's description ({ os, sessionType, desktop })
 *   ozone  the value of the --ozone-platform switch this process was started with ('' when none)
 *   env    for WAYLAND_DISPLAY: an X11 client that still has a Wayland compositor around it is under XWayland
 * @returns {{ ok: boolean, reason: ''|'wayland'|'no-session', through: 'forward'|'x11-shape'|'none', pointer: boolean, backdrop: boolean, area: 'bounds'|'workArea', xwayland: boolean, restart: boolean, cosmic: boolean }}
 *   ok        the cockpit may open here
 *   reason    why not
 *   through   how clicks pass through it
 *   pointer   the system says where the mouse is on the whole desktop (following the owner between monitors)
 *   backdrop  the screen may be looked at without the system asking the owner first
 *   area      what it covers: the whole monitor, or the monitor without the desktop's own bars
 *   restart   it cannot open in this process, and can once the app has started again with the cockpit chosen (startSwitches)
 *   cosmic    the desktop is COSMIC: "above the others" and the keys are asked of COSMIC itself (the cockpit's cosmic.ts)
 */
function cockpitWindowing({ desc = current(), ozone = '', env = process.env } = {}) {
  if (desc.os !== 'linux') {
    return { ok: true, reason: '', through: 'forward', pointer: true, backdrop: desc.os === 'windows', area: 'bounds', xwayland: false, restart: false, cosmic: false };
  }
  const session = desc.sessionType;
  const given = String(ozone || '').toLowerCase();
  const cosmic = /cosmic/i.test(String(desc.desktop || ''));
  const x11 = session === 'x11' || (session === 'wayland' && given === 'x11');
  if (!x11) {
    // A Wayland client because nothing said otherwise: started again with the cockpit chosen, the app is an X11 client.
    // One the owner started with a switch of their own (--ozone-platform=wayland) stays what they asked for.
    const wayland = session === 'wayland';
    return { ok: false, reason: wayland ? 'wayland' : 'no-session', through: 'none', pointer: false, backdrop: false, area: 'workArea', xwayland: false, restart: wayland && !given, cosmic };
  }
  // Under XWayland the X pointer goes stale over Wayland windows and an X11 screen grab shows XWayland windows only.
  const xwayland = session === 'wayland' || Boolean(env && env.WAYLAND_DISPLAY);
  // A bare window as large as the whole screen is taken for a full-screen one by GNOME's window manager, which then hides its
  // top bar: on Linux the cockpit keeps to the work area, as it does in its own Linux build.
  return { ok: true, reason: '', through: 'x11-shape', pointer: !xwayland, backdrop: !xwayland, area: 'workArea', xwayland, restart: false, cosmic };
}

/** The value of a switch the app was started with, from its own command line: `--name=value` or `--name value`. Null when it is not there. */
function switchGiven(argv, name) {
  const list = Array.isArray(argv) ? argv.map(String) : [];
  for (let i = 0; i < list.length; i++) {
    if (list[i] === `--${name}`) return i + 1 < list.length && !list[i + 1].startsWith('-') ? list[i + 1] : '';
    if (list[i].startsWith(`--${name}=`)) return list[i].slice(name.length + 3);
  }
  return null;
}

/**
 * The switches Chromium has to be started with for the cockpit, decided before `ready` (electron/main.js).
 *   Windows, macOS, the cockpit not chosen, or no graphical session: none.
 *   Linux, the cockpit chosen: a window that can be seen through (enable-transparent-visuals) and drawn without waiting for the
 *     screen (disable-gpu-vsync), as the cockpit's own Linux build starts.
 *   And on a Wayland session: ozone-platform=x11, so that the whole app is an X11 client under XWayland. Not when the owner
 *     started the app with an --ozone-platform switch of their own: that one stands, whatever it says.
 * @param {object} o  desc (the resolver's description), chosen (the cockpit is the chosen interface), argv (process.argv)
 * @returns {Array<[string, string]>}  [name, value]; value '' for a switch without one
 */
function cockpitStartSwitches({ desc = current(), chosen = false, argv = [] } = {}) {
  if (desc.os !== 'linux' || chosen !== true) return [];
  const session = desc.sessionType;
  if (session !== 'x11' && session !== 'wayland') return [];
  const out = [['enable-transparent-visuals', ''], ['disable-gpu-vsync', '']];
  if (session === 'wayland' && switchGiven(argv, 'ozone-platform') === null) out.unshift(['ozone-platform', 'x11']);
  return out;
}

/** Whether the cockpit is the chosen interface in this profile folder. */
function cockpitChosen(userDataDir, read = fs.readFileSync) {
  try { return JSON.parse(read(path.join(String(userDataDir), FILE_NAME), 'utf8')).on === true; } catch { return false; }
}

/** For electron/main.js, before `ready`: the profile's choice is read on Linux only, and nothing at all is done elsewhere. */
function startSwitches({ userDataDir, argv = process.argv, desc = current(), read = fs.readFileSync } = {}) {
  if (desc.os !== 'linux') return [];
  return cockpitStartSwitches({ desc, chosen: cockpitChosen(userDataDir, read), argv });
}

/**
 * How the app starts again for "Restart now" after the cockpit was chosen in a Wayland client (app.relaunch's options): the same
 * arguments, with the switch on the command line itself, where Chromium reads it before anything of the app runs; and from an
 * AppImage the image's own file, because the program inside it is gone once the image is closed. Empty where the app starts
 * again exactly as it was started.
 */
function restartOptions({ desc = current(), argv = process.argv, chosen = false, env = process.env } = {}) {
  if (desc.os !== 'linux') return {};
  const out = {};
  if (cockpitStartSwitches({ desc, chosen, argv }).some(([n]) => n === 'ozone-platform')) out.args = [...argv.slice(1).map(String), '--ozone-platform=x11'];
  if (env && env.APPIMAGE) { out.execPath = String(env.APPIMAGE); out.args = out.args || argv.slice(1).map(String); }
  return out;
}

/**
 * Chromium chooses X11 or Wayland before any of the app's own code runs, so a switch appended in main.js comes too late for it
 * (Electron's own account of its Wayland default says so). A start from the desktop's icon therefore starts the app once more,
 * with the switch on the command line: the options for app.relaunch, or null when this start is already as it should be. The
 * mark in the environment makes it happen once only: were the second start still without the switch, the app carries on as it
 * is and the cockpit's own check (isXWindow) closes the cockpit.
 */
const AGAIN = 'JARVIS_COCKPIT_X11';
function startAgain({ userDataDir, argv = process.argv, desc = current(), env = process.env, read = fs.readFileSync } = {}) {
  if (desc.os !== 'linux' || (env && env[AGAIN] === '1')) return null;
  const chosen = cockpitChosen(userDataDir, read);
  if (!cockpitStartSwitches({ desc, chosen, argv }).some(([n]) => n === 'ozone-platform')) return null;
  return restartOptions({ desc, argv, chosen, env });
}

/**
 * An X11 window's number is never this small: a client's numbers start at its own base, 0x200000 or above. A Wayland client's
 * windows are counted 1, 2, 3. So a process that was to be an X11 client and is not is noticed before its window takes every click.
 */
const isXWindow = (id) => Number.isInteger(id) && id >= 0x200000;

module.exports = {
  startAgain, AGAIN, cockpitWindowing, cockpitStartSwitches, cockpitChosen, startSwitches, restartOptions, switchGiven, isXWindow, FILE_NAME };

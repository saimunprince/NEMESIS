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
//                    windows. The cockpit would be a monitor-sized invisible window that takes every click, so it is not offered.
//                    Started with --ozone-platform=x11 the whole app is an X11 client under XWayland and the X11 way applies; what
//                    the compositor then does with "above the others" and with global keys is its own decision (COSMIC honours
//                    neither). Nothing here turns that switch on.
//
// Read from Electron's and the compositors' documentation and from the cockpit's own Linux run (COSMIC, XWayland, Electron 34);
// nothing of this was run on Linux with this app. docs/LINUX_SUPPORT.md, "The cockpit on Linux".

const { current } = require('./index');

/**
 * @param {object} [o]
 *   desc   the resolver's description ({ os, sessionType })
 *   ozone  the value of the --ozone-platform switch this process was started with ('' when none)
 *   env    for WAYLAND_DISPLAY: an X11 client that still has a Wayland compositor around it is under XWayland
 * @returns {{ ok: boolean, reason: ''|'wayland'|'no-session', through: 'forward'|'x11-shape'|'none', pointer: boolean, backdrop: boolean, area: 'bounds'|'workArea', xwayland: boolean }}
 *   ok        the cockpit may open here
 *   reason    why not
 *   through   how clicks pass through it
 *   pointer   the system says where the mouse is on the whole desktop (following the owner between monitors)
 *   backdrop  the screen may be looked at without the system asking the owner first
 *   area      what it covers: the whole monitor, or the monitor without the desktop's own bars
 */
function cockpitWindowing({ desc = current(), ozone = '', env = process.env } = {}) {
  if (desc.os !== 'linux') {
    return { ok: true, reason: '', through: 'forward', pointer: true, backdrop: desc.os === 'windows', area: 'bounds', xwayland: false };
  }
  const session = desc.sessionType;
  const x11 = session === 'x11' || (session === 'wayland' && String(ozone || '').toLowerCase() === 'x11');
  if (!x11) {
    return { ok: false, reason: session === 'wayland' ? 'wayland' : 'no-session', through: 'none', pointer: false, backdrop: false, area: 'workArea', xwayland: false };
  }
  // Under XWayland the X pointer goes stale over Wayland windows and an X11 screen grab shows XWayland windows only.
  const xwayland = session === 'wayland' || Boolean(env && env.WAYLAND_DISPLAY);
  // A bare window as large as the whole screen is taken for a full-screen one by GNOME's window manager, which then hides its
  // top bar: on Linux the cockpit keeps to the work area, as it does in its own Linux build.
  return { ok: true, reason: '', through: 'x11-shape', pointer: !xwayland, backdrop: !xwayland, area: 'workArea', xwayland };
}

module.exports = { cockpitWindowing };

"""Linux only: let python-xlib (under pyautogui) find the X cookie GNOME writes for XWayland.

Mutter's Xauthority file holds entries with an empty display number and the "any host" family
(65535). python-xlib only accepts an entry whose family, host name and display number all match
exactly, so `import pyautogui` fails with "Authorization required, but no authorization protocol
specified" on a stock Ubuntu Wayland session. Xlib itself treats an empty number and the wild
family as "matches every display"; this adds the same rule.

Some compositors (COSMIC on Pop!_OS) start XWayland with no cookie at all: no XAUTHORITY and no
~/.Xauthority. python-xlib then refuses to connect ("~/.Xauthority: No such file or directory")
where Xlib connects without a cookie; a missing file is read here as an empty one.

Call `patch()` before importing pyautogui. It does nothing on Windows and macOS, and nothing if
python-xlib is missing.
"""
from __future__ import annotations

import sys

FAMILY_WILD = 65535
_done = False


def best_auth(entries, family, address: bytes, num: bytes, types=(b"MIT-MAGIC-COOKIE-1",)):
    """(name, data) of the best entry, or None. An exact match wins over a wildcard one."""
    exact: dict = {}
    loose: dict = {}
    for efam, eaddr, enum, ename, edata in entries:
        number_ok = enum == num or enum == b""
        if not number_ok:
            continue
        if efam == family and eaddr == address and enum == num:
            exact.setdefault(ename, edata)
        elif efam == FAMILY_WILD or (efam == family and eaddr == address):
            loose.setdefault(ename, edata)
    for found in (exact, loose):
        for t in types:
            if t in found:
                return (t, found[t])
    return None


def patch() -> bool:
    """True when the rule was installed (or already was)."""
    global _done
    if _done:
        return True
    if not sys.platform.startswith("linux"):
        return False
    try:
        from Xlib import error, xauth
    except Exception:
        return False

    def get_best_auth(self, family, address, dispno, types=(b"MIT-MAGIC-COOKIE-1",)):
        addr = address.encode() if isinstance(address, str) else address
        hit = best_auth(self.entries, family, addr, str(dispno).encode(), types)
        if hit is None:
            raise error.XNoAuthError((family, address, dispno))
        return hit

    original_init = xauth.Xauthority.__init__

    def init(self, filename=None):
        try:
            original_init(self, filename)
        except error.XauthError:
            # No cookie file: connect without a cookie, as Xlib does (the server says if it needs one).
            self.entries = []

    xauth.Xauthority.__init__ = init
    xauth.Xauthority.get_best_auth = get_best_auth
    _done = True
    return True

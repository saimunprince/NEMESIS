#!/usr/bin/env python3
"""Linux: one full-screen screenshot through the desktop portal (Wayland and X11).

On Wayland no program may read the screen by itself: X11 grabs (Pillow's ImageGrab, pyautogui,
screenshot-desktop) return a black picture or only the XWayland windows. The desktop's own
portal (org.freedesktop.portal.Screenshot) is the supported way, and it needs nothing installed
beyond what every GNOME / KDE desktop has.

It runs on the SYSTEM Python (/usr/bin/python3), because PyGObject (`gi`) is part of the
desktop and is not in the bundled runtimes. Callers start it as a child process:

    /usr/bin/python3 portal_screenshot.py [--timeout 15]

One JSON line on stdout: {"ok": true, "path": "/home/me/Pictures/Screenshot.png"}
                     or: {"ok": false, "error": "..."}

The portal writes the picture into the user's Pictures folder; the caller reads it and deletes
it (`grab()` below does both).
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from urllib.parse import unquote, urlsplit

SYSTEM_PYTHON = "/usr/bin/python3"
PORTAL = "org.freedesktop.portal.Desktop"
PORTAL_PATH = "/org/freedesktop/portal/desktop"


def _capture(timeout: int) -> dict:
    try:
        import gi

        gi.require_version("Gio", "2.0")
        from gi.repository import Gio, GLib
    except Exception as err:  # PyGObject missing
        return {"ok": False, "error": f"PyGObject is not available ({err})"}
    try:
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    except Exception as err:
        return {"ok": False, "error": f"no session bus ({err})"}
    token = "jarvis%d" % GLib.random_int_range(1, 1 << 30)
    sender = bus.get_unique_name()[1:].replace(".", "_")
    request = f"{PORTAL_PATH}/request/{sender}/{token}"
    loop = GLib.MainLoop()
    out: dict = {"ok": False, "error": "the desktop did not answer in time"}

    def on_response(_conn, _sender, _path, _iface, _signal, params, _data):
        code, results = params.unpack()
        if code == 0 and results.get("uri"):
            out.clear()
            out.update(ok=True, path=unquote(urlsplit(results["uri"]).path))
        else:
            out["error"] = "the screenshot was refused" if code == 1 else f"the screenshot failed (code {code})"
        loop.quit()

    # Subscribe before the call: the answer can arrive before the call returns.
    bus.signal_subscribe(PORTAL, "org.freedesktop.portal.Request", "Response", request, None, Gio.DBusSignalFlags.NONE, on_response, None)
    try:
        bus.call_sync(
            PORTAL, PORTAL_PATH, "org.freedesktop.portal.Screenshot", "Screenshot",
            GLib.Variant("(sa{sv})", ("", {"interactive": GLib.Variant("b", False), "handle_token": GLib.Variant("s", token)})),
            None, Gio.DBusCallFlags.NONE, 5000, None,
        )
    except Exception as err:
        return {"ok": False, "error": f"the desktop has no screenshot portal ({err})"}
    GLib.timeout_add_seconds(max(1, timeout), loop.quit)
    loop.run()
    return out


def grab(timeout: int = 15, python: str = SYSTEM_PYTHON) -> bytes:
    """The screenshot as PNG bytes. Runs this file on the system Python; the portal's file is removed.
    Raises RuntimeError with a plain reason when it cannot be taken."""
    if not sys.platform.startswith("linux"):
        raise RuntimeError("portal screenshots are for Linux")
    if not os.path.exists(python):
        raise RuntimeError(f"{python} not found")
    env = {k: v for k, v in os.environ.items() if k not in ("PYTHONHOME", "PYTHONPATH", "VIRTUAL_ENV", "__PYVENV_LAUNCHER__")}
    try:
        done = subprocess.run(  # noqa: S603 - fixed interpreter and this file
            [python, "-I", os.path.abspath(__file__), "--timeout", str(int(timeout))],
            capture_output=True, text=True, timeout=timeout + 10, env=env, stdin=subprocess.DEVNULL,
        )
    except (OSError, subprocess.TimeoutExpired) as err:
        raise RuntimeError(f"screenshot helper did not run ({err})") from err
    try:
        answer = json.loads((done.stdout or "").strip().splitlines()[-1])
    except (ValueError, IndexError):
        raise RuntimeError((done.stderr or "screenshot helper gave no answer").strip()[-300:]) from None
    if not answer.get("ok"):
        raise RuntimeError(str(answer.get("error") or "screenshot failed"))
    path = str(answer.get("path") or "")
    try:
        with open(path, "rb") as handle:
            return handle.read()
    except OSError as err:
        raise RuntimeError(f"screenshot file could not be read ({err})") from err
    finally:
        try:
            os.remove(path)
        except OSError:
            pass  # the portal's temp file is already gone or locked; the bytes were read (or the read error is raised)


def main(argv: list[str]) -> int:
    timeout = 15
    if "--timeout" in argv:
        try:
            timeout = int(argv[argv.index("--timeout") + 1])
        except (ValueError, IndexError):
            pass  # missing or non-numeric value: keep the 15 s default
    answer = _capture(timeout)
    print(json.dumps(answer))
    return 0 if answer.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

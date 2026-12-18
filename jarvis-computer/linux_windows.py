#!/usr/bin/env python3
"""Linux: the open windows and the focused one, through the accessibility service (AT-SPI).

A Wayland desktop gives no program the window list (xprop / wmctrl see only XWayland windows),
but the accessibility bus that screen readers use lists every app's windows on Wayland and X11
alike. Runs on the SYSTEM Python (/usr/bin/python3): PyGObject and the Atspi typelib belong to
the desktop, not to the bundled runtimes.

    /usr/bin/python3 linux_windows.py

One JSON line: {"ok": true, "windows": [{"title", "processName", "pid", "active", "minimized", "x", "y", "width", "height"}, …]}
           or: {"ok": false, "error": "..."}
"""
from __future__ import annotations

import json
import sys

# The desktop's own surfaces: not windows a person would name.
SHELL_APPS = {"gnome-shell", "gjs", "plasmashell", "xdg-desktop-portal-gnome", "xdg-desktop-portal-gtk", "ibus-extension-gtk3", "mutter-x11-frames"}
WINDOW_ROLES = {"frame", "window", "dialog", "file chooser", "alert"}


def list_windows() -> dict:
    try:
        import gi

        gi.require_version("Atspi", "2.0")
        from gi.repository import Atspi
    except Exception as err:
        return {"ok": False, "error": f"the accessibility library is not available ({err})"}
    windows = []
    try:
        desktop = Atspi.get_desktop(0)
        count = desktop.get_child_count()
    except Exception as err:
        return {"ok": False, "error": f"the accessibility service did not answer ({err})"}
    for i in range(count):
        try:
            app = desktop.get_child_at_index(i)
            name = (app.get_name() or "") if app is not None else ""
            if app is None or name in SHELL_APPS:
                continue
            pid = app.get_process_id()
            for j in range(app.get_child_count()):
                window = app.get_child_at_index(j)
                if window is None or window.get_role_name() not in WINDOW_ROLES:
                    continue
                title = window.get_name() or ""
                states = window.get_state_set()
                if not title and not states.contains(Atspi.StateType.ACTIVE):
                    continue  # popups and tooltips
                box = window.get_extents(Atspi.CoordType.SCREEN)
                iconified = getattr(Atspi.StateType, "ICONIFIED", None)
                windows.append({
                    "title": title, "processName": name, "pid": pid,
                    "active": bool(states.contains(Atspi.StateType.ACTIVE) and states.contains(Atspi.StateType.SHOWING)),
                    # Minimized: not in any screenshot (computer control's privacy check skips it).
                    "minimized": bool(iconified is not None and states.contains(iconified)),
                    "x": box.x, "y": box.y, "width": box.width, "height": box.height,
                })
        except Exception:
            continue  # an app that went away or does not answer
    return {"ok": True, "windows": windows}


def focused(windows: list) -> dict | None:
    active = [w for w in windows if w.get("active")]
    return next((w for w in active if w.get("title")), active[0] if active else None)


def watch(interval: float) -> int:
    """`--watch SECONDS`: one JSON line {"app", "title", "pid"} each time the focused window changes.
    Ends when stdin closes (the app that started it is gone), so it never outlives Jarvis."""
    import select
    import time

    last = None
    failures = 0
    while True:
        answer = list_windows()
        if not answer.get("ok"):
            failures += 1
            if failures >= 3:
                print(json.dumps(answer), flush=True)
                return 1
        else:
            failures = 0
            window = focused(answer["windows"])
            now = (window["processName"], window["title"], window["pid"]) if window else None
            if now and now != last:
                last = now
                print(json.dumps({"app": now[0], "title": now[1], "pid": now[2]}), flush=True)
        # Sleep, but notice stdin closing at once.
        deadline = time.monotonic() + interval
        while time.monotonic() < deadline:
            try:
                ready, _, _ = select.select([sys.stdin], [], [], max(0.0, deadline - time.monotonic()))
            except (OSError, ValueError):
                return 0
            if ready and not sys.stdin.buffer.read1(4096):
                return 0


if __name__ == "__main__":
    if "--watch" in sys.argv:
        try:
            seconds = float(sys.argv[sys.argv.index("--watch") + 1])
        except (ValueError, IndexError):
            seconds = 2.0
        try:
            sys.exit(watch(min(60.0, max(0.5, seconds))))
        except (KeyboardInterrupt, BrokenPipeError):
            sys.exit(0)
    answer = list_windows()
    print(json.dumps(answer))
    sys.exit(0 if answer.get("ok") else 1)

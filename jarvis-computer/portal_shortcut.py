"""A global hold-to-talk shortcut on Wayland, through the desktop's GlobalShortcuts portal.

Runs on the system Python (PyGObject), like the other portal helpers:

    /usr/bin/python3 -I portal_shortcut.py --trigger "CTRL+space" [--parent-pid N]

It speaks the protocol of the Windows push-to-talk helper (electron/services/push-to-talk.js), so
the gesture logic there is used unchanged. One JSON object per line on stdout:

    {"ev": "ready", "ok": 1, "delay": 250, "interval": 33}     the shortcut is bound
    {"ev": "ready", "ok": 0, "error": 1, "why": "..."}         it could not be bound
    {"ev": "hk"}                                               the key is down (repeats while held)
    {"ev": "up"}                                               the key was let go (a real release)

Windows reports a held key through keyboard auto-repeat. The portal reports a real press
(`Activated`) and release (`Deactivated`), so this helper turns a hold into the same stream: one
"hk" at the press, then one every `interval` ms after `delay` ms, until the release.

The desktop decides the final keys: GNOME shows its own dialog the first time and the user may
change them there. "quit" on stdin, a closed stdin, or the parent process ending stops the helper.
"""

from __future__ import annotations

import json
import os
import sys

PORTAL = "org.freedesktop.portal.Desktop"
PORTAL_PATH = "/org/freedesktop/portal/desktop"
SHORTCUTS = "org.freedesktop.portal.GlobalShortcuts"
SHORTCUT_ID = "jarvis-push-to-talk"
DELAY_MS = 250
INTERVAL_MS = 33
# How long the user gets to answer the desktop's dialog.
CONSENT_TIMEOUT_S = 120
ERROR_REGISTER = 1


def say(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def main(argv: list) -> int:
    trigger = ""
    parent = 0
    if "--trigger" in argv:
        try:
            trigger = argv[argv.index("--trigger") + 1]
        except IndexError:
            pass  # no value: the desktop picks the keys
    if "--parent-pid" in argv:
        try:
            parent = int(argv[argv.index("--parent-pid") + 1])
        except (IndexError, ValueError):
            pass  # not watched
    try:
        import gi

        gi.require_version("Gio", "2.0")
        from gi.repository import Gio, GLib

        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    except Exception as err:  # noqa: BLE001 - PyGObject or the session bus is missing
        say({"ev": "ready", "ok": 0, "error": ERROR_REGISTER, "why": f"PyGObject or the session bus is not available ({err})"})
        return 1

    loop = GLib.MainLoop()
    sender = bus.get_unique_name()[1:].replace(".", "_")
    state = {"n": 0, "session": "", "repeat": 0, "ready": False}
    v = GLib.Variant

    def token() -> str:
        state["n"] += 1
        return "jarvis%d_%d" % (os.getpid(), state["n"])

    def request(method: str, signature: str, args: tuple, options: dict, timeout: int) -> dict:
        tok = token()
        path = f"{PORTAL_PATH}/request/{sender}/{tok}"
        inner = GLib.MainLoop()
        out = {"code": None, "results": {}}

        def on_response(_c, _s, _p, _i, _sig, params, _d):
            out["code"], out["results"] = params.unpack()
            inner.quit()

        sub = bus.signal_subscribe(PORTAL, "org.freedesktop.portal.Request", "Response", path, None, Gio.DBusSignalFlags.NONE, on_response, None)
        try:
            bus.call_sync(PORTAL, PORTAL_PATH, SHORTCUTS, method, v(signature, args + (dict(options, handle_token=v("s", tok)),)), None, Gio.DBusCallFlags.NONE, 5000, None)
            timer = GLib.timeout_add_seconds(max(1, timeout), inner.quit)
            inner.run()
            if out["code"] is None:
                raise RuntimeError(f"the desktop did not answer {method} in time")
            GLib.source_remove(timer)
        finally:
            bus.signal_unsubscribe(sub)
        if out["code"] != 0:
            raise RuntimeError("the shortcut was not allowed" if out["code"] == 1 else f"{method} failed (code {out['code']})")
        return out["results"]

    def stop_repeat() -> None:
        if state["repeat"]:
            GLib.source_remove(state["repeat"])
            state["repeat"] = 0

    def on_activated(_c, _s, _p, _i, _sig, params, _d):
        session, shortcut = params.unpack()[0], params.unpack()[1]
        if session != state["session"] or shortcut != SHORTCUT_ID:
            return
        stop_repeat()
        say({"ev": "hk"})

        def tick() -> bool:
            say({"ev": "hk"})
            return True

        def first() -> bool:
            say({"ev": "hk"})
            state["repeat"] = GLib.timeout_add(INTERVAL_MS, tick)
            return False

        state["repeat"] = GLib.timeout_add(DELAY_MS, first)

    def on_deactivated(_c, _s, _p, _i, _sig, params, _d):
        if params.unpack()[0] == state["session"] and params.unpack()[1] == SHORTCUT_ID:
            stop_repeat()
            say({"ev": "up"})

    try:
        made = request("CreateSession", "(a{sv})", (), {"session_handle_token": v("s", token())}, 10)
        state["session"] = str(made["session_handle"])
        bus.signal_subscribe(PORTAL, SHORTCUTS, "Activated", PORTAL_PATH, None, Gio.DBusSignalFlags.NONE, on_activated, None)
        bus.signal_subscribe(PORTAL, SHORTCUTS, "Deactivated", PORTAL_PATH, None, Gio.DBusSignalFlags.NONE, on_deactivated, None)
        spec = {"description": v("s", "Jarvis: hold to talk")}
        if trigger:
            spec["preferred_trigger"] = v("s", trigger)
        bound = request("BindShortcuts", "(oa(sa{sv})sa{sv})", (state["session"], [(SHORTCUT_ID, spec)], ""), {}, CONSENT_TIMEOUT_S)
        if not any(item[0] == SHORTCUT_ID for item in bound.get("shortcuts", [])):
            raise RuntimeError("the desktop bound no shortcut")
    except Exception as err:  # noqa: BLE001 - reported as the reason
        say({"ev": "ready", "ok": 0, "error": ERROR_REGISTER, "why": str(err)[:300]})
        return 1
    say({"ev": "ready", "ok": 1, "delay": DELAY_MS, "interval": INTERVAL_MS})

    def on_stdin(channel, condition) -> bool:
        if condition & (GLib.IO_HUP | GLib.IO_ERR):
            loop.quit()
            return False
        line = channel.readline()
        if not line or line.strip() == "quit":
            loop.quit()
            return False
        return True

    GLib.io_add_watch(GLib.IOChannel.unix_new(sys.stdin.fileno()), GLib.PRIORITY_DEFAULT, GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR, on_stdin)
    if parent > 0:
        def parent_alive() -> bool:
            try:
                os.kill(parent, 0)
            except OSError:
                loop.quit()
                return False
            return True

        GLib.timeout_add_seconds(2, parent_alive)
    loop.run()
    stop_repeat()
    try:
        bus.call_sync(PORTAL, state["session"], "org.freedesktop.portal.Session", "Close", None, None, Gio.DBusCallFlags.NONE, 2000, None)
    except Exception:  # noqa: BLE001 - the session ends with the process anyway
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

"""Mouse and keyboard input on a Wayland session, through the desktop's RemoteDesktop portal.

Wayland has no client-side input injection: pyautogui's XTEST events reach XWayland windows only.
`org.freedesktop.portal.RemoteDesktop` is the supported way in on GNOME and KDE. The desktop asks
the user once; the answer is kept as a restore token, so later sessions start without a dialog.

Like `portal_screenshot.py`, the D-Bus side runs on the system Python (PyGObject does not install
into the runtime's venv without build tools). This file is both:

  helper   `/usr/bin/python3 -I portal_input.py --serve [--token-file PATH]`
           One JSON object per line on stdin, one answer per line on stdout.
           First line out: {"ready": true, "streams": [{"node", "x", "y", "width", "height"}]}
                       or  {"ready": false, "error": "..."}
           Commands: {"op": "move", "x", "y"}            absolute, in desktop pixels
                     {"op": "button", "button": "left|middle|right", "down": bool}
                     {"op": "scroll", "dx", "dy"}         wheel notches; dy > 0 scrolls up
                     {"op": "key", "keysym": int, "down": bool}
                     {"op": "ping"}
           Each is answered {"ok": true} or {"ok": false, "error": "..."}.
  client   `PortalSession` (any Python): starts the helper and sends commands.

Absolute pointer motion is relative to a ScreenCast stream, so the session also selects the
monitors as a ScreenCast source; no frames are read from it.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
from typing import Any, Dict, List, Optional

SYSTEM_PYTHON = "/usr/bin/python3"
PORTAL = "org.freedesktop.portal.Desktop"
PORTAL_PATH = "/org/freedesktop/portal/desktop"
REMOTE = "org.freedesktop.portal.RemoteDesktop"
SCREENCAST = "org.freedesktop.portal.ScreenCast"

# evdev button codes (linux/input-event-codes.h)
BUTTONS = {"left": 0x110, "right": 0x111, "middle": 0x112}
DEVICE_KEYBOARD, DEVICE_POINTER = 1, 2
SOURCE_MONITOR = 1
PERSIST_UNTIL_REVOKED = 2
# How long the user gets to answer the desktop's question.
CONSENT_TIMEOUT_S = 120


def default_token_file() -> str:
    base = os.environ.get("XDG_STATE_HOME") or os.path.join(os.path.expanduser("~"), ".local", "state")
    return os.path.join(base, "jarvis", "remote-desktop.token")


# ── helper (system Python) ──────────────────────────────────────────────────


class _Portal:
    """One RemoteDesktop session. Every method is synchronous."""

    def __init__(self) -> None:
        import gi

        gi.require_version("Gio", "2.0")
        from gi.repository import Gio, GLib

        self.Gio, self.GLib = Gio, GLib
        self.bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        self.sender = self.bus.get_unique_name()[1:].replace(".", "_")
        self.session = ""
        self.streams: List[Dict[str, int]] = []
        self._n = 0

    def _token(self) -> str:
        self._n += 1
        return "jarvis%d_%d" % (os.getpid(), self._n)

    def _request(self, iface: str, method: str, signature: str, args: tuple, options: Dict[str, Any], timeout: int) -> Dict[str, Any]:
        """Call a portal method that answers through a Request object; return its results."""
        GLib, Gio = self.GLib, self.Gio
        token = self._token()
        path = f"{PORTAL_PATH}/request/{self.sender}/{token}"
        loop = GLib.MainLoop()
        out: Dict[str, Any] = {"code": None, "results": {}}

        def on_response(_c, _s, _p, _i, _sig, params, _d):
            out["code"], out["results"] = params.unpack()
            loop.quit()

        # Subscribe before the call: the answer can arrive before the call returns.
        sub = self.bus.signal_subscribe(PORTAL, "org.freedesktop.portal.Request", "Response", path, None, Gio.DBusSignalFlags.NONE, on_response, None)
        try:
            options = dict(options, handle_token=GLib.Variant("s", token))
            self.bus.call_sync(PORTAL, PORTAL_PATH, iface, method, GLib.Variant(signature, args + (options,)), None, Gio.DBusCallFlags.NONE, 5000, None)
            timer = GLib.timeout_add_seconds(max(1, timeout), loop.quit)
            loop.run()
            if out["code"] is None:
                raise RuntimeError(f"the desktop did not answer {method} in time")
            GLib.source_remove(timer)
        finally:
            self.bus.signal_unsubscribe(sub)
        if out["code"] == 1:
            raise PermissionError("remote control was not allowed")
        if out["code"] != 0:
            raise RuntimeError(f"{method} failed (code {out['code']})")
        return out["results"]

    def start(self, restore_token: str) -> str:
        """Open the session. Returns the new restore token ('' when the desktop gave none)."""
        GLib = self.GLib
        v = GLib.Variant
        made = self._request(REMOTE, "CreateSession", "(a{sv})", (), {"session_handle_token": v("s", self._token())}, 10)
        self.session = str(made["session_handle"])
        devices: Dict[str, Any] = {"types": v("u", DEVICE_KEYBOARD | DEVICE_POINTER), "persist_mode": v("u", PERSIST_UNTIL_REVOKED)}
        if restore_token:
            devices["restore_token"] = v("s", restore_token)
        self._request(REMOTE, "SelectDevices", "(oa{sv})", (self.session,), devices, 10)
        self._request(SCREENCAST, "SelectSources", "(oa{sv})", (self.session,), {"types": v("u", SOURCE_MONITOR), "multiple": v("b", True)}, 10)
        started = self._request(REMOTE, "Start", "(osa{sv})", (self.session, ""), {}, CONSENT_TIMEOUT_S)
        if not int(started.get("devices", 0)) & DEVICE_POINTER:
            raise PermissionError("the desktop did not grant pointer control")
        self.streams = []
        for node, props in started.get("streams", []):
            pos = props.get("position", (0, 0))
            size = props.get("size", (0, 0))
            self.streams.append({"node": int(node), "x": int(pos[0]), "y": int(pos[1]), "width": int(size[0]), "height": int(size[1])})
        if not self.streams:
            raise RuntimeError("the desktop shared no screen, so the pointer cannot be placed")
        return str(started.get("restore_token") or "")

    def _notify(self, method: str, signature: str, args: tuple) -> None:
        self.bus.call_sync(PORTAL, PORTAL_PATH, REMOTE, method, self.GLib.Variant(signature, (self.session, {}) + args), None, self.Gio.DBusCallFlags.NONE, 3000, None)

    def stream_for(self, x: float, y: float) -> Dict[str, int]:
        for s in self.streams:
            if s["x"] <= x < s["x"] + s["width"] and s["y"] <= y < s["y"] + s["height"]:
                return s
        return self.streams[0]

    def move(self, x: float, y: float) -> None:
        s = self.stream_for(x, y)
        lx = min(max(0.0, x - s["x"]), max(0, s["width"] - 1))
        ly = min(max(0.0, y - s["y"]), max(0, s["height"] - 1))
        self._notify("NotifyPointerMotionAbsolute", "(oa{sv}udd)", (s["node"], float(lx), float(ly)))

    def button(self, name: str, down: bool) -> None:
        if name not in BUTTONS:
            raise ValueError(f"unknown button {name!r}")
        self._notify("NotifyPointerButton", "(oa{sv}iu)", (BUTTONS[name], 1 if down else 0))

    def scroll(self, dx: int, dy: int) -> None:
        # Portal axis 0 is vertical, 1 horizontal; positive steps scroll down / right.
        if dy:
            self._notify("NotifyPointerAxisDiscrete", "(oa{sv}ui)", (0, -int(dy)))
        if dx:
            self._notify("NotifyPointerAxisDiscrete", "(oa{sv}ui)", (1, int(dx)))

    def key(self, keysym: int, down: bool) -> None:
        self._notify("NotifyKeyboardKeysym", "(oa{sv}iu)", (int(keysym), 1 if down else 0))

    def close(self) -> None:
        if not self.session:
            return
        try:
            self.bus.call_sync(PORTAL, self.session, "org.freedesktop.portal.Session", "Close", None, None, self.Gio.DBusCallFlags.NONE, 2000, None)
        except Exception:  # noqa: BLE001 - the session is gone with the process anyway
            pass
        self.session = ""


def _read_token(path: str) -> str:
    try:
        with open(path, "r", encoding="utf-8") as handle:
            return handle.read().strip()
    except OSError:
        return ""


def _write_token(path: str, token: str) -> None:
    try:
        os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(token)
    except OSError:
        pass  # not kept: the desktop asks again next time


def _say(obj: Dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def serve(token_file: str) -> int:
    try:
        portal = _Portal()
    except Exception as err:  # noqa: BLE001 - PyGObject or the session bus is missing
        _say({"ready": False, "error": f"PyGObject or the session bus is not available ({err})"})
        return 1
    try:
        token = portal.start(_read_token(token_file))
    except PermissionError as err:
        _say({"ready": False, "error": str(err), "denied": True})
        return 1
    except Exception as err:  # noqa: BLE001 - reported as the reason
        _say({"ready": False, "error": f"the desktop's remote-control portal could not be used ({err})"})
        return 1
    if token:
        _write_token(token_file, token)
    _say({"ready": True, "streams": portal.streams})
    try:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                cmd = json.loads(line)
                op = cmd.get("op")
                if op == "move":
                    portal.move(float(cmd["x"]), float(cmd["y"]))
                elif op == "button":
                    portal.button(str(cmd["button"]), bool(cmd["down"]))
                elif op == "scroll":
                    portal.scroll(int(cmd.get("dx", 0)), int(cmd.get("dy", 0)))
                elif op == "key":
                    portal.key(int(cmd["keysym"]), bool(cmd["down"]))
                elif op != "ping":
                    raise ValueError(f"unknown op {op!r}")
                _say({"ok": True})
            except Exception as err:  # noqa: BLE001 - one bad command must not end the session
                _say({"ok": False, "error": str(err)[:300]})
    finally:
        portal.close()
    return 0


# ── client (any Python) ─────────────────────────────────────────────────────


class PortalError(RuntimeError):
    """The portal session could not be opened, or a command failed."""


class PortalSession:
    """Starts the helper on first use and sends it commands. Thread-safe."""

    def __init__(self, python: str = SYSTEM_PYTHON, token_file: Optional[str] = None, spawn: Any = None) -> None:
        self._python = python
        self._token_file = token_file or default_token_file()
        self._spawn = spawn or self._spawn_helper
        self._proc: Any = None
        self._lock = threading.Lock()
        self.streams: List[Dict[str, int]] = []

    def _spawn_helper(self) -> Any:
        if not os.path.exists(self._python):
            raise PortalError(f"{self._python} not found")
        env = {k: v for k, v in os.environ.items() if k not in ("PYTHONHOME", "PYTHONPATH", "VIRTUAL_ENV", "__PYVENV_LAUNCHER__")}
        return subprocess.Popen(  # noqa: S603 - fixed interpreter and this file
            [self._python, "-I", os.path.abspath(__file__), "--serve", "--token-file", self._token_file],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, bufsize=1, env=env,
        )

    def _read(self) -> Dict[str, Any]:
        line = self._proc.stdout.readline()
        if not line:
            raise PortalError("the input helper stopped")
        try:
            return json.loads(line)
        except ValueError:
            raise PortalError("the input helper gave an unreadable answer") from None

    def start(self) -> None:
        """Open the session (the desktop may ask the user). Raises PortalError with a plain reason."""
        with self._lock:
            self._start_locked()

    def _start_locked(self) -> None:
        if self._proc is not None and self._proc.poll() is None:
            return
        try:
            self._proc = self._spawn()
        except OSError as err:
            raise PortalError(f"the input helper did not start ({err})") from err
        hello = self._read()
        if not hello.get("ready"):
            self._stop_locked()
            raise PortalError(str(hello.get("error") or "remote control is not available"))
        self.streams = list(hello.get("streams") or [])

    def send(self, **cmd: Any) -> None:
        with self._lock:
            self._start_locked()
            try:
                self._proc.stdin.write(json.dumps(cmd) + "\n")
                self._proc.stdin.flush()
            except (OSError, ValueError) as err:
                self._stop_locked()
                raise PortalError(f"the input helper stopped ({err})") from err
            answer = self._read()
            if not answer.get("ok"):
                raise PortalError(str(answer.get("error") or "the input was refused"))

    def size(self) -> tuple:
        """The desktop's size in pixels, from the shared screens ((0, 0) before start)."""
        if not self.streams:
            return (0, 0)
        return (max(s["x"] + s["width"] for s in self.streams), max(s["y"] + s["height"] for s in self.streams))

    def _stop_locked(self) -> None:
        proc, self._proc = self._proc, None
        if proc is None:
            return
        try:
            proc.stdin.close()
        except Exception:  # noqa: BLE001 - already closed
            pass
        try:
            proc.wait(timeout=3)
        except Exception:  # noqa: BLE001 - did not leave on its own
            try:
                proc.kill()
            except Exception:  # noqa: BLE001 - already gone
                pass

    def close(self) -> None:
        with self._lock:
            self._stop_locked()


def main(argv: List[str]) -> int:
    if "--serve" not in argv:
        print("usage: portal_input.py --serve [--token-file PATH]", file=sys.stderr)
        return 2
    token_file = default_token_file()
    if "--token-file" in argv:
        try:
            token_file = argv[argv.index("--token-file") + 1]
        except IndexError:
            pass  # no value given: keep the default path
    return serve(token_file)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

"""The window tools (windows_tools.py) on the COSMIC desktop.

COSMIC has no Activities overview, and GNOME's window keys mean something else there (Super+H and
Super+Up go to the window beside this one). It does tell a program about every window and takes
requests for them over its own Wayland protocols, so the windows are read and moved there and no key
is pressed. The same protocols as the cockpit's (src/cockpit/shell/cosmic.ts).
"""

from __future__ import annotations

import os
import socket
import struct
import zlib
from typing import Any, Callable

from jarvis_voice import desktop
from jarvis_voice.linux_hands import DeskError
from jarvis_voice.linux_windows import EMPTY, SPACES_UNKNOWN, LinuxBackend
from jarvis_voice.windows_tools import Monitor, RawWindow

TIMEOUT_S = 2.0
COCKPIT = "Cockpit overlay"   # Jarvis' own see-through layer over the screen: not a window to switch to or close
# zcosmic_toplevel_manager_v1's requests
CLOSE, ACTIVATE, MAXIMISE, UNMAXIMISE, MINIMISE, UNMINIMISE = 1, 2, 3, 4, 5, 6
MAXIMISED, MINIMISED, ACTIVATED = 0, 1, 2   # zcosmic_toplevel_handle_v1's states


def on_cosmic() -> bool:
    return "COSMIC" in (os.environ.get("XDG_CURRENT_DESKTOP") or "").upper()


def wire(obj: int, op: int, *args: int | str) -> bytes:
    """One Wayland message: the object, the request's number and its arguments."""
    body = b""
    for arg in args:
        if isinstance(arg, int):
            body += struct.pack("=I", arg)
        else:
            text = arg.encode() + b"\0"
            body += struct.pack("=I", len(text)) + text + b"\0" * (-len(text) % 4)
    return struct.pack("=II", obj, (8 + len(body)) << 16 | op) + body


def _text(body: bytes, at: int = 0) -> str:
    size = struct.unpack_from("=I", body, at)[0]
    return body[at + 4:at + 3 + size].decode("utf-8", "replace")


def ask(wanted: int = 0, *requests: int) -> list[dict[str, Any]]:
    """Every open window as COSMIC has it now: id, title, app, states. With `wanted`, that window is sent
    `requests` first (and the list is from before them). Raises DeskError."""
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
            sock.settimeout(TIMEOUT_S)
            sock.connect(os.path.join(os.environ.get("XDG_RUNTIME_DIR") or "", os.environ.get("WAYLAND_DISPLAY") or "wayland-0"))
            return _talk(sock, wanted, requests)
    except (OSError, struct.error) as error:
        raise DeskError(f"COSMIC did not answer about its windows ({error})") from error


def _talk(sock: socket.socket, wanted: int, requests: tuple[int, ...]) -> list[dict[str, Any]]:
    got, last = b"", 2
    offered: dict[str, tuple[int, int]] = {}
    wins: dict[int, dict[str, Any]] = {}      # by the window's handle
    states: dict[int, dict[str, Any]] = {}    # the same windows, by COSMIC's own handle

    def new() -> int:
        nonlocal last
        last += 1
        return last

    def bind(name: str, version: int) -> int:
        number, most = offered.get(name, (0, 0))
        if most < version:
            raise OSError(f"it has no {name}")
        made = new()
        sock.sendall(wire(2, 0, number, name, version, made))
        return made

    def sync() -> int:
        made = new()
        sock.sendall(wire(1, 0, made))
        return made

    sock.sendall(wire(1, 1, 2))
    round_, stage = sync(), 0
    listing = info = manager = seat = 0
    while True:
        while len(got) < 8 or len(got) < struct.unpack_from("=I", got, 4)[0] >> 16:
            more = sock.recv(65536)
            if not more:
                raise OSError("it closed the connection")
            got += more
        obj, head = struct.unpack_from("=II", got)
        size, op = head >> 16, head & 0xFFFF
        if size < 8:
            raise OSError("not a Wayland message")
        body, got = got[8:size], got[size:]
        if obj == 1 and op == 0:
            raise OSError("it refused a request: " + _text(body, 8))
        if obj == 2 and op == 0:
            offered[_text(body, 4)] = (struct.unpack_from("=I", body)[0], struct.unpack_from("=I", body, len(body) - 4)[0])
        elif listing and obj == listing and op == 0:
            handle, state = struct.unpack("=I", body)[0], new()
            wins[handle] = states[state] = {"id": 0, "title": "", "app": "", "states": None, "handle": state}
            sock.sendall(wire(info, 1, state, handle))
        elif obj in wins:
            if op == 0:   # it closed just now
                states.pop(wins.pop(obj)["handle"])
            elif op == 2:
                wins[obj]["title"] = _text(body)
            elif op == 3:
                wins[obj]["app"] = _text(body)
            elif op == 4:   # COSMIC's own name for the window: the same on every connection, never used again
                wins[obj]["id"] = zlib.crc32(_text(body).encode()) or 1
        elif obj in states and op == 8:
            states[obj]["states"] = struct.unpack(f"={len(body) // 4 - 1}I", body[4:])
        elif obj == round_:
            stage += 1
            if stage == 1:
                seat, manager = bind("wl_seat", 1), bind("zcosmic_toplevel_manager_v1", 1)
                info, listing = bind("zcosmic_toplevel_info_v1", 2), bind("ext_foreign_toplevel_list_v1", 1)
                round_ = sync()
        # Every window is known after the second answer; what state each is in follows a moment later.
        if stage == 2 and all(w["states"] is not None for w in wins.values()):
            target = next((w["handle"] for w in wins.values() if w["id"] == wanted), 0)
            if not requests or not target:
                return list(wins.values())
            for request in requests:
                sock.sendall(wire(manager, request, target, *([seat] if request == ACTIVATE else [])))
            round_, stage = sync(), 3
        elif stage == 4:
            return list(wins.values())   # it has taken the requests


class CosmicBackend(LinuxBackend):
    """windows_tools.Backend on COSMIC. Starting an app and the screens are as on every Linux desktop."""

    def __init__(self, *args: Any, ask: Callable[..., list[dict[str, Any]]] = ask, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._ask = ask

    def _all(self) -> list[dict[str, Any]]:
        return [w for w in self._ask() if w["title"] != COCKPIT]

    def windows(self) -> list[RawWindow]:
        out = []
        for w in self._all():
            app = w["app"]
            # "org.keepassxc.KeePassXC": a password manager is known by its plain name.
            exe = next((part for part in app.split(".") if desktop.is_private("", part)), app)
            out.append(RawWindow(hwnd=w["id"], title=w["title"], pid=0, exe=exe, app=self._pretty(app), frame=EMPTY, outer=EMPTY,
                                 minimised=MINIMISED in w["states"], maximised=MAXIMISED in w["states"], monitor=None))
        return out

    def monitors(self) -> list[Monitor]:
        return []   # where a window is, is not read here; the hands' screens would open the screen sharing question

    def _pretty(self, app: str) -> str:
        """By the launcher entry of that very name first: a web app's entry starts google-chrome too."""
        entries = self._apps.apps() if self._apps is not None else []
        return next((e.name for e in entries if os.path.basename(e.target) == app + ".desktop"), None) or super()._pretty(app)

    def workspace_note(self) -> str:
        return SPACES_UNKNOWN

    def foreground(self) -> int:
        return next((w["id"] for w in self._ask() if ACTIVATED in w["states"]), 0)

    def exists(self, hwnd: int) -> bool:
        return any(w["id"] == hwnd for w in self._ask())

    def _send(self, hwnd: int, *requests: int) -> bool:
        return any(w["id"] == hwnd for w in self._ask(hwnd, *requests))

    def bring_to_front(self, hwnd: int, firm: bool) -> bool:
        return self._send(hwnd, ACTIVATE)

    def show(self, hwnd: int, how: str) -> bool:
        if how == "restore":
            small = any(w["id"] == hwnd and MINIMISED in w["states"] for w in self._ask())
            return self._send(hwnd, UNMINIMISE if small else UNMAXIMISE)
        return self._send(hwnd, *{"minimise": (MINIMISE,), "maximise": (ACTIVATE, MAXIMISE)}[how])

    def snap(self, hwnd: int, layout: str) -> bool:
        if layout != "fill":
            raise DeskError("on COSMIC only the layout fill works, not the halves")
        return self.show(hwnd, "maximise")

    def post_close(self, hwnd: int) -> bool:
        return self._send(hwnd, CLOSE)

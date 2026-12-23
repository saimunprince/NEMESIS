"""The screen hands' helper on a Linux Wayland desktop: live frames, input and controls by name.

Runs on the SYSTEM Python (`/usr/bin/python3 -I linux_screen_helper.py --serve`), because PyGObject,
GStreamer and AT-SPI come with the desktop and do not install into the engine's runtime. It imports
nothing of jarvis_voice. The engine's side is `linux_hands.py`.

One RemoteDesktop portal session with the monitors as its ScreenCast source:

  - frames   every monitor is a PipeWire stream, read by GStreamer while the session lives; the
             newest frame of each is kept in memory. A look costs no new process, no file in the
             user's Pictures and no wait: the picture is the screen as it is now (the desktop sends a
             frame whenever something changes on it).
  - input    NotifyPointerMotionAbsolute / Button / AxisDiscrete / KeyboardKeysym.
  - closing  the user can end the sharing from the desktop's own indicator at any time. The
             session's Closed signal ends this helper with {"event": "closed"}; the engine opens a
             new one on its next action (with the restore token, without a question).
  - controls the window in front through AT-SPI (the accessibility tree): names and roles of its
             buttons, fields, links, menu items...; a control's own action ("press", "click") runs
             without the pointer. Values are never read; password fields are only flagged.

The desktop asks the user once (its own dialog, answered by the user). The answer is kept as a
restore token (0600, in the user's state folder), so later sessions start without a question.

Protocol: one JSON object per line on stdin, one answer per line on stdout.
  first line out  {"ready": true, "streams": [{"node", "x", "y", "width", "height"}]}
             or   {"ready": false, "error": "...", "denied": bool}
  {"op": "frame", "stream": i}           -> {"ok", "path", "width", "height", "age_ms"} raw RGBx bytes
                                            in a private file (0600, in the user's runtime folder)
  {"op": "move", "x", "y"}               desktop (stream) coordinates
  {"op": "button", "button", "down"}
  {"op": "scroll", "dx", "dy"}           wheel notches; dy > 0 scrolls up, dx > 0 right
  {"op": "key", "keysym", "down"}
  {"op": "front"}                        -> {"ok", "title", "app", "pid", "index", "password": bool|null}
  {"op": "focus"}                        -> {"ok", "title", "app", "pid", "role", "name", "password": bool|null}
                                            the control with the keyboard focus (never its value)
  {"op": "controls", "max": n}           -> {"ok", "title", "app", "controls": [{"id", "role", "name",
                                            "enabled", "password", "actions", "rect"}]}
  {"op": "act", "id", "do": "press|focus|text", "text"?}
  {"op": "windows"}                      -> {"ok", "windows": [{"pid", "index", "title", "app", "active", "iconified",
                                            "showing": bool|null}]}
  {"op": "insert", "text"}               text at the caret of the focused box (no key on the layout)
  {"op": "ping"}
An unsolicited {"event": "closed"} line means the desktop ended the session.

One session for every part of Jarvis (the engine's hands, the app's robot):
`--serve` first looks for a session that is already open. The first helper takes the owner lock
(`owner.lock`, flock) in `$XDG_RUNTIME_DIR/jarvis-screen-u<uid>/` (0700) and opens the portal session;
once it is ready it listens on `screen.sock` (0600) in that folder. Every later `--serve` (while the
owner lives, or while it waits for the user's answer) does not open a session of its own: it joins,
relaying its stdin and stdout to the owner's socket, so its caller speaks the same protocol and
gets the same hello (with "shared": true). A client is let in only when the peer is the same user
(SO_PEERCRED) and its first line carries the key in `screen.key` (0600, new for every owner):
  {"op": "hello", "key": "..."}          -> the owner's hello, or {"ready": false, "error"}
Commands of all callers run one at a time. When a caller leaves (or is killed, as by the emergency
stop) the buttons and keys it still held are let go. The owner ends with its
own caller (its stdin); joined callers then read end-of-file, and their next action starts a new
owner with the same restore token (no question). `--no-share` opens a private session.

`--serve --reads` starts the same helper WITHOUT a screen-sharing session (no portal, no question to
the user): only "front", "focus", "windows" and "ping" are answered, through AT-SPI. The engine reads
what is in front and which windows are open this way even while the screen hands are not in use.
First line out: {"ready": true, "streams": [], "frames": false, "controls": true, "reads": true}.
"""

from __future__ import annotations

import hmac
import json
import os
import secrets
import socket
import stat
import struct
import sys
import threading
import time
from typing import Any, Dict, List, Optional, Set, Tuple

PORTAL = "org.freedesktop.portal.Desktop"
PORTAL_PATH = "/org/freedesktop/portal/desktop"
REMOTE = "org.freedesktop.portal.RemoteDesktop"
SCREENCAST = "org.freedesktop.portal.ScreenCast"
BUTTONS = {"left": 0x110, "right": 0x111, "middle": 0x112}
DEVICE_KEYBOARD, DEVICE_POINTER = 1, 2
SOURCE_MONITOR = 1
CURSOR_HIDDEN = 1
PERSIST_UNTIL_REVOKED = 2
CONSENT_TIMEOUT_S = 120
FIRST_FRAME_S = 3.0
MAX_CONTROLS = 200
CONTROLS_TIME_S = 1.5
MAX_NODES = 4000
NAME_MAX = 80

# AT-SPI roles worth offering -> the engine's role names (uia.py's words).
ROLES = {
    "push button": "Button", "button": "Button", "toggle button": "Button",
    "split button": "SplitButton",
    "entry": "Edit", "text": "Edit", "password text": "Edit", "spin button": "Edit", "search bar": "Edit",
    "document text": "Document", "document web": "Document",
    "combo box": "ComboBox",
    "list item": "ListItem",
    "menu item": "MenuItem", "check menu item": "MenuItem", "radio menu item": "MenuItem",
    "link": "Hyperlink",
    "check box": "CheckBox",
    "radio button": "RadioButton",
    "page tab": "TabItem",
    "tree item": "TreeItem",
    "table cell": "DataItem",
}
PRESS_ACTIONS = ("click", "press", "activate", "jump", "toggle", "open", "select")

_out_lock = threading.Lock()


def say(obj: Dict[str, Any]) -> None:
    with _out_lock:
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()


def default_token_file() -> str:
    base = os.environ.get("XDG_STATE_HOME") or os.path.join(os.path.expanduser("~"), ".local", "state")
    return os.path.join(base, "jarvis", "screen-hands.token")


def frame_dir() -> str:
    base = os.environ.get("XDG_RUNTIME_DIR") or "/tmp"
    path = os.path.join(base, f"jarvis-screen-{os.getpid()}")
    os.makedirs(path, mode=0o700, exist_ok=True)
    os.chmod(path, 0o700)
    return path


def read_token(path: str) -> str:
    try:
        with open(path, "r", encoding="utf-8") as handle:
            return handle.read().strip()
    except OSError:
        return ""


def forget_token(path: str) -> None:
    try:
        os.remove(path)
    except OSError:
        pass


def write_token(path: str, token: str) -> None:
    try:
        os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(token)
    except OSError:
        pass  # not kept: the desktop asks again next time


class Session:
    """One RemoteDesktop + ScreenCast session and its PipeWire streams."""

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
        self._frames: List[Optional[Any]] = []
        self._frame_at: List[float] = []
        self._pipelines: List[Any] = []
        self._lock = threading.Lock()
        self._dir = ""

    def _token(self) -> str:
        self._n += 1
        return "jarvisscreen%d_%d" % (os.getpid(), self._n)

    def _request(self, iface: str, method: str, signature: str, args: tuple, options: Dict[str, Any], timeout: int) -> Dict[str, Any]:
        GLib, Gio = self.GLib, self.Gio
        token = self._token()
        path = f"{PORTAL_PATH}/request/{self.sender}/{token}"
        loop = GLib.MainLoop()
        out: Dict[str, Any] = {"code": None, "results": {}}

        def on_response(_c, _s, _p, _i, _sig, params, _d):
            out["code"], out["results"] = params.unpack()
            loop.quit()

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
            raise PermissionError("the user did not allow screen control")
        if out["code"] != 0:
            raise RuntimeError(f"{method} failed (code {out['code']})")
        return out["results"]

    def start(self, restore_token: str) -> str:
        v = self.GLib.Variant
        made = self._request(REMOTE, "CreateSession", "(a{sv})", (), {"session_handle_token": v("s", self._token())}, 10)
        self.session = str(made["session_handle"])
        devices: Dict[str, Any] = {"types": v("u", DEVICE_KEYBOARD | DEVICE_POINTER), "persist_mode": v("u", PERSIST_UNTIL_REVOKED)}
        if restore_token:
            devices["restore_token"] = v("s", restore_token)
        self._request(REMOTE, "SelectDevices", "(oa{sv})", (self.session,), devices, 10)
        sources: Dict[str, Any] = {"types": v("u", SOURCE_MONITOR), "multiple": v("b", True)}
        if self._cursor_modes() & CURSOR_HIDDEN:
            sources["cursor_mode"] = v("u", CURSOR_HIDDEN)   # like a Windows screenshot: no pointer in the picture
        self._request(SCREENCAST, "SelectSources", "(oa{sv})", (self.session,), sources, 10)
        started = self._request(REMOTE, "Start", "(osa{sv})", (self.session, ""), {}, CONSENT_TIMEOUT_S)
        if not int(started.get("devices", 0)) & DEVICE_POINTER:
            raise PermissionError("the desktop shared the screen but not the pointer and keyboard")
        self.streams = []
        for node, props in started.get("streams", []):
            pos = props.get("position", (0, 0))
            size = props.get("size", (0, 0))
            self.streams.append({"node": int(node), "x": int(pos[0]), "y": int(pos[1]), "width": int(size[0]), "height": int(size[1])})
        if not self.streams:
            raise RuntimeError("the desktop shared no screen")
        return str(started.get("restore_token") or "")

    def _cursor_modes(self) -> int:
        try:
            got = self.bus.call_sync(PORTAL, PORTAL_PATH, "org.freedesktop.DBus.Properties", "Get",
                                     self.GLib.Variant("(ss)", (SCREENCAST, "AvailableCursorModes")), None,
                                     self.Gio.DBusCallFlags.NONE, 3000, None)
            return int(got.unpack()[0])
        except Exception:  # noqa: BLE001 - an old portal: its default mode
            return 0

    def on_closed(self, callback: Any) -> None:
        def closed(*_args: Any) -> None:
            callback()

        self.bus.signal_subscribe(PORTAL, "org.freedesktop.portal.Session", "Closed", self.session, None, self.Gio.DBusSignalFlags.NONE, closed, None)

    # ── frames ──────────────────────────────────────────────────────────────

    def open_frames(self) -> Optional[str]:
        """Start one GStreamer reader per stream. Returns why frames are not available, or None."""
        try:
            import gi

            gi.require_version("Gst", "1.0")
            from gi.repository import Gst
        except Exception as err:  # noqa: BLE001
            return f"GStreamer is not available ({err})"
        Gst.init(None)
        if Gst.ElementFactory.find("pipewiresrc") is None:
            return "the PipeWire GStreamer plugin (gstreamer1.0-pipewire) is not installed"
        try:
            reply, fds = self.bus.call_with_unix_fd_list_sync(
                PORTAL, PORTAL_PATH, SCREENCAST, "OpenPipeWireRemote",
                self.GLib.Variant("(oa{sv})", (self.session, {})), self.GLib.VariantType("(h)"),
                self.Gio.DBusCallFlags.NONE, 5000, None, None)
            fd = fds.get(reply.unpack()[0])
        except Exception as err:  # noqa: BLE001
            return f"the desktop did not open the screen stream ({err})"
        self._dir = frame_dir()
        self._frames = [None] * len(self.streams)
        self._frame_at = [0.0] * len(self.streams)
        for index, stream in enumerate(self.streams):
            desc = (f"pipewiresrc fd={os.dup(fd)} path={stream['node']} always-copy=true keepalive-time=1000 ! "
                    "videoconvert ! video/x-raw,format=RGBx ! appsink name=sink emit-signals=true max-buffers=1 drop=true sync=false")
            pipeline = Gst.parse_launch(desc)
            sink = pipeline.get_by_name("sink")
            sink.connect("new-sample", self._sampler(index, Gst))
            pipeline.set_state(Gst.State.PLAYING)
            self._pipelines.append(pipeline)
        os.close(fd)
        end = time.monotonic() + FIRST_FRAME_S
        while time.monotonic() < end and any(f is None for f in self._frames):
            time.sleep(0.03)
        return None if all(f is not None for f in self._frames) else "the screen stream sent no picture"

    def _sampler(self, index: int, Gst: Any) -> Any:
        def on_sample(sink: Any) -> Any:
            sample = sink.emit("pull-sample")
            if sample is not None:
                caps = sample.get_caps().get_structure(0)
                buf = sample.get_buffer()
                ok, info = buf.map(Gst.MapFlags.READ)
                if ok:
                    try:
                        data = bytes(info.data)
                    finally:
                        buf.unmap(info)
                    with self._lock:
                        self._frames[index] = (caps.get_value("width"), caps.get_value("height"), data)
                        self._frame_at[index] = time.monotonic()
            return Gst.FlowReturn.OK

        return on_sample

    def frame(self, index: int) -> Dict[str, Any]:
        if not 0 <= index < len(self._frames):
            raise ValueError("no such screen")
        with self._lock:
            got, at = self._frames[index], self._frame_at[index]
        if got is None:
            raise RuntimeError("no picture of that screen yet")
        width, height, data = got
        path = os.path.join(self._dir, f"screen-{index}.raw")
        # Written aside, then put in place in one step: a caller still reading the last picture keeps it whole.
        part = f"{path}.{threading.get_ident()}.part"
        fd = os.open(part, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
        os.replace(part, path)
        return {"path": path, "width": int(width), "height": int(height), "age_ms": int((time.monotonic() - at) * 1000)}

    # ── input ───────────────────────────────────────────────────────────────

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
        if dy:
            self._notify("NotifyPointerAxisDiscrete", "(oa{sv}ui)", (0, -int(dy)))
        if dx:
            self._notify("NotifyPointerAxisDiscrete", "(oa{sv}ui)", (1, int(dx)))

    def key(self, keysym: int, down: bool) -> None:
        self._notify("NotifyKeyboardKeysym", "(oa{sv}iu)", (int(keysym), 1 if down else 0))

    def close(self) -> None:
        for pipeline in self._pipelines:
            try:
                from gi.repository import Gst

                pipeline.set_state(Gst.State.NULL)
            except Exception:  # noqa: BLE001
                pass
        self._pipelines = []
        if self._dir:
            for name in os.listdir(self._dir):
                try:
                    os.remove(os.path.join(self._dir, name))
                except OSError:
                    pass
            try:
                os.rmdir(self._dir)
            except OSError:
                pass
        if self.session:
            try:
                self.bus.call_sync(PORTAL, self.session, "org.freedesktop.portal.Session", "Close", None, None, self.Gio.DBusCallFlags.NONE, 2000, None)
            except Exception:  # noqa: BLE001
                pass
            self.session = ""


def _reports_enabled(node: Any, A: Any) -> bool:
    """Does this toolkit report ENABLED at all? GTK 3 / Qt / browsers do; GTK 4 does not."""
    try:
        app = node.get_application()
        toolkit = (app.get_toolkit_name() or "").lower() if app else ""
        version = (app.get_toolkit_version() or "") if app else ""
        return not (toolkit == "gtk" and version.startswith("4"))
    except Exception:  # noqa: BLE001
        return True


class Controls:
    """The window in front through AT-SPI. Ids are valid until the next `read`."""

    def __init__(self) -> None:
        import gi

        gi.require_version("Atspi", "2.0")
        from gi.repository import Atspi

        Atspi.init()
        self.A = Atspi
        self._nodes: Dict[int, Any] = {}

    def front(self) -> Optional[Any]:
        A = self.A
        desktop = A.get_desktop(0)
        for i in range(desktop.get_child_count()):
            app = desktop.get_child_at_index(i)
            if app is None:
                continue
            for j in range(app.get_child_count()):
                win = app.get_child_at_index(j)
                if win is not None and win.get_state_set().contains(A.StateType.ACTIVE):
                    return win
        return None

    def _focused_password(self, win: Any) -> Optional[bool]:
        A = self.A
        stack, seen = [win], 0
        while stack and seen < MAX_NODES:
            node = stack.pop()
            seen += 1
            try:
                states = node.get_state_set()
                if states.contains(A.StateType.FOCUSED):
                    return node.get_role() == A.Role.PASSWORD_TEXT
                if not states.contains(A.StateType.SHOWING) and node is not win:
                    continue
                for k in range(min(node.get_child_count(), 300)):
                    child = node.get_child_at_index(k)
                    if child is not None:
                        stack.append(child)
            except Exception:  # noqa: BLE001
                continue
        return None

    def windows(self) -> List[Dict[str, Any]]:
        """Every top-level window AT-SPI knows: app, pid, title, in front, minimised. No position (Wayland)."""
        A = self.A
        out: List[Dict[str, Any]] = []
        desktop = A.get_desktop(0)
        for i in range(desktop.get_child_count()):
            app = desktop.get_child_at_index(i)
            if app is None:
                continue
            try:
                app_name = app.get_name() or ""
                pid = int(app.get_process_id() or 0)
            except Exception:  # noqa: BLE001
                continue
            for j in range(min(app.get_child_count(), 50)):
                win = app.get_child_at_index(j)
                if win is None:
                    continue
                try:
                    if win.get_role() not in (A.Role.FRAME, A.Role.WINDOW, A.Role.DIALOG):
                        continue
                    states = win.get_state_set()
                    out.append({"pid": pid, "index": j, "title": (win.get_name() or "")[:200], "app": app_name[:80],
                                "active": states.contains(A.StateType.ACTIVE), "iconified": states.contains(A.StateType.ICONIFIED),
                                # Not every toolkit reports SHOWING on a window: "no" only when it says VISIBLE
                                # without SHOWING (mapped, not shown); null when it does not say.
                                "showing": (True if states.contains(A.StateType.SHOWING)
                                            else False if states.contains(A.StateType.VISIBLE) else None)})
                except Exception:  # noqa: BLE001
                    continue
        return out

    def describe_front(self) -> Dict[str, Any]:
        win = self.front()
        if win is None:
            return {"title": "", "app": "", "pid": 0, "index": -1, "password": None}
        app = win.get_application()
        try:
            index = int(win.get_index_in_parent())
        except Exception:  # noqa: BLE001
            index = -1
        return {"title": (win.get_name() or "")[:200], "app": (app.get_name() if app else "")[:80],
                "pid": int(win.get_process_id() or 0), "index": index, "password": self._focused_password(win)}

    def describe_focus(self) -> Dict[str, Any]:
        """The control with the keyboard focus in the window in front: its kind and name, never its value."""
        A = self.A
        win = self.front()
        if win is None:
            return {"title": "", "app": "", "pid": 0, "role": "", "name": "", "password": None}
        app = win.get_application()
        out: Dict[str, Any] = {"title": (win.get_name() or "")[:200], "app": (app.get_name() if app else "")[:80],
                               "pid": int(win.get_process_id() or 0), "role": "", "name": "", "password": None}
        node = self._focused(win)
        if node is None:
            return out
        try:
            role_name = node.get_role_name() or ""
            out["role"] = ROLES.get(role_name, role_name.title().replace(" ", ""))
            out["name"] = " ".join((node.get_name() or "").split())[:NAME_MAX]
            out["password"] = node.get_role() == A.Role.PASSWORD_TEXT
        except Exception:  # noqa: BLE001 - the node went away: what was read stands
            pass
        return out

    def read(self, limit: int) -> Dict[str, Any]:
        A = self.A
        self._nodes = {}
        win = self.front()
        if win is None:
            return {"title": "", "app": "", "controls": [], "note": "no window is in front"}
        app = win.get_application()
        out: List[Dict[str, Any]] = []
        end = time.monotonic() + CONTROLS_TIME_S
        stack, seen, cut = [win], 0, False
        while stack:
            if seen >= MAX_NODES or len(out) >= limit or time.monotonic() > end:
                cut = True
                break
            node = stack.pop()
            seen += 1
            try:
                states = node.get_state_set()
                if node is not win and not states.contains(A.StateType.SHOWING):
                    continue
                role = ROLES.get(node.get_role_name() or "")
                if role:
                    actions: List[str] = []
                    act = node.get_action_iface() if hasattr(node, "get_action_iface") else None
                    if act is not None:
                        for k in range(act.get_n_actions()):
                            actions.append((act.get_action_name(k) or "").lower())
                    ext = node.get_extents(A.CoordType.WINDOW)
                    ident = len(self._nodes) + 1
                    self._nodes[ident] = node
                    out.append({
                        "id": ident, "role": role, "name": " ".join((node.get_name() or "").split())[:NAME_MAX],
                        # GTK 4 reports neither state on its controls: unknown counts as enabled.
                        "enabled": (states.contains(A.StateType.ENABLED) or states.contains(A.StateType.SENSITIVE)
                                    or not (_reports_enabled(node, A))),
                        "password": node.get_role() == A.Role.PASSWORD_TEXT,
                        "focused": states.contains(A.StateType.FOCUSED),
                        "actions": actions[:6], "rect": [ext.x, ext.y, ext.x + ext.width, ext.y + ext.height],
                    })
                children = [node.get_child_at_index(k) for k in range(min(node.get_child_count(), 500))]
                stack.extend(c for c in reversed(children) if c is not None)
            except Exception:  # noqa: BLE001 - one broken node does not end the read
                continue
        wext = win.get_extents(A.CoordType.SCREEN)
        return {"title": (win.get_name() or "")[:200], "app": (app.get_name() if app else "")[:80], "controls": out, "cut": cut,
                "window": [wext.x, wext.y, wext.x + wext.width, wext.y + wext.height]}

    def _focused(self, win: Any) -> Optional[Any]:
        A = self.A
        stack, seen = [win], 0
        while stack and seen < MAX_NODES:
            node = stack.pop()
            seen += 1
            try:
                states = node.get_state_set()
                if states.contains(A.StateType.FOCUSED):
                    return node
                if node is not win and not states.contains(A.StateType.SHOWING):
                    continue
                for k in range(min(node.get_child_count(), 300)):
                    child = node.get_child_at_index(k)
                    if child is not None:
                        stack.append(child)
            except Exception:  # noqa: BLE001
                continue
        return None

    def insert(self, text: str) -> str:
        """Put text at the caret of the focused box: for characters the keyboard layout has no key for."""
        A = self.A
        win = self.front()
        node = self._focused(win) if win is not None else None
        if node is None:
            raise RuntimeError("no text box has the keyboard focus")
        if node.get_role() == A.Role.PASSWORD_TEXT:
            raise PermissionError("Jarvis does not type into password fields")
        editable = node.get_editable_text_iface()
        if editable is None:
            raise RuntimeError("the focused control does not take text this way")
        caret = -1
        text_iface = node.get_text_iface()
        if text_iface is not None:
            caret = text_iface.get_caret_offset()
            # Replace a selection, as typing would.
            if text_iface.get_n_selections() > 0:
                sel = text_iface.get_selection(0)
                if sel.end_offset > sel.start_offset:
                    editable.delete_text(sel.start_offset, sel.end_offset)
                    caret = sel.start_offset
        if caret < 0:
            caret = text_iface.get_character_count() if text_iface is not None else 0
        if not editable.insert_text(caret, text, len(text.encode("utf-8"))):
            raise RuntimeError("the box did not take the text")
        if text_iface is not None:
            try:
                text_iface.set_caret_offset(caret + len(text))
            except Exception:  # noqa: BLE001 - the text is in; the caret stays where the toolkit puts it
                pass
        return "inserted"

    def act(self, ident: int, do: str, text: str = "") -> str:
        node = self._nodes.get(int(ident))
        if node is None:
            raise ValueError("that control is no longer known; read the controls again")
        A = self.A
        if node.get_role() == A.Role.PASSWORD_TEXT and do == "text":
            raise PermissionError("Jarvis does not type into password fields")
        if do == "focus":
            comp = node.get_component_iface()
            if comp is None or not comp.grab_focus():
                raise RuntimeError("the control did not take the focus")
            return "focused"
        if do == "text":
            editable = node.get_editable_text_iface()
            if editable is None:
                raise RuntimeError("that control does not take text")
            comp = node.get_component_iface()
            if comp is not None:
                comp.grab_focus()
            if not editable.set_text_contents(str(text)):
                raise RuntimeError("the control did not take the text")
            return "text set"
        act = node.get_action_iface()
        if act is None:
            raise RuntimeError("that control has no action of its own")
        names = [(act.get_action_name(k) or "").lower() for k in range(act.get_n_actions())]
        for want in PRESS_ACTIONS:
            if want in names:
                if not act.do_action(names.index(want)):
                    raise RuntimeError(f"the control refused '{want}'")
                return want
        if names:
            act.do_action(0)
            return names[0]
        raise RuntimeError("that control has no action of its own")


READS_OPS = frozenset({"front", "focus", "windows", "ping"})
# `--reads --act` (the X11 desk, linux_x11_desk.py): the same helper also lists the controls of the window in
# front and uses one through AT-SPI. No screen-sharing session either: on X11 input goes through xdotool, and
# AT-SPI needs no portal. Password fields are refused here exactly as in the session (Controls.insert / act).
ACT_OPS = frozenset({"controls", "act", "insert"})


def reads_ops(act: bool = False) -> frozenset:
    """The ops a `--reads` helper answers: the reads, and with `--act` the controls by name too."""
    return READS_OPS | ACT_OPS if act else READS_OPS


def _act_op(controls: Optional["Controls"], cmd: Dict[str, Any]) -> Dict[str, Any]:
    """controls / act / insert through AT-SPI (the session's Ops.run does the same for its callers)."""
    if controls is None:
        raise RuntimeError("the accessibility service (AT-SPI) is not available")
    op = cmd.get("op")
    if op == "controls":
        return controls.read(max(1, min(int(cmd.get("max", MAX_CONTROLS)), MAX_CONTROLS)))
    if op == "insert":
        return {"done": controls.insert(str(cmd.get("text") or ""))}
    return {"done": controls.act(int(cmd["id"]), str(cmd.get("do") or "press"), str(cmd.get("text") or ""))}


def serve_reads(act: bool = False) -> int:
    """AT-SPI reads only: no screen-sharing session, so no question to the user. `act`: controls by name too."""
    try:
        controls = Controls()
        from gi.repository import GLib
    except Exception as err:  # noqa: BLE001
        say({"ready": False, "error": f"the accessibility service (AT-SPI) is not available ({err})"})
        return 1
    loop = GLib.MainLoop()   # AT-SPI keeps its window states current through events: the loop delivers them
    say({"ready": True, "streams": [], "frames": False, "frames_error": "this helper only reads", "controls": True, "reads": True,
         "act": bool(act)})
    allowed = reads_ops(act)

    def commands() -> None:
        try:
            for line in sys.stdin:
                line = line.strip()
                if not line:
                    continue
                try:
                    cmd = json.loads(line)
                    op = cmd.get("op")
                    if op not in allowed:
                        raise ValueError(f"this helper only reads (no {op!r})")
                    say({"ok": True, **(_act_op(controls, cmd) if op in ACT_OPS else _read_op(controls, op))})
                except Exception as err:  # noqa: BLE001 - one bad command must not end the helper
                    say({"ok": False, "error": str(err)[:300], "kind": type(err).__name__})
        finally:
            loop.quit()

    threading.Thread(target=commands, name="commands", daemon=True).start()
    loop.run()
    return 0


def _read_op(controls: Optional["Controls"], op: str) -> Dict[str, Any]:
    """front / focus / windows / ping: the reads both helpers answer."""
    if op == "ping":
        return {}
    if controls is None:
        raise RuntimeError("the accessibility service (AT-SPI) is not available")
    if op == "front":
        return controls.describe_front()
    if op == "focus":
        return controls.describe_focus()
    return {"windows": controls.windows()}


class Ops:
    """Every command of the session, for the owner's own caller and every joined one: one at a time.

    `held` is one caller's buttons and keys that are down; `release` lets them go when that caller
    leaves, so a caller that is stopped or killed mid-drag leaves no button pressed."""

    def __init__(self, session: Any, controls: Optional[Controls], frames_why: Optional[str]) -> None:
        self.session, self.controls, self.frames_why = session, controls, frames_why
        self._lock = threading.Lock()

    def run(self, cmd: Dict[str, Any], held: Set[Tuple[str, Any]]) -> Dict[str, Any]:
        session, controls = self.session, self.controls
        op = cmd.get("op")
        answer: Dict[str, Any] = {"ok": True}
        with self._lock:
            if op == "frame":
                if self.frames_why:
                    raise RuntimeError(self.frames_why)
                answer.update(session.frame(int(cmd.get("stream", 0))))
            elif op == "move":
                session.move(float(cmd["x"]), float(cmd["y"]))
            elif op == "button":
                name, down = str(cmd["button"]), bool(cmd["down"])
                session.button(name, down)
                (held.add if down else held.discard)(("button", name))
            elif op == "scroll":
                session.scroll(int(cmd.get("dx", 0)), int(cmd.get("dy", 0)))
            elif op == "key":
                keysym, down = int(cmd["keysym"]), bool(cmd["down"])
                session.key(keysym, down)
                (held.add if down else held.discard)(("key", keysym))
            elif op in ("front", "focus", "windows"):
                answer.update(_read_op(controls, op))
            elif op == "controls":
                if controls is None:
                    raise RuntimeError("the accessibility service (AT-SPI) is not available")
                answer.update(controls.read(max(1, min(int(cmd.get("max", MAX_CONTROLS)), MAX_CONTROLS))))
            elif op == "insert":
                if controls is None:
                    raise RuntimeError("the accessibility service (AT-SPI) is not available")
                answer["done"] = controls.insert(str(cmd.get("text") or ""))
            elif op == "act":
                if controls is None:
                    raise RuntimeError("the accessibility service (AT-SPI) is not available")
                answer["done"] = controls.act(int(cmd["id"]), str(cmd.get("do") or "press"), str(cmd.get("text") or ""))
            elif op != "ping":
                raise ValueError(f"unknown op {op!r}")
        return answer

    def answer(self, line: str, held: Set[Tuple[str, Any]]) -> Optional[Dict[str, Any]]:
        """One line in, its answer out (None for a blank line). A bad command is answered, never raised."""
        line = line.strip()
        if not line:
            return None
        try:
            return self.run(json.loads(line), held)
        except Exception as err:  # noqa: BLE001 - one bad command must not end the session
            return {"ok": False, "error": str(err)[:300], "kind": type(err).__name__}

    def release(self, held: Set[Tuple[str, Any]]) -> None:
        with self._lock:
            for kind, what in sorted(held, key=repr):
                try:
                    if kind == "button":
                        self.session.button(what, False)
                    else:
                        self.session.key(what, False)
                except Exception:  # noqa: BLE001 - keep letting go of the rest
                    pass
            held.clear()


# ── one session for every caller ────────────────────────────────────────────

SHARE_SOCKET = "screen.sock"
SHARE_KEY = "screen.key"
SHARE_LOCK = "owner.lock"
# A joining caller waits this long for an owner that is still waiting for the user's answer.
JOIN_WAIT_S = CONSENT_TIMEOUT_S + 5
JOIN_POLL_S = 0.25
HELLO_WAIT_S = 5.0


def share_dir() -> str:
    base = os.environ.get("XDG_RUNTIME_DIR") or "/tmp"
    return os.path.join(base, f"jarvis-screen-u{os.getuid()}")


def private_dir(path: str) -> str:
    """The share folder, this user's own and closed to others (0700). Raises PermissionError otherwise."""
    try:
        os.mkdir(path, 0o700)
    except FileExistsError:
        pass
    info = os.lstat(path)
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid():
        raise PermissionError(f"{path} is not this user's own folder")
    if info.st_mode & 0o077:
        os.chmod(path, 0o700)
    return path


def take_owner_lock(folder: str) -> Optional[int]:
    """The owner lock (held for the owner's whole life), or None when another helper holds it."""
    import fcntl

    fd = os.open(os.path.join(folder, SHARE_LOCK), os.O_RDWR | os.O_CREAT, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        os.close(fd)
        return None
    return fd


def _peer_uid(conn: socket.socket) -> Optional[int]:
    if not hasattr(socket, "SO_PEERCRED"):
        return None
    raw = conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i"))
    return struct.unpack("3i", raw)[1]


def _send(conn: socket.socket, obj: Dict[str, Any], lock: threading.Lock) -> None:
    with lock:
        conn.sendall((json.dumps(obj) + "\n").encode("utf-8"))


class Share:
    """The owner's socket: joined callers send commands like the owner's own caller."""

    def __init__(self, folder: str, ops: Ops, hello: Dict[str, Any]) -> None:
        self.folder, self.ops = folder, ops
        self.hello = dict(hello, shared=True)
        self.path = os.path.join(folder, SHARE_SOCKET)
        self.key_path = os.path.join(folder, SHARE_KEY)
        self.key = ""
        self._server: Optional[socket.socket] = None
        self._clients: Dict[socket.socket, threading.Lock] = {}
        self._lock = threading.Lock()
        self._closed = False

    def open(self) -> "Share":
        self.key = secrets.token_hex(32)
        for path in (self.path, self.key_path):
            try:
                os.remove(path)   # a crashed owner's leftovers (this owner holds the lock)
            except OSError:
                pass
        fd = os.open(self.key_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(self.key)
        server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        old = os.umask(0o177)
        try:
            server.bind(self.path)
        finally:
            os.umask(old)
        os.chmod(self.path, 0o600)
        server.listen(8)
        self._server = server
        threading.Thread(target=self._accept, name="share-accept", daemon=True).start()
        return self

    def _accept(self) -> None:
        while not self._closed and self._server is not None:
            try:
                conn, _ = self._server.accept()
            except OSError:
                return
            threading.Thread(target=self._client, args=(conn,), name="share-client", daemon=True).start()

    def _client(self, conn: socket.socket) -> None:
        held: Set[Tuple[str, Any]] = set()
        lock = threading.Lock()
        with conn:
            try:
                uid = _peer_uid(conn)
                if uid is not None and uid != os.getuid():
                    return
                conn.settimeout(HELLO_WAIT_S)
                reader = conn.makefile("r", encoding="utf-8", newline="\n")
                try:
                    first = json.loads(reader.readline() or "{}")
                except ValueError:
                    first = {}
                given = str(first.get("key") or "") if isinstance(first, dict) and first.get("op") == "hello" else ""
                if not given or not hmac.compare_digest(given, self.key):
                    _send(conn, {"ready": False, "error": "not allowed to join the screen session"}, lock)
                    return
                conn.settimeout(None)
                with self._lock:
                    if self._closed:
                        return
                    self._clients[conn] = lock
                _send(conn, self.hello, lock)
                for line in reader:
                    answer = self.ops.answer(line, held)
                    if answer is not None:
                        _send(conn, answer, lock)
            except (OSError, ValueError):
                pass   # the caller went away
            finally:
                self.ops.release(held)
                with self._lock:
                    self._clients.pop(conn, None)

    def broadcast(self, obj: Dict[str, Any]) -> None:
        with self._lock:
            clients = list(self._clients.items())
        for conn, lock in clients:
            try:
                _send(conn, obj, lock)
            except OSError:
                pass

    def close(self) -> None:
        with self._lock:
            self._closed = True
            clients = list(self._clients)
        if self._server is not None:
            try:
                self._server.close()
            except OSError:
                pass
            self._server = None
        for path in (self.path, self.key_path):
            try:
                os.remove(path)
            except OSError:
                pass
        for conn in clients:
            try:
                conn.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass


def connect(folder: str) -> Optional[Tuple[socket.socket, Any, Dict[str, Any]]]:
    """Join the owner in `folder`: (socket, its line reader, the owner's hello), or None when no owner
    listens. Raises PermissionError when the owner turned this caller away."""
    path = os.path.join(folder, SHARE_SOCKET)
    try:
        with open(os.path.join(folder, SHARE_KEY), "r", encoding="utf-8") as handle:
            key = handle.read().strip()
    except OSError:
        return None
    conn = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        conn.settimeout(HELLO_WAIT_S)
        conn.connect(path)
        conn.sendall((json.dumps({"op": "hello", "key": key}) + "\n").encode("utf-8"))
        reader = conn.makefile("r", encoding="utf-8", newline="\n")
        hello = json.loads(reader.readline() or "{}")
    except (OSError, ValueError):
        conn.close()
        return None
    if not isinstance(hello, dict) or not hello.get("ready"):
        conn.close()
        raise PermissionError(str((hello or {}).get("error") if isinstance(hello, dict) else "") or "the screen session refused to share")
    conn.settimeout(None)
    return conn, reader, hello


def claim(folder: str, wait_s: float = JOIN_WAIT_S, clock: Any = time.monotonic, sleep: Any = time.sleep) -> Tuple[str, Any]:
    """Own the session or join it:
      ("owner", lock_fd)              nobody has one: open it (the lock is held)
      ("joined", (conn, reader, hello)) one is open: use it
      ("failed", reason)              one was starting and did not open (or did not in time)."""
    end = clock() + wait_s
    waited = False
    while True:
        got = connect(folder)
        if got is not None:
            return "joined", got
        fd = take_owner_lock(folder)
        if fd is not None:
            if not waited:
                return "owner", fd
            os.close(fd)   # the owner we waited for ended without a session: do not ask the user again here
            return "failed", "the screen session that was starting did not open"
        if clock() >= end:
            return "failed", "the screen session that is starting did not open in time"
        waited = True
        sleep(JOIN_POLL_S)


def relay(conn: socket.socket, reader: Any, hello: Dict[str, Any], stdin: Any = None) -> int:
    """This caller's stdin and stdout, joined to the owner's socket. Ends when the owner does."""
    stdin = stdin if stdin is not None else sys.stdin
    say(hello)

    def upstream() -> None:
        try:
            for line in stdin:
                conn.sendall(line.encode("utf-8") if line.endswith("\n") else (line + "\n").encode("utf-8"))
        except OSError:
            pass
        finally:
            try:
                conn.shutdown(socket.SHUT_WR)   # the owner lets go of what this caller held
            except OSError:
                pass

    threading.Thread(target=upstream, name="relay-up", daemon=True).start()
    try:
        for line in reader:
            with _out_lock:
                sys.stdout.write(line if line.endswith("\n") else line + "\n")
                sys.stdout.flush()
    except OSError:
        pass
    finally:
        for part in (reader, conn):
            try:
                part.close()
            except OSError:
                pass
    return 0


def _main_loop(GLib: Any) -> Any:
    return GLib.MainLoop()


def serve(token_file: str, folder: Optional[str] = None, share: bool = True) -> int:
    lock_fd: Optional[int] = None
    if share:
        try:
            folder = private_dir(folder or share_dir())
            kind, got = claim(folder)
        except PermissionError as err:  # the owner turned this caller away: never a second session beside it
            kind, got = "failed", str(err)
        except Exception:  # noqa: BLE001 - no private folder for sharing: a session of its own, as before
            kind, got = "alone", None
        if kind == "joined":
            return relay(*got)
        if kind == "failed":
            say({"ready": False, "error": str(got)})
            return 1
        if kind == "owner":
            lock_fd = got
    try:
        return _serve_owner(token_file, folder if lock_fd is not None else None)
    finally:
        if lock_fd is not None:
            os.close(lock_fd)


def _serve_owner(token_file: str, folder: Optional[str]) -> int:
    try:
        session = Session()
    except Exception as err:  # noqa: BLE001
        say({"ready": False, "error": f"PyGObject or the session bus is not available ({err})"})
        return 1
    restore = read_token(token_file)
    try:
        token = session.start(restore)
    except PermissionError as err:
        # A token is used once and belongs to one app: whatever it was, it is no use now.
        forget_token(token_file)
        session.close()
        say({"ready": False, "error": str(err), "denied": True, "no_pointer": "pointer" in str(err)})
        return 1
    except Exception as err:  # noqa: BLE001
        if restore:
            forget_token(token_file)
        session.close()
        say({"ready": False, "error": f"the desktop's remote-control portal could not be used ({err})"})
        return 1
    if token:
        write_token(token_file, token)
    frames_why = session.open_frames()
    controls: Optional[Controls] = None
    try:
        controls = Controls()
    except Exception:  # noqa: BLE001 - no AT-SPI: the hands still work by position
        controls = None
    from gi.repository import GLib

    loop = _main_loop(GLib)
    done = threading.Event()
    ops = Ops(session, controls, frames_why)
    hello = {"ready": True, "streams": session.streams, "frames": frames_why is None, "frames_error": frames_why or "",
             "controls": controls is not None}
    shared: Optional[Share] = None
    if folder:
        try:
            shared = Share(folder, ops, hello).open()
        except Exception:  # noqa: BLE001 - this caller still has its session; others open their own
            shared = None

    def ended() -> None:
        if not done.is_set():
            done.set()
            say({"event": "closed"})
            if shared is not None:
                shared.broadcast({"event": "closed"})
            loop.quit()

    session.on_closed(ended)
    say(hello)

    def commands() -> None:
        held: Set[Tuple[str, Any]] = set()
        try:
            for line in sys.stdin:
                if done.is_set():
                    break
                answer = ops.answer(line, held)
                if answer is not None:
                    say(answer)
        finally:
            ops.release(held)
            done.set()
            loop.quit()

    threading.Thread(target=commands, name="commands", daemon=True).start()
    try:
        loop.run()
    finally:
        if shared is not None:
            shared.close()
        session.close()
    return 0


def main(argv: List[str]) -> int:
    if "--serve" not in argv:
        print("usage: linux_screen_helper.py --serve [--reads [--act]] [--no-share] [--token-file PATH]", file=sys.stderr)
        return 2
    if "--reads" in argv:
        return serve_reads(act="--act" in argv)
    token_file = default_token_file()
    if "--token-file" in argv:
        try:
            token_file = argv[argv.index("--token-file") + 1]
        except IndexError:
            pass
    return serve(token_file, share="--no-share" not in argv)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

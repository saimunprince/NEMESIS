"""The window and app tools (windows_tools.py) on a Linux Wayland desktop.

`LinuxApps` (apps.py, the engine's one app catalog) is the app list: the desktop's own launcher
entries (.desktop files: system, user, Flatpak and Snap), as the app grid shows them.
`LinuxBackend` stands where Win32Backend stands:

  - windows      AT-SPI's top-level windows (title, app, in front, minimised). Wayland gives no window
                 position, so frames are empty and a window's screen is not known.
  - start        `gio launch` of the launcher entry: the app starts as from the app grid.
  - in front     Wayland lets no app raise another app's window. The hands open the Activities
                 overview, type the app's name and press Enter (what a person does), then AT-SPI says
                 which window is in front; the tool reports what really happened.
  - minimise /   the desktop's own keys, sent only after AT-SPI shows the very window in front:
    maximise /   Super+H, Super+Up, Super+Down, Alt+F4 (the polite close: the app may ask to save).
    restore /
    close
  - move         not possible on Wayland (no app may place a window): the tool says so.
  - workspaces   AT-SPI lists the windows of every workspace and does not say which one a window is on.
                 Where the `wmctrl` tool is installed and the window manager answers it (X11; XWayland
                 windows on Wayland), each window carries its workspace number and list_windows says
                 which workspace is showing; every result names the workspace it acted on. Where it
                 is not known, list_windows says so instead of implying one workspace.

Nothing here runs a shell; launcher entries that start a terminal, a shell or an uninstaller are
refused exactly like their Windows shortcuts.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import time
from typing import Any, Callable

# The app list (launcher entries) and its refusals are the engine's one catalog (apps.py); the
# names are kept here for the callers and tests that read them from this module.
from jarvis_voice.apps import (  # noqa: F401
    App, LinuxApps, Shortcut, application_dirs, entry_refusal, exec_program, is_shell_program, is_uninstaller,
    read_entry, shell_by_name,
)
from jarvis_voice.windows_tools import Monitor, RawWindow
from jarvis_voice.linux_hands import ID_STRIDE, window_id  # noqa: F401 - one window id for the desk and these tools

EMPTY = (0, 0, 0, 0)
OVERVIEW_WAIT_S = 0.6
FRONT_WAIT_S = 1.5
WMCTRL_TIMEOUT_S = 2.0
# A window list is read many times within one tool call; the workspaces are asked once for them.
SPACES_FRESH_S = 0.5

SPACES_UNKNOWN = (
    "This desktop does not say which workspace a window is on: the list covers every workspace, and bringing a "
    "window to the front switches to the workspace it is on."
)


def parse_desktops(text: str) -> tuple[int | None, int]:
    """`wmctrl -d`: (the workspace that is showing, 1-based, or None; how many there are)."""
    current, count = None, 0
    for line in str(text or "").splitlines():
        parts = line.split()
        if len(parts) < 2 or not parts[0].isdigit():
            continue
        count += 1
        if parts[1] == "*":
            current = int(parts[0]) + 1
    return current, count


def parse_window_desktops(text: str) -> list[tuple[int, int, str]]:
    """`wmctrl -lp`: (pid, workspace 1-based, title) per window. A window on all workspaces (-1) is left out."""
    out = []
    for line in str(text or "").splitlines():
        parts = line.split(None, 4)
        if len(parts) < 4:
            continue
        try:
            space, pid = int(parts[1]), int(parts[2])
        except ValueError:
            continue
        if space < 0 or pid <= 0:
            continue
        out.append((pid, space + 1, parts[4].strip() if len(parts) > 4 else ""))
    return out


def workspace_of(win: dict[str, Any], rows: list[tuple[int, int, str]]) -> int | None:
    """The workspace of an AT-SPI window: its pid and title among wmctrl's rows, else the only workspace
    that program has windows on. None when the rows do not settle it."""
    pid, title = int(win.get("pid") or 0), str(win.get("title") or "").strip()
    mine = [(space, name) for row_pid, space, name in rows if row_pid == pid]
    for found in ({space for space, name in mine if title and name == title}, {space for space, _name in mine}):
        if len(found) == 1:
            return next(iter(found))
    return None


def _wmctrl(args: list[str]) -> str:
    tool = shutil.which("wmctrl")
    if not tool:
        raise OSError(2, "wmctrl is not installed")
    done = subprocess.run([tool, *args], capture_output=True, text=True, timeout=WMCTRL_TIMEOUT_S, check=False)  # noqa: S603
    if done.returncode != 0:
        raise OSError(done.returncode, "wmctrl did not answer")
    return done.stdout


def shell_surface(win: dict[str, Any]) -> bool:
    """The desktop's own surfaces, not app windows: GNOME Shell's stage, the desktop-icons extension."""
    app, title = str(win.get("app") or ""), str(win.get("title") or "")
    return app in ("gnome-shell", "plasmashell", "xdg-desktop-portal-gnome") or (app == "gjs" and title.startswith("Desktop Icons"))


class LinuxBackend:
    """windows_tools.Backend on a Wayland desktop. Runs on the hands' thread (WindowTools passes hands.run)."""

    can_place = False   # Wayland lets no app place a window (move_window says so)

    def __init__(self, hands: Any, desk: Any, apps: LinuxApps | None = None, launcher: Callable[[list[str]], Any] | None = None,
                 sleep: Callable[[float], None] = time.sleep, wmctrl: Callable[[list[str]], str] | None = None) -> None:
        self._hands = hands
        self._desk = desk
        self._apps = apps
        self._launch = launcher or self._spawn
        self._sleep = sleep
        self._wmctrl = wmctrl or _wmctrl
        self._last: dict[int, dict[str, Any]] = {}
        # (workspace showing or None, how many, wmctrl's window rows), or None when the desktop does not say.
        self._spaces: tuple[int | None, int, list[tuple[int, int, str]]] | None = None
        self._spaces_at = 0.0

    @staticmethod
    def _spawn(argv: list[str]) -> Any:
        env = {k: v for k, v in os.environ.items() if k not in ("PYTHONHOME", "PYTHONPATH", "VIRTUAL_ENV")}
        return subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,  # noqa: S603
                                env=env, start_new_session=True)

    # ── reading ────────────────────────────────────────────────────────────

    def _read(self) -> list[dict[str, Any]]:
        items = [w for w in self._desk.windows() if not shell_surface(w)]
        self._last = {window_id(w["pid"], w["index"]): w for w in items}
        return items

    def _read_spaces(self, fresh: bool = False) -> tuple[int | None, int, list[tuple[int, int, str]]] | None:
        if not fresh and self._spaces_at and time.monotonic() - self._spaces_at < SPACES_FRESH_S:
            return self._spaces
        try:
            current, count = parse_desktops(self._wmctrl(["-d"]))
            rows = parse_window_desktops(self._wmctrl(["-lp"]))
            self._spaces = (current, count, rows) if count else None
        except (OSError, subprocess.SubprocessError, ValueError):
            self._spaces = None
        self._spaces_at = time.monotonic()
        return self._spaces

    def windows(self) -> list[RawWindow]:
        self._read()
        spaces = self._read_spaces()
        rows = spaces[2] if spaces else []
        out = []
        for wid, w in sorted(self._last.items()):
            out.append(RawWindow(hwnd=wid, title=str(w.get("title") or ""), pid=int(w.get("pid") or 0), exe=str(w.get("app") or ""),
                                 app=self._pretty(str(w.get("app") or "")), frame=EMPTY, outer=EMPTY,
                                 minimised=bool(w.get("iconified")), maximised=False, monitor=None,
                                 workspace=workspace_of(w, rows)))
        return out

    def workspace_note(self) -> str:
        """For list_windows: which workspace is showing, or that this desktop does not say. "" with one workspace."""
        spaces = self._read_spaces()
        if spaces is None or spaces[0] is None:
            return SPACES_UNKNOWN
        current, count, rows = spaces
        unplaced = any(workspace_of(w, rows) is None for w in self._last.values())
        if count < 2 and not unplaced:
            return ""
        note = (f"Workspace {current} of {count} is showing; bringing a window on another workspace to the front "
                "switches to that workspace.")
        if unplaced:
            note += " A window listed without a workspace number: the desktop did not say where it is."
        return note

    def _pretty(self, app: str) -> str:
        """'gnome-text-editor' -> 'Text Editor' when a launcher entry starts that program."""
        if self._apps is not None:
            for entry in self._apps.apps():
                if app and (app in entry.aliases or app == entry.name):
                    return entry.name
        return app

    def monitors(self) -> list[Monitor]:
        screens = self._hands.screens()
        return [Monitor(screen=s, work=(s.left, s.top, s.right, s.bottom)) for s in screens]

    def foreground(self) -> int:
        self._read()
        active = [wid for wid, w in self._last.items() if w.get("active")]
        if len(active) > 1:
            # A window on another workspace can still call itself active: the one on the showing workspace is in front.
            spaces = self._read_spaces(fresh=True)
            if spaces is not None and spaces[0] is not None:
                here = [wid for wid in active if workspace_of(self._last[wid], spaces[2]) == spaces[0]]
                if len(here) == 1:
                    return here[0]
        return active[0] if active else 0

    def exists(self, hwnd: int) -> bool:
        self._read()
        return hwnd in self._last

    def responding(self, hwnd: int) -> bool:
        return True   # AT-SPI answered for its app a moment ago; a hung app would not have

    # ── acting ─────────────────────────────────────────────────────────────

    def _press(self, keys: str) -> None:
        from jarvis_voice.hands import parse_keys

        self._hands.press(parse_keys(keys))

    def _wait_front(self, hwnd: int) -> bool:
        end = time.monotonic() + FRONT_WAIT_S
        while True:
            if self.foreground() == hwnd:
                return True
            if time.monotonic() > end:
                return False
            self._sleep(0.1)

    def bring_to_front(self, hwnd: int, firm: bool) -> bool:
        """The Activities overview: its search finds the app and Enter brings its window up. Checked after."""
        if self.foreground() == hwnd:
            return True
        win = self._last.get(hwnd)
        if win is None:
            return False
        if firm:
            return self._wait_front(hwnd)
        name = self._pretty(str(win.get("app") or "")) or str(win.get("title") or "")
        if not name:
            return False
        self._press("super")
        self._sleep(OVERVIEW_WAIT_S)
        self._hands.type_text(name)
        self._sleep(OVERVIEW_WAIT_S)
        self._press("Return")
        return self._wait_front(hwnd)

    def show(self, hwnd: int, how: str) -> bool:
        keys = {"minimise": "super+h", "maximise": "super+Up", "restore": "super+Down"}.get(how)
        if keys is None:
            return False
        if self.foreground() != hwnd and not self.bring_to_front(hwnd, False):
            return False
        if how == "restore":
            win = self._last.get(hwnd) or {}
            if win.get("iconified"):
                return True   # bringing it up from the dock / overview already restored it
        self._press(keys)
        return True

    def snap(self, hwnd: int, layout: str) -> bool:
        """The desktop's snap keys, to the very window in front: fill, left half, right half."""
        keys = {"fill": "super+Up", "left_half": "super+Left", "right_half": "super+Right"}.get(layout)
        if keys is None:
            return False
        if self.foreground() != hwnd and not self.bring_to_front(hwnd, False):
            return False
        self._press(keys)
        return True

    def place(self, hwnd: int, outer: Any) -> bool:
        return False   # Wayland lets no app place a window

    def post_close(self, hwnd: int) -> bool:
        """Alt+F4 to the very window, after AT-SPI shows it in front; never to another one."""
        if self.foreground() != hwnd and not self.bring_to_front(hwnd, False):
            return False
        if self.foreground() != hwnd:
            return False
        self._press("alt+F4")
        return True

    def start(self, target: str) -> None:
        if not target.endswith(".desktop") or not os.path.isfile(target):
            raise OSError(2, "not a launcher entry")
        self._launch(["gio", "launch", target])


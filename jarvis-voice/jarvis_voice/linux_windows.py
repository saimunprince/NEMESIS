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

Nothing here runs a shell; launcher entries that start a terminal, a shell or an uninstaller are
refused exactly like their Windows shortcuts.
"""

from __future__ import annotations

import os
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


def shell_surface(win: dict[str, Any]) -> bool:
    """The desktop's own surfaces, not app windows: GNOME Shell's stage, the desktop-icons extension."""
    app, title = str(win.get("app") or ""), str(win.get("title") or "")
    return app in ("gnome-shell", "plasmashell", "xdg-desktop-portal-gnome") or (app == "gjs" and title.startswith("Desktop Icons"))


class LinuxBackend:
    """windows_tools.Backend on a Wayland desktop. Runs on the hands' thread (WindowTools passes hands.run)."""

    can_place = False   # Wayland lets no app place a window (move_window says so)

    def __init__(self, hands: Any, desk: Any, apps: LinuxApps | None = None, launcher: Callable[[list[str]], Any] | None = None,
                 sleep: Callable[[float], None] = time.sleep) -> None:
        self._hands = hands
        self._desk = desk
        self._apps = apps
        self._launch = launcher or self._spawn
        self._sleep = sleep
        self._last: dict[int, dict[str, Any]] = {}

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

    def windows(self) -> list[RawWindow]:
        self._read()
        out = []
        for wid, w in sorted(self._last.items()):
            out.append(RawWindow(hwnd=wid, title=str(w.get("title") or ""), pid=int(w.get("pid") or 0), exe=str(w.get("app") or ""),
                                 app=self._pretty(str(w.get("app") or "")), frame=EMPTY, outer=EMPTY,
                                 minimised=bool(w.get("iconified")), maximised=False, monitor=None))
        return out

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
        return next((wid for wid, w in self._last.items() if w.get("active")), 0)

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


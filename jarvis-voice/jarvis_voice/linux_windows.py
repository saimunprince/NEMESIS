"""The window and app tools (windows_tools.py) on a Linux Wayland desktop.

`LinuxApps` is the app list: the desktop's own launcher entries (.desktop files: system, user,
Flatpak and Snap), as the app grid shows them. `LinuxBackend` stands where Win32Backend stands:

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

import configparser
import os
import shlex
import subprocess
import time
from typing import Any, Callable

from jarvis_voice.linux_hands import ID_STRIDE, window_id  # noqa: F401 - one window id for the desk and these tools
from jarvis_voice.windows_tools import App, Monitor, RawWindow, Shortcut, is_shell_program, is_uninstaller, shell_by_name

EMPTY = (0, 0, 0, 0)
OVERVIEW_WAIT_S = 0.6
FRONT_WAIT_S = 1.5
KEEP_SECS = 60.0


def application_dirs() -> list[str]:
    """Where launcher entries live, the user's first (they hide or replace the system's)."""
    data_home = os.environ.get("XDG_DATA_HOME") or os.path.join(os.path.expanduser("~"), ".local", "share")
    dirs = [data_home] + [d for d in (os.environ.get("XDG_DATA_DIRS") or "/usr/local/share:/usr/share").split(":") if d]
    extra = ["/var/lib/flatpak/exports/share", os.path.join(data_home, "flatpak", "exports", "share"), "/var/lib/snapd/desktop"]
    out: list[str] = []
    for base in dirs + extra:
        path = os.path.join(base, "applications")
        if path not in out:
            out.append(path)
    return out


def read_entry(path: str) -> dict[str, str] | None:
    """The [Desktop Entry] group of a launcher file, or None when it is not one."""
    parser = configparser.RawConfigParser(interpolation=None, strict=False)
    parser.optionxform = str  # type: ignore[assignment]  # keys are case-sensitive (Name[bn])
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as handle:
            parser.read_string(handle.read(200_000))
    except (OSError, configparser.Error, UnicodeDecodeError):
        return None
    if not parser.has_section("Desktop Entry"):
        return None
    return dict(parser.items("Desktop Entry"))


def exec_program(exec_line: str) -> str:
    """The program a launcher's Exec line starts (env and flatpak/snap wrappers looked through)."""
    try:
        words = shlex.split(exec_line.replace("%%", "%"))
    except ValueError:
        return ""
    words = [w for w in words if not (w.startswith("%") and len(w) == 2)]
    while words and (words[0] == "env" or "=" in words[0].split("/")[-1]):
        words = words[1:]
    if not words:
        return ""
    program = os.path.basename(words[0])
    if program == "flatpak" and "run" in words:
        rest = [w for w in words[words.index("run") + 1:] if not w.startswith("-")]
        return rest[0] if rest else program
    return program


def shell_surface(win: dict[str, Any]) -> bool:
    """The desktop's own surfaces, not app windows: GNOME Shell's stage, the desktop-icons extension."""
    app, title = str(win.get("app") or ""), str(win.get("title") or "")
    return app in ("gnome-shell", "plasmashell", "xdg-desktop-portal-gnome") or (app == "gjs" and title.startswith("Desktop Icons"))


def entry_refusal(name: str, entry: dict[str, str]) -> str:
    """Why a launcher entry is not started — "" when it may be."""
    if shell_by_name(name):
        return f'"{name}" is a command shell, terminal or command line by its name; launch_app does not start those'
    if entry.get("Terminal", "").strip().lower() == "true":
        return f'"{name}" runs in a terminal; launch_app does not start those'
    categories = entry.get("Categories", "")
    if "TerminalEmulator" in categories.split(";"):
        return f'"{name}" is a terminal; launch_app does not start those'
    program = exec_program(entry.get("Exec", ""))
    if not program:
        return f'Jarvis cannot tell what "{name}" starts'
    if is_shell_program(program):
        return f'"{name}" starts {program}, a command shell or script host; launch_app does not start those'
    if is_uninstaller(name, program):
        return "launch_app does not start uninstallers"
    return ""


class LinuxApps:
    """The installed apps, as the desktop's app grid lists them. Read from disk; kept a minute."""

    def __init__(self, dirs: list[str] | None = None, keep_secs: float = KEEP_SECS, clock: Callable[[], float] = time.monotonic) -> None:
        self._dirs = dirs
        self._keep = keep_secs
        self._clock = clock
        self._cached: list[App] = []
        self._entries: dict[str, dict[str, str]] = {}
        self._at = -1.0

    def apps(self) -> list[App]:
        now = self._clock()
        if self._at < 0 or now - self._at > self._keep:
            self._load()
            self._at = now
        return list(self._cached)

    def _load(self) -> None:
        seen: set[str] = set()
        apps: list[App] = []
        entries: dict[str, dict[str, str]] = {}
        language = (os.environ.get("LANG") or "").split(".")[0]
        for folder in self._dirs if self._dirs is not None else application_dirs():
            try:
                names = sorted(os.listdir(folder))
            except OSError:
                continue
            for file_name in names:
                if not file_name.endswith(".desktop") or file_name in seen:
                    continue
                seen.add(file_name)   # the first folder wins: the user's copy hides the system's
                path = os.path.join(folder, file_name)
                entry = read_entry(path)
                if not entry or entry.get("Type", "Application") != "Application":
                    continue
                if entry.get("NoDisplay", "").lower() == "true" or entry.get("Hidden", "").lower() == "true":
                    continue
                name = entry.get("Name", "").strip()
                if not name:
                    continue
                aliases = [entry.get(f"Name[{language}]", ""), entry.get(f"Name[{language.split('_')[0]}]", ""),
                           entry.get("GenericName", ""), *entry.get("Keywords", "").split(";"),
                           file_name[: -len(".desktop")].split(".")[-1], exec_program(entry.get("Exec", ""))]
                apps.append(App(name=name, kind="desktop", target=path,
                                aliases=tuple(a.strip() for a in aliases if a and a.strip() and a.strip() != name)))
                entries[path] = entry
        self._cached = apps
        self._entries = entries

    def entry(self, path: str) -> dict[str, str] | None:
        if path not in self._entries:
            got = read_entry(path)
            if got is not None:
                self._entries[path] = got
        return self._entries.get(path)

    def refusal(self, app: App) -> str:
        entry = self.entry(app.target)
        if entry is None:
            return f'"{app.name}" is not a launcher entry Jarvis can read'
        return entry_refusal(app.name, entry)

    # AppCatalog's other two (used for Windows paths and shortcuts only)
    def shortcut(self, path: str) -> Shortcut | None:
        return None

    def exists(self, path: str) -> bool:
        return os.path.isfile(path)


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


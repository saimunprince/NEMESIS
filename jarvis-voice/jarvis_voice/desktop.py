"""Every screen of the desktop, for the screen hands (hands.py, screen.py).

Windows puts all monitors on one "virtual desktop" in real pixels: the main
screen's top-left is (0, 0) and the others sit around it, so their positions
can be negative (a screen on the left has x < 0, one above has y < 0). Every
position here is in those real pixels. The hands' thread is per-monitor DPI
aware (hands._thread_init), so Windows reports real pixels at any scaling.

Pure helpers (order, bounds, corners, wording, privacy) have no Windows call
and are tested alone (tests/test_screens.py). The two readers at the bottom
(`read_screens`, `private_windows`) call Windows and must run on the hands'
thread; the rest of the engine reaches them through desk.WindowsDesk (desk.py).

The privacy rule is the same as awareness-timeline.js (PRIVATE_TITLE,
PRIVATE_APPS) and jarvis-computer/desktop_layout.py; tests keep them equal.
"""

from __future__ import annotations

import ctypes
import os
import re
from dataclasses import dataclass
from typing import Any, Iterable, Sequence

from jarvis_voice import hostos

IS_WINDOWS = os.name == "nt"


@dataclass(frozen=True)
class Screen:
    """One monitor in real pixels. `number` 1 is the main screen."""

    number: int
    left: int
    top: int
    width: int
    height: int
    primary: bool = False

    @property
    def right(self) -> int:
        return self.left + self.width

    @property
    def bottom(self) -> int:
        return self.top + self.height

    @property
    def region(self) -> tuple[int, int, int, int]:
        return (self.left, self.top, self.width, self.height)

    def contains(self, x: float, y: float) -> bool:
        return self.left <= x < self.right and self.top <= y < self.bottom


def order(raw: Iterable[tuple[int, int, int, int, bool]]) -> list[Screen]:
    """(left, top, width, height, primary) -> numbered screens: the main one first, then left to right, top to bottom."""
    items = [tuple(item) for item in raw if int(item[2]) > 0 and int(item[3]) > 0]
    items.sort(key=lambda item: (not bool(item[4]), int(item[0]), int(item[1])))
    return [Screen(index + 1, int(l), int(t), int(w), int(h), bool(p)) for index, (l, t, w, h, p) in enumerate(items)]


def bounds(screens: Sequence[Screen]) -> tuple[int, int, int, int]:
    """The box around every screen: (left, top, width, height)."""
    if not screens:
        return (0, 0, 0, 0)
    left = min(s.left for s in screens)
    top = min(s.top for s in screens)
    return (left, top, max(s.right for s in screens) - left, max(s.bottom for s in screens) - top)


def screen_at(screens: Sequence[Screen], x: float, y: float) -> Screen | None:
    for one in screens:
        if one.contains(x, y):
            return one
    return None


def stuck_corners(screens: Sequence[Screen]) -> list[tuple[int, int]]:
    """Screen corners where a thrown pointer stops: no screen goes on past the corner in any of the three outward directions.

    A corner that leads onto a neighbouring screen is left out: the pointer slides
    through it, so it cannot be hit on purpose (on a PC with a second screen on
    the left, the main screen's top-left is such a corner).
    """
    out: list[tuple[int, int]] = []
    for one in screens:
        for x, y, sx, sy in (
            (one.left, one.top, -1, -1),
            (one.right - 1, one.top, 1, -1),
            (one.left, one.bottom - 1, -1, 1),
            (one.right - 1, one.bottom - 1, 1, 1),
        ):
            if any(screen_at(screens, x + dx, y + dy) for dx, dy in ((sx, 0), (0, sy), (sx, sy))):
                continue
            if (x, y) not in out:
                out.append((x, y))
    return out


def relation(one: Screen, main: Screen) -> str:
    """Where `one` stands beside the main screen, in plain words."""
    dx = (one.left + one.width / 2) - (main.left + main.width / 2)
    dy = (one.top + one.height / 2) - (main.top + main.height / 2)
    side_by_side = one.top < main.bottom and main.top < one.bottom
    stacked = one.left < main.right and main.left < one.right
    if not side_by_side and not stacked:
        return f"{'above' if dy < 0 else 'below'} and {'left' if dx < 0 else 'right'} of screen {main.number}"
    if side_by_side or (not stacked and abs(dx) >= abs(dy)):
        return f"left of screen {main.number}" if dx < 0 else f"right of screen {main.number}"
    return f"above screen {main.number}" if dy < 0 else f"below screen {main.number}"


def describe(screens: Sequence[Screen], only: Sequence[Screen] | None = None) -> str:
    """"screen 1 (main, 1920x1080) and screen 2 (1920x1080, left of screen 1)"."""
    main = next((s for s in screens if s.primary), screens[0] if screens else None)
    parts = []
    for one in (only if only is not None else screens):
        bits = ["main" if one.primary else "", f"{one.width}x{one.height}"]
        if main is not None and one is not main and not one.primary:
            bits.append(relation(one, main))
        parts.append(f"screen {one.number} ({', '.join(b for b in bits if b)})")
    if len(parts) <= 1:
        return "".join(parts)
    return ", ".join(parts[:-1]) + " and " + parts[-1]


def covered(screens: Sequence[Screen], region: tuple[int, int, int, int]) -> list[Screen]:
    """The screens a picture of `region` shows (any overlap)."""
    left, top, width, height = region
    return [s for s in screens if s.left < left + width and left < s.right and s.top < top + height and top < s.bottom]


# ── Privacy: windows that never go into a picture ──────────────────────────

PRIVATE_TITLE = re.compile(r"\b(inprivate|incognito|private browsing|private window)\b", re.IGNORECASE)
PRIVATE_APPS = frozenset({"keepass", "keepassxc", "1password", "bitwarden", "lastpass", "dashlane", "nordpass", "enpass"})


def is_private(title: str, exe: str = "") -> bool:
    """Private browsing or a password manager (same rule as the app's awareness)."""
    name = hostos.leaf(str(exe or "")).lower()
    if name.endswith(".exe"):
        name = name[:-4]
    return bool(PRIVATE_TITLE.search(str(title or ""))) or name in PRIVATE_APPS


class Hidden(int):
    """How many private windows a picture has blacked out. `whole`: the whole picture is black, because
    a private window is open and the desktop does not say where it is (Wayland), so it cannot be
    blacked out alone. An int everywhere else (a count of 0 is falsy as before)."""

    whole: bool

    def __new__(cls, count: int, whole: bool = False) -> "Hidden":
        made = super().__new__(cls, int(count))
        made.whole = bool(whole)
        return made


WHOLE_BLANK_NOTE = (
    " The whole picture is black: {n} private window{s} (private browsing or a password manager) {verb} open and this "
    "desktop does not say where {pron} {verb}, so nothing of the screen can be shown safely. Ask the user to minimise "
    "or close {it} if you need to see the screen."
)


def whole_note(hidden: Any) -> str:
    """The sentence for a picture blacked out whole (`Hidden.whole`); "" otherwise."""
    if not getattr(hidden, "whole", False):
        return ""
    n = max(int(hidden), 1)
    many = n > 1
    return WHOLE_BLANK_NOTE.format(n=n, s="s" if many else "", verb="are" if many else "is",
                                   pron="they" if many else "it", it="them" if many else "it")


def cover(image: Any, private: Any, origin: tuple[int, int]) -> Hidden:
    """Black out the private windows (`desk.PrivateWindows`) on `image`, whose top-left is `origin`.

    A private window that cannot be placed blacks out the whole picture (fail closed)."""
    if getattr(private, "unplaced", 0):
        blank(image, [(origin[0], origin[1], origin[0] + image.width, origin[1] + image.height)], origin)
        return Hidden(private.count, whole=True)
    return Hidden(blank(image, getattr(private, "rects", ()) or (), origin))


def blank(image: Any, rects: Iterable[tuple[int, int, int, int]], origin: tuple[int, int]) -> int:
    """Paint each (left, top, right, bottom) desktop rect black on `image`, whose top-left is `origin`. Returns how many touched it."""
    from PIL import ImageDraw

    draw = ImageDraw.Draw(image)
    count = 0
    for left, top, right, bottom in rects:
        box = (max(left - origin[0], 0), max(top - origin[1], 0), min(right - origin[0], image.width), min(bottom - origin[1], image.height))
        if box[2] <= box[0] or box[3] <= box[1]:
            continue
        draw.rectangle((box[0], box[1], box[2] - 1, box[3] - 1), fill=(0, 0, 0))
        count += 1
    return count


# ── Windows readers (call on the hands' thread: it is per-monitor DPI aware) ──

if IS_WINDOWS:
    from ctypes import wintypes

    _user32 = ctypes.WinDLL("user32", use_last_error=True)
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    try:
        _dwmapi = ctypes.WinDLL("dwmapi")
    except OSError:  # very old Windows: no cloaked check, plain window rects
        _dwmapi = None

    class _MonitorInfo(ctypes.Structure):
        _fields_ = [("cbSize", wintypes.DWORD), ("rcMonitor", wintypes.RECT), ("rcWork", wintypes.RECT), ("dwFlags", wintypes.DWORD)]

    _MONITORENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HMONITOR, wintypes.HDC, ctypes.POINTER(wintypes.RECT), wintypes.LPARAM)
    _WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    _user32.EnumDisplayMonitors.argtypes = [wintypes.HDC, ctypes.c_void_p, _MONITORENUMPROC, wintypes.LPARAM]
    _user32.GetMonitorInfoW.argtypes = [wintypes.HMONITOR, ctypes.POINTER(_MonitorInfo)]
    _user32.EnumWindows.argtypes = [_WNDENUMPROC, wintypes.LPARAM]
    _user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    _user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    _user32.IsWindowVisible.argtypes = [wintypes.HWND]
    _user32.IsIconic.argtypes = [wintypes.HWND]
    _user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
    _user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    _kernel32.OpenProcess.restype = wintypes.HANDLE
    _kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    _kernel32.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
    _kernel32.CloseHandle.argtypes = [wintypes.HANDLE]

_MONITORINFOF_PRIMARY = 1
_PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
_DWMWA_EXTENDED_FRAME_BOUNDS = 9
_DWMWA_CLOAKED = 14


def read_screens() -> list[Screen]:
    """Every monitor as Windows has it right now (real pixels)."""
    if not IS_WINDOWS:
        return []
    raw: list[tuple[int, int, int, int, bool]] = []

    def each(handle: Any, _dc: Any, _rect: Any, _data: Any) -> bool:
        info = _MonitorInfo()
        info.cbSize = ctypes.sizeof(_MonitorInfo)
        if _user32.GetMonitorInfoW(handle, ctypes.byref(info)):
            r = info.rcMonitor
            raw.append((r.left, r.top, r.right - r.left, r.bottom - r.top, bool(info.dwFlags & _MONITORINFOF_PRIMARY)))
        return True

    _user32.EnumDisplayMonitors(None, None, _MONITORENUMPROC(each), 0)
    return order(raw)


def _exe_of(hwnd: Any) -> str:
    pid = wintypes.DWORD()
    _user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    handle = _kernel32.OpenProcess(_PROCESS_QUERY_LIMITED_INFORMATION, False, pid.value)
    if not handle:
        return ""
    try:
        size = wintypes.DWORD(1024)
        buffer = ctypes.create_unicode_buffer(size.value)
        return buffer.value if _kernel32.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(size)) else ""
    finally:
        _kernel32.CloseHandle(handle)


def _shown_rect(hwnd: Any) -> tuple[int, int, int, int] | None:
    """The window's rect on screen, or None when it is hidden, minimised or cloaked (another virtual desktop)."""
    if not _user32.IsWindowVisible(hwnd) or _user32.IsIconic(hwnd):
        return None
    rect = wintypes.RECT()
    if _dwmapi is not None:
        cloaked = wintypes.DWORD()
        if _dwmapi.DwmGetWindowAttribute(hwnd, _DWMWA_CLOAKED, ctypes.byref(cloaked), ctypes.sizeof(cloaked)) == 0 and cloaked.value:
            return None
        if _dwmapi.DwmGetWindowAttribute(hwnd, _DWMWA_EXTENDED_FRAME_BOUNDS, ctypes.byref(rect), ctypes.sizeof(rect)) != 0:
            _user32.GetWindowRect(hwnd, ctypes.byref(rect))
    else:
        _user32.GetWindowRect(hwnd, ctypes.byref(rect))
    if rect.right <= rect.left or rect.bottom <= rect.top:
        return None
    return (rect.left, rect.top, rect.right, rect.bottom)


def private_windows() -> list[tuple[int, int, int, int]]:
    """Rects (left, top, right, bottom) of the private windows showing on any screen right now."""
    if not IS_WINDOWS:
        return []
    found: list[tuple[int, int, int, int]] = []

    def each(hwnd: Any, _data: Any) -> bool:
        try:
            rect = _shown_rect(hwnd)
            if rect is None:
                return True
            length = _user32.GetWindowTextLengthW(hwnd)
            title = ""
            if length > 0:
                buffer = ctypes.create_unicode_buffer(length + 1)
                _user32.GetWindowTextW(hwnd, buffer, length + 1)
                title = buffer.value
            if is_private(title, _exe_of(hwnd)):
                found.append(rect)
        except Exception:  # noqa: BLE001 - one odd window must not stop the list
            pass
        return True

    _user32.EnumWindows(_WNDENUMPROC(each), 0)
    return found

"""Every screen of the desktop, for the computer agent (runner.py) and its glow/HUD (overlay_hud.py).

Windows puts all monitors on one "virtual desktop" in real pixels: the main
screen's top-left is (0, 0) and the others sit around it, so positions can be
negative (a screen on the left has x < 0, one above has y < 0). Both processes
that use this file are per-monitor DPI aware (they set it before anything
else), so every number here is a real pixel at any display scaling, and a
screenshot pixel (before it is shrunk for the model) is exactly a desktop pixel
minus the desktop's top-left corner.

Pure helpers are tested alone (tests/test_desktop_layout.py). The engine's
screen hands have the same rules in jarvis-voice/jarvis_voice/desktop.py; the
privacy rule is also awareness-timeline.js. Tests keep them equal.
"""

from __future__ import annotations

import ctypes
import os
import re
from dataclasses import dataclass
from typing import Any, Iterable, List, Optional, Sequence, Tuple

IS_WINDOWS = os.name == "nt"

# The model's screenshot: one screen at most this long on its long side (the
# size this pipeline is accurate at), and the whole desktop picture at most
# this long, so three or more screens are shrunk a little more.
SCREEN_MAX_DIM = 1920
DESKTOP_MAX_DIM = 3840


@dataclass(frozen=True)
class Screen:
    """One monitor in real pixels. `number` 1 is the main screen."""

    number: int
    left: int
    top: int
    width: int
    height: int
    primary: bool = False
    scale: float = 1.0

    @property
    def right(self) -> int:
        return self.left + self.width

    @property
    def bottom(self) -> int:
        return self.top + self.height

    def contains(self, x: float, y: float) -> bool:
        return self.left <= x < self.right and self.top <= y < self.bottom


def order(raw: Iterable[tuple]) -> List[Screen]:
    """(left, top, width, height, primary[, scale]) -> numbered screens: main first, then left to right, top to bottom."""
    items = [tuple(item) for item in raw if int(item[2]) > 0 and int(item[3]) > 0]
    items.sort(key=lambda item: (not bool(item[4]), int(item[0]), int(item[1])))
    return [Screen(i + 1, int(it[0]), int(it[1]), int(it[2]), int(it[3]), bool(it[4]), float(it[5]) if len(it) > 5 else 1.0)
            for i, it in enumerate(items)]


def bounds(screens: Sequence[Screen]) -> Tuple[int, int, int, int]:
    """The box around every screen: (left, top, width, height)."""
    if not screens:
        return (0, 0, 0, 0)
    left = min(s.left for s in screens)
    top = min(s.top for s in screens)
    return (left, top, max(s.right for s in screens) - left, max(s.bottom for s in screens) - top)


def screen_at(screens: Sequence[Screen], x: float, y: float) -> Optional[Screen]:
    for one in screens:
        if one.contains(x, y):
            return one
    return None


def stuck_corners(screens: Sequence[Screen]) -> List[Tuple[int, int]]:
    """Screen corners where a thrown pointer stops (no screen goes on past it in any outward direction).

    These are the emergency-stop points. A corner that leads onto a neighbouring
    screen is left out: the pointer slides through it, so nobody can hit it on
    purpose (with a second screen on the left, the main screen's top-left).
    """
    out: List[Tuple[int, int]] = []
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


def picture_size(screens: Sequence[Screen], box: Tuple[int, int, int, int]) -> Tuple[int, int]:
    """The model's picture of `box`: each screen shrunk as a lone screen would be, the whole within DESKTOP_MAX_DIM."""
    width, height = max(int(box[2]), 1), max(int(box[3]), 1)
    biggest = max([max(s.width, s.height) for s in screens] or [max(width, height)])
    scale = min(1.0, SCREEN_MAX_DIM / max(biggest, 1), DESKTOP_MAX_DIM / max(width, height))
    return max(1, round(width * scale)), max(1, round(height * scale))


def layout_key(screens: Sequence[Screen]) -> Tuple:
    """Equal keys = same arrangement (used to notice a screen added, removed, moved or rescaled)."""
    return tuple((s.left, s.top, s.width, s.height, s.primary, round(s.scale, 3)) for s in screens)


# ── Privacy: windows that never go into a picture ──────────────────────────

PRIVATE_TITLE = re.compile(r"\b(inprivate|incognito|private browsing|private window)\b", re.IGNORECASE)
PRIVATE_APPS = frozenset({"keepass", "keepassxc", "1password", "bitwarden", "lastpass", "dashlane", "nordpass", "enpass"})


def is_private(title: str, exe: str = "") -> bool:
    """Private browsing or a password manager (same rule as the app's awareness)."""
    # Either separator: os.path.basename on Linux does not split a Windows path.
    name = str(exe or "").replace("\\", "/").rstrip("/").rsplit("/", 1)[-1].lower()
    if name.endswith(".exe"):
        name = name[:-4]
    return bool(PRIVATE_TITLE.search(str(title or ""))) or name in PRIVATE_APPS


def blank(image: Any, rects: Iterable[Tuple[int, int, int, int]], origin: Tuple[int, int]) -> int:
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


# ── Windows readers ─────────────────────────────────────────────────────────

if IS_WINDOWS:
    from ctypes import wintypes

    _user32 = ctypes.WinDLL("user32", use_last_error=True)
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    try:
        _shcore = ctypes.WinDLL("shcore")
    except OSError:
        _shcore = None
    try:
        _dwmapi = ctypes.WinDLL("dwmapi")
    except OSError:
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
_MDT_EFFECTIVE_DPI = 0
_PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
_DWMWA_EXTENDED_FRAME_BOUNDS = 9
_DWMWA_CLOAKED = 14


def read_screens() -> List[Screen]:
    """Every monitor as Windows has it right now (real pixels, with its scale)."""
    if not IS_WINDOWS:
        return []
    raw: List[tuple] = []

    def each(handle: Any, _dc: Any, _rect: Any, _data: Any) -> bool:
        info = _MonitorInfo()
        info.cbSize = ctypes.sizeof(_MonitorInfo)
        if _user32.GetMonitorInfoW(handle, ctypes.byref(info)):
            r = info.rcMonitor
            scale = 1.0
            if _shcore is not None:
                dx, dy = wintypes.UINT(), wintypes.UINT()
                try:
                    if _shcore.GetDpiForMonitor(handle, _MDT_EFFECTIVE_DPI, ctypes.byref(dx), ctypes.byref(dy)) == 0 and dx.value:
                        scale = dx.value / 96.0
                except Exception:  # noqa: BLE001 - scale is only for drawing sizes
                    pass
            raw.append((r.left, r.top, r.right - r.left, r.bottom - r.top, bool(info.dwFlags & _MONITORINFOF_PRIMARY), scale))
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


def _shown_rect(hwnd: Any) -> Optional[Tuple[int, int, int, int]]:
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


def private_windows() -> List[Tuple[int, int, int, int]]:
    """Rects (left, top, right, bottom) of the private windows showing on any screen right now."""
    if not IS_WINDOWS:
        return []
    found: List[Tuple[int, int, int, int]] = []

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


def grab_desktop() -> Tuple[Any, Tuple[int, int], int]:
    """A picture of every screen at once, as they are arranged (gaps black), private windows blacked out.

    Returns (image, its top-left desktop pixel, how many private windows were blacked out).
    The glow/HUD windows are not in it: they are excluded from capture (overlay_hud.py).
    """
    from PIL import ImageGrab

    screens = read_screens()
    left, top, width, height = bounds(screens)
    if width <= 0 or height <= 0:
        # No screen list: the main screen alone, whose top-left is desktop (0, 0). Private windows
        # are blacked out on this path too; a picture never leaves here unchecked.
        image = ImageGrab.grab()
        return image, (0, 0), blank(image, private_windows(), (0, 0))
    image = ImageGrab.grab(bbox=(left, top, left + width, top + height), all_screens=True)
    hidden = blank(image, private_windows(), (left, top))
    return image, (left, top), hidden

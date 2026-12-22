"""Every screen of the desktop, for the glow/HUD (overlay_hud.py).

Windows puts all monitors on one "virtual desktop" in real pixels: the main
screen's top-left is (0, 0) and the others sit around it, so positions can be
negative (a screen on the left has x < 0, one above has y < 0). The HUD process
is per-monitor DPI aware (it sets it before anything else), so every number
here is a real pixel at any display scaling.

Pure helpers are tested alone (tests/test_desktop_layout.py). The engine's
screen hands have their own copy of the screen rules in
jarvis-voice/jarvis_voice/desktop.py.
"""

from __future__ import annotations

import ctypes
import os
from dataclasses import dataclass
from typing import Any, Iterable, List, Optional, Sequence, Tuple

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


def screen_at(screens: Sequence[Screen], x: float, y: float) -> Optional[Screen]:
    for one in screens:
        if one.contains(x, y):
            return one
    return None


def layout_key(screens: Sequence[Screen]) -> Tuple:
    """Equal keys = same arrangement (used to notice a screen added, removed, moved or rescaled)."""
    return tuple((s.left, s.top, s.width, s.height, s.primary, round(s.scale, 3)) for s in screens)


# ── Windows readers ─────────────────────────────────────────────────────────

if IS_WINDOWS:
    from ctypes import wintypes

    _user32 = ctypes.WinDLL("user32", use_last_error=True)
    try:
        _shcore = ctypes.WinDLL("shcore")
    except OSError:
        _shcore = None

    class _MonitorInfo(ctypes.Structure):
        _fields_ = [("cbSize", wintypes.DWORD), ("rcMonitor", wintypes.RECT), ("rcWork", wintypes.RECT), ("dwFlags", wintypes.DWORD)]

    _MONITORENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HMONITOR, wintypes.HDC, ctypes.POINTER(wintypes.RECT), wintypes.LPARAM)
    _user32.EnumDisplayMonitors.argtypes = [wintypes.HDC, ctypes.c_void_p, _MONITORENUMPROC, wintypes.LPARAM]
    _user32.GetMonitorInfoW.argtypes = [wintypes.HMONITOR, ctypes.POINTER(_MonitorInfo)]

_MONITORINFOF_PRIMARY = 1
_MDT_EFFECTIVE_DPI = 0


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

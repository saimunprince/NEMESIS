"""Which part of the desktop to look at: one window (by handle or title) or one rectangle.

Plan Phase 2. Every position is in real desktop pixels, the same as the screen hands
(desktop.py): the main screen's top-left is (0, 0), other screens may sit at negative positions.

The capture itself is the hands' own (`hands.Hands._grab`, called, not copied): it runs on the
hands' thread, which is per-monitor DPI aware, so window rectangles and pictures are both in real
pixels at any scaling, and private windows (private browsing, password managers) are painted
black before anything else sees the picture (desktop.private_windows).

A window's picture is the screen inside its rectangle: anything lying on top of the window is in
it too. A private window is never pictured: asking for one by name is refused.

The window list and the window in front come from the hands' desk (desk.py): Windows' own readers
below, or a Linux desktop's AT-SPI. Wayland does not say where a window is: such a window has no
rectangle, and asking for it is answered with a plain reason (look at the whole screen instead).

The Windows readers here run on the hands' thread (`Capturer` sends them there). The rest is pure
and tested alone. All of this file is original code written for this project.
"""

from __future__ import annotations

import ctypes
import os
from dataclasses import dataclass
from typing import Any, Callable, Sequence

from jarvis_voice import desktop

from jarvis_voice import hostos  # noqa: E402 - the OS is read in the platform layer only
IS_WINDOWS = hostos.on_windows()

Region = tuple[int, int, int, int]   # left, top, width, height
Rect = tuple[int, int, int, int]     # left, top, right, bottom

PRIVATE = "That window is private (private browsing or a password manager); it is never read or pictured."
FRONT_WORDS = frozenset({"", "front", "foreground", "active", "focused", "current"})
TITLE_MAX_CHARS = 120


class VisionError(Exception):
    """The area cannot be looked at. Text is English: it goes to the brain."""


@dataclass(frozen=True)
class WindowInfo:
    handle: int
    title: str
    exe: str
    rect: Rect | None   # None: the desktop does not say where it is (Wayland)
    dpi: int = 96

    @property
    def private(self) -> bool:
        return desktop.is_private(self.title, self.exe)


@dataclass(frozen=True)
class Area:
    """A part of the desktop to picture, and how to name it to the brain."""

    region: Region
    label: str
    handle: int | None = None
    dpi: int | None = None


def clean_title(text: Any, limit: int = TITLE_MAX_CHARS) -> str:
    """A window title is screen content: one line, no double quotes, cut."""
    words = " ".join(str(text or "").replace('"', "'").split())
    return words if len(words) <= limit else words[: limit - 1].rstrip() + "…"


def clip(region: Region, screens: Sequence[desktop.Screen]) -> Region | None:
    """`region` cut to the box around every screen; None when nothing of it is on a screen."""
    if not screens:
        return region if region[2] > 0 and region[3] > 0 else None
    left, top, width, height = desktop.bounds(screens)
    x0, y0 = max(region[0], left), max(region[1], top)
    x1, y1 = min(region[0] + region[2], left + width), min(region[1] + region[3], top + height)
    if x1 <= x0 or y1 <= y0 or not desktop.covered(screens, (x0, y0, x1 - x0, y1 - y0)):
        return None
    return (x0, y0, x1 - x0, y1 - y0)


def window_spec(value: Any) -> int | str:
    """The `window` argument: a handle (number) or words of a title; "" / "front" = the window in front."""
    if isinstance(value, bool):
        raise VisionError("window must be a window's handle number or words from its title.")
    if isinstance(value, int):
        return value
    text = " ".join(str(value or "").split())
    if text.isdigit() and len(text) <= 20:
        return int(text)
    return "" if text.lower() in FRONT_WORDS else text


def pick_window(spec: int | str, windows: Sequence[WindowInfo], front: int = 0) -> WindowInfo | None:
    """The window `spec` names, from `windows` in z-order (topmost first).

    A number is a handle. Words: an exact title first (case ignored), else the topmost window whose
    title contains them. "" is the window in front (`front`).
    """
    if isinstance(spec, int):
        return next((w for w in windows if w.handle == spec), None)
    if spec == "":
        return next((w for w in windows if w.handle == front), None)
    wanted = spec.lower()
    exact = [w for w in windows if w.title.lower() == wanted]
    if exact:
        return exact[0]
    return next((w for w in windows if wanted in w.title.lower()), None)


# Windows readers. They run on the hands' thread, which is per-monitor DPI aware.

if IS_WINDOWS:
    from ctypes import wintypes

    _user32 = ctypes.WinDLL("user32", use_last_error=True)
    _WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    _user32.EnumWindows.argtypes = [_WNDENUMPROC, wintypes.LPARAM]
    _user32.GetForegroundWindow.restype = wintypes.HWND
    _user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    _user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    try:
        _get_dpi = _user32.GetDpiForWindow
        _get_dpi.argtypes = [wintypes.HWND]
        _get_dpi.restype = wintypes.UINT
    except AttributeError:  # Windows before 10 (1607): no per-window DPI; real pixels still hold
        _get_dpi = None


def _title(hwnd: Any) -> str:
    length = _user32.GetWindowTextLengthW(hwnd)
    if length <= 0:
        return ""
    buffer = ctypes.create_unicode_buffer(length + 1)
    _user32.GetWindowTextW(hwnd, buffer, length + 1)
    return buffer.value


def _dpi(hwnd: Any) -> int:
    try:
        return int(_get_dpi(hwnd)) if _get_dpi is not None else 96
    except OSError:
        return 96


def read_windows() -> list[WindowInfo]:
    """Every shown top-level window with a title, topmost first (real pixels). Hands' thread only."""
    if not IS_WINDOWS:
        return []
    found: list[WindowInfo] = []

    def each(hwnd: Any, _data: Any) -> bool:
        try:
            rect = desktop._shown_rect(hwnd)   # visible, not minimised, not cloaked (desktop.py)
            if rect is None:
                return True
            title = _title(hwnd)
            if title.strip():
                found.append(WindowInfo(int(hwnd), title, desktop._exe_of(hwnd), rect, _dpi(hwnd)))
        except Exception:  # noqa: BLE001 - one odd window must not stop the list
            pass
        return True

    _user32.EnumWindows(_WNDENUMPROC(each), 0)
    return found


def front_window() -> int:
    """The handle of the window in front (0 when none). Hands' thread only."""
    if not IS_WINDOWS:
        return 0
    return int(_user32.GetForegroundWindow() or 0)


# Capture, always through the hands.


class Capturer:
    """Pictures of one window or one rectangle, on the hands' thread, private windows blacked out.

    `grab(region) -> (PIL image, private windows hidden)`, `windows()`, `front()` and `screens()`
    default to the hands' desk (desk.py: Windows' readers, or AT-SPI on Linux); tests give stand-ins.
    """

    def __init__(
        self,
        hands: Any,
        *,
        grab: Callable[[Region], tuple[Any, int]] | None = None,
        windows: Callable[[], list[WindowInfo]] | None = None,
        front: Callable[[], int] | None = None,
    ) -> None:
        self._hands = hands
        self._grab_fn = grab if grab is not None else self._hands_grab
        self._windows_fn = windows
        self._front_fn = front

    def _desk(self) -> Any:
        from jarvis_voice import desk

        reads = getattr(self._hands, "reads", None)
        return reads if reads is not None else desk.current()

    def _desk_read(self) -> tuple[list[WindowInfo], int]:
        """The desk's open windows that are not minimised, in its order (topmost first on Windows), and
        the handle of the one in front (from the same list when the desk marks it)."""
        d = self._desk()
        opened = d.open_windows()
        windows = [WindowInfo(w.handle, w.title, w.app, w.rect, w.dpi) for w in opened
                   if not w.minimised and w.shown is not False and w.title.strip()]
        front = next((w.handle for w in opened if w.front), 0)
        if not front:
            info = d.front_window()
            front = int(info.hwnd) if info is not None else 0
        return windows, front

    def _hands_grab(self, region: Region) -> tuple[Any, int]:
        # Bound to these hands (a stand-in may give a plain function: an instance attribute or a staticmethod).
        grab = getattr(self._hands, "_grab", None)
        if grab is None:
            raise VisionError("These screen hands cannot take a picture.")
        return grab(region)

    async def screens(self) -> list[desktop.Screen]:
        return list(await self._hands.run(self._hands.screens))

    async def whole(self) -> Area:
        screens = await self.screens()
        box = desktop.bounds(screens)
        if box[2] <= 0 or box[3] <= 0:
            raise VisionError("No screen was found.")
        return Area(box, "every screen")

    async def rect_area(self, region: Region, label: str = "that part of the screen") -> Area:
        if region[2] < 4 or region[3] < 4:
            raise VisionError("That area is too small: give two opposite corners at least a few pixels apart.")
        inside = clip(region, await self.screens())
        if inside is None:
            raise VisionError("That area is not on any screen.")
        return Area(inside, label)

    async def window_area(self, value: Any) -> Area:
        spec = window_spec(value)
        windows, front = await self._hands.run(self._read)
        found = pick_window(spec, windows, front)
        if found is None:
            if spec == "":
                raise VisionError("No window is in front right now.")
            what = f"handle {spec}" if isinstance(spec, int) else f'"{clean_title(spec, 60)}" in its title'
            raise VisionError(f"No open, shown window has {what}. It may be minimised or on another virtual desktop.")
        if found.private:
            raise VisionError(PRIVATE)
        if found.rect is None:
            from jarvis_voice import desk

            raise VisionError(f'The window "{clean_title(found.title, 60)}" is open. {desk.NO_POSITIONS}')
        left, top, right, bottom = found.rect
        inside = clip((left, top, right - left, bottom - top), await self.screens())
        if inside is None:
            raise VisionError(f'The window "{clean_title(found.title, 60)}" is not on any screen right now.')
        return Area(inside, f'the window "{clean_title(found.title, 60)}"', found.handle, found.dpi)

    def _read(self) -> tuple[list[WindowInfo], int]:
        if self._windows_fn is None or self._front_fn is None:
            windows, front = self._desk_read()
            return (self._windows_fn() if self._windows_fn is not None else windows,
                    self._front_fn() if self._front_fn is not None else front)
        return self._windows_fn(), self._front_fn()

    async def grab(self, area: Area) -> tuple[Any, int]:
        """(PIL picture of the area, how many private windows were blacked out)."""
        return await self._hands.run(self._grab_fn, area.region)

    async def grab_then(self, area: Area, then: Callable[[Any], Any]) -> tuple[Any, int, Any]:
        """(picture, private windows blacked out, `then(picture)`), both done on the hands' thread,
        so the picture work (a fingerprint) never holds up the engine's event loop."""

        def both(region: Region) -> tuple[Any, int, Any]:
            image, hidden = self._grab_fn(region)
            return image, hidden, then(image)

        return await self._hands.run(both, area.region)

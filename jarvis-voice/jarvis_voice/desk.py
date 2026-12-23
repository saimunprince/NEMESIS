"""The desk: what is in front, what has the keyboard focus, which windows are open and which are private.

One interface on every OS. The screen hands' checks (action_checks via hands.Hands), the vision
tools' window areas (vision/regions.py), the walkthrough's focus watch (walkthrough.read_focus), the
teach recorder's focused box (teach/watch.py) and the conversation's awareness of the window in front
(floor.py) all ask a desk, never the OS themselves:

  - `WindowsDesk` (here) reads Windows itself: the foreground window, UI Automation's focused
    element, the shown windows with their rectangles (real pixels).
  - `linux_hands.LinuxDesk` reads a Linux desktop through AT-SPI (linux_screen_helper.py). Wayland
    does not say where a window is: `positions` is False, rectangles are None, and a private window
    that is open but cannot be placed is reported as `unplaced` (a picture is then blacked out whole).
  - `NO_DESK` answers "unknown" to everything (another OS, or the reads are switched off).

`current()` is the desk of the machine the engine runs on. The privacy rule is desktop.is_private,
shared by every desk (`private_of`); nothing here copies it.
"""

from __future__ import annotations

import threading
from dataclasses import dataclass
from typing import Any, Iterable, Optional, Protocol

from jarvis_voice import action_checks, desktop, hostos

Rect = tuple[int, int, int, int]   # left, top, right, bottom (real desktop pixels)

# The window in front: handle (hwnd on Windows, a window id on Linux), title, class, program, process.
FrontWindow = action_checks.WindowInfo

NO_POSITIONS = ("This desktop does not say where windows are (Wayland), so a window cannot be cut out of the screen; "
                "look at the whole screen instead.")


@dataclass(frozen=True)
class Focused:
    """The control with the keyboard focus: kind, name, box (None when the desktop does not say) and
    whether it is a password box (None = could not tell). Never its value."""

    role: str
    name: str
    rect: Optional[Rect] = None
    password: Optional[bool] = None


@dataclass(frozen=True)
class OpenWindow:
    """One open top-level window. `rect` None = its place is not known (Wayland)."""

    handle: int
    title: str
    app: str
    pid: int = 0
    rect: Optional[Rect] = None
    front: bool = False
    minimised: bool = False
    shown: Optional[bool] = None   # None = the desktop does not say (counted as shown for privacy)
    dpi: int = 96

    @property
    def private(self) -> bool:
        return desktop.is_private(self.title, self.app)


@dataclass(frozen=True)
class PrivateWindows:
    """Private windows that may be on a screen: placed ones by rect, and how many cannot be placed."""

    rects: tuple[Rect, ...] = ()
    unplaced: int = 0
    front: bool = False   # the window in front is one of them

    @property
    def count(self) -> int:
        return len(self.rects) + self.unplaced


def private_of(windows: Iterable[OpenWindow]) -> PrivateWindows:
    """The privacy rule over a window list, the same on every desk: a private window that is not
    minimised and not known to be hidden counts. One with no place cannot be blacked out alone."""
    rects: list[Rect] = []
    unplaced, front = 0, False
    for win in windows:
        if win.minimised or win.shown is False or not win.private:
            continue
        front = front or win.front
        if win.rect is not None:
            rects.append(win.rect)
        else:
            unplaced += 1
    return PrivateWindows(tuple(rects), unplaced, front)


class Desk(Protocol):
    positions: bool

    def front_window(self) -> Optional[FrontWindow]: ...

    def focused(self, timeout_s: float = ...) -> Optional[Focused]: ...

    def focused_password(self, timeout_s: float = ...) -> Optional[bool]: ...

    def open_windows(self) -> list[OpenWindow]: ...

    def private_windows(self) -> PrivateWindows: ...


class NoDesk:
    """Nothing can be read: every answer is "unknown"."""

    positions = False

    def front_window(self) -> Optional[FrontWindow]:
        return None

    def focused(self, timeout_s: float = 0.5) -> Optional[Focused]:  # noqa: ARG002
        return None

    def focused_password(self, timeout_s: float = 0.5) -> Optional[bool]:  # noqa: ARG002
        return None

    def open_windows(self) -> list[OpenWindow]:
        return []

    def private_windows(self) -> PrivateWindows:
        return PrivateWindows()


NO_DESK = NoDesk()

# IUIAutomation::GetFocusedElement (the slot action_checks.py uses).
_A_GET_FOCUSED_ELEMENT = 8


class WindowsDesk:
    """Windows' own readers. The window readers must run on the hands' thread (per-monitor DPI aware);
    the focus reads run their own time-boxed thread (uia._timed). Off Windows every answer is unknown."""

    positions = True

    def front_window(self) -> Optional[FrontWindow]:
        return action_checks.foreground_window()

    def focused(self, timeout_s: float = 0.5) -> Optional[Focused]:
        if not hostos.on_windows():
            return None
        import ctypes

        from jarvis_voice import uia

        def work() -> Optional[Focused]:
            with uia._Uia() as reader:  # noqa: SLF001 - same package: one IUIAutomation, released on exit
                out = ctypes.c_void_p()
                method = uia._method(reader._uia, _A_GET_FOCUSED_ELEMENT, ctypes.POINTER(ctypes.c_void_p))  # noqa: SLF001
                if method(ctypes.byref(out)) < 0 or not out.value:
                    return None
                node = reader._keep(out.value)  # noqa: SLF001
                if node is None:
                    return None
                return Focused(str(node.role or ""), uia.clean(node.name, 80), tuple(int(v) for v in node.rect), bool(node.is_password))

        try:
            finished, result = uia._timed(work, timeout_s, "jarvis-desk-focus")  # noqa: SLF001
        except Exception:  # noqa: BLE001 - unknown focus, never an error
            return None
        return result if finished else None

    def focused_password(self, timeout_s: float = action_checks.CheckLimits.focus_timeout_s) -> Optional[bool]:
        return action_checks.focused_is_password(timeout_s)

    def field_check(self, timeout_s: float = action_checks.CheckLimits.focus_timeout_s) -> Optional[action_checks.FieldCheck]:
        """Freefall audit F5: a password box, a box named for a PIN or a code, or "could not tell". Only Windows' desk
        has it (the hands fall back to focused_password on the others)."""
        return action_checks.focused_field(timeout_s)

    def focused_value(self, timeout_s: float = action_checks.CheckLimits.focus_timeout_s) -> Optional[action_checks.FieldValue]:
        """Freefall audit F1: the focused box's text, for the read-back after typing (never a secret box's)."""
        return action_checks.focused_value(timeout_s)

    def open_windows(self) -> list[OpenWindow]:
        from jarvis_voice.vision import regions

        front = regions.front_window()
        return [OpenWindow(handle=w.handle, title=w.title, app=w.exe, rect=w.rect, front=w.handle == front, shown=True, dpi=w.dpi)
                for w in regions.read_windows()]

    def private_windows(self) -> PrivateWindows:
        # desktop.private_windows lists every shown window (untitled ones too) with the same rule.
        return PrivateWindows(tuple(desktop.private_windows()), 0)


_windows_desk: Optional[WindowsDesk] = None
_lock = threading.Lock()


def windows_desk() -> WindowsDesk:
    global _windows_desk
    with _lock:
        if _windows_desk is None:
            _windows_desk = WindowsDesk()
        return _windows_desk


def current() -> Any:
    """The desk of this machine: Windows' own, a Linux desktop's AT-SPI, a Mac's Quartz and Accessibility
    (screen_desks.reads_desk), or one that knows nothing."""
    if hostos.on_windows():
        return windows_desk()
    from jarvis_voice import screen_desks

    try:
        found = screen_desks.reads_desk()
    except Exception:  # noqa: BLE001 - unknown, never an error
        found = None
    return found if found is not None else NO_DESK

"""The one resolver for the screen hands' desk (docs/PLATFORM_ARCHITECTURE.md section 1, rule 1).

Shared code (hands.py, config.py, capabilities.py, desk.py, screen.py) asks this module which desk the
screen hands use; it never reads the OS itself. Each environment's desk is its own module:

  windows          hands.py / desk.WindowsDesk (SendInput, UI Automation): the hands need no desk object
  wayland-portal   linux_hands.LinuxDesk (RemoteDesktop portal + AT-SPI)
  x11              linux_x11_desk.X11Desk (xdotool + AT-SPI)
  macos            mac_desk.MacDesk (Quartz + Accessibility)

The answer rests on the backend that is really there (the portal helper, xdotool, pyobjc), not on the
name of the OS: each module's `route()` checks its own backend and says why not in plain words.
"""

from __future__ import annotations

import threading
from typing import Any

from jarvis_voice import hostos

_shared: Any = None
_lock = threading.Lock()


def route() -> tuple[str, str]:
    """(kind, why not): kind is "windows", "wayland-portal", "x11", "macos" or "" with the reason."""
    if hostos.on_windows():
        return "windows", ""
    from jarvis_voice import linux_hands

    kind, why = linux_hands.route()
    if kind or why:
        return kind, why
    from jarvis_voice import mac_desk

    return mac_desk.route()


def any_supported() -> bool:
    """Do the screen hands have a way in on this machine?"""
    return bool(route()[0])


def unavailable_reason() -> str:
    """'' when the hands have a desk here; otherwise "unavailable: <reason>" (plain English, for the brain)."""
    kind, why = route()
    if kind:
        return ""
    return f"unavailable: {why}" if why else ""


def shared_desk() -> Any:
    """The desk object the hands work through off Windows (one per engine), or None (Windows, or no backend)."""
    global _shared
    kind = route()[0]
    if kind in ("", "windows"):
        return None
    with _lock:
        if _shared is None:
            if kind == "macos":
                from jarvis_voice import mac_desk

                _shared = mac_desk.MacDesk()
            else:
                from jarvis_voice import linux_hands

                _shared = linux_hands.shared_desk()
        return _shared


def reads_desk() -> Any:
    """The desk that answers "what is in front, what has the focus" off Windows, or None (desk.NO_DESK then).
    Linux reads AT-SPI without a screen-sharing session; a Mac reads Quartz and Accessibility."""
    if hostos.on_windows():
        return None
    if hostos.on_linux():
        from jarvis_voice import linux_hands

        return linux_hands.shared_desk() if linux_hands.reads_supported() else None
    return shared_desk()


def finder_for(desk: Any) -> Any:
    """The controls-by-name reader (uia.Finder) for a desk object of this module."""
    from jarvis_voice import mac_desk

    if isinstance(desk, mac_desk.MacDesk):
        return mac_desk.MacFinder(desk)
    from jarvis_voice import linux_hands

    return linux_hands.LinuxFinder(desk)

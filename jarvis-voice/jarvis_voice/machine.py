"""What this machine is and has: the brain's picture of the system it lives on.

Jarvis is one assistant on every computer. Instead of a fixed feature per task and per system
("volume on Windows", "volume on Linux"), the brain is told what this machine really has and does
the task itself with its general tools (commands, the screen, files). This module reads that, once
and cheaply, with no model and nothing changed:

  - the system, its desktop and session (Wayland / X11 / Windows), the shell
  - the package managers and the command-line tools present, grouped by what they are for
    (sound, screen brightness, network, Bluetooth, media players, settings, power, clipboard ...)
  - processors, memory, the default web browser

Only names found on PATH are reported, never anything the user typed or keeps. The result is kept
for KEEP_SECS; `about()` is the short block that goes under "About this PC" in the prompts.

Off in the tests (tests/__init__.py sets JARVIS_MACHINE_PROFILE=off), so prompts do not depend on
the machine the tests run on.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import threading
import time
from dataclasses import dataclass, field
from typing import Callable

from jarvis_voice import hostos

KEEP_SECS = 600.0
COMMAND_TIMEOUT_S = 2.0

PACKAGE_MANAGERS = ("apt", "dnf", "pacman", "zypper", "flatpak", "snap", "brew", "winget", "choco", "scoop")
# App stores that sit beside the system's own package manager: named after it, as the other way.
APP_STORES = ("flatpak", "snap")

# What a tool is for -> the tools that do it. Checked by name on PATH, the same on every system.
TOOL_GROUPS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("sound", ("pactl", "wpctl", "amixer", "pamixer")),
    ("screen brightness", ("brightnessctl", "light", "ddcutil")),
    ("network and Wi-Fi", ("nmcli", "iwctl", "rfkill", "netsh")),
    ("Bluetooth", ("bluetoothctl",)),
    ("media players", ("playerctl",)),
    ("desktop settings", ("gsettings", "dconf", "gdbus", "busctl", "kwriteconfig6", "kwriteconfig5", "xfconf-query")),
    ("power and session", ("systemctl", "loginctl", "upower", "powercfg", "shutdown")),
    ("notifications", ("notify-send",)),
    ("clipboard", ("wl-copy", "wl-paste", "xclip", "xsel")),
    ("windows and input", ("wmctrl", "xdotool", "ydotool")),
    ("opening things", ("xdg-open", "gio", "gtk-launch")),
    ("audio, video and pictures", ("ffmpeg", "yt-dlp", "convert", "magick")),
    ("printing", ("lp", "lpstat")),
    ("files and archives", ("zip", "unzip", "7z", "tar", "rsync")),
    ("programming", ("git", "python3", "python", "node", "docker")),
)

# Windows has these in every PowerShell: named so the brain uses them before looking for a program.
WINDOWS_BUILTINS = (
    "PowerShell cmdlets for most of the system (Get-NetAdapter, Get-Printer, Get-Process, Stop-Computer ...)",
    "Windows settings pages open with Start-Process ms-settings:<page>",
)


@dataclass
class Profile:
    system: str = ""
    desktop: str = ""
    session: str = ""
    shell: str = ""
    managers: list[str] = field(default_factory=list)
    tools: dict[str, list[str]] = field(default_factory=dict)
    cpus: int = 0
    memory_gb: float = 0.0
    browser: str = ""
    read_at: float = 0.0


def _run(argv: list[str]) -> str:
    try:
        out = subprocess.run(argv, capture_output=True, text=True, timeout=COMMAND_TIMEOUT_S, stdin=subprocess.DEVNULL)  # noqa: S603
        return (out.stdout or "").strip() if out.returncode == 0 else ""
    except (OSError, subprocess.SubprocessError):
        return ""


def _memory_gb() -> float:
    try:
        if hostos.on_windows():
            import ctypes

            class _Status(ctypes.Structure):
                _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong), ("ullTotalPhys", ctypes.c_ulonglong),
                            ("ullAvailPhys", ctypes.c_ulonglong), ("ullTotalPageFile", ctypes.c_ulonglong),
                            ("ullAvailPageFile", ctypes.c_ulonglong), ("ullTotalVirtual", ctypes.c_ulonglong),
                            ("ullAvailVirtual", ctypes.c_ulonglong), ("ullAvailExtendedVirtual", ctypes.c_ulonglong)]

            status = _Status()
            status.dwLength = ctypes.sizeof(_Status)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status))  # type: ignore[attr-defined]
            return round(status.ullTotalPhys / 2**30, 1)
        return round(os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") / 2**30, 1)
    except (OSError, ValueError, AttributeError):
        return 0.0


def _browser() -> str:
    if hostos.on_linux():
        found = _run(["xdg-settings", "get", "default-web-browser"])
        return found[: -len(".desktop")] if found.endswith(".desktop") else found
    if hostos.on_windows():
        try:
            import winreg

            key = r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice"
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key) as handle:  # type: ignore[attr-defined]
                return str(winreg.QueryValueEx(handle, "ProgId")[0])  # type: ignore[attr-defined]
        except OSError:
            return ""
    return ""


def read(which: Callable[[str], str | None] = shutil.which, browser: Callable[[], str] = _browser) -> Profile:
    """Read the machine now (a second or less; commands time-boxed)."""
    profile = Profile(system=hostos.os_label(), read_at=time.monotonic())
    if hostos.on_windows():
        profile.desktop, profile.session, profile.shell = "Windows desktop", "windows", "Windows PowerShell"
    else:
        profile.desktop = (os.environ.get("XDG_CURRENT_DESKTOP") or os.environ.get("DESKTOP_SESSION") or "").replace(":", " / ")
        profile.session = (os.environ.get("XDG_SESSION_TYPE") or ("wayland" if os.environ.get("WAYLAND_DISPLAY") else
                                                                  "x11" if os.environ.get("DISPLAY") else "")).lower()
        profile.shell = "Bash"
    profile.managers = [m for m in PACKAGE_MANAGERS if which(m)]
    for purpose, names in TOOL_GROUPS:
        present = [n for n in names if which(n)]
        if present:
            profile.tools[purpose] = present
    profile.cpus = os.cpu_count() or 0
    profile.memory_gb = _memory_gb()
    profile.browser = browser()
    return profile


_cache: Profile | None = None
_lock = threading.Lock()


def enabled() -> bool:
    return os.environ.get("JARVIS_MACHINE_PROFILE", "").lower() != "off"


def current() -> Profile | None:
    """The machine as read at most KEEP_SECS ago; None when switched off."""
    global _cache
    if not enabled():
        return None
    with _lock:
        if _cache is None or time.monotonic() - _cache.read_at > KEEP_SECS:
            _cache = read()
        return _cache


def shell_guidance(p: Profile) -> list[str]:
    """How commands should be done on this machine, from what it has: which package manager installs
    software, and (on a Bash machine) the user-level forms first. Lines start with "- "; [] = nothing known."""
    lines: list[str] = []
    systems = [m for m in p.managers if m not in APP_STORES]
    stores = [m for m in p.managers if m in APP_STORES]
    ordered = systems + stores
    if ordered:
        rest = ordered[1:]
        also = f" (or {', '.join(rest)})" if rest else ""
        lines.append(f"- Install software with {ordered[0]}{also}; install or remove only what the user asked for.")
    if p.shell == "Bash":
        lines.append(
            "- Commands: prefer the user-level form (systemctl --user, flatpak --user, files in the home folder); use sudo only "
            "for a system-wide change the user asked for. Removing core system packages (the kernel, the boot loader, the "
            "desktop, sudo, the package manager), switching off core services (the login screen, the network, sign-in) and "
            "wiping disks are refused, so do not try them."
        )
    return lines


def about(profile: Profile | None = None) -> str:
    """The prompt lines (each starts with "- "), or "" when there is nothing to say."""
    p = profile if profile is not None else current()
    if p is None:
        return ""
    lines: list[str] = []
    where = ", ".join(x for x in (p.desktop, f"{p.session} session" if p.session and p.session != "windows" else "") if x)
    hardware = ", ".join(x for x in (f"{p.cpus} processors" if p.cpus else "", f"{p.memory_gb:g} GB memory" if p.memory_gb else "") if x)
    head = "; ".join(x for x in (f"Desktop: {where}" if where else "", hardware, f"default web browser {p.browser}" if p.browser else "") if x)
    if head:
        lines.append(f"- {head}.")
    lines.extend(shell_guidance(p))
    if p.tools:
        found = "; ".join(f"{purpose}: {', '.join(names)}" for purpose, names in p.tools.items())
        lines.append(f"- Command-line tools on this machine — {found}.")
    if hostos.on_windows():
        lines.extend(f"- {text}." for text in WINDOWS_BUILTINS)
    lines.append(
        "- Do a task the way this machine allows: pick from the tools above (or what the system itself offers) and check the result. "
        "When a tool is missing, use the screen or say what would need installing; never assume a tool from another system exists here."
    )
    return "\n".join(lines)

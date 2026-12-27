"""Which operating system the engine runs on, and what changes with it.

The engine was written for Windows: the brain's shell tool is PowerShell and the prompts talk
about a Windows PC. On Linux and macOS the Claude Code CLI has no PowerShell tool, only Bash,
so the tool name and the wording the model reads follow the OS here, in one place.
"""
from __future__ import annotations

import os
import posixpath
import platform
import sys
from typing import Iterable

IS_WINDOWS = os.name == "nt"
IS_MAC = sys.platform == "darwin"
IS_LINUX = sys.platform.startswith("linux")

# Linux runs the brain's commands in a sandbox, and an app started from one dies with it: there
# the engine's own `open` tool is offered beside the shell (agent.py).
COMMANDS_ARE_SANDBOXED = IS_LINUX


def desktop_reach(environ: dict[str, str] | None = None, exists=os.path.exists) -> tuple[dict[str, str], dict]:
    """Linux: what the brain's sandboxed commands need to reach the desktop session.

    The CLI runs each command in bubblewrap (CLAUDE_CODE_SUBPROCESS_ENV_SCRUB), which hides
    /run/user/<uid> and /run/dbus and drops XDG_RUNTIME_DIR. Without them nmcli, wpctl, pactl,
    gsettings, playerctl and busctl cannot reach NetworkManager, PipeWire or the session bus.
    Returns (environment for the CLI, flag settings): the two folders readable in the sandbox, and
    where PipeWire, Pulse and the session bus live. The password stores reached over D-Bus stay
    refused by the hard-deny list (command_rules.json, posix-secrets). Elsewhere: nothing.
    """
    if not IS_LINUX:
        return {}, {}
    env = os.environ if environ is None else environ
    runtime = str(env.get("XDG_RUNTIME_DIR") or "")
    readable = [path for path in (runtime, "/run/dbus") if path and exists(path)]
    if not readable:
        return {}, {}
    extra: dict[str, str] = {}
    if runtime in readable:
        if exists(posixpath.join(runtime, "pipewire-0")):
            extra["PIPEWIRE_RUNTIME_DIR"] = runtime
        if exists(posixpath.join(runtime, "pulse", "native")):
            extra["PULSE_SERVER"] = "unix:" + posixpath.join(runtime, "pulse", "native")
        if not env.get("DBUS_SESSION_BUS_ADDRESS") and exists(posixpath.join(runtime, "bus")):
            extra["DBUS_SESSION_BUS_ADDRESS"] = "unix:path=" + posixpath.join(runtime, "bus")
    return extra, {"sandbox": {"filesystem": {"allowRead": readable}}}


def on_windows() -> bool:
    """Win32 calls (ctypes.windll, UI Automation, Windows OCR) can be used here.

    Modules written after the platform layer was planned ask this instead of reading the OS name
    themselves (docs/PLATFORM_ARCHITECTURE.md 8.2, tests/node/platform-guard.test.js).
    """
    return IS_WINDOWS


def on_linux() -> bool:
    """Linux: the desktop is reached through D-Bus, the freedesktop files and the CLI tools found on PATH."""
    return IS_LINUX


def on_mac() -> bool:
    """macOS: apps are .app bundles and `open` starts them and links."""
    return IS_MAC


def system_name(capital: bool = False) -> str:
    """Who is named when the OS itself refused or reported something, in a line the brain reads:
    "Windows", "macOS", or "the desktop" on Linux (where it may be GNOME, KDE or another one)."""
    if IS_WINDOWS:
        return "Windows"
    if IS_MAC:
        return "macOS"
    return "The desktop" if capital else "the desktop"


# Said when the screen hands have no way in here. True on every OS: it names what they need.
NO_SCREEN_CONTROL = (
    "Screen control is not available on this desktop (it needs Windows, a Linux Wayland desktop with screen "
    "sharing, a Linux X11 desktop with xdotool, or a Mac with pyobjc in the voice runtime)."
)


def detach_prefix() -> list[str]:
    """What goes in front of a command so the app it starts outlives Jarvis.

    Linux: `setsid -f` (a helper that exits at once, so the app belongs to the desktop session).
    Elsewhere, and on a Linux without `setsid`: nothing.
    """
    if not IS_LINUX:
        return []
    import shutil

    setsid = shutil.which("setsid")
    return [setsid, "-f"] if setsid else []


WINDOWS_SHELL = "PowerShell"
POSIX_SHELL = "Bash"
SHELL_TOOL = WINDOWS_SHELL if IS_WINDOWS else POSIX_SHELL


def leaf(path: str) -> str:
    """The last part of a path written the Windows way or the POSIX way.

    os.path.basename only knows the separator of the OS it runs on, so on Linux it returns
    all of ``C:\\Apps\\Vault.exe``. Names shown to the owner and the private-app check must
    not depend on which OS wrote the path.
    """
    return str(path or "").replace("\\", "/").rstrip("/").rsplit("/", 1)[-1]


def os_label() -> str:
    """"Windows", "Linux (Ubuntu 26.04)" or "macOS": for the facts the model is told about this PC."""
    if IS_WINDOWS:
        return "Windows"
    if IS_MAC:
        return "macOS"
    try:
        info = platform.freedesktop_os_release()
        name = info.get("PRETTY_NAME") or info.get("NAME") or ""
    except (OSError, AttributeError):
        name = ""
    return f"Linux ({name})" if name else "Linux"


def shell_tools(names: Iterable[str], windows: bool | None = None) -> list[str]:
    """The same tool list with the shell tool this OS has (settings.toml names PowerShell).
    Order kept; a list that names both shells ends up with one."""
    win = IS_WINDOWS if windows is None else windows
    mine, other = (WINDOWS_SHELL, POSIX_SHELL) if win else (POSIX_SHELL, WINDOWS_SHELL)
    out: list[str] = []
    for name in names:
        name = mine if name == other else name
        if name not in out:
            out.append(name)
    return out


# Prompt wording. Each pair is (the Windows text in the prompt files, the text elsewhere).
# Linux: commands run in a sandbox, and an app started from one is shut when the command ends
# (live, 14 Dec 2026: "I have opened the Calculator" and no Calculator). Apps and web pages go
# through the engine's own `open` tool instead (agent.py, lean.open_target), which starts them
# outside it; `xdg-open` stays for a folder or a file.
_OPEN_LINUX = "apps and web pages with the `open` tool, never a command: an app started by a command closes when the command ends; `xdg-open` for a folder or a file"
_OPEN_MAC = "`open`"
_REWRITES_POSIX = (
    ("this person's Windows PC", "this person's {os} PC"),
    (
        "- **PowerShell** runs any command on this PC: open apps, folders and websites (`Start-Process`),",
        "- **Bash** runs any command on this PC: open apps, folders and websites ({open}),",
    ),
    (
        "- **PowerShell** is your main hand: it can run any command on this machine — opening apps, folders and websites (`Start-Process`),",
        "- **Bash** is your main hand: it can run any command on this machine — opening apps, folders and websites ({open}),",
    ),
    ("so PowerShell does whatever a command can do", "so Bash does whatever a command can do"),
    ("through the taskbar, Alt+Tab or the Start menu", "through the dock, Alt+Tab or the app launcher"),
    ("one simple PowerShell command", "one simple command"),
)


def localize(text: str, windows: bool | None = None, mac: bool | None = None) -> str:
    """Prompt text for this OS. On Windows it is returned unchanged."""
    win = IS_WINDOWS if windows is None else windows
    if win or not text:
        return text
    on_mac = IS_MAC if mac is None else mac
    values = {"os": "Mac" if on_mac else "Linux", "open": _OPEN_MAC if on_mac else _OPEN_LINUX}
    for old, new in _REWRITES_POSIX:
        text = text.replace(old, new.format(**values))
    return text

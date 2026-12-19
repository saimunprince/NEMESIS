"""Which operating system the engine runs on, and what changes with it.

The engine was written for Windows: the brain's shell tool is PowerShell and the prompts talk
about a Windows PC. On Linux and macOS the Claude Code CLI has no PowerShell tool, only Bash,
so the tool name and the wording the model reads follow the OS here, in one place.
"""
from __future__ import annotations

import os
import platform
import sys
from typing import Iterable

IS_WINDOWS = os.name == "nt"
IS_MAC = sys.platform == "darwin"
IS_LINUX = sys.platform.startswith("linux")

# Linux runs the brain's commands in a sandbox, and an app started from one dies with it: there
# the engine's own `open` tool is offered beside the shell (agent.py).
COMMANDS_ARE_SANDBOXED = IS_LINUX


def on_windows() -> bool:
    """Win32 calls (ctypes.windll, UI Automation, Windows OCR) can be used here.

    Modules written after the platform layer was planned ask this instead of reading the OS name
    themselves (docs/PLATFORM_ARCHITECTURE.md 8.2, tests/node/platform-guard.test.js).
    """
    return IS_WINDOWS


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

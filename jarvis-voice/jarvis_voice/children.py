"""The engine's own child processes, ended before the engine follows the app out.

When the app's process is gone the engine leaves with os._exit (server.py), which runs no exit
handlers: the Agent SDK's own reaper for the brain CLI (an atexit hook) never runs, and the helper
processes are left to notice a closed pipe by themselves. Windows does not end a child with its
parent, and neither does Linux or macOS (no job object, no process group of its own, no prctl here).

`end_all` ends the children the engine knows about, quickly and bounded:
    the brain CLI processes the Agent SDK holds, and the helpers registered with `track`
    (meeting speakers, the Linux hands helper).

Only these, by their own process id. Not their whole trees: an app the user had Jarvis open, or
started from a command, must stay open after Jarvis is gone (lean.py starts them detached for that
reason). So a command the brain CLI was still running can outlive it; on POSIX the CLI gets a
terminate signal first and ends its own children itself.
"""

from __future__ import annotations

import os
import signal
import sys
import threading
import time
from typing import Any

from jarvis_voice import hostos

GRACE_SECS = 1.0   # how long a child gets to leave after the terminate signal (POSIX)
POLL_SECS = 0.05

_tracked: list[Any] = []
_lock = threading.Lock()


def track(process: Any) -> Any:
    """Remember a child the engine started (anything with `.pid`); returns it."""
    with _lock:
        _tracked[:] = [p for p in _tracked if _running(p)][-64:]
        if process is not None:
            _tracked.append(process)
    return process


def _running(process: Any) -> bool:
    try:
        poll = getattr(process, "poll", None)
        code = poll() if callable(poll) else getattr(process, "returncode", None)
    except Exception:  # noqa: BLE001 - an unreadable child is treated as running
        return True
    return code is None


def _sdk_children() -> list[Any]:
    """The brain CLI processes the Agent SDK tracks (never imports the SDK on its own)."""
    module = sys.modules.get("claude_agent_sdk._internal.transport.subprocess_cli")
    try:
        return list(getattr(module, "_ACTIVE_CHILDREN", None) or ())
    except Exception:  # noqa: BLE001
        return []


def known() -> list[Any]:
    with _lock:
        mine = list(_tracked)
    seen: set[int] = set()
    out = []
    for process in mine + _sdk_children():
        pid = getattr(process, "pid", None)
        if isinstance(pid, int) and not isinstance(pid, bool) and pid > 0 and pid != os.getpid() and pid not in seen and _running(process):
            seen.add(pid)
            out.append(process)
    return out


def _signal(pid: int, number: int) -> bool:
    try:
        os.kill(pid, number)
        return True
    except (OSError, ValueError):
        return False  # already gone


def _gone(pid: int) -> bool:
    try:
        done, _status = os.waitpid(pid, os.WNOHANG)
        return done == pid
    except ChildProcessError:
        return True   # reaped elsewhere
    except OSError:
        return True


def end_all(grace: float = GRACE_SECS) -> int:
    """End every known child: a terminate signal, a short bounded wait, then a kill. Returns how many
    were signalled. Never raises; never waits longer than `grace` (Windows: no wait, the end is at once)."""
    try:
        pids = [process.pid for process in known()]
    except Exception:  # noqa: BLE001
        return 0
    sent = [pid for pid in pids if _signal(pid, signal.SIGTERM)]  # Windows: TerminateProcess
    if hostos.on_windows() or not sent:
        return len(sent)
    left = list(sent)
    deadline = time.monotonic() + max(0.0, grace)
    while left and time.monotonic() < deadline:
        left = [pid for pid in left if not _gone(pid)]
        if left:
            time.sleep(POLL_SECS)
    for pid in left:
        _signal(pid, getattr(signal, "SIGKILL", signal.SIGTERM))
    return len(sent)

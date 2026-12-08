"""Background jobs give way to the user's turn when the brain is a local model.

Dec 2026 (lean mode live run): with a small local Ollama model as the brain, the
app's background jobs — the soul's awareness moment (soul.py), the "Your world"
brief (world.py) and Visual Hub pages (visual.py) — sent their own requests to the
same Ollama server. Ollama answers one request at a time, so the user's own turn
queued behind a 90 s moment or brief and often ended with no answer at all.

The rule here: the user's turn always comes first. It only applies when the job's
own brain is local (Ollama); a job on a cloud brain or key never competes with the
local box and is left alone.

  - While a user turn is in flight, a local background job is refused.
  - Unasked jobs (moment, brief) also wait until the engine has been idle for
    `IDLE_SECS` (no turn, and not right after start-up), and run at most once per
    `MIN_GAP_SECS` per kind.
  - A local background job still running when the user's turn starts is stopped,
    so Ollama is free for the turn.

`JARVIS_LOCAL_BACKGROUND` changes the policy for unasked jobs: "idle" (default,
as above), "on" (only the in-flight rule) or "off" (never on a local brain).

agent.py reports turns (`turn_started` / `turn_ended`); soul.py, world.py and
visual.py ask `refuse` before they start and report their runs (`job_started` /
`job_ended`).
"""

from __future__ import annotations

import asyncio
import os
import time
from collections.abc import Awaitable, Callable
from typing import Any

from loguru import logger

IDLE_SECS = 120.0       # quiet time after a user turn (or engine start) before an unasked job may run
MIN_GAP_SECS = 900.0    # one unasked run per kind per 15 minutes on a local brain
TURN_MAX_SECS = 600.0   # a turn whose end was never reported stops counting after this long
POLICIES = ("idle", "on", "off")

LABELS = {"moment": "soul moment", "sleep": "soul sleep", "world": "world brief", "visual": "visual page"}

BUSY = "local_brain_busy"   # a user turn is in flight (or just ended)
OFF = "local_brain_off"     # policy "off", or the kind ran too recently


def is_local(settings: Any) -> bool:
    """True when the job's own brain is a local Ollama server (not Jarvis Cloud, not a cloud key)."""
    try:
        if getattr(settings, "is_cloud", False):
            return False
        return str(getattr(getattr(settings, "brain", None), "provider", "") or "") == "ollama"
    except Exception:  # noqa: BLE001 — a settings object that cannot be read is not local
        return False


def policy() -> str:
    value = str(os.environ.get("JARVIS_LOCAL_BACKGROUND", "") or "").strip().lower()
    return value if value in POLICIES else "idle"


class Gate:
    def __init__(self, now: Callable[[], float] = time.monotonic) -> None:
        self._now = now
        self._turns: dict[Any, float] = {}       # owner -> when its turn started
        self._last_user = now()                  # engine start counts as activity
        self._last_run: dict[str, float] = {}    # kind -> when it last started on a local brain
        self._jobs: dict[tuple[str, str], Callable[[], Awaitable[Any]]] = {}

    # ── turns ──────────────────────────────────────────────────────────────

    def turn_started(self, owner: Any = None) -> int:
        """A user turn began: note it and stop every running local background job. Returns how many."""
        now = self._now()
        self._turns[owner] = now
        self._last_user = now
        stopped = 0
        for (kind, run_id), stop in list(self._jobs.items()):
            self._jobs.pop((kind, run_id), None)
            stopped += 1
            logger.info(f"Background {LABELS.get(kind, kind)} stopped — the user's turn comes first on the local brain")
            try:
                asyncio.get_running_loop().create_task(_quiet(stop()))
            except RuntimeError:
                pass  # no loop (tests / shutdown): nothing is running to stop
        return stopped

    def turn_ended(self, owner: Any = None) -> None:
        if self._turns.pop(owner, None) is not None:
            self._last_user = self._now()

    def in_flight(self) -> bool:
        now = self._now()
        for owner, started in list(self._turns.items()):
            if now - started > TURN_MAX_SECS:
                self._turns.pop(owner, None)
        return bool(self._turns)

    # ── background jobs ────────────────────────────────────────────────────

    def refuse(self, kind: str, settings: Any, *, asked: bool = False) -> str:
        """'' = the job may start; else a code, with one log line. `asked` = the user asked for it (Visual Hub)."""
        if not is_local(settings):
            return ""
        label = LABELS.get(kind, kind)
        if self.in_flight():
            logger.info(f"Background {label} skipped — local brain busy with the user's turn")
            return BUSY
        if asked:
            return ""
        mode = policy()
        if mode == "off":
            logger.info(f"Background {label} skipped — local brain is slow, background jobs are off (JARVIS_LOCAL_BACKGROUND)")
            return OFF
        if mode == "on":
            return ""
        now = self._now()
        quiet = now - self._last_user
        if quiet < IDLE_SECS:
            logger.info(f"Background {label} skipped — local brain busy/slow, the user was active {quiet:.0f} s ago")
            return BUSY
        last = self._last_run.get(kind)
        if last is not None and now - last < MIN_GAP_SECS:
            logger.info(f"Background {label} skipped — local brain is slow, last run {now - last:.0f} s ago")
            return OFF
        return ""

    def job_started(self, kind: str, run_id: str, settings: Any, stop: Callable[[], Awaitable[Any]]) -> None:
        """A background job started; on a local brain it is stopped when the user's next turn starts."""
        if not is_local(settings):
            return
        self._last_run[kind] = self._now()
        self._jobs[(kind, run_id)] = stop

    def job_ended(self, kind: str, run_id: str) -> None:
        self._jobs.pop((kind, run_id), None)

    def running(self) -> list[tuple[str, str]]:
        return list(self._jobs)


async def _quiet(awaitable: Awaitable[Any]) -> None:
    try:
        await awaitable
    except Exception as error:  # noqa: BLE001 — stopping is best effort
        logger.debug(f"Background stop: {error}")


GATE = Gate()


def turn_started(owner: Any = None) -> int:
    return GATE.turn_started(owner)


def turn_ended(owner: Any = None) -> None:
    GATE.turn_ended(owner)


def refuse(kind: str, settings: Any, *, asked: bool = False) -> str:
    return GATE.refuse(kind, settings, asked=asked)


def job_started(kind: str, run_id: str, settings: Any, stop: Callable[[], Awaitable[Any]]) -> None:
    GATE.job_started(kind, run_id, settings, stop)


def job_ended(kind: str, run_id: str) -> None:
    GATE.job_ended(kind, run_id)

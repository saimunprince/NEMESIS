"""The screen ready when a turn starts (docs/FREEFALL_AUDIT.md wave F2, item F14). `[screen] prefetch`, off by default.

When the user's own spoken or typed line goes to the brain and the screen tools may be used in that
turn, the hands grab the screen in the background (Hands.grab: private windows already black, the
checks' fingerprint made from the same grab). If the brain's first move is a whole-screen
`screenshot`, that grab becomes its picture (Hands.shot_of) in place of a new grab.

It never sends anything by itself: the grab stays in memory and reaches a model only as the answer
to the brain's own `screenshot` call, which has already passed every gate (approvals, Local-only,
People, the character's and skills' limits, the taint rules). The picture counts as the brain's last
look exactly as a new one does (screen.py `_look` -> `_remember`), so the fresh check before the next
action compares the screen with what the brain was really shown.

Thrown away, and a new grab made, when it is older than `prefetch_max_age_ms` (first value 1.5 s),
another window came to the front since, either window reading is missing, a stop came in between,
the hands acted since, or the brain asked for one screen only. It is used at most once a turn and is
dropped at the end of the turn.

Not taken at all (`refusal` below, asked in agent.py) when: the line joins running work, it is a
retry or a cue, the emergency stop holds, the user took the mouse, Local-only mode is on and the
brain is not the user's own local Ollama, People is on (its answer for the screen can be "ask
first", which a background grab cannot), or the character or an open skill may not use the screen.

Design only: freefall keeps a live frame for its streaming model (agent.py, session.py); no code is
taken from it.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

from loguru import logger

# First value, not measured on a real desktop: a picture older than this is not the screen "now".
DEFAULT_MAX_AGE_MS = 1500
SCREENSHOT_TOOL = "mcp__computer__screenshot"


@dataclass
class Ready:
    """One background grab, and what it was taken against."""

    grab: Any = field(repr=False)
    window: Any            # the window in front right before and right after the grab (the same one)
    taken_at: float        # time.monotonic() right before the grab began (its age counts from here)
    epoch: int             # ScreenTools' stop count when it began


@dataclass
class Stats:
    """What happened to the prefetches of this conversation (logs and tests; never sent anywhere)."""

    started: int = 0
    used: int = 0
    dropped: dict[str, int] = field(default_factory=dict)

    def drop(self, why: str) -> None:
        self.dropped[why] = self.dropped.get(why, 0) + 1


def refusal(*, mid_job: bool, cue: bool, retry: bool, local_only: bool, local_brain: bool, people: bool,
            screen_allowed: bool, undecided: bool = False, nothing_heard: bool = False) -> str:
    """Why no prefetch may be taken for this line ("" = it may). Pure: agent.py gathers the facts.

    `undecided`: floor (stay-quiet) mode and the brain has not yet ruled the words were for the assistant
    (the screen lock is still shut; agent_voice.py `_floor_decided` starts the grab once it opens).
    `nothing_heard`: the line carried no clear speech (unheard.py)."""
    if undecided:
        return "not yet ruled to be for the assistant"
    if nothing_heard:
        return "no clear speech in the line"
    if retry:
        return "a retry of the last line"
    if cue:
        return "a cue, not the user's words"
    if mid_job:
        return "the line joins running work"
    if local_only and not local_brain:
        return "Local-only mode with a brain that is not local"
    if people:
        return "People is on"
    if not screen_allowed:
        return "the character or an open skill may not use the screen"
    return ""


def same_window(before: Any, after: Any) -> bool:
    """Both known and the same window (by handle). Unknown counts as changed: the prefetch is then dropped."""
    a, b = getattr(before, "hwnd", None), getattr(after, "hwnd", None)
    return bool(a) and a == b


class Prefetch:
    """At most one background grab, waiting for the brain's first look of the turn."""

    def __init__(self) -> None:
        self._task: asyncio.Task[Ready | None] | None = None
        self.stats = Stats()

    @property
    def pending(self) -> bool:
        return self._task is not None

    def start(self, work: Callable[[], Awaitable[Ready | None]]) -> bool:
        """Begin `work` (the grab) in the background; a grab already waiting is replaced."""
        self.drop("replaced")
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return False
        self._task = loop.create_task(self._safe(work))
        self.stats.started += 1
        return True

    @staticmethod
    async def _safe(work: Callable[[], Awaitable[Ready | None]]) -> Ready | None:
        try:
            return await work()
        except asyncio.CancelledError:
            raise
        except Exception as error:  # noqa: BLE001 — a failed prefetch only means the brain's look grabs anew
            logger.debug(f"Screen prefetch: the grab failed — {type(error).__name__}: {error}")
            return None

    def drop(self, why: str) -> None:
        task, self._task = self._task, None
        if task is None:
            return
        if not task.done():
            task.cancel()
        self.stats.drop(why)

    async def take(self, *, epoch: int, max_age_s: float, acted_at: float,
                   window_now: Callable[[], Awaitable[Any]]) -> Any:
        """The grab for the brain's first look, or None (nothing waiting, or thrown away as stale).

        Used at most once: whatever happens here, nothing is left waiting."""
        task, self._task = self._task, None
        if task is None:
            return None
        try:
            # Still grabbing: waiting for it is never longer than a new grab, which would wait for it anyway
            # (the hands do one thing at a time).
            ready = await asyncio.wait_for(asyncio.shield(task), timeout=max(0.05, max_age_s))
        except asyncio.CancelledError:
            task.cancel()
            raise
        except Exception:  # noqa: BLE001 — a timeout or a failed grab: grab anew
            task.cancel()
            ready = None
        why = ""
        if ready is None:
            why = "no grab"
        elif ready.epoch != epoch:
            why = "a stop came in between"
        elif acted_at >= ready.taken_at:
            why = "the hands acted since"
        elif time.monotonic() - ready.taken_at > max_age_s:
            why = "too old"
        else:
            now = await window_now()
            if not same_window(ready.window, now):
                why = "another window is in front (or it cannot be read)"
            elif time.monotonic() - ready.taken_at > max_age_s:
                why = "too old"
        if why:
            self.stats.drop(why)
            logger.debug(f"Screen prefetch: not used — {why}")
            return None
        self.stats.used += 1
        logger.debug(f"Screen prefetch: the brain's first look came from a grab {round((time.monotonic() - ready.taken_at) * 1000)} ms old")
        return ready.grab

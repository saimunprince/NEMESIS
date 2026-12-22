"""The engine's side of the one emergency stop (docs/DESKTOP_AGENT_PLAN.md, section 3 decision 6).

The app's emergency stop (electron/services/emergency-stop.js) reaches here through POST /beta/stop-all
(server.py). One call does all of this, the hands first because they are the part that acts:

  - the shared hands stop at once (a click, typing, a drag or a wait in progress ends) and stay
    stopped, the latch in hands.py, until the user's next turn (screen.py `ScreenTools.user_spoke`);
  - open "Ask before irreversible actions" questions are answered no (approval.py);
  - background tasks that hold the screen stop (tasks/runner.py; none do today);
  - the live conversation's running work stops (pipeline.interrupt_work: brain and interpreter);
  - every Classic work desk's running job stops (work.py);
  - every board call still waiting for the app ends (boards.py; a pin write the app has not sent yet is not
    sent: the app's serial service drops a command it gets after the stop, docs/ARDUINO_SENSORS_PLAN.md section 4).

Nothing here gives a permission or approves anything: it only stops and refuses.
A stop that starts in the engine itself (for example a spoken stop) calls `stop_all(reason, tell_app=True)`,
which also tells the app, so the app's own parts (the computer sidecar, the app's approval questions,
the security log, the page) follow.
"""

from __future__ import annotations

import asyncio
from typing import Any

from loguru import logger

from jarvis_voice import hands

MAX_REASON_CHARS = 40


def _reason(raw: Any) -> str:
    text = "".join(ch for ch in str(raw or "") if ch.isalnum() or ch in "-_ ").strip()
    return text[:MAX_REASON_CHARS] or "app"


def _stop_hands() -> bool:
    """Latch, then cut what the hands are doing now. The hands are never created here."""
    hands.latch_stop()
    current = hands._shared  # noqa: SLF001 — the one shared instance, if any work ever made it
    if current is None:
        return False
    current.cancel()
    return True


def _stop_watches() -> int:
    """Every live-vision watch (wait_for_screen_change) ends; returns how many were running."""
    from jarvis_voice import vision

    return int(vision.stop_all())


def _decline_approvals() -> int:
    """Every question still waiting for Approve is answered no."""
    from jarvis_voice import approval

    waiting = list(getattr(approval.APPROVALS, "_waiting", {}))
    return sum(1 for ask_id in waiting if approval.APPROVALS.resolve(ask_id, False))


def _stop_tasks() -> list[str]:
    from jarvis_voice.tasks import runner

    return runner.stop_screen_work()


def _stop_boards() -> int:
    """Every board_* call still waiting for the app ends as stopped; returns how many."""
    from jarvis_voice import boards

    return boards.cancel_all("stopped")


def _stop_workspace_calls() -> int:
    """Every workspace_* / browser_* (Jarvis Browser) / map_* call still waiting for the app ends as stopped.
    The app's own emergency stop ends the browser action itself (emergency-stop.js target 'browser')."""
    from jarvis_voice import workspaces

    return workspaces.cancel_all("stopped")


async def _interrupt_live() -> bool:
    from jarvis_voice import pipeline

    return await pipeline.interrupt_work()


async def _stop_desks() -> int:
    from jarvis_voice import work

    desks = list(getattr(work, "_desks", {}).values())
    stopped = await asyncio.gather(*(desk.stop() for desk in desks), return_exceptions=True)
    return sum(1 for item in stopped if item is True)


def _emit(reason: str) -> None:
    from jarvis_voice import host

    host.emit("screen", phase="stop_all", reason=reason)


async def stop_all(reason: Any = "app", *, tell_app: bool = False) -> dict[str, Any]:
    """Stop everything the engine is doing for the user and refuse new screen input until their next turn.

    Each part is guarded: one that fails never keeps the others from stopping.
    """
    why = _reason(reason)
    result: dict[str, Any] = {"reason": why, "latched": True, "hands": False, "watches": 0, "approvals": 0, "tasks": [], "live": False, "desks": 0, "boards": 0, "workspace": 0}
    try:
        result["hands"] = _stop_hands()
    except Exception as error:  # noqa: BLE001
        logger.warning(f"Stop all: the hands did not stop ({type(error).__name__}: {error})")
        result["latched"] = hands.stop_latched()
    try:
        # A live-vision watch (vision/tools.py) also ends through the hands' cancel at its next tick;
        # this ends one that is between looks at once and clears its frame buffer.
        result["watches"] = _stop_watches()
    except Exception as error:  # noqa: BLE001
        logger.warning(f"Stop all: screen watches were not stopped ({type(error).__name__}: {error})")
    try:
        result["approvals"] = _decline_approvals()
    except Exception as error:  # noqa: BLE001
        logger.warning(f"Stop all: open questions were not answered ({type(error).__name__}: {error})")
    try:
        result["boards"] = _stop_boards()
    except Exception as error:  # noqa: BLE001
        logger.warning(f"Stop all: board calls were not ended ({type(error).__name__}: {error})")
    try:
        result["workspace"] = _stop_workspace_calls()
    except Exception as error:  # noqa: BLE001
        logger.warning(f"Stop all: workspace calls were not ended ({type(error).__name__}: {error})")
    try:
        result["tasks"] = _stop_tasks()
    except Exception as error:  # noqa: BLE001
        logger.warning(f"Stop all: background tasks were not checked ({type(error).__name__}: {error})")
    live, desks = await asyncio.gather(_interrupt_live(), _stop_desks(), return_exceptions=True)
    if isinstance(live, BaseException):
        logger.warning(f"Stop all: the conversation's work did not stop ({type(live).__name__}: {live})")
    else:
        result["live"] = bool(live)
    if isinstance(desks, BaseException):
        logger.warning(f"Stop all: the work desks did not stop ({type(desks).__name__}: {desks})")
    else:
        result["desks"] = int(desks)
    logger.info(
        f"Stop all ({why}): hands {'stopped' if result['hands'] else 'idle'}, {result['approvals']} question(s) declined, "
        f"{len(result['tasks'])} task(s) stopped, conversation {'stopped' if result['live'] else 'idle'}, "
        f"{result['desks']} desk(s) stopped; new screen input refused until the user's next turn"
    )
    if tell_app:
        try:
            _emit(why)
        except Exception as error:  # noqa: BLE001 — the app being gone never undoes the stop
            logger.debug(f"Stop all: the app was not told ({error})")
    return result

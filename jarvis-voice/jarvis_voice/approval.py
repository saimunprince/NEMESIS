"""On-screen approval: the "may I?" banner (W9).

Approvals mode (owner decision "Full trust + 2 safety", Dec 2026), the app's Settings > Safety:

  full-trust (default)  Jarvis's own questions are off: ordinary commands, file changes, app launches
                        and closing a window run without a banner. Safeties that stay: (1) the hard-deny
                        list (command_rules.json and safety.py's file / secret rules) is always refused,
                        (2) the taint gate (taint.py): after the turn read web, mail, screen text or other
                        untrusted content, a shell command, file change, task start or screen typing still
                        asks here, and (3) SA-04: a send of files or data off the PC asks every time, in a
                        clean turn too (QA-INV-02 / HS-05, 23 Dec 2026).
  ask                   the earlier behaviour: sends off the PC and closing a window always ask, and
                        "Ask before irreversible actions" can be turned on as well.

Questions the user set up themselves (a connector's "ask" permission, People's "confirm"), a
purchase / sign-up in the browser, a pin write on a board, and Jarvis changing its own
important settings ask in both modes. OS consent dialogs (polkit, the portal, UAC) are the
system's, never answered by Jarvis.

When a question is due, the PreToolUse path (agent.py) asks here:

    engine ──stdout {"event": "approve", "id", "summary", "timeout"}──> app (banner)
    app    ──POST /beta/approve {id, approved} (engine token)────────> engine

The id is a fresh random value per question. It goes only to the app's main
process (stdout), never into the model's context or the log, so the brain
cannot approve its own command. No answer within the timeout = declined.
"""

from __future__ import annotations

import asyncio
import secrets
from collections.abc import Callable
from typing import Any

from loguru import logger

from jarvis_voice.audit import audit

APPROVAL_TIMEOUT_SECS = 90.0

DECLINED = (
    "REFUSED: they declined this on screen (or did not approve it in time), so it was not run. "
    "Do not try it again or another way to do the same thing; tell them briefly that it was not done."
)

Send = Callable[[dict[str, Any]], Any]

FULL_TRUST = "full-trust"
ASK = "ask"
MODES = (FULL_TRUST, ASK)


def parse_mode(value: Any, approve_irreversible: bool = False) -> str:
    """The app's approvals mode. Only an exact "ask" asks; an older app that sends no mode but turned
    "Ask before irreversible actions" on keeps asking. Anything else is full trust (the default)."""
    if value == ASK or (value is None and approve_irreversible is True):
        return ASK
    return FULL_TRUST


_mode = FULL_TRUST


def set_mode(mode: Any) -> None:
    """The engine-wide mode, set from the app's config (config.py) for tools that have no brain config."""
    global _mode
    _mode = ASK if mode == ASK else FULL_TRUST


def full_trust(mode: Any = None) -> bool:
    """True unless the mode (given, or the engine-wide one) is "ask"."""
    return (mode if mode is not None else _mode) != ASK


def _emit_to_app(message: dict[str, Any]) -> bool:
    from jarvis_voice.host import emit

    emit("approve", **message)
    return True


class Approvals:
    """Pending questions to the user. `ask` waits; `resolve` is the app's answer."""

    def __init__(self, send: Send | None = None, timeout_secs: float = APPROVAL_TIMEOUT_SECS) -> None:
        self._send = send or _emit_to_app
        self._timeout = timeout_secs
        self._waiting: dict[str, asyncio.Future[bool]] = {}

    @property
    def timeout_secs(self) -> float:
        return self._timeout

    def pending(self) -> int:
        return len(self._waiting)

    async def ask(self, summary: str, cid: str = "", taint: str = "") -> bool:
        """True only when the user pressed Approve in time. Anything else is a no.

        Every outcome goes to the security log (audit.py); `cid` = the tool call id, when known;
        `taint` = what untrusted content led to the question (taint.py), when that is why it was asked.
        The question's own id is never logged.
        """
        ask_id = secrets.token_hex(16)
        future: asyncio.Future[bool] = asyncio.get_running_loop().create_future()
        self._waiting[ask_id] = future
        outcome = "error"
        try:
            sent = self._send({"id": ask_id, "summary": str(summary or "")[:400], "timeout": int(self._timeout)})
            if asyncio.iscoroutine(sent):
                sent = await sent
            if sent is False:
                outcome = "unreachable"
                logger.warning("Approval: the app could not be asked — declined")
                return False
            approved = await asyncio.wait_for(future, self._timeout)
            outcome = "approved" if approved else "declined"
            logger.info(f"Approval: {'approved' if approved else 'declined'} by the user")
            return approved
        except asyncio.TimeoutError:
            outcome = "timeout"
            logger.info(f"Approval: no answer in {self._timeout:.0f} s — declined")
            return False
        except Exception as error:  # noqa: BLE001 — a broken channel must never mean "yes"
            logger.warning(f"Approval: asking failed ({type(error).__name__}) — declined")
            return False
        finally:
            self._waiting.pop(ask_id, None)
            audit("approval", outcome=outcome, approved=outcome == "approved", summary=str(summary or ""), cid=cid or None,
                  taint=taint or None)

    def resolve(self, ask_id: Any, approved: Any) -> bool:
        """The app's answer. False = no such question is waiting (unknown id, already answered or timed out)."""
        future = self._waiting.get(str(ask_id or ""))
        if future is None or future.done():
            return False
        value = approved is True
        loop = future.get_loop()

        def settle() -> None:
            if not future.done():
                future.set_result(value)

        try:
            running = asyncio.get_running_loop()
        except RuntimeError:
            running = None
        if running is loop:
            settle()
        else:
            loop.call_soon_threadsafe(settle)
        return True


# The engine's one channel to the app (server.py answers /beta/approve with it).
APPROVALS = Approvals()

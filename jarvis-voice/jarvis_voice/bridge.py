"""Written from docs/cleanroom/engine-a.md (clean-room, 24 Dec 2026).

The voice session's line to the Jarvis app. Some tools (memory, web search, screenshots, notes and
similar) live in the app, not in this engine. When the brain wants one, the engine puts a
``jarvis-tool-call`` message on the session's data channel and parks the caller; the app runs the
tool and posts its answer to ``/beta/tool-result``, which wakes the caller up again. The same data
channel also carries the little "what is happening now" notices the page shows.

Answers from the app are trimmed before the brain sees them: text is capped, a picture is kept
only when its base64 data is a sensible size, and a missing mime type falls back to JPEG.
"""

from __future__ import annotations

import asyncio
import uuid
from typing import Any

from loguru import logger

MAX_RESULT_CHARS = 24_000  # text of one tool answer
# A screenshot or photo arrives as base64; anything larger than this is dropped, the text is kept.
MAX_IMAGE_BASE64_CHARS = 6_000_000


def _failed(text: str) -> dict[str, Any]:
    return {"text": text, "ok": False}


def _rtvi_message(data: dict[str, Any]) -> Any:
    # Imported late so that importing this module stays cheap for tests and command-line tools.
    from pipecat.processors.frameworks.rtvi import RTVIServerMessageFrame

    return RTVIServerMessageFrame(data=data)


class AppChannel:
    """Delivers server messages to the page once a pipeline worker has been attached."""

    def __init__(self):
        self._worker = None  # set by attach() when the pipeline exists

    def attach(self, pipeline_worker) -> None:  # noqa: ANN001
        self._worker = pipeline_worker

    async def send(self, message) -> bool:  # noqa: ANN001
        """Queue one message for the app. False when there is no worker or the queue refused it."""
        sink = self._worker
        if sink is None:
            return False
        try:
            await sink.queue_frame(_rtvi_message(message))
        except Exception as trouble:  # noqa: BLE001 - a session that is closing must not crash the brain
            logger.debug(f"bridge: message for the app dropped ({type(trouble).__name__})")
            return False
        return True


def _trim(reply: dict[str, Any]) -> dict[str, Any]:
    """The app's answer, cut down to what the brain may receive."""
    words = reply.get("text")
    out: dict[str, Any] = {"text": ("" if words is None else str(words))[:MAX_RESULT_CHARS], "ok": bool(reply.get("ok"))}
    picture = reply.get("image") if isinstance(reply.get("image"), dict) else {}
    encoded = picture.get("data")
    if isinstance(encoded, str) and encoded and len(encoded) <= MAX_IMAGE_BASE64_CHARS:
        out["image"] = {"mimeType": str(picture.get("mimeType") or "image/jpeg")[:40], "data": encoded}
    if reply.get("checked") is False:
        out["checked"] = False
    return out


class ToolBridge:
    """One app tool per ``call``; the app's answer finds its caller again through the call id."""

    def __init__(self, channel, timeout_secs=90.0) -> None:  # noqa: ANN001
        self._channel = channel
        self._timeout_secs = float(timeout_secs)
        self._waiting = {}  # call id -> the future its caller awaits

    async def call(self, tool, arguments) -> dict[str, Any]:  # noqa: ANN001
        ticket = uuid.uuid4().hex
        slot = asyncio.get_running_loop().create_future()
        self._waiting[ticket] = slot
        try:
            delivered = await self._channel.send({"name": tool, "args": arguments, "id": ticket, "type": "jarvis-tool-call"})
            if not delivered:
                return _failed(f"{tool} could not run: the Jarvis app is not connected right now.")
            try:
                # shield(): giving up here must not cancel the future the app may still fill in.
                return await asyncio.wait_for(asyncio.shield(slot), self._timeout_secs)
            except asyncio.TimeoutError:
                logger.warning(f"bridge: the app gave nothing back for {tool} within {self._timeout_secs:g} s")
                return _failed(f"{tool} did not answer in time. Do not retry it right now; tell them it did not work.")
        finally:
            self._waiting.pop(ticket, None)

    def resolve(self, ident, answer) -> bool:  # noqa: ANN001
        """The app's answer for one call. False when nobody waits for that id (late or unknown)."""
        slot = self._waiting.get(str(ident))
        if slot is None or slot.done():
            return False
        slot.set_result(_trim(answer or {}))
        return True

    def close(self) -> None:
        """The session ended: every caller still waiting gets a plain failure."""
        pending = list(self._waiting.values())
        self._waiting.clear()
        for slot in pending:
            if not slot.done():
                slot.set_result(_failed("The conversation ended before this finished."))

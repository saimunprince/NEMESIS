"""Plan S1: a short spoken line that is a quick command is done by the app and answered at once,
with no model call; anything else, or any trouble, goes to the brain as before.

Run (from jarvis-voice/):  python -m unittest tests.test_quick_commands -v
"""

from __future__ import annotations

import asyncio
import unittest

from tests.test_cov2_agent_service import ServiceCase, agent_service  # noqa: F401  (same harness and skip)

try:
    from pipecat.frames.frames import LLMFullResponseEndFrame, LLMFullResponseStartFrame, LLMTextFrame
except Exception:  # noqa: BLE001 — the harness skips the cases then
    LLMTextFrame = LLMFullResponseStartFrame = LLMFullResponseEndFrame = None  # type: ignore[assignment]


class QuickBridge:
    """The app: answers quick_command calls from a table; records every call."""

    def __init__(self, answers: dict[str, dict] | None = None, delay: float = 0.0, fail: bool = False) -> None:
        self.answers = answers or {}
        self.delay = delay
        self.fail = fail
        self.calls: list[tuple[str, dict]] = []
        self.closed = 0

    async def call(self, name: str, args: dict) -> dict:
        self.calls.append((name, dict(args)))
        if self.delay:
            await asyncio.sleep(self.delay)
        if self.fail:
            raise ConnectionError("the app went away")
        return self.answers.get(args.get("line", ""), {"ok": False, "text": "NOT_QUICK"})

    def close(self) -> None:
        self.closed += 1


class QuickCommandTests(ServiceCase):
    async def test_a_quick_command_is_answered_by_the_app_and_never_reaches_the_brain(self) -> None:
        bridge = QuickBridge({"volume up": {"ok": True, "text": "Volume up."}})
        await self.make(bridge=bridge)
        await self.hear("volume up")
        await self.spin()
        self.assertEqual(bridge.calls, [("quick_command", {"line": "volume up"})])
        self.assertEqual(self.brain.said, [])
        self.assertEqual([f.text for f in self.pushed_of(LLMTextFrame)], ["Volume up."])
        self.assertEqual(len(self.pushed_of(LLMFullResponseStartFrame)), 1)
        self.assertEqual(len(self.pushed_of(LLMFullResponseEndFrame)), 1)

    async def test_any_other_line_goes_to_the_brain(self) -> None:
        bridge = QuickBridge()
        await self.make(bridge=bridge)
        await self.hear("what is the capital of Peru")
        await self.spin()
        self.assertEqual(self.brain.said, ["what is the capital of Peru"])
        self.assertEqual(self.pushed_of(LLMTextFrame), [])

    async def test_long_lines_are_not_even_asked_about(self) -> None:
        bridge = QuickBridge()
        await self.make(bridge=bridge)
        long_line = "open youtube and then find the latest video about the football match from last night please"
        await self.hear(long_line)
        await self.spin()
        self.assertEqual(bridge.calls, [])
        self.assertEqual(self.brain.said, [long_line])

    async def test_an_app_that_is_slow_or_gone_never_loses_the_line(self) -> None:
        for bridge in (QuickBridge(delay=5.0), QuickBridge(fail=True)):
            with self.subTest(slow=bridge.delay > 0):
                await self.make(bridge=bridge)
                original = agent_service.QUICK_WAIT_SECS
                agent_service.QUICK_WAIT_SECS = 0.05
                try:
                    await self.hear("mute")
                    await self.spin(0.2)
                finally:
                    agent_service.QUICK_WAIT_SECS = original
                self.assertEqual(self.brain.said, ["mute"])

    async def test_a_failed_quick_command_is_still_answered_plainly(self) -> None:
        bridge = QuickBridge({"open paint": {"ok": True, "text": "That did not work: Paint could not be opened."}})
        await self.make(bridge=bridge)
        await self.hear("open paint")
        await self.spin()
        self.assertEqual(self.brain.said, [])
        self.assertEqual([f.text for f in self.pushed_of(LLMTextFrame)], ["That did not work: Paint could not be opened."])

    async def test_no_app_bridge_means_the_brain_answers(self) -> None:
        await self.make(bridge=None)
        await self.hear("volume up")
        await self.spin()
        self.assertEqual(self.brain.said, ["volume up"])

    async def test_during_screen_work_the_line_steers_that_work(self) -> None:
        bridge = QuickBridge({"stop": {"ok": True, "text": "x"}})
        await self.make(bridge=bridge)
        self.brain.on_screen = True
        await self.hear("stop")
        await self.spin()
        self.assertEqual(bridge.calls, [])


if __name__ == "__main__":
    unittest.main()

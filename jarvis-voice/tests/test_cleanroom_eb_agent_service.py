"""Clean-room stage 1 (engine-b): black-box tests for agent_service.py (the brain inside Pipecat).

Spec: docs/cleanroom/engine-b.md, section "agent_service.py". Public API only: the phrase
functions, `quick_line`, the constants, and ClaudeAgentLLMService driven through Pipecat frames and
through the listener it hands to the brain. The brain (AgentBrain), the app channel and the bridge
are faked; no process, model, microphone or screen is touched.
"""

from __future__ import annotations

import asyncio
import unittest
from unittest import mock

try:
    from pipecat.clocks.system_clock import SystemClock
    from pipecat.frames.frames import (
        EndFrame,
        ErrorFrame,
        LLMContextFrame,
        LLMFullResponseEndFrame,
        LLMFullResponseStartFrame,
        LLMTextFrame,
        StartFrame,
    )
    from pipecat.processors.aggregators.llm_context import LLMContext
    from pipecat.processors.frame_processor import FrameDirection, FrameProcessorSetup
    from pipecat.utils.asyncio.task_manager import TaskManager

    from jarvis_voice import agent_service
    from jarvis_voice.agent import AgentConfig
    from jarvis_voice.agent_service import ClaudeAgentLLMService, is_backchannel, is_stop_request, quick_line

    IMPORT_ERROR = ""
except Exception as error:  # noqa: BLE001 — pipecat or the SDK missing in this Python = skip
    agent_service = None
    IMPORT_ERROR = f"{type(error).__name__}: {error}"


@unittest.skipIf(agent_service is None, f"agent_service.py could not be imported: {IMPORT_ERROR}")
class ConstantsTest(unittest.TestCase):
    def test_values(self) -> None:
        self.assertEqual(agent_service.HOLD_MAX_SECS, 10.0)
        self.assertEqual(agent_service.TURN_SETTLE_SECS, 0.05)
        self.assertEqual(agent_service.SETTLE_WAIT_SECS, 1.5)
        self.assertEqual(agent_service.MAX_RETRIES, 2)
        self.assertEqual(agent_service.QUICK_TOOL, "quick_command")
        self.assertEqual(agent_service.QUICK_NOT, "NOT_QUICK")
        self.assertEqual(agent_service.QUICK_MAX_CHARS, 60)
        self.assertEqual(agent_service.QUICK_MAX_WORDS, 8)
        self.assertEqual(agent_service.QUICK_WAIT_SECS, 2.0)
        self.assertEqual(agent_service.QUICK_IDENTITY_WAIT_SECS, 2.0)
        self.assertEqual(agent_service.TYPED_LINES_KEPT, 16)


@unittest.skipIf(agent_service is None, f"agent_service.py could not be imported: {IMPORT_ERROR}")
class PhraseTest(unittest.TestCase):
    def test_soft_words_on_both_sides_of_a_stop(self) -> None:
        for text in ("ok jarvis stop please", "arey thamo", "ektu thamo", "এখনই থামো", "জার্ভিস, থামো প্লিজ", "plz cancel it"):
            self.assertTrue(is_stop_request(text), text)

    def test_kore_dao_forms(self) -> None:
        for text in ("bondho kore dao", "stop kore din", "cancel kore den", "thamiye dao", "বন্ধ করে দাও", "থামিয়ে দিন", "স্টপ করে দেন"):
            self.assertTrue(is_stop_request(text), text)

    def test_at_most_three_stops_in_a_row(self) -> None:
        self.assertTrue(is_stop_request("stop stop stop"))
        self.assertFalse(is_stop_request("stop stop stop stop"))

    def test_invisible_marks_and_case_change_nothing(self) -> None:
        self.assertTrue(is_stop_request("s\u200btop"))
        self.assertTrue(is_stop_request("\ufeffSTOP"))
        self.assertTrue(is_stop_request("  Never Mind  "))

    def test_non_strings_are_tolerated(self) -> None:
        self.assertFalse(is_stop_request(None))  # type: ignore[arg-type]
        self.assertFalse(is_stop_request(12))  # type: ignore[arg-type]
        self.assertFalse(is_backchannel(None))  # type: ignore[arg-type]

    def test_backchannel_up_to_three_nods(self) -> None:
        for text in ("shabash", "bhalo", "great, nice", "hmmm", "ji", "আচ্ছা আচ্ছা", "ok ok ok"):
            self.assertTrue(is_backchannel(text), text)
        self.assertFalse(is_backchannel("ok ok ok ok"))
        self.assertFalse(is_backchannel("good, now open it"))


@unittest.skipIf(agent_service is None, f"agent_service.py could not be imported: {IMPORT_ERROR}")
class QuickLineTest(unittest.TestCase):
    def test_name_and_please_come_off_both_ends(self) -> None:
        self.assertEqual(quick_line("Hey Jarvis, open YouTube"), "open YouTube")
        self.assertEqual(quick_line("please open notepad please"), "open notepad")
        self.assertEqual(quick_line("ok jarvis, please, volume up, jarvis"), "volume up")

    def test_a_line_that_is_only_the_name_is_kept(self) -> None:
        self.assertEqual(quick_line("Jarvis"), "Jarvis")
        self.assertEqual(quick_line("please"), "please")

    def test_the_song_ta_comes_off(self) -> None:
        self.assertEqual(quick_line("song ta next koro"), "song next koro")
        self.assertEqual(quick_line("ভিডিওটা বন্ধ করো"), "ভিডিও বন্ধ করো")

    def test_words_that_only_start_like_the_name_are_left(self) -> None:
        self.assertEqual(quick_line("jarvisify the lights"), "jarvisify the lights")

    def test_empty_and_invisible(self) -> None:
        self.assertEqual(quick_line(None), "")
        self.assertEqual(quick_line("  "), "")
        self.assertEqual(quick_line("open\u200b notepad"), "open notepad")


class FakeBrain:
    def __init__(self, config, listener=None, call_app=None, screen=None) -> None:
        self.listener = listener
        self.closed = False
        self.working = False
        self.doing_work = False
        self.on_screen = False
        self.jobs: list[str] = []
        self.calls: list[tuple] = []

    async def start(self) -> None:
        self.calls.append(("start",))

    async def stop(self, touch_hands: bool = True) -> None:
        self.calls.append(("stop", touch_hands))
        self.closed = True

    def user_speaking(self, speaking: bool) -> None:
        self.calls.append(("user_speaking", speaking))

    async def barge_in(self) -> None:
        self.calls.append(("barge_in",))

    async def interrupt(self, cut_in: bool = False) -> None:
        self.calls.append(("interrupt", cut_in))

    async def say(self, text: str, note: str = "", mid_job: bool = False) -> None:
        self.calls.append(("say", text, note, mid_job))

    async def retry(self, line: str) -> None:
        self.calls.append(("retry", line))

    async def cue(self, text: str) -> bool:
        self.calls.append(("cue", text))
        return True

    def said(self) -> list[str]:
        return [call[1] for call in self.calls if call[0] == "say"]


class Channel:
    def __init__(self) -> None:
        self.sent: list[dict] = []

    async def send(self, message: dict) -> None:
        self.sent.append(message)


class Bridge:
    def __init__(self, answer=None) -> None:
        self.answer = answer if answer is not None else {"ok": True, "text": "NOT_QUICK"}
        self.asked: list[tuple[str, dict]] = []
        self.closed = 0

    async def call(self, name, args):
        self.asked.append((name, dict(args)))
        return self.answer

    def close(self) -> None:
        self.closed += 1


@unittest.skipIf(agent_service is None, f"agent_service.py could not be imported: {IMPORT_ERROR}")
class ServiceTest(unittest.IsolatedAsyncioTestCase):
    async def build(self, *, bridge=None) -> None:
        self.channel = Channel()
        with mock.patch.object(agent_service, "AgentBrain", FakeBrain):
            self.service = ClaudeAgentLLMService(
                config=AgentConfig(model="claude-test", system_prompt="p", env={}, cwd="."),
                channel=self.channel, bridge=bridge, floor=None, parent_pid=1,
            )
        self.brain: FakeBrain = self.service.brain
        self.pushed: list = []

        async def push(frame, direction=None) -> None:
            self.pushed.append(frame)

        self.service.push_frame = push
        self.context = LLMContext()
        self.service.watch_context(self.context)
        await self.service.setup(FrameProcessorSetup(clock=SystemClock(), task_manager=TaskManager(), pipeline_worker=None))
        self.addAsyncCleanup(self.finish)
        await self.service.process_frame(StartFrame(), FrameDirection.DOWNSTREAM)
        await self.spin()

    async def finish(self) -> None:
        if not any(call[0] == "stop" for call in self.brain.calls):
            await self.service.process_frame(EndFrame(), FrameDirection.DOWNSTREAM)
        await self.service.cleanup()

    async def spin(self) -> None:
        for _ in range(10):
            await asyncio.sleep(0)

    async def hear(self, text: str) -> None:
        self.context.add_message({"role": "user", "content": text})
        await self.service.process_frame(LLMContextFrame(context=self.context), FrameDirection.DOWNSTREAM)
        await self.spin()

    async def event(self, event_name: str, /, **data) -> None:
        await self.brain.listener(event_name, data)

    async def test_the_floor_property_is_none_without_a_floor(self) -> None:
        await self.build()
        self.assertIsNone(self.service.floor)
        self.assertIsNotNone(self.service.brain)

    async def test_a_document_card_with_defaults(self) -> None:
        await self.build()
        await self.event("document", kind="docx", name="plan.docx", path="C:/x/plan.docx", size=12)
        await self.event("document")
        self.assertEqual(self.channel.sent, [
            {"type": "jarvis-document", "action": "made", "kind": "docx", "name": "plan.docx", "path": "C:/x/plan.docx", "size": 12},
            {"type": "jarvis-document", "action": "made", "kind": "", "name": "", "path": "", "size": 0},
        ])

    async def test_thinking_goes_to_the_chat_only(self) -> None:
        await self.build()
        await self.event("thinking", text="planning the steps")
        self.assertEqual(self.channel.sent, [{"type": "jarvis-thinking", "text": "planning the steps"}])
        self.assertEqual([f for f in self.pushed if isinstance(f, LLMTextFrame)], [])

    async def test_a_quiet_verdict_tells_the_app_and_a_cue_quiet_does_not(self) -> None:
        await self.build()
        await self.event("floor", decision="quiet", why="other")
        await self.event("floor", decision="quiet", why="rest", cue=True)
        await self.event("floor", decision="speak", why="")
        self.assertEqual(self.channel.sent, [{"type": "jarvis-floor", "state": "quiet", "why": "other"}])

    async def test_a_non_fatal_error_is_passed_as_it_is(self) -> None:
        await self.build()
        await self.event("error", detail="rate limited", fatal=False)
        self.assertEqual([f.error for f in self.pushed if isinstance(f, ErrorFrame)], ["rate limited"])

    async def test_a_quick_command_is_spoken_without_the_brain_and_the_app_note_is_opened_and_closed(self) -> None:
        bridge = Bridge({"ok": True, "text": "Volume up."})
        await self.build(bridge=bridge)
        emitted: list = []
        with mock.patch.object(agent_service.host, "emit", lambda name, **fields: emitted.append((name, fields))):
            await self.hear("Jarvis, volume up please")
        self.assertEqual(bridge.asked, [("quick_command", {"line": "volume up"})])
        self.assertEqual(self.brain.said(), [])
        kinds = [type(f) for f in self.pushed if not isinstance(f, StartFrame)]
        self.assertEqual(kinds, [LLMFullResponseStartFrame, LLMTextFrame, LLMFullResponseEndFrame])
        notes = [fields for name, fields in emitted if name == "identity_quick"]
        self.assertEqual(len(notes), 2)
        self.assertEqual(notes[0]["origin"], "spoken")
        self.assertIn("stretches", notes[0])
        self.assertEqual(notes[1], {"done": True, "call": notes[0]["call"]})
        self.assertEqual(len(notes[0]["call"]), 16)

    async def test_not_quick_or_not_ok_reaches_the_brain_as_said(self) -> None:
        for answer in ({"ok": True, "text": "NOT_QUICK"}, {"ok": False, "text": "Volume up."}, {"ok": True, "text": "  "}, "odd"):
            with self.subTest(answer=answer):
                bridge = Bridge(answer)
                await self.build(bridge=bridge)
                with mock.patch.object(agent_service.host, "emit", lambda *a, **k: None):
                    await self.hear("Jarvis, volume up please")
                self.assertEqual(self.brain.said(), ["Jarvis, volume up please"])
                await self.finish()

    async def test_a_line_of_more_than_eight_words_is_never_asked_about(self) -> None:
        bridge = Bridge({"ok": True, "text": "Done."})
        await self.build(bridge=bridge)
        with mock.patch.object(agent_service.host, "emit", lambda *a, **k: None):
            await self.hear("one two three four five six seven eight nine")
        self.assertEqual(bridge.asked, [])
        self.assertEqual(self.brain.said(), ["one two three four five six seven eight nine"])

    async def test_during_screen_work_the_quick_matcher_is_not_asked_and_the_hands_pause(self) -> None:
        bridge = Bridge({"ok": True, "text": "Done."})
        await self.build(bridge=bridge)
        self.brain.working = self.brain.doing_work = self.brain.on_screen = True
        with mock.patch.object(agent_service.host, "emit", lambda *a, **k: None):
            await self.hear("no, the other one")
        self.assertEqual(bridge.asked, [])
        self.assertIn(("interrupt", False), self.brain.calls)
        say = [c for c in self.brain.calls if c[0] == "say"][-1]
        self.assertEqual(say[1], "no, the other one")
        self.assertIn(agent_service.CUT_IN, say[2])
        self.assertTrue(say[3])  # mid_job

    async def test_discard_closes_the_bridge_and_stops_a_live_brain_without_the_hands(self) -> None:
        bridge = Bridge()
        await self.build(bridge=bridge)
        await self.service.discard()
        self.assertGreaterEqual(bridge.closed, 1)
        self.assertIn(("stop", False), self.brain.calls)


if __name__ == "__main__":
    unittest.main()

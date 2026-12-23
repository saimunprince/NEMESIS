"""Timing marks of the screen path (docs/FREEFALL_AUDIT.md F18, jarvis_voice/screen_timing.py).

End of speech -> first feedback -> pointer -> first input -> done, one line per turn with screen work, to a
local file only, numbers and fixed words only. Off by default. The clock is a fake here; ScreenTools runs
over the evaluation's simulated desktop (tools/eval/engine/sim_desktop.py): no real input, no real screen.

Run (from the repo root):  node tools/run-py-tests.js voice -p "test_screen_timing*"
"""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import sys
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "jarvis-voice"))
sys.path.insert(0, str(ROOT / "tools" / "eval" / "engine"))

from jarvis_voice import action_checks, screen_timing  # noqa: E402
from jarvis_voice.config import ScreenLimits  # noqa: E402

KEYS = {"ts", "from", "feedback_ms", "pointer_ms", "action_ms", "done_ms", "steps", "actions", "status"}


class Clock:
    def __init__(self) -> None:
        self.now = 100.0

    def __call__(self) -> float:
        return self.now


class Marks(unittest.TestCase):
    def setUp(self) -> None:
        self.folder = Path(tempfile.mkdtemp(prefix="jarvis-timing-"))
        self.addCleanup(shutil.rmtree, self.folder, True)
        self.clock = Clock()

    def timing(self, enabled: bool = True) -> screen_timing.ScreenTiming:
        return screen_timing.ScreenTiming(enabled, root=self.folder, clock=self.clock, wall=lambda: 1_766_400_000.0)

    def at(self, secs: float) -> None:
        self.clock.now = 100.0 + secs

    def test_off_by_default_and_off_writes_nothing(self) -> None:
        self.assertFalse(ScreenLimits().timing_marks)
        marks = self.timing(enabled=False)
        marks.speaking(True)
        marks.speaking(False)
        marks.turn_start()
        marks.screen_event("start")
        marks.screen_event("acted")
        self.assertIsNone(marks.turn_end("done"))
        self.assertEqual(list(self.folder.iterdir()), [])

    def test_a_spoken_turn_is_measured_from_the_end_of_speech(self) -> None:
        marks = self.timing()
        marks.speaking(True)
        self.at(1.0)
        marks.speaking(False)          # they stopped speaking
        self.at(1.6)
        marks.turn_start()             # the words reached the brain
        self.at(1.9)
        marks.screen_event("start")    # the HUD's first sign of work
        marks.screen_event("step")
        self.at(2.3)
        marks.screen_event("target")   # the action point is shown
        marks.screen_event("check")
        self.at(2.5)
        marks.screen_event("acted")    # the first input went
        marks.screen_event("step")
        self.at(2.9)
        marks.screen_event("acted")
        self.at(3.4)
        line = marks.turn_end("done")
        self.assertEqual(line, {"ts": 1_766_400_000, "from": "speech", "feedback_ms": 900, "pointer_ms": 1300, "action_ms": 1500,
                                "done_ms": 2400, "steps": 2, "actions": 2, "status": "done"})
        kept = screen_timing.read_lines(self.folder)
        self.assertEqual(kept, [line])
        self.assertEqual(set(kept[0]), KEYS)

    def test_a_repeated_quiet_signal_does_not_move_the_end_of_speech(self) -> None:
        # agent_service._give says "not speaking" again when the sentence is handed over: not a new end of speech.
        marks = self.timing()
        marks.speaking(True)
        self.at(1.0)
        marks.speaking(False)
        self.at(1.5)
        marks.speaking(False)
        marks.turn_start()
        marks.screen_event("start")
        self.assertEqual(marks.turn_end("done")["feedback_ms"], 500)

    def test_a_typed_turn_and_an_old_end_of_speech_count_from_the_turn(self) -> None:
        marks = self.timing()
        marks.turn_start()
        self.at(0.2)
        marks.screen_event("start")
        self.assertEqual(marks.turn_end("done")["from"], "turn")
        marks.speaking(True)
        marks.speaking(False)
        self.at(0.2 + screen_timing.SPEECH_WINDOW_SECS + 1)
        marks.turn_start()
        marks.screen_event("start")
        line = marks.turn_end("stopped")
        self.assertEqual((line["from"], line["feedback_ms"], line["status"]), ("turn", 0, "stopped"))

    def test_a_turn_without_screen_work_writes_nothing_and_missing_marks_are_null(self) -> None:
        marks = self.timing()
        marks.turn_start()
        self.assertIsNone(marks.turn_end(None))
        marks.turn_start()
        marks.screen_event("start")
        marks.screen_event("step")      # a look only: no pointer, no input
        line = marks.turn_end("done")
        self.assertEqual((line["pointer_ms"], line["action_ms"], line["actions"]), (None, None, 0))
        self.assertEqual(len(screen_timing.read_lines(self.folder)), 1)

    def test_the_show_me_how_ring_is_feedback_and_pointer(self) -> None:
        marks = self.timing()
        marks.turn_start()
        self.at(0.4)
        marks.pointer_event("clear")    # taking a ring down is not a mark
        marks.pointer_event("show")
        line = marks.turn_end("done")
        self.assertEqual((line["feedback_ms"], line["pointer_ms"]), (400, 400))

    def test_a_wait_is_not_an_action(self) -> None:
        # The "wait" tool sends no input: it is feedback, never the first input or an action.
        marks = self.timing()
        marks.turn_start()
        self.at(0.3)
        marks.screen_event("acted", tool="wait")
        self.at(0.8)
        marks.screen_event("acted", tool="key")
        line = marks.turn_end("done")
        self.assertEqual((line["feedback_ms"], line["action_ms"], line["actions"]), (300, 800, 1))

    def test_a_sentence_spoken_during_screen_work_keeps_the_running_turn(self) -> None:
        marks = self.timing()
        marks.speaking(True)
        marks.speaking(False)
        self.at(0.5)
        marks.turn_start()
        self.at(0.7)
        marks.screen_event("acted", tool="key")
        self.at(1.0)
        marks.speaking(True)
        self.at(1.5)
        marks.speaking(False)
        marks.turn_start(continuing=True)   # "ok thanks" while the work runs
        self.at(2.0)
        line = marks.turn_end("done")
        self.assertEqual((line["from"], line["action_ms"], line["done_ms"], line["actions"]), ("speech", 700, 2000, 1))
        # Its end of speech was used up by the running turn: the next typed turn counts from itself.
        marks.turn_start()
        marks.screen_event("start")
        self.assertEqual(marks.turn_end("done")["from"], "turn")

    def test_a_typed_line_drops_an_end_of_speech_that_never_became_a_turn(self) -> None:
        # Floor mode: words for someone else in the room (or a "hmm") end speech but start no turn.
        marks = self.timing()
        marks.speaking(True)
        self.at(1.0)
        marks.speaking(False)
        self.at(5.0)
        marks.typed()                  # the pipeline handed a typed line to the brain
        marks.turn_start()
        marks.screen_event("start")
        line = marks.turn_end("done")
        self.assertEqual((line["from"], line["feedback_ms"]), ("turn", 0))
        # Off: nothing happens.
        off = self.timing(enabled=False)
        off.typed()
        self.assertIsNone(off.turn_end("done"))

    def test_an_unknown_status_is_a_fixed_word_and_a_broken_folder_never_raises(self) -> None:
        marks = self.timing()
        marks.turn_start()
        marks.screen_event("start")
        self.assertEqual(marks.turn_end("the user's own words")["status"], "other")
        blocked = self.folder / "file"
        blocked.write_text("x", encoding="utf-8")
        broken = screen_timing.ScreenTiming(True, root=blocked / "sub", clock=self.clock)
        broken.turn_start()
        broken.screen_event("start")
        self.assertIsNotNone(broken.turn_end("done"))   # computed, not written, no exception


class ScreenToolsMarks(unittest.TestCase):
    """The marks inside the real ScreenTools, over the simulated desktop (nothing real is touched)."""

    def setUp(self) -> None:
        from loguru import logger

        logger.disable("jarvis_voice")
        self.addCleanup(logger.enable, "jarvis_voice")
        self.folder = tempfile.mkdtemp(prefix="jarvis-timing-data-")
        self.addCleanup(shutil.rmtree, self.folder, True)
        env = mock.patch.dict(os.environ, {"JARVIS_DATA_DIR": self.folder})
        env.start()
        self.addCleanup(env.stop)

    def tools(self, **limits):
        import sim_desktop
        from jarvis_voice.screen import ScreenTools

        class Turn:
            def current_tool_id(self):
                return "t"

            def message_seq(self):
                return 1

            def later_tool_names(self, _tool_id):
                return []

        sim = sim_desktop.SimDesktop.from_case({"front": "calculator"})
        tools = ScreenTools(aim="claude", hands=sim_desktop.SimHands(sim), finder=sim_desktop.SimFinder(sim),
                            limits=replace(ScreenLimits(settle_ms=0, between_ms=0, hold_after_ms=0), **limits),
                            emit=lambda *a, **k: None, checks=action_checks.CheckLimits())
        tools.bind(Turn())
        return sim, tools

    def turn(self, tools) -> None:
        tools.user_speaking(True)
        tools.user_speaking(False)
        tools.user_spoke("press seven on the calculator")
        box = __import__("sim_desktop").calc_buttons()["7"]

        async def work():
            await tools.call("screenshot", {})
            await tools.call("left_click", {"coordinate": [(box[0] + box[2]) // 2, (box[1] + box[3]) // 2], "target": "the 7 key"})

        asyncio.run(work())
        tools.turn_ended(aborted=False)

    def test_on_one_line_per_turn_in_the_data_folder_with_no_words(self) -> None:
        sim, tools = self.tools(timing_marks=True)
        self.turn(tools)
        self.assertEqual(sim.calc_display, "7")
        files = list((Path(self.folder) / "screen-timing").glob("screen-timing-*.jsonl"))
        self.assertEqual(len(files), 1)
        text = files[0].read_text(encoding="utf-8")
        for word in ("seven", "press", "7 key", "Calculator"):
            self.assertNotIn(word, text)
        [line] = [json.loads(raw) for raw in text.splitlines()]
        self.assertEqual(set(line), KEYS)
        self.assertEqual((line["from"], line["status"], line["steps"], line["actions"]), ("speech", "done", 2, 1))
        self.assertTrue(0 <= line["feedback_ms"] <= line["pointer_ms"] <= line["action_ms"] <= line["done_ms"], line)

    def test_the_wait_tool_is_not_counted_as_input(self) -> None:
        sim, tools = self.tools(timing_marks=True)
        tools.user_spoke("wait a second")
        asyncio.run(tools.call("wait", {"duration": 0.01}))
        tools.turn_ended(aborted=False)
        line = tools._timing.last
        self.assertEqual(sim.state()["inputs"], 0)
        self.assertEqual((line["action_ms"], line["actions"], line["steps"]), (None, 0, 1))

    def test_a_mid_job_sentence_does_not_lose_the_turn(self) -> None:
        sim, tools = self.tools(timing_marks=True)
        tools.user_spoke("type a")
        asyncio.run(tools.call("key", {"text": "a"}))
        tools.user_speaking(True)
        tools.user_speaking(False)
        tools.user_spoke("ok thanks")   # agent.py hands mid-job lines to user_spoke too
        tools.turn_ended(aborted=False)
        line = tools._timing.last
        self.assertEqual(sim.state()["inputs"], 1)
        self.assertIsNotNone(line)
        self.assertEqual((line["from"], line["actions"], line["status"]), ("turn", 1, "done"))

    def test_a_typed_line_reaches_the_marks(self) -> None:
        _sim, tools = self.tools(timing_marks=True)
        tools.user_speaking(True)
        tools.user_speaking(False)      # speech that never became a turn
        tools.typed_turn()
        tools.user_spoke("press seven")
        asyncio.run(tools.call("screenshot", {}))
        tools.turn_ended(aborted=False)
        self.assertEqual(tools._timing.last["from"], "turn")

    def test_off_as_shipped_nothing_is_written(self) -> None:
        sim, tools = self.tools()
        self.turn(tools)
        self.assertEqual(sim.calc_display, "7")
        self.assertFalse((Path(self.folder) / "screen-timing").exists())


try:  # the voice pipeline's service (pipecat): a typed line tells the brain, a spoken one does not
    from tests.test_cov2_agent_service import FakeBrain as _ServiceFakeBrain
    from tests.test_cov2_agent_service import ServiceCase, agent_service
    from tests import test_cov2_agent_service as _service_tests
except Exception:  # noqa: BLE001 — pipecat missing: skipped
    ServiceCase = None  # type: ignore[assignment,misc]

if ServiceCase is not None and agent_service is not None:
    from pipecat.processors.frameworks.rtvi import RTVISendTextFrame

    class TypedBrain(_ServiceFakeBrain):
        def typed_turn(self) -> None:
            self.calls.append(("typed_turn",))

    class ServiceTypedLines(ServiceCase):
        async def make(self, **kw) -> None:  # type: ignore[override]
            with mock.patch.object(_service_tests, "FakeBrain", TypedBrain):
                await super().make(**kw)

        def typed(self) -> int:
            return sum(1 for c in self.brain.calls if c[0] == "typed_turn")

        async def test_a_typed_line_tells_the_brain_and_a_spoken_one_does_not(self) -> None:
            from jarvis_voice import speaker

            await self.make()
            with mock.patch.object(speaker, "take_turn", lambda: (1, 2)):
                await self.hear("open the report")
                await self.spin()
                self.assertEqual(self.typed(), 0)
                await self.frame(RTVISendTextFrame(msg_id="m1", text="press seven"))
                await self.hear("press seven")
                await self.spin()
            self.assertEqual(self.typed(), 1)
            self.assertEqual(self.brain.said, ["open the report", "press seven"])


if __name__ == "__main__":
    unittest.main()

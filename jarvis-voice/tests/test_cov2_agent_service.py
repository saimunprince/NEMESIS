"""agent_service.py: the brain's place in the Pipecat pipeline.

The real ClaudeAgentLLMService runs here on Pipecat's own base classes. Faked at the boundary:
the brain (AgentBrain: no process, no model), the app channel, and the frames it pushes on.
Frames are handed to `process_frame` the way the pipeline hands them.
"""

from __future__ import annotations

import asyncio
import threading
import unittest
from unittest import mock

try:
    from pipecat.clocks.system_clock import SystemClock
    from pipecat.frames.frames import (
        BotStartedSpeakingFrame,
        BotStoppedSpeakingFrame,
        CancelFrame,
        EndFrame,
        ErrorFrame,
        InterruptionFrame,
        LLMContextFrame,
        LLMFullResponseEndFrame,
        LLMFullResponseStartFrame,
        LLMTextFrame,
        StartFrame,
        UserStartedSpeakingFrame,
        UserStoppedSpeakingFrame,
    )
    from pipecat.processors.aggregators.llm_context import LLMContext
    from pipecat.processors.frame_processor import FrameDirection, FrameProcessorSetup
    from pipecat.utils.asyncio.task_manager import TaskManager

    from jarvis_voice import agent_service, config, floor as floor_module
    from jarvis_voice.agent import CUT_IN, JOBS_RUNNING, STOPPED_MID, AgentConfig
    from jarvis_voice.agent_service import ClaudeAgentLLMService, is_backchannel, is_stop_request
    from jarvis_voice.floor import Floor, FloorLimits, Signals
    from jarvis_voice.turns import EMPTY_TURN_CUE

    SERVICE_ERROR = ""
except Exception as error:  # noqa: BLE001 — pipecat missing in this Python = skip, not fail
    agent_service = None
    SERVICE_ERROR = f"{type(error).__name__}: {error}"


class FakeBrain:
    """Stands in for AgentBrain; records what the service asks of it."""

    def __init__(self, config, listener=None, call_app=None, screen=None) -> None:
        self.config = config
        self.listener = listener
        self.call_app = call_app
        self.closed = False
        self.working = False
        self.doing_work = False
        self.on_screen = False
        self.jobs: list[str] = []
        self.calls: list[tuple] = []
        self.cue_answer = True
        self.say_errors: list[Exception] = []

    def named(self, name: str) -> list[tuple]:
        return [call for call in self.calls if call[0] == name]

    @property
    def said(self) -> list[str]:
        return [call[1] for call in self.named("say")]

    async def start(self) -> None:
        self.calls.append(("start",))

    async def stop(self, touch_hands: bool = True) -> None:
        self.calls.append(("stop", touch_hands))
        self.closed = True

    def user_speaking(self, speaking: bool) -> None:
        self.calls.append(("user_speaking", speaking))

    async def barge_in(self) -> None:
        self.calls.append(("barge_in",))

    async def interrupt(self) -> None:
        self.calls.append(("interrupt",))
        self.working = False
        self.on_screen = False

    async def say(self, text: str, note: str = "", mid_job: bool = False) -> None:
        if self.say_errors:
            raise self.say_errors.pop(0)
        self.calls.append(("say", text, note, mid_job))

    async def retry(self, line: str) -> None:
        self.calls.append(("retry", line))

    async def cue(self, text: str) -> bool:
        self.calls.append(("cue", text))
        return self.cue_answer


class Channel:
    def __init__(self) -> None:
        self.sent: list[dict] = []

    async def send(self, message: dict) -> None:
        self.sent.append(message)


class Bridge:
    def __init__(self) -> None:
        self.closed = 0

    async def call(self, *_args, **_kwargs):
        return {}

    def close(self) -> None:
        self.closed += 1


class Clock:
    def __init__(self) -> None:
        self.at = 1000.0

    def __call__(self) -> float:
        return self.at


def user(text) -> dict:
    return {"role": "user", "content": text}


@unittest.skipIf(agent_service is None, f"agent_service.py could not be imported: {SERVICE_ERROR}")
class PhraseTests(unittest.TestCase):
    def test_a_bare_stop_is_a_stop_request(self) -> None:
        for text in ("stop", "Stop it.", "STOP NOW!", "please stop", "ok stop that", "cancel", "Jarvis, stop", "bas, thamo", "theme jao", "bondho koro", "থামো", "এই থামো", "বন্ধ করো।", "stop please"):
            self.assertTrue(is_stop_request(text), text)

    def test_a_sentence_that_only_mentions_stop_is_not(self) -> None:
        for text in ("", None, "find a picture of a stop sign", "don't stop", "stop the music and open notepad", "cancel my 3 pm meeting", "thamo na"):
            self.assertFalse(is_stop_request(text), text)

    def test_a_stop_said_twice_or_three_times_is_still_a_stop(self) -> None:
        # freefall F10: under stress people repeat it.
        for text in ("stop stop", "Stop, stop!", "stop stop stop", "থামো থামো", "thamo thamo", "cancel, cancel", "please stop stop"):
            self.assertTrue(is_stop_request(text), text)

    def test_precomposed_and_decomposed_bangla_both_match(self) -> None:
        # ড় as one code point (U+09DC, what many keyboards and transcribers write) or as ড + nukta (U+09A1 U+09BC).
        for text in ("দাঁ\u09dcাও", "দাঁ\u09a1\u09bcাও", "ছে\u09dcে দাও", "ছে\u09a1\u09bcে দাও", "ছা\u09dcো", "থা\u200cমো"):
            self.assertTrue(is_stop_request(text), ascii(text))

    def test_more_bangla_banglish_and_hindi_stop_forms(self) -> None:
        for text in (
            "never mind", "nevermind", "abort", "halt", "cancel everything", "stop koro", "cancel koren", "thamen",
            "thamo to", "chhere dao", "baad dao", "dara", "ruko", "ruk jao", "bas karo",
            "থামেন", "থামো তো", "বন্ধ করেন", "বাদ দে", "স্টপ করো", "ক্যানসেল করো", "দাঁড়া", "रुको", "रुक जाओ", "بس کرو",
        ):
            self.assertTrue(is_stop_request(text), text)

    def test_a_whole_line_about_stopping_something_else_is_still_not_a_stop(self) -> None:
        for text in ("don't stop the music", "stop stop the music", "never mind the music, open notepad", "ruko mat", "bas karo aur notepad kholo", "থামাও"):
            self.assertFalse(is_stop_request(text), text)

    def test_short_nods_are_backchannel(self) -> None:
        for text in ("ok", "Okay.", "hmm", "achha", "thik ache", "yes yes", "ok, good, nice", "হ্যাঁ", "ঠিক আছে", "Right!"):
            self.assertTrue(is_backchannel(text), text)

    def test_anything_with_content_is_not_backchannel(self) -> None:
        for text in ("", None, "ok now click the blue button", "no", "yes but the other one", "ok ok ok ok", "stop"):
            self.assertFalse(is_backchannel(text), text)


@unittest.skipIf(agent_service is None, f"agent_service.py could not be imported: {SERVICE_ERROR}")
class ServiceCase(unittest.IsolatedAsyncioTestCase):
    async def make(self, *, floor=None, bridge=None, start: bool = True) -> None:
        self.channel = Channel()
        self.bridge = bridge
        with mock.patch.object(agent_service, "AgentBrain", FakeBrain):
            self.service = ClaudeAgentLLMService(
                config=AgentConfig(model="claude-test", system_prompt="p", env={}, cwd="."),
                channel=self.channel, bridge=bridge, floor=floor, parent_pid=4242,
            )
        self.brain: FakeBrain = self.service.brain
        self.pushed: list = []

        async def push(frame, direction=FrameDirection.DOWNSTREAM) -> None:
            self.pushed.append(frame)

        self.service.push_frame = push  # where the next processor would be
        self.context = LLMContext()
        self.service.watch_context(self.context)
        await self.service.setup(FrameProcessorSetup(clock=SystemClock(), task_manager=TaskManager(), pipeline_worker=None))
        self.addAsyncCleanup(self.close)
        if start:
            await self.frame(StartFrame())
            await self.spin()

    async def close(self) -> None:
        if not self.brain.named("stop"):
            await self.frame(EndFrame())
        await self.service.cleanup()

    async def frame(self, frame) -> None:
        await self.service.process_frame(frame, FrameDirection.DOWNSTREAM)

    async def spin(self, secs: float = 0.0) -> None:
        await asyncio.sleep(secs)
        for _ in range(8):
            await asyncio.sleep(0)

    async def hear(self, *texts) -> None:
        """Whole user sentences land in the context and the aggregator runs the brain."""
        for text in texts:
            self.context.add_message(user(text))
        await self.frame(LLMContextFrame(context=self.context))

    async def brain_event(self, event: str, /, **data) -> None:
        await self.brain.listener(event, data)

    def pushed_of(self, kind) -> list:
        return [frame for frame in self.pushed if isinstance(frame, kind)]


class SentenceDeliveryTests(ServiceCase):
    async def test_a_sentence_reaches_the_brain_once(self) -> None:
        await self.make()
        await self.hear("Open the folder")
        await self.frame(LLMContextFrame(context=self.context))  # the same context again
        await self.frame(UserStoppedSpeakingFrame())
        await self.spin()
        self.assertEqual(self.brain.named("say"), [("say", "Open the folder", "", False)])

    async def test_text_parts_are_joined_and_other_parts_dropped(self) -> None:
        await self.make()
        await self.hear([{"type": "text", "text": "Look at"}, {"type": "image_url", "image_url": {"url": "data:x"}}, {"type": "text", "text": "this"}])
        self.assertEqual(self.brain.said, ["Look at this"])

    async def test_only_the_users_own_words_go_to_the_brain(self) -> None:
        await self.make()
        self.context.add_message({"role": "assistant", "content": "Hello Sir"})
        self.context.add_message({"role": "system", "content": "be brief"})
        self.context.add_message({"role": "developer", "content": "some other marker"})
        await self.hear("   ", [], "Hi")
        self.assertEqual(self.brain.said, ["Hi"])

    async def test_a_speculative_run_is_ignored(self) -> None:
        await self.make()
        self.context.add_message(user("Open the"))
        await self.frame(LLMContextFrame(context=self.context, speculation=True))
        await self.spin()
        self.assertEqual(self.brain.said, [])

    async def test_sentences_that_arrive_together_go_as_one(self) -> None:
        await self.make()
        await self.hear("Open the folder", "and sort it by date")
        self.assertEqual(self.brain.said, ["Open the folder and sort it by date"])

    async def test_the_opening_cue_is_never_glued_to_the_users_words(self) -> None:
        await self.make()
        self.assertTrue(config.is_opening_cue(config.GREETING_CUE))
        await self.hear(config.GREETING_CUE, "Hello", "are you there")
        self.assertEqual(self.brain.said, [config.GREETING_CUE, "Hello are you there"])

    async def test_a_sentence_waits_while_the_user_is_still_talking_and_goes_with_the_rest(self) -> None:
        await self.make()
        await self.frame(UserStartedSpeakingFrame())
        first = asyncio.create_task(self.hear("Open the"))
        await self.spin(0.05)
        self.assertEqual(self.brain.said, [], "the user has not finished")
        self.context.add_message(user("downloads folder"))
        await self.frame(UserStoppedSpeakingFrame())
        await first
        await self.spin(agent_service.TURN_SETTLE_SECS + 0.05)
        self.assertEqual(self.brain.said, ["Open the downloads folder"])

    async def test_a_held_sentence_is_not_held_for_ever(self) -> None:
        await self.make()
        await self.frame(UserStartedSpeakingFrame())
        with mock.patch.object(agent_service, "HOLD_MAX_SECS", 0.05):
            await self.hear("Open the folder")  # returns once the sentence was handed over
        self.assertEqual(self.brain.said, ["Open the folder"])

    async def test_an_interruption_first_saves_the_sentence_already_in_the_context(self) -> None:
        await self.make()
        self.context.add_message(user("Open the folder"))  # its frame was still queued
        await self.frame(InterruptionFrame())
        await self.spin()
        self.assertEqual(self.brain.said, ["Open the folder"])
        self.assertEqual(len(self.brain.named("barge_in")), 1)

    async def test_a_shortened_context_does_not_lose_the_newest_sentence(self) -> None:
        await self.make()
        await self.hear("one")
        self.context.add_message({"role": "assistant", "content": "First answer."})
        await self.hear("two")
        self.context.add_message({"role": "assistant", "content": "Second answer."})
        await self.frame(LLMContextFrame(context=self.context))
        # The context is cut down to a summary plus the newest sentence.
        self.context.set_messages([{"role": "assistant", "content": "summary"}, user("three")])
        await self.frame(LLMContextFrame(context=self.context))
        self.assertEqual(self.brain.said, ["one", "two", "three"])

    async def test_one_failed_hand_over_does_not_block_the_next_sentence(self) -> None:
        await self.make()
        self.brain.say_errors.append(RuntimeError("pipe closed"))
        await self.hear(config.GREETING_CUE, "Hello")
        self.assertEqual(self.brain.said, ["Hello"])

    async def test_turn_frames_tell_the_brain_and_travel_on(self) -> None:
        await self.make()
        started, stopped = UserStartedSpeakingFrame(), UserStoppedSpeakingFrame()
        await self.frame(started)
        await self.frame(stopped)
        self.assertEqual(self.brain.named("user_speaking"), [("user_speaking", True), ("user_speaking", False)])
        self.assertIn(started, self.pushed)
        self.assertIn(stopped, self.pushed)

    async def test_the_context_frame_itself_is_not_passed_on(self) -> None:
        await self.make()
        await self.hear("Hi")
        self.assertEqual(self.pushed_of(LLMContextFrame), [])


class RunningWorkTests(ServiceCase):
    async def test_stop_during_work_interrupts_it(self) -> None:
        await self.make()
        self.brain.working = True
        await self.hear("Stop it.")
        self.assertEqual([call[0] for call in self.brain.calls if call[0] in ("interrupt", "say")], ["interrupt", "say"])
        self.assertEqual(self.brain.named("say")[0], ("say", "Stop it.", "", False))

    async def test_a_repeated_stop_reaches_a_running_job_that_is_not_on_screen(self) -> None:
        # The audit's case (freefall F10): a PowerShell-style job, not screen work, and "stop stop".
        await self.make()
        self.brain.working = self.brain.doing_work = True
        await self.hear("stop stop")
        self.assertEqual([call[0] for call in self.brain.calls if call[0] in ("interrupt", "say")], ["interrupt", "say"])

    async def test_a_stop_during_work_never_goes_to_the_quick_command_matcher(self) -> None:
        class TakesEverything(Bridge):
            def __init__(self) -> None:
                super().__init__()
                self.lines: list[str] = []

            async def call(self, tool, args=None, **_kwargs):
                if tool == agent_service.QUICK_TOOL:
                    self.lines.append(str((args or {}).get("line")))
                return {"ok": True, "text": "Done."}

        bridge = TakesEverything()
        await self.make(bridge=bridge)
        self.brain.working = self.brain.doing_work = True
        await self.hear("stop")
        self.assertEqual(bridge.lines, [])
        self.assertEqual(len(self.brain.named("interrupt")), 1)

    async def test_stop_during_screen_work_tells_the_brain_it_was_cut_mid_way(self) -> None:
        await self.make()
        self.brain.working = self.brain.on_screen = self.brain.doing_work = True
        await self.hear("stop")
        self.assertEqual(len(self.brain.named("interrupt")), 1)
        self.assertEqual(self.brain.named("say")[0], ("say", "stop", STOPPED_MID, True))

    async def test_stop_with_only_background_jobs_names_them_and_interrupts_nothing(self) -> None:
        await self.make()
        self.brain.jobs = ["npm install", "backup"]
        await self.hear("stop")
        self.assertEqual(self.brain.named("interrupt"), [])
        self.assertEqual(self.brain.named("say")[0][2], JOBS_RUNNING.format(jobs="npm install; backup"))

    async def test_stop_during_work_with_background_jobs_mentions_both(self) -> None:
        await self.make()
        self.brain.working = self.brain.on_screen = True
        self.brain.jobs = ["npm install"]
        await self.hear("stop")
        note = self.brain.named("say")[0][2]
        self.assertTrue(note.startswith(STOPPED_MID))
        self.assertTrue(note.endswith(JOBS_RUNNING.format(jobs="npm install")))

    async def test_speaking_during_screen_work_pauses_the_hands_and_delivers_at_once(self) -> None:
        await self.make()
        self.brain.working = self.brain.on_screen = self.brain.doing_work = True
        await self.hear("No, the other window")
        self.assertEqual(len(self.brain.named("interrupt")), 1)
        self.assertEqual(self.brain.named("say")[0], ("say", "No, the other window", CUT_IN, True))

    async def test_a_nod_during_screen_work_does_not_pause_it(self) -> None:
        await self.make()
        self.brain.working = self.brain.on_screen = self.brain.doing_work = True
        await self.hear("ok")
        self.assertEqual(self.brain.named("interrupt"), [])
        self.assertEqual(self.brain.named("say")[0], ("say", "ok", "", True))

    async def test_speaking_during_other_work_does_not_interrupt_it(self) -> None:
        await self.make()
        self.brain.working = self.brain.doing_work = True  # a long command, not the screen
        await self.hear("Also check the logs")
        self.assertEqual(self.brain.named("interrupt"), [])
        self.assertEqual(self.brain.named("say")[0], ("say", "Also check the logs", "", True))


class UnheardTests(ServiceCase):
    """A noise-only turn cut Jarvis off: the last sentence is answered again."""

    async def noise_turn(self) -> None:
        self.context.add_message({"role": "developer", "content": EMPTY_TURN_CUE})
        await self.frame(LLMContextFrame(context=self.context))

    async def test_the_last_sentence_is_answered_again(self) -> None:
        await self.make()
        await self.hear("What time is it")
        await self.noise_turn()
        self.assertEqual(self.brain.named("retry"), [("retry", "What time is it")])
        self.assertEqual(self.brain.said, ["What time is it"], "the marker itself never goes to the brain")

    async def test_at_most_two_retries_per_sentence_and_a_new_sentence_resets_it(self) -> None:
        await self.make()
        await self.hear("What time is it")
        for _ in range(4):
            await self.noise_turn()
        self.assertEqual(len(self.brain.named("retry")), agent_service.MAX_RETRIES)
        await self.hear("And the date")
        await self.noise_turn()
        self.assertEqual(self.brain.named("retry")[-1], ("retry", "And the date"))

    async def test_nothing_to_answer_again_before_the_first_sentence(self) -> None:
        await self.make()
        await self.noise_turn()
        self.assertEqual(self.brain.named("retry"), [])

    async def test_no_retry_while_the_answer_is_still_coming(self) -> None:
        await self.make()
        await self.hear("What time is it")
        self.brain.working = True
        with mock.patch.object(agent_service, "SETTLE_WAIT_SECS", 0.05):
            await self.noise_turn()
        self.assertEqual(self.brain.named("retry"), [])

    async def test_retry_waits_for_the_interrupted_answer_to_settle(self) -> None:
        await self.make()
        await self.hear("What time is it")
        self.brain.working = True
        noise = asyncio.create_task(self.noise_turn())
        await self.spin(0.05)
        self.assertEqual(self.brain.named("retry"), [])
        self.brain.working = False
        await noise
        self.assertEqual(len(self.brain.named("retry")), 1)

    async def test_no_retry_when_the_brain_chose_to_stay_quiet(self) -> None:
        await self.make()
        await self.hear("Ali, delete that folder")
        await self.brain_event("floor", decision="quiet", why="aside")
        await self.noise_turn()
        self.assertEqual(self.brain.named("retry"), [])
        self.assertEqual(self.channel.sent, [{"type": "jarvis-floor", "state": "quiet", "why": "aside"}])

    async def test_a_speak_verdict_keeps_the_sentence_owed_and_tells_the_app_nothing(self) -> None:
        await self.make()
        await self.hear("What time is it")
        await self.brain_event("floor", decision="speak", why="")
        self.assertEqual(self.channel.sent, [])
        await self.noise_turn()
        self.assertEqual(len(self.brain.named("retry")), 1)


class BrainEventTests(ServiceCase):
    async def test_events_before_the_pipeline_runs_are_kept_in_order_and_the_brain_starts_once(self) -> None:
        await self.make(start=False)
        self.service.start_brain()   # the app connected first
        self.service.start_brain()
        await self.spin()
        await self.brain_event("session", id="nb-1", resumed=True)
        await self.brain_event("thinking", text="hm")
        self.assertEqual(self.channel.sent, [])
        await self.frame(StartFrame())
        await self.spin()
        self.assertEqual(self.channel.sent, [
            {"type": "jarvis-agent-session", "id": "nb-1", "resumed": True},
            {"type": "jarvis-thinking", "text": "hm"},
        ])
        self.assertEqual(len(self.brain.named("start")), 1)
        await self.brain_event("thinking", text="live now")
        self.assertEqual(self.channel.sent[-1], {"type": "jarvis-thinking", "text": "live now"})

    async def test_the_pipeline_start_boots_the_brain_when_nobody_did(self) -> None:
        await self.make()
        self.assertEqual(len(self.brain.named("start")), 1)

    async def test_reply_text_becomes_llm_frames(self) -> None:
        await self.make()
        await self.brain_event("reply_start")
        await self.brain_event("text", text="Four o'clock, ")
        await self.brain_event("text", text="Sir.")
        await self.brain_event("reply_end")
        kinds = [type(frame) for frame in self.pushed if not isinstance(frame, StartFrame)]
        self.assertEqual(kinds, [LLMFullResponseStartFrame, LLMTextFrame, LLMTextFrame, LLMFullResponseEndFrame])
        self.assertEqual([frame.text for frame in self.pushed_of(LLMTextFrame)], ["Four o'clock, ", "Sir."])

    async def test_tool_steps_reach_the_app(self) -> None:
        await self.make()
        await self.brain_event("tool_start", id="c1", tool="Bash", label="Run a command", args={"command": "dir"})
        await self.brain_event("tool_end", id="c1", ok=True, output="3 files", ms=120)
        await self.brain_event("tool_start", id="c2", tool="Read", label="Read a file")
        await self.brain_event("tool_end", id="c2", ok=False)
        self.assertEqual(self.channel.sent, [
            {"type": "jarvis-activity", "state": "working", "id": "c1", "tool": "Bash", "label": "Run a command", "args": {"command": "dir"}},
            {"type": "jarvis-activity", "state": "step_done", "id": "c1", "ok": True, "output": "3 files", "ms": 120},
            {"type": "jarvis-activity", "state": "working", "id": "c2", "tool": "Read", "label": "Read a file", "args": None},
            {"type": "jarvis-activity", "state": "step_done", "id": "c2", "ok": False, "output": "", "ms": None},
        ])

    async def test_context_fill_reaches_the_app_with_plain_flags(self) -> None:
        await self.make()
        await self.brain_event("context", used=140000, limit=160000, window=200000, compacting=1)
        await self.brain_event("context")
        self.assertEqual(self.channel.sent, [
            {"type": "jarvis-context", "used": 140000, "limit": 160000, "window": 200000, "compacting": True,
             "compacted": False, "summarized": False, "compact_failed": False},
            {"type": "jarvis-context", "used": 0, "limit": 0, "window": 0, "compacting": False,
             "compacted": False, "summarized": False, "compact_failed": False},
        ])

    async def test_session_and_life_events_reach_the_app(self) -> None:
        await self.make()
        await self.brain_event("session", id="nb-2")
        await self.brain_event("life", character="soulmate", name="Mira")
        self.assertEqual(self.channel.sent, [
            {"type": "jarvis-agent-session", "id": "nb-2", "resumed": False},
            {"type": "jarvis-life", "character": "soulmate", "name": "Mira"},
        ])

    async def test_background_jobs_reach_the_app_with_a_running_count(self) -> None:
        await self.make()
        self.brain.jobs = ["npm install"]
        await self.brain_event("job_start", id="j1", label="npm install")
        self.brain.jobs = []
        await self.brain_event("job_end", id="j1", label="npm install", status="completed")
        self.assertEqual(self.channel.sent, [
            {"type": "jarvis-job", "event": "start", "id": "j1", "label": "npm install", "status": "running"},
            {"type": "jarvis-activity", "state": "background", "count": 1, "label": "npm install"},
            {"type": "jarvis-job", "event": "end", "id": "j1", "label": "npm install", "status": "completed"},
            {"type": "jarvis-activity", "state": "background", "count": 0, "label": ""},
        ])

    async def test_turn_end_sets_the_app_idle(self) -> None:
        await self.make()
        await self.brain_event("turn_end", aborted=True, steps=3)
        self.assertEqual(self.channel.sent, [{"type": "jarvis-activity", "state": "idle", "aborted": True, "steps": 3}])

    async def test_the_run_summary_goes_to_the_main_process_not_the_page(self) -> None:
        await self.make()
        emitted: list = []
        with mock.patch.object(agent_service.host, "emit", lambda name, **fields: emitted.append((name, fields))):
            await self.brain_event("run", steps=2, tools=["Bash"])
        self.assertEqual(emitted, [("run", {"steps": 2, "tools": ["Bash"]})])
        self.assertEqual(self.channel.sent, [])

    async def test_a_fatal_brain_error_is_marked_for_the_app(self) -> None:
        await self.make()
        await self.brain_event("error", detail="the CLI exited", fatal=True)
        await self.brain_event("error", detail="rate limited")
        await self.brain_event("error")
        errors = [frame.error for frame in self.pushed_of(ErrorFrame)]
        self.assertEqual(errors, ["jarvis:engine_agent_failed: the CLI exited", "rate limited", "agent error"])

    async def test_an_unknown_event_is_ignored(self) -> None:
        await self.make()
        before = list(self.pushed)
        await self.brain_event("something_new", x=1)
        self.assertEqual(self.channel.sent, [])
        self.assertEqual(self.pushed, before)


class AwarenessCueTests(ServiceCase):
    async def test_the_cue_goes_to_the_brain(self) -> None:
        await self.make()
        self.assertTrue(await self.service.awareness_cue("[JARVIS_AWARENESS] water"))
        self.assertEqual(self.brain.named("cue"), [("cue", "[JARVIS_AWARENESS] water")])

    async def test_a_busy_brain_refuses_it(self) -> None:
        await self.make()
        self.brain.cue_answer = False
        self.assertFalse(await self.service.awareness_cue("[JARVIS_AWARENESS] water"))

    async def test_not_while_the_users_sentence_is_on_its_way(self) -> None:
        await self.make()
        await self.frame(UserStartedSpeakingFrame())
        held = asyncio.create_task(self.hear("Open the"))
        await self.spin(0.02)
        self.assertFalse(await self.service.awareness_cue("[JARVIS_AWARENESS] water"))
        self.assertEqual(self.brain.named("cue"), [])
        await self.frame(UserStoppedSpeakingFrame())
        await held

    async def test_after_jarvis_own_remark_the_old_sentence_is_not_answered_again(self) -> None:
        await self.make()
        await self.hear("What time is it")
        await self.service.awareness_cue("[JARVIS_AWARENESS] water")
        self.context.add_message({"role": "developer", "content": EMPTY_TURN_CUE})
        await self.frame(LLMContextFrame(context=self.context))
        self.assertEqual(self.brain.named("retry"), [])

    async def test_a_refused_cue_leaves_the_old_sentence_owed(self) -> None:
        await self.make()
        await self.hear("What time is it")
        self.brain.cue_answer = False
        await self.service.awareness_cue("[JARVIS_AWARENESS] water")
        self.context.add_message({"role": "developer", "content": EMPTY_TURN_CUE})
        await self.frame(LLMContextFrame(context=self.context))
        self.assertEqual(len(self.brain.named("retry")), 1)


class FloorTests(ServiceCase):
    """With the conversation sense on (floor.py): moment notes and Jarvis's own opening."""

    async def make_with_floor(self, signals=None) -> None:
        self.clock = Clock()
        self.floor = Floor(FloorLimits(), clock=self.clock, wall=lambda: 0.0)
        self.signal_calls: list[int] = []

        def read(parent_pid: int):
            self.signal_calls.append(parent_pid)
            if isinstance(signals, Exception):
                raise signals
            return signals or Signals()

        patch = mock.patch.object(agent_service, "read_signals", read)  # no Win32 calls
        patch.start()
        self.addCleanup(patch.stop)
        await self.make(floor=self.floor)

    async def jarvis_says(self, line: str) -> None:
        await self.brain_event("reply_start")
        await self.brain_event("text", text=line)
        await self.frame(BotStartedSpeakingFrame())
        await self.frame(BotStoppedSpeakingFrame())

    async def test_each_sentence_carries_a_moment_note_with_the_pc_signals(self) -> None:
        signals = Signals(app="zoom", title="Weekly sync")
        await self.make_with_floor(signals)
        await self.hear("Open the folder")
        note = self.brain.named("say")[0][2]
        self.assertTrue(note.startswith("[moment: "))
        self.assertIn(floor_module.signal_parts(signals)[0], note)
        self.assertEqual(self.signal_calls, [4242], "the app's own process id tells Jarvis's window apart")
        self.assertTrue(self.floor.pending)

    async def test_the_note_is_still_made_when_the_signals_cannot_be_read(self) -> None:
        await self.make_with_floor(RuntimeError("registry closed"))
        await self.hear("Open the folder")
        self.assertTrue(self.brain.named("say")[0][2].startswith("[moment: "))

    async def test_the_moment_note_comes_before_the_work_note(self) -> None:
        await self.make_with_floor()
        self.brain.working = self.brain.on_screen = True
        await self.hear("No, the other window")
        moment, _, rest = self.brain.named("say")[0][2].partition("\n\n")
        self.assertTrue(moment.startswith("[moment: "))
        self.assertEqual(rest, CUT_IN)

    async def test_the_opening_cue_gets_no_moment_note(self) -> None:
        await self.make_with_floor()
        await self.hear(config.GREETING_CUE)
        self.assertEqual(self.brain.named("say")[0][2], "")
        self.assertFalse(self.floor.pending)
        self.assertEqual(self.signal_calls, [])

    async def test_the_brains_verdict_reaches_the_floor(self) -> None:
        await self.make_with_floor()
        await self.hear("Ali, delete that folder")
        await self.brain_event("floor", decision="quiet", why="aside")
        self.assertFalse(self.floor.pending)
        self.assertIn("not meant for you", self.floor.heard())

    async def test_the_user_starting_again_while_the_note_is_made_holds_the_sentence(self) -> None:
        gate = threading.Event()

        def slow(_parent_pid: int):
            gate.wait(5)
            return Signals()

        await self.make_with_floor()
        with mock.patch.object(agent_service, "read_signals", slow):
            first = asyncio.create_task(self.hear("Open the"))
            await self.spin(0.02)
            await self.frame(UserStartedSpeakingFrame())  # the user goes on talking
            gate.set()
            await self.spin(0.05)
            self.assertEqual(self.brain.said, [])
            self.context.add_message(user("downloads folder"))
            await self.frame(UserStoppedSpeakingFrame())
            await first
            await self.spin(agent_service.TURN_SETTLE_SECS + 0.05)
        self.assertEqual(self.brain.said, ["Open the downloads folder"])

    async def test_an_unanswered_question_makes_the_watcher_ask_the_brain(self) -> None:
        signals = Signals(app="zoom", title="Call")
        await self.make_with_floor(signals)
        await self.jarvis_says("Shall I open it?")
        self.clock.at += self.floor.limits.nudge_after_secs
        await self.spin(1.3)  # the watcher looks once a second
        cues = self.brain.named("cue")
        self.assertEqual(len(cues), 1)
        expected = Floor.with_signals(floor_module.NUDGE_FIRST.format(silence="8 s", line="Shall I open it?", between=""), signals)
        self.assertEqual(cues[0][1], expected)
        self.assertTrue(self.floor.pending, "the opening waits for the brain's verdict")

    async def test_a_busy_brain_closes_the_opening(self) -> None:
        await self.make_with_floor()
        self.brain.cue_answer = False
        await self.jarvis_says("Shall I open it?")
        self.clock.at += self.floor.limits.nudge_after_secs
        await self.spin(1.3)
        self.assertEqual(len(self.brain.named("cue")), 1)
        self.assertFalse(self.floor.pending)

    async def test_no_opening_while_the_brain_works(self) -> None:
        await self.make_with_floor()
        await self.jarvis_says("Shall I open it?")
        self.brain.working = True
        self.clock.at += 60
        await self.spin(1.3)
        self.assertEqual(self.brain.named("cue"), [])

    async def test_awareness_remark_is_not_followed_up_by_the_floor(self) -> None:
        await self.make_with_floor()
        await self.service.awareness_cue("[JARVIS_AWARENESS] water")
        await self.jarvis_says("Did you drink water?")
        self.clock.at += 600
        self.assertIsNone(self.floor.due(busy=False))

    async def test_the_floor_is_exposed_for_the_pipeline(self) -> None:
        await self.make_with_floor()
        self.assertIs(self.service.floor, self.floor)


class ShutdownTests(ServiceCase):
    async def test_end_frame_stops_the_brain_and_closes_the_bridge(self) -> None:
        bridge = Bridge()
        await self.make(bridge=bridge)
        self.assertEqual(self.brain.call_app, bridge.call)
        await self.frame(EndFrame())
        self.assertEqual(self.brain.named("stop"), [("stop", True)])
        self.assertEqual(bridge.closed, 1)

    async def test_cancel_frame_stops_the_brain_too(self) -> None:
        bridge = Bridge()
        await self.make(bridge=bridge)
        await self.frame(CancelFrame())
        self.assertEqual(self.brain.named("stop"), [("stop", True)])
        self.assertEqual(bridge.closed, 1)

    async def test_a_sentence_still_waiting_is_dropped_at_the_end(self) -> None:
        await self.make()
        await self.frame(UserStartedSpeakingFrame())
        held = asyncio.create_task(self.hear("Open the"))
        await self.spin(0.02)
        await self.frame(EndFrame())
        await asyncio.gather(held, return_exceptions=True)
        await self.spin(agent_service.TURN_SETTLE_SECS + 0.05)
        self.assertEqual(self.brain.said, [])

    async def test_discard_stops_a_live_brain_without_touching_the_shared_hands(self) -> None:
        bridge = Bridge()
        await self.make(bridge=bridge)
        await self.service.discard()
        self.assertEqual(self.brain.named("stop"), [("stop", False)])
        self.assertEqual(bridge.closed, 1)

    async def test_discard_after_a_normal_end_does_not_stop_the_brain_again(self) -> None:
        await self.make()
        await self.frame(EndFrame())
        await self.service.discard()
        self.assertEqual(len(self.brain.named("stop")), 1)


if __name__ == "__main__":
    unittest.main()

"""Intelligence plan I15: raise the effort for the next attempt after a failed turn (measure first).

retry_effort.py (the rule, the counts log, the switches) and agent_effort.py (the brain's side) on fake
brain clients only: no CLI process, no model call, nothing leaves the PC.

Run (from the repo):  node tools/run-py-tests.js voice -p "test_retry_effort_i15.py"
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import brain_ladder, config, retry_effort  # noqa: E402
from jarvis_voice.agent_labels import _Run  # noqa: E402


def _run(**counts) -> _Run:
    run = _Run(trigger=counts.pop("trigger", "user"), started=0.0)
    for name, value in counts.items():
        setattr(run, name, value)
    return run


# ── The rule ─────────────────────────────────────────────────────────────────


class FailureReasons(unittest.TestCase):
    def test_each_signal_of_a_failed_turn(self) -> None:
        self.assertEqual(retry_effort.failure_reasons(_run(tool_errors=1), "completed"), ("tool_error",))
        self.assertEqual(retry_effort.failure_reasons(_run(claims_held=1), "completed"), ("claim_held",))
        self.assertEqual(retry_effort.failure_reasons(_run(checks={"missing": 1}), "completed"), ("not_done",))
        self.assertEqual(retry_effort.failure_reasons(_run(checks={"unchanged": 2}), "completed"), ("not_done",))
        self.assertEqual(retry_effort.failure_reasons(_run(), "failed"), ("failed",))

    def test_a_good_turn_a_stopped_one_and_a_cue_are_not_failures(self) -> None:
        self.assertEqual(retry_effort.failure_reasons(_run(checks={"seen": 1, "asked": 1}), "completed"), ())
        self.assertEqual(retry_effort.failure_reasons(_run(tool_errors=3), "stopped"), ())
        self.assertEqual(retry_effort.failure_reasons(_run(trigger="cue", tool_errors=1), "failed"), ())
        self.assertEqual(retry_effort.failure_reasons(None, "failed"), ())

    def test_their_words_that_say_it_was_wrong(self) -> None:
        for line in ("that's wrong", "No, it didn't work", "that is not what I asked", "still not open",
                     "bhul hoyeche", "eta thik hoy ni", "kaj kore ni", "এটা ভুল", "ঠিক হয়নি"):
            self.assertTrue(retry_effort.says_wrong(line), line)
        for line in ("bhule jao amar phone number", "what's wrong with my wifi", "open chrome", "ভুলে যাও", ""):
            self.assertFalse(retry_effort.says_wrong(line), line)

    def test_ordinary_lines_are_not_a_complaint(self) -> None:
        # Review finding: these matched before and were counted as attempts (and, raise on, restarted the brain).
        for line in ("I am still not sure what to eat", "its wrong to eat late?", "this is wrong number lol",
                     "didn't work out at the gym today", "amar bhul, ota na", "it didn't work out between us",
                     "আমার ভুল, ওটা না"):
            self.assertFalse(retry_effort.says_wrong(line), line)
        for line in ("it's wrong.", "no, that's not right, try the other one", "it's still not working",
                     "still didn't work", "ota bhul", "bhul korecho", "it is incorrect"):
            self.assertTrue(retry_effort.says_wrong(line), line)

    def test_same_request_needs_most_of_the_words(self) -> None:
        self.assertTrue(retry_effort.same_request("open the quarterly sales report", "open quarterly sales report please"))
        self.assertFalse(retry_effort.same_request("open the quarterly sales report", "what time is it in dhaka"))
        self.assertFalse(retry_effort.same_request("", "open it"))

    def test_effort_steps(self) -> None:
        self.assertEqual([retry_effort.next_effort(level) for level in ("low", "medium", "high", "max", "")], ["medium", "high", "", "", ""])


class TrackerRule(unittest.TestCase):
    def tracker(self, raise_on: bool = False) -> retry_effort.Tracker:
        return retry_effort.Tracker(settings=retry_effort.EffortSettings(measure=True, raise_on=raise_on))

    def test_a_retry_after_a_failed_turn_is_counted_and_the_switch_is_off_by_default(self) -> None:
        self.assertEqual((retry_effort.EffortSettings().measure, retry_effort.EffortSettings().raise_on), (True, False))
        tracker = retry_effort.Tracker()
        tracker.turn_over(("tool_error",), line="open the sales report", raised=False, now=100.0)
        found = tracker.next_line("open the sales report again", now=110.0)
        self.assertEqual((found.reasons, found.raise_now, found.skipped), (("tool_error",), False, "off"))

    def test_with_the_switch_on_the_attempt_is_raised(self) -> None:
        tracker = self.tracker(raise_on=True)
        tracker.turn_over(("claim_held",), line="send the file to rahim", raised=False, now=0.0)
        found = tracker.next_line("that's wrong, abar koro", now=5.0)
        self.assertEqual((found.reasons, found.raise_now), (("claim_held", "user_wrong"), True))

    def test_never_twice_in_a_row(self) -> None:
        tracker = self.tracker(raise_on=True)
        tracker.turn_over(("not_done",), line="close the window", raised=True, now=0.0)
        found = tracker.next_line("close the window", now=1.0)
        self.assertEqual((found.raise_now, found.skipped), (False, "capped"))

    def test_one_decision_per_turn_and_only_inside_the_window(self) -> None:
        tracker = self.tracker(raise_on=True)
        tracker.turn_over(("failed",), line="open the sales report", raised=False, now=0.0)
        self.assertTrue(tracker.next_line("open the sales report", now=1.0).raise_now)
        self.assertEqual(tracker.next_line("open the sales report", now=2.0).reasons, ())
        tracker.turn_over(("failed",), line="open the sales report", raised=False, now=0.0)
        self.assertEqual(tracker.next_line("open the sales report", now=retry_effort.WINDOW_SECS + 1).reasons, ())

    def test_a_new_request_after_a_failure_is_not_an_attempt(self) -> None:
        tracker = self.tracker(raise_on=True)
        tracker.turn_over(("tool_error",), line="open the sales report", raised=False, now=0.0)
        self.assertEqual(tracker.next_line("what's the weather in dhaka", now=1.0).reasons, ())

    def test_their_word_alone_after_a_good_turn_counts(self) -> None:
        tracker = self.tracker()
        tracker.turn_over((), line="what is 12 times 12", raised=False, now=0.0)
        self.assertEqual(tracker.next_line("bhul hoyeche", now=1.0).reasons, ("user_wrong",))
        tracker.turn_over((), line="what is 12 times 12", raised=False, now=0.0)
        self.assertEqual(tracker.next_line("thanks", now=1.0).reasons, ())


class CountsLog(unittest.TestCase):
    def test_only_words_from_fixed_lists_are_written_and_counted(self) -> None:
        root = Path(tempfile.mkdtemp())
        retry_effort.record(("tool_error", "user_wrong", "C:\\Users\\me\\taxes.pdf"), acted=False, skipped="off", now=1_800_000_000, root=root)
        retry_effort.record(("failed",), acted=True, how="effort", now=1_800_000_100, root=root)
        retry_effort.record(("claim_held",), acted=True, how="my secret plan", skipped="whatever", now=1_800_000_200, root=root)
        self.assertIsNone(retry_effort.record((), acted=False, root=root))
        body = "".join(path.read_text(encoding="utf-8") for path in root.iterdir())
        self.assertNotIn("taxes", body)
        self.assertNotIn("secret", body)
        rows = [json.loads(line) for line in body.splitlines()]
        self.assertEqual(set(rows[0]), {"ts", "reasons", "acted", "how", "skipped"})
        out = retry_effort.totals(30, now=1_800_000_300, root=root)
        self.assertEqual((out["attempts"], out["raised"]), (3, 2))
        self.assertEqual(out["by_reason"], {"tool_error": 1, "user_wrong": 1, "failed": 1, "claim_held": 1})
        self.assertEqual(out["by_how"], {"effort": 1, "": 1})
        self.assertEqual(out["skipped"], {"off": 1})
        self.assertEqual(retry_effort.totals(30, now=1_800_000_300, root=root / "none")["attempts"], 0)


class Switches(unittest.TestCase):
    def test_settings_toml_has_measure_on_and_raise_off(self) -> None:
        limits = config._file_settings().agent_limits
        self.assertIs(limits.retry_effort_measure, True)
        self.assertIs(limits.retry_effort_raise, False)
        self.assertEqual((config.AgentLimits().retry_effort_measure, config.AgentLimits().retry_effort_raise), (True, False))


class StrongRung(unittest.TestCase):
    def setUp(self) -> None:
        brain_ladder.reset()

    def settings(self, strong: str, *, local_only: bool = False):
        main = config.Brain(provider="ollama", model="qwen3:8b", url="http://127.0.0.1:11434")
        spare = config.Brain(provider="anthropic", model="claude-sonnet-5-5")
        keys = config.Keys(anthropic="a-key")
        settings = SimpleNamespace(brain=main, fallback=[spare], is_cloud=False, keys=keys, strong_brain=strong, local_only=local_only)
        ladder = [SimpleNamespace(label=brain_ladder.rung_label(b.provider, b.model)) for b in (main, spare)]
        return settings, ladder

    def test_the_marked_brain_is_found_on_the_ladder(self) -> None:
        settings, ladder = self.settings("anthropic")
        self.assertEqual(retry_effort.strong_rung(settings, ladder), 1)
        settings, ladder = self.settings("")
        self.assertIsNone(retry_effort.strong_rung(settings, ladder))
        self.assertIsNone(retry_effort.strong_rung(settings, []))

    def test_local_only_mode_never_gets_a_cloud_strong_brain(self) -> None:
        settings, ladder = self.settings("anthropic", local_only=True)
        self.assertIsNone(retry_effort.strong_rung(settings, ladder))


# ── In the brain (fake clients) ──────────────────────────────────────────────


class FakeClient:
    def __init__(self, name: str = "c") -> None:
        self.name = name
        self.queries: list[str] = []
        self.closed = False

    async def query(self, text: str) -> None:
        self.queries.append(text)

    async def disconnect(self) -> None:
        self.closed = True


class InTheBrain(unittest.TestCase):
    def setUp(self) -> None:
        try:
            from jarvis_voice import agent
        except ImportError as error:  # pragma: no cover — runtime without the SDK
            self.skipTest(f"Claude Agent SDK missing: {error}")
        self.agent = agent
        self.data = tempfile.mkdtemp()
        env = mock.patch.dict(os.environ, {"JARVIS_DATA_DIR": self.data, "JARVIS_VOICE_AGENT_HOME": tempfile.mkdtemp()})
        env.start()
        self.addCleanup(env.stop)
        for name in ("audit",):
            patcher = mock.patch.object(agent, name, lambda *_a, **_k: None)
            patcher.start()
            self.addCleanup(patcher.stop)
        lessons = mock.patch.object(agent.lessons, "note_for", lambda *_a, **_k: "")
        lessons.start()
        self.addCleanup(lessons.stop)
        brain_ladder.reset()

    def brain(self, *, raise_on: bool = False, measure: bool = True, ladder=None, strong_rung=None, effort: str = "low"):
        async def listener(kind, payload=None):
            return None

        cfg = self.agent.AgentConfig(
            model="claude-haiku-5-5", system_prompt="s", env={}, cwd=".", voice=False, effort=effort,
            session_id="11111111-1111-1111-1111-111111111111", persist=True,
            retry_effort=retry_effort.EffortSettings(measure=measure, raise_on=raise_on),
            ladder=list(ladder or []), strong_rung=strong_rung,
        )
        brain = self.agent.AgentBrain(cfg, listener=listener)
        brain._client = FakeClient("first")
        brain._ready.set()
        self.started: list[FakeClient] = []

        async def connect(what):
            client = FakeClient(f"{what}|{cfg.effort}|{cfg.model}")
            self.started.append(client)
            return client

        async def read(client):
            return None

        brain._connect_brain = connect
        brain._read = read
        return brain

    def fail_turn(self, brain, line: str, **counts) -> None:
        """A user turn on `line` ends with these counts (as the stream would leave them)."""
        status = counts.pop("status", "completed")
        brain._run_begin("user")
        brain._turn_line = line
        for name, value in counts.items():
            setattr(brain._run, name, value)
        brain._working = False
        asyncio.run(brain._run_end(status))

    def end_turn(self, brain) -> None:
        brain._working = False
        asyncio.run(brain._run_end("completed"))

    def log(self) -> list[dict]:
        folder = Path(self.data) / "effort"
        if not folder.exists():
            return []
        return [json.loads(line) for path in folder.iterdir() for line in path.read_text(encoding="utf-8").splitlines()]

    def test_switch_off_counts_the_retry_and_changes_nothing(self) -> None:
        brain = self.brain()
        first = brain._client
        self.fail_turn(brain, "open the quarterly sales report", tool_errors=1)
        asyncio.run(brain.say("open the quarterly sales report again"))
        self.assertEqual(self.started, [])                      # no restart
        self.assertEqual(brain._config.effort, "low")
        self.assertEqual(len(first.queries), 1)                 # their line, sent once
        self.assertEqual(self.log(), [{**self.log()[0], "reasons": ["tool_error"], "acted": False, "how": "", "skipped": "off"}])
        self.assertNotIn("sales", json.dumps(self.log()))

    def test_measure_off_and_raise_off_writes_nothing(self) -> None:
        brain = self.brain(measure=False)
        self.fail_turn(brain, "open the quarterly sales report", tool_errors=1)
        asyncio.run(brain.say("open the quarterly sales report again"))
        self.assertEqual(self.log(), [])

    def test_raised_for_one_turn_then_back_to_usual(self) -> None:
        brain = self.brain(raise_on=True)
        first = brain._client
        self.fail_turn(brain, "send the report to rahim", claims_held=1)
        asyncio.run(brain.say("that's wrong, send the report to rahim"))
        self.assertTrue(first.closed)
        self.assertEqual(len(self.started), 1)
        raised = self.started[0]
        self.assertEqual(brain._config.effort, "medium")
        self.assertIsNone(brain._config.thinking)               # Haiku: thinking on above low (config.agent_thinking)
        self.assertEqual(len(raised.queries), 1)                # the line once, nothing resent
        self.assertEqual(first.queries, [])
        self.assertEqual(self.log()[-1]["how"], "effort")
        # The gates are the same on the raised process.
        options = brain._options()
        self.assertEqual(options.effort, "medium")
        self.assertIn("PreToolUse", options.hooks)
        self.end_turn(brain)
        asyncio.run(brain.say("thanks"))
        self.assertTrue(raised.closed)
        self.assertEqual(len(self.started), 2)
        self.assertEqual(brain._config.effort, "low")
        self.assertEqual(len(self.started[1].queries), 1)
        self.assertEqual(len(self.log()), 1)                    # "thanks" is not an attempt

    def test_a_raised_turn_that_fails_again_is_not_raised_again(self) -> None:
        brain = self.brain(raise_on=True)
        self.fail_turn(brain, "close the report window", tool_errors=1)
        asyncio.run(brain.say("close the report window"))
        self.assertEqual(brain._config.effort, "medium")
        brain._working = False
        brain._run.tool_errors = 1
        asyncio.run(brain._run_end("completed"))
        asyncio.run(brain.say("close the report window"))
        self.assertEqual(brain._config.effort, "low")           # back to the usual, not "high"
        self.assertEqual([row["skipped"] for row in self.log()], ["", "capped"])

    def test_background_work_in_the_process_is_never_cut(self) -> None:
        brain = self.brain(raise_on=True)
        brain._jobs = {"job-1": "a long download"}
        self.fail_turn(brain, "open the quarterly sales report", tool_errors=1)
        asyncio.run(brain.say("open the quarterly sales report again"))
        self.assertEqual(self.started, [])
        self.assertEqual(self.log()[-1]["skipped"], "busy")

    def test_a_conversation_not_kept_on_disk_is_never_restarted(self) -> None:
        brain = self.brain(raise_on=True)
        brain._config.persist = False
        self.fail_turn(brain, "open the quarterly sales report", tool_errors=1)
        asyncio.run(brain.say("open the quarterly sales report again"))
        self.assertEqual(self.started, [])
        self.assertEqual(self.log()[-1]["skipped"], "no_session")

    def test_already_at_the_top_with_no_strong_brain(self) -> None:
        brain = self.brain(raise_on=True, effort="high")
        self.fail_turn(brain, "open the quarterly sales report", tool_errors=1)
        asyncio.run(brain.say("open the quarterly sales report again"))
        self.assertEqual(self.started, [])
        self.assertEqual(self.log()[-1]["skipped"], "top")

    def ladder(self):
        return [
            brain_ladder.Rung(label="ollama:qwen3:8b", model="qwen3:8b", env={"A": "1"}),
            brain_ladder.Rung(label="anthropic:claude-sonnet-5-5", model="claude-sonnet-5-5", env={"B": "2"}),
        ]

    def test_the_strong_brain_for_one_turn(self) -> None:
        brain = self.brain(raise_on=True, ladder=self.ladder(), strong_rung=1)
        brain._config.model, brain._config.env = "qwen3:8b", {"A": "1"}
        self.fail_turn(brain, "summarise the quarterly sales report", tool_errors=1)
        asyncio.run(brain.say("summarise the quarterly sales report again"))
        self.assertEqual((brain._config.rung, brain._config.model, brain._config.effort), (1, "claude-sonnet-5-5", "low"))
        self.assertEqual(self.log()[-1]["how"], "strong_brain")
        self.end_turn(brain)
        asyncio.run(brain.say("thanks"))
        self.assertEqual((brain._config.rung, brain._config.model, brain._config.env), (0, "qwen3:8b", {"A": "1"}))

    def test_local_only_mode_raises_the_effort_instead_of_a_cloud_brain(self) -> None:
        from jarvis_voice import local_only

        brain = self.brain(raise_on=True, ladder=self.ladder(), strong_rung=1)
        with mock.patch.object(local_only, "active", return_value=True):
            self.fail_turn(brain, "summarise the quarterly sales report", tool_errors=1)
            asyncio.run(brain.say("summarise the quarterly sales report again"))
        self.assertEqual((brain._config.rung, brain._config.effort), (0, "medium"))
        self.assertEqual(self.log()[-1]["how"], "effort")

    def test_a_raised_brain_that_does_not_start_falls_back_to_the_usual(self) -> None:
        brain = self.brain(raise_on=True)
        usual = []

        async def connect(what):
            if "raised" in what:
                return None
            client = FakeClient("usual")
            usual.append(client)
            return client

        brain._connect_brain = connect
        self.fail_turn(brain, "open the quarterly sales report", tool_errors=1)
        asyncio.run(brain.say("open the quarterly sales report again"))
        self.assertEqual(brain._config.effort, "low")
        self.assertEqual(len(usual), 1)
        self.assertEqual(len(usual[0].queries), 1)
        self.assertEqual(self.log()[-1]["skipped"], "start_failed")

    def test_a_cue_after_a_raised_turn_is_on_the_usual_brain(self) -> None:
        brain = self.brain(raise_on=True)
        self.fail_turn(brain, "open the quarterly sales report", tool_errors=1)
        asyncio.run(brain.say("open the quarterly sales report again"))
        self.end_turn(brain)
        self.assertTrue(asyncio.run(brain.cue("[a quiet moment]")))
        self.assertEqual(brain._config.effort, "low")
        self.assertEqual(len(self.started[-1].queries), 1)

    def test_an_unheard_retry_after_a_raised_turn_is_on_the_usual_brain(self) -> None:
        # Review finding: retry() (UNHEARD_RETRY) never put the usual brain back.
        brain = self.brain(raise_on=True)
        self.fail_turn(brain, "close the report window", tool_errors=1)
        asyncio.run(brain.say("try again: close the report window"))
        self.assertEqual(brain._config.effort, "medium")
        self.end_turn(brain)
        self.assertTrue(asyncio.run(brain.retry("try again: close the report window")))
        self.assertEqual(brain._config.effort, "low")
        self.assertEqual(len(self.started), 2)
        self.assertEqual(self.started[-1].queries, [self.agent.UNHEARD_RETRY])

    def test_a_background_job_of_the_raised_turn_holds_the_put_back_only_until_it_ends(self) -> None:
        # Review finding: a job started by the raised turn kept every later turn raised, and nothing put
        # the usual brain back when the job ended. A restart while it runs would cut it, so lines spoken
        # meanwhile stay raised; at its end (no turn running) the usual brain is back before any line.
        from claude_agent_sdk import TaskNotificationMessage

        brain = self.brain(raise_on=True)
        efforts: list[str] = []

        async def flow() -> None:
            brain._run_begin("user")
            brain._turn_line = "close the report window"
            brain._run.tool_errors = 1
            await brain._run_end("completed")
            await brain.say("try again: close the report window")
            efforts.append(brain._config.effort)
            brain._jobs = {"job-1": "a long build"}        # the raised turn started a background job
            brain._working = False
            await brain._run_end("completed")
            for line in ("what time is it", "tell me a joke"):
                await brain.say(line)
                efforts.append(brain._config.effort)
                brain._working = False
                await brain._run_end("completed")
            self.assertEqual(len(self.started), 1)          # the job was never cut
            # The job ends; no notice is due (stopped), no turn runs: the usual brain comes back now.
            await brain._on_job_update(TaskNotificationMessage(
                subtype="task_notification", data={}, task_id="job-1", status="stopped",
                output_file="", summary="", uuid="u", session_id="s"))
            settling = brain._effort_settling
            self.assertIsNotNone(settling)
            await settling
            efforts.append(brain._config.effort)
            await brain.say("open notepad")
            efforts.append(brain._config.effort)

        asyncio.run(flow())
        self.assertEqual(efforts, ["medium", "medium", "medium", "low", "low"])
        self.assertEqual(len(self.started), 2)              # one raise, one put-back
        self.assertTrue(self.started[0].closed)
        self.assertEqual(len(self.started[1].queries), 1)   # "open notepad" on the usual process
        self.assertTrue(brain._ready.is_set())

    def test_a_finished_job_puts_back_after_its_notice_turn(self) -> None:
        # A job that completed makes the process tell them itself (a notice turn): that is not cut.
        from claude_agent_sdk import TaskNotificationMessage

        brain = self.brain(raise_on=True)

        async def flow() -> None:
            brain._run_begin("user")
            brain._turn_line = "close the report window"
            brain._run.tool_errors = 1
            await brain._run_end("completed")
            await brain.say("try again: close the report window")
            brain._jobs = {"job-1": "a long build"}
            brain._working = False
            await brain._run_end("completed")
            await brain.say("what time is it")              # held: the job still runs
            brain._working = False
            await brain._run_end("completed")
            await brain._on_job_update(TaskNotificationMessage(
                subtype="task_notification", data={}, task_id="job-1", status="completed",
                output_file="", summary="", uuid="u", session_id="s"))
            self.assertIsNone(getattr(brain, "_effort_settling", None))  # the notice is still to come
            self.assertEqual(brain._config.effort, "medium")
            brain._notice_due = False                        # the notice turn (agent_stream message_start)
            brain._run_begin("notice")
            await brain._run_end("completed")
            await brain._effort_settling
            self.assertEqual(brain._config.effort, "low")

        asyncio.run(flow())
        self.assertEqual(len(self.started), 2)


if __name__ == "__main__":
    unittest.main()

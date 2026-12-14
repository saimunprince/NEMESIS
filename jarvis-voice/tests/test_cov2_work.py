"""work.py: the Classic voice's work desk, driven through the module's own entry points
(`submit`, `stop`, `close`, `status`, `close_all`) the way server.py calls them.

The brain (Claude Agent SDK process) is a fake at the `AgentBrain` boundary: it records what the
desk tells it and the test plays the brain's events back through the listener the desk gave it.
What the app would see is read from `host.emit` ("work" events) and `work.status`.
"""

from __future__ import annotations

import asyncio
import os
import tempfile
import unittest
from unittest import mock

try:
    from jarvis_voice import agent as agent_module
    from jarvis_voice import pipeline, work
    from jarvis_voice.config import ConfigError

    WORK_ERROR = ""
except Exception as error:  # noqa: BLE001 — heavy deps missing = skip, not fail
    work = None
    WORK_ERROR = f"{type(error).__name__}: {error}"


class FakeBrain:
    """Stands in for AgentBrain: no process, no model."""

    made: list["FakeBrain"] = []
    start_ready = True
    say_error: Exception | None = None

    def __init__(self, config, listener=None, screen=None, **_more) -> None:
        self.config = config
        self.listener = listener
        self.closed = False
        self.working = False
        self.started = False
        self.said: list[tuple[str, bool]] = []
        self.interrupts = 0
        self.ready = asyncio.Event()
        if FakeBrain.start_ready:
            self.ready.set()
        FakeBrain.made.append(self)

    async def start(self) -> None:
        self.started = True

    async def wait_ready(self) -> None:
        await self.ready.wait()

    async def say(self, text: str, mid_job: bool = False) -> None:
        if FakeBrain.say_error is not None:
            raise FakeBrain.say_error
        self.said.append((text, mid_job))
        self.working = True

    async def interrupt(self) -> None:
        self.interrupts += 1

    async def stop(self) -> None:
        self.closed = True
        self.working = False

    # What the real brain would report.

    async def event(self, name: str, **data) -> None:
        await self.listener(name, data)

    async def step(self, label: str = "Run a command", tool: str = "Bash", *, ok: bool = True, output: str = "") -> None:
        await self.event("tool_start", label=label, tool=tool)
        await self.event("tool_end", ok=ok, output=output)

    async def end_turn(self, *, aborted: bool = False, **data) -> None:
        self.working = False
        await self.event("turn_end", aborted=aborted, **data)


def config(**over) -> dict:
    base = {
        "mode": "custom",
        "voice": "live",
        "keys": {"anthropic": "a-key"},
        "brain": {"provider": "anthropic", "model": "claude-haiku-5-5", "thinking": "low"},
    }
    base.update(over)
    return base


async def spin(times: int = 6) -> None:
    for _ in range(times):
        await asyncio.sleep(0)


@unittest.skipIf(work is None, f"work.py could not be imported: {WORK_ERROR}")
class AddsNothingTests(unittest.TestCase):
    SAID = ["Rename the report files in Downloads"]

    def test_the_same_instruction_again_adds_nothing(self) -> None:
        self.assertTrue(work.adds_nothing("rename the report files in downloads!", self.SAID))
        self.assertTrue(work.adds_nothing("", self.SAID))
        self.assertTrue(work.adds_nothing("?!", self.SAID))

    def test_a_bare_nudge_adds_nothing(self) -> None:
        for text in ("continue", "Go ahead please", "keep going", "yes do it now", "ok carry on with the task"):
            self.assertTrue(work.adds_nothing(text, self.SAID), text)

    def test_continue_with_only_words_already_said_adds_nothing(self) -> None:
        self.assertTrue(work.adds_nothing("continue with the report file", self.SAID))
        self.assertTrue(work.adds_nothing("Keep going on the Downloads reports", self.SAID))

    def test_continue_with_a_new_detail_is_new(self) -> None:
        self.assertFalse(work.adds_nothing("continue, and zip them afterwards", self.SAID))

    def test_a_refusal_or_limit_is_always_new(self) -> None:
        for text in ("not that one", "only the report files", "stop", "do the other folder instead", "don't rename"):
            self.assertFalse(work.adds_nothing(text, self.SAID), text)

    def test_old_words_without_continue_go_to_the_brain(self) -> None:
        # May be a change of plan in the same words: the brain decides.
        self.assertFalse(work.adds_nothing("the report files in Downloads", self.SAID))

    def test_with_nothing_said_before_real_words_are_new(self) -> None:
        self.assertFalse(work.adds_nothing("open notepad", []))
        self.assertTrue(work.adds_nothing("continue", []))


@unittest.skipIf(work is None, f"work.py could not be imported: {WORK_ERROR}")
class DeskCase(unittest.IsolatedAsyncioTestCase):
    DESK = "cov2-desk"

    def setUp(self) -> None:
        FakeBrain.made = []
        FakeBrain.start_ready = True
        FakeBrain.say_error = None
        self.events: list[dict] = []
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        for patch in (
            mock.patch.object(work.host, "emit", lambda name, **fields: self.events.append({"event": name, **fields})),
            mock.patch.object(agent_module, "AgentBrain", FakeBrain),
            mock.patch.object(pipeline, "build_screen", lambda _settings: None),  # no mouse, no screen
            mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": home.name}),
        ):
            patch.start()
            self.addCleanup(patch.stop)
        self.addAsyncCleanup(work.close_all)

    def work_events(self, kind: str) -> list[dict]:
        return [event for event in self.events if event["event"] == "work" and event.get("kind") == kind]

    def done(self) -> dict:
        found = self.work_events("done")
        self.assertTrue(found, "no task has finished")
        return found[-1]

    async def submit(self, text: str, task: str = "t1", **more) -> dict:
        payload = {"desk": self.DESK, "task": task, "text": text, "config": config(), **more}
        result = await work.submit(payload)
        await spin()
        return result

    @property
    def brain(self) -> FakeBrain:
        return FakeBrain.made[-1]

    def status(self) -> dict:
        return work.status(self.DESK)


class SubmitChecksTests(DeskCase):
    async def test_body_must_be_an_object(self) -> None:
        for body in (None, [], "text", 5):
            with self.assertRaises(ConfigError) as caught:
                await work.submit(body)
            self.assertEqual(caught.exception.code, "bad_request")

    async def test_desk_name_must_be_short_and_plain(self) -> None:
        for desk in ("", None, "two words", "../up", "a" * 65, "dot.name"):
            with self.assertRaises(ConfigError) as caught:
                await work.submit({"desk": desk, "text": "open notepad", "config": config()})
            self.assertEqual(caught.exception.code, "bad_request", desk)
        self.assertEqual(FakeBrain.made, [])

    async def test_text_is_required(self) -> None:
        with self.assertRaises(ConfigError) as caught:
            await work.submit({"desk": self.DESK, "text": "   ", "config": config()})
        self.assertEqual(caught.exception.code, "bad_request")

    async def test_config_is_required(self) -> None:
        with self.assertRaises(ConfigError) as caught:
            await work.submit({"desk": self.DESK, "text": "open notepad"})
        self.assertEqual(caught.exception.code, "bad_config")

    async def test_missing_key_is_refused_with_its_code_and_no_brain_starts(self) -> None:
        result = await work.submit({"desk": self.DESK, "text": "open notepad", "config": config(keys={})})
        self.assertEqual(result, {"ok": False, "code": "anthropic_key_missing"})
        self.assertEqual(FakeBrain.made, [])
        self.assertFalse(self.status()["open"])

    async def test_stop_close_status_check_the_desk_name_too(self) -> None:
        for call in (work.stop, work.close):
            with self.assertRaises(ConfigError):
                await call("bad name")
        with self.assertRaises(ConfigError):
            work.status("")


class TaskLifeTests(DeskCase):
    async def test_first_task_starts_a_brain_and_hands_it_the_text(self) -> None:
        result = await work.submit({"desk": self.DESK, "task": "t1", "text": "  Open notepad  ", "config": config()})
        self.assertEqual(result, {"ok": True, "task": "t1", "joined": False})
        started = self.work_events("started")
        self.assertEqual(len(started), 1)
        self.assertEqual((started[0]["desk"], started[0]["task"], started[0]["text"]), (self.DESK, "t1", "Open notepad"))
        await spin()
        self.assertEqual(len(FakeBrain.made), 1)
        self.assertTrue(self.brain.started)
        self.assertEqual(self.brain.said, [("Open notepad", False)])

    async def test_the_brain_is_a_text_worker_on_the_users_model(self) -> None:
        await self.submit("Open notepad")
        made = self.brain.config
        self.assertEqual(made.model, "claude-haiku-5-5")
        self.assertFalse(made.voice)    # Gemini speaks; this brain only works and reports
        self.assertFalse(made.persist)
        self.assertEqual(made.env.get("ANTHROPIC_API_KEY"), "a-key")

    async def test_status_follows_the_task(self) -> None:
        self.assertEqual(self.status(), {
            "desk": self.DESK, "open": False, "busy": False, "task": "", "steps": 0, "jobs": [], "starting": False, "stopping": False,
        })
        FakeBrain.start_ready = False
        await self.submit("Open notepad")
        status = self.status()
        self.assertTrue(status["open"] and status["busy"] and status["starting"])
        self.assertEqual(status["task"], "t1")
        self.brain.ready.set()
        await spin()
        self.assertFalse(self.status()["starting"])
        await self.brain.step()
        self.assertEqual(self.status()["steps"], 1)
        await self.brain.end_turn()
        status = self.status()
        self.assertTrue(status["open"])
        self.assertFalse(status["busy"])
        self.assertEqual(status["task"], "")

    async def test_a_task_without_an_id_gets_one_and_long_input_is_cut(self) -> None:
        result = await work.submit({"desk": self.DESK, "text": "x" * (work.MAX_TASK_CHARS + 500), "config": config()})
        self.assertTrue(result["task"].startswith("task-"))
        await spin()
        self.assertEqual(len(self.brain.said[0][0]), work.MAX_TASK_CHARS)
        await work.close(self.DESK)
        result = await work.submit({"desk": self.DESK, "task": "i" * 200, "text": "open notepad", "config": config()})
        self.assertEqual(result["task"], "i" * 64)

    async def test_steps_and_the_text_after_the_last_step_become_the_report(self) -> None:
        await self.submit("Open notepad")
        await self.brain.event("text", text="Let me look. ")
        await self.brain.step("Look at the folder", "Glob")
        await self.brain.event("text", text="Notepad is ")
        await self.brain.event("text", text="open, Sir.")
        await self.brain.end_turn(cost_usd=0.02)
        steps = self.work_events("step")
        self.assertEqual([(s["step"], s["label"], s["tool"], s["task"]) for s in steps], [(1, "Look at the folder", "Glob", "t1")])
        done = self.done()
        self.assertEqual(
            {key: done[key] for key in ("task", "origin", "status", "report", "steps", "jobs", "cost_usd")},
            {"task": "t1", "origin": "task", "status": "completed", "report": "Notepad is open, Sir.", "steps": 1, "jobs": [], "cost_usd": 0.02},
        )
        self.assertNotIn("error", done)

    async def test_words_before_the_last_step_are_the_report_when_nothing_follows(self) -> None:
        await self.submit("Open notepad")
        await self.brain.event("text", text="Opening it now.")
        await self.brain.step()
        await self.brain.end_turn()
        self.assertEqual(self.done()["report"], "Opening it now.")

    async def test_a_very_long_report_is_cut(self) -> None:
        await self.submit("Summarise the file")
        await self.brain.event("text", text="r" * (work.MAX_REPORT_CHARS * 2))
        await self.brain.end_turn()
        self.assertEqual(len(self.done()["report"]), work.MAX_REPORT_CHARS)

    async def test_every_event_of_a_task_carries_the_same_correlation_id(self) -> None:
        await self.submit("Open notepad")
        await self.brain.step()
        await self.brain.end_turn()
        ids = {event.get("cid") for event in self.events if event["event"] == "work"}
        self.assertEqual(len(ids), 1)
        self.assertTrue(ids.pop())

    async def test_a_failed_step_is_reported_as_it_happens(self) -> None:
        await self.submit("Open notepad")
        await self.brain.step(ok=False, output="command not found")
        failed = self.work_events("step_failed")
        self.assertEqual([(f["task"], f["step"], f["output"]) for f in failed], [("t1", 1, "command not found")])

    async def test_an_error_before_the_turn_ends_fails_the_task(self) -> None:
        await self.submit("Open notepad")
        await self.brain.step()
        await self.brain.event("error", detail="the model refused", kind="refusal")
        self.assertTrue(self.status()["busy"], "a non-fatal error does not end the task by itself")
        await self.brain.end_turn()
        done = self.done()
        self.assertEqual((done["status"], done["error"], done["error_kind"]), ("failed", "the model refused", "refusal"))
        self.assertFalse(self.brain.closed)

    async def test_cost_is_left_out_on_the_free_gemini_bridge(self) -> None:
        from jarvis_voice import gemini_relay

        gemini = config(keys={"gemini": "g-key"}, brain={"provider": "gemini", "model": "gemini-3-flash", "thinking": "low"})
        with (
            mock.patch.object(gemini_relay, "_port", 50999),  # the bridge lives on the engine's own port
            mock.patch.dict(gemini_relay._routes), mock.patch.dict(gemini_relay._tickets),
        ):
            result = await work.submit({"desk": self.DESK, "task": "t1", "text": "open notepad", "config": gemini})
        self.assertTrue(result["ok"], result)
        await spin()
        await self.brain.end_turn(cost_usd=0.5)
        self.assertNotIn("cost_usd", self.done())

    async def test_the_run_summary_goes_out_with_where_the_work_came_from(self) -> None:
        await self.submit("Open notepad")
        await self.brain.event("run", tools=["Bash"], steps=1)
        runs = [event for event in self.events if event["event"] == "run"]
        self.assertEqual(runs, [{"event": "run", "tools": ["Bash"], "steps": 1, "origin": "task"}])

    async def test_next_task_goes_to_the_same_brain(self) -> None:
        await self.submit("Open notepad")
        await self.brain.end_turn()
        result = await self.submit("Now close it", task="t2")
        self.assertEqual(result, {"ok": True, "task": "t2", "joined": False})
        self.assertEqual(len(FakeBrain.made), 1)
        self.assertEqual(self.brain.said, [("Open notepad", False), ("Now close it", False)])


class RunningJobTests(DeskCase):
    async def test_new_instruction_joins_the_running_job(self) -> None:
        await self.submit("Rename the report files")
        result = await self.submit("Use today's date in the names", task="t2")
        self.assertEqual(result, {"ok": True, "task": "t1", "joined": True})
        self.assertEqual(self.brain.said[-1], ("Use today's date in the names", True))
        self.assertEqual(len(self.work_events("started")), 1)

    async def test_the_same_instruction_again_is_not_sent_twice(self) -> None:
        await self.submit("Rename the report files")
        for text in ("Rename the report files", "continue please"):
            result = await self.submit(text, task="t2")
            self.assertEqual(result, {"ok": True, "task": "t1", "joined": True, "duplicate": True}, text)
        self.assertEqual(self.brain.said, [("Rename the report files", False)])

    async def test_a_joined_instruction_repeated_is_a_duplicate_too(self) -> None:
        await self.submit("Rename the report files")
        await self.submit("Use today's date in the names", task="t2")
        result = await self.submit("use today's date in the names", task="t3")
        self.assertTrue(result.get("duplicate"))
        self.assertEqual(len(self.brain.said), 2)

    async def test_a_changed_route_does_not_swap_the_brain_under_a_running_job(self) -> None:
        await self.submit("Rename the report files")
        other = config(brain={"provider": "anthropic", "model": "claude-sonnet-5", "thinking": "low"})
        result = await work.submit({"desk": self.DESK, "task": "t2", "text": "and zip them", "config": other})
        self.assertTrue(result["joined"])
        self.assertEqual(len(FakeBrain.made), 1)
        self.assertFalse(self.brain.closed)

    async def test_background_jobs_are_listed_while_they_run(self) -> None:
        await self.submit("Install the packages")
        await self.brain.event("job_start", id="j1", label="npm install")
        await self.brain.event("job_start", id="j2", label="pip install")
        self.assertEqual(self.status()["jobs"], ["npm install", "pip install"])
        await self.brain.event("job_end", id="j1", label="npm install", status="completed")
        self.assertEqual(self.status()["jobs"], ["pip install"])
        jobs = self.work_events("job")
        self.assertEqual([(j["status"], j["label"], j["running"]) for j in jobs], [
            ("started", "npm install", 1), ("started", "pip install", 2), ("completed", "npm install", 1),
        ])
        await self.brain.end_turn()
        self.assertEqual(self.done()["jobs"], ["pip install"])


class StopTests(DeskCase):
    async def test_stop_interrupts_the_brain_and_the_task_ends_stopped(self) -> None:
        await self.submit("Rename the report files")
        self.assertTrue(await work.stop(self.DESK))
        self.assertEqual(self.brain.interrupts, 1)
        self.assertTrue(self.status()["stopping"])
        await self.brain.end_turn(aborted=True)
        self.assertEqual(self.done()["status"], "stopped")
        self.assertFalse(self.status()["stopping"])
        self.assertFalse(self.brain.closed, "the brain stays for the next task")

    async def test_a_step_that_starts_after_stop_is_interrupted_again(self) -> None:
        await self.submit("Rename the report files")
        await work.stop(self.DESK)
        await self.brain.event("tool_start", label="Run a command", tool="Bash")
        await spin()
        self.assertEqual(self.brain.interrupts, 2)

    async def test_nothing_to_stop(self) -> None:
        self.assertFalse(await work.stop("no-such-desk"))
        await self.submit("Open notepad")
        await self.brain.end_turn()
        self.assertFalse(await work.stop(self.DESK))
        await work.close(self.DESK)
        self.assertFalse(await work.stop(self.DESK))

    async def test_stop_while_the_brain_is_still_starting_means_the_task_never_runs(self) -> None:
        FakeBrain.start_ready = False
        await self.submit("Delete the old backups")
        self.assertTrue(await work.stop(self.DESK))
        status = self.status()
        self.assertTrue(status["stopping"])
        self.assertFalse(status["starting"])
        self.brain.ready.set()
        await spin()
        self.assertEqual(self.brain.said, [], "the instruction must never reach the brain")
        done = self.done()
        self.assertEqual((done["status"], done["report"], done["steps"]), ("stopped", work.STOPPED_BEFORE_START, 0))

    async def test_a_stopped_task_sent_again_right_away_is_refused(self) -> None:
        await self.submit("Delete the old backups")
        await work.stop(self.DESK)
        await self.brain.end_turn(aborted=True)
        for text in ("Delete the old backups", "continue"):
            result = await self.submit(text, task="t2")
            self.assertEqual(result, {"ok": False, "code": "stopped_by_user"}, text)
        self.assertEqual(len(self.brain.said), 1)
        self.assertEqual(len(self.work_events("started")), 1)

    async def test_resume_runs_the_stopped_task_again(self) -> None:
        await self.submit("Delete the old backups")
        await work.stop(self.DESK)
        await self.brain.end_turn(aborted=True)
        result = await self.submit("Delete the old backups", task="t2", intent="resume")
        self.assertEqual(result, {"ok": True, "task": "t2", "joined": False})
        self.assertEqual(self.brain.said[-1], ("Delete the old backups", False))
        # The guard is spent: after this run ends normally the same words are a plain new task.
        await self.brain.end_turn()
        self.assertTrue((await self.submit("Delete the old backups", task="t3"))["ok"])

    async def test_an_unknown_intent_is_treated_as_a_plain_task(self) -> None:
        await self.submit("Delete the old backups")
        await work.stop(self.DESK)
        await self.brain.end_turn(aborted=True)
        result = await self.submit("Delete the old backups", task="t2", intent="force")
        self.assertEqual(result, {"ok": False, "code": "stopped_by_user"})

    async def test_a_different_task_after_a_stop_runs(self) -> None:
        await self.submit("Delete the old backups")
        await work.stop(self.DESK)
        await self.brain.end_turn(aborted=True)
        result = await self.submit("Open the calculator", task="t2")
        self.assertEqual(result, {"ok": True, "task": "t2", "joined": False})

    async def test_the_guard_ends_after_its_window(self) -> None:
        await self.submit("Delete the old backups")
        await work.stop(self.DESK)
        await self.brain.end_turn(aborted=True)
        with mock.patch.object(work, "RESTART_GUARD_SECS", -1.0):  # the window is over
            result = await self.submit("Delete the old backups", task="t2")
        self.assertTrue(result["ok"])

    async def test_new_task_replaces_one_stopped_before_it_started(self) -> None:
        FakeBrain.start_ready = False
        await self.submit("Delete the old backups")
        await work.stop(self.DESK)
        again = await self.submit("Delete the old backups", task="t2")
        self.assertEqual(again, {"ok": False, "code": "stopped_by_user"})
        result = await self.submit("Open the calculator", task="t3")
        self.assertEqual(result, {"ok": True, "task": "t3", "joined": False})
        self.assertEqual([(d["task"], d["status"]) for d in self.work_events("done")], [("t1", "stopped")])
        self.brain.ready.set()
        await spin()
        self.assertEqual(self.brain.said, [("Open the calculator", False)])

    async def test_new_task_waits_for_the_stopped_one_to_end_and_does_not_join_it(self) -> None:
        await self.submit("Delete the old backups")
        await work.stop(self.DESK)
        waiting = asyncio.create_task(work.submit({"desk": self.DESK, "task": "t2", "text": "Open the calculator", "config": config()}))
        await spin()
        self.assertFalse(waiting.done())
        self.assertEqual(len(self.brain.said), 1)
        await self.brain.end_turn(aborted=True)
        result = await waiting
        await spin()
        self.assertEqual(result, {"ok": True, "task": "t2", "joined": False})
        order = [(e["kind"], e["task"]) for e in self.events if e["event"] == "work" and e["kind"] in ("started", "done")]
        self.assertEqual(order, [("started", "t1"), ("done", "t1"), ("started", "t2")])
        self.assertEqual(self.brain.said[-1], ("Open the calculator", False))

    async def test_a_stopped_task_that_never_ends_gets_a_new_brain(self) -> None:
        await self.submit("Delete the old backups")
        first = self.brain
        await work.stop(self.DESK)
        with mock.patch.object(work, "STOP_SETTLE_SECS", 0.02):
            result = await self.submit("Open the calculator", task="t2")
        self.assertEqual(result, {"ok": True, "task": "t2", "joined": False})
        self.assertTrue(first.closed)
        self.assertEqual(self.work_events("done")[0]["status"], "stopped")
        self.assertIsNot(self.brain, first)
        self.assertEqual(self.brain.said, [("Open the calculator", False)])


class BrainChangeTests(DeskCase):
    async def test_idle_desk_with_a_changed_route_gets_a_new_brain(self) -> None:
        await self.submit("Open notepad")
        await self.brain.end_turn()
        first = self.brain
        other = config(brain={"provider": "anthropic", "model": "claude-sonnet-5", "thinking": "low"})
        await work.submit({"desk": self.DESK, "task": "t2", "text": "close it", "config": other})
        await spin()
        self.assertTrue(first.closed)
        self.assertIsNot(self.brain, first)
        self.assertEqual(self.brain.config.model, "claude-sonnet-5")
        self.assertEqual(self.brain.said, [("close it", False)])

    async def test_a_changed_key_is_a_changed_route(self) -> None:
        await self.submit("Open notepad")
        await self.brain.end_turn()
        first = self.brain
        await work.submit({"desk": self.DESK, "task": "t2", "text": "close it", "config": config(keys={"anthropic": "other-key"})})
        await spin()
        self.assertTrue(first.closed)
        self.assertEqual(self.brain.config.env.get("ANTHROPIC_API_KEY"), "other-key")

    async def test_a_brain_that_closed_by_itself_is_replaced(self) -> None:
        await self.submit("Open notepad")
        await self.brain.end_turn()
        first = self.brain
        first.closed = True
        self.assertFalse(self.status()["open"])
        await self.submit("close it", task="t2")
        self.assertEqual(len(FakeBrain.made), 2)
        self.assertEqual(self.brain.said, [("close it", False)])

    async def test_a_fatal_error_fails_the_task_and_drops_the_brain(self) -> None:
        await self.submit("Open notepad")
        first = self.brain
        await first.event("error", detail="the process died", fatal=True, kind="crash")
        await spin()
        done = self.done()
        self.assertEqual((done["status"], done["error"], done["error_kind"]), ("failed", "the process died", "crash"))
        self.assertTrue(first.closed)
        self.assertFalse(self.status()["open"])
        await self.submit("Open notepad", task="t2")
        self.assertIsNot(self.brain, first)

    async def test_a_brain_that_cannot_take_the_task_fails_it(self) -> None:
        FakeBrain.say_error = RuntimeError("pipe closed")
        await self.submit("Open notepad")
        await spin()
        done = self.done()
        self.assertEqual(done["status"], "failed")
        self.assertIn("RuntimeError", done["error"])
        self.assertFalse(self.status()["busy"])

    async def test_a_task_that_ended_while_the_brain_was_starting_is_not_sent_late(self) -> None:
        FakeBrain.start_ready = False
        await self.submit("Open notepad")
        first = self.brain
        await first.event("error", detail="could not start", fatal=True)
        first.ready.set()
        await spin()
        self.assertEqual(first.said, [])
        self.assertEqual(len(self.work_events("done")), 1)


class OwnStartTests(DeskCase):
    """The brain starts answering with no task from the app: a finished background command, or a late instruction."""

    async def test_a_background_command_finishing_opens_a_notice_task(self) -> None:
        await self.submit("Install the packages")
        await self.brain.end_turn()
        self.brain.working = True
        await self.brain.event("reply_start")
        started = self.work_events("started")[-1]
        self.assertEqual(started["origin"], "notice")
        self.assertTrue(started["task"].startswith("notice-"))
        self.assertEqual(self.status()["task"], started["task"])
        await self.brain.event("run", steps=0)
        await self.brain.event("text", text="The install finished.")
        await self.brain.end_turn()
        done = self.done()
        self.assertEqual((done["task"], done["origin"], done["status"], done["report"]), (started["task"], "notice", "completed", "The install finished."))
        self.assertEqual([e["origin"] for e in self.events if e["event"] == "run"], ["notice"])

    async def test_an_instruction_added_after_the_last_step_gets_its_own_follow_up(self) -> None:
        await self.submit("Rename the report files")
        await self.brain.step()
        await self.submit("Also zip them afterwards", task="t2")
        await self.brain.end_turn()
        await self.brain.event("tool_start", label="Zip", tool="Bash")
        started = self.work_events("started")[-1]
        self.assertEqual((started["origin"], started["text"]), ("followup", "Also zip them afterwards"))
        self.assertTrue(started["task"].startswith("followup-"))
        # While the follow-up runs, the same instruction again is a duplicate.
        self.brain.working = True
        self.assertTrue((await self.submit("Also zip them afterwards", task="t3")).get("duplicate"))

    async def test_an_instruction_the_job_already_acted_on_is_not_a_follow_up(self) -> None:
        await self.submit("Rename the report files")
        await self.submit("Also zip them afterwards", task="t2")
        await self.brain.step()  # a step after the added instruction: it was part of the job
        await self.brain.end_turn()
        await self.brain.event("text", text="By the way, the download finished.")
        self.assertEqual(self.work_events("started")[-1]["origin"], "notice")

    async def test_a_late_instruction_is_only_a_follow_up_for_a_short_while(self) -> None:
        await self.submit("Rename the report files")
        await self.submit("Also zip them afterwards", task="t2")
        await self.brain.end_turn()
        with mock.patch.object(work, "FOLLOWUP_SECS", -1.0):  # the window is over
            await self.brain.event("text", text="The download finished.")
        self.assertEqual(self.work_events("started")[-1]["origin"], "notice")

    async def test_a_stopped_job_leaves_no_follow_up(self) -> None:
        await self.submit("Rename the report files")
        await self.submit("Also zip them afterwards", task="t2")
        await work.stop(self.DESK)
        await self.brain.end_turn(aborted=True)
        await self.brain.event("text", text="The download finished.")
        self.assertEqual(self.work_events("started")[-1]["origin"], "notice")


class CloseTests(DeskCase):
    async def test_close_ends_the_running_task_and_the_brain(self) -> None:
        await self.submit("Rename the report files")
        brain = self.brain
        self.assertTrue(await work.close(self.DESK))
        self.assertTrue(brain.closed)
        self.assertEqual(self.done()["status"], "stopped")
        self.assertFalse(self.status()["open"])
        self.assertFalse(await work.close(self.DESK), "the desk is gone")

    async def test_closing_an_idle_desk_reports_no_task(self) -> None:
        await self.submit("Open notepad")
        await self.brain.end_turn()
        await work.close(self.DESK)
        self.assertEqual(len(self.work_events("done")), 1)

    async def test_close_all_closes_every_desk(self) -> None:
        await self.submit("Open notepad")
        await work.submit({"desk": "cov2-second", "task": "s1", "text": "open paint", "config": config()})
        await spin()
        brains = list(FakeBrain.made)
        self.assertEqual(len(brains), 2)
        await work.close_all()
        self.assertTrue(all(brain.closed for brain in brains))
        self.assertFalse(work.status("cov2-second")["open"])
        self.assertFalse(self.status()["open"])

    async def test_events_from_a_closed_desks_brain_do_not_reopen_a_task_report(self) -> None:
        await self.submit("Open notepad")
        brain = self.brain
        await work.close(self.DESK)
        await brain.event("turn_end", aborted=True)
        self.assertEqual(len(self.work_events("done")), 1)


class IdleTests(DeskCase):
    """The idle watcher looks once a minute; here its minute is a single loop turn."""

    def setUp(self) -> None:
        super().setUp()
        real_sleep = asyncio.sleep

        async def quick(_secs: float, *args, **kwargs):
            await real_sleep(0)

        for patch in (mock.patch.object(asyncio, "sleep", quick), mock.patch.object(work, "IDLE_CLOSE_SECS", 0)):
            patch.start()
            self.addCleanup(patch.stop)

    async def test_an_idle_brain_is_closed_and_a_busy_one_is_kept(self) -> None:
        await self.submit("Install the packages")
        brain = self.brain
        await spin(10)
        self.assertFalse(brain.closed, "a job is running")
        await brain.event("job_start", id="j1", label="npm install")
        await brain.end_turn()
        await spin(10)
        self.assertFalse(brain.closed, "a background job is still running")
        await brain.event("job_end", id="j1", label="npm install", status="completed")
        await spin(10)
        self.assertTrue(brain.closed)
        self.assertFalse(self.status()["open"])
        # The next task simply starts a new brain.
        await self.submit("Open notepad", task="t2")
        self.assertEqual(len(FakeBrain.made), 2)


if __name__ == "__main__":
    unittest.main()

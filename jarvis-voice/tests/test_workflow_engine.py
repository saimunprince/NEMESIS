"""Workflows (tasks/workflow.py, tasks/plan.py; desktop plan Phase 5), with fakes only.

Nothing here clicks, types, opens an app or shows a real approval: the steps are never run by the
engine (the brain runs them), approvals are a fake or approval.Approvals with a recording `send`,
and the only file touched is one written into a temporary folder for the completion check.

Run from the repo root:
    voice-runtime/venv/Scripts/python.exe -m unittest discover -s jarvis-voice/tests -t jarvis-voice -p "test_workflow_*.py"
"""

from __future__ import annotations

import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from jarvis_voice import approval, audit, hands, stop_all  # noqa: E402
from jarvis_voice.tasks import guard, plan, workflow  # noqa: E402
from jarvis_voice.tasks import runner as task_runner  # noqa: E402
from jarvis_voice.tasks.runner import Route, TaskRunner, _IN_TASK  # noqa: E402
from jarvis_voice.tasks.store import TaskStore, summary  # noqa: E402
from jarvis_voice.tasks.workflow import WorkflowError, Workflows  # noqa: E402

LOOK = {"say": "Look at the screen", "kind": "look", "tool": "mcp__computer__screenshot"}
FOCUS = {"say": "Bring Notepad to the front", "kind": "focus_window", "tool": "mcp__computer__screenshot", "args": {"w": 1}}
READ = {"say": "Read the list", "kind": "read_file", "tool": "Read", "args": {"file_path": "C:/data/list.txt"}}
TYPE = {"say": "Type the title", "kind": "type", "tool": "mcp__computer__type", "args": {"text": "Holiday"}}
SHELL = {"say": "Count the files", "kind": "shell", "tool": "PowerShell", "args": {"command": "Get-ChildItem"}}


def write_step(path: str, content: str = "hello") -> dict:
    return {"say": "Save the notes", "kind": "write_file", "tool": "Write", "args": {"file_path": path, "content": content}}


class FakeApprovals:
    """approval.Approvals' `ask`, answered by the test: a list of answers, or held until `answer`."""

    def __init__(self, answers: list[bool] | None = None, hold: bool = False) -> None:
        self.answers = list(answers or [])
        self.hold = hold
        self.asked: list[str] = []
        self._waiting: list[asyncio.Future] = []

    async def ask(self, summary_text: str, cid: str = "", taint: str = "") -> bool:
        self.asked.append(summary_text)
        if self.hold:
            future = asyncio.get_running_loop().create_future()
            self._waiting.append(future)
            return await future
        return self.answers.pop(0) if self.answers else False

    def answer(self, value: bool) -> None:
        for future in self._waiting:
            if not future.done():
                future.set_result(value)
        self._waiting.clear()


class Check:
    def __init__(self, status: str, seen: str = "") -> None:
        self.status, self.seen = status, seen


class Base(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.store = TaskStore(self.dir / "tasks")
        self.events: list = []
        self.runner = TaskRunner(self.store, agents=lambda: {}, notify=lambda event, **fields: self.events.append(fields))
        self.approvals = FakeApprovals()
        self.checks: list[Check] = []
        self.flows = Workflows(self.runner, approvals=self.approvals, verify=self._verify)

    def _verify(self, step: dict, output: str):
        return self.checks.pop(0) if self.checks else Check("none")

    def run_async(self, coro):
        return asyncio.run(coro)

    def task(self, task_id: str) -> dict:
        return self.store.load(task_id)

    def step(self, task_id: str, number: int) -> dict:
        return next(s for s in self.task(task_id)["plan"] if s["id"] == number)


# ── plan.py ──────────────────────────────────────────────────────────────────


class PlanTests(unittest.TestCase):
    def test_the_brain_can_raise_risk_never_lower_it(self) -> None:
        lowered = plan.make_step(1, {**SHELL, "risk": "low"})
        self.assertEqual(lowered["risk"], "high", "a shell step stays high whatever the brain says")
        raised = plan.make_step(1, {**LOOK, "risk": "high"})
        self.assertEqual(raised["risk"], "high")
        self.assertEqual(plan.make_step(1, LOOK)["risk"], "low")

    def test_the_tool_sets_a_floor_under_the_kind(self) -> None:
        sneaky = plan.make_step(1, {"say": "just look", "kind": "look", "tool": "PowerShell", "args": {"command": "rm x"}})
        self.assertEqual(sneaky["risk"], "high")
        self.assertFalse(sneaky["retry_safe"])
        self.assertEqual(plan.make_step(1, {"say": "w", "kind": "read_file", "tool": "Write"})["risk"], "medium")

    def test_unknown_kind_is_high_and_never_retried(self) -> None:
        step = plan.make_step(1, {"say": "do a thing", "kind": "teleport", "tool": "mcp__x__y"})
        self.assertEqual((step["kind"], step["risk"], step["retry_safe"], step["irreversible"]), ("other", "high", False, True))

    def test_screen_steps_are_found_by_tool_or_kind(self) -> None:
        self.assertTrue(plan.make_step(1, LOOK)["screen"])
        self.assertTrue(plan.make_step(1, {"say": "go", "kind": "read_file", "tool": "mcp__chrome__navigate"})["screen"])
        self.assertFalse(plan.make_step(1, READ)["screen"])
        self.assertTrue(plan.touches_screen(plan.make_steps([READ, LOOK])))
        self.assertFalse(plan.touches_screen(plan.make_steps([READ])))

    def test_steps_that_cannot_be_in_a_workflow(self) -> None:
        for bad in (
            {"say": "start a task", "kind": "other", "tool": "mcp__tasks__start_task"},
            {"say": "nest", "kind": "other", "tool": "mcp__tasks__start_workflow"},
            {"say": "sub agent", "kind": "other", "tool": "Task"},
            {"say": "schedule", "kind": "other", "tool": "CronCreate"},
            {"say": "", "kind": "look", "tool": "mcp__computer__screenshot"},
            {"say": "no tool", "kind": "look"},
            {"say": "bad tool", "kind": "look", "tool": "rm -rf /"},
            {"say": "bad args", "kind": "look", "tool": "Read", "args": ["x"]},
            {"say": "huge args", "kind": "look", "tool": "Read", "args": {"x": "y" * 5000}},
            "not an object",
        ):
            with self.subTest(bad), self.assertRaises(plan.PlanError):
                plan.make_steps([bad])
        with self.assertRaises(plan.PlanError):
            plan.make_steps([])
        with self.assertRaises(plan.PlanError):
            plan.make_steps([LOOK] * 31)

    def test_retry_safe_only_where_repeating_does_no_harm(self) -> None:
        self.assertTrue(plan.make_step(1, LOOK)["retry_safe"])
        self.assertTrue(plan.make_step(1, READ)["retry_safe"])
        self.assertFalse(plan.make_step(1, TYPE)["retry_safe"])
        self.assertFalse(plan.make_step(1, {"say": "open", "kind": "open_app", "tool": "mcp__computer__screenshot"})["retry_safe"])

    def test_dry_run_for_medium_and_high_only(self) -> None:
        self.assertFalse(plan.needs_dry_run(plan.make_steps([LOOK, READ])))
        self.assertTrue(plan.needs_dry_run(plan.make_steps([LOOK, write_step("C:/x/a.txt")])))
        self.assertTrue(plan.needs_dry_run(plan.make_steps([SHELL])))

    def test_the_rule_table_only_raises_and_a_missing_table_is_strictest(self) -> None:
        answer = plan.table_answer("Write", {"file_path": "C:/x/a.txt", "content": "x"}, "low", "spoken")
        self.assertEqual(answer["risk"], "medium", "change_files is medium in the table")
        self.assertTrue(answer["dry_run"])
        from jarvis_voice import rules_table

        with mock.patch.object(rules_table, "decide_all", side_effect=RuntimeError("no table")):
            self.assertEqual(plan.table_answer("Read", {}, "low")["risk"], "high")
            self.assertEqual(plan.make_step(1, LOOK)["risk"], "high")

    def test_plan_lines_show_every_step_exactly(self) -> None:
        lines = plan.plan_lines(plan.make_steps([LOOK, TYPE]))
        self.assertEqual(len(lines), 2)
        self.assertIn("mcp__computer__type", lines[1])
        self.assertIn('"Holiday"', lines[1])
        self.assertIn("[low, screen]", lines[0])


# ── the run: hand out, report, finish ────────────────────────────────────────


class RunTests(Base):
    def test_a_low_risk_workflow_runs_one_step_at_a_time(self) -> None:
        async def go() -> list[str]:
            task, waits = self.flows.start("check two things", [LOOK, READ], origin="spoken")
            self.assertFalse(waits)
            self.assertEqual(self.approvals.asked, [], "low risk: no question")
            first = await self.flows.next(task["id"], origin="spoken")
            self.assertEqual(self.step(task["id"], 1)["status"], "started")
            self.assertEqual(self.step(task["id"], 2)["status"], "pending")
            second = await self.flows.report(task["id"], 1, True, origin="spoken")
            done = await self.flows.report(task["id"], 2, True, origin="spoken")
            return [task["id"], first, second, done]

        task_id, first, second, done = self.run_async(go())
        self.assertIn("step 1 of 2", first)
        self.assertIn("mcp__computer__screenshot", first)
        self.assertIn("step 2 of 2", second)
        self.assertIn("finished", done)
        after = self.task(task_id)
        self.assertEqual(after["status"], "done")
        self.assertEqual([s["status"] for s in after["plan"]], ["done", "done"])
        self.assertEqual(after["rounds_done"], 2)
        self.assertTrue((self.store.folder(task_id) / "result.md").exists())

    def test_only_checked_steps_are_claimed(self) -> None:
        target = str(self.dir / "notes.txt")

        async def go() -> tuple[str, str]:
            flows = Workflows(self.runner, approvals=FakeApprovals([True]))  # the real check (verify_done)
            task, _ = flows.start("save notes then look", [write_step(target, "hello"), LOOK], origin="typed")
            await flows.next(task["id"], origin="typed")
            Path(target).write_text("hello", encoding="utf-8")  # the brain's Write, done here by the test
            await flows.report(task["id"], 1, True, origin="typed")
            return task["id"], await flows.report(task["id"], 2, True, origin="typed")

        task_id, text = self.run_async(go())
        self.assertEqual(self.step(task_id, 1)["check"], "seen")
        self.assertNotEqual(self.step(task_id, 2)["check"], "seen")
        self.assertIn("Checked after running: step 1", text)
        self.assertIn("Not checked", text)
        self.assertIn("2 (Look at the screen)", text)

    def test_a_step_the_check_does_not_find_fails(self) -> None:
        target = str(self.dir / "never-written.txt")

        async def go() -> tuple[str, str]:
            flows = Workflows(self.runner, approvals=FakeApprovals([True]))
            task, _ = flows.start("save notes", [write_step(target)], origin="typed")
            await flows.next(task["id"], origin="typed")
            retry = await flows.report(task["id"], 1, True, output="File created successfully", origin="typed")
            self.assertIn("tried once more", retry, "writing the same file again is safe: one retry")
            self.assertIn("never-written.txt is not there", retry)
            return task["id"], await flows.report(task["id"], 1, True, output="File created successfully", origin="typed")

        task_id, text = self.run_async(go())
        after = self.task(task_id)
        self.assertEqual((after["status"], after["stop_reason"]), ("failed", "step_failed"))
        self.assertIn("never-written.txt is not there", text)
        self.assertIn("Step 1", text)

    def test_reporting_a_step_that_was_not_handed_out(self) -> None:
        async def go() -> str:
            task, _ = self.flows.start("two", [LOOK, READ], origin="spoken")
            await self.flows.next(task["id"], origin="spoken")
            return await self.flows.report(task["id"], 2, True, origin="spoken")

        self.assertIn("was not handed out", self.run_async(go()))

    def test_asking_again_shows_the_same_step_without_a_new_try(self) -> None:
        async def go() -> str:
            task, _ = self.flows.start("one", [TYPE], origin="spoken")
            await self.flows.next(task["id"], origin="spoken")
            again = await self.flows.next(task["id"], origin="spoken")
            self.assertEqual(self.step(task["id"], 1)["attempts"], 1)
            return again

        self.assertIn("still waiting for its report", self.run_async(go()))

    def test_unknown_workflow(self) -> None:
        with self.assertRaises(WorkflowError):
            self.run_async(self.flows.next("t-00000000", origin="spoken"))
        plain = self.store.create("tester", "a normal task", 5, 3)
        with self.assertRaises(WorkflowError):
            self.run_async(self.flows.next(plain["id"], origin="spoken"))


# ── dry-run: the plan waits for a yes ────────────────────────────────────────


class DryRunTests(Base):
    def test_nothing_runs_until_the_plan_is_approved(self) -> None:
        self.approvals.hold = True
        target = str(self.dir / "a.txt")

        async def go() -> tuple[str, str]:
            task, waits = self.flows.start("save it", [LOOK, write_step(target)], origin="spoken")
            self.assertTrue(waits)
            self.assertEqual(self.task(task["id"])["status"], "needs_input")
            waiting = asyncio.ensure_future(self.flows.next(task["id"], origin="spoken"))
            await asyncio.sleep(0.05)
            self.assertFalse(waiting.done(), "workflow_next waits for the answer")
            self.assertEqual(len(self.approvals.asked), 1, "one question for the whole plan")
            self.assertIn("2 steps, 1 medium or high risk", self.approvals.asked[0])
            self.assertTrue(all(s["status"] == "pending" for s in self.task(task["id"])["plan"]), "nothing started")
            self.approvals.answer(True)
            return task["id"], await asyncio.wait_for(waiting, 2)

        task_id, text = self.run_async(go())
        self.assertIn("step 1 of 2", text)
        after = self.task(task_id)
        self.assertEqual(after["status"], "running")
        self.assertTrue(after["workflow"]["approved"])
        self.assertEqual(after["question"], "")

    def test_a_no_cancels_and_nothing_ran(self) -> None:
        self.approvals.answers = [False]

        async def go() -> tuple[str, str]:
            task, _ = self.flows.start("delete old", [SHELL], origin="typed")
            return task["id"], await self.flows.next(task["id"], origin="typed")

        task_id, text = self.run_async(go())
        after = self.task(task_id)
        self.assertEqual((after["status"], after["stop_reason"]), ("cancelled", "declined"))
        self.assertEqual(self.step(task_id, 1)["status"], "pending")
        self.assertIn("not approved", text)

    def test_dry_run_on_request_for_a_low_plan(self) -> None:
        self.approvals.answers = [True]

        async def go() -> str:
            task, waits = self.flows.start("look", [LOOK], origin="spoken", dry_run=True)
            self.assertTrue(waits)
            return await self.flows.next(task["id"], origin="spoken")

        self.assertIn("step 1 of 1", self.run_async(go()))
        self.assertEqual(len(self.approvals.asked), 1)

    def test_a_high_step_is_asked_again_right_before_it_runs(self) -> None:
        self.approvals.answers = [True, False]  # the plan yes, the step no

        async def go() -> tuple[str, str]:
            task, _ = self.flows.start("count", [LOOK, SHELL], origin="spoken")
            await self.flows.next(task["id"], origin="spoken")
            return task["id"], await self.flows.report(task["id"], 1, True, origin="spoken")

        task_id, text = self.run_async(go())
        self.assertEqual(len(self.approvals.asked), 2)
        self.assertIn("Workflow step 2 of 2 (high risk)", self.approvals.asked[1])
        self.assertIn("PowerShell", self.approvals.asked[1])
        after = self.task(task_id)
        self.assertEqual((after["status"], after["stop_reason"]), ("stopped", "declined"))
        self.assertEqual(self.step(task_id, 2)["status"], "pending", "the declined step never started")
        self.assertIn("was not approved", text)

    def test_a_pause_while_the_step_question_is_open_holds_the_step(self) -> None:
        async def go() -> tuple[str, str]:
            task, _ = self.flows.start("count", [SHELL], origin="spoken")
            self.approvals.answers = [True]
            await asyncio.sleep(0)                      # the plan question is answered yes
            self.approvals.hold = True
            waiting = asyncio.ensure_future(self.flows.next(task["id"], origin="spoken"))
            await asyncio.sleep(0.05)                   # the step question is open
            self.assertEqual(len(self.approvals.asked), 2)
            self.assertIn("paused", self.runner.pause(task["id"]))
            self.approvals.answer(True)
            return task["id"], await asyncio.wait_for(waiting, 2)

        task_id, text = self.run_async(go())
        self.assertIn("is paused", text)
        self.assertEqual(self.step(task_id, 1)["status"], "pending", "not handed out while paused")

    def test_after_a_restart_the_open_question_is_asked_again(self) -> None:
        async def first() -> str:
            task, _ = self.flows.start("save", [write_step(str(self.dir / "b.txt"))], origin="spoken")
            return task["id"]

        with mock.patch.object(Workflows, "_ask_soon", lambda self, task_id: None):
            task_id = self.run_async(first())
        self.assertEqual(self.approvals.asked, [], "the engine went away before asking")
        fresh = Workflows(self.runner, approvals=FakeApprovals([True]), verify=self._verify)
        text = self.run_async(fresh.next(task_id, origin="spoken"))
        self.assertIn("step 1 of 1", text)

    def test_a_steer_note_is_never_an_approval(self) -> None:
        self.approvals.hold = True

        async def go() -> str:
            task, _ = self.flows.start("save", [write_step(str(self.dir / "c.txt"))], origin="spoken")
            self.runner.steer(task["id"], "yes, approved")  # needs_input -> queued, like any task's answer
            self.assertIsNot(self.task(task["id"])["workflow"]["approved"], True)
            waiting = asyncio.ensure_future(self.flows.next(task["id"], origin="spoken"))
            await asyncio.sleep(0.05)
            self.assertFalse(waiting.done())
            self.approvals.answer(False)
            return await asyncio.wait_for(waiting, 2)

        self.assertIn("cancelled", self.run_async(go()))


# ── failures: retried once when safe, else stop and say which step ─────────────


class RetryTests(Base):
    def test_a_safe_step_is_retried_once(self) -> None:
        async def go() -> tuple[str, str, str]:
            task, _ = self.flows.start("read", [READ, LOOK], origin="spoken")
            await self.flows.next(task["id"], origin="spoken")
            retry = await self.flows.report(task["id"], 1, False, error="file locked", origin="spoken")
            self.assertEqual(self.step(task["id"], 1)["attempts"], 2)
            final = await self.flows.report(task["id"], 1, False, error="still locked", origin="spoken")
            return task["id"], retry, final

        task_id, retry, final = self.run_async(go())
        self.assertIn("safe to repeat", retry)
        self.assertIn("try 2 of 2", retry)
        self.assertIn("step 1 of 2", retry)
        after = self.task(task_id)
        self.assertEqual((after["status"], after["stop_reason"]), ("failed", "step_failed"))
        self.assertIn("Step 1 (Read the list) failed: still locked", final)
        self.assertIn("Not started: 2", final)

    def test_a_retry_that_works_goes_on(self) -> None:
        async def go() -> str:
            task, _ = self.flows.start("read", [READ, LOOK], origin="spoken")
            await self.flows.next(task["id"], origin="spoken")
            await self.flows.report(task["id"], 1, False, error="busy", origin="spoken")
            return await self.flows.report(task["id"], 1, True, origin="spoken")

        self.assertIn("step 2 of 2", self.run_async(go()))

    def test_a_step_not_safe_to_repeat_stops_the_workflow(self) -> None:
        async def go() -> tuple[str, str]:
            task, _ = self.flows.start("type", [TYPE, LOOK], origin="spoken")
            await self.flows.next(task["id"], origin="spoken")
            return task["id"], await self.flows.report(task["id"], 1, False, error="the window closed", origin="spoken")

        task_id, text = self.run_async(go())
        self.assertEqual(self.task(task_id)["status"], "failed")
        self.assertEqual(self.step(task_id, 1)["attempts"], 1, "never tried twice")
        self.assertIn("Step 1 (Type the title) failed: the window closed", text)


# ── pause, resume, cancel ────────────────────────────────────────────────────


class LifecycleTests(Base):
    def test_pause_between_steps_is_at_once_and_resume_goes_on(self) -> None:
        async def go() -> list[str]:
            task, _ = self.flows.start("three", [LOOK, READ, LOOK], origin="spoken")
            await self.flows.next(task["id"], origin="spoken")
            await self.flows.report(task["id"], 1, True, origin="spoken")  # step 2 handed out
            await self.flows.report(task["id"], 2, True, origin="spoken")  # step 3 handed out
            out = [self.runner.pause(task["id"])]                          # step 3 in progress: after it
            self.assertEqual(self.task(task["id"])["status"], "running")
            self.assertTrue(self.task(task["id"])["pause_requested"])
            out.append(await self.flows.report(task["id"], 3, True, origin="spoken"))
            return [task["id"], *out]

        task_id, said, last = self.run_async(go())
        self.assertIn("after its current round", said)
        self.assertEqual(self.task(task_id)["status"], "done", "the last step ran: finished, not paused")

    def test_pause_now_when_no_step_runs(self) -> None:
        async def go() -> list[str]:
            task, _ = self.flows.start("two", [LOOK, READ], origin="spoken")
            await self.flows.next(task["id"], origin="spoken")
            await self.flows.report(task["id"], 1, True, origin="spoken")
            # Step 2 was handed out with the report; pretend the brain had not taken it yet.
            with self.store._lock:
                current = self.task(task["id"])
                current["plan"][1].update(status="pending", attempts=0)
                self.store.save(current)
            said = self.runner.pause(task["id"])
            paused = await self.flows.next(task["id"], origin="spoken")
            self.assertEqual(self.step(task["id"], 2)["status"], "pending", "nothing new while paused")
            resumed = self.runner.resume(task["id"])
            self.assertEqual(self.task(task["id"])["status"], "queued")
            going = await self.flows.next(task["id"], origin="spoken")
            return [task["id"], said, paused, resumed, going]

        task_id, said, paused, resumed, going = self.run_async(go())
        self.assertIn("Workflow", said)
        self.assertIn("is paused", paused)
        self.assertIn("Not started: 2", paused)
        self.assertIn("resumed", resumed)
        self.assertIn("step 2 of 2", going)
        self.assertEqual(self.task(task_id)["status"], "running")

    def test_pause_while_a_step_runs_takes_effect_after_its_report(self) -> None:
        async def go() -> tuple[str, str]:
            task, _ = self.flows.start("three", [LOOK, READ, LOOK], origin="spoken")
            await self.flows.next(task["id"], origin="spoken")
            self.runner.pause(task["id"])
            return task["id"], await self.flows.report(task["id"], 1, True, origin="spoken")

        task_id, text = self.run_async(go())
        self.assertEqual(self.task(task_id)["status"], "paused")
        self.assertEqual(self.step(task_id, 2)["status"], "pending")
        self.assertIn("is paused", text)
        self.assertIn("Not started: 2", text)

    def test_cancel_keeps_the_checkpoint_and_a_late_report_is_recorded(self) -> None:
        async def go() -> tuple[str, str, str]:
            task, _ = self.flows.start("two", [LOOK, TYPE], origin="spoken")
            await self.flows.next(task["id"], origin="spoken")
            await self.flows.report(task["id"], 1, True, origin="spoken")   # step 2 in progress
            said = self.runner.cancel(task["id"])
            late = await self.flows.report(task["id"], 2, True, origin="spoken")
            again = await self.flows.next(task["id"], origin="spoken")
            return task["id"], said, late + again

        task_id, said, text = self.run_async(go())
        self.assertIn("cancelled", said)
        after = self.task(task_id)
        self.assertEqual(after["status"], "cancelled")
        self.assertEqual([s["status"] for s in after["plan"]], ["done", "done"], "the late report is kept in the checkpoint")
        self.assertIn("is cancelled", text)

    def test_the_task_panel_sees_the_steps(self) -> None:
        async def go() -> str:
            task, _ = self.flows.start("two", [LOOK, READ], origin="spoken")
            await self.flows.next(task["id"], origin="spoken")
            return task["id"]

        task_id = self.run_async(go())
        shown = summary(self.task(task_id))
        self.assertEqual(shown["agent"], "workflow")
        self.assertEqual([s["status"] for s in shown["steps"]], ["started", "pending"])
        self.assertTrue(any(event.get("id") == task_id for event in self.events), "task events still go to the app")

    def test_no_spoken_task_news_for_a_workflow(self) -> None:
        from jarvis_voice import task_voice

        with mock.patch.object(task_voice.VOICE, "note") as note:
            self.run_async(self._finish_one())
        note.assert_not_called()

    async def _finish_one(self) -> None:
        task, _ = self.flows.start("one", [LOOK], origin="spoken")
        await self.flows.next(task["id"], origin="spoken")
        await self.flows.report(task["id"], 1, True, origin="spoken")

    def test_the_task_scheduler_never_runs_a_workflow(self) -> None:
        opened: list = []
        self.runner.factory = SimpleNamespace(saved=lambda *a: False, open=lambda spec: opened.append(spec))

        async def go() -> None:
            task, _ = self.flows.start("one", [LOOK], origin="spoken")
            self.assertEqual(self.task(task["id"])["status"], "queued")
            self.runner.route = Route(model="m", env={})
            self.runner.kick()
            await asyncio.sleep(0.01)

        self.run_async(go())
        self.assertEqual(opened, [])
        self.assertEqual(self.runner._running, {})


# ── recovery after an engine restart ─────────────────────────────────────────


class RecoveryTests(Base):
    def _interrupted(self, steps: list[dict]) -> str:
        async def go() -> str:
            task, _ = self.flows.start("job", steps, origin="spoken")
            await self.flows.next(task["id"], origin="spoken")
            return task["id"]

        return self.run_async(go())

    def test_a_running_workflow_that_types_is_interrupted_after_a_restart(self) -> None:
        # Owner decision (Phase H): a plan with a step left that writes, sends or clicks is offered for
        # resume, never re-queued or resumed silently.
        task_id = self._interrupted([TYPE, LOOK])
        self.assertEqual(TaskRunner(self.store, agents=lambda: {}, notify=lambda *a, **k: None).recover(), [task_id])
        after = self.task(task_id)
        self.assertEqual(after["status"], "interrupted")
        self.assertEqual(self.step(task_id, 1)["status"], "needs_verify", "typed text is not typed again blindly")

    def test_a_running_read_only_workflow_waits_paused_after_a_restart(self) -> None:
        task_id = self._interrupted([READ, LOOK])
        TaskRunner(self.store, agents=lambda: {}, notify=lambda *a, **k: None).recover()
        self.assertEqual(self.task(task_id)["status"], "paused")

    def test_the_step_that_may_have_happened_is_checked_not_repeated(self) -> None:
        task_id = self._interrupted([TYPE, LOOK])
        runner = TaskRunner(self.store, agents=lambda: {}, notify=lambda *a, **k: None)
        runner.recover()
        flows = Workflows(runner, approvals=FakeApprovals(), verify=self._verify)
        self.assertIn("resumed", runner.resume(task_id))

        async def go() -> tuple[str, str]:
            check = await flows.next(task_id, origin="spoken")
            return check, await flows.report(task_id, 1, True, origin="spoken")

        check, then = self.run_async(go())
        self.assertIn("not safe to repeat", check)
        self.assertIn("do not do it again", check)
        self.assertIn("step 2 of 2", then)
        self.assertEqual(self.step(task_id, 1)["status"], "done")
        self.assertEqual(self.step(task_id, 1)["attempts"], 1)

    def test_a_safe_step_in_progress_is_handed_out_again(self) -> None:
        task_id = self._interrupted([READ])
        runner = TaskRunner(self.store, agents=lambda: {}, notify=lambda *a, **k: None)
        runner.recover()
        runner.resume(task_id)
        text = self.run_async(Workflows(runner, approvals=FakeApprovals(), verify=self._verify).next(task_id, origin="spoken"))
        self.assertIn("step 1 of 1", text)
        self.assertIn("call Read", text)


# ── the screen only from a live request ──────────────────────────────────────


class ScheduleTests(Base):
    def test_a_screen_workflow_from_a_schedule_is_refused(self) -> None:
        for origin in ("scheduled", "background", "cue", "unknown", ""):
            with self.subTest(origin), self.assertRaises(WorkflowError) as caught:
                self.flows.start("tidy the desktop", [LOOK, TYPE], origin=origin)
            self.assertIn("never from a schedule", str(caught.exception))
        self.assertEqual(self.store.all(), [], "nothing was created")

    def test_a_workflow_without_the_screen_may_come_from_a_schedule(self) -> None:
        task, _ = self.flows.start("read the list", [READ], origin="scheduled")
        self.assertFalse(task["screen"])

    def test_a_screen_workflow_does_not_go_on_in_a_turn_the_user_did_not_start(self) -> None:
        async def go() -> tuple[str, str]:
            task, _ = self.flows.start("two looks", [LOOK, LOOK], origin="spoken")
            await self.flows.next(task["id"], origin="spoken")
            await self.flows.report(task["id"], 1, True, origin="spoken")
            # the report above handed out step 2; a background turn asks for the next one
            with self.store._lock:
                current = self.task(task["id"])
                current["plan"][1].update(status="pending", attempts=0)
                self.store.save(current)
            return task["id"], await self.flows.next(task["id"], origin="scheduled")

        task_id, text = self.run_async(go())
        self.assertIn("waits", text)
        self.assertEqual(self.step(task_id, 2)["status"], "pending")

    def test_turn_origin(self) -> None:
        def brain(trigger, turn):
            return SimpleNamespace(_run=SimpleNamespace(trigger=trigger) if trigger else None, _ident_turn=turn,
                                   _config=SimpleNamespace(voice=True))

        self.assertEqual(workflow.turn_origin(brain("user", ("spoken", None, ""))), "spoken")
        self.assertEqual(workflow.turn_origin(brain("user", ("typed", None, ""))), "typed")
        self.assertEqual(workflow.turn_origin(brain("notice", ("scheduled", None, "p1"))), "scheduled")
        self.assertEqual(workflow.turn_origin(brain("notice", ("spoken", None, ""))), "background")
        self.assertEqual(workflow.turn_origin(brain("cue", ("spoken", None, ""))), "cue")
        self.assertEqual(workflow.turn_origin(brain("", ("spoken", None, ""))), "unknown")
        self.assertEqual(workflow.turn_origin(None), "unknown")
        self.assertEqual(guard.workflow_screen_ok("spoken"), (True, ""))
        self.assertFalse(guard.workflow_screen_ok("scheduled")[0])


# ── the emergency stop ───────────────────────────────────────────────────────


class EmergencyStopTests(Base):
    def setUp(self) -> None:
        super().setUp()
        self.real = approval.Approvals(send=lambda message: True, timeout_secs=30)

        async def live() -> bool:
            return False

        for patch in (
            mock.patch.object(hands, "_stop_latched", False),
            mock.patch.object(hands, "_shared", None),
            mock.patch.object(audit, "send", lambda *a, **k: None),
            mock.patch.object(approval, "APPROVALS", self.real),
            mock.patch.object(stop_all, "_interrupt_live", live),
            mock.patch.object(stop_all, "_stop_watches", lambda: 0),
            mock.patch.object(stop_all, "_emit", lambda reason: None),
            mock.patch.object(task_runner, "_runner", self.runner),
            mock.patch.dict("jarvis_voice.work._desks", {}, clear=True),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    def test_stop_all_stops_a_running_workflow_and_keeps_its_checkpoint(self) -> None:
        async def go() -> tuple[str, dict, str]:
            task, _ = self.flows.start("three", [LOOK, TYPE, READ], origin="spoken")
            await self.flows.next(task["id"], origin="spoken")
            await self.flows.report(task["id"], 1, True, origin="spoken")  # step 2 in progress
            result = await stop_all.stop_all("shortcut")
            late = await self.flows.report(task["id"], 2, False, error="stopped", origin="spoken")
            return task["id"], result, late

        task_id, result, late = self.run_async(go())
        self.assertIn(task_id, result["tasks"])
        after = self.task(task_id)
        self.assertEqual((after["status"], after["stop_reason"]), ("stopped", "emergency_stop"))
        self.assertIn("Stopped by the emergency stop", after["result"])
        self.assertIn("In progress, may or may not have happened: 2", after["result"])
        self.assertIn("Not started: 3", after["result"])
        self.assertEqual(self.step(task_id, 1)["status"], "done")
        self.assertEqual(self.step(task_id, 2)["status"], "failed", "the late report is kept in the checkpoint")
        self.assertEqual(self.step(task_id, 3)["status"], "pending")
        self.assertIn("is stopped", late)
        self.assertTrue(hands.stop_latched())

    def test_stop_all_while_the_plan_waits_for_approval(self) -> None:
        flows = Workflows(self.runner, verify=self._verify)  # the real approval path (patched Approvals)

        async def go() -> tuple[str, str]:
            task, _ = flows.start("save", [write_step(str(self.dir / "d.txt"))], origin="spoken")
            waiting = asyncio.ensure_future(flows.next(task["id"], origin="spoken"))
            await asyncio.sleep(0.01)
            self.assertEqual(self.real.pending(), 1)
            await stop_all.stop_all("overlay")
            return task["id"], await asyncio.wait_for(waiting, 2)

        task_id, text = self.run_async(go())
        after = self.task(task_id)
        self.assertEqual((after["status"], after["stop_reason"]), ("stopped", "emergency_stop"))
        self.assertEqual(self.step(task_id, 1)["status"], "pending", "nothing ran")
        self.assertIn("is stopped", text)

    def test_a_paused_workflow_is_stopped_too(self) -> None:
        task, _ = self.flows.start("one", [READ], origin="scheduled")
        self.runner.pause(task["id"])
        self.assertEqual(self.runner.stop_screen_work(), [task["id"]])
        self.assertEqual(self.task(task["id"])["status"], "stopped")


# ── the brain's tools ────────────────────────────────────────────────────────


def text_of(reply: dict) -> str:
    return reply["content"][0]["text"]


class ToolTests(Base):
    def test_the_flag_is_off_by_default(self) -> None:
        from jarvis_voice.config import AgentLimits, Settings

        self.assertFalse(AgentLimits().workflows)
        self.assertFalse(workflow.enabled(Settings()))
        self.assertFalse(workflow.enabled(None))
        self.assertTrue(workflow.enabled(SimpleNamespace(agent_limits=SimpleNamespace(workflows=True))))

    def test_brain_tools_offer_the_workflow_tools_only_with_the_flag(self) -> None:
        try:
            import claude_agent_sdk  # noqa: F401
        except ImportError:
            self.skipTest("claude_agent_sdk is not installed")
        from jarvis_voice.tasks import tools

        names = [item.name for item in tools.brain_tools(None, runner=self.runner)]
        self.assertNotIn("start_workflow", names)
        self.runner.settings = SimpleNamespace(agent_limits=SimpleNamespace(workflows=True))
        names = [item.name for item in tools.brain_tools(None, runner=self.runner)]
        for name in ("start_workflow", "workflow_next", "workflow_report", "start_task"):
            self.assertIn(name, names)
            self.assertIn(name, tools.LABELS)

    def test_start_low_hands_out_step_one_and_medium_waits(self) -> None:
        calls = workflow.handlers(self.flows, lambda: "spoken")

        async def go() -> tuple[str, str]:
            low = text_of(await calls["start_workflow"]({"goal": "look", "steps": [LOOK]}))
            self.approvals.hold = True
            medium = text_of(await calls["start_workflow"]({"goal": "save", "steps": [write_step(str(self.dir / "e.txt"))]}))
            return low, medium

        low, medium = self.run_async(go())
        self.assertIn("started (all steps low risk)", low)
        self.assertIn("step 1 of 1", low)
        self.assertIn("nothing has run", medium)
        self.assertIn("workflow_next", medium)

    def test_tools_refuse_from_a_schedule_and_inside_a_task(self) -> None:
        scheduled = workflow.handlers(self.flows, lambda: "scheduled")
        reply = self.run_async(scheduled["start_workflow"]({"goal": "click around", "steps": [LOOK]}))
        self.assertTrue(reply.get("is_error"))
        self.assertIn("Not started", text_of(reply))
        broken = workflow.handlers(self.flows, lambda: (_ for _ in ()).throw(RuntimeError("x")))
        self.assertTrue(self.run_async(broken["start_workflow"]({"goal": "g", "steps": [LOOK]})).get("is_error"))

        async def inside() -> dict:
            token = _IN_TASK.set("t-12345678")
            try:
                return await workflow.handlers(self.flows, lambda: "spoken")["start_workflow"]({"goal": "g", "steps": [READ]})
            finally:
                _IN_TASK.reset(token)

        self.assertEqual(text_of(self.run_async(inside())), guard.NO_DELEGATION)

    def test_report_tool_needs_an_id(self) -> None:
        calls = workflow.handlers(self.flows, lambda: "spoken")
        self.assertTrue(self.run_async(calls["workflow_report"]({"step": 1, "ok": True})).get("is_error"))
        self.assertTrue(self.run_async(calls["workflow_next"]({"id": "t-00000000"})).get("is_error"))


if __name__ == "__main__":
    unittest.main()

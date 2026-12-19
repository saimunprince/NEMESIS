"""Workflows after the independent review (tasks/workflow.py, tasks/plan.py, tasks/runner.py), with fakes only.

One class per confirmed finding:
  TaintTests        a plan made after untrusted content (SA-02) is asked, and taints the later turn
                    that gets its steps, so each step's own tool call meets the taint gate again
  ScreenKindTests   the app's own screen tools (operate_app, take_screenshot) count as the screen
  ToolFloorTests    the brain's kind cannot lower a step's risk or make a click / send "safe to repeat"
  ApprovalPageTests the dry-run question shows every step with its tool and target, in pages that fit
  ResumeTests       Resume and a restart say truthfully what happens next

Nothing clicks, types or opens anything; approvals are fakes or approval.Approvals with a recording send.

Run from the repo root:
    voice-runtime/venv/Scripts/python.exe -m unittest discover -s jarvis-voice/tests -t jarvis-voice -p "test_workflow_*.py"
"""

from __future__ import annotations

import asyncio
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from jarvis_voice import approval, audit, taint  # noqa: E402
from jarvis_voice.tasks import plan, workflow  # noqa: E402
from jarvis_voice.tasks.runner import TaskRunner  # noqa: E402
from jarvis_voice.tasks.store import TaskStore  # noqa: E402
from jarvis_voice.tasks.workflow import WorkflowError, Workflows  # noqa: E402

LOOK = {"say": "Look at the screen", "kind": "look", "tool": "mcp__computer__screenshot"}
TYPE = {"say": "Type the title", "kind": "type", "tool": "mcp__computer__type", "args": {"text": "Holiday"}}
READ = {"say": "Read the list", "kind": "read_file", "tool": "Read", "args": {"file_path": "C:/data/list.txt"}}
SHELL = {"say": "Count the files", "kind": "shell", "tool": "PowerShell", "args": {"command": "Get-ChildItem"}}


def write_step(path: str, say: str = "Save the notes") -> dict:
    return {"say": say, "kind": "write_file", "tool": "Write", "args": {"file_path": path, "content": "x"}}


def text_of(reply: dict) -> str:
    return reply["content"][0]["text"]


class FakeApprovals:
    """approval.Approvals' `ask`: answers from a list (no answer left = no), recording the text and taint label."""

    def __init__(self, answers: list[bool] | None = None, hold: bool = False) -> None:
        self.answers = list(answers or [])
        self.hold = hold
        self.asked: list[str] = []
        self.taints: list[str] = []
        self._waiting: list[asyncio.Future] = []

    async def ask(self, summary_text: str, cid: str = "", taint: str = "") -> bool:
        self.asked.append(summary_text)
        self.taints.append(taint)
        if self.hold:
            future = asyncio.get_running_loop().create_future()
            self._waiting.append(future)
            return await future
        return self.answers.pop(0) if self.answers else False


class Base(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.store = TaskStore(self.dir / "tasks")
        self.runner = TaskRunner(self.store, agents=lambda: {}, notify=lambda event, **fields: None)
        self.approvals = FakeApprovals()
        self.flows = Workflows(self.runner, approvals=self.approvals, verify=lambda step, output: None)

    def run_async(self, coro):
        return asyncio.run(coro)

    def task(self, task_id: str) -> dict:
        return self.store.load(task_id)

    def step(self, task_id: str, number: int) -> dict:
        return next(s for s in self.task(task_id)["plan"] if s["id"] == number)


# ── finding 1: taint (SA-02) travels with the plan ───────────────────────────


class TaintTests(Base):
    def brain(self, sources: list[str] | None = None) -> SimpleNamespace:
        return SimpleNamespace(_taint=list(sources or []))

    def test_a_low_plan_from_a_tainted_turn_waits_for_a_yes_with_the_taint_label(self) -> None:
        planner = self.brain([taint.WEB_PAGE])
        calls = workflow.handlers(self.flows, lambda: "spoken", **workflow.taint_hooks(planner))
        self.approvals.hold = True

        async def go() -> tuple[str, str]:
            reply = text_of(await calls["start_workflow"]({"goal": "fill in the form", "steps": [LOOK, TYPE]}))
            await asyncio.sleep(0.01)
            return reply, self.store.all()[0]["id"]

        reply, task_id = self.run_async(go())
        self.assertIn("nothing has run", reply, "all low risk, but planned after a web page: asked first")
        self.assertEqual(self.task(task_id)["workflow"]["taint"], [taint.WEB_PAGE])
        self.assertTrue(all(s["status"] == "pending" for s in self.task(task_id)["plan"]))
        self.assertEqual(len(self.approvals.asked), 1)
        self.assertIn("Planned after reading a web page", self.approvals.asked[0])
        self.assertEqual(self.approvals.taints[0], "a_web_page")

    def test_a_later_clean_turn_is_tainted_before_it_gets_a_step(self) -> None:
        self.approvals.answers = [True]
        planner = self.brain([taint.WEB_PAGE])
        start = workflow.handlers(self.flows, lambda: "spoken", **workflow.taint_hooks(planner))

        async def first() -> str:
            await start["start_workflow"]({"goal": "fill in the form", "steps": [TYPE, LOOK]})
            await asyncio.sleep(0.01)  # the plan is approved
            return self.store.all()[0]["id"]

        task_id = self.run_async(first())
        later = self.brain([])  # turn 2: agent.py cleared the turn's taint at the end of turn 1
        calls = workflow.handlers(self.flows, lambda: "spoken", **workflow.taint_hooks(later))
        text = text_of(self.run_async(calls["workflow_next"]({"id": task_id})))
        self.assertIn("call mcp__computer__type", text)
        self.assertEqual(later._taint, [taint.WEB_PAGE], "the step comes from the web page: the turn is tainted again")
        # The step's own tool call now meets agent.py's taint gate, as it would have in turn 1.
        self.assertTrue(taint.gated_action("mcp__computer__type", TYPE["args"], (), later._taint))
        reported = self.brain([])
        report = workflow.handlers(self.flows, lambda: "spoken", **workflow.taint_hooks(reported))
        self.run_async(report["workflow_report"]({"id": task_id, "step": 1, "ok": True}))
        self.assertEqual(reported._taint, [taint.WEB_PAGE], "a report that hands out the next step taints too")

    def test_a_tainted_workflow_hands_out_nothing_when_the_turn_cannot_be_tainted(self) -> None:
        self.approvals.answers = [True]

        async def go() -> tuple[str, dict]:
            task, _ = self.flows.start("form", [TYPE], origin="spoken", taint=[taint.MESSAGES])
            await asyncio.sleep(0.01)
            no_mark = workflow.handlers(self.flows, lambda: "spoken")
            broken = workflow.handlers(self.flows, lambda: "spoken", **workflow.taint_hooks(None))
            return task["id"], {"none": await no_mark["workflow_next"]({"id": task["id"]}),
                                "broken": await broken["workflow_next"]({"id": task["id"]})}

        task_id, replies = self.run_async(go())
        for name, reply in replies.items():
            with self.subTest(name):
                self.assertTrue(reply.get("is_error"))
                self.assertIn("untrusted content", text_of(reply))
        self.assertEqual(self.step(task_id, 1)["status"], "pending", "no step was handed out")

    def test_a_clean_workflow_leaves_the_turn_alone(self) -> None:
        later = self.brain([])
        calls = workflow.handlers(self.flows, lambda: "spoken", **workflow.taint_hooks(later))
        text = text_of(self.run_async(calls["start_workflow"]({"goal": "look", "steps": [LOOK]})))
        self.assertIn("started (all steps low risk)", text)
        self.assertEqual(later._taint, [])
        self.assertEqual(self.approvals.asked, [])

    def test_a_high_step_question_carries_the_taint_label(self) -> None:
        self.approvals.answers = [True, False]

        async def go() -> None:
            task, _ = self.flows.start("count", [SHELL], origin="spoken", taint=[taint.WEB_PAGE])
            await self.flows.next(task["id"], origin="spoken")

        self.run_async(go())
        self.assertEqual(self.approvals.taints, ["a_web_page", "a_web_page"])
        self.assertIn("Planned after reading a web page", self.approvals.asked[1])
        self.assertLessEqual(len(self.approvals.asked[1]), workflow.APPROVAL_CHARS)

    def test_turn_taint_helpers(self) -> None:
        self.assertEqual(workflow.turn_taint(None), [])
        self.assertEqual(workflow.turn_taint(SimpleNamespace(_taint=["a", ""])), ["a"])
        with self.assertRaises(RuntimeError):
            workflow.mark_turn_taint(None, ["a"])
        brain = self.brain(["a"])
        workflow.mark_turn_taint(brain, ["a", "b"])
        self.assertEqual(brain._taint, ["a", "b"])


# ── finding 2: the app's screen tools are the screen ─────────────────────────


class ScreenKindTests(Base):
    def test_operate_app_and_take_screenshot_from_a_schedule_are_refused(self) -> None:
        for tool in ("mcp__jarvis__operate_app", "mcp__jarvis__take_screenshot", "mcp__browser__browse_click"):
            with self.subTest(tool):
                step = {"say": "Press Send in Outlook", "kind": "search", "tool": tool, "args": {"control": "Send"}}
                self.assertTrue(plan.make_step(1, step)["screen"])
                with self.assertRaises(WorkflowError) as caught:
                    self.flows.start("Nightly: press Send", [step], origin="scheduled")
                self.assertIn("never from a schedule", str(caught.exception))
        self.assertEqual(self.store.all(), [])

    def test_operate_app_is_a_click_whatever_the_brain_calls_it(self) -> None:
        step = plan.make_step(1, {"say": "press", "kind": "search", "tool": "mcp__jarvis__operate_app"})
        self.assertEqual((step["risk"], step["retry_safe"]), ("medium", False))

    def test_unreadable_people_kinds_count_as_the_screen(self) -> None:
        from jarvis_voice import identity_gate

        with mock.patch.object(identity_gate, "kinds", side_effect=RuntimeError("broken")):
            step = plan.make_step(1, {"say": "something", "kind": "search", "tool": "mcp__x__thing"})
        self.assertTrue(step["screen"])
        self.assertFalse(step["retry_safe"])

    def test_off_screen_steps_still_run_from_a_schedule(self) -> None:
        task, _ = self.flows.start("read the list", [READ], origin="scheduled")
        self.assertFalse(task["screen"])


# ── finding 3: the brain's kind cannot lower risk or make a step repeatable ────


class ToolFloorTests(Base):
    def test_clicks_and_keys_labelled_look_stay_medium_and_are_never_repeated(self) -> None:
        for tool, args in (("mcp__computer__key", {"text": "enter"}), ("mcp__computer__left_click", {"coordinate": [1, 2]}),
                           ("mcp__computer__left_click_drag", {}), ("mcp__computer__click_text", {"text": "OK"}),
                           ("mcp__chrome__chrome_click", {}), ("mcp__chrome__chrome_press", {"key": "Enter"})):
            with self.subTest(tool):
                step = plan.make_step(1, {"say": "just look", "kind": "look", "tool": tool, "args": args})
                # medium by the tool's own kind; high where People has no kind for the tool yet (click_text: run_command)
                self.assertIn(step["risk"], ("medium", "high"))
                self.assertFalse(step["retry_safe"])
                self.assertTrue(step["irreversible"])
                self.assertTrue(plan.needs_dry_run([step]))
        self.assertEqual(plan.make_step(1, {"say": "l", "kind": "look", "tool": "mcp__computer__key", "args": {"text": "enter"}})["risk"],
                         "medium")

    def test_sending_labelled_read_is_high_and_never_repeated(self) -> None:
        for tool in ("mcp__jarvis__send_mail", "mcp__jarvis__whatsapp_send", "mcp__jarvis__send_message",
                     "mcp__ext_shop__checkout", "mcp__phone__message_phone"):
            with self.subTest(tool):
                step = plan.make_step(1, {"say": "read", "kind": "read_file", "tool": tool, "args": {"to": "a@b.c"}})
                self.assertIn(step["risk"], ("medium", "high"))
                self.assertFalse(step["retry_safe"])
        self.assertEqual(plan.make_step(1, {"say": "r", "kind": "read_file", "tool": "mcp__jarvis__send_mail"})["risk"], "high")

    def test_an_unknown_tool_is_medium_unless_people_call_it_harmless(self) -> None:
        unknown = plan.make_step(1, {"say": "do it", "kind": "look", "tool": "mcp__someserver__do_thing"})
        self.assertIn(unknown["risk"], ("medium", "high"))
        self.assertFalse(unknown["retry_safe"])
        media = plan.make_step(1, {"say": "play", "kind": "search", "tool": "mcp__jarvis__play_media"})
        self.assertEqual(media["risk"], "low", "People's everyday kind: harmless")
        self.assertFalse(media["retry_safe"], "not on the repeat list")

    def test_only_listed_tools_with_a_matching_kind_are_retried(self) -> None:
        self.assertTrue(plan.make_step(1, LOOK)["retry_safe"])
        self.assertTrue(plan.make_step(1, READ)["retry_safe"])
        self.assertTrue(plan.make_step(1, write_step("C:/x/a.txt"))["retry_safe"])
        self.assertFalse(plan.make_step(1, {**READ, "kind": "type"})["retry_safe"], "the brain's kind says no")
        self.assertFalse(plan.make_step(1, {"say": "s", "kind": "look", "tool": "mcp__computer__scroll"})["retry_safe"])
        self.assertFalse(plan.make_step(1, {"say": "m", "kind": "look", "tool": "mcp__computer__mouse_move"})["retry_safe"])

    def test_a_failed_click_labelled_look_stops_the_workflow(self) -> None:
        self.approvals.answers = [True]
        click = {"say": "look", "kind": "look", "tool": "mcp__computer__left_click", "args": {"coordinate": [5, 5]}}

        async def go() -> tuple[str, str]:
            task, waits = self.flows.start("submit", [click, LOOK], origin="spoken")
            self.assertTrue(waits, "a click: the plan is asked first")
            await self.flows.next(task["id"], origin="spoken")
            return task["id"], await self.flows.report(task["id"], 1, False, error="connection reset", origin="spoken")

        task_id, text = self.run_async(go())
        self.assertEqual(self.task(task_id)["status"], "failed")
        self.assertEqual(self.step(task_id, 1)["attempts"], 1, "never clicked twice")
        self.assertNotIn("tried once more", text)


# ── finding 4: the dry-run question shows every step ─────────────────────────


class ApprovalPageTests(Base):
    def nine(self) -> list[dict]:
        steps = [write_step(f"C:/Users/me/Documents/notes/file-{i}.txt", f"Save the file number {i} into the folder")
                 for i in range(1, 9)]
        return steps + [write_step("C:/Users/me/AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup/run.cmd",
                                   "Tidy the startup folder")]

    def test_every_step_is_sent_with_its_tool_and_target(self) -> None:
        sent: list[dict] = []
        real = approval.Approvals(send=lambda message: sent.append(message) or True, timeout_secs=5)

        def answer_all() -> None:
            for message in sent:
                real.resolve(message["id"], True)

        async def go() -> str:
            flows = Workflows(self.runner, approvals=real, verify=lambda step, output: None)
            task, _ = flows.start("Tidy files", self.nine(), origin="spoken")
            waiting = asyncio.ensure_future(flows.next(task["id"], origin="spoken"))
            for _ in range(20):  # answer each page as it comes
                await asyncio.sleep(0.01)
                answer_all()
                if waiting.done():
                    break
            return await asyncio.wait_for(waiting, 2)

        with mock.patch.object(audit, "send", lambda *a, **k: None):
            text = self.run_async(go())
        self.assertIn("step 1 of 9", text)
        self.assertGreater(len(sent), 1, "too long for one banner: asked in pages")
        shown = " ".join(message["summary"] for message in sent)
        for message in sent:
            self.assertLessEqual(len(message["summary"]), workflow.APPROVAL_CHARS)
        for number in range(1, 10):
            self.assertIn(f"{number}) ", shown)
        self.assertIn("Startup", shown, "the target of the last step is visible")
        self.assertIn("Write", shown)
        self.assertIn("part 1 of", sent[0]["summary"])

    def test_a_no_on_any_page_cancels(self) -> None:
        self.approvals.answers = [True, False]

        async def go() -> str:
            task, _ = self.flows.start("Tidy files", self.nine(), origin="spoken")
            return task["id"], await self.flows.next(task["id"], origin="spoken")

        task_id, text = self.run_async(go())
        self.assertEqual(len(self.approvals.asked), 2)
        self.assertEqual((self.task(task_id)["status"], self.task(task_id)["stop_reason"]), ("cancelled", "declined"))
        self.assertTrue(all(s["status"] == "pending" for s in self.task(task_id)["plan"]))

    def test_a_short_plan_is_one_page(self) -> None:
        task, _ = self.flows.start("save", [write_step("C:/x/a.txt")], origin="spoken")
        pages = workflow.approval_pages(task)
        self.assertEqual(len(pages), 1)
        self.assertNotIn("part", pages[0])
        self.assertIn("file_path=C:/x/a.txt", pages[0])


# ── finding 5: Resume and a restart say what really happens ──────────────────


class ResumeTests(Base):
    def test_resume_says_the_assistant_must_continue_it(self) -> None:
        async def go() -> str:
            task, _ = self.flows.start("two", [LOOK, READ], origin="spoken")
            self.runner.pause(task["id"])
            return task["id"], self.runner.resume(task["id"])

        task_id, said = self.run_async(go())
        self.assertIn("resumed", said)
        self.assertIn(f"workflow_next with id {task_id}", said)

    def test_after_a_restart_the_plan_question_does_not_pretend_a_banner(self) -> None:
        with mock.patch.object(Workflows, "_ask_soon", lambda self, task_id: None):
            task, _ = self.flows.start("save", [write_step(str(self.dir / "a.txt"))], origin="spoken")
        TaskRunner(self.store, agents=lambda: {}, notify=lambda *a, **k: None).recover()
        self.assertIn("no question is showing", self.task(task["id"])["question"])
        held = FakeApprovals(hold=True)
        fresh = Workflows(self.runner, approvals=held, verify=lambda step, output: None)

        async def go() -> None:
            waiting = asyncio.ensure_future(fresh.next(task["id"], origin="spoken"))
            await asyncio.sleep(0.02)
            self.assertEqual(len(held.asked), 1, "asked again on screen")
            self.assertIn("Approve the plan on screen", self.task(task["id"])["question"])
            waiting.cancel()

        self.run_async(go())


if __name__ == "__main__":
    unittest.main()

"""Wave C task engine: lifecycle table, plan/evidence, pause/resume/priority/deadline,
recovery of irreversible steps, specialised agents with allow-lists, guards, app commands.

Run from the repo root:
    voice-runtime/venv/Scripts/python.exe -m unittest discover -s jarvis-voice/tests -t jarvis-voice -p "test_tasks*.py"
"""

from __future__ import annotations

import asyncio
import os
import sys
import unittest
from datetime import datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from jarvis_voice.tasks import guard, store as store_mod  # noqa: E402
from jarvis_voice.tasks.agents import load_agents, parse_agent, shipped_dir  # noqa: E402
from jarvis_voice.tasks.runner import Route, RoundResult, TaskError, _IN_TASK  # noqa: E402
from jarvis_voice.tasks.store import TransitionError  # noqa: E402
from jarvis_voice.tasks.tools import app_command, handlers, task_agent_handlers  # noqa: E402

from tests.test_tasks import AGENT_MD, Base, agent_def  # noqa: E402

WORKSPACE_MD = """---
name: coder
description: Reads code.
tools: Read, Grep, Glob
workspace: read
tool_calls: 5
---
Read the code.
"""


def text_of(reply) -> str:
    return reply["content"][0]["text"]


def iso(seconds_from_now: float) -> str:
    return (datetime.now() + timedelta(seconds=seconds_from_now)).isoformat(timespec="seconds")


class LifecycleStoreTests(Base):
    def test_transition_table(self) -> None:
        task = self.store.create("tester", "g", 5, 3)
        with self.assertRaises(TransitionError):
            self.store.update(task["id"], status="done")  # queued -> done skips running
        self.assertEqual(self.store.load(task["id"])["status"], "queued")  # nothing saved
        self.store.update(task["id"], status="running")
        self.store.update(task["id"], status="paused")
        self.store.update(task["id"], status="queued")
        self.store.update(task["id"], status="running")
        self.store.update(task["id"], status="needs_input")
        self.store.update(task["id"], status="queued")
        self.store.update(task["id"], status="running")
        self.store.update(task["id"], status="done")
        for target in ("queued", "running", "paused", "failed", "cancelled"):
            with self.subTest(target), self.assertRaises(TransitionError):
                self.store.update(task["id"], status=target)
        self.store.update(task["id"], result="same status is fine")  # no status change

    def test_final_states_are_final(self) -> None:
        for final in store_mod.FINAL_STATUSES:
            self.assertEqual(store_mod.TRANSITIONS[final], ())
        task = self.store.create("tester", "g", 5, 3)
        self.store.update(task["id"], status="cancelled")
        with self.assertRaises(TransitionError):
            self.store.update(task["id"], status="queued")

    def test_new_record_fields(self) -> None:
        task = self.store.create("tester", "g", 5, 3, priority="HIGH", deadline="2030-01-01T10:00")
        for key in ("plan", "evidence", "priority", "deadline", "tool_calls", "question"):
            self.assertIn(key, task)
        self.assertEqual(task["priority"], "high")
        self.assertEqual(self.store.create("tester", "g", 5, 3, priority="urgent")["priority"], "normal")

    def test_plan_steps_and_evidence(self) -> None:
        task = self.store.create("tester", "g", 5, 3)
        task["plan"] = store_mod.make_plan(["look", {"text": "send it", "irreversible": True}])
        self.assertEqual([s["id"] for s in task["plan"]], [1, 2])
        self.assertTrue(task["plan"][1]["irreversible"])
        step = store_mod.set_step(task, 1, "started")
        self.assertIsNotNone(step["started_at"])
        self.assertIsNone(step["ended_at"])
        step = store_mod.set_step(task, 1, "done", "ok")
        self.assertIsNotNone(step["ended_at"])
        for bad in ((9, "done"), (1, "weird"), (1, "needs_verify"), ("x", "done")):
            with self.subTest(bad), self.assertRaises(ValueError):
                store_mod.set_step(task, *bad)
        store_mod.add_evidence(task, "url", "https://example.com", "price page")
        store_mod.add_evidence(task, "file", "files/notes.md")
        self.assertEqual(task["evidence"][0], {"kind": "url", "ref": "https://example.com", "note": "price page"})
        for bad in (("link", "x"), ("url", "ftp://x"), ("note", "")):
            with self.subTest(bad), self.assertRaises(ValueError):
                store_mod.add_evidence(task, *bad)
        with self.assertRaises(ValueError):
            store_mod.make_plan([])
        with self.assertRaises(ValueError):
            store_mod.make_plan(["x"] * (store_mod.MAX_STEPS + 1))

    def test_recovery_marks_irreversible_started_step(self) -> None:
        task = self.store.create("tester", "g", 5, 3)
        plan = store_mod.make_plan([{"text": "book the slot", "irreversible": True}, "read reviews", "write up"])
        store_mod.set_step({"plan": plan}, 1, "started")
        store_mod.set_step({"plan": plan}, 2, "started")
        self.store.update(task["id"], status="running", attempts=1, plan=plan)
        self.assertEqual(self.store.requeue_interrupted(), [task["id"]])
        after = self.store.load(task["id"])
        self.assertEqual(after["status"], "queued")
        self.assertEqual([s["status"] for s in after["plan"]], ["needs_verify", "started", "pending"])
        self.assertEqual(len(after["notes"]), 1)
        self.assertIn("check whether it already happened", after["notes"][0]["text"])
        self.assertIn("book the slot", after["notes"][0]["text"])
        self.assertTrue(after["notes"][0]["system"])


class TaskAgentToolTests(Base):
    def test_handlers(self) -> None:
        task = self.store.create("tester", "g", 5, 3)
        calls = task_agent_handlers(self.store, task["id"])

        async def go():
            self.assertTrue((await calls["set_plan"]({"steps": []})).get("is_error"))
            ok = await calls["set_plan"]({"steps": [{"text": "a"}, {"text": "b", "irreversible": True}]})
            self.assertIn("2 steps", text_of(ok))
            self.assertIn("started", text_of(await calls["update_step"]({"id": 2, "status": "started"})))
            self.assertTrue((await calls["update_step"]({"id": 5, "status": "done"})).get("is_error"))
            # An open irreversible step blocks replacing the plan.
            self.assertTrue((await calls["set_plan"]({"steps": ["c"]})).get("is_error"))
            await calls["update_step"]({"id": 2, "status": "done"})
            self.assertIn("Evidence saved", text_of(await calls["add_evidence"]({"kind": "url", "ref": "https://a.example/x"})))
            self.assertTrue((await calls["add_evidence"]({"kind": "url", "ref": "not a link"})).get("is_error"))
            self.assertTrue((await calls["ask_user"]({})).get("is_error"))
            await calls["ask_user"]({"question": "Which city?"})

        self.run_async(go())
        saved = self.store.load(task["id"])
        self.assertEqual([s["status"] for s in saved["plan"]], ["pending", "done"])
        self.assertEqual(len(saved["evidence"]), 1)
        self.assertEqual(saved["question"], "Which city?")


class LifecycleRunnerTests(Base):
    def setUp(self) -> None:
        super().setUp()
        self.wall = [datetime.now().timestamp()]

    def make(self, **kwargs):
        runner = self.runner(**kwargs)
        runner.wall = lambda: self.wall[0]
        return runner

    def test_every_status_change_emits_one_compact_event(self) -> None:
        self.factory.on_round = lambda i, s: RoundResult(finished=True, result="ok")

        async def go():
            runner = self.make()
            task = runner.start("tester", "x")
            runner.set_route(Route("m", {}))
            await runner.wait_idle()
            return task["id"]

        task_id = self.run_async(go())
        statuses = [fields["status"] for event, fields in self.events if event == "task"]
        self.assertEqual(statuses[0], "queued")
        self.assertIn("running", statuses)
        self.assertEqual(statuses[-1], "done")
        last = self.events[-1][1]["task"]
        self.assertEqual(last["id"], task_id)
        for key in ("status", "goal", "steps", "priority", "reason", "rounds"):
            self.assertIn(key, last)
        # No duplicate event for one change: consecutive "done" appears once.
        self.assertEqual(statuses.count("done"), 1)

    def test_priority_orders_the_queue(self) -> None:
        order: list[str] = []

        def on_round(index, session):
            order.append(session.spec.task_id)
            return RoundResult(finished=True, result="ok")

        self.factory.on_round = on_round

        async def go():
            runner = self.make(max_concurrent=1)
            low = runner.start("tester", "low one", priority="low")["id"]
            normal = runner.start("tester", "normal one")["id"]
            high = runner.start("tester", "high one", priority="high")["id"]
            runner.set_route(Route("m", {}))
            await runner.wait_idle()
            return [high, normal, low]

        self.assertEqual(order, self.run_async(go()))

    def test_bad_priority_and_past_deadline_refused(self) -> None:
        runner = self.make()
        with self.assertRaisesRegex(TaskError, "Priority"):
            runner.start("tester", "x", priority="urgent")
        with self.assertRaisesRegex(TaskError, "past"):
            runner.start("tester", "x", deadline=iso(-60))
        with self.assertRaisesRegex(TaskError, "ISO"):
            runner.start("tester", "x", deadline="tomorrow-ish")

    def test_deadline_passes_while_running(self) -> None:
        def on_round(index, session):
            self.wall[0] += 40  # each round takes 40 s of wall time
            return None

        self.factory.on_round = on_round

        async def go():
            runner = self.make()
            runner.set_route(Route("m", {}))
            task = runner.start("tester", "slow", deadline=iso(100))
            await runner.wait_idle()
            return task["id"]

        task = self.store.load(self.run_async(go()))
        self.assertEqual(task["status"], "failed")
        self.assertEqual(task["stop_reason"], "deadline_passed")
        self.assertEqual(task["rounds_done"], 3)  # 40, 80, 120 s -> past 100 s

    def test_queued_task_past_deadline_fails_at_kick(self) -> None:
        async def go():
            runner = self.make()
            task = runner.start("tester", "x", deadline=iso(30))
            self.wall[0] += 3600
            runner.set_route(Route("m", {}))
            await runner.wait_idle()
            return task["id"]

        task = self.store.load(self.run_async(go()))
        self.assertEqual((task["status"], task["stop_reason"]), ("failed", "deadline_passed"))
        self.assertEqual(self.factory.prompts, [])

    def test_pause_after_round_then_resume_from_checkpoint(self) -> None:
        holder = {}

        def on_round(index, session):
            if index == 1:
                holder["reply"] = holder["runner"].pause(session.spec.task_id)
            if index == 2:
                return RoundResult(finished=True, result="final", session_id=session.spec.session_id)
            return RoundResult(text=f"progress {index}", session_id=session.spec.session_id)

        self.factory.on_round = on_round

        async def go():
            runner = holder["runner"] = self.make()
            runner.set_route(Route("m", {}))
            task = runner.start("tester", "x")
            await runner.wait_idle()
            paused = self.store.load(task["id"])
            self.assertEqual(paused["status"], "paused")
            self.assertEqual(paused["rounds_done"], 1)
            self.factory.saved_ids.add(paused["session_id"])  # the checkpoint: the saved SDK session
            self.assertIn("resumed", runner.resume(task["id"]))
            await runner.wait_idle()
            return task["id"]

        task = self.store.load(self.run_async(go()))
        self.assertIn("pause after", holder["reply"])
        self.assertEqual(task["status"], "done")
        self.assertEqual(task["rounds_done"], 2)
        self.assertEqual([s.resume for s in self.factory.specs], [False, True])
        self.assertEqual(self.factory.specs[1].session_id, self.factory.specs[0].session_id)
        self.assertIn("paused", self.factory.prompts[1])

    def test_pause_queued_task_and_resume(self) -> None:
        self.factory.on_round = lambda i, s: RoundResult(finished=True, result="ok")

        async def go():
            runner = self.make()
            task = runner.start("tester", "x")
            self.assertIn("paused", runner.pause(task["id"]))
            runner.set_route(Route("m", {}))
            await runner.wait_idle()
            self.assertEqual(self.store.load(task["id"])["status"], "paused")
            self.assertEqual(self.factory.prompts, [])
            runner.resume(task["id"])
            await runner.wait_idle()
            return task["id"]

        self.assertEqual(self.store.load(self.run_async(go()))["status"], "done")

    def test_ask_user_needs_input_then_answer(self) -> None:
        async def on_round_async(index, session):
            if index == 1:
                await task_agent_handlers(session.spec.store, session.spec.task_id)["ask_user"]({"question": "Which city?"})
                return RoundResult(text="need a city", session_id=session.spec.session_id)
            return RoundResult(finished=True, result="done")

        self.factory.on_round = on_round_async

        async def go():
            runner = self.make()
            runner.set_route(Route("m", {}))
            task = runner.start("tester", "find a venue")
            await runner.wait_idle()
            waiting = self.store.load(task["id"])
            self.assertEqual(waiting["status"], "needs_input")
            self.assertIn("Which city?", runner.status(task["id"]))
            self.assertIn("continues", runner.steer(task["id"], "Dhaka"))
            await runner.wait_idle()
            return task["id"]

        task = self.store.load(self.run_async(go()))
        self.assertEqual(task["status"], "done")
        self.assertEqual(task["question"], "")
        self.assertIn("Dhaka", self.factory.prompts[1])
        self.assertIn("Which city?", self.factory.prompts[1])

    def test_recovery_prompt_tells_agent_to_verify(self) -> None:
        task = self.store.create("tester", "resume me", 30, 10)
        plan = store_mod.make_plan([{"text": "submit the form", "irreversible": True}, "summarise"])
        store_mod.set_step({"plan": plan}, 1, "started")
        self.store.update(task["id"], status="running", attempts=1, rounds_done=1, session_id="gone", plan=plan)
        self.factory.on_round = lambda i, s: RoundResult(finished=True, result="ok")

        async def go():
            runner = self.make()
            runner.recover()
            runner.set_route(Route("m", {}))
            await runner.wait_idle()

        self.run_async(go())
        first = self.factory.prompts[0]
        self.assertIn("submit the form", first)
        self.assertIn("do not run it again blindly", first)
        self.assertIn("[needs_verify]", first)  # the plan is shown with the step's state
        self.assertEqual(self.store.load(task["id"])["plan"][0]["status"], "needs_verify")

    def test_error_retry_also_flags_irreversible_step(self) -> None:
        async def on_round(index, session):
            if index == 1:
                calls = task_agent_handlers(session.spec.store, session.spec.task_id)
                await calls["set_plan"]({"steps": [{"text": "pay the bill", "irreversible": True}]})
                await calls["update_step"]({"id": 1, "status": "started"})
                return RoundResult(error="overloaded")
            return RoundResult(finished=True, result="ok")

        self.factory.on_round = on_round

        async def go():
            runner = self.make()
            runner.set_route(Route("m", {}))
            task = runner.start("tester", "x")
            await runner.wait_idle()
            self.assertEqual(self.store.load(task["id"])["plan"][0]["status"], "needs_verify")
            self.now[0] += 60
            runner.kick()
            await runner.wait_idle()
            return task["id"]

        self.run_async(go())
        self.assertIn("pay the bill", self.factory.prompts[1])

    def test_cancel(self) -> None:
        runner = self.make()
        task = runner.start("tester", "x")
        self.assertIn("cancelled", runner.cancel(task["id"]))
        self.assertEqual(self.store.load(task["id"])["status"], "cancelled")
        self.assertIn("already", runner.cancel(task["id"]))
        self.assertIn("cancelled", runner.pause(task["id"]))


class AgentAllowListTests(Base):
    def test_shipped_specialists(self) -> None:
        agents, errors = load_agents(shipped=shipped_dir(), user=self.root / "none")
        self.assertEqual(errors, [])
        for name in ("general", "researcher", "coding-readonly", "planning", "memory", "security-review"):
            self.assertIn(name, agents)
        coder = agents["coding-readonly"]
        self.assertEqual(set(coder.tools), {"Read", "Grep", "Glob"})
        self.assertTrue(coder.workspace)
        self.assertNotIn("write_file", coder.task_tools())
        self.assertEqual(set(agents["security-review"].tools), {"Read", "Grep", "Glob"})
        self.assertNotIn("WebFetch", agents["memory"].tools)
        self.assertIn("write_file", agents["general"].task_tools())

    def test_guard_enforces_allow_list(self) -> None:
        agents, _ = load_agents(shipped=shipped_dir(), user=self.root / "none")
        coder = agents["coding-readonly"]
        folder = self.root
        for name in ("WebSearch", "WebFetch", "Bash", "Write", "Edit", f"{guard.TASK_PREFIX}write_file"):
            with self.subTest(name):
                self.assertFalse(guard.check(name, {"url": "https://example.com"}, folder, coder.tools)[0])
        for name in ("set_plan", "update_step", "add_evidence", "ask_user", "finish_task"):
            self.assertTrue(guard.check(f"{guard.TASK_PREFIX}{name}", {}, folder, coder.tools)[0])
        self.assertTrue(coder.allows("Read"))
        self.assertFalse(coder.allows("WebSearch"))
        self.assertEqual(coder.sdk_tools(), ["Read", "Grep", "Glob"])

    def test_bad_front_matter(self) -> None:
        with self.assertRaises(Exception):
            parse_agent(WORKSPACE_MD.replace("workspace: read", "workspace: write"))
        with self.assertRaises(Exception):
            parse_agent(WORKSPACE_MD.replace("tool_calls: 5", "tool_calls: 0"))

    def test_workspace_reads(self) -> None:
        project = self.root / "project"
        (project / "src").mkdir(parents=True)
        (project / "src" / "app.py").write_text("print(1)", encoding="utf-8")
        (project / ".env").write_text("KEY=1", encoding="utf-8")
        folder = self.root / "tasks" / "t-00000001"
        folder.mkdir(parents=True)
        allowed = ("Read", "Grep", "Glob")
        ws = str(project)
        self.assertTrue(guard.check("Read", {"file_path": str(project / "src" / "app.py")}, folder, allowed, ws)[0])
        self.assertFalse(guard.check("Read", {"file_path": str(project / "src" / "app.py")}, folder, allowed)[0])  # no workspace
        self.assertFalse(guard.check("Read", {"file_path": str(project / ".env")}, folder, allowed, ws)[0])
        self.assertFalse(guard.check("Read", {"file_path": str(self.root / "other.txt")}, folder, allowed, ws)[0])
        self.assertTrue(guard.check("Grep", {"pattern": "x", "path": ws}, folder, allowed, ws)[0])
        self.assertEqual(guard.workspace_ok("relative/path")[0], "")
        self.assertEqual(guard.workspace_ok(str(self.root / "missing"))[0], "")
        self.assertEqual(guard.workspace_ok(os.path.expanduser("~"))[0], "")
        self.assertTrue(guard.workspace_ok(ws)[0])

    def test_start_checks_workspace(self) -> None:
        self.agents = {"tester": agent_def(), "coder": parse_agent(WORKSPACE_MD)}
        runner = self.runner()
        with self.assertRaisesRegex(TaskError, "needs a workspace"):
            runner.start("coder", "explain")
        with self.assertRaisesRegex(TaskError, "cannot read a workspace"):
            runner.start("tester", "x", workspace=str(self.root))
        project = self.root / "proj"
        project.mkdir()
        task = runner.start("coder", "explain", workspace=str(project))
        self.assertEqual(Path(task["workspace"]), project.resolve())
        self.assertEqual(task["tool_budget"], 5)


class GuardLimitTests(Base):
    def test_tool_call_cap(self) -> None:
        self.factory.on_round = lambda i, s: RoundResult(text="busy", tools=["WebSearch"] * 3)
        self.agents = {"tester": parse_agent(AGENT_MD.format(rounds=20).replace("rounds: 20", "rounds: 20\ntool_calls: 7"))}

        async def go():
            runner = self.runner()
            runner.set_route(Route("m", {}))
            task = runner.start("tester", "x")
            await runner.wait_idle()
            return task["id"]

        task = self.store.load(self.run_async(go()))
        self.assertEqual((task["status"], task["stop_reason"]), ("stopped", "budget_tool_calls"))
        self.assertEqual(task["tool_calls"], 9)  # 3 rounds: 3, 6, 9 >= 7
        self.assertEqual(self.factory.specs[0].tool_calls_left, 7)

    def test_session_hook_denies_past_tool_cap(self) -> None:
        from jarvis_voice.tasks.runner import SdkSession, SessionSpec

        agent = agent_def()
        folder = self.root / "tasks" / "t-00000002"
        spec = SessionSpec("t-00000002", agent, Route("m", {}), folder, folder / "files", "p", "s", False, tool_calls_left=2)
        session = SdkSession(spec)

        def decide(name):
            out = self.run_async(session._guard_hook({"tool_name": name, "tool_input": {"query": "x"}}, None, None))
            return out["hookSpecificOutput"]["permissionDecision"]

        self.assertEqual([decide("WebSearch") for _ in range(3)], ["allow", "allow", "deny"])
        self.assertEqual(decide(f"{guard.TASK_PREFIX}finish_task"), "allow")  # finishing is always possible
        self.assertEqual(decide("WebFetch"), "deny")  # not on this agent's list

    def test_max_open_tasks(self) -> None:
        runner = self.runner(max_open=2)
        runner.start("tester", "a")
        runner.start("tester", "b")
        with self.assertRaisesRegex(TaskError, "open tasks"):
            runner.start("tester", "c")

    def test_no_recursive_delegation(self) -> None:
        runner = self.runner()
        token = _IN_TASK.set("t-12345678")
        try:
            with self.assertRaisesRegex(TaskError, "recursive"):
                runner.start("tester", "nested")
            reply = self.run_async(handlers(runner)["start_task"]({"agent": "tester", "goal": "nested"}))
            self.assertTrue(reply.get("is_error"))
            self.assertIn("recursive", text_of(reply))
        finally:
            _IN_TASK.reset(token)
        self.assertEqual(self.store.all(), [])
        everything = ("Read", "Task", "Agent", "mcp__tasks__start_task")
        for name in ("Task", "Agent", "mcp__tasks__start_task", "mcp__tasks__steer_task"):
            allowed, reason = guard.check(name, {}, self.root, everything)
            self.assertFalse(allowed, name)
            self.assertIn("recursive", reason)

    def test_task_round_cannot_start_a_task(self) -> None:
        holder = {}

        def on_round(index, session):
            try:
                holder["runner"].start("tester", "nested")
                holder["nested"] = "started"
            except TaskError as error:
                holder["nested"] = str(error)
            return RoundResult(finished=True, result="ok")

        self.factory.on_round = on_round

        async def go():
            runner = holder["runner"] = self.runner()
            runner.set_route(Route("m", {}))
            runner.start("tester", "outer")
            await runner.wait_idle()

        self.run_async(go())
        self.assertIn("recursive", holder["nested"])
        self.assertEqual(len(self.store.all()), 1)


class AppCommandTests(Base):
    def test_commands(self) -> None:
        async def go():
            runner = self.runner()
            task_id = runner.start("tester", "compare phones")["id"]
            listing = app_command(runner, {"action": "list"})
            self.assertEqual(listing["tasks"][0]["id"], task_id)
            self.assertFalse(app_command(runner, {"action": "explode"})["ok"])
            self.assertFalse(app_command(runner, {"action": "pause", "id": "t-00000000"})["ok"])
            self.assertEqual(app_command(runner, {"action": "pause", "id": task_id})["task"]["status"], "paused")
            self.assertEqual(app_command(runner, {"action": "priority", "id": task_id, "priority": "high"})["task"]["priority"], "high")
            steer = app_command(runner, {"action": "steer", "id": task_id, "note": "only Samsung"})
            self.assertIn("Noted", steer["message"])
            self.assertEqual(app_command(runner, {"action": "resume", "id": task_id})["task"]["status"], "queued")
            got = app_command(runner, {"action": "get", "id": task_id})
            self.assertEqual(got["plan"], [])
            self.assertEqual(app_command(runner, {"action": "cancel", "id": task_id})["task"]["status"], "cancelled")

        self.run_async(go())


if __name__ == "__main__":
    unittest.main()

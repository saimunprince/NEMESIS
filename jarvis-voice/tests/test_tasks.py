"""Background tasks (jarvis_voice/tasks): store, agent definitions, guard, runner — with fakes, no network.

Run from jarvis-voice/:
    python -m unittest tests.test_tasks -v      (or: python -m pytest tests/test_tasks.py)
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from loguru import logger  # noqa: E402

from jarvis_voice.tasks import guard, store as store_mod  # noqa: E402
from jarvis_voice.tasks.agents import AgentError, load_agents, parse_agent, shipped_dir  # noqa: E402
from jarvis_voice.tasks.runner import ResumeLost, Route, RoundResult, TaskRunner  # noqa: E402
from jarvis_voice.tasks.store import TaskStore  # noqa: E402
from jarvis_voice.tasks.tools import handlers  # noqa: E402

logger.remove()
logger.add(sys.stderr, level="ERROR")

AGENT_MD = """---
name: tester
description: A test agent.
tools: WebSearch, Read
minutes: 10
rounds: {rounds}
---
Do the thing.
"""


def agent_def(rounds: int = 5):
    return parse_agent(AGENT_MD.format(rounds=rounds), "test")


class FakeSession:
    def __init__(self, factory: "FakeFactory", spec) -> None:
        self.factory = factory
        self.spec = spec
        self.closed = False

    async def start(self) -> None:
        if self.spec.resume and self.factory.resume_lost:
            raise ResumeLost("No conversation found with session ID x")

    async def run_round(self, prompt: str) -> RoundResult:
        self.factory.prompts.append(prompt)
        index = len(self.factory.prompts)
        hook = self.factory.on_round
        if hook is not None:
            out = hook(index, self)
            if asyncio.iscoroutine(out):
                out = await out
            if isinstance(out, RoundResult):
                return out
        return RoundResult(text=f"progress {index}", session_id=self.spec.session_id)

    async def interrupt(self) -> None:
        self.factory.interrupts += 1

    async def close(self) -> None:
        self.closed = True


class FakeFactory:
    def __init__(self) -> None:
        self.saved_ids: set[str] = set()
        self.resume_lost = False
        self.specs: list = []
        self.prompts: list[str] = []
        self.interrupts = 0
        self.on_round = None

    def saved(self, route, session_id: str) -> bool:
        return session_id in self.saved_ids

    def open(self, spec):
        self.specs.append(spec)
        return FakeSession(self, spec)


class Base(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.store = TaskStore(self.root / "tasks")
        self.factory = FakeFactory()
        self.now = [1000.0]
        self.agents = {"tester": agent_def()}

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def runner(self, **kwargs) -> TaskRunner:
        events: list = []
        self.events = events
        return TaskRunner(
            self.store, factory=self.factory, agents=lambda: self.agents, clock=lambda: self.now[0],
            notify=lambda event, **fields: events.append((event, fields)), **kwargs,
        )

    def run_async(self, coro):
        return asyncio.run(coro)


# ── Store ────────────────────────────────────────────────────────────────────


class StoreTests(Base):
    def test_round_trip(self) -> None:
        task = self.store.create("tester", "find things", 30, 10)
        loaded = self.store.load(task["id"])
        self.assertEqual(loaded, task)
        for key in ("id", "agent", "goal", "status", "created", "updated", "rounds_done", "budget", "attempts", "notes", "result", "session_id"):
            self.assertIn(key, loaded)
        self.assertEqual(loaded["status"], "queued")
        self.assertEqual(loaded["budget"], {"minutes": 30, "rounds": 10})
        self.store.update(task["id"], status="running", rounds_done=2)
        self.assertEqual(self.store.load(task["id"])["rounds_done"], 2)
        self.assertEqual([t["id"] for t in self.store.all()], [task["id"]])

    def test_minutes_clamped(self) -> None:
        self.assertEqual(self.store.create("tester", "g", 5000, 3)["budget"]["minutes"], 720)
        self.assertEqual(self.store.create("tester", "g", 0, 3)["budget"]["minutes"], 1)

    def test_bad_status_and_id_rejected(self) -> None:
        task = self.store.create("tester", "g", 5, 3)
        task["status"] = "weird"
        with self.assertRaises(ValueError):
            self.store.save(task)
        self.assertIsNone(self.store.load("../etc"))
        with self.assertRaises(ValueError):
            self.store.folder("..\\x")

    def test_atomic_write_keeps_old_file_on_failure(self) -> None:
        task = self.store.create("tester", "original goal", 5, 3)
        path = self.store.folder(task["id"]) / "task.json"
        before = path.read_text(encoding="utf-8")
        task["goal"] = "changed"
        with mock.patch.object(store_mod.os, "replace", side_effect=OSError("disk gone")):
            with self.assertRaises(OSError):
                self.store.save(task)
        self.assertEqual(path.read_text(encoding="utf-8"), before)
        leftovers = [p.name for p in path.parent.iterdir() if p.name.endswith(".tmp")]
        self.assertEqual(leftovers, [])

    def test_transcript_skips_torn_line(self) -> None:
        task = self.store.create("tester", "g", 5, 3)
        self.store.append_transcript(task["id"], {"kind": "round", "round": 1, "text": "a"})
        with open(self.store.folder(task["id"]) / "transcript.jsonl", "a", encoding="utf-8") as handle:
            handle.write('{"kind": "round", "rou')  # crash mid-append
        entries = self.store.transcript(task["id"])
        self.assertEqual([e["round"] for e in entries], [1])

    def test_requeue_interrupted(self) -> None:
        a = self.store.create("tester", "a", 5, 3)
        b = self.store.create("tester", "b", 5, 3)
        c = self.store.create("tester", "c", 5, 3)
        self.store.update(a["id"], status="running", attempts=1)
        self.store.update(b["id"], status="running", attempts=3)
        self.store.update(c["id"], status="running")  # queued -> done is not a legal move (Wave C lifecycle)
        self.store.update(c["id"], status="done")
        moved = self.store.requeue_interrupted()
        self.assertEqual(sorted(moved), sorted([a["id"], b["id"]]))
        self.assertEqual(self.store.load(a["id"])["status"], "queued")
        self.assertEqual(self.store.load(b["id"])["status"], "failed")
        self.assertEqual(self.store.load(c["id"])["status"], "done")


# ── Agent definitions ────────────────────────────────────────────────────────


class AgentTests(Base):
    def test_parse(self) -> None:
        agent = agent_def(7)
        self.assertEqual((agent.name, agent.tools, agent.minutes, agent.rounds), ("tester", ("WebSearch", "Read"), 10, 7))
        self.assertEqual(agent.instructions, "Do the thing.")

    def test_unknown_tool_rejected(self) -> None:
        with self.assertRaisesRegex(AgentError, "unknown tool"):
            parse_agent(AGENT_MD.format(rounds=3).replace("WebSearch, Read", "WebSearch, Bash"))
        with self.assertRaisesRegex(AgentError, "unknown tool"):
            parse_agent(AGENT_MD.format(rounds=3).replace("WebSearch, Read", "[Write]"))

    def test_strict_parsing(self) -> None:
        base = AGENT_MD.format(rounds=3)
        bad = {
            "unknown key": base.replace("minutes: 10", "mode: wild"),
            "no front-matter": base.replace("---\n", "", 1),
            "not closed": "---\nname: x\n",
            "bad number": base.replace("minutes: 10", "minutes: ten"),
            "out of range": base.replace("minutes: 10", "minutes: 9999"),
            "missing description": base.replace("description: A test agent.\n", ""),
            "bad name": base.replace("name: tester", "name: Tester!"),
            "empty body": base.replace("Do the thing.\n", ""),
            "duplicate key": base.replace("minutes: 10", "minutes: 10\nminutes: 11"),
        }
        for label, text in bad.items():
            with self.subTest(label), self.assertRaises(AgentError):
                parse_agent(text)

    def test_shipped_agents_parse(self) -> None:
        agents, errors = load_agents(shipped=shipped_dir(), user=self.root / "none")
        self.assertEqual(errors, [])
        self.assertIn("general", agents)
        self.assertIn("researcher", agents)

    def test_user_override_and_bad_file(self) -> None:
        shipped, user = self.root / "shipped", self.root / "user"
        shipped.mkdir()
        user.mkdir()
        (shipped / "tester.md").write_text(AGENT_MD.format(rounds=3), encoding="utf-8")
        (shipped / "other.md").write_text(AGENT_MD.format(rounds=3).replace("name: tester", "name: other"), encoding="utf-8")
        (user / "mine.md").write_text(AGENT_MD.format(rounds=9).replace("Do the thing.", "My way."), encoding="utf-8")
        (user / "broken.md").write_text(AGENT_MD.format(rounds=3).replace("name: tester", "name: other").replace("Read", "PowerShell"), encoding="utf-8")
        agents, errors = load_agents(shipped=shipped, user=user)
        self.assertEqual(agents["tester"].rounds, 9)
        self.assertEqual(agents["tester"].instructions, "My way.")
        self.assertEqual(agents["other"].rounds, 3)  # the broken user file did not replace it
        self.assertEqual(len(errors), 1)
        self.assertIn("broken.md", errors[0])


# ── Guard ────────────────────────────────────────────────────────────────────


class GuardTests(Base):
    def test_file_tools_confined(self) -> None:
        folder = self.root / "tasks" / "t-00000001"
        folder.mkdir(parents=True)
        allowed = ("Read", "Glob", "Grep", "WebFetch", "WebSearch")
        self.assertTrue(guard.check("Read", {"file_path": str(folder / "files" / "a.md")}, folder, allowed)[0])
        self.assertTrue(guard.check("Read", {"file_path": "files/a.md"}, folder, allowed)[0])
        self.assertFalse(guard.check("Read", {"file_path": str(self.root / "secret.txt")}, folder, allowed)[0])
        self.assertFalse(guard.check("Read", {"file_path": "../../secret.txt"}, folder, allowed)[0])
        self.assertFalse(guard.check("Read", {}, folder, allowed)[0])
        self.assertTrue(guard.check("Glob", {"pattern": "**/*.md"}, folder, allowed)[0])
        self.assertFalse(guard.check("Glob", {"pattern": "../**/*"}, folder, allowed)[0])
        self.assertFalse(guard.check("Glob", {"pattern": "C:/Users/**"}, folder, allowed)[0])
        self.assertFalse(guard.check("Grep", {"pattern": "x", "path": os.path.expanduser("~")}, folder, allowed)[0])
        self.assertTrue(guard.check("Grep", {"pattern": "x"}, folder, allowed)[0])

    def test_no_shell_or_writes(self) -> None:
        folder = self.root
        everything = ("Read", "Bash", "PowerShell", "Write", "Edit")
        for name in ("Bash", "PowerShell", "Write", "Edit", "mcp__jarvis__open_app", "Task"):
            with self.subTest(name):
                self.assertFalse(guard.check(name, {}, folder, everything)[0])
        self.assertFalse(guard.check("WebSearch", {"query": "x"}, folder, ("Read",))[0])  # not in this agent's list
        self.assertTrue(guard.check(guard.TASK_TOOLS[0], {"name": "a.md"}, folder, ("Read",))[0])

    def test_web_fetch_public_only(self) -> None:
        allowed = ("WebFetch",)
        for url, ok in [
            ("https://example.com/page", True), ("http://localhost:8080", False), ("http://127.0.0.1/", False),
            ("http://192.168.1.1/admin", False), ("http://[::1]/", False), ("file:///C:/x", False),
            ("http://intranet/", False), ("http://169.254.169.254/latest", False), ("http://printer.local/", False),
        ]:
            with self.subTest(url):
                self.assertEqual(guard.check("WebFetch", {"url": url}, self.root, allowed)[0], ok)

    def test_safe_file_name(self) -> None:
        self.assertEqual(guard.safe_file_name("notes.md"), "notes.md")
        for bad in ("../x.md", "a/b.md", "C:x", ".hidden", "CON.txt", "", "x" * 200, "a.md."):
            with self.subTest(bad):
                self.assertIsNone(guard.safe_file_name(bad))


# ── Runner ───────────────────────────────────────────────────────────────────


class RunnerTests(Base):
    def test_finishes_and_writes_result(self) -> None:
        def on_round(index, session):
            if index == 2:
                return RoundResult(text="all done", finished=True, result="The answer.", session_id=session.spec.session_id)
            return None

        self.factory.on_round = on_round

        async def go():
            runner = self.runner()
            runner.set_route(Route("model-x", {}))
            task = runner.start("tester", "find the answer")
            await runner.wait_idle()
            return task["id"]

        task_id = self.run_async(go())
        task = self.store.load(task_id)
        self.assertEqual(task["status"], "done")
        self.assertEqual(task["result"], "The answer.")
        self.assertEqual(task["rounds_done"], 2)
        self.assertEqual(task["attempts"], 1)
        self.assertTrue(task["session_id"])
        self.assertEqual(len(self.store.transcript(task_id)), 2)  # persisted every round
        self.assertIn("The answer.", (self.store.folder(task_id) / "result.md").read_text(encoding="utf-8"))
        self.assertIn("find the answer", self.factory.specs[0].system_prompt)
        self.assertEqual(self.events[-1][1]["status"], "done")

    def test_waits_for_route(self) -> None:
        async def go():
            runner = self.runner()
            task = runner.start("tester", "x")
            await asyncio.sleep(0)
            self.assertEqual(self.store.load(task["id"])["status"], "queued")
            self.assertIn("connected", runner.status())
            runner.set_route(Route("m", {}))
            self.factory.on_round = lambda i, s: RoundResult(finished=True, result="ok")
            await runner.wait_idle()
            return task["id"]

        self.assertEqual(self.store.load(self.run_async(go()))["status"], "done")

    def test_budget_rounds_stop(self) -> None:
        self.agents = {"tester": agent_def(rounds=3)}

        async def go():
            runner = self.runner()
            runner.set_route(Route("m", {}))
            task = runner.start("tester", "never ends")
            await runner.wait_idle()
            return task["id"]

        task = self.store.load(self.run_async(go()))
        self.assertEqual(task["status"], "stopped")
        self.assertEqual(task["stop_reason"], "budget_rounds")
        self.assertEqual(task["rounds_done"], 3)
        self.assertIn("last round", self.factory.prompts[-1])
        self.assertEqual(task["result"], "progress 3")

    def test_budget_minutes_stop(self) -> None:
        def on_round(index, session):
            self.now[0] += 25  # each round takes 25 s
            return None

        self.factory.on_round = on_round

        async def go():
            runner = self.runner()
            runner.set_route(Route("m", {}))
            task = runner.start("tester", "slow", minutes=1)
            await runner.wait_idle()
            return task["id"]

        task = self.store.load(self.run_async(go()))
        self.assertEqual(task["status"], "stopped")
        self.assertEqual(task["stop_reason"], "budget_minutes")
        self.assertEqual(task["rounds_done"], 3)  # 25, 50, 75 s -> over 60 s

    def test_steering_note_next_round(self) -> None:
        holder = {}

        def on_round(index, session):
            if index == 1:
                holder["reply"] = holder["runner"].steer(session.spec.task_id, "Focus on prices in Bangladesh.")
            if index == 3:
                return RoundResult(finished=True, result="done")
            return None

        self.factory.on_round = on_round

        async def go():
            runner = holder["runner"] = self.runner()
            runner.set_route(Route("m", {}))
            task = runner.start("tester", "laptops")
            await runner.wait_idle()
            return task["id"]

        task = self.store.load(self.run_async(go()))
        self.assertIn("Noted", holder["reply"])
        self.assertNotIn("Bangladesh", self.factory.prompts[0])
        self.assertIn("Focus on prices in Bangladesh.", self.factory.prompts[1])
        self.assertNotIn("Bangladesh", self.factory.prompts[2])  # given once
        self.assertTrue(task["notes"][0]["delivered"])

    def test_stop_mid_round(self) -> None:
        holder = {}

        async def on_round(index, session):
            if index == 2:
                holder["reply"] = holder["runner"].stop(session.spec.task_id)
                await asyncio.sleep(0)
            return None

        self.factory.on_round = on_round

        async def go():
            runner = holder["runner"] = self.runner()
            runner.set_route(Route("m", {}))
            task = runner.start("tester", "x")
            await runner.wait_idle()
            return task["id"]

        task = self.store.load(self.run_async(go()))
        self.assertEqual(task["status"], "stopped")
        self.assertEqual(task["stop_reason"], "user")
        self.assertEqual(len(self.factory.prompts), 2)
        self.assertGreaterEqual(self.factory.interrupts, 1)

    def test_finish_early(self) -> None:
        holder = {}

        def on_round(index, session):
            if index == 1:
                holder["reply"] = holder["runner"].stop(session.spec.task_id, wrap_up=True)
            return None

        self.factory.on_round = on_round

        async def go():
            runner = holder["runner"] = self.runner()
            runner.set_route(Route("m", {}))
            task = runner.start("tester", "x")
            await runner.wait_idle()
            return task["id"]

        task = self.store.load(self.run_async(go()))
        self.assertIn("wrap up", holder["reply"])
        self.assertIn("finish early", self.factory.prompts[1])
        self.assertEqual(task["status"], "done")
        self.assertEqual(task["stop_reason"], "finished_early")
        self.assertEqual(task["result"], "progress 2")

    def test_max_two_concurrent(self) -> None:
        state = {"live": 0, "peak": 0}

        async def on_round(index, session):
            state["live"] += 1
            state["peak"] = max(state["peak"], state["live"])
            await asyncio.sleep(0.01)
            state["live"] -= 1
            return RoundResult(finished=True, result="ok")

        self.factory.on_round = on_round

        async def go():
            runner = self.runner()
            ids = [runner.start("tester", f"job {n}")["id"] for n in range(4)]
            runner.set_route(Route("m", {}))
            self.assertEqual(len(runner._running), 2)
            await runner.wait_idle()
            return ids

        ids = self.run_async(go())
        self.assertEqual(state["peak"], 2)
        self.assertTrue(all(self.store.load(i)["status"] == "done" for i in ids))

    def test_error_requeues_then_fails(self) -> None:
        self.factory.on_round = lambda i, s: RoundResult(error="overloaded")

        async def go():
            runner = self.runner()
            runner.set_route(Route("m", {}))
            task = runner.start("tester", "x")
            for _ in range(3):
                await runner.wait_idle()
                self.now[0] += 60  # past the retry wait
                runner.kick()
            await runner.wait_idle()
            return task["id"]

        task = self.store.load(self.run_async(go()))
        self.assertEqual(task["status"], "failed")
        self.assertEqual(task["attempts"], 3)

    def _interrupted_task(self, session_id: str) -> str:
        task = self.store.create("tester", "resume me", 30, 10)
        self.store.update(task["id"], status="running", attempts=1, rounds_done=2, session_id=session_id, elapsed=120.0)
        self.store.append_transcript(task["id"], {"kind": "round", "round": 1, "text": "found three shops"})
        self.store.append_transcript(task["id"], {"kind": "round", "round": 2, "text": "compared two prices"})
        return task["id"]

    def test_restart_resumes_saved_session(self) -> None:
        task_id = self._interrupted_task("sess-1")
        self.factory.saved_ids.add("sess-1")
        self.factory.on_round = lambda i, s: RoundResult(finished=True, result="final", session_id="sess-1")

        async def go():
            runner = self.runner()
            self.assertEqual(runner.recover(), [task_id])  # engine start
            self.assertEqual(self.store.load(task_id)["status"], "queued")
            runner.set_route(Route("m", {}))
            await runner.wait_idle()

        self.run_async(go())
        task = self.store.load(task_id)
        self.assertEqual(task["status"], "done")
        self.assertEqual(task["attempts"], 2)
        self.assertEqual(task["rounds_done"], 3)  # continued from its last round
        spec = self.factory.specs[0]
        self.assertTrue(spec.resume)
        self.assertEqual(spec.session_id, "sess-1")
        self.assertIn("restarted", self.factory.prompts[0])

    def test_restart_without_session_uses_summary(self) -> None:
        task_id = self._interrupted_task("gone")
        self.factory.on_round = lambda i, s: RoundResult(finished=True, result="final")

        async def go():
            runner = self.runner()
            runner.recover()
            runner.set_route(Route("m", {}))
            await runner.wait_idle()

        self.run_async(go())
        spec = self.factory.specs[0]
        self.assertFalse(spec.resume)
        self.assertNotEqual(spec.session_id, "gone")
        self.assertIn("compared two prices", self.factory.prompts[0])
        self.assertEqual(self.store.load(task_id)["status"], "done")

    def test_resume_lost_falls_back(self) -> None:
        task_id = self._interrupted_task("sess-2")
        self.factory.saved_ids.add("sess-2")
        self.factory.resume_lost = True
        self.factory.on_round = lambda i, s: RoundResult(finished=True, result="final")

        async def go():
            runner = self.runner()
            runner.recover()
            runner.set_route(Route("m", {}))
            await runner.wait_idle()

        self.run_async(go())
        self.assertEqual([s.resume for s in self.factory.specs], [True, False])
        self.assertIn("found three shops", self.factory.prompts[0])
        self.assertEqual(self.store.load(task_id)["status"], "done")

    def test_shutdown_keeps_running_for_next_start(self) -> None:
        async def on_round(index, session):
            await asyncio.sleep(10)

        self.factory.on_round = on_round

        async def go():
            runner = self.runner()
            runner.set_route(Route("m", {}))
            task = runner.start("tester", "x")
            await asyncio.sleep(0.01)
            await runner.close_all()
            return task["id"]

        task_id = self.run_async(go())
        self.assertEqual(self.store.load(task_id)["status"], "running")
        self.assertEqual(self.store.requeue_interrupted(), [task_id])


# ── Brain tools ──────────────────────────────────────────────────────────────


class BrainToolTests(Base):
    def test_tool_texts(self) -> None:
        async def go():
            runner = self.runner()
            calls = handlers(runner)
            bad = await calls["start_task"]({"agent": "nobody", "goal": "x"})
            self.assertTrue(bad.get("is_error"))
            self.assertIn("tester", bad["content"][0]["text"])
            ok = await calls["start_task"]({"agent": "tester", "goal": "compare phones", "minutes": 5})
            text = ok["content"][0]["text"]
            task_id = text.split("task ")[1].split(" ")[0]
            status = (await calls["task_status"]({"id": task_id}))["content"][0]["text"]
            self.assertIn("compare phones", status)
            self.assertIn("queued", status)
            steer = (await calls["steer_task"]({"id": task_id, "note": "only Samsung"}))["content"][0]["text"]
            self.assertIn("Noted", steer)
            stop = (await calls["stop_task"]({"id": task_id}))["content"][0]["text"]
            self.assertIn("stopped", stop)
            again = (await calls["stop_task"]({"id": task_id}))["content"][0]["text"]
            self.assertIn("already", again)
            listing = (await calls["task_status"]({}))["content"][0]["text"]
            self.assertIn(task_id, listing)
            return task_id

        task_id = self.run_async(go())
        self.assertEqual(self.store.load(task_id)["budget"]["minutes"], 5)
        self.assertEqual(json.loads((self.store.folder(task_id) / "task.json").read_text(encoding="utf-8"))["status"], "stopped")


if __name__ == "__main__":
    unittest.main()

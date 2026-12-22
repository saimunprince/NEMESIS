"""Phase G / H (docs/JARVIS_WORKSPACE_PLAN.md): coordination of tasks and workflows, with fakes only.

    LockTests          the coordinator: contention, timeout, release on stop, waiting for a release
    GateTests          a direct brain call to a locked workspace or tab is refused as busy
    ActiveTests        "active" is resolved to the real id before a lock (else every workspace is locked)
    WorkflowLockTests  two workflows never drive the same tab; the blocked one says why, then goes on
    RoleTests          roles are workflow configurations: a step outside the role's tools refuses the plan
    DependencyTests    a task waits for others, starts after them, fails when one of them failed
    InterruptedTests   the interrupted state: transitions, history, recovery, resume, the spoken note

Nothing here clicks, types or opens a page: workflow steps are only handed out, never run.
"""

from __future__ import annotations

import asyncio
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from loguru import logger  # noqa: E402

from jarvis_voice import task_voice, workspaces  # noqa: E402
from jarvis_voice.tasks import coordinator as coord, roles  # noqa: E402
from jarvis_voice.tasks import runner as runner_mod  # noqa: E402
from jarvis_voice.tasks.agents import parse_agent  # noqa: E402
from jarvis_voice.tasks.runner import RoundResult, Route, TaskError, TaskRunner  # noqa: E402
from jarvis_voice.tasks.store import TaskStore, TransitionError, check_transition, summary  # noqa: E402
from jarvis_voice.tasks.tools import app_command  # noqa: E402
from jarvis_voice.tasks.workflow import WorkflowError, Workflows  # noqa: E402

logger.remove()
logger.add(sys.stderr, level="ERROR")

TAB = "t_00000000000000a1"
WS = "w_0000000000000001"
CLICK = {"say": "Click the first link", "kind": "click", "tool": "mcp__jarvis_browser__browser_click", "args": {"index": 0, "tab_id": TAB}}
READ_PAGE = {"say": "Read the page", "kind": "look", "tool": "mcp__jarvis_browser__browser_read_page", "args": {"tab_id": TAB}}
MARKER = {"say": "Mark the shop", "kind": "setting", "tool": "mcp__geomap__map_add_marker", "args": {"lat": 23.8, "lng": 90.4}}
READ = {"say": "Read the list", "kind": "read_file", "tool": "Read", "args": {"file_path": "/tmp/list.txt"}}
TYPE = {"say": "Type the title", "kind": "type", "tool": "mcp__computer__type", "args": {"text": "Holiday"}}

AGENT_MD = """---
name: tester
description: A test agent.
tools: WebSearch, Read
minutes: 10
rounds: 5
---
Do the thing.
"""


class FakeApprovals:
    def __init__(self) -> None:
        self.asked: list[str] = []

    async def ask(self, text: str, cid: str = "", taint: str = "") -> bool:
        self.asked.append(text)
        return True


class FakeSession:
    def __init__(self, factory: "FakeFactory", spec) -> None:
        self.factory, self.spec = factory, spec

    async def start(self) -> None:
        return None

    async def run_round(self, prompt: str) -> RoundResult:
        self.factory.ran.append(self.spec.task_id)
        if self.spec.task_id in self.factory.fail:
            return RoundResult(error="it broke", session_id=self.spec.session_id)
        return RoundResult(finished=True, result=f"done {self.spec.task_id}", session_id=self.spec.session_id)

    async def interrupt(self) -> None:
        return None

    async def close(self) -> None:
        return None


class FakeFactory:
    def __init__(self) -> None:
        self.ran: list[str] = []
        self.fail: set[str] = set()

    def saved(self, route, session_id: str) -> bool:
        return False

    def open(self, spec):
        return FakeSession(self, spec)


class Base(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.store = TaskStore(self.dir / "tasks")
        self.events: list = []
        self.now = [1000.0]
        self.coordinator = coord.Coordinator(clock=lambda: self.now[0], wait=0.0)
        self.factory = FakeFactory()
        self.runner = TaskRunner(self.store, factory=self.factory, agents=lambda: {"tester": parse_agent(AGENT_MD, "test")},
                                 notify=lambda event, **fields: self.events.append(fields), coordinator=self.coordinator)
        self.flows = Workflows(self.runner, approvals=FakeApprovals(), verify=lambda step, output: None)

    def run_async(self, coro):
        return asyncio.run(coro)

    def task(self, task_id: str) -> dict:
        return self.store.load(task_id)


# ── the coordinator ──────────────────────────────────────────────────────────


class LockTests(Base):
    def test_resources_of_calls(self) -> None:
        self.assertEqual(coord.resources_for("mcp__jarvis_browser__browser_click", {"tab_id": TAB}), [f"tab:{TAB}"])
        self.assertEqual(coord.resources_for("mcp__jarvis_browser__browser_type", {}), ["tab:active"])
        self.assertEqual(coord.resources_for("mcp__jarvis_browser__browser_read_page", {"tab_id": TAB}), [], "reads take no lock")
        self.assertEqual(coord.resources_for("mcp__jarvis_browser__browser_open", {"url": "https://a.example", "new_tab": True}), [])
        self.assertEqual(coord.resources_for("mcp__workspace__workspace_rename", {"workspace_id": WS}), [f"workspace:{WS}"])
        self.assertEqual(coord.resources_for("mcp__geomap__map_add_marker", {}), ["workspace:active"])
        self.assertEqual(coord.resources_for("mcp__workspace__workspace_list", {}), [])
        self.assertEqual(coord.resources_for("Read", {"file_path": "x"}), [])

    def test_contention_one_holder_per_resource(self) -> None:
        c = self.coordinator
        self.assertIsNone(c.try_acquire([f"tab:{TAB}"], "t-aaaaaaaa", "browser"))
        blocking = c.try_acquire([f"tab:{TAB}"], "t-bbbbbbbb", "browser")
        self.assertIsNotNone(blocking)
        self.assertEqual(blocking.owner, "t-aaaaaaaa")
        self.assertIn("in use by workflow t-aaaaaaaa (browser role)", coord.holder_text(blocking))
        # All or nothing: B asks for a free workspace and the held tab, and gets neither.
        self.assertIsNotNone(c.try_acquire([f"workspace:{WS}", f"tab:{TAB}"], "t-bbbbbbbb"))
        self.assertEqual(c.held_by("t-bbbbbbbb"), [])
        # The holder renews its own lock.
        self.assertIsNone(c.try_acquire([f"tab:{TAB}"], "t-aaaaaaaa", "browser"))

    def test_a_lock_expires_when_not_renewed(self) -> None:
        c = self.coordinator
        c.try_acquire([f"tab:{TAB}"], "t-aaaaaaaa")
        self.now[0] += coord.LOCK_TTL_SECS - 1
        self.assertIsNotNone(c.try_acquire([f"tab:{TAB}"], "t-bbbbbbbb"))
        self.now[0] += 2
        self.assertIsNone(c.try_acquire([f"tab:{TAB}"], "t-bbbbbbbb"), "the forgotten lock timed out")
        self.assertEqual(c.held_by("t-aaaaaaaa"), [])

    def test_release_and_release_owner(self) -> None:
        c = self.coordinator
        c.try_acquire([f"tab:{TAB}", f"workspace:{WS}"], "t-aaaaaaaa")
        self.assertFalse(c.release(f"tab:{TAB}", "t-bbbbbbbb"), "only the owner lets go")
        self.assertTrue(c.release(f"tab:{TAB}", "t-aaaaaaaa"))
        self.assertEqual(c.release_owner("t-aaaaaaaa"), [f"workspace:{WS}"])
        self.assertEqual(c.snapshot(), [])

    def test_acquire_waits_for_a_release_then_times_out_with_a_reason(self) -> None:
        c = coord.Coordinator(wait=2.0)

        async def go() -> tuple:
            c.try_acquire([f"tab:{TAB}"], "t-aaaaaaaa", "browser")
            waiting = asyncio.ensure_future(c.acquire([f"tab:{TAB}"], "t-bbbbbbbb", "research"))
            await asyncio.sleep(0.05)
            self.assertFalse(waiting.done(), "B waits while A holds the tab")
            c.release_owner("t-aaaaaaaa")
            got = await asyncio.wait_for(waiting, 1.0)
            late = await c.acquire([f"tab:{TAB}"], "t-cccccccc", wait=0.05)
            return got, late

        got, late = self.run_async(go())
        self.assertEqual(got, (True, ""))
        self.assertFalse(late[0])
        self.assertIn("in use by workflow t-bbbbbbbb (research role)", late[1])

    def test_stopping_a_task_releases_its_locks(self) -> None:
        task = self.store.create("workflow", "click", 5, 1)
        self.store.update(task["id"], status="running")
        self.coordinator.try_acquire([f"tab:{TAB}"], task["id"])
        self.assertEqual(self.runner.summary(self.task(task["id"]))["locks"], [f"tab:{TAB}"])
        self.runner.stop(task["id"])
        self.assertEqual(self.coordinator.held_by(task["id"]), [])
        self.assertEqual(self.runner.summary(self.task(task["id"]))["locks"], [])


class EmergencyStopTests(Base):
    def test_the_emergency_stop_stops_workflows_and_frees_every_lock(self) -> None:
        async def go() -> tuple:
            task, _ = self.flows.start("click", [CLICK], origin="typed")
            await self.flows.next(task["id"], origin="typed")
            self.coordinator.try_acquire(["tab:active"], "t-deadbeef")  # a stale owner
            return task["id"], self.runner.stop_screen_work()

        task_id, stopped = self.run_async(go())
        self.assertIn(task_id, stopped)
        self.assertEqual(self.task(task_id)["status"], "stopped")
        self.assertEqual(self.coordinator.snapshot(), [])


class GateTests(Base):
    def test_a_direct_call_to_a_held_tab_is_refused(self) -> None:
        self.coordinator.try_acquire([f"tab:{TAB}"], "t-aaaaaaaa", "browser", ["mcp__jarvis_browser__browser_click"])
        self.assertIn("in use by workflow t-aaaaaaaa", self.coordinator.gate("browser_type", {"tab_id": TAB}))
        self.assertEqual(self.coordinator.gate("browser_click", {"tab_id": TAB}), "", "the holder's own handed-out step")
        self.assertEqual(self.coordinator.gate("browser_read_page", {"tab_id": TAB}), "", "reads pass")
        self.assertEqual(self.coordinator.gate("browser_type", {"tab_id": "t_00000000000000b2"}), "", "another tab is free")

    def test_the_tool_handler_answers_busy(self) -> None:
        spec = next(s for s in __import__("jarvis_voice.browser_ui", fromlist=["SPECS"]).SPECS if s.name == "browser_type")
        sent: list = []

        class Channel:
            async def call(self, action, args, timeout):
                sent.append(action)
                return {"ok": True}

        handler = workspaces.make_handler(spec, lambda s, a, r: workspaces.success(s.name, {}), channel=Channel())
        self.coordinator.try_acquire([f"tab:{TAB}"], "t-aaaaaaaa", "browser", ["browser_click"])
        with mock.patch.object(runner_mod, "_runner", self.runner):
            out = self.run_async(handler({"index": 1, "text": "hello", "tab_id": TAB}))
        self.assertTrue(out.get("is_error"))
        self.assertIn('"status": "busy"', out["content"][0]["text"])
        self.assertEqual(sent, [], "nothing reached the app")


# ── "active" resolved to the real id ────────────────────────────────────────

CLICK_ACTIVE = {"say": "Click the first link", "kind": "click", "tool": "mcp__jarvis_browser__browser_click", "args": {"index": 0}}


class ActiveTests(Base):
    def _ask(self, answer):
        calls: list = []

        async def ask():
            calls.append(1)
            return answer
        return ask, calls

    def test_resolve_names_the_real_ids_and_asks_once(self) -> None:
        ask, calls = self._ask({"workspace": WS, "tab": TAB})
        got = self.run_async(coord.resolve(["tab:active", "workspace:active", f"tab:{TAB}"], ask))
        self.assertEqual(got, [f"tab:{TAB}", f"workspace:{WS}"], "the explicit tab and active one are one resource")
        self.assertEqual(calls, [1])

    def test_explicit_ids_never_ask_the_app(self) -> None:
        ask, calls = self._ask({"workspace": WS, "tab": TAB})
        self.assertEqual(self.run_async(coord.resolve([f"tab:{TAB}"], ask)), [f"tab:{TAB}"])
        self.assertEqual(calls, [])

    def test_unresolved_locks_every_workspace(self) -> None:
        for answer in (None, {}, {"workspace": WS, "tab": ""}):
            ask, _ = self._ask(answer)
            got = self.run_async(coord.resolve(["tab:active"], ask))
            self.assertEqual(got, [coord.ALL], answer)

        async def broken():
            raise RuntimeError("app gone")
        self.assertEqual(self.run_async(coord.resolve(["workspace:active"], broken)), [coord.ALL])
        self.assertEqual(self.run_async(coord.resolve(["workspace:active"], None)), [coord.ALL])

    def test_all_conflicts_with_every_workspace_and_tab(self) -> None:
        c = self.coordinator
        self.assertIsNone(c.try_acquire([coord.ALL], "t-aaaaaaaa", "browser"))
        blocking = c.try_acquire([f"tab:{TAB}"], "t-bbbbbbbb")
        self.assertEqual(blocking.owner, "t-aaaaaaaa")
        self.assertIn("every workspace", coord.holder_text(blocking))
        self.assertIsNotNone(c.try_acquire([f"workspace:{WS}"], "t-bbbbbbbb"))
        self.assertIsNone(c.try_acquire([f"tab:{TAB}"], "t-aaaaaaaa"), "its own ALL does not block the owner")
        c.release_owner("t-aaaaaaaa")
        self.assertIsNone(c.try_acquire([f"tab:{TAB}"], "t-bbbbbbbb"))
        self.assertIsNotNone(c.try_acquire([coord.ALL], "t-cccccccc"), "ALL waits for any held tab too")

    def test_explicit_and_active_workflows_cannot_both_get_through(self) -> None:
        async def resolve_active():
            return {"workspace": WS, "tab": TAB}

        async def go() -> tuple:
            first, _ = self.flows.start("click by id", [CLICK], origin="typed", role="browser")
            second, _ = self.flows.start("click the active tab", [CLICK_ACTIVE], origin="typed", role="browser")
            with mock.patch.object(workspaces, "resolve_active", resolve_active):
                a = await self.flows.next(first["id"], origin="typed")
                b = await self.flows.next(second["id"], origin="typed")
            return first, a, b

        first, a, b = self.run_async(go())
        self.assertIn("call mcp__jarvis_browser__browser_click", a)
        self.assertIn(f"browser tab {TAB} is in use by workflow {first['id']}", b)
        self.assertEqual(self.coordinator.held_by(first["id"]), [f"tab:{TAB}"])

    def test_active_first_then_explicit_is_blocked_too(self) -> None:
        async def resolve_active():
            return {"workspace": WS, "tab": TAB}

        async def go() -> tuple:
            first, _ = self.flows.start("click the active tab", [CLICK_ACTIVE], origin="typed", role="browser")
            second, _ = self.flows.start("click by id", [CLICK], origin="typed", role="browser")
            with mock.patch.object(workspaces, "resolve_active", resolve_active):
                await self.flows.next(first["id"], origin="typed")
                b = await self.flows.next(second["id"], origin="typed")
            return first, b

        first, b = self.run_async(go())
        self.assertEqual(self.coordinator.held_by(first["id"]), [f"tab:{TAB}"], "the real id is locked, not 'active'")
        self.assertIn("waits", b)

    def test_unresolved_workflow_locks_every_workspace(self) -> None:
        async def resolve_active():
            return None

        async def go() -> tuple:
            first, _ = self.flows.start("click the active tab", [CLICK_ACTIVE], origin="typed", role="browser")
            second, _ = self.flows.start("click by id", [CLICK], origin="typed", role="browser")
            with mock.patch.object(workspaces, "resolve_active", resolve_active):
                await self.flows.next(first["id"], origin="typed")
                b = await self.flows.next(second["id"], origin="typed")
            return first, b

        first, b = self.run_async(go())
        self.assertEqual(self.coordinator.held_by(first["id"]), [coord.ALL])
        self.assertIn("every workspace", b)

    def test_a_direct_call_on_the_active_tab_is_refused_when_its_real_id_is_held(self) -> None:
        spec = next(s for s in __import__("jarvis_voice.browser_ui", fromlist=["SPECS"]).SPECS if s.name == "browser_type")
        sent: list = []

        class Channel:
            async def call(self, action, args, timeout):
                sent.append(action)
                if action == "workspace.resolve_active":
                    return {"ok": True, "activeId": WS, "activeTabId": TAB}
                return {"ok": True}

        handler = workspaces.make_handler(spec, lambda s, a, r: workspaces.success(s.name, {}), channel=Channel())
        with mock.patch.object(runner_mod, "_runner", self.runner):
            free = self.run_async(handler({"index": 1, "text": "hello"}))
            self.assertFalse(free.get("is_error"))
            self.assertEqual(sent, ["browser.type"], "no lock held: the app is not asked what is active")
            sent.clear()
            self.coordinator.try_acquire([f"tab:{TAB}"], "t-aaaaaaaa", "browser", ["browser_click"])
            out = self.run_async(handler({"index": 1, "text": "hello"}))
        self.assertTrue(out.get("is_error"))
        self.assertIn('"status": "busy"', out["content"][0]["text"])
        self.assertEqual(sent, ["workspace.resolve_active"], "only the question reached the app")

    def test_resolve_active_reads_the_app_answer(self) -> None:
        class Channel:
            def __init__(self, answer):
                self.answer = answer

            async def call(self, action, args, timeout):
                return self.answer

        ok = {"ok": True, "activeId": WS, "activeTabId": TAB}
        self.assertEqual(self.run_async(workspaces.resolve_active(Channel(ok))), {"workspace": WS, "tab": TAB})
        self.assertEqual(self.run_async(workspaces.resolve_active(Channel({**ok, "activeTabId": None}))), {"workspace": WS, "tab": ""})
        for bad in ({"ok": False, "code": "timeout"}, {"ok": True, "activeId": "../x"}, {"ok": True, "activeId": None}, "x"):
            self.assertIsNone(self.run_async(workspaces.resolve_active(Channel(bad))), bad)
        with mock.patch.dict("os.environ", {workspaces.ENV_FLAG: ""}):
            self.assertIsNone(self.run_async(workspaces.resolve_active()), "workspaces off: nothing is asked")


# ── workflows and locks ──────────────────────────────────────────────────────


class WorkflowLockTests(Base):
    def test_two_workflows_never_drive_the_same_tab(self) -> None:
        async def go() -> tuple:
            first, _ = self.flows.start("click in the tab", [CLICK], origin="typed", role="browser")
            second, _ = self.flows.start("also click there", [CLICK], origin="typed", role="browser")
            a = await self.flows.next(first["id"], origin="typed")
            b = await self.flows.next(second["id"], origin="typed")
            waiting = self.task(second["id"])["waiting"]
            locks_while = self.runner.summary(self.task(first["id"]))["locks"]
            self.runner.stop(first["id"])
            b_again = await self.flows.next(second["id"], origin="typed")
            return first, second, a, b, waiting, locks_while, b_again

        first, second, a, b, waiting, locks_while, b_again = self.run_async(go())
        self.assertIn("call mcp__jarvis_browser__browser_click", a)
        self.assertIn("waits", b)
        self.assertIn(f"browser tab {TAB} is in use by workflow {first['id']} (browser role)", b)
        self.assertNotIn("call mcp__jarvis_browser__browser_click", b, "no step was handed out")
        self.assertIn("in use by", waiting)
        self.assertEqual(locks_while, [f"tab:{TAB}"])
        self.assertIn("call mcp__jarvis_browser__browser_click", b_again, "free after the first one stopped")
        self.assertEqual(self.task(second["id"])["waiting"], "")
        self.assertEqual(self.coordinator.held_by(second["id"]), [f"tab:{TAB}"])
        self.assertEqual(summary(self.task(second["id"]))["role"], "browser")

    def test_reads_of_the_same_tab_are_not_blocked(self) -> None:
        async def go() -> str:
            first, _ = self.flows.start("click", [CLICK], origin="typed")
            await self.flows.next(first["id"], origin="typed")
            second, _ = self.flows.start("read", [READ_PAGE], origin="typed")
            return await self.flows.next(second["id"], origin="typed")

        self.assertIn("browser_read_page", self.run_async(go()))

    def test_a_finished_workflow_lets_go(self) -> None:
        async def go() -> str:
            task, _ = self.flows.start("click", [CLICK], origin="typed")
            await self.flows.next(task["id"], origin="typed")
            await self.flows.report(task["id"], 1, True, origin="typed")
            return task["id"]

        task_id = self.run_async(go())
        self.assertEqual(self.task(task_id)["status"], "done")
        self.assertEqual(self.coordinator.snapshot(), [])


# ── roles ────────────────────────────────────────────────────────────────────


class RoleTests(Base):
    def test_a_step_outside_the_role_refuses_the_plan(self) -> None:
        with self.assertRaises(WorkflowError) as caught:
            self.flows.start("mark it", [MARKER, CLICK], origin="typed", role="map")
        self.assertIn("the map role cannot use mcp__jarvis_browser__browser_click", str(caught.exception))
        self.assertEqual(self.store.all(), [])

    def test_roles_and_their_tools(self) -> None:
        self.assertEqual(set(roles.NAMES), {"research", "browser", "map", "coding", "file", "monitoring"})
        for role in roles.ROLES.values():
            self.assertFalse({"Bash", "PowerShell"} & role.tools, f"{role.name} has no shell")
            self.assertFalse(any(t.startswith(("mcp__tasks__", "mcp__taskwork__")) for t in role.tools), "no delegation")
        self.assertFalse(roles.ROLES["monitoring"].tools & {"Write", "Edit", "mcp__jarvis_browser__browser_click"}, "monitoring only looks")
        task, _ = self.flows.start("mark it", [MARKER], origin="typed", role="map", workspace_id=WS)
        self.assertEqual((task["role"], task["workspace_id"]), ("map", WS))

    def test_unknown_role_bad_workspace_and_delegation(self) -> None:
        with self.assertRaises(WorkflowError) as caught:
            self.flows.start("x", [READ], origin="typed", role="hacker")
        self.assertIn("the roles are", str(caught.exception))
        with self.assertRaises(WorkflowError):
            self.flows.start("x", [READ], origin="typed", workspace_id="C:/projects")
        start = {"say": "start a task", "kind": "other", "tool": "mcp__tasks__start_task", "args": {}}
        with self.assertRaises(WorkflowError) as caught:
            self.flows.start("x", [start], origin="typed", role="research")
        self.assertIn("cannot be a workflow step", str(caught.exception))


# ── dependencies ─────────────────────────────────────────────────────────────


class DependencyTests(Base):
    def test_a_task_starts_only_after_the_one_it_waits_for(self) -> None:
        async def go() -> tuple:
            first = self.runner.start("tester", "find the shops")
            second = self.runner.start("tester", "compare them", depends_on=[first["id"]])
            self.runner.max_concurrent = 2
            self.runner.set_route(Route("m", {}))
            await self.runner.wait_idle()
            await asyncio.sleep(0)
            await self.runner.wait_idle()
            return first, second

        first, second = self.run_async(go())
        self.assertEqual(self.factory.ran, [first["id"], second["id"]], "in order, never together")
        self.assertEqual(self.task(second["id"])["status"], "done")
        history = [(h["from"], h["to"]) for h in self.task(second["id"])["history"]]
        self.assertEqual(history, [("queued", "running"), ("running", "done")])

    def test_waiting_is_shown_and_a_failed_dependency_fails_the_task(self) -> None:
        first = self.runner.start("tester", "find the shops")
        second = self.runner.start("tester", "compare them", depends_on=[first["id"]])
        self.runner.route = Route("m", {})
        self.assertTrue(self.runner._dependencies_ready(self.task(first["id"])))
        self.assertFalse(self.runner._dependencies_ready(self.task(second["id"])))
        self.assertEqual(self.task(second["id"])["waiting"], f"waiting for {first['id']} to finish")
        self.assertEqual(summary(self.task(second["id"]))["depends_on"], [first["id"]])
        self.store.update(first["id"], status="cancelled")
        self.assertFalse(self.runner._dependencies_ready(self.task(second["id"])))
        after = self.task(second["id"])
        self.assertEqual((after["status"], after["stop_reason"]), ("failed", "dependency_failed"))
        self.assertIn(f"{first['id']}) ended cancelled", after["result"])

    def test_bad_dependencies_are_refused(self) -> None:
        with self.assertRaises(TaskError):
            self.runner.start("tester", "x", depends_on=["t-00000000"])
        with self.assertRaises(TaskError):
            self.runner.start("tester", "x", depends_on=["not an id"])
        done = self.runner.start("tester", "y")
        self.store.update(done["id"], status="failed")
        with self.assertRaises(TaskError) as caught:
            self.runner.start("tester", "x", depends_on=[done["id"]])
        self.assertIn("could never start", str(caught.exception))
        with self.assertRaises(TaskError):
            self.runner.start("tester", "x", workspace_id="w_bad")

    def test_a_workflow_waits_for_its_dependency(self) -> None:
        first = self.runner.start("tester", "find the shops")

        async def go() -> tuple:
            flow, _ = self.flows.start("mark them", [READ], origin="typed", depends_on=[first["id"]])
            before = await self.flows.next(flow["id"], origin="typed")
            self.store.update(first["id"], status="running")
            self.store.update(first["id"], status="done")
            after = await self.flows.next(flow["id"], origin="typed")
            return before, after

        before, after = self.run_async(go())
        self.assertIn(f"waits: waiting for {first['id']} to finish", before)
        self.assertIn("call Read", after)


# ── interrupted ──────────────────────────────────────────────────────────────


class InterruptedTests(Base):
    def _running_workflow(self, steps: list[dict]) -> str:
        async def go() -> str:
            task, _ = self.flows.start("job", steps, origin="typed")
            await self.flows.next(task["id"], origin="typed")
            return task["id"]

        return self.run_async(go())

    def test_state_machine(self) -> None:
        check_transition("running", "interrupted")
        for target in ("queued", "paused", "cancelled", "stopped", "failed"):
            check_transition("interrupted", target)
        for source in ("queued", "paused", "needs_input", "done"):
            with self.assertRaises(TransitionError):
                check_transition(source, "interrupted")
        with self.assertRaises(TransitionError):
            check_transition("interrupted", "running")
        with self.assertRaises(TransitionError):
            check_transition("interrupted", "done")

    def test_a_writing_workflow_is_interrupted_and_a_read_only_task_requeued(self) -> None:
        writer = self._running_workflow([TYPE, READ])
        reader = self.store.create("tester", "read things", 5, 3)
        self.store.update(reader["id"], status="running")
        runner = TaskRunner(self.store, agents=lambda: {}, notify=lambda *a, **k: None, coordinator=self.coordinator)
        self.assertEqual(sorted(runner.recover()), sorted([writer, reader["id"]]))
        self.assertEqual(self.task(writer)["status"], "interrupted")
        self.assertEqual(self.task(reader["id"])["status"], "queued", "read-only work keeps its automatic re-queue")
        self.assertEqual(self.task(writer)["history"][-1], {**self.task(writer)["history"][-1], "from": "running", "to": "interrupted"})
        self.assertIn("go on only when the user says resume", runner.interrupted_note())
        self.assertIn("interrupted", runner.status())

    def test_an_interrupted_workflow_is_never_resumed_silently(self) -> None:
        task_id = self._running_workflow([CLICK, READ])
        runner = TaskRunner(self.store, agents=lambda: {}, notify=lambda *a, **k: None, coordinator=self.coordinator)
        runner.recover()
        flows = Workflows(runner, approvals=FakeApprovals(), verify=lambda step, output: None)
        held = self.run_async(flows.next(task_id, origin="typed"))
        self.assertIn("stopped by a restart", held)
        self.assertIn(f"resume_task with id {task_id}", held)
        self.assertEqual(self.task(task_id)["status"], "interrupted")
        self.assertIn("resumed", runner.resume(task_id))
        self.assertEqual(self.task(task_id)["status"], "queued")
        again = self.run_async(flows.next(task_id, origin="typed"))
        self.assertIn("may already have happened", again, "the click is checked, not repeated")

    def test_cancel_an_interrupted_task(self) -> None:
        task_id = self._running_workflow([CLICK])
        TaskRunner(self.store, agents=lambda: {}, notify=lambda *a, **k: None).recover()
        app = app_command(self.runner, {"action": "cancel", "id": task_id})
        self.assertTrue(app["ok"])
        self.assertEqual(self.task(task_id)["status"], "cancelled")

    def test_the_user_is_told_once(self) -> None:
        task_id = self._running_workflow([CLICK])
        events: list = []
        runner = TaskRunner(self.store, agents=lambda: {}, notify=lambda event, **fields: events.append(fields))
        runner.recover()
        self.assertEqual(events[-1]["status"], "interrupted", "the panel hears it")
        with mock.patch.object(task_voice.VOICE, "note") as said:
            runner.set_route(Route("m", {}))
            runner.set_route(Route("m", {}))
        self.assertEqual(said.call_count, 1)
        self.assertEqual(said.call_args.args[1]["id"], task_id)
        self.assertIn("interrupted", task_voice.SPEAK_STATUSES)
        self.assertIn("say resume", task_voice.cue_text({"status": "interrupted", "goal": "job"}))

    def test_summary_carries_the_coordination_fields(self) -> None:
        task = self.runner.start("tester", "find", workspace_id=WS)
        out = app_command(self.runner, {"action": "get", "id": task["id"]})["task"]
        for key in ("role", "workspace_id", "depends_on", "waiting", "locks", "history"):
            self.assertIn(key, out)
        self.assertEqual(out["workspace_id"], WS)


if __name__ == "__main__":
    unittest.main()

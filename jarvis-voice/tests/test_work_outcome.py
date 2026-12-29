"""work.py: how a task's outcome is decided when its turn ends.

Live (14 Dec 2026, Linux): the brain tried to open an app with the command tool, the tool could
not start its sandbox (twice), nothing was opened, and the task was still reported "completed".

Run from the repo root:
    voice-runtime/venv/bin/python -m unittest discover -s jarvis-voice/tests -t jarvis-voice
"""

from __future__ import annotations

import unittest
from unittest import mock

try:
    from jarvis_voice import self_state, work

    WORK_ERROR = ""
except Exception as error:  # noqa: BLE001 — heavy deps missing = skip, not fail
    work = None
    WORK_ERROR = f"{type(error).__name__}: {error}"


@unittest.skipIf(work is None, f"work.py could not be imported: {WORK_ERROR}")
class TaskOutcomeTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.sent: list[dict] = []
        emit = mock.patch.object(work.host, "emit", lambda name, **fields: self.sent.append({"name": name, **fields}))
        emit.start()
        self.addCleanup(emit.stop)

    async def _run(self, tool_results: list[tuple[bool, str]], *, aborted: bool = False) -> dict:
        desk = work.Desk("outcome-test")
        desk._begin("task-1", "task")
        for ok, output in tool_results:
            await desk._on_event("tool_start", {"label": "Run a command", "tool": "Bash"})
            await desk._on_event("tool_end", {"ok": ok, "output": output})
        await desk._on_event("text", {"text": "All arranged, Sir."})
        await desk._on_event("turn_end", {"aborted": aborted})
        done = [m for m in self.sent if m["name"] == "work" and m.get("kind") == "done"]
        self.assertEqual(len(done), 1)
        return done[0]

    async def test_every_step_failed_is_a_failed_task_with_the_reason(self) -> None:
        done = await self._run([(False, "Sandbox is required but failed to initialize: socat not installed"), (False, "socat not installed")])
        self.assertEqual(done["status"], "failed")
        self.assertEqual(done["error_kind"], "tools_failed")
        self.assertIn("None of the 2 steps worked", done["error"])
        self.assertIn("socat not installed", done["error"])
        self.assertEqual(done["report"], "All arranged, Sir.")

    async def test_a_closed_look_at_its_own_records_is_no_failure_when_an_answer_followed(self) -> None:
        for answer, extra, status in (("I am Jarvis.", None, "completed"), ("", None, "failed"), ("Done.", "Bash", "failed")):
            self.sent.clear()
            desk = work.Desk("outcome-test-aside")
            desk._begin("task-1", "task")
            for tool in filter(None, (self_state.PREFIX + self_state.STATE_TOOL, extra)):
                await desk._on_event("tool_start", {"label": "x", "tool": tool})
                await desk._on_event("tool_end", {"ok": False, "output": "not open"})
            if answer:
                await desk._on_event("text", {"text": answer})
            await desk._on_event("turn_end", {})
            self.assertEqual([m["status"] for m in self.sent if m.get("kind") == "done"], [status], (answer, extra))

    async def test_one_step_that_worked_keeps_the_task_completed(self) -> None:
        done = await self._run([(False, "not found"), (True, "ok")])
        self.assertEqual(done["status"], "completed")
        self.assertNotIn("error", done)

    async def test_a_task_with_no_steps_is_completed(self) -> None:
        self.assertEqual((await self._run([]))["status"], "completed")

    async def test_stopped_by_the_user_stays_stopped(self) -> None:
        done = await self._run([(False, "interrupted")], aborted=True)
        self.assertEqual(done["status"], "stopped")

    async def test_the_count_starts_again_with_the_next_task(self) -> None:
        desk = work.Desk("outcome-test-2")
        desk._begin("task-1", "task")
        await desk._on_event("tool_start", {"label": "x", "tool": "Bash"})
        await desk._on_event("tool_end", {"ok": False, "output": "boom"})
        await desk._on_event("turn_end", {})
        desk._begin("task-2", "task")
        await desk._on_event("tool_start", {"label": "x", "tool": "Bash"})
        await desk._on_event("tool_end", {"ok": True, "output": "fine"})
        await desk._on_event("turn_end", {})
        statuses = [m["status"] for m in self.sent if m.get("kind") == "done"]
        self.assertEqual(statuses, ["failed", "completed"])


if __name__ == "__main__":
    unittest.main()

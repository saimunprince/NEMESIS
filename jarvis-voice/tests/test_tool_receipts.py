"""Intelligence plan I6 and I8, at the brain: the engine's own record of a turn's tool calls
(receipts), and one undo group per turn.

A real AgentBrain on a fake SDK client (tests/test_cov2_agent_start.py): no CLI process, no model
call, nothing outside a temporary folder. A "tool" that changes a file is a plain Python write.
"""

from __future__ import annotations

import os
import unittest

try:
    from tests.test_cov2_agent_start import BrainCase, agent, reply, result
except ImportError:  # run from inside tests/
    from test_cov2_agent_start import BrainCase, agent, reply, result  # type: ignore[no-redef]

if agent is not None:
    from claude_agent_sdk import ToolResultBlock, UserMessage

    from jarvis_voice import agent_gate
    from jarvis_voice.tasks import workflow


def tool_result(tool_id: str, content: str = "ok", is_error: bool = False):
    return UserMessage(content=[ToolResultBlock(tool_use_id=tool_id, content=content, is_error=is_error)])


@unittest.skipIf(agent is None, "the Claude Agent SDK is not in this Python")
class Receipts(BrainCase):
    async def test_a_call_that_passed_the_gate_is_on_record_and_settles_when_it_comes_back(self) -> None:
        brain = await self.started(voice=False)
        await brain.say("read the list")
        self.assertEqual(brain.turn_receipts(), [])
        answer = await self.hook(brain, "Read", {"file_path": os.path.join(self.work, "list.txt")}, "t1")
        self.assertEqual(answer["permissionDecision"], "allow")
        (receipt,) = brain.turn_receipts()
        self.assertEqual((receipt["name"], receipt["ok"], receipt["output"]), ("Read", None, ""))
        self.assertEqual(receipt["args"], {"file_path": os.path.join(self.work, "list.txt")})
        await self.feed(tool_result("t1", "milk, eggs"))
        (receipt,) = brain.turn_receipts()
        self.assertIs(receipt["ok"], True)
        self.assertEqual(receipt["output"], "milk, eggs")

    async def test_a_failed_call_is_on_record_as_failed(self) -> None:
        brain = await self.started(voice=False)
        await brain.say("read the list")
        await self.hook(brain, "Read", {"file_path": os.path.join(self.work, "nope.txt")}, "t1")
        await self.feed(tool_result("t1", "File does not exist.", is_error=True))
        (receipt,) = brain.turn_receipts()
        self.assertIs(receipt["ok"], False)
        self.assertIn("does not exist", receipt["output"])

    async def test_the_hook_after_the_tool_settles_it_before_the_brain_can_report(self) -> None:
        brain = await self.started(voice=False)
        await brain.say("read the list")
        await self.hook(brain, "Read", {"file_path": os.path.join(self.work, "a.txt")}, "t1")
        await brain._post_tool_use({"hook_event_name": "PostToolUse", "tool_name": "Read", "tool_use_id": "t1",
                                    "tool_response": {"content": "the text"}}, None, None)
        self.assertIs(brain.turn_receipts()[0]["ok"], True)
        self.assertEqual(brain.turn_receipts()[0]["output"], "the text")
        await self.hook(brain, "Read", {"file_path": os.path.join(self.work, "b.txt")}, "t2")
        await brain._post_tool_use({"hook_event_name": "PostToolUseFailure", "tool_name": "Read", "tool_use_id": "t2",
                                    "error": "no such file"}, None, None)
        failed = brain.turn_receipts()[1]
        self.assertIs(failed["ok"], False)
        self.assertEqual(failed["output"], "no such file")
        await self.hook(brain, "mcp__computer__click_element", {"name": "Save"}, "t3")
        await brain._post_tool_use({"hook_event_name": "PostToolUse", "tool_name": "mcp__computer__click_element", "tool_use_id": "t3",
                                    "tool_response": {"is_error": True, "content": "NOT DONE: nothing was clicked"}}, None, None)
        self.assertIs(brain.turn_receipts()[2]["ok"], False)

    async def test_a_refused_call_leaves_no_receipt(self) -> None:
        brain = await self.started(voice=False)
        await brain.say("wipe it")
        answer = await self.hook(brain, "PowerShell", {"command": "Remove-Item C:\\Windows -Recurse -Force" if os.name == "nt" else "rm -rf /usr"}, "t1")
        self.assertEqual(answer["permissionDecision"], "deny")
        self.assertEqual(brain.turn_receipts(), [])

    async def test_receipts_end_with_the_turn(self) -> None:
        brain = await self.started(voice=False)
        await brain.say("read the list")
        await self.hook(brain, "Read", {"file_path": os.path.join(self.work, "a.txt")}, "t1")
        await self.feed(tool_result("t1", "x"), reply("Here it is."), result())
        self.assertEqual(brain.turn_receipts(), [])
        self.assertEqual(workflow.turn_calls(brain), [])   # a brain that keeps receipts, with none this turn

    async def test_the_record_is_bounded_and_answers_are_cut(self) -> None:
        brain = await self.started(voice=False)
        await brain.say("go")
        for index in range(agent_gate.MAX_RECEIPTS + 5):
            brain._note_call(f"k{index}", "Read", {})
        self.assertEqual(len(brain.turn_receipts()), agent_gate.MAX_RECEIPTS)
        self.assertEqual(brain.turn_receipts()[0]["id"], "k5")
        brain._settle_call(f"k{agent_gate.MAX_RECEIPTS}", True, "y" * (agent_gate.RECEIPT_OUTPUT_CHARS + 50))
        kept = next(r for r in brain.turn_receipts() if r["id"] == f"k{agent_gate.MAX_RECEIPTS}")
        self.assertEqual(len(kept["output"]), agent_gate.RECEIPT_OUTPUT_CHARS)
        brain._settle_call("unknown", True, "z")   # no such call: nothing happens

    async def test_a_workflow_step_reported_ok_needs_the_brains_own_receipt(self) -> None:
        """End to end: workflow.evidence_hooks reads this brain's turn."""
        from jarvis_voice.tasks.runner import TaskRunner
        from jarvis_voice.tasks.store import TaskStore

        brain = await self.started(voice=False)
        await brain.say("read the list as a workflow")
        store = TaskStore(os.path.join(self.tmp, "tasks"))
        runner = TaskRunner(store, agents=lambda: {}, notify=lambda event, **fields: None)
        flows = workflow.Workflows(runner)
        calls = workflow.handlers(flows, lambda: "typed", **workflow.taint_hooks(brain), **workflow.evidence_hooks(brain))
        target = os.path.join(self.work, "list.txt")
        with open(target, "w", encoding="utf-8") as handle:
            handle.write("milk")
        await calls["start_workflow"]({"goal": "read it", "steps": [
            {"say": "Read the list", "kind": "read_file", "tool": "Read", "args": {"file_path": target}}]})
        task_id = store.all()[0]["id"]
        refused = await calls["workflow_report"]({"id": task_id, "step": 1, "ok": True, "output": "milk"})
        self.assertIn("NOT ACCEPTED", refused["content"][0]["text"])
        self.assertEqual(store.load(task_id)["plan"][0]["status"], "started")
        await self.hook(brain, "Read", {"file_path": target}, "t1")           # now the brain really calls it
        await self.feed(tool_result("t1", "milk"))
        accepted = await calls["workflow_report"]({"id": task_id, "step": 1, "ok": True, "output": "milk"})
        self.assertIn("finished", accepted["content"][0]["text"])
        self.assertEqual(store.load(task_id)["plan"][0]["status"], "done")


@unittest.skipIf(agent is None, "the Claude Agent SDK is not in this Python")
class UndoTurns(BrainCase):
    """Plan I8: the file changes of one turn are one undo group; the next turn starts another."""

    async def write(self, brain, name: str, text: str, tool_id: str) -> str:
        path = os.path.join(self.work, name)
        answer = await self.hook(brain, "Write", {"file_path": path, "content": text}, tool_id)
        self.assertEqual(answer["permissionDecision"], "allow")
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(text)
        await brain._post_tool_use({"hook_event_name": "PostToolUse", "tool_name": "Write", "tool_use_id": tool_id}, None, None)
        return path

    def read(self, path: str) -> str:
        with open(path, encoding="utf-8") as handle:
            return handle.read()

    async def test_whole_request_undoes_one_turns_changes_and_leaves_the_turn_before(self) -> None:
        brain = await self.started(voice=False)
        tools = {tool.name: tool.handler for tool in brain._undo_tools()}
        await brain.say("make the first file")
        first = await self.write(brain, "first.txt", "one", "t1")
        await self.feed(reply("Done."), result())
        await brain.say("now make two more")
        second = await self.write(brain, "second.txt", "two", "t2")
        third = await self.write(brain, "third.txt", "three", "t3")
        await self.feed(reply("Done."), result())
        await brain.say("undo all of that")
        listed = (await tools["list_recent_changes"]({}))["content"][0]["text"]
        self.assertIn("Changes 1 to 2 were made for the same request", listed)
        answer = await tools["undo_last_change"]({"whole_request": True})
        self.assertFalse(answer.get("is_error"))
        self.assertFalse(os.path.exists(second))
        self.assertFalse(os.path.exists(third))
        self.assertEqual(self.read(first), "one", "the request before is untouched")
        answer = await tools["undo_last_change"]({"whole_request": True})
        self.assertFalse(os.path.exists(first))

    async def test_the_tool_text_says_the_real_limit(self) -> None:
        brain = await self.started(voice=False)
        by_name = {tool.name: tool for tool in brain._undo_tools()}
        schema = by_name["undo_last_change"].input_schema
        self.assertIn("whole_request", schema["properties"])
        self.assertIn(f"at most {brain._undo.max_changes}", schema["properties"]["count"]["description"])
        self.assertNotIn("at most 10", by_name["list_recent_changes"].description)


if __name__ == "__main__":
    unittest.main()

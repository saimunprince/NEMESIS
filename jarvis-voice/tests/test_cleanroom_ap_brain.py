"""Clean-room stage 1 (agent-parts): black-box tests for the brain mixins, through a real AgentBrain.

Spec: docs/cleanroom/agent-parts.md, sections 6-10 (agent_runs, agent_stream, agent_voice, agent_gate,
agent_app_tools). The SDK client is faked (no process starts, no model is called); tool calls are
handed to the PreToolUse hook the way the SDK does, so nothing ever runs. Everything on disk is in a
temp folder. Only the public API and the private names the spec lists are used.
"""

from __future__ import annotations

import asyncio
import os
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

try:
    from claude_agent_sdk import (
        AssistantMessage, ResultMessage, StreamEvent, SystemMessage, TaskNotificationMessage, TaskStartedMessage,
        TextBlock, ToolResultBlock, UserMessage,
    )

    from jarvis_voice import agent, approval, brain_ladder, honesty, hostos, schedules, verify_done
    from jarvis_voice.agent import AgentBrain
    from jarvis_voice.agent_compact import COMPACT_INSTRUCTIONS
    from jarvis_voice.agent_config import AgentConfig, AppTool, base_env, key_env

    ERROR = ""
except ImportError as error:
    agent = None
    ERROR = str(error)

WAIT = 5.0
KEY = "test" + "-" + "placeholder"


class Client:
    made: list["Client"] = []

    def __init__(self, options=None) -> None:
        self.options = options
        self.queries: list[str] = []
        self.queue: asyncio.Queue = asyncio.Queue()
        Client.made.append(self)

    async def connect(self) -> None:
        return None

    async def query(self, text: str) -> None:
        self.queries.append(text)

    async def interrupt(self) -> None:
        return None

    async def disconnect(self) -> None:
        return None

    async def get_context_usage(self):
        raise RuntimeError("not offered by this fake")

    async def receive_messages(self):
        while True:
            item = await self.queue.get()
            try:
                yield item
            finally:
                self.queue.task_done()


def stream(event: dict):
    return StreamEvent(uuid="u", session_id="s", event=event, parent_tool_use_id=None)


def message_start():
    return stream({"type": "message_start", "message": {"usage": {"input_tokens": 10}}})


def message_end(stop_reason: str = "end_turn"):
    return [stream({"type": "message_delta", "delta": {"stop_reason": stop_reason}, "usage": {"output_tokens": 2}}),
            stream({"type": "message_stop"})]


def text_delta(text: str):
    return stream({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": text}})


def thinking_delta(text: str):
    return stream({"type": "content_block_delta", "index": 0, "delta": {"type": "thinking_delta", "thinking": text}})


def tool_result(tool_id: str, content="ok", is_error: bool = False):
    return UserMessage(content=[ToolResultBlock(tool_use_id=tool_id, content=content, is_error=is_error)])


def done(**fields):
    values = dict(subtype="success", duration_ms=1, duration_api_ms=1, is_error=False, num_turns=1, session_id="",
                  terminal_reason="completed")
    values.update(fields)
    return ResultMessage(**values)


@unittest.skipIf(agent is None, f"Claude Agent SDK missing: {ERROR}")
class BrainCase(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = os.path.realpath(tmp.name)
        self.work = os.path.join(self.tmp, "work")
        os.makedirs(self.work)
        Client.made = []
        self.events: list[tuple[str, dict]] = []
        self.brains: list = []
        brain_ladder.reset()
        self.addCleanup(brain_ladder.reset)
        saved = (approval.APPROVALS._send, approval.APPROVALS._timeout)
        self.addCleanup(lambda: setattr(approval.APPROVALS, "_send", saved[0]))
        self.addCleanup(lambda: setattr(approval.APPROVALS, "_timeout", saved[1]))
        approval.APPROVALS._send = lambda message: False
        approval.APPROVALS._timeout = 0.05
        for patch in (
            mock.patch.object(agent, "ClaudeSDKClient", Client),
            mock.patch.object(agent.usage, "record", lambda *a, **k: None),
            mock.patch.object(agent.lessons, "note_for", lambda *a, **k: ""),
            mock.patch.object(agent.lessons, "record", lambda *a, **k: None),
            mock.patch.object(agent, "audit", lambda kind, **fields: None),
            mock.patch.object(approval, "audit", lambda kind, **fields: None),
            mock.patch.dict(os.environ, {
                "JARVIS_DATA_DIR": os.path.join(self.tmp, "data"), "APPDATA": os.path.join(self.tmp, "appdata"),
                "JARVIS_VOICE_AGENT_HOME": "", "JARVIS_VOICE_UNDO_DIR": os.path.join(self.tmp, "undo"),
            }),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    async def asyncTearDown(self) -> None:
        for brain in self.brains:
            await brain.stop()

    async def listener(self, event: str, data: dict) -> None:
        self.events.append((event, dict(data)))

    def make(self, *, call_app=None, **overrides):
        settings = dict(
            model="claude-test", system_prompt="the prompt",
            env={**base_env(os.path.join(self.tmp, "home")), **key_env(KEY)},
            cwd=self.work, persist=False, voice=False, brain_label="anthropic:claude-test",
        )
        settings.update(overrides)
        brain = AgentBrain(AgentConfig(**settings), listener=self.listener, call_app=call_app)
        self.brains.append(brain)
        return brain

    async def working(self, **overrides):
        brain = self.make(**overrides)
        await brain.start()
        await asyncio.wait_for(brain.wait_ready(), WAIT)
        await brain.say("look at the notes")
        await self.feed(message_start())
        return brain

    async def feed(self, *messages) -> None:
        client = Client.made[-1]
        for message in messages:
            for item in message if isinstance(message, list) else [message]:
                client.queue.put_nowait(item)
        await asyncio.wait_for(client.queue.join(), WAIT)

    async def hook(self, brain, name: str, args: dict, tool_id: str) -> dict:
        answer = await brain._pre_tool_use({"tool_name": name, "tool_input": args}, tool_id, None)
        return answer["hookSpecificOutput"]

    def of(self, name: str) -> list[dict]:
        return [data for event, data in self.events if event == name]


class ToolSteps(BrainCase):
    async def test_an_allowed_call_is_a_step_with_a_receipt_and_a_run(self) -> None:
        brain = await self.working()
        path = os.path.join(self.work, "notes.txt")
        answer = await self.hook(brain, "Read", {"file_path": path}, "t1")
        self.assertEqual(answer["hookEventName"], "PreToolUse")
        self.assertEqual(answer["permissionDecision"], "allow")
        start = self.of("tool_start")
        self.assertEqual(len(start), 1)
        self.assertEqual(set(start[0]), {"id", "tool", "label", "args"})
        self.assertEqual((start[0]["id"], start[0]["tool"], start[0]["args"]), ("t1", "Read", {"file_path": path}))
        self.assertTrue(start[0]["label"])
        receipt = brain.turn_receipts()[-1]
        self.assertEqual((receipt["id"], receipt["name"], receipt["args"], receipt["ok"], receipt["output"]),
                         ("t1", "Read", {"file_path": path}, None, ""))
        self.assertIsInstance(receipt["at"], float)

        await self.feed(tool_result("t1", [{"type": "text", "text": "3 lines"}]))
        end = self.of("tool_end")
        self.assertEqual(len(end), 1)
        self.assertEqual(set(end[0]), {"id", "ok", "output", "ms"})
        self.assertEqual((end[0]["id"], end[0]["ok"], end[0]["output"]), ("t1", True, "3 lines"))
        self.assertGreaterEqual(end[0]["ms"], 0)
        self.assertEqual(brain.turn_receipts()[-1]["ok"], True)

        await self.feed(done())
        run = self.of("run")[-1]
        self.assertEqual(set(run) - {"self"}, {"mode", "trigger", "status", "error_kind", "steps", "tool_calls",
                                                "tool_errors", "held", "refused", "duration_ms", "tools", "attempts"})
        # Round 4 (R3-AI-7): the one call is one attempt row, with its tool, its time and how it ended.
        self.assertEqual([(row["n"], row["tool"], row["status"]) for row in run["attempts"]], [(1, "Read", "ok")])
        self.assertGreaterEqual(run["attempts"][0]["ms"], 0)
        self.assertEqual((run["mode"], run["trigger"], run["status"], run["error_kind"]), ("classic", "user", "completed", ""))
        self.assertEqual((run["tool_calls"], run["tool_errors"], run["held"], run["refused"]), (1, 0, 0, 0))
        self.assertEqual([{k: v for k, v in tool.items() if k != "ms"} for tool in run["tools"]], [{"name": "Read", "calls": 1, "errors": 0}])
        self.assertGreaterEqual(run["duration_ms"], 0)

    async def test_a_refused_call_is_no_step_and_counts_as_refused(self) -> None:
        brain = await self.working()
        answer = await self.hook(brain, hostos.SHELL_TOOL, {"command": "format d:"}, "t1")
        self.assertEqual(answer["permissionDecision"], "deny")
        self.assertTrue(answer["permissionDecisionReason"].startswith("REFUSED"))
        await self.feed(tool_result("t1", answer["permissionDecisionReason"], is_error=True), done())
        self.assertEqual(self.of("tool_start"), [])
        self.assertEqual(self.of("tool_end"), [])
        run = self.of("run")[-1]
        self.assertEqual((run["tool_calls"], run["refused"]), (0, 1))
        # Round 4 (R3-AI-7): the refused call is a row too, named by the tool the brain asked for.
        self.assertEqual([(row["tool"], row["status"]) for row in run["attempts"]], [(hostos.SHELL_TOOL, "refused")])

    async def test_a_turn_with_only_talk_sends_no_run(self) -> None:
        await self.working()
        await self.feed(text_delta("Hello"), *message_end(), done())
        self.assertEqual(self.of("run"), [])

    async def test_the_can_use_tool_path_decides_the_same_way(self) -> None:
        brain = await self.working()
        refused = await brain._can_use_tool(hostos.SHELL_TOOL, {"command": "format d:"}, SimpleNamespace(tool_use_id="t2"))
        self.assertIsInstance(refused, agent.PermissionResultDeny)
        allowed = await brain._can_use_tool("Read", {"file_path": os.path.join(self.work, "a.txt")}, SimpleNamespace(tool_use_id="t3"))
        self.assertIsInstance(allowed, agent.PermissionResultAllow)


class Background(BrainCase):
    async def test_a_long_command_goes_to_the_background_and_shows_as_a_job(self) -> None:
        brain = await self.working()
        answer = await self.hook(brain, hostos.SHELL_TOOL, {"command": "Start-Sleep -Seconds 30", "description": "Waiting"}, "t1")
        self.assertEqual(answer["permissionDecision"], "allow")
        self.assertEqual(answer["updatedInput"]["run_in_background"], True)
        await self.feed(TaskStartedMessage(subtype="task_started", data={}, task_id="j1", description="Waiting for the copy",
                                           uuid="u", session_id="s", tool_use_id="t1"))
        self.assertEqual(self.of("job_start"), [{"id": "j1", "label": "Waiting for the copy", "running": 1}])
        self.assertEqual(brain.jobs, ["Waiting for the copy"])
        await self.feed(TaskNotificationMessage(subtype="task_notification", data={}, task_id="j1", status="completed",
                                                output_file="", summary="", uuid="u", session_id="s"))
        self.assertEqual(self.of("job_end"), [{"id": "j1", "label": "Waiting for the copy", "status": "completed", "running": 0}])

    async def test_a_foreground_task_from_the_sdk_is_not_a_job(self) -> None:
        await self.working()
        await self.feed(TaskStartedMessage(subtype="task_started", data={}, task_id="j2", description="x",
                                           uuid="u", session_id="s", tool_use_id="never-moved"))
        self.assertEqual(self.of("job_start"), [])

    async def test_a_reminder_is_kept_on_disk_when_the_notebook_is(self) -> None:
        brain = await self.working(persist=True, session_id="11111111-2222-3333-4444-555555555555")
        answer = await self.hook(brain, schedules.CREATE_TOOL, {"cron": "0 9 * * *", "prompt": "Call mum", "recurring": False}, "t1")
        self.assertEqual(answer["permissionDecision"], "allow")
        self.assertEqual(answer["updatedInput"]["durable"], True)
        self.assertEqual(answer["updatedInput"]["prompt"], "Call mum")


class Hooks(BrainCase):
    async def test_a_failed_tool_gets_a_note_for_the_brain(self) -> None:
        brain = await self.working()
        out = await brain._post_tool_use({"hook_event_name": "PostToolUseFailure", "tool_name": "Read", "error": "boom"}, "t9", None)
        self.assertEqual(out["hookSpecificOutput"]["hookEventName"], "PostToolUseFailure")
        self.assertEqual(out["hookSpecificOutput"]["additionalContext"], honesty.failure_note("Read", "boom"))
        for data in ({"hook_event_name": "PostToolUseFailure", "tool_name": "mcp__jarvis__recall", "error": "x"},
                     {"hook_event_name": "PostToolUseFailure", "tool_name": "Read", "error": "x", "is_interrupt": True},
                     {"hook_event_name": "PostToolUse", "tool_name": "Read", "tool_response": "fine"}):
            self.assertEqual(await brain._post_tool_use(data, "t10", None), {})

    async def test_pre_compact_hands_the_summary_instructions(self) -> None:
        brain = await self.working()
        self.assertEqual(await brain._pre_compact({"trigger": "auto"}, None, None), {"systemMessage": COMPACT_INSTRUCTIONS})
        self.assertEqual(await brain._pre_compact(None, None, None), {"systemMessage": COMPACT_INSTRUCTIONS})


class Stream(BrainCase):
    async def test_thinking_text_and_reply_events(self) -> None:
        await self.working()
        await self.feed(thinking_delta("let me see"), text_delta("Hello there"), *message_end())
        kinds = [event for event, _ in self.events if event in ("thinking", "reply_start", "text", "reply_end")]
        self.assertEqual(kinds, ["thinking", "reply_start", "text", "reply_end"])
        self.assertEqual(self.of("thinking")[0], {"text": "let me see"})
        self.assertEqual("".join(d["text"] for d in self.of("text")), "Hello there")

    async def test_compact_status_and_boundary_reach_the_app(self) -> None:
        await self.working()
        await self.feed(SystemMessage(subtype="status", data={"status": "compacting"}))
        first = self.of("context")[-1]
        self.assertEqual(set(first), {"used", "limit", "window", "compacting", "summarized"})
        self.assertTrue(first["compacting"])
        await self.feed(SystemMessage(subtype="status", data={"status": "compacting"}))
        self.assertEqual(len(self.of("context")), 1)  # a repeated start is not told twice
        await self.feed(SystemMessage(subtype="compact_boundary", data={"compact_metadata": {"trigger": "auto"}}))
        last = self.of("context")[-1]
        self.assertEqual((last["compacting"], last["summarized"], last["compacted"], last["used"]), (False, True, True, 0))

    async def test_a_failed_compact_is_flagged(self) -> None:
        await self.working()
        await self.feed(SystemMessage(subtype="status", data={"status": "compacting"}),
                        SystemMessage(subtype="status", data={"status": None, "compact_result": "failed", "compact_error": "too long"}))
        self.assertTrue(self.of("context")[-1].get("compact_failed"))
        await self.feed(SystemMessage(subtype="status", data={"status": "compacting"}),
                        SystemMessage(subtype="status", data={"status": None, "compact_result": "failed", "compact_error": "aborted"}))
        self.assertNotIn("compact_failed", self.of("context")[-1])

    async def test_an_sdk_error_becomes_an_error_event_with_the_hint(self) -> None:
        await self.working()
        await self.feed(AssistantMessage(content=[TextBlock(text="Invalid key given")], model="m", error="authentication_failed"))
        errors = self.of("error")
        self.assertEqual(errors[-1]["kind"], "authentication_failed")
        self.assertTrue(errors[-1]["detail"].startswith("authentication_error invalid x-api-key"))
        self.assertIn("Invalid key given", errors[-1]["detail"])


class Bridge(BrainCase):
    async def bridged(self, name: str, answer):
        async def call_app(tool: str, args: dict) -> dict:
            if isinstance(answer, Exception):
                raise answer
            return answer

        brain = self.make(call_app=call_app, app_tools=[AppTool(name, "d", {"type": "object"})])
        made = brain._bridge_tool(AppTool(name, "d", {"type": "object"}))
        self.assertEqual(made.name, name)
        return await made.handler({"query": "x"})

    async def test_third_party_text_is_wrapped(self) -> None:
        out = await self.bridged("web_search", {"ok": True, "text": "Top result: tea"})
        self.assertFalse(out["is_error"])
        text = out["content"][-1]["text"]
        self.assertTrue(text.startswith("<<<UNTRUSTED web_search RESULT "))
        self.assertIn("Top result: tea", text)

    async def test_own_tool_text_is_not_wrapped(self) -> None:
        out = await self.bridged("manage_notes", {"ok": True, "text": "Saved the note."})
        self.assertEqual(out["content"][-1]["text"], "Saved the note.")

    async def test_a_failure_carries_the_do_not_guess_note(self) -> None:
        out = await self.bridged("web_search", {"ok": False, "text": "quota used up"})
        self.assertTrue(out["is_error"])
        self.assertEqual(out["content"][-1]["text"], f"quota used up\n\n{honesty.failure_note('web_search')}")
        crashed = await self.bridged("manage_notes", RuntimeError("socket closed"))
        self.assertTrue(crashed["is_error"])
        self.assertIn("manage_notes", crashed["content"][-1]["text"])
        self.assertIn("socket closed", crashed["content"][-1]["text"])

    async def test_asked_not_done_and_pictures(self) -> None:
        out = await self.bridged("media_control", {"ok": True, "text": "Sent play.", "checked": False})
        self.assertEqual(out["content"][-1]["text"], f"Sent play.\n\n{verify_done.asked_note('media_control')}")
        pic = await self.bridged("take_screenshot", {"ok": True, "text": "Here.", "image": {"data": "QUJD"}})
        self.assertEqual(pic["content"][0], {"type": "image", "data": "QUJD", "mimeType": "image/jpeg"})


class AppTools(BrainCase):
    async def test_tool_names(self) -> None:
        brain = self.make(life=SimpleNamespace(set_name=lambda n: n, character_id="c"))
        brain._undo = SimpleNamespace(max_changes=7)
        names = [brain._name_tool().name, brain._phone_tool().name, brain._capabilities_tool().name,
                 *(t.name for t in brain._undo_tools()), brain._research_tool().name]
        self.assertEqual(names, ["choose_my_name", "message_phone", "what_can_you_do", "undo_last_change",
                                 "list_recent_changes", "deep_research"])
        self.assertIn("7", brain._undo_tools()[1].description)
        self.assertEqual(brain._name_tool().input_schema["required"], ["name"])
        self.assertEqual(brain._phone_tool().input_schema["required"], ["text"])
        self.assertEqual(brain._research_tool().input_schema["properties"]["depth"]["enum"], ["quick", "normal", "deep"])

    async def test_the_phone_message_is_one_clipped_line(self) -> None:
        brain = self.make()
        sent: list = []
        with mock.patch("jarvis_voice.host.emit", lambda event, **fields: sent.append((event, fields))):
            handler = brain._phone_tool().handler
            out = await handler({"text": "  call   mum\n" + "x" * 400})
            empty = await handler({"text": "   "})
        self.assertNotIn("is_error", out)
        self.assertEqual(sent[0][0], "phone")
        self.assertEqual(len(sent[0][1]["text"]), 300)
        self.assertTrue(sent[0][1]["text"].startswith("call mum x"))
        self.assertTrue(empty["is_error"])
        self.assertEqual(len(sent), 1)

    async def test_choosing_a_name(self) -> None:
        brain = self.make(life=SimpleNamespace(set_name=lambda n: (n or "").strip() if len((n or "").strip()) >= 2 else "", character_id="female_soulmate"))
        handler = brain._name_tool().handler
        bad = await handler({"name": "Z"})
        self.assertTrue(bad["is_error"])
        brain._spoke = True
        good = await handler({"name": "Zoya"})
        self.assertNotIn("is_error", good)
        self.assertIn("Zoya", good["content"][0]["text"])
        self.assertEqual(self.of("life"), [{"character": "female_soulmate", "name": "Zoya"}])
        self.assertTrue(brain._hush_rest)

    async def test_undo_tools_use_the_store(self) -> None:
        calls: list = []

        class Store:
            max_changes = 5

            def undo(self, count, force):
                calls.append(("undo", count, force))
                return "Put back a.txt"

            def undo_turn(self, force):
                calls.append(("turn", force))
                return "Put back 3 files"

            def list_recent(self):
                raise OSError("disk gone")

        brain = self.make()
        brain._undo = Store()
        undo, listing = brain._undo_tools()
        self.assertEqual((await undo.handler({"count": "2", "force": "TRUE"}))["content"][0]["text"], "Put back a.txt")
        await undo.handler({"count": "many"})
        await undo.handler({"whole_request": True, "count": 9})
        self.assertEqual(calls, [("undo", 2, True), ("undo", 1, False), ("turn", False)])
        failed = await listing.handler({})
        self.assertTrue(failed["is_error"])
        self.assertIn("disk gone", failed["content"][0]["text"])

    async def test_capabilities_and_research_inputs(self) -> None:
        brain = self.make()
        out = await brain._capabilities_tool().handler({})
        self.assertTrue(out["content"][0]["text"])
        empty = await brain._research_tool().handler({"question": "  "})
        self.assertTrue(empty["is_error"])


if __name__ == "__main__":
    unittest.main()

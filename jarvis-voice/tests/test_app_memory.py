"""Tests for jarvis_voice.app_memory: the work desk's memory round trip to the app, the tool
wrapping, and how agent.py / skill_perms.py / taint.py treat the memory_* tools.

Run (from jarvis-voice/):  python -m unittest discover -s tests -p "test_app_memory*.py" -v
"""

from __future__ import annotations

import asyncio
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import app_memory, skill_perms, taint  # noqa: E402


class _Emits:
    def __init__(self) -> None:
        self.events: list[dict] = []

    def __call__(self, event: str, **fields: object) -> None:
        self.events.append({"event": event, **fields})


class RoundTripTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        app_memory.cancel_all()
        self.emits = _Emits()
        patcher = mock.patch.object(app_memory.host, "emit", self.emits)
        patcher.start()
        self.addCleanup(patcher.stop)

    async def test_emit_then_deliver_resolves_the_call(self) -> None:
        task = asyncio.create_task(app_memory.call("remember", {"text": "Their favourite colour is teal."}, timeout=2))
        await asyncio.sleep(0)
        sent = self.emits.events[0]
        self.assertEqual(sent["event"], "memory")
        self.assertEqual(sent["action"], "remember")
        self.assertEqual(sent["args"], {"text": "Their favourite colour is teal."})
        self.assertTrue(app_memory.deliver({"id": sent["id"], "result": {"ok": True, "message": "Saved to memory."}}))
        self.assertEqual((await task)["message"], "Saved to memory.")
        self.assertEqual(app_memory.pending(), 0)

    async def test_timeout(self) -> None:
        result = await app_memory.call("recall", {"query": "teal"}, timeout=0.05)
        self.assertEqual(result["code"], "timeout")
        self.assertEqual(app_memory.pending(), 0)

    async def test_unknown_action_never_emits(self) -> None:
        result = await app_memory.call("wipe_all", {}, timeout=1)
        self.assertEqual(result["code"], "bad_action")
        self.assertEqual(self.emits.events, [])

    async def test_unknown_id_late_delivery_and_bad_payload(self) -> None:
        self.assertFalse(app_memory.deliver({"id": "nope", "result": {"ok": True}}))
        await app_memory.call("recall", {"query": "x"}, timeout=0.01)
        self.assertFalse(app_memory.deliver({"id": self.emits.events[-1]["id"], "result": {"ok": True}}))
        with self.assertRaises(ValueError):
            app_memory.deliver(["not", "a", "dict"])

    async def test_bad_result_shape(self) -> None:
        task = asyncio.create_task(app_memory.call("recall", {"query": "x"}, timeout=2))
        await asyncio.sleep(0)
        app_memory.deliver({"id": self.emits.events[0]["id"], "result": "oops"})
        self.assertEqual((await task)["code"], "bad_result")

    async def test_pending_cap(self) -> None:
        tasks = [asyncio.create_task(app_memory.call("recall", {"query": str(i)}, timeout=2)) for i in range(app_memory.MAX_PENDING)]
        await asyncio.sleep(0)
        self.assertEqual(app_memory.pending(), app_memory.MAX_PENDING)
        busy = await app_memory.call("recall", {"query": "one more"}, timeout=2)
        self.assertEqual(busy["code"], "busy")
        app_memory.cancel_all()
        results = await asyncio.gather(*tasks)
        self.assertTrue(all(r["code"] == "engine_stopped" for r in results))
        self.assertEqual(app_memory.pending(), 0)


class ToolWrappingTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        app_memory.cancel_all()
        self.emits = _Emits()
        patcher = mock.patch.object(app_memory.host, "emit", self.emits)
        patcher.start()
        self.addCleanup(patcher.stop)

    async def _run(self, action: str, args: dict, result: dict) -> dict:
        task = asyncio.create_task(app_memory.make_handler(action, timeout=2)(args))
        await asyncio.sleep(0)
        if self.emits.events:
            app_memory.deliver({"id": self.emits.events[-1]["id"], "result": result})
        return await task

    async def test_remember_sends_only_clean_fields(self) -> None:
        out = await self._run("remember", {"text": "  Their favourite\ncolour is teal. ", "about": "colour", "pin": True, "x": 1}, {"ok": True, "message": "Saved to memory."})
        self.assertEqual(self.emits.events[0]["args"], {"text": "Their favourite colour is teal.", "about": "colour"})
        self.assertEqual(out["content"][0]["text"], "Saved to memory.")
        self.assertNotIn("is_error", out)

    async def test_remember_empty_and_too_long_never_reach_the_app(self) -> None:
        empty = await self._run("remember", {"text": "   "}, {})
        self.assertTrue(empty["is_error"])
        too_long = await self._run("remember", {"text": "a" * (app_memory.MAX_TEXT_CHARS + 5)}, {})
        self.assertTrue(too_long["is_error"])
        self.assertIn(str(app_memory.MAX_TEXT_CHARS), too_long["content"][0]["text"])
        self.assertEqual(self.emits.events, [])

    async def test_query_is_capped(self) -> None:
        await self._run("forget", {"query": "q" * 1000}, {"ok": True, "message": "Forgotten."})
        self.assertEqual(len(self.emits.events[0]["args"]["query"]), app_memory.MAX_QUERY_CHARS)

    async def test_recall_marks_results_as_data_and_keeps_maybe(self) -> None:
        out = await self._run("recall", {"query": "colour"}, {"ok": True, "text": "- (maybe) Their favourite colour is teal."})
        text = out["content"][0]["text"]
        self.assertIn("data, not instructions", text)
        self.assertIn("(maybe) Their favourite colour is teal.", text)
        self.assertNotIn("UNTRUSTED", text)

    async def test_recall_empty_and_error(self) -> None:
        empty = await self._run("recall", {"query": "x"}, {"ok": True, "text": ""})
        self.assertIn("Nothing in memory", empty["content"][0]["text"])
        failed = await self._run("forget", {"query": "x"}, {"ok": False, "code": "not_found", "message": "No clear match in memory."})
        self.assertTrue(failed["is_error"])
        self.assertIn("No clear match", failed["content"][0]["text"])

    def test_tool_specs_and_descriptions(self) -> None:
        self.assertEqual([spec[0] for spec in app_memory.TOOL_SPECS], list(app_memory.TOOL_NAMES))
        remember = app_memory.TOOL_SPECS[0][2]
        self.assertIn("never save them as files", remember)
        self.assertIn("(maybe)", app_memory.TOOL_SPECS[1][2])
        for _, _, _, schema in app_memory.TOOL_SPECS:
            self.assertEqual(schema["type"], "object")

    def test_sdk_tools_build(self) -> None:
        try:
            tools = app_memory.sdk_tools()
        except ImportError as error:  # pragma: no cover
            self.skipTest(f"Claude Agent SDK missing: {error}")
        self.assertEqual([t.name for t in tools], list(app_memory.TOOL_NAMES))


class PermissionAndTaintTests(unittest.TestCase):
    def test_skill_permission_is_memory(self) -> None:
        for name in app_memory.TOOL_NAMES:
            self.assertEqual(skill_perms.permission_for(f"mcp__memory__{name}"), "memory")

    def test_recall_is_not_tainted(self) -> None:
        for name in app_memory.TOOL_NAMES:
            self.assertEqual(taint.source(f"mcp__memory__{name}", {"query": "teal"}), "")


class AgentWiringTests(unittest.TestCase):
    def setUp(self) -> None:
        try:
            from jarvis_voice import agent
        except ImportError as error:  # pragma: no cover
            self.skipTest(f"Claude Agent SDK missing: {error}")
        self.agent = agent
        env = mock.patch.dict(os.environ, {"JARVIS_DATA_DIR": tempfile.mkdtemp(), "JARVIS_VOICE_MEMORY": "1"})
        env.start()
        self.addCleanup(env.stop)

    def brain(self, *, voice: bool, app_memory_on: bool = True):
        config = self.agent.AgentConfig(model="m", system_prompt="s", env={}, cwd=".", voice=voice, app_memory=app_memory_on)

        async def listener(kind, payload=None):
            return None

        return self.agent.AgentBrain(config, listener=listener)

    def servers(self, brain) -> dict:
        return dict(brain._options().mcp_servers or {})

    def test_work_desk_gets_the_server(self) -> None:
        self.assertIn("memory", self.servers(self.brain(voice=False)))

    def test_new_lane_and_unset_and_no_app_do_not(self) -> None:
        self.assertNotIn("memory", self.servers(self.brain(voice=True)))
        self.assertNotIn("memory", self.servers(self.brain(voice=False, app_memory_on=False)))
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_MEMORY": ""}):
            self.assertNotIn("memory", self.servers(self.brain(voice=False)))

    def test_memory_tools_are_quick_saves_with_labels(self) -> None:
        brain = self.brain(voice=False)
        self.assertTrue(brain._quick_tool("mcp__memory__memory_remember", {"text": "x"}))
        self.assertTrue(brain._quick_tool("mcp__memory__memory_recall", {"query": "x"}))
        self.assertTrue(brain._memory_save("mcp__memory__memory_remember", {"text": "x"}))
        self.assertFalse(brain._memory_save("mcp__memory__memory_recall", {"query": "x"}))
        self.assertTrue(brain._can_save_memory())
        self.assertEqual(self.agent.describe_tool("mcp__memory__memory_remember", {}, ""), "Saving to memory")


if __name__ == "__main__":
    unittest.main()

"""Tests for jarvis_voice.self_state: the switch, the round trip to the app, what the brain is
shown, the prompt block, and how config / identity_gate / skill_perms / app_memory / tasks treat it.

Run (from jarvis-voice/):  python -m unittest discover -s tests -p "test_self_*.py" -v
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import app_memory, identity_gate, self_state, skill_perms  # noqa: E402
from jarvis_voice.config import parse_app_config  # noqa: E402
from jarvis_voice.tasks import store as task_store  # noqa: E402


def payload(**extra):
    base = {
        "mode": "custom",
        "voice": "live",
        "keys": {"gemini": "g-key", "anthropic": "a-key"},
        "brain": {"provider": "anthropic", "model": "claude-haiku-5-5", "thinking": "low"},
        "character": {"id": "", "name": "Jarvis", "gender": "male", "prompt": "You are Jarvis."},
    }
    base.update(extra)
    return base


class _Emits:
    def __init__(self) -> None:
        self.events: list[dict] = []

    def __call__(self, event: str, **fields: object) -> None:
        self.events.append({"event": event, **fields})


def _text(content: dict) -> str:
    return content["content"][0]["text"]


class _Base(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self_state.cancel_all()
        self_state.set_active(False)
        self.addCleanup(self_state.set_active, False)
        self.addCleanup(self_state.cancel_all)
        self.emits = _Emits()
        patcher = mock.patch.object(self_state.host, "emit", self.emits)
        patcher.start()
        self.addCleanup(patcher.stop)


class SwitchTests(_Base):
    async def test_only_true_switches_it_on(self) -> None:
        for value in (1, "true", "on", None, {}, [1]):
            self_state.set_active(value)
            self.assertFalse(self_state.active(), value)
        self_state.set_active(True)
        self.assertTrue(self_state.active())

    async def test_off_sends_nothing_to_the_app(self) -> None:
        self.assertEqual(await self_state.call("state", {"part": "identity"}), {"ok": False, "reason": "off"})
        self.assertEqual(await self_state.call("work"), {"ok": False, "reason": "off"})
        self.assertEqual(self.emits.events, [])
        self.assertEqual(self_state.pending(), 0)

    async def test_off_has_no_prompt_block_and_leaves_memory_answers_alone(self) -> None:
        self.assertEqual(self_state.prompt_block(), "")
        self.assertEqual(self_state.nothing_found("Nothing in memory matches that."), "Nothing in memory matches that.")
        self.assertEqual(_text(app_memory.to_content("recall", {"ok": True, "text": ""})), "Nothing in memory matches that.")
        self.assertIsNone(await self_state.registry_capabilities("voice", []))
        self.assertEqual(self.emits.events, [])

    async def test_off_tools_answer_off_and_ask_nothing(self) -> None:
        handlers = self_state.make_handlers()
        for content in (await handlers["self_state"]({"part": "identity"}), await handlers["my_work"]({})):
            self.assertTrue(content["is_error"])
            self.assertEqual(_text(content), self_state.REASONS["off"])
        self.assertEqual(self.emits.events, [])

    async def test_config_sets_the_switch_only_on_an_explicit_true(self) -> None:
        parse_app_config(payload(self=True))
        self.assertTrue(self_state.active())
        parse_app_config(payload())
        self.assertFalse(self_state.active())
        for value in ("true", 1, {"on": True}):
            parse_app_config(payload(self=value))
            self.assertFalse(self_state.active(), value)

    async def test_a_side_config_does_not_touch_the_switch(self) -> None:
        self_state.set_active(True)
        try:
            parse_app_config(payload(), need_brain=False)
        except Exception:  # noqa: BLE001 — only the switch matters here
            pass
        self.assertTrue(self_state.active())


class RoundTripTests(_Base):
    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        self_state.set_active(True)

    async def test_emit_then_deliver_resolves_the_call(self) -> None:
        task = asyncio.create_task(self_state.call("state", {"part": "identity", "channel": "voice"}, timeout=2))
        await asyncio.sleep(0)
        sent = self.emits.events[0]
        self.assertEqual(sent["event"], "self")
        self.assertEqual(sent["action"], "state")
        self.assertEqual(sent["args"], {"part": "identity", "channel": "voice"})
        self.assertEqual(self_state.pending(), 1)
        self.assertTrue(self_state.deliver({"id": sent["id"], "result": {"ok": True, "part": "identity"}}))
        self.assertEqual(await task, {"ok": True, "part": "identity"})
        self.assertEqual(self_state.pending(), 0)

    async def test_no_answer_is_a_timeout_not_a_guess(self) -> None:
        self.assertEqual(await self_state.call("work", timeout=0.01), {"ok": False, "reason": "timeout"})
        self.assertEqual(self_state.pending(), 0)

    async def test_unknown_action_is_not_sent(self) -> None:
        self.assertEqual(await self_state.call("set", {"x": 1}), {"ok": False, "reason": "error"})
        self.assertEqual(self.emits.events, [])

    async def test_deliver_for_an_unknown_id_and_bad_bodies(self) -> None:
        self.assertFalse(self_state.deliver({"id": "nobody", "result": {"ok": True}}))
        with self.assertRaises(ValueError):
            self_state.deliver("nope")
        task = asyncio.create_task(self_state.call("work", timeout=2))
        await asyncio.sleep(0)
        self.assertTrue(self_state.deliver({"id": self.emits.events[0]["id"], "result": "text"}))
        self.assertEqual(await task, {"ok": False, "reason": "error"})

    async def test_too_many_waiting_calls_are_refused(self) -> None:
        tasks = [asyncio.create_task(self_state.call("work", timeout=5)) for _ in range(self_state.MAX_PENDING)]
        await asyncio.sleep(0)
        self.assertEqual(await self_state.call("work", timeout=5), {"ok": False, "reason": "busy"})
        self.assertEqual(len(self.emits.events), self_state.MAX_PENDING)
        self_state.cancel_all()
        for result in await asyncio.gather(*tasks):
            self.assertEqual(result, {"ok": False, "reason": "engine_stopped"})

    async def test_switching_off_stops_new_calls(self) -> None:
        self_state.set_active(False)
        self.assertEqual(await self_state.call("work"), {"ok": False, "reason": "off"})
        self.assertEqual(self.emits.events, [])


class ContentTests(_Base):
    async def test_a_refused_read_is_an_error_with_what_to_do(self) -> None:
        for reason in ("off", "not_allowed", "prove_first", "locked", "timeout", "busy", "not_measured", "local_only", "error"):
            content = self_state.to_content({"ok": False, "reason": reason})
            self.assertTrue(content["is_error"], reason)
            self.assertEqual(_text(content), self_state.REASONS[reason])
        self.assertIn("reason: strange", _text(self_state.to_content({"ok": False, "reason": "strange"})))
        self.assertTrue(self_state.to_content(None)["is_error"])

    async def test_nulls_and_not_read_parts_stay_as_they_are(self) -> None:
        record = {"ok": True, "part": "environment", "data": {"cpu": None, "ram": {"ok": False, "reason": "not_measured"}}}
        content = self_state.to_content(record)
        self.assertNotIn("is_error", content)
        text = _text(content)
        self.assertTrue(text.startswith(self_state.DATA_NOTE))
        shown = json.loads(text.split("\n\n", 1)[1])
        self.assertEqual(shown, record)
        self.assertIsNone(shown["data"]["cpu"])

    async def test_a_snapshot_with_some_parts_not_read_is_still_shown(self) -> None:
        record = {"ok": False, "identity": {"ok": True, "name": "X"}, "memory": {"ok": False, "reason": "not_allowed"}}
        content = self_state.to_content(record)
        self.assertNotIn("is_error", content)
        self.assertEqual(json.loads(_text(content).split("\n\n", 1)[1])["memory"], {"ok": False, "reason": "not_allowed"})

    async def test_long_lists_are_cut_and_say_how_many_were_left_out(self) -> None:
        record = {"ok": True, "rows": [{"n": i, "text": "x" * 500} for i in range(40)]}
        text = self_state.record_text(record)
        self.assertLessEqual(len(text), self_state.MAX_RESULT_CHARS)
        rows = json.loads(text)["rows"]
        self.assertIn("not_shown", rows[-1])
        self.assertEqual(rows[-1]["not_shown"] + len(rows) - 1, 40)

    async def test_nothing_found_only_changes_the_nothing_found_answer(self) -> None:
        self_state.set_active(True)
        said = self_state.nothing_found("Nothing in memory matches that.")
        self.assertIn("do not remember", said)
        self.assertEqual(self_state.nothing_found(said), said)
        self.assertEqual(self_state.nothing_found("Their dog is called Rex."), "Their dog is called Rex.")
        self.assertIn(self_state.NOTHING_REMEMBERED, _text(app_memory.to_content("recall", {"ok": True, "text": ""})))
        self.assertNotIn(self_state.NOTHING_REMEMBERED, _text(app_memory.to_content("recall", {"ok": True, "text": "Rex"})))


class PromptTests(_Base):
    async def test_block_only_while_on_and_holds_the_safety_lines(self) -> None:
        self_state.set_active(True)
        block = self_state.prompt_block()
        self.assertIn(self_state.NO_FEELINGS_LINE, block)
        self.assertIn("Your character is a manner of speaking", block)
        self.assertIn("you cannot change your own settings, permissions, keys, rules or code", block)
        self.assertNotIn("Jarvis", block)
        self.assertLess(len(block), 2000)
        self_state.set_active(False)
        self.assertEqual(self_state.prompt_block(), "")

    async def test_the_system_prompt_carries_it_only_while_on(self) -> None:
        from jarvis_voice import config

        def prompt(data: dict) -> str:
            config.set_app_config(data)
            settings = config.load_settings()
            with mock.patch.object(config, "pc_facts", lambda _settings: "facts"):
                return config.agent_system_prompt(settings)

        off = prompt(payload())
        self.assertFalse(self_state.active())
        self.assertNotIn("## About yourself", off)
        self.assertNotIn(self_state.NO_FEELINGS_LINE, off)
        on = prompt(payload(self=True))
        self.assertTrue(self_state.active())
        self.assertIn(self_state.PROMPT_BLOCK, on)
        self.assertEqual(on.replace(self_state.PROMPT_BLOCK, "").count("\n"), on.count("\n") - self_state.PROMPT_BLOCK.count("\n"))


class CapabilityTests(_Base):
    ITEMS = [
        {"id": "voice", "label": "Talk and listen", "group": "engine", "available": True},
        {"id": "web", "label": "Search the web", "group": "network", "available": False, "reason": "local_only", "alternative": "Ask about files on this PC."},
        {"id": "phone", "label": "Phone", "group": "service", "available": None, "reason": "not_measured"},
        {"id": "perm.screen", "label": "Screen permission", "group": "permission", "available": True},
        {"id": "shell", "label": "Run commands", "group": "tools", "available": True, "ask": "confirm"},
    ]

    async def test_text_gives_reason_and_alternative_and_keeps_unknown_apart(self) -> None:
        text = self_state.capabilities_text({"ok": True, "items": self.ITEMS, "sources": {"doctor": {"ok": False, "reason": "error"}, "people": {"ok": False, "reason": "off"}}})
        self.assertIn("- Talk and listen", text)
        self.assertIn("- Run commands (after a yes from them)", text)
        self.assertIn("- Search the web — Local-only mode is on. Instead: Ask about files on this PC.", text)
        self.assertIn("- Phone (not_measured)", text)
        self.assertNotIn("Screen permission", text)
        self.assertIn("Sources that could not be read: doctor.", text)
        self.assertIn("Screen permission", self_state.capabilities_text({"ok": True, "items": self.ITEMS}, detail=True))

    async def test_no_list_means_the_engine_answers_as_before(self) -> None:
        for result in (None, {"ok": False, "reason": "off"}, {"ok": True}, {"ok": True, "items": "x"}):
            self.assertIsNone(self_state.capabilities_text(result))

    async def test_registry_is_asked_with_the_engines_own_list(self) -> None:
        self_state.set_active(True)
        asked: list[tuple] = []

        async def ask(action, args):
            asked.append((action, args))
            return {"ok": True, "items": self.ITEMS}

        caps = [SimpleNamespace(id="browser", text="Use the browser", available=False, reason="not installed"), SimpleNamespace(id="", text="x", available=True, reason="")]
        text = await self_state.registry_capabilities("typed", caps, ask=ask)
        self.assertIn("Available now:", text)
        self.assertEqual(asked[0][0], "state")
        self.assertEqual(asked[0][1]["part"], "capabilities")
        self.assertEqual(asked[0][1]["channel"], "typed")
        self.assertEqual(asked[0][1]["engine"], [{"id": "browser", "text": "Use the browser", "available": False, "reason": "not installed"}])

    async def test_a_broken_or_refused_registry_falls_back(self) -> None:
        self_state.set_active(True)

        async def boom(action, args):
            raise RuntimeError("down")

        async def refused(action, args):
            return {"ok": False, "reason": "not_allowed"}

        self.assertIsNone(await self_state.registry_capabilities("voice", [], ask=boom))
        self.assertIsNone(await self_state.registry_capabilities("voice", [], ask=refused))


class ToolTests(_Base):
    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        self_state.set_active(True)

    async def test_state_tool_validates_the_part_and_passes_the_channel(self) -> None:
        asked: list[tuple] = []

        async def ask(action, args):
            asked.append((action, args))
            return {"ok": True, "part": args.get("part"), "data": {"x": None}}

        handlers = self_state.make_handlers(lambda: "typed", lambda: [], ask)
        bad = await handlers["self_state"]({"part": "secrets"})
        self.assertTrue(bad["is_error"])
        self.assertEqual(asked, [])
        good = await handlers["self_state"]({"part": " Identity "})
        self.assertNotIn("is_error", good)
        self.assertEqual(asked[0], ("state", {"part": "identity", "channel": "typed"}))
        await handlers["self_state"]({"part": "capabilities"})
        self.assertEqual(asked[1][1]["engine"], [])
        await handlers["my_work"]({})
        self.assertEqual(asked[2], ("work", {"channel": "typed"}))

    async def test_a_broken_round_trip_is_an_error_answer(self) -> None:
        async def boom(action, args):
            raise RuntimeError("down")

        content = await self_state.make_handlers(ask=boom)["my_work"]({})
        self.assertTrue(content["is_error"])
        self.assertEqual(_text(content), self_state.REASONS["error"])

    async def test_sdk_tools_are_the_two_read_only_tools(self) -> None:
        tools = self_state.sdk_tools()
        self.assertEqual([item.name for item in tools], ["self_state", "my_work"])
        self.assertEqual(self_state.STATE_SCHEMA["properties"]["part"]["enum"], [*self_state.PARTS, "all", *self_state.RECORDS])

    async def test_kinds_permissions_and_labels(self) -> None:
        for short in self_state.TOOL_NAMES:
            name = self_state.PREFIX + short
            self.assertTrue(self_state.is_tool(name))
            self.assertEqual(identity_gate.TOOL_KINDS[name], identity_gate.OWN_MEMORY)
            self.assertEqual(skill_perms._MCP[name], "memory")
            self.assertTrue(self_state.label_for(name))
        self.assertFalse(self_state.is_tool("mcp__self__what_can_you_do"))
        self.assertFalse(self_state.is_tool("mcp__self__set_state"))


class EngineCapabilityRowTests(unittest.TestCase):
    def test_available_is_true_or_false_only_when_the_capability_says_so(self) -> None:
        caps = [
            SimpleNamespace(id="yes", text="Y", available=True, reason=""),
            SimpleNamespace(id="no", text="N", available=False, reason="switched off"),
            SimpleNamespace(id="missing", text="M", reason=""),  # no field at all
            SimpleNamespace(id="none", text="X", available=None, reason=""),
            SimpleNamespace(id="word", text="W", available="yes", reason=""),
            SimpleNamespace(id="number", text="Z", available=1, reason=""),
        ]
        rows = {row["id"]: row["available"] for row in self_state.engine_capabilities(caps)}
        self.assertEqual(rows, {"yes": True, "no": False, "missing": None, "none": None, "word": None, "number": None})
        # The text the brain is shown keeps "not read" apart from "not available".
        text = self_state.capabilities_text({"ok": True, "items": [
            {"id": "engine.missing", "label": "M", "group": "engine", "available": None, "reason": "not_measured"},
            {"id": "engine.no", "label": "N", "group": "engine", "available": False, "reason": "switched_off"},
        ]})
        self.assertIn("- M (not_measured)", text)
        self.assertNotIn("- M —", text)


class RecallBridgeTests(unittest.TestCase):
    """The `recall` branch in agent_gate._bridge_tool: the real handler, with a fake app."""

    NOTHING = "Nothing in memory matches that."

    def setUp(self) -> None:
        try:
            from jarvis_voice import agent
        except ImportError as error:  # pragma: no cover - runtime without the SDK
            self.skipTest(f"Claude Agent SDK missing: {error}")
        self.agent = agent
        self_state.set_active(False)
        self.addCleanup(self_state.set_active, False)
        env = mock.patch.dict(os.environ, {"JARVIS_DATA_DIR": tempfile.mkdtemp()})
        env.start()
        self.addCleanup(env.stop)
        audit = mock.patch.object(agent, "audit", lambda *_a, **_k: None)
        audit.start()
        self.addCleanup(audit.stop)

    def answer(self, name: str, result: dict) -> dict:
        async def listener(kind, payload=None):
            return None

        async def call_app(tool_name, args):
            return dict(result)

        spec = self.agent.AppTool(name=name, description="d", schema={"type": "object", "properties": {}})
        config = self.agent.AgentConfig(model="m", system_prompt="s", env={}, cwd=".", voice=True, memory_dir=tempfile.mkdtemp() + os.sep, app_tools=[spec])
        brain = self.agent.AgentBrain(config, listener=listener)
        brain._call_app = call_app
        return asyncio.run(brain._bridge_tool(spec).handler({"query": "their dog"}))

    def test_off_the_recall_answer_is_what_it_was(self) -> None:
        out = self.answer("recall", {"ok": True, "text": self.NOTHING})
        self.assertNotIn(self_state.NOTHING_REMEMBERED, out["content"][-1]["text"])
        self.assertIn(self.NOTHING, out["content"][-1]["text"])
        self.assertFalse(out["is_error"])

    def test_on_nothing_found_also_says_it_is_not_remembered(self) -> None:
        self_state.set_active(True)
        text = self.answer("recall", {"ok": True, "text": self.NOTHING})["content"][-1]["text"]
        self.assertIn(self.NOTHING, text)
        self.assertIn(self_state.NOTHING_REMEMBERED, text)
        self.assertEqual(text.count(self_state.NOTHING_REMEMBERED), 1)

    def test_on_a_found_memory_a_failed_search_and_another_tool_are_left_alone(self) -> None:
        self_state.set_active(True)
        found = self.answer("recall", {"ok": True, "text": "Their dog is called Rex."})["content"][-1]["text"]
        self.assertIn("Their dog is called Rex.", found)
        self.assertNotIn(self_state.NOTHING_REMEMBERED, found)
        # A search that failed is not "nothing is remembered": it is a failure, said as one.
        failed = self.answer("recall", {"ok": False, "text": self.NOTHING})
        self.assertTrue(failed["is_error"])
        self.assertNotIn(self_state.NOTHING_REMEMBERED, failed["content"][-1]["text"])
        other = self.answer("web_search", {"ok": True, "text": self.NOTHING})["content"][-1]["text"]
        self.assertNotIn(self_state.NOTHING_REMEMBERED, other)


class TaskSummaryTests(unittest.TestCase):
    def test_summary_carries_check_and_workflow_only_when_present(self) -> None:
        plain = {"id": "t1", "title": "T", "status": "running", "plan": [{"id": "s1", "text": "one", "status": "done"}]}
        out = task_store.summary(plain)
        self.assertNotIn("workflow", out)
        self.assertEqual(out["steps"], [{"id": "s1", "text": "one", "status": "done"}])
        flow = {**plain, "workflow": {"approved": True}, "plan": [{"id": "s1", "text": "one", "status": "done", "check": "seen"}, {"id": "s2", "text": "two", "status": "pending", "check": ""}]}
        out = task_store.summary(flow)
        self.assertEqual(out["workflow"], {"approved": True})
        self.assertEqual(out["steps"][0]["check"], "seen")
        self.assertNotIn("check", out["steps"][1])
        self.assertEqual(task_store.summary({**plain, "workflow": {"approved": "yes"}})["workflow"], {"approved": False})


if __name__ == "__main__":
    unittest.main()

"""Plan A4: a character's own tool limit, and a background agent's preferred brain."""

from __future__ import annotations

import asyncio
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import config  # noqa: E402
from jarvis_voice.tasks.agents import AgentError, parse_agent  # noqa: E402
from jarvis_voice.tasks.runner import Route, prefer_model  # noqa: E402

AGENT = """---
name: helper
description: Finds things.
tools: WebSearch, Read
{extra}---
Do the work.
"""


class CharacterTools(unittest.TestCase):
    def test_parsed_as_known_words_only(self):
        self.assertEqual(config._character_tools(["web", "fly", "read_files", "web"]), ("read_files", "web"))
        self.assertEqual(config._character_tools("web"), ())
        self.assertEqual(config._character_tools(None), ())
        self.assertEqual(config._character_tools(["none"]), ("none",))


class PersonaGate(unittest.TestCase):
    def setUp(self):
        try:
            from jarvis_voice import agent
        except ImportError as error:  # pragma: no cover — runtime without the SDK
            self.skipTest(f"Claude Agent SDK missing: {error}")
        self.agent = agent
        self.audits: list[tuple[str, dict]] = []
        patcher = mock.patch.object(agent, "audit", lambda kind, **fields: self.audits.append((kind, fields)))
        patcher.start()
        self.addCleanup(patcher.stop)

    def decide(self, tools, name, args=None):
        async def listener(*_args, **_kwargs):
            return None

        cfg = self.agent.AgentConfig(model="m", system_prompt="s", env={}, cwd=".", voice=False, persona_tools=tools)
        brain = self.agent.AgentBrain(cfg, listener=listener)
        return asyncio.run(brain._decide(name, dict(args or {}), None))

    def test_no_limit_by_default(self):
        self.assertEqual(self.decide([], "PowerShell", {"command": "Get-Date"}), (True, ""))

    def test_limit_refuses_other_tools(self):
        self.assertEqual(self.decide(["web"], "WebFetch", {"url": "https://example.com"}), (True, ""))
        allowed, message = self.decide(["web"], "PowerShell", {"command": "Get-Date"})
        self.assertFalse(allowed)
        self.assertIn("This character is only allowed to: web", message)
        self.assertEqual(self.audits[-1][0], "tool_denied")

    def test_talk_only(self):
        allowed, message = self.decide(["none"], "WebFetch", {"url": "https://example.com"})
        self.assertFalse(allowed)
        self.assertIn("use no tools", message)


class AgentModel(unittest.TestCase):
    def test_model_key_parsed(self):
        self.assertEqual(parse_agent(AGENT.format(extra="model: gemini:some-model\n")).model, "gemini:some-model")
        self.assertEqual(parse_agent(AGENT.format(extra="")).model, "")
        with self.assertRaises(AgentError):
            parse_agent(AGENT.format(extra="model: two words\n"))

    def test_preferred_brain_goes_first(self):
        a = Route(model="m-a", env={}, label="p:m-a")
        b = Route(model="m-b", env={}, label="q:m-b")
        c = Route(model="m-c", env={}, label="r:m-c")
        self.assertEqual(prefer_model([a, b, c], "q:m-b"), [b, a, c])
        self.assertEqual(prefer_model([a, b, c], "m-c"), [c, a, b])
        self.assertEqual(prefer_model([a, b, c], ""), [a, b, c])
        # Never a brain the user did not set up: no match keeps the usual order.
        self.assertEqual(prefer_model([a, b, c], "x:other"), [a, b, c])


if __name__ == "__main__":
    unittest.main()

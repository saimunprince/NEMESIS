"""Lean mode reads web pages: browse_open / browse_read when the app's browser is there and they fit."""

from __future__ import annotations

import asyncio
import os
import unittest
from unittest import mock

from jarvis_voice import browser, config, lean
from tests.test_lean import ClearCache, _settings

BUILTIN = ["PowerShell", "Read", "Write", "Edit", "TaskStop", "CronCreate", "CronList", "CronDelete"]


def _plan(settings, browse):
    return lean.plan_for(settings, full_prompt=config.agent_system_prompt(settings), builtin_tools=list(BUILTIN), browse=browse)


class LeanBrowse(ClearCache):
    def test_offered_when_the_browser_is_there_and_named_in_the_prompt(self) -> None:
        plan = _plan(_settings(), True)
        self.assertTrue(plan.browse)
        self.assertIn("browse_open", plan.prompt)
        self.assertEqual(plan.breakdown["browse_tools"], lean.BROWSE_TOOL_TOKENS)

    def test_not_offered_without_the_browser_or_without_room(self) -> None:
        self.assertFalse(_plan(_settings(), False).browse)
        settings = _settings()
        lean._cache[lean._key(settings.brain.url, settings.brain.model)] = 2048
        self.assertFalse(_plan(settings, True).browse)
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_BROWSER": ""}):
            self.assertFalse(_plan(_settings(), None).browse)

    def test_only_open_and_read_short_descriptions_and_the_answer_is_cut(self) -> None:
        tools = browser.sdk_tools(only=lean.LEAN_BROWSE_TOOLS, descriptions=lean.LEAN_BROWSE_DESCRIPTIONS, fit=lambda text: text[:50])
        self.assertEqual([t.name for t in tools], ["browse_open", "browse_read"])
        self.assertEqual(tools[0].description, lean.LEAN_BROWSE_DESCRIPTIONS["browse_open"])

        async def fake_call(action, args, timeout):
            return {"ok": True, "url": "https://example.com/", "title": "Example", "text": "word " * 500}

        with mock.patch.object(browser, "call", fake_call):
            answer = asyncio.run(tools[1].handler({}))
        self.assertLessEqual(len(answer["content"][0]["text"]), 50)

    def test_the_full_setup_is_unchanged(self) -> None:
        self.assertEqual(len(browser.sdk_tools()), len(browser.TOOL_SPECS))


if __name__ == "__main__":
    unittest.main()

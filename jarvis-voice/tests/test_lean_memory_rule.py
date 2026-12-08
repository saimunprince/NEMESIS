"""Lean mode's memory rule (lean.LEAN_MEMORY_RULE) with a memory folder.

Live on 7 Dec, hunter-fast (8k window) answered "remember that my favourite colour is teal" in
words and never called Write, most of all when that was the session's first line. Lean mode now
gives it a one-argument `remember` (and `recall`), and the rule shows the call written out.

Run from jarvis-voice/ with the engine's venv:

    python -m unittest tests.test_lean_memory_rule -v
"""

from __future__ import annotations

import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from jarvis_voice import config, lean  # noqa: E402
from test_lean import ClearCache, _settings  # noqa: E402


class TestLeanMemoryRule(ClearCache):
    BUILTIN = ["PowerShell", "Read", "Write", "Edit", "TaskStop"]

    def _plan(self, settings):
        with mock.patch.object(lean, "context_size", lambda url, model: (8192, "server")):
            return lean.plan_for(settings, full_prompt=config.agent_system_prompt(settings), builtin_tools=list(self.BUILTIN))

    def _folder(self) -> str:
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder, True)
        return folder

    def test_rule_shows_the_call_and_keeps_todos_out(self) -> None:
        plan = self._plan(_settings(memory_dir=self._folder()))
        self.assertIsNotNone(plan)
        self.assertIn('remember(fact="Their favourite food is biryani.")', plan.base_prompt)
        self.assertIn("Words alone save nothing", plan.base_prompt)
        self.assertIn("A to-do or a reminder is not a memory", plan.base_prompt)
        self.assertIn("call `recall` first", plan.base_prompt)
        self.assertNotIn("Write", plan.base_prompt.split("## Memory", 1)[1])

    def test_rule_formats_cleanly(self) -> None:
        text = lean.LEAN_MEMORY_RULE.format(dir="C:\m\\", tool="remember", recall="recall", forget="forget")
        self.assertNotIn("{", text)
        self.assertIn("Never save passwords", text)
        self.assertTrue(text.startswith("## Memory\n\n"))

    def test_no_memory_folder_keeps_rule_out(self) -> None:
        plan = self._plan(_settings())
        self.assertNotIn("Words alone save nothing", plan.base_prompt)
        self.assertEqual(plan.builtin_tools, [])

    def test_still_fits_the_window(self) -> None:
        plan = self._plan(_settings(memory_dir=self._folder()))
        self.assertLessEqual(plan.fixed_tokens + lean.TURN_ROOM, plan.budget)


if __name__ == "__main__":
    unittest.main()

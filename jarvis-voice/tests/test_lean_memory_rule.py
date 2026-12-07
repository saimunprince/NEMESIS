"""Lean mode's memory rule (lean.LEAN_MEMORY_RULE): a small model must be told plainly that
only the Write call saves, with a full example path, and what to do when MEMORY.md is missing.

Live on 7 Dec, hunter-fast (8k window) answered "remember that my favourite colour is teal" with
"I've noted it in MEMORY.md" in words and never called Write; with this wording it calls Write.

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

    def test_rule_says_only_write_saves_with_a_full_example_path(self) -> None:
        settings = _settings(memory_dir=self._folder())
        memory_dir = settings.agent.memory_dir
        plan = self._plan(settings)
        self.assertIsNotNone(plan)
        self.assertIn("only the Write tool saves", plan.base_prompt)
        self.assertIn(f"`{memory_dir}favourite_food.md`", plan.base_prompt)
        self.assertIn(f"`{memory_dir}<short_english_name>.md`", plan.base_prompt)
        self.assertIn("in that same reply", plan.base_prompt)

    def test_missing_memory_index_is_written(self) -> None:
        settings = _settings(memory_dir=self._folder())
        plan = self._plan(settings)
        self.assertIn(f"`{settings.agent.memory_dir}MEMORY.md`", plan.base_prompt)
        self.assertIn("Write it if it is not there yet", plan.base_prompt)

    def test_rule_formats_cleanly(self) -> None:
        text = lean.LEAN_MEMORY_RULE.format(dir="C:\\m\\")
        self.assertNotIn("{", text)
        self.assertIn("`C:\\m\\MEMORY.md`", text)
        self.assertIn("Never save passwords", text)
        self.assertTrue(text.startswith("## Memory\n\n"))

    def test_no_memory_folder_keeps_rule_out(self) -> None:
        plan = self._plan(_settings())
        self.assertNotIn("only the Write tool saves", plan.base_prompt)
        self.assertEqual(plan.builtin_tools, [])

    def test_still_fits_the_window(self) -> None:
        plan = self._plan(_settings(memory_dir=self._folder()))
        self.assertLessEqual(plan.fixed_tokens + lean.TURN_ROOM, plan.budget)


if __name__ == "__main__":
    unittest.main()

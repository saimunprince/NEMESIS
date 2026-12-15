"""Plan R8: a non-Claude brain gets older lines of the earlier talk cut short; Claude gets them whole."""

from __future__ import annotations

import unittest
from types import SimpleNamespace

from jarvis_voice import config


def _settings(provider: str, n: int) -> SimpleNamespace:
    turns = [SimpleNamespace(role="user" if i % 2 == 0 else "assistant", text=f"line {i} " + "word " * 80) for i in range(n)]
    return SimpleNamespace(brain=SimpleNamespace(provider=provider), agent=SimpleNamespace(history=turns, user_name="Rahim"))


class HistoryShortTest(unittest.TestCase):
    def test_older_lines_are_cut_for_other_brains(self):
        text = config.history_prompt(_settings("gemini", 30))
        lines = [line for line in text.splitlines() if line.startswith(("Rahim:", "You:"))]
        self.assertEqual(len(lines), 30)
        older, recent = lines[:18], lines[18:]
        self.assertTrue(all(line.endswith("…") and len(line) < 180 for line in older))
        self.assertTrue(all(not line.endswith("…") for line in recent))
        self.assertIn("line 0", older[0])

    def test_claude_gets_every_line_whole(self):
        text = config.history_prompt(_settings("anthropic", 30))
        self.assertNotIn("…", text)

    def test_short_chat_unchanged(self):
        self.assertNotIn("…", config.history_prompt(_settings("openrouter", 12)))


if __name__ == "__main__":
    unittest.main()

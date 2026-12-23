"""Plan D14: a spoken correction ("no, I meant...", "undo that") right after a turn.

The correction replaces the earlier request (never both), and "undo that" is done only through a
tool, with the usual approvals, or said plainly to be impossible. Both prompts (full and lean)
carry the rule, and both reach the brain in the real session prompt.
"""

from __future__ import annotations

import unittest

from jarvis_voice import config, lean
from tests.test_speech_languages import payload


class CorrectionRuleTests(unittest.TestCase):
    def test_full_prompt_says_a_correction_replaces_the_request(self):
        text = config.system_prompt(config.set_app_config(payload()))
        self.assertIn('"no, I meant…"', text)
        self.assertIn("takes the place of the earlier request", text)
        self.assertIn("not both", text)

    def test_full_prompt_keeps_undo_behind_tools_and_approvals(self):
        text = config.system_prompt(config.set_app_config(payload()))
        self.assertIn('"Undo that" asks you to reverse your last action; it is done with a tool and needs the same approvals as anything else', text)
        self.assertIn("Do not report anything as undone unless a tool undid it.", text)

    def test_lean_prompt_has_the_short_rule(self):
        text = lean.lean_prompt(config.set_app_config(payload()), "", "")
        self.assertIn("A correction right after a turn (\"no, I meant…\") replaces what they asked: do only the corrected request.", text)
        self.assertIn("Undo only with a tool, or say it cannot be undone.", text)


if __name__ == "__main__":
    unittest.main()

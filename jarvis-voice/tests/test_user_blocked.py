"""Plan A4: the user's own "never run" phrases reach the engine's command check."""

from __future__ import annotations

import unittest

from jarvis_voice import config, safety


class UserBlockedTest(unittest.TestCase):
    def tearDown(self):
        safety.set_user_blocked([])

    def test_a_blocked_phrase_is_refused_in_any_case_and_spacing(self):
        self.assertEqual(safety.review_powershell("Get-ChildItem C:\\Work").action, "allow")
        safety.set_user_blocked(["C:\\Work", "shutdown"])
        verdict = safety.review_powershell("Remove-Item  c:\\work\\notes.txt")
        self.assertEqual(verdict.action, "deny")
        self.assertIn("Settings > Safety", verdict.reason)
        self.assertEqual(safety.review_powershell("SHUTDOWN /s /t 0").action, "deny")
        self.assertEqual(safety.review_powershell("Get-Date").action, "allow")

    def test_the_config_carries_a_clean_list(self):
        payload = {
            "mode": "custom",
            "voice": "live",
            "keys": {"gemini": "g-key", "anthropic": "a-key"},
            "brain": {"provider": "anthropic", "model": "claude-haiku-5-5", "thinking": "low"},
            "character": {"id": "", "name": "Jarvis", "gender": "male", "prompt": "Be kind."},
            "blocked_commands": ["  shutdown  now ", "x", 5, "shutdown now", "format"],
        }
        app = config.parse_app_config(payload)
        self.assertEqual(app.blocked_commands, ["shutdown now", "format"])
        self.assertEqual(config.parse_app_config({**payload, "blocked_commands": None}).blocked_commands, [])

    def test_a_work_task_brings_the_list_with_it(self):
        # The work desk can run before any conversation sent the list, or after it changed.
        payload = {
            "mode": "custom",
            "voice": "live",
            "keys": {"gemini": "g-key", "anthropic": "a-key"},
            "brain": {"provider": "anthropic", "model": "claude-haiku-5-5"},
            "blocked_commands": ["zzblockedword"],
        }
        self.assertEqual(safety.review_powershell("echo zzblockedword-test", bash=True).action, "allow")
        config.work_settings(payload)
        self.assertEqual(safety.review_powershell("echo zzblockedword-test", bash=True).action, "deny")
        config.work_settings({**payload, "blocked_commands": []})
        self.assertEqual(safety.review_powershell("echo zzblockedword-test", bash=True).action, "allow")


if __name__ == "__main__":
    unittest.main()

"""what_did_i_miss (B10, the Windows notification reader) on the engine side.

Notifications are other people's and apps' words: the result taints the turn and gets the
untrusted envelope. In a skill it needs the `messages` permission, and the screen shows a plain label.

Run (from jarvis-voice/):  python -m unittest discover -s tests -p "test_notification_tool.py" -v
"""

from __future__ import annotations

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import skill_perms, taint  # noqa: E402

NAME = "mcp__jarvis__what_did_i_miss"


class Taint(unittest.TestCase):
    def test_notifications_taint_the_turn(self):
        self.assertEqual(taint.source(NAME, {}), taint.MESSAGES)


class SkillPermissions(unittest.TestCase):
    def test_needs_messages(self):
        self.assertEqual(skill_perms.permission_for(NAME), "messages")
        self.assertFalse(skill_perms.allowed(NAME, ["web", "memory"])[0])
        self.assertTrue(skill_perms.allowed(NAME, ["messages"])[0])
        self.assertNotIn("what_did_i_miss", skill_perms.APP_HARMLESS)


class AgentSide(unittest.TestCase):
    def setUp(self):
        try:
            from jarvis_voice import agent
        except ImportError as error:  # pragma: no cover — runtime without the SDK
            self.skipTest(f"Claude Agent SDK missing: {error}")
        self.agent = agent

    def test_envelope_and_label(self):
        self.assertIn("what_did_i_miss", self.agent.UNTRUSTED_APP_TOOLS)
        self.assertEqual(self.agent.describe_tool(NAME, {}), "Reading your notifications")


if __name__ == "__main__":
    unittest.main()

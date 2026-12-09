"""Mail reminders and calendar help (find_free_time, meeting_prep, track_reply, snooze_mail,
mail_reminders; ported from the owner's red-hawk repo) on the engine side.

Meeting prep and the snooze / reminder lists carry other people's words (attendees, their mail,
senders, subjects): they taint the turn and get the untrusted envelope. find_free_time and
track_reply give back only times and what the user typed. Every one needs the `messages` permission
in a skill, and the screen shows a plain label.

Run (from jarvis-voice/):  python -m unittest discover -s tests -p "test_mail_assist*.py" -v
"""

from __future__ import annotations

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import skill_perms, taint  # noqa: E402

TOOLS = ("find_free_time", "meeting_prep", "track_reply", "snooze_mail", "mail_reminders")
OTHERS_WORDS = ("meeting_prep", "snooze_mail", "mail_reminders")


class Taint(unittest.TestCase):
    def test_others_words_taint_the_turn(self):
        for bare in OTHERS_WORDS:
            self.assertEqual(taint.source("mcp__jarvis__" + bare, {}), taint.MESSAGES, bare)

    def test_times_only_do_not_taint(self):
        for bare in ("find_free_time", "track_reply"):
            self.assertEqual(taint.source("mcp__jarvis__" + bare, {}), "", bare)


class SkillPermissions(unittest.TestCase):
    def test_every_tool_needs_messages(self):
        for bare in TOOLS:
            name = "mcp__jarvis__" + bare
            self.assertEqual(skill_perms.permission_for(name), "messages", bare)
            self.assertFalse(skill_perms.allowed(name, ["web", "memory"])[0], bare)
            self.assertNotIn(bare, skill_perms.APP_HARMLESS)


class AgentSide(unittest.TestCase):
    def setUp(self):
        try:
            from jarvis_voice import agent
        except ImportError as error:  # pragma: no cover — runtime without the SDK
            self.skipTest(f"Claude Agent SDK missing: {error}")
        self.agent = agent

    def test_envelope_for_others_words_only(self):
        for bare in OTHERS_WORDS:
            self.assertIn(bare, self.agent.UNTRUSTED_APP_TOOLS, bare)
        for bare in ("find_free_time", "track_reply"):
            self.assertNotIn(bare, self.agent.UNTRUSTED_APP_TOOLS, bare)

    def test_labels(self):
        self.assertEqual(self.agent.describe_tool("mcp__jarvis__find_free_time", {}), "Finding free time")
        self.assertEqual(self.agent.describe_tool("mcp__jarvis__meeting_prep", {}), "Preparing for a meeting")
        for bare in TOOLS:
            self.assertNotEqual(self.agent.describe_tool("mcp__jarvis__" + bare, {}), bare)


if __name__ == "__main__":
    unittest.main()

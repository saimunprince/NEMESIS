"""Smart home tools (home_state, home_action; B4, the app's home-assistant service) on the engine side.

The app does every check (allowlist, fixed actions, Approve on screen for locks / alarms / covers /
heating / scenes). Here: the screen shows a plain label, and while a skill with declared permissions
runs, both tools stay denied (no permission word covers physical devices: fail closed, like the
clipboard tools). Device names are the user's own: they do not taint the turn.

Run (from jarvis-voice/):  python -m unittest discover -s tests -p "test_home_tools.py" -v
"""

from __future__ import annotations

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import agent, skill_perms, taint  # noqa: E402

TOOLS = ("home_state", "home_action")


class Labels(unittest.TestCase):
    def test_plain_labels(self):
        self.assertEqual(agent._LABELS["home_state"], "Checking your smart home")
        self.assertEqual(agent._LABELS["home_action"], "Switching a smart-home device")


class SkillPermissions(unittest.TestCase):
    def test_denied_inside_a_restricted_skill_whatever_it_declared(self):
        for bare in TOOLS:
            name = "mcp__jarvis__" + bare
            self.assertIsNone(skill_perms.permission_for(name), bare)
            for perms in (["messages"], ["shell", "web", "screen", "memory", "read_files", "write_files"], ["none"]):
                ok, _why = skill_perms.allowed(name, perms)
                self.assertFalse(ok, f"{bare} with {perms}")


class Taint(unittest.TestCase):
    def test_device_states_do_not_taint(self):
        for bare in TOOLS:
            self.assertEqual(taint.source("mcp__jarvis__" + bare, {}), "", bare)

    def test_not_wrapped_as_untrusted(self):
        for bare in TOOLS:
            self.assertNotIn(bare, agent.UNTRUSTED_APP_TOOLS)


if __name__ == "__main__":
    unittest.main()

"""Plan R14: a skill installed from the web is untrusted text.

The app marks such a skill with `.source.json` in its folder (electron/services/skills/install.js).
Opening it with the Skill tool taints the turn (agent_gate.py `_skill_opened`), so a later shell
command or file change in the same turn needs the user's approval, as after a web page.
Idea seen in Roamies (README only), no code taken.
"""

from __future__ import annotations

import asyncio
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from jarvis_voice import taint  # noqa: E402


class WebSkillTaint(unittest.TestCase):
    def setUp(self):
        try:
            from jarvis_voice import agent
        except ImportError as error:  # pragma: no cover — runtime without the SDK
            self.skipTest(f"Claude Agent SDK missing: {error}")
        self.agent = agent
        patcher = mock.patch.object(agent, "audit", lambda kind, **fields: None)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.plugin = self.tmp.name
        for name, web in (("from-web", True), ("mine", False)):
            folder = os.path.join(self.plugin, "skills", name)
            os.makedirs(folder)
            with open(os.path.join(folder, "SKILL.md"), "w", encoding="utf-8") as handle:
                handle.write("---\nname: x\ndescription: y\n---\nsteps\n")
            if web:
                with open(os.path.join(folder, taint.WEB_SKILL_MARKER), "w", encoding="utf-8") as handle:
                    handle.write('{"kind": "web", "url": "https://raw.githubusercontent.com/a/b/main/SKILL.md"}\n')

    def brain(self, skills=("jarvis:mine",)):
        """Only the user's own skill is in the list by default; the web skill is opened by name."""
        async def listener(*_args, **_kwargs):
            return None

        config = self.agent.AgentConfig(
            model="m", system_prompt="s", env={}, cwd=".", voice=False,
            skills_plugin=self.plugin, skills=list(skills), skill_permissions={},
        )
        return self.agent.AgentBrain(config, listener=listener)

    def decide(self, brain, name, args=None):
        return asyncio.run(brain._decide(name, dict(args or {}), None))

    def test_opening_a_web_skill_taints_the_turn(self):
        brain = self.brain()
        self.assertEqual(self.decide(brain, "Skill", {"skill": "jarvis:from-web"}), (True, ""))
        self.assertIn(taint.WEB_SKILL, brain._taint)

    def test_a_command_after_a_web_skill_asks_and_a_no_refuses_it(self):
        brain = self.brain()
        self.decide(brain, "Skill", {"skill": "from-web"})
        with mock.patch.object(self.agent.approval.APPROVALS, "ask", mock.AsyncMock(return_value=False)) as ask:
            allowed, message = self.decide(brain, "PowerShell", {"command": "Get-Date"})
        self.assertFalse(allowed)
        self.assertEqual(message, taint.REFUSED)
        ask.assert_awaited_once()
        self.assertIn("a skill installed from the web", ask.await_args.args[0])

    def test_the_users_own_skill_does_not_taint(self):
        brain = self.brain()
        self.decide(brain, "Skill", {"skill": "jarvis:mine"})
        self.assertEqual(brain._taint, [])
        self.assertEqual(self.decide(brain, "PowerShell", {"command": "Get-Date"}), (True, ""))

    def test_a_listed_web_skill_taints_the_turn_without_being_opened(self):
        # Its description and when_to_use are in the skill list on every turn: the brain could follow them
        # without the Skill tool. So the first command of the turn already asks, and a no refuses it.
        brain = self.brain(skills=("jarvis:from-web", "jarvis:mine"))
        with mock.patch.object(self.agent.approval.APPROVALS, "ask", mock.AsyncMock(return_value=False)) as ask:
            allowed, message = self.decide(brain, "PowerShell", {"command": "Copy-Item a b"})
        self.assertFalse(allowed)
        self.assertEqual(message, taint.REFUSED)
        ask.assert_awaited_once()
        self.assertIn("a skill installed from the web", ask.await_args.args[0])
        self.assertEqual(brain._taint, [taint.WEB_SKILL])

    def test_a_listed_web_skill_still_lets_a_yes_through(self):
        brain = self.brain(skills=("jarvis:from-web",))
        with mock.patch.object(self.agent.approval.APPROVALS, "ask", mock.AsyncMock(return_value=True)) as ask:
            self.assertEqual(self.decide(brain, "PowerShell", {"command": "Get-Date"}), (True, ""))
        ask.assert_awaited_once()

    def test_a_web_skill_turned_off_is_not_listed_and_does_not_taint(self):
        brain = self.brain(skills=("jarvis:mine",))
        self.assertEqual(self.decide(brain, "PowerShell", {"command": "Get-Date"}), (True, ""))
        self.assertEqual(brain._taint, [])

    def test_odd_names_never_reach_outside_the_skills_folder(self):
        brain = self.brain()
        with open(os.path.join(self.plugin, taint.WEB_SKILL_MARKER), "w", encoding="utf-8") as handle:
            handle.write("{}")
        self.decide(brain, "Skill", {"skill": "jarvis:../.."})
        self.decide(brain, "Skill", {"skill": "jarvis:"})
        self.assertEqual(brain._taint, [])

    def test_the_turn_end_keeps_it(self):
        # R11: the skill's text is still in the conversation after the turn.
        brain = self.brain()
        self.decide(brain, "Skill", {"skill": "from-web"})
        result = mock.Mock(is_error=False, session_id="", terminal_reason="")
        with mock.patch.object(brain, "_record_brain_use", mock.AsyncMock()):
            asyncio.run(brain._on_result(result))
        self.assertEqual(brain._taint, [taint.WEB_SKILL])


if __name__ == "__main__":
    unittest.main()

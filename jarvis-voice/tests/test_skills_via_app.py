"""Plan F5 (flag): skills written by the brain go through the app's checked save and its dialog."""
import json
import os
import tempfile
import unittest
from types import SimpleNamespace

from jarvis_voice import safety
from jarvis_voice.config import SAVE_SKILL_TOOL, Skills, _parse_skills, agent_tools, skills_prompt


class SkillsViaApp(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = self.tmp.name
        self.plugin = os.path.join(root, "plugin")
        os.makedirs(os.path.join(self.plugin, ".claude-plugin"))
        os.makedirs(os.path.join(self.plugin, "skills"))
        with open(os.path.join(self.plugin, ".claude-plugin", "plugin.json"), "w", encoding="utf-8") as handle:
            json.dump({"name": "jarvis"}, handle)
        self.dir = os.path.join(root, "custom")
        os.makedirs(self.dir)

    def tearDown(self):
        self.tmp.cleanup()

    def parse(self, **extra):
        return _parse_skills({"plugin": self.plugin, "names": ["report"], "dir": self.dir, **extra})

    def settings(self, skills):
        tools = [SimpleNamespace(name="remember"), SimpleNamespace(name=SAVE_SKILL_TOOL)]
        return SimpleNamespace(skills=skills, agent=SimpleNamespace(tools=tools), uses_screen=False)

    def test_flag_is_off_unless_the_app_says_true(self):
        self.assertFalse(Skills().via_app)
        self.assertFalse(self.parse().via_app)
        self.assertFalse(self.parse(saveViaApp="yes").via_app)
        self.assertTrue(self.parse(saveViaApp=True).via_app)

    def test_locked_dirs_only_with_the_flag(self):
        self.assertEqual(self.parse().locked_dirs, [])
        locked = self.parse(saveViaApp=True).locked_dirs
        self.assertIn(os.path.normpath(self.dir), locked)
        self.assertIn(os.path.join(self.plugin, "skills"), locked)

    def test_tool_offered_and_prompt_only_with_the_flag(self):
        off, on = self.settings(self.parse()), self.settings(self.parse(saveViaApp=True))
        self.assertEqual([t.name for t in agent_tools(off)], ["remember"])
        self.assertEqual([t.name for t in agent_tools(on)], ["remember", SAVE_SKILL_TOOL])
        self.assertIn(self.dir, skills_prompt(off, voice=True))
        prompt = skills_prompt(on, voice=True)
        self.assertIn("save_skill", prompt)
        self.assertNotIn(self.dir, prompt)

    def test_writes_into_the_folder_are_refused_with_the_flag(self):
        locked = self.parse(saveViaApp=True).locked_dirs
        inside = os.path.join(self.dir, "weekly", "SKILL.md")
        self.assertTrue(safety.writes_locked_skill("Write", {"file_path": inside}, locked))
        self.assertTrue(safety.writes_locked_skill("Edit", {"file_path": inside}, locked))
        self.assertTrue(safety.writes_locked_skill("PowerShell", {"command": f"Set-Content '{inside}' x"}, locked))
        self.assertFalse(safety.writes_locked_skill("Read", {"file_path": inside}, locked))
        self.assertFalse(safety.writes_locked_skill("Write", {"file_path": os.path.join(self.tmp.name, "other.md")}, locked))
        self.assertFalse(safety.writes_locked_skill("Write", {"file_path": inside}, []))
        self.assertIn("save_skill", safety.SKILL_VIA_APP)


if __name__ == "__main__":
    unittest.main()

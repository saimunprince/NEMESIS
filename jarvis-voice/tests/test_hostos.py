"""hostos.py: the shell tool and the prompt wording follow the operating system."""

from __future__ import annotations

import unittest

from jarvis_voice import hostos
from jarvis_voice.config import Settings, agent_system_prompt, pc_facts, work_system_prompt


class ShellToolTests(unittest.TestCase):
    def test_settings_list_gets_this_os_shell(self):
        names = ["PowerShell", "Read", "Write", "TaskStop"]
        self.assertEqual(hostos.shell_tools(names, windows=True), names)
        self.assertEqual(hostos.shell_tools(names, windows=False), ["Bash", "Read", "Write", "TaskStop"])

    def test_both_shells_become_one(self):
        self.assertEqual(hostos.shell_tools(["Bash", "PowerShell", "Read"], windows=False), ["Bash", "Read"])
        self.assertEqual(hostos.shell_tools(["Bash", "PowerShell", "Read"], windows=True), ["PowerShell", "Read"])

    def test_defaults_carry_one_shell(self):
        tools = Settings().agent_limits.tools
        self.assertIn(hostos.SHELL_TOOL, tools)
        self.assertEqual(len({"PowerShell", "Bash"} & set(tools)), 1)


class PromptWordingTests(unittest.TestCase):
    WINDOWS = (
        "You live inside this person's Windows PC.\n"
        "- **PowerShell** runs any command on this PC: open apps, folders and websites (`Start-Process`), find files."
    )

    def test_windows_text_is_untouched(self):
        self.assertEqual(hostos.localize(self.WINDOWS, windows=True), self.WINDOWS)

    def test_linux_text_names_bash(self):
        text = hostos.localize(self.WINDOWS, windows=False, mac=False)
        self.assertIn("Linux PC", text)
        self.assertIn("**Bash**", text)
        self.assertIn("xdg-open", text)
        for word in ("PowerShell", "Start-Process", "Windows"):
            self.assertNotIn(word, text)

    def test_mac_text(self):
        text = hostos.localize(self.WINDOWS, windows=False, mac=True)
        self.assertIn("Mac PC", text)
        self.assertIn("`open`", text)

    @unittest.skipIf(hostos.IS_WINDOWS, "wording for Linux and macOS")
    def test_real_prompts_have_no_windows_shell_words(self):
        settings = Settings()
        for prompt in (agent_system_prompt(settings), work_system_prompt(settings), pc_facts(settings)):
            self.assertNotIn("Start-Process", prompt)
            self.assertNotIn("**PowerShell**", prompt)
            self.assertNotIn("Windows account", prompt)
        self.assertIn("Bash", pc_facts(settings))


class LeafTests(unittest.TestCase):
    """A path's last part, whichever OS wrote the path and whichever OS reads it."""

    def test_both_separators_on_any_os(self):
        self.assertEqual(hostos.leaf("C:" + chr(92) + "Program Files" + chr(92) + "KeePassXC" + chr(92) + "KeePassXC.exe"), "KeePassXC.exe")
        self.assertEqual(hostos.leaf("/usr/bin/keepassxc"), "keepassxc")
        self.assertEqual(hostos.leaf("C:/D/Jarvis" + chr(92) + "Budget.xlsx"), "Budget.xlsx")

    def test_bare_name_empty_and_trailing_separator(self):
        self.assertEqual(hostos.leaf("notes.txt"), "notes.txt")
        self.assertEqual(hostos.leaf(""), "")
        self.assertEqual(hostos.leaf(None), "")
        self.assertEqual(hostos.leaf("/home/someone/Documents/"), "Documents")


if __name__ == "__main__":
    unittest.main()

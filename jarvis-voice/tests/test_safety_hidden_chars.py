"""Hidden characters in a command or a file path (safety.review_tool, HIDDEN_CHARS_WHY).

A null byte or a zero-width space inside a word let a call pass the rules that read that word
("su\\x00do", "mk\\u200bfs"). Nothing here runs a command or writes a file: only verdicts are read.
"""

from __future__ import annotations

import os
import unittest

from jarvis_voice import safety

POSIX_ONLY = "POSIX paths and Bash rules"


def verdict(tool: str, **args: str) -> safety.Verdict:
    home = os.path.expanduser("~")
    return safety.review_tool(tool, args, memory_dir=os.path.join(home, "jarvis-memory-test"), cwd=home)


class ControlCharacters(unittest.TestCase):
    def test_a_null_byte_in_a_command_is_refused(self) -> None:
        for command in ("su\x00do rm -rf /", "cront\x00ab -r", "echo hi\x00"):
            with self.subTest(command=command):
                v = verdict("Bash", command=command)
                self.assertEqual(v.action, "deny")
                self.assertEqual(v.reason, safety.HIDDEN_CHARS_WHY)
        self.assertEqual(verdict("PowerShell", command="Remove-It\x00em C:\\Windows").action, "deny")

    def test_other_control_characters_in_a_command_are_refused_but_tabs_and_line_breaks_are_not(self) -> None:
        self.assertEqual(verdict("Bash", command="ls\x1b[2J").action, "deny")
        self.assertEqual(verdict("Bash", command="printf 'a\\tb'\tls\nls\r\n").action, "allow")

    def test_any_control_character_in_a_file_path_is_refused(self) -> None:
        home = os.path.expanduser("~")
        for path in (os.path.join(home, "notes\x00.txt"), os.path.join(home, "a\nb.txt"), os.path.join(home, "x\x7f")):
            with self.subTest(path=path):
                self.assertEqual(verdict("Write", file_path=path, content="x").action, "deny")
                self.assertEqual(verdict("Read", file_path=path).action, "deny")

    def test_typed_screen_text_may_hold_line_breaks(self) -> None:
        self.assertNotEqual(verdict(safety.SCREEN_TYPE_TOOL, text="line one\nline two\t").action, "deny")


class FormatCharacters(unittest.TestCase):
    @unittest.skipIf(os.name == "nt", POSIX_ONLY)
    def test_a_zero_width_space_does_not_hide_a_refused_command(self) -> None:
        self.assertEqual(verdict("Bash", command="mkfs.ext4 /dev/sda1").action, "deny")
        for command in ("mk\u200bfs.ext4 /dev/sda1", "cron\u200dtab -r", "cron\u00adtab -r"):
            with self.subTest(command=command):
                self.assertEqual(verdict("Bash", command=command).action, "deny")

    @unittest.skipIf(os.name == "nt", POSIX_ONLY)
    def test_a_zero_width_space_does_not_hide_a_protected_path(self) -> None:
        home = os.path.expanduser("~")
        path = os.path.join(home, ".config", "auto\u200bstart", "x.desktop")
        self.assertEqual(verdict("Write", file_path=path, content="x").action, "deny")

    def test_bangla_with_joiners_stays_allowed(self) -> None:
        # Zero-width non-joiner / joiner are part of ordinary Bangla writing.
        text = "র\u200dয‍্যাব \u200cকি"
        self.assertEqual(verdict("Bash", command=f"echo '{text}'").action, "allow")
        home = os.path.expanduser("~")
        self.assertEqual(verdict("Write", file_path=os.path.join(home, f"{text}.txt"), content=text).action, "allow")

    def test_ordinary_calls_are_unchanged(self) -> None:
        self.assertEqual(verdict("Bash", command="ls -la").action, "allow")
        self.assertEqual(verdict("Grep", pattern="foo", path=os.path.expanduser("~")).action, "allow")
        self.assertEqual(safety.review_tool("mcp__jarvis__recall", {"query": "a\x00b"}).action, "allow")  # app tools are checked by the app


if __name__ == "__main__":
    unittest.main()

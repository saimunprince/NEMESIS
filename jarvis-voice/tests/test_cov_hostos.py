"""hostos.py: the OS label the model is told, and the shell tool / wording defaults for the OS it runs on."""

from __future__ import annotations

import platform
import unittest
from unittest import mock

from jarvis_voice import hostos

WINDOWS_PROMPT = (
    "You live inside this person's Windows PC.\n"
    "- **PowerShell** runs any command on this PC: open apps, folders and websites (`Start-Process`), find files.\n"
    "so PowerShell does whatever a command can do; switch through the taskbar, Alt+Tab or the Start menu; use one simple PowerShell command."
)


class OsLabel(unittest.TestCase):
    def test_this_machine(self):
        label = hostos.os_label()
        if hostos.IS_WINDOWS:
            self.assertEqual(label, "Windows")
        elif hostos.IS_MAC:
            self.assertEqual(label, "macOS")
        else:
            self.assertTrue(label == "Linux" or (label.startswith("Linux (") and label.endswith(")")))

    def test_exactly_one_os_is_claimed(self):
        self.assertEqual([hostos.IS_WINDOWS, hostos.IS_MAC, hostos.IS_LINUX].count(True), 1)
        self.assertEqual(hostos.SHELL_TOOL, "PowerShell" if hostos.IS_WINDOWS else "Bash")

    def as_linux(self, release):
        """os_label() as a Linux PC would answer it, with /etc/os-release saying `release` (or failing with it)."""
        answer = mock.Mock(side_effect=release) if isinstance(release, BaseException) else mock.Mock(return_value=release)
        with mock.patch.object(hostos, "IS_WINDOWS", False), mock.patch.object(hostos, "IS_MAC", False), \
                mock.patch.object(platform, "freedesktop_os_release", answer, create=True):
            return hostos.os_label()

    def test_linux_names_the_distribution(self):
        self.assertEqual(self.as_linux({"PRETTY_NAME": "Ubuntu 26.04 LTS", "NAME": "Ubuntu"}), "Linux (Ubuntu 26.04 LTS)")
        self.assertEqual(self.as_linux({"NAME": "Pop!_OS"}), "Linux (Pop!_OS)")
        self.assertEqual(self.as_linux({"PRETTY_NAME": "", "NAME": "Arch Linux"}), "Linux (Arch Linux)")

    def test_linux_without_a_readable_os_release(self):
        self.assertEqual(self.as_linux({}), "Linux")
        self.assertEqual(self.as_linux({"PRETTY_NAME": "", "NAME": ""}), "Linux")
        self.assertEqual(self.as_linux(OSError("no /etc/os-release")), "Linux")
        self.assertEqual(self.as_linux(AttributeError("Python older than 3.10")), "Linux")

    def test_mac(self):
        with mock.patch.object(hostos, "IS_WINDOWS", False), mock.patch.object(hostos, "IS_MAC", True):
            self.assertEqual(hostos.os_label(), "macOS")


class ShellToolDefaults(unittest.TestCase):
    def test_without_a_flag_the_list_follows_this_os(self):
        names = ["PowerShell", "Bash", "Read"]
        self.assertEqual(hostos.shell_tools(names), [hostos.SHELL_TOOL, "Read"])
        self.assertEqual(hostos.shell_tools(names), hostos.shell_tools(names, windows=hostos.IS_WINDOWS))

    def test_order_is_kept_and_repeats_are_dropped(self):
        self.assertEqual(hostos.shell_tools(["Read", "Bash", "Read", "PowerShell", "Write"], windows=True), ["Read", "PowerShell", "Write"])
        self.assertEqual(hostos.shell_tools(["Read", "PowerShell", "Bash", "Write"], windows=False), ["Read", "Bash", "Write"])
        self.assertEqual(hostos.shell_tools([], windows=False), [])
        self.assertEqual(hostos.shell_tools(iter(("Bash",)), windows=True), ["PowerShell"])

    def test_names_are_exact(self):
        # Only the two shell tool names are swapped; a look-alike is some other tool.
        self.assertEqual(hostos.shell_tools(["powershell", "BASH", "BashOutput"], windows=False), ["powershell", "BASH", "BashOutput"])


class Wording(unittest.TestCase):
    def test_without_flags_the_wording_follows_this_os(self):
        text = hostos.localize(WINDOWS_PROMPT)
        if hostos.IS_WINDOWS:
            self.assertEqual(text, WINDOWS_PROMPT)
        else:
            self.assertNotIn("PowerShell", text)

    def test_every_windows_phrase_is_rewritten_for_linux(self):
        text = hostos.localize(WINDOWS_PROMPT, windows=False, mac=False)
        self.assertEqual(
            text,
            "You live inside this person's Linux PC.\n"
            "- **Bash** runs any command on this PC: open apps, folders and websites (apps and web pages with the `open` tool, never a command: an app started by a command closes when the command ends; `xdg-open` for a folder or a file), find files.\n"
            "so Bash does whatever a command can do; switch through the dock, Alt+Tab or the app launcher; use one simple command.",
        )

    def test_mac_wording(self):
        text = hostos.localize(WINDOWS_PROMPT, windows=False, mac=True)
        self.assertIn("this person's Mac PC", text)
        self.assertIn("websites (`open`),", text)
        self.assertNotIn("xdg-open", text)

    def test_empty_text_and_text_without_windows_phrases(self):
        self.assertEqual(hostos.localize("", windows=False), "")
        self.assertIsNone(hostos.localize(None, windows=False))
        self.assertEqual(hostos.localize("Nothing to change here.", windows=False, mac=False), "Nothing to change here.")


class Leaf(unittest.TestCase):
    def test_paths_from_either_os(self):
        for path, last in (
            (r"C:\Apps\Vault.exe", "Vault.exe"), (r"C:\Apps\Folder" + "\\", "Folder"), ("/opt/app/bin/tool", "tool"),
            (r"\\server\share\report.docx", "report.docx"), (r"C:\mixed/path\file.txt", "file.txt"), ("file.txt", "file.txt"),
            ("/", ""), ("\\", ""), ("", ""), (None, ""), (123, "123"),
        ):
            with self.subTest(path=path):
                self.assertEqual(hostos.leaf(path), last)


if __name__ == "__main__":
    unittest.main()

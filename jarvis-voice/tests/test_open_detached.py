"""lean.py: an app Jarvis opens on Linux must live on after Jarvis, and the full agent has `open` there.

Live (14 Dec 2026, Ubuntu 26.04): "Open the Calculator" from the work desk said "I have opened
the Calculator" while nothing showed (the command's sandbox took the app with it), and an app
opened by the engine itself went away when Jarvis quit.

Run from the repo root:
    voice-runtime/venv/bin/python -m unittest discover -s jarvis-voice/tests -t jarvis-voice
"""

from __future__ import annotations

import sys
import unittest
from unittest import mock

from jarvis_voice import hostos, lean


class StartDetachedTest(unittest.TestCase):
    def _started(self, platform: str, setsid: str | None) -> list[str]:
        with mock.patch.object(hostos, "IS_LINUX", platform.startswith("linux")), mock.patch("shutil.which", lambda name: setsid if name == "setsid" else None), mock.patch("subprocess.Popen") as popen:
            lean._start_detached(["gnome-calculator"])
        (argv,), kwargs = popen.call_args
        self.assertTrue(kwargs["start_new_session"])
        return argv

    def test_linux_starts_the_app_through_setsid_so_it_is_not_a_child_of_jarvis(self) -> None:
        self.assertEqual(self._started("linux", "/usr/bin/setsid"), ["/usr/bin/setsid", "-f", "gnome-calculator"])

    def test_linux_without_setsid_starts_it_as_before(self) -> None:
        self.assertEqual(self._started("linux", None), ["gnome-calculator"])

    def test_mac_is_unchanged(self) -> None:
        self.assertEqual(self._started("darwin", "/usr/bin/setsid"), ["gnome-calculator"])


class PromptTest(unittest.TestCase):
    PROMPT = "- **PowerShell** runs any command on this PC: open apps, folders and websites (`Start-Process`), find files."

    def test_linux_is_told_to_open_apps_with_the_open_tool_not_a_command(self) -> None:
        text = hostos.localize(self.PROMPT, windows=False, mac=False)
        self.assertIn("with the `open` tool, never a command", text)
        self.assertIn("`xdg-open` for a folder or a file", text)

    def test_windows_and_mac_keep_their_own_way(self) -> None:
        self.assertEqual(hostos.localize(self.PROMPT, windows=True), self.PROMPT)
        self.assertNotIn("`open` tool", hostos.localize(self.PROMPT, windows=False, mac=True))


if __name__ == "__main__":
    unittest.main()

"""R15: a line the brain or the user reads never says "works on Windows only" where that is not true.

Texts either name every system the feature works on, or take the system's name from hostos."""

from __future__ import annotations

import asyncio
import json
import re
import unittest
from pathlib import Path
from unittest import mock

from jarvis_voice import hostos

ENGINE = Path(__file__).resolve().parents[1] / "jarvis_voice"


def on(system: str):
    """hostos as it reads on "windows", "linux" or "mac"."""
    flags = {"IS_WINDOWS": system == "windows", "IS_LINUX": system == "linux", "IS_MAC": system == "mac"}
    return mock.patch.multiple(hostos, **flags)


class SystemName(unittest.TestCase):
    def test_each_system_is_named_as_itself(self) -> None:
        with on("windows"):
            self.assertEqual((hostos.system_name(), hostos.system_name(capital=True)), ("Windows", "Windows"))
        with on("mac"):
            self.assertEqual((hostos.system_name(), hostos.system_name(capital=True)), ("macOS", "macOS"))
        with on("linux"):
            self.assertEqual((hostos.system_name(), hostos.system_name(capital=True)), ("the desktop", "The desktop"))

    def test_no_screen_control_names_every_way_in(self) -> None:
        text = hostos.NO_SCREEN_CONTROL
        for word in ("Windows", "Wayland", "X11", "Mac"):
            self.assertIn(word, text)
        self.assertNotIn("only", text)


class ScreenTexts(unittest.TestCase):
    def test_the_screen_tools_share_the_true_sentence(self) -> None:
        from jarvis_voice import draw, screen, walkthrough
        from jarvis_voice.vision import tools as vision_tools

        for module in (draw, walkthrough, vision_tools):
            self.assertEqual(module.NO_HANDS, hostos.NO_SCREEN_CONTROL, module.__name__)
            self.assertFalse(hasattr(module, "NOT_WINDOWS"), module.__name__)
        self.assertEqual(screen.UNAVAILABLE, hostos.NO_SCREEN_CONTROL)

    def test_the_focus_box_lines_name_this_system(self) -> None:
        from jarvis_voice import screen

        name = hostos.system_name()
        self.assertTrue(screen.UNKNOWN_BOX.startswith(f"{hostos.system_name(capital=True)} did not say in time"))
        self.assertIn(f"Part way through, {name} did not say in time", screen.UNKNOWN_PART)
        self.assertIn("{sent}", screen.UNKNOWN_PART)

    def test_no_line_says_screen_control_is_windows_only(self) -> None:
        # The one sentence that was wrong on Linux and macOS, and any new copy of it.
        wrong = re.compile(r"screen control (?:works|is available) on Windows only", re.I)
        for path in ENGINE.rglob("*.py"):
            self.assertIsNone(wrong.search(path.read_text(encoding="utf-8")), path.name)

    def test_windows_only_lines_are_the_ones_that_are_true_everywhere(self) -> None:
        # Each names a Windows part (UI Automation, Windows OCR, the input hooks of teach-by-showing), and is
        # reached only off Windows.
        allowed = {"uia.py", "ocr.py", "watch.py"}
        found = {path.name for path in ENGINE.rglob("*.py")
                 if re.search(r"[\"'][^\"'\n]*\bon Windows only\b", path.read_text(encoding="utf-8"))}
        self.assertEqual(found - allowed, set())


class WindowToolTexts(unittest.TestCase):
    WINDOWS_WORDS = re.compile(r"Windows|taskbar|Start menu|PowerShell|Run box|Program Files|administrator|\.exe")

    def specs_text(self) -> str:
        from jarvis_voice import windows_tools as wt

        return json.dumps(wt.tool_specs())

    def test_descriptions_off_windows_have_no_windows_words(self) -> None:
        from jarvis_voice import windows_tools as wt

        for system in ("linux", "mac"):
            with on(system), mock.patch.object(wt, "IS_WINDOWS", False):
                self.assertIsNone(self.WINDOWS_WORDS.search(self.specs_text()), system)

    def test_descriptions_on_windows_keep_their_words(self) -> None:
        from jarvis_voice import windows_tools as wt

        with on("windows"), mock.patch.object(wt, "IS_WINDOWS", True):
            text = self.specs_text()
        for word in ("Start menu", "taskbar", "Program Files", "Windows really put it in front"):
            self.assertIn(word, text)

    def test_a_refused_focus_off_windows_does_not_blame_windows(self) -> None:
        from jarvis_voice import windows_tools as wt
        from tests import test_windows_tools as helpers

        with on("linux"), mock.patch.object(wt, "IS_WINDOWS", False):
            tools, backend, _state = helpers.make()
            backend.focus_ok = [False, False]
            out = asyncio.run(tools.call(wt.FOCUS_TOOL, {"window": "22"}))
            backend.obey_show = False
            stuck = asyncio.run(tools.call(wt.MAXIMISE_TOOL, {"window": "11"}))
        for result in (out, stuck):
            self.assertTrue(result["is_error"])
            self.assertIsNone(self.WINDOWS_WORDS.search(result["content"][0]["text"]), result["content"][0]["text"])
        self.assertIn("the desktop did not bring", out["content"][0]["text"])
        self.assertIn("notes.txt - Notepad", out["content"][0]["text"])

    def test_not_supported_is_true_on_every_system(self) -> None:
        from jarvis_voice import windows_tools as wt

        self.assertIn("not supported on this system", wt.NOT_HERE)
        self.assertNotIn("yet", wt.NOT_HERE)


if __name__ == "__main__":
    unittest.main()

"""Window and app tools on a Linux Wayland desktop (linux_windows.py). No desktop: a fake desk and hands."""

from __future__ import annotations

import os
import tempfile
import unittest

from jarvis_voice import linux_windows as lw
from jarvis_voice import windows_tools as wt
from jarvis_voice.desktop import Screen


def entry_dir(entries: dict[str, str]) -> str:
    folder = tempfile.mkdtemp(prefix="jv-apps-")
    for name, text in entries.items():
        with open(os.path.join(folder, name), "w", encoding="utf-8") as handle:
            handle.write(text)
    return folder


APPS = {
    "org.gnome.Calculator.desktop": "[Desktop Entry]\nName=Calculator\nName[bn]=ক্যালকুলেটর\nExec=gnome-calculator\nType=Application\nKeywords=calc;math;\n",
    "org.gnome.TextEditor.desktop": "[Desktop Entry]\nName=Text Editor\nExec=gnome-text-editor %U\nType=Application\n",
    "code.desktop": "[Desktop Entry]\nName=Visual Studio Code\nGenericName=Text Editor\nExec=/usr/share/code/code %F\nType=Application\n",
    "org.gnome.Terminal.desktop": "[Desktop Entry]\nName=Terminal\nExec=gnome-terminal\nType=Application\nCategories=System;TerminalEmulator;\n",
    "htop.desktop": "[Desktop Entry]\nName=Htop\nExec=htop\nTerminal=true\nType=Application\n",
    "py.desktop": "[Desktop Entry]\nName=Notes Helper\nExec=env FOO=1 python3 /opt/x.py\nType=Application\n",
    "hidden.desktop": "[Desktop Entry]\nName=Hidden\nExec=hidden\nNoDisplay=true\nType=Application\n",
    "flat.desktop": "[Desktop Entry]\nName=Spotify\nExec=/usr/bin/flatpak run --branch=stable com.spotify.Client\nType=Application\n",
    "broken.desktop": "not an entry",
}


class AppsTest(unittest.TestCase):
    def setUp(self):
        self.apps = lw.LinuxApps(dirs=[entry_dir(APPS)])

    def pick(self, name):
        app, _choices = wt.pick_app(self.apps.apps(), name)
        return app

    def test_launcher_entries_are_the_app_list(self):
        names = sorted(a.name for a in self.apps.apps())
        self.assertEqual(names, ["Calculator", "Htop", "Notes Helper", "Spotify", "Terminal", "Text Editor", "Visual Studio Code"])
        self.assertEqual(self.pick("calc").name, "Calculator")              # a keyword
        self.assertEqual(self.pick("gnome-calculator").name, "Calculator")  # the program

    def test_the_apps_own_name_beats_another_apps_kind(self):
        self.assertEqual(self.pick("text editor").name, "Text Editor")

    def test_shells_terminals_and_scripts_are_refused(self):
        self.assertIn("terminal", self.apps.refusal(self.pick("Terminal")))
        self.assertIn("terminal", self.apps.refusal(self.pick("Htop")))
        self.assertIn("python3", self.apps.refusal(self.pick("Notes Helper")))
        self.assertEqual(self.apps.refusal(self.pick("Calculator")), "")
        self.assertEqual(self.apps.refusal(self.pick("Spotify")), "")
        self.assertEqual(lw.exec_program("/usr/bin/flatpak run --branch=stable com.spotify.Client"), "com.spotify.Client")


class FakeDesk:
    def __init__(self, wins):
        self.wins = wins

    def windows(self):
        return [dict(w) for w in self.wins]


class FakeHands:
    def __init__(self, desk, raise_on_super=None):
        self.desk = desk
        self.pressed: list[str] = []
        self.typed: list[str] = []
        self.raise_on_super = raise_on_super

    def screens(self):
        return [Screen(1, 0, 0, 1920, 1080, True)]

    def press(self, chords):
        from jarvis_voice.hands import _VK  # noqa: PLC0415

        names: dict[int, str] = {}
        for k, v in _VK.items():
            names.setdefault(v, k)
        label = "+".join(names.get(code, str(code)) for code in chords[0])
        self.pressed.append(label)
        if label == "return" and self.raise_on_super is not None:
            for w in self.desk.wins:
                w["active"] = (w["pid"], w["index"]) == self.raise_on_super

    def type_text(self, text):
        self.typed.append(text)


WINS = [
    {"pid": 10, "index": 0, "title": "Main stage", "app": "gnome-shell", "active": False, "iconified": False},
    {"pid": 20, "index": 0, "title": "notes.txt", "app": "gnome-text-editor", "active": True, "iconified": False},
    {"pid": 30, "index": 1, "title": "Calculator", "app": "gnome-calculator", "active": False, "iconified": False},
]


class BackendTest(unittest.TestCase):
    def make(self, raise_on_super=None):
        desk = FakeDesk([dict(w) for w in WINS])
        hands = FakeHands(desk, raise_on_super)
        apps = lw.LinuxApps(dirs=[entry_dir(APPS)])
        launched: list[list[str]] = []
        backend = lw.LinuxBackend(hands, desk, apps, launcher=launched.append, sleep=lambda s: None)
        return backend, hands, launched

    def test_windows_without_the_desktops_own_surfaces(self):
        backend, _hands, _ = self.make()
        wins = backend.windows()
        self.assertEqual([(w.hwnd, w.app, w.title) for w in wins], [(2001, "Text Editor", "notes.txt"), (3002, "Calculator", "Calculator")])
        self.assertEqual(backend.foreground(), 2001)
        self.assertFalse(backend.can_place)

    def test_bring_to_front_through_the_overview_and_checks_it(self):
        backend, hands, _ = self.make(raise_on_super=(30, 1))
        backend.windows()
        self.assertTrue(backend.bring_to_front(3002, False))
        self.assertEqual(hands.pressed, ["super", "return"])
        self.assertEqual(hands.typed, ["Calculator"])

    def test_close_never_goes_to_another_window(self):
        backend, hands, _ = self.make(raise_on_super=None)   # the overview does not bring it up
        backend.windows()
        self.assertFalse(backend.post_close(3002))
        self.assertNotIn("alt+f4", hands.pressed)
        backend, hands, _ = self.make()
        backend.windows()
        self.assertTrue(backend.post_close(2001))           # already in front
        self.assertEqual(hands.pressed, ["alt+f4"])

    def test_states_and_snaps_are_the_desktops_keys(self):
        backend, hands, _ = self.make()
        backend.windows()
        self.assertTrue(backend.show(2001, "minimise"))
        self.assertTrue(backend.snap(2001, "left_half"))
        self.assertFalse(backend.snap(2001, "center"))
        self.assertEqual(hands.pressed, ["super+h", "super+left"])

    def test_start_is_gio_launch_of_a_launcher_entry_only(self):
        backend, _hands, launched = self.make()
        path = os.path.join(entry_dir({"a.desktop": APPS["org.gnome.Calculator.desktop"]}), "a.desktop")
        backend.start(path)
        self.assertEqual(launched, [["gio", "launch", path]])
        with self.assertRaises(OSError):
            backend.start("/usr/bin/gnome-calculator")


if __name__ == "__main__":
    unittest.main()

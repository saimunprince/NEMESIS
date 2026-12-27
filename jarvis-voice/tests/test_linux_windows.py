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


# `wmctrl -d` and `wmctrl -lp` as an X11 window manager with three workspaces prints them.
DESKTOPS = (
    "0  - DG: 1920x1080  VP: N/A  WA: 0,27 1920x1053  Workspace 1\n"
    "1  * DG: 1920x1080  VP: 0,0  WA: 0,27 1920x1053  Workspace 2\n"
    "2  - DG: 1920x1080  VP: N/A  WA: 0,27 1920x1053  Workspace 3\n"
)
ROWS = (
    "0x03a00003  1 20     host notes.txt\n"
    "0x03c00007  0 30     host Calculator\n"
    "0x03e00001 -1 40     host Sticky panel\n"
    "garbage line\n"
)


def fake_wmctrl(desktops=DESKTOPS, rows=ROWS, calls=None):
    def run(args):
        if calls is not None:
            calls.append(list(args))
        return desktops if args == ["-d"] else rows

    return run


def no_wmctrl(args):
    raise OSError(2, "wmctrl is not installed")


class WorkspaceTest(unittest.TestCase):
    """Several workspaces: every window says which one it is on, or the tool says it cannot tell."""

    def make(self, wmctrl, wins=None):
        desk = FakeDesk([dict(w) for w in (WINS if wins is None else wins)])
        hands = FakeHands(desk)
        return lw.LinuxBackend(hands, desk, lw.LinuxApps(dirs=[entry_dir(APPS)]), launcher=lambda argv: None,
                               sleep=lambda s: None, wmctrl=wmctrl)

    def tools(self, backend):
        async def run(fn, *args):
            return fn(*args)

        return wt.WindowTools(backend=backend, catalog=None, run=run)

    def listed(self, backend):
        import asyncio

        out = asyncio.run(self.tools(backend).call(wt.LIST_TOOL, {}))
        return out["content"][0]["text"]

    def test_parsers(self):
        self.assertEqual(lw.parse_desktops(DESKTOPS), (2, 3))
        self.assertEqual(lw.parse_desktops(""), (None, 0))
        self.assertEqual(lw.parse_window_desktops(ROWS), [(20, 2, "notes.txt"), (30, 1, "Calculator")])

    def test_each_window_carries_its_workspace(self):
        backend = self.make(fake_wmctrl())
        self.assertEqual([(w.title, w.workspace) for w in backend.windows()], [("notes.txt", 2), ("Calculator", 1)])
        text = self.listed(backend)
        self.assertIn("Workspace 2 of 3 is showing", text)
        self.assertIn("workspace 1", text)
        self.assertNotIn("did not say where", text)

    def test_results_name_the_workspace_acted_on(self):
        backend = self.make(fake_wmctrl())
        win = wt.present(backend.windows()[1], backend.monitors(), backend.foreground())
        self.assertEqual(win.name(), '"Calculator" (Calculator) on workspace 1')

    def test_two_windows_of_one_program_are_told_apart_by_title(self):
        wins = [dict(WINS[1]), {"pid": 20, "index": 1, "title": "todo.txt", "app": "gnome-text-editor", "active": False, "iconified": False}]
        rows = "0x1  1 20 host notes.txt\n0x2  2 20 host todo.txt\n"
        backend = self.make(fake_wmctrl(rows=rows), wins)
        self.assertEqual([(w.title, w.workspace) for w in backend.windows()], [("notes.txt", 2), ("todo.txt", 3)])
        # A title wmctrl does not list, from a program spread over two workspaces: not guessed.
        self.assertIsNone(lw.workspace_of({"pid": 20, "title": "other"}, lw.parse_window_desktops(rows)))

    def test_a_desktop_that_does_not_say_is_reported_not_assumed(self):
        for wmctrl in (no_wmctrl, fake_wmctrl(desktops="", rows="")):
            backend = self.make(wmctrl)
            self.assertEqual([w.workspace for w in backend.windows()], [None, None])
            text = self.listed(backend)
            self.assertIn(lw.SPACES_UNKNOWN, text)
            self.assertNotIn("workspace 1", text)

    def test_a_window_the_desktop_does_not_place_is_marked(self):
        backend = self.make(fake_wmctrl(rows="0x1  1 20 host notes.txt\n"))   # Wayland: only XWayland windows are listed
        self.assertEqual([w.workspace for w in backend.windows()], [2, None])
        self.assertIn("did not say where it is", self.listed(backend))

    def test_one_workspace_adds_no_note(self):
        one = "0  * DG: 1920x1080  VP: 0,0  WA: 0,27 1920x1053  Workspace 1\n"
        backend = self.make(fake_wmctrl(desktops=one, rows="0x1  0 20 host notes.txt\n0x2  0 30 host Calculator\n"))
        backend.windows()
        self.assertEqual(backend.workspace_note(), "")

    def test_the_window_in_front_is_the_active_one_on_the_showing_workspace(self):
        wins = [dict(WINS[1]), dict(WINS[2], active=True)]   # the one left behind on workspace 1 still says "active"
        backend = self.make(fake_wmctrl(), wins)
        self.assertEqual(backend.foreground(), 2001)          # notes.txt, on workspace 2 (showing)
        backend = self.make(fake_wmctrl(desktops=DESKTOPS.replace("*", "-").replace("0  -", "0  *", 1)), wins)
        self.assertEqual(backend.foreground(), 3002)          # Calculator, on workspace 1 (showing)
        self.assertEqual(self.make(no_wmctrl, wins).foreground(), 2001)   # not known: as before

    def test_workspaces_are_asked_once_for_a_burst_of_reads(self):
        calls = []
        backend = self.make(fake_wmctrl(calls=calls))
        for _ in range(5):
            backend.windows()
        self.assertEqual(calls, [["-d"], ["-lp"]])


if __name__ == "__main__":
    unittest.main()

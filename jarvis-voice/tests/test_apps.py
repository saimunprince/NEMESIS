"""apps.py: the engine's one app catalog (Windows Start menu, Linux launcher entries, macOS bundles) and its matcher."""

from __future__ import annotations

import os
import shutil
import tempfile
import unittest
from unittest import mock

from jarvis_voice import apps, hostos, lean, linux_windows, windows_tools


def _write(path: str, text: str = "x") -> str:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(text)
    return path


def _entry(**keys: str) -> str:
    return "[Desktop Entry]\n" + "".join(f"{k}={v}\n" for k, v in {"Type": "Application", **keys}.items())


class OneCatalogTests(unittest.TestCase):
    def test_every_reader_uses_the_same_catalog(self) -> None:
        self.assertIs(linux_windows.LinuxApps, apps.LinuxApps)
        self.assertIs(windows_tools.WindowsApps, apps.WindowsApps)
        self.assertIs(windows_tools.pick_app, apps.pick_app)
        self.assertIs(windows_tools.App, apps.App)
        self.assertIs(lean.desktop_command, apps.desktop_command)
        self.assertIs(lean._BUILTIN_APPS, apps.BUILTINS)

    def test_catalog_follows_the_os(self) -> None:
        for name, kind in (("on_windows", apps.WindowsApps), ("on_linux", apps.LinuxApps), ("on_mac", apps.MacApps)):
            flags = {"on_windows": False, "on_linux": False, "on_mac": False, name: True}
            with mock.patch.object(apps, "_THIS_PC", None), \
                    mock.patch.multiple(hostos, **{k: (lambda v=v: v) for k, v in flags.items()}):
                self.assertIsInstance(apps.catalog(), kind)
                self.assertIs(apps.catalog(), apps.catalog())   # one, shared
        with mock.patch.object(apps, "_THIS_PC", None), \
                mock.patch.multiple(hostos, on_windows=lambda: False, on_linux=lambda: False, on_mac=lambda: False):
            self.assertIsNone(apps.catalog())


class MatchTests(unittest.TestCase):
    APPS = [
        apps.App("Text Editor", "desktop", "a"),
        apps.App("Visual Studio Code", "desktop", "b", aliases=("Text Editor", "code")),
        apps.App("Google Chrome", "desktop", "c", aliases=("Web Browser",)),
        apps.App("Chrome Remote Desktop", "desktop", "d"),
    ]

    def test_tiers(self) -> None:
        self.assertEqual(apps.pick_app(self.APPS, "text editor")[0].name, "Text Editor")       # own name beats alias
        self.assertEqual(apps.pick_app(self.APPS, "code")[0].name, "Visual Studio Code")       # an alias
        self.assertEqual(apps.pick_app(self.APPS, "web  browser!")[0].name, "Google Chrome")   # normalised
        app, choices = apps.pick_app(self.APPS, "chrome")                                       # two whole-word fits
        self.assertIsNone(app)
        self.assertEqual([a.name for a in choices], ["Google Chrome", "Chrome Remote Desktop"])
        self.assertEqual(apps.pick_app(self.APPS, ""), (None, []))

    def test_best_app_chooses_the_shortest_when_it_cannot_ask(self) -> None:
        self.assertEqual(apps.best_app(self.APPS, "chrome").name, "Google Chrome")
        self.assertIsNone(apps.best_app(self.APPS, "nothing"))
        self.assertIsNone(apps.best_app(self.APPS, "x" * 200))


class LinuxCatalogTests(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)
        _write(os.path.join(self.dir, "org.gnome.Calculator.desktop"),
               _entry(Name="Calculator", **{"Name[bn]": "ক্যালকুলেটর"}, Exec="gnome-calculator", Keywords="calc;math;"))
        _write(os.path.join(self.dir, "kde4", "kolourpaint.desktop"), _entry(Name="KolourPaint", Exec="kolourpaint %U"))
        _write(os.path.join(self.dir, "a", "b", "c", "d", "deep.desktop"), _entry(Name="Too Deep", Exec="deep"))
        _write(os.path.join(self.dir, "term.desktop"), _entry(Name="Console", Exec="kgx", Categories="System;TerminalEmulator;"))

    def test_entries_names_and_sub_folders(self) -> None:
        with mock.patch.dict(os.environ, {"LANG": "bn_BD.UTF-8"}):
            catalog = apps.LinuxApps([self.dir])
            names = sorted(a.name for a in catalog.apps())
        self.assertEqual(names, ["Calculator", "Console", "KolourPaint"])
        for said in ("ক্যালকুলেটর", "math", "org.gnome.Calculator", "gnome calculator"):
            self.assertEqual(apps.best_app(catalog.apps(), said).name, "Calculator", said)
        self.assertEqual(apps.best_app(catalog.apps(), "kolourpaint").name, "KolourPaint")

    def test_refusals_and_command(self) -> None:
        catalog = apps.LinuxApps([self.dir])
        console = apps.best_app(catalog.apps(), "console")
        self.assertIn("terminal", catalog.refusal(console))
        self.assertEqual(catalog.refusal(apps.best_app(catalog.apps(), "calculator")), "")
        self.assertEqual(apps.desktop_command(os.path.join(self.dir, "kde4", "kolourpaint.desktop")), ["kolourpaint"])
        self.assertEqual(apps.desktop_command(os.path.join(self.dir, "missing.desktop")), [])

    def test_kept_a_while_then_read_again(self) -> None:
        now = [0.0]
        catalog = apps.LinuxApps([self.dir], keep_secs=10, clock=lambda: now[0])
        self.assertEqual(len(catalog.apps()), 3)
        _write(os.path.join(self.dir, "new.desktop"), _entry(Name="New One", Exec="newone"))
        self.assertEqual(len(catalog.apps()), 3)
        now[0] = 11
        self.assertEqual(len(catalog.apps()), 4)


class WindowsCatalogTests(unittest.TestCase):
    def test_start_menu_shortcuts_without_uninstallers(self) -> None:
        menu = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, menu, True)
        for name in ("Spotify/Spotify.lnk", "Spotify/Uninstall Spotify.lnk", "Visual Studio Code.lnk", "readme.txt"):
            _write(os.path.join(menu, name))
        found = apps.start_menu_shortcuts([menu])
        self.assertEqual(sorted(a.name for a in found), ["Spotify", "Visual Studio Code"])
        self.assertTrue(all(a.kind == "shortcut" for a in found))

    def test_builtins(self) -> None:
        self.assertEqual(apps.builtin_app("Calc").target, "calc.exe")
        self.assertEqual(apps.builtin_app(" file   explorer ").target, "explorer.exe")
        self.assertIsNone(apps.builtin_app("spotify"))

    def test_refusal_by_kind(self) -> None:
        catalog = apps.WindowsApps()
        self.assertIn("shell", catalog.refusal(apps.App("Windows Terminal", "store", "shell:AppsFolder\\Microsoft.WindowsTerminal_x!App")))
        self.assertEqual(catalog.refusal(apps.App("File Explorer", "system", "C:\\Windows\\explorer.exe")), "")


class MacCatalogTests(unittest.TestCase):
    def test_bundles_one_folder_deep(self) -> None:
        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root, True)
        for name in ("Safari.app", "Utilities/Terminal.app", "Utilities/Deep/Hidden.app", "Uninstall Foo.app"):
            os.makedirs(os.path.join(root, name))
        catalog = apps.MacApps([root])
        self.assertEqual(sorted(a.name for a in catalog.apps()), ["Safari", "Terminal"])
        terminal = apps.best_app(catalog.apps(), "terminal")
        self.assertIn("terminal", catalog.refusal(terminal))
        self.assertEqual(catalog.refusal(apps.best_app(catalog.apps(), "safari")), "")

    def test_lean_open_on_a_mac_uses_the_bundle(self) -> None:
        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root, True)
        os.makedirs(os.path.join(root, "Visual Studio Code.app"))
        ran: list[list[str]] = []
        with mock.patch.object(hostos, "on_mac", lambda: True):
            self.assertEqual(lean._open_posix("visual studio", [root], ran.append), (True, "Opened Visual Studio Code."))
            self.assertEqual(lean._open_posix("Unknown Thing", [root], ran.append), (True, "Opened Unknown Thing."))
        self.assertEqual(ran, [["open", "-a", os.path.join(root, "Visual Studio Code.app")], ["open", "-a", "Unknown Thing"]])

    def test_lean_open_on_a_mac_reads_the_exit_code(self) -> None:
        # PY-20: `open -a` for an app macOS does not know exits 1; that is reported, never "Opened".
        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root, True)
        with mock.patch.object(hostos, "on_mac", lambda: True):
            ok, text = lean._open_posix("Unknown Thing", [root], lambda argv: 1)
            self.assertFalse(ok)
            self.assertIn("could not open \"Unknown Thing\"", text)
            ok, text = lean._open_posix("Unknown Thing", [root], lambda argv: -1)
            self.assertFalse(ok)
            self.assertIn("did not confirm", text)
            self.assertEqual(lean._open_posix("Unknown Thing", [root], lambda argv: 0), (True, "Opened Unknown Thing."))
            ok, text = lean._open_posix("https://example.com", [root], lambda argv: 1)
            self.assertFalse(ok)

    def test_mac_open_runner_reports_exit_code_timeout_and_missing_tool(self) -> None:
        import subprocess

        with mock.patch.object(subprocess, "run", lambda *a, **k: subprocess.CompletedProcess(a[0], 1)):
            self.assertEqual(lean._run_mac_open(["open", "-a", "Nope"]), 1)

        def slow(*a: object, **k: object) -> None:
            raise subprocess.TimeoutExpired("open", 5)

        def gone(*a: object, **k: object) -> None:
            raise FileNotFoundError("open")

        with mock.patch.object(subprocess, "run", slow):
            self.assertEqual(lean._run_mac_open(["open", "-a", "Nope"]), -1)
        with mock.patch.object(subprocess, "run", gone):
            self.assertEqual(lean._run_mac_open(["open", "-a", "Nope"]), 127)


if __name__ == "__main__":
    unittest.main()

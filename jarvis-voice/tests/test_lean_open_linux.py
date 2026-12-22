"""lean.py `open` on Linux: apps are found by their .desktop entry; only an app name or an http(s) link runs."""

from __future__ import annotations

import os
import tempfile
import unittest

from jarvis_voice import lean


def desktop(folder: str, file: str, **keys: str) -> str:
    path = os.path.join(folder, file)
    body = "[Desktop Entry]\n" + "".join(f"{key}={value}\n" for key, value in {"Type": "Application", **keys}.items())
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(body + "\n[Desktop Action new-window]\nName=New Window\nExec=other --new\n")
    return path


class FindDesktopApp(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.editor = desktop(self.dir, "org.gnome.TextEditor.desktop", Name="Text Editor", Exec="gnome-text-editor %U")
        self.code = desktop(self.dir, "code.desktop", Name="Visual Studio Code", GenericName="Text Editor", Exec="/usr/share/code/code %F")
        self.browser = desktop(self.dir, "firefox_firefox.desktop", Name="Firefox", GenericName="Web Browser", Exec="env BAMF=1 /snap/bin/firefox %u")
        desktop(self.dir, "hidden.desktop", Name="Hidden Tool", Exec="hidden", NoDisplay="true")
        desktop(self.dir, "link.desktop", Name="A Link", Type="Link", Exec="x")

    def find(self, name):
        return lean.find_desktop_app(name, [self.dir])

    def test_name_beats_kind(self):
        self.assertEqual(self.find("text editor"), (self.editor, "Text Editor"))
        self.assertEqual(self.find("Web  Browser"), (self.browser, "Firefox"))

    def test_file_id_and_partial(self):
        self.assertEqual(self.find("code"), (self.code, "Visual Studio Code"))
        self.assertEqual(self.find("texteditor"), (self.editor, "Text Editor"))
        self.assertEqual(self.find("visual studio"), (self.code, "Visual Studio Code"))

    def test_hidden_links_and_unknown_are_not_found(self):
        for name in ("hidden tool", "a link", "nothing here", "", "x" * 200):
            self.assertEqual(self.find(name), ("", ""))

    def test_exec_line_loses_field_codes(self):
        self.assertEqual(lean.desktop_command(self.editor), ["gnome-text-editor"])
        self.assertEqual(lean.desktop_command(self.browser), ["env", "BAMF=1", "/snap/bin/firefox"])


class OpenOnPosix(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        desktop(self.dir, "calc.desktop", Name="Calculator", Exec="gnome-calculator")
        desktop(self.dir, "org.gnome.Ptyxis.desktop", Name="Ptyxis", Exec="ptyxis", Categories="System;TerminalEmulator;")
        desktop(self.dir, "htop.desktop", Name="Htop", Exec="htop", Terminal="true")
        desktop(self.dir, "python3.desktop", Name="Python Prompt", Exec="python3")
        desktop(self.dir, "remove-foo.desktop", Name="Uninstall Foo", Exec="foo-uninstaller")
        self.ran: list[list[str]] = []

    def open(self, target):
        return lean._open_posix(" ".join(str(target).split()), [self.dir], self.ran.append)

    @unittest.skipIf(os.name == "nt" or os.uname().sysname == "Darwin", "Linux launcher")
    def test_app_by_name(self):
        self.assertEqual(self.open("calculator"), (True, "Opened Calculator."))
        self.assertEqual(self.ran, [["gnome-calculator"]])

    @unittest.skipIf(os.name == "nt" or os.uname().sysname == "Darwin", "Linux launcher")
    def test_link(self):
        ok, _text = self.open("https://example.com/a?b=1")
        self.assertTrue(ok)
        self.assertEqual(self.ran, [["xdg-open", "https://example.com/a?b=1"]])

    def test_paths_commands_and_other_schemes_do_not_run(self):
        for target in ("/usr/bin/rm", "file:///etc/passwd", "calculator; rm -rf ~", "~/run.sh", "javascript:alert(1)", "..\\x"):
            with self.subTest(target=target):
                ok, _text = self.open(target)
                self.assertFalse(ok)
        self.assertEqual(self.ran, [])

    @unittest.skipIf(os.name == "nt" or os.uname().sysname == "Darwin", "Linux launcher")
    def test_terminals_shells_and_uninstallers_are_refused_like_launch_app(self):
        from jarvis_voice import apps

        catalog = apps.LinuxApps([self.dir])
        for target in ("ptyxis", "htop", "python prompt", "uninstall foo"):
            with self.subTest(target=target):
                ok, text = self.open(target)
                self.assertFalse(ok)
                self.assertIn("Nothing ran", text)
                found = apps.best_app(catalog.apps(), target)
                self.assertIn(apps.app_refusal(found, catalog), text)  # the same words launch_app gives
        self.assertEqual(self.ran, [])

    @unittest.skipIf(os.name == "nt" or os.uname().sysname == "Darwin", "Linux launcher")
    def test_unknown_app(self):
        ok, text = self.open("no such app")
        self.assertFalse(ok)
        self.assertIn("nothing ran", text)
        self.assertEqual(self.ran, [])


if __name__ == "__main__":
    unittest.main()

"""The desk (desk.py): what is in front, the focus, the open and the private windows, on every OS.

The Linux desk is linux_hands.LinuxDesk over a faked helper (no desktop, no portal, no dialog); the
callers (hands, vision regions, walkthrough, teach, floor) are checked through that desk."""

from __future__ import annotations

import asyncio
import os
import unittest
from unittest import mock

from PIL import Image

from jarvis_voice import action_checks, desk, desktop, floor, linux_hands, linux_screen_helper, screen, walkthrough
from jarvis_voice.hands import Hands
from jarvis_voice.teach import watch
from jarvis_voice.vision import regions
from tests.test_linux_hands import FakeLink

FIREFOX_PRIVATE = {"pid": 9, "index": 1, "title": "Bank — Mozilla Firefox Private Browsing", "app": "firefox",
                   "active": False, "iconified": False, "showing": True}
EDITOR = {"pid": 7, "index": 0, "title": "Notes", "app": "gnome-text-editor", "active": True, "iconified": False, "showing": True}
SHELL = {"pid": 3, "index": 0, "title": "Main stage", "app": "gnome-shell", "active": False, "iconified": False, "showing": True}


class DeskLink(FakeLink):
    """FakeLink that also answers the desk's reads: windows and focus."""

    def __init__(self, windows=None, focus=None, fail=(), **kw):
        super().__init__(**kw)
        self._windows = windows if windows is not None else [EDITOR]
        self._focus = focus or {"ok": True, "title": "Notes", "app": "gnome-text-editor", "pid": 7,
                                "role": "Edit", "name": "  Search   box ", "password": False}
        self._fail = set(fail)

    def call(self, op, **args):
        if op in self._fail:
            self.calls.append((op, args))
            raise linux_hands.DeskError("the accessibility service (AT-SPI) is not available")
        if op == "windows":
            self.calls.append((op, args))
            return {"ok": True, "windows": [dict(w) for w in self._windows]}
        if op == "focus":
            self.calls.append((op, args))
            return dict(self._focus)
        return super().call(op, **args)


def linux(link):
    d = linux_hands.LinuxDesk(link)
    h = Hands(d)
    h._pause = lambda seconds: None   # noqa: SLF001
    return h, d


def run(coro):
    return asyncio.run(coro)


class PrivacyRuleTest(unittest.TestCase):
    def test_the_rule_is_desktops_and_counts_only_windows_that_may_show(self):
        wins = [
            desk.OpenWindow(1, "KeePassXC", "keepassxc", rect=(0, 0, 10, 10), shown=True),
            desk.OpenWindow(2, "Inbox", "thunderbird", rect=None),
            desk.OpenWindow(3, "New Incognito Tab - Google Chrome (Incognito)", "Google Chrome", rect=None, front=True),
            desk.OpenWindow(4, "Bitwarden", "Bitwarden", minimised=True),
            desk.OpenWindow(5, "1Password", "1password", shown=False),
        ]
        got = desk.private_of(wins)
        self.assertEqual(got.rects, ((0, 0, 10, 10),))
        self.assertEqual((got.unplaced, got.count, got.front), (1, 2, True))
        self.assertEqual(desk.private_of([]), desk.PrivateWindows())

    def test_cover_blacks_out_placed_windows_or_everything(self):
        image = Image.new("RGB", (100, 50), (200, 200, 200))
        hidden = desktop.cover(image, desk.PrivateWindows(((10, 10, 30, 30),), 0), (0, 0))
        self.assertEqual((hidden, hidden.whole), (1, False))
        self.assertEqual(image.getpixel((15, 15)), (0, 0, 0))
        self.assertEqual(image.getpixel((60, 40)), (200, 200, 200))
        image = Image.new("RGB", (100, 50), (200, 200, 200))
        hidden = desktop.cover(image, desk.PrivateWindows((), 2), (-50, 0))
        self.assertEqual((hidden, hidden.whole), (2, True))
        self.assertEqual(image.getextrema(), ((0, 0), (0, 0), (0, 0)))
        self.assertEqual(desktop.cover(image, desk.PrivateWindows(), (0, 0)), 0)

    def test_the_brain_is_told_why_the_picture_is_black(self):
        self.assertIn("The whole picture is black: 1 private window", screen.private_note(desktop.Hidden(1, whole=True)))
        self.assertIn("2 private windows", screen.private_note(desktop.Hidden(2, whole=True)))
        self.assertIn("is blacked out", screen.private_note(desktop.Hidden(1)))
        self.assertEqual(screen.private_note(desktop.Hidden(0)), "")
        self.assertEqual(desktop.whole_note(3), "")


class LinuxPicturesTest(unittest.TestCase):
    def test_a_private_window_behind_the_front_one_blacks_out_the_whole_picture(self):
        h, _d = linux(DeskLink(windows=[EDITOR, FIREFOX_PRIVATE, SHELL]))
        shot = h.capture(1366, 85)
        self.assertEqual(shot.hidden, 1)
        self.assertTrue(shot.hidden.whole)
        image, _ = h._grab((0, 0, 200, 100))  # noqa: SLF001
        self.assertEqual(image.getextrema(), ((0, 0), (0, 0), (0, 0)))
        self.assertIn("does not say where it is", screen.private_note(shot.hidden))

    def test_minimised_or_hidden_private_windows_leave_the_picture_alone(self):
        for other in (dict(FIREFOX_PRIVATE, iconified=True), dict(FIREFOX_PRIVATE, showing=False)):
            with self.subTest(other=other):
                h, _d = linux(DeskLink(windows=[EDITOR, other]))
                image, hidden = h._grab((0, 0, 200, 100))  # noqa: SLF001
                self.assertEqual(hidden, 0)
                self.assertEqual(image.getpixel((5, 5)), (60, 60, 60))

    def test_showing_not_said_counts_as_shown(self):
        h, _d = linux(DeskLink(windows=[EDITOR, dict(FIREFOX_PRIVATE, showing=None)]))
        _image, hidden = h._grab((0, 0, 200, 100))  # noqa: SLF001
        self.assertTrue(hidden.whole)

    def test_no_window_list_still_checks_the_window_in_front(self):
        link = DeskLink(fail={"windows"}, front={"ok": True, "title": "KeePassXC", "app": "keepassxc", "pid": 4, "index": 0, "password": None})
        h, _d = linux(link)
        _image, hidden = h._grab((0, 0, 200, 100))  # noqa: SLF001
        self.assertEqual((hidden, hidden.whole), (1, True))
        # Nothing readable at all: nothing known (as on Windows), the picture is the screen.
        h, _d = linux(DeskLink(fail={"windows", "front"}))
        image, hidden = h._grab((0, 0, 200, 100))  # noqa: SLF001
        self.assertEqual(hidden, 0)
        self.assertEqual(image.getpixel((5, 5)), (60, 60, 60))

    def test_the_desktops_own_surfaces_are_never_counted(self):
        d = linux_hands.LinuxDesk(DeskLink(windows=[SHELL, EDITOR]))
        self.assertEqual([w.title for w in d.open_windows()], ["Notes"])


class LinuxReadsTest(unittest.TestCase):
    def test_window_in_front_has_its_window_id_and_a_terminal_is_known(self):
        link = DeskLink(front={"ok": True, "title": "prince@box: ~", "app": "gnome-terminal-server", "pid": 42, "index": 1, "password": False})
        h, d = linux(link)
        info = h.foreground()
        self.assertEqual((info.hwnd, info.pid, info.exe), (linux_hands.window_id(42, 1), 42, "gnome-terminal-server"))
        self.assertEqual(info.hwnd, 4202)
        self.assertEqual(action_checks.shell_kind(info), "terminal")
        self.assertIs(d.front_window().__class__, desk.FrontWindow)

    def test_focus_is_kind_name_and_password_without_a_place(self):
        _h, d = linux(DeskLink(focus={"ok": True, "role": "Edit", "name": "Password", "password": True}))
        got = d.focused()
        self.assertEqual(got, desk.Focused("Edit", "Password", None, True))
        _h, d = linux(DeskLink(focus={"ok": True, "role": "", "name": "", "password": None}))
        self.assertIsNone(d.focused())
        _h, d = linux(DeskLink(fail={"focus"}))
        self.assertIsNone(d.focused())

    def test_reads_use_their_own_helper_without_a_screen_session(self):
        session, reader = DeskLink(), DeskLink()
        d = linux_hands.LinuxDesk(session, reader)
        d.front_window()
        d.open_windows()
        d.focused()
        self.assertEqual([op for op, _ in session.calls], [])
        self.assertEqual([op for op, _ in reader.calls], ["front", "windows", "focus"])

    def test_the_read_helper_is_started_with_reads_and_a_short_wait(self):
        link = linux_hands.HelperLink(reads=True)
        with mock.patch("subprocess.Popen") as popen:
            link._spawn_helper()  # noqa: SLF001
        self.assertEqual(popen.call_args.args[0][-2:], ["--serve", "--reads"])
        self.assertEqual(link._start_timeout, linux_hands.READS_START_TIMEOUT_S)  # noqa: SLF001
        with mock.patch("subprocess.Popen") as popen:
            linux_hands.HelperLink()._spawn_helper()  # noqa: SLF001
        self.assertEqual(popen.call_args.args[0][-1], "--serve")

    def test_reads_need_no_wayland_but_obey_the_switch(self):
        with mock.patch.dict(os.environ, {"JARVIS_SCREEN_HANDS": "", "XDG_SESSION_TYPE": "x11", "WAYLAND_DISPLAY": ""}), \
                mock.patch("jarvis_voice.hostos.on_windows", return_value=False), mock.patch("os.path.exists", return_value=True):
            self.assertTrue(linux_hands.reads_supported())
            self.assertFalse(linux_hands.supported())
        with mock.patch.dict(os.environ, {"JARVIS_SCREEN_HANDS": "off"}):
            self.assertFalse(linux_hands.reads_supported())

    def test_current_desk(self):
        with mock.patch("jarvis_voice.hostos.on_windows", return_value=False), mock.patch("jarvis_voice.hostos.on_linux", return_value=True):
            with mock.patch.object(linux_hands, "reads_supported", return_value=False):
                self.assertIs(desk.current(), desk.NO_DESK)
            fake = object()
            with mock.patch.object(linux_hands, "reads_supported", return_value=True), \
                    mock.patch.object(linux_hands, "shared_desk", return_value=fake):
                self.assertIs(desk.current(), fake)
        with mock.patch("jarvis_voice.hostos.on_windows", return_value=True):
            self.assertIsInstance(desk.current(), desk.WindowsDesk)
        with mock.patch("jarvis_voice.hostos.on_windows", return_value=False), mock.patch("jarvis_voice.hostos.on_linux", return_value=False):
            self.assertIs(desk.current(), desk.NO_DESK)

    def test_no_desk_knows_nothing(self):
        nd = desk.NO_DESK
        self.assertEqual((nd.front_window(), nd.focused(), nd.focused_password(), nd.open_windows(), nd.private_windows().count),
                         (None, None, None, [], 0))


class HelperReadsTest(unittest.TestCase):
    """linux_screen_helper's read ops, with AT-SPI faked (the helper imports nothing of jarvis_voice)."""

    class Controls:
        def describe_front(self):
            return {"title": "Notes", "app": "x", "pid": 1, "index": 0, "password": None}

        def describe_focus(self):
            return {"title": "Notes", "app": "x", "pid": 1, "role": "Edit", "name": "Name", "password": False}

        def windows(self):
            return [{"pid": 1, "index": 0}]

    def test_read_ops(self):
        c = self.Controls()
        self.assertEqual(linux_screen_helper._read_op(c, "front")["index"], 0)  # noqa: SLF001
        self.assertEqual(linux_screen_helper._read_op(c, "focus")["role"], "Edit")  # noqa: SLF001
        self.assertEqual(linux_screen_helper._read_op(c, "windows"), {"windows": [{"pid": 1, "index": 0}]})  # noqa: SLF001
        self.assertEqual(linux_screen_helper._read_op(None, "ping"), {})  # noqa: SLF001
        with self.assertRaises(RuntimeError):
            linux_screen_helper._read_op(None, "front")  # noqa: SLF001
        self.assertNotIn("frame", linux_screen_helper.READS_OPS)
        self.assertNotIn("key", linux_screen_helper.READS_OPS)


class VisionRegionsOnLinuxTest(unittest.TestCase):
    def capturer(self, windows):
        h, _d = linux(DeskLink(windows=windows))
        h.run = lambda fn, *a: asyncio.sleep(0, fn(*a))   # same thread, awaitable
        return regions.Capturer(h)

    def test_a_window_with_no_place_is_refused_with_the_reason(self):
        cap = self.capturer([EDITOR])
        with self.assertRaises(regions.VisionError) as caught:
            run(cap.window_area("front"))
        self.assertIn("does not say where windows are", str(caught.exception))
        self.assertIn('"Notes"', str(caught.exception))

    def test_a_private_window_by_name_is_refused_first(self):
        cap = self.capturer([EDITOR, FIREFOX_PRIVATE])
        with self.assertRaises(regions.VisionError) as caught:
            run(cap.window_area("Bank"))
        self.assertEqual(str(caught.exception), regions.PRIVATE)

    def test_minimised_windows_are_not_offered_and_the_grab_is_the_hands_own(self):
        cap = self.capturer([EDITOR, dict(FIREFOX_PRIVATE, iconified=True)])
        windows, front = cap._read()  # noqa: SLF001
        self.assertEqual([w.title for w in windows], ["Notes"])
        self.assertEqual(front, linux_hands.window_id(7, 0))
        image, hidden = run(cap.grab(regions.Area((0, 0, 200, 100), "x")))
        self.assertEqual((image.size, hidden), ((200, 100), 0))


class WalkthroughFocusTest(unittest.TestCase):
    def test_read_focus_through_the_desk(self):
        _h, d = linux(DeskLink(focus={"ok": True, "role": "Button", "name": "Save", "password": False}))
        self.assertEqual(walkthrough.read_focus(reads=d), walkthrough.Focus("Button", "Save", None))
        self.assertIsNone(walkthrough.read_focus(reads=desk.NO_DESK))
        broken = mock.Mock()
        broken.focused.side_effect = RuntimeError("boom")
        self.assertIsNone(walkthrough.read_focus(reads=broken))

    def test_a_focus_with_no_place_counts_only_in_the_window_watch(self):
        before, now = walkthrough.Focus("Edit", "a", None), walkthrough.Focus("Button", "b", None)
        self.assertTrue(walkthrough.focus_counts(before, now, None, None))
        self.assertFalse(walkthrough.focus_counts(before, now, (0, 0, 10, 10), (0, 0, 100, 100)))
        self.assertFalse(walkthrough.focus_counts(before, before, None, None))


class TeachFocusTest(unittest.TestCase):
    def test_name_role_and_password_in_one_read(self):
        _h, d = linux(DeskLink(focus={"ok": True, "role": "Edit", "name": "Password", "password": True}))
        self.assertEqual(watch.focused_place(d), ("Password", "Edit", True))
        self.assertEqual(watch.focused_place(d, typing_maybe=False), ("Password", "Edit", False))
        self.assertEqual(watch.focused_place(desk.NO_DESK), ("", "", None))   # unknown: the character is not kept


class FloorOnLinuxTest(unittest.TestCase):
    def test_window_in_front_app_title_and_own_window(self):
        _h, d = linux(DeskLink(front={"ok": True, "title": "Inbox - Mail", "app": "thunderbird", "pid": 50, "index": 0, "password": None}))
        self.assertEqual(floor._desk_foreground(0, d), ("thunderbird", "Inbox - Mail", False))  # noqa: SLF001
        self.assertEqual(floor._desk_foreground(50, d), ("", "", True))  # noqa: SLF001
        self.assertEqual(floor._desk_foreground(0, desk.NO_DESK), ("", "", False))  # noqa: SLF001
        win = desk.windows_desk()
        with mock.patch.object(action_checks, "foreground_window",
                               return_value=action_checks.WindowInfo(1, "Doc", exe=r"C:\Apps\WINWORD.EXE", pid=8)):
            self.assertEqual(floor._desk_foreground(0, win), ("WINWORD", "Doc", False))  # noqa: SLF001

    @unittest.skipIf(os.name == "nt", "the non-Windows reader")
    def test_read_signals_off_windows_uses_the_desk(self):
        _h, d = linux(DeskLink(front={"ok": True, "title": "x" * 500, "app": "code", "pid": 50, "index": 0, "password": None}))
        quiet = mock.patch.object(floor, "linux_signals", lambda pid: ([], False, False))  # no real desktop tools here
        with quiet, mock.patch.object(desk, "current", return_value=d):
            got = floor.read_signals(0)
        self.assertEqual(got.app, "code")
        self.assertEqual(len(got.title), floor.TITLE_LIMIT)
        with quiet, mock.patch.object(desk, "current", side_effect=RuntimeError("boom")):
            self.assertEqual(floor.read_signals(0), floor.Signals())


class WindowsDeskTest(unittest.TestCase):
    """Windows' readers behind the same interface (faked at the reader functions)."""

    def test_private_windows_and_hands_grab_use_the_rule(self):
        with mock.patch.object(desktop, "private_windows", return_value=[(0, 0, 5, 5)]):
            got = desk.windows_desk().private_windows()
        self.assertEqual((got.rects, got.unplaced), (((0, 0, 5, 5),), 0))

    def test_open_windows_from_the_window_readers(self):
        wins = [regions.WindowInfo(11, "KeePassXC", r"C:\KeePass\KeePassXC.exe", (0, 0, 9, 9), 144), regions.WindowInfo(12, "Doc", "w.exe", (1, 1, 5, 5))]
        with mock.patch.object(regions, "read_windows", return_value=wins), mock.patch.object(regions, "front_window", return_value=12):
            got = desk.windows_desk().open_windows()
        self.assertEqual([(w.handle, w.front, w.private, w.dpi) for w in got], [(11, False, True, 144), (12, True, False, 96)])

    def test_hands_without_a_desk_read_windows(self):
        self.assertIsInstance(Hands(None).reads, desk.WindowsDesk)


if __name__ == "__main__":
    unittest.main()

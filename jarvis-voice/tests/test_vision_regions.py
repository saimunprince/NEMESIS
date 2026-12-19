"""Window and rectangle capture (vision/regions.py), with stand-in hands and windows.

No real window is read and no screen is captured here.
"""

from __future__ import annotations

import asyncio
import unittest

from PIL import Image

from jarvis_voice import desktop
from jarvis_voice.vision import regions
from jarvis_voice.vision.regions import Capturer, VisionError, WindowInfo
from tests.test_screens import OWNER_PC, SINGLE, FakeHands

NOTEPAD = WindowInfo(11, "notes.txt - Notepad", r"C:\Windows\notepad.exe", (100, 100, 900, 700), 144)
CHROME = WindowInfo(22, "Inbox - Google Chrome", r"C:\Program Files\Google\Chrome\chrome.exe", (-1800, 0, -200, 900), 96)
SECRET = WindowInfo(33, "New InPrivate tab - Microsoft Edge", r"C:\Program Files\Edge\msedge.exe", (0, 0, 800, 600), 96)
VAULT = WindowInfo(44, "Vault", r"C:\Program Files\KeePassXC\KeePassXC.exe", (0, 0, 800, 600), 96)
OFFSCREEN = WindowInfo(55, "Lost", "lost.exe", (5000, 5000, 5400, 5300), 96)


def capturer(raw=SINGLE, windows=(NOTEPAD, CHROME, SECRET, VAULT, OFFSCREEN), front=11):
    grabs: list[tuple] = []

    def grab(region):
        grabs.append(region)
        return Image.new("RGB", (region[2], region[3])), 0

    return Capturer(FakeHands(raw), grab=grab, windows=lambda: list(windows), front=lambda: front), grabs


def run(coro):
    return asyncio.run(coro)


class PureTests(unittest.TestCase):
    def test_window_spec(self) -> None:
        self.assertEqual(regions.window_spec(1234), 1234)
        self.assertEqual(regions.window_spec(" 1234 "), 1234)
        self.assertEqual(regions.window_spec("front"), "")
        self.assertEqual(regions.window_spec(None), "")
        self.assertEqual(regions.window_spec("  Note  pad "), "Note pad")
        with self.assertRaises(VisionError):
            regions.window_spec(True)

    def test_pick_window(self) -> None:
        windows = [CHROME, NOTEPAD, WindowInfo(66, "Notepad", "notepad.exe", (0, 0, 10, 10))]
        self.assertIs(regions.pick_window(11, windows), NOTEPAD)
        self.assertIs(regions.pick_window("notepad", windows).handle, 66)      # exact title wins
        self.assertIs(regions.pick_window("inbox", windows), CHROME)            # else topmost containing it
        self.assertIs(regions.pick_window("", windows, front=22), CHROME)
        self.assertIsNone(regions.pick_window("excel", windows))
        self.assertIsNone(regions.pick_window(999, windows))

    def test_private_windows_are_known(self) -> None:
        self.assertTrue(SECRET.private)
        self.assertTrue(VAULT.private)
        self.assertFalse(NOTEPAD.private)

    def test_clip_to_screens(self) -> None:
        screens = desktop.order(OWNER_PC)
        self.assertEqual(regions.clip((-2000, -100, 500, 500), screens), (-1920, -48, 420, 448))
        self.assertIsNone(regions.clip((5000, 5000, 100, 100), screens))
        self.assertEqual(regions.clip((10, 10, 50, 50), []), (10, 10, 50, 50))

    def test_titles_are_screen_text(self) -> None:
        self.assertEqual(regions.clean_title('a "b"\n c'), "a 'b' c")
        self.assertLessEqual(len(regions.clean_title("x" * 500)), regions.TITLE_MAX_CHARS)


class CapturerTests(unittest.TestCase):
    def test_window_by_handle_title_and_front(self) -> None:
        cap, _ = capturer()
        area = run(cap.window_area(11))
        self.assertEqual(area.region, (100, 100, 800, 600))
        self.assertEqual(area.handle, 11)
        self.assertEqual(area.dpi, 144)
        self.assertIn("notes.txt - Notepad", area.label)
        self.assertEqual(run(cap.window_area("front")).handle, 11)
        self.assertEqual(run(cap.window_area(None)).handle, 11)

    def test_window_on_the_left_screen_keeps_negative_positions(self) -> None:
        cap, grabs = capturer(raw=OWNER_PC)
        area = run(cap.window_area("chrome"))
        self.assertEqual(area.region, (-1800, 0, 1600, 900))
        image, hidden = run(cap.grab(area))
        self.assertEqual(grabs, [(-1800, 0, 1600, 900)])
        self.assertEqual(image.size, (1600, 900))
        self.assertEqual(hidden, 0)

    def test_window_partly_off_screen_is_cut_to_the_screens(self) -> None:
        cap, _ = capturer(raw=SINGLE)   # only the main screen: the Chrome window sits left of it
        with self.assertRaises(VisionError) as caught:
            run(cap.window_area(22))
        self.assertIn("not on any screen", str(caught.exception))

    def test_private_window_is_refused_by_name_and_handle(self) -> None:
        cap, grabs = capturer()
        for spec in ("InPrivate", 44):
            with self.assertRaises(VisionError) as caught:
                run(cap.window_area(spec))
            self.assertEqual(str(caught.exception), regions.PRIVATE)
        self.assertEqual(grabs, [])

    def test_unknown_window_says_so(self) -> None:
        cap, _ = capturer()
        with self.assertRaises(VisionError) as caught:
            run(cap.window_area("excel"))
        self.assertIn('"excel" in its title', str(caught.exception))
        cap, _ = capturer(front=0)
        with self.assertRaises(VisionError):
            run(cap.window_area("front"))

    def test_rect_area(self) -> None:
        cap, _ = capturer(raw=OWNER_PC)
        self.assertEqual(run(cap.rect_area((-100, -100, 300, 300))).region, (-100, -48, 300, 248))
        with self.assertRaises(VisionError):
            run(cap.rect_area((10, 10, 2, 2)))
        with self.assertRaises(VisionError):
            run(cap.rect_area((9000, 9000, 100, 100)))

    def test_whole_desktop(self) -> None:
        cap, _ = capturer(raw=OWNER_PC)
        self.assertEqual(run(cap.whole()).region, (-1920, -48, 3840, 1128))

    def test_real_hands_grab_is_the_hands_own(self) -> None:
        # Without a stand-in, the capture is the hands' _grab (private windows blacked out there).
        class Hands(FakeHands):
            @staticmethod
            def _grab(region):
                return ("picture of", region), 2

        cap = Capturer(Hands(SINGLE), windows=lambda: [], front=lambda: 0)
        self.assertEqual(run(cap.grab(regions.Area((1, 2, 30, 40), "x"))), (("picture of", (1, 2, 30, 40)), 2))


if __name__ == "__main__":
    unittest.main()

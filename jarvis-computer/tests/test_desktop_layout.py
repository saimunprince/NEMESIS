"""Every screen for the glow/HUD, with stand-ins.

No real screen and no real window: the screens are fixed arrangements (same as
tests/node/_monitors-fixtures.js), the monitor reader's user32 / shcore are small
recorders, and the overlay's layered windows are swapped for a recorder.

Run:
  computer-runtime\\venv\\Scripts\\python.exe -m unittest discover -s jarvis-computer/tests
"""

import os
import sys
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))

import desktop_layout as dl  # noqa: E402

OWNER_PC = [(-1920, -48, 1920, 1080, False), (0, 0, 1920, 1080, True)]   # second screen on the LEFT, 48 px higher
SINGLE = [(0, 0, 1920, 1080, True)]
MIXED_DPI = [(0, 0, 2560, 1440, True, 1.5), (2560, 0, 1920, 1080, False, 1.0)]
PORTRAIT_ABOVE = [(0, 0, 1920, 1080, True), (-1080, -1920, 1080, 1920, False)]


class LayoutTests(unittest.TestCase):
    def test_order(self):
        screens = dl.order(OWNER_PC)
        self.assertEqual([(s.number, s.left, s.primary) for s in screens], [(1, 0, True), (2, -1920, False)])

    def test_layout_key_notices_a_change(self):
        self.assertNotEqual(dl.layout_key(dl.order(OWNER_PC)), dl.layout_key(dl.order(SINGLE)))
        self.assertNotEqual(dl.layout_key(dl.order(MIXED_DPI)), dl.layout_key(dl.order([(0, 0, 2560, 1440, True, 1.25), (2560, 0, 1920, 1080, False, 1.0)])))


class LayoutEdges(unittest.TestCase):
    def test_screens_without_a_size_are_dropped(self):
        screens = dl.order([(0, 0, 0, 1080, True), (100, 0, 800, 0, False), (0, 0, 1280, 720, False)])
        self.assertEqual([(s.number, s.width, s.height, s.primary, s.scale) for s in screens], [(1, 1280, 720, False, 1.0)])

    def test_numbering_is_main_first_then_left_to_right_then_top_to_bottom(self):
        screens = dl.order([(1920, 0, 800, 600, False), (0, -600, 800, 600, False), (0, 600, 800, 600, False), (0, 0, 1920, 600, True, 1.25)])
        self.assertEqual([(s.left, s.top) for s in screens], [(0, 0), (0, -600), (0, 600), (1920, 0)])
        self.assertEqual([s.number for s in screens], [1, 2, 3, 4])
        self.assertEqual(screens[0].scale, 1.25)

    def test_no_screens(self):
        self.assertEqual(dl.order([]), [])
        self.assertIsNone(dl.screen_at([], 0, 0))
        self.assertEqual(dl.layout_key([]), ())

    def test_a_screen_holds_its_left_top_edge_but_not_its_right_bottom_edge(self):
        one = dl.order(SINGLE)[0]
        self.assertEqual((one.right, one.bottom), (1920, 1080))
        self.assertTrue(one.contains(0, 0))
        self.assertTrue(one.contains(1919.9, 1079.9))
        self.assertFalse(one.contains(1920, 0))
        self.assertFalse(one.contains(0, 1080))
        self.assertFalse(one.contains(-1, 0))

    def test_screen_at_picks_the_screen_under_the_point(self):
        screens = dl.order(OWNER_PC)
        self.assertEqual(dl.screen_at(screens, -1, 500).number, 2)
        self.assertEqual(dl.screen_at(screens, 0, 500).number, 1)
        self.assertIsNone(dl.screen_at(screens, -1, 1050))     # under the left screen, which sits 48 px higher
        self.assertIsNone(dl.screen_at(screens, 5000, 5000))

    def test_layout_key_sees_a_move_a_resize_a_new_main_screen_and_a_rescale(self):
        base = dl.layout_key(dl.order([(0, 0, 1920, 1080, True, 1.0), (1920, 0, 1920, 1080, False, 1.0)]))
        for other in (
            [(0, 0, 1920, 1080, True, 1.0), (1920, 10, 1920, 1080, False, 1.0)],
            [(0, 0, 1920, 1080, True, 1.0), (1920, 0, 1280, 1024, False, 1.0)],
            [(0, 0, 1920, 1080, False, 1.0), (1920, 0, 1920, 1080, True, 1.0)],
            [(0, 0, 1920, 1080, True, 1.0), (1920, 0, 1920, 1080, False, 1.5)],
        ):
            self.assertNotEqual(dl.layout_key(dl.order(other)), base, other)
        self.assertEqual(dl.layout_key(dl.order([(1920, 0, 1920, 1080, False), (0, 0, 1920, 1080, True)])), base)


class OffWindows(unittest.TestCase):
    def test_the_reader_is_empty_where_there_is_no_win32(self):
        with mock.patch.object(dl, "IS_WINDOWS", False):
            self.assertEqual(dl.read_screens(), [])


# ── the monitor reader, with recorders in place of the DLLs ─────────────────


class FakeUser32:
    def __init__(self, monitors):
        self.monitors = monitors

    def EnumDisplayMonitors(self, _dc, _clip, callback, _data):  # noqa: N802
        for handle in self.monitors:
            callback(handle, None, None, 0)
        return 1

    def GetMonitorInfoW(self, handle, ref):  # noqa: N802
        monitor = self.monitors[int(handle)]
        if monitor.get("gone"):
            return 0
        info = ref._obj
        r = info.rcMonitor
        r.left, r.top, r.right, r.bottom = monitor["rect"]
        info.dwFlags = 1 if monitor.get("primary") else 0
        return 1


class FakeShcore:
    def __init__(self, dpi):
        self.dpi = dpi

    def GetDpiForMonitor(self, handle, _kind, dx, dy):  # noqa: N802
        value = self.dpi[int(handle)]
        if isinstance(value, Exception):
            raise value
        if value is None:
            return 1                               # the call failed
        dx._obj.value = dy._obj.value = value
        return 0


@unittest.skipUnless(os.name == "nt", "the monitor reader is Win32 (ctypes callbacks and structures)")
class ScreenReader(unittest.TestCase):
    MONITORS = {
        1: {"rect": (-1920, -48, 0, 1032)},
        2: {"rect": (0, 0, 2560, 1440), "primary": True},
        3: {"rect": (2560, 0, 4480, 1080)},
        4: {"rect": (0, 0, 0, 0), "gone": True},
    }

    def read(self, shcore):
        with mock.patch.object(dl, "_user32", FakeUser32(self.MONITORS)), mock.patch.object(dl, "_shcore", shcore):
            return dl.read_screens()

    def test_screens_come_back_numbered_with_their_scale(self):
        screens = self.read(FakeShcore({1: 96, 2: 144, 3: 120}))
        self.assertEqual([(s.number, s.left, s.top, s.width, s.height, s.primary, s.scale) for s in screens], [
            (1, 0, 0, 2560, 1440, True, 1.5),
            (2, -1920, -48, 1920, 1080, False, 1.0),
            (3, 2560, 0, 1920, 1080, False, 1.25),
        ])

    def test_scale_is_one_when_it_cannot_be_read(self):
        for shcore in (None, FakeShcore({1: None, 2: OSError("no"), 3: 0})):
            screens = self.read(shcore)
            self.assertEqual([s.scale for s in screens], [1.0, 1.0, 1.0])
            self.assertEqual(len(screens), 3)


# ── overlay: one glow per screen, HUD on the main one, rebuilt on change ────


class FakeWindow:
    made = []

    def __init__(self, w, h, x, y, click_through, handler=None):
        self.w, self.h, self.x, self.y, self.click_through = w, h, x, y, click_through
        self.destroyed = False
        FakeWindow.made.append(self)

    def destroy(self):
        self.destroyed = True

    def hide(self):
        pass


class OverlayTests(unittest.TestCase):
    def setUp(self):
        if os.name != "nt":
            self.skipTest("the overlay is Windows only")
        import overlay_hud
        self.hud = overlay_hud
        self._win, self._read, self._esc = overlay_hud.LayeredWindow, dl.read_screens, overlay_hud.EscGuard
        overlay_hud.LayeredWindow = FakeWindow
        overlay_hud.EscGuard = None
        FakeWindow.made = []

    def tearDown(self):
        self.hud.LayeredWindow, dl.read_screens, self.hud.EscGuard = self._win, self._read, self._esc

    def test_glow_on_every_screen_and_hud_on_the_main_one(self):
        dl.read_screens = lambda: dl.order(OWNER_PC)
        app = self.hud.OverlayApp()
        self.assertEqual([(a.win.x, a.win.y, a.win.w, a.win.h) for a in app.auras], [(0, 0, 1920, 1080), (-1920, -48, 1920, 1080)])
        self.assertTrue(all(a.win.click_through for a in app.auras))
        self.assertTrue(app.hud.win.click_through)
        self.assertEqual(app.hud.win.y, 0)
        self.assertTrue(0 <= app.hud.win.x < 1920)

    def test_screen_change_rebuilds_the_glow_and_keeps_the_task(self):
        dl.read_screens = lambda: dl.order(SINGLE)
        app = self.hud.OverlayApp()
        app._apply({"cmd": "state", "state": {"phase": "running", "id": "t1", "step": 2, "maxSteps": 9}}, 1.0)
        first = list(FakeWindow.made)
        dl.read_screens = lambda: dl.order(PORTRAIT_ABOVE)
        app._check_layout(2.0)
        self.assertTrue(all(w.destroyed for w in first))
        self.assertEqual(len(app.auras), 2)
        self.assertEqual((app.auras[1].win.x, app.auras[1].win.y), (-1080, -1920))
        self.assertEqual(app.hud.state.get("phase"), "running")
        self.assertTrue(all(a.alpha_target == 1.0 for a in app.auras))
        # Same layout again: nothing rebuilt.
        count = len(FakeWindow.made)
        app._check_layout(3.0)
        self.assertEqual(len(FakeWindow.made), count)


if __name__ == "__main__":
    unittest.main()

"""Every screen for the computer agent and its glow/HUD, with stand-ins.

No real mouse, no real screen picture, no real window: the screens are fixed
arrangements (same as tests/node/_monitors-fixtures.js) and the overlay's
layered windows are swapped for a recorder.

Run:
  computer-runtime\\venv\\Scripts\\python.exe -m unittest discover -s jarvis-computer/tests
"""

import os
import sys
import unittest

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))

import desktop_layout as dl  # noqa: E402

OWNER_PC = [(-1920, -48, 1920, 1080, False), (0, 0, 1920, 1080, True)]   # second screen on the LEFT, 48 px higher
SINGLE = [(0, 0, 1920, 1080, True)]
MIXED_DPI = [(0, 0, 2560, 1440, True, 1.5), (2560, 0, 1920, 1080, False, 1.0)]
PORTRAIT_ABOVE = [(0, 0, 1920, 1080, True), (-1080, -1920, 1080, 1920, False)]
THREE_IN_ROW = [(-1920, 0, 1920, 1080, False), (0, 0, 2560, 1440, True), (2560, 200, 1280, 1024, False)]


class LayoutTests(unittest.TestCase):
    def test_order_and_bounds(self):
        screens = dl.order(OWNER_PC)
        self.assertEqual([(s.number, s.left, s.primary) for s in screens], [(1, 0, True), (2, -1920, False)])
        self.assertEqual(dl.bounds(screens), (-1920, -48, 3840, 1128))
        self.assertEqual(dl.bounds(dl.order(PORTRAIT_ABOVE)), (-1080, -1920, 3000, 3000))

    def test_emergency_corners_on_the_owner_pc(self):
        corners = set(dl.stuck_corners(dl.order(OWNER_PC)))
        self.assertNotIn((0, 0), corners)          # leads onto the left screen: the old corner that did not work here
        self.assertEqual(corners, {(1919, 0), (1919, 1079), (0, 1079), (-1920, -48), (-1, -48), (-1920, 1031)})
        self.assertEqual(set(dl.stuck_corners(dl.order(SINGLE))), {(0, 0), (1919, 0), (0, 1079), (1919, 1079)})

    def test_picture_size_keeps_each_screen_as_sharp_as_a_lone_one(self):
        self.assertEqual(dl.picture_size(dl.order(SINGLE), (0, 0, 1920, 1080)), (1920, 1080))
        self.assertEqual(dl.picture_size(dl.order(OWNER_PC), (-1920, -48, 3840, 1128)), (3840, 1128))
        # A 2560x1440 panel is shrunk to 1920 wide alone, and so in the desktop picture.
        self.assertEqual(dl.picture_size(dl.order(MIXED_DPI), (0, 0, 4480, 1440)), (3360, 1080))
        # Three screens: the whole stays within DESKTOP_MAX_DIM.
        w, h = dl.picture_size(dl.order(THREE_IN_ROW), dl.bounds(dl.order(THREE_IN_ROW)))
        self.assertLessEqual(max(w, h), dl.DESKTOP_MAX_DIM)

    def test_layout_key_notices_a_change(self):
        self.assertNotEqual(dl.layout_key(dl.order(OWNER_PC)), dl.layout_key(dl.order(SINGLE)))
        self.assertNotEqual(dl.layout_key(dl.order(MIXED_DPI)), dl.layout_key(dl.order([(0, 0, 2560, 1440, True, 1.25), (2560, 0, 1920, 1080, False, 1.0)])))

    def test_privacy_rule_and_blanking(self):
        self.assertTrue(dl.is_private("New Incognito tab - Google Chrome"))
        self.assertTrue(dl.is_private("", r"C:\Program Files\Bitwarden\Bitwarden.exe"))
        self.assertFalse(dl.is_private("Notepad", "notepad.exe"))
        image = Image.new("RGB", (3840, 1128), (255, 255, 255))
        self.assertEqual(dl.blank(image, [(-1000, 100, -500, 400)], (-1920, -48)), 1)
        self.assertEqual(image.getpixel((1000, 300)), (0, 0, 0))
        self.assertEqual(image.getpixel((2000, 300)), (255, 255, 255))


# ── runner: model picture -> desktop pixel, and a screen change mid-run ─────


class FakeAci:
    def __init__(self, width, height, gw, gh):
        self.width, self.height = width, height
        self.engine_params_for_grounding = {"grounding_width": gw, "grounding_height": gh}

    def resize_coordinates(self, c):
        g = self.engine_params_for_grounding
        return [round(c[0] * self.width / g["grounding_width"]), round(c[1] * self.height / g["grounding_height"])]

    def generate_text_coords(self, phrase, obs, alignment=""):
        return [100, 50]


class RunnerTests(unittest.TestCase):
    def setUp(self):
        import runner
        self.runner = runner
        self._read = dl.read_screens
        self._points = list(runner.pyautogui.FAILSAFE_POINTS)

    def tearDown(self):
        dl.read_screens = self._read
        self.runner.pyautogui.FAILSAFE_POINTS[:] = self._points

    def agent(self, raw):
        screens = dl.order(raw)
        box = dl.bounds(screens)
        a = self.runner.ComputerAgent.__new__(self.runner.ComputerAgent)
        a.origin = (box[0], box[1])
        a.screen_w, a.screen_h = box[2], box[3]
        a.scaled_w, a.scaled_h = dl.picture_size(screens, box)
        a._layout = dl.layout_key(screens)
        a.grounding_agent = FakeAci(a.screen_w, a.screen_h, a.scaled_w, a.scaled_h)
        a._patch_origin()
        a._patch_text_coords()
        return a

    def test_click_in_the_picture_lands_on_the_left_screen(self):
        a = self.agent(OWNER_PC)
        # Model picture 3840x1128 of a 3840x1128 desktop whose top-left is (-1920, -48).
        self.assertEqual(a.grounding_agent.resize_coordinates([100, 200]), [-1820, 152])
        self.assertEqual(a.grounding_agent.resize_coordinates([3839, 1127]), [1919, 1079])
        self.assertEqual(a.grounding_agent.generate_text_coords("x", {}), [-1820, 2])

    def test_one_screen_pc_is_unchanged(self):
        a = self.agent(SINGLE)
        self.assertEqual(a.grounding_agent.resize_coordinates([960, 540]), [960, 540])

    def test_screen_removed_mid_run_moves_picture_coordinates_and_corners(self):
        a = self.agent(OWNER_PC)
        dl.read_screens = lambda: dl.order(SINGLE)
        a._grab_origin = (0, 0)
        a._sync_layout(Image.new("RGB", (1920, 1080)))
        self.assertEqual((a.origin, a.screen_w, a.screen_h, a.scaled_w, a.scaled_h), ((0, 0), 1920, 1080, 1920, 1080))
        self.assertEqual(a.grounding_agent.engine_params_for_grounding, {"grounding_width": 1920, "grounding_height": 1080})
        self.assertEqual(a.grounding_agent.resize_coordinates([10, 10]), [10, 10])
        self.assertEqual(set(self.runner.pyautogui.FAILSAFE_POINTS), {(0, 0), (1919, 0), (0, 1079), (1919, 1079)})

    def test_screen_added_above(self):
        a = self.agent(SINGLE)
        dl.read_screens = lambda: dl.order(PORTRAIT_ABOVE)
        a._grab_origin = (-1080, -1920)
        a._sync_layout(Image.new("RGB", (3000, 3000)))
        self.assertEqual(a.origin, (-1080, -1920))
        x, y = a.grounding_agent.resize_coordinates([0, 0])
        self.assertEqual((x, y), (-1080, -1920))
        self.assertIn((-1080, -1920), self.runner.pyautogui.FAILSAFE_POINTS)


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

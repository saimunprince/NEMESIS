""""Show me how" pointer in the HUD process (overlay_hud.Pointer), with stand-ins.

No real window and no real screen: the layered windows are recorders and the
screens are the fixed arrangements of tests/node/_monitors-fixtures.js.

Run:
  computer-runtime\\venv\\Scripts\\python.exe -m unittest discover -s jarvis-computer/tests
"""

import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))

import desktop_layout as dl  # noqa: E402

OWNER_PC = [(-1920, -48, 1920, 1080, False), (0, 0, 1920, 1080, True)]
SINGLE = [(0, 0, 1920, 1080, True)]
MIXED_DPI = [(0, 0, 2560, 1440, True, 1.5), (2560, 0, 1920, 1080, False, 1.0)]


class RecWindow:
    made = []

    def __init__(self, w, h, x, y, click_through, handler=None):
        self.w, self.h, self.x, self.y, self.click_through, self.handler = w, h, x, y, click_through, handler
        self.destroyed = False
        self.shown = False
        self.alpha = None
        RecWindow.made.append(self)

    def set_array(self, arr):
        self.size = (arr.shape[1], arr.shape[0])

    def show(self):
        self.shown = True

    def hide(self):
        self.shown = False

    def flush(self, alpha=255, x=None, y=None, h=None):
        self.alpha = alpha

    def destroy(self):
        self.destroyed = True


@unittest.skipUnless(os.name == "nt", "the overlay is Windows only")
class PointerTests(unittest.TestCase):
    def setUp(self):
        import overlay_hud
        self.hud = overlay_hud
        self._win, self._read, self._esc = overlay_hud.LayeredWindow, dl.read_screens, overlay_hud.EscGuard
        overlay_hud.LayeredWindow = RecWindow
        overlay_hud.EscGuard = None
        RecWindow.made = []
        self.events = []

    def tearDown(self):
        self.hud.LayeredWindow, dl.read_screens, self.hud.EscGuard = self._win, self._read, self._esc

    def app(self, raw):
        dl.read_screens = lambda: dl.order(raw)
        app = self.hud.OverlayApp()
        app.emit = lambda event, **fields: self.events.append((event, fields))
        app.pointer.emit = app.emit
        return app

    def pointer_msg(self, steps, index=0):
        return {"cmd": "pointer", "pointer": {"steps": steps, "index": index}}

    def test_clean_pointer_drops_bad_steps(self):
        clean = self.hud.clean_pointer
        self.assertIsNone(clean(None))
        self.assertIsNone(clean({"steps": [{"x": "a", "y": 1}]}))
        got = clean({"steps": [{"x": 1, "y": 2, "label": "  Click\n File "}, {"x": 9e9, "y": 0}], "index": 7})
        self.assertEqual(got, {"steps": [{"x": 1, "y": 2, "label": "Click File"}], "index": 0})

    def test_card_stays_on_the_screen_of_the_point(self):
        place = self.hud.place_card
        self.assertEqual(place(100, 100, (0, 0, 1920, 1080), 300, 150, 46, 10), (146, 146, 1, 1))
        # Bottom-right corner: the card flips to the top-left.
        x, y, dx, dy = place(1900, 1060, (0, 0, 1920, 1080), 300, 150, 46, 10)
        self.assertEqual((dx, dy), (-1, -1))
        self.assertTrue(0 <= x and x + 300 <= 1920 and 0 <= y and y + 150 <= 1080)
        # Left screen at negative x.
        x, y, _dx, _dy = place(-30, 500, (-1920, -48, 1920, 1080), 300, 150, 46, 10)
        self.assertTrue(-1920 <= x and x + 300 <= 0)

    def test_ring_on_the_left_screen_and_card_beside_it(self):
        app = self.app(OWNER_PC)
        app._apply(self.pointer_msg([{"x": -1000, "y": 400, "label": "Click File"}, {"x": 50, "y": 50, "label": "Then Save"}]), 1.0)
        marker, card = app.pointer.marker, app.pointer.card
        self.assertTrue(marker.click_through)
        self.assertFalse(card.click_through)              # only the card takes clicks (Next / Done)
        self.assertEqual((marker.x + marker.w // 2, marker.y + marker.h // 2), (-1000, 400))
        self.assertTrue(-1920 <= card.x and card.x + card.w <= 0)
        self.assertEqual(set(app.pointer.buttons), {"next", "done"})
        self.assertTrue(marker.shown and card.shown)

    def test_last_step_has_only_done_and_a_click_on_it_is_reported(self):
        app = self.app(SINGLE)
        app._apply(self.pointer_msg([{"x": 500, "y": 500, "label": "A"}, {"x": 600, "y": 600, "label": "B"}], index=1), 1.0)
        self.assertEqual(set(app.pointer.buttons), {"done"})
        l, t, r, b = app.pointer.buttons["done"]
        lp = ((t + 2) << 16) | (l + 2)
        self.assertEqual(app.pointer._on_card(self.hud.WM_LBUTTONUP, 0, lp), 0)
        self.assertEqual(self.events[-1], ("pointer", {"action": "done"}))
        # A click on the card's text is not a button.
        before = len(self.events)
        app.pointer._on_card(self.hud.WM_LBUTTONUP, 0, (2 << 16) | 2)
        self.assertEqual(len(self.events), before)
        # The card never takes the focus from the user's own app.
        self.assertEqual(app.pointer._on_card(self.hud.WM_MOUSEACTIVATE, 0, 0), self.hud.MA_NOACTIVATE)

    def test_hide_of_the_hud_keeps_the_pointer_and_null_clears_it(self):
        app = self.app(SINGLE)
        app._apply(self.pointer_msg([{"x": 500, "y": 500, "label": "A"}]), 1.0)
        marker = app.pointer.marker
        app._apply({"cmd": "hide"}, 2.0)
        self.assertFalse(marker.destroyed)
        app._apply({"cmd": "pointer", "pointer": None}, 3.0)
        self.assertTrue(marker.destroyed)
        self.assertIsNone(app.pointer.marker)

    def test_screen_change_moves_it_or_drops_it(self):
        app = self.app(OWNER_PC)
        app._apply(self.pointer_msg([{"x": -1000, "y": 400, "label": "A"}]), 1.0)
        first = app.pointer.marker
        dl.read_screens = lambda: dl.order(SINGLE)
        app._check_layout(2.0)
        self.assertTrue(first.destroyed)
        self.assertIsNone(app.pointer.marker)
        self.assertEqual(self.events[-1], ("pointer", {"action": "gone"}))

    def test_scaled_screen_draws_bigger(self):
        app = self.app(MIXED_DPI)
        app._apply(self.pointer_msg([{"x": 3000, "y": 500, "label": "A"}]), 1.0)
        small = app.pointer.marker.w
        app._apply(self.pointer_msg([{"x": 500, "y": 500, "label": "A"}]), 2.0)
        self.assertGreater(app.pointer.marker.w, small)


if __name__ == "__main__":
    unittest.main()

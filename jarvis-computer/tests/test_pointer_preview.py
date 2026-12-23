"""Pointer preview (docs/FREEFALL_AUDIT.md, item F15): the HUD's part.

While an action's question or checks are pending, Electron's marks carry a preview target with a short
status line: the comet (the overlay's pointer marker, never the real mouse) flies there and the line
shows beside the target. The rules (overlay_marks.py) on any OS; the HUD with stand-in windows
(test_pointer_hud.RecWindow) on Windows only. No real window, mouse or screen.
"""

from __future__ import annotations

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import desktop_layout as dl  # noqa: E402
import overlay_marks as om  # noqa: E402
from test_pointer_hud import SINGLE, RecWindow  # noqa: E402
from test_walkthrough_ring import FakeEsc  # noqa: E402

PREVIEW = {"tool": "left_click", "points": [[900, 500]], "preview": True, "status": "Clicking Send"}


class PreviewRuleTests(unittest.TestCase):
    def test_only_an_explicit_true_keeps_the_preview(self):
        self.assertEqual(om.clean_marks({"target": PREVIEW})["target"],
                         {"tool": "left_click", "points": [(900, 500)], "preview": True, "status": "Clicking Send"})
        for odd in ("true", 1, None):
            target = om.clean_marks({"target": {**PREVIEW, "preview": odd}})["target"]
            self.assertNotIn("preview", target)
            self.assertNotIn("status", target)
            self.assertIsNone(om.preview_point(target))

    def test_the_status_is_one_short_line(self):
        target = om.clean_marks({"target": {**PREVIEW, "status": "Clicking\n\u202eSend " + "x" * 90}})["target"]
        self.assertNotIn("\n", target["status"])
        self.assertNotIn("\u202e", target["status"])
        self.assertLessEqual(len(target["status"]), om.STATUS_CHARS)

    def test_the_flight_starts_at_the_cursor_and_ends_exactly_on_the_target(self):
        start, end = (100, 900), (1500, 300)
        self.assertEqual(om.flight_point(start, end, 10.0, 10.0), start)
        length = om.flight_secs(start, end)
        self.assertTrue(om.FLY_MIN_S <= length <= om.FLY_MAX_S)
        self.assertEqual(om.flight_point(start, end, 10.0, 10.0 + length), end)
        self.assertEqual(om.flight_point(start, end, 10.0, 99.0), end)
        mid = om.flight_point(start, end, 10.0, 10.0 + length / 2)
        self.assertTrue(start[0] < mid[0] < end[0])
        self.assertLess(mid[1], (start[1] + end[1]) / 2, "the arc is lifted up the screen")

    def test_flight_time_grows_with_distance_within_bounds(self):
        self.assertEqual(om.flight_secs((0, 0), (1, 0)), om.FLY_MIN_S)
        self.assertEqual(om.flight_secs((0, 0), (90000, 0)), om.FLY_MAX_S)
        self.assertLess(om.flight_secs((0, 0), (300, 0)), om.flight_secs((0, 0), (600, 0)))

    def test_same_status(self):
        a = om.clean_marks({"target": PREVIEW})["target"]
        self.assertTrue(om.same_status(a, dict(a)))
        self.assertFalse(om.same_status(a, {**a, "status": "Typing"}))
        self.assertFalse(om.same_status(a, None))
        self.assertTrue(om.same_status(None, om.clean_marks({"target": {**PREVIEW, "preview": False}})["target"]))


@unittest.skipUnless(os.name == "nt", "the overlay is Windows only")
class PreviewHudTests(unittest.TestCase):
    def setUp(self):
        import overlay_hud
        self.hud = overlay_hud
        self._win, self._read, self._esc = overlay_hud.LayeredWindow, dl.read_screens, overlay_hud.EscGuard
        overlay_hud.LayeredWindow = RecWindow
        overlay_hud.EscGuard = FakeEsc
        RecWindow.made = []

    def tearDown(self):
        self.hud.LayeredWindow, dl.read_screens, self.hud.EscGuard = self._win, self._read, self._esc

    def app(self):
        dl.read_screens = lambda: dl.order(SINGLE)
        app = self.hud.OverlayApp()
        app.emit = lambda event, **fields: None
        return app

    def test_the_comet_flies_to_the_target_and_the_line_shows_beside_it(self):
        app = self.app()
        app._apply({"cmd": "marks", "marks": {"active": True, "target": PREVIEW}}, 1.0)
        status = app.marks.status_win
        self.assertIsNotNone(status)
        self.assertTrue(status.click_through and status.shown and status.handler is None)
        self.assertEqual(app.marks.pointer_at(1.0, (10, 10)), (10, 10), "it starts at the real cursor")
        self.assertEqual(app.marks.pointer_at(5.0, (10, 10)), (900, 500))
        # The input ran (the target goes): the line goes and the comet is the real cursor again.
        app._apply({"cmd": "marks", "marks": {"active": True, "target": None}}, 5.1)
        self.assertTrue(status.destroyed)
        self.assertIsNone(app.marks.status_win)
        self.assertEqual(app.marks.pointer_at(5.2, (42, 43)), (42, 43))

    def test_a_plain_target_moves_nothing_and_shows_no_line(self):
        app = self.app()
        app._apply({"cmd": "marks", "marks": {"active": True, "target": {"tool": "left_click", "points": [[900, 500]]}}}, 1.0)
        self.assertIsNone(app.marks.status_win)
        self.assertEqual(app.marks.pointer_at(9.0, (10, 10)), (10, 10))

    def test_hide_takes_it_down(self):
        app = self.app()
        app._apply({"cmd": "marks", "marks": {"active": True, "target": PREVIEW}}, 1.0)
        status = app.marks.status_win
        app.marks.hide()
        self.assertTrue(status.destroyed)
        self.assertEqual(app.marks.pointer_at(9.0, (10, 10)), (10, 10))


if __name__ == "__main__":
    unittest.main()

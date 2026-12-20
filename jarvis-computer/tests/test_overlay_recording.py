"""R6 teach by showing: the red dot and timer on the overlay while the user records a skill.

overlay_marks.py (clean_recording, recording_clock, recording_place, recording_dot_alpha) on any
OS; overlay_hud.RecordingSign and the "recording" command with recorder windows (no real window).
"""

import os
import sys
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))

import desktop_layout as dl  # noqa: E402
import overlay_marks as om  # noqa: E402

WINDOWS_ONLY = unittest.skipUnless(os.name == "nt", "the overlay is Windows only (layered windows, Win32 structures at import)")


class RecordingRules(unittest.TestCase):
    def test_clean(self):
        self.assertIsNone(om.clean_recording(None))
        self.assertIsNone(om.clean_recording("x"))
        self.assertIsNone(om.clean_recording({"elapsed_ms": "soon"}))
        self.assertEqual(om.clean_recording({"elapsed_ms": 1500, "steps": 3}), {"elapsed_ms": 1500, "steps": 3})
        self.assertEqual(om.clean_recording({"elapsed_ms": -5, "steps": -1}), {"elapsed_ms": 0, "steps": 0})
        self.assertEqual(om.clean_recording({})["elapsed_ms"], 0)

    def test_clock_counts_on_with_the_hud_clock(self):
        self.assertEqual(om.recording_clock(0, 10.0, 10.0), "0:00")
        self.assertEqual(om.recording_clock(7000, 10.0, 10.4), "0:07")
        self.assertEqual(om.recording_clock(7000, 10.0, 15.0), "0:12")
        self.assertEqual(om.recording_clock(754000, 0.0, 0.0), "12:34")
        self.assertEqual(om.recording_clock(3723000, 0.0, 0.0), "1:02:03")
        self.assertEqual(om.recording_clock(5000, 10.0, 9.0), "0:05")   # a clock that went back adds nothing

    def test_place_is_the_top_right_corner_inside_the_screen(self):
        left, top, w, h = om.recording_place((0, 0, 1920, 1080), 1.0)
        self.assertEqual((w, h), (om.RECORD_W, om.RECORD_H))
        self.assertEqual(left + w + om.RECORD_MARGIN, 1920)
        self.assertEqual(top, om.RECORD_MARGIN)
        left2, top2, w2, _ = om.recording_place((-1280, -200, 1280, 1024), 1.5)
        self.assertEqual(left2 + w2 + round(om.RECORD_MARGIN * 1.5), 0)
        self.assertEqual(top2, -200 + round(om.RECORD_MARGIN * 1.5))

    def test_dot_breathes_but_never_disappears(self):
        values = [om.recording_dot_alpha(0.0, t / 10) for t in range(0, 40)]
        self.assertGreaterEqual(min(values), 0.55 - 1e-9)
        self.assertLessEqual(max(values), 1.0 + 1e-9)
        self.assertAlmostEqual(om.recording_dot_alpha(0.0, 0.0), 1.0)


class RecWindow:
    made = []

    def __init__(self, w, h, x, y, click_through, handler=None):
        self.w, self.h, self.x, self.y, self.click_through = w, h, x, y, click_through
        self.shown = False
        self.destroyed = False
        self.array = None
        RecWindow.made.append(self)

    def set_array(self, arr):
        self.array = arr.copy()

    def show(self):
        self.shown = True

    def hide(self):
        self.shown = False

    def flush(self, alpha=255, x=None, y=None, h=None):
        pass

    def destroy(self):
        self.destroyed = True


@WINDOWS_ONLY
class RecordingSignTests(unittest.TestCase):
    def setUp(self):
        import overlay_hud

        self.hud_mod = overlay_hud
        RecWindow.made = []
        for name, value in (("LayeredWindow", RecWindow), ("EscGuard", None)):
            patcher = mock.patch.object(overlay_hud, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def app(self, raw=((0, 0, 800, 600, True),)):
        with mock.patch.object(dl, "read_screens", lambda: dl.order(list(raw))):
            return self.hud_mod.OverlayApp()

    def test_recording_command_shows_a_click_through_sign_and_null_takes_it_down(self):
        app = self.app()
        app._apply({"cmd": "recording", "recording": {"elapsed_ms": 3000, "steps": 2}}, 1.0)
        sign = app.recording.win
        self.assertIsNotNone(sign)
        self.assertTrue(sign.click_through)
        self.assertTrue(sign.shown)
        self.assertIsNotNone(sign.array)
        self.assertEqual(sign.x + sign.w + om.RECORD_MARGIN, 800)
        # A finished agent task ("hide") does not take the sign down: only the app's own null does.
        app._apply({"cmd": "hide"}, 2.0)
        self.assertFalse(sign.destroyed)
        app._apply({"cmd": "recording", "recording": None}, 3.0)
        self.assertTrue(sign.destroyed)
        self.assertIsNone(app.recording.win)

    def test_recording_command_answers_whether_the_sign_is_on_screen(self):
        # The app starts the recording's hooks only on {"event":"recording","shown":true} for its seq.
        app = self.app()
        said = []
        app.emit = lambda event, **fields: said.append((event, fields))
        app._apply({"cmd": "recording", "recording": {"elapsed_ms": 0, "steps": 0}, "seq": 3}, 0.0)
        self.assertEqual(said[-1], ("recording", {"seq": 3, "shown": True}))
        app._apply({"cmd": "recording", "recording": None, "seq": 4}, 1.0)
        self.assertEqual(said[-1], ("recording", {"seq": 4, "shown": False}))
        # No main screen to draw on: the sign is not shown, and the answer says so.
        app._screens = []
        app._apply({"cmd": "recording", "recording": {"elapsed_ms": 0, "steps": 0}, "seq": 5}, 2.0)
        self.assertEqual(said[-1], ("recording", {"seq": 5, "shown": False}))
        # A window that could not be made: reported as not shown, the HUD goes on.
        app._screens = dl.order([(0, 0, 800, 600, True)])
        with mock.patch.object(self.hud_mod, "LayeredWindow", side_effect=OSError("no window")):
            app._apply({"cmd": "recording", "recording": {"elapsed_ms": 0, "steps": 0}, "seq": 6}, 3.0)
        self.assertEqual(said[-1], ("recording", {"seq": 6, "shown": False}))
        # Without a seq (an older app) nothing is answered.
        n = len(said)
        app._apply({"cmd": "recording", "recording": None}, 4.0)
        self.assertEqual(len(said), n)

    def test_timer_redraws_only_when_the_text_or_dot_changes(self):
        app = self.app()
        app._apply({"cmd": "recording", "recording": {"elapsed_ms": 0, "steps": 0}}, 0.0)
        first = app.recording.win.array
        app.recording.frame(0.01)
        self.assertIs(app.recording.win.array, first)
        app.recording.frame(1.3)
        self.assertIsNot(app.recording.win.array, first)

    def test_sign_moves_with_the_main_screen_and_keeps_its_time(self):
        app = self.app()
        app._apply({"cmd": "recording", "recording": {"elapsed_ms": 5000, "steps": 1}}, 0.0)
        app._build(dl.order([(0, 0, 1600, 900, True)]), 2.0)
        self.assertEqual(app.recording.win.x + app.recording.win.w + om.RECORD_MARGIN, 1600)
        self.assertEqual(app.recording.data["elapsed_ms"], 7000)


if __name__ == "__main__":
    unittest.main()

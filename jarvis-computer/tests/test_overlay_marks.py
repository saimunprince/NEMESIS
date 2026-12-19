"""The overlay's marks around one engine screen action (overlay_marks.py, overlay_hud.Marks).

The pure rules run on any OS. The drawing class runs on Windows only (the HUD module loads
Win32 at import) with recorder windows: no real window, screen, mouse or keyboard.

Run:
  computer-runtime\\venv\\Scripts\\python.exe -m unittest discover -s jarvis-computer/tests -p test_overlay_marks.py
"""

import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))

import desktop_layout as dl  # noqa: E402
import overlay_marks as om  # noqa: E402
from test_pointer_hud import OWNER_PC, SINGLE, RecWindow  # noqa: E402


class CleanMarksTests(unittest.TestCase):
    def test_nothing_or_junk_is_no_mark(self):
        for raw in (None, "x", 3, [], {}, {"target": "a", "ripple": 1, "refused": []}):
            got = om.clean_marks(raw)
            self.assertEqual((got["target"], got["ripple"], got["refused"]), (None, None, None))
            self.assertFalse(got["active"])

    def test_target_points_are_kept_cut_to_two_and_bounded(self):
        got = om.clean_marks({"active": True, "target": {"tool": "left_click_drag", "points": [[1, 2], [3, 4], [5, 6]]}})
        self.assertTrue(got["active"])
        self.assertEqual(got["target"], {"tool": "left_click_drag", "points": [(1, 2), (3, 4)]})
        self.assertIsNone(om.clean_marks({"target": {"points": [[9e9, 0]]}})["target"])
        self.assertIsNone(om.clean_marks({"target": {"points": 5}})["target"])
        self.assertEqual(om.clean_marks({"target": {"points": [{"x": "7", "y": 8}]}})["target"]["points"], [(7, 8)])

    def test_a_ripple_or_refusal_needs_a_place_and_an_id(self):
        self.assertIsNone(om.clean_marks({"ripple": {"x": 1, "y": 2}})["ripple"])
        self.assertIsNone(om.clean_marks({"ripple": {"id": -1, "x": 1, "y": 2}})["ripple"])
        self.assertEqual(om.clean_marks({"ripple": {"id": 3, "x": 1, "y": 2}})["ripple"], {"id": 3, "x": 1, "y": 2})
        self.assertIsNone(om.clean_marks({"refused": {"id": 4, "reason": "no place"}})["refused"])
        got = om.clean_marks({"refused": {"id": 4, "x": 10, "y": 20, "check": "fresh", "reason": " the screen\nchanged " + "x" * 300}})["refused"]
        self.assertEqual((got["id"], got["x"], got["y"], got["check"]), (4, 10, 20, "fresh"))
        self.assertTrue(got["reason"].startswith("the screen changed"))
        self.assertLessEqual(len(got["reason"]), om.REASON_CHARS)

    def test_only_a_true_active_counts(self):
        self.assertFalse(om.clean_marks({"active": "yes"})["active"])
        self.assertFalse(om.clean_marks({"active": 1})["active"])


class GeometryAndTimeTests(unittest.TestCase):
    def test_the_box_is_centred_on_the_point_and_scales(self):
        left, top, side = om.box_window(500, 300, 1.0)
        self.assertEqual((left + side // 2, top + side // 2), (500, 300))
        self.assertEqual(om.box_window(500, 300, 2.0)[2], 2 * side)
        # Near a screen edge the box is not moved: it must surround the real point.
        left, top, side = om.box_window(0, 0, 1.0)
        self.assertEqual((left + side // 2, top + side // 2), (0, 0))

    def test_ripple_runs_once_then_ends(self):
        self.assertIsNone(om.ripple_frame(-1.0, 5.0))
        self.assertIsNone(om.ripple_frame(5.0, 4.9))
        self.assertEqual(om.ripple_frame(5.0, 5.0), 0)
        self.assertEqual(om.ripple_frame(5.0, 5.0 + om.RIPPLE_S * 0.999), om.RIPPLE_FRAMES - 1)
        self.assertIsNone(om.ripple_frame(5.0, 5.0 + om.RIPPLE_S))
        frames = [om.ripple_frame(0.0, t / 100) for t in range(0, int(om.RIPPLE_S * 100))]
        self.assertEqual(frames, sorted(frames))

    def test_refusal_fades_in_holds_and_goes(self):
        self.assertIsNone(om.refused_alpha(-1.0, 1.0))
        self.assertEqual(om.refused_alpha(1.0, 1.0), 0.0)
        self.assertEqual(om.refused_alpha(1.0, 1.0 + om.REFUSED_S / 2), 1.0)
        self.assertLess(om.refused_alpha(1.0, 1.0 + om.REFUSED_S - 0.05), 1.0)
        self.assertIsNone(om.refused_alpha(1.0, 1.0 + om.REFUSED_S))

    def test_refusal_card_text(self):
        self.assertEqual(om.refusal_lines("the screen changed since your last look"), ("NOT DONE", "The screen changed since your last look"))
        self.assertEqual(om.refusal_lines("")[0], "NOT DONE")
        self.assertTrue(om.refusal_lines("")[1])

    def test_card_beside_the_point_stays_on_its_screen(self):
        self.assertEqual(om.place_beside(100, 100, (0, 0, 1920, 1080), 280, 80, 30, 10), (130, 130))
        x, y = om.place_beside(1900, 1060, (0, 0, 1920, 1080), 280, 80, 30, 10)
        self.assertTrue(0 <= x and x + 280 <= 1920 and 0 <= y and y + 80 <= 1080)
        x, y = om.place_beside(-30, 500, (-1920, -48, 1920, 1080), 280, 80, 30, 10)
        self.assertTrue(-1920 <= x and x + 280 <= 0)

    def test_timeline_second_line_only_from_a_real_result(self):
        self.assertIsNone(om.result_line({"step": 1, "thought": "Looking at the screen"}))
        self.assertIsNone(om.result_line({"result": "guess"}))
        self.assertIsNone(om.result_line(None))
        self.assertEqual(om.result_line({"result": "ran"}), ("Done", "ok"))
        self.assertEqual(om.result_line({"result": "running"}), ("Running", "live"))
        self.assertEqual(om.result_line({"result": "refused", "reason": "a different window is in front"}),
                         ("Not done: a different window is in front", "bad"))
        self.assertEqual(om.result_line({"result": "no_change", "reason": "no visible change"}), ("No visible change", "warn"))

    def test_partly_done_and_stopped_rows(self):
        # Part of a type call was sent before a check stopped it: never "Not done".
        self.assertEqual(om.result_line({"result": "partly", "reason": "the focused box is a password box"}),
                         ("Partly done: the focused box is a password box", "warn"))
        self.assertEqual(om.result_line({"result": "stopped", "reason": ""}), ("Stopped", "warn"))


@unittest.skipUnless(os.name == "nt", "the overlay is Windows only")
class MarksDrawingTests(unittest.TestCase):
    def setUp(self):
        import overlay_hud
        self.hud = overlay_hud
        self._win, self._read, self._esc = overlay_hud.LayeredWindow, dl.read_screens, overlay_hud.EscGuard
        overlay_hud.LayeredWindow = RecWindow
        overlay_hud.EscGuard = None
        RecWindow.made = []

    def tearDown(self):
        self.hud.LayeredWindow, dl.read_screens, self.hud.EscGuard = self._win, self._read, self._esc

    def app(self, raw):
        dl.read_screens = lambda: dl.order(raw)
        app = self.hud.OverlayApp()
        app.emit = lambda event, **fields: None
        return app

    @staticmethod
    def marks(**parts):
        return {"cmd": "marks", "marks": {"seq": 1, "active": True, **parts}}

    def test_no_marks_no_windows(self):
        app = self.app(SINGLE)
        before = len(RecWindow.made)
        app._apply(self.marks(target=None, ripple=None, refused=None), 1.0)
        app.marks.frame(1.1)
        self.assertEqual(len(RecWindow.made), before)
        self.assertEqual(app.marks.boxes, [])

    def test_target_box_is_click_through_and_centred_on_the_point(self):
        app = self.app(OWNER_PC)
        app._apply(self.marks(target={"tool": "left_click", "points": [[-1000, 400]]}), 1.0)
        self.assertEqual(len(app.marks.boxes), 1)
        box = app.marks.boxes[0]
        self.assertTrue(box.click_through)
        self.assertTrue(box.shown)
        self.assertEqual((box.x + box.w // 2, box.y + box.h // 2), (-1000, 400))
        # The same target again makes no new window; none clears it.
        made = len(RecWindow.made)
        app._apply(self.marks(target={"tool": "left_click", "points": [[-1000, 400]]}), 1.2)
        self.assertEqual(len(RecWindow.made), made)
        app._apply(self.marks(target=None), 1.3)
        self.assertTrue(box.destroyed)
        self.assertEqual(app.marks.boxes, [])

    def test_a_point_on_no_screen_draws_nothing(self):
        app = self.app(SINGLE)
        app._apply(self.marks(target={"tool": "left_click", "points": [[5000, 5000]]}), 1.0)
        self.assertEqual(app.marks.boxes, [])

    def test_a_ripple_plays_once_per_id(self):
        app = self.app(SINGLE)
        app._apply(self.marks(ripple={"id": 7, "x": 400, "y": 300}), 1.0)
        win = app.marks.ripple_win
        self.assertIsNotNone(win)
        self.assertTrue(win.click_through)
        self.assertEqual((win.x + win.w // 2, win.y + win.h // 2), (400, 300))
        app.marks.frame(1.1)
        self.assertTrue(win.shown)
        app.marks.frame(1.0 + om.RIPPLE_S + 0.01)
        self.assertTrue(win.destroyed)
        self.assertIsNone(app.marks.ripple_win)
        # The same marks again (sent with a later change): the old ripple does not replay.
        app._apply(self.marks(ripple={"id": 7, "x": 400, "y": 300}), 2.0)
        self.assertIsNone(app.marks.ripple_win)
        app._apply(self.marks(ripple={"id": 8, "x": 400, "y": 300}), 2.1)
        self.assertIsNotNone(app.marks.ripple_win)

    def test_a_refusal_shows_a_ring_and_a_card_then_fades_out(self):
        app = self.app(SINGLE)
        app._apply(self.marks(refused={"id": 3, "x": 1900, "y": 1060, "check": "fresh", "reason": "the screen changed"}), 1.0)
        ring, card = app.marks.refused_wins
        self.assertTrue(ring.click_through and card.click_through)
        self.assertEqual((ring.x + ring.w // 2, ring.y + ring.h // 2), (1900, 1060))
        self.assertTrue(0 <= card.x and card.x + card.w <= 1920 and 0 <= card.y and card.y + card.h <= 1080)
        app.marks.frame(1.0 + om.REFUSED_S / 2)
        self.assertEqual(ring.alpha, 255)
        app.marks.frame(1.0 + om.REFUSED_S + 0.01)
        self.assertTrue(ring.destroyed and card.destroyed)

    def test_hide_takes_every_mark_down(self):
        app = self.app(SINGLE)
        app._apply(self.marks(target={"tool": "left_click", "points": [[10, 10]]}, ripple={"id": 1, "x": 10, "y": 10},
                              refused={"id": 2, "x": 20, "y": 20, "check": "focus", "reason": "x"}), 1.0)
        wins = app.marks.boxes + [app.marks.ripple_win] + app.marks.refused_wins
        app._apply({"cmd": "hide"}, 1.1)
        self.assertTrue(all(w.destroyed for w in wins))
        self.assertFalse(app.marks.active)

    def test_marks_say_whether_the_run_sends_real_clicks(self):
        # run() draws the comet's guessed ripple only while this is False.
        app = self.app(SINGLE)
        self.assertFalse(app.marks.active)
        app._apply(self.marks(), 1.0)
        self.assertTrue(app.marks.active)
        app._apply({"cmd": "marks", "marks": {"seq": 2}}, 1.1)
        self.assertFalse(app.marks.active)


@unittest.skipUnless(os.name == "nt", "the overlay is Windows only")
class TimelineRowTests(unittest.TestCase):
    """The HUD's details panel (the action timeline) with the engine's step results."""

    def setUp(self):
        import overlay_hud
        self.hud_mod = overlay_hud
        self._win = overlay_hud.LayeredWindow
        overlay_hud.LayeredWindow = RecWindow
        self.events = []

    def tearDown(self):
        self.hud_mod.LayeredWindow = self._win

    def test_rows_with_and_without_a_result_draw(self):
        hud = self.hud_mod.Hud(800, 1.0, lambda e, **f: self.events.append((e, f)), 0, 0)
        rows = [
            {"step": 1, "thought": "Looking at the screen", "action": "", "at": 500},
            {"step": 2, "thought": "Clicking Save", "action": "", "at": 900, "result": "refused", "reason": "the screen changed"},
            {"step": 3, "thought": "Clicking Save", "action": "", "at": 1500, "result": "ran", "reason": ""},
        ]
        hud.set_state({"phase": "running", "id": "b1", "task": "t", "source": "voice", "step": 3, "startedAt": 0, "history": rows}, 1.0)
        hud.set_expanded(True)
        img = hud.frame(2.0)
        self.assertIsNotNone(img)
        panel = [f for e, f in self.events if e == "layout"][-1]["panel"]
        self.assertIsNotNone(panel)


if __name__ == "__main__":
    unittest.main()

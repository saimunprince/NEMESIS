"""Free drawing in the HUD process (overlay_marks.py draw rules, overlay_hud.Marks draw windows, Esc
while a drawing shows), with stand-ins.

No real window, keyboard hook or screen: the layered windows are recorders (test_pointer_hud.RecWindow),
the Esc hook is a fake and the screens are fixed arrangements. Nothing here can send input.
"""

import math
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))

import desktop_layout as dl  # noqa: E402
import overlay_marks as om  # noqa: E402
from test_pointer_hud import MIXED_DPI, OWNER_PC, SINGLE, RecWindow  # noqa: E402
from test_walkthrough_ring import RING, FakeEsc  # noqa: E402

SCREEN = (0, 0, 1920, 1080)
ARROW = {"kind": "arrow", "at": [500, 400], "text": "Click  here\n", "color": "red"}
CIRCLE = {"kind": "circle", "rect": [600, 300, 700, 340], "text": "", "color": "green"}
DRAW = {"id": 7, "seconds": 6, "shapes": [ARROW, CIRCLE]}


def shape(kind, **fields):
    return om.clean_draw({"id": 1, "shapes": [{"kind": kind, **fields}]})["shapes"][0]


class DrawRuleTests(unittest.TestCase):
    def test_clean_draw_keeps_only_safe_fields(self):
        got = om.clean_draw({**DRAW, "extra": "<script>"})
        self.assertEqual((got["id"], got["seconds"]), (7, 6.0))
        self.assertEqual(got["shapes"][0], {"kind": "arrow", "at": (500, 400), "rect": None, "from": None, "text": "Click here", "color": "red"})
        self.assertEqual(got["shapes"][1]["rect"], (600, 300, 700, 340))
        self.assertNotIn("extra", got)
        for bad in (None, "x", {}, {"shapes": [ARROW]}, {"id": 1}, {"id": 1, "shapes": "x"}, {"id": 1, "shapes": []}, {"id": -1, "shapes": [ARROW]}):
            self.assertIsNone(om.clean_draw(bad), bad)

    def test_broken_shapes_are_dropped_never_drawn_somewhere_else(self):
        for bad in ({"kind": "spiral", "at": [1, 2]}, {"kind": "box"}, {"kind": "box", "at": [1, 2], "rect": [0, 0, 5, 5]},
                    {"kind": "box", "rect": [10, 10, 5, 20]}, {"kind": "box", "rect": [0, 0, 9e9, 10]}, {"kind": "circle", "at": ["1", 2]},
                    {"kind": "circle", "at": [True, 2]}, {"kind": "circle", "at": [float("nan"), 2]}, {"kind": "text", "at": [1, 2]},
                    {"kind": "text", "at": [1, 2], "text": "\u202e \u200b"}, {"kind": "box", "rect": [0, 0, om.DRAW_MAX_SIDE + 1, 10]},
                    "arrow", None, 7):
            self.assertIsNone(om.clean_draw({"id": 1, "shapes": [bad]}), bad)
        kept = om.clean_draw({"id": 1, "shapes": [{"kind": "spiral", "at": [1, 2]}, CIRCLE]})
        self.assertEqual([s["kind"] for s in kept["shapes"]], ["circle"])

    def test_caps(self):
        many = om.clean_draw({"id": 1, "shapes": [{"kind": "circle", "at": [i, i]} for i in range(40)]})
        self.assertEqual(len(many["shapes"]), om.DRAW_MAX_SHAPES)
        self.assertEqual(om.DRAW_MAX_SHAPES, 6)
        self.assertEqual(len(shape("text", at=[1, 1], text="x" * 500)["text"]), om.DRAW_TEXT_CHARS)
        self.assertEqual(shape("box", at=[1, 1], color="url(x)")["color"], om.DRAW_DEFAULT_COLOR)
        self.assertEqual(shape("box", at=[1, 1], color=["red"])["color"], om.DRAW_DEFAULT_COLOR)
        self.assertIsNone(shape("box", at=[1, 1], **{"from": [5, 5]})["from"])        # only an arrow has a tail
        self.assertEqual(shape("arrow", at=[1, 1], **{"from": [5, 5]})["from"], (5, 5))
        for asked, got in ((0.1, om.DRAW_MIN_S), (9999, om.DRAW_MAX_S), ("x", om.DRAW_DEFAULT_S), (float("nan"), om.DRAW_DEFAULT_S), (4, 4.0)):
            self.assertEqual(om.clean_draw({**DRAW, "seconds": asked})["seconds"], got, asked)

    def test_text_is_one_clean_line(self):
        self.assertEqual(om.draw_text("  Click\r\n\there\x00 "), "Click here")
        self.assertEqual(om.draw_text("safe\u202eexe.txt\u2066x\u2069\ufeff\u200b\u00ad"), "safeexe.txtx")
        self.assertEqual(om.draw_text("a\ue000b"), "ab")
        self.assertEqual(om.draw_text("এখানে ক্লিক করুন"), "এখানে ক্লিক করুন")
        self.assertEqual(om.draw_text("র\u200d্য"), "র\u200d্য")
        self.assertEqual(om.draw_text(42), "")
        self.assertEqual(om.draw_text("abcdef", 4), "abc…")

    def test_clean_marks_carries_the_drawing_and_nothing_else_changes(self):
        got = om.clean_marks({"draw": DRAW})
        self.assertEqual(got["draw"]["id"], 7)
        self.assertEqual((got["target"], got["ripple"], got["refused"], got["ring"], got["active"]), (None, None, None, None, False))
        self.assertIsNone(om.clean_marks({})["draw"])
        self.assertIsNone(om.clean_marks(None)["draw"])
        self.assertTrue(om.same_draw(None, None))
        self.assertFalse(om.same_draw({"id": 1}, None))
        self.assertTrue(om.same_draw({"id": 1}, {"id": 1, "seconds": 9}))

    def test_alpha_fades_in_holds_and_ends_at_its_seconds(self):
        self.assertIsNone(om.draw_alpha(10.0, 9.0, 6))
        self.assertAlmostEqual(om.draw_alpha(10.0, 10.0 + om.DRAW_FADE_S / 2, 6), 0.5)
        self.assertEqual(om.draw_alpha(10.0, 13.0, 6), 1.0)
        self.assertLess(om.draw_alpha(10.0, 15.9, 6), 1.0)
        self.assertIsNone(om.draw_alpha(10.0, 16.0, 6))

    def test_outlines(self):
        self.assertEqual(om.draw_outline(shape("box", rect=[600, 300, 700, 340]), 1.0), (594, 294, 706, 346))
        self.assertEqual(om.draw_outline(shape("box", rect=[600, 300, 700, 340]), 2.0), (588, 288, 712, 352))
        self.assertEqual(om.draw_outline(shape("box", at=[500, 400]), 1.0), (472, 372, 528, 428))
        self.assertEqual(om.draw_outline(shape("circle", at=[500, 400]), 1.5), (458, 358, 542, 442))
        # A circle round a control is an ellipse that passes outside the control's corners.
        left, top, right, bottom = om.draw_outline(shape("circle", rect=[600, 300, 700, 340]), 1.0)
        a, b = (right - left) / 2, (bottom - top) / 2
        self.assertGreater((50 / a) ** 2 + (20 / b) ** 2, 0)
        self.assertLess((50 / a) ** 2 + (20 / b) ** 2, 1.0)
        self.assertEqual(om.underline_ends(shape("underline", rect=[600, 300, 700, 340]), 1.0), ((600, 343), (700, 343)))
        self.assertEqual(om.underline_ends(shape("underline", at=[500, 400]), 1.0), ((440, 412), (560, 412)))
        self.assertEqual(om.draw_window((594, 294, 706, 346), 1.0), (580, 280, 141, 81))
        self.assertEqual(om.draw_window((706, 346, 594, 294), 1.0), (580, 280, 141, 81))   # corners in any order

    def test_an_arrow_points_at_the_place_and_stops_short_of_it(self):
        tail, tip = om.arrow_ends(shape("arrow", at=[500, 400]), SCREEN, 1.0)
        self.assertLess(tail[0], tip[0])           # from the upper left
        self.assertLess(tail[1], tip[1])
        self.assertAlmostEqual(math.hypot(tip[0] - 500, tip[1] - 400), om.DRAW_ARROW_GAP, delta=1.5)
        self.assertAlmostEqual(math.hypot(tail[0] - tip[0], tail[1] - tip[1]), om.DRAW_ARROW_LEN, delta=2)
        # In the screen's top-left corner the arrow comes from the other side, on the screen.
        tail, tip = om.arrow_ends(shape("arrow", at=[20, 20]), SCREEN, 1.0)
        self.assertTrue(0 <= tail[0] < 1920 and 0 <= tail[1] < 1080)
        self.assertGreater(tail[0], tip[0])
        # On a screen left of the main one the tail stays on that screen.
        tail, _tip = om.arrow_ends(shape("arrow", at=[-1900, -40]), (-1920, -48, 1920, 1080), 1.0)
        self.assertTrue(-1920 <= tail[0] < 0 and -48 <= tail[1] < 1032)

    def test_an_arrow_to_a_control_ends_at_its_edge(self):
        rect = (600, 300, 700, 340)
        tail, tip = om.arrow_ends(shape("arrow", rect=list(rect), **{"from": [650, 100]}), SCREEN, 1.0)
        self.assertEqual(tail, (650, 100))
        self.assertEqual(tip, (650, 300 - om.DRAW_ARROW_GAP))       # straight down onto its top edge, a gap above it
        tail, tip = om.arrow_ends(shape("arrow", rect=list(rect), **{"from": [900, 320]}), SCREEN, 1.0)
        self.assertEqual(tip, (700 + om.DRAW_ARROW_GAP, 320))
        # A tail inside the control, or right on it, is not used: the default arrow instead.
        tail, tip = om.arrow_ends(shape("arrow", rect=list(rect), **{"from": [650, 320]}), SCREEN, 1.0)
        self.assertFalse(600 <= tail[0] <= 700 and 300 <= tail[1] <= 340)
        self.assertFalse(600 < tip[0] < 700 and 300 < tip[1] < 340)

    def test_a_far_tail_is_pulled_in_along_the_same_line(self):
        tail, tip = om.arrow_ends(shape("arrow", at=[500, 400], **{"from": [1900, 1000]}), SCREEN, 1.0)
        self.assertAlmostEqual(math.hypot(tail[0] - tip[0], tail[1] - tip[1]), om.DRAW_ARROW_MAX, delta=2)
        self.assertAlmostEqual((tail[1] - 400) / (tail[0] - 500), 600 / 1400, places=2)
        tail, tip = om.arrow_ends(shape("arrow", at=[500, 400], **{"from": [1900, 1000]}), SCREEN, 2.0)
        self.assertAlmostEqual(math.hypot(tail[0] - tip[0], tail[1] - tip[1]), 2 * om.DRAW_ARROW_MAX, delta=2)

    def test_labels_never_sit_on_the_place_and_stay_on_the_screen(self):
        w, h = 120, 34
        boxed = shape("box", rect=[600, 300, 700, 340], text="x")
        x, y = om.label_place(boxed, SCREEN, w, h, 1.0)
        self.assertGreaterEqual(y, 346)                                   # below the box
        low = shape("box", rect=[600, 1040, 700, 1070], text="x")
        _x, y = om.label_place(low, SCREEN, w, h, 1.0)
        self.assertLessEqual(y + h, 1040)                                 # above it when there is no room below
        arrow = shape("arrow", at=[500, 400], text="x")
        ends = om.arrow_ends(arrow, SCREEN, 1.0)
        x, y = om.label_place(arrow, SCREEN, w, h, 1.0, ends)
        self.assertFalse(x <= 500 <= x + w and y <= 400 <= y + h)         # not on the place
        self.assertLess(x + w / 2, ends[0][0])                            # past the tail, away from the tip
        note = shape("text", at=[500, 400], text="x")
        self.assertEqual(om.label_place(note, SCREEN, w, h, 1.0), (440, 383))   # a text shape sits on its point
        self.assertEqual(om.label_place(shape("text", at=[5, 5], text="x"), SCREEN, w, h, 1.0), (om.DRAW_MARGIN, om.DRAW_MARGIN))
        x, y = om.label_place(shape("text", at=[1915, 1075], text="x"), SCREEN, w, h, 1.0)
        self.assertTrue(x + w <= 1920 and y + h <= 1080)
        under = shape("underline", rect=[600, 300, 700, 340], text="x")
        self.assertGreater(om.label_place(under, SCREEN, w, h, 1.0)[1], 343)   # below the line

    def test_bangla_front_vowels_are_put_where_they_are_seen(self):
        self.assertEqual(om.bangla_seen_order("কি"), "\u09bf\u0995")
        self.assertEqual(om.bangla_seen_order("দেখুন"), "\u09c7\u09a6\u0996\u09c1\u09a8")
        self.assertEqual(om.bangla_seen_order("কো"), "\u09c7\u0995\u09be")                      # o = e in front, aa behind
        self.assertEqual(om.bangla_seen_order("স্ক্রিন"), "\u09bf\u09b8\u09cd\u0995\u09cd\u09b0\u09a8")   # in front of the whole joined group
        self.assertEqual(om.bangla_seen_order("ড়ি"), "\u09bf\u09a1\u09bc")
        self.assertEqual(om.bangla_seen_order("Click here"), "Click here")
        self.assertEqual(om.bangla_seen_order("\u09bfx"), "\u09bfx")                             # nothing in front of it: left alone
        self.assertEqual(om.bangla_seen_order(""), "")


@unittest.skipUnless(os.name == "nt", "the overlay is Windows only")
class DrawHudTests(unittest.TestCase):
    def setUp(self):
        import overlay_hud
        self.hud = overlay_hud
        self._win, self._read, self._esc = overlay_hud.LayeredWindow, dl.read_screens, overlay_hud.EscGuard
        overlay_hud.LayeredWindow = RecWindow
        overlay_hud.EscGuard = FakeEsc
        RecWindow.made = []
        self.events = []

    def tearDown(self):
        self.hud.LayeredWindow, dl.read_screens, self.hud.EscGuard = self._win, self._read, self._esc

    def app(self, raw=SINGLE):
        dl.read_screens = lambda: dl.order(raw)
        app = self.hud.OverlayApp()
        app.emit = lambda event, **fields: self.events.append((event, fields))
        return app

    def live(self, app):
        return [w for w in app.marks.draw_wins if not w.destroyed]

    def test_every_shape_and_label_is_click_through_and_esc_is_watched_not_taken(self):
        app = self.app()
        app._apply({"cmd": "marks", "marks": {"draw": DRAW}}, 1.0)
        wins = self.live(app)
        self.assertEqual(len(wins), 3)                       # the arrow, its label, the circle (no label)
        self.assertTrue(all(w.click_through and w.shown for w in wins))
        self.assertTrue(all(w.handler is None for w in wins))   # no window of a drawing ever takes a click
        self.assertTrue(app.esc.armed)
        self.assertFalse(app.esc.take)                       # the real Esc still reaches their app
        circle = wins[2]
        self.assertEqual((circle.x, circle.y, circle.w, circle.h), om.draw_window(om.draw_outline(om.clean_draw(DRAW)["shapes"][1], 1.0), 1.0))

    def test_esc_takes_only_the_drawing_down(self):
        app = self.app()
        app._apply({"cmd": "marks", "marks": {"draw": DRAW}}, 1.0)
        wins = list(app.marks.draw_wins)
        app._apply({"cmd": "esc_key"}, 1.1)
        self.assertEqual(self.events, [("draw_stop", {"via": "esc"})])
        self.assertTrue(all(w.destroyed for w in wins))
        self.assertFalse(app.marks.drawing)
        self.assertFalse(app.esc.armed)
        # Electron's next marks still carry the same drawing for a moment: it is not drawn again.
        app._apply({"cmd": "marks", "marks": {"draw": DRAW}}, 1.2)
        self.assertEqual(self.live(app), [])

    def test_with_a_ring_esc_ends_both_and_never_the_emergency_stop(self):
        app = self.app()
        app._apply({"cmd": "marks", "marks": {"ring": RING, "draw": DRAW}}, 1.0)
        app._apply({"cmd": "esc_key"}, 1.1)
        self.assertEqual([event for event, _f in self.events], ["guide_stop", "draw_stop"])
        self.assertTrue(app.esc.armed)                       # the ring is still up until Electron takes it down

    def test_while_a_task_runs_esc_is_the_tasks_stop_and_the_drawing_stays(self):
        app = self.app()
        app._apply({"cmd": "marks", "marks": {"draw": DRAW}}, 1.0)
        app._apply({"cmd": "state", "state": {"phase": "running", "id": "t1", "task": "x"}}, 1.1)
        self.assertTrue(app.esc.armed and app.esc.take)
        app._apply({"cmd": "esc_key"}, 1.2)
        self.assertEqual(self.events, [("stop", {"id": "t1", "via": "esc"})])
        self.assertEqual(len(self.live(app)), 3)             # Electron's emergency stop takes it down (marks without it)
        app._apply({"cmd": "marks", "marks": {}}, 1.3)
        self.assertEqual(self.live(app), [])

    def test_it_fades_in_and_goes_by_itself_after_its_seconds(self):
        app = self.app()
        app._apply({"cmd": "marks", "marks": {"draw": {**DRAW, "seconds": 3}}}, 10.0)
        wins = list(app.marks.draw_wins)
        self.assertTrue(all(w.alpha == 0 for w in wins))     # nothing at full strength before the first frame
        app.marks.frame(10.0 + om.DRAW_FADE_S / 2)
        self.assertTrue(all(100 < w.alpha < 160 for w in wins))
        app.marks.frame(11.5)
        self.assertTrue(all(w.alpha == 255 for w in wins))
        app.marks.frame(13.01)
        self.assertTrue(all(w.destroyed for w in wins))
        self.assertFalse(app.marks.drawing)

    def test_the_same_drawing_is_not_drawn_twice_and_a_new_one_replaces_it(self):
        app = self.app()
        app._apply({"cmd": "marks", "marks": {"draw": DRAW}}, 1.0)
        first = list(app.marks.draw_wins)
        app._apply({"cmd": "marks", "marks": {"draw": DRAW}}, 1.2)
        self.assertEqual(app.marks.draw_wins, first)
        self.assertEqual(app.marks.draw_t0, 1.0)             # its clock goes on
        app._apply({"cmd": "marks", "marks": {"draw": {**DRAW, "id": 8, "shapes": [CIRCLE]}}}, 1.4)
        self.assertTrue(all(w.destroyed for w in first))
        self.assertEqual(len(self.live(app)), 1)
        self.assertEqual(app.marks.draw_t0, 1.4)

    def test_no_drawing_in_the_marks_takes_it_down_and_disarms_esc(self):
        app = self.app()
        app._apply({"cmd": "marks", "marks": {"draw": DRAW}}, 1.0)
        wins = list(app.marks.draw_wins)
        app._apply({"cmd": "marks", "marks": {}}, 2.0)
        self.assertTrue(all(w.destroyed for w in wins))
        self.assertIsNone(app.marks.draw)
        self.assertFalse(app.esc.armed)
        app._apply({"cmd": "esc_key"}, 2.1)
        self.assertEqual(self.events, [])

    def test_hide_after_a_task_leaves_the_drawing_and_keeps_esc_watched(self):
        app = self.app()
        app._apply({"cmd": "state", "state": {"phase": "running", "id": "t1", "task": "x"}}, 0.5)
        app._apply({"cmd": "marks", "marks": {"active": True, "target": {"tool": "left_click", "points": [[50, 60]]}, "draw": DRAW}}, 1.0)
        self.assertEqual(len(app.marks.boxes), 1)
        app._apply({"cmd": "hide"}, 2.0)
        self.assertEqual(app.marks.boxes, [])                # the action's box goes with the task
        self.assertEqual(len(self.live(app)), 3)             # the drawing is not part of the task
        self.assertTrue(app.esc.armed)
        self.assertFalse(app.esc.take)

    def test_a_drawing_does_not_change_the_action_marks(self):
        app = self.app()
        marks = {"active": True, "target": {"tool": "left_click", "points": [[50, 60]]}, "ripple": {"id": 3, "x": 50, "y": 60}}
        app._apply({"cmd": "marks", "marks": marks}, 1.0)
        before = (app.marks.active, app.marks.target, app.marks.ripple_id, len(app.marks.boxes))
        app._apply({"cmd": "marks", "marks": {**marks, "draw": DRAW}}, 1.1)
        self.assertEqual((app.marks.active, app.marks.target, app.marks.ripple_id, len(app.marks.boxes)), before)

    def test_a_place_on_no_screen_gets_nothing(self):
        app = self.app()
        app._apply({"cmd": "marks", "marks": {"draw": {"id": 2, "shapes": [{"kind": "circle", "at": [5000, 5000], "text": "x"}]}}}, 1.0)
        self.assertEqual(self.live(app), [])
        self.assertFalse(app.marks.drawing)
        self.assertFalse(app.esc.armed)

    def test_shapes_land_on_the_left_screen_and_scale_with_their_screen(self):
        app = self.app(OWNER_PC)
        app._apply({"cmd": "marks", "marks": {"draw": {"id": 2, "shapes": [{"kind": "circle", "at": [-1000, 500]}]}}}, 1.0)
        (circle,) = self.live(app)
        self.assertEqual((circle.x + circle.w // 2, circle.y + circle.h // 2), (-1000, 500))
        app = self.app(MIXED_DPI)
        app._apply({"cmd": "marks", "marks": {"draw": {"id": 3, "shapes": [{"kind": "box", "at": [1000, 500]}, {"kind": "box", "at": [3000, 500]}]}}}, 1.0)
        big, small = self.live(app)
        self.assertEqual(big.w, int(round(om.DRAW_BOX * 1.5)) + 2 * int(round(om.DRAW_EDGE * 1.5)) + 1)
        self.assertEqual(small.w, om.DRAW_BOX + 2 * om.DRAW_EDGE + 1)

    def test_screens_changing_redraws_it_and_its_clock_goes_on(self):
        app = self.app()
        app._apply({"cmd": "marks", "marks": {"draw": DRAW}}, 1.0)
        first = list(app.marks.draw_wins)
        app._build(dl.order(OWNER_PC), 2.0)
        self.assertTrue(all(w.destroyed for w in first))
        self.assertEqual(len(self.live(app)), 3)
        self.assertEqual(app.marks.draw_t0, 1.0)

    def test_every_kind_renders_inside_its_window(self):
        app = self.app()
        shapes = [
            {"kind": "arrow", "at": [300, 200], "text": "Click here", "color": "blue"},
            {"kind": "circle", "rect": [500, 150, 620, 190], "color": "red"},
            {"kind": "box", "rect": [760, 120, 1100, 300], "color": "green"},
            {"kind": "underline", "rect": [150, 420, 420, 450], "text": "এই লাইনটি দেখুন", "color": "yellow"},
            {"kind": "arrow", "rect": [700, 480, 800, 520], "from": [1100, 650], "color": "white"},
            {"kind": "text", "at": [560, 620], "text": "Step 2", "color": "blue"},
        ]
        app._apply({"cmd": "marks", "marks": {"draw": {"id": 4, "shapes": shapes}}}, 1.0)
        wins = self.live(app)
        self.assertEqual(len(wins), 8)                       # five shapes drawn (text has none) + three labels
        for win in wins:
            self.assertEqual(win.size, (win.w, win.h))       # the picture fits its window exactly
            self.assertTrue(win.w > 0 and win.h > 0)
        ink = self.hud.Marks()._render_draw_outline("circle", 120, 80, "red", 1.0)
        self.assertGreater(ink.getpixel((60, om.DRAW_EDGE + 1))[3], 200)   # the line is where the outline is
        self.assertEqual(ink.getpixel((60, 40))[3], 0)                     # and its inside is clear: the place stays seen
        self.assertEqual(ink.getpixel((1, 1))[3], 0)


if __name__ == "__main__":
    unittest.main()

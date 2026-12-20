"""Roamies plan R4, "Show me how": the walkthrough's ring in the HUD process (overlay_marks.py ring rules,
overlay_hud.Marks ring windows, Esc while a ring shows), with stand-ins.

No real window, keyboard hook or screen: the layered windows are recorders (test_pointer_hud.RecWindow),
the Esc hook is a fake and the screens are fixed arrangements.
"""

import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))

import desktop_layout as dl  # noqa: E402
import overlay_marks as om  # noqa: E402
from test_pointer_hud import SINGLE, RecWindow  # noqa: E402

RING = {"id": 4, "index": 1, "total": 3, "rect": [400, 300, 480, 330], "label": "Click  File\n", "say": "Open the File menu"}


class RingRuleTests(unittest.TestCase):
    def test_clean_ring_keeps_only_safe_fields(self):
        self.assertIsNone(om.clean_ring(None))
        self.assertIsNone(om.clean_ring({"index": 0, "label": "x"}))            # no id
        self.assertIsNone(om.clean_ring({"id": 1, "label": "   "}))             # no label
        got = om.clean_ring({**RING, "extra": "<script>", "say": "y " * 400})
        self.assertEqual((got["id"], got["index"], got["total"], got["rect"], got["label"]), (4, 1, 3, (400, 300, 480, 330), "Click File"))
        self.assertLessEqual(len(got["say"]), om.RING_SAY_CHARS)
        self.assertNotIn("extra", got)
        self.assertEqual(om.clean_ring({**RING, "index": 50})["index"], 2)
        for bad in ([1, 2, 3], [10, 10, 5, 20], [0, 0, 9e9, 10], "x"):
            self.assertIsNone(om.clean_ring({**RING, "rect": bad})["rect"], bad)   # the card alone, never a wrong ring

    def test_clean_marks_carries_the_ring_and_nothing_else_changes(self):
        got = om.clean_marks({"ring": RING})
        self.assertEqual(got["ring"]["id"], 4)
        self.assertEqual((got["target"], got["ripple"], got["refused"], got["active"]), (None, None, None, False))
        self.assertIsNone(om.clean_marks({})["ring"])
        self.assertIsNone(om.clean_marks(None)["ring"])

    def test_geometry(self):
        self.assertEqual(om.ring_window((400, 300, 480, 330), 1.0), (384, 284, 112, 62))
        self.assertEqual(om.ring_window((400, 300, 480, 330), 2.0), (368, 268, 144, 94))
        screen = (0, 0, 1920, 1080)
        self.assertEqual(om.card_beside_rect((400, 300, 480, 330), screen, 300, 120, 18, 10), (400, 348))     # below
        self.assertEqual(om.card_beside_rect((400, 1000, 480, 1030), screen, 300, 120, 18, 10), (400, 862))   # above
        x, y = om.card_beside_rect((1800, 10, 1900, 1070), screen, 300, 120, 18, 10)                           # left
        self.assertEqual((x, y), (1482, 10))
        self.assertEqual(om.missing_place(screen, 300, 120, 1.0), (810, om.MISSING_TOP))
        self.assertEqual(om.missing_place((-1920, -48, 1920, 1080), 300, 120, 1.0), (-1110, -48 + om.MISSING_TOP))

    def test_words(self):
        self.assertEqual(om.ring_kicker(1, 3, True), "SHOW ME HOW  ·  STEP 2 OF 3")
        self.assertEqual(om.ring_kicker(0, 1, False), "CAN'T SEE IT")
        self.assertIn("nothing is clicked", om.ring_note(True))
        self.assertIn("Esc ends", om.ring_note(False))
        self.assertTrue(om.same_ring(None, None))
        self.assertFalse(om.same_ring({"id": 1}, None))
        self.assertTrue(om.same_ring({"id": 1}, {"id": 1, "label": "other"}))


class FakeEsc:
    def __init__(self, callback):
        self.callback = callback
        self.armed = False
        self.take = True

    def arm(self):
        self.armed = True
        return True

    def disarm(self):
        self.armed = False


@unittest.skipUnless(os.name == "nt", "the overlay is Windows only")
class RingHudTests(unittest.TestCase):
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
        return [w for w in app.marks.ring_wins if not w.destroyed]

    def test_a_ring_and_its_card_are_click_through_and_arm_esc(self):
        app = self.app()
        app._apply({"cmd": "marks", "marks": {"ring": RING}}, 1.0)
        ring, card = self.live(app)
        self.assertTrue(ring.click_through and card.click_through)
        self.assertEqual((ring.x, ring.y, ring.w, ring.h), om.ring_window((400, 300, 480, 330), 1.0))
        self.assertGreaterEqual(card.y, 330)          # below the control, never on it
        self.assertTrue(app.esc.armed)
        self.assertFalse(app.esc.take)   # review fix: the real Esc still reaches their app (a menu closes)
        app._apply({"cmd": "esc_key"}, 1.1)
        # Review fix: Esc ends the walkthrough alone, never the app's emergency stop ("stop").
        self.assertEqual(self.events[-1], ("guide_stop", {"via": "esc"}))
        self.assertNotIn("stop", [event for event, _fields in self.events])

    def test_while_a_task_runs_esc_is_still_taken_and_is_the_tasks_stop(self):
        app = self.app()
        app._apply({"cmd": "marks", "marks": {"ring": RING}}, 1.0)
        self.assertFalse(app.esc.take)
        app._apply({"cmd": "state", "state": {"phase": "running", "id": "t1", "task": "x"}}, 1.1)
        self.assertTrue(app.esc.armed and app.esc.take)
        app._apply({"cmd": "esc_key"}, 1.2)
        self.assertEqual(self.events[-1], ("stop", {"id": "t1", "via": "esc"}))
        app._apply({"cmd": "state", "state": {"phase": "done", "id": "t1"}}, 1.3)
        self.assertTrue(app.esc.armed)   # the ring is still there: watched again, not taken
        self.assertFalse(app.esc.take)

    def test_the_same_ring_is_not_drawn_twice_and_a_new_one_replaces_it(self):
        app = self.app()
        app._apply({"cmd": "marks", "marks": {"ring": RING}}, 1.0)
        first = list(app.marks.ring_wins)
        app._apply({"cmd": "marks", "marks": {"ring": RING}}, 1.2)
        self.assertEqual(app.marks.ring_wins, first)
        app._apply({"cmd": "marks", "marks": {"ring": {**RING, "id": 5, "index": 2}}}, 1.4)
        self.assertTrue(all(w.destroyed for w in first))
        self.assertEqual(len(self.live(app)), 2)

    def test_not_found_is_the_card_alone_at_the_top(self):
        app = self.app()
        app._apply({"cmd": "marks", "marks": {"ring": {**RING, "rect": None}}}, 1.0)
        (card,) = self.live(app)
        self.assertEqual(card.y, om.MISSING_TOP)

    def test_a_control_on_no_screen_gets_the_card_alone(self):
        app = self.app()
        app._apply({"cmd": "marks", "marks": {"ring": {**RING, "rect": [5000, 5000, 5100, 5050]}}}, 1.0)
        self.assertEqual(len(self.live(app)), 1)

    def test_no_ring_takes_it_down_and_disarms_esc(self):
        app = self.app()
        app._apply({"cmd": "marks", "marks": {"ring": RING}}, 1.0)
        wins = list(app.marks.ring_wins)
        app._apply({"cmd": "marks", "marks": {}}, 2.0)
        self.assertTrue(all(w.destroyed for w in wins))
        self.assertIsNone(app.marks.ring)
        self.assertFalse(app.esc.armed)
        app._apply({"cmd": "esc_key"}, 2.1)
        self.assertEqual(self.events, [])

    def test_hide_takes_it_down_until_electron_sends_it_again(self):
        app = self.app()
        app._apply({"cmd": "marks", "marks": {"ring": RING}}, 1.0)
        app._apply({"cmd": "hide"}, 2.0)
        self.assertEqual(self.live(app), [])
        app._apply({"cmd": "marks", "marks": {"ring": RING}}, 2.1)
        self.assertEqual(len(self.live(app)), 2)

    def test_the_ring_breathes(self):
        app = self.app()
        app._apply({"cmd": "marks", "marks": {"ring": RING}}, 1.0)
        app.marks.frame(1.35)
        self.assertGreaterEqual(app.marks.ring_wins[0].alpha, 150)


if __name__ == "__main__":
    unittest.main()

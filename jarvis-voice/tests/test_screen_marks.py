"""screen.py's overlay events: "target" right before an input's checks, "acted" once the input ran.

The overlay (electron/services/computer-overlay.js -> jarvis-computer/overlay_hud.py) draws a
target box only from "target", a ripple only from "acted", and a refusal only from a "check"
event with ok False. These tests pin that the engine sends them at exactly those moments.
Stand-in hands from tests/test_screen_checks.py: no real screen, mouse or keyboard.
"""

from __future__ import annotations

import unittest

from PIL import ImageDraw

from tests.test_screen_checks import MIDDLE, Keyboard, dialog, did, make, run
from tests.test_screens import text


def phases(events):
    return [(f.get("phase"), f) for e, f in events if e == "screen"]


def of(events, phase):
    return [f for p, f in phases(events) if p == phase]


class TargetAndActedTests(unittest.TestCase):
    def test_a_click_sends_its_target_then_acted_with_the_same_step(self) -> None:
        hands, tools, events, _turn = make()
        run(tools, "screenshot")
        result = run(tools, "left_click", MIDDLE)
        self.assertFalse(result["is_error"], text(result))
        target, acted = of(events, "target"), of(events, "acted")
        self.assertEqual(len(target), 1)
        self.assertEqual(len(acted), 1)
        self.assertEqual(target[0]["tool"], "left_click")
        self.assertEqual(acted[0]["tool"], "left_click")
        self.assertEqual(target[0]["step"], acted[0]["step"])
        # The point is in desktop pixels, the same place the hands clicked.
        click = did(hands, "click")[0]
        self.assertEqual(target[0]["points"], [[click[1], click[2]]])
        order = [p for p, _f in phases(events)]
        self.assertLess(order.index("target"), order.index("acted"))

    def test_the_target_comes_before_the_checks_of_that_action(self) -> None:
        _hands, tools, events, _turn = make()
        run(tools, "screenshot")
        run(tools, "left_click", MIDDLE)
        order = [p for p, _f in phases(events)]
        first_check_after_target = order.index("check", order.index("target"))
        self.assertLess(order.index("target"), first_check_after_target)

    def test_a_refused_click_has_a_target_and_a_failed_check_but_no_acted(self) -> None:
        hands, tools, events, _turn = make()
        run(tools, "screenshot")
        dialog(hands.image)
        result = run(tools, "left_click", MIDDLE)
        self.assertTrue(result["is_error"])
        self.assertEqual(len(of(events, "target")), 1)
        self.assertEqual(of(events, "acted"), [])
        refused = [f for f in of(events, "check") if f.get("ok") is False]
        self.assertTrue(refused)
        self.assertEqual(refused[-1]["step"], of(events, "target")[0]["step"])

    def test_typing_has_no_target_box_but_is_marked_acted(self) -> None:
        _hands, tools, events, _turn = make()
        run(tools, "screenshot")
        result = run(tools, "type", {"text": "hello"})
        self.assertFalse(result["is_error"], text(result))
        self.assertEqual(of(events, "target"), [])
        self.assertEqual([f["tool"] for f in of(events, "acted")], ["type"])

    def test_a_look_is_neither_a_target_nor_acted(self) -> None:
        _hands, tools, events, _turn = make()
        run(tools, "screenshot")
        self.assertEqual(of(events, "target"), [])
        self.assertEqual(of(events, "acted"), [])

    def test_a_drag_sends_both_points(self) -> None:
        hands, tools, events, _turn = make()
        hands.drag = lambda start, end, modifiers=None: hands.calls.append(("drag", start, end))
        run(tools, "screenshot")
        result = run(tools, "left_click_drag", {"start_coordinate": [100, 100], "coordinate": [600, 400]})
        self.assertFalse(result["is_error"], text(result))
        self.assertEqual([f["tool"] for f in of(events, "acted")], ["left_click_drag"])
        target = of(events, "target")
        self.assertEqual(len(target), 1)
        self.assertEqual(target[0]["tool"], "left_click_drag")
        self.assertEqual(len(target[0]["points"]), 2)


class RefusalSequenceTests(unittest.TestCase):
    """The orders the overlay's timeline must read right (tests/node/overlay-marks.test.js replays
    the same sequences): a refusal part way through a type call, and the "never settled" record
    that follows a refusal before the input."""

    def test_a_type_stopped_part_way_sends_a_refusal_with_its_part_and_no_acted(self) -> None:
        hands, tools, events, _turn = make(hands=Keyboard())
        run(tools, "screenshot")
        result = run(tools, "type", {"text": "alice\thunter2\n"})
        self.assertIn("PARTLY DONE", text(result))
        # The first part really went.
        self.assertEqual("".join(ch for _exe, ch in hands.landed), "alice")
        refused = [f for f in of(events, "check") if f.get("ok") is False]
        self.assertEqual(len(refused), 1)
        self.assertEqual(refused[0]["check"], "password")
        self.assertGreaterEqual(refused[0]["part"], 1)
        self.assertEqual(of(events, "acted"), [])

    def test_never_settled_comes_after_a_refusal_on_the_same_step_and_nothing_ran(self) -> None:
        hands, tools, events, turn = make()
        run(tools, "screenshot")
        for x, y in [(100, 100), (1300, 80), (100, 600)]:
            ImageDraw.Draw(hands.image).rectangle((x, y, x + 500, y + 350), fill=(200, 40, 40))
            turn.seq += 1
            run(tools, "left_click", {"coordinate": [683, 384], "target": "x"})
        self.assertEqual(did(hands, "click"), [])
        self.assertEqual(of(events, "acted"), [])
        stuck = [f for f in of(events, "check") if f.get("check") == "stuck"]
        self.assertEqual(len(stuck), 1)
        self.assertEqual(stuck[0]["reason"], "the screen never settled")
        same_step = [f for f in of(events, "check") if f["step"] == stuck[0]["step"] and f.get("ok") is False]
        # The refusal of that step comes first, then the stuck record.
        self.assertEqual([f["check"] for f in same_step][-1], "stuck")
        self.assertNotEqual(same_step[0]["check"], "stuck")


if __name__ == "__main__":
    unittest.main()

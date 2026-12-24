"""Safety tightening (d) of the engine-b clean-room rewrite: point_at obeys the takeover rules too.

Before, point_at showed its ring even after the user took the mouse, after a broken step or while
screen work was stopped as stuck. Now every refusal that holds for the other screen tools is checked
first, and nothing is shown.
"""

from __future__ import annotations

import unittest
from unittest import mock

from jarvis_voice import input_watch, screen
from tests.test_cleanroom_eb_screen import make, run, text

POINT = {"steps": [{"coordinate": [683, 384], "target": "File menu", "label": "Click File"}]}


def setUpModule() -> None:
    from loguru import logger

    logger.disable("jarvis_voice.screen")


def tearDownModule() -> None:
    from loguru import logger

    logger.enable("jarvis_voice.screen")


def pointer_events(events) -> list[dict]:
    return [fields for event, fields in events if event == "pointer"]


class _Watch:
    """An armed input watch that saw the user's own key press."""

    def user_input(self) -> bool:
        return True

    def rebase(self) -> None: ...

    def problem(self) -> str:
        return ""

    def idle_for(self) -> float:
        return 99.0


class PointAtTakeoverTests(unittest.TestCase):
    def test_point_at_after_the_user_took_the_mouse_is_refused(self) -> None:
        fake, tools, events = make()
        run(tools, "screenshot")
        fake.moved = True
        self.assertEqual(text(run(tools, "left_click", {"coordinate": [10, 10], "target": "x"})), screen.TOOK_MOUSE)
        fake.moved = False
        result = run(tools, "point_at", POINT)
        self.assertTrue(result["is_error"])
        self.assertEqual(text(result), screen.TOOK_MOUSE)
        self.assertEqual(pointer_events(events), [])

    def test_point_at_while_the_user_moves_the_mouse_halts_and_shows_nothing(self) -> None:
        fake, tools, events = make()
        run(tools, "screenshot")
        fake.moved = True
        result = run(tools, "point_at", POINT)
        self.assertTrue(result["is_error"])
        self.assertEqual(text(result), screen.TOOK_MOUSE)
        self.assertTrue(tools._halt)  # noqa: SLF001
        self.assertEqual(pointer_events(events), [])

    def test_point_at_after_the_watch_saw_their_own_keys_is_refused(self) -> None:
        _fake, tools, events = make()
        run(tools, "screenshot")
        with mock.patch.object(input_watch, "current", return_value=_Watch()):
            result = run(tools, "point_at", POINT)
        self.assertEqual(text(result), screen.TOOK_INPUT)
        self.assertEqual(pointer_events(events), [])

    def test_point_at_after_a_broken_step_is_not_executed(self) -> None:
        fake, tools, events = make()
        fake.fail = screen.HandsError("boom")
        run(tools, "screenshot")
        self.assertTrue(run(tools, "left_click", {"coordinate": [10, 10], "target": "x"})["is_error"])
        fake.fail = None
        result = run(tools, "point_at", POINT)       # same reply (no turn: message seq 0)
        self.assertEqual(text(result), screen.NOT_EXECUTED)
        self.assertEqual(pointer_events(events), [])

    def test_point_at_while_screen_work_is_stuck_is_refused(self) -> None:
        _fake, tools, events = make()
        run(tools, "screenshot")
        tools._stuck = 3  # noqa: SLF001
        tools._stuck_text = screen.NO_PROGRESS.format(n=3)  # noqa: SLF001
        result = run(tools, "point_at", POINT)
        self.assertEqual(text(result), "NOT DONE: " + screen.NO_PROGRESS.format(n=3))
        self.assertEqual(pointer_events(events), [])

    def test_after_they_speak_point_at_works_again(self) -> None:
        fake, tools, events = make()
        run(tools, "screenshot")
        fake.moved = True
        run(tools, "point_at", POINT)
        fake.moved = False
        tools.user_spoke("show me where File is")
        tools._broken_seq = None  # noqa: SLF001 - a new reply
        run(tools, "screenshot")
        result = run(tools, "point_at", POINT)
        self.assertFalse(result["is_error"])
        self.assertEqual([p["phase"] for p in pointer_events(events)], ["show"])


if __name__ == "__main__":
    unittest.main()

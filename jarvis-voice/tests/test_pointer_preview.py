"""Pointer preview (docs/FREEFALL_AUDIT.md, item F15; [screen] pointer_preview, off by default).

While a click's approval question (risky_click.py) or its action checks are pending, the overlay's
`target` mark (box, pointer marker, status line) is already at the target; the real mouse is not moved
before the yes. Stand-in hands, finder and approvals (tests/test_risky_click.py): no real screen,
mouse, keyboard, window, UI Automation or approval banner.
"""

from __future__ import annotations

import unittest
from dataclasses import dataclass

from jarvis_voice import action_checks as ac
from jarvis_voice import config
from jarvis_voice.config import ScreenLimits
from jarvis_voice.screen import ScreenTools
from tests.test_eyes import FakeFinder, el
from tests.test_risky_click import HERE, MIDDLE, Approvals
from tests.test_screen_checks import CheckedHands, Turn, did, run
from tests.test_screens import text


@dataclass(frozen=True)
class Focused:
    role: str
    name: str
    rect: tuple | None = None
    password: bool | None = None


class PlacedHands(CheckedHands):
    """CheckedHands plus the focused control's place (desk.Focused)."""

    def __init__(self, place=None) -> None:
        super().__init__()
        self.place = place
        self.place_reads = 0

    def focused_place(self):
        self.place_reads += 1
        return self.place


def make(preview=True, risky="ask", finder=None, answer=True, place=None):
    hands = PlacedHands(place)
    log: list[tuple] = []           # screen events and approval questions, in the order they happened
    events: list[tuple[str, dict]] = []

    def emit(event, **fields):
        events.append((event, fields))
        log.append(("event", event, fields.get("phase")))

    approvals = Approvals(answer, during=lambda: log.append(("asked", tuple(c[0] for c in hands.calls))))
    tools = ScreenTools(
        aim="claude", hands=hands,
        limits=ScreenLimits(max_dim=1366, settle_ms=0, between_ms=0, hold_after_ms=0, risky_clicks=risky, pointer_preview=preview),
        emit=emit, finder=finder or FakeFinder(), approvals=approvals,
    )
    tools.bind(Turn())
    return hands, tools, approvals, events, log


def targets(events):
    return [f for e, f in events if e == "screen" and f.get("phase") == "target"]


def pay():
    return FakeFinder([el("Checkout", role="Pane", rect=(700, 400, 1300, 700)), el("Pay now", rect=HERE)], title="Shop")


class Setting(unittest.TestCase):
    def test_off_by_default_in_the_limits_and_the_app_config(self) -> None:
        self.assertFalse(ScreenLimits().pointer_preview)
        self.assertFalse(config.AppConfig.__dataclass_fields__["screen_pointer_preview"].default)

    def test_off_keeps_the_old_order_and_fields(self) -> None:
        """Off: the question comes first, then the plain target box (no status line)."""
        hands, tools, approvals, events, log = make(preview=False, finder=pay())
        run(tools, "screenshot")
        self.assertFalse(run(tools, "left_click", MIDDLE)["is_error"])
        asked = next(i for i, row in enumerate(log) if row[0] == "asked")
        first_target = next(i for i, row in enumerate(log) if row[1:] == ("screen", "target"))
        self.assertLess(asked, first_target)
        self.assertNotIn("preview", targets(events)[0])
        self.assertNotIn("verb", targets(events)[0])


class WhileAsking(unittest.TestCase):
    def test_the_marker_is_at_the_target_before_the_question_and_the_mouse_waits(self) -> None:
        hands, tools, approvals, events, log = make(finder=pay())
        run(tools, "screenshot")
        result = run(tools, "left_click", MIDDLE)
        self.assertFalse(result["is_error"], text(result))
        first_target = next(i for i, row in enumerate(log) if row[1:] == ("screen", "target"))
        asked = next(i for i, row in enumerate(log) if row[0] == "asked")
        self.assertLess(first_target, asked, "the marker shows while the user decides")
        # Nothing was sent to the real mouse or keyboard while the question was open.
        self.assertEqual([c for c in log[asked][1] if c in ("click", "move", "type", "press", "scroll", "drag")], [])
        mark = targets(events)[0]
        self.assertEqual(mark["points"], [[960, 540]])
        self.assertEqual((mark["preview"], mark["verb"]), (True, "click"))
        # The name is the control really under the point (read before the question), never the brain's words.
        self.assertEqual(mark["name"], "Pay now")
        self.assertEqual(len(targets(events)), 1, "one target mark per action")
        self.assertEqual(len(did(hands, "click")), 1)
        self.assertEqual(did(hands, "move"), [])

    def test_the_brains_words_never_name_the_target_while_asking(self) -> None:
        """A brain that calls a Pay click "the Cancel button": the status line names the control under the point."""
        hands, tools, approvals, events, log = make(finder=pay())
        run(tools, "screenshot")
        self.assertFalse(run(tools, "left_click", dict(MIDDLE, target="the Cancel button"))["is_error"])
        first_target = next(i for i, row in enumerate(log) if row[1:] == ("screen", "target"))
        asked = next(i for i, row in enumerate(log) if row[0] == "asked")
        self.assertLess(first_target, asked)
        self.assertEqual([t["name"] for t in targets(events)], ["Pay now"])
        self.assertIn("Pay now", approvals.asked[0])

    def test_click_element_shows_its_control_before_the_question(self) -> None:
        hands, tools, approvals, events, log = make(finder=pay())
        self.assertFalse(run(tools, "click_element", {"name": "Pay now"})["is_error"])
        first_target = next(i for i, row in enumerate(log) if row[1:] == ("screen", "target"))
        asked = next(i for i, row in enumerate(log) if row[0] == "asked")
        self.assertLess(first_target, asked)
        self.assertEqual([t["name"] for t in targets(events)], ["Pay now"])

    def test_nothing_read_at_the_point_shows_no_name(self) -> None:
        """No control readable under the point: the status line is the bare verb ("Clicking"), not the brain's words."""
        for risky in ("ask", "log", "off"):
            hands, tools, approvals, events, log = make(risky=risky)
            run(tools, "screenshot")
            run(tools, "left_click", dict(MIDDLE, target="Pay now"))
            self.assertEqual([t["name"] for t in targets(events)], [""], risky)

    def test_no_means_no_click_and_the_overlay_hears_the_refusal(self) -> None:
        hands, tools, approvals, events, log = make(finder=pay(), answer=False)
        run(tools, "screenshot")
        self.assertTrue(run(tools, "left_click", MIDDLE)["is_error"])
        self.assertEqual(did(hands, "click"), [])
        self.assertEqual(did(hands, "move"), [])
        risky = [f for e, f in events if e == "screen" and f.get("phase") == "check" and f.get("check") == "risky"]
        self.assertEqual(len(risky), 1)
        self.assertIs(risky[0]["ok"], False)

    def test_off_a_refusal_sends_no_new_event(self) -> None:
        hands, tools, approvals, events, log = make(preview=False, finder=pay(), answer=False)
        run(tools, "screenshot")
        self.assertTrue(run(tools, "left_click", MIDDLE)["is_error"])
        self.assertEqual([f for e, f in events if e == "screen" and f.get("check") == "risky"], [])

    def test_the_status_names_the_control_or_the_words_given(self) -> None:
        hands, tools, approvals, events, log = make(risky="off", finder=FakeFinder([el("Send", rect=HERE)]))
        self.assertFalse(run(tools, "click_element", {"name": "Send"})["is_error"])
        self.assertEqual((targets(events)[-1]["verb"], targets(events)[-1]["name"]), ("click", "Send"))
        self.assertFalse(run(tools, "click_element", {"name": "Send", "action": "double_click"})["is_error"])
        self.assertEqual(targets(events)[-1]["verb"], "double_click")
        for args, name in (({"coordinate": [683, 384], "target": "the Subject box"}, ""),   # the brain's words: no name
                           # the words the resolver read at the place
                           ({"coordinate": [683, 384], "target": "the link", "found": "Buy now"}, "Buy now")):
            hands, tools, approvals, events, log = make(risky="off")
            run(tools, "screenshot")
            self.assertFalse(run(tools, "left_click", args)["is_error"])
            self.assertEqual(targets(events)[-1]["name"], name)

    def test_a_long_or_multi_line_name_is_one_short_line(self) -> None:
        hands, tools, approvals, events, log = make(risky="off")
        run(tools, "screenshot")
        run(tools, "left_click", {"coordinate": [683, 384], "target": "x", "found": "Send\nthis   " + "x" * 80})
        name = targets(events)[-1]["name"]
        self.assertNotIn("\n", name)
        self.assertLessEqual(len(name), 40)

    def test_the_checks_still_refuse_after_the_preview(self) -> None:
        """The preview changes no check: a stale screen is still refused, and nothing is clicked."""
        hands, tools, approvals, events, log = make(risky="off")
        run(tools, "screenshot")
        hands.image.paste((250, 20, 20), (0, 0, 1920, 1080))
        self.assertTrue(run(tools, "left_click", MIDDLE)["is_error"])
        self.assertEqual(did(hands, "click"), [])
        self.assertEqual(len(targets(events)), 1)


class Typing(unittest.TestCase):
    def test_typing_shows_the_focused_box(self) -> None:
        hands, tools, approvals, events, log = make(risky="off", place=Focused("Edit", "Subject", (100, 200, 300, 240), False))
        self.assertFalse(run(tools, "type", {"text": "hello"})["is_error"])
        mark = targets(events)[0]
        self.assertEqual((mark["tool"], mark["verb"], mark["name"], mark["points"]), ("type", "type", "Subject", [[200, 220]]))
        self.assertEqual(did(hands, "type"), [("type", "hello")])

    def test_nothing_for_a_password_box_a_private_window_or_no_place(self) -> None:
        for place, window in ((Focused("Edit", "Password", (1, 1, 50, 20), True), None),
                              (None, None),
                              (Focused("Edit", "Box", None, False), None),
                              (Focused("Edit", "Search", (1, 1, 50, 20), False),
                               ac.WindowInfo(hwnd=7, title="New InPrivate tab - Microsoft Edge", exe="C:\\x\\msedge.exe"))):
            hands, tools, approvals, events, log = make(risky="off", place=place)
            if window is not None:
                hands.window = window
            run(tools, "type", {"text": "hi"})
            self.assertEqual(targets(events), [], (place, window))
            if window is not None:
                self.assertEqual(hands.place_reads, 0, "a private window's controls are not read")

    def test_off_reads_no_focused_place(self) -> None:
        hands, tools, approvals, events, log = make(preview=False, risky="off", place=Focused("Edit", "Subject", (1, 1, 50, 20), False))
        self.assertFalse(run(tools, "type", {"text": "hi"})["is_error"])
        self.assertEqual(hands.place_reads, 0)
        self.assertEqual(targets(events), [])


class AppSwitch(unittest.TestCase):
    def test_only_an_explicit_true_with_screen_control_on(self) -> None:
        self.assertTrue(_parsed({"aim": "claude", "pointer_preview": True}).screen_pointer_preview)
        self.assertFalse(_parsed({"aim": "claude", "pointer_preview": "yes"}).screen_pointer_preview)
        self.assertFalse(_parsed({"aim": "off", "pointer_preview": True}).screen_pointer_preview)
        self.assertFalse(_parsed({"aim": "claude"}).screen_pointer_preview)


def _parsed(screen):
    from tests.test_config import payload   # the app payload the config tests use

    return config.parse_app_config(payload(screen=screen))



class AppliedSetting(unittest.TestCase):
    def test_the_apps_switch_is_the_one_source(self) -> None:
        settings = config._file_settings()   # noqa: SLF001 - settings.toml as shipped
        self.assertFalse(settings.screen_limits.pointer_preview)
        on = config._with_app_config(settings, _parsed({"aim": "claude", "pointer_preview": True}))   # noqa: SLF001
        self.assertTrue(on.screen_limits.pointer_preview)
        off = config._with_app_config(on, _parsed({"aim": "claude"}))   # noqa: SLF001
        self.assertFalse(off.screen_limits.pointer_preview)


if __name__ == "__main__":
    unittest.main()

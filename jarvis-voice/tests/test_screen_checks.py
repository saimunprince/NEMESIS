"""screen.py with the checks of action_checks.py: before and after every screen action.

The hands are a stand-in over a generated desktop picture (tests/test_action_checks.py):
no real screen, mouse, keyboard or window. Clicks and typing are recorded, and a
test may give an action an effect on the picture or on the window in front.
"""

from __future__ import annotations

import asyncio
import io
import random
import unittest

from PIL import Image, ImageDraw, ImageFont

from jarvis_voice import action_checks as ac
from jarvis_voice import desktop, uia
from jarvis_voice.config import ScreenLimits
from jarvis_voice.hands import Hands, Shot
from jarvis_voice.screen import NO_PROGRESS, PREFIX, UNSETTLED, ScreenTools
from tests.test_action_checks import clock, desktop_image
from tests.test_eyes import FakeFinder, el
from tests.test_screens import SINGLE, FakeHands, text

NOTEPAD = ac.WindowInfo(hwnd=100, title="Untitled - Notepad", cls="Notepad", exe="C:\\Windows\\notepad.exe")
OUTLOOK = ac.WindowInfo(hwnd=200, title="Inbox - Outlook", cls="rctrl_renwnd32", exe="C:\\Office\\OUTLOOK.EXE")
CMD = ac.WindowInfo(hwnd=300, title="C:\\WINDOWS\\system32\\cmd.exe", cls="ConsoleWindowClass", exe="C:\\Windows\\System32\\cmd.exe")


def dialog(image: Image.Image) -> None:
    ImageDraw.Draw(image).rectangle((700, 350, 1220, 720), fill=(250, 250, 250), outline=(0, 0, 0))


class CheckedHands(FakeHands):
    """tests/test_screens.py's stand-in, plus the readings the checks use, over one 1920x1080 picture."""

    def __init__(self) -> None:
        super().__init__(SINGLE)
        self.image = desktop_image()
        self.window: ac.WindowInfo | None = NOTEPAD
        self.password: bool | None = False
        self.own: list[tuple[int, int, int, int]] = []
        self.effect = None          # called with the hands after each click / type / key
        self.on_read = None         # called before each fingerprint read (moving content)
        self.broken = False         # fingerprint reads fail

    def _fp(self, region):
        region = region or desktop.bounds(self.screens())
        left, top, width, height = region
        return ac.fingerprint(self.image.crop((left, top, left + width, top + height)), region)

    def capture(self, max_dim, quality=85, multiple=1, region=None):
        region = region or desktop.bounds(self.screens())
        buffer = io.BytesIO()
        Image.new("RGB", (32, 18)).save(buffer, format="JPEG")
        self.calls.append(("capture", region))
        return Shot(buffer.getvalue(), 1366, 768, region=region, hidden=0, fp=self._fp(region))

    def fingerprint(self, region=None):
        if self.broken:
            raise OSError("grab failed")
        if self.on_read is not None:
            self.on_read(self)
        return self._fp(region)

    def foreground(self):
        return self.window

    def own_rects(self):
        return list(self.own)

    def focused_password(self):
        return self.password

    def _did(self, call) -> None:
        self.calls.append(call)
        if self.effect is not None:
            self.effect(self)

    def click(self, x, y, button="left", count=1, modifiers=None):
        self._did(("click", x, y))

    def type_text(self, text):
        self._did(("type", text))

    def press(self, chords, repeat=1):
        self._did(("press", chords))

    def scroll(self, direction, amount, at=None, modifiers=None):
        self._did(("scroll", direction))


class Turn:
    """The brain's running reply: which screen tools come after the current one."""

    def __init__(self) -> None:
        self.later: list[str] = []
        self.seq = 1

    def current_tool_id(self):
        return "t"

    def message_seq(self):
        return self.seq

    def later_tool_names(self, _tool_id):
        return list(self.later)


def make(checks: ac.CheckLimits | None = None, finder=None, hands=None):
    hands = hands if hands is not None else CheckedHands()
    events: list[tuple[str, dict]] = []
    tools = ScreenTools(
        aim="claude", hands=hands, limits=ScreenLimits(max_dim=1366, settle_ms=0, between_ms=0, hold_after_ms=0),
        emit=lambda event, **fields: events.append((event, fields)), finder=finder or FakeFinder(), checks=checks,
    )
    turn = Turn()
    tools.bind(turn)
    return hands, tools, events, turn


def run(tools, name, args=None):
    return asyncio.run(tools.call(name, dict(args or {})))


def checks_of(events, kind=None):
    return [f for e, f in events if e == "screen" and f.get("phase") == "check" and (kind is None or f["check"] == kind)]


def did(hands, kind):
    return [c for c in hands.calls if c[0] == kind]


# A point in the middle of the 1366x768 picture of the 1920x1080 screen.
MIDDLE = {"coordinate": [683, 384], "target": "x"}


class FreshScreenTests(unittest.TestCase):
    def test_unchanged_screen_click_goes_through(self) -> None:
        hands, tools, events, _turn = make()
        run(tools, "screenshot")
        result = run(tools, "left_click", MIDDLE)
        self.assertFalse(result["is_error"], text(result))
        self.assertEqual(len(did(hands, "click")), 1)
        fresh = checks_of(events, "fresh")
        self.assertEqual(len(fresh), 1)
        self.assertTrue(fresh[0]["ok"])
        self.assertEqual(fresh[0]["tool"], "left_click")
        for key in ("step", "changed", "near", "ignored", "probed", "ms", "reason"):
            self.assertIn(key, fresh[0])

    def test_a_dialog_since_the_look_refuses_and_sends_the_screen(self) -> None:
        hands, tools, events, _turn = make()
        run(tools, "screenshot")
        dialog(hands.image)
        result = run(tools, "left_click", MIDDLE)
        self.assertTrue(result["is_error"])
        self.assertIn("NOT DONE: The screen changed since your last look", text(result))
        self.assertIn("Nothing was done", text(result))
        self.assertEqual(result["content"][1]["type"], "image")
        self.assertEqual(did(hands, "click"), [])
        self.assertFalse(checks_of(events, "fresh")[-1]["ok"])
        self.assertTrue(checks_of(events, "fresh")[-1]["probed"])
        # The picture that came back is the new basis: the same click now goes through (a new message).
        _turn.seq += 1
        again = run(tools, "left_click", MIDDLE)
        self.assertFalse(again["is_error"], text(again))
        self.assertEqual(len(did(hands, "click")), 1)

    def test_the_rest_of_the_step_does_not_run_after_a_refusal(self) -> None:
        hands, tools, _events, turn = make()
        run(tools, "screenshot")
        dialog(hands.image)
        turn.later = [PREFIX + "type"]
        self.assertTrue(run(tools, "left_click", MIDDLE)["is_error"])
        self.assertIn("Not executed", text(run(tools, "type", {"text": "hello"})))
        self.assertEqual(did(hands, "type"), [])

    def test_clock_and_caret_do_not_block(self) -> None:
        hands, tools, _events, _turn = make()
        run(tools, "screenshot")
        clock(hands.image, "12:42")
        ImageDraw.Draw(hands.image).rectangle((960, 530, 961, 548), fill=(0, 0, 0))  # caret at the click point
        result = run(tools, "left_click", MIDDLE)
        self.assertFalse(result["is_error"], text(result))

    def test_a_small_change_under_the_target_refuses(self) -> None:
        hands, tools, _events, _turn = make()
        run(tools, "screenshot")
        ImageDraw.Draw(hands.image).rectangle((920, 510, 1000, 570), fill=(255, 255, 180), outline=(0, 0, 0))
        result = run(tools, "left_click", MIDDLE)
        self.assertTrue(result["is_error"])
        self.assertIn("place you aimed at changed", text(result))
        self.assertEqual(did(hands, "click"), [])

    def test_moving_content_elsewhere_does_not_block(self) -> None:
        hands, tools, events, _turn = make()
        run(tools, "screenshot")
        rng = random.Random(5)

        def video(h):
            draw = ImageDraw.Draw(h.image)
            for x in range(100, 700, 20):
                for y in range(100, 500, 20):
                    draw.rectangle((x, y, x + 19, y + 19), fill=(rng.randint(0, 255),) * 3)

        hands.on_read = video
        result = run(tools, "left_click", {"coordinate": [1100, 600], "target": "x"})
        self.assertFalse(result["is_error"], text(result))
        fresh = checks_of(events, "fresh")[-1]
        self.assertTrue(fresh["ok"])
        self.assertTrue(fresh["probed"])
        self.assertGreater(fresh["ignored"], 0)

    def test_jarvis_own_window_changing_does_not_count(self) -> None:
        hands, tools, _events, _turn = make()
        hands.own = [(1300, 100, 1900, 900)]
        run(tools, "screenshot")
        ImageDraw.Draw(hands.image).rectangle((1310, 110, 1890, 890), fill=(10, 200, 10))
        self.assertFalse(run(tools, "left_click", MIDDLE)["is_error"])

    def test_a_dialog_the_hands_opened_under_the_next_target_is_refused(self) -> None:
        # Repair: the second click of a reply is checked, around its target, against the picture the brain really got.
        # A first click that opens a dialog over the second target ("Delete" -> a confirm box) no longer lets the
        # second click land on it blind.
        hands, tools, events, turn = make()
        run(tools, "screenshot")

        def opens_a_dialog(h):
            dialog(h.image)
            h.effect = None

        hands.effect = opens_a_dialog
        turn.later = [PREFIX + "left_click"]
        first = run(tools, "left_click", {"coordinate": [200, 200], "target": "x"})
        self.assertFalse(first["is_error"], text(first))
        turn.later = []
        second = run(tools, "left_click", MIDDLE)
        self.assertTrue(second["is_error"])
        self.assertIn("place you aimed at changed since your last look (your previous action", text(second))
        self.assertEqual(second["content"][1]["type"], "image")
        self.assertEqual(len(did(hands, "click")), 1)
        self.assertFalse(checks_of(events, "fresh")[-1]["ok"])

    def test_the_hands_own_effect_elsewhere_is_expected_by_the_next_action(self) -> None:
        # A first click that changes the screen away from the next target (a field gets its focus frame) is expected.
        hands, tools, _events, turn = make()
        run(tools, "screenshot")

        def focus_frame(h):
            ImageDraw.Draw(h.image).rectangle((150, 150, 700, 330), outline=(0, 95, 184), width=3)
            h.effect = None

        hands.effect = focus_frame
        turn.later = [PREFIX + "left_click"]
        self.assertFalse(run(tools, "left_click", {"coordinate": [200, 200], "target": "x"})["is_error"])
        turn.later = []
        second = run(tools, "left_click", MIDDLE)
        self.assertFalse(second["is_error"], text(second))
        self.assertEqual(len(did(hands, "click")), 2)

    def test_typing_after_the_hands_own_click_goes_through(self) -> None:
        hands, tools, _events, turn = make()
        run(tools, "screenshot")
        hands.effect = lambda h: (dialog(h.image), setattr(h, "effect", None))
        turn.later = [PREFIX + "type"]
        self.assertFalse(run(tools, "left_click", MIDDLE)["is_error"])
        turn.later = []
        result = run(tools, "type", {"text": "hello"})
        self.assertFalse(result["is_error"], text(result))
        self.assertEqual(did(hands, "type"), [("type", "hello")])

    def scrolls(self, second: str, second_args: dict):
        hands, tools, events, turn = make()
        box = (500, 250, 1400, 850)
        draw = ImageDraw.Draw(hands.image)
        for y in range(box[1], box[3], 40):         # a page of lines: every scroll changes all of it
            draw.rectangle((box[0], y, box[2], y + 19), fill=(30, 30, 30))
            draw.rectangle((box[0], y + 20, box[2], y + 39), fill=(250, 250, 250))
        run(tools, "screenshot")

        def page(h):                                 # each scroll moves the page under the pointer up by 60 pixels
            h.image.paste(h.image.crop((box[0], box[1] + 60, box[2], box[3])), (box[0], box[1]))

        hands.effect = page
        turn.later = [PREFIX + second]
        first = run(tools, "scroll", {"scroll_direction": "down", "coordinate": [683, 384]})
        self.assertFalse(first["is_error"], text(first))
        turn.later = []
        return hands, events, run(tools, second, second_args)

    def test_a_second_scroll_at_the_same_place_goes_through(self) -> None:
        # "Scroll down, scroll down" in one reply: the first scroll is expected to move what is under the pointer.
        hands, _events, result = self.scrolls("scroll", {"scroll_direction": "down", "coordinate": [683, 384]})
        self.assertFalse(result["is_error"], text(result))
        self.assertEqual(len(did(hands, "scroll")), 2)

    def test_a_click_after_the_hands_own_scroll_is_still_checked_against_the_look(self) -> None:
        # The brain never saw where the scroll put the page: a click there is not sent blind.
        hands, _events, result = self.scrolls("left_click", MIDDLE)
        self.assertTrue(result["is_error"])
        self.assertIn("place you aimed at changed", text(result))
        self.assertEqual(did(hands, "click"), [])

    def test_a_scroll_elsewhere_after_a_scroll_is_still_checked_against_the_look(self) -> None:
        hands, _events, result = self.scrolls("scroll", {"scroll_direction": "down", "coordinate": [580, 384]})
        self.assertTrue(result["is_error"])
        self.assertEqual(len(did(hands, "scroll")), 1)

    def test_a_failing_read_never_blocks(self) -> None:
        hands, tools, _events, _turn = make()
        run(tools, "screenshot")
        dialog(hands.image)
        hands.broken = True
        self.assertFalse(run(tools, "left_click", MIDDLE)["is_error"])

    def test_switched_off(self) -> None:
        hands, tools, events, _turn = make(ac.CheckLimits(fresh=False))
        run(tools, "screenshot")
        dialog(hands.image)
        self.assertFalse(run(tools, "left_click", MIDDLE)["is_error"])
        self.assertEqual(checks_of(events, "fresh"), [])

    def test_the_old_not_looked_rule_stays(self) -> None:
        hands, tools, _events, _turn = make()
        result = run(tools, "left_click", MIDDLE)
        self.assertTrue(result["is_error"])
        self.assertIn("you have not looked at the screen", text(result))


class FocusTests(unittest.TestCase):
    def test_typing_into_another_window_in_front_is_refused(self) -> None:
        hands, tools, events, _turn = make()
        run(tools, "screenshot")
        hands.window = OUTLOOK
        result = run(tools, "type", {"text": "hello"})
        self.assertTrue(result["is_error"])
        self.assertIn('A different window is in front now ("Inbox - Outlook")', text(result))
        self.assertIn('"Untitled - Notepad"', text(result))
        self.assertEqual(result["content"][1]["type"], "image")
        self.assertEqual(did(hands, "type"), [])
        self.assertFalse(checks_of(events, "focus")[-1]["ok"])

    def test_keys_too(self) -> None:
        hands, tools, _events, _turn = make()
        run(tools, "screenshot")
        hands.window = OUTLOOK
        self.assertTrue(run(tools, "key", {"text": "Return"})["is_error"])
        self.assertEqual(did(hands, "press"), [])

    def test_a_private_window_title_is_not_told(self) -> None:
        hands, tools, _events, _turn = make()
        run(tools, "screenshot")
        hands.window = ac.WindowInfo(hwnd=400, title="Bank - InPrivate - Microsoft Edge", cls="Chrome_WidgetWin_1", exe="msedge.exe")
        result = run(tools, "type", {"text": "hello"})
        self.assertIn("(a private window)", text(result))
        self.assertNotIn("Bank", text(result))

    def test_the_hands_own_click_may_bring_another_window_forward(self) -> None:
        hands, tools, _events, turn = make()
        run(tools, "screenshot")

        def focus_outlook(h):
            h.window = OUTLOOK

        hands.effect = focus_outlook
        turn.later = [PREFIX + "type"]
        self.assertFalse(run(tools, "left_click", MIDDLE)["is_error"])
        hands.effect = None
        turn.later = []
        result = run(tools, "type", {"text": "hello"})
        self.assertFalse(result["is_error"], text(result))
        self.assertEqual(did(hands, "type"), [("type", "hello")])

    def test_a_shell_in_front_is_flagged_high_risk(self) -> None:
        hands, tools, events, _turn = make()
        hands.window = CMD
        run(tools, "screenshot")
        result = run(tools, "type", {"text": "dir"})
        self.assertFalse(result["is_error"], text(result))
        self.assertIn("Caution: the window receiving this is a terminal window (cmd.exe)", text(result))
        focus = checks_of(events, "focus")[-1]
        self.assertEqual((focus["ok"], focus["risk"], focus["window_kind"], focus["exe"]), (True, "high", "terminal", "cmd.exe"))
        self.assertTrue(any(r.check == "focus" and r.fields.get("risk") == "high" for r in tools.last_checks))

    def test_an_ordinary_window_is_not_flagged(self) -> None:
        _hands, tools, events, _turn = make()
        run(tools, "screenshot")
        result = run(tools, "type", {"text": "hello"})
        self.assertNotIn("Caution", text(result))
        self.assertEqual(checks_of(events, "focus")[-1]["risk"], "")

    def test_no_look_this_turn_means_nothing_to_compare(self) -> None:
        hands, tools, events, _turn = make()
        hands.window = OUTLOOK
        self.assertFalse(run(tools, "type", {"text": "hello"})["is_error"])
        # Repair: nothing was compared, so neither check says "passed".
        self.assertIsNone(checks_of(events, "focus")[-1]["ok"])
        self.assertIn("no look this turn", checks_of(events, "focus")[-1]["reason"])
        fresh = checks_of(events, "fresh")
        self.assertEqual(len(fresh), 1)
        self.assertIsNone(fresh[0]["ok"])
        self.assertTrue(all(r.ok is None for r in tools.last_checks if r.check in ("focus", "fresh")))

    def test_no_look_this_turn_and_a_shell_in_front_means_look_first(self) -> None:
        hands, tools, events, _turn = make()
        hands.window = CMD
        result = run(tools, "type", {"text": "del *.*"})
        self.assertTrue(result["is_error"])
        self.assertIn("you have not looked at the screen", text(result))
        self.assertEqual(result["content"][1]["type"], "image")
        self.assertEqual(did(hands, "type"), [])
        focus = checks_of(events, "focus")[-1]
        self.assertEqual((focus["ok"], focus["risk"]), (False, "high"))
        # After that look, the same typing goes through (flagged, as before).
        _turn.seq += 1
        again = run(tools, "type", {"text": "dir"})
        self.assertFalse(again["is_error"], text(again))
        self.assertIn("Caution", text(again))

    def test_no_look_keys_into_a_shell_too(self) -> None:
        hands, tools, _events, _turn = make()
        hands.window = CMD
        self.assertTrue(run(tools, "key", {"text": "Return"})["is_error"])
        self.assertEqual(did(hands, "press"), [])


class PasswordTests(unittest.TestCase):
    def test_typing_into_a_password_box_is_refused(self) -> None:
        hands, tools, events, _turn = make()
        run(tools, "screenshot")
        hands.password = True
        result = run(tools, "type", {"text": "hunter2"})
        self.assertTrue(result["is_error"])
        self.assertIn("password box", text(result))
        self.assertEqual(did(hands, "type"), [])
        self.assertFalse(checks_of(events, "password")[-1]["ok"])

    def test_keys_into_a_password_box_still_work(self) -> None:
        hands, tools, _events, _turn = make()
        run(tools, "screenshot")
        hands.password = True
        self.assertFalse(run(tools, "key", {"text": "Tab"})["is_error"])

    def test_unknown_is_not_a_refusal(self) -> None:
        hands, tools, events, _turn = make()
        run(tools, "screenshot")
        hands.password = None
        self.assertFalse(run(tools, "type", {"text": "hello"})["is_error"])
        self.assertIsNone(checks_of(events, "password")[-1]["ok"])

    def test_keys_that_write_into_a_password_box_are_refused(self) -> None:
        # Repair: the password rule held for "type" only; single letters through "key" and a paste got through.
        for keys in ("h u n t e r 2 Return", "ctrl+v", "shift+Insert", "ctrl+shift+v", "space", "shift+a"):
            with self.subTest(keys=keys):
                hands, tools, events, turn = make()
                run(tools, "screenshot")
                hands.password = True
                result = run(tools, "key", {"text": keys})
                self.assertTrue(result["is_error"], keys)
                self.assertIn("password box", text(result))
                self.assertEqual(did(hands, "press"), [])
                self.assertFalse(checks_of(events, "password")[-1]["ok"])

    def test_moving_and_shortcut_keys_into_a_password_box_still_work(self) -> None:
        for keys in ("Tab", "Return", "Escape", "shift+Tab", "Left Right", "ctrl+a", "BackSpace", "F5"):
            with self.subTest(keys=keys):
                hands, tools, events, _turn = make()
                run(tools, "screenshot")
                hands.password = True
                self.assertFalse(run(tools, "key", {"text": keys})["is_error"], keys)
                self.assertEqual(checks_of(events, "password"), [])


class EffectTests(unittest.TestCase):
    def test_no_change_is_told_and_three_in_a_row_stop(self) -> None:
        hands, tools, events, turn = make()
        run(tools, "screenshot")
        first = run(tools, "left_click", MIDDLE)
        self.assertFalse(first["is_error"])
        self.assertIn("No visible change on the screen.", text(first))
        turn.seq += 1
        self.assertIn("No visible change", text(run(tools, "left_click", MIDDLE)))
        turn.seq += 1
        third = run(tools, "left_click", MIDDLE)
        self.assertTrue(third["is_error"])
        self.assertIn(NO_PROGRESS.format(n=3), text(third))
        self.assertEqual(len(did(hands, "click")), 3)
        turn.seq += 1
        fourth = run(tools, "left_click", MIDDLE)
        self.assertTrue(fourth["is_error"])
        self.assertIn("screen work is stopped", text(fourth))
        self.assertEqual(len(did(hands, "click")), 3)
        self.assertFalse(run(tools, "screenshot")["is_error"])     # looking still works
        stuck = checks_of(events, "stuck")
        self.assertEqual(stuck[-1]["in_a_row"], 3)
        tools.user_spoke("try the other button")
        turn.seq += 1
        self.assertFalse(run(tools, "left_click", MIDDLE)["is_error"])
        self.assertEqual(len(did(hands, "click")), 4)

    def test_a_change_resets_the_count(self) -> None:
        hands, tools, events, turn = make()
        run(tools, "screenshot")
        run(tools, "left_click", MIDDLE)
        run(tools, "left_click", MIDDLE)
        hands.effect = lambda h: dialog(h.image)
        result = run(tools, "left_click", {"coordinate": [100, 100], "target": "x"})
        self.assertNotIn("No visible change", text(result))
        self.assertTrue(checks_of(events, "effect")[-1]["ok"])
        self.assertEqual(checks_of(events, "effect")[-1]["in_a_row"], 0)

    def test_keys_and_short_typing_are_not_expected_to_show(self) -> None:
        _hands, tools, events, _turn = make()
        run(tools, "screenshot")
        for _ in range(4):
            self.assertFalse(run(tools, "key", {"text": "ctrl+c"})["is_error"])
        self.assertFalse(run(tools, "type", {"text": "a"})["is_error"])
        self.assertEqual(checks_of(events, "effect"), [])

    def test_a_new_turn_starts_the_count_again(self) -> None:
        _hands, tools, _events, turn = make()
        run(tools, "screenshot")
        run(tools, "left_click", MIDDLE)
        run(tools, "left_click", MIDDLE)
        tools.turn_ended(aborted=False)
        run(tools, "screenshot")
        self.assertFalse(run(tools, "left_click", MIDDLE)["is_error"])

    def test_mid_step_effect_is_checked_too(self) -> None:
        hands, tools, events, turn = make()
        run(tools, "screenshot")
        turn.later = [PREFIX + "type"]
        result = run(tools, "scroll", {"scroll_direction": "down"})
        self.assertIn("No visible change", text(result))
        self.assertFalse(checks_of(events, "effect")[-1]["ok"])


DIALOG_BOX = (700, 350, 1220, 720)    # over MIDDLE (960, 540 on the desktop)


def faded_dialog(base: Image.Image, alpha: float) -> Image.Image:
    """`base` with a blue dialog over MIDDLE at this opacity (a dialog in its fade-in)."""
    over = base.copy()
    ImageDraw.Draw(over).rectangle(DIALOG_BOX, fill=(40, 110, 200), outline=(0, 0, 0))
    return Image.blend(base, over, alpha)


class ArrivingContentTests(unittest.TestCase):
    """Repair: something still arriving at the target (a fade-in) is not "moving content"."""

    def fade(self, alphas):
        hands, tools, events, turn = make()
        run(tools, "screenshot")
        base = hands.image.copy()
        steps = iter(alphas)

        def on_read(h):
            h.image = faded_dialog(base, next(steps, alphas[-1]))

        hands.on_read = on_read
        return hands, tools, events, run(tools, "left_click", MIDDLE)

    def test_a_dialog_done_fading_in_during_the_probe_is_refused(self) -> None:
        hands, _tools, events, result = self.fade([0.5, 1.0])
        self.assertTrue(result["is_error"])
        self.assertEqual(did(hands, "click"), [])
        fresh = checks_of(events, "fresh")[-1]
        self.assertFalse(fresh["ok"])
        self.assertTrue(fresh["probed"])
        self.assertFalse(fresh["moving_near"])

    def test_a_slow_fade_at_the_target_is_watched_until_it_stands_still(self) -> None:
        hands, _tools, events, result = self.fade([0.2, 0.45, 0.7, 0.9, 1.0])
        self.assertTrue(result["is_error"], text(result))
        self.assertEqual(did(hands, "click"), [])
        self.assertFalse(checks_of(events, "fresh")[-1]["moving_near"])

    def test_a_slow_tooltip_at_the_target_is_watched_until_it_stands_still(self) -> None:
        # Too small for the whole-screen share, so only the watch of the target's square can catch it.
        hands, tools, events, _turn = make()
        run(tools, "screenshot")
        base = hands.image.copy()
        steps = iter([0.2, 0.45, 0.7, 0.9, 1.0])
        reads = []

        def on_read(h):
            reads.append(1)
            over = base.copy()
            ImageDraw.Draw(over).rectangle((920, 505, 1010, 575), fill=(255, 255, 160), outline=(0, 0, 0))
            h.image = Image.blend(base, over, next(steps, 1.0))

        hands.on_read = on_read
        result = run(tools, "left_click", MIDDLE)
        self.assertTrue(result["is_error"], text(result))
        self.assertIn("place you aimed at changed", text(result))
        self.assertEqual(did(hands, "click"), [])
        fresh = checks_of(events, "fresh")[-1]
        self.assertLess(fresh["changed"], 0.02)
        self.assertFalse(fresh["moving_near"])
        self.assertGreater(len(reads), 3)        # the target's square was watched after the probe

    def test_a_video_under_the_target_still_lets_the_click_through(self) -> None:
        # A player's pause button over a playing video: the square keeps moving for near_settle_s, so it is moving content.
        hands, tools, events, _turn = make(ac.CheckLimits(near_settle_s=0.3))
        run(tools, "screenshot")
        rng = random.Random(9)

        def video(h):
            draw = ImageDraw.Draw(h.image)
            for x in range(840, 1080, 20):
                for y in range(420, 660, 20):
                    draw.rectangle((x, y, x + 19, y + 19), fill=(rng.randint(0, 255),) * 3)

        hands.on_read = video
        result = run(tools, "left_click", MIDDLE)
        self.assertFalse(result["is_error"], text(result))
        fresh = checks_of(events, "fresh")[-1]
        self.assertTrue(fresh["ok"])
        self.assertTrue(fresh["moving_near"])


class OwnWindowTests(unittest.TestCase):
    """Repair: Jarvis's windows are masked only where they show, at both reads."""

    JARVIS = (320, 130, 1600, 950)

    def test_a_dialog_of_another_app_over_the_jarvis_window_counts(self) -> None:
        hands, tools, events, _turn = make()
        hands.own = [self.JARVIS]                  # Jarvis in front at the look
        run(tools, "screenshot")
        dialog(hands.image)                        # another app's dialog opens over it
        hands.own = ac.subtract_rect([self.JARVIS], (700, 350, 1221, 721))   # what the reader gives now
        result = run(tools, "left_click", MIDDLE)
        self.assertTrue(result["is_error"])
        self.assertEqual(did(hands, "click"), [])
        self.assertFalse(checks_of(events, "fresh")[-1]["ok"])

    def test_jarvis_behind_the_app_is_not_masked(self) -> None:
        # The reader gives nothing for a Jarvis window that another app covers (visible_parts).
        hands, tools, _events, turn = make()
        hands.own = ac.visible_parts([((0, 0, 1920, 1040), False, False), (self.JARVIS, True, False)])
        self.assertEqual(hands.own, [])
        run(tools, "screenshot")
        for i in range(3):
            hands.effect = (lambda n: (lambda h: (ImageDraw.Draw(h.image).rectangle((600, 300 + n * 60, 1300, 350 + n * 60),
                                                                                     fill=(0, 120, 215)), setattr(h, "effect", None))))(i)
            turn.seq += 1
            result = run(tools, "left_click", {"coordinate": [683, 230 + i * 43], "target": "x"})
            self.assertFalse(result["is_error"], text(result))
            self.assertNotIn("No visible change", text(result))

    def test_a_reader_that_misses_the_window_on_top_still_sees_a_dialog_at_the_target(self) -> None:
        # Finding 1 (the original scenario A): the reader gives Jarvis's whole rect although an app is on top of it.
        # The dialog that opens under the target is still seen: the target's square is never masked as Jarvis.
        hands, tools, events, _turn = make()
        hands.own = [self.JARVIS]
        run(tools, "screenshot")
        dialog(hands.image)
        result = run(tools, "left_click", MIDDLE)
        self.assertTrue(result["is_error"], text(result))
        self.assertIn("place you aimed at changed", text(result))
        self.assertEqual(did(hands, "click"), [])
        self.assertFalse(checks_of(events, "fresh")[-1]["ok"])

    def test_the_orb_moving_next_to_the_target_does_not_block(self) -> None:
        # The floating orb is always moving. Its square reaches into the target's square, but it is moving content.
        hands, tools, events, _turn = make(ac.CheckLimits(near_settle_s=0.3))
        orb = (966, 500, 1166, 700)                 # the target (960, 540) is just outside it
        hands.own = [orb]
        run(tools, "screenshot")
        rng = random.Random(11)

        def spin(h):
            draw = ImageDraw.Draw(h.image)
            for x in range(orb[0], orb[2], 12):
                for y in range(orb[1], orb[3], 12):
                    draw.rectangle((x, y, x + 11, y + 11), fill=(rng.randint(0, 255), 60, 200))

        hands.on_read = spin
        spin(hands)
        result = run(tools, "left_click", MIDDLE)
        self.assertFalse(result["is_error"], text(result))
        self.assertEqual(len(did(hands, "click")), 1)
        fresh = checks_of(events, "fresh")[-1]
        self.assertTrue(fresh["ok"])
        self.assertTrue(fresh["probed"])
        self.assertTrue(fresh["moving_near"])         # watched, still moving: moving content

    def test_jarvis_visible_both_times_still_does_not_count(self) -> None:
        hands, tools, _events, _turn = make()
        hands.own = [(1300, 100, 1900, 900)]
        run(tools, "screenshot")
        ImageDraw.Draw(hands.image).rectangle((1310, 110, 1890, 890), fill=(10, 200, 10))
        self.assertFalse(run(tools, "left_click", MIDDLE)["is_error"])


class NeverSettlesTests(unittest.TestCase):
    """Repair: refusals for "changed since your last look" are limited, and content that keeps updating is learned."""

    def test_a_slowly_updating_graph_is_learned_after_two_refusals(self) -> None:
        # Repair (second check): learned only once the same cells changed at two refusals, not after one.
        # A 400x250 graph: 4.8% of the screen; each update changes 2-3% of it and the cells learned are about 4%,
        # under restless_max_frac (measured on these generated images). A bigger area is never learned
        # (LearnedAreaTests.test_a_big_area_that_keeps_changing_is_never_learned).
        hands, tools, events, turn = make()
        rng = random.Random(1)

        def graph(img):
            draw = ImageDraw.Draw(img)
            for x in range(1350, 1750, 10):
                h = rng.randint(0, 230)
                draw.rectangle((x, 120, x + 9, 370), fill=(255, 255, 255))
                draw.rectangle((x, 370 - h, x + 9, 370), fill=(40, 90, 200))

        run(tools, "screenshot")
        outcomes, results = [], []
        for i in range(6):
            graph(hands.image)               # the brain thought for a few seconds; the graph moved on
            # Each click does something where it lands (so the no-progress stop stays out of this test).
            hands.effect = (lambda n: (lambda h: (ImageDraw.Draw(h.image).rectangle((260, 820 + n, 300, 860), fill=(n * 40, 0, 0)),
                                                  setattr(h, "effect", None))))(i)
            turn.seq += 1
            results.append(run(tools, "left_click", {"coordinate": [200, 600], "target": "x"}))
            outcomes.append(results[-1]["is_error"])
        self.assertEqual(outcomes, [True, True, False, False, False, False])
        self.assertEqual(len(did(hands, "click")), 4)
        self.assertEqual(checks_of(events, "stuck"), [])
        # What the learned area left out is told, never passed in silence.
        self.assertIn("kept changing on its own", text(results[2]))
        self.assertGreater(checks_of(events, "fresh")[-1]["learned"], 0)

    def test_a_graph_next_to_the_target_is_never_excused(self) -> None:
        hands, tools, _events, turn = make()
        rng = random.Random(2)
        run(tools, "screenshot")
        for _ in range(2):
            draw = ImageDraw.Draw(hands.image)
            for x in range(900, 1020, 10):
                draw.rectangle((x, 500, x + 9, 580), fill=(rng.randint(0, 255),) * 3)
            turn.seq += 1
            self.assertTrue(run(tools, "left_click", MIDDLE)["is_error"])

    def test_three_refusals_in_a_row_stop_the_screen_work(self) -> None:
        hands, tools, events, turn = make()
        run(tools, "screenshot")
        places = [(100, 100), (1300, 80), (100, 600), (1300, 600)]
        results = []
        for x, y in places[:3]:
            ImageDraw.Draw(hands.image).rectangle((x, y, x + 500, y + 350), fill=(200, 40, 40))   # a new window each time
            turn.seq += 1
            results.append(run(tools, "left_click", {"coordinate": [683, 384], "target": "x"}))
        self.assertTrue(all(r["is_error"] for r in results))
        self.assertNotIn("screen work is stopped", text(results[1]))
        self.assertIn(UNSETTLED.format(n=3), text(results[2]))
        self.assertEqual(results[2]["content"][1]["type"], "image")
        self.assertEqual(checks_of(events, "stuck")[-1]["in_a_row"], 3)
        turn.seq += 1
        fourth = run(tools, "left_click", MIDDLE)
        self.assertIn(UNSETTLED.format(n=3), text(fourth))
        self.assertEqual(did(hands, "click"), [])
        self.assertFalse(run(tools, "screenshot")["is_error"])      # looking still works
        tools.user_spoke("go on")
        turn.seq += 1
        self.assertFalse(run(tools, "left_click", MIDDLE)["is_error"])

    def test_an_action_that_passes_starts_the_count_again(self) -> None:
        hands, tools, _events, turn = make()
        run(tools, "screenshot")
        for x, y in ((100, 100), (1300, 80)):
            ImageDraw.Draw(hands.image).rectangle((x, y, x + 500, y + 350), fill=(200, 40, 40))
            turn.seq += 1
            self.assertTrue(run(tools, "left_click", MIDDLE)["is_error"])
        turn.seq += 1
        self.assertFalse(run(tools, "left_click", MIDDLE)["is_error"])
        ImageDraw.Draw(hands.image).rectangle((100, 600, 600, 950), fill=(200, 40, 40))
        turn.seq += 1
        self.assertNotIn("screen work is stopped", text(run(tools, "left_click", MIDDLE)))


def tick(draw: ImageDraw.ImageDraw, at) -> None:
    x, y = at
    draw.line((x + 3, y + 7, x + 5, y + 10, x + 10, y + 3), fill=(0, 0, 0), width=2)


def radio(draw: ImageDraw.ImageDraw, at) -> None:
    x, y = at
    draw.ellipse((x + 4, y + 4, x + 9, y + 9), fill=(0, 0, 0))


class SmallEffectTests(unittest.TestCase):
    """Repair: a checkbox tick, a radio dot or three typed letters are a visible change."""

    OFFSETS = ((600, 300), (606, 306), (611, 311), (617, 302))

    def clicks(self, mark):
        hands, tools, events, turn = make()
        run(tools, "screenshot")
        ImageDraw.Draw(hands.image).rectangle((560, 260, 900, 500), fill=(255, 255, 255))
        run(tools, "screenshot")
        results = []
        for x, y in self.OFFSETS:
            hands.effect = (lambda xx, yy: (lambda h: (mark(ImageDraw.Draw(h.image), (xx, yy)), setattr(h, "effect", None))))(x, y)
            turn.seq += 1
            px, py = round((x + 6) * 1366 / 1920), round((y + 6) * 768 / 1080)
            results.append(run(tools, "left_click", {"coordinate": [px, py], "target": "x"}))
        return results, checks_of(events, "effect")

    def test_checkbox_ticks(self) -> None:
        results, effects = self.clicks(tick)
        for result in results:
            self.assertFalse(result["is_error"], text(result))
            self.assertNotIn("No visible change", text(result))
        self.assertTrue(all(e["ok"] for e in effects))
        self.assertTrue(all(e["near"] >= 1 for e in effects))

    def test_radio_dots(self) -> None:
        results, effects = self.clicks(radio)
        for result in results:
            self.assertNotIn("No visible change", text(result))
        self.assertTrue(all(e["ok"] for e in effects))

    def test_three_letters_typed(self) -> None:
        hands, tools, events, turn = make()
        ImageDraw.Draw(hands.image).rectangle((560, 260, 900, 500), fill=(255, 255, 255))
        run(tools, "screenshot")
        font = ImageFont.load_default()
        for i, (x, y) in enumerate(self.OFFSETS):
            hands.effect = (lambda xx, yy: (lambda h: (ImageDraw.Draw(h.image).text((xx, yy), "abc", fill=(0, 0, 0), font=font),
                                                      setattr(h, "effect", None))))(x, y + i * 40)
            turn.seq += 1
            result = run(tools, "type", {"text": "abc"})
            self.assertNotIn("No visible change", text(result))
        self.assertTrue(all(e["ok"] for e in checks_of(events, "effect")))

    def test_a_click_that_changes_nothing_is_still_told(self) -> None:
        hands, tools, events, _turn = make()
        run(tools, "screenshot")
        result = run(tools, "left_click", MIDDLE)
        self.assertIn("No visible change", text(result))
        self.assertEqual(checks_of(events, "effect")[-1]["near"], 0)


class RefindTests(unittest.TestCase):
    class Finder(FakeFinder):
        def __init__(self, *snaps):
            super().__init__([el("Save")])
            self.snaps = list(snaps)

        def snapshot(self):
            self.reads += 1
            return self.snaps.pop(0) if len(self.snaps) > 1 else self.snaps[0]

    @staticmethod
    def snap(*elements):
        return uia.Snapshot(window_title="Notepad", window=7, elements=list(elements))

    def test_found_again_and_clicked(self) -> None:
        finder = self.Finder(self.snap(el("Save")), self.snap(el("Save", rect=(101, 100, 201, 140))))
        hands, tools, events, _turn = make(ac.CheckLimits(refind_gap_s=0.0), finder=finder)
        result = run(tools, "click_element", {"name": "Save"})
        self.assertFalse(result["is_error"], text(result))
        self.assertEqual(finder.reads, 2)
        refind = checks_of(events, "refind")[-1]
        self.assertTrue(refind["ok"])
        self.assertTrue(refind["again"])
        self.assertIn("found_ms_ago", refind)

    def test_moved_between_find_and_click_is_refused(self) -> None:
        finder = self.Finder(self.snap(el("Save")), self.snap(el("Save", rect=(500, 100, 600, 140))))
        hands, tools, events, _turn = make(ac.CheckLimits(refind_gap_s=0.0), finder=finder)
        result = run(tools, "click_element", {"name": "Save"})
        self.assertTrue(result["is_error"])
        self.assertIn("moved since it was found; nothing was clicked", text(result))
        self.assertEqual(did(hands, "click"), [])
        self.assertFalse(checks_of(events, "refind")[-1]["ok"])

    def test_gone_is_refused(self) -> None:
        finder = self.Finder(self.snap(el("Save")), self.snap(el("Open")))
        hands, tools, _events, _turn = make(ac.CheckLimits(refind_gap_s=0.0), finder=finder)
        self.assertIn("not there any more", text(run(tools, "click_element", {"name": "Save"})))
        self.assertEqual(did(hands, "click"), [])

    def test_a_fresh_find_is_not_repeated(self) -> None:
        finder = self.Finder(self.snap(el("Save")))
        hands, tools, events, _turn = make(ac.CheckLimits(refind_gap_s=30.0), finder=finder)
        self.assertFalse(run(tools, "click_element", {"name": "Save"})["is_error"])
        self.assertEqual(finder.reads, 1)
        self.assertFalse(checks_of(events, "refind")[-1]["again"])


RUN_BOX = ac.WindowInfo(hwnd=500, title="Run", cls="#32770", exe="C:\\Windows\\explorer.exe")
DIALOG = ac.WindowInfo(hwnd=600, title="Confirm", cls="#32770", exe="C:\\Windows\\notepad.exe")


class Keyboard(CheckedHands):
    """Typing and key presses land one by one. On the login form in front, a Tab or a Return moves the focus to
    the password box; a test may give other chords a move too (alt+Tab, win+r bring another window to the front).
    Every character that would be written is kept with where it would land."""

    def __init__(self) -> None:
        super().__init__()
        self.landed: list[tuple[str, str]] = []
        self.moves: dict[tuple[int, ...], object] = {}
        self.form = True

    def _land(self, char: str) -> None:
        where = "password" if self.password else (self.window.exe_name if self.window else "")
        self.landed.append((where, char))

    def into(self, where: str) -> str:
        return "".join(char for at, char in self.landed if at == where)

    def type_text(self, text):
        self.calls.append(("type", text))
        for char in text:
            if char in "\t\n":
                self.password = self.password or self.form
            else:
                self._land(char)

    def press(self, chords, repeat=1):
        self.calls.append(("press", chords))
        for _ in range(repeat):
            for chord in chords:
                move = self.moves.get(tuple(chord))
                if move is not None:
                    move(self)
                elif chord in ([0x09], [0x0D]):
                    self.password = self.password or self.form
                elif ac.key_writes([chord]):
                    self._land(chr(chord[-1]))


def _to(window):
    def move(h):
        h.window = window
    return move


class FocusInsideOneCallTests(unittest.TestCase):
    """Repair (second check): the focus and password checks ran once, before a type or key call that moved the
    focus part way through (a Tab, a Return, alt+Tab, win+r), so what came after it was never checked."""

    def test_typing_through_a_tab_never_reaches_the_password_box(self) -> None:
        hands, tools, events, _turn = make(hands=Keyboard())
        run(tools, "screenshot")
        result = run(tools, "type", {"text": "alice\thunter2\n"})
        self.assertTrue(result["is_error"])
        self.assertEqual(hands.into("password"), "")
        self.assertEqual(did(hands, "type"), [("type", "alice\t")])
        self.assertIn("password box", text(result))
        self.assertIn("the rest was not", text(result))
        self.assertEqual([c["ok"] for c in checks_of(events, "password")], [True, False])
        self.assertEqual(checks_of(events, "password")[-1]["part"], 1)

    def test_keys_through_a_tab_never_reach_the_password_box(self) -> None:
        hands, tools, events, _turn = make(hands=Keyboard())
        run(tools, "screenshot")
        result = run(tools, "key", {"text": "Tab h u n t e r 2 Return"})
        self.assertTrue(result["is_error"])
        self.assertEqual(hands.into("password"), "")
        self.assertEqual(did(hands, "press"), [("press", [[0x09]])])
        self.assertIn("password box", text(result))
        self.assertEqual([c["ok"] for c in checks_of(events, "password")], [False])

    def test_keys_after_alt_tab_never_go_to_the_window_it_brought_forward(self) -> None:
        hands = Keyboard()
        hands.form = False
        hands.moves[(0x12, 0x09)] = _to(OUTLOOK)
        hands, tools, events, _turn = make(hands=hands)
        run(tools, "screenshot")
        result = run(tools, "key", {"text": "alt+Tab h i"})
        self.assertTrue(result["is_error"])
        self.assertEqual(hands.into("outlook.exe"), "")
        self.assertEqual(did(hands, "press"), [("press", [[0x12, 0x09]])])
        self.assertIn('A different window is in front now ("Inbox - Outlook")', text(result))
        self.assertIn("were pressed; the rest were not", text(result))
        self.assertNotIn("Nothing was done", text(result))
        self.assertEqual(result["content"][1]["type"], "image")
        focus = checks_of(events, "focus")
        self.assertEqual([f["ok"] for f in focus], [True, False])
        self.assertEqual(focus[-1]["part"], 1)

    def test_win_r_then_a_command_with_no_look_never_runs_it(self) -> None:
        hands = Keyboard()
        hands.form = False
        hands.moves[(0x5B, 0x52)] = _to(RUN_BOX)
        hands, tools, events, _turn = make(hands=hands)
        result = run(tools, "key", {"text": "win+r c m d Return"})
        self.assertTrue(result["is_error"])
        self.assertEqual(hands.into("explorer.exe"), "")
        self.assertEqual(did(hands, "press"), [("press", [[0x5B, 0x52]])])
        self.assertEqual(result["content"][1]["type"], "image")
        focus = checks_of(events, "focus")[-1]
        self.assertEqual((focus["ok"], focus["window_kind"]), (False, "run"))

    def test_a_window_switch_inside_the_call_with_no_look_is_refused(self) -> None:
        hands = Keyboard()
        hands.form = False
        hands.moves[(0x12, 0x09)] = _to(OUTLOOK)
        hands, tools, events, _turn = make(hands=hands)
        result = run(tools, "key", {"text": "alt+Tab h i"})
        self.assertTrue(result["is_error"])
        self.assertEqual(hands.into("outlook.exe"), "")
        self.assertIn("came to the front during", text(result))
        self.assertFalse(checks_of(events, "focus")[-1]["ok"])

    # The same checks must not refuse what is right.

    def test_lines_typed_into_one_editor_go_through_whole(self) -> None:
        hands = Keyboard()
        hands.form = False
        hands, tools, events, _turn = make(hands=hands)
        run(tools, "screenshot")
        words = "line one\nline two\n\tindented\r\nlast"
        result = run(tools, "type", {"text": words})
        self.assertFalse(result["is_error"], text(result))
        self.assertEqual([c[1] for c in did(hands, "type")], ["line one\n", "line two\n\t", "indented\n", "last"])
        self.assertEqual(hands.into("notepad.exe"), words.replace("\t", "").replace("\r", "").replace("\n", ""))
        self.assertEqual([c["ok"] for c in checks_of(events, "password")], [True] * 4)
        self.assertEqual([c["ok"] for c in checks_of(events, "focus")], [True] * 4)

    def test_text_ending_in_a_return_is_one_call(self) -> None:
        hands, tools, events, _turn = make(hands=Keyboard())
        run(tools, "screenshot")
        self.assertFalse(run(tools, "type", {"text": "weather today\n"})["is_error"])
        self.assertEqual(did(hands, "type"), [("type", "weather today\n")])
        self.assertEqual(len(checks_of(events, "password")), 1)

    def test_a_shortcut_then_letters_in_the_same_window_go_through(self) -> None:
        hands = Keyboard()
        hands.form = False
        hands, tools, _events, _turn = make(hands=hands)
        run(tools, "screenshot")
        result = run(tools, "key", {"text": "ctrl+a h i Return"})
        self.assertFalse(result["is_error"], text(result))
        self.assertEqual(did(hands, "press"), [("press", [[0x11, 0x41]]), ("press", [[0x48], [0x49], [0x0D]])])
        self.assertEqual(hands.into("notepad.exe"), "HI")

    def test_keys_with_no_focus_move_before_letters_stay_one_press(self) -> None:
        for keys, repeat in (("h i", 3), ("Tab Tab Return", 2), ("h i Return", 1), ("ctrl+s", 1)):
            with self.subTest(keys=keys):
                hands, tools, _events, _turn = make(hands=Keyboard())
                run(tools, "screenshot")
                self.assertFalse(run(tools, "key", {"text": keys, "repeat": repeat})["is_error"])
                self.assertEqual(len(did(hands, "press")), 1)

    def test_a_repeat_that_puts_letters_after_a_tab_is_checked_each_time(self) -> None:
        hands, tools, _events, _turn = make(hands=Keyboard())
        run(tools, "screenshot")
        result = run(tools, "key", {"text": "a Tab", "repeat": 3})
        self.assertTrue(result["is_error"])
        self.assertEqual(hands.into("password"), "")
        self.assertEqual(hands.into("notepad.exe"), "A")

    def test_the_type_limit_still_holds_for_text_in_parts(self) -> None:
        hands, tools, _events, _turn = make(hands=Keyboard())
        run(tools, "screenshot")
        result = run(tools, "type", {"text": "a\n" * 4001})
        self.assertTrue(result["is_error"])
        self.assertIn("type at most", text(result))
        self.assertEqual(did(hands, "type"), [])


class LearnedAreaTests(unittest.TestCase):
    """Repair (second check): one refusal muted everything that changed in that area for the rest of the turn."""

    def test_one_refusal_for_a_panel_does_not_hide_a_dialog_there_later(self) -> None:
        hands, tools, events, turn = make()
        run(tools, "screenshot")
        ImageDraw.Draw(hands.image).rectangle((100, 100, 700, 500), fill=(200, 30, 30))     # a panel away from the target
        self.assertTrue(run(tools, "left_click", MIDDLE)["is_error"])
        draw = ImageDraw.Draw(hands.image)
        draw.rectangle((100, 100, 700, 500), fill=(250, 250, 250), outline=(0, 0, 0))      # then a dialog in the same place
        draw.text((300, 300), "Delete all files?  [Yes] [No]", fill=(0, 0, 0))
        turn.seq += 1
        result = run(tools, "left_click", MIDDLE)
        self.assertTrue(result["is_error"])
        self.assertEqual(did(hands, "click"), [])
        self.assertFalse(checks_of(events, "fresh")[-1]["ok"])

    def test_a_big_area_that_keeps_changing_is_never_learned(self) -> None:
        hands, tools, events, turn = make()
        rng = random.Random(3)
        run(tools, "screenshot")
        results = []
        for _ in range(3):
            draw = ImageDraw.Draw(hands.image)
            for x in range(100, 900, 20):
                draw.rectangle((x, 100, x + 19, 700), fill=(rng.randint(0, 255),) * 3)
            turn.seq += 1
            results.append(run(tools, "left_click", {"coordinate": [1200, 600], "target": "x"})["is_error"])
        self.assertEqual(results, [True, True, True])
        self.assertEqual(checks_of(events, "stuck")[-1]["in_a_row"], 3)


class RescrollTests(unittest.TestCase):
    """Repair (second check): a scroll right after the hands' own scroll at the same place."""

    def test_a_second_scroll_over_a_window_the_first_one_brought_forward_is_checked_against_the_look(self) -> None:
        hands, tools, _events, turn = make()
        run(tools, "screenshot")

        def opens(h):
            dialog(h.image)
            h.window = DIALOG

        hands.effect = opens
        turn.later = [PREFIX + "scroll"]
        self.assertFalse(run(tools, "scroll", {"scroll_direction": "down", "coordinate": [683, 384]})["is_error"])
        hands.effect = None
        turn.later = []
        result = run(tools, "scroll", {"scroll_direction": "down", "coordinate": [683, 384]})
        self.assertTrue(result["is_error"])
        self.assertEqual(len(did(hands, "scroll")), 1)


class RealHandsFingerprintTests(unittest.TestCase):
    """hands.Hands makes the fingerprint from its own grab (a generated picture here, never the screen)."""

    def hands(self, image):
        h = Hands.__new__(Hands)
        Hands.__init__(h)
        h.available = True
        h.screens = lambda: desktop.order(SINGLE)
        h._grab = lambda area: (image.copy(), 0)
        return h

    def test_capture_carries_the_fingerprint_of_the_full_picture(self) -> None:
        image = desktop_image()
        shot = self.hands(image).capture(max_dim=1366)
        self.assertIsNotNone(shot.fp)
        self.assertEqual(shot.fp.region, (0, 0, 1920, 1080))
        self.assertEqual(shot.fp.size, (160, 90))
        fresh = self.hands(image).fingerprint(None)
        self.assertEqual(ac.compare(shot.fp, fresh).changed, 0)

    def test_a_broken_fingerprint_never_costs_the_picture(self) -> None:
        h = self.hands(desktop_image())
        original = ac.fingerprint
        try:
            ac.fingerprint = lambda *a, **k: (_ for _ in ()).throw(ValueError("odd image"))
            shot = h.capture(max_dim=1366)
        finally:
            ac.fingerprint = original
        self.assertIsNone(shot.fp)
        self.assertTrue(shot.data)

    def test_shots_still_compare_by_picture(self) -> None:
        self.assertEqual(Shot(b"x", 1, 1), Shot(b"x", 1, 1, fp=object()))


if __name__ == "__main__":
    unittest.main()

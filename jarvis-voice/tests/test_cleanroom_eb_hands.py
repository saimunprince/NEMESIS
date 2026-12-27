"""Clean-room black-box tests for hands.py (group engine-b, docs/cleanroom/engine-b.md).

Public API only, plus the names other modules really reach (`_shared`, `_cancel`, `_pause` as a
seam, `_left_at`). Every action goes through a stand-in desk (the Linux / Mac path of the hands),
so no key is pressed, the real pointer never moves and no real screen picture is taken.
"""

from __future__ import annotations

import base64
import unittest
from unittest import mock

from PIL import Image

from jarvis_voice import desktop, hands
from jarvis_voice.hands import (
    Grab,
    Hands,
    HandsError,
    HandsStopped,
    InputStyle,
    Shot,
    TypingCut,
    UserTookMouse,
    absolute_input,
    fit_size,
    modifier_keys,
    parse_keys,
    to_desktop,
    to_fraction,
)

SINGLE = [(0, 0, 1920, 1080, True)]


class FakeDesk:
    """A desktop other than Windows' own: records every call, never touches the PC."""

    def __init__(self, *, reads_pointer: bool = False, cursor=(100, 100)) -> None:
        self.reads_pointer = reads_pointer
        self.pos = cursor
        self.calls: list[tuple] = []
        self.fail_key: int | None = None
        self.image = Image.new("RGB", (1920, 1080), (200, 10, 10))
        self.hidden = 0

    def screens(self):
        return desktop.order(SINGLE)

    def cursor(self):
        return self.pos

    def move(self, x, y):
        self.calls.append(("move", x, y))
        self.pos = (x, y)

    def button(self, name, down):
        self.calls.append(("button", name, down))

    def key(self, code, down):
        if down and code == self.fail_key:
            raise RuntimeError("key refused")
        self.calls.append(("key", code, down))

    def wheel(self, direction):
        self.calls.append(("wheel", direction))

    def char(self, ch):
        self.calls.append(("char", ch))

    def insert(self, text):
        self.calls.append(("insert", text))

    def grab(self, region):
        left, top, width, height = region
        self.calls.append(("grab", region))
        return self.image.crop((left, top, left + width, top + height)), self.hidden

    # desk.py readers
    def front_window(self):
        return "front"

    def private_windows(self):
        return []

    def focused_password(self):
        return None


def make(desk: FakeDesk | None = None) -> tuple[Hands, FakeDesk]:
    desk = desk or FakeDesk()
    h = Hands(desk)
    h._pause = lambda seconds: None   # waits are not slept in these tests
    return h, desk


class PureMathTests(unittest.TestCase):
    def test_fit_size_never_enlarges_and_keeps_at_least_one_pixel(self) -> None:
        self.assertEqual(fit_size(800, 600, 1366), (800, 600))
        self.assertEqual(fit_size(3840, 1080, 1920), (1920, 540))
        self.assertEqual(fit_size(5000, 1, 100), (100, 1))
        self.assertEqual(fit_size(0, 0, 100), (1, 1))

    def test_fit_size_multiple_never_below_the_multiple(self) -> None:
        self.assertEqual(fit_size(10, 10, 100, 28), (28, 28))
        w, h = fit_size(1920, 1080, 1920, 28)
        self.assertEqual((w % 28, h % 28), (0, 0))

    def test_to_fraction_takes_the_pixel_middle_and_clamps(self) -> None:
        self.assertEqual(to_fraction(0, 0, 100, 50), (0.005, 0.01))
        self.assertEqual(to_fraction(-10, 999, 100, 50), (0.0, 1.0))
        self.assertEqual(to_fraction(0, 0, 0, 0), (0.5, 0.5))

    def test_to_desktop_clamps_into_the_region(self) -> None:
        self.assertEqual(to_desktop(-1.0, 2.0, (10, 20, 100, 50)), (10, 69))
        self.assertEqual(to_desktop(0.5, 0.5, (10, 20, 100, 50)), (60, 45))
        self.assertEqual(to_desktop(0.5, 0.5, (10, 20, 0, 0)), (10, 20))

    def test_absolute_input_is_clamped_to_the_word_range(self) -> None:
        self.assertEqual(absolute_input(-5000, -5000, (0, 0, 1920, 1080)), (0, 0))
        self.assertEqual(absolute_input(99999, 99999, (0, 0, 1920, 1080)), (65535, 65535))


class ShapesTests(unittest.TestCase):
    def test_shot_defaults_and_base64(self) -> None:
        shot = Shot(b"abc", 3, 4)
        self.assertEqual(shot.mime, "image/jpeg")
        self.assertEqual(shot.region, (0, 0, 0, 0))
        self.assertEqual(shot.hidden, 0)
        self.assertIsNone(shot.part)
        self.assertEqual(shot.b64(), base64.b64encode(b"abc").decode("ascii"))
        self.assertEqual(Shot(b"", 1, 1, overview=b"xy").overview_b64(), base64.b64encode(b"xy").decode("ascii"))

    def test_shot_equality_ignores_the_memory_only_fields(self) -> None:
        self.assertEqual(Shot(b"a", 1, 1, fp=1, overview=b"o", picture=2), Shot(b"a", 1, 1))

    def test_input_style_defaults(self) -> None:
        style = InputStyle()
        self.assertFalse(style.one_by_one)
        self.assertEqual(style.gap_secs, hands.TYPE_GAP_ONE_SECS)
        self.assertTrue(style.modifier_guard)
        self.assertTrue(style.window_lock)

    def test_limits(self) -> None:
        self.assertEqual((hands.MAX_TYPE_CHARS, hands.MAX_WAIT_SECS, hands.MAX_SCROLL, hands.MAX_KEY_REPEAT),
                         (8000, 30.0, 30, 100))
        self.assertEqual((hands.MAX_CHORD_KEYS, hands.MAX_CHORDS), (6, 40))
        self.assertEqual(hands.TYPE_GAP_ONE_SECS, 0.015)
        self.assertEqual((hands.MODIFIER_WAIT_SECS, hands.MODIFIER_STEP_SECS, hands.WINDOW_GRACE_SECS), (0.5, 0.05, 0.3))
        self.assertIn("searchhost.exe", hands.SHELL_SEARCH_EXES)
        self.assertIn("startmenuexperiencehost.exe", hands.SHELL_SEARCH_EXES)


class ErrorTests(unittest.TestCase):
    def test_hierarchy(self) -> None:
        for cls in (HandsStopped, UserTookMouse, TypingCut):
            self.assertTrue(issubclass(cls, HandsError))
        self.assertTrue(issubclass(HandsError, Exception))

    def test_user_took_mouse_by_input_flag(self) -> None:
        self.assertFalse(UserTookMouse().by_input)
        self.assertTrue(UserTookMouse("x", by_input=True).by_input)

    def test_typing_cut_words_and_fields(self) -> None:
        cut = TypingCut("Another window came to the front while typing", 3, 10)
        self.assertEqual(str(cut), "Another window came to the front while typing: 3 of 10 characters were typed, the rest was not.")
        self.assertEqual((cut.why, cut.sent, cut.total), ("Another window came to the front while typing", 3, 10))

    def test_modifier_held_text(self) -> None:
        self.assertIn("{keys} is held down on the keyboard right now", hands.MODIFIER_HELD)


class KeyNameTests(unittest.TestCase):
    def test_computer_tool_names_and_common_names(self) -> None:
        self.assertEqual(parse_keys("Return"), [[0x0D]])
        self.assertEqual(parse_keys("enter"), [[0x0D]])
        self.assertEqual(parse_keys("super"), [[0x5B]])
        self.assertEqual(parse_keys("cmd"), [[0x5B]])
        self.assertEqual(parse_keys("Page_Down"), [[0x22]])
        self.assertEqual(parse_keys("F24"), [[0x87]])
        self.assertEqual(parse_keys("kp_5"), [[0x65]])
        self.assertEqual(parse_keys("A"), [[0x41]])
        self.assertEqual(parse_keys("7"), [[0x37]])

    def test_spaces_around_plus_and_a_plus_key(self) -> None:
        self.assertEqual(parse_keys("ctrl + s"), [[0x11, 0x53]])
        self.assertEqual(parse_keys("ctrl++"), [[0x11, 0xBB]])
        self.assertEqual(parse_keys("Down Down Return"), [[0x28], [0x28], [0x0D]])

    def test_refusals_word_for_word(self) -> None:
        with self.assertRaises(HandsError) as ctx:
            parse_keys("hyper")
        self.assertEqual(str(ctx.exception), '"hyper" is not a key I know. Use names like ctrl, shift, alt, win, Return, '
                                             'Escape, Tab, Up, F5, or a single letter.')
        with self.assertRaises(HandsError) as ctx:
            parse_keys("   ")
        self.assertEqual(str(ctx.exception), "No key was given.")
        with self.assertRaises(HandsError) as ctx:
            parse_keys("a+b+c+d+e+f+g")
        self.assertEqual(str(ctx.exception), '"a+b+c+d+e+f+g" is not a key press.')
        with self.assertRaises(HandsError) as ctx:
            parse_keys(" ".join(["a"] * 41))
        self.assertEqual(str(ctx.exception), "That is 41 key presses in one call; send at most 40.")
        self.assertEqual(len(parse_keys(" ".join(["a"] * 40))), 40)

    def test_modifier_keys(self) -> None:
        self.assertEqual(modifier_keys(""), [])
        self.assertEqual(modifier_keys("ctrl+shift"), [0x11, 0x10])
        with self.assertRaises(HandsError) as ctx:
            modifier_keys("shift+a")
        self.assertEqual(str(ctx.exception), "Only ctrl, shift, alt or win can be held during a click.")


class LatchTests(unittest.TestCase):
    def tearDown(self) -> None:
        hands.release_stop()

    def test_latch_holds_every_pair_of_hands_until_released(self) -> None:
        self.assertFalse(hands.stop_latched())
        h, desk = make()
        hands.latch_stop()
        self.assertTrue(hands.stop_latched())
        h.resume()
        with self.assertRaises(HandsStopped) as ctx:
            h.move(1, 1)
        self.assertEqual(str(ctx.exception), "Stopped.")
        later, _ = make()   # hands made after the stop refuse too
        with self.assertRaises(HandsStopped):
            later.click(5, 5)
        self.assertEqual(desk.calls, [])
        self.assertTrue(hands.release_stop())
        self.assertFalse(hands.release_stop())
        h.move(1, 1)
        self.assertEqual(desk.calls, [("move", 1, 1)])

    def test_cancel_then_resume(self) -> None:
        h, desk = make()
        h.cancel()
        self.assertTrue(h._cancel.is_set())
        with self.assertRaises(HandsStopped):
            h.press([[0x41]])
        h.resume()
        h.press([[0x41]])
        self.assertIn(("key", 0x41, True), desk.calls)

    def test_looking_still_works_while_latched(self) -> None:
        h, _desk = make()
        hands.latch_stop()
        shot = h.capture(960)
        self.assertEqual((shot.width, shot.height), (960, 540))


class SyntheticInputMarkTests(unittest.TestCase):
    """R5: the app refuses an Approve made during or right after hands input, so every sender marks the time."""

    def setUp(self) -> None:
        self._before = hands._input_at
        hands._input_at = None
        self._clock = [1000.0]
        self._patch = mock.patch.object(hands.time, "monotonic", lambda: self._clock[0])
        self._patch.start()

    def tearDown(self) -> None:
        self._patch.stop()
        hands._input_at = self._before

    def test_never_used_hands_have_no_age_and_looking_leaves_no_mark(self) -> None:
        h, _desk = make()
        self.assertIsNone(hands.synthetic_input_age_ms())
        h.capture(960)
        h.cursor()
        h.screens()
        h.foreground()
        self.assertIsNone(hands.synthetic_input_age_ms(), "pictures and reads are not input")

    def test_every_kind_of_input_marks_the_time(self) -> None:
        actions = {
            "move": lambda h: h.move(3, 4),
            "click": lambda h: h.click(3, 4),
            "drag": lambda h: h.drag((1, 1), (9, 9)),
            "scroll": lambda h: h.scroll("down", 2),
            "press": lambda h: h.press([[0x0D]]),          # Enter: the key that answers Approve
            "type": lambda h: h.type_text("ok"),
            "insert": lambda h: h.type_text("\u0986"),     # not keyable: inserted as a run
            "ready": lambda h: h.ready(),                  # input sent outside these hands
        }
        for name, act in actions.items():
            with self.subTest(name):
                hands._input_at = None
                self._clock[0] += 50
                h, _desk = make()
                act(h)
                self.assertEqual(hands.synthetic_input_age_ms(), 0)
                self._clock[0] += 1.25
                self.assertEqual(hands.synthetic_input_age_ms(), 1250)

    def test_the_mark_is_set_before_the_input_goes_out_and_again_after(self) -> None:
        seen = []
        desk = FakeDesk()

        def slow_button(name, down):
            seen.append(hands.synthetic_input_age_ms())   # already marked when the desk is called
            self._clock[0] += 3.0                         # the desk took its time

        desk.button = slow_button
        h, _ = make(desk)
        h.click(3, 4)
        self.assertEqual(seen, [0, 0])
        self.assertEqual(hands.synthetic_input_age_ms(), 0, "marked again once the input was out")

    def test_a_failed_send_still_counts_and_a_refused_action_does_not(self) -> None:
        desk = FakeDesk()
        desk.fail_key = 0x41
        h, _ = make(desk)
        with self.assertRaises(HandsError):
            h.press([[0x41]])
        self.assertEqual(hands.synthetic_input_age_ms(), 0, "it may have reached the desktop")
        hands._input_at = None
        hands.latch_stop()
        try:
            with self.assertRaises(HandsStopped):
                h.click(1, 1)
        finally:
            hands.release_stop()
        self.assertIsNone(hands.synthetic_input_age_ms(), "nothing was sent")

    def test_one_mark_for_every_pair_of_hands(self) -> None:
        first, _ = make()
        second, _ = make()
        first.click(1, 1)
        self._clock[0] += 10
        self.assertEqual(hands.synthetic_input_age_ms(), 10000)
        second.press([[0x20]])
        self.assertEqual(hands.synthetic_input_age_ms(), 0)


class DeskHandsTests(unittest.TestCase):
    def test_available_and_readers_come_from_the_desk(self) -> None:
        h, desk = make()
        self.assertTrue(h.available)
        self.assertIs(h.reads, desk)
        self.assertEqual(h.foreground(), "front")
        self.assertEqual(h.own_rects(), [])
        self.assertIsNone(h.field_check())
        self.assertIsNone(h.field_value())
        self.assertIsNone(h.focused_place())
        self.assertEqual(h._held_modifiers(), "")
        self.assertEqual(h._front(), 0)

    def test_a_desk_that_reads_held_keys_gets_the_modifier_guard(self) -> None:
        """Owner finding: the held-Ctrl guard existed only on Windows. A desk that can read key state says so."""
        desk = FakeDesk()
        desk.held = "Ctrl"
        desk.held_modifiers = lambda ours=(): desk.held
        h, _ = make(desk)
        self.assertEqual(h._held_modifiers(), "Ctrl")
        with self.assertRaises(HandsError):
            h.type_text("w")
        with self.assertRaises(HandsError):
            h.press([["w"]])
        self.assertFalse([c for c in desk.calls if c[0] in ("char", "key")], "nothing was typed while Ctrl was held")
        desk.held = ""
        h.type_text("w")
        self.assertIn(("char", "w"), desk.calls)

    def test_a_modifier_going_down_mid_typing_on_a_desk_cuts_the_typing(self) -> None:
        desk = FakeDesk()
        reads = iter(["", "", "Ctrl"])  # the start guard reads twice, then the first burst
        desk.held_modifiers = lambda ours=(): next(reads, "Ctrl")
        h, _ = make(desk)
        with self.assertRaises(TypingCut):
            h.type_text("w" * (hands._DESK_BURST_CHARS * 3))
        typed = [c for c in desk.calls if c[0] == "char"]
        self.assertEqual(len(typed), hands._DESK_BURST_CHARS)

    def test_a_desk_whose_key_read_fails_types_as_before(self) -> None:
        desk = FakeDesk()

        def broken(ours=()):
            raise OSError("no key state here")

        desk.held_modifiers = broken
        h, _ = make(desk)
        self.assertEqual(h._held_modifiers(), "")
        h.type_text("w")
        self.assertIn(("char", "w"), desk.calls)

    def test_configure_sets_the_style(self) -> None:
        h, _ = make()
        style = InputStyle(one_by_one=True, gap_secs=0.02, modifier_guard=False, window_lock=False)
        h.configure(style)
        self.assertIs(h.style, style)

    def test_click_moves_then_presses_count_times_capped_at_three(self) -> None:
        h, desk = make()
        h.click(10, 20, "right", 9)
        self.assertEqual(desk.calls[0], ("move", 10, 20))
        presses = [c for c in desk.calls if c[0] == "button"]
        self.assertEqual(presses, [("button", "right", True), ("button", "right", False)] * 3)
        self.assertEqual(h._left_at, (10, 20))

    def test_unknown_button(self) -> None:
        h, desk = make()
        with self.assertRaises(HandsError) as ctx:
            h.click(1, 1, "thumb")
        self.assertEqual(str(ctx.exception), "Unknown mouse button 'thumb'.")
        self.assertEqual(desk.calls, [])

    def test_click_with_modifiers_releases_them_in_reverse(self) -> None:
        h, desk = make()
        h.click(1, 1, "left", 1, [0x11, 0x10])
        keys = [c for c in desk.calls if c[0] == "key"]
        self.assertEqual(keys, [("key", 0x11, True), ("key", 0x10, True), ("key", 0x10, False), ("key", 0x11, False)])

    def test_scroll_limits_and_direction(self) -> None:
        h, desk = make()
        h.scroll("down", 500)
        self.assertEqual(sum(1 for c in desk.calls if c[0] == "wheel"), hands.MAX_SCROLL)
        desk.calls.clear()
        h.scroll("left", 0, at=(5, 6))
        self.assertEqual(desk.calls, [("move", 5, 6), ("wheel", "left")])
        with self.assertRaises(HandsError) as ctx:
            h.scroll("sideways", 1)
        self.assertEqual(str(ctx.exception), "Unknown scroll direction 'sideways'.")

    def test_drag_walks_and_always_lets_go(self) -> None:
        h, desk = make()
        h.drag((0, 0), (140, 70))
        moves = [c for c in desk.calls if c[0] == "move"]
        self.assertEqual(moves[0], ("move", 0, 0))
        self.assertEqual(moves[-1], ("move", 140, 70))
        self.assertEqual(len(moves), 15)
        self.assertEqual([c for c in desk.calls if c[0] == "button"], [("button", "left", True), ("button", "left", False)])

    def test_type_text_keys_ascii_and_inserts_other_runs(self) -> None:
        h, desk = make()
        h.type_text("ab\r\nনমস্কার!")
        self.assertEqual(desk.calls[:3], [("char", "a"), ("char", "b"), ("char", "\n")])
        self.assertIn(("insert", "নমস্কার"), desk.calls)
        self.assertEqual(desk.calls[-1], ("char", "!"))

    def test_type_text_limit(self) -> None:
        h, desk = make()
        with self.assertRaises(HandsError) as ctx:
            h.type_text("x" * 8001)
        self.assertEqual(str(ctx.exception), "That is 8001 characters; type at most 8000 at a time, or write a file instead.")
        self.assertEqual(desk.calls, [])

    def test_press_order_and_repeat_cap(self) -> None:
        h, desk = make()
        h.press([[0x11, 0x53]])
        self.assertEqual(desk.calls, [("key", 0x11, True), ("key", 0x53, True), ("key", 0x53, False), ("key", 0x11, False)])
        desk.calls.clear()
        h.press([[0x41]], repeat=1000)
        self.assertEqual(sum(1 for c in desk.calls if c == ("key", 0x41, True)), hands.MAX_KEY_REPEAT)

    def test_a_failing_key_still_releases_what_was_held(self) -> None:
        h, desk = make()
        desk.fail_key = 0x53
        with self.assertRaises(HandsError) as ctx:
            h.press([[0x11, 0x53]])
        self.assertEqual(str(ctx.exception), "key refused")
        self.assertEqual(desk.calls, [("key", 0x11, True), ("key", 0x11, False)])

    def test_desk_failure_without_words(self) -> None:
        h, _ = make()

        def boom(*_a):
            raise RuntimeError("")

        with self.assertRaises(HandsError) as ctx:
            h._call(boom)
        self.assertEqual(str(ctx.exception), "The desktop refused it.")

    def test_wait_is_capped_and_never_negative(self) -> None:
        h, _ = make()
        seen: list[float] = []
        h._pause = seen.append
        h.wait(500)
        h.wait(-3)
        self.assertEqual(seen, [30.0, 0.0])


class PointerTests(unittest.TestCase):
    def test_wayland_never_reports_a_moved_pointer_or_a_corner(self) -> None:
        h, desk = make(FakeDesk(reads_pointer=False))
        h.move(10, 10)
        desk.pos = (1919, 1079)
        self.assertFalse(h.user_moved())
        self.assertFalse(h.thrown_to_corner())

    def test_moved_threshold_scales_with_the_screen(self) -> None:
        h, desk = make(FakeDesk(reads_pointer=True))
        h.move(500, 500)
        desk.pos = (559, 500)        # 59 px: under 1920 * 0.031
        self.assertFalse(h.user_moved())
        desk.pos = (560, 500)
        self.assertTrue(h.user_moved())
        with self.assertRaises(UserTookMouse):
            h.ready()
        h.forget_cursor()
        self.assertFalse(h.user_moved())
        h.ready()

    def test_ready_honours_the_stop(self) -> None:
        h, _ = make(FakeDesk(reads_pointer=True))
        h.cancel()
        with self.assertRaises(HandsStopped):
            h.ready()

    def test_thrown_into_a_corner(self) -> None:
        h, desk = make(FakeDesk(reads_pointer=True))
        h.move(500, 500)
        desk.pos = (0, 0)
        self.assertTrue(h.thrown_to_corner())
        h.move(0, 0)                 # the hands' own move there does not count
        self.assertFalse(h.thrown_to_corner())


class PictureTests(unittest.TestCase):
    def test_capture_scales_and_carries_region_and_hidden(self) -> None:
        h, desk = make()
        desk.hidden = 2
        shot = h.capture(960)
        self.assertEqual((shot.width, shot.height, shot.region, shot.hidden), (960, 540, (0, 0, 1920, 1080), 2))
        self.assertEqual(shot.data[:2], b"\xff\xd8")   # a JPEG
        self.assertEqual(desk.calls[-1], ("grab", (0, 0, 1920, 1080)))

    def test_capture_of_a_region(self) -> None:
        h, desk = make()
        shot = h.capture(1366, region=(100, 100, 200, 100))
        self.assertEqual((shot.width, shot.height, shot.region), (200, 100, (100, 100, 200, 100)))

    def test_grab_then_shot_of_then_whole_of(self) -> None:
        h, _ = make()
        grab = h.grab()
        self.assertIsInstance(grab, Grab)
        self.assertEqual(grab.area, (0, 0, 1920, 1080))
        shot = h.shot_of(grab, 960, keep=True)
        self.assertEqual((shot.width, shot.height), (960, 540))
        self.assertIsNotNone(shot.picture)
        self.assertIsNone(shot.part)
        self.assertIs(h.whole_of(shot), shot)    # not a part: unchanged
        plain = h.shot_of(grab, 960)
        self.assertIsNone(plain.picture)

    def test_zoom_enlarges_at_most_three_times_and_refuses_tiny_boxes(self) -> None:
        h, _ = make()
        shot = h.zoom((0, 0, 100, 50), 1366)
        self.assertEqual((shot.width, shot.height, shot.region), (300, 150, (0, 0, 100, 50)))
        with self.assertRaises(HandsError) as ctx:
            h.zoom((0, 0, 7, 100), 1366)
        self.assertEqual(str(ctx.exception), "That region is too small to zoom into. Give two opposite corners of the area.")


if __name__ == "__main__":
    unittest.main()

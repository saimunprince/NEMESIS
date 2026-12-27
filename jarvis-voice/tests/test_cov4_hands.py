"""hands.py: the screen hands' mouse, keyboard and pictures, with Windows faked.

`hands._user32` is replaced by a recorder for every test that would send input, so no key is
pressed, the real pointer never moves and nothing is clicked. Pictures come from a fake
ImageGrab (a plain in-memory image), never from the real screen. Waits are recorded, not slept.
"""

from __future__ import annotations

import asyncio
import ctypes
import io
import threading
import unittest
from unittest import mock

from jarvis_voice import desktop, hands
from jarvis_voice.desktop import Screen

WINDOWS_ONLY = "the hands send Windows input structures"


class FakeUser32:
    """Stands in for user32: records SendInput batches and cursor moves, never touches the PC."""

    def __init__(self, cursor=(5, 5), accept=True) -> None:
        self.cursor = cursor
        self.accept = accept
        self.sent: list[tuple] = []
        self.set_pos: list[tuple[int, int]] = []
        self.metrics = {76: -1920, 77: 0, 78: 3840, 79: 1080}

    def SendInput(self, count, batch, size):  # noqa: N802 — Windows' name
        assert size == ctypes.sizeof(hands._Input)
        for item in batch:
            if item.type == hands._INPUT_MOUSE:
                self.sent.append(("mouse", item.mi.dwFlags, item.mi.dx, item.mi.dy, item.mi.mouseData))
            else:
                self.sent.append(("key", item.ki.wVk, item.ki.wScan, item.ki.dwFlags))
        return count if self.accept else 0

    def GetCursorPos(self, ref):  # noqa: N802
        ref._obj.x, ref._obj.y = self.cursor
        return 1

    def SetCursorPos(self, x, y):  # noqa: N802
        self.set_pos.append((x, y))
        self.cursor = (x, y)
        return 1

    def GetSystemMetrics(self, index):  # noqa: N802
        return self.metrics[index]

    def MapVirtualKeyW(self, code, kind):  # noqa: N802
        return code + 1000

    # Freefall audit F2: the keys the user holds and the window in front (both read, never changed).
    held: frozenset = frozenset()
    front = 100

    def GetAsyncKeyState(self, code):  # noqa: N802
        return -32768 if code in self.held else 0   # the high bit: down right now

    def GetForegroundWindow(self):  # noqa: N802
        return self.front


class FollowingUser32(FakeUser32):
    """The pointer goes where the absolute move sends it (so no SetCursorPos is needed)."""

    def SendInput(self, count, batch, size):  # noqa: N802
        out = super().SendInput(count, batch, size)
        for item in batch:
            if item.type == hands._INPUT_MOUSE and item.mi.dwFlags & hands._ABSOLUTE:
                self.cursor = self.target
        return out


def keys(fake: FakeUser32) -> list[tuple[int, bool]]:
    """(virtual key, released?) for each keyboard input sent."""
    return [(entry[1], bool(entry[3] & hands._KEY_UP)) for entry in fake.sent if entry[0] == "key" and entry[1]]


def mouse_flags(fake: FakeUser32) -> list[int]:
    return [entry[1] for entry in fake.sent if entry[0] == "mouse"]


class PureHelpers(unittest.TestCase):
    def test_fit_size_snaps_to_a_multiple(self) -> None:
        self.assertEqual(hands.fit_size(1920, 1080, 1280, multiple=28), (1288, 728))
        self.assertEqual(hands.fit_size(10, 10, 1000, multiple=28), (28, 28))  # never below one step
        self.assertEqual(hands.fit_size(800, 600, 1280), (800, 600))  # never made bigger

    def test_parse_keys(self) -> None:
        self.assertEqual(hands.parse_keys("ctrl+s"), [[0x11, 0x53]])
        self.assertEqual(hands.parse_keys("ctrl + shift + Escape"), [[0x11, 0x10, 0x1B]])
        self.assertEqual(hands.parse_keys("Down Down Return"), [[0x28], [0x28], [0x0D]])
        self.assertEqual(hands.parse_keys("ctrl++"), [[0x11, 0xBB]])  # the plus key itself
        self.assertEqual(hands.parse_keys("F5 kp_3 Page_Down"), [[0x74], [0x63], [0x22]])

    def test_parse_keys_refusals(self) -> None:
        cases = {
            "ctrl+banana": "not a key I know",
            "a+b+c+d+e+f+g": "is not a key press",
            "   ": "No key was given",
            " ".join(["a"] * (hands.MAX_CHORDS + 1)): f"at most {hands.MAX_CHORDS}",
        }
        for text, words in cases.items():
            with self.subTest(text=text[:20]):
                with self.assertRaises(hands.HandsError) as caught:
                    hands.parse_keys(text)
                self.assertIn(words, str(caught.exception))

    def test_modifier_keys(self) -> None:
        self.assertEqual(hands.modifier_keys(""), [])
        self.assertEqual(hands.modifier_keys(None), [])
        self.assertEqual(hands.modifier_keys("ctrl+shift"), [0x11, 0x10])
        with self.assertRaises(hands.HandsError):
            hands.modifier_keys("ctrl+a")

    def test_one_pair_of_hands_for_every_session(self) -> None:
        saved = hands._shared
        self.addCleanup(setattr, hands, "_shared", saved)
        hands._shared = None
        first = hands.shared_hands()
        self.assertIs(hands.shared_hands(), first)
        first._pool.shutdown(wait=False)


@unittest.skipUnless(hands.IS_WINDOWS, WINDOWS_ONLY)
class _Faked(unittest.TestCase):
    def setUp(self) -> None:
        self.user32 = self.make_user32()
        patcher = mock.patch.object(hands, "_user32", self.user32)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.hands = hands.Hands()
        self.addCleanup(self.hands._pool.shutdown, False)
        self.pauses: list[float] = []
        self.hands._pause = self.pauses.append  # recorded, not slept

    def make_user32(self) -> FakeUser32:
        return FakeUser32()


class SendingInput(_Faked):
    def test_send_input_marks_the_time_before_and_after(self) -> None:
        """R5: the app asks how long ago the hands sent input before it takes an Approve."""
        before = hands._input_at
        hands._input_at = None
        seen = []
        real = self.user32.SendInput

        def watched(count, batch, size):
            seen.append(hands.synthetic_input_age_ms())
            return real(count, batch, size)

        self.user32.SendInput = watched
        try:
            self.assertIsNone(hands.synthetic_input_age_ms())
            hands._send(hands._key(0x0D), hands._key(0x0D, up=True))
            self.assertEqual(len(seen), 1)
            self.assertIsNotNone(seen[0], "marked before SendInput is called")
            self.assertIsNotNone(hands.synthetic_input_age_ms())
            hands._input_at = None
            self.user32.accept = False
            with self.assertRaises(hands.HandsError):
                hands._send(hands._key(0x41))
            self.assertIsNotNone(hands.synthetic_input_age_ms(), "a refused batch is still an attempt")
        finally:
            hands._input_at = before

    def test_a_refused_batch_is_an_error(self) -> None:
        self.user32.accept = False
        with self.assertRaises(hands.HandsError) as caught:
            hands._send(hands._key(0x41))
        self.assertIn("did not accept", str(caught.exception))

    def test_key_flags_and_scan_codes(self) -> None:
        hands._send(hands._key(0x41), hands._key(0x25, up=True), hands._unicode(0x0627))
        self.assertEqual(self.user32.sent[0], ("key", 0x41, 0x41 + 1000, 0))
        self.assertEqual(self.user32.sent[1], ("key", 0x25, 0x25 + 1000, hands._KEY_EXTENDED | hands._KEY_UP))
        self.assertEqual(self.user32.sent[2], ("key", 0, 0x0627, hands._KEY_UNICODE))

    def test_wheel_data_is_sent_as_an_unsigned_word(self) -> None:
        hands._send(hands._mouse(hands._WHEEL, data=-120))
        self.assertEqual(self.user32.sent[0][4], (-120) & 0xFFFFFFFF)


class Mouse(_Faked):
    def test_virtual_desktop_and_cursor(self) -> None:
        self.assertEqual(self.hands._virtual(), (-1920, 0, 3840, 1080))
        self.user32.metrics[78] = 0  # a broken reading never divides by zero
        self.assertEqual(self.hands._virtual()[2], 1)
        self.user32.cursor = (-100, 40)
        self.assertEqual(self.hands.cursor(), (-100, 40))

    def test_move_goes_through_input_then_settles_on_the_pixel(self) -> None:
        self.hands.move(-500, 300)
        flags = mouse_flags(self.user32)
        self.assertEqual(flags, [hands._MOVE | hands._ABSOLUTE | hands._VIRTUALDESK])
        dx, dy = self.user32.sent[0][2:4]
        self.assertEqual((dx, dy), hands.absolute_input(-500, 300, (-1920, 0, 3840, 1080)))
        self.assertEqual(self.user32.set_pos, [(-500, 300)])  # the fake pointer did not follow: put it there
        self.assertEqual(self.hands._left_at, (-500, 300))

    def test_click_with_modifiers_presses_and_releases_in_order(self) -> None:
        self.hands.click(10, 20, button="right", count=5, modifiers=[0x11, 0x10])
        down, up = hands._BUTTONS["right"]
        self.assertEqual(mouse_flags(self.user32)[1:], [down, up] * 3)  # a click is at most a triple click
        self.assertEqual(keys(self.user32), [(0x11, False), (0x10, False), (0x10, True), (0x11, True)])
        self.assertIn(0.06, self.pauses)

    def test_a_failing_action_still_releases_the_held_keys(self) -> None:
        calls = {"n": 0}
        real_send = hands._send

        def send(*inputs):
            calls["n"] += 1
            if inputs[0].type == hands._INPUT_MOUSE and inputs[0].mi.dwFlags == hands._BUTTONS["left"][0]:
                raise hands.HandsError("blocked")
            if inputs[0].type == hands._INPUT_KEYBOARD and inputs[0].ki.dwFlags & hands._KEY_UP and inputs[0].ki.wVk == 0x10:
                raise hands.HandsError("release refused")  # one release fails: the next is still sent
            return real_send(*inputs)

        with mock.patch.object(hands, "_send", send):
            with self.assertRaises(hands.HandsError) as caught:
                self.hands.click(1, 1, modifiers=[0x11, 0x10])
        self.assertEqual(str(caught.exception), "blocked")
        self.assertIn((0x11, True), keys(self.user32))

    def test_drag_walks_the_pointer_and_always_lets_go(self) -> None:
        self.hands.drag((0, 0), (140, 70), modifiers=[0x12])
        flags = mouse_flags(self.user32)
        down, up = hands._BUTTONS["left"]
        moves = [entry for entry in self.user32.sent if entry[0] == "mouse" and entry[1] & hands._ABSOLUTE]
        self.assertEqual(len(moves), 15)  # the start + 14 steps
        self.assertEqual(flags.count(down), 1)
        self.assertEqual(flags[-1], up)
        self.assertEqual(self.hands._left_at, (140, 70))
        self.assertEqual(keys(self.user32), [(0x12, False), (0x12, True)])
        # Stopped mid-drag: the button still comes up.
        self.user32.sent.clear()

        def stop(seconds):
            if seconds == 0.02:
                raise hands.HandsStopped("Stopped.")

        self.hands._pause = stop
        with self.assertRaises(hands.HandsStopped):
            self.hands.drag((0, 0), (10, 10))
        self.assertEqual(mouse_flags(self.user32)[-1], up)

    def test_scroll_at_a_point_or_where_the_pointer_is(self) -> None:
        self.hands.scroll("down", 99, at=(30, 40))
        wheel = [entry for entry in self.user32.sent if entry[0] == "mouse" and entry[1] == hands._WHEEL]
        self.assertEqual(len(wheel), hands.MAX_SCROLL)
        self.assertEqual(wheel[0][4], (-120) & 0xFFFFFFFF)
        self.user32.sent.clear()
        self.user32.cursor = (7, 8)
        self.hands.scroll("left", 0)
        hwheel = [entry for entry in self.user32.sent if entry[0] == "mouse"]
        self.assertEqual([(e[1], e[4]) for e in hwheel], [(hands._HWHEEL, (-120) & 0xFFFFFFFF)])
        self.assertEqual(self.hands._left_at, (7, 8))

    def test_user_moved(self) -> None:
        screens = [Screen(1, 0, 0, 1920, 1080, True)]
        with mock.patch.object(desktop, "read_screens", return_value=screens):
            self.assertFalse(self.hands.user_moved())  # nothing done yet
            self.hands._left_at = (100, 100)
            self.user32.cursor = (130, 100)
            self.assertFalse(self.hands.user_moved())  # 30 px: a shaky hand
            self.user32.cursor = (200, 100)
            self.assertTrue(self.hands.user_moved())
        with mock.patch.object(desktop, "read_screens", return_value=[]):
            self.user32.cursor = (150, 100)
            self.assertFalse(self.hands.user_moved())  # no screen known: 1920 wide is assumed (60 px)
            self.user32.cursor = (170, 100)
            self.assertTrue(self.hands.user_moved())

    def test_stop_and_resume(self) -> None:
        self.hands.cancel()
        for action in (lambda: self.hands.move(1, 1), lambda: self.hands.click(1, 1), lambda: self.hands.type_text("x"),
                       lambda: self.hands.press([[0x41]]), lambda: self.hands.scroll("up", 1), lambda: self.hands.drag((0, 0), (1, 1))):
            with self.assertRaises(hands.HandsStopped):
                action()
        self.assertEqual(self.user32.sent, [])
        self.hands.resume()
        self.hands.move(1, 1)
        self.assertEqual(len(self.user32.sent), 1)
        self.hands.forget_cursor()
        self.assertIsNone(self.hands._left_at)


class FollowingPointer(_Faked):
    def make_user32(self) -> FakeUser32:
        fake = FollowingUser32()
        fake.target = (50, 60)
        return fake

    def test_no_second_jump_when_the_pointer_already_arrived(self) -> None:
        self.hands.move(50, 60)
        self.assertEqual(self.user32.set_pos, [])
        self.assertEqual(self.hands._left_at, (50, 60))


class Keyboard(_Faked):
    def test_text_in_any_language_with_lines_and_tabs(self) -> None:
        self.user32.cursor = (9, 9)
        self.hands.type_text("a\r\nب\t😀")
        sent = self.user32.sent
        unicode_units = [e[2] for e in sent if e[0] == "key" and e[3] & hands._KEY_UNICODE and not e[3] & hands._KEY_UP]
        self.assertEqual(unicode_units, [ord("a"), 0x0628, 0xD83D, 0xDE00])  # the emoji is two UTF-16 units
        self.assertEqual(keys(self.user32), [(hands._VK_RETURN, False), (hands._VK_RETURN, True), (hands._VK_TAB, False), (hands._VK_TAB, True)])
        self.assertEqual(self.hands._left_at, (9, 9))

    def test_long_text_goes_in_bursts_and_has_a_limit(self) -> None:
        batches: list[int] = []
        real_send = hands._send
        with mock.patch.object(hands, "_send", lambda *inputs: (batches.append(len(inputs)), real_send(*inputs))):
            self.hands.type_text("x" * 30)
        self.assertEqual(batches, [24, 24, 12])  # 12 characters (down + up) a burst
        self.assertEqual(self.pauses.count(hands._TYPE_GAP_SECS), 3)
        with self.assertRaises(hands.HandsError) as caught:
            self.hands.type_text("y" * (hands.MAX_TYPE_CHARS + 1))
        self.assertIn("at most", str(caught.exception))

    def test_press_repeats_and_releases_in_reverse(self) -> None:
        self.hands.press([[0x11, 0x53]], repeat=2)
        self.assertEqual(keys(self.user32), [(0x11, False), (0x53, False), (0x53, True), (0x11, True)] * 2)
        self.user32.sent.clear()
        self.hands.press([[0x41]], repeat=10_000)
        self.assertEqual(len(keys(self.user32)), 2 * hands.MAX_KEY_REPEAT)

    def test_a_failing_key_still_releases_what_was_held(self) -> None:
        real_send = hands._send

        def send(*inputs):
            item = inputs[0]
            if item.ki.wVk == 0x53 and not item.ki.dwFlags & hands._KEY_UP:
                raise hands.HandsError("blocked")
            if item.ki.wVk == 0x11 and item.ki.dwFlags & hands._KEY_UP:
                raise hands.HandsError("release refused")
            return real_send(*inputs)

        with mock.patch.object(hands, "_send", send):
            with self.assertRaises(hands.HandsError) as caught:
                self.hands.press([[0x10, 0x11, 0x53]])
        self.assertEqual(str(caught.exception), "blocked")
        self.assertEqual(keys(self.user32), [(0x10, False), (0x11, False), (0x10, True)])

    def test_wait_is_capped(self) -> None:
        self.hands.wait(999)
        self.hands.wait(-3)
        self.assertEqual(self.pauses, [hands.MAX_WAIT_SECS, 0.0])


class Pausing(_Faked):
    """The real `_pause`: it hears Stop and a pointer thrown into a stuck corner."""

    def setUp(self) -> None:
        super().setUp()
        del self.hands._pause  # back to the class's own

    def test_a_short_pause_returns(self) -> None:
        self.hands.available = False
        self.hands._pause(0.01)

    def test_stop_ends_the_pause(self) -> None:
        self.hands.cancel()
        with self.assertRaises(hands.HandsStopped):
            self.hands._pause(5)

    def test_a_pointer_thrown_into_a_corner_ends_the_pause(self) -> None:
        screens = [Screen(1, 0, 0, 1920, 1080, True)]
        self.user32.cursor = (0, 0)
        with mock.patch.object(desktop, "read_screens", return_value=screens):
            with self.assertRaises(hands.UserTookMouse):
                self.hands._pause(5)

    def test_corners(self) -> None:
        screens = [Screen(1, 0, 0, 1920, 1080, True)]
        with mock.patch.object(desktop, "read_screens", return_value=screens) as read:
            self.user32.cursor = (1919, 1079)
            self.assertTrue(self.hands.thrown_to_corner())
            self.hands._left_at = (1919, 1079)  # the hands put it there themselves
            self.assertFalse(self.hands.thrown_to_corner())
            self.user32.cursor = (500, 500)
            self.assertFalse(self.hands.thrown_to_corner())
            self.assertEqual(read.call_count, 1)  # the corners are remembered for a second
        with mock.patch.object(desktop, "read_screens", return_value=[]):
            self.hands._corners_at = -10.0
            self.assertFalse(self.hands.thrown_to_corner())  # no screen: no corner
        self.hands.available = False
        self.assertFalse(self.hands.thrown_to_corner())


class _FakeGrab:
    """PIL.ImageGrab.grab: a plain grey image of the asked size."""

    def __init__(self) -> None:
        self.boxes: list[tuple] = []

    def __call__(self, bbox, all_screens=False):
        from PIL import Image

        assert all_screens
        self.boxes.append(bbox)
        return Image.new("RGB", (bbox[2] - bbox[0], bbox[3] - bbox[1]), (128, 128, 128))


class Pictures(_Faked):
    def setUp(self) -> None:
        super().setUp()
        from PIL import ImageGrab

        self.grab = _FakeGrab()
        for patcher in (
            mock.patch.object(ImageGrab, "grab", self.grab),
            mock.patch.object(desktop, "private_windows", return_value=[(-1900, 10, -1800, 110), (5000, 0, 5100, 10)]),
            mock.patch.object(desktop, "read_screens", return_value=[Screen(1, 0, 0, 1920, 1080, True), Screen(2, -1920, 0, 1920, 1080)]),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_capture_of_every_screen_blanks_private_windows(self) -> None:
        from PIL import Image

        shot = self.hands.capture(max_dim=1280, quality=70, multiple=28)
        self.assertEqual(self.grab.boxes, [(-1920, 0, 1920, 1080)])
        self.assertEqual(shot.region, (-1920, 0, 3840, 1080))
        self.assertEqual((shot.width, shot.height), (1288, 364))
        self.assertEqual(shot.hidden, 1)  # the second rect is off every screen
        self.assertEqual(shot.mime, "image/jpeg")
        image = Image.open(io.BytesIO(shot.data))
        self.assertEqual(image.size, (1288, 364))
        self.assertLess(image.getpixel((15, 15))[0], 20)  # inside the private window: black
        self.assertGreater(image.getpixel((200, 200))[0], 100)  # elsewhere: the screen as it was

    def test_capture_of_a_region_that_needs_no_resize(self) -> None:
        shot = self.hands.capture(max_dim=1280, region=(100, 100, 200, 100))
        self.assertEqual((shot.width, shot.height, shot.hidden), (200, 100, 0))
        self.assertEqual(self.grab.boxes[-1], (100, 100, 300, 200))
        self.assertTrue(shot.b64())

    def test_no_screen_is_an_error(self) -> None:
        with mock.patch.object(desktop, "read_screens", return_value=[]):
            with self.assertRaises(hands.HandsError):
                self.hands.capture(max_dim=1280)
            with self.assertRaises(hands.HandsError):
                self.hands.capture(max_dim=100, region=(0, 0, 0, 0))  # an empty region means every screen

    def test_zoom(self) -> None:
        shot = self.hands.zoom((10, 10, 110, 60), max_dim=1000)
        self.assertEqual((shot.width, shot.height), (300, 150))  # at most three times bigger
        self.assertEqual(shot.region, (10, 10, 100, 50))
        shot = self.hands.zoom((0, 0, 1000, 500), max_dim=500)
        self.assertEqual((shot.width, shot.height), (500, 250))
        with self.assertRaises(hands.HandsError) as caught:
            self.hands.zoom((0, 0, 5, 5), max_dim=500)
        self.assertIn("too small", str(caught.exception))


@unittest.skipUnless(hands.IS_WINDOWS, WINDOWS_ONLY)
class Threads(unittest.TestCase):
    def test_run_uses_the_hands_own_thread(self) -> None:
        with mock.patch.object(hands, "_thread_init", lambda: threading.current_thread().__setattr__("hands_init", True)):
            pair = hands.Hands()
        self.addCleanup(pair._pool.shutdown, False)

        def where(x, y=0):
            return threading.current_thread().name, getattr(threading.current_thread(), "hands_init", False), x + y

        name, ready, total = asyncio.run(pair.run(where, 2, y=3))
        self.assertTrue(name.startswith("jarvis-hands"))
        self.assertTrue(ready)
        self.assertEqual(total, 5)

    def test_thread_init_asks_for_real_pixels_and_survives_old_windows(self) -> None:
        calls = []
        fake = mock.MagicMock()
        fake.user32.SetThreadDpiAwarenessContext.side_effect = lambda value: calls.append(value.value)
        with mock.patch.object(hands.ctypes, "windll", fake):
            hands._thread_init()
        self.assertEqual(calls, [ctypes.c_void_p(-4).value])
        fake.user32.SetThreadDpiAwarenessContext.side_effect = AttributeError("old Windows")
        with mock.patch.object(hands.ctypes, "windll", fake):
            hands._thread_init()  # no error


if __name__ == "__main__":
    unittest.main()

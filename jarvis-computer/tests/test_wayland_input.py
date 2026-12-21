"""Wayland input adapter: pyautogui's calls become portal commands. No desktop needed: the session is a fake."""

import io
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import screen_link  # noqa: E402
import wayland_input  # noqa: E402
from _screen_helper import load as load_helper  # noqa: E402


class FakeSession:
    def __init__(self, size=(1920, 1080), fail=None):
        self.sent = []
        self._size = size
        self.started = 0
        self.fail = fail

    def start(self):
        if self.fail:
            raise wayland_input.PortalError(self.fail)
        self.started += 1

    def send(self, **cmd):
        self.sent.append(cmd)

    def size(self):
        return self._size

    def close(self):
        pass


class FakePyautogui:
    FAILSAFE = True

    class FailSafeException(Exception):
        pass

    @staticmethod
    def size():
        return (800, 600)


def gui(**kw):
    session = FakeSession(**kw)
    return wayland_input.PortalGui(FakePyautogui, session=session, sleep=lambda _s: None), session


class Keys(unittest.TestCase):
    def test_keysyms(self):
        self.assertEqual(wayland_input.keysym_for_key("enter"), 0xFF0D)
        self.assertEqual(wayland_input.keysym_for_key("ctrl"), 0xFFE3)
        self.assertEqual(wayland_input.keysym_for_key("win"), 0xFFEB)
        self.assertEqual(wayland_input.keysym_for_key("f5"), 0xFFC2)
        self.assertEqual(wayland_input.keysym_for_key("a"), ord("a"))
        self.assertIsNone(wayland_input.keysym_for_key("no-such-key"))
        self.assertEqual(wayland_input.keysym_for_char("A"), ord("A"))
        self.assertEqual(wayland_input.keysym_for_char("\n"), 0xFF0D)
        self.assertEqual(wayland_input.keysym_for_char("আ"), 0x01000000 + ord("আ"))

    def test_hotkey_presses_in_order_and_releases_in_reverse(self):
        g, s = gui()
        g.hotkey("ctrl", "shift", "t")
        syms = [(c["keysym"], c["down"]) for c in s.sent]
        self.assertEqual(syms, [(0xFFE3, True), (0xFFE1, True), (ord("t"), True), (ord("t"), False), (0xFFE1, False), (0xFFE3, False)])

    def test_hotkey_with_an_unknown_key_releases_what_it_held(self):
        g, s = gui()
        with self.assertRaises(ValueError):
            g.hotkey("ctrl", "no-such-key")
        self.assertEqual([(c["keysym"], c["down"]) for c in s.sent], [(0xFFE3, True), (0xFFE3, False)])

    def test_write_types_each_character_and_key_lists(self):
        g, s = gui()
        g.write("Hi\n")
        self.assertEqual([c["keysym"] for c in s.sent if c["down"]], [ord("H"), ord("i"), 0xFF0D])
        self.assertEqual(len(s.sent), 6)
        s.sent.clear()
        g.typewrite(["enter", "tab"])
        self.assertEqual([c["keysym"] for c in s.sent if c["down"]], [0xFF0D, 0xFF09])

    def test_press_repeats(self):
        g, s = gui()
        g.press("backspace", presses=3)
        self.assertEqual(len(s.sent), 6)


class Pointer(unittest.TestCase):
    def test_click_moves_then_presses_and_remembers_the_place(self):
        g, s = gui()
        g.click(100.4, 200.6, clicks=2, button="right")
        self.assertEqual(s.sent[0], {"op": "move", "x": 100, "y": 201})
        self.assertEqual([c["down"] for c in s.sent[1:]], [True, False, True, False])
        self.assertTrue(all(c["button"] == "right" for c in s.sent[1:]))
        self.assertEqual(g.position(), (100, 201))

    def test_position_before_any_move_is_the_middle(self):
        g, _ = gui()
        self.assertEqual(g.position(), (960, 540))
        self.assertEqual(g.size(), (1920, 1080))

    def test_size_falls_back_before_the_session_knows_it(self):
        g, _ = gui(size=(0, 0))
        self.assertEqual(g.size(), (800, 600))

    def test_scroll_directions(self):
        g, s = gui()
        g.vscroll(-3)
        g.hscroll(2)
        self.assertEqual(s.sent, [{"op": "scroll", "dx": 0, "dy": -3}, {"op": "scroll", "dx": 2, "dy": 0}])

    def test_drag_holds_the_button_across_the_move(self):
        g, s = gui()
        g.moveTo(10, 10)
        s.sent.clear()
        g.dragTo(110, 10, duration=0.2, button="left")
        ops = [c["op"] for c in s.sent]
        self.assertEqual((ops[0], ops[-1]), ("button", "button"))
        self.assertTrue(s.sent[0]["down"] and not s.sent[-1]["down"])
        self.assertGreater(ops.count("move"), 1)
        self.assertEqual(g.position(), (110, 10))

    def test_unknown_button_is_refused(self):
        g, _ = gui()
        with self.assertRaises(ValueError):
            g.click(1, 1, button="fourth")

    def test_other_names_come_from_pyautogui(self):
        g, _ = gui()
        self.assertIs(g.FailSafeException, FakePyautogui.FailSafeException)
        self.assertTrue(g.FAILSAFE)

    def test_a_refused_session_raises_its_reason(self):
        g, _ = gui(fail="remote control was not allowed")
        with self.assertRaisesRegex(wayland_input.PortalError, "not allowed"):
            g.ensure_ready()


class FakeProc:
    def __init__(self, lines):
        self.stdout = io.StringIO("".join(json.dumps(x) + "\n" for x in lines))
        self.stdin = io.StringIO()
        self.killed = False

    def poll(self):
        return None

    def wait(self, timeout=None):
        return 0

    def kill(self):
        self.killed = True


class Session(unittest.TestCase):
    def test_start_reads_the_streams_and_send_checks_each_answer(self):
        proc = FakeProc([{"ready": True, "streams": [{"node": 7, "x": 0, "y": 0, "width": 1920, "height": 1080}, {"node": 8, "x": 1920, "y": 0, "width": 1280, "height": 1024}]}, {"ok": True}, {"ok": False, "error": "nope"}])
        s = screen_link.ScreenLink(spawn=lambda: proc)
        s.start()
        self.assertEqual(s.size(), (3200, 1080))
        s.send(op="ping")
        with self.assertRaisesRegex(screen_link.ScreenLinkError, "nope"):
            s.send(op="move", x=1, y=2)
        self.assertEqual([json.loads(x)["op"] for x in proc.stdin.getvalue().splitlines()], ["ping", "move"])

    def test_the_portal_error_is_the_shared_sessions_error(self):
        self.assertIs(wayland_input.PortalError, screen_link.ScreenLinkError)

    def test_a_denied_session_gives_the_reason(self):
        s = screen_link.ScreenLink(spawn=lambda: FakeProc([{"ready": False, "error": "remote control was not allowed", "denied": True}]))
        with self.assertRaisesRegex(screen_link.ScreenLinkError, "not allowed"):
            s.start()

    def test_a_helper_that_dies_is_reported(self):
        s = screen_link.ScreenLink(spawn=lambda: FakeProc([]))
        with self.assertRaisesRegex(screen_link.ScreenLinkError, "stopped"):
            s.start()

    def test_token_file_is_private(self):
        import tempfile

        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "sub", "t.token")
            helper = load_helper()
            helper.write_token(path, "abc")
            self.assertEqual(helper.read_token(path), "abc")
            if os.name == "posix":
                self.assertEqual(os.stat(path).st_mode & 0o777, 0o600)
        self.assertEqual(helper.read_token(os.path.join(d, "gone")), "")


if __name__ == "__main__":
    unittest.main()

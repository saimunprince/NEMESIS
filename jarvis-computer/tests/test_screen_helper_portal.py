"""The one Wayland screen session's portal side (the engine's linux_screen_helper.py), on a stand-in desktop.

The computer sidecar's own RemoteDesktop helper (portal_input.py) is gone: the sidecar, the engine's
hands and the app's robot all use this helper's session (screen_link.py). These are its portal tests,
moved here from that helper's: no portal, no D-Bus, no pointer, no key: PyGObject is the fake in
tests/_fake_gi.py.

Run:
  computer-runtime\\venv\\Scripts\\python.exe -m unittest discover -s jarvis-computer/tests
"""

import io
import json
import os
import sys
import tempfile
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))

import threading  # noqa: E402

from _fake_gi import PORTAL_PATH, World, no_gi  # noqa: E402
from _screen_helper import load  # noqa: E402

helper = load()

SESSION = PORTAL_PATH + "/session/1_42/jarvis_s"
TWO_SCREENS = [(7, {"position": (0, 0), "size": (1920, 1080)}), (8, {"position": (1920, 0), "size": (1280, 1024)})]


def world(start=None, **answers):
    w = World()
    w.answers.update({
        "CreateSession": (0, {"session_handle": SESSION}),
        "SelectDevices": (0, {}),
        "SelectSources": (0, {}),
        "Start": start if start is not None else (0, {"devices": 3, "streams": TWO_SCREENS, "restore_token": "token-2"}),
    })
    w.answers.update(answers)
    return w


class OpeningTheSession(unittest.TestCase):
    def start(self, w, restore=""):
        with w.installed():
            portal = helper.Session()
            return portal, portal.start(restore)

    def test_keyboard_and_pointer_are_asked_for_and_the_screens_are_learned(self):
        w = world()
        portal, token = self.start(w)
        self.assertEqual(token, "token-2")
        self.assertEqual(portal.session, SESSION)
        self.assertEqual(portal.streams, [{"node": 7, "x": 0, "y": 0, "width": 1920, "height": 1080},
                                          {"node": 8, "x": 1920, "y": 0, "width": 1280, "height": 1024}])
        # "Get": which cursor modes the desktop offers (the pointer is left out of the picture when it can).
        self.assertEqual([c.method for c in w.calls], ["CreateSession", "SelectDevices", "Get", "SelectSources", "Start"])
        devices = w.named("SelectDevices")[0]
        self.assertEqual(devices.args[0], SESSION)
        self.assertEqual(devices.args[1]["types"], 3)                # keyboard | pointer
        self.assertEqual(devices.args[1]["persist_mode"], 2)         # until the user revokes it
        self.assertNotIn("restore_token", devices.args[1])
        sources = w.named("SelectSources")[0]
        self.assertEqual((sources.iface, sources.args[1]["types"], sources.args[1]["multiple"]),
                         ("org.freedesktop.portal.ScreenCast", 1, True))

    def test_a_kept_token_is_sent_so_the_desktop_does_not_ask_again(self):
        w = world()
        self.start(w, restore="token-1")
        self.assertEqual(w.named("SelectDevices")[0].args[1]["restore_token"], "token-1")

    def test_no_new_token_from_the_desktop(self):
        _, token = self.start(world(start=(0, {"devices": 3, "streams": TWO_SCREENS})))
        self.assertEqual(token, "")

    def test_the_user_says_no(self):
        with self.assertRaises(PermissionError) as cm:
            self.start(world(start=(1, {})))
        self.assertEqual(str(cm.exception), "the user did not allow screen control")

    def test_keyboard_only_is_not_enough(self):
        with self.assertRaises(PermissionError) as cm:
            self.start(world(start=(0, {"devices": 1, "streams": TWO_SCREENS})))
        self.assertEqual(str(cm.exception), "the desktop shared the screen but not the pointer and keyboard")
        with self.assertRaises(PermissionError):
            self.start(world(start=(0, {"streams": TWO_SCREENS})))

    def test_no_shared_screen_means_the_pointer_cannot_be_placed(self):
        with self.assertRaises(RuntimeError) as cm:
            self.start(world(start=(0, {"devices": 3, "streams": []})))
        self.assertIn("shared no screen", str(cm.exception))

    def test_a_failing_step_is_named(self):
        with self.assertRaises(RuntimeError) as cm:
            self.start(world(SelectSources=(2, {})))
        self.assertEqual(str(cm.exception), "SelectSources failed (code 2)")

    def test_a_silent_desktop_times_out_and_the_consent_gets_two_minutes(self):
        w = world(SelectDevices=None)
        with self.assertRaises(RuntimeError) as cm:
            self.start(w)
        self.assertEqual(str(cm.exception), "the desktop did not answer SelectDevices in time")
        self.assertEqual(w.now, 10000)
        w = world()
        w.answers["Start"] = None
        with self.assertRaises(RuntimeError) as cm:
            self.start(w)
        self.assertEqual(str(cm.exception), "the desktop did not answer Start in time")
        self.assertEqual(w.now, 120000)

    def test_a_stream_without_position_or_size(self):
        portal, _ = self.start(world(start=(0, {"devices": 2, "streams": [(5, {})]})))
        self.assertEqual(portal.streams, [{"node": 5, "x": 0, "y": 0, "width": 0, "height": 0}])

    def test_the_pointer_is_left_out_of_the_picture_when_the_desktop_can(self):
        w = world(Get=None)
        portal, _ = self.start(w)
        self.assertNotIn("cursor_mode", w.named("SelectSources")[0].args[1])   # an old portal: its default


class Input(unittest.TestCase):
    def setUp(self):
        self.w = world()
        with self.w.installed():
            self.portal = helper.Session()
            self.portal.start("")
        self.w.calls.clear()

    def last(self):
        call = self.w.calls[-1]
        self.assertEqual((call.path, call.iface, call.args[0], call.args[1]), (PORTAL_PATH, "org.freedesktop.portal.RemoteDesktop", SESSION, {}))
        return call.method, call.args[2:]

    def test_a_point_is_sent_relative_to_the_screen_it_is_on(self):
        self.portal.move(100, 200)
        self.assertEqual(self.last(), ("NotifyPointerMotionAbsolute", (7, 100.0, 200.0)))
        self.portal.move(2000, 500)
        self.assertEqual(self.last(), ("NotifyPointerMotionAbsolute", (8, 80.0, 500.0)))
        self.portal.move(1919.5, 0)
        self.assertEqual(self.last(), ("NotifyPointerMotionAbsolute", (7, 1919.0, 0.0)))     # kept inside the screen
        self.portal.move(1920, 1023)
        self.assertEqual(self.last(), ("NotifyPointerMotionAbsolute", (8, 0.0, 1023.0)))

    def test_a_point_on_no_screen_goes_to_the_nearest_edge_of_the_first(self):
        self.portal.move(-50, -50)
        self.assertEqual(self.last(), ("NotifyPointerMotionAbsolute", (7, 0.0, 0.0)))
        self.portal.move(9000, 9000)
        self.assertEqual(self.last(), ("NotifyPointerMotionAbsolute", (7, 1919.0, 1079.0)))
        self.portal.move(2000, 1050)               # under the smaller second screen: on neither
        self.assertEqual(self.last(), ("NotifyPointerMotionAbsolute", (7, 1919.0, 1050.0)))

    def test_buttons(self):
        self.portal.button("left", True)
        self.assertEqual(self.last(), ("NotifyPointerButton", (0x110, 1)))
        self.portal.button("left", False)
        self.assertEqual(self.last(), ("NotifyPointerButton", (0x110, 0)))
        self.portal.button("right", True)
        self.assertEqual(self.last(), ("NotifyPointerButton", (0x111, 1)))
        self.portal.button("middle", True)
        self.assertEqual(self.last(), ("NotifyPointerButton", (0x112, 1)))

    def test_an_unknown_button_sends_nothing(self):
        for name in ("fourth", "LEFT", "", "primary"):
            with self.assertRaises(ValueError):
                self.portal.button(name, True)
        self.assertEqual(self.w.calls, [])

    def test_scroll_up_is_a_negative_step_on_the_vertical_axis(self):
        self.portal.scroll(0, 3)
        self.assertEqual(self.last(), ("NotifyPointerAxisDiscrete", (0, -3)))
        self.portal.scroll(0, -2)
        self.assertEqual(self.last(), ("NotifyPointerAxisDiscrete", (0, 2)))
        self.portal.scroll(4, 0)
        self.assertEqual(self.last(), ("NotifyPointerAxisDiscrete", (1, 4)))
        self.w.calls.clear()
        self.portal.scroll(0, 0)
        self.assertEqual(self.w.calls, [])
        self.portal.scroll(1, 1)
        self.assertEqual([c.args[2:] for c in self.w.calls], [(0, -1), (1, 1)])

    def test_keys(self):
        self.portal.key(0xFF0D, True)
        self.assertEqual(self.last(), ("NotifyKeyboardKeysym", (0xFF0D, 1)))
        self.portal.key(0xFF0D, False)
        self.assertEqual(self.last(), ("NotifyKeyboardKeysym", (0xFF0D, 0)))

    def test_close_ends_the_session_once(self):
        self.portal.close()
        self.assertEqual([(c.path, c.iface, c.method) for c in self.w.calls], [(SESSION, "org.freedesktop.portal.Session", "Close")])
        self.assertEqual(self.portal.session, "")
        self.portal.close()
        self.assertEqual(len(self.w.calls), 1)

    def test_close_of_a_session_that_is_already_gone(self):
        self.w.answers["Close"] = RuntimeError("no such object")
        self.portal.close()                        # no error
        self.assertEqual(self.portal.session, "")

    def test_close_before_start_does_nothing(self):
        w = World()
        with w.installed():
            helper.Session().close()
        self.assertEqual(w.calls, [])


class WaitLoop:
    """The helper's own main loop, without GLib: it runs until the commands end."""

    def __init__(self):
        self._done = threading.Event()

    def run(self):
        self._done.wait(10)

    def quit(self):
        self._done.set()


class TheHelperProcess(unittest.TestCase):
    """serve(): one JSON command per line in, one answer per line out."""

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.token_file = os.path.join(self.dir.name, "state", "screen-hands.token")

    def serve(self, w, lines=(), gi=True):
        out = io.StringIO()
        stdin = io.StringIO("".join(line + "\n" for line in lines))
        with (w.installed() if gi else no_gi()), mock.patch.object(sys, "stdout", out), mock.patch.object(sys, "stdin", stdin), \
                mock.patch.object(helper, "_main_loop", lambda _glib: WaitLoop()):
            code = helper.serve(self.token_file, share=False)
        return code, [json.loads(line) for line in out.getvalue().splitlines()]

    def test_ready_then_one_answer_per_command(self):
        w = world()
        code, lines = self.serve(w, [
            '{"op": "move", "x": 2000, "y": 500}',
            '{"op": "button", "button": "left", "down": true}',
            '{"op": "button", "button": "left", "down": false}',
            '{"op": "scroll", "dy": -3}',
            '{"op": "key", "keysym": 97, "down": true}',
            '{"op": "ping"}',
            "",
        ])
        self.assertEqual(code, 0)
        self.assertEqual(lines[0]["ready"], True)
        self.assertEqual([s["node"] for s in lines[0]["streams"]], [7, 8])
        self.assertEqual(lines[0]["frames"], False)                    # no GStreamer in the stand-in
        self.assertEqual(lines[1:], [{"ok": True}] * 6)              # the blank line gets no answer
        sent = [(c.method, c.args[2:]) for c in w.calls if c.method.startswith("Notify")]
        self.assertEqual(sent, [
            ("NotifyPointerMotionAbsolute", (8, 80.0, 500.0)),
            ("NotifyPointerButton", (0x110, 1)),
            ("NotifyPointerButton", (0x110, 0)),
            ("NotifyPointerAxisDiscrete", (0, 3)),
            ("NotifyKeyboardKeysym", (97, 1)),
            ("NotifyKeyboardKeysym", (97, 0)),          # stdin ended with the key down: it is let go
        ])
        self.assertEqual(w.calls[-1].method, "Close")                # stdin ended: the session is closed

    def test_a_bad_command_is_answered_and_the_session_goes_on(self):
        w = world()
        code, lines = self.serve(w, [
            "not json",
            '{"op": "teleport"}',
            '{"op": "move", "x": 5}',
            '{"op": "button", "button": "fourth", "down": true}',
            '{"op": "key", "keysym": "enter", "down": true}',
            "[1, 2]",
            '{"op": "ping"}',
        ])
        self.assertEqual(code, 0)
        answers = lines[1:]
        self.assertEqual([a["ok"] for a in answers], [False] * 6 + [True])
        self.assertIn("unknown op 'teleport'", answers[1]["error"])
        self.assertIn("'y'", answers[2]["error"])
        self.assertIn("unknown button 'fourth'", answers[3]["error"])
        self.assertEqual([c.method for c in w.calls if c.method.startswith("Notify")], [])   # nothing was sent for them

    def test_a_long_error_is_cut(self):
        w = world()
        w.answers["NotifyKeyboardKeysym"] = RuntimeError("e" * 1000)
        _, lines = self.serve(w, ['{"op": "key", "keysym": 97, "down": true}'])
        self.assertEqual(len(lines[1]["error"]), 300)

    def test_the_restore_token_is_kept_for_next_time_and_used(self):
        w = world()
        self.serve(w)
        with open(self.token_file, encoding="utf-8") as handle:
            self.assertEqual(handle.read(), "token-2")
        self.assertNotIn("restore_token", w.named("SelectDevices")[0].args[1])
        w = world(start=(0, {"devices": 3, "streams": TWO_SCREENS}))    # no new token this time
        self.serve(w)
        self.assertEqual(w.named("SelectDevices")[0].args[1]["restore_token"], "token-2")
        with open(self.token_file, encoding="utf-8") as handle:
            self.assertEqual(handle.read(), "token-2")               # the old one is not wiped

    def test_a_refusal_is_marked_as_denied(self):
        code, lines = self.serve(world(start=(1, {})), ['{"op": "ping"}'])
        self.assertEqual(code, 1)
        self.assertEqual(lines, [{"ready": False, "error": "the user did not allow screen control", "denied": True, "no_pointer": False}])
        self.assertFalse(os.path.exists(self.token_file))

    def test_another_portal_failure_is_not_marked_as_denied(self):
        code, lines = self.serve(world(CreateSession=RuntimeError("No such interface RemoteDesktop")))
        self.assertEqual(code, 1)
        self.assertEqual(lines[0]["ready"], False)
        self.assertNotIn("denied", lines[0])
        self.assertIn("remote-control portal could not be used", lines[0]["error"])
        self.assertIn("No such interface RemoteDesktop", lines[0]["error"])

    def test_no_pygobject(self):
        code, lines = self.serve(World(), gi=False)
        self.assertEqual(code, 1)
        self.assertIn("PyGObject or the session bus is not available", lines[0]["error"])

    def test_main_needs_serve(self):
        err = io.StringIO()
        with mock.patch.object(sys, "stderr", err):
            self.assertEqual(helper.main([]), 2)
            self.assertEqual(helper.main(["--token-file", "x"]), 2)
        self.assertIn("usage: linux_screen_helper.py --serve", err.getvalue())

    def test_main_passes_the_token_file(self):
        seen = []
        with mock.patch.object(helper, "serve", lambda path, share=True: seen.append(path) or 0):
            self.assertEqual(helper.main(["--serve", "--token-file", self.token_file]), 0)
            self.assertEqual(helper.main(["--serve"]), 0)
            self.assertEqual(helper.main(["--serve", "--token-file"]), 0)
        self.assertEqual(seen, [self.token_file, helper.default_token_file(), helper.default_token_file()])


class TokenFile(unittest.TestCase):
    def test_default_place_follows_xdg_state_home(self):
        state = os.path.join(os.sep, "data", "state")
        with mock.patch.dict(os.environ, {"XDG_STATE_HOME": state}):
            self.assertEqual(helper.default_token_file(), os.path.join(state, "jarvis", "screen-hands.token"))
        env = {k: v for k, v in os.environ.items() if k != "XDG_STATE_HOME"}
        with mock.patch.dict(os.environ, env, clear=True):
            expected = os.path.join(os.path.expanduser("~"), ".local", "state", "jarvis", "screen-hands.token")
            self.assertEqual(helper.default_token_file(), expected)

    def test_a_token_that_cannot_be_written_is_not_an_error(self):
        with tempfile.TemporaryDirectory() as d:
            blocker = os.path.join(d, "file")
            with open(blocker, "w", encoding="utf-8") as handle:
                handle.write("x")
            # The parent "folder" is a file: nothing can be created under it.
            helper.write_token(os.path.join(blocker, "sub", "t.token"), "abc")
            self.assertEqual(helper.read_token(os.path.join(blocker, "sub", "t.token")), "")

    def test_surrounding_whitespace_is_not_part_of_the_token(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "t.token")
            with open(path, "w", encoding="utf-8") as handle:
                handle.write("  abc\n")
            self.assertEqual(helper.read_token(path), "abc")
            helper.write_token(path, "new")
            self.assertEqual(helper.read_token(path), "new")   # replaced, not appended


if __name__ == "__main__":
    unittest.main()

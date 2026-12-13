"""Wayland mouse and keyboard through the RemoteDesktop portal (portal_input.py), on a stand-in desktop.

No portal, no D-Bus, no pointer, no key: PyGObject is the fake in
tests/_fake_gi.py and the helper process is a recorder.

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

import portal_input  # noqa: E402
from _fake_gi import PORTAL_PATH, World, no_gi  # noqa: E402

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
            portal = portal_input._Portal()
            return portal, portal.start(restore)

    def test_keyboard_and_pointer_are_asked_for_and_the_screens_are_learned(self):
        w = world()
        portal, token = self.start(w)
        self.assertEqual(token, "token-2")
        self.assertEqual(portal.session, SESSION)
        self.assertEqual(portal.streams, [{"node": 7, "x": 0, "y": 0, "width": 1920, "height": 1080},
                                          {"node": 8, "x": 1920, "y": 0, "width": 1280, "height": 1024}])
        self.assertEqual([c.method for c in w.calls], ["CreateSession", "SelectDevices", "SelectSources", "Start"])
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
        self.assertEqual(str(cm.exception), "remote control was not allowed")

    def test_keyboard_only_is_not_enough(self):
        with self.assertRaises(PermissionError) as cm:
            self.start(world(start=(0, {"devices": 1, "streams": TWO_SCREENS})))
        self.assertEqual(str(cm.exception), "the desktop did not grant pointer control")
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


class Input(unittest.TestCase):
    def setUp(self):
        self.w = world()
        with self.w.installed():
            self.portal = portal_input._Portal()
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
            portal_input._Portal().close()
        self.assertEqual(w.calls, [])


class TheHelperProcess(unittest.TestCase):
    """serve(): one JSON command per line in, one answer per line out."""

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.token_file = os.path.join(self.dir.name, "state", "remote-desktop.token")

    def serve(self, w, lines=(), gi=True):
        out = io.StringIO()
        stdin = io.StringIO("".join(line + "\n" for line in lines))
        with (w.installed() if gi else no_gi()), mock.patch.object(sys, "stdout", out), mock.patch.object(sys, "stdin", stdin):
            code = portal_input.serve(self.token_file)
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
        self.assertEqual(lines[1:], [{"ok": True}] * 6)              # the blank line gets no answer
        sent = [(c.method, c.args[2:]) for c in w.calls if c.method.startswith("Notify")]
        self.assertEqual(sent, [
            ("NotifyPointerMotionAbsolute", (8, 80.0, 500.0)),
            ("NotifyPointerButton", (0x110, 1)),
            ("NotifyPointerButton", (0x110, 0)),
            ("NotifyPointerAxisDiscrete", (0, 3)),
            ("NotifyKeyboardKeysym", (97, 1)),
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
        self.assertEqual(lines, [{"ready": False, "error": "remote control was not allowed", "denied": True}])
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
            self.assertEqual(portal_input.main([]), 2)
            self.assertEqual(portal_input.main(["--token-file", "x"]), 2)
        self.assertIn("usage: portal_input.py --serve", err.getvalue())

    def test_main_passes_the_token_file(self):
        seen = []
        with mock.patch.object(portal_input, "serve", lambda path: seen.append(path) or 0):
            self.assertEqual(portal_input.main(["--serve", "--token-file", self.token_file]), 0)
            self.assertEqual(portal_input.main(["--serve"]), 0)
            self.assertEqual(portal_input.main(["--serve", "--token-file"]), 0)
        self.assertEqual(seen, [self.token_file, portal_input.default_token_file(), portal_input.default_token_file()])


class TokenFile(unittest.TestCase):
    def test_default_place_follows_xdg_state_home(self):
        state = os.path.join(os.sep, "data", "state")
        with mock.patch.dict(os.environ, {"XDG_STATE_HOME": state}):
            self.assertEqual(portal_input.default_token_file(), os.path.join(state, "jarvis", "remote-desktop.token"))
        env = {k: v for k, v in os.environ.items() if k != "XDG_STATE_HOME"}
        with mock.patch.dict(os.environ, env, clear=True):
            expected = os.path.join(os.path.expanduser("~"), ".local", "state", "jarvis", "remote-desktop.token")
            self.assertEqual(portal_input.default_token_file(), expected)

    def test_a_token_that_cannot_be_written_is_not_an_error(self):
        with tempfile.TemporaryDirectory() as d:
            blocker = os.path.join(d, "file")
            with open(blocker, "w", encoding="utf-8") as handle:
                handle.write("x")
            # The parent "folder" is a file: nothing can be created under it.
            portal_input._write_token(os.path.join(blocker, "sub", "t.token"), "abc")
            self.assertEqual(portal_input._read_token(os.path.join(blocker, "sub", "t.token")), "")

    def test_surrounding_whitespace_is_not_part_of_the_token(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "t.token")
            with open(path, "w", encoding="utf-8") as handle:
                handle.write("  abc\n")
            self.assertEqual(portal_input._read_token(path), "abc")
            portal_input._write_token(path, "new")
            self.assertEqual(portal_input._read_token(path), "new")   # replaced, not appended


class FakeProc:
    def __init__(self, lines, exited=None, broken_stdin=False, hangs=False):
        self.stdout = io.StringIO("".join((x if isinstance(x, str) else json.dumps(x)) + "\n" for x in lines))
        self.stdin = BrokenPipe() if broken_stdin else io.StringIO()
        self.exited = exited
        self.hangs = hangs
        self.waited = self.killed = 0

    def poll(self):
        return self.exited

    def wait(self, timeout=None):
        self.waited += 1
        if self.hangs:
            raise TimeoutError("still running")
        return 0

    def kill(self):
        self.killed += 1


class BrokenPipe:
    closed = False

    def write(self, _text):
        raise BrokenPipeError("helper is gone")

    def flush(self):
        pass

    def close(self):
        self.closed = True


READY = {"ready": True, "streams": [{"node": 7, "x": 0, "y": 0, "width": 1920, "height": 1080}]}


class Client(unittest.TestCase):
    def session(self, *procs):
        procs = list(procs)
        self.spawned = []

        def spawn():
            proc = procs.pop(0)
            if isinstance(proc, BaseException):
                raise proc
            self.spawned.append(proc)
            return proc

        return portal_input.PortalSession(spawn=spawn)

    def test_size_is_unknown_before_the_session_opens(self):
        self.assertEqual(self.session().size(), (0, 0))

    def test_first_command_opens_the_session(self):
        s = self.session(FakeProc([READY, {"ok": True}]))
        s.send(op="move", x=1, y=2)
        self.assertEqual(len(self.spawned), 1)
        self.assertEqual(s.size(), (1920, 1080))
        self.assertEqual(json.loads(self.spawned[0].stdin.getvalue()), {"op": "move", "x": 1, "y": 2})

    def test_starting_twice_keeps_the_one_helper(self):
        s = self.session(FakeProc([READY]))
        s.start()
        s.start()
        self.assertEqual(len(self.spawned), 1)

    def test_a_helper_that_has_exited_is_started_again(self):
        first, second = FakeProc([READY]), FakeProc([READY, {"ok": True}])
        s = self.session(first, second)
        s.start()
        first.exited = 1
        s.send(op="ping")
        self.assertEqual(len(self.spawned), 2)
        self.assertEqual(second.stdin.getvalue().strip(), '{"op": "ping"}')

    def test_a_helper_that_cannot_be_started(self):
        s = self.session(OSError("No such file or directory: '/usr/bin/python3'"))
        with self.assertRaises(portal_input.PortalError) as cm:
            s.start()
        self.assertIn("the input helper did not start", str(cm.exception))

    def test_an_unreadable_answer(self):
        s = self.session(FakeProc(["Gtk-WARNING: cannot open display"]))
        with self.assertRaises(portal_input.PortalError) as cm:
            s.start()
        self.assertEqual(str(cm.exception), "the input helper gave an unreadable answer")

    def test_a_refused_session_stops_the_helper_and_gives_the_reason(self):
        proc = FakeProc([{"ready": False, "error": "remote control was not allowed", "denied": True}])
        s = self.session(proc)
        with self.assertRaises(portal_input.PortalError) as cm:
            s.start()
        self.assertEqual(str(cm.exception), "remote control was not allowed")
        self.assertTrue(proc.stdin.closed)
        self.assertEqual((proc.waited, proc.killed), (1, 0))
        self.assertEqual(s.size(), (0, 0))

    def test_a_refusal_without_a_reason(self):
        s = self.session(FakeProc([{"ready": False}]))
        with self.assertRaises(portal_input.PortalError) as cm:
            s.start()
        self.assertEqual(str(cm.exception), "remote control is not available")

    def test_a_helper_that_died_between_commands(self):
        proc = FakeProc([READY], broken_stdin=True)
        s = self.session(proc)
        with self.assertRaises(portal_input.PortalError) as cm:
            s.send(op="ping")
        self.assertIn("the input helper stopped", str(cm.exception))
        self.assertIn("helper is gone", str(cm.exception))
        self.assertTrue(proc.stdin.closed)

    def test_a_command_the_helper_refuses_without_a_reason(self):
        s = self.session(FakeProc([READY, {"ok": False}]))
        with self.assertRaises(portal_input.PortalError) as cm:
            s.send(op="key", keysym=1, down=True)
        self.assertEqual(str(cm.exception), "the input was refused")

    def test_close_lets_the_helper_leave_and_kills_one_that_does_not(self):
        polite, stuck = FakeProc([READY]), FakeProc([READY], hangs=True)
        for proc in (polite, stuck):
            s = self.session(proc)
            s.start()
            s.close()
            self.assertTrue(proc.stdin.closed)
            s.close()                              # twice is fine
        self.assertEqual((polite.waited, polite.killed), (1, 0))
        self.assertEqual((stuck.waited, stuck.killed), (1, 1))

    def test_no_system_python_is_said_plainly(self):
        missing = os.path.join(tempfile.gettempdir(), "no-such-dir-for-jarvis-tests", "python3")
        s = portal_input.PortalSession(python=missing, token_file=os.path.join(tempfile.gettempdir(), "t.token"))
        with self.assertRaises(portal_input.PortalError) as cm:
            s.start()
        self.assertIn("not found", str(cm.exception))


if __name__ == "__main__":
    unittest.main()

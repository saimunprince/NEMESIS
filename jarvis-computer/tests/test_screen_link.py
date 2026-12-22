"""The sidecar's link to the one shared Wayland screen session (screen_link.py), with a stand-in helper.

No portal, no helper process: `spawn` gives a recorder that speaks the helper's line protocol.
Moved here from the old portal_input.py client's tests (the sidecar no longer opens its own session).
"""

import io
import json
import os
import sys
import tempfile
import unittest
from unittest import mock

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

import screen_link  # noqa: E402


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

        return screen_link.ScreenLink(spawn=spawn)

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
        with self.assertRaises(screen_link.ScreenLinkError) as cm:
            s.start()
        self.assertIn("the screen helper did not start", str(cm.exception))

    def test_an_unreadable_answer(self):
        s = self.session(FakeProc(["Gtk-WARNING: cannot open display"]))
        with self.assertRaises(screen_link.ScreenLinkError) as cm:
            s.start()
        self.assertEqual(str(cm.exception), "the screen helper gave an unreadable answer")

    def test_a_refused_session_stops_the_helper_and_gives_the_reason(self):
        proc = FakeProc([{"ready": False, "error": "the user did not allow screen control", "denied": True}])
        s = self.session(proc)
        with self.assertRaises(screen_link.ScreenLinkError) as cm:
            s.start()
        self.assertEqual(str(cm.exception), "the user did not allow screen control")
        self.assertTrue(proc.stdin.closed)
        self.assertEqual((proc.waited, proc.killed), (1, 0))
        self.assertEqual(s.size(), (0, 0))

    def test_a_refusal_without_a_reason(self):
        s = self.session(FakeProc([{"ready": False}]))
        with self.assertRaises(screen_link.ScreenLinkError) as cm:
            s.start()
        self.assertEqual(str(cm.exception), "screen control is not available")

    def test_a_helper_that_died_between_commands_is_started_once_more(self):
        dead, fresh = FakeProc([READY], broken_stdin=True), FakeProc([READY, {"ok": True}])
        s = self.session(dead, fresh)
        s.send(op="ping")                          # the owner left: the new helper joins or reopens the session
        self.assertTrue(dead.stdin.closed)
        self.assertEqual(fresh.stdin.getvalue().strip(), '{"op": "ping"}')

    def test_a_helper_that_keeps_dying_is_reported(self):
        s = self.session(FakeProc([READY], broken_stdin=True), FakeProc([READY], broken_stdin=True))
        with self.assertRaises(screen_link.ScreenLinkError) as cm:
            s.send(op="ping")
        self.assertIn("the screen helper stopped", str(cm.exception))
        self.assertIn("helper is gone", str(cm.exception))

    def test_the_desktops_closed_event_is_not_an_answer(self):
        s = self.session(FakeProc([READY, {"event": "closed"}, {"ok": True, "windows": []}]))
        self.assertEqual(s.call("windows"), {"ok": True, "windows": []})

    def test_a_command_the_helper_refuses_without_a_reason(self):
        s = self.session(FakeProc([READY, {"ok": False}]))
        with self.assertRaises(screen_link.ScreenLinkError) as cm:
            s.send(op="key", keysym=1, down=True)
        self.assertEqual(str(cm.exception), "the desktop refused it")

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
        s = screen_link.ScreenLink(python=missing)
        with self.assertRaises(screen_link.ScreenLinkError) as cm:
            s.start()
        self.assertIn("not found", str(cm.exception))

    def test_it_runs_the_engines_shared_helper(self):
        self.assertEqual(os.path.basename(screen_link.DEFAULT_HELPER), "linux_screen_helper.py")
        self.assertTrue(os.path.exists(screen_link.DEFAULT_HELPER), screen_link.DEFAULT_HELPER)
        with mock.patch.dict(os.environ, {"JARVIS_SCREEN_HELPER": "/opt/x/h.py"}):
            self.assertEqual(screen_link.helper_path(), "/opt/x/h.py")
        s = screen_link.ScreenLink(python=sys.executable, helper="/no/such/linux_screen_helper.py")
        with self.assertRaises(screen_link.ScreenLinkError) as cm:
            s.start()
        self.assertIn("screen helper is missing", str(cm.exception))

    def test_the_helper_is_started_to_serve_with_the_one_token(self):
        seen = []
        link = screen_link.ScreenLink(python=sys.executable, helper=screen_link.DEFAULT_HELPER)
        with mock.patch.object(screen_link.subprocess, "Popen", lambda argv, **kw: seen.append((argv, kw)) or FakeProc([READY])):
            link.start()
        argv, kw = seen[0]
        self.assertEqual(argv, [sys.executable, "-I", screen_link.DEFAULT_HELPER, "--serve"])   # no token file of its own
        self.assertNotIn("PYTHONPATH", kw["env"])


TWO = {"ready": True, "frames": True, "streams": [{"node": 7, "x": 0, "y": 0, "width": 4, "height": 2},
                                                   {"node": 8, "x": 4, "y": 0, "width": 2, "height": 2}]}


class Pictures(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)

    def frame(self, name, width, height, rgb):
        path = os.path.join(self.dir.name, name)
        with open(path, "wb") as handle:
            handle.write(bytes(rgb + (0,)) * (width * height))
        return {"ok": True, "path": path, "width": width, "height": height, "age_ms": 3}

    def test_the_screens_are_joined_into_one_desktop_picture(self):
        proc = FakeProc([TWO, self.frame("a", 4, 2, (255, 0, 0)), self.frame("b", 2, 2, (0, 0, 255))])
        image = screen_link.ScreenLink(spawn=lambda: proc).grab()
        self.assertEqual((image.mode, image.size), ("RGB", (6, 2)))
        self.assertEqual(image.getpixel((0, 0)), (255, 0, 0))
        self.assertEqual(image.getpixel((5, 1)), (0, 0, 255))
        self.assertEqual([json.loads(x) for x in proc.stdin.getvalue().splitlines()],
                         [{"op": "frame", "stream": 0}, {"op": "frame", "stream": 1}])

    def test_a_hidpi_screen_keeps_its_real_resolution(self):
        one = {"ready": True, "frames": True, "streams": [{"node": 7, "x": 0, "y": 0, "width": 2, "height": 1}]}
        proc = FakeProc([one, self.frame("a", 4, 2, (9, 9, 9))])
        self.assertEqual(screen_link.ScreenLink(spawn=lambda: proc).grab().size, (4, 2))

    def test_no_frames_is_said(self):
        link = screen_link.ScreenLink(spawn=lambda: FakeProc([dict(TWO, frames=False, frames_error="no GStreamer")]))
        with self.assertRaisesRegex(screen_link.ScreenLinkError, "no GStreamer"):
            link.grab()
        self.assertTrue(link.alive())
        self.assertFalse(link.frames)

    def test_windows_come_in_the_window_lists_shape(self):
        raw = [{"pid": 9, "index": 0, "title": "Vault", "app": "bitwarden", "active": True, "iconified": False, "showing": True},
               {"pid": 3, "index": 1, "title": "", "app": "x", "active": False, "iconified": True, "showing": None}]
        link = screen_link.ScreenLink(spawn=lambda: FakeProc([READY, {"ok": True, "windows": raw}]))
        self.assertEqual(link.windows(), [
            {"title": "Vault", "processName": "bitwarden", "pid": 9, "active": True, "minimized": False, "x": 0, "y": 0, "width": 0, "height": 0},
            {"title": "", "processName": "x", "pid": 3, "active": False, "minimized": True, "x": 0, "y": 0, "width": 0, "height": 0},
        ])


if __name__ == "__main__":
    unittest.main()

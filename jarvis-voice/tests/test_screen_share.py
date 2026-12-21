"""One Wayland screen session for every caller (linux_screen_helper: Ops, Share, connect, claim, relay).

No portal, no desktop: the session is a recorder and the share folder a temporary one. The sockets
are real Unix sockets in that folder (Linux and macOS only).
"""

import io
import json
import os
import socket
import stat
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

from jarvis_voice import linux_screen_helper as helper

POSIX = hasattr(socket, "AF_UNIX") and hasattr(os, "getuid")


class FakeSession:
    def __init__(self):
        self.sent = []
        self.streams = [{"node": 7, "x": 0, "y": 0, "width": 1920, "height": 1080}]

    def move(self, x, y):
        self.sent.append(("move", x, y))

    def button(self, name, down):
        if name not in helper.BUTTONS:
            raise ValueError(f"unknown button {name!r}")
        self.sent.append(("button", name, down))

    def scroll(self, dx, dy):
        self.sent.append(("scroll", dx, dy))

    def key(self, keysym, down):
        self.sent.append(("key", keysym, down))

    def frame(self, index):
        return {"path": f"/run/frame-{index}", "width": 1, "height": 1, "age_ms": 0}


HELLO = {"ready": True, "streams": FakeSession().streams, "frames": True, "frames_error": "", "controls": False}


class OpsTest(unittest.TestCase):
    def test_commands_and_what_is_held(self):
        session = FakeSession()
        ops = helper.Ops(session, None, None)
        held = set()
        self.assertEqual(ops.answer('{"op": "move", "x": 5, "y": 6}', held), {"ok": True})
        ops.answer('{"op": "button", "button": "left", "down": true}', held)
        ops.answer('{"op": "key", "keysym": 65507, "down": true}', held)
        ops.answer('{"op": "key", "keysym": 97, "down": true}', held)
        ops.answer('{"op": "key", "keysym": 97, "down": false}', held)
        self.assertEqual(held, {("button", "left"), ("key", 65507)})
        self.assertIsNone(ops.answer("   ", held))
        bad = ops.answer('{"op": "teleport"}', held)
        self.assertEqual((bad["ok"], bad["kind"]), (False, "ValueError"))
        self.assertIn("unknown op 'teleport'", bad["error"])
        self.assertFalse(ops.answer("[1, 2]", held)["ok"])
        self.assertIn("AT-SPI", ops.answer('{"op": "controls"}', held)["error"])
        session.sent.clear()
        ops.release(held)
        self.assertEqual(sorted(session.sent, key=repr), [("button", "left", False), ("key", 65507, False)])
        self.assertEqual(held, set())

    def test_frames_that_are_not_available_say_why(self):
        ops = helper.Ops(FakeSession(), None, "the screen stream sent no picture")
        self.assertEqual(ops.answer('{"op": "frame"}', set())["error"], "the screen stream sent no picture")
        self.assertEqual(helper.Ops(FakeSession(), None, None).answer('{"op": "frame", "stream": 1}', set())["path"], "/run/frame-1")


@unittest.skipUnless(POSIX, "Unix sockets")
class ShareTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.folder = helper.private_dir(os.path.join(self.tmp.name, "share"))
        self.session = FakeSession()
        self.share = helper.Share(self.folder, helper.Ops(self.session, None, None), HELLO).open()
        self.addCleanup(self.share.close)

    def call(self, reader, conn, cmd):
        conn.sendall((json.dumps(cmd) + "\n").encode())
        return json.loads(reader.readline())

    def test_folder_socket_and_key_are_this_users_only(self):
        self.assertEqual(stat.S_IMODE(os.stat(self.folder).st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(os.stat(self.share.path).st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(os.stat(self.share.key_path).st_mode), 0o600)
        self.assertEqual(len(self.share.key), 64)

    def test_a_folder_others_can_open_is_closed_again(self):
        loose = os.path.join(self.tmp.name, "loose")
        os.mkdir(loose, 0o755)
        os.chmod(loose, 0o755)
        helper.private_dir(loose)
        self.assertEqual(stat.S_IMODE(os.stat(loose).st_mode), 0o700)

    def test_a_link_in_place_of_the_folder_is_refused(self):
        link = os.path.join(self.tmp.name, "link")
        os.symlink(self.tmp.name, link)
        with self.assertRaises(PermissionError):
            helper.private_dir(link)

    def test_a_joined_caller_gets_the_hello_and_uses_the_session(self):
        conn, reader, hello = helper.connect(self.folder)
        self.addCleanup(conn.close)
        self.assertEqual(hello, dict(HELLO, shared=True))
        self.assertEqual(self.call(reader, conn, {"op": "move", "x": 10, "y": 20}), {"ok": True})
        self.assertEqual(self.session.sent, [("move", 10.0, 20.0)])

    def test_a_wrong_key_is_turned_away(self):
        conn = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.addCleanup(conn.close)
        conn.connect(self.share.path)
        reader = conn.makefile("r")
        conn.sendall(b'{"op": "hello", "key": "guess"}\n')
        self.assertEqual(json.loads(reader.readline()), {"ready": False, "error": "not allowed to join the screen session"})
        try:
            conn.sendall(b'{"op": "move", "x": 1, "y": 1}\n')
        except OSError:
            pass   # already shut
        self.assertEqual(reader.readline(), "")
        self.assertEqual(self.session.sent, [])

    def test_a_caller_that_leaves_lets_go_of_what_it_held(self):
        conn, reader, _ = helper.connect(self.folder)
        self.call(reader, conn, {"op": "button", "button": "left", "down": True})
        self.call(reader, conn, {"op": "key", "keysym": 65505, "down": True})
        reader.close()
        conn.close()   # killed mid-drag (the emergency stop kills the computer sidecar)
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline and len(self.session.sent) < 4:
            time.sleep(0.02)
        self.assertEqual(sorted(self.session.sent[2:], key=repr), [("button", "left", False), ("key", 65505, False)])

    def test_a_desktop_close_reaches_every_caller_and_close_cleans_up(self):
        conn, reader, _ = helper.connect(self.folder)
        self.addCleanup(conn.close)
        self.call(reader, conn, {"op": "ping"})   # registered
        self.share.broadcast({"event": "closed"})
        self.assertEqual(json.loads(reader.readline()), {"event": "closed"})
        self.share.close()
        self.assertEqual(reader.readline(), "")
        self.assertFalse(os.path.exists(self.share.path))
        self.assertFalse(os.path.exists(self.share.key_path))
        self.assertIsNone(helper.connect(self.folder))

    def test_relay_joins_a_callers_stdin_and_stdout_to_the_owner(self):
        conn, reader, hello = helper.connect(self.folder)
        out = io.StringIO()
        stdin = io.StringIO('{"op": "move", "x": 3, "y": 4}\n{"op": "button", "button": "left", "down": true}\n')
        with mock.patch.object(sys, "stdout", out):
            self.assertEqual(helper.relay(conn, reader, hello, stdin=stdin), 0)   # ends when the owner lets go after stdin ended
        lines = [json.loads(line) for line in out.getvalue().splitlines()]
        self.assertEqual(lines, [dict(HELLO, shared=True), {"ok": True}, {"ok": True}])
        self.assertEqual(self.session.sent[:2], [("move", 3.0, 4.0), ("button", "left", True)])


@unittest.skipUnless(POSIX, "Unix sockets and flock")
class ClaimTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.folder = helper.private_dir(os.path.join(self.tmp.name, "share"))

    def test_the_first_caller_owns_and_holds_the_lock(self):
        kind, fd = helper.claim(self.folder, wait_s=0)
        self.assertEqual(kind, "owner")
        self.addCleanup(os.close, fd)
        self.assertIsNone(helper.take_owner_lock(self.folder))   # a second helper cannot own it too

    def test_a_caller_joins_the_owner_that_listens(self):
        fd = helper.take_owner_lock(self.folder)
        self.addCleanup(os.close, fd)
        share = helper.Share(self.folder, helper.Ops(FakeSession(), None, None), HELLO).open()
        self.addCleanup(share.close)
        kind, got = helper.claim(self.folder, wait_s=0)
        self.assertEqual(kind, "joined")
        got[0].close()

    def test_while_the_owner_waits_for_the_user_a_caller_waits_and_then_joins(self):
        fd = helper.take_owner_lock(self.folder)
        self.addCleanup(os.close, fd)
        share = helper.Share(self.folder, helper.Ops(FakeSession(), None, None), HELLO)
        self.addCleanup(share.close)
        threading.Timer(0.3, share.open).start()   # the user answers; the owner starts listening
        kind, got = helper.claim(self.folder, wait_s=5)
        self.assertEqual(kind, "joined")
        got[0].close()

    def test_an_owner_that_ended_without_a_session_is_not_replaced_by_a_new_question(self):
        fd = helper.take_owner_lock(self.folder)
        threading.Timer(0.3, os.close, args=(fd,)).start()   # the user said no; the owner left
        kind, why = helper.claim(self.folder, wait_s=5)
        self.assertEqual(kind, "failed")
        self.assertIn("did not open", why)
        kind, fd = helper.claim(self.folder, wait_s=0)    # the next action may ask again
        self.assertEqual(kind, "owner")
        os.close(fd)

    def test_a_caller_waits_no_longer_than_the_owner_may_wait_for_the_user(self):
        fd = helper.take_owner_lock(self.folder)
        self.addCleanup(os.close, fd)
        now = [0.0]
        kind, why = helper.claim(self.folder, wait_s=10, clock=lambda: now[0], sleep=lambda s: now.__setitem__(0, now[0] + s))
        self.assertEqual(kind, "failed")
        self.assertIn("in time", why)
        self.assertGreater(helper.JOIN_WAIT_S, helper.CONSENT_TIMEOUT_S)

    def test_a_crashed_owners_socket_is_not_joined(self):
        dead = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        dead.bind(os.path.join(self.folder, helper.SHARE_SOCKET))
        dead.close()   # the file stays, nobody listens
        with open(os.path.join(self.folder, helper.SHARE_KEY), "w", encoding="utf-8") as handle:
            handle.write("old")
        kind, fd = helper.claim(self.folder, wait_s=0)
        self.assertEqual(kind, "owner")
        os.close(fd)


@unittest.skipUnless(POSIX, "Unix sockets and flock")
class ServeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.folder = os.path.join(self.tmp.name, "share")

    def test_with_an_owner_running_serve_joins_and_opens_no_session(self):
        helper.private_dir(self.folder)
        fd = helper.take_owner_lock(self.folder)
        self.addCleanup(os.close, fd)
        share = helper.Share(self.folder, helper.Ops(FakeSession(), None, None), HELLO).open()
        self.addCleanup(share.close)
        out = io.StringIO()
        with mock.patch.object(helper, "_serve_owner", side_effect=AssertionError("a second portal session")), \
                mock.patch.object(sys, "stdout", out), mock.patch.object(sys, "stdin", io.StringIO('{"op": "ping"}\n')):
            self.assertEqual(helper.serve("unused.token", folder=self.folder), 0)
        self.assertEqual([json.loads(x) for x in out.getvalue().splitlines()], [dict(HELLO, shared=True), {"ok": True}])

    def test_a_second_helper_process_joins_the_owner_and_opens_no_portal_session(self):
        import subprocess

        runtime = os.path.join(self.tmp.name, "run")
        os.mkdir(runtime, 0o700)
        folder = helper.private_dir(os.path.join(runtime, f"jarvis-screen-u{os.getuid()}"))
        fd = helper.take_owner_lock(folder)
        self.addCleanup(os.close, fd)
        session = FakeSession()
        share = helper.Share(folder, helper.Ops(session, None, None), HELLO).open()
        self.addCleanup(share.close)
        env = dict(os.environ, XDG_RUNTIME_DIR=runtime)
        done = subprocess.run([sys.executable, "-I", helper.__file__, "--serve"], input='{"op": "move", "x": 7, "y": 8}\n',
                              capture_output=True, text=True, timeout=30, env=env, check=False)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual([json.loads(x) for x in done.stdout.splitlines()], [dict(HELLO, shared=True), {"ok": True}])
        self.assertEqual(session.sent, [("move", 7.0, 8.0)])

    def test_with_nobody_running_serve_owns_and_shares(self):
        seen = []
        with mock.patch.object(helper, "_serve_owner", lambda token, folder: seen.append((token, folder)) or 0):
            self.assertEqual(helper.serve("t.token", folder=self.folder), 0)
            self.assertEqual(helper.serve("t.token", folder=self.folder, share=False), 0)
        self.assertEqual(seen, [("t.token", self.folder), ("t.token", None)])
        self.assertIsNotNone(helper.take_owner_lock(self.folder))   # the owner let go of the lock when it ended

    def test_turned_away_by_the_owner_is_no_second_session(self):
        out = io.StringIO()
        with mock.patch.object(helper, "claim", side_effect=PermissionError("not allowed to join the screen session")), \
                mock.patch.object(helper, "_serve_owner", side_effect=AssertionError("a second portal session")), \
                mock.patch.object(sys, "stdout", out):
            self.assertEqual(helper.serve("t.token", folder=self.folder), 1)
        self.assertEqual(json.loads(out.getvalue()), {"ready": False, "error": "not allowed to join the screen session"})

    def test_share_folder_follows_the_runtime_folder_and_the_user(self):
        with mock.patch.dict(os.environ, {"XDG_RUNTIME_DIR": "/run/user/1000"}):
            self.assertEqual(helper.share_dir(), f"/run/user/1000/jarvis-screen-u{os.getuid()}")

    def test_main_passes_no_share(self):
        seen = []
        with mock.patch.object(helper, "serve", lambda token, share=True: seen.append(share) or 0):
            helper.main(["--serve"])
            helper.main(["--serve", "--no-share"])
        self.assertEqual(seen, [True, False])


class FrameFileTest(unittest.TestCase):
    def test_a_frame_is_put_in_place_whole(self):
        with tempfile.TemporaryDirectory() as d:
            s = helper.Session.__new__(helper.Session)
            s._dir = d  # noqa: SLF001
            s._lock = threading.Lock()  # noqa: SLF001
            s._frames = [(2, 1, b"\x01" * 8)]  # noqa: SLF001
            s._frame_at = [time.monotonic()]  # noqa: SLF001
            got = s.frame(0)
            with open(got["path"], "rb") as handle:
                self.assertEqual(handle.read(), b"\x01" * 8)
            self.assertEqual(os.listdir(d), ["screen-0.raw"])   # no part file left behind


if __name__ == "__main__":
    unittest.main()

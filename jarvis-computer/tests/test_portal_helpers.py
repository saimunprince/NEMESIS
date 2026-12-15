"""The Linux portal helpers (portal_screenshot.py, portal_shortcut.py) on a stand-in desktop.

No portal, no D-Bus, no screenshot, no child process: PyGObject is the fake in
tests/_fake_gi.py (a scripted bus and a main loop with its own clock), and the
helper process that `grab()` starts is a stand-in for subprocess.run.

Run:
  computer-runtime\\venv\\Scripts\\python.exe -m unittest discover -s jarvis-computer/tests
"""

import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))

import portal_screenshot  # noqa: E402
import portal_shortcut  # noqa: E402
from _fake_gi import PORTAL_PATH, Variant, World, no_gi  # noqa: E402


class ScreenshotThroughThePortal(unittest.TestCase):
    def capture(self, answer, timeout=15):
        world = World()
        world.answers["Screenshot"] = answer
        with world.installed():
            return portal_screenshot._capture(timeout), world

    def test_the_picture_path_comes_from_the_portals_uri(self):
        out, world = self.capture((0, {"uri": "file:///home/someone/Pictures/Screenshot%20from%202026.png"}))
        self.assertEqual(out, {"ok": True, "path": "/home/someone/Pictures/Screenshot from 2026.png"})
        call = world.named("Screenshot")[0]
        self.assertEqual((call.path, call.iface), (PORTAL_PATH, "org.freedesktop.portal.Screenshot"))
        self.assertEqual(call.args[0], "")                          # no parent window
        self.assertIs(call.args[1]["interactive"], False)           # no dialog for the user
        self.assertEqual(world.required, [("Gio", "2.0")])

    def test_a_refusal_is_said_as_a_refusal(self):
        out, _ = self.capture((1, {}))
        self.assertEqual(out, {"ok": False, "error": "the screenshot was refused"})

    def test_other_failures_carry_their_code(self):
        self.assertEqual(self.capture((2, {}))[0], {"ok": False, "error": "the screenshot failed (code 2)"})
        # "Success" with no file is not a success.
        self.assertEqual(self.capture((0, {}))[0], {"ok": False, "error": "the screenshot failed (code 0)"})

    def test_a_silent_desktop_times_out(self):
        out, world = self.capture(None, timeout=15)
        self.assertEqual(out, {"ok": False, "error": "the desktop did not answer in time"})
        self.assertEqual(world.now, 15000)
        _, world = self.capture(None, timeout=0)
        self.assertEqual(world.now, 1000)                           # never less than a second

    def test_a_desktop_without_the_portal(self):
        out, _ = self.capture(RuntimeError("org.freedesktop.DBus.Error.UnknownMethod"))
        self.assertFalse(out["ok"])
        self.assertIn("the desktop has no screenshot portal", out["error"])
        self.assertIn("UnknownMethod", out["error"])

    def test_no_session_bus(self):
        world = World()
        world.bus_error = OSError("Cannot autolaunch D-Bus without X11 $DISPLAY")
        with world.installed():
            out = portal_screenshot._capture(15)
        self.assertFalse(out["ok"])
        self.assertIn("no session bus", out["error"])

    def test_no_pygobject(self):
        with no_gi():
            out = portal_screenshot._capture(15)
        self.assertFalse(out["ok"])
        self.assertIn("PyGObject is not available", out["error"])

    def run_main(self, argv, answer):
        world = World()
        world.answers["Screenshot"] = answer
        out = io.StringIO()
        with world.installed(), mock.patch.object(sys, "stdout", out):
            code = portal_screenshot.main(argv)
        return code, json.loads(out.getvalue()), world

    def test_main_prints_one_json_line_and_exits_0_or_1(self):
        code, answer, _ = self.run_main([], (0, {"uri": "file:///home/someone/s.png"}))
        self.assertEqual((code, answer), (0, {"ok": True, "path": "/home/someone/s.png"}))
        code, answer, _ = self.run_main([], (1, {}))
        self.assertEqual((code, answer["ok"]), (1, False))

    def test_main_timeout_argument(self):
        self.assertEqual(self.run_main(["--timeout", "4"], None)[2].now, 4000)
        self.assertEqual(self.run_main(["--timeout", "soon"], None)[2].now, 15000)    # not a number: the default
        self.assertEqual(self.run_main(["--timeout"], None)[2].now, 15000)            # no value: the default
        self.assertEqual(self.run_main([], None)[2].now, 15000)


class GrabStartsTheHelper(unittest.TestCase):
    """grab(): the caller's side. The helper process is a stand-in."""

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.picture = os.path.join(self.dir.name, "Screenshot.png")
        with open(self.picture, "wb") as handle:
            handle.write(b"\x89PNG-bytes")
        self.runs = []
        patcher = mock.patch.object(sys, "platform", "linux")
        patcher.start()
        self.addCleanup(patcher.stop)

    def helper(self, stdout="", stderr="", raises=None):
        def run(cmd, **kwargs):
            self.runs.append((cmd, kwargs))
            if raises is not None:
                raise raises
            return subprocess.CompletedProcess(cmd, 0, stdout=stdout, stderr=stderr)

        return mock.patch.object(portal_screenshot.subprocess, "run", run)

    def ok_line(self):
        return json.dumps({"ok": True, "path": self.picture}) + "\n"

    def test_bytes_are_returned_and_the_portals_file_is_removed(self):
        with self.helper(stdout="Gtk-Message: something\n" + self.ok_line()):
            data = portal_screenshot.grab(timeout=7, python=sys.executable)
        self.assertEqual(data, b"\x89PNG-bytes")
        self.assertFalse(os.path.exists(self.picture))              # nothing left in the user's Pictures folder
        cmd, kwargs = self.runs[0]
        self.assertEqual(cmd[0], sys.executable)
        self.assertEqual(cmd[1], "-I")
        self.assertTrue(cmd[2].endswith("portal_screenshot.py"))
        self.assertEqual(cmd[3:], ["--timeout", "7"])
        self.assertEqual(kwargs["timeout"], 17)
        self.assertIs(kwargs["stdin"], subprocess.DEVNULL)

    def test_the_helper_does_not_inherit_the_bundled_runtimes_python_settings(self):
        polluted = {"PYTHONHOME": "/opt/jarvis/python", "PYTHONPATH": "/opt/jarvis/lib", "VIRTUAL_ENV": "/opt/jarvis/venv",
                    "__PYVENV_LAUNCHER__": "x", "DBUS_SESSION_BUS_ADDRESS": "unix:path=/run/user/1000/bus"}
        with mock.patch.dict(os.environ, polluted), self.helper(stdout=self.ok_line()):
            portal_screenshot.grab(python=sys.executable)
        env = self.runs[0][1]["env"]
        for name in ("PYTHONHOME", "PYTHONPATH", "VIRTUAL_ENV", "__PYVENV_LAUNCHER__"):
            self.assertNotIn(name, env)
        self.assertEqual(env["DBUS_SESSION_BUS_ADDRESS"], "unix:path=/run/user/1000/bus")

    def test_a_refusal_is_raised_with_the_helpers_reason(self):
        with self.helper(stdout=json.dumps({"ok": False, "error": "the screenshot was refused"})):
            with self.assertRaises(RuntimeError) as cm:
                portal_screenshot.grab(python=sys.executable)
        self.assertEqual(str(cm.exception), "the screenshot was refused")
        with self.helper(stdout=json.dumps({"ok": False})):
            with self.assertRaises(RuntimeError) as cm:
                portal_screenshot.grab(python=sys.executable)
        self.assertEqual(str(cm.exception), "screenshot failed")

    def test_a_helper_that_says_nothing_or_nonsense(self):
        with self.helper(stdout="", stderr="Traceback ...\nModuleNotFoundError: No module named 'gi'\n"):
            with self.assertRaises(RuntimeError) as cm:
                portal_screenshot.grab(python=sys.executable)
        self.assertIn("No module named 'gi'", str(cm.exception))
        with self.helper(stdout="not json\n"):
            with self.assertRaises(RuntimeError) as cm:
                portal_screenshot.grab(python=sys.executable)
        self.assertEqual(str(cm.exception), "screenshot helper gave no answer")
        with self.helper(stdout="", stderr="x" * 1000):
            with self.assertRaises(RuntimeError) as cm:
                portal_screenshot.grab(python=sys.executable)
        self.assertEqual(len(str(cm.exception)), 300)               # only the end of a long error

    def test_a_helper_that_does_not_run(self):
        for err in (OSError("exec format error"), subprocess.TimeoutExpired("python3", 25)):
            with self.helper(raises=err):
                with self.assertRaises(RuntimeError) as cm:
                    portal_screenshot.grab(python=sys.executable)
            self.assertIn("screenshot helper did not run", str(cm.exception))

    def test_a_picture_that_is_not_there(self):
        gone = os.path.join(self.dir.name, "gone.png")
        with self.helper(stdout=json.dumps({"ok": True, "path": gone})):
            with self.assertRaises(RuntimeError) as cm:
                portal_screenshot.grab(python=sys.executable)
        self.assertIn("screenshot file could not be read", str(cm.exception))

    def test_no_system_python(self):
        missing = os.path.join(self.dir.name, "no-such-python3")
        with self.helper(stdout=self.ok_line()):
            with self.assertRaises(RuntimeError) as cm:
                portal_screenshot.grab(python=missing)
        self.assertIn("not found", str(cm.exception))
        self.assertEqual(self.runs, [])
        self.assertTrue(os.path.exists(self.picture))

    def test_only_on_linux(self):
        with mock.patch.object(sys, "platform", "win32"), self.helper(stdout=self.ok_line()):
            with self.assertRaises(RuntimeError) as cm:
                portal_screenshot.grab(python=sys.executable)
        self.assertEqual(str(cm.exception), "portal screenshots are for Linux")
        self.assertEqual(self.runs, [])


SESSION = PORTAL_PATH + "/session/1_42/jarvis_s"
SHORTCUTS = "org.freedesktop.portal.GlobalShortcuts"
KEY = "jarvis-push-to-talk"


class FakeStdin:
    def fileno(self):
        return 0


class HoldToTalkShortcut(unittest.TestCase):
    def world(self, bind=None, quit_at=5000):
        world = World()
        world.answers["CreateSession"] = (0, {"session_handle": SESSION})
        world.answers["BindShortcuts"] = bind if bind is not None else (0, {"shortcuts": [(KEY, {"trigger_description": "Ctrl+Space"})]})
        if quit_at is not None:
            world.stdin_events.append((quit_at, 1, "quit\n"))
        return world

    def run_main(self, world, argv=("--trigger", "CTRL+space")):
        out = io.StringIO()
        self.kills = []

        def kill(pid, sig):
            self.kills.append((pid, sig))
            if not self.parent_alive:
                raise ProcessLookupError(pid)

        with world.installed(), mock.patch.object(sys, "stdout", out), mock.patch.object(sys, "stdin", FakeStdin()), \
                mock.patch.object(portal_shortcut.os, "kill", kill):
            code = portal_shortcut.main(list(argv))
        return code, [json.loads(line) for line in out.getvalue().splitlines()]

    def setUp(self):
        self.parent_alive = True

    def press(self, world, at, session=SESSION, key=KEY):
        world.at(at, lambda: world.emit(SHORTCUTS, "Activated", PORTAL_PATH, Variant("(osta{sv})", (session, key, 0, {}))))

    def release(self, world, at, session=SESSION, key=KEY):
        world.at(at, lambda: world.emit(SHORTCUTS, "Deactivated", PORTAL_PATH, Variant("(osta{sv})", (session, key, 0, {}))))

    def test_bound_shortcut_is_announced_with_the_repeat_timing(self):
        world = self.world()
        code, lines = self.run_main(world)
        self.assertEqual(code, 0)
        self.assertEqual(lines, [{"ev": "ready", "ok": 1, "delay": 250, "interval": 33}])
        bind = world.named("BindShortcuts")[0]
        session, shortcuts, parent, _options = bind.args
        self.assertEqual((session, parent), (SESSION, ""))
        self.assertEqual(shortcuts, [(KEY, {"description": "Jarvis: hold to talk", "preferred_trigger": "CTRL+space"})])
        # The portal session is closed on the way out.
        close = world.named("Close")
        self.assertEqual([(c.path, c.iface) for c in close], [(SESSION, "org.freedesktop.portal.Session")])

    def test_without_a_trigger_the_desktop_picks_the_keys(self):
        for argv in ((), ("--trigger",)):
            world = self.world()
            code, _ = self.run_main(world, argv)
            self.assertEqual(code, 0)
            self.assertEqual(world.named("BindShortcuts")[0].args[1], [(KEY, {"description": "Jarvis: hold to talk"})])

    def test_a_hold_becomes_a_stream_like_keyboard_auto_repeat(self):
        world = self.world()
        self.press(world, 1000)
        self.release(world, 1400)
        code, lines = self.run_main(world)
        # One at the press, one after the 250 ms delay, then every 33 ms: 1283, 1316, 1349, 1382.
        # Plan S8: a real release is reported once, after the repeats.
        self.assertEqual(lines[1:], [{"ev": "hk"}] * 6 + [{"ev": "up"}])
        self.assertEqual(code, 0)

    def test_a_short_tap_is_one_event(self):
        world = self.world()
        self.press(world, 1000)
        self.release(world, 1100)
        _, lines = self.run_main(world)
        self.assertEqual(lines[1:], [{"ev": "hk"}, {"ev": "up"}])

    def test_a_key_still_held_repeats_until_the_helper_is_told_to_quit(self):
        world = self.world(quit_at=1400)
        self.press(world, 1000)
        _, lines = self.run_main(world)
        self.assertEqual(len(lines[1:]), 6)

    def test_a_second_press_starts_the_delay_again(self):
        world = self.world()
        self.press(world, 1000)
        self.press(world, 1200)                    # pressed again before the first repeat
        self.release(world, 1460)
        _, lines = self.run_main(world)
        # 1000, 1200, then 1450 (one delay after the second press): no repeat at 1250. Then the release.
        self.assertEqual(lines[1:], [{"ev": "hk"}] * 3 + [{"ev": "up"}])

    def test_other_shortcuts_and_other_sessions_are_ignored(self):
        world = self.world()
        self.press(world, 1000, key="someone-elses-shortcut")
        self.press(world, 1100, session=PORTAL_PATH + "/session/9_99/other")
        self.press(world, 2000)
        self.release(world, 2010, key="someone-elses-shortcut")     # not ours: the hold goes on
        self.release(world, 2020, session=PORTAL_PATH + "/session/9_99/other")
        self.release(world, 2260)
        _, lines = self.run_main(world)
        self.assertEqual(lines[1:], [{"ev": "hk"}] * 2 + [{"ev": "up"}])   # 2000, 2250, then our release

    def test_the_user_says_no(self):
        world = self.world(bind=(1, {}))
        code, lines = self.run_main(world)
        self.assertEqual(code, 1)
        self.assertEqual(lines, [{"ev": "ready", "ok": 0, "error": 1, "why": "the shortcut was not allowed"}])

    def test_the_desktop_binds_nothing(self):
        for bind in ((0, {"shortcuts": []}), (0, {}), (0, {"shortcuts": [("another", {})]})):
            code, lines = self.run_main(self.world(bind=bind))
            self.assertEqual((code, lines), (1, [{"ev": "ready", "ok": 0, "error": 1, "why": "the desktop bound no shortcut"}]))

    def test_other_portal_failures_say_which_call(self):
        code, lines = self.run_main(self.world(bind=(2, {})))
        self.assertEqual(lines[0]["why"], "BindShortcuts failed (code 2)")
        world = self.world()
        world.answers["CreateSession"] = None                       # no answer at all
        code, lines = self.run_main(world)
        self.assertEqual((code, lines[0]["ok"]), (1, 0))
        self.assertEqual(lines[0]["why"], "the desktop did not answer CreateSession in time")
        self.assertEqual(world.now, 10000)
        world = self.world()
        world.answers["CreateSession"] = RuntimeError("No such interface GlobalShortcuts " + "x" * 400)
        code, lines = self.run_main(world)
        self.assertIn("No such interface GlobalShortcuts", lines[0]["why"])
        self.assertEqual(len(lines[0]["why"]), 300)

    def test_the_consent_dialog_gets_two_minutes(self):
        world = self.world()
        world.answers["BindShortcuts"] = None
        code, lines = self.run_main(world)
        self.assertEqual(lines[0]["why"], "the desktop did not answer BindShortcuts in time")
        self.assertEqual(world.now, 120000)

    def test_no_pygobject_or_no_bus(self):
        out = io.StringIO()
        with no_gi(), mock.patch.object(sys, "stdout", out):
            code = portal_shortcut.main(["--trigger", "CTRL+space"])
        line = json.loads(out.getvalue())
        self.assertEqual((code, line["ev"], line["ok"], line["error"]), (1, "ready", 0, 1))
        self.assertIn("PyGObject or the session bus is not available", line["why"])
        world = self.world()
        world.bus_error = OSError("no bus")
        code, lines = self.run_main(world)
        self.assertEqual((code, lines[0]["ok"]), (1, 0))
        self.assertIn("no bus", lines[0]["why"])

    def test_stdin_closing_ends_the_helper(self):
        for condition, line in ((16, ""), (8, ""), (1, "")):          # hang-up, error, end of file
            world = self.world(quit_at=None)
            world.stdin_events.append((3000, condition, line))
            self.press(world, 1000)                                    # still held when stdin goes
            code, lines = self.run_main(world)
            self.assertEqual(code, 0)
            self.assertEqual(world.now, 3000)
            self.assertEqual(len(world.named("Close")), 1)

    def test_other_lines_on_stdin_do_not_end_it(self):
        world = self.world(quit_at=None)
        world.stdin_events += [(1000, 1, "hello\n"), (2000, 1, "\n"), (3000, 1, " quit \n")]
        code, _ = self.run_main(world)
        self.assertEqual((code, world.now), (0, 3000))

    def test_the_helper_leaves_when_its_parent_is_gone(self):
        world = self.world(quit_at=60000)
        self.parent_alive = False
        code, _ = self.run_main(world, ("--trigger", "CTRL+space", "--parent-pid", "4321"))
        self.assertEqual((code, world.now), (0, 2000))               # the first check, two seconds in
        self.assertEqual(self.kills, [(4321, 0)])

    def test_a_living_parent_is_checked_every_two_seconds(self):
        world = self.world(quit_at=7000)
        code, _ = self.run_main(world, ("--parent-pid", "4321"))
        self.assertEqual((code, world.now), (0, 7000))
        self.assertEqual(self.kills, [(4321, 0)] * 3)

    def test_a_parent_pid_that_is_not_a_number_is_not_watched(self):
        for argv in (("--parent-pid", "abc"), ("--parent-pid",), ("--parent-pid", "0")):
            world = self.world(quit_at=7000)
            code, _ = self.run_main(world, argv)
            self.assertEqual((code, self.kills), (0, []))

    def test_a_session_that_cannot_be_closed_is_not_an_error(self):
        world = self.world()
        world.answers["Close"] = RuntimeError("session already gone")
        code, _ = self.run_main(world)
        self.assertEqual(code, 0)

    def test_say_writes_one_line_and_flushes(self):
        out = io.StringIO()
        with mock.patch.object(sys, "stdout", out):
            portal_shortcut.say({"ev": "hk"})
            portal_shortcut.say({"ev": "ready", "ok": 1})
        self.assertEqual(out.getvalue(), '{"ev": "hk"}\n{"ev": "ready", "ok": 1}\n')


if __name__ == "__main__":
    unittest.main()

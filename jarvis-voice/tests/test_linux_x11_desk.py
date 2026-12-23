"""The screen hands on a Linux X11 session (linux_x11_desk.py) and the desk choice (linux_hands.route).

No X display, no xdotool, no AT-SPI: the tools and the read helper are faked."""

from __future__ import annotations

import os
import subprocess
import unittest
from unittest import mock

from jarvis_voice import capabilities, hands as hands_mod, linux_hands, linux_x11_desk
from jarvis_voice.hands import Hands
from jarvis_voice.linux_hands import DeskError

X11_ENV = {"XDG_SESSION_TYPE": "x11", "DISPLAY": ":0"}
TOOLS = {"xdotool": "/usr/bin/xdotool", "xrandr": "/usr/bin/xrandr"}


class FakeReader:
    """Stands where the `--reads --act` helper link stands."""

    def __init__(self, refuse_password: bool = True):
        self.hello = {"ready": True, "streams": [], "frames": False, "reads": True, "act": True}
        self.calls: list[tuple[str, dict]] = []
        self.refuse_password = refuse_password
        self.windows_list: list[dict] = [{"pid": 7, "index": 0, "title": "Notes", "app": "gedit", "active": True}]

    def alive(self):
        return True

    def lift_hold(self):
        return False

    def close(self):
        pass

    def call(self, op, **args):
        self.calls.append((op, args))
        if op == "controls":
            return {"ok": True, "title": "Login", "app": "gedit", "controls": [
                {"id": 1, "role": "Edit", "name": "Password", "password": True, "enabled": True},
                {"id": 2, "role": "Button", "name": "Sign in", "password": False, "enabled": True}]}
        if op == "act":
            if args.get("id") == 1 and args.get("do") == "text" and self.refuse_password:
                raise DeskError("Jarvis does not type into password fields")
            return {"ok": True, "done": "press"}
        if op == "insert":
            return {"ok": True, "done": "inserted"}
        if op == "front":
            return {"ok": True, "title": "Notes", "app": "gedit", "pid": 7, "index": 0, "password": False}
        if op == "windows":
            return {"ok": True, "windows": list(self.windows_list)}
        if op == "focus":
            return {"ok": True, "role": "Edit", "name": "Body", "password": False}
        return {"ok": True}


class FakeRun:
    def __init__(self, answers=None):
        self.calls: list[list[str]] = []
        self.answers = answers or {}

    def __call__(self, args, timeout=None):  # noqa: ARG002
        self.calls.append(list(args))
        key = os.path.basename(args[0]) + " " + (args[1] if len(args) > 1 else "")
        code, out, err = self.answers.get(key, (0, "", ""))
        return subprocess.CompletedProcess(args, code, out, err)


def make_desk(answers=None, tools=TOOLS, grabber=None):
    run = FakeRun(answers)
    reader = FakeReader()
    desk = linux_x11_desk.X11Desk(reader=reader, run=run, which=lambda n: tools.get(n), grabber=grabber, env=X11_ENV)
    return desk, run, reader


class RouteTest(unittest.TestCase):
    def test_x11_with_xdotool(self):
        self.assertEqual(linux_x11_desk.route(X11_ENV, lambda n: TOOLS.get(n)), ("x11", ""))

    def test_x11_without_xdotool_says_why(self):
        kind, why = linux_x11_desk.route(X11_ENV, lambda n: None)
        self.assertEqual(kind, "")
        self.assertIn("xdotool", why)

    def test_never_on_wayland_even_with_xwayland(self):
        env = {"XDG_SESSION_TYPE": "wayland", "DISPLAY": ":0", "WAYLAND_DISPLAY": "wayland-0"}
        self.assertEqual(linux_x11_desk.route(env, lambda n: TOOLS.get(n))[0], "")
        self.assertFalse(linux_x11_desk.x11_session(env))

    def test_no_session(self):
        kind, why = linux_x11_desk.route({}, lambda n: TOOLS.get(n))
        self.assertEqual(kind, "")
        self.assertIn("no graphical session", why)

    def test_linux_hands_route_picks_by_backend(self):
        with mock.patch("jarvis_voice.hostos.on_linux", return_value=True):
            self.assertEqual(linux_hands.route(dict(X11_ENV, JARVIS_SCREEN_HANDS=""), lambda n: TOOLS.get(n)), ("x11", ""))
            with mock.patch.object(linux_hands, "reads_supported", return_value=True):
                self.assertEqual(linux_hands.route({"XDG_SESSION_TYPE": "wayland"}, lambda n: None), ("wayland-portal", ""))
            with mock.patch.object(linux_hands, "reads_supported", return_value=False):
                kind, why = linux_hands.route({"XDG_SESSION_TYPE": "wayland"}, lambda n: None)
                self.assertEqual(kind, "")
                self.assertIn("PyGObject", why)
            self.assertEqual(linux_hands.route({"JARVIS_SCREEN_HANDS": "off", **X11_ENV}, lambda n: TOOLS.get(n))[0], "")
        with mock.patch("jarvis_voice.hostos.on_linux", return_value=False):
            self.assertEqual(linux_hands.route(X11_ENV, lambda n: TOOLS.get(n)), ("", ""))

    def test_unavailable_reason_and_the_brain_is_told(self):
        # The one resolver (screen_desks) answers Windows first; this is a Linux session.
        with mock.patch.object(linux_hands, "route", return_value=("", "this X11 session needs the xdotool tool")), \
             mock.patch("jarvis_voice.screen_desks.hostos.on_windows", return_value=False):
            self.assertEqual(linux_hands.unavailable_reason(), "unavailable: this X11 session needs the xdotool tool")
            self.assertFalse(linux_hands.any_supported())
            self.assertIn("unavailable: this X11 session needs the xdotool tool", capabilities._no_screen_reason())  # noqa: SLF001
        with mock.patch.object(linux_hands, "route", return_value=("x11", "")):
            self.assertEqual(linux_hands.unavailable_reason(), "")
            self.assertTrue(linux_hands.any_supported())

    def test_shared_desk_is_the_x11_desk_on_x11(self):
        with mock.patch.object(linux_hands, "_shared", None), mock.patch.object(linux_hands, "route", return_value=("x11", "")), \
                mock.patch.object(linux_hands, "HelperLink", return_value=FakeReader()):
            desk = linux_hands.shared_desk()
            self.assertIsInstance(desk, linux_x11_desk.X11Desk)

    def test_the_x11_reader_is_started_with_reads_and_act(self):
        link = linux_hands.HelperLink(reads=True, act=True)
        with mock.patch("subprocess.Popen") as popen:
            link._spawn_helper()  # noqa: SLF001
        self.assertEqual(popen.call_args.args[0][-3:], ["--serve", "--reads", "--act"])
        with mock.patch("subprocess.Popen") as popen:
            linux_hands.HelperLink(act=True)._spawn_helper()  # noqa: SLF001 - act without reads means nothing
        self.assertEqual(popen.call_args.args[0][-1], "--serve")


class InputTest(unittest.TestCase):
    def test_pointer_buttons_wheel_and_keys_go_through_xdotool(self):
        desk, run, _reader = make_desk()
        desk.move(10, 20)
        desk.button("left", True)
        desk.button("left", False)
        desk.button("right", True)
        desk.wheel("up")
        desk.wheel("left")
        desk.key(0x1B, True)
        desk.key(0x1B, False)
        desk.key(0x41, True)
        desk.char("x")
        tail = [c[1:] for c in run.calls]
        self.assertEqual(tail, [["mousemove", "10", "20"], ["mousedown", "1"], ["mouseup", "1"], ["mousedown", "3"], ["click", "4"],
                                ["click", "6"], ["keydown", "Escape"], ["keyup", "Escape"], ["keydown", "a"], ["type", "--delay", "0", "--", "x"]])
        self.assertTrue(all(c[0] == "/usr/bin/xdotool" for c in run.calls))

    def test_every_key_name_the_brain_may_use_has_an_xdotool_name(self):
        for name, code in hands_mod._VK.items():  # noqa: SLF001
            with self.subTest(name=name):
                self.assertTrue(linux_x11_desk.key_name(code))

    def test_a_refusal_is_a_desk_error_never_success(self):
        desk, _run, _reader = make_desk({"xdotool mousemove": (1, "", "Can't open display")})
        with self.assertRaises(DeskError) as cm:
            desk.move(1, 1)
        self.assertIn("Can't open display", str(cm.exception))

    def test_missing_tool_says_unavailable(self):
        desk, _run, _reader = make_desk(tools={})
        with self.assertRaises(DeskError) as cm:
            desk.move(1, 1)
        self.assertIn("unavailable", str(cm.exception))

    def test_cursor_is_read_back(self):
        desk, _run, _reader = make_desk({"xdotool getmouselocation": (0, "X=640\nY=360\nSCREEN=0\nWINDOW=123\n", "")})
        self.assertEqual(desk.cursor(), (640, 360))
        self.assertTrue(desk.reads_pointer)

    def test_text_without_keys_goes_through_at_spi(self):
        desk, run, reader = make_desk()
        desk.insert("আমি")
        self.assertEqual(reader.calls[-1], ("insert", {"text": "আমি"}))
        self.assertEqual(run.calls, [])


class ScreensAndPicturesTest(unittest.TestCase):
    def test_monitors_from_xrandr(self):
        text = "Monitors: 2\n 0: +*eDP-1 1920/344x1080/194+0+0  eDP-1\n 1: +HDMI-1 2560/597x1440/336+1920+0  HDMI-1\n"
        self.assertEqual(linux_x11_desk.parse_monitors(text), [(0, 0, 1920, 1080, True), (1920, 0, 2560, 1440, False)])
        desk, _run, _reader = make_desk({"xrandr --listmonitors": (0, text, "")})
        screens = desk.screens()
        self.assertEqual(len(screens), 2)
        self.assertEqual((screens[0].left, screens[0].width), (0, 1920))

    def test_one_display_when_xrandr_is_missing(self):
        desk, _run, _reader = make_desk({"xdotool getdisplaygeometry": (0, "1366 768\n", "")}, tools={"xdotool": "/usr/bin/xdotool"})
        screens = desk.screens()
        self.assertEqual([(s.width, s.height) for s in screens], [(1366, 768)])

    def test_grab_blacks_out_everything_while_a_private_window_is_open(self):
        from PIL import Image

        desk, _run, reader = make_desk(grabber=lambda area: Image.new("RGB", (area[2], area[3]), (200, 200, 200)))
        image, hidden = desk.grab((0, 0, 40, 30))
        self.assertEqual(image.getpixel((5, 5)), (200, 200, 200))
        reader.windows_list = [{"pid": 9, "index": 0, "title": "Bitwarden", "app": "bitwarden", "active": False}]
        image, hidden = desk.grab((0, 0, 40, 30))
        self.assertEqual(image.getpixel((5, 5)), (0, 0, 0))

    def test_no_screenshot_route_says_unavailable(self):
        desk, _run, _reader = make_desk(tools={"xdotool": "/usr/bin/xdotool"})
        with mock.patch.dict("sys.modules", {"PIL.ImageGrab": None}):
            with self.assertRaises(DeskError) as cm:
                desk._grab_image((0, 0, 10, 10))  # noqa: SLF001
        self.assertIn("unavailable", str(cm.exception))


class ControlsTest(unittest.TestCase):
    def test_controls_list_flags_the_password_box_and_typing_into_it_is_refused(self):
        desk, _run, reader = make_desk()
        finder = linux_hands.LinuxFinder(desk)
        snap = finder.snapshot()
        self.assertEqual([(e.name, e.is_password) for e in snap.elements], [("Password", True), ("Sign in", False)])
        self.assertEqual(finder.press(snap.elements[1]), "press")
        with self.assertRaises(DeskError) as cm:
            desk.act(1, "text", "hunter2")
        self.assertIn("password", str(cm.exception))
        self.assertIn(("act", {"id": 2, "do": "press", "text": ""}), reader.calls)


class HandsOnX11Test(unittest.TestCase):
    def test_hands_see_the_user_move_the_mouse_on_x11(self):
        desk, run, _reader = make_desk({"xrandr --listmonitors": (0, " 0: +*eDP-1 1920/344x1080/194+0+0  eDP-1\n", ""),
                                        "xdotool getmouselocation": (0, "X=900\nY=700\n", "")})
        h = Hands(desk)
        h._left_at = (100, 100)  # noqa: SLF001
        self.assertTrue(h.user_moved())
        run.answers["xdotool getmouselocation"] = (0, "X=101\nY=100\n", "")
        self.assertFalse(h.user_moved())

    def test_hands_on_a_wayland_desk_still_do_not_guess_the_pointer(self):
        class WaylandDesk:
            pass

        h = Hands(WaylandDesk())
        h._left_at = (100, 100)  # noqa: SLF001
        self.assertFalse(h.user_moved())
        self.assertFalse(h.thrown_to_corner())


class HelperOpsTest(unittest.TestCase):
    """linux_screen_helper's `--reads --act` ops: controls by name without a portal session."""

    def test_act_ops_only_with_act(self):
        from jarvis_voice import linux_screen_helper as helper

        self.assertNotIn("act", helper.reads_ops(False))
        self.assertTrue({"controls", "act", "insert"} <= helper.reads_ops(True))
        self.assertNotIn("key", helper.reads_ops(True))
        self.assertNotIn("frame", helper.reads_ops(True))

    def test_act_op_passes_through_and_the_password_refusal_stands(self):
        from jarvis_voice import linux_screen_helper as helper

        class Controls:
            def read(self, limit):
                return {"controls": [], "limit": limit}

            def act(self, ident, do, text=""):
                if do == "text":
                    raise PermissionError("Jarvis does not type into password fields")
                return "press"

            def insert(self, text):
                raise PermissionError("Jarvis does not type into password fields")

        c = Controls()
        self.assertEqual(helper._act_op(c, {"op": "controls", "max": 9999})["limit"], helper.MAX_CONTROLS)  # noqa: SLF001
        self.assertEqual(helper._act_op(c, {"op": "act", "id": 3}), {"done": "press"})  # noqa: SLF001
        with self.assertRaises(PermissionError):
            helper._act_op(c, {"op": "act", "id": 3, "do": "text", "text": "x"})  # noqa: SLF001
        with self.assertRaises(PermissionError):
            helper._act_op(c, {"op": "insert", "text": "x"})  # noqa: SLF001
        with self.assertRaises(RuntimeError):
            helper._act_op(None, {"op": "controls"})  # noqa: SLF001


if __name__ == "__main__":
    unittest.main()

"""The macOS screen hands (jarvis_voice/mac_desk.py) and the one resolver (screen_desks.py), on fake pyobjc modules.

Nothing here needs a Mac: `Quartz`, `AppKit` and `ApplicationServices` are small fakes that record what the desk
asks for. What is checked: points for input and pixels for pictures (Retina), PERMISSION_DENIED instead of a
wallpaper picture or dropped input, private windows blacked out by their rectangles, password boxes flagged and
refused for typing, the pointer read back (the user-took-the-mouse halt), the route picks by backend.
"""

from __future__ import annotations

import os
import types
import unittest
from unittest import mock

from jarvis_voice import action_checks, desk, desktop, hands, input_watch, mac_desk, screen_desks, uia


class Box:
    def __init__(self, **kw):
        self.__dict__.update(kw)


def rect(x, y, w, h):
    return Box(origin=Box(x=x, y=y), size=Box(width=w, height=h))


class FakeQuartz(types.SimpleNamespace):
    """The Quartz calls mac_desk.Api makes. Displays: 1 = main 1440x900 points at 2x; 2 = 1920x1080 at 1x on the left."""

    def __init__(self):
        super().__init__()
        for name in ("kCGEventMouseMoved", "kCGEventLeftMouseDown", "kCGEventLeftMouseUp", "kCGEventLeftMouseDragged",
                     "kCGEventRightMouseDown", "kCGEventRightMouseUp", "kCGEventRightMouseDragged", "kCGEventOtherMouseDown",
                     "kCGEventOtherMouseUp", "kCGEventOtherMouseDragged", "kCGMouseButtonLeft", "kCGMouseButtonRight",
                     "kCGMouseButtonCenter"):
            setattr(self, name, name)
        self.kCGWindowListOptionOnScreenOnly, self.kCGWindowListExcludeDesktopElements = 1, 16
        self.kCGNullWindowID, self.kCGWindowImageDefault = 0, 0
        self.kCGEventSourceStateHIDSystemState, self.kCGHIDEventTap = 1, 0
        self.kCGEventSourceUserData, self.kCGMouseEventClickState, self.kCGScrollEventUnitLine = 42, 1, 0
        self.displays = {1: (0, 0, 1440, 900, 2.0), 2: (-1920, 0, 1920, 1080, 1.0)}
        self.screen_ok = True
        self.listen_ok = False
        self.windows: list[dict] = []
        self.posted: list[dict] = []
        self.image_none = False
        self.pointer = (100, 100)
        self.grabs: list[tuple] = []

    def CGGetActiveDisplayList(self, most, _a, _b):
        ids = list(self.displays)[:most]
        return 0, ids, len(ids)

    def CGMainDisplayID(self):
        return 1

    def CGDisplayBounds(self, did):
        x, y, w, h, _s = self.displays[did]
        return rect(x, y, w, h)

    def CGDisplayCopyDisplayMode(self, did):
        return did

    def CGDisplayModeGetPixelWidth(self, mode):
        _x, _y, w, _h, scale = self.displays[mode]
        return int(w * scale)

    def CGPreflightScreenCaptureAccess(self):
        return self.screen_ok

    def CGPreflightListenEventAccess(self):
        return self.listen_ok

    def CGRectMake(self, x, y, w, h):
        return (x, y, w, h)

    def CGWindowListCreateImage(self, area, _opts, _wid, _flags):
        self.grabs.append(area)
        if self.image_none:
            return None
        x, _y, w, h = area
        scale = 2 if x >= 0 else 1
        return Box(w=int(w * scale), h=int(h * scale))

    def CGImageGetWidth(self, image):
        return image.w

    def CGImageGetHeight(self, image):
        return image.h

    def CGImageGetBytesPerRow(self, image):
        return image.w * 4

    def CGImageGetDataProvider(self, image):
        return image

    def CGDataProviderCopyData(self, image):
        return bytes([255]) * (image.w * image.h * 4)

    def CGWindowListCopyWindowInfo(self, _opts, _wid):
        return self.windows

    def CGEventSourceCreate(self, _state):
        return "source"

    def CGEventCreateMouseEvent(self, src, kind, pos, button):
        return {"kind": kind, "pos": pos, "button": button, "fields": {}, "src": src}

    def CGEventCreateScrollWheelEvent(self, src, unit, count, dy, dx):
        return {"kind": "scroll", "dy": dy, "dx": dx, "count": count, "fields": {}}

    def CGEventCreateKeyboardEvent(self, src, code, down):
        return {"kind": "key", "code": code, "down": down, "fields": {}}

    def CGEventKeyboardSetUnicodeString(self, event, units, text):
        event["text"], event["units"] = text, units

    def CGEventSetIntegerValueField(self, event, field, value):
        event["fields"][field] = value

    def CGEventSetFlags(self, event, flags):
        event["flags"] = flags

    def CGEventPost(self, tap, event):
        self.posted.append(event)

    def CGEventCreate(self, _src):
        return "now"

    def CGEventGetLocation(self, _event):
        return Box(x=self.pointer[0], y=self.pointer[1])


class FakeApp:
    def __init__(self, pid, name):
        self.pid, self.name = pid, name

    def processIdentifier(self):
        return self.pid

    def localizedName(self):
        return self.name


class FakeAppKit(types.SimpleNamespace):
    def __init__(self):
        super().__init__()
        self.front = FakeApp(500, "TextEdit")
        kit = self

        class Workspace:
            @staticmethod
            def sharedWorkspace():
                return Workspace()

            def frontmostApplication(self):
                return kit.front

        self.NSWorkspace = Workspace


class El:
    """An Accessibility element: attributes by name (AXPosition / AXSize are (x, y) / (w, h))."""

    def __init__(self, pid=500, **attrs):
        self.pid, self.attrs, self.pressed = pid, attrs, 0


class FakeAX(types.SimpleNamespace):
    def __init__(self):
        super().__init__()
        self.kAXValueCGPointType, self.kAXValueCGSizeType = 1, 2
        self.trusted = True
        self.focused: El | None = None
        self.apps: dict[int, El] = {}

    def AXIsProcessTrusted(self):
        return self.trusted

    def AXUIElementCreateSystemWide(self):
        return El(pid=0, AXFocusedUIElement=self.focused)

    def AXUIElementCreateApplication(self, pid):
        return self.apps.get(pid, El(pid=pid))

    def AXUIElementCopyAttributeValue(self, element, name, _none):
        value = element.attrs.get(name)
        if name in ("AXPosition", "AXSize") and value is not None:
            value = ("point" if name == "AXPosition" else "size", value)
        return (0, value) if value is not None else (-25212, None)

    def AXValueGetValue(self, value, kind, _none):
        tag, (a, b) = value
        if tag == "point":
            return True, Box(x=a, y=b)
        return True, Box(width=a, height=b)

    def AXUIElementGetPid(self, element, _none):
        return 0, element.pid

    def AXUIElementPerformAction(self, element, action):
        element.pressed += 1
        return 0


def win(number, pid, app, title, x, y, w, h, layer=0):
    return {"kCGWindowNumber": number, "kCGWindowOwnerPID": pid, "kCGWindowOwnerName": app, "kCGWindowName": title,
            "kCGWindowLayer": layer, "kCGWindowAlpha": 1.0, "kCGWindowBounds": {"X": x, "Y": y, "Width": w, "Height": h}}


def make(**kw):
    q, kit, ax = FakeQuartz(), FakeAppKit(), FakeAX()
    api = mac_desk.Api({"Quartz": q, "AppKit": kit, "ApplicationServices": ax})
    return mac_desk.MacDesk(api=api, **kw), q, kit, ax


class RouteTest(unittest.TestCase):
    def test_route_needs_pyobjc_and_names_what_is_missing(self):
        env = {}
        self.assertEqual(mac_desk.route(env, find=lambda n: True, on_mac=lambda: True), ("macos", ""))
        kind, why = mac_desk.route(env, find=lambda n: n != "ApplicationServices", on_mac=lambda: True)
        self.assertEqual(kind, "")
        self.assertIn("ApplicationServices", why)
        self.assertIn("engines:setup", why)

    def test_route_is_silent_off_a_mac_and_off_when_switched_off(self):
        self.assertEqual(mac_desk.route({}, find=lambda n: True, on_mac=lambda: False), ("", ""))
        self.assertEqual(mac_desk.route({"JARVIS_SCREEN_HANDS": "off"}, find=lambda n: True, on_mac=lambda: True)[0], "")

    def test_the_resolver_picks_the_mac_desk_by_backend(self):
        with mock.patch.object(screen_desks.hostos, "on_windows", return_value=False), \
             mock.patch.object(screen_desks.hostos, "on_linux", return_value=False), \
             mock.patch("jarvis_voice.linux_hands.route", return_value=("", "")), \
             mock.patch.object(mac_desk, "route", return_value=("macos", "")), \
             mock.patch.object(screen_desks, "_shared", None):
            self.assertEqual(screen_desks.route(), ("macos", ""))
            self.assertTrue(screen_desks.any_supported())
            self.assertEqual(screen_desks.unavailable_reason(), "")
            self.assertIsInstance(screen_desks.shared_desk(), mac_desk.MacDesk)
            self.assertIsInstance(screen_desks.reads_desk(), mac_desk.MacDesk)
        with mock.patch.object(screen_desks.hostos, "on_windows", return_value=False), \
             mock.patch("jarvis_voice.linux_hands.route", return_value=("", "")), \
             mock.patch.object(mac_desk, "route", return_value=("", "the voice runtime has no pyobjc")), \
             mock.patch.object(screen_desks, "_shared", None):
            self.assertFalse(screen_desks.any_supported())
            self.assertEqual(screen_desks.unavailable_reason(), "unavailable: the voice runtime has no pyobjc")
            self.assertIsNone(screen_desks.shared_desk())

    def test_windows_needs_no_desk_object(self):
        with mock.patch.object(screen_desks.hostos, "on_windows", return_value=True):
            self.assertEqual(screen_desks.route(), ("windows", ""))
            self.assertIsNone(screen_desks.shared_desk())

    def test_the_finder_follows_the_desk(self):
        d, *_ = make()
        self.assertIsInstance(screen_desks.finder_for(d), mac_desk.MacFinder)

    def test_missing_pyobjc_is_dependency_missing_never_a_crash(self):
        api = mac_desk.Api()
        with mock.patch("importlib.import_module", side_effect=ImportError("No module named 'Quartz'")):
            with self.assertRaises(mac_desk.MacDeskError) as got:
                api.load()
        self.assertEqual(got.exception.code, mac_desk.DEPENDENCY_MISSING)
        with mock.patch("importlib.import_module", side_effect=ImportError("No module named 'Quartz'")):
            self.assertIsNone(mac_desk.Api().accessibility_trusted(), "unknown, never True")
            self.assertIsNone(mac_desk.Api().screen_capture_allowed())


class ScreensTest(unittest.TestCase):
    def test_displays_in_points_main_first(self):
        d, *_ = make()
        screens = d.screens()
        self.assertEqual([(s.left, s.top, s.width, s.height, s.primary) for s in screens],
                         [(0, 0, 1440, 900, True), (-1920, 0, 1920, 1080, False)])

    def test_retina_grab_is_in_pixels_and_covers_the_points_asked(self):
        d, q, *_ = make()
        image, hidden = d.grab((0, 0, 1440, 900))
        self.assertEqual(image.size, (2880, 1800))   # 2 pixels per point
        self.assertEqual(int(hidden), 0)
        self.assertEqual(q.grabs, [(0, 0, 1440, 900)])

    def test_hands_shot_maps_back_to_points(self):
        d, *_ = make()
        h = hands.Hands(d)
        try:
            grab = h.grab((0, 0, 1440, 900))
            self.assertEqual(grab.area, (0, 0, 1440, 900))
            self.assertEqual(hands.to_desktop(0.5, 0.5, grab.area), (720, 450))
        finally:
            h._pool.shutdown(wait=False)  # noqa: SLF001

    def test_no_screen_recording_is_permission_denied_not_a_wallpaper(self):
        d, q, *_ = make()
        q.screen_ok = False
        with self.assertRaises(mac_desk.MacDeskError) as got:
            d.grab((0, 0, 100, 100))
        self.assertEqual(got.exception.code, mac_desk.PERMISSION_DENIED)
        self.assertIn("Screen Recording", str(got.exception))
        self.assertEqual(q.grabs, [], "no picture is taken without the permission")

    def test_without_the_preflight_reader_hidden_titles_mean_denied(self):
        d, q, *_ = make()
        del FakeQuartz.CGPreflightScreenCaptureAccess
        try:
            q.windows = [win(7, 900, "Safari", "", 0, 0, 800, 600)]
            self.assertFalse(d.capture_allowed())
            q.windows = [win(7, 900, "Safari", "Apple", 0, 0, 800, 600)]
            self.assertTrue(d.capture_allowed())
        finally:
            FakeQuartz.CGPreflightScreenCaptureAccess = lambda self: self.screen_ok

    def test_screencapture_fallback_and_its_failure(self):
        d, q, *_ = make(which=lambda name: "/usr/sbin/screencapture" if name == "screencapture" else None)
        q.image_none = True
        calls = []

        def run(args):
            calls.append(args)
            from PIL import Image

            Image.new("RGB", (20, 10), (9, 9, 9)).save(args[-1])
            return Box(returncode=0, stderr="")

        d._run = run  # noqa: SLF001
        image, _hidden = d.grab((5, 6, 10, 5))
        self.assertEqual(image.size, (20, 10))
        self.assertIn("-x", calls[0])
        self.assertIn("-R5,6,10,5", calls[0])
        d._run = lambda args: Box(returncode=1, stderr="could not create image")  # noqa: SLF001
        with self.assertRaises(mac_desk.MacDeskError):
            d.grab((5, 6, 10, 5))

    def test_private_window_blacked_out_by_its_own_rectangle_at_retina_scale(self):
        d, q, kit, _ax = make()
        q.windows = [win(3, 500, "TextEdit", "notes", 0, 0, 400, 300),
                     win(4, 600, "Google Chrome", "New Incognito Tab", 100, 100, 200, 100),
                     win(5, 700, "Dock", "", 0, 880, 1440, 20, layer=20)]
        image, hidden = d.grab((0, 0, 400, 300))
        self.assertEqual(int(hidden), 1)
        self.assertFalse(getattr(hidden, "whole", False))
        self.assertEqual(image.getpixel((250, 250)), (0, 0, 0))     # inside (100..300, 100..200) points at 2x
        self.assertEqual(image.getpixel((50, 50)), (255, 255, 255))  # outside it
        self.assertEqual(image.getpixel((700, 500)), (255, 255, 255))


class InputTest(unittest.TestCase):
    def test_every_input_is_refused_without_accessibility(self):
        d, q, _kit, ax = make()
        ax.trusted = False
        for call in (lambda: d.move(1, 1), lambda: d.button("left", True), lambda: d.wheel("up"),
                     lambda: d.key(0x41, True), lambda: d.char("a"), lambda: d.insert("নমস্কার")):
            with self.assertRaises(mac_desk.MacDeskError) as got:
                call()
            self.assertEqual(got.exception.code, mac_desk.PERMISSION_DENIED)
            self.assertIn("Accessibility", str(got.exception))
        self.assertEqual(q.posted, [], "nothing is posted (macOS would drop it silently)")

    def test_click_double_click_and_drag(self):
        clock = [0.0]
        d, q, *_ = make(clock=lambda: clock[0])
        d.move(10, 20)
        d.button("left", True)
        d.button("left", False)
        clock[0] = 0.1
        d.button("left", True)
        d.button("left", False)
        kinds = [(e["kind"], e["fields"].get(1)) for e in q.posted]
        self.assertEqual(kinds, [("kCGEventMouseMoved", None), ("kCGEventLeftMouseDown", 1), ("kCGEventLeftMouseUp", 1),
                                 ("kCGEventLeftMouseDown", 2), ("kCGEventLeftMouseUp", 2)])
        q.posted.clear()
        clock[0] = 5.0
        d.button("left", True)
        d.move(30, 40)
        d.button("left", False)
        self.assertEqual([e["kind"] for e in q.posted], ["kCGEventLeftMouseDown", "kCGEventLeftMouseDragged", "kCGEventLeftMouseUp"])
        self.assertEqual(q.posted[0]["fields"][1], 1, "a press long after the last is a single click again")
        self.assertEqual(q.posted[1]["pos"], (30.0, 40.0))

    def test_every_event_carries_the_hands_tag(self):
        d, q, *_ = make()
        d.move(1, 2)
        d.wheel("down")
        d.key(0x0D, True)
        d.char("x")
        self.assertTrue(q.posted)
        for event in q.posted:
            self.assertEqual(event["fields"][42], input_watch.INPUT_TAG)

    def test_keys_map_to_mac_codes_and_modifiers_set_flags(self):
        d, q, *_ = make()
        d.key(0x5B, True)     # Win / Cmd
        d.key(0x53, True)     # S
        d.key(0x53, False)
        d.key(0x5B, False)
        self.assertEqual([(e["code"], e["down"], e["flags"]) for e in q.posted],
                         [(0x37, True, 0x100000), (0x01, True, 0x100000), (0x01, False, 0x100000), (0x37, False, 0)])

    def test_every_key_the_brain_may_name_has_a_mac_key_or_says_why(self):
        for name, code in hands._VK.items():  # noqa: SLF001
            try:
                mac_desk.keycode_for_vk(code)
            except mac_desk.MacDeskError as error:
                self.assertIn("cannot be pressed on a Mac", str(error), name)
        with self.assertRaises(mac_desk.MacDeskError):
            mac_desk.keycode_for_vk(0xB3)   # play / pause: no Mac key code

    def test_typing_any_language_goes_as_unicode_text_in_small_pieces(self):
        d, q, *_ = make()
        d.char("\n")
        d.insert("নমস্কার 😀" * 3)
        self.assertEqual(q.posted[0]["code"], 0x24)
        texts = [e for e in q.posted if "text" in e]
        self.assertEqual("".join(e["text"] for e in texts if e["down"]), "নমস্কার 😀" * 3)
        self.assertTrue(all(e["units"] <= mac_desk.UNICODE_CHUNK for e in texts))
        self.assertTrue(all(e.get("flags") == 0 for e in texts), "held modifiers never change typed text")

    def test_hands_see_the_user_move_the_mouse(self):
        d, q, *_ = make()
        h = hands.Hands(d)
        try:
            h._move(200, 200)  # noqa: SLF001
            q.pointer = (200, 200)
            self.assertFalse(h.user_moved())
            q.pointer = (600, 500)
            self.assertTrue(h.user_moved())
        finally:
            h._pool.shutdown(wait=False)  # noqa: SLF001

    def test_the_emergency_latch_still_stops_mac_hands(self):
        d, q, *_ = make()
        h = hands.Hands(d)
        try:
            hands.latch_stop()
            with self.assertRaises(hands.HandsStopped):
                h.click(10, 10)
            self.assertEqual(q.posted, [])
        finally:
            hands.release_stop()
            h._pool.shutdown(wait=False)  # noqa: SLF001


class DeskReadsTest(unittest.TestCase):
    def test_front_window_and_open_windows(self):
        d, q, kit, _ax = make()
        q.windows = [win(9, 600, "Safari", "Apple", 0, 0, 800, 600), win(3, 500, "TextEdit", "notes", 10, 10, 400, 300)]
        front = d.front_window()
        self.assertEqual((front.hwnd, front.title, front.exe, front.pid), (3, "notes", "TextEdit", 500))
        opened = d.open_windows()
        self.assertEqual([(w.handle, w.front, w.rect) for w in opened], [(9, False, (0, 0, 800, 600)), (3, True, (10, 10, 410, 310))])

    def test_focused_password_box_is_flagged_and_refused_for_typing(self):
        d, _q, _kit, ax = make()
        ax.focused = El(AXRole="AXTextField", AXSubrole="AXSecureTextField", AXTitle="Password", AXPosition=(5, 5), AXSize=(100, 20))
        got = d.focused()
        self.assertEqual((got.role, got.password, got.rect), ("Edit", True, (5, 5, 105, 25)))
        self.assertTrue(d.focused_password())
        self.assertTrue(d.field_check().password)

    def test_a_box_named_for_a_code_counts_as_a_credential(self):
        d, _q, _kit, ax = make()
        ax.focused = El(AXRole="AXTextField", AXTitle="One-time code", AXPosition=(5, 5), AXSize=(100, 20))
        check = d.field_check()
        self.assertFalse(check.password)
        self.assertTrue(check.credential)

    def test_unreadable_focus_is_unknown_and_never_go_ahead(self):
        d, _q, _kit, ax = make()
        ax.trusted = False
        self.assertIsNone(d.focused())
        self.assertIsNone(d.focused_password())
        self.assertTrue(d.field_check().failed)

    def test_desk_current_is_the_mac_desk_on_a_mac(self):
        d, *_ = make()
        with mock.patch.object(desk.hostos, "on_windows", return_value=False), \
             mock.patch.object(screen_desks, "reads_desk", return_value=d):
            self.assertIs(desk.current(), d)


class FinderTest(unittest.TestCase):
    def _tree(self, ax):
        password = El(AXRole="AXTextField", AXSubrole="AXSecureTextField", AXTitle="Password", AXPosition=(10, 40), AXSize=(200, 20))
        ok = El(AXRole="AXButton", AXTitle="Sign in", AXPosition=(10, 80), AXSize=(80, 24), AXEnabled=True)
        off = El(AXRole="AXButton", AXTitle="Help", AXPosition=(100, 80), AXSize=(80, 24), AXEnabled=False)
        label = El(AXRole="AXStaticText", AXValue="Welcome", AXPosition=(10, 10), AXSize=(80, 20))
        group = El(AXRole="AXGroup", AXChildren=[password, ok, off])
        window = El(AXRole="AXWindow", AXTitle="Login", AXChildren=[label, group])
        ax.apps[500] = El(AXFocusedWindow=window)
        return ok

    def test_snapshot_lists_controls_with_places_and_flags_the_password_box(self):
        d, q, _kit, ax = make()
        q.windows = [win(3, 500, "TextEdit", "Login", 0, 0, 400, 300)]
        self._tree(ax)
        finder = mac_desk.MacFinder(d)
        snap = finder.snapshot()
        self.assertEqual(snap.window, 3)
        self.assertEqual([(e.role, e.name, e.enabled, e.is_password) for e in snap.elements],
                         [("Edit", "Password", True, True), ("Button", "Sign in", True, False), ("Button", "Help", False, False)])
        self.assertEqual(snap.elements[1].center(), (50, 92))
        self.assertTrue(finder.positions)

    def test_reachable_only_while_the_app_is_in_front_and_uncovered(self):
        d, q, kit, ax = make()
        q.windows = [win(3, 500, "TextEdit", "Login", 0, 0, 400, 300)]
        self._tree(ax)
        finder = mac_desk.MacFinder(d)
        snap = finder.snapshot()
        button = snap.elements[1]
        self.assertTrue(finder.reachable(snap, button))
        q.windows.insert(0, win(8, 777, "Notes", "x", 0, 70, 300, 50))   # another app's window over the button
        self.assertFalse(finder.reachable(snap, button))
        q.windows.pop(0)
        kit.front = FakeApp(777, "Notes")
        self.assertFalse(finder.reachable(snap, button))

    def test_private_window_in_front_is_never_read(self):
        d, q, kit, ax = make()
        kit.front = FakeApp(500, "1Password")
        q.windows = [win(3, 500, "1Password", "Vault", 0, 0, 400, 300)]
        self._tree(ax)
        self.assertEqual(mac_desk.MacFinder(d).snapshot().error, uia.PRIVATE)

    def test_no_accessibility_says_so_and_lists_nothing(self):
        d, _q, _kit, ax = make()
        ax.trusted = False
        snap = mac_desk.MacFinder(d).snapshot()
        self.assertEqual(snap.elements, [])
        self.assertIn("Accessibility", snap.error)

    def test_screen_tools_pick_the_mac_finder_for_a_mac_desk(self):
        from jarvis_voice import screen

        d, *_ = make()
        h = types.SimpleNamespace(_desk=d)
        self.assertIsInstance(screen.ScreenTools._default_finder(h), mac_desk.MacFinder)  # noqa: SLF001


class PermissionsTest(unittest.TestCase):
    def test_permissions_are_read_without_a_prompt(self):
        d, q, _kit, ax = make()
        q.listen_ok = True
        self.assertEqual(d.permissions(), {"accessibility": True, "screen_recording": True, "input_monitoring": True})
        ax.trusted, q.screen_ok, q.listen_ok = False, False, False
        self.assertEqual(d.permissions(), {"accessibility": False, "screen_recording": False, "input_monitoring": False})

    def test_the_module_never_asks_for_a_permission(self):
        with open(mac_desk.__file__, encoding="utf-8") as handle:
            source = handle.read()
        for prompt in ("CGRequestScreenCaptureAccess(", "CGRequestListenEventAccess(", "AXIsProcessTrustedWithOptions("):
            self.assertNotIn(prompt, source)


if __name__ == "__main__":
    unittest.main()

"""Private windows never reach the agent's picture (desktop_layout), with stand-ins.

No real window is listed and no real screenshot is taken: user32 / kernel32 /
dwmapi are small recorders, and the screen grab is a white picture.

Run:
  computer-runtime\\venv\\Scripts\\python.exe -m unittest discover -s jarvis-computer/tests
"""

import ctypes
import os
import sys
import unittest
from unittest import mock

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))

import desktop_layout as dl  # noqa: E402

OWNER_PC = [(-1920, -48, 1920, 1080, False), (0, 0, 1920, 1080, True)]
SINGLE = [(0, 0, 1920, 1080, True)]
WHITE, BLACK = (255, 255, 255), (0, 0, 0)


class PrivacyRule(unittest.TestCase):
    def test_private_browsing_titles_of_each_browser(self):
        for title in (
            "New Incognito tab - Google Chrome",
            "Bank - Google Chrome (Incognito)",
            "New InPrivate tab - [InPrivate] - Microsoft Edge",
            "Mozilla Firefox Private Browsing",
            "Start Page - Mozilla Firefox (Private Browsing)",
            "New Private Window - Brave",
            "INCOGNITO",
            "private   window".replace("   ", " "),
        ):
            self.assertTrue(dl.is_private(title), title)

    def test_ordinary_titles_are_not_private(self):
        for title in (
            "", "Notepad", "Privacy settings - Google Chrome", "Private notes.txt - Notepad",
            "incognitomode.txt", "My inprivately held shares.xlsx", "Windows", "Browsing history",
        ):
            self.assertFalse(dl.is_private(title), title)

    def test_password_managers_by_program_name(self):
        for exe in (
            r"C:\Program Files\Bitwarden\Bitwarden.exe",
            r"C:\Users\someone\AppData\Local\1Password\app\8\1Password.exe",
            "C:/Program Files/KeePassXC/KeePassXC.exe",
            "/usr/bin/keepassxc",
            "/opt/Enpass/Enpass",
            "KEEPASS.EXE",
            "lastpass",
            "dashlane.exe",
            "/snap/bin/nordpass/",          # a trailing separator is not part of the name
        ):
            self.assertTrue(dl.is_private("Vault", exe), exe)

    def test_other_programs_are_not_private(self):
        for exe in (
            "notepad.exe", r"C:\Windows\explorer.exe", "/usr/bin/firefox",
            r"C:\keepass\notepad.exe",       # the folder is not the program
            "bitwarden-installer.exe", "keepass.exe.bak", "", None,
        ):
            self.assertFalse(dl.is_private("Notes", exe), repr(exe))

    def test_either_rule_alone_is_enough(self):
        self.assertTrue(dl.is_private("Incognito", "chrome.exe"))
        self.assertTrue(dl.is_private("", "bitwarden.exe"))
        self.assertFalse(dl.is_private("", ""))

    def test_missing_or_odd_values_do_not_raise(self):
        self.assertFalse(dl.is_private(None))
        self.assertFalse(dl.is_private(None, None))
        self.assertFalse(dl.is_private(123, 456))
        self.assertTrue(dl.is_private(None, "KeePass.exe"))


class Blanking(unittest.TestCase):
    def image(self, size=(200, 100)):
        return Image.new("RGB", size, WHITE)

    def test_only_the_rect_is_painted_and_right_bottom_are_outside_it(self):
        image = self.image()
        self.assertEqual(dl.blank(image, [(10, 20, 50, 60)], (0, 0)), 1)
        self.assertEqual(image.getpixel((10, 20)), BLACK)
        self.assertEqual(image.getpixel((49, 59)), BLACK)
        self.assertEqual(image.getpixel((50, 59)), WHITE)
        self.assertEqual(image.getpixel((49, 60)), WHITE)
        self.assertEqual(image.getpixel((9, 20)), WHITE)
        self.assertEqual(image.getpixel((10, 19)), WHITE)

    def test_a_rect_that_hangs_over_the_edge_is_cut_to_the_picture(self):
        image = self.image()
        self.assertEqual(dl.blank(image, [(-50, -50, 20, 20), (180, 80, 900, 900)], (0, 0)), 2)
        self.assertEqual(image.getpixel((0, 0)), BLACK)
        self.assertEqual(image.getpixel((19, 19)), BLACK)
        self.assertEqual(image.getpixel((20, 20)), WHITE)
        self.assertEqual(image.getpixel((199, 99)), BLACK)
        self.assertEqual(image.getpixel((179, 79)), WHITE)

    def test_rects_outside_the_picture_or_empty_are_not_counted(self):
        image = self.image()
        rects = [(-100, 0, -10, 50), (200, 0, 300, 50), (0, 100, 50, 200), (0, -30, 50, 0), (40, 40, 40, 80), (60, 70, 90, 70), (90, 10, 80, 20)]
        self.assertEqual(dl.blank(image, rects, (0, 0)), 0)
        self.assertEqual(image.getcolors(), [(200 * 100, WHITE)])

    def test_origin_moves_desktop_pixels_into_the_picture(self):
        image = self.image((300, 100))
        # The picture's top-left is desktop pixel (-200, -50).
        self.assertEqual(dl.blank(image, [(-200, -50, -190, -40), (50, 0, 60, 10)], (-200, -50)), 2)
        self.assertEqual(image.getpixel((0, 0)), BLACK)
        self.assertEqual(image.getpixel((9, 9)), BLACK)
        self.assertEqual(image.getpixel((10, 10)), WHITE)
        self.assertEqual(image.getpixel((250, 50)), BLACK)
        self.assertEqual(image.getpixel((249, 50)), WHITE)

    def test_a_window_over_the_whole_picture_blanks_all_of_it(self):
        image = self.image()
        self.assertEqual(dl.blank(image, [(-5, -5, 5000, 5000)], (0, 0)), 1)
        self.assertEqual(image.getcolors(), [(200 * 100, BLACK)])

    def test_no_rects_changes_nothing(self):
        image = self.image()
        self.assertEqual(dl.blank(image, [], (0, 0)), 0)
        self.assertEqual(image.getcolors(), [(200 * 100, WHITE)])


class LayoutEdges(unittest.TestCase):
    def test_screens_without_a_size_are_dropped(self):
        screens = dl.order([(0, 0, 0, 1080, True), (100, 0, 800, 0, False), (0, 0, 1280, 720, False)])
        self.assertEqual([(s.number, s.width, s.height, s.primary, s.scale) for s in screens], [(1, 1280, 720, False, 1.0)])

    def test_numbering_is_main_first_then_left_to_right_then_top_to_bottom(self):
        screens = dl.order([(1920, 0, 800, 600, False), (0, -600, 800, 600, False), (0, 600, 800, 600, False), (0, 0, 1920, 600, True, 1.25)])
        self.assertEqual([(s.left, s.top) for s in screens], [(0, 0), (0, -600), (0, 600), (1920, 0)])
        self.assertEqual([s.number for s in screens], [1, 2, 3, 4])
        self.assertEqual(screens[0].scale, 1.25)

    def test_no_screens(self):
        self.assertEqual(dl.order([]), [])
        self.assertEqual(dl.bounds([]), (0, 0, 0, 0))
        self.assertEqual(dl.stuck_corners([]), [])
        self.assertIsNone(dl.screen_at([], 0, 0))
        self.assertEqual(dl.layout_key([]), ())
        # With no screen list the box alone decides the picture.
        self.assertEqual(dl.picture_size([], (0, 0, 3840, 2160)), (1920, 1080))
        self.assertEqual(dl.picture_size([], (0, 0, 0, 0)), (1, 1))

    def test_a_screen_holds_its_left_top_edge_but_not_its_right_bottom_edge(self):
        one = dl.order(SINGLE)[0]
        self.assertEqual((one.right, one.bottom), (1920, 1080))
        self.assertTrue(one.contains(0, 0))
        self.assertTrue(one.contains(1919.9, 1079.9))
        self.assertFalse(one.contains(1920, 0))
        self.assertFalse(one.contains(0, 1080))
        self.assertFalse(one.contains(-1, 0))

    def test_screen_at_picks_the_screen_under_the_point(self):
        screens = dl.order(OWNER_PC)
        self.assertEqual(dl.screen_at(screens, -1, 500).number, 2)
        self.assertEqual(dl.screen_at(screens, 0, 500).number, 1)
        self.assertIsNone(dl.screen_at(screens, -1, 1050))     # under the left screen, which sits 48 px higher
        self.assertIsNone(dl.screen_at(screens, 5000, 5000))

    def test_side_by_side_screens_share_no_emergency_corner_at_the_join(self):
        corners = dl.stuck_corners(dl.order([(0, 0, 1000, 800, True), (1000, 0, 1000, 800, False)]))
        self.assertEqual(set(corners), {(0, 0), (0, 799), (1999, 0), (1999, 799)})
        self.assertEqual(len(corners), len(set(corners)))

    def test_layout_key_sees_a_move_a_resize_a_new_main_screen_and_a_rescale(self):
        base = dl.layout_key(dl.order([(0, 0, 1920, 1080, True, 1.0), (1920, 0, 1920, 1080, False, 1.0)]))
        for other in (
            [(0, 0, 1920, 1080, True, 1.0), (1920, 10, 1920, 1080, False, 1.0)],
            [(0, 0, 1920, 1080, True, 1.0), (1920, 0, 1280, 1024, False, 1.0)],
            [(0, 0, 1920, 1080, False, 1.0), (1920, 0, 1920, 1080, True, 1.0)],
            [(0, 0, 1920, 1080, True, 1.0), (1920, 0, 1920, 1080, False, 1.5)],
        ):
            self.assertNotEqual(dl.layout_key(dl.order(other)), base, other)
        self.assertEqual(dl.layout_key(dl.order([(1920, 0, 1920, 1080, False), (0, 0, 1920, 1080, True)])), base)

    def test_picture_never_grows_a_small_screen(self):
        self.assertEqual(dl.picture_size(dl.order([(0, 0, 1280, 720, True)]), (0, 0, 1280, 720)), (1280, 720))
        self.assertEqual(dl.picture_size(dl.order([(0, 0, 3840, 2160, True)]), (0, 0, 3840, 2160)), (1920, 1080))


class GrabDesktop(unittest.TestCase):
    """grab_desktop with a white stand-in for the screen grab."""

    def setUp(self):
        self.grabs = []

        def fake_grab(bbox=None, all_screens=False, **_k):
            self.grabs.append((bbox, all_screens))
            size = (bbox[2] - bbox[0], bbox[3] - bbox[1]) if bbox else (640, 480)
            return Image.new("RGB", size, WHITE)

        from PIL import ImageGrab

        patcher = mock.patch.object(ImageGrab, "grab", fake_grab)
        patcher.start()
        self.addCleanup(patcher.stop)

    def patch(self, screens, private):
        for name, value in (("read_screens", lambda: dl.order(screens)), ("private_windows", lambda: list(private))):
            patcher = mock.patch.object(dl, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_private_window_on_the_left_screen_is_black_in_the_picture(self):
        self.patch(OWNER_PC, [(-1500, 100, -700, 700)])
        image, origin, hidden = dl.grab_desktop()
        self.assertEqual(self.grabs, [((-1920, -48, 1920, 1080), True)])    # every screen, in one picture
        self.assertEqual((image.size, origin, hidden), ((3840, 1128), (-1920, -48), 1))
        # Desktop (-1500, 100) is picture (420, 148).
        self.assertEqual(image.getpixel((420, 148)), BLACK)
        self.assertEqual(image.getpixel((1219, 747)), BLACK)
        self.assertEqual(image.getpixel((419, 148)), WHITE)
        self.assertEqual(image.getpixel((1220, 748)), WHITE)
        self.assertEqual(image.getpixel((3000, 500)), WHITE)                 # the main screen is untouched

    def test_a_private_window_across_two_screens_is_black_on_both(self):
        self.patch(OWNER_PC, [(-200, 200, 300, 400)])
        image, _origin, hidden = dl.grab_desktop()
        self.assertEqual(hidden, 1)
        self.assertEqual(image.getpixel((1720, 248)), BLACK)   # its left end, on the left screen
        self.assertEqual(image.getpixel((2219, 447)), BLACK)   # its right end, on the main screen
        self.assertEqual(image.getpixel((2220, 447)), WHITE)

    def test_several_private_windows_and_one_off_screen(self):
        self.patch(SINGLE, [(0, 0, 100, 100), (500, 500, 600, 600), (5000, 5000, 5100, 5100)])
        image, origin, hidden = dl.grab_desktop()
        self.assertEqual((origin, hidden), ((0, 0), 2))
        self.assertEqual(image.getpixel((50, 50)), BLACK)
        self.assertEqual(image.getpixel((550, 550)), BLACK)
        self.assertEqual(image.getpixel((300, 300)), WHITE)

    def test_nothing_private_leaves_the_picture_as_it_was(self):
        self.patch(SINGLE, [])
        image, origin, hidden = dl.grab_desktop()
        self.assertEqual((image.size, origin, hidden), ((1920, 1080), (0, 0), 0))
        self.assertEqual(image.getcolors(), [(1920 * 1080, WHITE)])

    def test_no_screen_list_falls_back_to_a_plain_grab_at_the_origin(self):
        self.patch([], [])
        image, origin, _hidden = dl.grab_desktop()
        self.assertEqual(self.grabs, [(None, False)])
        self.assertEqual((image.size, origin), ((640, 480), (0, 0)))

    def test_the_fallback_grab_blacks_out_private_windows_too(self):
        self.patch([], [(100, 100, 300, 200)])
        image, origin, hidden = dl.grab_desktop()
        self.assertEqual((origin, hidden), ((0, 0), 1))
        self.assertEqual(image.getpixel((150, 150)), BLACK)
        self.assertEqual(image.getpixel((299, 199)), BLACK)
        self.assertEqual(image.getpixel((300, 200)), WHITE)
        self.assertEqual(image.getpixel((50, 50)), WHITE)


class OffWindows(unittest.TestCase):
    def test_readers_are_empty_where_there_is_no_win32(self):
        with mock.patch.object(dl, "IS_WINDOWS", False):
            self.assertEqual(dl.read_screens(), [])
            self.assertEqual(dl.private_windows(), [])


# ── the Win32 readers, with recorders in place of the DLLs ──────────────────


class FakeUser32:
    def __init__(self, windows=None, monitors=None):
        self.windows = windows or {}
        self.monitors = monitors or {}

    def EnumWindows(self, callback, _data):  # noqa: N802 - Win32 name
        for hwnd in self.windows:
            callback(hwnd, 0)
        return 1

    def _w(self, hwnd):
        return self.windows[int(hwnd)]

    def IsWindowVisible(self, hwnd):  # noqa: N802
        return 1 if self._w(hwnd).get("visible", True) else 0

    def IsIconic(self, hwnd):  # noqa: N802
        return 1 if self._w(hwnd).get("minimised", False) else 0

    def GetWindowRect(self, hwnd, ref):  # noqa: N802
        rect = ref._obj
        rect.left, rect.top, rect.right, rect.bottom = self._w(hwnd)["rect"]
        return 1

    def GetWindowTextLengthW(self, hwnd):  # noqa: N802
        if self._w(hwnd).get("broken"):
            raise OSError("window went away")
        return len(self._w(hwnd).get("title", ""))

    def GetWindowTextW(self, hwnd, buffer, _n):  # noqa: N802
        buffer.value = self._w(hwnd).get("title", "")
        return len(buffer.value)

    def GetWindowThreadProcessId(self, hwnd, ref):  # noqa: N802
        ref._obj.value = self._w(hwnd).get("pid", 0)
        return 1

    def EnumDisplayMonitors(self, _dc, _clip, callback, _data):  # noqa: N802
        for handle in self.monitors:
            callback(handle, None, None, 0)
        return 1

    def GetMonitorInfoW(self, handle, ref):  # noqa: N802
        monitor = self.monitors[int(handle)]
        if monitor.get("gone"):
            return 0
        info = ref._obj
        r = info.rcMonitor
        r.left, r.top, r.right, r.bottom = monitor["rect"]
        info.dwFlags = 1 if monitor.get("primary") else 0
        return 1


class FakeKernel32:
    def __init__(self, exes):
        self.exes = exes
        self.opened = []
        self.closed = []

    def OpenProcess(self, _access, _inherit, pid):  # noqa: N802
        if pid not in self.exes:
            return 0                               # an elevated process: no access
        self.opened.append(pid)
        return 1000 + pid

    def QueryFullProcessImageNameW(self, handle, _flags, buffer, _size):  # noqa: N802
        exe = self.exes[int(handle) - 1000]
        if exe is None:
            return 0
        buffer.value = exe
        return 1

    def CloseHandle(self, handle):  # noqa: N802
        self.closed.append(int(handle))
        return 1


class FakeDwm:
    def __init__(self, windows, frames=True):
        self.windows = windows
        self.frames = frames

    def DwmGetWindowAttribute(self, hwnd, attribute, ref, _size):  # noqa: N802
        window = self.windows[int(hwnd)]
        if attribute == 14:
            ref._obj.value = 1 if window.get("cloaked") else 0
            return 0
        if not self.frames or "frame" not in window:
            return 1                               # no frame bounds: the caller falls back
        rect = ref._obj
        rect.left, rect.top, rect.right, rect.bottom = window["frame"]
        return 0


@unittest.skipUnless(os.name == "nt", "the window and monitor readers are Win32 (ctypes callbacks and structures)")
class PrivateWindowList(unittest.TestCase):
    EXES = {
        10: r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        20: r"C:\Program Files\Bitwarden\Bitwarden.exe",
        30: r"C:\Windows\notepad.exe",
        40: None,                                  # the name could not be read
    }

    def read(self, windows, dwm=True, frames=True):
        self.kernel = FakeKernel32(self.EXES)
        with mock.patch.object(dl, "_user32", FakeUser32(windows)), \
                mock.patch.object(dl, "_kernel32", self.kernel), \
                mock.patch.object(dl, "_dwmapi", FakeDwm(windows, frames) if dwm else None):
            return dl.private_windows()

    def test_incognito_and_password_manager_windows_are_listed_and_others_are_not(self):
        got = self.read({
            1: {"title": "New Incognito tab - Google Chrome", "pid": 10, "rect": (0, 0, 800, 600)},
            2: {"title": "Inbox - Google Chrome", "pid": 10, "rect": (100, 100, 900, 700)},
            3: {"title": "My vault", "pid": 20, "rect": (-1900, 0, -1000, 500)},
            4: {"title": "notes.txt - Notepad", "pid": 30, "rect": (50, 50, 400, 300)},
        })
        self.assertEqual(got, [(0, 0, 800, 600), (-1900, 0, -1000, 500)])
        self.assertEqual(self.kernel.closed, [1010, 1010, 1020, 1030])   # every process handle is closed again

    def test_a_password_manager_with_no_title_is_still_private(self):
        self.assertEqual(self.read({1: {"title": "", "pid": 20, "rect": (0, 0, 10, 10)}}), [(0, 0, 10, 10)])

    def test_windows_that_are_not_on_screen_are_left_out(self):
        got = self.read({
            1: {"title": "Incognito", "pid": 10, "rect": (0, 0, 800, 600), "visible": False},
            2: {"title": "Incognito", "pid": 10, "rect": (0, 0, 800, 600), "minimised": True},
            3: {"title": "Incognito", "pid": 10, "rect": (0, 0, 800, 600), "cloaked": True},   # another virtual desktop
            4: {"title": "Incognito", "pid": 10, "rect": (300, 300, 300, 900)},                # no width
            5: {"title": "Incognito", "pid": 10, "rect": (0, 500, 800, 400)},                  # upside down
        })
        self.assertEqual(got, [])
        self.assertEqual(self.kernel.opened, [])           # not even asked for their program

    def test_the_title_rule_holds_when_the_program_cannot_be_read(self):
        got = self.read({
            1: {"title": "Bank - [InPrivate] - Microsoft Edge", "pid": 99, "rect": (0, 0, 800, 600)},   # elevated: no handle
            2: {"title": "Private Browsing", "pid": 40, "rect": (10, 10, 20, 20)},                      # name query failed
            3: {"title": "Settings", "pid": 99, "rect": (0, 0, 5, 5)},
        })
        self.assertEqual(got, [(0, 0, 800, 600), (10, 10, 20, 20)])
        self.assertEqual(self.kernel.closed, [1040])

    def test_one_odd_window_does_not_stop_the_list(self):
        got = self.read({
            1: {"title": "x", "pid": 10, "rect": (0, 0, 5, 5), "broken": True},
            2: {"title": "Incognito", "pid": 10, "rect": (1, 2, 3, 4)},
        })
        self.assertEqual(got, [(1, 2, 3, 4)])

    def test_the_visible_frame_is_used_and_not_the_wider_window_rect(self):
        windows = {1: {"title": "Incognito", "pid": 10, "rect": (-8, -8, 1928, 1088), "frame": (0, 0, 1920, 1080)}}
        self.assertEqual(self.read(windows), [(0, 0, 1920, 1080)])
        # No frame bounds from the compositor, or no compositor library at all: the window rect.
        self.assertEqual(self.read(windows, frames=False), [(-8, -8, 1928, 1088)])
        self.assertEqual(self.read(windows, dwm=False), [(-8, -8, 1928, 1088)])

    def test_without_the_compositor_library_hidden_windows_are_still_left_out(self):
        got = self.read({
            1: {"title": "Incognito", "pid": 10, "rect": (0, 0, 800, 600), "minimised": True},
            2: {"title": "Incognito", "pid": 10, "rect": (5, 5, 50, 50)},
        }, dwm=False)
        self.assertEqual(got, [(5, 5, 50, 50)])

    def test_listed_windows_end_up_black_in_the_picture(self):
        windows = {
            1: {"title": "Incognito", "pid": 10, "rect": (100, 100, 300, 200)},
            2: {"title": "Report.docx - Word", "pid": 30, "rect": (400, 100, 600, 200)},
        }
        from PIL import ImageGrab

        self.kernel = FakeKernel32(self.EXES)
        monitors = {7: {"rect": (0, 0, 800, 600), "primary": True}}
        with mock.patch.object(dl, "_user32", FakeUser32(windows, monitors)), \
                mock.patch.object(dl, "_kernel32", self.kernel), \
                mock.patch.object(dl, "_dwmapi", FakeDwm(windows)), \
                mock.patch.object(dl, "_shcore", None), \
                mock.patch.object(ImageGrab, "grab", lambda bbox=None, all_screens=False: Image.new("RGB", (800, 600), WHITE)):
            image, origin, hidden = dl.grab_desktop()
        self.assertEqual((origin, hidden), ((0, 0), 1))
        self.assertEqual(image.getpixel((200, 150)), BLACK)
        self.assertEqual(image.getpixel((500, 150)), WHITE)


class FakeShcore:
    def __init__(self, dpi):
        self.dpi = dpi

    def GetDpiForMonitor(self, handle, _kind, dx, dy):  # noqa: N802
        value = self.dpi[int(handle)]
        if isinstance(value, Exception):
            raise value
        if value is None:
            return 1                               # the call failed
        dx._obj.value = dy._obj.value = value
        return 0


@unittest.skipUnless(os.name == "nt", "the window and monitor readers are Win32 (ctypes callbacks and structures)")
class ScreenReader(unittest.TestCase):
    MONITORS = {
        1: {"rect": (-1920, -48, 0, 1032)},
        2: {"rect": (0, 0, 2560, 1440), "primary": True},
        3: {"rect": (2560, 0, 4480, 1080)},
        4: {"rect": (0, 0, 0, 0), "gone": True},
    }

    def read(self, shcore):
        with mock.patch.object(dl, "_user32", FakeUser32(monitors=self.MONITORS)), mock.patch.object(dl, "_shcore", shcore):
            return dl.read_screens()

    def test_screens_come_back_numbered_with_their_scale(self):
        screens = self.read(FakeShcore({1: 96, 2: 144, 3: 120}))
        self.assertEqual([(s.number, s.left, s.top, s.width, s.height, s.primary, s.scale) for s in screens], [
            (1, 0, 0, 2560, 1440, True, 1.5),
            (2, -1920, -48, 1920, 1080, False, 1.0),
            (3, 2560, 0, 1920, 1080, False, 1.25),
        ])

    def test_scale_is_one_when_it_cannot_be_read(self):
        for shcore in (None, FakeShcore({1: None, 2: OSError("no"), 3: 0})):
            screens = self.read(shcore)
            self.assertEqual([s.scale for s in screens], [1.0, 1.0, 1.0])
            self.assertEqual(len(screens), 3)

    def test_the_emergency_corners_follow_what_was_read(self):
        corners = set(dl.stuck_corners(self.read(None)))
        self.assertNotIn((0, 0), corners)                  # leads onto the left screen
        self.assertIn((-1920, -48), corners)
        self.assertIn((4479, 0), corners)


if __name__ == "__main__":
    unittest.main()

"""desktop.py: the pure layout helpers' edges, and the two Windows readers with user32 / kernel32 /
dwmapi faked (no real window or monitor is read)."""

from __future__ import annotations

import ctypes
import unittest
from unittest import mock

from jarvis_voice import desktop
from jarvis_voice.desktop import Screen


class LayoutEdges(unittest.TestCase):
    def test_order_drops_screens_with_no_size(self) -> None:
        screens = desktop.order([(0, 0, 1920, 1080, True), (1920, 0, 0, 1080, False), (-1280, 0, 1280, 0, False)])
        self.assertEqual([s.region for s in screens], [(0, 0, 1920, 1080)])

    def test_bounds_of_nothing(self) -> None:
        self.assertEqual(desktop.bounds([]), (0, 0, 0, 0))

    def test_screens_stacked_above_or_below(self) -> None:
        main = Screen(1, 0, 0, 1920, 1080, True)
        self.assertEqual(desktop.relation(Screen(2, 0, -1080, 1920, 1080), main), "above screen 1")
        self.assertEqual(desktop.relation(Screen(3, 200, 1080, 1280, 720), main), "below screen 1")
        self.assertEqual(desktop.relation(Screen(4, 1920, 1080, 800, 600), main), "below and right of screen 1")
        self.assertEqual(desktop.describe([]), "")


class _Monitor:
    def __init__(self, left, top, right, bottom, primary=False, readable=True) -> None:
        self.rect = (left, top, right, bottom)
        self.primary = primary
        self.readable = readable


class FakeUser32:
    def __init__(self, monitors=(), windows=None) -> None:
        self.monitors = list(monitors)
        self.windows = windows or {}

    # Monitors
    def EnumDisplayMonitors(self, dc, clip, callback, data):  # noqa: N802
        for handle in range(1, len(self.monitors) + 1):
            if not callback(handle, None, None, 0):
                break
        return 1

    def GetMonitorInfoW(self, handle, ref):  # noqa: N802
        monitor = self.monitors[handle - 1]
        if not monitor.readable:
            return 0
        info = ref._obj
        assert info.cbSize == ctypes.sizeof(desktop._MonitorInfo)
        info.rcMonitor.left, info.rcMonitor.top, info.rcMonitor.right, info.rcMonitor.bottom = monitor.rect
        info.dwFlags = desktop._MONITORINFOF_PRIMARY if monitor.primary else 0
        return 1

    # Windows
    def EnumWindows(self, callback, data):  # noqa: N802
        for hwnd in self.windows:
            callback(hwnd, 0)
        return 1

    def IsWindowVisible(self, hwnd):  # noqa: N802
        return self.windows[hwnd].get("visible", True)

    def IsIconic(self, hwnd):  # noqa: N802
        return self.windows[hwnd].get("iconic", False)

    def GetWindowRect(self, hwnd, ref):  # noqa: N802
        rect = ref._obj
        rect.left, rect.top, rect.right, rect.bottom = self.windows[hwnd]["rect"]
        return 1

    def GetWindowTextLengthW(self, hwnd):  # noqa: N802
        title = self.windows[hwnd].get("title", "")
        if isinstance(title, Exception):
            raise title
        return len(title)

    def GetWindowTextW(self, hwnd, buffer, size):  # noqa: N802
        buffer.value = self.windows[hwnd]["title"][: size - 1]
        return len(buffer.value)

    def GetWindowThreadProcessId(self, hwnd, ref):  # noqa: N802
        ref._obj.value = self.windows[hwnd].get("pid", 0)
        return 1


class FakeKernel32:
    def __init__(self, exes) -> None:
        self.exes = exes  # pid -> path (None = cannot open, "" = cannot read)
        self.closed: list[int] = []

    def OpenProcess(self, access, inherit, pid):  # noqa: N802
        assert access == desktop._PROCESS_QUERY_LIMITED_INFORMATION
        return 0 if self.exes.get(pid) is None else 1000 + pid

    def QueryFullProcessImageNameW(self, handle, flags, buffer, ref):  # noqa: N802
        path = self.exes[handle - 1000]
        if not path:
            return 0
        buffer.value = path
        ref._obj.value = len(path)
        return 1

    def CloseHandle(self, handle):  # noqa: N802
        self.closed.append(handle)
        return 1


class FakeDwm:
    def __init__(self, windows) -> None:
        self.windows = windows

    def DwmGetWindowAttribute(self, hwnd, attribute, ref, size):  # noqa: N802
        window = self.windows[hwnd]
        if attribute == desktop._DWMWA_CLOAKED:
            ref._obj.value = 1 if window.get("cloaked") else 0
            return 0
        frame = window.get("frame")
        if frame is None:
            return -2147024809  # E_INVALIDARG: the caller falls back to GetWindowRect
        rect = ref._obj
        rect.left, rect.top, rect.right, rect.bottom = frame
        return 0


@unittest.skipUnless(desktop.IS_WINDOWS, "the readers call Windows")
class Readers(unittest.TestCase):
    def _patch(self, user32, kernel32=None, dwm=None) -> None:
        for name, value in (("_user32", user32), ("_kernel32", kernel32 or FakeKernel32({})), ("_dwmapi", dwm)):
            patcher = mock.patch.object(desktop, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_read_screens(self) -> None:
        self._patch(FakeUser32([
            _Monitor(-1920, 0, 0, 1080),
            _Monitor(0, 0, 2560, 1440, primary=True),
            _Monitor(5000, 0, 6000, 800, readable=False),  # one Windows cannot describe is left out
        ]))
        screens = desktop.read_screens()
        self.assertEqual([(s.number, s.region, s.primary) for s in screens],
                         [(1, (0, 0, 2560, 1440), True), (2, (-1920, 0, 1920, 1080), False)])

    def test_private_windows_only_the_shown_private_ones(self) -> None:
        windows = {
            1: {"title": "Bank - Microsoft Edge InPrivate", "frame": (0, 0, 800, 600), "pid": 1},
            2: {"title": "Notes", "frame": (10, 10, 500, 400), "pid": 2},
            3: {"title": "Vault", "frame": None, "rect": (-1900, 5, -1000, 700), "pid": 3},  # by its app; plain rect
            4: {"title": "Incognito", "visible": False, "pid": 1},
            5: {"title": "Private Browsing", "iconic": True, "pid": 1},
            6: {"title": "InPrivate on another desktop", "cloaked": True, "frame": (0, 0, 9, 9), "pid": 1},
            7: {"title": "InPrivate", "frame": (50, 50, 50, 90), "pid": 1},  # no width
            8: {"title": RuntimeError("odd window"), "frame": (0, 0, 10, 10), "pid": 1},
            9: {"title": "", "frame": (0, 0, 100, 100), "pid": 4},  # no title, app not readable
            10: {"title": "untitled", "frame": (0, 0, 100, 100), "pid": 5},  # process not openable
        }
        kernel32 = FakeKernel32({1: "C:\\Apps\\msedge.exe", 2: "C:\\Windows\\notepad.exe", 3: "C:\\Apps\\KeePassXC.exe", 4: "", 5: None})
        self._patch(FakeUser32(windows=windows), kernel32, FakeDwm(windows))
        self.assertEqual(desktop.private_windows(), [(0, 0, 800, 600), (-1900, 5, -1000, 700)])
        self.assertEqual(sorted(kernel32.closed), [1001, 1002, 1003, 1004])  # every opened process closed

    def test_without_dwm_the_plain_window_rect_is_used(self) -> None:
        windows = {1: {"title": "InPrivate", "rect": (1, 2, 300, 400), "pid": 1}}
        self._patch(FakeUser32(windows=windows), FakeKernel32({1: ""}), None)
        self.assertEqual(desktop.private_windows(), [(1, 2, 300, 400)])

    def test_exe_of(self) -> None:
        windows = {1: {"pid": 7}, 2: {"pid": 8}}
        kernel32 = FakeKernel32({7: "C:\\Apps\\bitwarden.exe", 8: None})
        self._patch(FakeUser32(windows=windows), kernel32)
        self.assertEqual(desktop._exe_of(1), "C:\\Apps\\bitwarden.exe")
        self.assertEqual(desktop._exe_of(2), "")
        self.assertEqual(kernel32.closed, [1007])


@unittest.skipIf(desktop.IS_WINDOWS, "the readers' answer off Windows")
class OffWindows(unittest.TestCase):  # pragma: no cover - runs on Linux / macOS
    def test_nothing_is_read(self) -> None:
        self.assertEqual(desktop.read_screens(), [])
        self.assertEqual(desktop.private_windows(), [])


if __name__ == "__main__":
    unittest.main()

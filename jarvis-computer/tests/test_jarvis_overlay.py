"""The agent cursor: the artwork, the .cur file, the size rule, and the swap and
restore of the system cursors.

The real system cursor is never changed here: user32 is a recorder, the cursor
files go to a temporary folder, and nothing is registered with atexit.

Run:
  computer-runtime\\venv\\Scripts\\python.exe -m unittest discover -s jarvis-computer/tests
"""

import os
import shutil
import struct
import sys
import tempfile
import types
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

from PIL import Image  # noqa: E402

import jarvis_overlay as jo  # noqa: E402


def read_cur(path):
    """Parse a .cur file back into its parts."""
    with open(path, "rb") as f:
        data = f.read()
    reserved, kind, count = struct.unpack_from("<HHH", data, 0)
    w, h, colours, zero, hot_x, hot_y, size, offset = struct.unpack_from("<BBBBHHII", data, 6)
    head = struct.unpack_from("<IiiHHIIiiII", data, offset)
    pixels_at = offset + 40
    row_bytes = ((w + 31) // 32) * 4
    pixels, transparent = {}, {}
    for row in range(h):                                   # rows are stored bottom-up
        y = h - 1 - row
        for x in range(w):
            b, g, r, a = data[pixels_at + (row * w + x) * 4: pixels_at + (row * w + x) * 4 + 4]
            pixels[(x, y)] = (r, g, b, a)
            byte = data[pixels_at + w * h * 4 + row * row_bytes + x // 8]
            transparent[(x, y)] = bool(byte & (0x80 >> (x % 8)))
    return types.SimpleNamespace(header=(reserved, kind, count), size=(w, h), hotspot=(hot_x, hot_y), image_bytes=size,
                                 offset=offset, info=head, pixels=pixels, transparent=transparent, total=len(data),
                                 row_bytes=row_bytes)


class TempFolder(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="jarvis-cursor-test-")
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)


class Artwork(unittest.TestCase):
    def test_arrow_is_a_square_picture_with_its_tip_as_the_hotspot(self):
        img, hot = jo.render_arrow(32)
        self.assertEqual((img.size, img.mode), ((32, 32), "RGBA"))
        self.assertEqual(hot, (1, 1))
        self.assertGreater(img.getpixel((3, 3))[3], 200)            # something is drawn at the tip
        self.assertEqual(img.getpixel((31, 31))[3], 0)              # the far corner is empty
        r, g, b, a = img.getpixel((5, 10))                          # inside the body: the blue gradient
        self.assertEqual(a, 255)
        self.assertGreater(b, r)

    def test_the_body_goes_from_light_at_the_top_to_dark_at_the_bottom(self):
        img, _ = jo.render_arrow(64)
        top, low = img.getpixel((8, 12)), img.getpixel((8, 40))
        self.assertEqual((top[3], low[3]), (255, 255))
        self.assertGreater(top[0], low[0])                          # red falls from 120 towards 20
        self.assertGreater(top[1], low[1])

    def test_hotspot_grows_with_the_size(self):
        self.assertEqual(jo.render_arrow(64)[1], (2, 2))
        self.assertEqual(jo.render_arrow(24)[1], (1, 1))
        self.assertEqual(jo.render_ibeam(32)[1], (15, 16))
        self.assertEqual(jo.render_ibeam(64)[1], (30, 32))

    def test_ibeam_is_a_bar_in_the_middle(self):
        img, hot = jo.render_ibeam(32)
        self.assertEqual(img.size, (32, 32))
        self.assertGreater(img.getpixel(hot)[3], 200)
        self.assertEqual(img.getpixel((2, 16))[3], 0)               # nothing far left of the bar
        self.assertEqual(img.getpixel((15, 0))[3], 0)               # nothing above it
        # The serif at the top is wider than the bar in the middle.
        width = lambda y: sum(1 for x in range(32) if img.getpixel((x, y))[3] > 200)  # noqa: E731
        self.assertGreater(width(5), width(16))

    def test_dilate_grows_a_mask_and_zero_leaves_it(self):
        mask = Image.new("L", (9, 9), 0)
        mask.putpixel((4, 4), 255)
        self.assertIs(jo._dilate(mask, 0), mask)
        grown = jo._dilate(mask, 1)
        lit = sorted((x, y) for x in range(9) for y in range(9) if grown.getpixel((x, y)))
        self.assertEqual(lit, sorted((x, y) for x in (3, 4, 5) for y in (3, 4, 5)))


class CurFile(TempFolder):
    def test_pixels_hotspot_and_mask_survive_the_round_trip(self):
        img = Image.new("RGBA", (3, 2), (0, 0, 0, 0))
        img.putpixel((0, 0), (10, 20, 30, 255))
        img.putpixel((2, 1), (200, 100, 50, 128))
        path = os.path.join(self.tmp, "a.cur")
        jo.write_cur(path, img, (1, 0))
        cur = read_cur(path)
        self.assertEqual(cur.header, (0, 2, 1))                     # type 2 is a cursor, one image
        self.assertEqual((cur.size, cur.hotspot, cur.offset), ((3, 2), (1, 0), 22))
        self.assertEqual(cur.info[:5], (40, 3, 4, 1, 32))           # height is doubled: colour rows plus mask rows
        self.assertEqual(cur.pixels[(0, 0)], (10, 20, 30, 255))
        self.assertEqual(cur.pixels[(2, 1)], (200, 100, 50, 128))
        self.assertEqual(cur.pixels[(1, 1)], (0, 0, 0, 0))
        self.assertEqual({p for p, t in cur.transparent.items() if not t}, {(0, 0), (2, 1)})
        self.assertEqual(cur.image_bytes, 40 + 3 * 2 * 4 + 2 * 4)
        self.assertEqual(cur.total, 22 + cur.image_bytes)

    def test_mask_rows_are_padded_to_four_bytes(self):
        img = Image.new("RGBA", (33, 1), (0, 0, 0, 0))
        img.putpixel((32, 0), (1, 2, 3, 255))
        path = os.path.join(self.tmp, "wide.cur")
        jo.write_cur(path, img, (32, 0))
        cur = read_cur(path)
        self.assertEqual(cur.row_bytes, 8)
        self.assertFalse(cur.transparent[(32, 0)])
        self.assertTrue(cur.transparent[(31, 0)])
        self.assertEqual(cur.total, 22 + 40 + 33 * 4 + 8)

    def test_a_picture_without_alpha_is_fully_opaque(self):
        path = os.path.join(self.tmp, "rgb.cur")
        jo.write_cur(path, Image.new("RGB", (2, 2), (9, 8, 7)), (0, 0))
        cur = read_cur(path)
        self.assertEqual(set(cur.pixels.values()), {(9, 8, 7, 255)})
        self.assertFalse(any(cur.transparent.values()))

    def test_a_picture_too_large_for_the_format_is_refused(self):
        path = os.path.join(self.tmp, "big.cur")
        for size in ((256, 10), (10, 256)):
            with self.assertRaises(ValueError):
                jo.write_cur(path, Image.new("RGBA", size), (0, 0))
        self.assertFalse(os.path.exists(path))
        jo.write_cur(path, Image.new("RGBA", (255, 1)), (0, 0))     # 255 is the limit, not beyond it
        self.assertEqual(read_cur(path).size, (255, 1))

    def test_the_real_arrow_writes_a_valid_file(self):
        img, hot = jo.render_arrow(24)
        path = os.path.join(self.tmp, "arrow.cur")
        jo.write_cur(path, img, hot)
        cur = read_cur(path)
        self.assertEqual((cur.size, cur.hotspot), ((24, 24), hot))
        self.assertEqual(cur.pixels[(5, 8)], img.getpixel((5, 8)))
        self.assertTrue(cur.transparent[(23, 23)])


class Size(unittest.TestCase):
    def size(self, base, dpi):
        with mock.patch.object(jo, "_cursor_base_size", lambda: base), mock.patch.object(jo, "_system_dpi", lambda: dpi):
            return jo.cursor_pixel_size()

    def test_size_follows_the_pointer_setting_and_the_dpi(self):
        self.assertEqual(self.size(32, 96), 32)
        self.assertEqual(self.size(32, 144), 48)
        self.assertEqual(self.size(48, 192), 96)

    def test_size_is_kept_between_the_limits(self):
        self.assertEqual(self.size(8, 96), 24)
        self.assertEqual(self.size(256, 192), 128)
        self.assertEqual(self.size(0, 96), 24)

    def test_off_windows_the_defaults_are_used(self):
        with mock.patch.object(jo, "IS_WINDOWS", False):
            self.assertEqual((jo._cursor_base_size(), jo._system_dpi()), (32, 96))
            self.assertEqual(jo.cursor_pixel_size(), 32)

    def registry(self, value=None, error=None):
        class Key:
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

        def open_key(root, path):
            if error:
                raise error
            self.opened = path
            return Key()

        return types.SimpleNamespace(HKEY_CURRENT_USER=1, OpenKey=open_key, QueryValueEx=lambda key, name: (value, 4))

    def base(self, **kw):
        with mock.patch.object(jo, "IS_WINDOWS", True), mock.patch.dict(sys.modules, {"winreg": self.registry(**kw)}):
            return jo._cursor_base_size()

    def test_the_pointer_size_setting_is_read(self):
        self.assertEqual(self.base(value=48), 48)
        self.assertEqual(self.opened, r"Control Panel\Cursors")
        self.assertEqual(self.base(value="64"), 64)

    def test_a_missing_or_broken_setting_gives_the_default(self):
        self.assertEqual(self.base(value=0), 32)
        self.assertEqual(self.base(value="large"), 32)
        self.assertEqual(self.base(error=FileNotFoundError()), 32)

    def test_dpi_from_the_system_or_96_on_an_old_one(self):
        def old():
            raise AttributeError("GetDpiForSystem")

        with mock.patch.object(jo, "IS_WINDOWS", True):
            with mock.patch.object(jo, "user32", types.SimpleNamespace(GetDpiForSystem=lambda: 120), create=True):
                self.assertEqual(jo._system_dpi(), 120)
            with mock.patch.object(jo, "user32", types.SimpleNamespace(GetDpiForSystem=old), create=True):
                self.assertEqual(jo._system_dpi(), 96)


class FakeUser32:
    """Records what would have been done to the system cursors."""

    def __init__(self, fail_load=(), fail_set=(), restore=1, restore_error=None):
        self.fail_load, self.fail_set, self.restore, self.restore_error = fail_load, fail_set, restore, restore_error
        self.loaded, self.set, self.params = [], [], []

    def LoadImageW(self, inst, path, kind, w, h, flags):  # noqa: N802
        self.loaded.append((os.path.basename(path), kind, flags))
        if any(part in os.path.basename(path) for part in self.fail_load):
            return 0
        return 1000 + len(self.loaded)

    def SetSystemCursor(self, handle, ident):  # noqa: N802
        self.set.append((handle, ident))
        return 0 if ident in self.fail_set else 1

    def SystemParametersInfoW(self, action, a, b, c):  # noqa: N802
        self.params.append((action, a, b, c))
        if self.restore_error:
            raise self.restore_error
        return self.restore


class Swap(TempFolder):
    def setUp(self):
        super().setUp()
        self.user32 = FakeUser32()
        self.patch(jo, "IS_WINDOWS", True)
        self.patch(jo, "_swapped", False)
        self.patch(jo, "cursor_pixel_size", lambda: 24)
        self.patch(jo.tempfile, "gettempdir", lambda: self.tmp)
        self.patch(jo.ctypes, "get_last_error", lambda: 5, create=True)
        self.registered = []
        self.patch(jo.atexit, "register", self.registered.append)
        self.patch(jo.AgentOverlay, "_atexit_registered", False)
        self.use(self.user32)

    def patch(self, target, name, value, **kw):
        patcher = mock.patch.object(target, name, value, **kw)
        patcher.start()
        self.addCleanup(patcher.stop)

    def use(self, user32):
        self.user32 = user32
        self.patch(jo, "user32", user32, create=True)

    def test_cursor_files_are_made_once_and_then_reused(self):
        arrow, ibeam = jo._cursor_files(24)
        self.assertEqual(os.path.dirname(arrow), os.path.join(self.tmp, "jarvis-agent-cursors"))
        self.assertEqual((os.path.basename(arrow), os.path.basename(ibeam)), ("agent-arrow-24.cur", "agent-ibeam-24.cur"))
        self.assertEqual(read_cur(arrow).size, (24, 24))
        self.assertEqual(read_cur(ibeam).hotspot, jo.render_ibeam(24)[1])
        os.remove(ibeam)
        with open(arrow, "wb") as f:
            f.write(b"kept")
        self.assertEqual(jo._cursor_files(24), (arrow, ibeam))
        with open(arrow, "rb") as f:
            self.assertEqual(f.read(), b"kept")                     # the existing file is not drawn again
        self.assertEqual(read_cur(ibeam).size, (24, 24))            # the missing one is
        self.assertNotEqual(jo._cursor_files(32)[0], arrow)         # another size is another file

    def test_all_four_cursors_are_replaced_each_with_its_own_handle(self):
        self.assertTrue(jo.apply_agent_cursors())
        self.assertEqual([ident for _, ident in self.user32.set], [32512, 32649, 32650, 32513])
        handles = [h for h, _ in self.user32.set]
        self.assertEqual(len(set(handles)), 4)                      # SetSystemCursor takes the handle over
        self.assertEqual([name for name, _, _ in self.user32.loaded], ["agent-arrow-24.cur"] * 3 + ["agent-ibeam-24.cur"])
        self.assertEqual({(kind, flags) for _, kind, flags in self.user32.loaded}, {(2, 0x10)})
        self.assertTrue(jo._swapped)

    def test_a_cursor_that_does_not_load_is_never_set(self):
        self.use(FakeUser32(fail_load=("ibeam",)))
        self.assertFalse(jo.apply_agent_cursors())
        self.assertEqual([ident for _, ident in self.user32.set], [32512, 32649, 32650])
        self.assertTrue(jo._swapped)                                # the others changed, so a restore is due

    def test_a_refused_cursor_is_reported_and_the_rest_still_go(self):
        self.use(FakeUser32(fail_set=(32649,)))
        self.assertFalse(jo.apply_agent_cursors())
        self.assertEqual([ident for _, ident in self.user32.set], [32512, 32649, 32650, 32513])

    def test_a_crash_while_making_the_cursors_does_not_reach_the_task(self):
        def broken(px):
            raise OSError("disk full")

        self.patch(jo, "_cursor_files", broken)
        self.assertFalse(jo.apply_agent_cursors())
        self.assertEqual(self.user32.set, [])
        self.assertTrue(jo._swapped)

    def test_off_windows_nothing_is_touched(self):
        self.patch(jo, "IS_WINDOWS", False)
        self.assertFalse(jo.apply_agent_cursors())
        self.assertFalse(jo.restore_system_cursors())
        self.assertEqual((self.user32.loaded, self.user32.set, self.user32.params), ([], [], []))
        self.assertFalse(jo._swapped)

    def test_restore_reloads_the_users_own_scheme(self):
        jo.apply_agent_cursors()
        self.assertTrue(jo.restore_system_cursors())
        self.assertEqual(self.user32.params, [(0x57, 0, None, 0)])
        self.assertFalse(jo._swapped)
        self.assertTrue(jo.restore_system_cursors())                # safe to repeat: the backstop calls it again
        self.assertEqual(len(self.user32.params), 2)

    def test_a_failed_restore_is_reported(self):
        self.use(FakeUser32(restore=0))
        jo.apply_agent_cursors()
        self.assertFalse(jo.restore_system_cursors())
        self.use(FakeUser32(restore_error=OSError("gone")))
        self.assertFalse(jo.restore_system_cursors())

    def test_overlay_swaps_on_start_and_restores_on_stop(self):
        overlay = jo.AgentOverlay()
        self.assertIs(overlay.start(), overlay)
        overlay.start()                                             # a second start does not swap again
        self.assertEqual(len(self.user32.set), 4)
        self.assertEqual(self.user32.params, [])
        overlay.stop()
        overlay.stop()
        self.assertEqual(len(self.user32.params), 1)

    def test_stop_without_start_does_nothing(self):
        jo.AgentOverlay().stop()
        self.assertEqual(self.user32.params, [])

    def test_the_cursor_comes_back_even_when_the_task_crashes(self):
        with self.assertRaises(RuntimeError):
            with jo.AgentOverlay() as overlay:
                self.assertIsInstance(overlay, jo.AgentOverlay)
                self.assertEqual(len(self.user32.set), 4)
                raise RuntimeError("task failed")
        self.assertEqual(self.user32.params, [(0x57, 0, None, 0)])

    def test_restore_at_exit_is_registered_once(self):
        first, second = jo.AgentOverlay().start(), jo.AgentOverlay().start()
        self.assertEqual(self.registered, [jo.restore_system_cursors])
        first.stop()
        second.stop()

    def test_an_overlay_without_the_cursor_swap_leaves_the_cursor_alone(self):
        with jo.AgentOverlay(swap_cursor=False):
            pass
        self.assertEqual((self.user32.set, self.user32.params, self.registered), ([], [], []))

    def test_off_windows_the_overlay_is_a_no_op(self):
        self.patch(jo, "IS_WINDOWS", False)
        overlay = jo.AgentOverlay()
        self.assertFalse(overlay.swap_cursor)
        overlay.start().stop()
        self.assertEqual((self.user32.set, self.user32.params, self.registered), ([], [], []))


if __name__ == "__main__":
    unittest.main()

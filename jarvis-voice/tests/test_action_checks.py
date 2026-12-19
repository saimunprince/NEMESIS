"""action_checks.py: fingerprints, the compare, no-progress counting, shells, re-find.

Generated images only: no real screen, mouse or keyboard. The Windows readers
(foreground window, own windows, focused password box) are not called here;
their pure parts (app_pid, shell_kind) are.
"""

from __future__ import annotations

import random
import sys
import time
import unittest

from PIL import Image, ImageDraw

from jarvis_voice import action_checks as ac
from jarvis_voice import uia

FULL_HD = (0, 0, 1920, 1080)


def desktop_image(size=(1920, 1080), seed: int = 7) -> Image.Image:
    """A made-up desktop: wallpaper, a few windows with text-like lines, a taskbar with a clock."""
    rng = random.Random(seed)
    width, height = size
    image = Image.new("RGB", size, (32, 64, 110))
    draw = ImageDraw.Draw(image)
    for _ in range(6):
        x, y = rng.randint(0, width - 400), rng.randint(0, height - 340)
        w, h = rng.randint(300, 700), rng.randint(200, 500)
        draw.rectangle((x, y, x + w, y + h), fill=(245, 245, 245), outline=(90, 90, 90))
        draw.rectangle((x, y, x + w, y + 30), fill=(220, 225, 235))
        for line in range(y + 45, y + h - 12, 18):
            draw.rectangle((x + 12, line, x + 12 + rng.randint(80, w - 30), line + 8), fill=(40, 40, 40))
    draw.rectangle((0, height - 48, width, height), fill=(20, 20, 24))
    clock(image, "12:41")
    return image


def clock(image: Image.Image, text: str) -> None:
    """The taskbar clock, bottom right: digits drawn as small blocks (no fonts needed)."""
    draw = ImageDraw.Draw(image)
    width, height = image.size
    left, top = width - 90, height - 36
    draw.rectangle((left, top, left + 80, top + 24), fill=(20, 20, 24))
    for index, char in enumerate(text):
        if char == ":":
            continue
        value = int(char)
        x = left + index * 16
        for bit in range(7):
            if (value + bit) % 3:
                draw.rectangle((x + (bit % 2) * 5, top + (bit // 2) * 6, x + (bit % 2) * 5 + 5, top + (bit // 2) * 6 + 4), fill=(235, 235, 235))


def fp(image: Image.Image, region=FULL_HD) -> ac.Fingerprint:
    return ac.fingerprint(image, region)


class FingerprintTests(unittest.TestCase):
    def test_grid_size(self) -> None:
        self.assertEqual(fp(desktop_image()).size, (160, 90))
        self.assertEqual(ac.fingerprint(Image.new("RGB", (3840, 1128)), (-1920, -48, 3840, 1128)).size, (160, 94))
        self.assertEqual(ac.fingerprint(Image.new("RGB", (100, 50)), (0, 0, 100, 50)).size, (100, 50))
        self.assertEqual(ac.fingerprint(Image.new("RGBA", (320, 180)), (0, 0, 320, 180)).image.mode, "L")

    def test_fingerprint_and_compare_take_a_few_milliseconds(self) -> None:
        """Measured on generated images (not a real grab). The grab itself is not in this number."""
        rows = []
        for size in ((1920, 1080), (2560, 1440), (3840, 1128), (3840, 2160)):
            image = desktop_image(size)
            region = (0, 0, *size)
            ac.fingerprint(image, region)
            runs = 20
            started = time.perf_counter()
            for _ in range(runs):
                ac.fingerprint(image, region)
            make_ms = (time.perf_counter() - started) * 1000 / runs
            a, b = ac.fingerprint(image, region), ac.fingerprint(image.copy(), region)
            started = time.perf_counter()
            for _ in range(runs):
                ac.compare(a, b, ignore=[(0, 0, 400, 400)], targets=[(960, 540)])
            compare_ms = (time.perf_counter() - started) * 1000 / runs
            rows.append(f"{size[0]}x{size[1]}: fingerprint {make_ms:.2f} ms, compare {compare_ms:.2f} ms")
            # Generous bound so a busy test machine does not fail it; the real numbers are printed.
            self.assertLess(make_ms, 60.0)
            self.assertLess(compare_ms, 10.0)
        print("\n[action_checks timing] " + "; ".join(rows), file=sys.stderr)


class CompareTests(unittest.TestCase):
    def setUp(self) -> None:
        self.base = desktop_image()
        self.limits = ac.CheckLimits()

    def changed(self, edit, *, targets=(), ignore=()) -> ac.Comparison:
        after = self.base.copy()
        edit(after)
        return ac.compare(fp(self.base), fp(after), targets=targets, ignore=ignore)

    def test_same_screen(self) -> None:
        result = ac.compare(fp(self.base), fp(self.base.copy()), targets=[(500, 500)])
        self.assertTrue(result.comparable)
        self.assertEqual((result.changed, result.near), (0, 0))
        self.assertIsNone(ac.stale_reason(result, self.limits))

    def test_clock_tick_is_not_a_change(self) -> None:
        result = self.changed(lambda image: clock(image, "12:42"))
        self.assertGreater(result.changed, 0)          # it is seen...
        self.assertLess(result.changed, 12)            # ...as a few cells
        self.assertIsNone(ac.stale_reason(result, self.limits))

    def test_clock_tick_next_to_a_taskbar_click_is_not_a_change(self) -> None:
        result = self.changed(lambda image: clock(image, "13:59"), targets=[(1700, 1060)])
        self.assertIsNone(ac.stale_reason(result, self.limits))

    def test_blinking_caret_at_the_click_point_is_not_a_change(self) -> None:
        def caret(image):
            ImageDraw.Draw(image).rectangle((700, 300, 701, 318), fill=(0, 0, 0))
        result = self.changed(caret, targets=[(700, 310)])
        self.assertLessEqual(result.near, 2)
        self.assertIsNone(ac.stale_reason(result, self.limits))

    def test_a_dialog_is_a_change(self) -> None:
        def dialog(image):
            ImageDraw.Draw(image).rectangle((700, 350, 1220, 720), fill=(250, 250, 250), outline=(0, 0, 0))
        result = self.changed(dialog)
        self.assertGreater(result.fraction, self.limits.stale_frac)
        self.assertIn("screen changed", ac.stale_reason(result, self.limits))

    def test_a_small_change_under_the_target_is_a_change(self) -> None:
        def tooltip(image):
            ImageDraw.Draw(image).rectangle((1000, 500, 1080, 560), fill=(255, 255, 200), outline=(0, 0, 0))
        result = self.changed(tooltip, targets=[(1040, 530)])
        self.assertLess(result.fraction, self.limits.stale_frac)   # small on the whole screen
        self.assertIn("place you aimed at", ac.stale_reason(result, self.limits))
        far = self.changed(tooltip, targets=[(200, 200)])
        self.assertIsNone(ac.stale_reason(far, self.limits))

    def test_ignored_rects_do_not_count(self) -> None:
        def big(image):
            ImageDraw.Draw(image).rectangle((100, 100, 700, 600), fill=(255, 0, 0))
        result = self.changed(big, ignore=[(90, 90, 710, 610)])
        self.assertEqual(result.changed, 0)
        self.assertGreater(result.ignored, 0)
        self.assertIsNone(ac.stale_reason(result, self.limits))

    def test_moving_content_is_left_out(self) -> None:
        rng = random.Random(3)

        def video(image):
            draw = ImageDraw.Draw(image)
            for x in range(300, 1000, 20):
                for y in range(200, 650, 20):
                    draw.rectangle((x, y, x + 19, y + 19), fill=(rng.randint(0, 255),) * 3)

        first, second = self.base.copy(), self.base.copy()
        video(first)
        video(second)
        plain = ac.compare(fp(self.base), fp(second))
        self.assertIsNotNone(ac.stale_reason(plain, self.limits))
        moving = ac.moving_mask(fp(first), fp(second))
        kept = ac.compare(fp(self.base), fp(second), moving=moving)
        self.assertIsNone(ac.stale_reason(kept, self.limits))
        self.assertGreater(kept.ignored, plain.changed // 2)

    def test_a_still_dialog_is_not_moving_content(self) -> None:
        after = self.base.copy()
        ImageDraw.Draw(after).rectangle((700, 350, 1220, 720), fill=(250, 250, 250))
        moving = ac.moving_mask(fp(after), fp(after.copy()))
        self.assertIsNotNone(ac.stale_reason(ac.compare(fp(self.base), fp(after), moving=moving), self.limits))

    def test_different_regions_are_not_compared(self) -> None:
        a = fp(self.base)
        b = ac.fingerprint(self.base, (10, 0, 1920, 1080))
        self.assertFalse(ac.compare(a, b).comparable)
        self.assertFalse(ac.compare(a, None).comparable)
        self.assertIsNone(ac.stale_reason(ac.compare(a, b), self.limits))

    def test_targets_on_a_left_screen(self) -> None:
        region = (-1920, -48, 3840, 1128)
        base = Image.new("RGB", (3840, 1128), (200, 200, 200))
        after = base.copy()
        ImageDraw.Draw(after).rectangle((900, 500, 980, 570), fill=(0, 0, 0))   # picture pixels
        result = ac.compare(ac.fingerprint(base, region), ac.fingerprint(after, region), targets=[(900 - 1920 + 40, 500 - 48 + 35)])
        self.assertGreaterEqual(result.near, ac.CheckLimits().near_cells)


class ProgressTests(unittest.TestCase):
    def test_three_in_a_row_stop_and_a_change_resets(self) -> None:
        counter = ac.ProgressCounter(3)
        self.assertFalse(counter.record(False))
        self.assertFalse(counter.record(False))
        self.assertFalse(counter.record(True))
        self.assertFalse(counter.record(False))
        self.assertFalse(counter.record(False))
        self.assertTrue(counter.record(False))
        counter.reset()
        self.assertEqual(counter.no_change, 0)

    def test_which_actions_should_change_the_screen(self) -> None:
        limits = ac.CheckLimits()
        self.assertTrue(ac.expects_change("left_click", {}, limits))
        self.assertTrue(ac.expects_change("click_element", {}, limits))
        self.assertFalse(ac.expects_change("key", {"text": "ctrl+c"}, limits))
        self.assertFalse(ac.expects_change("mouse_move", {}, limits))
        self.assertFalse(ac.expects_change("type", {"text": " a "}, limits))
        self.assertTrue(ac.expects_change("type", {"text": "hello"}, limits))


class ShellTests(unittest.TestCase):
    def test_shells_terminals_and_the_run_box(self) -> None:
        kind = ac.shell_kind
        self.assertEqual(kind(ac.WindowInfo(1, "C:\\WINDOWS\\system32\\cmd.exe", "ConsoleWindowClass", "C:\\Windows\\System32\\cmd.exe")), "terminal")
        self.assertEqual(kind(ac.WindowInfo(1, "Windows PowerShell", "SomethingElse", "C:\\x\\powershell.exe")), "shell")
        self.assertEqual(kind(ac.WindowInfo(1, "pwsh", "CASCADIA_HOSTING_WINDOW_CLASS", "C:\\x\\WindowsTerminal.exe")), "terminal")
        self.assertEqual(kind(ac.WindowInfo(1, "Run", "#32770", "C:\\Windows\\explorer.exe")), "run")
        self.assertEqual(kind(ac.WindowInfo(1, "Properties", "#32770", "C:\\Windows\\explorer.exe")), "")
        self.assertEqual(kind(ac.WindowInfo(1, "Untitled - Notepad", "Notepad", "C:\\Windows\\notepad.exe")), "")
        self.assertEqual(kind(None), "")

    def test_exe_name(self) -> None:
        self.assertEqual(ac.WindowInfo(1, exe="C:\\Program Files\\App\\Thing.EXE").exe_name, "thing.exe")
        self.assertEqual(ac.WindowInfo(1).exe_name, "")


class AppPidTests(unittest.TestCase):
    def test_the_app_is_the_first_parent_that_is_not_python(self) -> None:
        table = {10: (9, "python.exe"), 9: (8, "python.exe"), 8: (1, "Jarvis.exe"), 1: (0, "explorer.exe")}
        self.assertEqual(ac.app_pid(table, 10), 8)
        self.assertEqual(ac.app_pid({10: (8, "python.exe"), 8: (1, "electron.exe"), 1: (0, "x")}, 10), 8)

    def test_unknown_parent(self) -> None:
        self.assertEqual(ac.app_pid({10: (99, "python.exe")}, 10), 0)
        self.assertEqual(ac.app_pid({}, 10), 0)
        chain = {i: (i - 1, "python.exe") for i in range(2, 20)}
        self.assertEqual(ac.app_pid(chain, 19), 0)


def el(name, role="Button", rect=(100, 100, 200, 140), enabled=True):
    return uia.Element(role=role, name=name, automation_id="", enabled=enabled, rect=rect)


class RefindTests(unittest.TestCase):
    def snap(self, *elements, window=7, error=None):
        return uia.Snapshot(window_title="Notepad", window=window, elements=list(elements), error=error)

    def test_still_there(self) -> None:
        save = el("Save")
        self.assertIsNone(ac.refind_problem(self.snap(save), save, self.snap(el("Save", rect=(102, 101, 202, 141))), "Save", None))

    def test_moved_gone_disabled_other_window_private(self) -> None:
        save = el("Save")
        first = self.snap(save)
        self.assertIn("moved", ac.refind_problem(first, save, self.snap(el("Save", rect=(300, 100, 400, 140))), "Save", None))
        self.assertIn("not there any more", ac.refind_problem(first, save, self.snap(el("Open")), "Save", None))
        self.assertIn("disabled", ac.refind_problem(first, save, self.snap(el("Save", enabled=False)), "Save", None))
        self.assertIn("different window", ac.refind_problem(first, save, self.snap(save, window=9), "Save", None))
        self.assertEqual(ac.refind_problem(first, save, self.snap(error=uia.PRIVATE), "Save", None), uia.PRIVATE)

    def test_same_name_other_role_does_not_count(self) -> None:
        save = el("Save")
        self.assertIn("not there any more", ac.refind_problem(self.snap(save), save, self.snap(el("Save", role="MenuItem")), "Save", None))

    def test_the_nearest_of_several_is_checked(self) -> None:
        save = el("Save")
        again = self.snap(el("Save", rect=(900, 100, 1000, 140)), el("Save", rect=(101, 100, 201, 140)))
        self.assertIsNone(ac.refind_problem(self.snap(save), save, again, "Save", None))


class MovingNearTargetTests(unittest.TestCase):
    """Repair: moving content is never left out in the target's square on the probe alone."""

    def setUp(self) -> None:
        self.base = desktop_image()

    def with_box(self, alpha: float, box=(920, 505, 1010, 575)) -> Image.Image:
        over = self.base.copy()
        ImageDraw.Draw(over).rectangle(box, fill=(40, 110, 200), outline=(0, 0, 0))
        return Image.blend(self.base, over, alpha)

    def test_moving_mask_is_not_applied_at_the_target_unless_asked(self) -> None:
        first, second = self.with_box(0.4), self.with_box(0.8)
        moving = ac.moving_mask(fp(first), fp(second))
        target = [(965, 540)]
        kept = ac.compare(fp(self.base), fp(second), moving=moving, targets=target)
        self.assertGreaterEqual(kept.near, ac.CheckLimits().near_cells)
        excused = ac.compare(fp(self.base), fp(second), moving=moving, targets=target, moving_near=True)
        self.assertEqual(excused.near, 0)

    def test_a_fade_that_finished_is_not_steady_movement(self) -> None:
        reads = [fp(self.with_box(a)) for a in (0.5, 1.0, 1.0)]
        steady = ac.steady_moving(*reads)
        self.assertEqual(steady.histogram()[255], 0)
        self.assertGreater(ac.moving_mask(reads[0], reads[1]).histogram()[255], 0)

    def test_a_video_is_steady_movement(self) -> None:
        rng = random.Random(4)
        frames = []
        for _ in range(3):
            image = self.base.copy()
            draw = ImageDraw.Draw(image)
            for x in range(300, 700, 20):
                for y in range(200, 500, 20):
                    draw.rectangle((x, y, x + 19, y + 19), fill=(rng.randint(0, 255),) * 3)
            frames.append(fp(image))
        steady = ac.steady_moving(*frames)
        self.assertGreater(steady.histogram()[255], 600)       # most of the 34x25-cell video area
        self.assertIsNone(ac.steady_moving(frames[0], frames[1], ac.fingerprint(self.base, (10, 0, 1920, 1080))))

    def test_touching_and_merge(self) -> None:
        a = Image.new("L", (10, 10), 0)
        ImageDraw.Draw(a).rectangle((2, 2, 3, 3), fill=255)
        b = Image.new("L", (10, 10), 0)
        ImageDraw.Draw(b).rectangle((4, 2, 4, 2), fill=255)        # next to a
        ImageDraw.Draw(b).rectangle((8, 8, 8, 8), fill=255)        # far from a
        near = ac.touching(b, a)
        self.assertEqual(near.getpixel((4, 2)), 255)
        self.assertEqual(near.getpixel((8, 8)), 0)
        merged = ac.merge_masks(None, a, near)
        self.assertEqual(merged.histogram()[255], 5)
        self.assertIsNone(ac.merge_masks(None, None))


class OwnPartsTests(unittest.TestCase):
    """Repair: only the parts of Jarvis's windows that can be seen are masked."""

    JARVIS = (320, 130, 1600, 950)

    def test_a_window_above_jarvis_hides_that_part(self) -> None:
        app = (0, 0, 1920, 1040)
        self.assertEqual(ac.visible_parts([(app, False, False), (self.JARVIS, True, False)]), [])
        self.assertEqual(ac.visible_parts([(self.JARVIS, True, False), (app, False, False)]), [self.JARVIS])
        dialog = (700, 350, 1220, 720)
        parts = ac.visible_parts([(dialog, False, False), (self.JARVIS, True, False)])
        self.assertEqual(sum(ac._area(p) for p in parts), ac._area(self.JARVIS) - ac._area(dialog))  # noqa: SLF001
        self.assertTrue(all(ac._overlap(p, dialog) is None for p in parts))  # noqa: SLF001

    def test_jarvis_windows_do_not_hide_each_other(self) -> None:
        orb = (1700, 800, 1900, 1000)
        self.assertEqual(ac.visible_parts([(orb, True, False), (self.JARVIS, True, False)]), [orb, self.JARVIS])

    def test_a_whole_screen_click_through_overlay_is_not_masked(self) -> None:
        sign = (0, 0, 1920, 1080)          # look-sign.js: a transparent, click-through window over the display
        orb = (1700, 800, 1900, 1000)      # the floating orb: click-through too, but small
        self.assertEqual(ac.visible_parts([(sign, True, True), (orb, True, True)]), [orb])

    def test_too_many_pieces_means_nothing_is_masked(self) -> None:
        holes = [((x, 200, x + 5, 205), False, False) for x in range(400, 1500, 10)]
        self.assertEqual(ac.visible_parts([*holes, (self.JARVIS, True, False)], max_pieces=8), [])

    def test_subtract_and_intersect(self) -> None:
        self.assertEqual(ac.subtract_rect([(0, 0, 10, 10)], (20, 20, 30, 30)), [(0, 0, 10, 10)])
        self.assertEqual(ac.subtract_rect([(0, 0, 10, 10)], (0, 0, 10, 10)), [])
        pieces = ac.subtract_rect([(0, 0, 10, 10)], (3, 3, 6, 6))
        self.assertEqual(sum(ac._area(p) for p in pieces), 100 - 9)  # noqa: SLF001
        self.assertEqual(ac.intersect_rects([(0, 0, 10, 10)], [(5, 5, 20, 20), (30, 30, 40, 40)]), [(5, 5, 10, 10)])
        self.assertEqual(ac.intersect_rects([(0, 0, 10, 10)], []), [])

    def test_the_square_around_a_target_is_never_masked_as_jarvis(self) -> None:
        # Finding 1, second half: even when the window reader is wrong (it says a Jarvis window shows where another
        # app's dialog now is), what is under the target still counts. Away from the target the mask still holds.
        base = desktop_image()
        after = base.copy()
        draw = ImageDraw.Draw(after)
        draw.rectangle((925, 505, 1000, 575), fill=(255, 255, 160), outline=(0, 0, 0))    # a small box at the target
        draw.rectangle((400, 200, 700, 400), fill=(10, 200, 10))                         # Jarvis's own change, far away
        result = ac.compare(fp(base), fp(after), ignore=[self.JARVIS], targets=[(960, 540)])
        self.assertGreaterEqual(result.near, ac.CheckLimits().near_cells)
        self.assertIn("place you aimed at", ac.stale_reason(result, ac.CheckLimits()))
        self.assertLess(result.changed, 30)            # only the target's square counts, not the far change
        self.assertGreater(result.ignored, 200)
        # With no target the whole Jarvis rect is still left out (the whole-screen share and the effect check).
        self.assertEqual(ac.compare(fp(base), fp(after), ignore=[self.JARVIS]).changed, 0)


class KeyWritesTests(unittest.TestCase):
    """Repair: key presses that put text in a box get the password check too."""

    def test_writing_keys(self) -> None:
        from jarvis_voice.hands import parse_keys

        for keys in ("h u n t e r 2", "a", "shift+a", "space", "1", "period", "kp_5", "ctrl+v", "ctrl+shift+v", "shift+Insert",
                     "ctrl+alt+q", "Tab a"):
            with self.subTest(keys=keys):
                self.assertTrue(ac.key_writes(parse_keys(keys)))

    def test_moving_and_shortcut_keys(self) -> None:
        from jarvis_voice.hands import parse_keys

        for keys in ("Tab", "Return", "Escape", "shift+Tab", "Left Right Up Down", "ctrl+a", "ctrl+c", "alt+F4", "win+r",
                     "BackSpace", "Delete", "F5", "ctrl+s", "alt+Tab", "Insert", "Page_Down"):
            with self.subTest(keys=keys):
                self.assertFalse(ac.key_writes(parse_keys(keys)))


class PartsTests(unittest.TestCase):
    """Repair (second check): a type or key call that moves the focus part way through is sent in parts."""

    def test_type_parts(self) -> None:
        self.assertEqual(ac.type_parts("alice\thunter2\n"), ["alice\t", "hunter2\n"])
        self.assertEqual(ac.type_parts("a\r\nb\rc"), ["a\n", "b\n", "c"])
        self.assertEqual(ac.type_parts("one\n\n\ttwo"), ["one\n\n\t", "two"])
        self.assertEqual(ac.type_parts("\thunter2"), ["\t", "hunter2"])       # a Tab first moves the focus too
        for whole in ("hello", "weather today\n", "x\t\n", "", "a\r\n"):
            with self.subTest(text=whole):
                self.assertEqual(ac.type_parts(whole), [whole])    # given back as it came, not even normalised

    def test_key_parts(self) -> None:
        from jarvis_voice.hands import parse_keys

        cases = {
            "Tab h i": ["Tab", "h i"],
            "alt+Tab h i": ["alt+Tab", "h i"],
            "win+r c m d Return": ["win+r", "c m d Return"],
            "ctrl+a h Tab i": ["ctrl+a", "h Tab", "i"],
            "h i Return": ["h i Return"],
            "Tab Tab Return": ["Tab Tab Return"],
            "h i": ["h i"],
            "ctrl+v": ["ctrl+v"],
        }
        for keys, parts in cases.items():
            with self.subTest(keys=keys):
                self.assertEqual(ac.key_parts(parse_keys(keys)), [parse_keys(p) for p in parts])
        self.assertEqual(ac.key_parts([]), [])


class LearnedMaskTests(unittest.TestCase):
    def test_both_share_and_hidden(self) -> None:
        a = Image.new("L", (10, 10), 0)
        b = Image.new("L", (10, 10), 0)
        ImageDraw.Draw(a).rectangle((0, 0, 4, 9), fill=255)
        ImageDraw.Draw(b).rectangle((3, 0, 9, 9), fill=255)
        self.assertAlmostEqual(ac.share(ac.both(a, b)), 0.2)
        self.assertIsNone(ac.both(a, None))
        self.assertIsNone(ac.both(a, Image.new("L", (5, 5))))
        self.assertEqual(ac.share(None), 0.0)
        before = desktop_image()
        after = before.copy()
        ImageDraw.Draw(after).rectangle((100, 100, 400, 300), fill=(255, 0, 0))
        area = ac.grown_changes(fp(before), fp(after))
        self.assertGreater(ac.hidden_by(fp(before), fp(after), area), 0)
        self.assertEqual(ac.hidden_by(fp(before), fp(before), area), 0)
        # Never in a target's square: a target inside the area leaves its square counted.
        self.assertLess(ac.hidden_by(fp(before), fp(after), area, targets=[(250, 200)]),
                        ac.hidden_by(fp(before), fp(after), area))


class SamePlaceTests(unittest.TestCase):
    def test_same_place(self) -> None:
        self.assertTrue(ac.same_place([(960, 540)], [(980, 520)], 24))
        self.assertFalse(ac.same_place([(960, 540)], [(990, 540)], 24))
        self.assertFalse(ac.same_place([], [], 24))                         # a scroll with no place is not "the same place"
        self.assertFalse(ac.same_place([(960, 540)], [(960, 540), (10, 10)], 24))


class RecordTests(unittest.TestCase):
    def test_event_fields(self) -> None:
        rec = ac.CheckRecord("focus", True, "type", "", {"risk": "high", "window_kind": "shell", "exe": "cmd.exe"})
        self.assertEqual(rec.event(4), {"step": 4, "tool": "type", "check": "focus", "ok": True, "reason": "",
                                        "risk": "high", "window_kind": "shell", "exe": "cmd.exe"})


@unittest.skipUnless(ac.IS_WINDOWS is False, "only checks the non-Windows answers")
class NotWindowsTests(unittest.TestCase):
    def test_readers_answer_unknown(self) -> None:
        self.assertIsNone(ac.foreground_window())
        self.assertEqual(ac.own_window_rects(), [])
        self.assertIsNone(ac.focused_is_password())


if __name__ == "__main__":
    unittest.main()

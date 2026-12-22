"""Live frames (vision/frames.py): fingerprints, change detection, the bounded buffer, the pace.

Generated pictures only: no screen is captured here.
"""

from __future__ import annotations

import random
import unittest

from PIL import Image, ImageDraw

from jarvis_voice.vision import frames

REGION = (0, 0, 1920, 1080)


def screen(color=(240, 240, 240), size=(1920, 1080)):
    image = Image.new("RGB", size, color)
    draw = ImageDraw.Draw(image)
    # A little "UI": a title bar and some text-like bars, so the picture is not flat.
    draw.rectangle((0, 0, size[0], 40), fill=(30, 60, 120))
    for row in range(10):
        draw.rectangle((100, 100 + row * 60, 900, 120 + row * 60), fill=(60, 60, 60))
    return image


def with_box(image, box, fill=(200, 30, 30)):
    out = image.copy()
    ImageDraw.Draw(out).rectangle(box, fill=fill)
    return out


class FingerprintTests(unittest.TestCase):
    def test_size_and_bytes(self) -> None:
        fp = frames.fingerprint(screen(), REGION, 1.5)
        self.assertEqual(fp.size, (frames.GRID_COLS * frames.CELL_PX, frames.GRID_ROWS * frames.CELL_PX))
        self.assertEqual(fp.nbytes, fp.size[0] * fp.size[1])
        self.assertEqual(fp.source, (1920, 1080))
        self.assertEqual(fp.region, REGION)
        self.assertEqual(fp.at, 1.5)

    def test_same_picture_has_no_change(self) -> None:
        a = frames.fingerprint(screen(), REGION)
        change = frames.compare(a, frames.fingerprint(screen(), REGION))
        self.assertFalse(change.changed)
        self.assertEqual(change.areas, ())
        self.assertEqual(change.share, 0.0)

    def test_a_new_dialog_is_found_where_it_is(self) -> None:
        before = screen()
        after = with_box(before, (1300, 600, 1700, 900))
        change = frames.compare(frames.fingerprint(before, REGION), frames.fingerprint(after, REGION))
        self.assertTrue(change.changed)
        self.assertEqual(len(change.areas), 1)
        x0, y0, x1, y1 = change.areas[0].box
        # Grid-sized: it holds the dialog, and is at most one cell bigger on each side.
        cell_w, cell_h = 1920 / frames.GRID_COLS, 1080 / frames.GRID_ROWS
        self.assertTrue(x0 <= 1300 and y0 <= 600 and x1 >= 1700 and y1 >= 900, change.areas[0].box)
        self.assertTrue(1300 - x0 <= cell_w and 600 - y0 <= cell_h and x1 - 1700 <= cell_w and y1 - 900 <= cell_h)

    def test_full_frames_tighten_the_box_to_the_pixels(self) -> None:
        before = screen()
        after = with_box(before, (1300, 600, 1700, 900))
        change = frames.compare(frames.fingerprint(before, REGION), frames.fingerprint(after, REGION), full_before=before, full_after=after)
        self.assertEqual(change.areas[0].box, (1300, 600, 1701, 901))   # PIL draws the end pixel too

    def test_boxes_are_in_desktop_pixels_of_the_region(self) -> None:
        region = (-1920, -48, 1920, 1080)   # a screen on the left, a little higher
        before = screen()
        after = with_box(before, (0, 1000, 200, 1079))
        change = frames.compare(frames.fingerprint(before, region), frames.fingerprint(after, region), full_before=before, full_after=after)
        self.assertEqual(change.areas[0].box, (-1920, 952, -1719, 1032))

    def test_a_blinking_caret_is_not_a_change(self) -> None:
        before = screen()
        after = with_box(before, (1000, 300, 1001, 318), fill=(0, 0, 0))   # 2 px wide, 19 px high
        self.assertFalse(frames.compare(frames.fingerprint(before, REGION), frames.fingerprint(after, REGION)).changed)

    def test_a_caret_in_a_small_area_is_not_a_change(self) -> None:
        # On a 400 x 300 window one cell is only 25 x 33 px: the share alone let a caret through.
        region = (300, 300, 400, 300)
        before = Image.new("RGB", (400, 300), (255, 255, 255))
        for caret in ((140, 105, 140, 120), (140, 105, 141, 124)):    # 1 x 16 and 2 x 20 px
            after = with_box(before, caret, fill=(0, 0, 0))
            change = frames.compare(frames.fingerprint(before, region), frames.fingerprint(after, region), full_before=before, full_after=after)
            self.assertFalse(change.changed, caret)
            self.assertEqual(change.areas, ())

    def test_a_short_line_of_text_in_a_small_area_is_a_change(self) -> None:
        region = (300, 300, 400, 300)
        before = Image.new("RGB", (400, 300), (255, 255, 255))
        after = with_box(before, (20, 200, 80, 213), fill=(0, 0, 0))   # 61 x 14 px
        change = frames.compare(frames.fingerprint(before, region), frames.fingerprint(after, region), full_before=before, full_after=after)
        self.assertTrue(change.changed)
        self.assertEqual(change.areas[0].box, (320, 500, 381, 514))

    def test_the_pixel_floor_changes_nothing_on_a_full_hd_screen(self) -> None:
        # Any 1080p cell that passes the share stands for more desktop pixels than the floor.
        cell = (1920 / frames.GRID_COLS) * (1080 / frames.GRID_ROWS)
        self.assertGreaterEqual(frames.CELL_MIN_SHARE * cell, frames.MIN_CHANGED_PX)

    def test_light_noise_everywhere_is_not_a_change(self) -> None:
        rng = random.Random(7)
        before = screen()
        noisy = before.copy()
        pixels = noisy.load()
        for _ in range(20000):
            x, y = rng.randrange(1920), rng.randrange(1080)
            r, g, b = pixels[x, y]
            d = rng.randint(-12, 12)
            pixels[x, y] = (min(255, max(0, r + d)), min(255, max(0, g + d)), min(255, max(0, b + d)))
        self.assertFalse(frames.compare(frames.fingerprint(before, REGION), frames.fingerprint(noisy, REGION)).changed)

    def test_two_separate_changes_are_two_areas_biggest_first(self) -> None:
        before = screen()
        after = with_box(with_box(before, (50, 900, 150, 1000)), (1200, 100, 1800, 500))
        change = frames.compare(frames.fingerprint(before, REGION), frames.fingerprint(after, REGION))
        self.assertEqual(len(change.areas), 2)
        self.assertGreater(change.areas[0].box[0], 1000)   # the big one first
        self.assertLess(change.areas[1].box[0], 200)

    def test_a_moved_or_resized_area_is_a_full_change(self) -> None:
        a = frames.fingerprint(screen(), REGION)
        b = frames.fingerprint(screen(), (10, 0, 1920, 1080))
        change = frames.compare(a, b)
        self.assertTrue(change.changed)
        self.assertEqual(change.share, 1.0)
        self.assertIn("moved", change.reason)

    def test_narrow_cuts_grid_areas_to_exact_boxes(self) -> None:
        area = frames.ChangedArea((0, 0, 240, 240), 0.5, 4)
        self.assertEqual(frames.narrow((area,), [(10, 20, 30, 40), (100, 100, 300, 300)])[0].box, (10, 20, 240, 240))
        self.assertEqual(frames.narrow((area,), [(500, 500, 600, 600)])[0].box, (0, 0, 240, 240))


class BufferTests(unittest.TestCase):
    def fp(self, at=0.0):
        return frames.fingerprint(Image.new("L", (64, 36), 128), (0, 0, 64, 36), at)

    def test_bounded_by_count(self) -> None:
        buffer = frames.FrameBuffer(max_frames=3)
        for index in range(10):
            buffer.add(self.fp(index))
        self.assertEqual(len(buffer), 3)
        self.assertEqual(buffer.latest.at, 9)
        self.assertEqual(buffer.previous.at, 8)
        self.assertEqual(buffer.fingerprint_bytes(), 3 * self.fp().nbytes)

    def test_bounded_by_bytes(self) -> None:
        one = self.fp().nbytes
        buffer = frames.FrameBuffer(max_frames=100, max_bytes=one * 2 + 1)
        for index in range(5):
            buffer.add(self.fp(index))
        self.assertEqual(len(buffer), 2)
        self.assertLessEqual(buffer.fingerprint_bytes(), one * 2 + 1)

    def test_full_frame_only_while_watching_and_only_one(self) -> None:
        buffer = frames.FrameBuffer()
        first, second = Image.new("RGB", (100, 50)), Image.new("RGB", (100, 50))
        self.assertIsNone(buffer.add(self.fp(), first))
        self.assertIsNone(buffer.full)                       # not watching: no full frame kept
        buffer.start_watch()
        self.assertIsNone(buffer.add(self.fp(), first))
        self.assertIs(buffer.full, first)
        self.assertIs(buffer.add(self.fp(), second), first)  # handed back once, no longer kept
        self.assertIs(buffer.full, second)
        self.assertEqual(buffer.full_bytes(), 100 * 50 * 3)
        buffer.end_watch()
        self.assertIsNone(buffer.full)
        self.assertEqual(buffer.full_bytes(), 0)

    def test_clear_drops_everything(self) -> None:
        buffer = frames.FrameBuffer()
        buffer.start_watch()
        buffer.add(self.fp(), Image.new("RGB", (10, 10)))
        buffer.clear()
        self.assertEqual(len(buffer), 0)
        self.assertIsNone(buffer.full)
        self.assertFalse(buffer.watching)
        self.assertEqual(buffer.fingerprint_bytes(), 0)

    def test_default_bounds_keep_the_buffer_small(self) -> None:
        # 30 fingerprints of 192 x 108 = 622,080 bytes; the cap is 2 MiB.
        size = frames.GRID_COLS * frames.CELL_PX * frames.GRID_ROWS * frames.CELL_PX
        self.assertLessEqual(frames.MAX_FRAMES * size, frames.MAX_FINGERPRINT_BYTES)


class PacerTests(unittest.TestCase):
    def test_slows_down_while_quiet_up_to_the_cap(self) -> None:
        pacer = frames.Pacer()
        waits = [pacer.next(False) for _ in range(10)]
        self.assertEqual(waits, sorted(waits))
        self.assertEqual(waits[-1], frames.SLOWEST_SECS)

    def test_quick_after_a_change_never_faster_than_the_floor(self) -> None:
        pacer = frames.Pacer(fastest=0.2, after_change=0.01)
        for _ in range(5):
            pacer.next(False)
        self.assertEqual(pacer.next(True), 0.2)
        self.assertGreaterEqual(frames.Pacer(start=0.0).interval, frames.FASTEST_SECS)


class ChangedPartTests(unittest.TestCase):
    """The changed part of a picture ([screen] changed_part): pictures as the brain gets them (1366 x 768)."""

    SIZE = (1366, 768)

    def test_the_box_holds_every_pixel_that_differs(self) -> None:
        before = screen(size=self.SIZE)
        after = with_box(with_box(before, (300, 200, 340, 230)), (500, 400, 520, 410))
        self.assertEqual(frames.changed_box(before, after), (300, 200, 521, 411))

    def test_nothing_changed_is_none_and_a_tiny_shade_is_left_out(self) -> None:
        before = screen(size=self.SIZE)
        self.assertIsNone(frames.changed_box(before, before.copy()))
        shade = with_box(before, (10, 100, 60, 150), fill=(240 - frames.PART_PIXEL_DELTA, 240, 240))
        self.assertIsNone(frames.changed_box(before, shade))
        more = with_box(before, (10, 100, 60, 150), fill=(240 - frames.PART_PIXEL_DELTA - 1, 240, 240))
        self.assertEqual(frames.changed_box(before, more), (10, 100, 61, 151))

    def test_a_change_in_one_colour_channel_alone_counts(self) -> None:
        before = screen(size=self.SIZE)
        after = with_box(before, (700, 300, 720, 320), fill=(240, 240, 200))   # only blue moved
        self.assertEqual(frames.changed_box(before, after), (700, 300, 721, 321))

    def test_pictures_that_cannot_be_compared_send_the_whole(self) -> None:
        before = screen(size=self.SIZE)
        with self.assertRaises(ValueError):
            frames.changed_box(before, screen(size=(1280, 720)))
        with self.assertRaises(ValueError):
            frames.changed_box(before, before.convert("L"))
        self.assertIsNone(frames.changed_part(before, screen(size=(1280, 720))))
        self.assertIsNone(frames.changed_part(None, before))

    def test_the_part_has_a_margin_and_a_least_size_and_stays_inside(self) -> None:
        before = screen(size=self.SIZE)
        box = frames.changed_part(before, with_box(before, (600, 300, 609, 309)))
        self.assertEqual((box[2] - box[0], box[3] - box[1]), (frames.PART_MIN_PX, frames.PART_MIN_PX))
        self.assertTrue(box[0] <= 600 - frames.PART_MARGIN_PX and box[2] >= 610 + frames.PART_MARGIN_PX)
        corner = frames.changed_part(before, with_box(before, (0, 760, 5, 767)))
        self.assertEqual((corner[0], corner[3]), (0, 768))
        self.assertEqual((corner[2] - corner[0], corner[3] - corner[1]), (frames.PART_MIN_PX, frames.PART_MIN_PX))
        wide = frames.changed_part(before, with_box(before, (100, 300, 700, 340)))
        self.assertEqual((wide[0], wide[2]), (100 - frames.PART_MARGIN_PX, 701 + frames.PART_MARGIN_PX))

    def test_a_big_change_or_two_far_apart_send_the_whole(self) -> None:
        before = screen(size=self.SIZE)
        self.assertIsNone(frames.changed_part(before, with_box(before, (100, 100, 1200, 700))))
        far = with_box(with_box(before, (10, 60, 30, 80)), (1300, 700, 1320, 720))
        self.assertIsNone(frames.changed_part(before, far))
        self.assertIsNone(frames.changed_part(before, before.copy()))   # nothing changed: the caller sends the whole

    def test_overview_keeps_the_shape(self) -> None:
        self.assertEqual(frames.overview_size(1366, 768), (480, 270))
        self.assertEqual(frames.overview_size(768, 1366), (270, 480))
        self.assertEqual(frames.overview_size(300, 200), (300, 200))


if __name__ == "__main__":
    unittest.main()

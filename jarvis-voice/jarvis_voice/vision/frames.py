"""Live frames: small grey fingerprints, change detection over a grid, and an adaptive pace.

Plan Phase 2 (docs/DESKTOP_AGENT_PLAN.md). Pure image arithmetic with Pillow: no Windows call,
no model, no network, no disk. A frame never leaves the engine from here.

  fingerprint   one capture -> a grey picture of GRID_COLS x GRID_ROWS cells, CELL_PX pixels
                each (area average, so a one-pixel caret barely moves it).
  compare       two fingerprints -> which grid cells changed and how much, merged into boxes
                in desktop pixels. With the two full frames as well, each box is tightened to
                the pixels that really changed.
  FrameBuffer   the last few fingerprints (bounded by count and by bytes) and, only while a watch
                is on, the single latest full frame. `clear()` drops everything.
  Pacer         how long to wait before the next look: slower while nothing changes, quick
                right after a change, never faster than FASTEST_SECS.

Every threshold and time below is a first value, chosen on generated pictures (tests and the
measurements in the report of 19 Dec 2026), not tuned on real screens yet.

All of this file is original code written for this project.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
from typing import Any

# Grid of the fingerprint: 16 x 9 cells fits a 16:9 screen; other shapes are stretched, which is
# fine for "did this part change". First values.
GRID_COLS = 16
GRID_ROWS = 9
# Fingerprint pixels per cell side: 16 x 12 = 192 by 9 x 12 = 108 pixels, 20,736 bytes. First value.
CELL_PX = 12
# A fingerprint pixel counts as changed when its grey level moved by more than this (0..255).
# Leaves out JPEG-like noise and anti-aliasing shimmer. First value.
PIXEL_DELTA = 24
# A cell counts as changed when at least this share of its pixels changed. A blinking caret
# (1-2 px wide) changes far less than this in a 12 x 12 cell of a 1080p screen. First value.
CELL_MIN_SHARE = 0.04
# A share is relative: on a small window or region one cell stands for few desktop pixels, and a
# caret alone passes it (a 2 x 20 px caret in a 400 x 300 area did). So a group of changed cells
# counts only if it also stands for at least this many changed desktop pixels (its cells' shares
# times the cell's desktop area). A 2 x 20 px caret is ~40-50 px by this measure. On a 1920 x 1080
# area one cell is 120 x 120 px, so any cell that passes CELL_MIN_SHARE is already ~576 px and the
# floor changes nothing there. First value: a change smaller than ~14 x 14 px is not reported.
MIN_CHANGED_PX = 200
# The same test on full frames, when tightening a box. First value.
FULL_PIXEL_DELTA = 32
# At most this many boxes are reported (largest first). First value.
MAX_BOXES = 8

# Buffer bounds. First values: 30 fingerprints are ~0.6 MB; the byte cap wins if CELL_PX grows.
MAX_FRAMES = 30
MAX_FINGERPRINT_BYTES = 2 * 1024 * 1024

# Pace (seconds). First values.
START_SECS = 0.5      # first wait
FASTEST_SECS = 0.2    # never faster than 5 looks a second
AFTER_CHANGE_SECS = 0.25
SLOWEST_SECS = 2.0    # while nothing changes, at most this long between looks
SLOWDOWN = 1.5        # each quiet look waits this much longer than the one before


Region = tuple[int, int, int, int]   # left, top, width, height in desktop pixels
Box = tuple[int, int, int, int]      # left, top, right, bottom in desktop pixels


@dataclass(frozen=True)
class Fingerprint:
    """A capture shrunk to grey cells. `region` is the desktop area it shows; `source` the capture's size."""

    data: bytes
    size: tuple[int, int]
    region: Region
    source: tuple[int, int]
    at: float = 0.0

    @property
    def nbytes(self) -> int:
        return len(self.data)


@dataclass(frozen=True)
class ChangedArea:
    box: Box
    share: float          # share of the box's pixels that changed (0..1), from the grid
    cells: int


@dataclass(frozen=True)
class Change:
    changed: bool
    share: float                                   # share of the whole area that changed (0..1)
    areas: tuple[ChangedArea, ...] = ()
    reason: str = ""                               # set when the area itself moved or changed size
    cells: tuple[tuple[int, int, float], ...] = field(default=(), repr=False)


def fingerprint(image: Any, region: Region, at: float = 0.0) -> Fingerprint:
    """A capture (PIL image of `region`) -> its fingerprint."""
    from PIL import Image

    size = (GRID_COLS * CELL_PX, GRID_ROWS * CELL_PX)
    grey = image.convert("L") if image.mode != "L" else image
    # BOX = the mean of every source pixel under a fingerprint pixel; `reducing_gap` shrinks a big
    # capture in two cheap steps first (measured: much faster on 4K, same result to the eye).
    small = grey.resize(size, Image.BOX, reducing_gap=3.0)
    return Fingerprint(small.tobytes(), size, tuple(int(v) for v in region), (image.width, image.height), at)


def _mask(diff: Any, delta: int) -> Any:
    table = [0] * (delta + 1) + [255] * (255 - delta)
    return diff.point(table)


def _cell_box(col0: int, row0: int, col1: int, row1: int, region: Region) -> Box:
    """Cells [col0..col1] x [row0..row1] -> desktop pixels."""
    left, top, width, height = region
    return (
        left + (col0 * width) // GRID_COLS,
        top + (row0 * height) // GRID_ROWS,
        left + ((col1 + 1) * width) // GRID_COLS,
        top + ((row1 + 1) * height) // GRID_ROWS,
    )


def _groups(changed: dict[tuple[int, int], float]) -> list[list[tuple[int, int]]]:
    """Changed cells that touch (sides or corners) -> one group each."""
    seen: set[tuple[int, int]] = set()
    groups: list[list[tuple[int, int]]] = []
    for start in sorted(changed, key=lambda c: (c[1], c[0])):
        if start in seen:
            continue
        group, todo = [], [start]
        seen.add(start)
        while todo:
            col, row = todo.pop()
            group.append((col, row))
            for dc in (-1, 0, 1):
                for dr in (-1, 0, 1):
                    near = (col + dc, row + dr)
                    if near in changed and near not in seen:
                        seen.add(near)
                        todo.append(near)
        groups.append(group)
    return groups


def compare(before: Fingerprint, after: Fingerprint, *, full_before: Any = None, full_after: Any = None) -> Change:
    """What changed from `before` to `after`. Full frames (optional, same size) tighten the boxes."""
    from PIL import Image, ImageChops, ImageStat

    if before.region != after.region or before.size != after.size:
        left, top, width, height = after.region
        box = (left, top, left + width, top + height)
        return Change(True, 1.0, (ChangedArea(box, 1.0, GRID_COLS * GRID_ROWS),), reason="the area moved or changed size")
    a = Image.frombytes("L", before.size, before.data)
    b = Image.frombytes("L", after.size, after.data)
    mask = _mask(ImageChops.difference(a, b), PIXEL_DELTA)
    share = ImageStat.Stat(mask).mean[0] / 255.0
    # Each cell's share of changed pixels, by one more area average down to the grid itself.
    per_cell = list(mask.resize((GRID_COLS, GRID_ROWS), Image.BOX).tobytes())
    cells: dict[tuple[int, int], float] = {}
    for index, value in enumerate(per_cell):
        amount = value / 255.0
        if amount >= CELL_MIN_SHARE:
            cells[(index % GRID_COLS, index // GRID_COLS)] = amount
    if not cells:
        return Change(False, share)
    cell_px = (after.region[2] / GRID_COLS) * (after.region[3] / GRID_ROWS)   # desktop pixels in one cell
    groups = [g for g in _groups(cells) if sum(cells[c] for c in g) * cell_px >= MIN_CHANGED_PX]
    if not groups:
        return Change(False, share)
    kept = {c for g in groups for c in g}
    cells = {c: s for c, s in cells.items() if c in kept}
    areas: list[ChangedArea] = []
    for group in groups:
        cols = [c for c, _r in group]
        rows = [r for _c, r in group]
        col0, col1, row0, row1 = min(cols), max(cols), min(rows), max(rows)
        span = (col1 - col0 + 1) * (row1 - row0 + 1)
        box = _cell_box(col0, row0, col1, row1, after.region)
        if full_before is not None and full_after is not None:
            box = tighten(box, after.region, full_before, full_after)
        areas.append(ChangedArea(box, sum(cells[c] for c in group) / span, len(group)))
    areas.sort(key=lambda a: (a.box[2] - a.box[0]) * (a.box[3] - a.box[1]) * a.share, reverse=True)
    ordered = tuple((c, r, s) for (c, r), s in sorted(cells.items(), key=lambda item: (item[0][1], item[0][0])))
    return Change(True, share, tuple(areas[:MAX_BOXES]), cells=ordered)


def tighten(box: Box, region: Region, full_before: Any, full_after: Any) -> Box:
    """The part of `box` whose full-resolution pixels really changed (the box itself when unsure)."""
    from PIL import ImageChops

    if full_before.size != full_after.size or full_after.width <= 0 or full_after.height <= 0:
        return box
    left, top, width, height = region
    sx, sy = full_after.width / max(width, 1), full_after.height / max(height, 1)
    crop = (
        max(0, int((box[0] - left) * sx)), max(0, int((box[1] - top) * sy)),
        min(full_after.width, int(round((box[2] - left) * sx))), min(full_after.height, int(round((box[3] - top) * sy))),
    )
    if crop[2] <= crop[0] or crop[3] <= crop[1]:
        return box
    diff = ImageChops.difference(full_before.crop(crop).convert("L"), full_after.crop(crop).convert("L"))
    inner = _mask(diff, FULL_PIXEL_DELTA).getbbox()
    if inner is None:
        return box
    return (
        left + int((crop[0] + inner[0]) / sx), top + int((crop[1] + inner[1]) / sy),
        left + int(round((crop[0] + inner[2]) / sx)), top + int(round((crop[1] + inner[3]) / sy)),
    )


def narrow(areas: tuple[ChangedArea, ...], touched: list[Box]) -> tuple[ChangedArea, ...]:
    """Grid-sized areas (first look vs last look) cut down to the exact boxes seen changing between
    consecutive looks. An area no exact box falls in stays as it is."""
    out: list[ChangedArea] = []
    for area in areas:
        x0, y0, x1, y1 = area.box
        inside = [
            (max(x0, b[0]), max(y0, b[1]), min(x1, b[2]), min(y1, b[3]))
            for b in touched
            if b[0] < x1 and x0 < b[2] and b[1] < y1 and y0 < b[3]
        ]
        if inside:
            box = (min(b[0] for b in inside), min(b[1] for b in inside), max(b[2] for b in inside), max(b[3] for b in inside))
            out.append(ChangedArea(box, area.share, area.cells))
        else:
            out.append(area)
    return tuple(out)


def image_bytes(image: Any) -> int:
    """Memory a PIL image holds for its pixels (approximately: width x height x bands)."""
    if image is None:
        return 0
    return int(image.width) * int(image.height) * len(image.getbands())


class FrameBuffer:
    """The last fingerprints, bounded by count and bytes, and the latest full frame only while watching."""

    def __init__(self, max_frames: int = MAX_FRAMES, max_bytes: int = MAX_FINGERPRINT_BYTES) -> None:
        self.max_frames = max(1, int(max_frames))
        self.max_bytes = max(1, int(max_bytes))
        self._frames: deque[Fingerprint] = deque()
        self._bytes = 0
        self._full: Any = None
        self.watching = False

    def start_watch(self) -> None:
        self.watching = True

    def end_watch(self) -> None:
        """The watch is over: no full frame is kept from here on."""
        self.watching = False
        self._full = None

    def add(self, print_: Fingerprint, full: Any = None) -> Any:
        """Keep a fingerprint (and, while watching, `full` as the one full frame).

        Returns the full frame it replaces, for one comparison by the caller; the buffer itself
        never holds more than one full frame.
        """
        self._frames.append(print_)
        self._bytes += print_.nbytes
        while len(self._frames) > self.max_frames or (self._bytes > self.max_bytes and len(self._frames) > 1):
            self._bytes -= self._frames.popleft().nbytes
        replaced = self._full
        self._full = full if self.watching else None
        return replaced if self.watching else None

    @property
    def latest(self) -> Fingerprint | None:
        return self._frames[-1] if self._frames else None

    @property
    def previous(self) -> Fingerprint | None:
        return self._frames[-2] if len(self._frames) > 1 else None

    @property
    def full(self) -> Any:
        return self._full

    def __len__(self) -> int:
        return len(self._frames)

    def fingerprint_bytes(self) -> int:
        return self._bytes

    def full_bytes(self) -> int:
        return image_bytes(self._full)

    def clear(self) -> None:
        self._frames.clear()
        self._bytes = 0
        self.end_watch()


class Pacer:
    """Seconds until the next look: slower while quiet (up to SLOWEST_SECS), quick after a change."""

    def __init__(self, start: float = START_SECS, fastest: float = FASTEST_SECS, after_change: float = AFTER_CHANGE_SECS,
                 slowest: float = SLOWEST_SECS, slowdown: float = SLOWDOWN) -> None:
        self.fastest = max(0.05, float(fastest))
        self.slowest = max(self.fastest, float(slowest))
        self.after_change = min(max(float(after_change), self.fastest), self.slowest)
        self.slowdown = max(1.0, float(slowdown))
        self.interval = min(max(float(start), self.fastest), self.slowest)

    def next(self, changed: bool) -> float:
        if changed:
            self.interval = self.after_change
        else:
            self.interval = min(self.slowest, max(self.fastest, self.interval * self.slowdown))
        return self.interval


# ── The changed part of a picture (speed: `[screen] changed_part`, off by default) ──────────────
#
# After the hands' own action the brain gets the screen again. When it already holds a recent
# picture of the same view, most of the new one repeats it. `changed_part` compares the two
# pictures exactly as the brain gets them (after the downscale, before the JPEG) and gives the one
# box that holds every pixel that differs, so the caller can send that part and a small overview
# in place of the whole. Whatever is outside the box is, pixel for pixel within PART_PIXEL_DELTA,
# what the brain already has. Measured in tools/perf/screen_loop.py; every value is a first value.

# A pixel differs when any colour channel moved more than this (0..255). The two pictures come
# from the same resampling of the same kind of grab, so unchanged pixels are equal; this only
# leaves out the last bit of dithering. First value.
PART_PIXEL_DELTA = 6
# The box is widened by this many picture pixels on every side (what is next to the change). First value.
PART_MARGIN_PX = 24
# ... and to at least this size, so a one-letter change still comes with the control around it. First value.
PART_MIN_PX = 200
# A box bigger than this share of the picture is not worth cutting: the whole picture goes. First value.
PART_MAX_SHARE = 0.35
# Long side of the overview that goes with the part. First value.
OVERVIEW_DIM = 480
# After this many parts in a row the next picture is whole again, so the brain's idea of the
# screen never rests on a long chain of patches. First value.
PART_MAX_IN_A_ROW = 3


def changed_box(before: Any, after: Any, delta: int = PART_PIXEL_DELTA) -> Box | None:
    """The box (left, top, right, bottom, in the pictures' own pixels) holding every pixel that differs
    between two pictures of the same size and mode. None when nothing differs. Raises ValueError when
    the pictures cannot be compared (sizes or modes differ): the caller then sends the whole picture."""
    from PIL import ImageChops

    if before is None or after is None or before.size != after.size or before.mode != after.mode:
        raise ValueError("the two pictures cannot be compared")
    diff = ImageChops.difference(before, after)
    bands = diff.split()
    most = bands[0]
    for band in bands[1:]:
        most = ImageChops.lighter(most, band)   # the largest move of any colour channel
    return _mask(most, max(0, min(254, int(delta)))).getbbox()


def changed_part(before: Any, after: Any, *, delta: int = PART_PIXEL_DELTA, margin: int = PART_MARGIN_PX,
                 min_px: int = PART_MIN_PX, max_share: float = PART_MAX_SHARE) -> Box | None:
    """The part of `after` to send in place of the whole picture, or None to send the whole.

    None when: the pictures cannot be compared, nothing changed (the caller decides what to say),
    or the part would be more than `max_share` of the picture."""
    try:
        box = changed_box(before, after, delta)
    except ValueError:
        return None
    if box is None:
        return None
    width, height = after.size
    left, top, right, bottom = box[0] - margin, box[1] - margin, box[2] + margin, box[3] + margin
    # At least min_px each way, grown evenly, then moved back inside the picture.
    grow_x, grow_y = max(0, min_px - (right - left)), max(0, min_px - (bottom - top))
    left, right = left - grow_x // 2, right + (grow_x + 1) // 2
    top, bottom = top - grow_y // 2, bottom + (grow_y + 1) // 2
    if left < 0:
        left, right = 0, right - left
    if top < 0:
        top, bottom = 0, bottom - top
    if right > width:
        left, right = left - (right - width), width
    if bottom > height:
        top, bottom = top - (bottom - height), height
    left, top = max(0, left), max(0, top)
    if (right - left) * (bottom - top) > max_share * width * height:
        return None
    return (left, top, right, bottom)


def overview_size(width: int, height: int, long_side: int = OVERVIEW_DIM) -> tuple[int, int]:
    """The overview's size: the picture's shape, its long side at most `long_side`."""
    scale = min(1.0, long_side / max(width, height, 1))
    return max(1, round(width * scale)), max(1, round(height * scale))

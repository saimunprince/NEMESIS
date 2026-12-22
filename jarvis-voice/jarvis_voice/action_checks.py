"""Checks around every screen action of the engine's hands (desktop agent plan, Phase 1).

The brain decides on a screenshot, then thinks for seconds before it acts. In
that time a dialog can open, a page can load, a notification can take the
focus. Nothing used to look again before the click. This module holds the
checks that screen.py runs before and after every input action:

1. Fresh screen (verify before). A small grey fingerprint of the screen is
   taken right before the action. The whole screen is compared with the
   screen the next action expects (the brain's last picture, or the screen
   right after the hands' own previous action in the same reply); the square
   around the target is always compared with the picture the brain really
   got, so a dialog the hands' own first click opened is never clicked blind
   (one exception: a scroll right after the hands' own scroll at the same
   place, with the same window in front, where the page is expected to have
   moved).
   A meaningful change refuses the action and the brain gets a fresh picture.
   Content that keeps moving (changed in both gaps of three reads) is left
   out, but never in the target's square unless it is still moving after
   `near_settle_s` (a video under a player's buttons, not a dialog fading in).
   Cells that changed at two refusals (between different looks) are learned
   as content that updates on its own, up to `restless_max_frac` of the
   screen, and the brain is told when they hid a change; `max_stale`
   refusals in a row stop the work.
2. Focus. The window in front is recorded when the brain looks (and after the
   hands' own actions). Typing or keys into a different window in front are
   refused. A shell, terminal or Run box in front while typing is flagged as
   high risk (reported only: the gate that acts on it is the next wave);
   with no look at all this turn, typing or keys into one need a look first.
3. Password boxes. Typing into a focused password box is refused (the user
   types passwords, never the brain), as the computer sidecar's type_into does;
   so are key presses that write (letters, digits, a paste).
   A type or key call whose own keys may move the focus part way through (a
   Tab or a Return before more text, alt+Tab, win+r, a shortcut before
   letters) is sent in parts (`type_parts`, `key_parts`); the focus and
   password checks run again before each later part.
4. Re-find before act. For "click a control by name", the control is found
   again right before the click: same window, same name and role, enabled,
   and where it was.
5. Effect (verify after). An action that should change the screen and changed
   nothing is reported; after `max_no_change` such actions in a row the screen
   work stops instead of looping. Around a click a finer test is used, so a
   checkbox tick or a radio dot counts as a change.

Jarvis's own windows are left out of every compare only where they can be
seen at both reads (another app's window above one hides that part), and
never in the square around a target.

Original code for this engine. The idea of a fingerprint compare before an
input and a "no progress" stop comes from the computer sidecar's own
`jarvis-computer/action_safety.py` (also original, not vendor-derived: see
docs/SOURCE_PROVENANCE.md); the code here is written fresh for the engine's
live path, with a cell mask (Pillow, in C) instead of a Python loop, a check
around the target point, own-window masking and a moving-content probe.

Everything except the small Windows readers at the bottom is pure and is
tested with generated images and fakes (tests/test_action_checks.py,
tests/test_screen_checks.py). No real screen, mouse or keyboard there.

Freefall audit wave F1 (docs/FREEFALL_AUDIT.md), at the bottom: F5, a box whose
password flag cannot be read (UI Automation timed out or failed) counts as one
that cannot be typed into, and a text box named for a PIN, a one-time code, a
card's security code or a passcode counts as a password box (`credential_name`;
the word list is adapted from freefall's SENSITIVE_FIELD, MIT, narrowed to
credentials, Bangla added); F1, the read-back of what was typed
(`focused_value`, `read_back`): the box's text is read in memory, compared, and
dropped. Only a match flag and two lengths ever leave this module.
Parts adapted from freefall (https://github.com/walidboulanouar/freefall, commit 67d3757), MIT License,
Copyright (c) 2026 Freefall contributors (src/freefall/safety/gate.py SENSITIVE_FIELD stems).

Every threshold below is a FIRST VALUE, chosen by reasoning about a 1920x1080
screen, not measured on real desktops. A real desktop run has to confirm them.
"""

from __future__ import annotations

import ctypes
import math
import os
import re
import unicodedata
from dataclasses import dataclass, field
from typing import Any, Iterable, Sequence

from jarvis_voice import hostos  # noqa: E402 - the OS is read in the platform layer only
IS_WINDOWS = hostos.on_windows()

Rect = tuple[int, int, int, int]       # left, top, right, bottom (real desktop pixels)
Region = tuple[int, int, int, int]     # left, top, width, height (what a Shot covers)

# ── Tunables (first values) ─────────────────────────────────────────────────

# Fingerprint grid: about this many cells across and down. A 1920x1080 screen
# gives 160x90 cells of 12x12 pixels: a typed word, a button turning blue or a
# small dialog all move several cells, while one cell is far coarser than JPEG
# or ClearType noise.
FP_COLS = 160
FP_ROWS = 90


@dataclass(frozen=True)
class CheckLimits:
    """The checks' switches and thresholds (config.py style; every number a first value).

    These are pure safety checks that only refuse more, so they are on by
    default. Each can be switched off on its own. Not in settings.toml yet: the
    integration wave can add a `[screen]` key per field.
    """

    fresh: bool = True        # 1. refuse when the screen changed since the brain's last look
    focus: bool = True        # 2. refuse typing / keys into a different window in front; flag shells
    password: bool = True     # 3. refuse typing into a focused password box
    refind: bool = True       # 4. click_element: find the control again right before the click
    effect: bool = True       # 5. report "no visible change"; stop after max_no_change in a row

    # A cell counts as changed when its grey level (0-255, the cell's average)
    # moved more than this. Below it: JPEG-free resampling and font smoothing.
    noise: int = 12
    # Fresh check, whole picture: more than this share of cells changed = the
    # screen changed meaningfully (2 % of 160x90 = 288 cells, about a 200x200
    # pixel area at 1080p). A ticking clock (2-4 cells) or a blinking caret
    # (1-2 cells) stays far below. Same value as the sidecar's stale check.
    stale_frac: float = 0.02
    # Fresh check, around the target point: a square of (2*radius+1)^2 cells
    # (5x5 = about 60x60 pixels at 1080p). At least `near_cells` changed in it =
    # what is under the pointer changed, even if the rest of the screen did not
    # (a notification or a menu over the button). A caret next to the click
    # point is 1-2 cells and does not count.
    near_radius: int = 2
    near_cells: int = 6
    # When the first compare says "changed", two more fingerprints, this long
    # apart: cells that changed in BOTH gaps keep moving on their own (a video,
    # an animation, Jarvis's own orb) and are left out of the compare. Content
    # that changed in the first gap only (a dialog finishing its fade-in) is
    # not moving content: it counts.
    probe_s: float = 0.15
    # Moving content right at the target (the near square) is never left out
    # on the probe alone: it is watched every poll_s for up to this long. If
    # it goes still, it was something arriving (a dialog or tooltip fading in)
    # and it counts; only if it is still moving at the end (a video under a
    # player's buttons) is it left out.
    near_settle_s: float = 0.6
    # A scroll right after the hands' own scroll, in the same reply and within
    # this many desktop pixels of it, is checked against the screen after that
    # scroll, not the brain's last picture: the page under the pointer is
    # expected to have moved ("scroll down, scroll down"). Clicks and drags
    # after a scroll are still checked against the picture. 24 px = 2 cells at
    # 1080p.
    rescroll_px: int = 24
    # This many refusals in a row for "the screen changed since your last
    # look" (or "a different window is in front") stop the screen work, as the
    # sidecar's MAX_STALE_REPLANS did: a screen that never settles must not
    # loop for ever. Cells that changed at two refusals in a row (between
    # different looks) are taken as content that updates on its own (a graph,
    # a ticker), and are left out away from the target; one change alone (a
    # window or a dialog that appeared once) is never learned.
    max_stale: int = 3
    # The learned area is never bigger than this share of the screen; cells
    # that would take it past this are not learned (they keep counting). 5 % of
    # 160x90 = 720 cells, about a 480x360 pixel panel at 1080p: a dashboard
    # graph, not a window. First value.
    restless_max_frac: float = 0.05
    # A type or key call that moves the focus part way through (a Tab or a
    # Return before more text, alt+Tab, win+r, a shortcut before letters) is
    # sent in parts; before each later part, this long after the one before,
    # the window in front and the password box are read again (the app needs
    # a moment to move its focus). First value.
    refocus_s: float = 0.1
    # Effect check: at least this many changed cells = the action did something.
    progress_min_cells: int = 3
    # Effect check around a click / drag point: a finer noise level and one
    # changed cell are enough there (a checkbox tick or a radio dot moves only
    # 1-2 cells of 12x12 pixels; measured on generated images, not a desktop).
    effect_near_noise: int = 6
    effect_near_cells: int = 1
    # Effect check for typing: one changed cell is enough (three 12-pixel
    # letters move only 2-4 cells; generated images).
    type_min_cells: int = 1
    # This many screen-changing actions in a row with no visible change = stop.
    max_no_change: int = 3
    # Typed text shorter than this (visible characters) is not expected to
    # show: one or two letters can fall under the cell noise.
    min_type_chars: int = 3
    # After an action in the middle of a step, the screen is read every
    # poll_s until two reads agree (the action's own effect has finished), at
    # most until the existing settle time (ScreenLimits.settle_ms).
    poll_s: float = 0.05
    # Re-find: when more than this passed since the control was found, it is
    # found again before the click (a fresh read inside this time is the
    # "found right before"). A read costs 50-300 ms on a big window, so it is
    # not done twice back to back.
    refind_gap_s: float = 0.25
    # Re-find: the control's middle or size may move this many pixels at most.
    refind_move_px: int = 8
    # Reading the focused control (password check) gives up after this long.
    focus_timeout_s: float = 1.0
    # Freefall audit F5: when that read cannot tell (UI Automation timed out or failed), nothing is typed
    # (before: it was typed). A fix, on by default; `false` brings back the old behaviour.
    unknown_box_refuses: bool = True


# A click-through (WS_EX_TRANSPARENT) window of Jarvis bigger than this many
# pixels is not masked: it is an overlay over the whole screen (look-sign.js
# opens one per display), and what shows through it is the other apps. Small
# ones (the floating orb) are masked. First value.
MAX_CLICKTHROUGH_AREA = 600 * 600
# Rect pieces kept per own window after taking away the windows above it;
# more = mask nothing for that window (never more blind). First value.
MAX_PIECES = 64


# ── Fingerprints ───────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Fingerprint:
    """A tiny grey copy of one desktop region: one pixel per cell (each the average of the cell)."""

    image: Any                 # PIL image, mode "L"
    region: Region             # the desktop region it shows (left, top, width, height)

    @property
    def size(self) -> tuple[int, int]:
        return self.image.size


def fingerprint(image: Any, region: Region, cols: int = FP_COLS, rows: int = FP_ROWS) -> Fingerprint:
    """PIL image of `region` -> Fingerprint. Box-averages whole blocks of pixels (Image.reduce, in C)."""
    if image.mode not in ("RGB", "L"):
        image = image.convert("RGB")
    fx = max(1, image.width // max(1, cols))
    fy = max(1, image.height // max(1, rows))
    small = image.reduce((fx, fy)) if (fx, fy) != (1, 1) else image
    if small.mode != "L":
        small = small.convert("L")
    return Fingerprint(small, tuple(int(v) for v in region))  # type: ignore[arg-type]


_LUTS: dict[int, list[int]] = {}


def _lut(noise: int) -> list[int]:
    noise = max(0, min(int(noise), 254))
    if noise not in _LUTS:
        _LUTS[noise] = [0] * (noise + 1) + [255] * (255 - noise)
    return _LUTS[noise]


def comparable(a: Fingerprint | None, b: Fingerprint | None) -> bool:
    return a is not None and b is not None and a.region == b.region and a.size == b.size


def changed_mask(a: Fingerprint, b: Fingerprint, noise: int) -> Any:
    """Cells that differ by more than `noise`: 255 = changed, 0 = same."""
    from PIL import ImageChops

    return ImageChops.difference(a.image, b.image).point(_lut(noise))


def _cell_box(rect: Rect, region: Region, size: tuple[int, int]) -> tuple[int, int, int, int] | None:
    """Desktop rect -> the cells it touches (x0, y0, x1, y1; exclusive end), or None if outside."""
    left, top, width, height = region
    cols, rows = size
    if width <= 0 or height <= 0:
        return None
    x0 = math.floor((rect[0] - left) * cols / width)
    y0 = math.floor((rect[1] - top) * rows / height)
    x1 = math.ceil((rect[2] - left) * cols / width)
    y1 = math.ceil((rect[3] - top) * rows / height)
    x0, y0, x1, y1 = max(x0, 0), max(y0, 0), min(x1, cols), min(y1, rows)
    if x1 <= x0 or y1 <= y0:
        return None
    return x0, y0, x1, y1


def _cell_of(point: tuple[int, int], region: Region, size: tuple[int, int]) -> tuple[int, int] | None:
    left, top, width, height = region
    cols, rows = size
    if width <= 0 or height <= 0:
        return None
    cx = math.floor((point[0] - left) * cols / width)
    cy = math.floor((point[1] - top) * rows / height)
    if not (0 <= cx < cols and 0 <= cy < rows):
        return None
    return cx, cy


def _count(mask: Any) -> int:
    return int(mask.histogram()[255])


@dataclass(frozen=True)
class Comparison:
    """How two fingerprints of the same region differ."""

    comparable: bool
    changed: int = 0           # changed cells, after the ignored ones were taken out
    total: int = 0             # cells in the picture
    near: int = 0              # changed cells around the worst target point
    ignored: int = 0           # changed cells left out (Jarvis's own windows, moving content)

    @property
    def fraction(self) -> float:
        return self.changed / self.total if self.total else 0.0


def _near_boxes(targets: Sequence[tuple[int, int]], region: Region, size: tuple[int, int], radius: int) -> list[tuple[int, int, int, int]]:
    """The square of cells around each target point (x0, y0, x1, y1; exclusive end)."""
    boxes = []
    for point in targets:
        cell = _cell_of(point, region, size)
        if cell is None:
            continue
        cx, cy = cell
        boxes.append((max(cx - radius, 0), max(cy - radius, 0), min(cx + radius + 1, size[0]), min(cy + radius + 1, size[1])))
    return boxes


def compare(
    a: Fingerprint | None,
    b: Fingerprint | None,
    *,
    noise: int = CheckLimits.noise,
    ignore: Iterable[Rect] = (),
    moving: Any = None,
    targets: Sequence[tuple[int, int]] = (),
    radius: int = CheckLimits.near_radius,
    moving_near: bool = False,
) -> Comparison:
    """Compare two fingerprints of the same region.

    `ignore`: desktop rects whose cells do not count (Jarvis's own windows,
    only where they show at both reads: see `intersect_rects`). They are
    never applied in the square around a target: what is under the pointer
    always counts, even if the window reader got the z-order wrong (Jarvis's
    own content changing there, such as the moving orb, is then handled as
    moving content by the caller's probe).
    `moving`: a mask from `moving_mask` / `steady_moving` (cells that change on
    their own). It is NOT applied in the square around a target unless
    `moving_near` (the caller watched that square and it kept moving).
    `targets`: desktop points; `near` is the most changed cells in a square
    around any of them.
    """
    if a is None or b is None or not comparable(a, b):
        return Comparison(False)
    from PIL import ImageChops, ImageDraw

    mask = changed_mask(a, b, noise)
    raw = _count(mask)
    near_boxes = _near_boxes(targets, a.region, a.size, radius)
    boxes = [box for box in (_cell_box(r, a.region, a.size) for r in ignore) if box is not None]
    if boxes:
        kept = mask.copy() if near_boxes else None
        draw = ImageDraw.Draw(mask)
        for x0, y0, x1, y1 in boxes:
            draw.rectangle((x0, y0, x1 - 1, y1 - 1), fill=0)
        for box in near_boxes:
            mask.paste(kept.crop(box), box[:2])
    if moving is not None and moving.size == mask.size:
        if near_boxes and not moving_near:
            moving = moving.copy()
            draw = ImageDraw.Draw(moving)
            for x0, y0, x1, y1 in near_boxes:
                draw.rectangle((x0, y0, x1 - 1, y1 - 1), fill=0)
        mask = ImageChops.subtract(mask, moving)
    changed = _count(mask)
    near = max((_count(mask.crop(box)) for box in near_boxes), default=0)
    return Comparison(True, changed=changed, total=a.size[0] * a.size[1], near=near, ignored=raw - changed)


def moving_mask(first: Fingerprint, second: Fingerprint, noise: int = CheckLimits.noise) -> Any:
    """Cells that changed between two reads a moment apart, grown by one cell."""
    from PIL import ImageFilter

    if not comparable(first, second):
        return None
    return changed_mask(first, second, noise).filter(ImageFilter.MaxFilter(3))


def steady_moving(first: Fingerprint, second: Fingerprint, third: Fingerprint, noise: int = CheckLimits.noise) -> Any:
    """Cells that changed in BOTH gaps of three reads (each grown by one cell): content that keeps moving.

    Something that arrived and then stood still (a dialog at the end of its
    fade-in) changed in the first gap only and is not in the mask."""
    from PIL import ImageChops

    one, two = moving_mask(first, second, noise), moving_mask(second, third, noise)
    if one is None or two is None:
        return None
    return ImageChops.darker(one, two)


def grown_changes(a: Fingerprint, b: Fingerprint, noise: int = CheckLimits.noise) -> Any:
    """Cells that differ between two reads, grown by one cell (what a refusal saw change)."""
    return moving_mask(a, b, noise)


def touching(changes: Any, area: Any) -> Any:
    """The cells of `changes` that lie in `area` or right next to it (both same-size masks)."""
    from PIL import ImageChops, ImageFilter

    if changes is None or area is None or changes.size != area.size:
        return None
    return ImageChops.darker(changes, area.filter(ImageFilter.MaxFilter(3)))


def merge_masks(*masks: Any) -> Any:
    """The union of same-size masks (None ones skipped); None when there is none."""
    from PIL import ImageChops

    out = None
    for mask in masks:
        if mask is None:
            continue
        if out is None:
            out = mask
        elif mask.size == out.size:
            out = ImageChops.lighter(out, mask)
    return out


def both(a: Any, b: Any) -> Any:
    """The cells set in both same-size masks; None when either is missing or the sizes differ."""
    from PIL import ImageChops

    if a is None or b is None or a.size != b.size:
        return None
    return ImageChops.darker(a, b)


def share(mask: Any) -> float:
    """The share of a mask's cells that are set (0 for none)."""
    if mask is None:
        return 0.0
    return _count(mask) / max(1, mask.size[0] * mask.size[1])


def hidden_by(a: Fingerprint, b: Fingerprint, area: Any, *, noise: int = CheckLimits.noise,
              targets: Sequence[tuple[int, int]] = (), radius: int = CheckLimits.near_radius) -> int:
    """Changed cells that `area` leaves out of the compare (never those in a target's square)."""
    if area is None or not comparable(a, b):
        return 0
    full = compare(a, b, noise=noise, targets=targets, radius=radius)
    left = compare(a, b, noise=noise, moving=area, targets=targets, radius=radius)
    return max(0, full.changed - left.changed)


def same_place(before: Sequence[tuple[int, int]], now: Sequence[tuple[int, int]], px: int) -> bool:
    """Both actions aim at points, the same number of them, each within `px` desktop pixels of the other's."""
    if not before or len(before) != len(now):
        return False
    return all(abs(a[0] - b[0]) <= px and abs(a[1] - b[1]) <= px for a, b in zip(before, now))


def stale_reason(cmp: Comparison, limits: CheckLimits, *, near: int | None = None, own_action: bool = False) -> str | None:
    """None = the screen is still what the brain saw; else a plain reason.

    `near`: the changed cells around the target counted against the brain's own
    last look, when that differs from `cmp`'s basis (after the hands' own action
    in the same reply). `own_action`: say that the previous action may have
    changed it."""
    if not cmp.comparable:
        return None
    if cmp.fraction > limits.stale_frac:
        return f"the screen changed since your last look ({cmp.fraction * 100:.1f}% of it is different)"
    if (cmp.near if near is None else near) >= limits.near_cells:
        why = " (your previous action in this reply may have changed it)" if own_action else ""
        return f"what is at the place you aimed at changed since your last look{why}"
    return None


# ── Jarvis's own windows: only where they show ─────────────────────────────


def _area(rect: Rect) -> int:
    return max(0, rect[2] - rect[0]) * max(0, rect[3] - rect[1])


def _overlap(a: Rect, b: Rect) -> Rect | None:
    left, top, right, bottom = max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])
    return (left, top, right, bottom) if right > left and bottom > top else None


def subtract_rect(pieces: Sequence[Rect], cut: Rect) -> list[Rect]:
    """`pieces` minus `cut`: each piece split into at most four that stay outside it."""
    out: list[Rect] = []
    for piece in pieces:
        inner = _overlap(piece, cut)
        if inner is None:
            out.append(piece)
            continue
        left, top, right, bottom = piece
        if top < inner[1]:
            out.append((left, top, right, inner[1]))
        if inner[3] < bottom:
            out.append((left, inner[3], right, bottom))
        if left < inner[0]:
            out.append((left, inner[1], inner[0], inner[3]))
        if inner[2] < right:
            out.append((inner[2], inner[1], right, inner[3]))
    return out


def visible_parts(layers: Sequence[tuple[Rect, bool, bool]], max_clickthrough_area: int = MAX_CLICKTHROUGH_AREA,
                  max_pieces: int = MAX_PIECES) -> list[Rect]:
    """The parts of Jarvis's windows that can be seen.

    `layers`: every shown top-level window from the top of the z-order down
    (EnumWindows order), as (rect, is_jarvis, is_click_through). Another
    app's window above a Jarvis window hides that part of it: its pixels there
    are the other app's and must count. A big click-through Jarvis window (a
    whole-screen overlay) is not masked at all. Too many pieces = that window
    is not masked (never more blind)."""
    above: list[Rect] = []
    found: list[Rect] = []
    for rect, mine, click_through in layers:
        if not mine:
            above.append(rect)
            continue
        if click_through and _area(rect) > max_clickthrough_area:
            continue
        pieces = [rect]
        for cover in above:
            pieces = subtract_rect(pieces, cover)
            if not pieces or len(pieces) > max_pieces:
                break
        if 0 < len(pieces) <= max_pieces:
            found.extend(pieces)
    return found


def intersect_rects(a: Sequence[Rect], b: Sequence[Rect]) -> list[Rect]:
    """Where both lists cover: Jarvis's pixels at both reads (only those changes are Jarvis's own)."""
    return [inner for x in a for y in b if (inner := _overlap(x, y)) is not None]


# ── Keys that write ────────────────────────────────────────────────────────

_CTRL = frozenset({0x11, 0xA2, 0xA3})
_ALT = frozenset({0x12, 0xA4, 0xA5})
_WIN = frozenset({0x5B, 0x5C})
_SHIFT = frozenset({0x10, 0xA0, 0xA1})
_V, _INSERT = 0x56, 0x2D


def _writes_char(code: int) -> bool:
    """A key that puts a character in a text box: space, digits, letters, number pad, punctuation."""
    return (code == 0x20 or 0x30 <= code <= 0x39 or 0x41 <= code <= 0x5A or 0x60 <= code <= 0x6F
            or 0xBA <= code <= 0xC0 or 0xDB <= code <= 0xDF or code == 0xE2)


def key_writes(chords: Sequence[Sequence[int]]) -> bool:
    """Would these key presses (hands.parse_keys) put text into the focused box?

    A character key alone or with shift, with AltGr (ctrl+alt: a character on
    many keyboards), or a paste (ctrl+v, ctrl+shift+v, shift+insert). Tab,
    Return, Escape, arrows, F-keys and ctrl / alt / win shortcuts do not."""
    for chord in chords:
        keys = set(chord)
        ctrl, alt, win = bool(keys & _CTRL), bool(keys & _ALT), bool(keys & _WIN)
        if (ctrl and _V in keys and not alt and not win) or (keys & _SHIFT and _INSERT in keys and not ctrl and not alt):
            return True
        if win or (ctrl != alt):
            continue
        if any(_writes_char(code) for code in keys):
            return True
    return False


def type_parts(text: str) -> list[str]:
    """Typed text split where the focus may have moved: a Tab or a new line followed by more text.

    "alice\\thunter2\\n" -> ["alice\\t", "hunter2\\n"]: the second part is
    checked again (the window in front, a password box) before it is typed.
    Text with no Tab or new line before more text comes back whole, as given."""
    flat = text.replace("\r\n", "\n").replace("\r", "\n")
    parts: list[str] = []
    start = 0
    for i in range(1, len(flat)):
        if flat[i] not in "\t\n" and flat[i - 1] in "\t\n":
            parts.append(flat[start:i])
            start = i
    if not parts:
        return [text]
    parts.append(flat[start:])
    return parts


def key_parts(chords: Sequence[Sequence[int]]) -> list[list[list[int]]]:
    """Key presses split before each run of writing keys that follows a key that does not write.

    A key that does not write (Tab, Return, alt+Tab, win+r, ctrl+a, an
    arrow) may move the focus to another box or window; the writing keys
    after it are checked again before they are pressed. "Tab h i" ->
    [[Tab], [h, i]]; "h i Return" and "Tab Tab" stay one part."""
    parts: list[list[list[int]]] = []
    current: list[list[int]] = []
    after_move = False
    for chord in chords:
        writes = key_writes([chord])
        if writes and after_move and current:
            parts.append(current)
            current = []
        current.append(list(chord))
        after_move = not writes
    if current:
        parts.append(current)
    return parts


# ── No progress ────────────────────────────────────────────────────────────

# Screen tools that should visibly change the screen. key is left out on
# purpose (ctrl+c and many shortcuts change nothing visible), and so are
# mouse_move (a hover may show nothing) and wait.
EXPECTS_CHANGE = frozenset({
    "left_click", "double_click", "triple_click", "right_click",
    "left_click_drag", "scroll", "type", "click_element",
})


def expects_change(name: str, args: dict[str, Any], limits: CheckLimits) -> bool:
    if name not in EXPECTS_CHANGE:
        return False
    if name == "type":
        return len("".join(str(args.get("text") or "").split())) >= limits.min_type_chars
    return True


class ProgressCounter:
    """Screen-changing actions in a row that changed nothing."""

    def __init__(self, max_no_change: int = CheckLimits.max_no_change) -> None:
        self.max_no_change = max(1, int(max_no_change))
        self.no_change = 0

    def reset(self) -> None:
        self.no_change = 0

    def record(self, changed: bool) -> bool:
        """Count one screen-changing action. True = the limit is reached: stop."""
        if changed:
            self.no_change = 0
            return False
        self.no_change += 1
        return self.no_change >= self.max_no_change


# ── The window in front ────────────────────────────────────────────────────


@dataclass(frozen=True)
class WindowInfo:
    """The foreground window. `title` is screen text (untrusted): it goes to the brain cleaned, never to logs."""

    hwnd: int            # the window's handle (Windows) or id (Linux: linux_hands.window_id)
    title: str = ""
    cls: str = ""
    exe: str = ""        # the program: a full path on Windows, the app's name on Linux (AT-SPI)
    pid: int = 0

    @property
    def exe_name(self) -> str:
        return os.path.basename(str(self.exe or "").replace("\\", "/")).lower()


# Programs whose window runs what is typed into it.
SHELL_EXES: dict[str, str] = {
    "cmd.exe": "shell", "powershell.exe": "shell", "pwsh.exe": "shell", "powershell_ise.exe": "shell",
    "bash.exe": "shell", "wsl.exe": "shell", "sh.exe": "shell", "git-bash.exe": "shell",
    "windowsterminal.exe": "terminal", "wt.exe": "terminal", "openconsole.exe": "terminal", "conhost.exe": "terminal",
    "mintty.exe": "terminal", "alacritty.exe": "terminal", "wezterm-gui.exe": "terminal", "putty.exe": "terminal",
    "kitty.exe": "terminal", "hyper.exe": "terminal", "tabby.exe": "terminal", "conemu.exe": "terminal",
    "conemu64.exe": "terminal", "mobaxterm.exe": "terminal", "termius.exe": "terminal",
    # Linux: the app names AT-SPI gives (desk.py, linux_hands.LinuxDesk.front_window).
    "gnome-terminal-server": "terminal", "gnome-terminal": "terminal", "kgx": "terminal", "gnome-console": "terminal",
    "ptyxis": "terminal", "konsole": "terminal", "xterm": "terminal", "uxterm": "terminal", "xfce4-terminal": "terminal",
    "mate-terminal": "terminal", "lxterminal": "terminal", "tilix": "terminal", "terminator": "terminal", "guake": "terminal",
    "kitty": "terminal", "alacritty": "terminal", "wezterm-gui": "terminal", "foot": "terminal", "blackbox": "terminal",
    "qterminal": "terminal", "terminology": "terminal", "yakuake": "terminal",
}
SHELL_CLASSES: dict[str, str] = {
    "ConsoleWindowClass": "terminal",                 # classic console (cmd, PowerShell)
    "CASCADIA_HOSTING_WINDOW_CLASS": "terminal",      # Windows Terminal
    "mintty": "terminal",
}
# The Run box (Win+R) is an ordinary dialog of explorer.exe; only its title
# tells it apart, and the title is translated. English only for now.
RUN_TITLES = frozenset({"run"})


def shell_kind(info: WindowInfo | None) -> str:
    """"shell", "terminal" or "run" when what is typed there can run as a command; "" otherwise."""
    if info is None:
        return ""
    kind = SHELL_CLASSES.get(info.cls) or SHELL_EXES.get(info.exe_name, "")
    if kind:
        return kind
    if info.cls == "#32770" and info.exe_name == "explorer.exe" and info.title.strip().casefold() in RUN_TITLES:
        return "run"
    return ""


# ── Re-find before act ─────────────────────────────────────────────────────


def refind_problem(first: Any, element: Any, again: Any, name: Any, role: Any, move_px: int = CheckLimits.refind_move_px) -> str | None:
    """`element` was found in snapshot `first`; `again` is a new snapshot. None = still there, same place.

    Snapshots and elements are uia.Snapshot / uia.Element (window, elements,
    error; role, name, rect, enabled).
    """
    from jarvis_voice import uia

    what = element.describe() if hasattr(element, "describe") else "control"
    if getattr(again, "error", None) == uia.PRIVATE:
        return uia.PRIVATE
    if first.window and again.window and first.window != again.window:
        return f"A different window is in front now than when the {what} was found"
    same = [e for e in uia.match(again.elements, name, role) if e.role == element.role and e.name == element.name]
    if not same:
        return f"The {what} is not there any more"
    ox, oy = element.center()

    def distance(e: Any) -> int:
        x, y = e.center()
        return abs(x - ox) + abs(y - oy)

    best = min(same, key=distance)
    width = (best.rect[2] - best.rect[0]) - (element.rect[2] - element.rect[0])
    height = (best.rect[3] - best.rect[1]) - (element.rect[3] - element.rect[1])
    if distance(best) > move_px or abs(width) > move_px or abs(height) > move_px:
        return f"The {what} moved since it was found"
    if not best.enabled:
        return f"The {what} is disabled (greyed out) now"
    return None


# ── Windows readers (read-only; call the first two on the hands' thread) ────

if IS_WINDOWS:
    from ctypes import wintypes

    _user32 = ctypes.WinDLL("user32", use_last_error=True)
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _user32.GetForegroundWindow.restype = wintypes.HWND
    _user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    _user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    _user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    _user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    _WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    _user32.EnumWindows.argtypes = [_WNDENUMPROC, wintypes.LPARAM]
    _user32.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
    _user32.GetWindowLongW.restype = ctypes.c_long
    _kernel32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    _kernel32.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
    _kernel32.CloseHandle.argtypes = [wintypes.HANDLE]

    class _ProcessEntry(ctypes.Structure):
        _fields_ = [
            ("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD), ("th32ProcessID", wintypes.DWORD),
            ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", wintypes.DWORD), ("cntThreads", wintypes.DWORD),
            ("th32ParentProcessID", wintypes.DWORD), ("pcPriClassBase", ctypes.c_long), ("dwFlags", wintypes.DWORD),
            ("szExeFile", ctypes.c_wchar * 260),
        ]

    _kernel32.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(_ProcessEntry)]
    _kernel32.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(_ProcessEntry)]

_TH32CS_SNAPPROCESS = 0x2
_INVALID_HANDLE = ctypes.c_void_p(-1).value
# IUIAutomation::GetFocusedElement (UIAutomationClient.h; IUnknown is 0-2,
# then CompareElements 3, CompareRuntimeIds 4, GetRootElement 5,
# ElementFromHandle 6, ElementFromPoint 7, GetFocusedElement 8).
_A_GET_FOCUSED_ELEMENT = 8


def _text_of(hwnd: Any) -> str:
    length = _user32.GetWindowTextLengthW(hwnd)
    if length <= 0:
        return ""
    buffer = ctypes.create_unicode_buffer(length + 1)
    _user32.GetWindowTextW(hwnd, buffer, length + 1)
    return buffer.value


def foreground_window() -> WindowInfo | None:
    """The window in front right now, or None (no window, or not Windows)."""
    if not IS_WINDOWS:
        return None
    from jarvis_voice import desktop

    hwnd = _user32.GetForegroundWindow()
    if not hwnd:
        return None
    cls = ctypes.create_unicode_buffer(256)
    _user32.GetClassNameW(hwnd, cls, 256)
    pid = wintypes.DWORD()
    _user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    return WindowInfo(hwnd=int(hwnd), title=_text_of(hwnd), cls=cls.value,
                      exe=desktop._exe_of(hwnd), pid=int(pid.value))  # noqa: SLF001 — same package: the privacy rule's own reader


def _process_table() -> dict[int, tuple[int, str]]:
    """pid -> (parent pid, exe name) for every process (Toolhelp snapshot)."""
    table: dict[int, tuple[int, str]] = {}
    snap = _kernel32.CreateToolhelp32Snapshot(_TH32CS_SNAPPROCESS, 0)
    if not snap or snap == _INVALID_HANDLE:
        return table
    try:
        entry = _ProcessEntry()
        entry.dwSize = ctypes.sizeof(_ProcessEntry)
        ok = _kernel32.Process32FirstW(snap, ctypes.byref(entry))
        while ok:
            table[int(entry.th32ProcessID)] = (int(entry.th32ParentProcessID), str(entry.szExeFile))
            ok = _kernel32.Process32NextW(snap, ctypes.byref(entry))
    finally:
        _kernel32.CloseHandle(snap)
    return table


def app_pid(table: dict[int, tuple[int, str]], start: int, max_up: int = 4) -> int:
    """The Jarvis app's process: the nearest ancestor of `start` that is not a Python process.

    The engine is started by the app's main process; a venv's python.exe may
    sit in between as a launcher. 0 = not found.
    """
    pid = start
    for _ in range(max_up):
        parent = table.get(pid, (0, ""))[0]
        if not parent or parent not in table:
            return 0
        exe = table[parent][1].lower()
        if not exe.startswith("python"):
            return parent
        pid = parent
    return 0


_APP_PID: int | None = None


_GWL_EXSTYLE = -20
_WS_EX_TRANSPARENT = 0x20


def own_window_rects() -> list[Rect]:
    """The parts of Jarvis's own windows (the app's main process) that can be seen: their changes are not the screen changing.

    Every shown window is listed from the top of the z-order down; another
    app's window above a Jarvis window hides that part of it (visible_parts)."""
    global _APP_PID
    if not IS_WINDOWS:
        return []
    from jarvis_voice import desktop

    if _APP_PID is None:
        try:
            _APP_PID = app_pid(_process_table(), os.getpid())
        except Exception:  # noqa: BLE001 — unknown app = nothing is masked
            _APP_PID = 0
    if not _APP_PID:
        return []
    layers: list[tuple[Rect, bool, bool]] = []
    mine_seen = [False]

    def each(hwnd: Any, _data: Any) -> bool:
        try:
            rect = desktop._shown_rect(hwnd)  # noqa: SLF001 — same package: visible, not minimised, not cloaked
            if rect is None:
                return True
            pid = wintypes.DWORD()
            _user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            mine = pid.value == _APP_PID
            click_through = bool(_user32.GetWindowLongW(hwnd, _GWL_EXSTYLE) & _WS_EX_TRANSPARENT) if mine else False
            layers.append((rect, mine, click_through))
            mine_seen[0] = mine_seen[0] or mine
        except Exception:  # noqa: BLE001 — one odd window must not stop the list
            pass
        return True

    _user32.EnumWindows(_WNDENUMPROC(each), 0)
    return visible_parts(layers) if mine_seen[0] else []


def focused_is_password(timeout_s: float = CheckLimits.focus_timeout_s) -> bool | None:
    """Is the control with the keyboard focus a password box? None = could not tell (never an error).

    Read through UI Automation (IsPassword), in its own time-boxed thread like
    uia.py's reads. Only the flag is read, never the value.
    """
    if not IS_WINDOWS:
        return None
    from jarvis_voice import uia

    def work() -> bool | None:
        with uia._Uia() as reader:  # noqa: SLF001 — same package: one IUIAutomation, released on exit
            out = ctypes.c_void_p()
            method = uia._method(reader._uia, _A_GET_FOCUSED_ELEMENT, ctypes.POINTER(ctypes.c_void_p))  # noqa: SLF001
            if method(ctypes.byref(out)) < 0 or not out.value:
                return None
            node = reader._keep(out.value)  # noqa: SLF001
            return None if node is None else bool(node.is_password)

    try:
        finished, result = uia._timed(work, timeout_s, "jarvis-focus-password")  # noqa: SLF001
    except Exception:  # noqa: BLE001
        return None
    return result if finished else None


@dataclass
class CheckRecord:
    """One check's outcome, as sent in the screen event (phase "check") and kept for the next-wave gate."""

    check: str                 # fresh | focus | password | refind | effect | stuck
    ok: bool | None            # True passed, False refused / no effect, None could not check
    tool: str = ""
    reason: str = ""
    fields: dict[str, Any] = field(default_factory=dict)

    def event(self, step: int) -> dict[str, Any]:
        return {"step": step, "tool": self.tool, "check": self.check, "ok": self.ok, "reason": self.reason, **self.fields}


# ── Credential boxes, and reading back what was typed (freefall audit F5, F1) ──

# Names of text boxes that take a secret the user types themselves: a password, a PIN, a one-time or
# verification code, a card's security code, a passcode, a recovery phrase. Adapted from freefall's
# SENSITIVE_FIELD stems (src/freefall/safety/gate.py, MIT), narrowed to credentials: freefall's list
# also holds e-mail, user name, address and phone, because there a match only costs one more model
# question; here a match refuses the typing, so ordinary form boxes must not match. Bangla and Hindi
# words added. Matched on the box's own name and automation id, folded (NFKC, case, no accents).
# The narrowing is not exact, and errs on the safe side: the one word "pincode" (India's postal code)
# does not match, but "PIN code", "pinCode", "পিন কোড" and "पिन कोड" (also used for the postal code) do;
# the Bangla and Hindi words match anywhere in the name, with no word edge ("পিন" inside a longer word).
_CREDENTIAL_LATIN = (
    r"pass ?(?:word|wd|code|phrase|key)|\bpwd\b|\bpin\b|\botp\b|one[- ]?time|"
    r"\bcvv2?\b|\bcvc2?\b|\bcsc\b|\bcvn\b|security code|card code|verification code|verify code|confirmation code|"
    r"auth(?:entication|enticator)? code|\b2fa\b|\bmfa\b|two[- ]factor|sms code|"
    r"seed phrase|recovery phrase|recovery key|mnemonic|private key|secret key|"
    r"kennwort|passwort|contrasena|senha|mot de passe|wachtwoord|haslo|hasło|parola|sifre|lozinka|heslo|jelszo|salasana|losenord"
)
_CREDENTIAL_OTHER = (
    # bn: password, PIN, OTP, passcode, verification code, secret code / number
    "পাসওয়ার্ড|পাসওয়ার্ড|পাসওয়াড|পিন|ওটিপি|পাসকোড|যাচাই কোড|যাচাইকরণ কোড|ভেরিফিকেশন কোড|গোপন কোড|গোপন নম্বর|গোপন সংখ্যা|"
    # hi (from freefall's list): password, PIN, OTP
    "पासवर्ड|पिन|ओटीपी"
)
# The roles a credential name is looked for on: boxes that take typed text. A document's name is its
# title ("pin_notes.txt"), so documents are left out.
CREDENTIAL_ROLES = frozenset({"Edit", "ComboBox"})


# Word edges inside an automation id (a web box's HTML id is its automation id): lower case to upper
# case ("otpInput", "txtPin"), an upper-case run to a word ("OTPCode"; not "PINs"), and two or more
# letters to a digit ("otp1", "cvv2"; not "a2fa9c", so a hex id does not read as "2fa").
_ID_WORD_EDGE = re.compile(r"(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z]{2})|(?<=[A-Za-z]{2})(?=[0-9])")


def _fold_name(text: str) -> str:
    """NFKC, camelCase and letters-then-digits split into words, case folded, Latin accents dropped, "_" read as a
    space ("-" is a word edge already); Bangla and Devanagari kept as they are."""
    folded = _ID_WORD_EDGE.sub(" ", unicodedata.normalize("NFKC", str(text or ""))).casefold().replace("_", " ")
    plain = "".join(ch for ch in unicodedata.normalize("NFKD", folded)
                    if not (unicodedata.combining(ch) and ord(ch) < 0x0900))
    return unicodedata.normalize("NFC", " ".join(plain.split()))


# The Bangla and Hindi words in the same folded form as the names they are matched on (one spelling of
# "য়" or "ড়" is a single code point, the other two; both become the same here).
CREDENTIAL_FIELD = re.compile(_CREDENTIAL_LATIN + "|" + "|".join(re.escape(_fold_name(w)) for w in _CREDENTIAL_OTHER.split("|")))


def credential_name(*texts: str) -> bool:
    """Does any of these names (a box's name, its automation id) say it takes a PIN, a code or a password?"""
    return any(text and CREDENTIAL_FIELD.search(_fold_name(text)) for text in texts)


@dataclass(frozen=True)
class FieldCheck:
    """The box with the keyboard focus, for the typing checks. Never its text.

    `password`: Windows flags it as a password box. `credential`: a text box named for a PIN, a code or a
    password (credential_name). `failed`: it could not be read (UI Automation timed out or failed), so
    whether it takes a secret is not known."""

    password: bool = False
    credential: bool = False
    failed: bool = False


@dataclass(frozen=True)
class FieldValue:
    """The focused box's text, for the read-back after typing. Lives in memory for a moment; never logged,
    never sent. `key` tells the same box again (process, role, automation id). `text` None = it cannot be
    read (no text to read, a password or credential box, a private window, longer than READ_BACK_MAX_CHARS)."""

    key: tuple = ()
    text: str | None = field(default=None, repr=False)


# Longer box texts are not read back (a whole document): the result is "not confirmed". First value.
READ_BACK_MAX_CHARS = 100_000


@dataclass(frozen=True)
class ReadBack:
    """What the read-back found: `verdict` "typed", "not_confirmed" or "differs", and two lengths. Never text."""

    verdict: str
    typed_chars: int
    box_chars: int | None = None


def _plain(text: str) -> str:
    return text.replace("\r\n", "\n").replace("\r", "\n").replace("\u00a0", " ")


def read_back(typed: str, before: FieldValue | None, after: FieldValue | None) -> ReadBack:
    """Did the typed text land in the box? It must be in the box after typing, more times than before when
    it was there already (freefall's rule, Executor.swift). Text with a Tab or a new line in it is not
    judged (they move the focus, or send the box's text)."""
    want = _plain(typed)
    if not want or "\t" in want or "\n" in want or after is None or after.text is None:
        return ReadBack("not_confirmed", len(want))
    now = _plain(after.text)
    had = 0
    if before is not None and before.text is not None and before.key == after.key:
        had = _plain(before.text).count(want)
    return ReadBack("typed" if now.count(want) > had else "differs", len(want), len(now))


# IUIAutomation / IUIAutomationElement slots (UIAutomationClient.h; IUnknown is 0-2).
_E_GET_PROPERTY = 10          # IUIAutomationElement::GetCurrentPropertyValue
_E_GET_PATTERN_AS = 14        # IUIAutomationElement::GetCurrentPatternAs
_E_PROCESS_ID = 20
_TP_DOCUMENT_RANGE = 7        # IUIAutomationTextPattern::get_DocumentRange
_TR_GET_TEXT = 12             # IUIAutomationTextRange::GetText
_UIA_VALUE_VALUE = 30045      # UIA_ValueValuePropertyId
_UIA_TEXT_PATTERN = 10014     # UIA_TextPatternId
_IID_TEXT_PATTERN = "{32eba289-3583-42c9-9c59-3b6d9a1e9b6a}"
_VT_BSTR = 8


class _Variant(ctypes.Structure):
    # VARIANT: vt, three reserved words, then a union two pointers wide (16 bytes on 32-bit, 24 on 64-bit).
    _fields_ = [("vt", ctypes.c_ushort), ("r1", ctypes.c_ushort), ("r2", ctypes.c_ushort), ("r3", ctypes.c_ushort),
                ("p1", ctypes.c_void_p), ("p2", ctypes.c_void_p)]


def _focused_node(reader: Any) -> Any:
    from jarvis_voice import uia

    out = ctypes.c_void_p()
    method = uia._method(reader._uia, _A_GET_FOCUSED_ELEMENT, ctypes.POINTER(ctypes.c_void_p))  # noqa: SLF001
    if method(ctypes.byref(out)) < 0 or not out.value:
        return None
    return reader._keep(out.value)  # noqa: SLF001


def focused_field(timeout_s: float = CheckLimits.focus_timeout_s) -> FieldCheck | None:
    """The box with the keyboard focus: a password box, a credential box, or could not tell (`failed`).
    None off Windows. Its flag, role, name and automation id are read; never its text."""
    if not IS_WINDOWS:
        return None
    from jarvis_voice import uia

    def work() -> FieldCheck:
        with uia._Uia() as reader:  # noqa: SLF001 — same package: one IUIAutomation, released on exit
            node = _focused_node(reader)
            if node is None:
                return FieldCheck(failed=True)
            if node.is_password:
                return FieldCheck(password=True)
            named = node.role in CREDENTIAL_ROLES and credential_name(node.name, node.automation_id)
            return FieldCheck(credential=bool(named))

    try:
        finished, result = uia._timed(work, timeout_s, "jarvis-focus-field")  # noqa: SLF001
    except Exception:  # noqa: BLE001 — a failed read is "could not tell", never an error
        return FieldCheck(failed=True)
    return result if finished and isinstance(result, FieldCheck) else FieldCheck(failed=True)


def _bstr(ptr: int | None, limit: int) -> str | None:
    """A BSTR's text, or None when it is empty or longer than `limit` (then it is not copied at all)."""
    from jarvis_voice import uia

    if not ptr:
        return None
    length = uia._oleaut32.SysStringLen(ptr)  # noqa: SLF001
    return None if length > limit else ctypes.wstring_at(ptr, length)


def _value_text(node: Any, limit: int) -> str | None:
    """ValuePattern's value (edit boxes), else TextPattern's whole document (editors such as Notepad)."""
    from jarvis_voice import uia

    var = _Variant()
    hr = uia._method(node._ptr, _E_GET_PROPERTY, ctypes.c_int, ctypes.POINTER(_Variant))(_UIA_VALUE_VALUE, ctypes.byref(var))  # noqa: SLF001
    try:
        if hr >= 0 and var.vt == _VT_BSTR and var.p1:
            return _bstr(var.p1, limit)
    finally:
        _oleaut32.VariantClear(ctypes.byref(var))
    pattern = ctypes.c_void_p()
    iid = uia._guid(_IID_TEXT_PATTERN)  # noqa: SLF001
    hr = uia._method(node._ptr, _E_GET_PATTERN_AS, ctypes.c_int, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p))(  # noqa: SLF001
        _UIA_TEXT_PATTERN, ctypes.byref(iid), ctypes.byref(pattern))
    if hr < 0 or not pattern.value:
        return None
    rng = ctypes.c_void_p()
    try:
        if uia._method(pattern.value, _TP_DOCUMENT_RANGE, ctypes.POINTER(ctypes.c_void_p))(ctypes.byref(rng)) < 0 or not rng.value:  # noqa: SLF001
            return None
        text = ctypes.c_void_p()
        if uia._method(rng.value, _TR_GET_TEXT, ctypes.c_int, ctypes.POINTER(ctypes.c_void_p))(limit + 1, ctypes.byref(text)) < 0:  # noqa: SLF001
            return None
        try:
            return _bstr(text.value, limit)
        finally:
            if text.value:
                uia._oleaut32.SysFreeString(text.value)  # noqa: SLF001
    finally:
        uia._release(rng.value)  # noqa: SLF001
        uia._release(pattern.value)  # noqa: SLF001


def focused_value(timeout_s: float = CheckLimits.focus_timeout_s, limit: int = READ_BACK_MAX_CHARS) -> FieldValue | None:
    """The focused box's text, for the read-back after typing (freefall audit F1). None = no box could be
    read in time. Never for a password box, a credential box or a private window (`text` None there)."""
    if not IS_WINDOWS:
        return None
    from jarvis_voice import desktop, uia

    def work() -> FieldValue | None:
        front = foreground_window()
        with uia._Uia() as reader:  # noqa: SLF001
            node = _focused_node(reader)
            if node is None:
                return None
            role, automation_id = node.role, node.automation_id
            key = (node._int(_E_PROCESS_ID), role, automation_id)  # noqa: SLF001
            if (front is None or desktop.is_private(front.title, front.exe) or node.is_password
                    or (role in CREDENTIAL_ROLES and credential_name(node.name, automation_id))):
                return FieldValue(key, None)
            return FieldValue(key, _value_text(node, limit))

    try:
        finished, result = uia._timed(work, timeout_s, "jarvis-focus-value")  # noqa: SLF001
    except Exception:  # noqa: BLE001
        return None
    return result if finished else None


if IS_WINDOWS:
    _oleaut32 = ctypes.WinDLL("oleaut32")
    _oleaut32.VariantClear.argtypes = [ctypes.c_void_p]

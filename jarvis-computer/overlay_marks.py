"""Overlay marks: the pure part of what the HUD draws around one engine screen action.

Electron (electron/services/overlay-marks.js, computer-overlay.js) sends, built only from the
engine's own events (jarvis-voice screen.py "target" / "acted" / "check"):

    {"cmd":"marks","marks":{"seq":7,
        "target":{"tool":"left_click","points":[[x,y]]}|null,       # the input about to run
                 (+ "preview":true,"status":"Clicking Send" with the pointer preview on, F15)
        "ripple":{"id":5,"x":..,"y":..}|null,                       # a click that ran
        "refused":{"id":6,"check":"fresh","reason":"..","x":..,"y":..}|null}}   # a check said no
     (+ "ring":{"id":8,"index":0,"total":3,"rect":[l,t,r,b]|null,"label":"..","say":".."}, only while
      a Roamies plan R4 walkthrough shows a step: a ring round the control and a card, or the card
      alone when the control was not found; jarvis-voice walkthrough.py)
     (+ "draw":{"id":9,"seconds":6,"shapes":[{"kind":"arrow","at":[x,y],"text":"..","color":"blue"}, ...]},
      only while the brain's free drawing is up: arrows, circles, boxes, underlines and short labels;
      jarvis-voice draw.py. See "Free drawing" at the end of this file.)

overlay_hud.py (class Marks) draws them: a rounded box round each target point, a ring that
grows once per ripple id, and a red ring with a short card for a refusal. This file has no
Win32 and no drawing, so every rule here is tested on any OS (tests/test_overlay_marks.py).

All sizes are design units (times the screen's scale) and all times are first values, not
measured: they are chosen to be seen, not tuned on a real desktop yet.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Tuple

MAX_POINTS = 2          # a drag has two points; every other input one
MAX_COORD = 100000      # same bound as the "show me how" pointer
REASON_CHARS = 120
TOOL_CHARS = 40

BOX = 46                # the target box's side round the point (design units); first value
BOX_WINDOW = 72         # the box's window, with room for its glow; first value
RIPPLE_S = 0.62         # one click ripple; same length as the comet's ripple
RIPPLE_FRAMES = 14
REFUSED_S = 4.0         # how long a refusal marker stays; first value
REFUSED_FADE_S = 0.35   # its fade in and fade out; first value

# The timeline row's second line, from the step's result (computer-overlay.js `history[].result`).
# "partly": a check stopped a type / key call after its first part(s) were sent (screen.py _PartDone).
# "stopped": the run was stopped while the step was still running.
# Pointer preview (FREEFALL_AUDIT.md F15): while an action's question or checks are pending, the comet (the
# overlay's pointer marker, never the real mouse) flies from the real cursor to the target along a small arc, and
# a status line shows beside the target. The flight's shape (a quadratic curve lifted up the screen, eased in and
# out, a time that grows with the distance within bounds) follows freefall's companion pointer (app/Sources/
# FreefallClient/UI/Flight.swift, Swift: design only, no code taken). Faster here than there, so the marker is at the
# target before a short check ends. All first values, not measured on a real desktop.
STATUS_CHARS = 60
FLY_PX_PER_S = 1400.0   # the flight's time is the distance over this...
FLY_MIN_S = 0.18        # ...within these bounds
FLY_MAX_S = 0.45
FLY_LIFT = 0.18         # the arc's lift, a part of the distance...
FLY_LIFT_MAX = 80       # ...at most this many design units

RESULT_TEXT = {"running": ("Running", "live"), "ran": ("Done", "ok"), "refused": ("Not done", "bad"),
               "partly": ("Partly done", "warn"), "no_change": ("No visible change", "warn"), "stopped": ("Stopped", "warn")}


def _point(raw: Any) -> Optional[Tuple[int, int]]:
    try:
        if isinstance(raw, dict):
            x, y = int(raw["x"]), int(raw["y"])
        else:
            x, y = int(raw[0]), int(raw[1])
    except (KeyError, IndexError, TypeError, ValueError):
        return None
    if abs(x) > MAX_COORD or abs(y) > MAX_COORD:
        return None
    return x, y


def _id(raw: Any) -> Optional[int]:
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return None
    return value if value >= 0 else None


def _text(raw: Any, limit: int) -> str:
    return " ".join(str(raw or "").split())[:limit]


def clean_marks(raw: Any) -> Dict[str, Any]:
    """Electron's marks -> {"active", "target", "ripple", "refused", "ring", "draw"}; each mark None when absent or broken. Never raises."""
    out: Dict[str, Any] = {"active": False, "target": None, "ripple": None, "refused": None, "ring": None, "draw": None}
    if not isinstance(raw, dict):
        return out
    out["ring"] = clean_ring(raw.get("ring"))
    out["draw"] = clean_draw(raw.get("draw"))   # free drawing: its own kind, apart from the action marks
    # The run sends the engine's own marks: then only their ripple is drawn (not the comet's guess).
    out["active"] = raw.get("active") is True
    target = raw.get("target")
    if isinstance(target, dict):
        raw_points = target.get("points")
        items = raw_points[:MAX_POINTS] if isinstance(raw_points, list) else []
        pts = [p for p in (_point(item) for item in items) if p is not None]
        if pts:
            out["target"] = {"tool": _text(target.get("tool"), TOOL_CHARS), "points": pts}
            if target.get("preview") is True:
                # Pointer preview (F15): an explicit true only; the line is one short line (may be empty).
                out["target"].update(preview=True, status=draw_text(target.get("status"), STATUS_CHARS))
    ripple = raw.get("ripple")
    if isinstance(ripple, dict):
        p, i = _point(ripple), _id(ripple.get("id"))
        if p is not None and i is not None:
            out["ripple"] = {"id": i, "x": p[0], "y": p[1]}
    refused = raw.get("refused")
    if isinstance(refused, dict):
        p, i = _point(refused), _id(refused.get("id"))
        if p is not None and i is not None:
            out["refused"] = {"id": i, "x": p[0], "y": p[1], "check": _text(refused.get("check"), 20),
                              "reason": _text(refused.get("reason"), REASON_CHARS)}
    return out


def box_window(x: int, y: int, scale: float) -> Tuple[int, int, int]:
    """The target box's window: (left, top, side), centred exactly on the point (never shifted:
    a box moved to fit a screen would point at the wrong place)."""
    side = max(8, int(round(BOX_WINDOW * (scale or 1.0))))
    return x - side // 2, y - side // 2, side


def ripple_progress(t0: float, now: float, length: float = RIPPLE_S) -> Optional[float]:
    """0..1 through one ripple, or None before it started or once it is over."""
    if t0 < 0 or now < t0:
        return None
    k = (now - t0) / max(length, 1e-6)
    return None if k >= 1.0 else k


def ripple_frame(t0: float, now: float, frames: int = RIPPLE_FRAMES, length: float = RIPPLE_S) -> Optional[int]:
    """Which of the pre-drawn ripple pictures to show now (0..frames-1), or None when there is none."""
    k = ripple_progress(t0, now, length)
    return None if k is None else min(frames - 1, int(k * frames))


def refused_alpha(t0: float, now: float, length: float = REFUSED_S, fade: float = REFUSED_FADE_S) -> Optional[float]:
    """0..1 opacity of a refusal marker: fades in, holds, fades out; None once it is over."""
    if t0 < 0 or now < t0:
        return None
    age = now - t0
    if age >= length:
        return None
    if age < fade:
        return age / fade
    if age > length - fade:
        return max(0.0, (length - age) / fade)
    return 1.0


def refusal_lines(reason: str) -> Tuple[str, str]:
    """The refusal card: a kicker and the engine's reason, first letter up ("Not done", "The screen changed...")."""
    text = _text(reason, REASON_CHARS)
    return "NOT DONE", (text[:1].upper() + text[1:]) if text else "A check before the action said no"


def place_beside(px: int, py: int, screen: Tuple[int, int, int, int], w: int, h: int, off: int, margin: int) -> Tuple[int, int]:
    """Where a card goes next to a point: below-right first, then the other corners, inside the screen.

    `screen` = (left, top, width, height). Returns the card's top-left corner."""
    left, top, width, height = screen
    right, bottom = left + width, top + height
    for dx, dy in ((1, 1), (-1, 1), (1, -1), (-1, -1)):
        x = px + off if dx > 0 else px - off - w
        y = py + off if dy > 0 else py - off - h
        if left + margin <= x and x + w <= right - margin and top + margin <= y and y + h <= bottom - margin:
            return x, y
    x = min(max(px + off, left + margin), right - margin - w)
    y = min(max(py + off, top + margin), bottom - margin - h)
    return x, y


def result_line(row: Dict[str, Any]) -> Optional[Tuple[str, str]]:
    """A timeline row's second line from its result: (text, tone), or None when the row has no result.

    A row the engine never reported on (a look, a step with no input) has none: nothing is invented."""
    if not isinstance(row, dict):
        return None
    found = RESULT_TEXT.get(str(row.get("result") or ""))
    if found is None:
        return None
    text, tone = found
    reason = _text(row.get("reason"), REASON_CHARS)
    if reason and row.get("result") in ("refused", "partly", "no_change") and reason.lower() != text.lower():
        text = f"{text}: {reason}"
    return text, tone


def same_points(a: Optional[Dict[str, Any]], b: Optional[Dict[str, Any]]) -> bool:
    """Is this the same target as before (no new windows needed)?"""
    if a is None or b is None:
        return a is b
    return list(a.get("points") or []) == list(b.get("points") or []) and a.get("tool") == b.get("tool")


def points_of(target: Optional[Dict[str, Any]]) -> List[Tuple[int, int]]:
    return list(target.get("points") or []) if target else []


# ── Pointer preview (F15) ────────────────────────────────────────────────


def preview_point(target: Optional[Dict[str, Any]]) -> Optional[Tuple[int, int]]:
    """Where the pointer marker goes for this target: its first point, only for a preview target."""
    if not target or target.get("preview") is not True:
        return None
    pts = points_of(target)
    return pts[0] if pts else None


def flight_secs(start: Tuple[int, int], end: Tuple[int, int]) -> float:
    """How long the marker flies from `start` to `end` (seconds)."""
    d = ((end[0] - start[0]) ** 2 + (end[1] - start[1]) ** 2) ** 0.5
    return min(max(d / FLY_PX_PER_S, FLY_MIN_S), FLY_MAX_S)


def _ease_in_out(t: float) -> float:
    return 4 * t * t * t if t < 0.5 else 1 - (-2 * t + 2) ** 3 / 2


def flight_point(start: Tuple[int, int], end: Tuple[int, int], t0: float, now: float, scale: float = 1.0) -> Tuple[int, int]:
    """The marker's place at `now` on its flight from `start` (at t0) to `end`: a curve lifted up the screen,
    eased in and out; exactly `end` once the flight's time is over (and before t0, exactly `start`)."""
    length = flight_secs(start, end)
    t = 1.0 if now - t0 >= length else max(0.0, (now - t0) / length)
    if t >= 1.0:
        return end
    e = _ease_in_out(t)
    d = ((end[0] - start[0]) ** 2 + (end[1] - start[1]) ** 2) ** 0.5
    lift = min(FLY_LIFT * d, FLY_LIFT_MAX * scale)
    cx, cy = (start[0] + end[0]) / 2, min(start[1], end[1]) - lift   # the control point, above the higher end
    x = (1 - e) ** 2 * start[0] + 2 * (1 - e) * e * cx + e ** 2 * end[0]
    y = (1 - e) ** 2 * start[1] + 2 * (1 - e) * e * cy + e ** 2 * end[1]
    return int(round(x)), int(round(y))


def same_status(a: Optional[Dict[str, Any]], b: Optional[Dict[str, Any]]) -> bool:
    """Is this the same status line at the same place (no new window needed)?"""
    def key(t: Optional[Dict[str, Any]]):
        return (preview_point(t), t.get("status")) if t and t.get("status") and preview_point(t) else None
    return key(a) == key(b)


# ── Ring (Roamies plan R4, "Show me how" walkthrough) ───────────────────────
#
# One step of a guided walkthrough (jarvis-voice walkthrough.py -> electron overlay-marks.js kind
# "ring"): a rounded ring round the control the user should use, and a card beside it with the step,
# its label and how to end it. When the control was not found, the card alone, at the top centre of
# the main screen, with the step in words. Nothing here or in the HUD clicks: the ring and the card
# are click-through, and Esc while a ring shows is the app's emergency stop. Sizes are first values.

RING_LABEL_CHARS = 60
RING_SAY_CHARS = 240
RING_MAX_STEPS = 99
RING_PAD = 6            # the ring's gap round the control's box (design units); first value
RING_GLOW = 10          # room for its glow (design units); first value
RING_CARD_W = 300       # the card's width (design units); first value
MISSING_TOP = 96        # the card alone: this far below the main screen's top (under the HUD's pill); first value


def _rect(raw: Any) -> Optional[Tuple[int, int, int, int]]:
    if not isinstance(raw, (list, tuple)) or len(raw) != 4:
        return None
    try:
        left, top, right, bottom = (int(v) for v in raw)
    except (TypeError, ValueError):
        return None
    if any(abs(v) > MAX_COORD for v in (left, top, right, bottom)) or right <= left or bottom <= top:
        return None
    return left, top, right, bottom


def clean_ring(raw: Any) -> Optional[Dict[str, Any]]:
    """Electron's ring -> {"id", "index", "total", "rect" (or None: not found), "label", "say"}; None when absent or broken."""
    if not isinstance(raw, dict):
        return None
    i = _id(raw.get("id"))
    if i is None:
        return None
    try:
        total = int(raw.get("total") or 1)
        index = int(raw.get("index") or 0)
    except (TypeError, ValueError):
        return None
    total = min(max(total, 1), RING_MAX_STEPS)
    index = min(max(index, 0), total - 1)
    label = _text(raw.get("label"), RING_LABEL_CHARS)
    if not label:
        return None
    return {"id": i, "index": index, "total": total, "rect": _rect(raw.get("rect")),
            "label": label, "say": _text(raw.get("say"), RING_SAY_CHARS)}


def ring_window(rect: Tuple[int, int, int, int], scale: float) -> Tuple[int, int, int, int]:
    """(left, top, width, height) of the ring's window: the control's box with the gap and the glow round it."""
    s = scale or 1.0
    grow = int(round((RING_PAD + RING_GLOW) * s))
    left, top, right, bottom = rect
    return left - grow, top - grow, (right - left) + 2 * grow, (bottom - top) + 2 * grow


def ring_kicker(index: int, total: int, found: bool) -> str:
    """The card's first line: "SHOW ME HOW · STEP 2 OF 5", or "CAN'T SEE IT · ..." when the control was not found."""
    head = "SHOW ME HOW" if found else "CAN'T SEE IT"
    return head + (f"  ·  STEP {index + 1} OF {total}" if total > 1 else "")


def ring_note(found: bool) -> str:
    """The card's last line: what the user does, and that nothing is done for them."""
    return "Do it yourself; nothing is clicked for you. Esc ends." if found else "Do this step yourself. Esc ends."


def missing_place(screen: Tuple[int, int, int, int], w: int, h: int, scale: float) -> Tuple[int, int]:
    """Top-left corner of the card alone: top centre of `screen` = (left, top, width, height), under the pill."""
    left, top, width, _height = screen
    return left + (width - w) // 2, top + int(round(MISSING_TOP * (scale or 1.0)))


def card_beside_rect(rect: Tuple[int, int, int, int], screen: Tuple[int, int, int, int], w: int, h: int,
                     gap: int, margin: int) -> Tuple[int, int]:
    """Where the step card goes next to the ringed control without covering it: below it first, then
    above, right, left; inside `screen` = (left, top, width, height). Returns the card's top-left corner."""
    left, top, width, height = screen
    right, bottom = left + width, top + height
    r_left, r_top, r_right, r_bottom = rect

    def fits(x: int, y: int) -> bool:
        return left + margin <= x and x + w <= right - margin and top + margin <= y and y + h <= bottom - margin

    x_along = min(max(r_left, left + margin), right - margin - w)
    y_along = min(max(r_top, top + margin), bottom - margin - h)
    for x, y in ((x_along, r_bottom + gap), (x_along, r_top - gap - h), (r_right + gap, y_along), (r_left - gap - w, y_along)):
        if fits(x, y):
            return x, y
    return x_along, min(max(r_bottom + gap, top + margin), bottom - margin - h)


def same_ring(a: Optional[Dict[str, Any]], b: Optional[Dict[str, Any]]) -> bool:
    """Is this the ring already drawn (no new windows needed)?"""
    if a is None or b is None:
        return a is b
    return a.get("id") == b.get("id")


# ── Recording sign (R6 teach by showing) ────────────────────────────────────
#
# While the user records a skill (electron/services/teach/recorder.js), the HUD process shows a
# small red dot and a timer at the top right of the main screen, click-through and left out of
# screen pictures like every mark here. Electron sends {"cmd":"recording","recording":{...}|null}:
#     {"elapsed_ms": 12000, "steps": 4}   recording for 12 s so far, 4 steps noted
#     null                                not recording: the sign goes
# The HUD counts on from elapsed_ms with its own clock. Sizes and times are first values.

RECORD_W = 132          # the sign's width (design units); first value
RECORD_H = 34
RECORD_MARGIN = 14      # from the screen's top right corner
RECORD_PULSE_S = 1.6    # one breath of the dot; first value
MAX_RECORD_MS = 24 * 60 * 60 * 1000


def clean_recording(raw: Any) -> Optional[Dict[str, int]]:
    """Electron's recording message -> {"elapsed_ms", "steps"}, or None (not recording / broken). Never raises."""
    if not isinstance(raw, dict):
        return None
    try:
        elapsed = int(raw.get("elapsed_ms", 0))
        steps = int(raw.get("steps", 0))
    except (TypeError, ValueError):
        return None
    return {"elapsed_ms": min(max(elapsed, 0), MAX_RECORD_MS), "steps": min(max(steps, 0), 9999)}


def recording_clock(elapsed_ms: int, since_s: float, now: float) -> str:
    """The timer: "0:07", "12:34", "1:02:03", counted on from what Electron said with the HUD's own clock."""
    total = max(0, int(elapsed_ms // 1000) + int(max(0.0, now - since_s)))
    h, rest = divmod(total, 3600)
    m, s = divmod(rest, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"


def recording_place(screen: Tuple[int, int, int, int], scale: float) -> Tuple[int, int, int, int]:
    """(left, top, width, height) of the sign: the top right corner of `screen` = (left, top, width, height)."""
    left, top, width, _height = screen
    s = scale or 1.0
    w, h, m = int(round(RECORD_W * s)), int(round(RECORD_H * s)), int(round(RECORD_MARGIN * s))
    return left + width - w - m, top + m, w, h


def recording_dot_alpha(since_s: float, now: float, period: float = RECORD_PULSE_S) -> float:
    """The dot breathes between 0.55 and 1.0 (never gone: the sign must always be seen)."""
    import math

    phase = ((now - since_s) % max(period, 1e-6)) / max(period, 1e-6)
    return 0.775 + 0.225 * math.cos(2 * math.pi * phase)


# ── Free drawing (engine draw.py, brain tool draw_on_screen) ────────────────
#
# Up to DRAW_MAX_SHAPES shapes the brain asked for (jarvis-voice draw.py -> electron overlay-marks.js
# kind "draw"), inside the marks message:
#     "draw": {"id": 9, "seconds": 6, "shapes": [
#         {"kind": "arrow", "at": [x, y] | null, "rect": [l, t, r, b] | null, "from": [x, y]?, "text": "..", "color": "blue"}]}
# Kinds: arrow (points at the place), circle, box, underline (round / under the place), text (a label
# alone). A place is one point or one rect, in real desktop pixels. Everything is click-through and
# left out of screen pictures like every mark here; nothing clicks. The drawing fades in, stays, and
# fades out after `seconds`; "hide" (an agent task ended) leaves it, a marks message without it takes
# it down. All sizes are design units (times the screen's scale) and first values, not measured.

DRAW_KINDS = ("arrow", "circle", "box", "underline", "text")
# The fixed set of colours: a name outside it becomes the default.
DRAW_COLORS = {"blue": "#4FB3FF", "red": "#FF6961", "green": "#3DD66E", "yellow": "#FFB340", "white": "#F4F7FA"}
DRAW_DEFAULT_COLOR = "blue"
DRAW_MAX_SHAPES = 6
DRAW_TEXT_CHARS = 40
DRAW_DEFAULT_S = 6.0
DRAW_MIN_S = 2.0
DRAW_MAX_S = 15.0
DRAW_FADE_S = 0.3        # fade in and fade out
DRAW_MAX_SIDE = 8192     # a rect wider or taller than this (real pixels) is not drawn: no screen is
DRAW_STROKE = 4.0        # the coloured line's width
DRAW_EDGE = 14           # room round a shape's window for the line, its outline and the arrow's head
DRAW_PAD = 6             # gap between a control's box and the shape round it
DRAW_CIRCLE_R = 28       # a circle round a point
DRAW_BOX = 56            # a box round a point: its side
DRAW_UNDER_W = 120       # an underline at a point: its width
DRAW_UNDER_DROP = 12     # ... and how far below the point
DRAW_UNDER_GAP = 3       # an underline under a rect: this far below it
DRAW_ARROW_LEN = 110     # an arrow with no `from`
DRAW_ARROW_MAX = 420     # a longer arrow's tail is pulled in to this
DRAW_ARROW_MIN = 36      # a `from` closer than this to the place is not used (the default arrow instead)
DRAW_ARROW_HEAD = 18     # the head's length
DRAW_ARROW_GAP = 8       # the tip stops this short of the place, so the place itself stays seen
DRAW_LABEL_GAP = 10      # between a shape and its label
DRAW_MARGIN = 8          # a label keeps this far from the screen's edge

_KEEP_FORMAT = ("\u200c", "\u200d")   # zero-width (non-)joiner: needed inside Bangla words


def draw_text(raw: Any, limit: int = DRAW_TEXT_CHARS) -> str:
    """A label: one line, no control, direction-override, private-use or broken characters, cut to
    `limit`. The same rule as the engine (draw.py clean_text) and the app (overlay-marks.js)."""
    import unicodedata

    if not isinstance(raw, str):
        return ""
    out: List[str] = []
    for ch in raw:
        kind = unicodedata.category(ch)
        if kind in ("Cc", "Zl", "Zp", "Zs"):
            out.append(" ")
        elif kind in ("Cs", "Co") or (kind == "Cf" and ch not in _KEEP_FORMAT):
            continue
        else:
            out.append(ch)
    words = " ".join("".join(out).split())
    return words if len(words) <= limit else words[: limit - 1].rstrip() + "…"


def _pair(raw: Any) -> Optional[Tuple[int, int]]:
    if not isinstance(raw, (list, tuple)) or len(raw) != 2:
        return None
    if any(isinstance(v, bool) or not isinstance(v, (int, float)) or v != v for v in raw):
        return None
    return _point(raw)


def clean_draw(raw: Any) -> Optional[Dict[str, Any]]:
    """Electron's drawing -> {"id", "seconds", "shapes": [{"kind", "at"|None, "rect"|None, "from"|None,
    "text", "color"}]}; None when absent, broken or with nothing left to draw. Never raises.

    A shape is dropped when its kind is unknown, it has no place or two, its rect is larger than any
    screen, or (kind "text") it has no text."""
    if not isinstance(raw, dict):
        return None
    i = _id(raw.get("id"))
    items = raw.get("shapes")
    if i is None or not isinstance(items, list):
        return None
    try:
        seconds = float(raw.get("seconds", DRAW_DEFAULT_S))
    except (TypeError, ValueError):
        seconds = DRAW_DEFAULT_S
    if seconds != seconds:
        seconds = DRAW_DEFAULT_S
    seconds = min(max(seconds, DRAW_MIN_S), DRAW_MAX_S)
    shapes: List[Dict[str, Any]] = []
    for item in items[:DRAW_MAX_SHAPES]:
        if not isinstance(item, dict) or item.get("kind") not in DRAW_KINDS:
            continue
        at = _pair(item.get("at")) if item.get("at") is not None else None
        rect = _rect(item.get("rect")) if item.get("rect") is not None else None
        if (item.get("at") is not None and item.get("rect") is not None) or (at is None and rect is None):
            continue
        if rect is not None and (rect[2] - rect[0] > DRAW_MAX_SIDE or rect[3] - rect[1] > DRAW_MAX_SIDE):
            continue
        text = draw_text(item.get("text"))
        if item["kind"] == "text" and not text:
            continue
        color = item.get("color")
        start = _pair(item.get("from")) if item["kind"] == "arrow" and item.get("from") is not None else None
        shapes.append({"kind": item["kind"], "at": at, "rect": rect, "from": start, "text": text,
                       "color": color if isinstance(color, str) and color in DRAW_COLORS else DRAW_DEFAULT_COLOR})
    if not shapes:
        return None
    return {"id": i, "seconds": seconds, "shapes": shapes}


def same_draw(a: Optional[Dict[str, Any]], b: Optional[Dict[str, Any]]) -> bool:
    """Is this the drawing already shown (no new windows, and its clock goes on)?"""
    if a is None or b is None:
        return a is b
    return a.get("id") == b.get("id")


def draw_alpha(t0: float, now: float, seconds: float, fade: float = DRAW_FADE_S) -> Optional[float]:
    """0..1 opacity of a drawing: fades in, holds, fades out by `seconds`; None once it is over."""
    return refused_alpha(t0, now, max(seconds, 2 * fade), fade)


def draw_middle(shape: Dict[str, Any]) -> Tuple[int, int]:
    """The place's middle: the point, or the rect's centre (which screen the shape belongs to)."""
    rect = shape.get("rect")
    if rect is not None:
        return (rect[0] + rect[2]) // 2, (rect[1] + rect[3]) // 2
    return shape["at"]


def draw_outline(shape: Dict[str, Any], scale: float) -> Tuple[int, int, int, int]:
    """(left, top, right, bottom) the shape goes round: the rect with a gap, or a box round the point.

    A circle round a rect is the ellipse through the rect's corners, so it never cuts into the control."""
    s = scale or 1.0
    rect, kind = shape.get("rect"), shape["kind"]
    if rect is not None:
        pad = DRAW_PAD * s
        left, top, right, bottom = rect
        if kind == "circle":
            cx, cy = (left + right) / 2, (top + bottom) / 2
            a, b = (right - left) / 2 * 1.4143 + pad, (bottom - top) / 2 * 1.4143 + pad
            return int(round(cx - a)), int(round(cy - b)), int(round(cx + a)), int(round(cy + b))
        return int(round(left - pad)), int(round(top - pad)), int(round(right + pad)), int(round(bottom + pad))
    x, y = shape["at"]
    if kind == "underline":
        half = DRAW_UNDER_W * s / 2
        return int(round(x - half)), y, int(round(x + half)), int(round(y + DRAW_UNDER_DROP * s))
    half = (DRAW_CIRCLE_R if kind == "circle" else DRAW_BOX / 2 if kind == "box" else 0) * s
    return int(round(x - half)), int(round(y - half)), int(round(x + half)), int(round(y + half))


def underline_ends(shape: Dict[str, Any], scale: float) -> Tuple[Tuple[int, int], Tuple[int, int]]:
    """The underline's two ends: under the rect, or under the point."""
    s = scale or 1.0
    rect = shape.get("rect")
    if rect is not None:
        y = int(round(rect[3] + DRAW_UNDER_GAP * s))
        return (rect[0], y), (rect[2], y)
    left, _top, right, bottom = draw_outline(shape, s)
    return (left, bottom), (right, bottom)


def arrow_ends(shape: Dict[str, Any], screen: Tuple[int, int, int, int], scale: float) -> Tuple[Tuple[int, int], Tuple[int, int]]:
    """An arrow's (tail, tip) in desktop pixels. `screen` = (left, top, width, height) of the place's screen.

    The tip points at the place and stops just short of it (a point) or at its edge (a rect). The tail is
    `from` when given and far enough away, else a short way off towards the upper left, or towards another
    corner when that would leave the screen. A tail too far away is pulled in along the same line."""
    import math

    s = scale or 1.0
    rect = shape.get("rect")
    cx, cy = draw_middle(shape)
    half_w = (rect[2] - rect[0]) / 2 + DRAW_ARROW_GAP * s if rect is not None else 0.0
    half_h = (rect[3] - rect[1]) / 2 + DRAW_ARROW_GAP * s if rect is not None else 0.0
    start = shape.get("from")
    if start is not None:
        inside = abs(start[0] - cx) <= half_w and abs(start[1] - cy) <= half_h
        if inside or math.hypot(start[0] - cx, start[1] - cy) < DRAW_ARROW_MIN * s:
            start = None
    if start is None:
        left, top, width, height = screen
        reach = (DRAW_ARROW_LEN + DRAW_ARROW_GAP) * s * 0.7071
        margin = DRAW_MARGIN * s
        tried = []
        for dx, dy in ((-1, -1), (1, -1), (-1, 1), (1, 1)):
            tail = (cx + dx * (half_w + reach), cy + dy * (half_h + reach))
            tried.append(tail)
            if left + margin <= tail[0] < left + width - margin and top + margin <= tail[1] < top + height - margin:
                break
        else:
            tail = tried[0]
    else:
        tail = (float(start[0]), float(start[1]))
    dx, dy = tail[0] - cx, tail[1] - cy
    length = math.hypot(dx, dy) or 1.0
    ux, uy = dx / length, dy / length
    if rect is not None:
        # Where the line from the centre to the tail leaves the rect (grown by the gap).
        reach_x = half_w / abs(ux) if ux else float("inf")
        reach_y = half_h / abs(uy) if uy else float("inf")
        off = min(reach_x, reach_y, length)
    else:
        off = min(DRAW_ARROW_GAP * s, length)
    tip = (cx + ux * off, cy + uy * off)
    longest = DRAW_ARROW_MAX * s
    if math.hypot(tail[0] - tip[0], tail[1] - tip[1]) > longest:
        tail = (tip[0] + ux * longest, tip[1] + uy * longest)
    return (int(round(tail[0])), int(round(tail[1]))), (int(round(tip[0])), int(round(tip[1])))


def draw_window(box: Tuple[int, int, int, int], scale: float) -> Tuple[int, int, int, int]:
    """(left, top, width, height) of a shape's window: `box` (left, top, right, bottom; corners in any
    order) with room for the line and the arrow's head round it."""
    edge = int(round(DRAW_EDGE * (scale or 1.0)))
    left, right = min(box[0], box[2]), max(box[0], box[2])
    top, bottom = min(box[1], box[3]), max(box[1], box[3])
    return left - edge, top - edge, (right - left) + 2 * edge + 1, (bottom - top) + 2 * edge + 1


def _keep_inside(x: float, y: float, w: int, h: int, screen: Tuple[int, int, int, int], margin: int) -> Tuple[int, int]:
    left, top, width, height = screen
    x = min(max(x, left + margin), max(left + margin, left + width - margin - w))
    y = min(max(y, top + margin), max(top + margin, top + height - margin - h))
    return int(round(x)), int(round(y))


def label_place(shape: Dict[str, Any], screen: Tuple[int, int, int, int], w: int, h: int, scale: float,
                ends: Optional[Tuple[Tuple[int, int], Tuple[int, int]]] = None) -> Tuple[int, int]:
    """Top-left corner of a shape's label (w by h), inside `screen` = (left, top, width, height).

    A text shape at a point: centred on the point. An arrow: just past its tail (`ends` from arrow_ends),
    so the label reads first and the arrow leads to the place. Anything else: beside the shape, below it
    first (card_beside_rect), never on the place itself."""
    import math

    s = scale or 1.0
    gap, margin = int(round(DRAW_LABEL_GAP * s)), int(round(DRAW_MARGIN * s))
    kind = shape["kind"]
    if kind == "arrow" and ends is not None:
        (tx, ty), (px, py) = ends
        length = math.hypot(tx - px, ty - py) or 1.0
        ux, uy = (tx - px) / length, (ty - py) / length
        away = abs(ux) * w / 2 + abs(uy) * h / 2 + gap / 2
        return _keep_inside(tx + ux * away - w / 2, ty + uy * away - h / 2, w, h, screen, margin)
    if kind == "text" and shape.get("rect") is None:
        x, y = shape["at"]
        return _keep_inside(x - w / 2, y - h / 2, w, h, screen, margin)
    if kind == "underline":
        (x0, y0), (x1, _y1) = underline_ends(shape, s)
        rect = shape.get("rect")
        around = (x0, rect[1] if rect is not None else shape["at"][1], x1, y0)
    else:
        around = draw_outline(shape, s)
    return card_beside_rect(around, screen, w, h, gap, margin)


# Bangla without a shaping engine. The HUD's imaging library draws letters in the order they are
# stored; Bangla stores some vowel signs after the consonant they are drawn in front of. When the
# library has no shaping engine (overlay_hud.label_font says), the label's letters are put in the
# order they are seen. Joined consonants are still drawn apart with their joining mark: readable,
# not as an app would draw them.
_BN_NUKTA, _BN_HASANTA = "\u09bc", "\u09cd"
_BN_FRONT = ("\u09bf", "\u09c7", "\u09c8")                       # i, e, oi: drawn in front
_BN_SPLIT = {"\u09cb": ("\u09c7", "\u09be"), "\u09cc": ("\u09c7", "\u09d7")}   # o, ou: one part in front, one behind


def _bn_consonant(ch: str) -> bool:
    return "\u0995" <= ch <= "\u09b9" or ch in "\u09ce\u09dc\u09dd\u09df"


def bangla_seen_order(text: str) -> str:
    """`text` with Bangla's front vowel signs moved in front of their consonant (or joined consonants).
    Other text is returned as it is."""
    out: List[str] = []
    for ch in text:
        front, behind = (ch, "") if ch in _BN_FRONT else _BN_SPLIT.get(ch, ("", ""))
        if not front:
            out.append(ch)
            continue
        i, start = len(out), None
        while True:
            j = i - 1 if i > 0 and out[i - 1] == _BN_NUKTA else i
            if j <= 0 or not _bn_consonant(out[j - 1]):
                break
            start = i = j - 1
            if i > 0 and out[i - 1] == _BN_HASANTA:
                i -= 1          # joined to the consonant before it: go on to that one
                continue
            break
        if start is None:
            out.append(ch)      # no consonant in front of it: left as stored
            continue
        out.insert(start, front)
        if behind:
            out.append(behind)
    return "".join(out)

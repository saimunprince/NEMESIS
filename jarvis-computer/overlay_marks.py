"""Overlay marks: the pure part of what the HUD draws around one engine screen action.

Electron (electron/services/overlay-marks.js, computer-overlay.js) sends, built only from the
engine's own events (jarvis-voice screen.py "target" / "acted" / "check"):

    {"cmd":"marks","marks":{"seq":7,
        "target":{"tool":"left_click","points":[[x,y]]}|null,       # the input about to run
        "ripple":{"id":5,"x":..,"y":..}|null,                       # a click that ran
        "refused":{"id":6,"check":"fresh","reason":"..","x":..,"y":..}|null}}   # a check said no
     (+ "ring":{"id":8,"index":0,"total":3,"rect":[l,t,r,b]|null,"label":"..","say":".."}, only while
      a Roamies plan R4 walkthrough shows a step: a ring round the control and a card, or the card
      alone when the control was not found; jarvis-voice walkthrough.py)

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
    """Electron's marks -> {"active", "target", "ripple", "refused", "ring"}; each mark None when absent or broken. Never raises."""
    out: Dict[str, Any] = {"active": False, "target": None, "ripple": None, "refused": None, "ring": None}
    if not isinstance(raw, dict):
        return out
    out["ring"] = clean_ring(raw.get("ring"))
    # The run sends the engine's own marks: then only their ripple is drawn (not the comet's guess).
    out["active"] = raw.get("active") is True
    target = raw.get("target")
    if isinstance(target, dict):
        raw_points = target.get("points")
        items = raw_points[:MAX_POINTS] if isinstance(raw_points, list) else []
        pts = [p for p in (_point(item) for item in items) if p is not None]
        if pts:
            out["target"] = {"tool": _text(target.get("tool"), TOOL_CHARS), "points": pts}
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

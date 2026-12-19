"""Overlay marks: the pure part of what the HUD draws around one engine screen action.

Electron (electron/services/overlay-marks.js, computer-overlay.js) sends, built only from the
engine's own events (jarvis-voice screen.py "target" / "acted" / "check"):

    {"cmd":"marks","marks":{"seq":7,
        "target":{"tool":"left_click","points":[[x,y]]}|null,       # the input about to run
        "ripple":{"id":5,"x":..,"y":..}|null,                       # a click that ran
        "refused":{"id":6,"check":"fresh","reason":"..","x":..,"y":..}|null}}   # a check said no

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
    """Electron's marks -> {"active", "target", "ripple", "refused"}; each mark None when absent or broken. Never raises."""
    out: Dict[str, Any] = {"active": False, "target": None, "ripple": None, "refused": None}
    if not isinstance(raw, dict):
        return out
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

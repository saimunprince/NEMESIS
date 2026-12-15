"""Voice speed record (plan M1): where the time of each spoken answer went.

Pipecat's UserBotLatencyObserver hands over one breakdown per answer: the time from the moment
the user fell silent to Jarvis's first sound, split into named parts (waiting for the end of the
turn, speech-to-text, the brain's first words, the voice's first audio, tools ...). Only those
numbers and the part names are kept here, never what was said. The last answers are kept in
memory for the app's Status page and summed up as medians.
"""

from __future__ import annotations

import statistics
import threading
from collections import deque
from typing import Any

KEEP = 30

_lock = threading.Lock()
_turns: deque[dict[str, Any]] = deque(maxlen=KEEP)


def _ms(secs: Any) -> int | None:
    try:
        value = float(secs)
    except (TypeError, ValueError):
        return None
    return max(0, round(value * 1000)) if value == value else None  # NaN check


def compact(breakdown: Any) -> dict[str, Any] | None:
    """One answer as plain numbers: total, where it was measured from, and each named part."""
    total = _ms(getattr(breakdown, "total_secs", None))
    if total is None:
        return None
    measured = getattr(breakdown, "measured_from", None)
    parts: dict[str, int] = {}
    for c in getattr(breakdown, "contributions", None) or []:
        key = str(getattr(c, "key", "") or "")[:40]
        ms = _ms(getattr(c, "duration_secs", None))
        if key and ms is not None:
            parts[key] = parts.get(key, 0) + ms
    tools = sum(_ms(getattr(f, "duration_secs", 0)) or 0 for f in getattr(breakdown, "function_calls", None) or [])
    return {
        "total_ms": total,
        "from": str(getattr(measured, "value", measured) or ""),
        "parts": parts,
        "tools_ms": tools,
    }


def record(breakdown: Any) -> dict[str, Any] | None:
    row = compact(breakdown)
    if row is not None:
        with _lock:
            _turns.append(row)
    return row


def line(row: dict[str, Any]) -> str:
    """One log line: the total and its parts, largest first."""
    parts = sorted(row["parts"].items(), key=lambda kv: -kv[1])
    return f"{row['total_ms']} ms (" + ", ".join(f"{k} {v}" for k, v in parts) + ")"


def report() -> dict[str, Any]:
    """Medians over the kept answers (greetings excluded: they are timed from the connection)."""
    with _lock:
        rows = [r for r in _turns if r["from"] != "client_connected"]
    if not rows:
        return {"turns": 0}
    totals = [r["total_ms"] for r in rows]
    keys = sorted({k for r in rows for k in r["parts"]})
    parts = {k: round(statistics.median([r["parts"].get(k, 0) for r in rows])) for k in keys}
    ordered = sorted(totals)
    return {
        "turns": len(rows),
        "median_ms": round(statistics.median(totals)),
        "p90_ms": ordered[min(len(ordered) - 1, int(round(0.9 * (len(ordered) - 1))))],
        "last_ms": rows[-1]["total_ms"],
        "parts": parts,
    }


def reset() -> None:
    with _lock:
        _turns.clear()

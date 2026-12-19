"""The PC's clock, with a line that asks for the time or the date.

Seen 19 Dec 2026: asked the time at 10:03 PM, the brain ran `date` (the prompt said "run a command
when you need the exact time"), read its output and said "ten minutes past ten". The prompt only has
the time the conversation opened, which goes stale in a long talk. Now a line that asks the time or
the date carries the clock itself, in both 12- and 24-hour form, so nothing has to be run or parsed.
Other lines are sent exactly as before (no note, no extra tokens).
"""

from __future__ import annotations

import re
import time

# English, Banglish and Bangla ways of asking the time or the date.
_ASKS = re.compile(
    r"\b(?:what(?:'s| is)? the time|time (?:is it|now)|current time|exact time|what time|"
    r"what(?:'s| is)? the date|today'?s date|which day|what day|date today|"
    r"koy ?ta baje|koita baje|kota baje|somoy koto|time koto|aj(?:ke)? ki (?:bar|baar|tarikh)|tarikh koto)\b|"
    r"কয়টা বাজে|কটা বাজে|কয়টা বাজে|সময় কত|কত সময়|আজ কী বার|আজ কি বার|আজকে কী বার|আজকের তারিখ|তারিখ কত|কত তারিখ",
    re.IGNORECASE,
)


def asks_clock(line: str | None) -> bool:
    return bool(_ASKS.search(str(line or "")))


def note(line: str | None, now: float | None = None) -> str:
    """The engine note for this line ("" when it does not ask the time or the date). Never raises."""
    try:
        if not asks_clock(line):
            return ""
        moment = time.localtime(now if now is not None else time.time())
        twelve = time.strftime("%I:%M %p", moment).lstrip("0")
        return (
            f"[Clock on this PC as they spoke: {twelve} ({time.strftime('%H:%M', moment)}), "
            f"{time.strftime('%A, %d %B %Y', moment)}. Give this time as it is; no command is needed for it.]"
        )
    except Exception:  # noqa: BLE001 — a missing note only means the brain looks it up as before
        return ""

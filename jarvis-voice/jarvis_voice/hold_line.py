"""Hold lines: one short spoken line when the brain is slow to say its first word.

Idea from adewaskar/jarvis (MIT, (c) 2026 Aditya Dewaskar), src/lib/fillers.ts: several seconds
of silence after the user speaks sounds like a crash, so the assistant says something short at
once, then stays quiet until it has the answer. One line, no progress chatter, and never the same
line twice running (that is what makes canned lines sound canned).

How it fits here (agent.py `_arm_hold`): Jarvis already says a line of her own before a slow tool
(SPEAK_FIRST). What was left was the silence before the first word, while a thinking model
thinks. When nothing at all has been said HOLD_LINE_SECS after the user's line, one of these is
said, in the language of the conversation (English, Bangla in Bengali or Roman letters, as the
voice settings write it). The line does not go into the brain's notebook. It counts as having
spoken first (21 Dec 2026, live: a hold line was said, and the brain's first tool 87 s later was
still sent back for not speaking first; a weak brain never recovered and the user got no answer).

Three more short kinds of line, picked the same way (`Picker.pick(..., kind=...)`):
  progress  the turn has been silent a long while (agent.PROGRESS_SECS): "Still working on it."
  stalled   the brain stopped answering (agent.STALL_SECS): the turn ends with this, not silence
  fallback  the main brain hit its limit or is down: a spare brain takes the line
"""

from __future__ import annotations

import random
import re

from jarvis_voice.agent_compact import speaks_bangla

# Short, calm, no "let me check" promises of a particular action (the brain has not chosen one
# yet), no exclamation marks, no apology. Bangla has no gendered verbs here; English has none.
LINES: dict[str, tuple[str, ...]] = {
    "en": (
        "One moment.",
        "Just a moment.",
        "Let me think.",
        "Give me a second.",
        "Thinking it over.",
        "Working on it.",
    ),
    "bengali": (
        "এক মুহূর্ত।",
        "একটু ভেবে দেখি।",
        "দেখছি।",
        "এক সেকেন্ড।",
        "একটু দাঁড়ান।",
    ),
    "roman": (
        "Ek muhurto.",
        "Ektu bhebe dekhi.",
        "Dekhchi.",
        "Ek second.",
        "Ektu daran.",
    ),
}

# Said when a turn has been silent a long time (agent.py `_watch_turn`).
PROGRESS: dict[str, tuple[str, ...]] = {
    "en": ("Still working on it.", "Still on it.", "This is taking a while."),
    "bengali": ("এখনও দেখছি।", "একটু সময় লাগছে।", "কাজ চলছে।"),
    "roman": ("Ekhono dekhchi.", "Ektu shomoy lagche.", "Kaj cholche."),
}

# Said when the brain stopped answering and the turn is given up (agent.py `_watch_turn`).
STALLED: dict[str, tuple[str, ...]] = {
    "en": ("This is taking too long, the brain did not answer. Please ask again.",),
    "bengali": ("অনেক সময় লাগছে, উত্তর আসেনি। আবার বলুন।",),
    "roman": ("Onek shomoy lagche, uttor ashe ni. Abar bolun.",),
}

# Said when the main brain failed (quota / down) and a spare brain takes the line (agent.py `_fall_back`).
FALLBACK: dict[str, tuple[str, ...]] = {
    "en": ("The main brain is busy, switching to the backup.",),
    "bengali": ("মূল ব্রেইন ব্যস্ত, ব্যাকআপে যাচ্ছি।",),
    "roman": ("Mul brain byasto, backup e jacchi.",),
}

KINDS: dict[str, dict[str, tuple[str, ...]]] = {"hold": LINES, "progress": PROGRESS, "stalled": STALLED, "fallback": FALLBACK}

_WORDS = re.compile(r"[^\W\d_]+", re.UNICODE)


def language(line: str, recent: str) -> str:
    """"en" or "bangla" for this line: its own words when they say enough, else what was said last."""
    line = str(line or "")
    if speaks_bangla(line):
        return "bangla"
    if len(_WORDS.findall(line)) >= 4:
        return "en"
    return "bangla" if speaks_bangla(recent) else "en"


class Picker:
    """A line from the right pool, never the one said last time."""

    def __init__(self, rng: random.Random | None = None) -> None:
        self._rng = rng or random.Random()
        self._last = ""

    def pick(self, line: str, recent: str, script: str, kind: str = "hold") -> str:
        lines = KINDS.get(kind, LINES)
        if language(line, recent) == "bangla":
            pool = lines["roman" if script == "roman" else "bengali"]
        else:
            pool = lines["en"]
        choices = [text for text in pool if text != self._last] or list(pool)
        chosen = self._rng.choice(choices)
        self._last = chosen
        return chosen

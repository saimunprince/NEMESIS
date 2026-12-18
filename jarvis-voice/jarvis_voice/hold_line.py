"""Hold lines: one short spoken line when the brain is slow to say its first word.

Idea from adewaskar/jarvis (MIT, (c) 2026 Aditya Dewaskar), src/lib/fillers.ts: several seconds
of silence after the user speaks sounds like a crash, so the assistant says something short at
once, then stays quiet until it has the answer. One line, no progress chatter, and never the same
line twice running (that is what makes canned lines sound canned).

How it fits here (agent.py `_arm_hold`): Jarvis already says a line of her own before a slow tool
(SPEAK_FIRST). What was left was the silence before the first word, while a thinking model
thinks. When nothing at all has been said HOLD_LINE_SECS after the user's line, one of these is
said, in the language of the conversation (English, Bangla in Bengali or Roman letters, as the
voice settings write it). The line does not go into the brain's notebook, and it does not count
as the brain having spoken: SPEAK_FIRST still asks the brain for its own line before a slow tool.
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

    def pick(self, line: str, recent: str, script: str) -> str:
        if language(line, recent) == "bangla":
            pool = LINES["roman" if script == "roman" else "bengali"]
        else:
            pool = LINES["en"]
        choices = [text for text in pool if text != self._last] or list(pool)
        chosen = self._rng.choice(choices)
        self._last = chosen
        return chosen

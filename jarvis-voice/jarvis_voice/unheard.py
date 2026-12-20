# Ported from the owner's zoya repo (backend/zoya_unheard.py).
"""Don't act on nothing: a turn that carried no speech never becomes an action.

Measured in zoya over 129 stored turns: 16 carried no usable speech (`<noise>`, a bare `.`, and
recogniser artefacts in scripts the user does not speak) and every one was answered — once by
writing a file and opening a browser after a misheard Malayalam phrase.

The detector is NOT a length rule. "ok", "hi", "to", "hae" are real turns. It flags only:
  - no letters at all ("", ".", "...", "!?"),
  - a transcriber's bracketed note ("<noise>", "[inaudible]", "(silence)"),
  - a script the user does not speak (JARVIS hears Bangla and English: settings.toml
    [ears] languages; Latin is always allowed, Banglish is typed in it).

What it does (agent.py): after such a turn, side-effect tools are refused — for the rest of that
turn and `window_secs` after it — with a note asking the brain to ask the user to say it again.
Read-only lookups still run: looking something up on a misfire costs nothing, and blocking it
would make Jarvis feel broken. A real turn lifts the block at once. Every check fails open: a
guard that wedges a turn is worse than the hole it closes. Switch: settings.toml [guards] unheard.
"""

from __future__ import annotations

import re
import time
import unicodedata
from collections.abc import Callable, Iterable, Mapping
from typing import Any

WINDOW_SECS = 8.0

# "<noise>", "[inaudible]", "(silence)": a note about the absence of speech, not speech.
_TRANSCRIBER_NOTE = re.compile(r"^\s*[<\[(][^>\])]{0,24}[>\])]\s*$")
# Nothing but punctuation.
_PUNCT_ONLY = re.compile(r"^[\s.,\-—–…!?'\"`~*_।|]*$")
_MIN_LETTERS = 2
_FOREIGN_SCRIPT_SHARE = 0.5

# Latin (English, Banglish, any Latin-script word) is always allowed.
_LATIN = ((0x0041, 0x024F), (0x1E00, 0x1EFF))
# Language code (the part before "-") -> its script's Unicode blocks.
_SCRIPTS: dict[str, tuple[tuple[int, int], ...]] = {
    "bn": ((0x0980, 0x09FF),),
    "as": ((0x0980, 0x09FF),),
    "hi": ((0x0900, 0x097F),),
    "mr": ((0x0900, 0x097F),),
    "ne": ((0x0900, 0x097F),),
    "ur": ((0x0600, 0x06FF), (0x0750, 0x077F), (0xFB50, 0xFDFF), (0xFE70, 0xFEFF)),
    "ar": ((0x0600, 0x06FF), (0x0750, 0x077F), (0xFB50, 0xFDFF), (0xFE70, 0xFEFF)),
    "fa": ((0x0600, 0x06FF), (0x0750, 0x077F), (0xFB50, 0xFDFF), (0xFE70, 0xFEFF)),
    "ta": ((0x0B80, 0x0BFF),),
    "te": ((0x0C00, 0x0C7F),),
    "ml": ((0x0D00, 0x0D7F),),
    "gu": ((0x0A80, 0x0AFF),),
    "pa": ((0x0A00, 0x0A7F),),
    "kn": ((0x0C80, 0x0CFF),),
    "ru": ((0x0400, 0x04FF),),
    "uk": ((0x0400, 0x04FF),),
    "el": ((0x0370, 0x03FF),),
    "zh": ((0x4E00, 0x9FFF), (0x3400, 0x4DBF)),
    "ja": ((0x3040, 0x30FF), (0x4E00, 0x9FFF)),
    "ko": ((0xAC00, 0xD7AF), (0x1100, 0x11FF)),
    "th": ((0x0E00, 0x0E7F),),
}


def scripts_for(languages: Iterable[str] | None) -> tuple[tuple[int, int], ...] | None:
    """The Unicode blocks the user speaks in. None = no script check (no languages set)."""
    codes = [str(code or "").strip().lower().split("-", 1)[0] for code in (languages or [])]
    codes = [code for code in codes if code]
    if not codes:
        return None
    blocks: list[tuple[int, int]] = list(_LATIN)
    for code in codes:
        blocks.extend(_SCRIPTS.get(code, ()))
    return tuple(blocks)


def _in(char: str, blocks: tuple[tuple[int, int], ...]) -> bool:
    point = ord(char)
    return any(low <= point <= high for low, high in blocks)


def is_content_free(text: Any, languages: Iterable[str] | None = ("bn-BD", "en-US")) -> bool:
    """Did this turn carry any speech at all? Never raises.

    Deliberately NOT a length test: "ok", "hi", "to" and "hae" are real turns. What is detected
    is a recogniser producing something when there was nothing to recognise.
    """
    try:
        if text is not None and not isinstance(text, str):
            return False  # not a transcript at all: let it through
        s = (text or "").strip()
        if not s or _PUNCT_ONLY.match(s) or _TRANSCRIBER_NOTE.match(s):
            return True
        # Vowel signs count as letters: Bangla "জি" (ji) is a whole answer, but its "ি" is a mark.
        letters = [c for c in s if c.isalpha() or unicodedata.category(c).startswith("M")]
        if len(letters) < _MIN_LETTERS:
            return True
        blocks = scripts_for(languages)
        if blocks is None:
            return False
        foreign = sum(1 for c in letters if not _in(c, blocks))
        return foreign / len(letters) > _FOREIGN_SCRIPT_SHARE
    except Exception:  # noqa: BLE001 — a detector that raises would be worse than one that misses
        return False


# Tools that only look something up (they change nothing on the PC or for anyone else).
_READ_BUILTIN = frozenset({
    "Read", "Grep", "Glob", "WebSearch", "WebFetch", "ToolSearch", "TodoWrite", "Skill",
    "BashOutput", "TaskOutput", "CronList", "ListMcpResourcesTool", "ReadMcpResourceTool",
})
# Bare names (after the last "__") of our own and the app's read-only tools.
_READ_SHORT = re.compile(
    r"^(?:recall|memory_recall|web_search|past_research|notes_search|what_can_you_do|self_state|my_work|query_recent_chat|"
    r"search_\w+|list_\w+|read_\w+|get_\w+|find_\w+|query_\w+|\w+_status|"
    r"browse_read|browse_screenshot|take_screenshot|ask_user|load_skill|show_screen|"
    r"open_info_panel|close_panel|today_headline_print_tool)$"
)


def is_side_effect(name: str, args: Mapping[str, Any] | None = None) -> bool:
    """Does this tool change something (a file, a message, an app, the screen, a schedule)?

    Unknown tools count as side effects (fail closed for the action, never for a lookup we know).
    """
    tool = str(name or "")
    if tool in _READ_BUILTIN:
        return False
    short = tool.rsplit("__", 1)[-1] if tool.startswith("mcp__") else tool
    return not _READ_SHORT.match(short)


# The tool result the brain gets instead of the action.
REFUSED = (
    "NOT RUN: their last words were not heard clearly (only noise, punctuation or a language they do not speak), "
    "so nothing was done. Ask them in one short line to say it again; do not guess what they meant."
)
# Rides along with a content-free line, so the reply is a short "say it again?" and not a guess.
NOTE = (
    "[Engine note, not their words: the speech recogniser heard no clear words in this line (noise, punctuation or a "
    "language they do not speak). Do not act on it. Ask them in one short line to say it again.]"
)


class UnheardGuard:
    """Per brain: notes each user line and answers "is an action now acting on nothing?"."""

    def __init__(
        self,
        *,
        enabled: bool = True,
        languages: Iterable[str] | None = ("bn-BD", "en-US"),
        window_secs: float = WINDOW_SECS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.enabled = bool(enabled)
        self.languages = tuple(languages or ())
        self.window_secs = float(window_secs)
        self._clock = clock
        self._turn_empty = False   # the turn running now started from a content-free line
        self._ended_at = 0.0       # when such a turn ended (the window runs from there)

    def heard(self, text: Any) -> bool:
        """A user line arrived. True = it carried nothing (the block starts); a real line lifts it."""
        if not self.enabled:
            return False
        try:
            empty = is_content_free(text, self.languages)
        except Exception:  # noqa: BLE001
            empty = False
        self._turn_empty = empty
        self._ended_at = 0.0
        return empty

    def turn_over(self) -> None:
        """The turn ended: after a content-free one, the short window starts now."""
        try:
            if self._turn_empty:
                self._ended_at = self._clock()
        except Exception:  # noqa: BLE001 — no window rather than a stuck one
            self._ended_at = 0.0
        self._turn_empty = False

    def acting_on_nothing(self) -> bool:
        try:
            if not self.enabled:
                return False
            if self._turn_empty:
                return True
            return bool(self._ended_at) and self._clock() - self._ended_at <= self.window_secs
        except Exception:  # noqa: BLE001
            return False

    def refuses(self, name: str, args: Mapping[str, Any] | None = None) -> bool:
        """Should this tool call be refused now? Never raises (fails open)."""
        try:
            return self.acting_on_nothing() and is_side_effect(name, args)
        except Exception:  # noqa: BLE001 — a guard that wedges a turn is worse than the hole
            return False

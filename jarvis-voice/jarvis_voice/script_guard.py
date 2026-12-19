"""Letters in a script nobody in this conversation speaks are not said or shown.

Seen 19 Dec 2026: a hold line came back "Checking the time now, Sir.時刻を確認しております。" from
Gemini flash-lite. The voice tried to read the Japanese and the chat showed it. A model slipping into
another script mid-sentence is a sampler habit, not an answer.

What stays, always:
  * Latin (English, Banglish, accented names), Greek (π, Δ in maths), digits, punctuation, symbols, emoji;
  * the scripts of the languages the user speaks ([ears] languages + Settings' extra speech languages,
    the same list the unheard guard uses: unheard.scripts_for).
What stays for one turn:
  * a script the user wrote or said in that line ("東京 mane ki?");
  * every script when the line names a language or asks for a translation ("Japanese-e Tokyo kivabe
    lekhe?", "translate this to Hindi"): then the foreign words ARE the answer.
Everything else that is a letter is dropped, character by character; the rest of the sentence is kept.
It never raises: on any error the text passes unchanged (fails open, like garbled.py).

Switch: settings.toml [guards] script_filter.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable

from loguru import logger

from jarvis_voice import unheard

# Latin (with extensions and combining accents) and Greek: always kept.
_ALWAYS: tuple[tuple[int, int], ...] = (
    (0x0000, 0x024F),  # Basic Latin .. Latin Extended-B
    (0x0250, 0x02FF),  # IPA, spacing modifiers
    (0x0300, 0x036F),  # combining accents
    (0x0370, 0x03FF),  # Greek
    (0x1E00, 0x1EFF),  # Latin Extended Additional (Vietnamese and the like)
)
# CJK punctuation and full-width forms ("。", "、", "！"): not letters, but dropped with the CJK they belong to.
_CJK_MARKS: tuple[tuple[int, int], ...] = ((0x3000, 0x303F), (0xFF00, 0xFFEF))
_CJK = ("zh", "ja", "ko")

# A line that names a language or asks for a translation: the foreign words are the answer.
_ASKS_LANGUAGE = re.compile(
    r"translat|anubad|onubad|অনুবাদ|ভাষায়|bhashay|language|"
    r"japan|জাপান|chin(?:a|ese|i)|চীন|চাইন|mandarin|korea|কোরিয়|"
    r"hindi|হিন্দি|urdu|উর্দু|arab|আরব|russia|রাশিয়|thai|থাই|tamil|তামিল|telugu|তেলেগু|"
    r"marathi|মারাঠি|gujarat|গুজরাট|punjab|পাঞ্জাব|kannada|কন্নড়|malayalam|মালয়ালম|greek|গ্রিক|"
    r"nepal|নেপাল|persian|farsi|ফার্সি|ukrain",
    re.IGNORECASE,
)


def _in(point: int, blocks: Iterable[tuple[int, int]]) -> bool:
    return any(low <= point <= high for low, high in blocks)


def _scripts_in(line: str) -> tuple[tuple[int, int], ...]:
    """The script blocks (unheard._SCRIPTS) of the letters in the user's own line."""
    found: list[tuple[int, int]] = []
    for blocks in unheard._SCRIPTS.values():
        if any(_in(ord(char), blocks) for char in line if char.isalpha()):
            found.extend(blocks)
    return tuple(found)


class ScriptGuard:
    """One per brain. `feed(text, line)` drops letters of scripts nobody here speaks; streaming-safe
    (each character is judged on its own, so a chunk boundary changes nothing)."""

    def __init__(self, languages: Iterable[str] | None = ("bn-BD", "en-US"), *, enabled: bool = True) -> None:
        self.enabled = enabled
        self._spoken = unheard.scripts_for(languages) or ()
        self._cjk_spoken = any(str(code or "").lower().split("-", 1)[0] in _CJK for code in languages or ())
        self._line = None  # the user line the cached allowance is for
        self._allowed: tuple[tuple[int, int], ...] | None = None
        self._open = False  # this line asked about a language: nothing is dropped
        self._cjk = self._cjk_spoken
        self._logged = None

    def _for_line(self, line: str) -> None:
        if line == self._line:
            return
        self._line = line
        self._logged = None
        self._open = bool(_ASKS_LANGUAGE.search(line))
        own = _scripts_in(line)
        self._allowed = _ALWAYS + self._spoken + own
        self._cjk = self._cjk_spoken or any(_in(ord(char), unheard._SCRIPTS["ja"] + unheard._SCRIPTS["ko"]) for char in line if char.isalpha())

    def feed(self, text: str, line: str | None = "") -> str:
        if not self.enabled or not text:
            return text
        try:
            self._for_line(str(line or ""))
            if self._open:
                return text
            allowed = self._allowed or _ALWAYS
            kept: list[str] = []
            dropped: list[str] = []
            for char in text:
                point = ord(char)
                letter = char.isalpha() or unicodedata.category(char).startswith("M")
                if (letter and not _in(point, allowed)) or (not self._cjk and _in(point, _CJK_MARKS)):
                    dropped.append(char)
                    continue
                kept.append(char)
            if not dropped:
                return text
            if self._logged != line:
                self._logged = line
                logger.info(f"Script guard: left out {len(dropped)} character(s) in a script nobody here speaks ({''.join(dropped)[:24]!r})")
            return "".join(kept)
        except Exception as error:  # noqa: BLE001 — a guard never breaks a reply
            logger.warning(f"Script guard failed open: {type(error).__name__}: {error}")
            return text

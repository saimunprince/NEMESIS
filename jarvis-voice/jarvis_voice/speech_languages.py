"""More speech languages (B8): languages the user may add for hearing and speaking, beside Bangla and English.

Jarvis always hears and speaks Bangla and English (settings.toml [ears] languages). The user can add a
few more in Settings > Voice > Speech languages; the app sends them as `extra_languages`. What each one
gets:

  hearing   the codes join the ears' language hints (Gemini Live transcription and the push-to-talk
            clip model, both on the user's own Gemini key; on Jarvis Cloud the gateway decides the clip
            model's languages) and the unheard guard's scripts (unheard.py), so a Hindi line in
            Devanagari is a real turn, not a "language they do not speak".
  speaking  the brain is told it may answer in them. The voices are Gemini (Live / Gemini TTS): the
            `speak` column is Google's own status for that language in Gemini TTS (GA or Preview), as
            listed in the installed Pipecat's verified map (pipecat/services/google/tts.py,
            language_to_gemini_tts_language, source docs.cloud.google.com/text-to-speech/docs/gemini-tts).
  offline   the offline voices on this PC are English and Bangla only (config.OFFLINE_TTS_DIRS); Whisper
            may hear these languages when the Language switch is Auto, but Jarvis cannot speak them
            offline. An offline session therefore answers them in English (`spoken_rule`).

The app keeps the same list (electron/services/speech-languages.js); a test checks both match.
"""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any

# BCP-47 code -> (English name, speak status in Gemini TTS). Only languages whose script the unheard
# guard knows (unheard._SCRIPTS), so turning one on never makes its lines look "unheard".
EXTRA_LANGUAGES: dict[str, tuple[str, str]] = {
    "hi-IN": ("Hindi", "ga"),
    "ur-PK": ("Urdu", "preview"),
    "ar-EG": ("Arabic", "ga"),
    "mr-IN": ("Marathi", "ga"),
    "ta-IN": ("Tamil", "ga"),
    "te-IN": ("Telugu", "ga"),
    "gu-IN": ("Gujarati", "preview"),
    "pa-IN": ("Punjabi", "preview"),
    "ne-NP": ("Nepali", "preview"),
}
# More language hints make each one a little less accurate: a few at most.
MAX_EXTRA = 3

_DEFAULT_RULE = (
    "You speak two languages only: English and Bangla. A transcript that looks like Hindi, Urdu or any other language "
    "is a mishearing of their Bangla or English, so you still answer in Bangla or English — never in Hindi or Urdu."
)
# lean_prompt.md's shorter wording of the same rule (small local models).
_LEAN_DEFAULT_RULE = (
    "You speak only English and Bangla: a line that looks like Hindi or Urdu is misheard Bangla or English, "
    "so you still answer in Bangla or English."
)


def parse_extra(raw: Any) -> list[str]:
    """The app's `extra_languages`: known codes only, no repeats, at most MAX_EXTRA. Never raises."""
    out: list[str] = []
    for item in raw if isinstance(raw, list) else []:
        code = str(item or "").strip()
        if code in EXTRA_LANGUAGES and code not in out:
            out.append(code)
        if len(out) >= MAX_EXTRA:
            break
    return out


def merged(base: Iterable[str], extra: Iterable[str]) -> list[str]:
    """`base` then `extra`, no repeats (order kept: Bangla and English hints stay first)."""
    return list(dict.fromkeys([*(str(c) for c in base if str(c or "").strip()), *(str(c) for c in extra)]))


def names(codes: Iterable[str]) -> list[str]:
    return [EXTRA_LANGUAGES[c][0] for c in codes if c in EXTRA_LANGUAGES]


def _join(words: list[str]) -> str:
    return words[0] if len(words) == 1 else f"{', '.join(words[:-1])} and {words[-1]}"


def spoken_rule(extra: Iterable[str], *, offline: bool = False, lean: bool = False) -> str:
    """The prompt line about which languages Jarvis speaks. No extras = the long-standing rule, word for word."""
    added = names(extra)
    if not added:
        return _LEAN_DEFAULT_RULE if lean else _DEFAULT_RULE
    joined = _join(added)
    if offline:
        return (
            f"You speak English and Bangla. They also turned on {joined}: you understand it, but this session's offline "
            f"voice can only speak English and Bangla, so answer a {joined} line in English. A transcript in any other "
            "language is a mishearing of their Bangla or English."
        )
    return (
        f"You speak English and Bangla, and they turned on {joined} too: when they speak {joined} to you, answer in that "
        "same language, written in its own script. A transcript in any other language is a mishearing of their Bangla "
        "or English, so you still answer in Bangla or English."
    )


def rule_for(settings: Any, *, lean: bool = False) -> str:
    """`spoken_rule` for a session's settings (offline = chosen offline, or this session runs offline)."""
    extra = list(getattr(settings, "extra_languages", None) or [])
    offline = getattr(settings, "speech", "") == "offline" or getattr(settings, "speech_now", "") == "offline"
    return spoken_rule(extra, offline=offline, lean=lean)

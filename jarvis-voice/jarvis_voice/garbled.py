# Ported from the owner's ERIX repo (core/voice/garbled.py).
"""Refusing to say something that isn't language.

A misconfigured local model, a bad quantisation, a sampling setting nobody meant — and the reply
comes back as "systemsystemsystem tokentoken andandand". Without this, the voice reads it out loud.

The trap is the whole design: "are these real words?" (a dictionary, a word ratio, a language
detector) flags Banglish — "ami ekhoni ashchi mama, kaj ta sesh kore felo" — as garbage. So
nothing here looks a word up. Every signal is a SHAPE that means "a sampler came off the rails"
in any language:
  * a token loop ("the the the the …"): fewer than 35% distinct words in 8+ words;
  * a word built by gluing one fragment to itself ("systemsystemsystem", "চলচলচলচল").
Short replies are never judged on the loop signal ("ok", "achcha" carry no evidence). It judges and
never rewrites: guessing what the model meant and saying that is the confident wrong answer.

Used before the speaker (tts_gemini.py, offline_voice.py); a broken judge fails OPEN.
Switch: settings.toml [guards] garbled_filter. (Idea from Warden's degenerate-output filter; no code.)
"""

from __future__ import annotations

import re

from loguru import logger

# Below this many words there is no evidence to reason from.
MIN_WORDS = 8
# Real prose, in any language, does not repeat two thirds of its own tokens.
UNIQUE_RATIO = 0.35
# A fragment glued to itself this many times is a sampler stuck, not a word.
GLUE_REPEATS = 3


def _words(text: str) -> list[str]:
    return [w for w in re.split(r"\s+", str(text or "").strip().lower()) if w]


def _looping(words: list[str]) -> str:
    uniq = len(set(words)) / max(1, len(words))
    if uniq < UNIQUE_RATIO:
        return f"only {int(uniq * 100)}% of the words are distinct"
    return ""


# Laughter and humming are glued by nature ("hahahahaha", "hmmmmmmmmm"): never a sampler loop.
_LAUGH = re.compile(r"^(?:h[aeiou]|[aeiou]h|hm|mm|m)$")


def _glued(words: list[str]) -> str:
    """"systemsystemsystem" — one fragment repeated inside a single word."""
    for w in words:
        stripped = re.sub(r"[^a-zঀ-৿]", "", w)
        n = len(stripped)
        if n < 9:
            continue
        for size in range(2, n // GLUE_REPEATS + 1):
            frag = stripped[:size]
            if n // size >= GLUE_REPEATS and frag * (n // size) == stripped[: size * (n // size)]:
                if _LAUGH.match(frag):
                    break
                return f"{w[:24]!r} is {frag!r} repeated"
    return ""


def garbled(text: str) -> str:
    """Why this is not language — or "", which is almost always the answer."""
    words = _words(text)
    if not words:
        return ""
    # A glued word is proof on its own; only the statistical signal needs enough text.
    reason = _glued(words)
    if reason:
        return reason
    if len(words) < MIN_WORDS:
        return ""
    return _looping(words)


def safe_to_say(text: str) -> tuple[bool, str]:
    """`(ok, reason)`. The caller decides what to do; this only judges."""
    reason = garbled(text)
    return (not reason), reason


# How many chunks the speaker refused this engine run (status / tests).
refused_count = 0


def speakable(text: str) -> bool:
    """The gate before a speaker: False = do not say this chunk (logged). Fails OPEN — a
    voice-first product going silent on a broken judge is worse than one bad sentence."""
    global refused_count
    try:
        reason = garbled(text)
    except Exception as error:  # noqa: BLE001
        logger.debug(f"garbled: judge failed, speaking anyway ({type(error).__name__})")
        return True
    if not reason:
        return True
    refused_count += 1
    logger.warning(f"Voice: refused to speak degenerate output — {reason} ({len(str(text or ''))} characters)")
    return False

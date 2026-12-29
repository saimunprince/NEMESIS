"""A PIN, passcode or one-time code the user gave is not kept by the engine (SEC-15, engine side).

The app masks the digits of a user message that directly answers an assistant message asking for a
PIN, a passcode or a one-time code (electron/services/chat-pin-mask.js). This module is the same
rule, word for word (en, bn, hi), for what the ENGINE keeps: its log (stderr and the log file), the
security events it sends to the app, and a memory line saved from the user's own words.

The model still gets the real line in the live turn: only what is kept is masked.

    asks_for_pin(reply)        does this text of the assistant ask for a PIN or a code?
    mask_digit_runs(line)      every run of two or more digits becomes the mark
    reply_said(reply)          the assistant's reply so far: opens the "an answer is expected" window
    note_answer(line, reply)   the user's next line: returns the copy to keep, remembers its digit
                               runs for a while so log lines that repeat them are masked too
    scrub(text)                a log line or event value with those digit runs masked

Not covered, because the engine does not write it: the brain CLI's own session notebook (the CLI
writes the live prompt there itself), and whatever the model writes later in its own words.
"""

from __future__ import annotations

import re
import threading
import time
from typing import Any

MASK = "••••"

# What the secret is called (en, bn, hi). "pin" as a word of its own, so "pinned" and "spin" do not count.
_NAMED = re.compile(
    r"(?<![a-z])(?:pin(?:\s*code)?|passcode|pass\s*code|otp|one[- ]time\s+(?:code|password|pin)|verification\s+code"
    r"|security\s+code)(?![a-z])|পিন|পাসকোড|ওটিপি|যাচাইকরণ কোড|पिन|ओटीपी|पासकोड",
    re.IGNORECASE,
)
# A request for it, in the same sentence: a question, or a word that asks for it to be given.
_ASKS = re.compile(
    r"[?？]|(?<![a-z])(?:enter|type|tell|give|provide|share|what(?:'s| is))(?![a-z])"
    r"|দিন|দাও|বলুন|বলো|লিখুন|লেখো|লিখো|জানান|बताएं|बताओ|बताइए|दर्ज|लिखें",
    re.IGNORECASE,
)
# Not a request to type it here: "prove it with your PIN in Settings, People" sends the user elsewhere.
_ELSEWHERE = re.compile(r"(?<![a-z])settings(?![a-z])|সেটিংস|सेटिंग", re.IGNORECASE)
_SENTENCE_END = re.compile(r"(?<=[.!?？।\n])")

# A run of digits (ASCII, Bangla, Devanagari), also when said one by one: "4 8 1 5", "48-15".
_DIGIT = "[0-9\u09E6-\u09EF\u0966-\u096F]"
_RUN = re.compile(f"{_DIGIT}(?:[ \\t.-]?{_DIGIT})+")
_ONE_DIGIT = re.compile(_DIGIT)

KEEP_SECS = 600.0   # how long an answer's digit runs are masked in later log lines
_MAX_RUNS = 16

_lock = threading.Lock()
_runs: list[tuple[float, str]] = []
_expected = False


def asks_for_pin(text: Any) -> bool:
    """Does this text of the assistant ask the user for a PIN or a code?"""
    for sentence in _SENTENCE_END.split(str(text or "")):
        if _NAMED.search(sentence) and _ASKS.search(sentence) and not _ELSEWHERE.search(sentence):
            return True
    return False


def mask_digit_runs(text: Any) -> str:
    """Every run of two or more digits becomes the mark."""
    return _RUN.sub(MASK, "" if text is None else str(text))


def reply_said(reply: Any) -> None:
    """The assistant's reply so far. While it asks for a PIN, a line heard next is an answer."""
    global _expected
    _expected = asks_for_pin(reply)


def expected() -> bool:
    return _expected


def heard(text: Any) -> str:
    """A line just heard, for a log line written before the brain gets it: masked while an answer is expected."""
    return mask_digit_runs(text) if _expected else ("" if text is None else str(text))


def note_answer(line: Any, reply: Any) -> str:
    """The user's line after `reply`. Returns the copy to keep (masked when the reply asked for a PIN)."""
    global _expected
    text = "" if line is None else str(line)
    asked = _expected or asks_for_pin(reply)
    _expected = False
    if not asked:
        return text
    now = time.monotonic()
    found = []
    for match in _RUN.finditer(text):
        run = match.group(0)
        found.append(run)
        digits = "".join(_ONE_DIGIT.findall(run))
        if digits != run:
            found.append(digits)
    if found:
        with _lock:
            kept = [(at, run) for at, run in _runs if now - at < KEEP_SECS and run not in found]
            kept += [(now, run) for run in dict.fromkeys(found)]
            _runs[:] = sorted(kept[-_MAX_RUNS:], key=lambda item: -len(item[1]))
    return mask_digit_runs(text)


def scrub(text: Any) -> Any:
    """A log line or an event value with the digit runs of a recent PIN answer masked. Never raises."""
    if not isinstance(text, str) or not text:
        return text
    try:
        if not _runs:
            return text
        now = time.monotonic()
        with _lock:
            runs = [run for at, run in _runs if now - at < KEEP_SECS]
        for run in runs:
            if run in text:
                text = text.replace(run, MASK)
        return text
    except Exception:  # noqa: BLE001 - logging must never break the engine
        return text


def reset() -> None:
    """Forget everything (tests, and the end of a session)."""
    global _expected
    with _lock:
        _runs.clear()
    _expected = False

"""The memory secret filter, the engine's copy of electron/services/memory/secrets.js.

The app masks a password, one-time code, PIN, card number, key or ID number in a memory line with
"[redacted <kind>]" and keeps the rest of the line. The engine's own `remember` (lean.save_memory)
used to refuse the whole line instead. This module is a line-by-line port of the app's rule, so both
sides store the same line; tests/fixtures/memory_secret_samples.json holds sample lines with the
app's own output, and both test suites read it (tests/test_memory_secrets.py and
tests/node/memory-secrets-engine-parity.test.js).

Text in, text out: no I/O. The function and constant names follow the JavaScript file.

Known differences from the JavaScript (none in the shared samples): positions count code points
here and UTF-16 units there, so a look-around window next to an emoji can be one or two characters
wider; `\\s` follows Python's list of white space; the Unicode tables are this Python's.
"""

from __future__ import annotations

import math
import re
import unicodedata
from typing import Any, Callable

KINDS = ("card", "cvv", "otp", "password", "api_key", "private_key", "cnic", "iban", "bank_account")

# Stronger kinds win when two findings overlap.
_STRENGTH = ["password", "otp", "cvv", "card", "bank_account", "cnic", "iban", "api_key", "private_key"]


def _rank(kind: str) -> int:
    return _STRENGTH.index(kind) if kind in _STRENGTH else -1


PLACEHOLDER = re.compile(r"\[redacted [a-z_]+\]")
ONLY_PLACEHOLDERS = re.compile(r"^(\[redacted [a-z_]+\]\s*)+\Z")
_MAX_ROUNDS = 6
_FLAGS = re.IGNORECASE


# ── \p{L}, \p{M}, \p{N} for `re` (which has no Unicode property classes) ─────


def _classes() -> dict[str, str]:
    """The bodies of three character classes: every code point whose category is L*, M*, N* (one pass)."""
    parts: dict[str, list[str]] = {"L": [], "M": [], "N": []}
    start, kind = 0, ""
    for code in range(0x110000 + 1):
        now = unicodedata.category(chr(code))[0] if code < 0x110000 else ""
        if now == kind:
            continue
        if kind in parts:
            last = code - 1
            parts[kind].append(f"\\U{start:08x}" if start == last else f"\\U{start:08x}-\\U{last:08x}")
        start, kind = code, now
    return {name: "".join(ranges) for name, ranges in parts.items()}


_CLASSES = _classes()
_L, _M, _N = _CLASSES["L"], _CLASSES["M"], _CLASSES["N"]
_LM = _L + _M
_LMN = _L + _M + _N

NB = f"(?<![{_LMN}])"   # nothing word-like before
NA = f"(?![{_LM}])"     # no letter after (a digit may be glued on)
NW = f"(?![{_LMN}])"    # nothing word-like after
_LETTER = re.compile(f"[{_LM}]")
_D = "[0-9]"            # JavaScript's \d is ASCII only


def _is_digit(c: str) -> bool:
    return len(c) == 1 and "0" <= c <= "9"


def _at(s: str, index: int) -> str:
    """s[index], or "" outside the text (JavaScript's `s[i] || ''`)."""
    return s[index] if 0 <= index < len(s) else ""


# A same-length copy used for matching: foreign digits as ASCII, odd spaces as ' ', dashes as '-'.
_PREPARE: dict[int, str] = {}
for _base in (0x0660, 0x06F0, 0x0966, 0x09E6):
    for _n in range(10):
        _PREPARE[_base + _n] = str(_n)
for _code in (0x00A0, 0x2007, 0x2009, 0x202F):
    _PREPARE[_code] = " "
for _code in (0x2010, 0x2011, 0x2012, 0x2013, 0x2212):
    _PREPARE[_code] = "-"


def prepare(text: str) -> str:
    return text.translate(_PREPARE)


def _alt(items: list[str]) -> str:
    return "|".join(items)


# ── "this number is an amount or a time" ─────────────────────────────────────

_MONEY_BEFORE = re.compile(f"(?:{NB}(?:rs\\.?|pkr|inr|usd|rupees|rupay|روپے|रुपये|रुपए)|[$₨₹€£])\\s*\\Z", _FLAGS)
_UNIT_AFTER = re.compile("^\\s*(?:%|(?:" + _alt([
    "characters?", "dollars?", "minutes?", "seconds?", "digits?", "months?", "percent", "rupees?", "chars?",
    "ghanta", "ghante", "hours?", "items?", "lines?", "mahina", "mahine", "users?", "years?", "days?",
    "mins?", "secs?", "times", "مہینے", "گھنٹے", "महीने", "रुपये", "ঘণ্টা", "মিনিট", "baar", "baje", "dafa",
    "hrs?", "saal", "yrs?", "روپے", "घंटे", "मिनट", "টাকা", "din", "sal", "بجے", "سال", "منٹ", "दिन", "बजे",
    "साल", "দিন", "বছর", "মাস", "am", "gb", "kg", "km", "mb", "pm", "px", "rs", "دن",
]) + f"){NA})", _FLAGS)
_YEAR_POSTPOSITION = re.compile("^\\s+(?:" + _alt([
    "main", "mein", "saal", "sale", "wala", "wale", "wali", "সালে", "sal", "tak", "میں", "में", "সাল", "ka",
    "ke", "ki", "ko", "me", "se", "te", "تک", "سے", "کا", "کو", "کی", "کے", "का", "की", "के", "को", "तक",
    "से", "তে", "e", "এ",
]) + f"){NA}", _FLAGS)
_DATE_WORD_AFTER = re.compile("^\\s+(?:" + _alt([
    "er moddhe", "porjonto", "এর মধ্যে", "between", "পর্যন্ত", "season", "tarikh", "theke", "تاریخ", "तारीख",
    "তারিখ", "date", "থেকে", "to",
]) + f"){NA}", _FLAGS)
_YEAR = re.compile(r"^(?:19|20)[0-9]{2}\Z")
_YEAR_RANGE = re.compile(r"^(?:19|20)[0-9]{2}-[0-9]{2}\Z")


def _is_quantity(s: str, start: int, end: int) -> bool:
    """s[start:end] holds the digits. Kept when money precedes, a unit follows, it is a year with a
    postposition, or a dashed value is a year range or followed by a date word."""
    before = s[max(0, start - 12):start]
    after = s[end:end + 24]
    value = s[start:end]
    if _MONEY_BEFORE.search(before):
        return True
    if _UNIT_AFTER.search(after):
        return True
    if _YEAR.search(value) and _YEAR_POSTPOSITION.search(after):
        return True
    if "-" in value:
        if _YEAR_RANGE.search(value):
            return True
        if _DATE_WORD_AFTER.search(after):
            return True
    return False


def _clean_end(s: str, end: int) -> bool:
    """After a code: no more digits, no ".5" / ":30" / "/7", no letter."""
    nxt = _at(s, end)
    if _is_digit(nxt) or (nxt and _LETTER.search(nxt)):
        return False
    if nxt and nxt in ".,:/" and _is_digit(_at(s, end + 1)):
        return False
    return True


Push = Callable[[int, int, str], None]

# ── private keys ─────────────────────────────────────────────────────────────

_KEY_HEAD = re.compile(r"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----", _FLAGS)
_KEY_TAIL = re.compile(r"-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----", _FLAGS)
_KEY_BODY = re.compile(r"^(?:\s*[A-Za-z0-9+/=]{16,})+")


def _find_private_keys(s: str, push: Push) -> None:
    pos = 0
    while True:
        m = _KEY_HEAD.search(s, pos)
        if not m:
            return
        start = m.start()
        after = m.end()
        tail = _KEY_TAIL.search(s[after:])
        if tail:
            to = after + tail.end()
        else:
            body = _KEY_BODY.search(s[after:])
            to = after + (len(body.group(0)) if body else 0)
        push(start, to, "private_key")
        pos = max(to, m.end())


# ── api keys ─────────────────────────────────────────────────────────────────

_WORD_PARTS = (
    re.compile(r"^[a-z]+\Z", re.IGNORECASE | re.ASCII), re.compile(r"^[0-9]+\Z"),
    re.compile(r"^[a-z]+[0-9]{1,4}\Z", re.IGNORECASE | re.ASCII), re.compile(r"^[0-9]{1,4}[a-z]{1,5}\Z", re.IGNORECASE | re.ASCII),
)


def _made_of_words(token: str) -> bool:
    """Every -/_ part is a word, a number, a word with up to 4 digits, or up to 4 digits + 5 letters."""
    parts = [p for p in re.split(r"[-_]+", token) if p]
    return all(any(rule.search(p) for rule in _WORD_PARTS) for p in parts)


_KNOWN_KEYS: list[tuple[re.Pattern[str], bool]] = [
    (re.compile(r"sk-[A-Za-z0-9_-]{20,}"), True),
    (re.compile(r"[spr]k_(?:live|test)_[A-Za-z0-9]{16,}"), False),
    (re.compile(r"whsec_[A-Za-z0-9]{16,}"), False),
    (re.compile(r"AIza[A-Za-z0-9_-]{30,}"), False),
    (re.compile(r"gh[pous]_[A-Za-z0-9]{20,}"), False),
    (re.compile(r"github_pat_[A-Za-z0-9_]{20,}"), False),
    (re.compile(r"xox[bpa]-[A-Za-z0-9-]{10,}"), False),
    (re.compile(r"AKIA[A-Z0-9]{16}(?![A-Z0-9])"), False),
    (re.compile(r"polar_[A-Za-z0-9_-]{20,}"), True),
    (re.compile(r"hf_[A-Za-z0-9_-]{20,}"), True),
    (re.compile(r"gsk_[A-Za-z0-9]{20,}"), False),
    (re.compile(r"sb_secret_[A-Za-z0-9_-]{16,}"), False),
    (re.compile(r"eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{3,}"), False),
]


def _entropy_bits(text: str) -> float:
    counts: dict[str, int] = {}
    for c in text:
        counts[c] = counts.get(c, 0) + 1
    bits = 0.0
    for n in counts.values():
        p = n / len(text)
        bits -= p * math.log2(p)
    return bits


_ID_CHUNK = re.compile(r"[A-Z]?[a-z]+|[A-Z]+(?![a-z])")
_VOWEL = re.compile(r"[aeiouy]", re.IGNORECASE | re.ASCII)


def _looks_like_identifier(token: str) -> bool:
    """camelCase / snake_case code names such as handleGen3SubscriptionRenewalWebhookEvent."""
    if len(re.findall(r"[0-9]+", token)) > 2:
        return False
    letters = 0
    readable = 0
    for c in _ID_CHUNK.findall(token):
        letters += len(c)
        vowels = len(_VOWEL.findall(c))
        if 3 <= len(c) <= 20 and 0.2 <= vowels / len(c) <= 0.7:
            readable += len(c)
    return letters > 0 and readable / letters >= 0.8


_HASH_LABEL = re.compile(r"(?:commit|sha(?:-?[0-9]+)?|md5|hash|checksum)\s*[:=#]?\s*\Z", re.IGNORECASE | re.ASCII)
_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.IGNORECASE | re.ASCII)
_HEX_ONLY = re.compile(r"^(?:0x)?[0-9a-f]+\Z", re.IGNORECASE | re.ASCII)
_LONG_RUN = re.compile(r"[A-Za-z0-9_-]{32,}")
_FILE_EXT = re.compile(r"^\.[A-Za-z0-9]{1,5}(?![A-Za-z0-9])")


def _random_token(token: str) -> bool:
    rest = _UUID.sub("", token)
    if len(rest) < 32:
        return False
    if not re.search(r"[A-Za-z]", rest) or not re.search(r"[0-9]", rest):
        return False
    if _made_of_words(rest) or _looks_like_identifier(rest):
        return False
    return _entropy_bits(rest) >= (3.0 if _HEX_ONLY.search(rest) else 3.5)


def _find_api_keys(s: str, push: Push) -> None:
    for pattern, wordy in _KNOWN_KEYS:
        for m in pattern.finditer(s):
            prev = _at(s, m.start() - 1)
            if prev and re.match(r"[A-Za-z0-9_-]", prev):
                continue
            if wordy and (not re.search(r"[0-9]", m.group(0)) or _made_of_words(m.group(0))):
                continue
            push(m.start(), m.end(), "api_key")
    if not re.search(r"[0-9]", s):
        return
    for m in _LONG_RUN.finditer(s):
        start, to = m.start(), m.end()
        if _FILE_EXT.search(s[to:to + 7]):
            continue
        if _HASH_LABEL.search(s[max(0, start - 16):start]):
            continue
        if _random_token(m.group(0)):
            push(start, to, "api_key")


# ── passwords ────────────────────────────────────────────────────────────────

_ORDINARY = frozenset((
    "a hoga tha kia mila apna karna mera bata gaya diya kya yaad need changed undefined expired required "
    "updated protected saved valid invalid field old could should would and hard be de hide safe unsafe "
    "change the visible simple same none type here there mere expire please update value save chahiye of "
    "changing string setting long strong wrong length with hai nahi sahi bhi nhi thi apni meri gayi bhej "
    "weak click blank ok mil nil still will null bhool bhul from an can boolean hidden forgotten in "
    "again hain nahin on batao do rakho likho bhejo no karo also to kar number manager her enter their "
    "or for our your was needs yes settings is his this its at that galat format correct incorrect "
    "secret set reset right it submit forgot not short must but input text new show okay by only my easy "
    "empty "
).split())
_PASS_WORD = re.compile(r"^(?:pass(?:word|code|wd)?s?|pwd)\Z")


def _is_ordinary(value: str) -> bool:
    parts = [p for p in value.lower().split() if p]
    if not parts:
        return True
    return all(p in _ORDINARY or _PASS_WORD.search(p) for p in parts)


_PW_KEYWORD = re.compile(f"(?<![{_LMN}_])(?:" + "|".join([
    "(?P<glued>[a-z0-9_]*?(?:password|passwd))",
    "(?P<full>pass ?word|passwrd|pasword|pass ?code|passphrase|پاس ?ورڈ|पासवर्ड)",
    "(?P<short>(?:[a-z0-9_]*_)?(?:pwd|pass|pw))",
]) + f"){NA}", _FLAGS)

_COPULA = "is|was|hai|hay|hy|he|ہے|है"
_PW_FILLER = re.compile(f"^\\s+(?:to|toh|ye|yeh|yah|یہ|تو|ये|तो){NA}", _FLAGS)
_PW_FOR_OF = re.compile(f"^\\s+(?:for|of)(?:\\s+[^\\s:=]+){{1,4}}?(?=\\s*(?:[:=]|->|=>)|\\s+(?:{_COPULA})\\s)", _FLAGS)
_PW_ASSIGN = re.compile(r"^\s*(==|:=|=>|-{1,3}>|[:=])\s*")
_PW_COPULA = re.compile(f"^\\s+(?:{_COPULA})(\\s*:)?\\s+", _FLAGS)
_OWNER_BEFORE = re.compile(
    f"{NB}(?:mera|meri|mere|my|our|apna|apni|apne|hamara|hamari|tumhara|tumhari|tera|teri|ka|ki|ke|میرا|میری|ہمارا|کا|کی"
    "|के|का|की|मेरा|मेरी|हमारा)\\s+\\Z", _FLAGS)
_CLOSER_AFTER = re.compile(f"^\\s+(?:hai|hay|tha|thi|he|ہے|تھا|تھی|है|था|थी){NA}", _FLAGS)
_CLAUSE_END = re.compile(f"^\\s*(?:\\Z|[.,;:!?)\\]}}]|(?:and|aur|or|ya|but|lekin|magar|so|then|phir|hai){NA})", _FLAGS)
_QUOTE_PAIRS = {'"': '"', "'": "'", "“": "”", "`": "`", "‘": "’"}
_SCRIPT_WORD = re.compile(r"^[\u0600-\u06ff\u0750-\u077f\u0900-\u097f]+\Z")
_SYMBOL = re.compile(r"[0-9!@#$%^&*+=?~|\\_]")
_NON_SPACE = re.compile(r"^\S+")
_VALUE_LEAD = re.compile(r"^[\[({<\"'“”‘’]+")
_AMP = re.compile(r"&[A-Za-z_][A-Za-z0-9_]*=")
_TRAIL = re.compile(r"[.,;:)\]}>\"'”’]+\Z")
_BANGS = re.compile(r"[!?]+\Z")


class _Value:
    __slots__ = ("start", "to", "text", "quoted")

    def __init__(self, start: int, to: int, text: str, quoted: bool) -> None:
        self.start, self.to, self.text, self.quoted = start, to, text, quoted


def _read_value(s: str, at: int, assign_eq: bool) -> _Value | None:
    q = _at(s, at)
    if q in _QUOTE_PAIRS:
        close = s.find(_QUOTE_PAIRS[q], at + 1)
        if close > at + 1 and close - at - 1 <= 80:
            return _Value(at + 1, close, s[at + 1:close], True)
        return None
    run = _NON_SPACE.search(s[at:at + 400])
    if not run:
        return None
    start = at
    text = run.group(0)
    lead = _VALUE_LEAD.search(text)
    if lead:
        start += len(lead.group(0))
        text = text[len(lead.group(0)):]
    if assign_eq:
        amp = _AMP.search(text)
        if amp:
            text = text[:amp.start()]
    while True:
        before = text
        text = _TRAIL.sub("", text)
        if _BANGS.search(text):
            core = _BANGS.sub("", text)
            if not _SYMBOL.search(core):
                text = core
        if text == before:
            break
    if not text:
        return None
    return _Value(start, start + len(text), text, False)


_NEVER = (
    re.compile(r"^[a-z][a-z0-9+.-]*://", re.IGNORECASE | re.ASCII), re.compile(r"^www\.", re.IGNORECASE | re.ASCII),
    re.compile(r"^(?:[a-z]:\\|/|\./|~/)", re.IGNORECASE | re.ASCII), re.compile(r"^[*•●·]+\Z"),
    re.compile(r"^[0-9]+(?:\.[0-9]+)?%\Z"), re.compile(r"^[0-9]+(?:[/:.][0-9]+)+\Z"),
)
_ALL_DIGITS = re.compile(r"^[0-9]+\Z")
_DOTTED_NAME = re.compile(r"^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+\Z")
_ALL_LETTERS = re.compile(f"^[{_LM}]+\\Z")
_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[a-z]{2,}\Z", re.IGNORECASE | re.ASCII)
_PHONE_PK = re.compile(r"^(?:03[0-9]{9}|\+?92[0-9]{10})\Z")
_SENT_TO = re.compile(f"^\\s+(?:par|pe|ko)(?![{_L}])", _FLAGS)
_ASCII_WORD = re.compile(r"^[A-Za-z]{4,}\Z")


def _never_password(v: _Value) -> bool:
    t = v.text
    if len(t) > 128:
        return True
    return any(rule.search(t) for rule in _NEVER)


def _digits_only_ok(s: str, v: _Value) -> bool:
    if not _ALL_DIGITS.search(v.text):
        return True
    return len(v.text) >= 4 and not _is_quantity(s, v.start, v.to)


def _judge_password(s: str, kw_start: int, v: _Value, strength: str, assign_op: str) -> bool:
    if _never_password(v) or not _digits_only_ok(s, v):
        return False
    t = v.text
    after = s[v.to + (1 if v.quoted else 0):v.to + 60]
    if strength == "assign":
        if len(t) < 3 or _is_ordinary(t) or _SCRIPT_WORD.search(t):
            return False
        if assign_op == "=" and not v.quoted and (_DOTTED_NAME.search(t) or "(" in t):
            return False
        return True
    if strength == "copula":
        if v.quoted:
            return not _is_ordinary(t)
        if _SYMBOL.search(t):
            return len(t) >= 3
        if _ALL_LETTERS.search(t) and len(t) >= 3 and not _is_ordinary(t) and not _SCRIPT_WORD.search(t):
            return bool(_CLAUSE_END.search(after))
        return False
    # directly after the keyword
    closing = bool(_CLOSER_AFTER.search(after))
    owner = bool(_OWNER_BEFORE.search(s[max(0, kw_start - 20):kw_start]))
    if v.quoted:
        return not _is_ordinary(t) and (closing or owner)
    if _SYMBOL.search(t):
        if _EMAIL.search(t):
            return False
        if _ALL_DIGITS.search(t):
            if re.match(r"\s[0-9]", after):
                return False
            if _PHONE_PK.search(t):
                return False
            if _SENT_TO.search(after) and not closing:
                return False
            return len(t) >= 4
        return len(t) >= 6 or (len(t) >= 3 and closing)
    return owner and closing and bool(_ASCII_WORD.search(t)) and not _is_ordinary(t)


_URL_SECRET = re.compile(r"(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*://[^\s/:@]+:([^\s/]+)@", re.IGNORECASE | re.ASCII)


def _find_passwords(s: str, push: Push) -> None:
    for m in _PW_KEYWORD.finditer(s):
        kw_start = m.start()
        pos = m.end()
        glued, short = m.group("glued"), m.group("short")
        needs_assign = bool(short) or bool(glued and re.fullmatch(r"passwd", glued, re.IGNORECASE))
        if _at(s, pos) and _at(s, pos) in "\"'”’":
            pos += 1
        for _ in range(2):
            f = _PW_FILLER.search(s[pos:pos + 20])
            if not f:
                break
            pos += len(f.group(0))
        for_of = _PW_FOR_OF.search(s[pos:pos + 120])
        if for_of:
            pos += len(for_of.group(0))
        rest = s[pos:pos + 40]
        op = ""
        a = _PW_ASSIGN.search(rest)
        if a:
            if a.group(1) == "==":
                continue
            strength = "assign"
            op = a.group(1)
            pos += len(a.group(0))
        else:
            a = _PW_COPULA.search(rest)
            if a:
                strength = "assign" if a.group(1) else "copula"
                pos += len(a.group(0))
            else:
                a = re.match(r"\s+", rest)
                if not a:
                    continue
                strength = "direct"
                pos += len(a.group(0))
        if needs_assign and strength != "assign":
            continue
        if _at(s, pos) == "=":
            continue  # "= =" style comparison
        v = _read_value(s, pos, op == "=")
        if v and _judge_password(s, kw_start, v, strength, op):
            push(v.start, v.to, "password")
    # scheme://user:SECRET@host — the secret is up to the last @ before the path.
    if "://" in s:
        for m in _URL_SECRET.finditer(s):
            secret = m.group(1)
            if len(secret) < 3 or len(secret) > 128:
                continue
            start = m.end() - 1 - len(secret)
            push(start, start + len(secret), "password")


# ── cards ────────────────────────────────────────────────────────────────────


def _luhn(digits: str) -> bool:
    total = 0
    double = False
    for ch in reversed(digits):
        d = ord(ch) - 48
        if double:
            d *= 2
            if d > 9:
                d -= 9
        total += d
        double = not double
    return total % 10 == 0


_CARD_GROUPINGS = frozenset({"4,4,4,4", "4,4,4,4,3", "4,6,5", "4,6,4"})


def _card_grouping(lengths: list[int], whole_run: bool) -> bool:
    if len(lengths) == 1:
        return True
    if ",".join(map(str, lengths)) in _CARD_GROUPINGS:
        return True
    if not whole_run:
        return False
    first = lengths[0]
    if first > 4:
        return False
    return all(n == first for n in lengths[:-1]) and lengths[-1] <= first


_CARD_RUN = re.compile(r"[0-9](?:[ -]?[0-9])*")
_CARD_PREV = re.compile(f"[{_LM}_+]")
_CARD_NEXT = re.compile(f"[{_LM}_]")
_CARD_START = re.compile(r"^(?:2[2-7]|[3-6])")
_IMEI = re.compile(r"imei", re.IGNORECASE)


def _find_cards(s: str, push: Push) -> None:
    for m in _CARD_RUN.finditer(s):
        start, to = m.start(), m.end()
        prev = _at(s, start - 1)
        if prev and _CARD_PREV.search(prev):
            continue
        if prev and prev in ".," and _is_digit(_at(s, start - 2)):
            continue
        nxt = _at(s, to)
        if nxt and _CARD_NEXT.search(nxt):
            continue
        if _IMEI.search(s[max(0, start - 24):start]):
            continue
        groups = [(start + g.start(), g.group(0)) for g in re.finditer(r"[0-9]+", m.group(0))]
        if sum(len(digits) for _at_, digits in groups) < 13:
            continue
        best: tuple[int, int, int] | None = None
        for i in range(len(groups)):
            digits = ""
            for j in range(i, len(groups)):
                digits += groups[j][1]
                if len(digits) > 19:
                    break
                if len(digits) < 13:
                    continue
                if not _CARD_START.search(digits):
                    continue
                lengths = [len(g[1]) for g in groups[i:j + 1]]
                if not _card_grouping(lengths, i == 0 and j == len(groups) - 1):
                    continue
                if not _luhn(digits):
                    continue
                if best is None or len(digits) > best[0]:
                    best = (len(digits), groups[i][0], groups[j][0] + len(groups[j][1]))
        if best:
            push(best[1], best[2], "card")


# ── cvv ──────────────────────────────────────────────────────────────────────

_CVV_WORD = re.compile(
    f"{NB}(?:cvv2?|cvc2?|cv2|security code|card verification (?:code|value|number)|سی وی وی|सीवीवी)(?![{_LM}])", _FLAGS)
_CVV_GAP = re.compile(r"^[^0-9.!?۔\n]{0,16}")
_CVV_NUM = re.compile(r"^[0-9]{3,4}")


def _find_cvv(s: str, push: Push) -> None:
    for m in _CVV_WORD.finditer(s):
        start = m.end()
        gap = _CVV_GAP.search(s[start:start + 20]).group(0)
        at = start + len(gap)
        num = _CVV_NUM.search(s[at:at + 5])
        if not num:
            continue
        end = at + len(num.group(0))
        if not _clean_end(s, end) or _is_quantity(s, at, end):
            continue
        push(at, end, "cvv")


# ── one-time codes and PINs ──────────────────────────────────────────────────

_OTP_STRONG = [
    "o\\.?\\s?t\\.?\\s?p\\.?", "one[ -]?time (?:password|passcode|pin|code)", "pass ?code", "m-?pin", "t-?pin",
    "او ?ٹی ?پی", "ون ٹائم پاس ورڈ", "ओटीपी", "ওটিপি", "پاس ?کوڈ", "पासकोड", "পাসকোড",
]
_OTP_PREFIX = [
    "authentication", "confirmation", "verification", "transaction", "activation", "वेरिफिकेशन",
    "ভেরিফিকেশন", "اے ٹی ایم", "ویریفکیشن", "security", "কার্ডের", "credit", "تصدیقی", "لاگ ان", "debit",
    "login", "एटीएम", "कार्ड", "लॉगिन", "এটিএম", "কার্ড", "auth", "card", "کارڈ", "লগইন", "2fa", "atm",
    "otp", "sim", "sms", "upi",
]
_OTP_POSTAL = ["pin ?code", "پن ?کوڈ", "पिन ?कोड", "পিন ?কোড"]
_OTP_WEAK = ["code", "pin", "کوڈ", "پن", "कोड", "पिन", "পিন", "কোড"]
_BN_SUFFIX = "(?: ?(?:টা|টি))?"

_OTP_KEYWORD = re.compile(f"{NB}(?:" + "|".join([
    f"(?P<strong>{_alt(_OTP_STRONG)})",
    f"(?P<prefixed>(?:{_alt(_OTP_PREFIX)})\\s+(?:(?:ka|ki|ke|er|এর)\\s+)?(?:{_alt(_OTP_WEAK)}))",
    f"(?P<postal>{_alt(_OTP_POSTAL)})",
    f"(?P<weak>{_alt(_OTP_WEAK)})",
]) + f"){_BN_SUFFIX}{NA}", _FLAGS)

_NOT_SECRET_LABELS = frozenset([
    "javascript", "dialling", "discount", "employee", "referral", "response", "tracking", "پروموکوڈ",
    "booking", "country", "dialing", "machine", "product", "student", "subject", "voucher", "ڈسکاؤنٹ",
    "পোস্টাল", "binary", "branch", "colour", "coupon", "course", "invite", "postal", "python", "source",
    "status", "studio", "visual", "पोस्टल", "प्रोमो", "এরিয়া", "প্রোমো", "cheat", "color", "dress", "error",
    "model", "morse", "promo", "swift", "ایریا", "پرومو", "پوسٹل", "एरिया", "পোস্ট", "area", "city", "dial",
    "exit", "html", "http", "ifsc", "item", "java", "part", "post", "sort", "ایرر", "কুপন", "bar", "css",
    "hex", "sku", "std", "zip", "شہر", "एरर", "शहर", "এরর", "জিপ", "hs", "js", "qr", "vs",
])

_CONNECTOR_WORDS = frozenset([
    "received", "hocche", "number", "নম্বর", "হচ্ছে", "aaya", "hain", "holo", "mila", "نمبر", "नंबर", "मिला",
    "aya", "hai", "hay", "num", "tha", "thi", "toh", "was", "yeh", "آیا", "تھا", "تھی", "ملا", "ہیں", "आया",
    "हैं", "হলো", "he", "hy", "is", "no", "ta", "ti", "to", "ye", "ہے", "یہ", "था", "थी", "ये", "है", "টা",
    "টি", "হল",
])
_RIGHT_AFTER_WORDS = frozenset(["is", "was", "ta", "ti", "holo", "hocche", "number", "no", "হলো", "হচ্ছে", "টা", "টি", "নম্বর"])

_CLUSTER = re.compile(r"^[0-9]{1,8}(?:[ -][0-9]{1,8})*")
_DASHED = re.compile(r"^[0-9]{2,4}-[0-9]{2,4}\Z")
_SMS = re.compile(r"^[0-9]{3}-[0-9]{3}\Z")


class _Cluster:
    __slots__ = ("start", "to", "text", "dashed", "sms")

    def __init__(self, start: int, to: int, text: str, dashed: bool, sms: bool) -> None:
        self.start, self.to, self.text, self.dashed, self.sms = start, to, text, dashed, sms


def _cluster_at(s: str, at: int) -> _Cluster | None:
    """A code-shaped digit cluster starting exactly at `at`, or None."""
    if not _is_digit(_at(s, at)) or _is_digit(_at(s, at - 1)):
        return None
    m = _CLUSTER.search(s[at:at + 40])
    if not m:
        return None
    text = m.group(0)
    end = at + len(text)
    if "-" in text:
        if not _DASHED.search(text):
            return None
        return _Cluster(at, end, text, True, bool(_SMS.search(text)))
    n = len(text.replace(" ", ""))
    if n < 4 or n > 8:
        return None
    return _Cluster(at, end, text, False, False)


_STOP = re.compile(r"[!?۔\n]|\.(?=\s|\Z)")
_ABBREVIATION = re.compile(f"(?:^|[^{_L}])(?:rs|no)\\Z")


def _sentence_window(s: str, start: int, limit: int) -> str:
    piece = s[start:start + limit]
    for m in _STOP.finditer(piece):
        if m.group(0) == ".":
            head = piece[:m.start()].lower()
            if _ABBREVIATION.search(head):
                continue
        return piece[:m.start()]
    return piece


_DIGIT_RUN = re.compile(r"^[0-9]+(?:[ -][0-9]+)*")
_PREFERRED = re.compile(f"(?:[:=]|{NB}(?:{_COPULA}|holo|হলো|হচ্ছে))\\s*\\Z", _FLAGS)
_LEAD_MARK = re.compile(r"^[:=#-]\s*")


def _after_strong(s: str, kw_end: int) -> _Cluster | None:
    win = _sentence_window(s, kw_end, 48)
    found: list[tuple[_Cluster, bool]] = []
    index = 0
    while index < len(win):
        if not _is_digit(win[index]):
            index += 1
            continue
        at = kw_end + index
        if _is_digit(_at(s, at - 1)):
            index += 1
            continue
        c = _cluster_at(s, at)
        if not c:
            skip = _DIGIT_RUN.search(win[index:])
            index += len(skip.group(0))
            continue
        here = index
        index += len(c.text)
        if here > 0 and _LETTER.search(_at(s, at - 1) or " "):
            continue
        if not _clean_end(s, c.to) or _is_quantity(s, c.start, c.to):
            continue
        lead = s[kw_end:at]
        if c.dashed and not c.sms:
            words = [re.sub(r"[:=]\Z", "", w).lower() for w in _LEAD_MARK.sub("", lead.strip()).split() if w]
            if not all(w in _RIGHT_AFTER_WORDS for w in words):
                continue
        found.append((c, bool(_PREFERRED.search(lead))))
    for c, preferred in found:
        if preferred:
            return c
    return found[0][0] if found else None


_WEAK_FOR_OF = re.compile(f"^\\s+(?:for|of)(?:\\s+[^\\s0-9]+){{1,4}}?\\s+(?:{_COPULA})\\s*[:=]?\\s*", _FLAGS)
_LEADING_SPACE = re.compile(r"^\s*")
_WORD_AT = re.compile(f"^[{_LM}]+")


def _after_weak(s: str, kw_end: int) -> _Cluster | None:
    pos = kw_end
    for_of = _WEAK_FOR_OF.search(s[pos:pos + 80])
    if for_of:
        return _cluster_at(s, pos + len(for_of.group(0)))
    words = 0
    for _ in range(8):
        ws = _LEADING_SPACE.search(s[pos:]).group(0)
        at = pos + len(ws)
        here = _at(s, at)
        if _is_digit(here):
            return _cluster_at(s, at)
        if here and here in ":=#-":
            pos = at + 1
            continue
        w = _WORD_AT.search(s[at:at + 20])
        if not w or words >= 3 or w.group(0).lower() not in _CONNECTOR_WORDS:
            return None
        words += 1
        pos = at + len(w.group(0))
    return None


_POSSESSIVE = ("your|my|the|mera|meri|mere|apka|aapka|apki|aapki|tumhara|tumhari|hamara|hamari|آپ کا|میرا|میری|تمہارا|ہمارا"
               "|आपका|मेरा|मेरी|तुम्हारा|हमारा|আমার|তোমার|আপনার")
_BEFORE_CODE = re.compile(
    f"(?<![0-9{_L}])([0-9]{{4,8}})(\\s+(?:{_COPULA}|holo|হলো){NA})?(\\s+(?:{_POSSESSIVE}){NA})?(\\s+[{_LM}]+)?\\s+\\Z", _FLAGS)
_YEAR_WORD = re.compile(f"{NB}(?:in|since|from|until|till|by|during|year|saal|san)\\s+\\Z", _FLAGS)
_NUMBER_LABEL = re.compile(
    f"(?:{NB}(?:order|number|no|room|ticket|invoice|ref|tracking|flat|house|street|plot|model|version|ext|total|roll|bill"
    "|page|line|port|نمبر|آرڈر|कमरा|नंबर|ऑर्डर)\\.?|#)\\s*\\Z", _FLAGS)
_CLAUSE_ENDS_AFTER = re.compile(f"^\\s*(?:\\Z|[.!?,;۔\\n]|(?:hai|tha|thi|he|hy|ہے|تھا|है|था|holo|হলো){NA})", _FLAGS)


def _before_keyword(s: str, kw_start: int, kw_end: int, strong: bool) -> tuple[int, int] | None:
    head = s[max(0, kw_start - 60):kw_start]
    m = _BEFORE_CODE.search(head)
    if not m:
        return None
    has_cop = bool(m.group(2))
    has_poss = bool(m.group(3))
    if not strong and not has_cop and not has_poss:
        return None
    start = kw_start - len(head) + m.start()
    to = start + len(m.group(1))
    before = _at(s, start - 1)
    if before and before in ".," and _is_digit(_at(s, start - 2)):
        return None
    lead = s[max(0, start - 20):start]
    if _MONEY_BEFORE.search(lead) or _YEAR_WORD.search(lead):
        return None
    bare = not has_cop and not has_poss and not m.group(4)
    if bare and _NUMBER_LABEL.search(lead):
        return None
    if _UNIT_AFTER.search(s[to:to + 24]):
        return None
    if not strong and _YEAR.search(m.group(1)) and not _CLAUSE_ENDS_AFTER.search(s[kw_end:kw_end + 20]):
        return None
    return start, to


_PREV_WORD = re.compile(f"([{_LM}]+)\\s+(?:(?:ka|ki|ke)\\s+)?\\Z")
_POSTAL_CODE = re.compile(r"^[0-9]{5,6}\Z")


def _find_otp(s: str, push: Push) -> None:
    for m in _OTP_KEYWORD.finditer(s):
        kw_start, kw_end = m.start(), m.end()
        strong = bool(m.group("strong") or m.group("prefixed"))
        if not strong:
            prev_word = _PREV_WORD.search(s[max(0, kw_start - 30):kw_start])
            if prev_word and prev_word.group(1).lower() in _NOT_SECRET_LABELS:
                continue
        code = _after_strong(s, kw_end) if strong else _after_weak(s, kw_end)
        if code and _clean_end(s, code.to) and not _is_quantity(s, code.start, code.to):
            postal_code = m.group("postal") and _POSTAL_CODE.search(code.text)
            if not postal_code:
                push(code.start, code.to, "otp")
        if not m.group("postal"):
            before = _before_keyword(s, kw_start, kw_end, strong)
            if before:
                push(before[0], before[1], "otp")


# ── national ID, IBAN, bank account ──────────────────────────────────────────

_ID_WORD = re.compile(
    f"{NB}(?:cnic|nic|shanakhti|shanakhati|shinakhti|id card|identity card|national id|شناختی|शिनाख्ती|पहचान पत्र){NA}", _FLAGS)
_CNIC_DASHED = re.compile(r"(?<![0-9])[0-9]{5}-[0-9]{7}-[0-9](?![0-9])")
_CNIC_PLAIN = re.compile(r"(?<![0-9])(?:[0-9]{13}|[0-9]{5} [0-9]{7} [0-9])(?![0-9])")


def _find_cnic(s: str, push: Push) -> None:
    for m in _CNIC_DASHED.finditer(s):
        push(m.start(), m.end(), "cnic")
    for m in _CNIC_PLAIN.finditer(s):
        start, to = m.start(), m.end()
        if _ID_WORD.search(s[max(0, start - 48):start]) or _ID_WORD.search(s[to:to + 32]):
            push(start, to, "cnic")


def _mod97(iban: str) -> bool:
    moved = iban[4:] + iban[:4]
    rem = 0
    for ch in moved:
        value = ch if _is_digit(ch) else str(ord(ch) - 55)
        for d in value:
            rem = (rem * 10 + (ord(d) - 48)) % 97
    return rem == 1


_IBAN_PK = re.compile(r"(?<![A-Za-z0-9])PK[0-9]{2}[ -]?[A-Z]{4}(?:[ -]?[0-9]{4}){4}(?![A-Za-z0-9])")
_IBAN_SOLID = re.compile(r"(?<![A-Za-z0-9])[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}(?![A-Za-z0-9])")
_IBAN_GROUPED = re.compile(r"(?<![A-Za-z0-9])[A-Z]{2}[0-9]{2}(?: [A-Z0-9]{4}){2,7}(?: [A-Z0-9]{1,4})?(?![A-Za-z0-9])")


def _find_iban(s: str, push: Push) -> None:
    for m in _IBAN_PK.finditer(s):
        push(m.start(), m.end(), "iban")
    for m in _IBAN_SOLID.finditer(s):
        if re.search(r"[0-9]", m.group(0)[4:]) and _mod97(m.group(0)):
            push(m.start(), m.end(), "iban")
    for m in _IBAN_GROUPED.finditer(s):
        parts = m.group(0).split(" ")
        for n in range(len(parts), 2, -1):
            compact = "".join(parts[:n])
            if len(compact) < 15 or len(compact) > 34:
                continue
            if not re.search(r"[0-9]", compact[4:]) or not _mod97(compact):
                continue
            push(m.start(), m.start() + len(" ".join(parts[:n])), "iban")
            break


_ACCOUNT_WORD = re.compile(
    f"{NB}(?:account\\s+(?:number|no\\.?)|acct\\.?\\s*(?:#|no\\.?|number)?|acc\\.?\\s*(?:no\\.?|number|#)"
    "|a/c(?:\\s*(?:no\\.?|number|#))?|اکاؤنٹ نمبر|اکاؤنٹ|खाता संख्या|खाता नंबर|अकाउंट नंबर|অ্যাকাউন্ট নম্বর)", _FLAGS)
_ACCOUNT_GAP = re.compile(r"^[^0-9.!?۔\n]{0,24}")
_DATE_A = re.compile(r"^[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}\Z")
_DATE_B = re.compile(r"^[0-9]{1,2}-[0-9]{1,2}-[0-9]{4}\Z")


def _find_bank_accounts(s: str, push: Push) -> None:
    for m in _ACCOUNT_WORD.finditer(s):
        start = m.end()
        gap = _ACCOUNT_GAP.search(s[start:start + 30]).group(0)
        at = start + len(gap)
        if not _is_digit(_at(s, at)):
            continue
        if _LETTER.search(_at(s, at - 1) or " "):
            continue
        run = _DIGIT_RUN.search(s[at:at + 80]).group(0)
        if _DATE_A.search(run) or _DATE_B.search(run):
            continue
        digits = len(re.sub(r"[ -]", "", run))
        if 8 <= digits <= 20:
            push(at, at + len(run), "bank_account")
            continue
        first = re.match(r"[0-9]+", run).group(0)
        if 8 <= len(first) <= 20:
            push(at, at + len(first), "bank_account")


# ── driver ───────────────────────────────────────────────────────────────────

_DETECTORS = (_find_private_keys, _find_api_keys, _find_iban, _find_cnic, _find_bank_accounts, _find_cards, _find_cvv,
              _find_otp, _find_passwords)


def _scan_segment(seg: str, offset: int, out: list[list[Any]]) -> None:
    """Findings of one segment (text between existing placeholders), offset into the whole text."""
    def push(start: int, to: int, kind: str) -> None:
        if to > start:
            out.append([start + offset, to + offset, kind])

    for detect in _DETECTORS:
        detect(seg, push)


def _merge_spans(spans: list[list[Any]]) -> list[list[Any]]:
    spans.sort(key=lambda sp: (sp[0], -sp[1]))
    merged: list[list[Any]] = []
    for sp in spans:
        last = merged[-1] if merged else None
        if last and sp[0] < last[1]:
            last[1] = max(last[1], sp[1])
            if _rank(sp[2]) > _rank(last[2]):
                last[2] = sp[2]
        else:
            merged.append(list(sp))
    return merged


def _detect(text: str) -> list[list[Any]]:
    view = prepare(text)
    spans: list[list[Any]] = []
    cursor = 0
    for m in PLACEHOLDER.finditer(view):
        if m.start() > cursor:
            _scan_segment(view[cursor:m.start()], cursor, spans)
        cursor = m.end()
    if cursor < len(view):
        _scan_segment(view[cursor:], cursor, spans)
    return _merge_spans(spans)


def redact_secrets(value: Any) -> tuple[str, list[str]]:
    """(the text with every secret replaced by "[redacted <kind>]", the kinds found in order)."""
    if not isinstance(value, str) or not value:
        return "", []
    text = value
    added: list[tuple[int, str]] = []  # placeholders this call wrote: (at, kind)
    for _ in range(_MAX_ROUNDS):
        spans = _detect(text)
        if not spans:
            break
        out = ""
        last = 0
        shift = 0
        fresh: list[tuple[int, str]] = []
        k = 0
        added.sort(key=lambda item: item[0])
        moved: list[tuple[int, str]] = []
        for start, to, kind in spans:
            while k < len(added) and added[k][0] < start:
                moved.append((added[k][0] + shift, added[k][1]))
                k += 1
            mark = f"[redacted {kind}]"
            out += text[last:start]
            fresh.append((len(out), kind))
            out += mark
            shift += len(mark) - (to - start)
            last = to
        while k < len(added):
            moved.append((added[k][0] + shift, added[k][1]))
            k += 1
        out += text[last:]
        text = out
        added = moved + fresh
    added.sort(key=lambda item: item[0])
    return text, [kind for _at_, kind in added]


def has_secret(text: Any) -> bool:
    if not isinstance(text, str) or not text:
        return False
    return bool(redact_secrets(text)[1])

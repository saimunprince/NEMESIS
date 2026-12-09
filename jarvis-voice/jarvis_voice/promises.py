# Ported from the owner's ERIX repo (core/voice/promises.py).
"""Replies that said they would act, and then didn't.

The brain says "I'll read that file", "ekhoni dekhchi", "let me check that for you" — and calls no
tool. The turn ends, nothing happened, and the user has every reason to believe something did.
honesty.py catches the past tense ("I've saved it") with no tool behind it; this is the future /
present-continuous twin. (The idea is from Warden's intent-without-action breaker; no code from it.)

Four things are NOT promises, and getting them wrong turns a useful check into noise:
  * The past tense ("I opened it", "kore diyechi"): a claim about done work — honesty.py's job.
  * An offer or a question ("I can check that if you like", "dekhbo?"): asking is correct.
  * The far future ("I'll remind you tomorrow"): a schedule, and it usually DID call a tool.
  * A statement of state. Banglish marks the present continuous with -chi/-chchi, and the same
    ending carries two meanings: "ami dekhchi" (I am looking into it — a promise) and
    "ami dekhchi apni prochur news niye kaaj koren" (I notice that you … — an observation),
    "ami kichu context miss korchi" (a deficit), "text fallback model use korchi" (a state).
    Statives veto, exactly as the past tense and offers do.

Pure: text in, verdict out. What happens on a broken promise is agent.py's call
(`_retry_handed_back`: one engine note per turn asking the brain to act or say plainly it did not).
"""

from __future__ import annotations

import re

# Committing to act, NOW, in the first person. Kept literal and short.
_PROMISE = (
    # English
    r"\bi'?ll (?:go )?(?:check|look|read|open|run|start|do|fetch|get|find|"
    r"search|take|send|write|make|set|try)\b",
    r"\blet me (?:check|look|see|read|open|run|start|do|fetch|get|find|try)\b",
    r"\bi'?m (?:going to|about to|gonna) (?:check|look|read|open|run|start|do)\b",
    r"\bgive me a (?:second|moment|sec)\b",
    r"\bone (?:second|moment|sec)\b",
    r"\bon it\b",
    r"\bchecking (?:that|it|now)\b",
    r"\blooking (?:into|at) (?:that|it) now\b",
    # Banglish
    r"\bekhoni (?:dekhchi|korchi|kortechi|dekhi|kore dicchi)\b",
    r"\b(?:ami )?(?:dekhchi|korchi|kortechi|khujchi|porchi)\b",
    r"\bkore (?:dicchi|dei|dichchi)\b",
    r"\bek (?:second|minute|mins?)\b",
    r"\bdekhe (?:bolchi|nicchi)\b",
    r"\bkortechi\b",
    # Bangla script (JARVIS also answers in it): "দেখছি", "করছি", "খুঁজছি", "করে দিচ্ছি", "এক সেকেন্ড"
    r"(?:এখনই\s*)?(?:দেখছি|করছি|খুঁজছি|পড়ছি)",
    r"করে দিচ্ছি",
    r"এক (?:সেকেন্ড|মিনিট)",
)
# The straight apostrophe in the patterns also matches the curly one models often write.
_PROMISE_RE = re.compile("|".join(_PROMISE), re.I)

# Already done. A false claim here is a worse bug and a different one (honesty.py).
_PAST = (
    r"\bi (?:have |'ve )?(?:opened|read|ran|checked|sent|written|made|set|"
    r"found|fetched|started|done)\b",
    r"\b(?:kore|dekhe|pore|likhe|pathiye) (?:diyechi|felechi|niyechi|hoyeche)\b",
    r"\bhoye (?:geche|gelo)\b",
    r"\bdone\b",
    r"করে (?:দিয়েছি|ফেলেছি|নিয়েছি)|হয়ে (?:গেছে|গেল)",
)
_PAST_RE = re.compile("|".join(_PAST), re.I)

# Asking rather than committing. Permission-seeking is correct behaviour.
_OFFER = (
    r"\b(?:should|shall|do you want|want me to|chaile|cho)\b",
    # `\b` after a "?" only matches before a word character, so the question mark sits outside.
    r"\b(?:korbo|dekhbo|korbo ki|dekhbo ki)\s*\?",
    r"\bi can (?:check|look|read|open|run|do)\b",
    r"\bif you (?:want|like|prefer)\b",
    r"\bkorte (?:parbo|pari)\b",
    r"চাইলে|করব\s*\?|দেখব\s*\?|করতে পারি|করতে পারব",
)
_OFFER_RE = re.compile("|".join(_OFFER), re.I)

# Describing a state, not committing to an act: the veto keys on WHAT is being done.
_STATIVE = (
    r"\bdekhchi,?\s+(?:je\s+)?(?:apni|tumi|tui|apnar|tomar)\b",
    r"\b(?:miss|use|feel|need|want|expect|assume|believe|notice|sense|"
    r"observe|understand|remember|face|handle|prefer)\s+kor(?:chi|techi)\b",
    r"\bmone (?:hochche|hoy|hocche)\b",
    r"\bi'?m (?:using|missing|seeing|noticing|feeling|assuming)\b",
    r"\bi (?:notice|see) that\b",
    r"দেখছি,?\s+(?:যে\s+)?(?:আপনি|তুমি|তুই|আপনার|তোমার)|মনে হচ্ছে",
    r"(?:ব্যবহার|মিস|অনুভব|আশা|বুঝতে)\s*করছি",
)
_STATIVE_RE = re.compile("|".join(_STATIVE), re.I)


def promised(text: str) -> str:
    """The phrase committing to act now, or "" — which is the common answer.

    Order matters: an offer, a completed action or a statement of state wins over a promise.
    """
    t = " ".join(str(text or "").replace("’", "'").split())
    if not t:
        return ""
    if _OFFER_RE.search(t) or _PAST_RE.search(t) or _STATIVE_RE.search(t):
        return ""
    m = _PROMISE_RE.search(t)
    return m.group(0) if m else ""


def broke_a_promise(reply: str, tool_calls: int) -> str:
    """The unkept promise, or "".

    `tool_calls` is how many tools actually ran in the SAME turn. One is enough: which tool it
    was is deliberately not checked (a brain that says "let me look" and recalls a memory instead
    of reading a file has still acted).
    """
    if tool_calls > 0:
        return ""
    return promised(reply)


# The one engine note the brain gets after an unkept promise (agent.py `_retry_handed_back`).
NUDGE = (
    "[Engine note, not their words: you said you would act ({said!r}), but no tool ran this turn, so nothing "
    "happened. Do it now with the right tool. If you cannot, say plainly in one short line that you did not do it. "
    "If it truly needed no tool and your answer is already given, say nothing more. Do not repeat what you already said.]"
)

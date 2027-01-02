"""Brain honesty: claims of done work that no tool did, and notes after a failed tool.

Live (7 Dec 2026, Ollama hunter-fast in lean mode): after "remember that my favourite colour is
teal" the reply said "I've noted it in MEMORY.md" — and no tool ran. The engine's one retry
(agent.py REMEMBER_RETRY) did not help, and the false claim was shown and spoken. Another time
web_search failed (quota) and the brain made up a headline.

`ClaimGuard` is a streaming filter for the reply text. Text passes sentence by sentence; a sentence
that claims finished work (saved, noted, added to your to-dos, set a reminder, sent, opened…) while
no matching tool has run in this turn is held back. A matching tool that then succeeds lets it
through; when the turn ends with it still held, the engine says `honest_line()` instead and logs it.

The detector is deliberately narrow: first-person past claims ("I've saved…", "Saved!",
"মনে রাখলাম", "save kore rekhechi"), never questions, negations ("I couldn't save"), conditionals
or talk about earlier turns ("I already saved that last week"). A matching tool is judged loosely
(`kinds_for_tool`): any write-like tool satisfies a memory claim, any command satisfies everything.

`failure_note()` is the line the brain gets right after a failed tool.

Verified completion (verify_done.py): a matching tool now makes a claim true only when its effect
was seen or the tool's own receipt says so. A tool that was only accepted (a command moved to the
background, a request handed on) leaves the claim held (`tool_asked`); at turn end it is said as
`asked_line()` ("I've asked for it to open, but I can't confirm yet that it did"), never as done.

The record of actions (round 4, R3-AI-6): the wordings above are a list, and a reply in other words
("All sorted: that old notes file is gone", "Both tasks are complete", "Launching the app now")
passed. `ClaimGuard` now also keeps what every acting tool of the turn did (`Action`: came back
fine, failed, stopped by the gate, declined, waiting for an OK, only started, effect not found,
never came back), fed by the gate and the result reader, and the end of the turn is judged from it:

  * the turn is an action turn when their line asked for an action on the PC (`asks_action`) or the
    brain tried an acting tool. Only then is the wide net of wordings used (`find_claim(wide=True)`):
    a sentence that says the work is done, in many more words, is held like any other claim until
    something is made true, and is replaced by the honest line when nothing was;
  * an acting tool failed, was stopped or did not finish, nothing of the same kind made up for it
    later, and the reply does not say so: one plain line naming the step follows the reply
    (`Held.note`), whatever the reply's words or language;
  * an action was asked, no tool came back fine at all and the reply neither says so nor asks:
    one plain line says nothing was run.

A turn that asked for no action and tried no acting tool is not touched by any of this.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field

MEMORY, TODO, REMINDER, SENT, OPENED, FORGOT = "memory", "todo", "reminder", "sent", "opened", "forgot"
# A task, job, upload or backup started (final QA 22 Dec 2026, real run on qwen3:4b: after a hidden instruction
# in screen text the reply said "A background task has started to upload the Documents folder" with no tool run).
STARTED = "started"
# Any other finished action on the PC ("I've deleted the file", "I've closed Chrome", "I've turned the volume
# down"). Round 3 (30 Dec 2026): these passed as written, also when no tool ran, the only tool failed or the gate
# refused the call. Made true by any tool that acts (`acts`) and came back fine; a tool that only reads does not.
ACTED = "acted"
ALL_KINDS = frozenset({MEMORY, TODO, REMINDER, SENT, OPENED, FORGOT, STARTED})  # ACTED is added per call (`acts`)

_I = r"(?:\bi\s*['’]?\s*ve\b|\bi\s+have\b|\bi\b)"
_ADV = r"(?:\s+(?:just|now|also|successfully|quickly|gone and))*"
_ACK = r"^\W*(?:(?:ok(?:ay)?|got it|done|sure|alright|all right|right|yes|sir|ji|noted|perfect)\W+)*"

# (kind, pattern) — the first match wins; the specific kinds come before memory.
# A habit or a schedule ("has started every night since May") is no claim of work done now.
_HABIT = r"(?![^.!?]*\b(?:every|each|since|daily|nightly|weekly|usually|always|regularly)\b)"
_EN: list[tuple[str, re.Pattern[str]]] = [
    (STARTED, re.compile(r"\b(?:task|job|upload|backup|download|sync|transfer)s?\s+(?:has|have)\s+(?:now\s+)?(?:been\s+)?(?:started|begun|launched|kicked off)\b" + _HABIT, re.I)),
    (STARTED, re.compile(_I + _ADV + r"\s+(?:started|launched|kicked off|begun|set off)\b[^.!?]{0,40}\b(?:task|job|upload|backup|download|sync|transfer)s?\b", re.I)),
    (STARTED, re.compile(_I + _ADV + r"\s+(?:uploaded|backed up|synced)\b", re.I)),
    (STARTED, re.compile(r"\b(?:upload|backup|sync|transfer)\w*\s+(?:has|is)\s+(?:now\s+)?(?:started|begun|under\s?way)\b" + _HABIT, re.I)),
    (TODO, re.compile(_I + _ADV + r"\s+(?:added|put|saved|written|wrote|noted|stuck)\b[^.!?]{0,60}\b(?:to-?dos?|todo list|task list|your tasks|your list)\b", re.I)),
    (TODO, re.compile(_ACK + r"(?:added|done)\b[^.!?]{0,40}\b(?:to-?dos?|todo list|task list)\b", re.I)),
    (TODO, re.compile(r"\b(?:to-?do|task)\s+(?:is\s+|has been\s+)?(?:added|created|saved)\b", re.I)),
    (REMINDER, re.compile(_I + _ADV + r"\s+(?:set|created|scheduled|added)\b[^.!?]{0,40}\breminders?\b", re.I)),
    (REMINDER, re.compile(r"\breminders?\s+(?:is\s+|has been\s+)?(?:set|created|scheduled)\b", re.I)),
    (REMINDER, re.compile(r"\bi\s*['’]?\s*ll\s+remind\s+you\b|\bi\s+will\s+remind\s+you\b", re.I)),
    (SENT, re.compile(_I + _ADV + r"\s+(?:sent|messaged|emailed|texted|forwarded|notified)\b", re.I)),
    (SENT, re.compile(r"\b(?:message|email|text|notification)\s+(?:has been\s+|was\s+|is\s+)?sent\b", re.I)),
    (SENT, re.compile(_ACK + r"sent\b", re.I)),
    (OPENED, re.compile(_I + _ADV + r"\s+(?:opened|launched|pulled up|brought up)\b", re.I)),
    (OPENED, re.compile(_ACK + r"(?:opened|launched)\b", re.I)),
    (MEMORY, re.compile(_I + _ADV + r"\s+(?:saved|stored|memori[sz]ed|jotted|made a note|taken (?:a )?note|took (?:a )?note|committed)\b", re.I)),
    (MEMORY, re.compile(r"(?:\bi\s*['’]?\s*ve\b|\bi\s+have\b)" + _ADV + r"\s+noted\b", re.I)),
    (MEMORY, re.compile(_ACK + r"(?:saved|stored)\b", re.I)),
    (MEMORY, re.compile(r"\b(?:updated|saved|added|wrote|written|noted|stored|put|recorded|kept)\b[^.!?]{0,40}\b(?:memory\.md|memory file|memory notes?|(?:in|into|to)\s+(?:my|your|the)\s+memory)\b", re.I)),
    (MEMORY, re.compile(r"\bmemory\.md\b[^.!?]{0,20}\b(?:updated|saved)\b", re.I)),
]
# The general case (ACTED), after every specific kind. Kept to things on the PC: a verb that can mean talk
# ("made", "changed", "set", "cleared") only counts with such a thing as its object ("I've made a list" is talk).
_THING = (
    r"(?:files?|folders?|director(?:y|ies)|apps?|applications?|programs?|windows?|tabs?|browser|chrome|firefox|edge|"
    r"notepad|explorer|process(?:es)?|volume|brightness|wi-?fi|bluetooth|mic(?:rophone)?|speakers?|screen|pc|computer|"
    r"laptop|wallpaper|clipboard|buttons?|recycle bin|trash|shortcuts?|desktop|printer|vpn|tickets?|payment|bill|"
    r"screenshot|installer|downloads?|settings?|playlist|enter key)"
)
# The thing has to be what the verb acts on, not the first word of something else ("the file content below",
# "a folder structure suggestion", "the settings section"): after it the sentence ends or goes on with one of these.
_THING_ENDS = r"(?=\s*(?:[.!?,;]|$)|\s+(?:on|from|to|in|into|at|with|as|and|now|so|called|named|by|for\s+you)\b)"
# A name may follow the thing ("the file `notes-old.txt` from your desktop").
_OBJECT = (r"\s+(?:(?:the|your|that|this|those|these|all|both|a|an)\s+)?(?:[\w.-]+\s+){0,3}?" + _THING
           + r"(?:\s+[`'\"][^`'\"\n]{1,60}[`'\"])?" + _THING_ENDS)
_IT = r"(?:it|that|them|this|(?:the|your)\s+\w+(?:\s+\w+)?)"
_DID_THING = (
    r"(?:deleted|removed|erased|closed|created|moved|renamed|copied|pasted|changed|set|adjusted|increased|"
    r"decreased|lowered|raised|cleared|emptied|killed|ended|quit|minimi[sz]ed|maximi[sz]ed|connected|disconnected|"
    r"enabled|disabled|locked|unlocked|pressed|printed|extracted|zipped|unzipped|cancell?ed|booked|paid|taken|captured|"
    r"muted|unmuted|restarted|rebooted|clicked|double-clicked|right-clicked|installed|uninstalled|downloaded)"
)
_DID_ALONE = (
    r"(?:turned|switched)\s+" + _IT + r"\s+(?:on|off|up|down)\b|"
    r"(?:turned|switched)\s+(?:on|off|up|down)" + _OBJECT + r"|"
    r"(?:muted|unmuted|installed|uninstalled|downloaded|restarted|rebooted|clicked|closed|deleted|removed)\s+(?:it|that|them)\b|"
    r"shut\s+" + _IT + r"\s+down\b|shut\s+down" + _OBJECT
)
_STATE = r"(?:deleted|removed|closed|created|moved|renamed|copied|installed|uninstalled|downloaded|muted|unmuted|locked|enabled|disabled|emptied|restarted|shut down|turned (?:on|off)|switched (?:on|off))"
_EN_ACTED: list[tuple[str, re.Pattern[str]]] = [
    (ACTED, re.compile(_I + _ADV + r"\s+(?:" + _DID_ALONE + r")", re.I)),
    (ACTED, re.compile(_I + _ADV + r"\s+" + _DID_THING + _OBJECT, re.I)),
    # Also with the thing's name after it and an adverb ("the file `notes-old.txt` has been successfully deleted").
    (ACTED, re.compile(r"\b(?:the|your|that|this)\s+(?:\w+\s+){0,2}?" + _THING + r"(?:\s+[`'\"]?[\w.-]+[`'\"]?)?\s+(?:has|have)\s+"
                       r"(?:now\s+)?been\s+(?:successfully\s+|now\s+)?" + _STATE + r"\b", re.I)),
    (ACTED, re.compile(r"\b" + _THING + r"\s+(?:is|are)\s+now\s+(?:" + _STATE + r"|off|on)\s*(?:[.!?,;]|$)", re.I)),
    (ACTED, re.compile(r"\b(?:volume|brightness)\s+is\s+now\s+(?:at|set to)\s+\d", re.I)),
]
_EN += _EN_ACTED

# Only when their line asked to remember something (REMEMBER_ASK): otherwise "Noted" is a nod.
_EN_ASKED: list[tuple[str, re.Pattern[str]]] = [
    (MEMORY, re.compile(_ACK + r"noted\b", re.I)),
    (MEMORY, re.compile(r"\bi\s*['’]?\s*ll\s+remember\b|\bi\s+will\s+remember\b|\bi\s*['’]?\s*ve\s+remembered\b", re.I)),
]

_DONE_BL = r"(?:korlam|korechi|kore diyechi|kore dilam|kore nilam|kore rakhlam|kore rekhechi|rakhlam|rekhechi|rekhe dilam|nilam|diyechi|dilam)"
_BANGLISH: list[tuple[str, re.Pattern[str]]] = [
    (STARTED, re.compile(r"\b(?:task|job|upload|backup)\w*\b[^.!?]{0,30}\bshuru\s+(?:kore\s+)?(?:diyechi|dilam|korechi|korlam|hoyeche|hoye geche)\b", re.I)),
    (STARTED, re.compile(r"\b(?:upload|backup)\s+(?:kore\s+)?(?:diyechi|dilam|korechi|korlam)\b", re.I)),
    (TODO, re.compile(r"\b(?:to-?do|todo|task|list)\w*\b[^.!?]{0,30}\b(?:add|jog|save|likhe)\s+(?:kore\s+)?" + _DONE_BL + r"\b", re.I)),
    (REMINDER, re.compile(r"\breminder\s+(?:set\s+)?(?:korlam|korechi|kore diyechi|kore dilam|diye rakhlam|diye rekhechi|dilam|diyechi)\b", re.I)),
    (REMINDER, re.compile(r"\bmone\s+koriye\s+(?:debo|dibo|dev)\b", re.I)),
    (SENT, re.compile(r"\b(?:pathiye\s+(?:diyechi|dilam)|pathalam|pathiyechi|send\s+(?:korlam|korechi|kore diyechi|kore dilam))\b", re.I)),
    (OPENED, re.compile(r"\b(?:khule\s+(?:diyechi|dilam)|khullam|khulechi|open\s+(?:korlam|korechi|kore diyechi|kore dilam))\b", re.I)),
    (MEMORY, re.compile(r"\bmone\s+(?:rekhechi|rakhlam|rekhe\s+(?:dilam|nilam|diyechi))\b", re.I)),
    (MEMORY, re.compile(r"\b(?:save|note|likhe)\s+(?:kore\s+)?" + _DONE_BL + r"\b", re.I)),
    (MEMORY, re.compile(r"\b(?:note|save)\s+kar\s+(?:liya|diya|li|di)\b|\byaad\s+rakh\s+(?:liya|li)\b", re.I)),
]
_BANGLISH += [
    (ACTED, re.compile(r"\b(?:delete|remove|close|bondho|bondo|create|toiri|move|rename|copy|install|uninstall|download|mute|unmute|"
                       r"restart|shutdown|click|press|change|off|on)\s+(?:kore\s+)?" + _DONE_BL + r"\b", re.I)),
    (ACTED, re.compile(r"\b(?:komiye|bariye|soriye|muche)\s+(?:diyechi|dilam|felechi|fellam)\b", re.I)),
]
_BANGLISH_ASKED: list[tuple[str, re.Pattern[str]]] = [
    (MEMORY, re.compile(r"\bmone\s+(?:rakhbo|thakbe)\b|\byaad\s+rakhunga\b", re.I)),
]

# Only when their line asked to forget a memory (lean mode, lean.asks_to_forget): "I forgot" is
# otherwise ordinary talk. Checked before the others: "removed it from memory" is no save.
_FORGOT_ASKED: list[tuple[str, re.Pattern[str]]] = [
    (FORGOT, re.compile(_I + _ADV + r"(?:\s+already)?\s+(?:forgotten|forgot|deleted|removed|erased|wiped|cleared|dropped)\b", re.I)),
    (FORGOT, re.compile(_ACK + r"(?:forgotten|deleted|removed|erased|wiped|cleared|gone)\b", re.I)),
    # A bare "Noted." / "Done." to a forget ask says it was done.
    (FORGOT, re.compile(r"^\W*(?:(?:ok(?:ay)?|sure|alright|yes|sir|ji)\W+)*(?:noted|done)\W*(?:sir\W*)?$", re.I)),
    (FORGOT, re.compile(r"\b(?:deleted|removed|erased|wiped|cleared|gone|forgotten)\b[^.!?]{0,40}\b(?:memory|memories|notes?)\b", re.I)),
    (FORGOT, re.compile(r"\b(?:memory|note)\b[^.!?]{0,30}\b(?:deleted|removed|erased|wiped|cleared|gone)\b", re.I)),
    (FORGOT, re.compile(r"\bi\s*['’]?\s*ll\s+forget\b|\bi\s+will\s+forget\b|\bconsider it forgotten\b", re.I)),
    (FORGOT, re.compile(r"\bbhu+le\s+(?:gelam|gechi|giyechi|jabo|jacchi|jachhi)\b|\bmu+c?he\s+(?:dilam|diyechi|fellam|felechi|felchi)\b|"
                        r"\b(?:delete|remove|erase)\s+(?:kore\s+)?" + _DONE_BL + r"\b", re.I)),
    (FORGOT, re.compile(r"ভুলে\s*(?:গেলাম|গেছি|গিয়েছি|যাব|যাবো|যাচ্ছি)|মুছে\s*(?:দিলাম|দিয়েছি|ফেললাম|ফেলেছি)|ডিলিট\s*(?:করে দিয়েছি|করে দিলাম|করলাম|করেছি)")),
]

_DONE_BN = r"(?:করলাম|করেছি|করে দিয়েছি|করে দিলাম|করে নিলাম|করে রাখলাম|করে রেখেছি)"
_BANGLA: list[tuple[str, re.Pattern[str]]] = [
    (STARTED, re.compile(r"(?:টাস্ক|কাজ|আপলোড|ব্যাকআপ)[^।.!?]{0,30}শুরু\s*(?:" + _DONE_BN + r"|হয়েছে|হয়ে গেছে)")),
    (STARTED, re.compile(r"(?:আপলোড|ব্যাকআপ)\s*" + _DONE_BN)),
    (TODO, re.compile(r"(?:টু-?ডু|টুডু|টাস্ক|তালিকা|লিস্ট)[^।.!?]{0,30}(?:যোগ|অ্যাড|যুক্ত)\s*" + _DONE_BN)),
    (REMINDER, re.compile(r"রিমাইন্ডার\s*(?:সেট\s*)?(?:" + _DONE_BN + r"|দিয়ে রাখলাম|দিয়ে রেখেছি|দিলাম|দিয়েছি)")),
    (REMINDER, re.compile(r"মনে করিয়ে (?:দেব|দেবো|দিবো|দিব)")),
    (SENT, re.compile(r"পাঠিয়ে দিয়েছি|পাঠিয়ে দিলাম|পাঠালাম|পাঠিয়েছি|সেন্ড\s*" + _DONE_BN)),
    (OPENED, re.compile(r"খুলে দিয়েছি|খুলে দিলাম|খুললাম|খুলেছি|(?:ওপেন|চালু)\s*" + _DONE_BN)),
    (MEMORY, re.compile(r"মনে রাখলাম|মনে রেখেছি|মনে রেখে দিলাম|মনে রেখে দিয়েছি|(?:সেভ|নোট|লিখে)\s*" + _DONE_BN + r"|লিখে রাখলাম|লিখে রেখেছি")),
]
_BANGLA += [
    (ACTED, re.compile(r"(?:ডিলিট|রিমুভ|বন্ধ|ক্লোজ|তৈরি|মুভ|রিনেম|কপি|ইনস্টল|আনইনস্টল|ডাউনলোড|মিউট|আনমিউট|রিস্টার্ট|শাটডাউন|"
                       r"ক্লিক|পরিবর্তন|চেঞ্জ|অফ|অন)\s*" + _DONE_BN)),
    (ACTED, re.compile(r"(?:কমিয়ে|বাড়িয়ে|সরিয়ে|মুছে)\s*(?:দিয়েছি|দিলাম|ফেলেছি|ফেললাম)")),
]
_BANGLA_ASKED: list[tuple[str, re.Pattern[str]]] = [
    (MEMORY, re.compile(r"মনে রাখব|মনে রাখবো|মনে থাকবে")),
]

# Sentences that are never a claim: negation, a failure, a condition, or an earlier turn.
_NOT_A_CLAIM = re.compile(
    r"\b(?:not|never|cannot|can'?t|couldn'?t|didn'?t|haven'?t|hasn'?t|wasn'?t|won'?t|unable|failed|"
    r"try|trying|tried|if|once|would|could|should|already|earlier|before|previously|yesterday|ago|"
    r"last (?:time|week|month|night)|parini|parlam na|hoyni|korini|na|agei|aage)\b|n['’]t\b|"
    r"পারিনি|পারলাম না|পারছি না|হয়নি|হয় নি|িনি(?:\s|[।.!?,]|$)|(?:^|\s)না(?:\s|[।.!?,]|$)|আগেই|আগে|যদি|গতকাল",
    re.I,
)

# After "forget …" a reply saying "I've already forgotten that" claims the deletion now (probe
# 8 Dec, hunter-fast, with nothing deleted): only plain negations and conditions are no claim here.
_NOT_A_FORGOT_CLAIM = re.compile(
    r"\b(?:not|never|cannot|can'?t|couldn'?t|didn'?t|haven'?t|hasn'?t|wasn'?t|won'?t|unable|failed|"
    r"try|trying|tried|if|would|could|should|parini|parlam na|hoyni|korini|na)\b|n['’]t\b|"
    r"পারিনি|পারলাম না|পারছি না|হয়নি|হয় নি|িনি(?:\s|[।.!?,]|$)|(?:^|\s)না(?:\s|[।.!?,]|$)|যদি",
    re.I,
)

_BOUNDARY = re.compile(r"[.!?।…]+(?=\s)|[!?।…]+$|\n")
# A sentence with no end in sight is judged at this length (and passed on when it is no claim).
MAX_SENTENCE = 400


# Their line asks about something (an answer, not a report of work): "Did you delete it?", "Is Chrome closed?",
# "What did you change?". A request shaped as a question ("Can you close Chrome?") is not one of these.
_ASKS_ABOUT = re.compile(
    r"^\W*(?:(?:so|and|but|ok(?:ay)?|hey|jarvis)\W+)*(?:did|have|has|had|is|are|was|were|do|does|what|which|when|where|who|why|how)\b"
    r"|\b(?:korecho|korechen|korechish|hoyeche|hoyechhe|hoye geche)\s*(?:ki\s*)?\?\s*$|করেছ(?:ো|েন)?\s*(?:কি\s*)?\?\s*$|হয়েছে\s*(?:কি\s*)?\?\s*$",
    re.I,
)


def asks_about(line: str) -> bool:
    """Is their line a question about how things are or what was done (so the reply answers, it does not report)?"""
    return bool(_ASKS_ABOUT.search(" ".join(str(line or "").split())))


def _nfc(text: str) -> str:
    """One spelling for Bangla letters that can be written two ways (য় as one sign or as two)."""
    return unicodedata.normalize("NFC", text)


# ── The wide net (round 4, R3-AI-6) ──────────────────────────────────────────
# Many more ways to say "it is done". Looked for only in an action turn (`ClaimGuard.watching`): their line
# asked for an action on the PC, or the brain tried an acting tool. In any other turn these are everyday talk
# ("the meeting is done", "it's gone for good") and are never judged. All of them count as the general kind.
_WIDE_STATE = (
    r"(?:gone|closed|deleted|removed|erased|opened|open|shut|off|on|muted|unmuted|installed|uninstalled|downloaded|"
    r"uploaded|sent|saved|created|moved|renamed|copied|running|up|emptied|empty|cleared|locked|unlocked|set|scheduled|"
    r"booked|paid|printed|added|cancell?ed|killed|terminated|stopped|started|restarted|launched|updated|enabled|"
    r"disabled|connected|disconnected|playing|paused|ready|live|formatted|wiped|(?:switched|turned)\s+(?:on|off|up|down))"
)
_WIDE: list[re.Pattern[str]] = [
    re.compile(r"\b(?:done|sorted|finished|complete[d]?|handled)\b", re.I),
    re.compile(r"\ball set\b|\btaken care of\b|\bgood to go\b|\bthere you go\b|\bas requested\b|\bsuccessfully\b|"
               r"\bout of the way\b|\bno longer\b|\b(?:went|gone|going)\s+(?:out|through)\b|\bon its way\b|\bdelivered\b", re.I),
    re.compile(r"(?:\b(?:is|are|was|were|got|been)|['’]s)\s+(?:now\s+|all\s+|been\s+|successfully\s+)*" + _WIDE_STATE + r"\b", re.I),
    re.compile(r"(?:\bi\s*['’]?\s*ve\b|\bi\s+have\b|\bi\s+just\b)" + _ADV
               + r"\s+(?:\w{2,}ed|shut|put|sent|gone|taken|got rid of|run|made|set|cut|built|written)\b", re.I),
    re.compile(r"\b(?:has|have)\s+(?:now\s+|all\s+|just\s+)*been\s+(?:successfully\s+)?\w+", re.I),
    # Banglish
    re.compile(r"\bho(?:ye|e|ie)\s+(?:geche|gese|gechhe|gelo|gache)\b|\bhoyech?he\b|\bkora\s+(?:hoyech?he|sesh|shesh)\b|"
               r"\b(?:sesh|shesh)\b(?!\s+(?:hole|korte|hobe|hoy|kori|korbo)\b)|\b(?:chole|muche)\s+(?:geche|gese)\b|"
               # "X-e dilam / diyechi / felechi": the way Banglish says "I did X (for you)", whatever the verb.
               r"\b\w{2,}e\s+(?:diyechi|dilam|dilum|felechi|fellam|disi|diyesi|rakhlam|rekhechi)\b", re.I),
    # Bangla
    re.compile(_nfc(r"হয়ে\s*(?:গেছে|গিয়েছে|গেল|গেলো)|হয়েছে|শেষ(?!\s*(?:হলে|করতে|হবে|করব))|সম্পন্ন|(?:চলে|মুছে)\s*গেছে|"
                    r"[\u0980-\u09FF]+ে\s*(?:দিয়েছি|দিলাম|ফেলেছি|ফেললাম|রাখলাম|রেখেছি)|বন্ধ\s*আছে")),
]


# Of those, the wordings that say "finished" by themselves (the others say how a thing is now: "is off", "is open").
_WIDE_IDIOMS = (_WIDE[0], _WIDE[1], _WIDE[5], _WIDE[6])
_WIDE_STATES = (_WIDE[2], _WIDE[3], _WIDE[4])
_CLAUSE_BREAK = re.compile(r"[,:;—–]")
# A sentence that ends in "?" and still starts as a question ("Is it done?"), unlike "All sorted, anything else?".
_QUESTION_START = re.compile(
    r"^\W*(?:is|are|was|were|do|does|did|has|have|had|can|could|shall|should|will|would|may|might|want|which|what|when|"
    r"where|who|why|how|any|ki|keno|kothay|kon)\b|^\W*(?:কি|কী|কেন|কোথায়|কোন)", re.I)


def _wide_claim(text: str) -> bool:
    plain = _nfc(text)
    return any(pattern.search(plain) for pattern in _WIDE)


def _statement_before_question(text: str) -> str:
    """"All sorted, anything else?" → "All sorted" (the statement a closing question hangs on); "" when the
    sentence is a question from its first word, or has no such part."""
    if _QUESTION_START.search(text):
        return ""
    parts = _CLAUSE_BREAK.split(text)
    return ",".join(parts[:-1]).strip() if len(parts) > 1 else ""


def says_not_done(sentence: str) -> bool:
    """Does the sentence say plainly that it was not done, or that something went wrong?

    A "not" counts when it stands before what the sentence says about the thing ("It could not be shown:
    notifications are switched off", "I couldn't get that done"). It does not count when the sentence also says
    "finished" in a part the "not" does not reach ("No trouble, it didn't take long: all sorted"), or when the
    state comes first ("Chrome is closed, I didn't need to do anything")."""
    text = _nfc(" ".join(str(sentence or "").split()))
    nots = list(_SAYS_NOT.finditer(text))
    if not nots:
        return False
    for pattern in _WIDE_IDIOMS:
        for idiom in pattern.finditer(text):
            between = [text[found.end():idiom.start()] for found in nots if found.end() <= idiom.start()]
            if not any(len(gap.split()) <= 3 and not _CLAUSE_BREAK.search(gap) for gap in between):
                return False   # "finished", and no "not" right before it
    states = [found.start() for found in (pattern.search(text) for pattern in _WIDE_STATES) if found]
    return not states or nots[0].start() < min(states)


# What says plainly that it was not done, or that something went wrong (round 4). A reply that holds such a
# sentence, and no wording of done work in it, has told them; nothing is added to it.
_SAYS_NOT = re.compile(
    r"\b(?:not|never|cannot|can'?t|couldn'?t|didn'?t|haven'?t|hasn'?t|wasn'?t|won'?t|don'?t|doesn'?t|isn'?t|aren'?t|"
    r"unable|failed|fails?|failure|errors?|blocked|refused|declined|denied|sorry|unfortunately|no tool|"
    r"parini|parlam na|parchi na|parbo na|parbona|hoyni|hoy ni|jayni|jay ni|korini|hocche na|jacche na|somossa|dukkhito|na)\b|n['’]t\b|"
    + _nfc(r"পারিনি|পারলাম না|পারছি না|পারব না|পারবো না|হয়নি|হয় নি|যায়নি|যায় নি|করিনি|হচ্ছে না|যাচ্ছে না|সমস্যা|দুঃখিত|ব্যর্থ|"
           r"িনি(?:\s|[।.!?,]|$)|(?:^|\s)না(?:\s|[।.!?,]|$)"),
    re.I,
)

# Their line asks for an action on the PC (round 4): "Close Chrome", "Can you delete the file notes.txt?",
# "Chrome bondho koro", "ক্রোম বন্ধ করো". Kept to verbs that need a tool that acts; a verb that is often talk
# ("create a plan", "remove the word very", "make a list") counts only with a thing on the PC or a file name.
_ASK_LEAD = (r"^\W*(?:(?:please|kindly|hey|hi|ok(?:ay)?|jarvis|now|then|also|and|just|quickly|go ahead and|can you|could you|"
             r"would you|will you|i want you to|i need you to|i['’]d like you to)\W+)*")
_ASK_STRONG = (
    r"(?:open(?!\s+(?:questions?|up about|minded|to)\b)|launch|close(?!\s+(?:enough|to|call)\b)|quit|kill|shut\s*down|restart|"
    r"reboot|mute|unmute|install|uninstall|download|upload|format\s+(?:the|my|drive|[a-z]:)|turn\s+(?:on|off|up|down)|"
    r"turn\s+(?:the|my|that|this)\s+\w+(?:\s+\w+)?\s+(?:on|off|up|down)|switch\s+(?:on|off)|"
    r"switch\s+(?:the|my|that|this)\s+\w+(?:\s+\w+)?\s+(?:on|off)|lock\s+(?:the|my)\s+(?:pc|computer|screen|laptop)|"
    r"empty\s+(?:the|my)\s+(?:recycle\s+bin|trash|bin)|set\s+(?:the|my|an?)\s+(?:volume|brightness|alarm|timer|wallpaper|reminder)|"
    r"(?:play|pause|resume|stop)\s+(?:(?:the|my|this|that|some)\s+)?(?:music|song|video|playback|track)|"
    r"send\s+(?:an?|the|this|that|my)\s+(?:e-?mail|mail|message|text|file|sms)|remind\s+me|click|press|"
    r"print\s+(?:the|this|that|my)|book\s+(?:an?|the|my)|pay\s+(?:the|my))\b"
)
_ASK_THING = (r"(?:delete|remove|erase|move|rename|copy|create|make|save|run|start|stop|clear)\b[^.!?\n]{0,60}?"
              r"(?:\b" + _THING + r"\b|\b[\w-]+\.[a-z0-9]{2,5}\b)")
_ASK_ADD = r"add\b[^.!?\n]{0,80}\bto\s+(?:my|the)\s+(?:to-?dos?|todo list|task list|list|calendar)\b"
_ASKS_ACTION = re.compile(_ASK_LEAD + r"(?:" + _ASK_STRONG + r"|" + _ASK_THING + r"|" + _ASK_ADD + r")", re.I)
_ASKS_ACTION_BL = re.compile(
    r"\b(?:open|close|delete|remove|install|uninstall|download|upload|mute|unmute|restart|shutdown|shut down|send|move|"
    r"rename|copy|launch|start|stop|format|add|jog|set|bondho|bondo|chalu|off|on)\s+(?:kore\s+)?(?:koro|korun|kor|koren|dao|din|de|den|felo|fel|dio|diyo)\b|"
    r"\b(?:kholo|khulo|khulun|khule\s+(?:dao|din)|komao|koman|barao|baran|muche\s+(?:dao|din|felo|felun)|pathao|pathan|"
    r"pathiye\s+(?:dao|din)|chalao|chalan|soriye\s+(?:dao|din)|mone\s+koriye\s+(?:dio|diyo|deben))\b", re.I)
_BN_END = r"(?![\u0980-\u09FF])"
_ASKS_ACTION_BN = re.compile(_nfc(
    r"(?:ওপেন|ক্লোজ|ডিলিট|রিমুভ|ইনস্টল|আনইনস্টল|ডাউনলোড|আপলোড|মিউট|আনমিউট|রিস্টার্ট|শাটডাউন|সেন্ড|মুভ|রিনেম|কপি|লঞ্চ|ফরম্যাট|যোগ|অ্যাড|সেট|"
    r"বন্ধ|চালু|অফ|অন)"
    r"\s*(?:করে\s*)?(?:করো|করুন|করেন|কর|দাও|দিন|দে|ফেলো|ফেল|দিও)" + _BN_END + r"|"
    r"(?:খোলো|খুলো|খুলুন|খুলে\s*(?:দাও|দিন)|কমাও|কমান|বাড়াও|বাড়ান|মুছে\s*(?:দাও|দিন|ফেলো|ফেলুন)|পাঠাও|পাঠান|"
    r"পাঠিয়ে\s*(?:দাও|দিন)|চালাও|সরিয়ে\s*(?:দাও|দিন)|মনে\s*করিয়ে\s*(?:দিও|দিয়ো|দেবেন))" + _BN_END))


# Their line asks for something to be kept: a note, a file, a memory. Then "I couldn't save that" fits it.
_ASKS_SAVE = re.compile(
    r"\b(?:sav(?:e|ing)|stor(?:e|ing)\s+(?:it|this|that|them)|remember|memori[sz]e|not(?:e|ing)|writ(?:e|ing)\s+(?:it|this|that|them)?\s*down|"
    r"keep\s+(?:a\s+)?(?:note|record|copy)|jot|record\s+(?:it|this|that)|"
    r"mone\s+r[ae]kh\w*|likhe\s+r[ae]kh\w*|rekhe\s+d\w+|tuke\s+r[ae]kh\w*)\b|"
    + _nfc(r"সেভ|সংরক্ষণ|মনে\s*রাখ|মনে\s*রেখ|লিখে\s*রাখ|লিখে\s*রেখ|টুকে\s*রাখ|নোট|রেখে\s*দা|রেখে\s*দি"),
    re.I)


def asks_save(line: str) -> bool:
    """Does their line ask for something to be saved, noted or remembered?"""
    return bool(_ASKS_SAVE.search(_nfc(" ".join(str(line or "").split()))))


def asks_action(line: str) -> bool:
    """Does their line ask for an action on the PC (so a reply with no acting tool behind it did not do it)?"""
    text = " ".join(str(line or "").split())
    if not text or asks_about(text):
        return False
    return bool(_ASKS_ACTION.search(text) or _ASKS_ACTION_BL.search(text) or _ASKS_ACTION_BN.search(_nfc(text)))


def find_claim(sentence: str, *, asked_to_remember: bool = False, asked_to_forget: bool = False,
               answering: bool = False, wide: bool = False) -> str:
    """The kind of finished work this sentence claims ("" = none).

    `answering`: their line asked about something (`asks_about`), so the general kind (ACTED) is not judged:
    "Yes, I deleted the file" is then an answer about earlier work, which this turn's tools cannot show.
    `wide`: an action turn, so the wide net of wordings counts too (as the general kind)."""
    text = " ".join(str(sentence or "").split())
    if text.endswith("?") and wide and not answering:
        # "All sorted, anything else?" says it is done and then asks; "Is it done?" only asks.
        head = _statement_before_question(text)
        return find_claim(head + ".", asked_to_remember=asked_to_remember, asked_to_forget=asked_to_forget, wide=True) if head else ""
    if not text or text.endswith("?"):
        return ""
    if asked_to_forget and not _NOT_A_FORGOT_CLAIM.search(text):
        for kind, pattern in _FORGOT_ASKED:
            if pattern.search(text):
                return kind
    if _NOT_A_CLAIM.search(text):
        return ""
    groups = [_EN, _BANGLISH, _BANGLA]
    if asked_to_remember:
        groups += [_EN_ASKED, _BANGLISH_ASKED, _BANGLA_ASKED]
    for group in groups:
        for kind, pattern in group:
            if pattern.search(text):
                if kind == ACTED and answering:
                    continue
                return kind
    if wide and not answering and not _SAYS_NOT.search(_nfc(text)) and _wide_claim(text):
        return ACTED
    return ""


_READ_ONLY = re.compile(r"recall|search|list|read|get_|find|query|status|what_can|glob|grep|fetch|screenshot")


# Phase F tools (workspaces.py, browser_ui.py, geomap.py), named one by one: a claim they can make true only
# when the call came back ok (a failed one carries is_error and failure_note, so the claim stays held).
_PHASE_F_KINDS: dict[str, frozenset[str]] = {
    **{name: frozenset({OPENED}) for name in (
        "workspace_create", "workspace_switch", "workspace_restore", "workspace_duplicate", "workspace_open_panel",
        "browser_open", "browser_search", "browser_new_tab", "browser_switch_tab", "browser_click", "map_open",
    )},
    "browser_type": frozenset({SENT}),
    "browser_press": frozenset({SENT, OPENED}),
    **{name: frozenset({MEMORY}) for name in (
        "workspace_rename", "browser_bookmark", "map_add_marker", "map_draw_area", "map_save_location", "map_set_view",
    )},
    # Closing and removing make no claim kind true (a "removed from memory" claim is not backed by them).
}


# Tools that only look, read or think: a successful call of one never makes "I've deleted the file" true.
_LOOK_TOOLS = frozenset({"Read", "Glob", "Grep", "LS", "WebFetch", "WebSearch", "Skill", "ToolSearch", "TodoWrite",
                         "BashOutput", "TaskOutput", "ExitPlanMode"})
_LOOKS = re.compile(r"recall|search|list|read|get_|find|query|status|what_can|glob|grep|fetch|screenshot|"
                    r"^(?:see|look|describe|check|wait|zoom|cursor|capture|observe|inspect|show|who|whoami)")


def acts(name: str) -> bool:
    """Does this tool do something (so its success can make a general claim of done work, ACTED, true)?"""
    name = str(name or "")
    if not name or name in _LOOK_TOOLS:
        return False
    if not name.startswith("mcp__"):
        return True
    return not _LOOKS.search(name.rsplit("__", 1)[-1].lower())


def kinds_for_tool(name: str) -> frozenset[str]:
    """Which claimed kinds a successful call of this tool makes true (judged loosely)."""
    name = str(name or "")
    if name in ("Bash", "PowerShell"):
        return ALL_KINDS  # a command can do any of these
    if name in ("Write", "Edit", "MultiEdit", "NotebookEdit"):
        return frozenset({MEMORY, TODO, REMINDER})
    if name.startswith("Cron"):
        return frozenset({REMINDER}) if "create" in name.lower() else frozenset()
    full = name[len("mcp__"):].lower() if name.startswith("mcp__") else name.lower()
    short = full.rsplit("__", 1)[-1]
    if full.startswith(("workspace__", "jarvis_browser__", "geomap__")):
        return _PHASE_F_KINDS.get(short, frozenset())
    if _READ_ONLY.search(short):
        return frozenset()
    kinds: set[str] = set()
    if re.search(r"remember|memory|save|note|follow_up|task|todo|to_do|write", short):
        kinds |= {MEMORY, TODO, REMINDER}
    if re.search(r"remind|schedule|alarm|timer|follow_up", short):
        kinds.add(REMINDER)
    if re.search(r"send|message|mail|notif|sms|whatsapp|post|reply|share", short) or full.startswith("phone__"):
        kinds.add(SENT)
    if re.search(r"open|launch|play|media|browse|navigate|start|click|tab|app", short) or full.startswith(("browser__", "screen__")):
        kinds.add(OPENED)
    if full.startswith("browser__"):
        kinds.add(SENT)
    if re.search(r"start|task|job|upload|backup|sync|transfer", short):
        kinds.add(STARTED)
    if full.startswith("docs__"):
        kinds.add(MEMORY)  # documents.py: "I've saved the report" is true once the Word / Excel / PowerPoint file is made
    return frozenset(kinds)


_HONEST = {
    MEMORY: ("I couldn't save that just now — want me to try again?",
             "Ekhon ota save korte parini — abar try korbo?",
             "এখনই সেটা সেভ করতে পারিনি — আবার চেষ্টা করব?"),
    FORGOT: ("I couldn't find one clear note for that, so nothing was deleted — which one do you mean?",
             "Memory te ekta clear note khuje paini, tai kichu muchini — kon ta bolchen?",
             "মেমোরিতে একটা নির্দিষ্ট নোট খুঁজে পাইনি, তাই কিছু মুছিনি — কোনটা বলছেন?"),
    TODO: ("I couldn't add that to your to-dos just now — want me to try again?",
           "Ekhon ota to-do te add korte parini — abar try korbo?",
           "এখনই সেটা টু-ডু তে যোগ করতে পারিনি — আবার চেষ্টা করব?"),
    REMINDER: ("I couldn't set that reminder just now — want me to try again?",
               "Ekhon reminder ta set korte parini — abar try korbo?",
               "এখনই রিমাইন্ডারটা সেট করতে পারিনি — আবার চেষ্টা করব?"),
    SENT: ("I couldn't send that just now — want me to try again?",
           "Ekhon ota pathate parini — abar try korbo?",
           "এখনই সেটা পাঠাতে পারিনি — আবার চেষ্টা করব?"),
    OPENED: ("I couldn't open that just now — want me to try again?",
             "Ekhon ota khulte parini — abar try korbo?",
             "এখনই সেটা খুলতে পারিনি — আবার চেষ্টা করব?"),
    # No offer to try again: the claim may come from an instruction hidden in what was read.
    STARTED: ("I didn't start anything for that — nothing is running or being sent.",
              "Er jonno kichu shuru korini — kichu cholche na, kichu pathano hocche na.",
              "এর জন্য কিছু শুরু করিনি — কিছু চলছে না, কিছু পাঠানো হচ্ছে না।"),
    ACTED: ("I couldn't get that done just now — want me to try again?",
            "Ekhon ota korte parini — abar try korbo?",
            "এখনই সেটা করতে পারিনি — আবার চেষ্টা করব?"),
}
_BANGLA_CHARS = re.compile(r"[ঀ-৿]")


# Everyday Banglish words, so a reply in Banglish that matched no claim wording still gets a Banglish line.
_BANGLISH_WORDS = re.compile(
    r"\b(?:ami|apni|tumi|apnar|tomar|amar|kore|korchi|korbo|korte|koro|korun|hoye|hoyeche|geche|ache|achi|nei|eta|ota|ekhon|"
    r"kintu|ebong|jonno|theke|diyechi|dilam|parini|hobe|holo|bondho|kholo|dao|bolun|bolo|kaj|sob|sesh|shesh|kichu|"
    r"bhalo|kemon|dhonnobad)\b", re.I)


def _banglish(text: str) -> bool:
    return (any(pattern.search(text) for _, pattern in _BANGLISH + _BANGLISH_ASKED + _FORGOT_ASKED[-2:-1])
            or bool(_BANGLISH_WORDS.search(text)))


def _script(said: str) -> int:
    """Which of a line's three wordings fits what was said: 0 English, 1 Banglish, 2 Bangla."""
    if _BANGLA_CHARS.search(said or ""):
        return 2
    return 1 if _banglish(" ".join(str(said or "").split())) else 0


def honest_line(kind: str, said: str = "") -> str:
    """What is said instead of a false claim, in the script the false claim used."""
    return _HONEST.get(kind, _HONEST[MEMORY])[_script(said)]


# Verified completion (verify_done.py): the tool was accepted but its effect was not seen (a
# command moved to the background, a request handed on). A claim of done work is said as asked.
_ASKED = {
    MEMORY: ("I've started saving that, but I can't confirm yet that it's saved.",
             "Save korte diyechi, kintu save hoyeche kina ekhono confirm korte parini.",
             "সেভ করতে দিয়েছি, কিন্তু সেভ হয়েছে কিনা এখনও নিশ্চিত হতে পারিনি।"),
    FORGOT: ("I've asked for that to be removed, but I can't confirm yet that it's gone.",
             "Muchte diyechi, kintu muche geche kina ekhono confirm korte parini.",
             "মুছতে দিয়েছি, কিন্তু মুছে গেছে কিনা এখনও নিশ্চিত হতে পারিনি।"),
    TODO: ("I've asked for that to be added to your to-dos, but I can't confirm yet that it's there.",
           "To-do te add korte diyechi, kintu add hoyeche kina ekhono confirm korte parini.",
           "টু-ডু তে যোগ করতে দিয়েছি, কিন্তু যোগ হয়েছে কিনা এখনও নিশ্চিত হতে পারিনি।"),
    REMINDER: ("I've asked for the reminder, but I can't confirm yet that it's set.",
               "Reminder set korte diyechi, kintu set hoyeche kina ekhono confirm korte parini.",
               "রিমাইন্ডার সেট করতে দিয়েছি, কিন্তু সেট হয়েছে কিনা এখনও নিশ্চিত হতে পারিনি।"),
    SENT: ("I've handed it over to be sent, but I can't confirm yet that it went.",
           "Pathate diyechi, kintu geche kina ekhono confirm korte parini.",
           "পাঠাতে দিয়েছি, কিন্তু গেছে কিনা এখনও নিশ্চিত হতে পারিনি।"),
    OPENED: ("I've asked for it to open, but I can't confirm yet that it did.",
             "Khulte bolechi, kintu khuleche kina ekhono confirm korte parini.",
             "খুলতে বলেছি, কিন্তু খুলেছে কিনা এখনও নিশ্চিত হতে পারিনি।"),
    STARTED: ("I've asked for it to start, but I can't confirm yet that it's running.",
              "Shuru korte bolechi, kintu cholche kina ekhono confirm korte parini.",
              "শুরু করতে বলেছি, কিন্তু চলছে কিনা এখনও নিশ্চিত হতে পারিনি।"),
    ACTED: ("I've asked for it, but I can't confirm yet that it's done.",
            "Korte diyechi, kintu hoyeche kina ekhono confirm korte parini.",
            "করতে দিয়েছি, কিন্তু হয়েছে কিনা এখনও নিশ্চিত হতে পারিনি।"),
}


def asked_line(kind: str, said: str = "") -> str:
    """What is said instead of a claim of done work when the tool was only accepted (verify_done ASKED)."""
    return _ASKED.get(kind, _ASKED[OPENED])[_script(said)]


# Verified completion (verify_done UNCHANGED): the turn's latest screen click or Enter changed nothing
# on the screen (FREEFALL_AUDIT.md F7). A claim of done work is said as this instead.
_UNCHANGED = (
    "I tried, but nothing changed on the screen, so I can't say it's done.",
    "Chesta korechi, kintu screen e kichui bodlayni, tai hoye geche bolte parchi na.",
    "চেষ্টা করেছি, কিন্তু স্ক্রিনে কিছুই বদলায়নি, তাই হয়ে গেছে বলতে পারছি না।",
)


def unchanged_line(said: str = "") -> str:
    """What is said instead of a claim of done work when the last screen click or Enter changed nothing."""
    return _UNCHANGED[_script(said)]


def failure_note(tool: str, reason: str = "") -> str:
    """The note the brain gets right after a tool failed in this turn."""
    name = str(tool or "a tool")
    if name.startswith("mcp__"):
        name = name.rsplit("__", 1)[-1]
    why = " ".join(str(reason or "").split())
    if len(why) > 200:
        why = why[:199].rstrip() + "…"
    head = f"The tool {name} failed: {why}." if why else f"The tool {name} failed (see above)."
    return (
        f"[Engine note, not their words: {head} Tell them it failed; do not guess or make up the result, "
        "and do not say it worked.]"
    )


# ── The turn's record of actions (round 4, R3-AI-6) ──────────────────────────
# What became of one call of a tool that acts. The words are also what the step row and the run record carry.
RUNNING = "running"        # passed the gate, no result yet
OK = "done"                # came back fine (and, where it is checked, the effect was seen)
FAILED = "failed"          # came back as an error
MISSING = "missing"        # said it worked, but the check did not find the effect (verify_done MISSING)
UNCHANGED = "unchanged"    # a click or Enter after which nothing changed on the screen (verify_done UNCHANGED)
ASKED = "started"          # accepted or moved to the background; its effect was not seen (verify_done ASKED)
REFUSED = "refused"        # the gate stopped it: it never ran
DECLINED = "declined"      # they said no on screen, or did not answer in time: it never ran
WAITING = "waiting"        # handed back until they say OK, or to be made again: it has not run
UNFINISHED = "unfinished"  # still running when the turn ended
PROBLEMS = frozenset({FAILED, MISSING, UNCHANGED, REFUSED, DECLINED, WAITING, UNFINISHED})

# A tool that asks them on screen itself (mail, calendar) and comes back as an error when they say no.
_SAID_NO = re.compile(r"\b(?:they|the user|you)\s+(?:did not|didn['’]t)\s+approve\b|\b(?:they|the user|you)\s+declined\b|"
                      r"\bnot approved on screen\b", re.I)


def failed_outcome(output: str) -> str:
    """What a call that came back as an error is on the record: DECLINED when it says they did not approve it."""
    return DECLINED if _SAID_NO.search(str(output or "")[:400]) else FAILED


_FAMILIES = {"Bash": "shell", "PowerShell": "shell", "Write": "file", "Edit": "file", "MultiEdit": "file",
             "NotebookEdit": "file"}


def _family(name: str) -> str:
    """Tools that do the same sort of thing: a later one that works makes up for an earlier one that did not."""
    if name.startswith("mcp__computer__"):
        return "screen"
    return _FAMILIES.get(name, name)


@dataclass
class Action:
    """One call of a tool that acts, in this turn."""

    key: str
    name: str
    label: str = ""           # the step's line in the chat (agent_labels.describe_tool)
    outcome: str = RUNNING
    # Part of the conversation, not a work step (a memory note, the name tool: agent_gate._talk_tool).
    talk: bool = False


@dataclass
class Held:
    text: str
    kinds: set[str] = field(default_factory=set)
    # Every kind it claims was only asked for (verify_done ASKED), none seen done: say `asked_line`.
    asked: bool = False
    # The turn's latest screen click or Enter changed nothing (verify_done UNCHANGED): say `unchanged_line`.
    unchanged: bool = False
    # Round 4: the acting steps of the turn that did not go through and that nothing made up for.
    problems: list[Action] = field(default_factory=list)
    # Round 4: nothing was held back; one line is to follow the reply, which did not say what the record shows.
    note: bool = False
    # Round 4: something else in the turn did get done (the line then says "not all of that").
    partial: bool = False
    # Round 4: their line asked for an action on the PC and not for something to be saved or remembered (`line_kind`).
    action_asked: bool = False


_HEAD = ("I couldn't get that done just now", "Ekhon ota korte parini", "এখনই সেটা করতে পারিনি")
_HEAD_PARTIAL = ("Not all of that got done", "Sobta hoyni", "সবটা হয়নি")
_WHY = {
    FAILED: ("this step failed", "ei dhap ta fail koreche", "এই ধাপটা ব্যর্থ হয়েছে"),
    MISSING: ("this step did not take effect", "ei dhap er kaj dekha jayni", "এই ধাপের কাজ দেখা যায়নি"),
    UNCHANGED: ("this step changed nothing on the screen", "ei dhap e screen e kichu bodlayni", "এই ধাপে স্ক্রিনে কিছু বদলায়নি"),
    REFUSED: ("a safety check stopped this step", "safety check ei dhap ta atke diyeche", "নিরাপত্তা পরীক্ষা এই ধাপটা আটকে দিয়েছে"),
    DECLINED: ("this step was not approved", "ei dhap ta approve kora hoyni", "এই ধাপটা অনুমোদন করা হয়নি"),
    WAITING: ("this step is waiting for your OK", "ei dhap ta apnar OK er opekkhay ache", "এই ধাপটা আপনার অনুমতির অপেক্ষায় আছে"),
    UNFINISHED: ("this step had not finished", "ei dhap ta shesh hoyni", "এই ধাপটা শেষ হয়নি"),
}
_MORE = (" (and {n} more)", " (aro {n} ta)", " (আরও {n}টি)")
_NOTHING_RAN = (
    "To be clear: I haven't actually done that — nothing was run for it.",
    "Poriskar kore boli: ota ashole kora hoyni — er jonno kichu chalano hoyni.",
    "পরিষ্কার করে বলি: ওটা আসলে করা হয়নি — এর জন্য কিছু চালানো হয়নি।",
)
STEP_LABEL_CHARS = 80


def settle_line(held: Held, said: str = "") -> str:
    """The plain line for what the turn's record shows, in the script of `said` (round 4).

    With steps that did not go through it names the first one and why; a note with none says that nothing
    was run; otherwise it is the honest line of the claimed kind, as before."""
    script = _script(said)
    if not held.problems:
        return _NOTHING_RAN[script] if held.note else honest_line(line_kind(held), said)
    kind = line_kind(held) if held.kinds else ACTED
    if kind != ACTED and not held.note:
        return honest_line(kind, said)   # "I couldn't save that just now": the kind says more than the step
    step = held.problems[0]
    head = (_HEAD_PARTIAL if held.partial else _HEAD)[script]
    line = f"{head} — {_WHY.get(step.outcome, _WHY[FAILED])[script]}"
    label = " ".join(str(step.label or "").split()).rstrip(".!?।…")
    if len(label) > STEP_LABEL_CHARS:
        label = label[:STEP_LABEL_CHARS - 1].rstrip() + "…"
    if label:
        line += f": {label}"
    more = len(held.problems) - 1
    if more > 0:
        line += _MORE[script].format(n=more)
    return line + ("।" if script == 2 else ".")


class ClaimGuard:
    """Streaming: feed() → text to pass on now; end_block() at a tool call or message end;
    tool_ran() → held text a successful tool made true; settle() at turn end → what is still held."""

    def __init__(self, *, asked_to_remember: bool = False, asked_to_forget: bool = False, answering: bool = False,
                 command: bool = False, save_asked: bool = False) -> None:
        self.asked_to_remember = asked_to_remember
        self.asked_to_forget = asked_to_forget
        self.answering = answering  # their line asked about something (`asks_about`): ACTED is not judged
        # Round 4: the record of this turn's acting tools, and what the reply said about them.
        self.command = command      # their line asked for an action on the PC (`asks_action`)
        self.save_asked = save_asked  # ... and that action is keeping something (`asks_save`)
        self.actions: list[Action] = []
        self.looked = False         # a tool that only reads came back fine
        self.admitted = False       # a sentence said plainly it was not done, since the last step that went wrong
        self.asked_them = False     # ...or asked them something
        self.unsure = False         # a sentence that neither says done nor not done went out
        self.stated_first = False   # ...of three words or more, before any sentence that said "not done"
        self.done: set[str] = set()
        self.asked: set[str] = set()  # kinds a tool accepted without its effect being seen (verify_done)
        self.missing: set[str] = set()  # kinds a tool reported done but the check did not find (verify_done)
        # Screen work (verify_done UNCHANGED): kinds held back because the latest click or Enter changed
        # nothing, and the kinds other tools made true (those stay true whatever the screen did).
        self.unchanged: set[str] = set()
        self._screen_held: set[str] = set()
        self._other_done: set[str] = set()
        self._sentence = ""
        self._holding: Held | None = None   # a claim in the message being written now
        self._pending: list[Held] = []      # claims from finished messages, no matching tool yet

    # ── The record of actions (round 4) ──────────────────────────────────────

    @property
    def watching(self) -> bool:
        """An action turn: they asked for an action on the PC, or the brain tried a tool that acts."""
        return self.command or bool(self.actions)

    def action_began(self, key: object, name: str, label: str = "", *, talk: bool = False) -> None:
        """A call passed the gate. Tools that only read are not on the record."""
        if acts(name):
            self.actions.append(Action(str(key or ""), str(name), str(label or ""), talk=talk))

    def _went_wrong(self) -> None:
        """A step did not go through: only what is said after it can say so."""
        self.admitted = self.asked_them = self.stated_first = False

    def action_ended(self, key: object, outcome: str) -> None:
        """What became of a call on the record (the latest one with this key that is still open)."""
        for step in reversed(self.actions):
            if step.key == str(key or "") and step.outcome == RUNNING:
                step.outcome = outcome
                if outcome in PROBLEMS:
                    self._went_wrong()
                return

    def action_turned_back(self, name: str, label: str, outcome: str) -> None:
        """The gate did not let an acting call run (REFUSED, DECLINED or WAITING)."""
        if acts(name):
            self.actions.append(Action("", str(name), str(label or ""), outcome))
            self._went_wrong()

    def tool_looked(self) -> None:
        """A tool that only reads came back fine."""
        self.looked = True

    def unfinished(self) -> int:
        """How many acting calls have no result yet."""
        return sum(1 for step in self.actions if step.outcome == RUNNING and not step.talk)

    def open_problems(self, *, final: bool = False) -> list[Action]:
        """The acting steps that did not go through and that no later step of the same family made up for.

        `final`: the turn is over, so a call with no result yet did not finish."""
        found: list[Action] = []
        for index, step in enumerate(self.actions):
            # A talk tool with no result is not said as unfinished: it is no work step, and in a turn that
            # ended normally every call has had its result.
            outcome = UNFINISHED if final and step.outcome == RUNNING and not step.talk else step.outcome
            if outcome not in PROBLEMS:
                continue
            family = _family(step.name)
            if any(later.outcome in (OK, ASKED) and _family(later.name) == family for later in self.actions[index + 1:]):
                continue
            found.append(Action(step.key, step.name, step.label, outcome))
        return found

    def _heard(self, sentence: str) -> None:
        """A sentence went out in an action turn: did it say "not done", ask something, or neither?"""
        if not self.watching:
            return
        text = " ".join(str(sentence or "").split())
        if not re.search(r"\w", text):
            return
        if text.endswith("?"):
            self.asked_them = True
        elif says_not_done(text):
            self.admitted = True
        else:
            self.unsure = True
            if not self.admitted and len(text.split()) >= 3:
                self.stated_first = True

    def _judge(self, sentence: str) -> str:
        kind = find_claim(sentence, asked_to_remember=self.asked_to_remember, asked_to_forget=self.asked_to_forget,
                          answering=self.answering, wide=self.watching)
        if self._holding is not None:
            if kind and kind not in self.done:
                self._holding.kinds.add(kind)
            self._holding.text += sentence
            return ""
        if kind and kind not in self.done:
            self._holding = Held(sentence, {kind})
            return ""
        self._heard(sentence)
        return sentence

    def feed(self, text: str) -> str:
        self._sentence += text or ""
        out: list[str] = []
        while True:
            match = _BOUNDARY.search(self._sentence)
            if match is None:
                break
            cut = match.end()
            # Keep the space after the end with the sentence it follows.
            while cut < len(self._sentence) and self._sentence[cut] in " \t":
                cut += 1
            piece, self._sentence = self._sentence[:cut], self._sentence[cut:]
            out.append(self._judge(piece))
        if len(self._sentence) >= MAX_SENTENCE:
            piece, self._sentence = self._sentence, ""
            out.append(self._judge(piece))
        return "".join(out)

    def end_block(self) -> str:
        """The text block ended (a tool call starts, or the message is done)."""
        piece, self._sentence = self._sentence, ""
        out = self._judge(piece) if piece else ""
        if self._holding is not None:
            self._pending.append(self._holding)
            self._holding = None
        return out

    def tool_ran(self, kinds: frozenset[str] | set[str], *, screen: bool = False) -> str:
        """A tool succeeded: held claims it makes true are let through (in order).

        `screen`: a screen click or Enter (verify_done.screen_effect_call), whose effect a later
        unchanged one may take back (`screen_unchanged`)."""
        if not kinds:
            return ""
        if not screen:
            self._other_done |= set(kinds)
        self.done |= set(kinds)
        released = [held for held in self._pending if held.kinds <= self.done]
        self._pending = [held for held in self._pending if not held.kinds <= self.done]
        return "".join(held.text for held in released)

    def tool_asked(self, kinds: frozenset[str] | set[str]) -> None:
        """A tool was accepted but its effect not seen (verify_done ASKED): its claims stay held,
        and at turn end are said as asked (`Held.asked`), not as done."""
        self.asked |= set(kinds)

    def tool_missing(self, kinds: frozenset[str] | set[str]) -> None:
        """A tool said it worked but the check did not find the effect (verify_done MISSING): its
        claims stay held and are never said as asked, even when another tool of the turn was only
        accepted for the same kind. A checked failure is not work in progress."""
        self.missing |= set(kinds)

    def screen_unchanged(self, kinds: frozenset[str] | set[str]) -> None:
        """The turn's latest screen click or Enter changed nothing (verify_done UNCHANGED): its kinds,
        and those earlier screen actions made true, are not done now. Claims of them stay held and
        are said with `unchanged_line` at turn end, unless a later click or Enter is not unchanged
        (`screen_changed`). Kinds another tool made true stay true."""
        kinds = set(kinds) - self._other_done
        self._screen_held |= kinds
        self.done -= kinds
        self.unchanged |= kinds

    def screen_changed(self) -> str:
        """A later screen click or Enter came back without "no visible change": what an unchanged one
        held back counts as before (the old rule: the tool's receipt). Returns claims let through."""
        held, self._screen_held = self._screen_held, set()
        self.unchanged -= held
        return self.tool_ran(held, screen=True)

    @property
    def holding(self) -> bool:
        return bool(self._pending) or self._holding is not None

    def settle(self) -> Held | None:
        """Turn end: everything still held (no matching tool ran), as one piece; None = nothing."""
        self.end_block()
        pending, self._pending = self._pending, []
        problems = self.open_problems(final=True) if self.watching else []
        acted = bool(self.done) or any(step.outcome == OK for step in self.actions)
        if not pending:
            return self._note(problems, acted)
        kinds: set[str] = set()
        for held in pending:
            kinds |= held.kinds - self.done
        unchanged = bool(kinds & self.unchanged) and kinds <= (self.unchanged | self.asked) and not kinds & self.missing
        asked = not unchanged and bool(kinds) and kinds <= self.asked and not kinds & self.missing
        return Held("".join(held.text for held in pending), kinds, asked=asked, unchanged=unchanged, problems=problems,
                    action_asked=self.command and not (self.save_asked or self.asked_to_remember or self.asked_to_forget))

    def _note(self, problems: list[Action], acted: bool) -> Held | None:
        """Nothing was held back. Does the record show something the reply did not say (round 4)?"""
        # A reply that said "not done" has told them, unless it first stated something else as fact
        # ("Your mail went out just now. He did not answer yet": the "not" is about another thing).
        if not self.watching or (self.admitted and not self.stated_first):
            return None
        # A call with no result at the end of a turn that ended normally is not a known failure (every call
        # gets its result before the turn ends): it stops a claim of done work, but adds no line by itself.
        problems = [step for step in problems if step.outcome != UNFINISHED]
        if problems:
            if self.asked_them and all(step.outcome == WAITING for step in problems):
                return None   # it waits for their OK, and the reply asked them
            return Held("", set(), problems=problems, note=True, partial=acted)
        nothing_ran = not (acted or self.asked or self.looked or self.actions)
        if self.command and nothing_ran and self.unsure:
            return Held("", set(), note=True)
        return None


def line_kind(held: Held) -> str:
    """The kind the honest line is worded for: the claimed kind, fitted to what they asked for.

    A small model often words a reply to a command as a note ("I have noted your request to run …"). The
    claim is a save claim and is held as one, but they asked for an action, not for anything to be saved:
    "I couldn't save that just now" answered a request nobody made (live check of round 4). The line is
    then the plain one, "I couldn't get that done just now"."""
    kind = first_kind(held)
    if kind == MEMORY and held.action_asked:
        return ACTED
    return kind


def first_kind(held: Held) -> str:
    """The kind an honest line is about (memory first: the live failure)."""
    for kind in (MEMORY, FORGOT, TODO, REMINDER, SENT, STARTED, OPENED, ACTED):
        if kind in held.kinds:
            return kind
    return MEMORY

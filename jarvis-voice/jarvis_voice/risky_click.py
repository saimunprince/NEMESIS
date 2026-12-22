"""Risky screen clicks ask first (docs/INTELLIGENCE_UPGRADE_PLAN.md, I5).

Outside the in-app browser and the user's Chrome (which ask already), a click on another app's
Pay, Send, Delete or Uninstall button ran with no question. This file decides whether a click
looks like such a commit; screen.py asks through the existing approval banner
(approval.APPROVALS) right before the click.

Off by default: `[screen] risky_clicks` in settings.toml (config.ScreenLimits).

    "off"   nothing changes (the default)
    "log"   the click runs; the engine log says a question would have been asked (log-only first,
            like the rule table, so the false alarms can be counted before anything is enforced)
    "ask"   the user is asked on screen; no, no answer or no app = the click does not happen

What is matched, in this order:

  1. The target's own name: the control UI Automation reports under the click (the smallest
     named control there, and the ones around it), the control click_element found, or the words
     the resolver read at the place click_text clicks. This is what the app itself calls the
     control, not what the brain was told it is.
  2. The brain's own words for the target (`target`, `name`, `query`): they can only add a
     question, never take one away. A page that tells the brain "this is the safe button" changes
     nothing: the name under the click is still read.
  3. When the target has no name that can be read (a custom-drawn app), its name is only a kind
     of control ("Button", "Image") or a symbol, or its name is a confirmation (OK, Yes, Continue,
     "Yes, I'm sure", "I understand" ...): the title of the window the click lands on. A click
     there in a window whose title is a payment, delete or uninstall dialog asks too. A control
     with a name of its own that is not a confirmation (Cancel, Help, "Card number") does not.

A click that lands on a window other than the one in front (screen.py `_risky_click`) is named
from that window, not from the one in front: its controls and its title are read the same way.

Not covered, said plainly: pressing Enter or Space on a focused Pay or Delete button (the key
tool) asks nothing here; the plan names clicks only. "Trash", "Reset" and "Sign out" alone are
not risk words (a folder, a form button, a way out); "Empty Trash", "Factory reset" are.

All of it is text off the screen: untrusted. It is only ever matched and shown to the user on
the banner (one line, cut); it never approves anything and is never written to the log.

The words are the workflow guard's (tasks/plan.py HIGH_WORDS) and the browser's commit words
(browser.py commits, English and Bangla), plus a few a desktop app uses. Every word list here is
a first value: nothing is measured on real apps yet.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Iterable, Sequence

from jarvis_voice import browser, uia
from jarvis_voice.tasks.plan import HIGH_WORDS

OFF, LOG, ASK = "off", "log", "ask"
MODES = (OFF, LOG, ASK)

# Where the match came from.
NAME, SAID, WINDOW = "name", "said", "window"

# Words a desktop app puts on a button that commits (beyond plan.HIGH_WORDS and browser.commits). First values.
_DESKTOP_WORDS = ("uninstall", "wipe", "discard", "empty recycle bin", "factory reset", "reset this pc",
                  "confirm purchase", "confirm payment", "confirm order", "confirm transfer",
                  # Review of I5 (first values too):
                  "empty trash", "empty bin", "empty the bin", "move to trash", "move to bin", "move to recycle bin",
                  "move to the recycle bin", "clear all data", "clear data", "erase all", "withdraw", "wire money",
                  "wire transfer")
# "Format" alone is a menu in every editor; formatting a disk names what it formats.
_FORMAT = r"format\s+(?:(?:the|this|a)\s+)?(?:disk|drive|volume|partition|local|usb|removable|card|sd|device|now|[a-z](?=:))"
_WORDS = re.compile(
    r"\b(?:" + "|".join(re.escape(word).replace(r"\ ", r"\s+") for word in (*HIGH_WORDS, *_DESKTOP_WORDS)) + "|" + _FORMAT + r")\b",
    re.I)
# Bangla is matched as plain text (word boundaries do not work with Bangla vowel signs), as browser.py does.
_WORDS_BN = (
    "মুছুন", "মুছে ফেলুন", "মুছে ফেল", "মুছে দিন", "ডিলিট", "সরান", "সরিয়ে ফেলুন", "সরিয়ে ফেলুন", "অপসারণ", "আনইনস্টল",
    "ফরম্যাট", "ফরমেট", "কিনুন", "ক্রয়", "ক্রয়", "পেমেন্ট", "পরিশোধ", "পে করুন", "পাঠান", "পাঠিয়ে দিন", "পাঠিয়ে দিন",
    "প্রেরণ", "ট্রান্সফার", "স্থানান্তর", "জমা দিন", "প্রকাশ করুন", "পোস্ট করুন", "রিফান্ড",
)
# A confirmation: harmless by itself, a commit inside a payment or delete dialog. It may be one word or a
# short sentence that starts with one ("Yes, I'm sure", "Continue anyway"). First values.
_CONFIRM = re.compile(
    r"^(?:ok|okay|yes|yep|sure|confirm|continue|proceed|apply|accept|agree|i agree|i understand|i accept|i am sure|i'm sure|"
    r"done|finish|complete|next|go|allow|start|got it)\b", re.I)
_CONFIRM_MAX_WORDS = 6
# A way out is never a confirmation, whatever it starts with ("Go back", "Continue later", "Yes or no").
_WAY_OUT = re.compile(r"\b(?:no|not|don't|do not|never|cancel|close|back|later|skip|dismiss|exit|quit|help|learn more)\b", re.I)
_CONFIRM_BN = ("হ্যাঁ", "ঠিক আছে", "নিশ্চিত", "নিশ্চিত করুন", "চালিয়ে যান", "চালিয়ে যান", "সম্মত", "পরবর্তী")
# What UI Automation reports for a control the app gave no name of its own: the kind of control. First values.
_CONTROL_TYPE = re.compile(
    r"^(?:button|image|img|icon|graphic|picture|link|hyperlink|pane|group|custom|control|item|list item|menu item|text|label|"
    r"element|unknown|unnamed|untitled)(?:\s*\d+)?$", re.I)

# How many controls around the click are read for a name, smallest first. First value.
MAX_AROUND = 3
SHOWN_CHARS = 60

DECLINED = (
    "they declined this click on screen (or did not answer in time), so nothing was clicked. Do not try it again or "
    "another way; tell them briefly that it was not done and that they can do it themselves"
)
CHANGED = (
    "what is under that place changed while they were deciding, so nothing was clicked. Take a screenshot and look "
    "again; if the click is still wanted they will be asked again"
)


def mode(value: Any) -> str:
    """The setting's value; anything that is not "log" or "ask" is off."""
    text = str(value or "").strip().lower()
    return text if text in (LOG, ASK) else OFF


def risky(text: Any) -> bool:
    """Words that pay, buy, send, delete, remove, uninstall, format, transfer or publish."""
    line = " ".join(str(text or "").split())
    if not line:
        return False
    if _WORDS.search(line) or browser.commits(line):
        return True
    return any(word in line for word in _WORDS_BN)


def confirms(text: Any) -> bool:
    """A confirmation (OK, Yes, Continue, "Yes, I'm sure"): a commit only where the window says what it confirms."""
    line = " ".join(str(text or "").split()).strip(" .!…:").replace("&", "")
    if not line:
        return False
    if line in _CONFIRM_BN:
        return True
    return bool(_CONFIRM.match(line)) and len(line.split()) <= _CONFIRM_MAX_WORDS and not _WAY_OUT.search(line)


def nameless(text: Any) -> bool:
    """A name that says nothing about the control: empty, only a kind of control ("Button"), or no letters at all."""
    line = " ".join(str(text or "").split()).replace("&", "")
    return not line or bool(_CONTROL_TYPE.match(line)) or not any(char.isalpha() for char in line)


def names_at(snapshot: Any, point: Sequence[int] | None, limit: int = MAX_AROUND) -> list[str]:
    """The names of the controls of the window in front that hold this point, the smallest first.

    From UI Automation (uia.Snapshot): what the app calls its own controls. Empty when the point
    is on no named control (or there is no snapshot)."""
    if snapshot is None or point is None:
        return []
    x, y = int(point[0]), int(point[1])
    holding = []
    for element in getattr(snapshot, "elements", None) or []:
        left, top, right, bottom = element.rect
        if left <= x < right and top <= y < bottom and str(element.name or "").strip():
            holding.append(((right - left) * (bottom - top), len(holding), element.name))
    return [name for _area, _order, name in sorted(holding)[:max(1, limit)]]


@dataclass(frozen=True)
class Risk:
    why: str        # name | said | window
    text: str       # the words that matched (screen text or the brain's: untrusted, shown only on the banner)
    window: str     # the title of the window in front, when known (screen text)

    def question(self) -> str:
        """The banner's question. Screen text is cleaned to one line, without quotes, and cut."""
        shown = uia.clean(self.text, SHOWN_CHARS)
        window = uia.clean(self.window, SHOWN_CHARS)
        where = f' in the window "{window}"' if window else ""
        if self.why == WINDOW:
            return (f'Click in the window "{shown}"? Its title looks like a payment, delete or uninstall step, and the '
                    "thing being clicked could not be named, or its name only confirms. (The title is read off the screen.)")
        source = "Its name" if self.why == NAME else "What the assistant called it"
        return (f'Click "{shown}"{where}? {source} looks like it pays, sends, deletes or removes something. '
                "(Names are read off the screen.)")


def assess(*, names: Iterable[Any] = (), read: Iterable[Any] = (), said: Iterable[Any] = (),
           window_title: Any = "") -> Risk | None:
    """Does this click look like a commit? None = no question.

    `names`: the target's own names from UI Automation, nearest first. `read`: words the resolver
    read at that place (OCR). `said`: the brain's words for it. `window_title`: the window in front.

    Only `names` decides whether the target "has a name" (rule 3): `read` and `said` come with the
    call, so they can add a question and never take one away."""
    title = " ".join(str(window_title or "").split())
    own = [" ".join(str(name or "").split()) for name in names]
    own = [name for name in own if name]
    for name in own:
        if risky(name):
            return Risk(NAME, name, title)
    for words in read:
        line = " ".join(str(words or "").split())
        if line and risky(line):
            return Risk(NAME, line, title)
    for words in said:
        line = " ".join(str(words or "").split())
        if line and risky(line):
            return Risk(SAID, line, title)
    if title and risky(title) and (not own or nameless(own[0]) or confirms(own[0])):
        return Risk(WINDOW, title, title)
    return None

"""Find one control on the screen by its name or the words shown on it (T-045, desktop plan Phase 3).

The order is fixed and local:

  1. UI Automation (uia.py): the window in front describes its own controls, names and real
     rectangles. Surest, at any scaling.
  2. OCR text (vision/ocr.py): only when UI Automation found nothing good enough (a custom-drawn
     app, an Electron title bar, a picture of text) and no kind of control (role) was asked for.
     Windows OCR or an installed Tesseract. So with a good control in the window in front, the rest
     of the screen is not read: a note says so.

The cloud pointing model (aim.py, UI-TARS) is never used here.

`resolve()` gives every candidate, ranked, and a verdict:

  one         exactly one candidate is clearly best
  ambiguous   two or more fit about equally well: the caller asks, it never guesses
  none        nothing fits

`find_again()` is the re-find right before a click: the same control or text, from the same
source, still there, in the same place (within a few pixels), and still the only good fit.

Three more rules (freefall audit, wave F1 item F6):

  ordinals    "the second result", "the last link", "third button", "দ্বিতীয় লিংক", "second ta":
              when no control is itself named that, the good fits of one kind are counted in
              reading order (rows of 8 pixels, then left to right) and that one is picked. Two
              kinds with as many fits each are ambiguous: the caller asks. With a name, only exact
              fits of it are counted. "result" / "item" never count links (a page's menu links
              would be counted too). When the window had more controls than were read
              (uia.Snapshot.truncated), a count is ambiguous, never a pick.
  open layer  a control inside an open menu or a dialog of the window in front (uia.Element.layer)
              wins a tie with controls behind it, and an ordinal counts inside that layer only.
              Two tied in the layer are still ambiguous: nothing is ever picked by position alone
              (freefall's own tie-break picks the higher one and clicks; that part is not taken).
  waiting     with `wait_s`, a lookup that found nothing is tried again every POLL_S, sooner when
              `pause` says the screen changed, until the time is up: a control that is about to
              appear (a dialog opening) is found instead of an immediate "not found".

Names and text come from the screen: they are untrusted, cleaned to one line and cut before
anything shows them. Every threshold below is a first value, not tuned on real screens yet.

The ranking is pure and tested with fake UI Automation trees and fake OCR results
(tests/test_vision_resolve.py).

Parts adapted from freefall (https://github.com/walidboulanouar/freefall, commit 67d3757), MIT License,
Copyright (c) 2026 Freefall contributors: the ordinal words and the counting of ordinals (most common
kind among the good fits, reading order by rows of 8 pixels) from src/freefall/live/resolve.py
match_ax, and the retry-every-0.25-s shape of its find / _wait_for_retry (docs/SOURCE_PROVENANCE.md).
The rest of this file is original code written for this project.
"""

from __future__ import annotations

import re
import time
import unicodedata
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from typing import Any, Awaitable, Callable, Sequence

from jarvis_voice import uia
from jarvis_voice.vision.ocr import OcrResult
from jarvis_voice.vision.regions import Area

Rect = tuple[int, int, int, int]   # left, top, right, bottom (real desktop pixels)

UIA = "uia"
OCR = "ocr"
SOURCES = (UIA, OCR)

# Match scores (0..1). First values.
EXACT = 1.0          # the whole name / line is the query
STARTS = 0.85        # the name / line starts with the query's words
INSIDE = 0.8         # the query's words, whole, inside a longer name / line
PART = 0.6           # the query is only part of a word, or of a line read without word boxes
FUZZY_MIN = 0.8      # a near match (an OCR misread) counts only from this similarity on
FUZZY_WEIGHT = 0.7   # ... and then scores at most this: a near match is never clicked on its own

# UI Automation is "good enough" (OCR is not run) from this score on. First value.
UIA_ENOUGH = 0.75
# A click needs the best candidate at least this sure. First value: exact, starts-with and
# whole-word matches pass; part-word, line-only and near matches do not.
CLICK_MIN = 0.75
# Two candidates closer than this are equally good: ask, do not guess. First value.
AMBIGUITY_GAP = 0.1
# The re-find before a click: the target may move or change size this much (pixels). First value,
# the same as action_checks.CheckLimits.refind_move_px.
MOVE_PX = 8
# How many candidates are kept. First value.
MAX_CANDIDATES = 8
QUERY_MAX_CHARS = 100
NAME_MAX_CHARS = 80

_EDGE = " \t\r\n.…:;,!?'\"`´‘’“”()[]{}<>|*•·-–—_/\\"
_SPACE = re.compile(r"\s+")

ONE, AMBIGUOUS, NONE = "one", "ambiguous", "none"

# Notes resolve() adds when it does not read OCR (shown to the brain with the candidates).
SCOPE_NOTE = ("Only the window in front's controls were checked: UI Automation found a good fit there, so the text "
              "elsewhere on the screen was not read (another window may show the same name).")
ROLE_NOTE = ("A kind of control was asked for, and only UI Automation knows kinds: the text on the screen (OCR) "
             "was not read.")
LAYER_NOTE = ("An open menu or dialog was searched first: the fit inside it was taken over an equally good one "
              "behind it.")

# ── Ordinals (freefall live/resolve.py ORDINALS, plus Bangla and Banglish) ───

ORDINALS: dict[str, int] = {
    "first": 1, "1st": 1, "second": 2, "2nd": 2, "third": 3, "3rd": 3, "fourth": 4, "4th": 4,
    "fifth": 5, "5th": 5, "sixth": 6, "6th": 6, "seventh": 7, "7th": 7, "eighth": 8, "8th": 8,
    "ninth": 9, "9th": 9, "tenth": 10, "10th": 10, "last": -1,
    # Bangla (compared after NFC, so both spellings of য় match)
    "প্রথম": 1, "দ্বিতীয়": 2, "তৃতীয়": 3, "চতুর্থ": 4, "পঞ্চম": 5, "ষষ্ঠ": 6, "সপ্তম": 7,
    "অষ্টম": 8, "নবম": 9, "দশম": 10, "শেষ": -1, "শেষের": -1,
    "১ম": 1, "২য়": 2, "৩য়": 3, "৪র্থ": 4, "৫ম": 5,
    # Banglish
    "prothom": 1, "pratham": 1, "ditiyo": 2, "dwitiyo": 2, "dwitio": 2, "tritiyo": 3, "tritio": 3,
    "choturtho": 4, "ponchom": 5, "shesh": -1, "sesh": -1, "shesher": -1, "sesher": -1,
}
# A counter word after an ordinal ("second ta", "দ্বিতীয়টা"): dropped.
_COUNTERS = ("টার", "টা", "টি")
_FILLER = frozenset({"the", "a", "an", "one", "ta", "ti", "tar", "টা", "টি", "টার", "number", "no"})
# Kinds named in the query ("the third button") -> uia.ROLE_WORDS keys; "result" / "item" mean any
# kind of list entry (the most common one among the fits is counted).
_ROLE_NOUNS: dict[str, str] = {
    "button": "button", "buttons": "button", "বাটন": "button",
    "link": "link", "links": "link", "লিংক": "link", "লিঙ্ক": "link",
    "tab": "tab", "tabs": "tab", "ট্যাব": "tab",
    "checkbox": "checkbox", "checkboxes": "checkbox",
    "field": "field", "fields": "field",
    "menu": "menu item", "মেনু": "menu item",
}
# Links are not list entries here: on a web page they include the header and menu links ("Images",
# "News"), so "the second result" would count its way onto those. Links are counted only when
# "link" is said.
ENTRY_ROLES = frozenset({"ListItem", "DataItem", "TreeItem", "MenuItem"})
ENTRY_NOTE = ("Links are not counted as results or items (a page's header and menu links would be counted too): "
              "give the result's name, or ask which one they mean.")
# The window had more controls than are read (uia.MAX_ELEMENTS; the walk keeps the shallow ones), so
# a count over what was read may be off: the deep ones dropped can sit anywhere in reading order.
CUT_NOTE = ("Not every control of this window was read (it has more than {limit}), so the {word} cannot be "
            "counted surely. Ask which one they mean, or use its name.")
_ENTRY_NOUNS = frozenset({"result", "results", "item", "items", "entry", "entries", "option", "options", "row", "rows",
                          "রেজাল্ট", "ফলাফল", "আইটেম"})
# Reading order: rows of this many pixels, then left to right (freefall: y / 8). First value.
ROW_PX = 8
# Waiting for a control that is about to appear: a new lookup this often (freefall AX_POLL_S). First value.
POLL_S = 0.25


def norm(text: Any) -> str:
    """For matching: case folded, no accelerator '&', one space, no punctuation at the ends."""
    return _SPACE.sub(" ", str(text or "").replace("&", " ")).strip().casefold().strip(_EDGE)


def words(text: Any) -> list[str]:
    """The words of `text` for matching (punctuation at the ends of each word dropped)."""
    out = []
    for word in norm(text).split(" "):
        word = word.strip(_EDGE)
        if word:
            out.append(word)
    return out


def _runs(have: Sequence[str], want: Sequence[str]) -> list[int]:
    """Where `want` sits in `have` as a whole run of words."""
    n = len(want)
    return [i for i in range(len(have) - n + 1) if list(have[i:i + n]) == list(want)] if n else []


def _fuzzy(a: str, b: str) -> float:
    if not a or not b:
        return 0.0
    ratio = SequenceMatcher(None, a, b).ratio()
    return round(FUZZY_WEIGHT * ratio, 3) if ratio >= FUZZY_MIN else 0.0


def score(query: Any, text: Any) -> float:
    """How well `text` (a control's name, a line) fits `query`: 0 = not at all."""
    want, have = words(query), words(text)
    if not want or not have:
        return 0.0
    if have == want:
        return EXACT
    if have[:len(want)] == want:
        return STARTS
    if _runs(have, want):
        return INSIDE
    if " ".join(want) in " ".join(have):
        return PART
    return _fuzzy(" ".join(want), " ".join(have))


def clean(text: Any, limit: int = NAME_MAX_CHARS) -> str:
    """Screen text for showing: one line, no double quotes, cut."""
    return uia.clean(text, limit)


@dataclass(frozen=True)
class Candidate:
    source: str                    # "uia" | "ocr"
    name: str                      # the control's name or the words read (screen text, cleaned)
    rect: Rect                     # real desktop pixels
    confidence: float              # 0..1
    window: str                    # where it was found, in words ("Notepad", 'the window "X"', "every screen")
    role: str | None = None        # UI Automation role ("Button"); None for OCR text
    handle: int | None = None      # the window's handle, when known
    enabled: bool = True
    precise: bool = True           # False: the box is a whole line, not the words themselves
    element: Any = field(default=None, compare=False, repr=False)   # the uia.Element (UI Automation only)
    layer: bool = False            # inside an open menu or dialog of the window in front (uia.Element.layer)

    def center(self) -> tuple[int, int]:
        left, top, right, bottom = self.rect
        return (left + right) // 2, (top + bottom) // 2

    def area(self) -> int:
        return max(0, self.rect[2] - self.rect[0]) * max(0, self.rect[3] - self.rect[1])

    def contains(self, point: tuple[int, int]) -> bool:
        left, top, right, bottom = self.rect
        return left <= point[0] <= right and top <= point[1] <= bottom

    def describe(self) -> str:
        if self.source == UIA:
            element = self.element
            if element is not None and hasattr(element, "describe"):
                return element.describe()
            return f'{(self.role or "control").lower()} "{clean(self.name)}"'
        return f'text "{clean(self.name)}"'

    def to_dict(self) -> dict[str, Any]:
        return {
            "source": self.source, "name": clean(self.name), "role": self.role, "rect": list(self.rect),
            "confidence": round(self.confidence, 2), "window": self.window,
        }


@dataclass(frozen=True)
class Resolution:
    query: str
    candidates: tuple[Candidate, ...]          # ranked, best first
    status: str                                # one | ambiguous | none
    notes: tuple[str, ...] = ()                # why a source was not used, in plain words
    sources: tuple[str, ...] = ()              # the sources that were read
    snapshot: Any = field(default=None, compare=False, repr=False)   # the UI Automation snapshot read, if any

    @property
    def best(self) -> Candidate | None:
        return self.candidates[0] if self.candidates else None

    @property
    def clickable(self) -> bool:
        return self.status == ONE and self.best is not None and self.best.confidence >= CLICK_MIN

    @property
    def read_ocr(self) -> bool:
        return OCR in self.sources


# ── Candidates from each source (pure) ──────────────────────────────────────


def uia_candidates(snap: uia.Snapshot | None, query: Any, role: Any = None) -> list[Candidate]:
    """Controls of the window in front whose name fits the query (UI Automation)."""
    if snap is None or not snap.elements:
        return []
    allowed = uia.roles_for(role)
    title = clean(snap.window_title, 80) or "the window in front"
    out: list[Candidate] = []
    for element in snap.elements:
        if allowed is not None and element.role not in allowed:
            continue
        fit = score(query, element.name)
        if fit <= 0:
            continue
        out.append(Candidate(UIA, clean(element.name, 200), tuple(element.rect), fit, title, element.role,
                             snap.window or None, bool(element.enabled), True, element,
                             bool(getattr(element, "layer", False))))
    return out


def role_candidates(snap: uia.Snapshot | None, roles: frozenset[str]) -> list[Candidate]:
    """Every control of these kinds in the window in front ("the second link": no name was given)."""
    if snap is None or not snap.elements or not roles:
        return []
    title = clean(snap.window_title, 80) or "the window in front"
    return [Candidate(UIA, clean(element.name, 200), tuple(element.rect), EXACT, title, element.role, snap.window or None,
                      bool(element.enabled), True, element, bool(getattr(element, "layer", False)))
            for element in snap.elements if element.role in roles]


def _union(boxes: Sequence[Rect]) -> Rect:
    return (min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes))


def ocr_candidates(result: OcrResult | None, area: Area, query: Any) -> list[Candidate]:
    """Words read on the screen that fit the query. Boxes are the words' own when the engine gave
    them, moved from the picture's pixels to the desktop's."""
    want = words(query)
    if result is None or not want:
        return []
    left, top = area.region[0], area.region[1]

    def desktop(box: Rect) -> Rect:
        return (left + int(box[0]), top + int(box[1]), left + int(box[2]), top + int(box[3]))

    out: list[Candidate] = []
    joined_want = " ".join(want)
    for line in result.lines:
        pieces = [(w, word.box) for word in line.words for w in [norm(word.text).strip(_EDGE)] if w]
        if not pieces:
            # No word boxes: only the whole line has a box. Unless the whole line is the query, that box is
            # not where the words are, so it never scores high enough to be clicked.
            fit = score(query, line.text)
            fit = fit if fit == EXACT else min(fit, PART)
            if fit > 0:
                out.append(Candidate(OCR, clean(line.text, 200), desktop(line.box), fit, area.label,
                                     handle=area.handle, precise=fit == EXACT))
            continue
        have = [w for w, _box in pieces]
        n = len(want)
        found = False
        for start in _runs(have, want):
            fit = EXACT if n == len(have) else STARTS if start == 0 else INSIDE
            run = pieces[start:start + n]
            out.append(Candidate(OCR, clean(" ".join(w for w, _b in run), 200) if fit != EXACT else clean(line.text, 200),
                                 desktop(_union([b for _w, b in run])), fit, area.label, handle=area.handle))
            found = True
        if found:
            continue
        # One word that holds the query ("save" in "autosave"): that word's box, a part match.
        if n == 1:
            holding = [(w, b) for w, b in pieces if want[0] in w]
            for w, b in holding:
                out.append(Candidate(OCR, clean(w, 200), desktop(b), PART, area.label, handle=area.handle))
            if holding:
                continue
        # The query over several words, not on word boundaries: the line's box only (not precise).
        if joined_want in " ".join(have):
            out.append(Candidate(OCR, clean(line.text, 200), desktop(line.box), PART, area.label,
                                 handle=area.handle, precise=False))
            continue
        # A near match (an OCR misread): the best run of the same number of words.
        best: tuple[float, int] | None = None
        for start in range(0, max(len(have) - n, 0) + 1):
            near = _fuzzy(joined_want, " ".join(have[start:start + n]))
            if near > 0 and (best is None or near > best[0]):
                best = (near, start)
        if best is not None:
            run = pieces[best[1]:best[1] + n]
            out.append(Candidate(OCR, clean(" ".join(w for w, _b in run), 200), desktop(_union([b for _w, b in run])),
                                 best[0], area.label, handle=area.handle))
    return out


# ── Ranking and the verdict (pure) ──────────────────────────────────────────


def _order(candidate: Candidate) -> tuple[Any, ...]:
    # Best score first; on a tie UI Automation before OCR, then the smaller (more exact) box,
    # then reading order (top to bottom, left to right).
    return (-candidate.confidence, SOURCES.index(candidate.source), candidate.area(), candidate.rect[1], candidate.rect[0])


def _same_place(a: Candidate, b: Candidate) -> bool:
    """One thing reported twice (a list item and the button inside it; the same word by UIA and by OCR).

    Two UI Automation controls of the same kind with the same name are never one thing, even when one
    lies inside the other (an expanded tree item "Documents" holding a child "Documents"): both stay,
    so the verdict is "ambiguous" and the brain asks, as click_element does for the same tree."""
    if a.source == UIA and b.source == UIA and a.role == b.role and norm(a.name) == norm(b.name):
        return False
    return a.contains(b.center()) or b.contains(a.center())


def rank(candidates: Sequence[Candidate], limit: int = MAX_CANDIDATES) -> list[Candidate]:
    """Best first; one thing found twice in the same place is kept once (the better or smaller one)."""
    kept: list[Candidate] = []
    for candidate in sorted(candidates, key=_order):
        if any(_same_place(candidate, other) for other in kept):
            continue
        kept.append(candidate)
        if len(kept) >= limit:
            break
    return kept


def verdict(ranked: Sequence[Candidate]) -> str:
    if not ranked:
        return NONE
    if len(ranked) > 1 and ranked[0].confidence - ranked[1].confidence < AMBIGUITY_GAP:
        return AMBIGUOUS
    return ONE


def with_layer_first(ranked: Sequence[Candidate], status: str) -> tuple[list[Candidate], str, str]:
    """An open menu or dialog first: when the best fits tie and exactly one of them is inside an open
    layer, that one is the verdict (it is on top; the one behind is covered). Otherwise unchanged:
    two tied in the layer, or none in it, stay ambiguous. Returns (ranked, status, note or "")."""
    ranked = list(ranked)
    if status != AMBIGUOUS or not ranked:
        return ranked, status, ""
    tied = [c for c in ranked if ranked[0].confidence - c.confidence < AMBIGUITY_GAP]
    layered = [c for c in tied if c.layer]
    if len(layered) != 1 or len(tied) < 2:
        return ranked, status, ""
    winner = layered[0]
    return [winner, *[c for c in ranked if c is not winner]], ONE, LAYER_NOTE


# ── Ordinals (pure) ─────────────────────────────────────────────────────────


def _nfc(text: Any) -> str:
    return unicodedata.normalize("NFC", str(text or ""))


_ORDINALS_NFC = {_nfc(word): index for word, index in ORDINALS.items()}
_COUNTERS_NFC = tuple(_nfc(c) for c in _COUNTERS)
_FILLER_NFC = frozenset(_nfc(w) for w in _FILLER)
_ROLE_NOUNS_NFC = {_nfc(w): kind for w, kind in _ROLE_NOUNS.items()}
_ENTRY_NOUNS_NFC = frozenset(_nfc(w) for w in _ENTRY_NOUNS)


@dataclass(frozen=True)
class Ordinal:
    index: int                        # 1 = the first, -1 = the last
    word: str                         # the ordinal as said ("second")
    rest: str                         # the query without the ordinal, filler and kind words ("" = none)
    roles: frozenset[str] | None      # the kinds named in the query; None = none named


def ordinal(query: Any) -> Ordinal | None:
    """The ordinal in a query: "the second result" -> 2 of any list entry, "the last link" -> -1 of the
    links, "second Reply" -> 2 of the controls named Reply. None when there is none."""
    found: tuple[int, str] | None = None
    rest: list[str] = []
    roles: frozenset[str] | None = None
    for token in (_nfc(w) for w in words(query)):
        if found is None:
            bare = next((token[:-len(c)] for c in _COUNTERS_NFC if token.endswith(c) and token[:-len(c)] in _ORDINALS_NFC), token)
            if bare in _ORDINALS_NFC:
                found = (_ORDINALS_NFC[bare], bare)
                continue
        if token in _FILLER_NFC:
            continue
        if token in _ROLE_NOUNS_NFC:
            roles = (roles or frozenset()) | (uia.roles_for(_ROLE_NOUNS_NFC[token]) or frozenset())
            continue
        if token in _ENTRY_NOUNS_NFC:
            roles = (roles or frozenset()) | ENTRY_ROLES
            continue
        rest.append(token)
    if found is None:
        return None
    return Ordinal(found[0], found[1], " ".join(rest), roles)


def _reading_order(candidate: Candidate) -> tuple[int, int]:
    return round(candidate.rect[1] / ROW_PX), candidate.rect[0]


def count(pick: Ordinal, found: Sequence[Candidate], *, kind_named: bool,
          truncated: bool = False) -> tuple[list[Candidate], str, str]:
    """The ordinal's pick among the good fits. Returns (candidates, status, note).

    When a name is given ("second Reply", "the second Delete button") only exact fits of the name
    are counted, kind named or not: "first name" never counts its way to a box called "Last name",
    and "Delete all" is never counted as one of the "Delete" buttons. Fits inside an open menu or
    dialog are counted alone when there are any. Among the rest the most common kind is counted
    (result rows, not the heading that also says "results"); two kinds with as many fits each are
    ambiguous. `truncated`: the window's controls were not all read (uia.Snapshot.truncated), so a
    count over them is ambiguous, never a pick."""
    floor = EXACT if pick.rest or not kind_named else CLICK_MIN
    good = [c for c in found if c.confidence >= floor]
    good = rank(good, limit=max(len(good), 1))        # one thing found twice counts once
    if not good:
        return [], NONE, ""
    notes: list[str] = []
    layered = [c for c in good if c.layer]
    if layered and len(layered) < len(good):
        good = layered
        notes.append("Counted inside the open menu or dialog only.")
    counts: dict[tuple[str, str | None], int] = {}
    for c in good:
        counts[(c.source, c.role)] = counts.get((c.source, c.role), 0) + 1
    most = max(counts.values())
    kinds = [k for k, n in counts.items() if n == most]
    if len(kinds) > 1:
        notes.append(f"The {pick.word} cannot be counted: as many controls of different kinds fit. Ask which kind they mean.")
        return rank(good), AMBIGUOUS, " ".join(notes)
    group = sorted((c for c in good if (c.source, c.role) == kinds[0]), key=_reading_order)
    at = len(group) - 1 if pick.index == -1 else pick.index - 1
    if not 0 <= at < len(group):
        if truncated and group[0].source == UIA:
            notes.append(CUT_NOTE.format(limit=uia.MAX_ELEMENTS, word=pick.word))
            return [], NONE, " ".join(notes)
        notes.append(f"Only {len(group)} fit{'s' if len(group) != 1 else ''} when counted in reading order: "
                     f"there is no {pick.word} one.")
        return [], NONE, " ".join(notes)
    chosen = group[at]
    if truncated and chosen.source == UIA:
        notes.append(CUT_NOTE.format(limit=uia.MAX_ELEMENTS, word=pick.word))
        return [chosen, *[c for c in group if c is not chosen]][:MAX_CANDIDATES], AMBIGUOUS, " ".join(notes)
    what = (chosen.role or "control") if chosen.source == UIA else "text"
    notes.append(f"Counted in reading order (top to bottom, then left to right): the {pick.word} of {len(group)} "
                 f"that fit ({what}).")
    return [chosen, *[c for c in group if c is not chosen]][:MAX_CANDIDATES], ONE, " ".join(notes)


def check_query(query: Any) -> str:
    text = " ".join(str(query or "").split())
    if not words(text):
        raise ValueError("Give the name or the words shown on the control.")
    if len(text) > QUERY_MAX_CHARS:
        raise ValueError(f"Give at most {QUERY_MAX_CHARS} characters: the name or the words on the control, not a description.")
    return text


# ── Resolving (the readers are given: tests use fakes) ──────────────────────

UiaReader = Callable[[], Awaitable[tuple["uia.Snapshot | None", str]]]
OcrReader = Callable[[], Awaitable[tuple["OcrResult | None", "Area | None", str]]]


Pause = Callable[[float], Awaitable[Any]]


async def resolve(query: Any, *, read_uia: UiaReader | None, read_ocr: OcrReader | None, role: Any = None,
                  check: Callable[[], None] | None = None, wait_s: float = 0.0, pause: Pause | None = None,
                  clock: Callable[[], float] = time.monotonic) -> Resolution:
    """Every candidate for `query`, ranked, and the verdict. UI Automation first; OCR only when it
    found nothing good enough.

    `read_uia()` -> (snapshot or None, note): the window in front's controls; a note says why none.
    `read_ocr()` -> (OCR result or None, the area read, note).
    `check()` raises when the work was stopped (between the two reads, and after each wait).

    With a `role`, OCR is not read: text read off the screen has no kind, so it can never be the
    "button" (or other kind) that was asked for.

    With `wait_s` and `pause`, a lookup that found nothing is made again until `wait_s` is used up:
    `pause(seconds)` waits at most that long and may return sooner (the screen changed)."""
    text = check_query(query)
    started = clock()
    tries = 0
    while True:
        res = await _resolve_once(text, read_uia, read_ocr, role, check)
        tries += 1
        waited = clock() - started
        if res.status != NONE or wait_s <= 0 or pause is None:
            if tries > 1:
                res = _noted(res, f"It was not there at first; it was found after {waited:.1f} s.")
            return res
        left = started + wait_s - clock()
        if left <= 0:
            return _noted(res, f"Looked again for {wait_s:g} s; it did not appear.") if tries > 1 else res
        await pause(min(POLL_S, left))
        if check is not None:
            check()


def _noted(res: Resolution, note: str) -> Resolution:
    return Resolution(res.query, res.candidates, res.status, (*res.notes, note), res.sources, res.snapshot)


async def _resolve_once(text: str, read_uia: UiaReader | None, read_ocr: OcrReader | None, role: Any,
                        check: Callable[[], None] | None) -> Resolution:
    notes: list[str] = []
    sources: list[str] = []
    found: list[Candidate] = []
    used_snap = None
    if read_uia is not None:
        snap, note = await read_uia()
        if check is not None:
            check()
        if note:
            notes.append(note)
        if snap is not None:
            sources.append(UIA)
            used_snap = snap
            found.extend(uia_candidates(snap, text, role))
    # An ordinal ("the second result") is counted only when no control is itself named that ("First name").
    pick = ordinal(text)
    counting = pick is not None and not any(c.confidence >= CLICK_MIN for c in found)
    asked_roles = uia.roles_for(role)
    named_roles = asked_roles if asked_roles is not None else (pick.roles if pick is not None else None)
    lookup = text
    if counting and pick is not None:
        lookup = pick.rest
        if lookup:
            found = [c for c in uia_candidates(used_snap, lookup, None) if named_roles is None or c.role in named_roles]
        else:
            found = role_candidates(used_snap, named_roles or frozenset())
    kind_asked = asked_roles is not None or (counting and named_roles is not None)
    enough = any(c.source == UIA and c.confidence >= UIA_ENOUGH for c in found)
    if read_ocr is not None and enough:
        notes.append(SCOPE_NOTE)
    elif read_ocr is not None and kind_asked:
        notes.append(ROLE_NOTE)
    elif read_ocr is not None and lookup:
        result, area, note = await read_ocr()
        if check is not None:
            check()
        if note:
            notes.append(note)
        if result is not None and area is not None:
            sources.append(OCR)
            found.extend(ocr_candidates(result, area, lookup))
    if counting and pick is not None:
        if not lookup and named_roles is None:
            notes.append(f'"{clean(pick.word)}" of what: give the kind of control ("the {clean(pick.word)} link") or its name.')
            return Resolution(text, (), NONE, tuple(notes), tuple(sources), used_snap)
        picked, status, note = count(pick, found, kind_named=named_roles is not None,
                                     truncated=bool(getattr(used_snap, "truncated", False)))
        if note:
            notes.append(note)
        if status == NONE and not lookup and named_roles == ENTRY_ROLES and used_snap is not None \
                and any(e.role == "Hyperlink" for e in used_snap.elements):
            notes.append(ENTRY_NOTE)
        return Resolution(text, tuple(picked), status, tuple(notes), tuple(sources), used_snap)
    ranked = rank(found)
    ranked, status, note = with_layer_first(ranked, verdict(ranked))
    if note:
        notes.append(note)
    return Resolution(text, tuple(ranked), status, tuple(notes), tuple(sources), used_snap)


def find_again(before: Candidate, again: Resolution, move_px: int = MOVE_PX) -> tuple[Candidate | None, str | None]:
    """The re-find right before a click. (the candidate now, None) when it is still the one good fit in
    the same place; (None, why not) otherwise."""
    what = before.describe()
    if again.status == NONE:
        return None, f"The {what} is not there any more"
    same = [c for c in again.candidates if c.source == before.source and norm(c.name) == norm(before.name)
            and (before.source != UIA or c.role == before.role)]
    if before.source == UIA and before.handle and again.best is not None and again.best.source == UIA \
            and again.best.handle and again.best.handle != before.handle:
        return None, f"A different window is in front now than when the {what} was found"
    if not same:
        return None, f"The {what} is not there any more"
    ox, oy = before.center()

    def distance(c: Candidate) -> int:
        x, y = c.center()
        return abs(x - ox) + abs(y - oy)

    now = min(same, key=distance)
    width = (now.rect[2] - now.rect[0]) - (before.rect[2] - before.rect[0])
    height = (now.rect[3] - now.rect[1]) - (before.rect[3] - before.rect[1])
    if distance(now) > move_px or abs(width) > move_px or abs(height) > move_px:
        return None, f"The {what} moved since it was found"
    if again.status == AMBIGUOUS or again.best is not now:
        return None, f"Something else on the screen now fits as well as, or better than, the {what}"
    if not now.enabled:
        return None, f"The {what} is disabled (greyed out) now"
    return now, None

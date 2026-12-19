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

Names and text come from the screen: they are untrusted, cleaned to one line and cut before
anything shows them. Every threshold below is a first value, not tuned on real screens yet.

The ranking is pure and tested with fake UI Automation trees and fake OCR results
(tests/test_vision_resolve.py). All of this file is original code written for this project.
"""

from __future__ import annotations

import re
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
                             snap.window or None, bool(element.enabled), True, element))
    return out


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


async def resolve(query: Any, *, read_uia: UiaReader | None, read_ocr: OcrReader | None, role: Any = None,
                  check: Callable[[], None] | None = None) -> Resolution:
    """Every candidate for `query`, ranked, and the verdict. UI Automation first; OCR only when it
    found nothing good enough.

    `read_uia()` -> (snapshot or None, note): the window in front's controls; a note says why none.
    `read_ocr()` -> (OCR result or None, the area read, note).
    `check()` raises when the work was stopped (between the two reads).

    With a `role`, OCR is not read: text read off the screen has no kind, so it can never be the
    "button" (or other kind) that was asked for."""
    text = check_query(query)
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
    enough = any(c.source == UIA and c.confidence >= UIA_ENOUGH for c in found)
    if read_ocr is not None and enough:
        notes.append(SCOPE_NOTE)
    elif read_ocr is not None and uia.roles_for(role) is not None:
        notes.append(ROLE_NOTE)
    elif read_ocr is not None:
        result, area, note = await read_ocr()
        if check is not None:
            check()
        if note:
            notes.append(note)
        if result is not None and area is not None:
            sources.append(OCR)
            found.extend(ocr_candidates(result, area, text))
    ranked = rank(found)
    return Resolution(text, tuple(ranked), verdict(ranked), tuple(notes), tuple(sources), used_snap)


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

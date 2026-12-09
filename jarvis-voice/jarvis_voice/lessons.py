# Ported from the owner's red-hawk repo (core/lessons.py, with the core/reflexion.py idea).
"""Lessons from failures: Jarvis stops walking into the same wall twice.

    a tool step fails → CLASSIFY it → STORE one short lesson (de-duplicated) → next turn, the few
    lessons that fit what the user just said ride along as one engine note.

What changed from red-hawk, on purpose:
  * No extra brain call to "distil" a lesson. A failure is classified by fixed rules (the same
    wording errors.py already sorts provider failures by, plus the app's own tool failures), and the
    lesson is a fixed sentence for that class with the tool's name in it. So a lesson never carries
    the user's words, file names, mail subjects or the raw error text: only the tool name and the
    kind of failure. Nothing here needs the taint gate (no outside text is ever stored or shown).
  * Choices are not failures. "The user did not approve it", "Jarvis is locked", "stopped by the
    user" teach nothing and are never stored.
  * Capped (MAX_LESSONS) and decaying: each lesson's weight halves every HALF_LIFE_DAYS since it
    last happened, and a lesson not seen for FORGET_DAYS is dropped.
  * The app owns the switch: <agent home>/lessons/settings.json {"enabled": bool, "cleared_at": ms}
    (electron/services/lessons-store.js; Settings → Brain → Lessons from failures). No file = on.
    Clearing deletes lessons.json and stamps cleared_at, so a lesson this engine held in memory
    while the user cleared is not written back.

Files: <agent home>/lessons/lessons.json (this module writes it, atomically).
"""

from __future__ import annotations

import json
import math
import os
import re
import tempfile
import threading
import time
from dataclasses import dataclass
from typing import Any, Iterable

from jarvis_voice.config import agent_home

MAX_LESSONS = 30
HALF_LIFE_DAYS = 14.0
FORGET_DAYS = 45.0
# At most this many lessons ride along with one user line.
NOTE_LIMIT = 3
# A lesson with no word in common with the line still rides along when it is this fresh and repeated.
RECENT_SECS = 3 * 86400
_DAY = 86400.0
_LOCK = threading.Lock()

# ── what kind of failure ─────────────────────────────────────────────────────

# Not failures of the tool: the user's own choice, the lock, a stop. Never a lesson.
_CHOICES = re.compile(
    r"did not approve|didn't approve|not approved|declined|was not done|was NOT done|is locked|"
    r"locked; nothing|unlock (?:it|jarvis) first|stopped by the user|user stopped|interrupted|cancell?ed by",
    re.I,
)

# The app's own tool failures (services/tools/*, electron fs-policy, safe-fetch), first match wins.
_TOOL_HINTS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("not_connected", ("not connected", "no mail or calendar account", "connect it again", "not set up")),
    ("refused", ("outside_allowed", "only files in your user folders", "not accessible", "holds secrets",
                 "access is denied", "permission denied", "eacces", "eperm", "cannot be read", "refused")),
    ("not_found", ("not found", "no such file", "does not exist", "cannot find", "enoent", "file not found",
                   "path does not exist")),
    ("too_large", ("too large", "is larger than", "exceeds the", "the limit is")),
    ("timeout", ("did not finish in time", "timed out", "timeout", "took too long")),
    ("bad_args", ("bad arguments", "invalid input", "invalid argument", "is required", "must be a", "validation")),
    ("unsupported", ("not available in this interface", "not available here", "not supported", "unsupported")),
)

# errors.py's provider classes that are worth a lesson about a TOOL (keys, limits, the network).
_PROVIDER = {"network": "network", "rate_limit": "rate_limit", "daily_quota": "rate_limit",
             "key_invalid": "key", "no_credit": "key", "overloaded": "network"}

LESSONS = {
    "not_found": "When {tool} says something was not found, check the exact name or path first (list or search) instead of guessing again.",
    "refused": "{tool} only works in allowed places (the user's own folders, never secrets or app data): choose an allowed place or tell the user; do not retry the same one.",
    "too_large": "{tool} refused something too large before: ask for a smaller part instead of the whole thing.",
    "timeout": "{tool} has run out of time before: ask for less at once, and if it times out again tell the user instead of repeating it.",
    "bad_args": "{tool} rejected its arguments before: send only the documented fields, in the documented form.",
    "unsupported": "{tool} is not available here: offer another way instead of calling it again.",
    "not_connected": "{tool} needs an account or service that was not connected: tell the user where to connect it instead of trying again.",
    "network": "{tool} failed on the network before: if it fails again, say the connection is the problem instead of retrying many times.",
    "rate_limit": "{tool} hit a usage limit before: do not call it again in quick repeats; tell the user it is limited for now.",
    "key": "{tool} failed because a key or sign-in was rejected: tell the user to check it in Settings; retrying will not help.",
}

# Words that say what a tool is about, so "find my report" meets a Glob lesson (keyword overlap).
_TOOL_WORDS = {
    "read": "file open read look", "write": "file save write create", "edit": "file change edit fix",
    "multiedit": "file change edit", "glob": "file find folder list", "grep": "search find text file",
    "powershell": "command run shell install program", "bash": "command run shell install program",
    "webfetch": "web page site link url", "websearch": "web search news",
}

_STOP = {"the", "a", "an", "to", "of", "in", "on", "for", "and", "or", "is", "was", "with", "tool",
         "failed", "error", "none", "not", "my", "me", "it", "this", "that", "please", "can", "you"}
_WORD = re.compile(r"[a-z0-9]{3,}")


def _words(text: str) -> set[str]:
    return {w for w in _WORD.findall(str(text or "").lower()) if w not in _STOP}


def tool_words(tool: str) -> set[str]:
    name = str(tool or "").lower()
    return _words(name.replace("_", " ")) | _words(_TOOL_WORDS.get(name, ""))


def classify(text: Any) -> str | None:
    """The kind of failure, or None (a choice, or nothing general to learn)."""
    body = " ".join(str(text or "").split())
    if not body or _CHOICES.search(body):
        return None
    lowered = body.lower()
    for kind, hints in _TOOL_HINTS:
        if any(hint in lowered for hint in hints):
            return kind
    try:
        from jarvis_voice import errors  # the engine's own provider wording (pipecat loads with it)

        suffix = errors._suffix(body, None, cloud=False)  # noqa: SLF001 — same table, one source
    except Exception:  # noqa: BLE001
        return None
    return _PROVIDER.get(suffix)


# ── storage ──────────────────────────────────────────────────────────────────


def folder() -> str:
    return os.path.join(agent_home(), "lessons")


def _read_json(path: str) -> Any:
    try:
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return None


def settings(where: str | None = None) -> dict[str, Any]:
    raw = _read_json(os.path.join(where or folder(), "settings.json"))
    raw = raw if isinstance(raw, dict) else {}
    cleared = raw.get("cleared_at")
    return {
        "enabled": raw.get("enabled") is not False,
        "cleared_at": float(cleared) / 1000.0 if isinstance(cleared, (int, float)) and cleared > 0 else 0.0,
    }


def enabled(where: str | None = None) -> bool:
    return settings(where)["enabled"]


@dataclass
class Lesson:
    tool: str
    kind: str
    count: int
    first: float
    last: float

    @property
    def sig(self) -> str:
        return f"{self.tool.lower()}|{self.kind}"

    @property
    def text(self) -> str:
        return LESSONS[self.kind].format(tool=self.tool)

    def weight(self, now: float) -> float:
        age = max(0.0, now - self.last) / _DAY
        return self.count * math.pow(0.5, age / HALF_LIFE_DAYS)

    def as_json(self) -> dict[str, Any]:
        # Milliseconds, like the app's own clocks (lessons-store.js shows them).
        return {"tool": self.tool, "kind": self.kind, "lesson": self.text, "count": self.count,
                "first": int(self.first * 1000), "last": int(self.last * 1000)}


_TOOL_NAME = re.compile(r"^[A-Za-z][A-Za-z0-9_.-]{0,63}$")


def _parse(item: Any) -> Lesson | None:
    if not isinstance(item, dict):
        return None
    tool, kind = str(item.get("tool") or ""), str(item.get("kind") or "")
    if not _TOOL_NAME.match(tool) or kind not in LESSONS:
        return None
    try:
        count = max(1, int(item.get("count") or 1))
        first = float(item.get("first") or 0) / 1000.0
        last = float(item.get("last") or 0) / 1000.0
    except (TypeError, ValueError):
        return None
    return Lesson(tool, kind, count, first, max(first, last))


def load(where: str | None = None, now: float | None = None) -> list[Lesson]:
    where = where or folder()
    now = time.time() if now is None else now
    cleared = settings(where)["cleared_at"]
    raw = _read_json(os.path.join(where, "lessons.json"))
    items = raw.get("lessons") if isinstance(raw, dict) else None
    out: dict[str, Lesson] = {}
    for item in items if isinstance(items, list) else []:
        lesson = _parse(item)
        if lesson is None or lesson.first <= cleared or now - lesson.last > FORGET_DAYS * _DAY:
            continue
        # A broken or hand-edited file may hold one lesson twice: keep the stronger.
        if lesson.sig not in out or out[lesson.sig].count < lesson.count:
            out[lesson.sig] = lesson
    return list(out.values())


def _save(where: str, lessons: Iterable[Lesson]) -> None:
    os.makedirs(where, exist_ok=True)
    body = json.dumps({"version": 1, "lessons": [item.as_json() for item in lessons]}, ensure_ascii=False, indent=1)
    handle, tmp = tempfile.mkstemp(prefix=".lessons-", suffix=".tmp", dir=where)
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as out:
            out.write(body)
        os.replace(tmp, os.path.join(where, "lessons.json"))
    except OSError:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def record(tool: str, text: Any, *, where: str | None = None, now: float | None = None) -> Lesson | None:
    """One failed tool step. Returns the stored (new or strengthened) lesson, or None.

    Never raises: learning must not break a turn."""
    try:
        where = where or folder()
        now = time.time() if now is None else now
        name = str(tool or "").strip()
        if not _TOOL_NAME.match(name) or not enabled(where):
            return None
        kind = classify(text)
        if kind is None:
            return None
        with _LOCK:
            lessons = load(where, now)
            found = next((item for item in lessons if item.sig == f"{name.lower()}|{kind}"), None)
            if found is not None:
                found.count += 1
                found.last = now
            else:
                found = Lesson(name, kind, 1, now, now)
                lessons.append(found)
            if len(lessons) > MAX_LESSONS:
                lessons.sort(key=lambda item: item.weight(now), reverse=True)
                keep = lessons[:MAX_LESSONS]
                if found not in keep:  # the newest always stays; the weakest old one goes
                    keep[-1] = found
                lessons = keep
            _save(where, lessons)
        return found
    except Exception:  # noqa: BLE001
        return None


# ── retrieve / inject ────────────────────────────────────────────────────────


def relevant(query: str, n: int = NOTE_LIMIT, *, where: str | None = None, now: float | None = None,
             skip: Iterable[str] = ()) -> list[Lesson]:
    """The lessons that fit this line: word overlap with the tool, then fresh repeated ones."""
    now = time.time() if now is None else now
    skipped = set(skip)
    lessons = [item for item in load(where, now) if item.sig not in skipped]
    if not lessons or n <= 0:
        return []
    asked = _words(query)
    scored: list[tuple[float, Lesson]] = []
    for item in lessons:
        overlap = len(asked & tool_words(item.tool))
        if overlap:
            scored.append((overlap + item.weight(now), item))
        elif item.count >= 2 and now - item.last <= RECENT_SECS:
            scored.append((item.weight(now) / 10.0, item))
    scored.sort(key=lambda pair: pair[0], reverse=True)
    return [item for _, item in scored[:n]]


def note_for(query: str, shown: set[str], *, where: str | None = None, now: float | None = None) -> str:
    """The engine note for this user line ('' = nothing fits). Each lesson rides along once per session."""
    try:
        if not enabled(where):
            return ""
        picked = relevant(query, where=where, now=now, skip=shown)
    except Exception:  # noqa: BLE001
        return ""
    if not picked:
        return ""
    shown.update(item.sig for item in picked)
    lines = "\n".join(f"- {item.text}" for item in picked)
    return f"[Engine note, not their words: lessons from earlier tool failures on this PC:\n{lines}]"

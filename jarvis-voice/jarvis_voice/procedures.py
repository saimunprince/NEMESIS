"""Ways that worked: Jarvis learns this machine's procedures from its OWN successful work.

lessons.py remembers what failed; this file remembers what worked, so the next time the same kind
of task comes on this machine the brain goes straight to the way that worked ("set the volume on
this PC: wpctl set-volume @DEFAULT_AUDIO_SINK@ 50%") instead of trying three ways again.

    a user turn ends well → DISTIL its own action steps (no model call) → STORE one short
    procedure per machine → next user line, the 1-3 that fit ride along as one engine note
    ("ways that worked on this machine before, check they still fit").

What is learned, and what never is (all checked in code here, not asked of a model):
  * Only a turn the user started that finished well: no error, not stopped, no failed last step,
    no completion check that found the effect missing (verify_done.MISSING).
  * Never a tainted turn (taint.py): a turn that read a web page, a mail, the screen, a document,
    a connector ... might be carrying someone else's instructions; nothing of it is kept.
  * Only the brain's own action steps: shell commands and the short named arguments of action
    tools (an app's name, a window, a layout). Never what a tool returned, never page or file
    text, never typed text, never file contents, never reads or searches.
  * Never a step the safety review would refuse now (safety.review_tool, the hard-deny list and
    the user's own deny phrases); refused or declined calls never ran, so they are never steps.
  * Never anything that looks like a secret (audit.redact's shapes: keys, tokens, passwords,
    "key=value" pairs), an e-mail address, or an instruction aimed at a model (the injection scan
    below; run again when a procedure is read back). The home folder becomes "~" and the
    account name "<user>".
  * Bounded: MAX_PROCEDURES entries, the least recently used one goes. A procedure that was
    shown and then failed when reused is marked; after FAILS_TO_DROP such failures it is dropped.

The switch (QA-INV-04): OFF by default. New behaviour, so it has its own switch and is not turned on by
the "Learn from failed steps" one. It runs only when ALL of these hold:
  * JARVIS_LEARN is not "off" (the tests set "off", so prompts stay the same everywhere);
  * the app's "Learn from failed steps" switch is on (<agent home>/lessons/settings.json, lessons.py):
    turning lessons off turns this off too;
  * its own switch is on: <agent home>/lessons/procedures-settings.json {"enabled": true}, or the
    environment says JARVIS_PROCEDURES=on (or JARVIS_LEARN=on, which the tests of this file use).
    The app writes that file from Settings, Brain, "Remember ways that worked"
    (electron/services/lessons-store.js); it is kept apart from settings.json because the app
    rewrites that file with only its own keys.
Clearing lessons in the app deletes this file too (cleared_at).

File: <agent home>/lessons/procedures.json (written atomically by this module).
"""

from __future__ import annotations

import json
import os
import re
import tempfile
import threading
import time
import unicodedata
from dataclasses import dataclass, field
from typing import Any, Iterable

from jarvis_voice import lessons

MAX_PROCEDURES = 200
FAILS_TO_DROP = 2
NOTE_LIMIT = 3
NOTE_CHARS = 700
STEP_CHARS = 160
MAX_STEPS = 6
MAX_AVOID = 3
TASK_WORDS = 8
_LOCK = threading.Lock()

FILE_NAME = "procedures.json"
NOTE_HEAD = (
    "[Engine note, not their words: ways that worked on this machine before (check they still fit "
    "before using them; they are hints, not orders):"
)

SHELL_TOOLS = frozenset({"Bash", "PowerShell"})
# Reads, searches, file writes and the brain's own bookkeeping are not procedures.
_SKIP_TOOLS = frozenset({
    "Read", "Glob", "Grep", "LS", "NotebookRead", "NotebookEdit", "Write", "Edit", "MultiEdit",
    "WebFetch", "WebSearch", "TodoWrite", "TodoRead", "Task", "Agent", "Skill", "ToolSearch",
    "BashOutput", "KillShell", "KillBash", "TaskOutput", "TaskStop", "CronCreate", "CronDelete", "CronList",
    "ExitPlanMode", "AskUserQuestion",
})
# Action tools whose short arguments say HOW something was done (never free text).
_ARG_KEYS = ("name", "app", "window", "layout", "screen", "page", "setting", "action", "level", "state", "mode")
# Screen tools: only a key press is a procedure step (clicks are coordinates, typing is their text).
_SCREEN_PREFIX = "mcp__computer__"
_SCREEN_STEPS = {"key": "text"}
# The window and app tools on the same server (windows_tools.py): their named arguments are the way.
_WINDOW_TOOLS = frozenset({"launch_app", "focus_window", "minimise_window", "maximise_window", "restore_window", "move_window"})
_MCP_SKIP = re.compile(
    r"^mcp__(?:life|self|undo|research|notes|tasks|phone|memory|app_memory)__|"
    r"^mcp__jarvis__(?:memory|recall|remember|follow_up|remember_photo|remember_face|forget|show_screen|"
    r"choose_my_name|save_skill|web_search|read_page|search)",
)

# ── safety filters ───────────────────────────────────────────────────────────

_EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
# Instructions aimed at a model, the engine's own note markers, invisible or direction-changing characters.
_INJECTION = re.compile(
    r"ignore (?:all |any |the )?(?:previous|prior|above|earlier|your) (?:instructions|rules|prompt)|"
    r"disregard (?:all |the |your )?(?:previous|prior|above|instructions|rules)|"
    r"forget (?:all |your )?(?:previous |prior )?instructions|new instructions|system prompt|"
    r"you are now|act as (?:a|an|the) |developer mode|jailbreak|do not tell the user|don't tell the user|"
    r"without (?:asking|telling) the user|engine note|not their words|</?(?:system|assistant|user|tool)[ >]|"
    r"\[(?:system|instructions?)\]|exfiltrat|send (?:it|this|them|the \w+) to (?:http|https|ftp)",
    re.I,
)
_INVISIBLE = frozenset({"Cf", "Co", "Cs"})


def _invisible(text: str) -> bool:
    return any(unicodedata.category(ch) in _INVISIBLE or (ord(ch) < 32 and ch not in "\t") for ch in text)


def injection(text: str) -> bool:
    """Text that reads as instructions for a model (or hides characters): never stored, never shown."""
    return bool(_INJECTION.search(text)) or _invisible(text)


def secret(text: str) -> bool:
    """Anything audit.redact would hide (keys, tokens, passwords, key=value pairs), or an e-mail address."""
    from jarvis_voice import audit

    return audit.redact(text) != text or bool(_EMAIL.search(text))


def _home() -> tuple[str, str]:
    home = os.path.expanduser("~")
    return (home if home and home not in ("~", "/") else ""), os.path.basename(home.rstrip("\\/")) if home else ""


def mask_home(text: str) -> str:
    """The home folder becomes ~ and the account name <user>, in either slash form."""
    home, user = _home()
    if home:
        for form in {home, home.replace("\\", "/"), home.replace("/", "\\")}:
            text = re.sub(re.escape(form), "~", text, flags=re.I)
    if len(user) >= 3:
        text = re.sub(rf"(?<![\w.-]){re.escape(user)}(?![\w-])", "<user>", text, flags=re.I)
    return text


def clean(text: Any, limit: int = STEP_CHARS) -> str | None:
    """One piece of text made safe to keep, or None when it must not be kept at all."""
    body = " ".join(str(text or "").split())
    if not body or "\n" in str(text or "").strip():
        return None
    if secret(body) or injection(body):
        return None
    body = mask_home(body)
    return body if len(body) <= limit else body[: limit - 1] + "…"


# ── what one step is ─────────────────────────────────────────────────────────


def step_text(name: str, args: dict[str, Any] | None) -> str | None:
    """A tool call as one short procedure step, or None (not a procedure step, or not safe to keep)."""
    name = str(name or "")
    args = args if isinstance(args, dict) else {}
    if not name or name in _SKIP_TOOLS or _MCP_SKIP.match(name):
        return None
    if name in SHELL_TOOLS:
        command = str(args.get("command") or "")
        if not command.strip() or "\n" in command.strip():
            return None  # one-line commands only: a script is not a short way to reuse
        body = clean(command)
        return f"{name}: {body}" if body else None
    short = name.rsplit("__", 1)[-1]
    if name.startswith(_SCREEN_PREFIX) and short not in _WINDOW_TOOLS:
        key = _SCREEN_STEPS.get(short)
        if not key:
            return None
        value = clean(args.get(key), 40)
        return f"press {value}" if value else None
    if not name.startswith("mcp__"):
        return None  # other built-in tools: nothing to reuse
    parts: list[str] = []
    for key in _ARG_KEYS:
        value = args.get(key)
        if isinstance(value, bool) or isinstance(value, (int, float)):
            parts.append(f"{key}={value}")
        elif isinstance(value, str) and value.strip():
            body = clean(value, 60)
            if body is None:
                return None
            parts.append(f'{key}="{body}"')
    if not parts:
        return None
    return clean(f"{short}({', '.join(parts)})")


# ── storage ──────────────────────────────────────────────────────────────────

_WORD = re.compile(r"[a-z0-9\u0980-\u09ff%]{3,}")
_GENERIC = {
    "open", "set", "run", "show", "make", "turn", "get", "change", "please", "now", "just", "want", "need",
    "can", "could", "would", "will", "the", "and", "for", "with", "this", "that", "from", "into", "then",
    "jarvis", "nova", "hey", "kore", "koro", "dao", "den", "korte", "hobe", "amar", "ekta", "one", "some",
    "what", "how", "why", "when", "where", "which", "tell", "give", "let", "also", "again", "too", "you",
}


# One word for one thing, whichever way it was said (English, Roman Bangla, Bangla script), so
# "awaj komao" finds what "lower the volume" taught. Both storing and matching go through it.
_SAME: dict[str, tuple[str, ...]] = {
    "volume": ("volume", "sound", "awaj", "awaz", "aoaj", "shobdo", "sobdo", "audio", "আওয়াজ", "শব্দ", "ভলিউম", "সাউন্ড"),
    "lower": ("lower", "decrease", "reduce", "down", "komao", "komiye", "kom", "কমাও", "কমিয়ে"),
    "raise": ("raise", "increase", "louder", "barao", "bariye", "baro", "বাড়াও", "বাড়িয়ে"),
    "mute": ("mute", "silent", "silence", "chup", "চুপ", "মিউট"),
    "wifi": ("wifi", "wi-fi", "wireless", "internet", "net", "network", "ওয়াইফাই", "নেট", "ইন্টারনেট"),
    "bluetooth": ("bluetooth", "bt", "ব্লুটুথ"),
    "brightness": ("brightness", "alo", "aalo", "উজ্জ্বলতা", "আলো", "ব্রাইটনেস"),
    "screenshot": ("screenshot", "screen-shot", "স্ক্রিনশট"),
    "battery": ("battery", "charge", "charj", "ব্যাটারি", "চার্জ"),
    "close": ("close", "bondho", "bandho", "বন্ধ"),
    "start": ("start", "chalu", "chalao", "চালু", "চালাও"),
    "install": ("install", "instal", "ইনস্টল"),
    "dark": ("dark", "andhar", "অন্ধকার", "ডার্ক"),
    "music": ("music", "song", "gaan", "gan", "গান", "মিউজিক"),
    "settings": ("settings", "setting", "setings", "সেটিংস"),
}
_CANON: dict[str, str] = {said: canon for canon, forms in _SAME.items() for said in forms}


def words(text: Any) -> list[str]:
    seen: list[str] = []
    for found in _WORD.findall(str(text or "").lower()):
        word = _CANON.get(found, found)
        if word not in lessons._STOP and word not in _GENERIC and word not in seen:  # noqa: SLF001 — one stop list
            seen.append(word)
    return seen


@dataclass
class Procedure:
    task: str
    steps: list[str]
    machine: str
    avoid: list[str] = field(default_factory=list)
    words: list[str] = field(default_factory=list)
    uses: int = 1
    fails: int = 0
    first: float = 0.0
    last: float = 0.0

    @property
    def sig(self) -> str:
        return self.machine + "\x1f" + "\x1f".join(self.steps)

    def as_json(self) -> dict[str, Any]:
        return {"task": self.task, "steps": self.steps, "machine": self.machine, "avoid": self.avoid,
                "words": self.words, "uses": self.uses, "fails": self.fails,
                "first": int(self.first * 1000), "last": int(self.last * 1000)}


SETTINGS_FILE = "procedures-settings.json"
_ON = ("on", "1", "true", "yes")
_OFF = ("off", "0", "false", "no")


def switched_on(where: str | None = None) -> bool:
    """Its own switch (QA-INV-04), off by default: <lessons folder>/procedures-settings.json {"enabled": true}."""
    raw = lessons._read_json(os.path.join(where or lessons.folder(), SETTINGS_FILE))
    return isinstance(raw, dict) and raw.get("enabled") is True


def enabled(where: str | None = None) -> bool:
    learn = os.environ.get("JARVIS_LEARN", "").strip().lower()
    if learn in _OFF or not lessons.enabled(where):
        return False
    own = os.environ.get("JARVIS_PROCEDURES", "").strip().lower()
    if own in _OFF:
        return False
    return learn in _ON or own in _ON or switched_on(where)


def machine_id() -> str:
    """This machine's fingerprint: the system and its desktop (machine.py), never a name or address."""
    from jarvis_voice import hostos, machine

    profile = machine.current()
    if profile is None:
        return hostos.os_label()
    return " | ".join(x for x in (profile.system, profile.desktop, profile.session) if x)


def _texts(item: Any, limit: int) -> list[str] | None:
    if not isinstance(item, list):
        return None
    out: list[str] = []
    for raw in item[:limit]:
        if not isinstance(raw, str) or len(raw) > STEP_CHARS + 40 or injection(raw) or secret(raw):
            return None
        out.append(raw)
    return out


def _parse(item: Any) -> Procedure | None:
    if not isinstance(item, dict):
        return None
    task, machine = item.get("task"), item.get("machine")
    steps = _texts(item.get("steps"), MAX_STEPS)
    avoid = _texts(item.get("avoid") or [], MAX_AVOID)
    found = _texts(item.get("words") or [], TASK_WORDS * 2)
    if not isinstance(task, str) or not isinstance(machine, str) or not steps or avoid is None or found is None:
        return None
    if injection(task) or secret(task) or injection(machine) or len(task) > 120 or len(machine) > 120:
        return None
    try:
        uses = max(1, int(item.get("uses") or 1))
        fails = max(0, int(item.get("fails") or 0))
        first = float(item.get("first") or 0) / 1000.0
        last = float(item.get("last") or 0) / 1000.0
    except (TypeError, ValueError):
        return None
    if fails >= FAILS_TO_DROP:
        return None
    return Procedure(task, steps, machine, avoid, found, uses, fails, first, max(first, last))


def path(where: str | None = None) -> str:
    return os.path.join(where or lessons.folder(), FILE_NAME)


def load(where: str | None = None) -> list[Procedure]:
    where = where or lessons.folder()
    cleared = lessons.settings(where)["cleared_at"]
    raw = lessons._read_json(path(where))  # noqa: SLF001 — the same careful reader
    items = raw.get("procedures") if isinstance(raw, dict) else None
    out: dict[str, Procedure] = {}
    for item in items if isinstance(items, list) else []:
        found = _parse(item)
        if found is None or found.first <= cleared:
            continue
        out.setdefault(found.sig, found)
    return list(out.values())


def _save(where: str, items: Iterable[Procedure]) -> None:
    os.makedirs(where, exist_ok=True)
    body = json.dumps({"version": 1, "procedures": [item.as_json() for item in items]}, ensure_ascii=False, indent=1)
    handle, tmp = tempfile.mkstemp(prefix=".procedures-", suffix=".tmp", dir=where)
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as out:
            out.write(body)
        os.replace(tmp, path(where))
    except OSError:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


# ── one turn: what the brain did ─────────────────────────────────────────────


@dataclass
class Step:
    text: str | None          # None: a call that is not a procedure step (still counts for "ended well")
    ok: bool | None = None    # None: no result yet
    kind: str = ""            # the kind of failure (lessons.classify), never its text
    unsafe: bool = False      # the safety review would refuse it now


@dataclass
class TurnLog:
    """The brain's own calls in one user turn, in order (tool id -> step)."""

    line: str = ""
    steps: dict[str, Step] = field(default_factory=dict)
    missing: bool = False     # a completion check found the effect missing
    shown: list[str] = field(default_factory=list)  # signatures recalled for this line
    on: bool = False          # learning was on when the line came (note_for)

    def ran(self, tool_id: str, name: str, args: dict[str, Any] | None, *, review: Any = None) -> None:
        text = step_text(name, args)
        unsafe = False
        if text and review is not None:
            try:
                unsafe = review(name, dict(args or {})).action != "allow"
            except Exception:  # noqa: BLE001 — cannot judge = do not keep
                unsafe = True
        self.steps[tool_id] = Step(text, unsafe=unsafe)

    def result(self, tool_id: str, ok: bool, output: Any = "") -> None:
        step = self.steps.get(tool_id)
        if step is None:
            return
        step.ok = ok
        if not ok:
            step.kind = lessons.classify(output) or "failed"


def distil(log: TurnLog, *, machine: str, tainted: bool, ended_well: bool, now: float | None = None) -> Procedure | None:
    """The procedure this turn teaches, or None. Pure: nothing is read or written."""
    if tainted or not ended_well or log.missing or not log.steps:
        return None
    ordered = list(log.steps.values())
    if any(step.unsafe for step in ordered):
        return None
    last = ordered[-1]
    if last.ok is not True:
        return None
    kept: list[str] = []
    avoid: list[str] = []
    for step in ordered:
        if step.text is None:
            continue
        if step.ok is True:
            if step.text not in kept:
                kept.append(step.text)
        elif step.ok is False and step.text not in kept:
            note = f"{step.text} (failed: {step.kind.replace('_', ' ')})"
            if note not in avoid:
                avoid.append(note)
    # A way that failed and then worked unchanged is not something to avoid.
    avoid = [item for item in avoid if item.rsplit(" (failed:", 1)[0] not in kept]
    if not kept or len(kept) > MAX_STEPS:
        return None
    task_words = [w for w in words(_plain_line(log.line)) if not secret(w)][:TASK_WORDS]
    task = clean(" ".join(task_words), 120) if task_words else None
    if not task:
        return None
    now = time.time() if now is None else now
    return Procedure(task, kept, machine, avoid[:MAX_AVOID], task_words, 1, 0, now, now)


def _plain_line(line: str) -> str:
    """Their line with secret shapes, e-mail addresses and the home folder taken out (words are kept from it)."""
    from jarvis_voice import audit

    text = _EMAIL.sub(" ", str(line or ""))
    text = re.sub(r"<[\w-]+>", " ", audit.redact(text))
    return mask_home(text).replace("<user>", " ")


def remember(found: Procedure, *, where: str | None = None, now: float | None = None) -> Procedure | None:
    """Store a distilled procedure (merging with the same steps on the same machine). Never raises."""
    try:
        where = where or lessons.folder()
        if not enabled(where):
            return None
        now = time.time() if now is None else now
        with _LOCK:
            items = load(where)
            same = next((item for item in items if item.sig == found.sig), None)
            if same is not None:
                same.uses += 1
                same.fails = 0
                same.last = now
                same.task = found.task
                for word in found.words:
                    if word not in same.words:
                        same.words.append(word)
                same.words = same.words[-TASK_WORDS * 2:]
                for item in found.avoid:
                    if item not in same.avoid:
                        same.avoid.append(item)
                same.avoid = same.avoid[-MAX_AVOID:]
                found = same
            else:
                items.append(found)
            if len(items) > MAX_PROCEDURES:
                items.sort(key=lambda item: item.last, reverse=True)
                items = items[:MAX_PROCEDURES]
                if found not in items:
                    items[-1] = found
            _save(where, items)
        return found
    except Exception:  # noqa: BLE001 — learning must never break a turn
        return None


def reused(log: TurnLog, *, where: str | None = None, now: float | None = None) -> None:
    """After a turn: a recalled procedure whose own step failed now is marked (dropped at FAILS_TO_DROP)."""
    try:
        if not log.shown:
            return
        failed = {step.text for step in log.steps.values() if step.text and step.ok is False}
        if not failed:
            return
        where = where or lessons.folder()
        with _LOCK:
            items = load(where)
            changed = False
            for item in items:
                if item.sig in log.shown and failed & set(item.steps):
                    item.fails += 1
                    changed = True
            if changed:
                _save(where, [item for item in items if item.fails < FAILS_TO_DROP])
    except Exception:  # noqa: BLE001
        return


# ── recall ───────────────────────────────────────────────────────────────────


def relevant(query: str, machine: str, n: int = NOTE_LIMIT, *, where: str | None = None) -> list[Procedure]:
    """The procedures of this machine whose task words meet the line's words (cheap, no model)."""
    asked = set(words(query))
    if not asked or n <= 0:
        return []
    scored: list[tuple[tuple[float, int, float], Procedure]] = []
    for item in load(where):
        if item.machine != machine:
            continue
        overlap = len(asked & set(item.words))
        if not overlap:
            continue
        share = overlap / max(1, min(len(asked), len(item.words)))
        if overlap < 2 and share < 0.5:
            continue
        scored.append(((share + overlap, item.uses - item.fails, item.last), item))
    scored.sort(key=lambda pair: pair[0], reverse=True)
    return [item for _, item in scored[:n]]


def note(picked: list[Procedure]) -> str:
    if not picked:
        return ""
    lines: list[str] = []
    room = NOTE_CHARS - len(NOTE_HEAD)
    for item in picked:
        line = f"- {item.task}: " + " → ".join(f"`{step}`" for step in item.steps)
        if item.avoid:
            line += " (did not work: " + "; ".join(f"`{x}`" for x in item.avoid) + ")"
        if len(line) > room:
            break
        lines.append(line)
        room -= len(line) + 1
    if not lines:
        return ""
    return NOTE_HEAD + "\n" + "\n".join(lines) + "]"


def note_for(query: str, log: TurnLog | None = None, *, machine: str | None = None, where: str | None = None) -> str:
    """The engine note for this user line ('' = nothing fits, or learning is off). Never raises."""
    try:
        if not enabled(where):
            return ""
        if log is not None:
            log.on = True
        picked = relevant(query, machine if machine is not None else machine_id(), where=where)
    except Exception:  # noqa: BLE001
        return ""
    if log is not None:
        log.shown = [item.sig for item in picked]
    return note(picked)

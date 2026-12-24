"""Written from docs/cleanroom/engine-b.md (clean-room, 24 Dec 2026).

Jarvis does not run a scheduler. The Claude Code harness owns reminders through three built-in
tools (CronCreate, CronList, CronDelete), watches the clock itself, and at the right moment feeds
the saved prompt back into the live session like a spoken request. What lives here:

  * the tool names and their status labels;
  * a read-only look at the harness's job file;
  * the moment a one-off reminder goes off, so silence does not end the conversation right before it;
  * a small record of which person set which schedule (People), so its prompt later runs as them.

That record sits in the engine's private home folder, a place shell commands and file tools are
never allowed into.
"""

from __future__ import annotations

import datetime as dt
import json
import os
import tempfile
import time
from typing import Any

_DAY = 86_400

# The harness's three tools, each with the status line the app shows while it runs.
_TOOLS = (
    ("CronCreate", "Setting a reminder"),
    ("CronList", "Checking your reminders"),
    ("CronDelete", "Removing a reminder"),
)
SCHEDULE_TOOLS = tuple(name for name, _ in _TOOLS)
CREATE_TOOL, LIST_TOOL, DELETE_TOOL = SCHEDULE_TOOLS
LABELS = dict(_TOOLS)

# The harness keeps durable jobs in <cwd>/.claude/scheduled_tasks.json.
FILE_PARTS = (".claude", "scheduled_tasks.json")
MAX_FILE_BYTES = 1 << 20      # bigger than this is not read at all
HOLD_SECS = 7200              # keep a quiet conversation open this long before a reminder

# The who store (People).
WHO_FILE = "identity_schedules.json"
WHO_MAX_ENTRIES = 200         # newest kept
WHO_KEEP_SECS = 400 * _DAY    # an entry older than this is forgotten
WHO_HEAD_CHARS = 120          # how much of the prompt identifies a schedule
WHO_MIN_INSIDE_CHARS = 4      # shorter heads only match a fire notice exactly
_WHO_FIELD_CHARS = 80

# Jobs set for :00 or :30 can go off a little ahead of time (about a minute and a half), so a
# moment slightly in the past still counts as the coming one; a fire just missed counts for a minute.
_EARLY_GRACE = 120
_LATE_GRACE = 60


# ── Little helpers ──────────────────────────────────────────────────────────────


def _clock(now: float | None) -> float:
    return time.time() if now is None else now


def _number(value: Any) -> float | None:
    """A real int/float (True and False are not numbers here)."""
    return float(value) if type(value) in (int, float) else None


def _small_json(path: str) -> Any:
    """Parsed JSON from a modest file; None if absent, oversized, unreadable or malformed."""
    try:
        if os.path.getsize(path) > MAX_FILE_BYTES:
            return None
        with open(path, encoding="utf-8") as source:
            return json.loads(source.read())
    except (OSError, ValueError):
        return None


def _list_under(data: Any, field: str) -> list:
    if not isinstance(data, dict):
        return []
    inner = data.get(field)
    return inner if isinstance(inner, list) else []


def _one_line(text: Any) -> str:
    return " ".join(str(text or "").split())


def _head(text: Any) -> str:
    return _one_line(text)[:WHO_HEAD_CHARS]


# ── The harness's job file (looked at, never changed) ───────────────────────────


def file_path(cwd):
    folder = cwd if cwd else os.path.expanduser("~")
    return os.path.join(folder, *FILE_PARTS)


def _usable(task: Any) -> bool:
    return isinstance(task, dict) and all(isinstance(task.get(field), str) for field in ("prompt", "cron", "id"))


def _job(task: dict) -> dict:
    job = {field: task[field] for field in ("id", "cron", "prompt")}
    job["recurring"] = task.get("recurring") is True
    millis = _number(task.get("createdAt"))
    job["created_at"] = millis / 1000 if millis is not None else 0.0
    return job


def read(cwd) -> list[dict]:
    """Every well-formed job from the harness file, simplified; an empty list otherwise."""
    tasks = _list_under(_small_json(file_path(cwd)), "tasks")
    return [_job(task) for task in tasks if _usable(task)]


def _digits(part: str) -> bool:
    return part.isascii() and part.isdigit()


def one_shot_time(cron, created_at):
    """Epoch seconds of a fixed-date job ("M H D Mo *", local time); None for anything else."""
    if not isinstance(cron, str):
        return None
    parts = cron.split(" ")
    if len(parts) != 5 or parts[4] != "*" or not all(_digits(part) for part in parts[:4]):
        return None
    minute, hour, day, month = map(int, parts[:4])
    start = dt.datetime.fromtimestamp(created_at) if created_at > 0 else dt.datetime.now()
    floor = start.timestamp() - _EARLY_GRACE
    for year in range(start.year, start.year + 2):
        try:
            when = dt.datetime(year, month, day, hour, minute).timestamp()
        except ValueError:
            continue  # no such date or time that year (a 30 February, minute 75 ...)
        if when >= floor:
            return when
    return None


def due_within(cwd, secs, now=None) -> bool:
    """True while some one-off job goes off between a minute back and `secs` ahead. Repeating
    jobs are left out: they last a week and would hold every conversation open."""
    moment = _clock(now)
    for job in read(cwd):
        if job["recurring"]:
            continue
        when = one_shot_time(job["cron"], job["created_at"])
        if when is not None and moment - _LATE_GRACE <= when <= moment + secs:
            return True
    return False


# ── Which person set which schedule ─────────────────────────────────────────────


def who_path(root=None) -> str:
    folder = root or (os.environ.get("JARVIS_VOICE_AGENT_HOME") or "").strip()
    if not folder:
        folder = os.path.join(tempfile.gettempdir(), "jarvis-voice-agent")
    return os.path.join(folder, WHO_FILE)


def _records(root) -> list[dict]:
    return [item for item in _list_under(_small_json(who_path(root)), "schedules") if isinstance(item, dict)]


def _recent(record: dict, moment: float) -> bool:
    stamp = _number(record.get("at"))
    return stamp is not None and moment - stamp <= WHO_KEEP_SECS


def _short(value: Any) -> str:
    return str(value or "")[:_WHO_FIELD_CHARS]


def _save(target: str, payload: dict) -> bool:
    """Write beside the target, then swap it in, so a reader never meets half a file."""
    scratch = target + "." + str(os.getpid()) + ".tmp"
    try:
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(scratch, "w", encoding="utf-8") as out:
            out.write(json.dumps(payload, ensure_ascii=False))
        os.replace(scratch, target)
        return True
    except OSError:
        if os.path.exists(scratch):
            try:
                os.remove(scratch)
            except OSError:
                pass
        return False


def keep_who(prompt, cron, who, *, root=None, now=None) -> bool:
    """Note that `who` set the schedule carrying `prompt`. False if nothing reached the disk."""
    head = _head(prompt)
    if not head:
        return False
    moment = _clock(now)
    fresh = {"head": head, "cron": _short(cron), "who": _short(who), "at": moment}
    kept = [record for record in _records(root) if _recent(record, moment)] + [fresh]
    return _save(who_path(root), {"schedules": kept[-WHO_MAX_ENTRIES:]})


def _only(names: set[str]) -> str:
    """The one name, or "" when there is none or more than one (never guess between people)."""
    return next(iter(names)) if len(names) == 1 else ""


def who_for(prompt, cron="", *, root=None, now=None) -> str:
    """The person behind the schedule with this prompt (and, if given, this cron)."""
    head = _head(prompt)
    if not head:
        return ""
    moment = _clock(now)
    asked = str(cron or "")
    names: set[str] = set()
    for record in _records(root):
        if record.get("head") != head or not _recent(record, moment):
            continue
        saved = str(record.get("cron") or "")
        if asked and saved and asked != saved:
            continue
        names.add(str(record.get("who") or ""))
    return _only(names)


def who_in(text, *, root=None, now=None) -> str:
    """The person behind the schedule whose prompt appears in a fire notice. The longest stored
    prompt found in the text decides; a tie between people answers ""."""
    body = _one_line(text)
    if not body:
        return ""
    moment = _clock(now)
    longest, names = 0, set()
    for record in _records(root):
        head = str(record.get("head") or "")
        if not head or not _recent(record, moment):
            continue
        inside = len(head) >= WHO_MIN_INSIDE_CHARS and head in body
        if head != body and not inside:
            continue
        if len(head) > longest:
            longest, names = len(head), set()
        if len(head) == longest:
            names.add(str(record.get("who") or ""))
    return _only(names)

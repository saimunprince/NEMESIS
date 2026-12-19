"""Reminders aur waqt par chalne wale kaam — Claude Code harness ke APNE tools.

Jarvis yahan kuch nahi banata. Teen tool Claude Code ke hain, jaise hain waise:

    CronCreate   waqt par (ek dafa) ya baar baar chalne wala kaam / reminder banata hai
    CronList     jo lage hue hain un ki fehrist
    CronDelete   kisi ek ko hatata hai (id se)

Ghari bhi harness ki apni hai: waqt aane par wo likha hua prompt session mein KHUD
daalta hai (jaise user ne kaha ho) aur dimagh jaag kar jawab deta hai. Naapa
(13 Nov 2026, CLI 2.1.318, naqli Claude): ek dafa wala reminder theek second par
baja; `durable` ho to engine ke dobara chalne par naye process mein bhi; waqt par
engine band tha to agli dafa uthte hi harness khud batata hai ke ye chhoot gaya.

Harness ke apne qaide (hum nahi badalte):
  - sirf chalte dimagh mein bajta hai (baat-cheet band = us lamhe nahi bajta);
  - baar baar wala 7 din baad khud khatam, aur apne waqt se 30 minute tak der kar sakta hai;
  - `durable` = kaam ke folder mein `.claude/scheduled_tasks.json` (harness ki apni file).

Jarvis ki taraf sirf jor hai:
  - New voice ko ye teen tool milte hain (pipeline.py);
  - har reminder `durable` (agent.py, PreToolUse hook ka `updatedInput`): voice ki
    baat-cheet chand minute ki hoti hai — session ke saath mar jane wala reminder
    user ke liye "baja hi nahi";
  - reminder qareeb ho to khamoshi par baat-cheet band nahi hoti (pipeline.py);
  - Settings mein fehrist: app harness ki file sirf PARHTI hai (electron/services/
    voice-reminders.js). Likhna / mitana sirf harness ka kaam.

`Monitor` (harness ka "nazar rakhna") yahan NAHI: Windows par wo command bash se
chalata hai (naapa: PowerShell command par exit 127) — user ke PC par bash hota
nahi, aur wo command hamare PowerShell ke pehre (safety.py) se guzarta bhi nahi.
"Jab ye ho jaye to batana" pehle se chalta hai: PowerShell `run_in_background`.
"""

from __future__ import annotations

import datetime as dt
import json
import os
import time
from typing import Any

CREATE_TOOL = "CronCreate"
LIST_TOOL = "CronList"
DELETE_TOOL = "CronDelete"
SCHEDULE_TOOLS: tuple[str, ...] = (CREATE_TOOL, LIST_TOOL, DELETE_TOOL)

# Screen ki chhoti line (agent.py `describe_tool`).
LABELS = {
    CREATE_TOOL: "Setting a reminder",
    LIST_TOOL: "Checking your reminders",
    DELETE_TOOL: "Removing a reminder",
}

# Harness ki file, kaam ke folder (cwd) ke andar.
FILE_PARTS = (".claude", "scheduled_tasks.json")
# Harness khud is se bari file nahi parhta (CLI 2.1.318).
MAX_FILE_BYTES = 1024 * 1024
# Ek dafa wala reminder itni der ke andar ho to khamoshi par baat-cheet band nahi
# hoti. Wohi hadd jo peeche chalte command ki zyada se zyada umar hai (2 ghante).
HOLD_SECS = 2 * 60 * 60


def file_path(cwd: str) -> str:
    return os.path.join(cwd or os.path.expanduser("~"), *FILE_PARTS)


def read(cwd: str) -> list[dict[str, Any]]:
    """Lage hue reminders, harness ki file se — sirf parhna. File na ho / kharab ho = khali."""
    path = file_path(cwd)
    try:
        if os.path.getsize(path) > MAX_FILE_BYTES:
            return []
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return []
    tasks = data.get("tasks") if isinstance(data, dict) else None
    out: list[dict[str, Any]] = []
    for item in tasks if isinstance(tasks, list) else []:
        if not isinstance(item, dict):
            continue
        job_id, cron, prompt = item.get("id"), item.get("cron"), item.get("prompt")
        if not (isinstance(job_id, str) and isinstance(cron, str) and isinstance(prompt, str)):
            continue
        created = item.get("createdAt")
        out.append({
            "id": job_id,
            "cron": cron,
            "prompt": prompt,
            "recurring": item.get("recurring") is True,
            "created_at": created / 1000 if isinstance(created, (int, float)) and not isinstance(created, bool) else 0.0,
        })
    return out


def one_shot_time(cron: str, created_at: float) -> float | None:
    """Ek dafa wale reminder ka waqt (epoch second), jab cron ka minute / ghanta / din / mahina pakka ho.

    Harness aisa hi likhwata hai ("30 14 28 2 *"). Saal cron mein nahi hota: banne
    ke baad ka pehla aisa din. Kuch aur shakl (`*/5`, range) = None.
    """
    parts = str(cron or "").split()
    if len(parts) != 5 or parts[4] != "*" or not all(part.isdigit() for part in parts[:4]):
        return None
    minute, hour, day, month = (int(part) for part in parts[:4])
    base = dt.datetime.fromtimestamp(created_at) if created_at > 0 else dt.datetime.now()
    for year in (base.year, base.year + 1):
        try:
            moment = dt.datetime(year, month, day, hour, minute)
        except ValueError:
            continue  # 29 Feb / 31 Nov jaisa din is saal nahi
        # Harness :00 / :30 wale ko 90 s tak pehle baja sakta hai: banne se thora pehle ka waqt bhi isi saal ka.
        if moment.timestamp() >= base.timestamp() - 120:
            return moment.timestamp()
    return None


# ── People: whose a schedule is (docs/MULTI_USER_IDENTITY_PLAN.md, decision D5) ──
#
# A prompt that fires later is judged as the person whose request created it, never as whoever
# is speaking at that moment. The engine keeps the app's opaque `who` (the profile id the
# CronCreate call was judged as) beside the prompt; the model never sees it. Kept in the engine's
# own home (JARVIS_VOICE_AGENT_HOME, inside the app's data folder, which commands and file tools
# never open: safety.py), not beside the harness's file in the working folder. Nothing is written
# while People is off. A schedule with no entry, or two entries that disagree, has no `who` and
# is judged as a guest.
WHO_FILE = "identity_schedules.json"
WHO_HEAD_CHARS = 120   # the harness reports a fired prompt cut to 200 characters: compare the start
WHO_KEEP_SECS = 400 * 24 * 60 * 60  # a one-shot reminder may be set months ahead (first value)
WHO_MAX_ENTRIES = 200
WHO_MIN_INSIDE_CHARS = 4  # a kept start shorter than this must equal the fired text, not just appear in it


def who_path(root: str | None = None) -> str:
    base = root or os.environ.get("JARVIS_VOICE_AGENT_HOME", "").strip()
    if not base:
        import tempfile

        base = os.path.join(tempfile.gettempdir(), "jarvis-voice-agent")
    return os.path.join(base, WHO_FILE)


def _who_entries(path: str) -> list[dict[str, Any]]:
    try:
        if os.path.getsize(path) > MAX_FILE_BYTES:
            return []
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return []
    items = data.get("schedules") if isinstance(data, dict) else None
    return [item for item in items if isinstance(item, dict)] if isinstance(items, list) else []


def _head(prompt: Any) -> str:
    return " ".join(str(prompt or "").split())


def keep_who(prompt: str, cron: str, who: str, *, root: str | None = None, now: float | None = None) -> bool:
    """Remember the `who` a schedule was created for. False = not written (nothing to keep, or the disk refused)."""
    head = _head(prompt)[:WHO_HEAD_CHARS]
    if not head:
        return False
    now = time.time() if now is None else now
    path = who_path(root)
    entries = [e for e in _who_entries(path) if isinstance(e.get("at"), (int, float)) and now - e["at"] < WHO_KEEP_SECS]
    entries.append({"head": head, "cron": str(cron or "")[:80], "who": str(who or "")[:80], "at": now})
    entries = entries[-WHO_MAX_ENTRIES:]
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        temp = f"{path}.{os.getpid()}.tmp"
        with open(temp, "w", encoding="utf-8") as handle:
            json.dump({"schedules": entries}, handle)
        os.replace(temp, path)
    except OSError:
        return False
    return True


def who_for(prompt: str, cron: str = "", *, root: str | None = None, now: float | None = None) -> str:
    """The `who` of a fired schedule, matched by the start of its prompt (and its cron when known); '' = none or unclear."""
    head = _head(prompt)[:WHO_HEAD_CHARS]
    if not head:
        return ""
    now = time.time() if now is None else now
    found = {
        str(e.get("who") or "")
        for e in _who_entries(who_path(root))
        if e.get("head") == head
        and (not cron or not e.get("cron") or e.get("cron") == cron)
        and isinstance(e.get("at"), (int, float)) and now - e["at"] < WHO_KEEP_SECS
    }
    return found.pop() if len(found) == 1 else ""


def who_in(text: str, *, root: str | None = None, now: float | None = None) -> str:
    """The `who` of the schedule whose kept prompt start appears in `text`, '' = none or unclear.

    For a fire notice that carries only the harness's text of the fired prompt (the stream's
    `content`, or the fired user message), not the prompt field itself. The longest matching
    start wins (one prompt may begin with another); two owners for it name nobody."""
    body = _head(text)
    if not body:
        return ""
    now = time.time() if now is None else now
    matches = [
        (len(head), str(e.get("who") or ""))
        for e in _who_entries(who_path(root))
        for head in [str(e.get("head") or "")]
        if head and (head == body or (len(head) >= WHO_MIN_INSIDE_CHARS and head in body))
        and isinstance(e.get("at"), (int, float)) and now - e["at"] < WHO_KEEP_SECS
    ]
    if not matches:
        return ""
    longest = max(n for n, _ in matches)
    found = {who for n, who in matches if n == longest}
    return found.pop() if len(found) == 1 else ""


def due_within(cwd: str, secs: float, now: float | None = None) -> bool:
    """Koi ek dafa wala reminder agle `secs` second mein bajna hai?

    Baar baar wale yahan nahi gine jate: wo 7 din tak rehte hain — un ke liye
    baat-cheet (aur mic) ghanton khuli nahi rakhi jati.
    """
    now = time.time() if now is None else now
    for job in read(cwd):
        if job["recurring"]:
            continue
        at = one_shot_time(job["cron"], job["created_at"])
        if at is not None and now - 60 <= at <= now + secs:
            return True
    return False

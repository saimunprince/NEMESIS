"""Task store: one folder per task under Documents/Jarvis Data/tasks/<id>/.

    task.json         the task's state, rewritten atomically (temp file + os.replace)
    transcript.jsonl  one JSON line per round, appended (a torn last line is skipped on read)
    files/            what the task agent saved with its write_file tool
    result.md         the final result, written by the runner

Only the runner and the brain tools write here; the task agent itself can only
read inside its folder and save through write_file (guard.py).
"""

from __future__ import annotations

import json
import os
import re
import threading
import time
import uuid
from pathlib import Path
from collections.abc import Callable
from typing import Any

# Lifecycle: queued -> running -> (paused) -> done | failed | cancelled | needs_input.
# "stopped" is kept from the first version: ended by a budget or by stop_task.
# "interrupted" (Phase H): left running by a crash or app close while its plan still had a step that
# writes, sends or clicks. It never goes on by itself: it waits for the user's resume (or cancel).
STATUSES = ("queued", "running", "paused", "needs_input", "interrupted", "done", "failed", "cancelled", "stopped")
OPEN_STATUSES = ("queued", "running", "paused", "needs_input", "interrupted")
FINAL_STATUSES = ("done", "failed", "cancelled", "stopped")
# Allowed moves (a status may always be saved again unchanged). Final states never move.
TRANSITIONS: dict[str, tuple[str, ...]] = {
    "queued": ("running", "paused", "failed", "cancelled", "stopped"),
    "running": ("queued", "paused", "needs_input", "interrupted", "done", "failed", "cancelled", "stopped"),
    "paused": ("queued", "needs_input", "failed", "cancelled", "stopped"),
    "needs_input": ("queued", "paused", "failed", "cancelled", "stopped"),
    "interrupted": ("queued", "paused", "needs_input", "failed", "cancelled", "stopped"),
    "done": (), "failed": (), "cancelled": (), "stopped": (),
}
PRIORITIES = {"low": 0, "normal": 1, "high": 2}
STEP_STATUSES = ("pending", "started", "done", "skipped", "failed", "needs_verify")
EVIDENCE_KINDS = ("file", "url", "note")
MAX_STEPS = 30
MAX_STEP_CHARS = 300
MAX_EVIDENCE = 100
MAX_EVIDENCE_CHARS = 500
MAX_ATTEMPTS = 3
MIN_MINUTES, MAX_MINUTES = 1, 720
MAX_ROUNDS = 200
MAX_GOAL_CHARS = 4000
MAX_NOTE_CHARS = 1000
MAX_NOTES = 50
MAX_HISTORY = 40            # status changes kept per task (oldest dropped)
HISTORY_SHOWN = 12          # of those, in the app's summary
WORKSPACE_ID = re.compile(r"^w_[0-9a-f]{16}$")  # electron/services/workspaces ids (not the `workspace` folder)

_ID = re.compile(r"^t-[0-9a-f]{8}$")


def data_root() -> Path:
    """Jarvis's data home: Documents/Jarvis Data (same folder the app uses).

    `JARVIS_DATA_DIR` overrides it (tests, portable installs).
    """
    override = os.environ.get("JARVIS_DATA_DIR", "").strip()
    if override:
        return Path(override)
    documents = os.path.join(os.path.expanduser("~"), "Documents")
    try:
        from jarvis_voice.config import _KNOWN_FOLDERS, _known_folder

        documents = _known_folder(_KNOWN_FOLDERS["Documents"], documents)
    except Exception:  # noqa: BLE001 — fall back to ~/Documents
        pass
    return Path(documents) / "Jarvis Data"


class TransitionError(ValueError):
    """A status change the lifecycle table does not allow."""


def check_transition(old: Any, new: Any) -> None:
    if new not in STATUSES:
        raise ValueError(f"bad status: {new!r}")
    if old == new or old is None:
        return
    if new not in TRANSITIONS.get(str(old), ()):
        raise TransitionError(f"a task cannot go from {old} to {new}")


def priority_of(value: Any) -> str:
    text = str(value or "normal").strip().lower()
    return text if text in PRIORITIES else "normal"


def recovery_note(step: dict[str, Any]) -> str:
    return (
        f"Step {step.get('id')} (\"{step.get('text')}\") was started before an interruption and cannot be safely repeated. "
        "Before anything else, check whether it already happened (look at your saved files and evidence); "
        "do not run it again blindly. Then mark it done or failed with update_step."
    )


def clean_workspace_id(value: Any) -> str:
    """A Workspace Controller id (w_ + 16 hex) or "" for none. Raises ValueError for anything else.

    Not `task["workspace"]`, which is an extra folder a task agent may read (audit T6)."""
    text = str(value or "").strip()
    if not text:
        return ""
    if not WORKSPACE_ID.match(text):
        raise ValueError("workspace_id must be a workspace id like w_0123456789abcdef (from workspace_list)")
    return text


def valid_id(task_id: Any) -> bool:
    return isinstance(task_id, str) and bool(_ID.match(task_id))


def clamp_minutes(value: Any, default: int) -> int:
    try:
        minutes = int(value)
    except (TypeError, ValueError):
        minutes = default
    return max(MIN_MINUTES, min(MAX_MINUTES, minutes))


def atomic_write(path: Path, text: str) -> None:
    """Write the whole file or nothing: a crash mid-write leaves the old file intact."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{uuid.uuid4().hex[:8]}.tmp")
    try:
        with open(tmp, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, path)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass  # the write failed and its error is propagating; a leftover temp file is harmless


class TaskStore:
    def __init__(self, root: Path | str | None = None) -> None:
        self.root = Path(root) if root is not None else data_root() / "tasks"
        self._lock = threading.RLock()
        # Called after every save with (task, the previous saved task or None). The runner
        # uses it to emit one compact event per change; errors in it are ignored.
        self.on_change: Callable[[dict[str, Any], dict[str, Any] | None], None] | None = None

    # ── Paths ───────────────────────────────────────────────────────────────

    def folder(self, task_id: str) -> Path:
        if not valid_id(task_id):
            raise ValueError(f"bad task id: {task_id!r}")
        return self.root / task_id

    def files_dir(self, task_id: str) -> Path:
        return self.folder(task_id) / "files"

    # ── Tasks ───────────────────────────────────────────────────────────────

    def create(
        self, agent: str, goal: str, minutes: int, rounds: int, *,
        priority: str = "normal", deadline: str = "", workspace: str = "", tool_calls: int = 0,
        workspace_id: str = "", depends_on: list[str] | None = None, role: str = "",
        tokens: int = 0, cost_usd: float = 0.0,
    ) -> dict[str, Any]:
        now = time.time()
        budget: dict[str, Any] = {"minutes": clamp_minutes(minutes, 30), "rounds": max(1, min(MAX_ROUNDS, int(rounds)))}
        # Plan I13: a token / cost limit, only when one is set (runner.py `limits_of`).
        if int(tokens or 0) > 0:
            budget["tokens"] = int(tokens)
        if float(cost_usd or 0) > 0:
            budget["cost_usd"] = round(float(cost_usd), 6)
        with self._lock:
            while True:
                task_id = f"t-{uuid.uuid4().hex[:8]}"
                if not self.folder(task_id).exists():
                    break
            task: dict[str, Any] = {
                "id": task_id,
                "agent": agent,
                "goal": str(goal)[:MAX_GOAL_CHARS],
                "status": "queued",
                "created": now,
                "updated": now,
                "rounds_done": 0,
                "budget": budget,
                "attempts": 0,
                "notes": [],
                "result": "",
                "session_id": "",
                # Extra bookkeeping (not part of the core contract, safe to ignore).
                "elapsed": 0.0,        # seconds spent running, summed over attempts
                "wrap_up": False,      # finish-early asked: next round is the last
                "stop_reason": "",
                "last_text": "",
                # Wave C: lifecycle extras.
                "priority": priority_of(priority),
                "deadline": str(deadline or ""),   # ISO time; past it the task fails
                "workspace": str(workspace or ""),  # an extra folder the agent may read (coding/security agents)
                "plan": [],                         # [{id, text, status, started_at, ended_at, irreversible}]
                "evidence": [],                     # [{kind: file|url|note, ref, note}]
                "tool_calls": 0,
                "tool_budget": max(0, int(tool_calls or 0)),  # 0 = the runner's default
                "pause_requested": False,
                "question": "",                     # set by ask_user (needs_input)
                "resume_reason": "",                # restart | paused | answer: shown in the first prompt
                # Phase G: coordination.
                "workspace_id": str(workspace_id or ""),   # the Workspace Controller's w_ id (workspace_tasks.engine_task_id)
                "depends_on": list(depends_on or []),      # task ids that must be done before this one starts
                "role": str(role or ""),                   # roles.py (workflows), "" = none
                "waiting": "",                             # why it is not going on now (a dependency, a lock), "" = not waiting
                "history": [],                             # [{at, from, to, reason}] status changes, newest last
            }
            self.files_dir(task_id).mkdir(parents=True, exist_ok=True)
            self.save(task, touch=False)
            return task

    def save(self, task: dict[str, Any], *, touch: bool = True) -> None:
        if task.get("status") not in STATUSES:
            raise ValueError(f"bad status: {task.get('status')!r}")
        with self._lock:
            path = self.folder(task["id"]) / "task.json"
            old: dict[str, Any] | None = None
            if path.exists():
                try:
                    loaded = json.loads(path.read_text(encoding="utf-8"))
                    old = loaded if isinstance(loaded, dict) else None
                except (OSError, ValueError):
                    old = None
                check_transition(old.get("status") if old else None, task["status"])
            if old is not None and old.get("status") != task["status"]:
                history = list(task.get("history") or [])
                history.append({"at": time.time(), "from": old.get("status"), "to": task["status"],
                                "reason": str(task.get("stop_reason") or task.get("resume_reason") or "")[:120]})
                task["history"] = history[-MAX_HISTORY:]
            if touch:
                task["updated"] = time.time()
            atomic_write(path, json.dumps(task, ensure_ascii=False, indent=2))
            if self.on_change is not None and old is not None:
                try:
                    self.on_change(task, old)
                except Exception:  # noqa: BLE001 — an observer never breaks a save
                    pass

    def load(self, task_id: str) -> dict[str, Any] | None:
        if not valid_id(task_id):
            return None
        path = self.folder(task_id) / "task.json"
        with self._lock:
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                return None
        return data if isinstance(data, dict) and data.get("id") == task_id else None

    def all(self) -> list[dict[str, Any]]:
        if not self.root.is_dir():
            return []
        tasks = [task for path in self.root.iterdir() if valid_id(path.name) and (task := self.load(path.name))]
        return sorted(tasks, key=lambda task: task.get("created", 0))

    def update(self, task_id: str, **fields: Any) -> dict[str, Any] | None:
        """Load, change, save under one lock (no lost writes between the runner and the brain tools).

        A status change must be in TRANSITIONS, otherwise TransitionError is raised and nothing is saved.
        """
        with self._lock:
            task = self.load(task_id)
            if task is None:
                return None
            if "status" in fields:
                check_transition(task.get("status"), fields["status"])
            task.update(fields)
            self.save(task)
            return task

    # ── Transcript ──────────────────────────────────────────────────────────

    def append_transcript(self, task_id: str, entry: dict[str, Any]) -> None:
        line = json.dumps({"at": time.time(), **entry}, ensure_ascii=False) + "\n"
        path = self.folder(task_id) / "transcript.jsonl"
        with self._lock:
            path.parent.mkdir(parents=True, exist_ok=True)
            with open(path, "a", encoding="utf-8", newline="\n") as handle:
                handle.write(line)
                handle.flush()
                os.fsync(handle.fileno())

    def transcript(self, task_id: str) -> list[dict[str, Any]]:
        path = self.folder(task_id) / "transcript.jsonl"
        entries: list[dict[str, Any]] = []
        try:
            lines = path.read_text(encoding="utf-8").splitlines()
        except OSError:
            return entries
        for line in lines:
            try:
                entry = json.loads(line)
            except ValueError:
                continue  # torn line from a crash mid-append
            if isinstance(entry, dict):
                entries.append(entry)
        return entries

    # ── Engine start ────────────────────────────────────────────────────────

    def requeue_interrupted(self) -> list[str]:
        """Tasks left "running" by a crash / app close (owner decision, Phase H):

        - a plan with a step still to do (or in progress) that writes, sends or clicks -> "interrupted":
          offered for resume in the tasks panel and said once in a conversation, never resumed silently;
        - read-only work goes back to the queue as before (or fails after MAX_ATTEMPTS).
        """
        moved: list[str] = []
        with self._lock:
            for task in self.all():
                if task.get("status") != "running":
                    continue
                if acts_on_resume(task):
                    task["status"] = "interrupted"
                    task["resume_reason"] = "restart"
                    task["stop_reason"] = "restart"
                    task["waiting"] = ""
                    flag_unfinished_irreversible(task)
                elif int(task.get("attempts") or 0) >= MAX_ATTEMPTS:
                    task["status"] = "failed"
                    task["stop_reason"] = "too_many_attempts"
                    task["result"] = task.get("result") or (
                        f"Stopped after {MAX_ATTEMPTS} interrupted attempts. Last progress: {task.get('last_text') or 'none'}"
                    )[:4000]
                else:
                    task["status"] = "queued"
                    task["resume_reason"] = "restart"
                    flag_unfinished_irreversible(task)
                self.save(task)
                moved.append(task["id"])
        return moved


# ── Plan and evidence (pure helpers on a task dict; callers save) ───────────────


def acts_on_resume(task: dict[str, Any]) -> bool:
    """True when a step not yet finished writes, sends or clicks (a workflow step whose kind or
    tool is not read-only, plan.acting_step). Background task agents are read-only by their guard,
    so their own plans never count."""
    if not task.get("workflow"):
        return False
    from jarvis_voice.tasks import plan as plan_mod

    return any(plan_mod.acting_step(step) for step in task.get("plan") or []
               if isinstance(step, dict) and step.get("status") not in ("done", "skipped", "failed"))


def flag_unfinished_irreversible(task: dict[str, Any]) -> list[dict[str, Any]]:
    """Recovery rule: an irreversible step left "started" is not re-run blindly.

    It becomes "needs_verify" and the agent gets a note (delivered with its next
    round) telling it to check the outcome first. Returns the flagged steps.
    """
    flagged: list[dict[str, Any]] = []
    notes = list(task.get("notes") or [])
    for step in task.get("plan") or []:
        if step.get("status") == "started" and step.get("irreversible"):
            step["status"] = "needs_verify"
            flagged.append(step)
            notes.append({"text": recovery_note(step), "at": time.time(), "delivered": False, "system": True})
    if flagged:
        task["notes"] = notes
    return flagged


def make_plan(steps: Any) -> list[dict[str, Any]]:
    """A fresh plan from a list of strings or {text, irreversible} items."""
    if not isinstance(steps, list) or not steps:
        raise ValueError("the plan needs at least one step")
    if len(steps) > MAX_STEPS:
        raise ValueError(f"a plan has at most {MAX_STEPS} steps")
    plan: list[dict[str, Any]] = []
    for index, raw in enumerate(steps, 1):
        item = raw if isinstance(raw, dict) else {"text": raw}
        text = " ".join(str(item.get("text") or "").split())[:MAX_STEP_CHARS]
        if not text:
            raise ValueError(f"step {index} is empty")
        plan.append({
            "id": index, "text": text, "status": "pending", "started_at": None, "ended_at": None,
            "irreversible": item.get("irreversible") is True,
        })
    return plan


def set_step(task: dict[str, Any], step_id: Any, status: str, note: str = "") -> dict[str, Any]:
    if status not in STEP_STATUSES or status == "needs_verify":
        raise ValueError(f"status must be one of: {', '.join(s for s in STEP_STATUSES if s != 'needs_verify')}")
    try:
        number = int(step_id)
    except (TypeError, ValueError):
        raise ValueError("give the step id (a number from the plan)") from None
    step = next((item for item in task.get("plan") or [] if item.get("id") == number), None)
    if step is None:
        raise ValueError(f"there is no step {number} in the plan")
    now = time.time()
    if status == "started":
        step["started_at"] = step.get("started_at") or now
        step["ended_at"] = None
    elif status in ("done", "skipped", "failed"):
        step["ended_at"] = now
    step["status"] = status
    if note:
        step["note"] = " ".join(str(note).split())[:MAX_STEP_CHARS]
    return step


def add_evidence(task: dict[str, Any], kind: Any, ref: Any, note: Any = "") -> dict[str, Any]:
    kind = str(kind or "").strip().lower()
    if kind not in EVIDENCE_KINDS:
        raise ValueError(f"kind must be one of: {', '.join(EVIDENCE_KINDS)}")
    ref = str(ref or "").strip()[:MAX_EVIDENCE_CHARS]
    if not ref:
        raise ValueError("ref is empty (a file name, a link or the note itself)")
    if kind == "url" and not ref.lower().startswith(("http://", "https://")):
        raise ValueError("a url must start with http:// or https://")
    evidence = list(task.get("evidence") or [])
    if len(evidence) >= MAX_EVIDENCE:
        raise ValueError(f"at most {MAX_EVIDENCE} pieces of evidence")
    item = {"kind": kind, "ref": ref, "note": " ".join(str(note or "").split())[:MAX_EVIDENCE_CHARS]}
    evidence.append(item)
    task["evidence"] = evidence
    return item


def summary(task: dict[str, Any]) -> dict[str, Any]:
    """The compact form the app shows (event payload and the list command)."""
    plan = task.get("plan") or []
    budget = task.get("budget") or {}
    workflow = task.get("workflow")
    out = _summary_fields(task, plan, budget)
    if isinstance(workflow, dict):
        # A workflow's plan: approved by the user, or still waiting (workflow.py). The app's view of
        # the work in hand (electron/services/self/goals.js) tells a waiting plan from a question by it.
        out["workflow"] = {"approved": workflow.get("approved") is True}
    return out


def _step_summary(step: dict[str, Any]) -> dict[str, Any]:
    out = {"id": step.get("id"), "text": step.get("text"), "status": step.get("status")}
    # workflow.py: "seen" when the step's effect was looked at after it ran. Left out when there is none.
    if isinstance(step.get("check"), str) and step.get("check"):
        out["check"] = step["check"]
    return out


def _summary_fields(task: dict[str, Any], plan: list[Any], budget: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": task.get("id"), "agent": task.get("agent"), "goal": str(task.get("goal") or "")[:200],
        "status": task.get("status"), "reason": task.get("stop_reason") or "",
        "brain": task.get("brain") or "",
        "priority": task.get("priority") or "normal", "deadline": task.get("deadline") or "",
        "rounds": task.get("rounds_done", 0), "max_rounds": budget.get("rounds"),
        "minutes": round(float(task.get("elapsed") or 0) / 60, 1), "max_minutes": budget.get("minutes"),
        "steps": [_step_summary(s) for s in plan],
        "evidence": len(task.get("evidence") or []), "question": task.get("question") or "",
        "progress": str(task.get("last_text") or "")[:300], "result": str(task.get("result") or "")[:600],
        "created": task.get("created"), "updated": task.get("updated"),
        # Phase G: coordination (empty when unused).
        "role": task.get("role") or "", "workspace_id": task.get("workspace_id") or "",
        "depends_on": list(task.get("depends_on") or [])[:8], "waiting": str(task.get("waiting") or "")[:200],
        "locks": _locks_of(task), "history": [_history_item(h) for h in (task.get("history") or [])[-HISTORY_SHOWN:]
                                              if isinstance(h, dict)],
    }


def _history_item(item: dict[str, Any]) -> dict[str, Any]:
    return {"at": item.get("at"), "from": item.get("from") or "", "to": item.get("to") or "",
            "reason": str(item.get("reason") or "")[:120]}


def _locks_of(task: dict[str, Any]) -> list[str]:
    """The resources the task holds now (coordinator.py), [] when it holds none or none can be read."""
    if task.get("status") != "running":
        return []
    try:
        from jarvis_voice.tasks import coordinator

        found = coordinator.current()
        return found.held_by(str(task.get("id") or "")) if found is not None else []
    except Exception:  # noqa: BLE001 — a summary never fails over the locks
        return []

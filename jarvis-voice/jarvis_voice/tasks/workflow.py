"""Workflows (docs/DESKTOP_AGENT_PLAN.md, Phase 5): a job of several steps, run one checked step at a time.

Off by default: `[agent] workflows = true` in settings.toml (config.AgentLimits.workflows) gives the
main brain three more tools on its "tasks" server: start_workflow, workflow_next, workflow_report.
Nothing else changes while it is off; background tasks are not touched either way.

A workflow is a task in the existing store (tasks/store.py, agent "workflow"), not a second task
system. Its steps are the task's `plan` (so the Task panel shows them), with the workflow's own
fields (plan.py). Pause, resume and cancel are the task tools and the Task panel's buttons.

Who runs the steps: the brain, with its own tools, one step at a time, as this file hands them
out. The engine never calls a step's tool itself. So every step still passes every gate the
brain's tool calls pass (deny list, taint gate SA-02, upload approval SA-04, the on-screen
approvals, People rules, local-only mode, the screen checks and the hands' stop latch); a
workflow can only add questions, never skip one.

Taint (SA-02) across turns: a workflow planned in a turn that had read untrusted content (agent.py
`_taint`) keeps those sources, always waits for the user's yes on its plan (asked with the taint
label), and every later turn that gets one of its steps is tainted with them first (`mark`), so the
step's own tool call meets the same taint gate it would have met in the planning turn. When the
turn cannot be tainted, no step is handed out.

    start_workflow(goal, steps)   checked (plan.py); a screen step needs a live request (below)
        all steps low risk        -> running; step 1 is handed out at once
        a medium or high step     -> dry-run: the plan goes to the app's approval banner
        (or dry_run: true)           (approval.APPROVALS, the user's own click); nothing runs
                                     until they approve it; no or no answer = cancelled
    workflow_next(id)             waits for that answer, then hands out the next step
    workflow_report(id, step, ok) the brain says how the step went; the engine checks the
                                  effect where it can (verify_done.py) and hands out the next
        ok without the tool call  (plan I6) "ok" counts only when the engine's own record of this
                                  turn's tool calls (agent_gate.py receipts) holds a call to the
                                  step's tool made after the step was handed out. Without one the
                                  step is marked unverified, not done, and the brain is told to do
                                  it; a second such report fails the step. A call that came back
                                  as an error fails it whatever the brain said. The call's real
                                  answer, not the brain's retelling, goes to the check.
        a screen step's `expect`  (plan I6) the control or words that should be on the screen
                                  afterwards are looked for with the resolver (vision/resolve.py):
                                  check "seen", or "not_seen" (the step ran; its result was not found)
        a high risk step          is asked about once more, with the step shown, right before
                                  it is handed out (plan section 5: asked every time)
        a failed step             retried once when it is safe to repeat (plan.py retry_safe);
                                  otherwise the workflow fails and says which step and why
        the last step             done; the result says which steps were CHECKED and which ran
                                  with only the tool's own word (only checked steps are claimed)

Checkpoint: after every hand-out and every report the task.json is rewritten atomically (store.py)
with each step's status, attempts, check and error, plus workflow.checkpoint {step, outcome, at}.
After an engine restart a workflow that was running is paused (runner.recover); a step that was
in progress and is not safe to repeat becomes needs_verify (store.flag_unfinished_irreversible):
the brain is told to check whether it happened, never to repeat it.

Owner decisions (19 Dec 2026): dry-run on by default for medium and high risk workflows;
scheduled background jobs never touch the screen. A workflow with a screen step starts and
continues only in a turn the user began (spoken or typed, `turn_origin`); a fired schedule,
a background job's news or the app's own moment is refused with a clear message.

The emergency stop (stop_all.py -> runner.stop_screen_work) stops every open workflow; the
checkpoint is kept, and the result says where it stopped.

Phase G (docs/JARVIS_WORKSPACE_PLAN.md, docs/DECISIONS.md 0012): roles are workflows.
    role          research, browser, map, coding, file, monitoring (roles.py): the tools its steps may
                  use. A step outside the set refuses the whole plan. Still the main brain's own calls,
                  through every gate; no delegation.
    workspace_id  the Workspace Controller workspace it works in (w_...); the app links the task to
                  workspace_tasks.engine_task_id and keeps its checkpoints for the tasks panel.
    depends_on    task ids that must be done first: no step is handed out before; one that ended any
                  other way fails this workflow ("dependency_failed").
    locks         before a step that writes to a workspace or acts in a browser tab is handed out, the
                  runner's coordinator (coordinator.py) gives the workflow that resource; held by another
                  workflow, this one waits a little, then is told why and gets no step (`waiting`).
After a restart a workflow with a step left that writes, sends or clicks is "interrupted": no step
is handed out until the user resumes it (runner.resume).
"""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import Callable
from typing import Any

from loguru import logger

from jarvis_voice.tasks import coordinator as coordinator_mod
from jarvis_voice.tasks import guard, plan as plan_mod, roles as roles_mod
from jarvis_voice.tasks.store import FINAL_STATUSES, OPEN_STATUSES, clean_workspace_id

AGENT = "workflow"
VERSION = 1
# The first try and one retry, for a step that is safe to repeat (owner brief). First value.
MAX_STEP_ATTEMPTS = 2
# store.py wants a time budget; a workflow does not use it (each step is the brain's own turn).
BUDGET_MINUTES = 60
MAX_ERROR_CHARS = 300
# Plan I6: "ok" reports for a step whose tool was never called. The first is sent back, the second
# fails the step. First value.
MAX_UNVERIFIED = 2
# Plan I6: how often and how far apart a screen step's expected result is looked for (the screen may
# still be drawing). First values, not measured on a real desktop.
EXPECT_LOOKS = 2
EXPECT_WAIT_SECS = 0.7
SEEN, NOT_SEEN, UNVERIFIED = "seen", "not_seen", "unverified"
# Review of I6. SAID: after an interruption the step was not run again; the assistant looked and said it had
# happened, and no record of the call exists. OTHER_ARGS: the step's tool was called, with other arguments
# than the plan's.
SAID, OTHER_ARGS = "said", "other_args"
MAX_OUTPUT_CHARS = 4000
# approval.py sends at most 400 characters of a question to the banner; a longer plan is asked as pages.
APPROVAL_CHARS = 400
# What untrusted content the turn that planned a workflow had read (taint.py words), kept with it.
MAX_TAINT_SOURCES = 12

LABELS = {
    "start_workflow": "Starting a workflow",
    "workflow_next": "Continuing a workflow",
    "workflow_report": "Checking a workflow step",
}


class WorkflowError(Exception):
    """A workflow could not be started or found (the message is for the brain)."""


def enabled(settings: Any) -> bool:
    """The flag: `[agent] workflows`, exactly True. No settings = off."""
    return getattr(getattr(settings, "agent_limits", None), "workflows", False) is True


def turn_origin(brain: Any) -> str:
    """Where the brain's current turn came from: "spoken" or "typed" = the user asked live.

    "scheduled" (a fired schedule), "background" (a background job's news that started a turn),
    "cue" (the app's own moment) and "unknown" are not live. Read from the brain's turn record
    (agent_runs `_run.trigger`) and People's origin of the line (agent_gate `_identity_turn`).
    """
    if brain is None:
        return "unknown"
    try:
        trigger = str(getattr(getattr(brain, "_run", None), "trigger", "") or "")
        if trigger == "cue":
            return "cue"
        from jarvis_voice.agent_gate import _identity_turn

        origin = str(_identity_turn(brain)[0] or "")
        if trigger == "notice":
            return "scheduled" if origin == "scheduled" else "background"
        if trigger != "user":
            return "unknown"
        return origin or "unknown"
    except Exception:  # noqa: BLE001 — unreadable = not live
        return "unknown"


def _clip(text: Any, limit: int) -> str:
    value = " ".join(str(text or "").split())
    return value if len(value) <= limit else value[: limit - 1].rstrip() + "…"


def _steps(task: dict[str, Any]) -> list[dict[str, Any]]:
    return [step for step in task.get("plan") or [] if isinstance(step, dict)]


def _names(steps: list[dict[str, Any]]) -> str:
    return ", ".join(f"{step.get('id')} ({_clip(step.get('text'), 60)})" for step in steps)


def checkpoint_text(task: dict[str, Any]) -> str:
    """Where a workflow is: what was checked, what ran unchecked, what failed, what never started."""
    steps = _steps(task)
    checked = [s for s in steps if s.get("status") == "done" and s.get("check") == SEEN]
    not_seen = [s for s in steps if s.get("status") == "done" and s.get("check") == NOT_SEEN]
    said = [s for s in steps if s.get("status") == "done" and s.get("check") == SAID]
    other = [s for s in steps if s.get("status") == "done" and s.get("check") == OTHER_ARGS]
    unchecked = [s for s in steps if s.get("status") == "done" and s.get("check") not in (SEEN, NOT_SEEN, SAID, OTHER_ARGS)]
    failed = [s for s in steps if s.get("status") == "failed"]
    unverified = [s for s in steps if s.get("status") in ("started", "needs_verify") and s.get("check") == UNVERIFIED]
    open_ = [s for s in steps if s.get("status") in ("started", "needs_verify") and s.get("check") != UNVERIFIED]
    waiting = [s for s in steps if s.get("status") == "pending"]
    parts: list[str] = []
    if checked:
        parts.append("Done and checked: " + "; ".join(
            f"{s['id']} ({_clip(s.get('text'), 60)}: {s.get('seen') or 'seen'})" for s in checked))
    if not_seen:
        parts.append("Ran, but the expected result was not seen on the screen: " + "; ".join(
            f"{s['id']} ({_clip(s.get('text'), 60)}: {s.get('seen') or 'not seen'})" for s in not_seen))
    if unchecked:
        parts.append("Ran, not checked (only the tool's own word): " + _names(unchecked))
    if other:
        parts.append("Ran, but with other arguments than the plan's: " + "; ".join(
            f"{s['id']} ({_clip(s.get('text'), 60)}: {s.get('seen') or 'other arguments'})" for s in other))
    if said:
        parts.append("Marked done on the assistant's own word after an interruption (no record of the call): " + _names(said))
    if failed:
        parts.append("Failed: " + "; ".join(f"{s['id']} ({_clip(s.get('text'), 60)}: {_clip(s.get('error'), 160)})" for s in failed))
    if unverified:
        parts.append("Reported as done but not verified (its tool was not called), so not done: " + _names(unverified))
    if open_:
        parts.append("In progress, may or may not have happened: " + _names(open_))
    if waiting:
        parts.append("Not started: " + _names(waiting))
    return ". ".join(parts) + "." if parts else "No step has run."


def stopped_text(task: dict[str, Any], why: str) -> str:
    """The result a stopped workflow keeps (the checkpoint, said plainly)."""
    return f"Stopped by {why}. {checkpoint_text(task)}"


def completion_text(task: dict[str, Any]) -> str:
    steps = _steps(task)
    checked = [s for s in steps if s.get("check") == SEEN]
    lines = [f"Workflow {task.get('id')} finished: all {len(steps)} steps ran."]
    if checked:
        lines.append("Checked after running: " + "; ".join(f"step {s['id']} ({_clip(s.get('text'), 60)}): {s.get('seen')}" for s in checked) + ".")
    not_seen = [s for s in steps if s.get("check") == NOT_SEEN]
    if not_seen:
        lines.append("Ran, but the expected result was NOT seen on the screen afterwards: " + "; ".join(
            f"step {s['id']} ({_clip(s.get('text'), 60)}): {s.get('seen')}" for s in not_seen) + ". Say so; do not call these done.")
    other = [s for s in steps if s.get("check") == OTHER_ARGS]
    if other:
        lines.append("Ran, but with other arguments than the plan's: " + "; ".join(
            f"{s['id']} ({_clip(s.get('text'), 60)}: {s.get('seen') or 'other arguments'})" for s in other)
            + ". Say what was really done; do not say these went as planned.")
    said = [s for s in steps if s.get("check") == SAID]
    if said:
        lines.append("Marked done on the assistant's own word after an interruption, with no record of the call: " + _names(said)
                     + ". Say that you checked these yourself and how; they are not confirmed by the app.")
    rest = [s for s in steps if s.get("check") not in (SEEN, NOT_SEEN, SAID, OTHER_ARGS)]
    if rest:
        lines.append("Not checked (only the tool's own word, or nothing that can be checked): " + _names(rest) + ".")
        lines.append("Say that only the checked steps are confirmed; for the others say they were done as asked.")
    return " ".join(lines)


def plan_text(task: dict[str, Any]) -> str:
    return "\n".join(plan_mod.plan_lines(_steps(task)))


def plan_question(count: int) -> str:
    """The Task panel's line while the plan waits for its yes. True whether or not the banner is up
    (after a restart it is not, until workflow_next asks again)."""
    return (f"Approve the plan on screen ({count} steps). If no question is showing, ask the assistant to "
            "continue the workflow and it is asked again.")


def _taint_note(task: dict[str, Any]) -> str:
    sources = [str(s) for s in (task.get("workflow") or {}).get("taint") or [] if s]
    if not sources:
        return ""
    from jarvis_voice import taint

    return f"Planned after reading {_clip(taint.describe_sources(sources), 110)} (not from you). "


def _tool_name(tool: Any) -> str:
    text = str(tool or "")
    if text.startswith("mcp__"):
        server, _, name = text[len("mcp__"):].partition("__")
        return f"{server}.{name}"
    return text


def _step_entry(step: dict[str, Any], limit: int) -> str:
    target = plan_mod.target_text(step.get("args"), 90)
    entry = f"{step['id']}) {_clip(step.get('text'), 50)} [{step.get('risk')}] {_tool_name(step.get('tool'))}"
    return _clip(entry + (f" {target}" if target else ""), limit)


def approval_pages(task: dict[str, Any]) -> list[str]:
    """The plan's question for the approval banner, as pages that each fit in APPROVAL_CHARS
    (approval.py sends at most 400 characters). Every step is on a page with its risk, its tool and
    its main target (path, app, recipient, ...); every page must be approved."""
    steps = _steps(task)
    risky = sum(1 for s in steps if s.get("risk") in ("medium", "high"))
    first = (f"{_taint_note(task)}Run this workflow? {_clip(task.get('goal'), 80)} — {len(steps)} steps, "
             f"{risky} medium or high risk")
    later = "Workflow plan, continued"
    label = " (part 99 of 99): "  # the longest part label, reserved on every page
    room_first = APPROVAL_CHARS - len(first) - len(label)
    room_later = APPROVAL_CHARS - len(later) - len(label)
    entries = [_step_entry(step, max(40, min(room_first, room_later))) for step in steps]
    pages: list[list[str]] = [[]]
    used = 0
    for entry in entries:
        room = room_first if len(pages) == 1 else room_later
        extra = len(entry) + (2 if pages[-1] else 0)
        if pages[-1] and used + extra > room:
            pages.append([])
            used, extra = 0, len(entry)
        pages[-1].append(entry)
        used += extra
    total = len(pages)
    out = []
    for index, page in enumerate(pages, 1):
        head = first if index == 1 else later
        part = f" (part {index} of {total}): " if total > 1 else ": "
        out.append(head + part + "; ".join(page))
    return out


def approval_summary(task: dict[str, Any]) -> str:
    """All the plan's pages in one text (for logs and tests; the banner gets approval_pages)."""
    return " | ".join(approval_pages(task))


def step_summary(task: dict[str, Any], step: dict[str, Any]) -> str:
    text = (f"{_taint_note(task)}Workflow step {step['id']} of {len(_steps(task))} (high risk): {_clip(step.get('text'), 120)} — "
            f"{step.get('tool')} {plan_mod.args_text(step.get('args'), 200)}")
    return _clip(text, APPROVAL_CHARS)


def taint_label(task: dict[str, Any]) -> str:
    """The security log's label for the workflow's taint (taint.audit_label), "" when clean."""
    sources = [str(s) for s in (task.get("workflow") or {}).get("taint") or [] if s]
    if not sources:
        return ""
    from jarvis_voice import taint

    return taint.audit_label(sources)


def _verify_default(step: dict[str, Any], output: str) -> Any:
    """verify_done.check on the step's APPROVED tool and arguments: the file the step was to write is
    read back from disk, so the brain's word alone never makes a step "checked"."""
    from jarvis_voice import verify_done

    return verify_done.check(str(step.get("tool") or ""), dict(step.get("args") or {}), output or None)


def _plain(value: Any) -> Any:
    """An argument's value for comparing: text without its extra spaces, numbers as numbers (never as booleans)."""
    if isinstance(value, bool):
        return ("bool", value)
    if isinstance(value, (int, float)):
        return ("number", float(value))
    if isinstance(value, str):
        return " ".join(value.split())
    if isinstance(value, dict):
        return {str(key): _plain(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_plain(item) for item in value]
    return value


def changed_args(wanted: Any, used: Any) -> list[str]:
    """The names of the plan's arguments the call left out or gave another value (sorted). Arguments the
    call added are not counted: a tool's own defaults are not a different step."""
    wanted = wanted if isinstance(wanted, dict) else {}
    used = used if isinstance(used, dict) else {}
    return sorted(str(key) for key, value in wanted.items() if key not in used or _plain(used[key]) != _plain(value))


def same_args(wanted: Any, used: Any) -> bool:
    return not changed_args(wanted, used)


def step_receipt(step: dict[str, Any], calls: Any) -> dict[str, Any] | None:
    """Plan I6: the engine's record of the call that did this step, or None.

    `calls` = this turn's tool receipts (agent_gate.turn_receipts: name, args, at, ok, output). The
    newest call to the step's own tool made since the step was handed out counts; a call made before
    the hand-out, or to another tool, does not. For a step that is not a screen step, a call with the
    plan's own arguments is taken before a newer one with others (a screen step's position is the
    brain's to find, so its arguments are not compared)."""
    if step.get("screen") is not True and step.get("args"):
        exact = [call for call in calls or () if isinstance(call, dict) and same_args(step.get("args"), call.get("args"))]
        found = _newest_call(step, exact)
        if found is not None:
            return found
    return _newest_call(step, calls)


def _newest_call(step: dict[str, Any], calls: Any) -> dict[str, Any] | None:
    tool = str(step.get("tool") or "")
    try:
        since = float(step.get("started_at") or 0.0)
    except (TypeError, ValueError):
        since = 0.0
    found = None
    for call in calls or ():
        if not isinstance(call, dict) or str(call.get("name") or "") != tool:
            continue
        try:
            at = float(call.get("at") or 0.0)
        except (TypeError, ValueError):
            continue
        if at >= since and (found is None or at >= float(found.get("at") or 0.0)):
            found = call
    return found


class Workflows:
    """The workflows of one task runner. Sync parts are called from tool handlers on the engine loop."""

    def __init__(self, runner: Any, *, approvals: Any = None, verify: Callable[[dict[str, Any], str], Any] | None = None,
                 wall: Callable[[], float] = time.time) -> None:
        self.runner = runner
        self.store = runner.store
        self._approvals = approvals
        self._verify = verify or _verify_default
        self._wall = wall
        self._asks: dict[str, asyncio.Task[bool]] = {}
        self._locks: dict[str, asyncio.Lock] = {}

    # ── helpers ────────────────────────────────────────────────────────────

    def _approval(self) -> Any:
        if self._approvals is not None:
            return self._approvals
        from jarvis_voice import approval

        return approval.APPROVALS

    def _lock(self, task_id: str) -> asyncio.Lock:
        lock = self._locks.get(task_id)
        if lock is None:
            lock = self._locks[task_id] = asyncio.Lock()
        return lock

    def _load(self, task_id: Any) -> dict[str, Any]:
        task = self.store.load(str(task_id or "").strip())
        if task is None or not isinstance(task.get("workflow"), dict):
            raise WorkflowError(f"No workflow with id {task_id}.")
        return task

    def _save_steps(self, task: dict[str, Any], **fields: Any) -> dict[str, Any] | None:
        steps = _steps(task)
        done = sum(1 for s in steps if s.get("status") in ("done", "skipped"))
        elapsed = max(0.0, self._wall() - float(task.get("created") or self._wall()))
        return self.store.update(task["id"], plan=steps, workflow=task["workflow"], rounds_done=done,
                                 elapsed=round(elapsed, 1), **fields)

    def _closed_text(self, task: dict[str, Any]) -> str:
        status = task.get("status")
        if status not in FINAL_STATUSES:
            return ""
        if status == "done":
            return task.get("result") or completion_text(task)
        reason = str(task.get("stop_reason") or "").replace("_", " ")
        return f"Workflow {task['id']} is {status}{f' ({reason})' if reason else ''}. {task.get('result') or checkpoint_text(task)}"

    def _paused_text(self, task: dict[str, Any]) -> str:
        return (f"Workflow {task['id']} is paused. {checkpoint_text(task)} It continues only when they ask "
                "(resume_task, then workflow_next).")

    def _end(self, task_id: str, status: str, reason: str, result: str) -> None:
        self.runner._finish(task_id, status, reason, result)  # noqa: SLF001 — the runner's one way to end a task

    # ── start ──────────────────────────────────────────────────────────────

    def start(self, goal: Any, steps: Any, *, origin: str, dry_run: bool = False,
              taint: Any = (), role: Any = "", workspace_id: Any = "", depends_on: Any = None) -> tuple[dict[str, Any], bool]:
        """A new workflow. Returns (task, waits for approval). Raises WorkflowError with the reason.

        `taint` = what untrusted content the planning turn had read (taint.py words; SA-02). A tainted
        plan always waits for the user's yes (its steps and arguments may come from that content), the
        sources are kept with it, and every later turn that gets one of its steps is tainted with them
        (handlers' `mark`), so the step's own tool call passes the taint gate as if in the planning turn."""
        sources = list(dict.fromkeys(str(s) for s in (taint or ()) if s))[:MAX_TAINT_SOURCES]
        from jarvis_voice.tasks.runner import in_task

        if in_task():
            raise WorkflowError(guard.NO_DELEGATION)
        goal = " ".join(str(goal or "").split())
        if not goal:
            raise WorkflowError("The goal is empty.")
        try:
            planned = plan_mod.make_steps(steps, origin=origin)
        except plan_mod.PlanError as error:
            raise WorkflowError(str(error)) from None
        try:
            chosen = roles_mod.get(role)
            roles_mod.check_steps(chosen, planned)
            linked = clean_workspace_id(workspace_id)
            needs = self.runner.check_dependencies(depends_on)
        except ValueError as error:
            raise WorkflowError(str(error)) from None
        for step in planned:  # the rule table is log-only in the engine for now: its effect is recorded, not enforced
            effect = (step.get("table") or {}).get("effect")
            if effect in ("prove", "deny"):
                logger.info(f"Workflows: rule table says {effect} for step {step['id']} ({step['tool']}); log-only, the brain's own gates still decide")
        screen = plan_mod.touches_screen(planned)
        if screen:
            allowed, reason = guard.workflow_screen_ok(origin)
            if not allowed:
                logger.info(f"Workflows: refused, it uses the screen and the request is {origin or 'unknown'}")
                raise WorkflowError(reason)
        if sum(1 for task in self.store.all() if task["status"] in OPEN_STATUSES) >= self.runner.max_open:
            raise WorkflowError(f"There are already {self.runner.max_open} open tasks; finish or cancel some first.")
        ask = dry_run or bool(sources) or plan_mod.needs_dry_run(planned)
        workflow = {
            "version": VERSION, "origin": str(origin or "unknown"), "dry_run": ask, "approved": None if ask else True,
            "approved_at": None, "checkpoint": {"step": 0, "outcome": "created", "at": self._wall()},
            "taint": sources,
        }
        if sources:
            logger.info(f"Workflows: planned in a turn that read untrusted content ({', '.join(sources)}); the plan is asked")
        with self.store._lock:  # noqa: SLF001 — one creation: the record is born with its plan and status
            saved = self.store.create(AGENT, goal, BUDGET_MINUTES, len(planned), workspace_id=linked, depends_on=needs,
                                      role=chosen.name if chosen else "")
            saved.update(plan=planned, workflow=workflow, screen=screen)
            if ask:
                # Waiting for the user's yes. store.TRANSITIONS has no queued -> needs_input, so the new
                # record is written once more as new (no earlier status to move from).
                saved.update(status="needs_input", question=plan_question(len(planned)))
            (self.store.folder(saved["id"]) / "task.json").unlink()
            self.store.save(saved, touch=False)
        self.runner._changed(saved, None)  # noqa: SLF001 — the one "task" event for the new record
        logger.info(f"Workflows: {saved['id']} created ({len(planned)} steps, screen {screen}, "
                    f"{'waiting for approval' if ask else 'all low risk'})")
        if ask:
            self._ask_soon(saved["id"])
        return saved, ask

    # ── approval (the existing on-screen approval path) ────────────────────

    def _ask_soon(self, task_id: str) -> asyncio.Task[bool] | None:
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return None  # no loop: workflow_next asks
        ask = loop.create_task(self._ask_plan(task_id), name=f"jarvis-workflow-approve-{task_id}")
        self._asks[task_id] = ask
        return ask

    async def _ask_plan(self, task_id: str) -> bool:
        task = self.store.load(task_id)
        if task is None or task.get("status") in FINAL_STATUSES:
            return False
        approved = True
        label = taint_label(task)
        for page in approval_pages(task):  # every page must get its own yes; the first no ends it
            try:
                approved = await self._approval().ask(page, taint=label) is True
            except Exception as error:  # noqa: BLE001 — a broken channel is never a yes
                logger.warning(f"Workflows: the plan approval failed ({type(error).__name__}) — not approved")
                approved = False
            now = self.store.load(task_id)
            if not approved or now is None or now.get("status") in FINAL_STATUSES:
                break
        task = self.store.load(task_id)
        if task is None or task.get("status") in FINAL_STATUSES:
            return False  # cancelled or stopped meanwhile: the answer changes nothing
        if not approved:
            self._end(task_id, "cancelled", "declined",
                      "The plan was not approved (declined, or no answer in time), so nothing was done.")
            return False
        workflow = dict(task["workflow"])
        workflow.update(approved=True, approved_at=self._wall(), checkpoint={"step": 0, "outcome": "approved", "at": self._wall()})
        fields: dict[str, Any] = {"workflow": workflow, "question": ""}
        if task.get("status") == "needs_input":
            fields["status"] = "queued"
        self.store.update(task_id, **fields)
        logger.info(f"Workflows: {task_id} plan approved by the user")
        return True

    async def _await_plan(self, task_id: str) -> bool:
        ask = self._asks.get(task_id)
        if ask is None or ask.done():
            task = self.store.load(task_id)
            if task is not None and task.get("status") in ("queued", "needs_input"):
                # Asked again (after a restart, or a steer note queued it). store.TRANSITIONS has no
                # queued -> needs_input: it stays queued, with the question shown.
                self.store.update(task_id, question=plan_question(len(_steps(task))))
            ask = self._ask_soon(task_id)
            if ask is None:
                return False
        try:
            return bool(await asyncio.shield(ask))
        finally:
            if ask.done():
                self._asks.pop(task_id, None)

    # ── hand out the next step ─────────────────────────────────────────────

    async def next(self, task_id: Any, *, origin: str) -> str:
        task = self._load(task_id)
        async with self._lock(task["id"]):
            return await self._next(task["id"], origin)

    async def _next(self, task_id: str, origin: str, *, lead: str = "") -> str:
        task = self._load(task_id)
        closed = self._closed_text(task)
        if closed:
            return closed
        if task.get("status") == "paused":
            return self._paused_text(task)
        if task.get("status") == "interrupted":
            return (f"Workflow {task_id} was stopped by a restart in the middle of its work. {checkpoint_text(task)} "
                    f"It goes on only when they say so: ask them, then resume_task with id {task_id} and workflow_next.")
        state, why = coordinator_mod.dependency_state(self.store, task)
        if state == "failed":
            self._end(task_id, "failed", "dependency_failed", f"Not started: {why}.")
            return self._closed_text(self._load(task_id))
        if state == "waiting":
            if task.get("waiting") != why:
                self.store.update(task_id, waiting=why)
            return f"Workflow {task_id} waits: {why}. No step was handed out; continue it (workflow_next) once that is done."
        if task.get("screen") is True:
            allowed, reason = guard.workflow_screen_ok(origin)
            if not allowed:
                return f"Workflow {task_id} waits: {reason}"
        if task["workflow"].get("approved") is not True:
            approved = await self._await_plan(task_id)
            task = self._load(task_id)
            closed = self._closed_text(task)
            if closed:
                return closed
            if task.get("status") == "paused":
                return self._paused_text(task)
            if not approved:
                return f"Workflow {task_id} is still waiting for their approval on screen."
        if task.get("status") == "running" and task.get("pause_requested"):
            self.store.update(task_id, status="paused", pause_requested=False, resume_reason="paused")
            return self._paused_text(self._load(task_id))
        if task.get("status") in ("queued", "needs_input"):
            if task.get("status") == "needs_input":
                task = self.store.update(task_id, status="queued", question="") or task
            task = self.store.update(task_id, status="running", stop_reason="", resume_reason="", question="") or task
        steps = _steps(task)
        for step in steps:
            if step.get("status") in ("started", "needs_verify"):
                blocked = await self._claim(task, step)
                return lead + (blocked or self._instruction(task, step, again=True))
        step = next((s for s in steps if s.get("status") == "pending"), None)
        if step is None:
            self._end(task_id, "done", "", completion_text(task))
            return completion_text(self._load(task_id))
        blocked = await self._claim(task, step)
        if blocked:
            return lead + blocked
        task = self._load(task_id)
        closed = self._closed_text(task)
        if closed:
            return closed
        if task.get("status") == "paused":
            return self._paused_text(task)
        steps = _steps(task)
        step = next(s for s in steps if s.get("id") == step["id"])
        if step.get("risk") == "high":
            try:
                approved = await self._approval().ask(step_summary(task, step), taint=taint_label(task)) is True
            except Exception as error:  # noqa: BLE001
                logger.warning(f"Workflows: a step approval failed ({type(error).__name__}) — not approved")
                approved = False
            task = self._load(task_id)
            closed = self._closed_text(task)
            if closed:
                return closed
            if not approved:
                self._end(task_id, "stopped", "declined",
                          f"Step {step['id']} ({_clip(step.get('text'), 80)}) was not approved, so the workflow stopped there. "
                          + checkpoint_text(task))
                return self._closed_text(self._load(task_id))
            if task.get("status") == "paused":
                return self._paused_text(task)  # paused while the question was open: asked again after a resume
            step = next(s for s in _steps(task) if s.get("id") == step["id"])
            steps = _steps(task)
        step.update(status="started", started_at=self._wall(), ended_at=None, attempts=int(step.get("attempts") or 0) + 1)
        task["plan"] = steps
        task["workflow"]["checkpoint"] = {"step": step["id"], "outcome": "handed_out", "at": self._wall()}
        self._save_steps(task)
        return lead + self._instruction(task, step)

    async def _claim(self, task: dict[str, Any], step: dict[str, Any]) -> str:
        """Take what the step writes to or acts in (coordinator.py) for this workflow. "" when held (the
        `waiting` note is cleared); else the plain reason, saved as `waiting`, and no step goes out."""
        coordinator = getattr(self.runner, "coordinator", None)
        needed = coordinator_mod.resources_for(step.get("tool"), step.get("args"))
        if coordinator is not None and needed:
            # "active" → the real workspace / tab id the app names now (else every workspace: conservative).
            from jarvis_voice import workspaces

            needed = await coordinator_mod.resolve(needed, workspaces.resolve_active)
        if coordinator is None or not needed:
            if task.get("waiting"):
                self.store.update(task["id"], waiting="")
            return ""
        ok, why = await coordinator.acquire(needed, task["id"], str(task.get("role") or ""), [step.get("tool")])
        now = self.store.load(task["id"]) or task
        if ok:
            if now.get("status") != "running":
                coordinator.release_owner(task["id"])  # stopped or paused while it waited
            if now.get("waiting"):
                self.store.update(task["id"], waiting="")
            return ""
        logger.info(f"Workflows: {task['id']} step {step.get('id')} waits — {why}")
        if now.get("status") in OPEN_STATUSES and now.get("waiting") != why:
            self.store.update(task["id"], waiting=why)
        return (f"Workflow {task['id']} waits: {why}. Step {step.get('id')} was not handed out. Tell them, and continue it "
                f"(workflow_next with id {task['id']}) once the other one is done, or stop one of them.")

    def _instruction(self, task: dict[str, Any], step: dict[str, Any], again: bool = False) -> str:
        total = len(_steps(task))
        head = f"Workflow {task['id']}, step {step['id']} of {total} ({step.get('risk')} risk): {step.get('text')}."
        report = (f"Then call workflow_report with id {task['id']}, step {step['id']}, ok true or false, the error if it "
                  "failed, and the tool's answer in output.")
        if step.get("status") == "needs_verify":
            return (f"{head} It was handed out before an interruption and may already have happened; it is not safe to "
                    "repeat. Check whether it happened (look or read; do not do it again), then call workflow_report with "
                    f"id {task['id']}, step {step['id']}, ok true if it happened or false if it did not.")
        args = json.dumps(step.get("args") or {}, ensure_ascii=False)
        retry = f" This is try {step.get('attempts')} of {MAX_STEP_ATTEMPTS}." if int(step.get("attempts") or 0) > 1 else ""
        still = " It is still waiting for its report." if again else ""
        return f"{head}{still}{retry} Do exactly this now and nothing else: call {step.get('tool')} with {args}. {report}"

    # ── a step's report ────────────────────────────────────────────────────

    async def report(self, task_id: Any, step_id: Any, ok: bool, *, error: str = "", output: str = "", origin: str,
                     calls: Any = None, look: Callable[[str], Any] | None = None) -> str:
        """`calls`: this turn's tool receipts (plan I6), or None when the caller has no record of them
        (then "ok" is taken as before, and the step is at most "receipt"). `look`: looks for a screen
        step's expected result (async; returns (SEEN / NOT_SEEN / "", words))."""
        task = self._load(task_id)
        async with self._lock(task["id"]):
            return await self._report(task["id"], step_id, ok, error, output, origin, calls, look)

    async def _expected(self, step: dict[str, Any], look: Callable[[str], Any] | None) -> tuple[str, str]:
        """Plan I6: a screen step's expected result, looked for after it ran. ("", "") = nothing to look for, or no way to look."""
        expect = str(step.get("expect") or "").strip()
        if not expect or step.get("screen") is not True or look is None:
            return "", ""
        state, words = "", ""
        for attempt in range(EXPECT_LOOKS):
            if attempt:
                await asyncio.sleep(EXPECT_WAIT_SECS)
            try:
                state, words = await look(expect)
            except Exception as error:  # noqa: BLE001: a look that cannot run proves nothing either way
                logger.debug(f"Workflows: the expected result could not be looked for ({type(error).__name__})")
                return "", ""
            if state != NOT_SEEN:
                break
        return (state, _clip(words, 200)) if state in (SEEN, NOT_SEEN) else ("", "")

    async def _report(self, task_id: str, step_id: Any, ok: bool, error: str, output: str, origin: str,
                      calls: Any = None, look: Callable[[str], Any] | None = None) -> str:
        task = self._load(task_id)
        try:
            number = int(step_id)
        except (TypeError, ValueError):
            return "Give the step number that was handed out."
        steps = _steps(task)
        step = next((s for s in steps if s.get("id") == number), None)
        if step is None:
            return f"Workflow {task_id} has no step {number}."
        if step.get("status") not in ("started", "needs_verify"):
            return (f"Step {number} was not handed out (it is {step.get('status')}). Call workflow_next with id {task_id} "
                    "for the step to do now.")
        verifying = step.get("status") == "needs_verify"
        found: Any = None
        changed: list[str] = []
        if ok and not verifying and calls is not None:
            # Plan I6: the brain's "ok" counts only with the engine's own record of the call.
            receipt = step_receipt(step, calls)
            if receipt is None:
                count = int(step.get("unverified") or 0) + 1
                step.update(check=UNVERIFIED, unverified=count)
                if count < MAX_UNVERIFIED:
                    task["plan"] = steps
                    task["workflow"]["checkpoint"] = {"step": number, "outcome": UNVERIFIED, "at": self._wall()}
                    self._save_steps(task)
                    logger.info(f"Workflows: {task_id} step {number} reported ok with no call to its tool — not accepted")
                    return (f"NOT ACCEPTED: step {number} is not marked done. No call to {step.get('tool')} was recorded since the "
                            "step was handed out, so there is nothing to show it happened. Call that tool now with the "
                            f"arguments given ({plan_mod.args_text(step.get('args'), 300)}), then call workflow_report again. "
                            "If you cannot do it, report ok false with the reason. Do not tell them this step is done.")
                ok, error = False, (f"reported as done {count} times, but no call to {step.get('tool')} was recorded, "
                                    "so it did not happen")
            elif receipt.get("ok") is False:
                ok, error = False, f"the tool call failed: {_clip(receipt.get('output'), 200) or 'it came back as an error'}"
            elif receipt.get("ok") is not True:
                # Review of I6: the call passed the gate and has not come back (reported in the same message as
                # the call, or a result that never arrived). A call still running is not evidence.
                count = int(step.get("unverified") or 0) + 1
                step["unverified"] = count
                if count < MAX_UNVERIFIED:
                    task["plan"] = steps
                    task["workflow"]["checkpoint"] = {"step": number, "outcome": "no_result_yet", "at": self._wall()}
                    self._save_steps(task)
                    logger.info(f"Workflows: {task_id} step {number} reported ok before its call came back — not accepted")
                    return (f"NOT ACCEPTED: step {number} is not marked done yet. The call to {step.get('tool')} has not come back, "
                            "so what it did is not known. Do not call it again. Wait for its result, then call workflow_report "
                            "again with what it answered. Do not tell them this step is done.")
                ok, error = False, (f"reported as done {count} times, but the result of the call to {step.get('tool')} never came "
                                    "back, so it is not known whether it happened")
            else:
                output = str(receipt.get("output") or "") or output   # the call's real answer, not the brain's retelling
                step.pop("unverified", None)
                if step.get("screen") is not True:
                    changed = changed_args(step.get("args"), receipt.get("args"))
        expected = ("", "")
        if ok and not verifying:
            try:
                found = await asyncio.to_thread(self._verify, step, _clip(output, MAX_OUTPUT_CHARS))
            except Exception as error_:  # noqa: BLE001 — a check that cannot run proves nothing either way
                logger.debug(f"Workflows: check skipped — {error_}")
                found = None
            if getattr(found, "status", "") == "missing":
                ok, error = False, f"checked after it ran: {getattr(found, 'seen', '') or 'the effect is not there'}"
        if ok and not verifying:
            expected = await self._expected(step, look)
        retry = False
        now = self._wall()
        if ok:
            # After an interruption nothing ran in this turn: it is the brain's word (SAID), never a receipt.
            status = getattr(found, "status", "") if found is not None else (SAID if verifying else "none")
            seen = _clip(getattr(found, "seen", ""), 200)
            if expected[0]:
                status, seen = expected   # looked at the screen: seen, or not seen (never a bare receipt)
            elif changed and status != SEEN:
                # Only the arguments' names are kept: the values the brain used may come from a page.
                status, seen = OTHER_ARGS, _clip("the call differed from the plan in: " + ", ".join(changed), 200)
            step.update(status="done", ended_at=now, check=status, seen=seen, error="")
        else:
            step["error"] = _clip(error or "no reason was given", MAX_ERROR_CHARS)
            if (not verifying and step.get("retry_safe") is True and int(step.get("attempts") or 0) < MAX_STEP_ATTEMPTS):
                step.update(status="pending", started_at=None)
                retry = True
            else:
                step.update(status="failed", ended_at=now)
        task["plan"] = steps
        outcome = "done" if ok else ("retry" if retry else "failed")
        task["workflow"]["checkpoint"] = {"step": number, "outcome": outcome, "at": now}
        task = self._save_steps(task) or task
        logger.info(f"Workflows: {task_id} step {number} {outcome}" + (f" ({step.get('check')})" if ok else ""))
        closed = self._closed_text(task)
        if closed:
            return closed  # stopped or cancelled while the step ran: its outcome is in the checkpoint
        if task.get("status") == "running" and task.get("pause_requested"):
            # Paused after this step (runner.pause while a step was in progress), unless it was the last one.
            if not all(s.get("status") in ("done", "skipped") for s in _steps(task)) and (ok or retry):
                task = self.store.update(task_id, status="paused", pause_requested=False, resume_reason="paused") or task
        if not ok and not retry:
            result = (f"Step {number} ({_clip(step.get('text'), 80)}) failed: {step['error']}. The workflow stopped there. "
                      + checkpoint_text(task))
            self._end(task_id, "failed", "step_failed", result)
            return result
        if task.get("status") == "paused":
            return self._paused_text(task)  # paused while the step ran: the rest waits for a resume
        if all(s.get("status") in ("done", "skipped") for s in _steps(task)):
            text = completion_text(task)
            if task.get("status") == "queued":
                self.store.update(task_id, status="running")
            self._end(task_id, "done", "", text)
            return text
        lead = (f"Step {number} failed ({step['error']}). It is safe to repeat, so it is tried once more. "
                if retry else "")
        return await self._next(task_id, origin, lead=lead)

    # ── status ─────────────────────────────────────────────────────────────

    def describe(self, task_id: Any) -> str:
        task = self._load(task_id)
        return (f"Workflow {task['id']} ({task['status'].replace('_', ' ')}): {_clip(task.get('goal'), 200)}\n"
                f"{plan_text(task)}\n{checkpoint_text(task)}")


def manager_for(runner: Any) -> Workflows:
    """The one Workflows of a runner (kept on it)."""
    manager = getattr(runner, "_workflows", None)
    if not isinstance(manager, Workflows):
        manager = Workflows(runner)
        runner._workflows = manager  # noqa: SLF001
    return manager


# ── the brain's tools ────────────────────────────────────────────────────────────


def _text(text: str, error: bool = False) -> dict[str, Any]:
    out: dict[str, Any] = {"content": [{"type": "text", "text": text}]}
    if error:
        out["is_error"] = True
    return out


def turn_taint(brain: Any) -> list[str]:
    """What untrusted content the brain's current turn has read (agent.py `_taint`, taint.py words)."""
    found = getattr(brain, "_taint", None) if brain is not None else None
    return [str(s) for s in found if s] if isinstance(found, list) else []


def mark_turn_taint(brain: Any, sources: Any) -> None:
    """Taint the brain's current turn with a workflow's planning-turn sources (SA-02): the step it is
    handed comes from that content, so its own tool call meets the taint gate (agent.py) just as it
    would have in the turn that planned it. Cleared with the rest of the turn's taint at turn end."""
    found = getattr(brain, "_taint", None) if brain is not None else None
    if not isinstance(found, list):
        raise RuntimeError("the turn's taint cannot be marked")  # carry() then hands out nothing
    for source in sources or ():
        if source and source not in found:
            found.append(str(source))
            logger.info(f"Workflows: turn tainted by the workflow's plan — {source}")


def taint_hooks(brain: Any) -> dict[str, Callable[..., Any]]:
    """`handlers` / `sdk_tools` keyword arguments that read and mark the brain's turn taint."""
    return {"taint": lambda: turn_taint(brain), "mark": lambda sources: mark_turn_taint(brain, sources)}


def turn_calls(brain: Any) -> list[dict[str, Any]] | None:
    """Plan I6: the tool receipts of the brain's current turn (agent_gate.turn_receipts). None when
    this brain keeps none (then a step's "ok" is taken as before)."""
    read = getattr(brain, "turn_receipts", None) if brain is not None else None
    if not callable(read) or not isinstance(getattr(brain, "_receipts", None), dict):
        return None
    try:
        return list(read())
    except Exception:  # noqa: BLE001: unreadable = no call is on record (a step then stays unverified)
        return []


async def look_on_screen(brain: Any, expect: str) -> tuple[str, str]:
    """Plan I6: is `expect` (a control's name, a window title, or words) on the screen now?

    (SEEN, what was found) / (NOT_SEEN, what was looked at) / ("", "") when there is no way to look
    (screen control off, not Windows, a private window, a stop). A look only: the window in front's
    title and controls through UI Automation, and the text on the screen through local OCR only when
    `[screen] live_vision` is on. What is found is screen text: recorded, never acted on."""
    screen = getattr(brain, "_screen", None) if brain is not None else None
    if screen is None:
        return "", ""
    from jarvis_voice import vision
    from jarvis_voice.vision import resolve as rs

    found = await vision.tools_for(screen).look_for(expect, ocr=vision.enabled(screen))
    if not found.sources:
        return "", ""   # neither UI Automation nor OCR could be read
    title = str(getattr(found.snapshot, "window_title", "") or "")
    if title and rs.score(expect, title) >= rs.CLICK_MIN:
        return SEEN, f'the window in front is titled "{rs.clean(title)}"'
    best = found.best
    if best is not None and best.confidence >= rs.CLICK_MIN:
        if best.source != rs.UIA:
            # Words read by OCR are anyone's text (taint.SCREEN_TEXT), as for find_on_screen and click_text:
            # the turn is marked before they are handed back, and they are not handed back if it cannot be.
            from jarvis_voice import taint

            try:
                mark_turn_taint(brain, [taint.SCREEN_TEXT])
            except RuntimeError:
                return "", ""
        how = "UI Automation" if best.source == rs.UIA else "OCR"
        return SEEN, f"the screen shows the {best.describe()} ({how}, in {best.window})"
    looked = " and ".join({rs.UIA: "the controls of the window in front", rs.OCR: "the text on the screen"}[s] for s in found.sources)
    return NOT_SEEN, f'"{rs.clean(expect)}" was not found (looked at {looked})'


def evidence_hooks(brain: Any) -> dict[str, Callable[..., Any]]:
    """`handlers` / `sdk_tools` keyword arguments for plan I6: the turn's tool receipts and the look at the screen."""
    return {"calls": lambda: turn_calls(brain), "look": lambda expect: look_on_screen(brain, expect)}


def handlers(manager: Workflows, origin: Callable[[], str] | None = None, *,
             taint: Callable[[], list[str]] | None = None,
             mark: Callable[[list[str]], None] | None = None,
             calls: Callable[[], Any] | None = None,
             look: Callable[[str], Any] | None = None) -> dict[str, Any]:
    """Plain async handlers (tested directly, wrapped as SDK tools by `sdk_tools`).

    `taint` reads the current turn's untrusted sources (SA-02) when a workflow is planned; `mark`
    adds a tainted workflow's sources to the current turn before one of its steps is handed out.
    `calls` reads the current turn's tool receipts and `look` looks for a screen step's expected
    result (plan I6, `evidence_hooks`)."""

    receipts = calls   # (the name `calls` is the handler table further down)

    def read_calls() -> Any:
        if receipts is None:
            return None
        try:
            return receipts()
        except Exception:  # noqa: BLE001: unreadable = no call is on record
            return []

    def where() -> str:
        try:
            return str(origin() if origin is not None else "unknown") or "unknown"
        except Exception:  # noqa: BLE001 — unknown = not live
            return "unknown"

    def read_taint() -> list[str]:
        if taint is None:
            return []
        try:
            return [str(s) for s in taint() or () if s]
        except Exception:  # noqa: BLE001 — unreadable taint: the plan is asked anyway
            return ["untrusted content"]

    def carry(task_id: str) -> bool:
        """A tainted workflow taints the turn before it hands out a step. False (nothing handed out)
        when the turn cannot be tainted: fail closed."""
        record = manager.store.load(task_id) if task_id else None
        sources = list(((record or {}).get("workflow") or {}).get("taint") or [])
        if not sources:
            return True
        if mark is None:
            return False
        try:
            mark(sources)
            return True
        except Exception as error:  # noqa: BLE001
            logger.warning(f"Workflows: could not taint the turn ({type(error).__name__}) — no step handed out")
            return False

    def uncarried(task_id: str) -> dict[str, Any]:
        return _text(f"Workflow {task_id} was planned after reading untrusted content, and this turn cannot carry that "
                     "for the approval checks, so no step was handed out. Tell them it stopped here.", error=True)

    async def start_workflow(args: dict[str, Any]) -> dict[str, Any]:
        args = args or {}
        here = where()
        try:
            task, waits = manager.start(args.get("goal"), args.get("steps"), origin=here, dry_run=args.get("dry_run") is True,
                                        taint=read_taint(), role=args.get("role") or "",
                                        workspace_id=args.get("workspace_id") or "", depends_on=args.get("depends_on"))
        except WorkflowError as error:
            return _text(f"Not started: {error}", error=True)
        plan = plan_text(task)
        if waits:
            return _text(
                f"Workflow {task['id']} is planned and nothing has run. The plan:\n{plan}\n"
                "The app is asking them to approve it on screen now. Tell them the plan in short, then call "
                f"workflow_next with id {task['id']}: it waits for their answer and hands out step 1."
            )
        if not carry(task["id"]):
            return uncarried(task["id"])
        first = await manager.next(task["id"], origin=here)
        return _text(f"Workflow {task['id']} started (all steps low risk). The plan:\n{plan}\n\n{first}")

    async def workflow_next(args: dict[str, Any]) -> dict[str, Any]:
        task_id = str((args or {}).get("id") or "").strip()
        if not task_id:
            return _text("Give the workflow id.", error=True)
        if not carry(task_id):
            return uncarried(task_id)
        try:
            return _text(await manager.next(task_id, origin=where()))
        except WorkflowError as error:
            return _text(str(error), error=True)

    async def workflow_report(args: dict[str, Any]) -> dict[str, Any]:
        args = args or {}
        task_id = str(args.get("id") or "").strip()
        if not task_id:
            return _text("Give the workflow id.", error=True)
        if not carry(task_id):
            return uncarried(task_id)
        try:
            return _text(await manager.report(
                task_id, args.get("step"), args.get("ok") is True, error=str(args.get("error") or ""),
                output=str(args.get("output") or ""), origin=where(), calls=read_calls(), look=look,
            ))
        except WorkflowError as error:
            return _text(str(error), error=True)

    calls = {"start_workflow": start_workflow, "workflow_next": workflow_next, "workflow_report": workflow_report}

    def no_delegation(handler: Any) -> Any:
        async def wrapped(args: dict[str, Any]) -> dict[str, Any]:
            from jarvis_voice.tasks.runner import in_task

            if in_task():  # a task's own session reached a brain tool: refuse
                return _text(guard.NO_DELEGATION, error=True)
            return await handler(args)

        return wrapped

    return {name: no_delegation(handler) for name, handler in calls.items()}


STEP_SCHEMA = {"type": "object", "properties": {
    "say": {"type": "string", "description": "What the step does, in plain words (shown to the user)."},
    "kind": {"type": "string", "enum": list(plan_mod.KIND_NAMES), "description": "What sort of action it is (decides its risk)."},
    "tool": {"type": "string", "description": "The exact name of the tool that does it, e.g. mcp__computer__launch_app or Write."},
    "args": {"type": "object", "description": "The exact arguments for that tool."},
    "risk": {"type": "string", "enum": list(plan_mod.RISKS), "description": "Optional: raise the risk (it is never lowered)."},
    "expect": {"type": "string", "description": "Optional, for a step that acts on the screen: the name of a control, the window "
               "title or the words that should be on the screen once it has worked. It is looked for after the step."},
}, "required": ["say", "kind", "tool"]}


def sdk_tools(manager: Workflows, origin: Callable[[], str] | None = None, *,
              taint: Callable[[], list[str]] | None = None,
              mark: Callable[[list[str]], None] | None = None,
              calls: Callable[[], Any] | None = None,
              look: Callable[[str], Any] | None = None) -> list[Any]:
    from claude_agent_sdk import tool

    calls = handlers(manager, origin, taint=taint, mark=mark, calls=calls, look=look)
    return [
        tool(
            "start_workflow",
            "Do a job of several steps on this PC as a checked workflow (open apps, move or write files, type, click). "
            "Give every step up front: what it does, its kind, and the exact tool and arguments. If any step is medium or "
            "high risk the user must approve the whole plan on screen before anything runs. Then do the steps one at a "
            "time, exactly as handed out, and report each with workflow_report. Steps that use the screen only run when "
            "the user asked for it in this conversation. Pause, resume or cancel it with pause_task, resume_task, stop_task.",
            {"type": "object", "properties": {
                "goal": {"type": "string", "description": "What the workflow is for, in one sentence."},
                "steps": {"type": "array", "items": STEP_SCHEMA, "description": f"The steps in order (at most {plan_mod.MAX_STEPS})."},
                "dry_run": {"type": "boolean", "description": "Ask for approval of the plan even if every step is low risk (optional)."},
                "role": {"type": "string", "enum": list(roles_mod.NAMES),
                         "description": f"Optional: the kind of job, which limits the tools its steps may use. {roles_mod.menu()}"},
                "workspace_id": {"type": "string", "description": "Optional: the workspace (w_..., from workspace_list) it works in; shown in that workspace's tasks panel."},
                "depends_on": {"type": "array", "items": {"type": "string"},
                               "description": "Optional: task ids that must be done before its first step."},
            }, "required": ["goal", "steps"]},
        )(calls["start_workflow"]),
        tool(
            "workflow_next",
            "A workflow's next step: waits for the user's approval of the plan if it is still open, then says exactly what "
            "to do now. Also tells you if it is paused, stopped or finished.",
            {"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"]},
        )(calls["workflow_next"]),
        tool(
            "workflow_report",
            "Report how the workflow step you just did went (ok true or false, the error, the tool's answer). Report ok true "
            "only after you really called the step's tool: the engine checks its own record of your tool calls, and the "
            "effect where it can, then you get the next step or the result.",
            {"type": "object", "properties": {
                "id": {"type": "string"}, "step": {"type": "integer"}, "ok": {"type": "boolean"},
                "error": {"type": "string", "description": "Why it failed (when ok is false)."},
                "output": {"type": "string", "description": "The tool's answer, short."},
            }, "required": ["id", "step", "ok"]},
        )(calls["workflow_report"]),
    ]

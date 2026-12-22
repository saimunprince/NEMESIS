"""The main brain's tools for background tasks (in-process MCP server "tasks").

    start_task(agent, goal, minutes?, priority?, deadline?, workspace?, workspace_id?, depends_on?)   queue a job
    task_status(id?)                    one task in detail, or a short list
    stop_task(id, wrap_up?)             stop now, or ask it to finish early with a result
    steer_task(id, note)                a note the task follows from its next round (answers ask_user)
    pause_task(id) / resume_task(id)    pause after the current round / continue

Results are short plain text, meant to be read out.

Also here:
    task_agent_handlers / task_agent_tools   the task agent's own record tools
        (set_plan, update_step, add_evidence, ask_user) — they only touch its task.json
    app_command(runner, body)                the app's Task panel: list / pause / resume /
        cancel / stop / steer / priority, as plain JSON
"""

from __future__ import annotations

from typing import Any

from jarvis_voice.tasks import store as store_mod
from jarvis_voice.tasks.runner import Route, TaskError, TaskRunner, get_runner, in_task
from jarvis_voice.tasks.store import TaskStore

SERVER = "tasks"
PREFIX = f"mcp__{SERVER}__"
LABELS = {
    "start_task": "Starting a background task",
    "task_status": "Checking background tasks",
    "stop_task": "Stopping a background task",
    "steer_task": "Updating a background task",
    "pause_task": "Pausing a background task",
    "resume_task": "Resuming a background task",
    # Workflows (workflow.py), only with [agent] workflows.
    "start_workflow": "Starting a workflow",
    "workflow_next": "Continuing a workflow",
    "workflow_report": "Checking a workflow step",
}


def _text(text: str, error: bool = False) -> dict[str, Any]:
    out: dict[str, Any] = {"content": [{"type": "text", "text": text}]}
    if error:
        out["is_error"] = True
    return out


def handlers(runner: TaskRunner) -> dict[str, Any]:
    """Plain async handlers (tested directly, wrapped as SDK tools by `brain_tools`)."""

    async def start_task(args: dict[str, Any]) -> dict[str, Any]:
        args = args or {}
        try:
            task = runner.start(
                str(args.get("agent") or "general"), str(args.get("goal") or ""), args.get("minutes"),
                priority=args.get("priority") or "normal", deadline=args.get("deadline") or "", workspace=args.get("workspace") or "",
                workspace_id=args.get("workspace_id") or "", depends_on=args.get("depends_on"),
            )
        except TaskError as error:
            return _text(f"Not started: {error}", error=True)
        waiting = "" if runner.route is not None else " It starts as soon as the brain is connected."
        if task.get("depends_on"):
            waiting += f" It waits for {', '.join(task['depends_on'])} to finish first."
        return _text(
            f"Started task {task['id']} with the {task['agent']} agent (up to {task['budget']['minutes']} minutes)."
            f"{waiting} It runs in the background; check it with task_status."
        )

    async def task_status(args: dict[str, Any]) -> dict[str, Any]:
        return _text(runner.status(str((args or {}).get("id") or "").strip() or None))

    async def stop_task(args: dict[str, Any]) -> dict[str, Any]:
        args = args or {}
        task_id = str(args.get("id") or "").strip()
        if not task_id:
            return _text("Give the task id (task_status lists them).", error=True)
        return _text(runner.stop(task_id, wrap_up=args.get("wrap_up") is True))

    async def steer_task(args: dict[str, Any]) -> dict[str, Any]:
        args = args or {}
        task_id = str(args.get("id") or "").strip()
        if not task_id:
            return _text("Give the task id (task_status lists them).", error=True)
        return _text(runner.steer(task_id, str(args.get("note") or "")))

    async def pause_task(args: dict[str, Any]) -> dict[str, Any]:
        task_id = str((args or {}).get("id") or "").strip()
        if not task_id:
            return _text("Give the task id (task_status lists them).", error=True)
        return _text(runner.pause(task_id))

    async def resume_task(args: dict[str, Any]) -> dict[str, Any]:
        task_id = str((args or {}).get("id") or "").strip()
        if not task_id:
            return _text("Give the task id (task_status lists them).", error=True)
        return _text(runner.resume(task_id))

    calls = {
        "start_task": start_task, "task_status": task_status, "stop_task": stop_task, "steer_task": steer_task,
        "pause_task": pause_task, "resume_task": resume_task,
    }

    def no_delegation(handler: Any) -> Any:
        async def wrapped(args: dict[str, Any]) -> dict[str, Any]:
            if in_task():  # a task's own session reached a brain tool: refuse (no recursive delegation)
                from jarvis_voice.tasks.guard import NO_DELEGATION

                return _text(NO_DELEGATION, error=True)
            return await handler(args)

        return wrapped

    return {name: no_delegation(handler) for name, handler in calls.items()}


def brain_tools(route: Route | None, runner: TaskRunner | None = None, brain: Any = None) -> list[Any]:
    """SDK tools for the main brain. Hands the brain's route to the runner (queued tasks can start).

    With `[agent] workflows` on, also the workflow tools (workflow.py); `brain` tells them whether
    its turn is a live request (workflow.turn_origin) and carries its turn taint (SA-02) into and out of
    a workflow (workflow.taint_hooks). No brain = not live (screen steps refused)."""
    from claude_agent_sdk import tool

    from jarvis_voice.tasks import workflow

    runner = runner or get_runner()
    if route is not None:
        runner.set_route(route)
    agents = runner.agents()
    menu = "; ".join(f"{name}: {agent.description}" for name, agent in sorted(agents.items())) or "general"
    calls = handlers(runner)
    flows = workflow.sdk_tools(workflow.manager_for(runner), lambda: workflow.turn_origin(brain),
                               **workflow.taint_hooks(brain), **workflow.evidence_hooks(brain),
                               ) if workflow.enabled(getattr(runner, "settings", None)) else []
    return flows + [
        tool(
            "start_task",
            "Start a long job in the background (research, comparing options, reading many pages, reviewing a code "
            "folder read-only) that keeps running while you talk about other things. Background agents can only read the "
            f"web, their own notes and (some agents) one folder the user names; they cannot act on this PC. Agents: {menu}. "
            "Tell them it started; do not wait for it.",
            {"type": "object", "properties": {
                "agent": {"type": "string", "description": "Agent name (default general)."},
                "goal": {"type": "string", "description": "What the task must find out or produce, in full sentences."},
                "minutes": {"type": "integer", "description": "Time budget, 1-720 minutes (optional)."},
                "priority": {"type": "string", "enum": ["low", "normal", "high"], "description": "Queue order (optional)."},
                "deadline": {"type": "string", "description": "ISO date-time it must finish by, e.g. 2026-12-03T18:00 (optional)."},
                "workspace": {"type": "string", "description": "Full path of the folder to read, for agents that need one (optional)."},
                "workspace_id": {"type": "string", "description": "The workspace (w_..., from workspace_list) it belongs to, so it shows in that workspace's tasks panel (optional)."},
                "depends_on": {"type": "array", "items": {"type": "string"},
                               "description": "Task ids that must be done before it starts (optional)."},
            }, "required": ["goal"]},
        )(calls["start_task"]),
        tool(
            "task_status",
            "How background tasks are doing. With an id: that task in detail, including its result when finished.",
            {"type": "object", "properties": {"id": {"type": "string", "description": "Task id, e.g. t-1a2b3c4d (optional)."}}},
        )(calls["task_status"]),
        tool(
            "stop_task",
            "Stop a background task. wrap_up=true asks it to finish early and report what it has instead of stopping cold.",
            {"type": "object", "properties": {
                "id": {"type": "string"}, "wrap_up": {"type": "boolean", "description": "Finish early with a result (optional)."},
            }, "required": ["id"]},
        )(calls["stop_task"]),
        tool(
            "steer_task",
            "Give a background task a new instruction; it follows it from its next round. When a task asked a question "
            "(status needs input), the note is the answer and the task continues.",
            {"type": "object", "properties": {"id": {"type": "string"}, "note": {"type": "string"}}, "required": ["id", "note"]},
        )(calls["steer_task"]),
        tool(
            "pause_task", "Pause a background task after its current round (it keeps its progress).",
            {"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"]},
        )(calls["pause_task"]),
        tool(
            "resume_task", "Continue a paused background task from where it stopped.",
            {"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"]},
        )(calls["resume_task"]),
    ]


def route_of(config: Any) -> Route:
    """The main brain's route (AgentConfig) — same model, credentials and SDK home."""
    return Route(model=config.model, env=dict(config.env), effort=config.effort, thinking=config.thinking)


# ── The task agent's own record tools (server guard.TASK_SERVER) ─────────────────


def task_agent_handlers(store: TaskStore, task_id: str) -> dict[str, Any]:
    """Plain async handlers for set_plan / update_step / add_evidence / ask_user (one task only)."""

    def change(edit: Any) -> dict[str, Any]:
        try:
            with store._lock:  # one load-change-save, like store.update
                task = store.load(task_id)
                if task is None:
                    return _text("This task no longer exists.", error=True)
                reply = edit(task)
                store.save(task)
            return _text(reply)
        except ValueError as error:
            return _text(f"Not saved: {error}.", error=True)

    async def set_plan(args: dict[str, Any]) -> dict[str, Any]:
        steps = (args or {}).get("steps")

        def edit(task: dict[str, Any]) -> str:
            old = task.get("plan") or []
            if any(step.get("status") in ("started", "needs_verify") and step.get("irreversible") for step in old):
                raise ValueError("an irreversible step is still open; finish or verify it before replacing the plan")
            task["plan"] = store_mod.make_plan(steps)
            return f"Plan saved with {len(task['plan'])} steps. Mark each with update_step as you go."

        return change(edit)

    async def update_step(args: dict[str, Any]) -> dict[str, Any]:
        args = args or {}

        def edit(task: dict[str, Any]) -> str:
            step = store_mod.set_step(task, args.get("id"), str(args.get("status") or "").strip().lower(), str(args.get("note") or ""))
            return f"Step {step['id']} is {step['status']}."

        return change(edit)

    async def add_evidence(args: dict[str, Any]) -> dict[str, Any]:
        args = args or {}

        def edit(task: dict[str, Any]) -> str:
            item = store_mod.add_evidence(task, args.get("kind"), args.get("ref"), args.get("note"))
            return f"Evidence saved ({item['kind']})."

        return change(edit)

    async def ask_user(args: dict[str, Any]) -> dict[str, Any]:
        question = " ".join(str((args or {}).get("question") or "").split())[:400]
        if not question:
            return _text("Write the question in `question`.", error=True)

        def edit(task: dict[str, Any]) -> str:
            task["question"] = question
            return "Asked. End your turn now; the task waits for the user's answer."

        return change(edit)

    return {"set_plan": set_plan, "update_step": update_step, "add_evidence": add_evidence, "ask_user": ask_user}


def task_agent_tools(store: TaskStore, task_id: str) -> dict[str, Any]:
    """The same handlers as SDK tools (registered by runner.SdkSession)."""
    from claude_agent_sdk import tool

    calls = task_agent_handlers(store, task_id)
    return {
        "set_plan": tool(
            "set_plan", "Save your plan: a few concrete steps. Mark a step irreversible only if doing it twice could cause harm.",
            {"type": "object", "properties": {"steps": {"type": "array", "items": {"type": "object", "properties": {
                "text": {"type": "string"}, "irreversible": {"type": "boolean"}}, "required": ["text"]}}}, "required": ["steps"]},
        )(calls["set_plan"]),
        "update_step": tool(
            "update_step", "Mark a plan step: started, done, failed or skipped (optional short note).",
            {"type": "object", "properties": {"id": {"type": "integer"}, "status": {"type": "string", "enum": ["pending", "started", "done", "failed", "skipped"]},
                                              "note": {"type": "string"}}, "required": ["id", "status"]},
        )(calls["update_step"]),
        "add_evidence": tool(
            "add_evidence", "Record what supports your answer: kind url (a link), file (a file you saved or read) or note.",
            {"type": "object", "properties": {"kind": {"type": "string", "enum": ["file", "url", "note"]}, "ref": {"type": "string"},
                                              "note": {"type": "string"}}, "required": ["kind", "ref"]},
        )(calls["add_evidence"]),
        "ask_user": tool(
            "ask_user", "Only when you cannot continue without the user: ask one short question. The task waits for the answer.",
            {"type": "object", "properties": {"question": {"type": "string"}}, "required": ["question"]},
        )(calls["ask_user"]),
    }


# ── The app's Task panel ─────────────────────────────────────────────────────────


APP_ACTIONS = ("list", "get", "pause", "resume", "cancel", "stop", "wrap_up", "steer", "priority")


def app_command(runner: TaskRunner, body: Any) -> dict[str, Any]:
    """One command from the app: {"action": ..., "id"?, "note"?, "priority"?} -> plain JSON.

    Must be called on the engine's event loop (stop / cancel interrupt a running round).
    """
    body = body if isinstance(body, dict) else {}
    action = str(body.get("action") or "").strip().lower()
    if action not in APP_ACTIONS:
        return {"ok": False, "error": f"unknown action (use one of: {', '.join(APP_ACTIONS)})"}
    if action == "list":
        return {"ok": True, "tasks": runner.summaries()}
    task_id = str(body.get("id") or "").strip()
    task = runner.store.load(task_id) if store_mod.valid_id(task_id) else None
    if task is None:
        return {"ok": False, "error": "no such task"}
    if action == "get":
        return {"ok": True, "task": runner.summary(task), "evidence": task.get("evidence") or [], "plan": task.get("plan") or []}
    if action == "pause":
        message = runner.pause(task_id)
    elif action == "resume":
        message = runner.resume(task_id)
    elif action == "cancel":
        message = runner.cancel(task_id)
    elif action == "stop":
        message = runner.stop(task_id)
    elif action == "wrap_up":
        message = runner.stop(task_id, wrap_up=True)
    elif action == "steer":
        message = runner.steer(task_id, str(body.get("note") or ""))
    else:
        message = runner.set_priority(task_id, body.get("priority"))
    after = runner.store.load(task_id)
    return {"ok": True, "message": message, "task": runner.summary(after) if after else None}

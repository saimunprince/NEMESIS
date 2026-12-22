"""Phase G coordinator (docs/JARVIS_WORKSPACE_PLAN.md): who may drive which shared resource now.

Two kinds of shared resource, one holder each:

    workspace:<w_...>   one writer per workspace (workspace_* changes and map_* edits)
    tab:<tab id>        one actor per Jarvis Browser tab (click, type, press, navigate, close ...)

A call that names no workspace or tab acts on the active one ("workspace:active" / "tab:active" from
resources_for). Before a lock is taken or checked, "active" is resolved to the real id by asking the
app (`resolve`, workspaces.resolve_active → engine-bridge.js `workspace.resolve_active`), so an explicit
id and "active" naming the same thing are one resource and never let two workflows through. When the
app cannot say (no answer, no workspace or tab open), the lock is taken on every workspace at once
(ALL, "workspace:*"): conservative, it conflicts with every other workspace and tab resource. Reads
take no lock: reading a page while another workflow types into it is allowed.

Who takes a lock: a workflow (workflow.py), right before it hands out a step that writes or acts.
The owner is the workflow's task id, with its role. A lock is held while the workflow runs and is
renewed with every step handed out; it is released when the task stops running for any reason
(done, failed, cancelled, stopped, paused, interrupted: runner._changed), and it expires
LOCK_TTL_SECS after its last renewal, so a workflow the brain forgot can never hold a tab forever.
Locks live in the engine's memory: an engine crash releases all of them with the process.

A blocked workflow waits up to WAIT_SECS for the holder to let go, then gets a plain reason
("tab t_... is in use by workflow t-1a2b3c4d (browser role)") and no step; it stays running and
says so in the tasks panel (`waiting`). Background tasks never take locks: their guard
(guard.py) gives them no workspace, browser or map tool at all.

The same check covers a direct call by the brain (`gate_call`, used by workspaces.make_handler): a
write to a locked resource is refused as `busy` unless it is the very tool the holder's current
step was handed out for.

Task dependencies (`depends_on`) are read here too: `dependency_state` says whether a task may
start, must wait, or can never start because something it waits for failed.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass, field
from typing import Any

from loguru import logger

LOCK_TTL_SECS = 600.0     # a lock not renewed for this long is free again (first value)
WAIT_SECS = 20.0          # how long a blocked workflow waits before it is told why (first value)
MAX_DEPENDENCIES = 8

# Short tool names (the same in every server) that change a workspace: one writer at a time.
WORKSPACE_WRITERS = frozenset({
    "workspace_close", "workspace_switch", "workspace_rename", "workspace_duplicate", "workspace_reorder",
    "workspace_restore", "workspace_open_panel", "workspace_close_panel",
    "map_open", "map_add_marker", "map_remove_marker", "map_set_view", "map_draw_area", "map_save_location",
})
# Short tool names that act in a browser tab: one actor at a time.
TAB_ACTORS = frozenset({
    "browser_open", "browser_search", "browser_switch_tab", "browser_back", "browser_forward", "browser_reload",
    "browser_click", "browser_type", "browser_press", "browser_scroll", "browser_close_tab", "browser_bookmark",
})
_SERVERS = ("mcp__workspace__", "mcp__jarvis_browser__", "mcp__geomap__")
ALL = "workspace:*"       # every workspace and every tab: what "active" locks when the app cannot say what it is
_ACTIVE = ("workspace:active", "tab:active")


def short_name(tool: Any) -> str:
    text = str(tool or "")
    for prefix in _SERVERS:
        if text.startswith(prefix):
            return text[len(prefix):]
    return text if "__" not in text else ""


def resources_for(tool: Any, args: Any) -> list[str]:
    """The resources a call needs alone ([] for reads and for tools that make something new)."""
    name = short_name(tool)
    args = args if isinstance(args, dict) else {}
    if name in WORKSPACE_WRITERS:
        # workspace_close_panel names a panel, not its workspace: the active one is assumed.
        target = str(args.get("workspace_id") or "") if name != "workspace_close_panel" else ""
        return [f"workspace:{target or 'active'}"]
    if name in TAB_ACTORS:
        if name in ("browser_open", "browser_search") and args.get("new_tab") is True:
            return []  # a new tab is nobody's yet
        return [f"tab:{str(args.get('tab_id') or '') or 'active'}"]
    return []


def conflicts(a: str, b: str) -> bool:
    """Two resources that cannot have two holders: the same one, or either is every workspace (ALL)."""
    return a == b or (a == ALL and b.startswith(("workspace:", "tab:"))) or (b == ALL and a.startswith(("workspace:", "tab:")))


def needs_resolving(resources: Iterable[str]) -> bool:
    return any(resource in _ACTIVE for resource in resources)


async def resolve(resources: Iterable[str], ask: Callable[[], Awaitable[Any]] | None) -> list[str]:
    """`resources` with "active" replaced by the real ids the app names now (`ask` → {"workspace", "tab"}
    or None). What cannot be resolved becomes ALL. Asks the app once, and only when needed. Never raises."""
    wanted = list(dict.fromkeys(str(r) for r in resources if r))
    if not needs_resolving(wanted):
        return wanted
    answer: Any = None
    if ask is not None:
        try:
            answer = await ask()
        except Exception as error:  # noqa: BLE001 — not knowing locks more, it never fails the call
            logger.warning(f"Coordinator: the active workspace could not be resolved — {type(error).__name__}: {error}")
            answer = None
    answer = answer if isinstance(answer, dict) else {}
    out: list[str] = []
    for resource in wanted:
        if resource == "workspace:active":
            resource = f"workspace:{answer['workspace']}" if answer.get("workspace") else ALL
        elif resource == "tab:active":
            resource = f"tab:{answer['tab']}" if answer.get("tab") else ALL
        if resource not in out:
            out.append(resource)
    return out


def describe_resource(resource: str) -> str:
    if resource == ALL:
        return "every workspace (the active one could not be told)"
    kind, _, ident = resource.partition(":")
    if kind == "workspace":
        return "the active workspace" if ident == "active" else f"workspace {ident}"
    if kind == "tab":
        return "the active browser tab" if ident == "active" else f"browser tab {ident}"
    return resource


@dataclass
class Lock:
    resource: str
    owner: str
    role: str
    taken: float          # wall time (shown)
    expires: float        # monotonic
    tools: set[str] = field(default_factory=set)   # short names of the owner's handed-out step(s)

    def view(self, wall_now: float) -> dict[str, Any]:
        return {"resource": self.resource, "owner": self.owner, "role": self.role, "since": self.taken}


def holder_text(lock: Lock) -> str:
    who = f"workflow {lock.owner}" if lock.owner.startswith("t-") else lock.owner
    role = f" ({lock.role} role)" if lock.role else ""
    return f"{describe_resource(lock.resource)} is in use by {who}{role}"


class Coordinator:
    """The engine's one table of resource locks. Sync parts are safe on the engine loop."""

    def __init__(self, *, clock: Callable[[], float] = time.monotonic, wall: Callable[[], float] = time.time,
                 ttl: float = LOCK_TTL_SECS, wait: float = WAIT_SECS) -> None:
        self.clock = clock
        self.wall = wall
        self.ttl = ttl
        self.wait = wait
        self._locks: dict[str, Lock] = {}
        self._freed: asyncio.Event | None = None
        self._freed_loop: asyncio.AbstractEventLoop | None = None

    # ── reading ────────────────────────────────────────────────────────────

    def _expire(self) -> None:
        now = self.clock()
        for resource, lock in list(self._locks.items()):
            if lock.expires <= now:
                logger.info(f"Coordinator: {resource} freed, {lock.owner} did not renew it in {self.ttl:.0f} s")
                del self._locks[resource]
                self._signal()

    def holder(self, resource: str) -> Lock | None:
        self._expire()
        return self._locks.get(resource)

    def _blocking(self, resource: str, *, owner: str | None = None, tool: str = "") -> Lock | None:
        """A lock on this resource, or on one that conflicts with it (ALL), that is in the way: held by
        someone other than `owner` (None: by anyone), and not handed out for `tool` (a direct call)."""
        exact = self._locks.get(resource)
        candidates = [exact] if exact is not None else []
        candidates += [lock for name, lock in self._locks.items() if name != resource and conflicts(name, resource)]
        for lock in candidates:
            if (owner is None or lock.owner != owner) and not (tool and tool in lock.tools):
                return lock
        return None

    def has_locks(self) -> bool:
        self._expire()
        return bool(self._locks)

    def held_by(self, owner: str) -> list[str]:
        self._expire()
        return sorted(resource for resource, lock in self._locks.items() if lock.owner == owner)

    def snapshot(self) -> list[dict[str, Any]]:
        self._expire()
        now = self.wall()
        return [lock.view(now) for lock in sorted(self._locks.values(), key=lambda lock: lock.resource)]

    # ── taking and letting go ──────────────────────────────────────────────

    def try_acquire(self, resources: Iterable[str], owner: str, role: str = "", tools: Iterable[str] = ()) -> Lock | None:
        """Take every resource or none. Returns the lock in the way, or None when all are held now.
        Taking a resource the owner already holds renews it (and records the step's tools)."""
        wanted = list(dict.fromkeys(str(r) for r in resources if r))
        self._expire()
        for resource in wanted:
            lock = self._blocking(resource, owner=owner)
            if lock is not None:
                return lock
        expires = self.clock() + self.ttl
        names = {short_name(tool) or str(tool) for tool in tools}
        for resource in wanted:
            lock = self._locks.get(resource)
            if lock is None:
                self._locks[resource] = Lock(resource, owner, role, self.wall(), expires, set(names))
                logger.info(f"Coordinator: {owner} holds {resource}")
            else:
                lock.expires = expires
                lock.tools = set(names)
                lock.role = role or lock.role
        return None

    async def acquire(self, resources: Iterable[str], owner: str, role: str = "", tools: Iterable[str] = (),
                      wait: float | None = None) -> tuple[bool, str]:
        """Take the resources, waiting up to `wait` seconds for a holder to let go.
        (True, "") or (False, the reason in plain words)."""
        wanted = list(resources)
        limit = self.wait if wait is None else max(0.0, float(wait))
        deadline = self.clock() + limit
        while True:
            blocking = self.try_acquire(wanted, owner, role, tools)
            if blocking is None:
                return True, ""
            left = deadline - self.clock()
            if left <= 0:
                return False, holder_text(blocking)
            loop = asyncio.get_running_loop()
            if self._freed is None or self._freed_loop is not loop:
                self._freed, self._freed_loop = asyncio.Event(), loop
            self._freed.clear()
            try:
                # Wake on a release, or at least every half second (an expiry needs no release).
                await asyncio.wait_for(self._freed.wait(), timeout=min(left, 0.5))
            except asyncio.TimeoutError:
                pass

    def release(self, resource: str, owner: str) -> bool:
        lock = self._locks.get(resource)
        if lock is None or lock.owner != owner:
            return False
        del self._locks[resource]
        logger.info(f"Coordinator: {owner} let go of {resource}")
        self._signal()
        return True

    def release_owner(self, owner: str) -> list[str]:
        """Everything an owner holds (its task stopped running: done, stopped, paused, crashed)."""
        freed = [resource for resource, lock in self._locks.items() if lock.owner == owner]
        for resource in freed:
            del self._locks[resource]
        if freed:
            logger.info(f"Coordinator: {owner} let go of {', '.join(sorted(freed))}")
            self._signal()
        return freed

    def _signal(self) -> None:
        if self._freed is not None:
            self._freed.set()

    # ── a direct call ──────────────────────────────────────────────────────

    def gate(self, tool: Any, args: Any, resources: Iterable[str] | None = None) -> str:
        """'' when the call may go ahead; else why not. A write to a resource another owner holds is
        refused unless it is the tool that owner's current step was handed out for. `resources`: the
        call's resources already resolved (`resolve`); default resources_for(tool, args)."""
        name = short_name(tool)
        self._expire()
        for resource in resources_for(tool, args) if resources is None else resources:
            lock = self._blocking(resource, tool=name)
            if lock is not None:
                return f"{holder_text(lock)}. Wait for it to finish, or stop it first."
        return ""


def current() -> Coordinator | None:
    """The engine runner's coordinator, or None before a runner exists (nothing can hold a lock then)."""
    from jarvis_voice.tasks import runner as runner_mod

    found = getattr(runner_mod, "_runner", None)
    return getattr(found, "coordinator", None) if found is not None else None


def gate_call(tool: Any, args: Any) -> str:
    """workspaces.make_handler's check before a call goes to the app. Never raises."""
    try:
        coordinator = current()
        return coordinator.gate(tool, args) if coordinator is not None else ""
    except Exception as error:  # noqa: BLE001 — a broken check never blocks the brain; logged
        logger.warning(f"Coordinator: check skipped — {type(error).__name__}: {error}")
        return ""


async def gate_call_async(tool: Any, args: Any, ask: Callable[[], Awaitable[Any]] | None = None) -> str:
    """gate_call with "active" resolved to the real ids first (`ask`: workspaces.resolve_active). The app
    is asked only when some lock is held and the call names no id. Never raises."""
    try:
        coordinator = current()
        if coordinator is None:
            return ""
        needed = resources_for(tool, args)
        if not needed or not coordinator.has_locks():
            return ""
        return coordinator.gate(tool, args, await resolve(needed, ask))
    except Exception as error:  # noqa: BLE001 — a broken check never blocks the brain; logged
        logger.warning(f"Coordinator: check skipped — {type(error).__name__}: {error}")
        return ""


# ── dependencies ──────────────────────────────────────────────────────────────


def clean_dependencies(store: Any, raw: Any, *, own_id: str = "") -> list[str]:
    """The task ids a new task waits for, checked. Raises ValueError with the reason."""
    from jarvis_voice.tasks.store import valid_id

    if raw in (None, "", []):
        return []
    items = raw if isinstance(raw, list) else [raw]
    out: list[str] = []
    for item in items:
        task_id = str(item or "").strip()
        if not valid_id(task_id):
            raise ValueError(f"{task_id or 'an empty id'} is not a task id (t-xxxxxxxx)")
        if task_id == own_id:
            raise ValueError("a task cannot wait for itself")
        if store.load(task_id) is None:
            raise ValueError(f"there is no task {task_id} to wait for")
        if task_id not in out:
            out.append(task_id)
    if len(out) > MAX_DEPENDENCIES:
        raise ValueError(f"a task waits for at most {MAX_DEPENDENCIES} others")
    return out


def dependency_state(store: Any, task: dict[str, Any]) -> tuple[str, str]:
    """("ready", ""), ("waiting", why) or ("failed", why) for a task's `depends_on`."""
    waiting: list[str] = []
    for dep_id in task.get("depends_on") or []:
        dep = store.load(str(dep_id))
        if dep is None:
            return "failed", f"the task it waits for ({dep_id}) no longer exists"
        status = dep.get("status")
        if status == "done":
            continue
        if status in ("failed", "cancelled", "stopped"):
            return "failed", f"the task it waits for ({dep_id}) ended {status}"
        waiting.append(dep_id)
    if waiting:
        return "waiting", f"waiting for {', '.join(waiting)} to finish"
    return "ready", ""

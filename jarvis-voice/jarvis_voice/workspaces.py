"""Workspace tools for the brain (docs/JARVIS_WORKSPACE_PLAN.md Phase F), and the round trip that
the browser (browser_ui.py) and map (geomap.py) tools share.

The engine holds no workspace state. The app's Workspace Controller (electron/services/workspaces/
controller.js) is the only writer; the Jarvis Browser (services/browser/*) and the geo service
(services/geo/*) live in the app too. Every tool here is one round trip, the same shape as
browser.py:

    tool ──stdout {"event": "workspace", "id", "action": "<area>.<verb>", "args"}──> app
          (voice-beta/bridges.js `_onWorkspace` → services/workspaces/engine-bridge.js)
    app ──POST /workspace/result {"id", "result"}──> server.py ──> deliver() ──> the waiting call

Each tool, whatever the area:

    - input is checked against the tool's JSON schema here (`check_input`) before anything is
      sent; the app checks it again (the controller is the trust anchor, the engine is a caller);
    - the app's answer is checked against the action's output shape (`check_output`): an answer
      that says ok but does not hold what the action promises is a failure (`bad_result`), never
      a success;
    - the brain gets one structured result: a JSON line with `status` (ok, failed, invalid_input,
      unavailable, timeout, not_supported, not_configured, refused, bad_result, ...) and the data,
      then any third-party text (page text, tab titles, map provider names) inside the untrusted
      envelope of browser.wrap_untrusted;
    - a failure is `is_error` with honesty.failure_note, so the brain is never told it worked;
    - a timeout per action; an audit entry per call (kind `workspace_tool`: tool, status, code,
      never page text or titles);
    - permission: explicit rules in safety.review_tool (`workspace_tool_verdict`), the taint gate
      for browser_click / browser_type / browser_press (taint.gated_action), local-only for the
      browser and map servers (local_only.NETWORK_SERVERS).

Off unless the app says the side is there (JARVIS_VOICE_WORKSPACES=1 at engine start, set by
voice-beta-manager.js when the Workspace Controller started).
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import uuid
from dataclasses import dataclass, field
from typing import Any, Callable

from loguru import logger

from jarvis_voice import host

SERVER = "workspace"
PREFIX = f"mcp__{SERVER}__"
ENV_FLAG = "JARVIS_VOICE_WORKSPACES"
EVENT = "workspace"
AUDIT_KIND = "workspace_tool"

DEFAULT_TIMEOUT_SECS = 15.0
MAX_PENDING = 12
MAX_RESULT_CHARS = 24000

# Panel types the hub has (src/renderer/features/workspaces/registry.ts, panels/*); `map` is the
# canonical map type (`geomap` was its name before it was wired, kept as an alias in the window).
PANEL_TYPES = ("visual", "tasks", "files", "research", "monitoring", "browser", "map")
TEMPLATES = ("general", "research", "coding", "map", "monitoring")
WORKSPACE_ID = r"^w_[0-9a-f]{16}$"
PANEL_ID = r"^p_[0-9a-f]{16}$"

# Statuses a tool result can carry. "ok" is the only success.
STATUSES = (
    "ok", "failed", "invalid_input", "unavailable", "timeout", "not_supported", "not_configured",
    "refused", "bad_result", "busy", "stopped", "locked", "not_found", "user_control", "limit",
)


def available() -> bool:
    """The app said its Workspace Controller is running."""
    return os.environ.get(ENV_FLAG, "") == "1"


# ── The shared round trip ────────────────────────────────────────────────────


class AppChannel:
    """Pending calls to the app for one event name. Never raises from `call`."""

    def __init__(self, event: str = EVENT, max_pending: int = MAX_PENDING) -> None:
        self.event = event
        self.max_pending = max_pending
        self._pending: dict[str, asyncio.Future[dict[str, Any]]] = {}
        self._loops: dict[str, asyncio.AbstractEventLoop] = {}

    async def call(self, action: str, args: dict[str, Any] | None = None, timeout: float = DEFAULT_TIMEOUT_SECS) -> dict[str, Any]:
        if len(self._pending) >= self.max_pending:
            return {"ok": False, "code": "busy", "message": "Too many workspace actions are waiting. Wait for the last one to finish."}
        call_id = uuid.uuid4().hex[:16]
        loop = asyncio.get_running_loop()
        future: asyncio.Future[dict[str, Any]] = loop.create_future()
        self._pending[call_id] = future
        self._loops[call_id] = loop
        try:
            host.emit(self.event, id=call_id, action=action, args=dict(args or {}))
            return await asyncio.wait_for(future, timeout)
        except asyncio.TimeoutError:
            logger.warning(f"Workspace: {action} did not answer in {timeout:.0f} s")
            return {"ok": False, "code": "timeout", "message": "The app did not answer in time."}
        finally:
            self._pending.pop(call_id, None)
            self._loops.pop(call_id, None)

    def deliver(self, payload: Any) -> bool:
        """The app's result. False = nobody is waiting for that id. Safe from another thread."""
        if not isinstance(payload, dict):
            raise ValueError("JSON object expected")
        call_id = str(payload.get("id") or "")
        future = self._pending.get(call_id)
        if future is None or future.done():
            return False
        result = payload.get("result")
        value = result if isinstance(result, dict) else {"ok": False, "code": "bad_result", "message": "The app sent no result."}
        loop = self._loops.get(call_id)
        try:
            running = asyncio.get_running_loop()
        except RuntimeError:
            running = None
        if loop is not None and running is not loop:
            loop.call_soon_threadsafe(lambda: future.done() or future.set_result(value))
        else:
            future.set_result(value)
        return True

    def pending(self) -> int:
        return len(self._pending)

    def cancel_all(self, code: str = "engine_stopped") -> int:
        """Every waiting call ends now (engine shutting down, or the emergency stop)."""
        ended = 0
        for call_id, future in list(self._pending.items()):
            if future.done():
                continue
            value = {"ok": False, "code": code, "message": "Stopped." if code == "stopped" else "The engine stopped."}
            loop = self._loops.get(call_id)
            try:
                if loop is not None and loop.is_running():
                    try:
                        running = asyncio.get_running_loop()
                    except RuntimeError:
                        running = None
                    if running is loop:
                        future.set_result(value)
                    else:
                        loop.call_soon_threadsafe(lambda f=future, v=value: f.done() or f.set_result(v))
                else:
                    future.set_result(value)
                ended += 1
            except RuntimeError:
                continue
        return ended


# One channel for the three areas: one event, one endpoint (server.py /workspace/result).
CHANNEL = AppChannel()


def deliver(payload: Any) -> bool:
    return CHANNEL.deliver(payload)


def cancel_all(code: str = "engine_stopped") -> int:
    return CHANNEL.cancel_all(code)


RESOLVE_TIMEOUT_SECS = 3.0
_TAB_ID_RE = re.compile(r"^t_[0-9a-f]{16}$")


async def resolve_active(channel: "AppChannel | None" = None, timeout: float = RESOLVE_TIMEOUT_SECS) -> dict[str, str] | None:
    """What "the active workspace / tab" is in the app now: {"workspace": "w_...", "tab": "t_..." or ""}.
    None when the app cannot say (workspaces off, no answer, no workspace open). Read-only, one round trip
    (engine-bridge.js `workspace.resolve_active`). Used by the task coordinator to lock real ids."""
    chan = channel
    if chan is None:
        if not available():
            return None
        chan = CHANNEL
    try:
        result = await chan.call("workspace.resolve_active", {}, timeout)
    except Exception as error:  # noqa: BLE001 — not knowing is answered by locking more, never by failing
        logger.warning(f"Workspace: resolve_active failed — {type(error).__name__}: {error}")
        return None
    if not isinstance(result, dict) or not result.get("ok"):
        return None
    workspace = result.get("activeId")
    if not isinstance(workspace, str) or not re.match(WORKSPACE_ID, workspace):
        return None
    tab = result.get("activeTabId")
    return {"workspace": workspace, "tab": tab if isinstance(tab, str) and _TAB_ID_RE.match(tab) else ""}


# ── Input schema check (the subset of JSON Schema the tools use) ─────────────


def _type_ok(value: Any, kind: str) -> bool:
    if kind == "string":
        return isinstance(value, str)
    if kind == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if kind == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool) and value == value and abs(value) != float("inf")
    if kind == "boolean":
        return isinstance(value, bool)
    if kind == "array":
        return isinstance(value, list)
    if kind == "object":
        return isinstance(value, dict)
    if kind == "null":
        return value is None
    return False


def _check(value: Any, schema: dict[str, Any], where: str) -> str:
    kinds = schema.get("type")
    if kinds is not None:
        options = kinds if isinstance(kinds, list) else [kinds]
        if not any(_type_ok(value, kind) for kind in options):
            return f"{where} must be {' or '.join(options)}"
    if "enum" in schema and value not in schema["enum"]:
        return f"{where} must be one of: {', '.join(str(item) for item in schema['enum'])}"
    if isinstance(value, str):
        if len(value) < int(schema.get("minLength", 0)):
            return f"{where} is too short"
        if "maxLength" in schema and len(value) > int(schema["maxLength"]):
            return f"{where} is longer than {schema['maxLength']} characters"
        if "pattern" in schema and not re.search(schema["pattern"], value):
            return f"{where} is not in the expected form"
    if _type_ok(value, "number"):
        if "minimum" in schema and value < schema["minimum"]:
            return f"{where} must be at least {schema['minimum']}"
        if "maximum" in schema and value > schema["maximum"]:
            return f"{where} must be at most {schema['maximum']}"
    if isinstance(value, list):
        if len(value) < int(schema.get("minItems", 0)):
            return f"{where} needs at least {schema['minItems']} items"
        if "maxItems" in schema and len(value) > int(schema["maxItems"]):
            return f"{where} has more than {schema['maxItems']} items"
        items = schema.get("items")
        if isinstance(items, dict):
            for index, item in enumerate(value):
                problem = _check(item, items, f"{where}[{index}]")
                if problem:
                    return problem
    if isinstance(value, dict):
        props = schema.get("properties") or {}
        for key in schema.get("required") or []:
            if key not in value or value[key] is None:
                return f"{where}.{key} is required" if where else f"{key} is required"
        if schema.get("additionalProperties") is False:
            extra = [key for key in value if key not in props]
            if extra:
                return f"unknown field {extra[0]!r}" + (f" in {where}" if where else "")
        for key, sub in props.items():
            if key in value and value[key] is not None:
                problem = _check(value[key], sub, f"{where}.{key}" if where else key)
                if problem:
                    return problem
    return ""


def check_input(schema: dict[str, Any], args: Any) -> str:
    """'' when `args` fits the tool's schema, else what is wrong (plain words)."""
    if not isinstance(args, dict):
        return "the arguments must be an object"
    return _check(args, schema, "")


# ── Output shape check ───────────────────────────────────────────────────────

_ANY = object()
OPT = "optional"


def check_output(shape: dict[str, Any], result: dict[str, Any]) -> str:
    """'' when an ok answer holds what the action promises. `shape`: key -> type or tuple of types
    (a key whose type tuple includes type(None) may be missing)."""
    for key, kinds in shape.items():
        options = kinds if isinstance(kinds, tuple) else (kinds,)
        if key not in result:
            if type(None) in options:
                continue
            return f"the answer has no {key}"
        value = result[key]
        if _ANY in options:
            continue
        if isinstance(value, bool) and bool not in options:
            return f"{key} has the wrong type"
        if not isinstance(value, tuple(option for option in options if isinstance(option, type))):
            return f"{key} has the wrong type"
    return ""


# ── Tool specs and the shared handler ────────────────────────────────────────


@dataclass(frozen=True)
class ToolSpec:
    name: str                 # short tool name, e.g. "workspace_list"
    action: str               # the app action, e.g. "workspace.list"; "" = answered in the engine
    description: str
    schema: dict[str, Any]
    output: dict[str, Any] = field(default_factory=dict)
    timeout: float = DEFAULT_TIMEOUT_SECS
    label: str = ""
    read_only: bool = False


def obj(properties: dict[str, Any] | None = None, required: tuple[str, ...] = ()) -> dict[str, Any]:
    """A closed object schema: unknown fields are refused."""
    return {"type": "object", "properties": dict(properties or {}), "required": list(required), "additionalProperties": False}


def status_of(result: dict[str, Any]) -> str:
    if result.get("ok"):
        return "ok"
    code = str(result.get("code") or "failed")
    if code in STATUSES:
        return code
    if code in ("engine_stopped", "browser_failed", "load_failed", "read_failed", "click_failed", "type_failed"):
        return "failed"
    if code in ("address_refused", "protocol_refused", "credentials_refused", "sensitive_field", "invalid_url", "dns_failed"):
        return "refused"
    if code in ("no_tab", "not_loaded", "not_open", "no_history"):
        return "not_found"
    if code in ("no_window", "not_ready"):
        return "unavailable"
    if code in ("rate_limited", "provider_limit", "key_rejected", "network"):
        return "failed"
    return "failed"


def _one_line(value: Any, limit: int = 300) -> str:
    return " ".join(str(value or "").split())[:limit]


def _audit(tool: str, status: str, code: str = "", target: str = "") -> None:
    try:
        from jarvis_voice.audit import audit

        audit(AUDIT_KIND, tool=tool, status=status, code=code or None, target=target or None)
    except Exception:  # noqa: BLE001 — a lost audit line never changes the result
        pass


def failure(spec_name: str, status: str, message: str, code: str = "") -> dict[str, Any]:
    """An MCP error result with the structured status and the honesty note."""
    from jarvis_voice import honesty

    body = {"status": status, "tool": spec_name}
    if code and code != status:
        body["code"] = _one_line(code, 40)
    body["message"] = _one_line(message, 400) or "It did not work."
    text = json.dumps(body, ensure_ascii=False) + "\n\n" + honesty.failure_note(spec_name, body["message"].rstrip("."))
    return {"content": [{"type": "text", "text": text}], "is_error": True}


def success(spec_name: str, data: dict[str, Any], untrusted: str = "", where: str = "", image: dict[str, Any] | None = None) -> dict[str, Any]:
    """An MCP result: a JSON status line, then any third-party text inside the untrusted envelope."""
    from jarvis_voice.browser import wrap_untrusted

    body = {"status": "ok", "tool": spec_name, **data}
    text = json.dumps(body, ensure_ascii=False, default=str)
    if len(text) > MAX_RESULT_CHARS:
        text = text[: MAX_RESULT_CHARS - 1] + "…"
    content: list[dict[str, Any]] = []
    if image:
        content.append(image)
    if untrusted:
        text += "\n" + wrap_untrusted(untrusted[:MAX_RESULT_CHARS], where)
    content.append({"type": "text", "text": text})
    return {"content": content}


Formatter = Callable[[ToolSpec, dict[str, Any], dict[str, Any]], dict[str, Any]]
Local = Callable[[dict[str, Any]], dict[str, Any]]


def make_handler(spec: ToolSpec, fmt: Formatter, local: Local | None = None, channel: AppChannel | None = None,
                 audit_target: Callable[[dict[str, Any], dict[str, Any]], str] | None = None,
                 prepare: Callable[[dict[str, Any]], dict[str, Any]] | None = None) -> Callable[[dict[str, Any]], Any]:
    """The handler every Phase F tool uses: check input → app (or local) → check output → format."""
    chan = channel or CHANNEL

    async def handler(args: dict[str, Any]) -> dict[str, Any]:
        args = {key: value for key, value in dict(args or {}).items() if value is not None}
        problem = check_input(spec.schema, args)
        if problem:
            _audit(spec.name, "invalid_input")
            return failure(spec.name, "invalid_input", f"Not run: {problem}.")
        if prepare is not None:
            args = prepare(args)
        if not spec.read_only:
            # Phase G (tasks/coordinator.py): one writer per workspace, one actor per browser tab.
            from jarvis_voice.tasks.coordinator import gate_call_async

            held = await gate_call_async(spec.name, args, lambda: resolve_active(channel))
            if held:
                _audit(spec.name, "busy", "busy")
                return failure(spec.name, "busy", f"Not run: {held}", "busy")
        try:
            if local is not None:
                result = local(args)
            else:
                result = await chan.call(spec.action, args, spec.timeout)
        except Exception as error:  # noqa: BLE001 — a broken call must not break the brain
            logger.warning(f"Workspace: {spec.name} failed — {type(error).__name__}: {error}")
            result = {"ok": False, "code": "failed", "message": "The action did not work."}
        if not isinstance(result, dict):
            result = {"ok": False, "code": "bad_result", "message": "The app sent no result."}
        target = ""
        try:
            target = audit_target(args, result) if audit_target else ""
        except Exception:  # noqa: BLE001
            target = ""
        if not result.get("ok"):
            status = status_of(result)
            _audit(spec.name, status, str(result.get("code") or ""), target)
            message = result.get("message") or result.get("reason") or "It did not work."
            return failure(spec.name, status, str(message), str(result.get("code") or ""))
        wrong = check_output(spec.output, result)
        if wrong:
            logger.warning(f"Workspace: {spec.name} answer refused — {wrong}")
            _audit(spec.name, "bad_result", "bad_result", target)
            return failure(spec.name, "bad_result", f"The app's answer could not be used ({wrong}), so this is not done.")
        try:
            out = fmt(spec, args, result)
        except Exception as error:  # noqa: BLE001
            logger.warning(f"Workspace: {spec.name} answer could not be read — {error}")
            _audit(spec.name, "bad_result", "bad_result", target)
            return failure(spec.name, "bad_result", "The app's answer could not be read, so this is not done.")
        _audit(spec.name, "ok", "", target)
        return out

    return handler


def build_tools(specs: tuple[ToolSpec, ...], handlers: dict[str, Callable[..., Any]]) -> list[Any]:
    from claude_agent_sdk import tool

    return [tool(spec.name, spec.description, spec.schema)(handlers[spec.name]) for spec in specs]


# ── Workspace tools ──────────────────────────────────────────────────────────

_WS_ID = {"type": "string", "pattern": WORKSPACE_ID, "description": "A workspace id (w_...), from workspace_list."}
_WS_ID_OPT = {**_WS_ID, "description": "A workspace id (w_...). Leave out for the active workspace."}
_TITLE = {"type": "string", "minLength": 1, "maxLength": 120}

_WORKSPACE_ROW = {"id": str, "title": str}

SPECS: tuple[ToolSpec, ...] = (
    ToolSpec("workspace_list", "workspace.list",
             "List the open workspaces in the Visual Hub (id, title, template, pinned, panel count), which one is active, "
             "and the recently closed ones that workspace_restore can bring back.",
             obj(), {"workspaces": list, "activeId": (str, type(None))}, label="Looking at the workspaces", read_only=True),
    ToolSpec("workspace_create", "workspace.create",
             "Make a new workspace (a tab in the Visual Hub) and switch to it. Template: general, research, coding, map or "
             "monitoring (sets the first panels).",
             obj({"title": _TITLE, "template": {"type": "string", "enum": list(TEMPLATES)},
                  "activate": {"type": "boolean", "description": "Switch to it (default true)."}}),
             {"workspace": dict}, label="Making a workspace"),
    ToolSpec("workspace_close", "workspace.close",
             "Close a workspace. It is kept with the recently closed ones, so workspace_restore can reopen it.",
             obj({"workspace_id": _WS_ID}, ("workspace_id",)), {"activeId": (str, type(None))}, label="Closing a workspace"),
    ToolSpec("workspace_switch", "workspace.switch", "Show another open workspace.",
             obj({"workspace_id": _WS_ID}, ("workspace_id",)), {"activeId": str}, label="Switching workspace"),
    ToolSpec("workspace_rename", "workspace.rename", "Rename a workspace.",
             obj({"workspace_id": _WS_ID, "title": _TITLE}, ("workspace_id", "title")), {"workspace": dict}, label="Renaming a workspace"),
    ToolSpec("workspace_duplicate", "workspace.duplicate",
             "Copy a workspace with its panels, layout, browser tabs and map view (not its history), and switch to the copy.",
             obj({"workspace_id": _WS_ID, "title": _TITLE}, ("workspace_id",)), {"workspace": dict}, label="Copying a workspace"),
    ToolSpec("workspace_reorder", "workspace.reorder",
             "Put the open workspaces in a new order: give every open workspace id once, in the new order (pinned ones stay first).",
             obj({"ids": {"type": "array", "items": {"type": "string", "pattern": WORKSPACE_ID}, "minItems": 1, "maxItems": 50}}, ("ids",)),
             {"order": list}, label="Reordering workspaces"),
    ToolSpec("workspace_restore", "workspace.restore",
             "Reopen a closed workspace (by id from workspace_list's closed list), or the one closed last.",
             obj({"workspace_id": _WS_ID}), {"workspace": dict, "activeId": str}, label="Reopening a workspace"),
    ToolSpec("workspace_get_state", "workspace.get_state",
             "What is in a workspace: its title, template and panels (id, type, title), and which panel is focused.",
             obj({"workspace_id": _WS_ID_OPT}), {"workspace": dict}, label="Looking at a workspace", read_only=True),
    ToolSpec("workspace_open_panel", "workspace.open_panel",
             "Open a panel in a workspace: visual, tasks, files, research, monitoring, browser or map. For a browser panel "
             "you may give a public http(s) url to start on.",
             obj({"workspace_id": _WS_ID_OPT, "type": {"type": "string", "enum": list(PANEL_TYPES)}, "title": _TITLE,
                  "url": {"type": "string", "maxLength": 2000, "pattern": r"^https?://"}}, ("type",)),
             {"panel": dict}, label="Opening a panel"),
    ToolSpec("workspace_close_panel", "workspace.close_panel", "Close one panel (by id from workspace_get_state).",
             obj({"panel_id": {"type": "string", "pattern": PANEL_ID}}, ("panel_id",)), {"workspaceId": str}, label="Closing a panel"),
)
SPEC_BY_NAME = {spec.name: spec for spec in SPECS}
TOOL_NAMES = tuple(spec.name for spec in SPECS)
FULL_NAMES = tuple(PREFIX + name for name in TOOL_NAMES)
READ_ONLY = tuple(PREFIX + spec.name for spec in SPECS if spec.read_only)


def _ws_row(row: Any) -> dict[str, Any]:
    if not isinstance(row, dict):
        return {}
    out = {"id": _one_line(row.get("id"), 20), "title": _one_line(row.get("title"), 120)}
    for key in ("template", "pinned", "panelCount", "activePanelId", "state"):
        if key in row and row[key] is not None:
            out[key] = row[key] if isinstance(row[key], (bool, int)) else _one_line(row[key], 40)
    if isinstance(row.get("panels"), list):
        out["panels"] = [
            {"id": _one_line(p.get("id"), 20), "type": _one_line(p.get("type"), 20), "title": _one_line(p.get("title"), 120)}
            for p in row["panels"] if isinstance(p, dict)
        ][:24]
    return out


def _format(spec: ToolSpec, args: dict[str, Any], result: dict[str, Any]) -> dict[str, Any]:
    data: dict[str, Any] = {}
    if spec.name == "workspace_list":
        data["activeId"] = result.get("activeId")
        data["workspaces"] = [_ws_row(row) for row in result.get("workspaces") or []][:50]
        data["closed"] = [_ws_row(row) for row in result.get("closed") or []][:20]
    elif spec.name in ("workspace_create", "workspace_rename", "workspace_duplicate", "workspace_restore", "workspace_get_state"):
        data["workspace"] = _ws_row(result.get("workspace"))
        if "activeId" in result:
            data["activeId"] = result.get("activeId")
    elif spec.name == "workspace_reorder":
        data["order"] = [str(item) for item in result.get("order") or []][:50]
    elif spec.name == "workspace_open_panel":
        panel = result.get("panel") if isinstance(result.get("panel"), dict) else {}
        data["panel"] = {"id": _one_line(panel.get("id"), 20), "type": _one_line(panel.get("type"), 20), "workspaceId": _one_line(panel.get("workspaceId"), 20)}
    else:
        for key in ("activeId", "workspaceId"):
            if key in result:
                data[key] = result.get(key)
    if result.get("unchanged"):
        data["unchanged"] = True
    return success(spec.name, data)


def _target(args: dict[str, Any], _result: dict[str, Any]) -> str:
    return str(args.get("workspace_id") or args.get("panel_id") or args.get("type") or "")


HANDLERS = {spec.name: make_handler(spec, _format, audit_target=_target) for spec in SPECS}


def sdk_tools() -> list[Any]:
    """The `workspace_*` tools for create_sdk_mcp_server (agent.py)."""
    return build_tools(SPECS, HANDLERS)


def label_for(name: str) -> str:
    short = name[len(PREFIX):] if name.startswith(PREFIX) else name
    spec = SPEC_BY_NAME.get(short)
    return spec.label if spec and spec.label else "Working in the Visual Hub"

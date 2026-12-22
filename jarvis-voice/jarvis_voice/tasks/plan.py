"""Workflow plans (docs/DESKTOP_AGENT_PLAN.md, Phase 5): the steps the brain proposes, checked here.

A workflow is an ordered list of steps the brain proposes with `start_workflow`:

    {"say": "Open Photos", "kind": "open_app", "tool": "mcp__computer__launch_app", "args": {...}, "risk": "low"}

This file turns that list into plan steps that live in the task's own `plan` (store.py), so the
Task panel shows them like any task's steps. Each step gets:

    risk         low | medium | high: the strictest of the kind's risk here, the tool's floor
                 (TOOL_STEP_KINDS: the tool's own kind, so a click labelled "look" stays medium;
                 an unknown tool is medium unless People calls it harmless), the app's rule
                 table (rules_table.py, S05 / T-047) for the People kinds the call touches
                 (identity_gate.kinds), and what the brain said. Neither the kind nor the risk
                 the brain names can lower a step's risk.
    table        the rule table's answer for the step {effect, risk, dry_run}: recorded and
                 logged only (the table is log-only everywhere in the engine for now); its
                 risk is used, its effect does not refuse anything here.
    screen       True when the step acts on the screen (the screen tools, the user's own Chrome,
                 a screen kind, the tool's own kind, or People's control_screen kind: the app's
                 operate_app and take_screenshot too). A workflow with a screen step runs only
                 from a live request.
    retry_safe   doing it twice does no harm (looking, reading, focusing a window): the brain's
                 kind AND the tool (RETRY_SAFE_TOOLS) must both say so. Only these
                 are retried after a failure; store.py's recovery rule treats the others as
                 `irreversible` (checked, never re-run blindly, after a restart).

Risk levels follow the plan's section 5. The step kinds below and their values are FIRST
VALUES, not measured or reviewed against real workflows. The step kinds are about the action
(click, type, send); the rule table's kinds are People's (control_screen, change_files,
run_command). Both are asked, and the stricter risk wins. A tool People has no kind for counts
as run_command (high) there: today that is true of the window tools (list_windows, focus_window,
launch_app, ...), so a workflow step using them is asked about every time until
identity_gate.TOOL_KINDS names them.
"""

from __future__ import annotations

import json
import re
from typing import Any

from jarvis_voice.tasks.store import MAX_STEP_CHARS, MAX_STEPS

RISKS = ("low", "medium", "high")
RANK = {name: index for index, name in enumerate(RISKS)}

# kind -> (risk, screen, retry_safe). First values (section 5 of the plan), not measured.
KINDS: dict[str, tuple[str, bool, bool]] = {
    # Low: look, read, open, navigate, type into a local editor.
    "look": ("low", True, True),            # a screenshot or the screen's text
    "list_windows": ("low", True, True),
    "focus_window": ("low", True, True),
    "arrange_window": ("low", True, True),  # minimise, maximise, restore, move
    "wait": ("low", True, True),            # wait for the screen to change
    "navigate": ("low", True, True),        # a page in the browser
    "open_app": ("low", True, False),       # twice = two windows
    "scroll": ("low", True, False),         # twice = scrolled further
    "type": ("low", True, False),           # twice = typed twice
    "read_file": ("low", False, True),
    "search": ("low", False, True),
    "web_read": ("low", False, True),
    # Medium: changes that can be undone or checked; allowed after the plan is approved.
    "click": ("medium", True, False),       # what is under the pointer decides; not known ahead
    "key": ("medium", True, False),         # Enter or a shortcut can submit or change things
    "drag": ("medium", True, False),
    "close_window": ("medium", True, False),
    "write_file": ("medium", False, True),  # the same content written again is the same file
    "edit_file": ("medium", False, False),
    "rename_file": ("medium", False, False),
    "move_file": ("medium", False, False),
    "setting": ("medium", False, False),    # change an app's setting
    # High: asked every time, with the step shown.
    "delete": ("high", False, False),
    "send": ("high", False, False),         # email, messages
    "publish": ("high", False, False),
    "submit": ("high", False, False),       # a form
    "shell": ("high", False, False),        # a command
    "pay": ("high", False, False),
    "account": ("high", False, False),      # change account settings
}
UNKNOWN_KIND = "other"                      # anything not above: high, not retried
KIND_NAMES = tuple(KINDS) + (UNKNOWN_KIND,)

SCREEN_PREFIXES = ("mcp__computer__", "mcp__chrome__")  # screen.py SERVER; chrome.py SERVER (the user's own browser)
SHELL_TOOLS = ("Bash", "PowerShell")
WRITE_TOOLS = ("Write",)
EDIT_TOOLS = ("Edit", "MultiEdit", "NotebookEdit")

# The tool's own step kind: its risk is a floor under whatever kind the brain named, and its screen
# flag holds too (a click stays medium when the brain calls it "look"). First values, by the tools'
# names in screen.py, windows_tools.py, vision/tools.py, chrome.py, browser.py and the app's tools.
_C, _CH, _B, _J = "mcp__computer__", "mcp__chrome__", "mcp__browser__", "mcp__jarvis__"
_W, _JB, _G = "mcp__workspace__", "mcp__jarvis_browser__", "mcp__geomap__"
TOOL_STEP_KINDS: dict[str, str] = {
    **{_C + name: "look" for name in ("screenshot", "zoom", "read_screen_text", "find_on_screen", "find_elements", "point_at",
                                      "guide_walkthrough",    # R4: rings and watches, never sends input
                                      "draw_on_screen")},     # free drawing (draw.py): draws on the overlay, never sends input
    **{_C + name: "click" for name in ("left_click", "double_click", "right_click", "triple_click", "click_element", "click_text")},
    _C + "left_click_drag": "drag", _C + "key": "key", _C + "type": "type", _C + "scroll": "scroll",
    _C + "mouse_move": "scroll",  # the pointer moves: hover can open menus; low, not retried
    _C + "wait": "wait", _C + "wait_for_screen_change": "wait",
    _C + "list_windows": "list_windows", _C + "focus_window": "focus_window", _C + "launch_app": "open_app",
    **{_C + name: "arrange_window" for name in ("minimise_window", "maximise_window", "restore_window", "move_window")},
    _C + "close_window": "close_window",
    _CH + "chrome_tabs": "look", _CH + "chrome_read": "look", _CH + "chrome_click": "click", _CH + "chrome_type": "type",
    _CH + "chrome_press": "key", _CH + "chrome_scroll": "scroll", _CH + "chrome_open": "navigate",
    _B + "browse_read": "look", _B + "browse_screenshot": "look", _B + "browse_click": "click", _B + "browse_type": "type",
    _B + "browse_press": "key", _B + "browse_scroll": "scroll", _B + "browse_open": "navigate", _B + "browse_back": "navigate",
    _J + "take_screenshot": "look", _J + "operate_app": "click",  # presses and sets controls of another app
    "Read": "read_file", "NotebookRead": "read_file", "LS": "read_file", "Grep": "search", "Glob": "search",
    "WebFetch": "web_read", "WebSearch": "web_read", _J + "web_search": "web_read",
    "Write": "write_file", "Edit": "edit_file", "MultiEdit": "edit_file", "NotebookEdit": "edit_file",
    "Bash": "shell", "PowerShell": "shell",
    # Phase F (workspaces.py, browser_ui.py, geomap.py): workspaces are the app's own layout ("setting"); the
    # visible Jarvis Browser acts like the hidden one; map edits change the workspace's saved map.
    **{_W + name: "look" for name in ("workspace_list", "workspace_get_state")},
    **{_W + name: "setting" for name in ("workspace_create", "workspace_switch", "workspace_rename", "workspace_duplicate",
                                         "workspace_reorder", "workspace_restore", "workspace_open_panel")},
    **{_W + name: "close_window" for name in ("workspace_close", "workspace_close_panel")},
    **{_JB + name: "navigate" for name in ("browser_open", "browser_search", "browser_new_tab", "browser_switch_tab",
                                           "browser_back", "browser_forward", "browser_reload")},
    **{_JB + name: "look" for name in ("browser_get_tabs", "browser_read_page", "browser_screenshot", "browser_get_history")},
    _JB + "browser_click": "click", _JB + "browser_type": "type", _JB + "browser_press": "key", _JB + "browser_scroll": "scroll",
    _JB + "browser_close_tab": "close_window", _JB + "browser_bookmark": "setting",
    **{_G + name: "search" for name in ("map_search_location", "map_geocode", "map_reverse_geocode", "map_calculate_distance",
                                        "map_find_route", "map_get_state")},
    **{_G + name: "setting" for name in ("map_open", "map_add_marker", "map_remove_marker", "map_set_view", "map_draw_area",
                                         "map_save_location")},
}
# A tool whose own name sends, deletes, pays or publishes is high whatever the brain called it
# (whole name parts: send_mail, whatsapp_send, delete_event, ...).
HIGH_WORDS = ("send", "delete", "remove", "erase", "pay", "payment", "purchase", "buy", "checkout", "refund", "transfer",
              "publish", "post", "submit")   # also read by risky_click.py (plan I5): one list of risk words
_HIGH_PART = re.compile(r"(?:^|_)(?:" + "|".join(HIGH_WORDS) + r")(?:_|$)", re.I)
# A tool not named above whose People kinds are all among these is low; anything else is at least medium.
LOW_TABLE_KINDS = frozenset({"talk", "everyday", "own_memory"})
# People kinds that mean the screen (identity_gate.CONTROL_SCREEN): mcp__jarvis__operate_app, take_screenshot, ...
SCREEN_TABLE_KINDS = frozenset({"control_screen"})
# Doing it twice does no harm: only these tools are ever retried after a failure (and only when the
# brain's kind agrees, the step is not high, and no People kind below is touched).
RETRY_SAFE_TOOLS = frozenset({
    "Read", "NotebookRead", "LS", "Grep", "Glob", "WebFetch", "WebSearch",
    "Write",  # the same content written again is the same file
    *(_C + name for name in ("screenshot", "zoom", "read_screen_text", "find_on_screen", "find_elements", "list_windows",
                             "focus_window", "wait", "wait_for_screen_change")),
    _CH + "chrome_tabs", _CH + "chrome_read", _B + "browse_read", _B + "browse_screenshot",
    _J + "web_search", "mcp__docs__read_document", "mcp__research__past_research",
    # Phase F: reading only (doing them twice changes nothing).
    _W + "workspace_list", _W + "workspace_get_state",
    _JB + "browser_get_tabs", _JB + "browser_read_page", _JB + "browser_screenshot", _JB + "browser_get_history",
    _G + "map_search_location", _G + "map_geocode", _G + "map_reverse_geocode", _G + "map_calculate_distance",
    _G + "map_find_route", _G + "map_get_state",
})
NEVER_RETRY_TABLE_KINDS = frozenset({
    "personal_accounts", "remote_control", "payments", "credentials", "delete_files", "privileged_command",
    "install_software", "system_settings", "change_permissions", "manage_people", "run_command",
})
# Never a workflow step: a workflow does not start tasks or workflows, sub-agents or schedules.
REFUSED_TOOLS = ("Task", "Agent", "CronCreate", "CronDelete", "Skill", "TaskStop", "KillShell")
REFUSED_PREFIXES = ("mcp__tasks__", "mcp__taskwork__")

MAX_TOOL_CHARS = 120
MAX_EXPECT_CHARS = 100   # vision/resolve.py QUERY_MAX_CHARS: the resolver takes no longer query
MAX_ARGS_CHARS = 4000
_TOOL_NAME = re.compile(r"^[A-Za-z][A-Za-z0-9_\-]*$")

# The brain's turn origin (workflow.turn_origin) -> the rule table's origin. Anything else: None,
# which the table answers with the strictest effect over every origin.
TABLE_ORIGINS = {"spoken": "local_voice", "typed": "local_typed", "scheduled": "background", "background": "background"}


class PlanError(ValueError):
    """The proposed steps cannot become a workflow (the message says why, for the brain)."""


def stricter(*risks: str) -> str:
    known = [risk for risk in risks if risk in RANK]
    return max(known, key=lambda risk: RANK[risk]) if known else "high"


def call_kinds(tool: str, args: dict[str, Any]) -> tuple[str, ...] | None:
    """People's kinds for the call (identity_gate.kinds). None when they cannot be read (callers fail closed)."""
    try:
        from jarvis_voice import identity_gate

        return tuple(str(kind) for kind in identity_gate.kinds(tool, args))
    except Exception:  # noqa: BLE001 — unreadable: None, never "nothing"
        return None


def table_answer(tool: str, args: dict[str, Any], risk: str, origin: str = "",
                 kinds: tuple[str, ...] | None = None) -> dict[str, Any]:
    """The rule table's answer for one step: {effect, risk, dry_run, kinds}. Never raises.

    The kinds are People's for the call (identity_gate.kinds); the table (rules_table.decide_all)
    raises the risk by those kinds and never lowers it. No table or no kinds = deny / high."""
    try:
        from jarvis_voice import rules_table

        if kinds is None:
            kinds = call_kinds(tool, args)
        if kinds is None:
            raise LookupError("no kinds")
        answer = rules_table.decide_all(kinds, origin=TABLE_ORIGINS.get(origin), workflow=True, risk=risk)
        return {"effect": answer.effect, "risk": answer.risk if answer.risk in RANK else "high",
                "dry_run": answer.dry_run is True, "kinds": list(kinds)[:8]}
    except Exception:  # noqa: BLE001 — no table: the strictest answer
        return {"effect": "deny", "risk": "high", "dry_run": True, "kinds": []}


def tool_floor(tool: str, kinds: tuple[str, ...] | None = None) -> str:
    """The least risk a tool's own power implies, whatever kind the brain named.

    A tool named in TOOL_STEP_KINDS takes that kind's risk; a name that sends, deletes, pays or
    publishes is high; any other tool is low only when all its People kinds are harmless
    (LOW_TABLE_KINDS), else medium. Unreadable kinds = medium."""
    if tool in SHELL_TOOLS:
        return "high"
    short = tool.rpartition("__")[2] if tool.startswith("mcp__") else tool
    if _HIGH_PART.search(short):
        return "high"
    mapped = TOOL_STEP_KINDS.get(tool)
    if mapped is not None:
        return KINDS[mapped][0]
    if tool in WRITE_TOOLS or tool in EDIT_TOOLS or tool.endswith("__close_window"):
        return "medium"
    if kinds and set(kinds) <= LOW_TABLE_KINDS:
        return "low"
    return "medium"


def is_screen(kind: str, tool: str, kinds: tuple[str, ...] | None = ()) -> bool:
    """The step acts on the screen: by the brain's kind, the tool's own kind or name, or People's
    kinds for the call (control_screen). Kinds that cannot be read count as the screen (fail closed)."""
    if kinds is None:
        return True
    mapped = TOOL_STEP_KINDS.get(tool)
    return (tool.startswith(SCREEN_PREFIXES) or KINDS.get(kind, ("", False, False))[1]
            or (mapped is not None and KINDS[mapped][1]) or bool(set(kinds) & SCREEN_TABLE_KINDS))


def is_retry_safe(kind: str, tool: str, risk: str, kinds: tuple[str, ...] | None) -> bool:
    """Retried once after a failure only when the brain's kind AND the tool both say repeating is
    harmless (RETRY_SAFE_TOOLS), the step is not high, and no People kind that acts on accounts,
    money, devices or commands is touched."""
    return (KINDS.get(kind, ("high", False, False))[2] and tool in RETRY_SAFE_TOOLS and risk != "high"
            and kinds is not None and not set(kinds) & NEVER_RETRY_TABLE_KINDS)


def _clean_text(raw: Any, limit: int) -> str:
    return " ".join(str(raw or "").split())[:limit]


def make_step(index: int, raw: Any, *, origin: str = "") -> dict[str, Any]:
    """One proposed step -> a plan step (store.py's step fields plus the workflow's own)."""
    if not isinstance(raw, dict):
        raise PlanError(f"step {index} must be an object with say, kind and tool")
    say = _clean_text(raw.get("say") or raw.get("text"), MAX_STEP_CHARS)
    if not say:
        raise PlanError(f"step {index} has no `say` (what it does, in plain words)")
    tool = str(raw.get("tool") or "").strip()
    if not tool or len(tool) > MAX_TOOL_CHARS or not _TOOL_NAME.match(tool):
        raise PlanError(f"step {index} needs `tool`: the exact name of the tool that does it")
    if tool in REFUSED_TOOLS or tool.startswith(REFUSED_PREFIXES):
        raise PlanError(f"step {index}: {tool} cannot be a workflow step (no tasks, sub-agents or schedules inside a workflow)")
    args = raw.get("args")
    if args is None:
        args = {}
    if not isinstance(args, dict):
        raise PlanError(f"step {index}: `args` must be an object")
    try:
        encoded = json.dumps(args, ensure_ascii=False, sort_keys=True)
    except (TypeError, ValueError):
        raise PlanError(f"step {index}: `args` must be plain JSON") from None
    if len(encoded) > MAX_ARGS_CHARS:
        raise PlanError(f"step {index}: `args` is too long")
    kind = str(raw.get("kind") or "").strip().lower()
    if kind not in KINDS:
        kind = UNKNOWN_KIND
    expect = _clean_text(raw.get("expect"), MAX_EXPECT_CHARS)
    declared = str(raw.get("risk") or "").strip().lower()
    base = KINDS.get(kind, ("high", False, False))[0]
    args = json.loads(encoded)
    kinds = call_kinds(tool, args)
    risk = stricter(base, tool_floor(tool, kinds), declared if declared in RANK else "low")
    table = table_answer(tool, args, risk, origin, kinds)
    risk = stricter(risk, table["risk"])
    screen = is_screen(kind, tool, kinds)
    retry_safe = is_retry_safe(kind, tool, risk, kinds)
    return {
        # store.py's plan step fields (the Task panel reads id, text, status).
        "id": index, "text": say, "status": "pending", "started_at": None, "ended_at": None,
        "irreversible": not retry_safe,
        # The workflow's own.
        "kind": kind, "risk": risk, "tool": tool, "args": args, "screen": screen,
        "retry_safe": retry_safe, "attempts": 0, "check": "", "seen": "", "error": "", "table": table,
        # Plan I6: what should be on the screen once a screen step has worked (a control's name or the
        # words shown); looked for after the step (workflow.py). Kept only for a step that acts on the screen.
        "expect": expect if screen else "",
    }


def make_steps(raw: Any, *, origin: str = "") -> list[dict[str, Any]]:
    if not isinstance(raw, list) or not raw:
        raise PlanError("a workflow needs at least one step")
    if len(raw) > MAX_STEPS:
        raise PlanError(f"a workflow has at most {MAX_STEPS} steps")
    return [make_step(index, item, origin=origin) for index, item in enumerate(raw, 1)]


# Kinds that only look, read or move around: a step of one of these changes nothing anyone keeps.
READ_ONLY_KINDS = frozenset({"look", "list_windows", "focus_window", "arrange_window", "wait", "navigate",
                             "read_file", "search", "web_read"})


def acting_step(step: dict[str, Any]) -> bool:
    """The step writes, sends, clicks or otherwise changes something (Phase H: such a workflow is
    `interrupted` after a crash, never re-queued). The tool's own kind wins over the brain's label."""
    tool = str(step.get("tool") or "")
    if tool in SHELL_TOOLS or tool in WRITE_TOOLS or tool in EDIT_TOOLS:
        return True
    short = tool.rpartition("__")[2] if tool.startswith("mcp__") else tool
    if short and _HIGH_PART.search(short):
        return True
    mapped = TOOL_STEP_KINDS.get(tool)
    if mapped is not None:
        return mapped not in READ_ONLY_KINDS
    return str(step.get("kind") or UNKNOWN_KIND) not in READ_ONLY_KINDS


def needs_dry_run(steps: list[dict[str, Any]]) -> bool:
    """Owner decision (19 Dec 2026): dry-run on by default for medium and high risk workflows
    (the step's own risk, or the rule table's dry_run for it)."""
    return any(step.get("risk") in ("medium", "high") or (step.get("table") or {}).get("dry_run") is True for step in steps)


def touches_screen(steps: list[dict[str, Any]]) -> bool:
    return any(step.get("screen") is True for step in steps)


def args_text(args: Any, limit: int = 160) -> str:
    try:
        text = json.dumps(args or {}, ensure_ascii=False, sort_keys=True)
    except (TypeError, ValueError):
        text = "{}"
    return text if len(text) <= limit else text[: limit - 1] + "…"


# The argument that says what a step acts on, in this order (a file, an app or window, a person, a page, ...).
TARGET_KEYS = ("file_path", "notebook_path", "path", "command", "to", "recipient", "recipients", "name", "app", "title",
               "window", "url", "query", "pattern", "text", "keys", "key", "target")


def target_text(args: Any, limit: int = 90) -> str:
    """The step's main target for the approval banner ("" when it has no arguments)."""
    if not isinstance(args, dict) or not args:
        return ""
    for key in TARGET_KEYS:
        value = args.get(key)
        if value not in (None, "", [], {}):
            text = " ".join(str(value if not isinstance(value, (list, dict)) else args_text(value, limit)).split())
            return f"{key}={text if len(text) <= limit else text[: limit - 1] + '…'}"
    return args_text(args, limit)


def plan_lines(steps: list[dict[str, Any]]) -> list[str]:
    """The dry-run list: every step with its risk, its tool and its exact arguments."""
    return [
        f"{step['id']}. {step['text']} [{step['risk']}{', screen' if step.get('screen') else ''}] "
        f"— {step['tool']} {args_text(step.get('args'))}"
        for step in steps
    ]

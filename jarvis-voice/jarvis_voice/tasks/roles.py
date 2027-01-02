"""Phase G roles (the decisions record 0012): named workflow configurations, not new engines.

A role is only a name, a line for the user and the set of tools its workflow steps may use. A
workflow started with `role` (start_workflow) is refused when one of its steps uses a tool outside
that set; nothing else changes. The steps are still run by the main brain, one at a time, through
every gate the brain's own calls pass (workflow.py): a role can only narrow what a workflow may
do, never widen it. There is no delegation chain: a workflow still cannot start a task, a workflow
or a sub-agent (plan.REFUSED_TOOLS), and background task agents keep their read-only cap
(agents.py, guard.py) whatever role exists here.

Without a role a workflow is checked as before (plan.py).

The sets are FIRST VALUES. Shell tools are in none of them on purpose (a command can do anything,
which no role here is meant for); a job that needs one is planned without a role and meets the
shell rules (high risk, asked every time).
"""

from __future__ import annotations

from dataclasses import dataclass

_W, _JB, _G, _C = "mcp__workspace__", "mcp__jarvis_browser__", "mcp__geomap__", "mcp__computer__"

FILE_READ = frozenset({"Read", "NotebookRead", "LS", "Grep", "Glob"})
FILE_WRITE = frozenset({"Write", "Edit", "MultiEdit", "NotebookEdit"})
WEB_READ = frozenset({"WebFetch", "WebSearch", "mcp__jarvis__web_search", "mcp__research__past_research",
                      "mcp__docs__read_document"})
WORKSPACE_READ = frozenset({_W + "workspace_list", _W + "workspace_get_state"})
WORKSPACE_PANELS = frozenset({_W + "workspace_switch", _W + "workspace_open_panel"})
BROWSER_READ = frozenset(_JB + name for name in ("browser_get_tabs", "browser_read_page", "browser_screenshot",
                                                 "browser_get_history"))
BROWSER_NAVIGATE = frozenset(_JB + name for name in ("browser_open", "browser_search", "browser_new_tab", "browser_switch_tab",
                                                     "browser_back", "browser_forward", "browser_reload", "browser_scroll"))
BROWSER_ACT = frozenset(_JB + name for name in ("browser_click", "browser_type", "browser_press", "browser_close_tab",
                                                "browser_bookmark"))
MAP_READ = frozenset(_G + name for name in ("map_search_location", "map_geocode", "map_reverse_geocode",
                                            "map_calculate_distance", "map_find_route", "map_get_state"))
MAP_EDIT = frozenset(_G + name for name in ("map_open", "map_add_marker", "map_remove_marker", "map_set_view",
                                            "map_draw_area", "map_save_location"))
SCREEN_LOOK = frozenset(_C + name for name in ("screenshot", "read_screen_text", "list_windows"))


@dataclass(frozen=True)
class Role:
    name: str
    description: str
    tools: frozenset[str]


ROLES: dict[str, Role] = {role.name: role for role in (
    Role("research", "Reads the web, pages in the Jarvis Browser and files, and writes notes.",
         FILE_READ | WEB_READ | WORKSPACE_READ | WORKSPACE_PANELS | BROWSER_READ | BROWSER_NAVIGATE | frozenset({"Write"})),
    Role("browser", "Works in the Jarvis Browser: opens, reads, clicks and types in its tabs.",
         FILE_READ | WORKSPACE_READ | WORKSPACE_PANELS | BROWSER_READ | BROWSER_NAVIGATE | BROWSER_ACT),
    Role("map", "Searches places and edits the workspace map: markers, areas, routes, saved places.",
         WEB_READ | WORKSPACE_READ | WORKSPACE_PANELS | MAP_READ | MAP_EDIT),
    Role("coding", "Reads and edits code files. No shell commands.",
         FILE_READ | FILE_WRITE | WEB_READ | WORKSPACE_READ),
    Role("file", "Reads, writes and edits files.",
         FILE_READ | FILE_WRITE | WORKSPACE_READ),
    Role("monitoring", "Only looks: pages, the map, files, the screen. Changes nothing.",
         FILE_READ | WEB_READ | WORKSPACE_READ | BROWSER_READ | frozenset({_JB + "browser_reload", _JB + "browser_switch_tab"})
         | MAP_READ | SCREEN_LOOK),
)}
NAMES = tuple(ROLES)


class RoleError(ValueError):
    """A role that does not exist, or a step its role may not do (the message is for the brain)."""


def get(name: object) -> Role | None:
    """The role by name; None for no role (""). Raises RoleError for an unknown name."""
    text = str(name or "").strip().lower()
    if not text:
        return None
    role = ROLES.get(text)
    if role is None:
        raise RoleError(f"there is no role {text!r}; the roles are: {', '.join(NAMES)}")
    return role


def check_steps(role: Role | None, steps: list[dict]) -> None:
    """Every step's tool must be one the role may use. Raises RoleError naming the first that is not."""
    if role is None:
        return
    for step in steps:
        tool = str(step.get("tool") or "")
        if tool not in role.tools:
            raise RoleError(f"step {step.get('id')}: the {role.name} role cannot use {tool}. Plan it with other tools, "
                            "or without a role")


def menu() -> str:
    """One line per role, for the start_workflow tool description."""
    return "; ".join(f"{role.name}: {role.description}" for role in ROLES.values())

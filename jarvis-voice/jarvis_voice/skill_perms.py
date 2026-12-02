"""User skills' declared permissions: which tool needs which permission.

The app (electron/services/skills/library.js) reads a `permissions:` line from each
SKILL.md and sends the engine `{skill_name: [..]}` using the words in `PERMISSIONS`.
While a skill that declared permissions is running (agent.py: from the model's
`Skill` call until the turn ends), every tool call must fit what it declared.

Fail closed: a tool this map does not know is denied while such a skill is
active, except the few in `HARMLESS` that read no user data and change nothing.
A skill with no declared permissions is "not declared" and stays unrestricted.
"""

from __future__ import annotations

from typing import Iterable

PERMISSIONS = ("read_files", "write_files", "shell", "web", "screen", "memory", "messages")
PERMISSION_SET = frozenset(PERMISSIONS)

# Tools a restricted skill may always use: they read no user data and change nothing
# outside the conversation itself.
HARMLESS = frozenset({
    "Skill",  # opening another skill (its own permissions are then enforced too)
    "TodoWrite",  # the model's own to-do list
    "ToolSearch",  # finds tool definitions, runs nothing
    "mcp__self__what_can_you_do",  # this session's capability list (no user data)
})

# Built-in Claude Code / Agent SDK tools.
_BUILTIN: dict[str, str] = {
    "Bash": "shell",
    "PowerShell": "shell",
    "BashOutput": "shell",
    "TaskOutput": "shell",
    "KillShell": "shell",
    "TaskStop": "shell",  # stops a background command the brain started
    "Write": "write_files",
    "Edit": "write_files",
    "MultiEdit": "write_files",
    "NotebookEdit": "write_files",
    "Read": "read_files",
    "Grep": "read_files",
    "Glob": "read_files",
    "WebFetch": "web",
    "WebSearch": "web",
}

# Tools on our own MCP servers (agent.py), by full SDK name.
_MCP: dict[str, str] = {
    "mcp__research__deep_research": "web",
    "mcp__research__past_research": "web",
    "mcp__browser__browse_open": "web",
    "mcp__browser__browse_read": "web",
    "mcp__browser__browse_click": "web",
    "mcp__browser__browse_type": "web",
    "mcp__browser__browse_press": "web",
    "mcp__browser__browse_scroll": "web",
    "mcp__browser__browse_back": "web",
    "mcp__browser__browse_screenshot": "web",
    "mcp__browser__browse_close": "web",
    "mcp__phone__message_phone": "messages",
    "mcp__undo__undo_last_change": "write_files",
    "mcp__undo__list_recent_changes": "read_files",
}

# Whole MCP servers that belong to one permission.
_MCP_SERVERS: dict[str, str] = {
    "computer": "screen",  # screen.py: screenshot, clicks, typing
    "memory": "memory",  # any memory MCP server
    "whatsapp": "messages",
}

# The app's own tools (bridged under `mcp__jarvis__`), by bare name.
_APP: dict[str, str] = {
    "web_search": "web",
    "take_screenshot": "screen",
    "look_at_camera": "screen",
    "show_visual": "screen",
    "memory": "memory",
    "recall": "memory",
    "remember": "memory",
    "forget": "memory",
    "follow_up": "memory",
    "remember_photo": "memory",
    "remember_face": "memory",
    "query_recent_chat": "memory",
    "manage_notes": "memory",
    "send_notification": "messages",
    "send_message": "messages",
    "send_whatsapp": "messages",
    "whatsapp_send": "messages",
    "message_phone": "messages",
}

APP_PREFIX = "mcp__jarvis__"
# File tools that count as memory work when they touch the memory folder (SDK auto memory).
MEMORY_FILE_TOOLS = frozenset({"Read", "Write", "Edit", "MultiEdit", "Glob", "Grep"})


def clean(perms: Iterable[object] | None) -> list[str]:
    """Only known permission words, in the standard order, no repeats."""
    seen = {str(item).strip() for item in (perms or []) if isinstance(item, str)}
    return [name for name in PERMISSIONS if name in seen]


def permission_for(tool_name: str, *, in_memory: bool = False) -> str | None:
    """The permission a tool needs, or None when the tool is not known."""
    name = str(tool_name or "")
    if in_memory and name in MEMORY_FILE_TOOLS:
        return "memory"
    if name in _BUILTIN:
        return _BUILTIN[name]
    if name in _MCP:
        return _MCP[name]
    if name.startswith(APP_PREFIX):
        bare = name[len(APP_PREFIX):]
        if bare in _APP:
            return _APP[bare]
        if "whatsapp" in bare:
            return "messages"
        return None
    if name.startswith("mcp__"):
        server = name[len("mcp__"):].split("__", 1)[0]
        if server in _MCP_SERVERS:
            return _MCP_SERVERS[server]
        if "memory" in server:
            return "memory"
        if "whatsapp" in server:
            return "messages"
    return None


def allowed(tool_name: str, perms: Iterable[str], *, in_memory: bool = False) -> tuple[bool, str]:
    """May a skill with these declared permissions use this tool? (allowed, reason)."""
    name = str(tool_name or "")
    if name in HARMLESS:
        return True, ""
    declared = set(clean(perms))
    need = permission_for(name, in_memory=in_memory)
    if need is None:
        return False, f"the tool {name or 'unknown'} is not covered by any skill permission"
    if need in declared:
        return True, ""
    return False, f"it did not declare {need}"


def skill_name(raw: object) -> str:
    """Bare skill name from the Skill tool's argument ("jarvis:weekly-report", "/weekly-report")."""
    name = str(raw or "").strip().lstrip("/")
    return name.split(":", 1)[1] if ":" in name else name


def denial(skill: str, perms: Iterable[str], reason: str) -> str:
    """The message the model gets (and can relay to the user)."""
    allowed_list = ", ".join(clean(perms)) or "nothing"
    return (
        f"NOT ALLOWED: The skill {skill} is only allowed to: {allowed_list}; {reason}. "
        "Do not try another way around this. Tell the user plainly what the skill could not do, "
        "and that they can add the permission to the skill's SKILL.md if they want it to."
    )

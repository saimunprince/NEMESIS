"""User skills' declared permissions: which tool needs which permission.

The app (electron/services/skills/library.js) reads a `permissions:` line from each
SKILL.md and sends the engine `{skill_name: [..]}` using the words in `PERMISSIONS`.
While a skill that declared permissions is running (agent.py: from the model's
`Skill` call until the turn ends), every tool call must fit what it declared.

Fail closed: a tool this map does not know is denied while such a skill is
active, except the few in `HARMLESS` / `APP_HARMLESS` that read no user data and change nothing.
The app's clipboard tools (clipboard_read / clipboard_write) fit no permission word and stay denied.
A skill with no declared permissions is "not declared" and stays unrestricted.
A skill that declares only `none` uses no tools beyond the harmless ones; `none` next to
other words is ignored (the other words win).
"""

from __future__ import annotations

from typing import Iterable

PERMISSIONS = ("read_files", "write_files", "shell", "web", "screen", "memory", "messages", "devices", "none")
NONE = "none"  # declared, but needs no tools: only HARMLESS / APP_HARMLESS ones
PERMISSION_SET = frozenset(PERMISSIONS)

# Tools a restricted skill may always use: they read no user data and change nothing
# outside the conversation itself.
HARMLESS = frozenset({
    "Skill",  # opening another skill (its own permissions are then enforced too)
    "TodoWrite",  # the model's own to-do list
    "ToolSearch",  # finds tool definitions, runs nothing
    "mcp__self__what_can_you_do",  # this session's capability list (no user data)
})

# The app's own tools (bare names under `mcp__jarvis__`) that are pure UI or media: they read no
# user data and change nothing but what is on screen or playing. Tool list: the app's tool
# declarations (dist-src/index-jctDx1f9.deob.js), sent to the engine as agent.tools (config.agent_tools).
APP_HARMLESS = frozenset({
    "play_media",  # finds a song / video and plays it in the user's browser
    "media_control",  # pause / resume / next / previous of that playback
    "open_info_panel",  # shows Markdown the model wrote
    "close_panel",  # closes such panels
    "show_screen",  # opens one of the app's own screens (own UI); shows what is there, changes nothing
    "send_notification",  # a desktop notification to the user (not a message to anyone else)
    "today_headline_print_tool",  # dashboard headlines / weather the model passes in
    "ask_user",  # asks the user a question
    "end_session",  # ends the voice session
    "load_skill",  # reads one of the user's skills (like Skill; its permissions apply once opened)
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
    # The work desk's memory (app_memory.py).
    "mcp__memory__memory_remember": "memory",
    "mcp__memory__memory_recall": "memory",
    "mcp__memory__memory_forget": "memory",
    "mcp__phone__message_phone": "messages",
    "mcp__undo__undo_last_change": "write_files",
    "mcp__undo__list_recent_changes": "read_files",
    # Word / Excel / PowerPoint files (documents.py): made / changed in Documents\Jarvis, read inside Documents.
    "mcp__docs__make_word": "write_files",
    "mcp__docs__make_spreadsheet": "write_files",
    "mcp__docs__make_slides": "write_files",
    "mcp__docs__add_to_document": "write_files",
    "mcp__docs__read_document": "read_files",
    # Pictures (images.py): the prompt / picture goes to Google (web); the PNG lands in Documents\Jarvis\Images.
    "mcp__images__make_image": "web",
    "mcp__images__edit_image": "web",
    # Plan R19: the user's own notes folder (notes.py): searched through the document index, written in its write folder.
    "mcp__notes__notes_search": "read_files",
    # Self-awareness (jarvis_voice/self_state.py): read-only; the answer holds memory counts and the user's tasks.
    "mcp__self__self_state": "memory",
    "mcp__self__my_work": "memory",
    "mcp__notes__notes_write": "write_files",
    # Boards on USB (boards.py, docs/ARDUINO_SENSORS_PLAN.md A3): reading a sensor and switching a pin (asked every time).
    "mcp__boards__board_list": "devices",
    "mcp__boards__board_read": "devices",
    "mcp__boards__board_set": "devices",
}

# Whole MCP servers that belong to one permission.
_MCP_SERVERS: dict[str, str] = {
    "computer": "screen",  # screen.py: screenshot, clicks, typing
    "memory": "memory",  # any memory MCP server
    "whatsapp": "messages",
    # Background agents (tasks/tools.py) run with their own shell and file tools.
    "tasks": "shell",
    # Phase F: the Hub's workspaces are on screen (like show_visual); the Jarvis Browser and the map reach the web.
    "workspace": "screen",
    "jarvis_browser": "web",
    "geomap": "web",
}

# The app's own tools (bridged under `mcp__jarvis__`), by bare name.
_APP: dict[str, str] = {
    "web_search": "web",
    "take_screenshot": "screen",
    "look_at_camera": "screen",
    # The Visual Hub can show the user's local drives, so it is not pure UI.
    "show_visual": "screen",
    "memory": "memory",
    "recall": "memory",
    "remember": "memory",
    "forget": "memory",
    "correct_memory": "memory",
    "follow_up": "memory",
    "remember_photo": "memory",
    "remember_face": "memory",
    "query_recent_chat": "memory",
    "manage_notes": "memory",
    "manage_tasks": "memory",  # the user's to-do list
    # The app's PC-hands tools (Gemini path): they run commands, files and the mouse.
    "agent_task": "shell",
    "agent_task_update": "shell",
    "agent_task_stop": "shell",
    "agent_task_resume": "shell",
    "agent_task_status": "shell",
    "send_message": "messages",
    "send_whatsapp": "messages",
    "whatsapp_send": "messages",
    "message_phone": "messages",
    # Mail and calendar (the user's own mailbox; sending / adding asks the user on screen too).
    "read_calendar": "messages",
    "add_calendar_event": "messages",
    "search_mail": "messages",
    "read_mail": "messages",
    "draft_mail": "messages",
    "send_mail": "messages",
    # Meaning search over the folders the user chose to index (reads their files).
    "search_my_documents": "read_files",
    # Windows notifications (read only): other people's messages.
    "what_did_i_miss": "messages",
    # Mail reminders and calendar help (the user's own mailbox and calendar, read only).
    "find_free_time": "messages",
    "meeting_prep": "messages",
    "track_reply": "messages",
    "snooze_mail": "messages",
    "mail_reminders": "messages",
}

APP_PREFIX = "mcp__jarvis__"
# File tools that count as memory work when they touch the memory folder (SDK auto memory).
MEMORY_FILE_TOOLS = frozenset({"Read", "Write", "Edit", "MultiEdit", "Glob", "Grep"})


def clean(perms: Iterable[object] | None) -> list[str]:
    """Only known permission words, in the standard order, no repeats."""
    seen = {str(item).strip() for item in (perms or []) if isinstance(item, str)}
    words = [name for name in PERMISSIONS if name in seen]
    return [name for name in words if name != NONE] or words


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
        # User-added MCP connectors (connectors.py): a program on this PC runs code; a server by URL is the web.
        if server.startswith("extl_"):
            return "shell"
        if server.startswith("ext_"):
            return "web"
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
    if name in HARMLESS or (name.startswith(APP_PREFIX) and name[len(APP_PREFIX):] in APP_HARMLESS):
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
    allowed_list = ", ".join(p for p in clean(perms) if p != NONE) or "use no tools"
    return (
        f"NOT ALLOWED: The skill {skill} is only allowed to: {allowed_list}; {reason}. "
        "Do not try another way around this. Tell the user plainly what the skill could not do, "
        "and that they can add the permission to the skill's SKILL.md if they want it to."
    )

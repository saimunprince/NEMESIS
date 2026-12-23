"""People: "may the person Jarvis is dealing with do this?", asked before every tool call.

The engine does not know who anyone is and holds no rule. It names the KINDS of action a tool call
is, asks the app's main process (electron/services/identity: the state and the rules live there),
and follows the answer. The brain is not part of this: it cannot pass a name, and a refusal is
made here, at the tool call, not in the prompt (docs/MULTI_USER_IDENTITY_PLAN.md 5.7).

    engine ──stdout {"event": "identity_ask", id, action, actions, channel, origin, tool, stretches, who}──> app
    app    ──POST /beta/identity/answer {id, effect, mode, reason, who} (engine token)──────────────────> engine

`actions` is every kind the call touches; `action` is the most guarded of them (for older readers).

The stage: off | log | enforce. It starts from the environment variable JARVIS_IDENTITY_GATE (missing
or unknown = off), then the app pushes it (POST /beta/identity). While off, `check` answers "allow"
at once and nothing is asked: the engine behaves as it did before this file existed.

`mode` comes with every answer:
    log      the answer is recorded by the app and the call goes on (the first stage)
    enforce  the answer is followed
While the gate's own stage is enforce, every answer binds, whatever its mode says.

`check` never raises. Anything that goes wrong (no answer in time, a broken question, a classifier
fault) refuses while enforcing and lets the call go on while only logging.

This is added in front of the engine's other checks (safety.py deny list, taint gate, approval).
An "allow" here skips none of them.

How a call is sorted (`kinds`):
  * Every tool the engine ships has its kind by its full name in TOOL_KINDS (a test fails when a tool
    is added without one). A tool in no table is run_command; a tool of a user-added connector is
    personal_accounts.
  * File tools by what they do and where: writing is change_files, reading and listing everyday; a
    secret file (safety.py's lists) is credentials, a face print or Jarvis's own data folder is
    files_confidential (reading too); the brain's memory folder is own_memory.
  * Shell commands with safety.py's understanding of them (normalised views, quotes, statements and
    pipes, secret paths): each statement is judged by the word at command position, never by a word
    somewhere in its text. "everyday" is a positive list (reading, listing, showing, opening an app or
    a page, media, search, time); a command that is not recognised is run_command. A command of
    several statements returns every kind it touches.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import os
import re
import secrets
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

from loguru import logger

ANSWER_TIMEOUT_SECS = 3.0
EFFECTS = ("allow", "confirm", "prove", "deny")
STAGES = ("off", "log", "enforce")
STAGE_ENV = "JARVIS_IDENTITY_GATE"

# Kinds of action (the same names as electron/services/identity/roles.js ACTIONS).
TALK = "talk"
EVERYDAY = "everyday"
OWN_MEMORY = "own_memory"
FILES_CONFIDENTIAL = "files_confidential"
OTHER_USER_DATA = "other_user_data"
DELETE_FILES = "delete_files"
SYSTEM_SETTINGS = "system_settings"
INSTALL_SOFTWARE = "install_software"
PRIVILEGED_COMMAND = "privileged_command"
CHANGE_PERMISSIONS = "change_permissions"
MANAGE_PEOPLE = "manage_people"
CREDENTIALS = "credentials"
REMOTE_CONTROL = "remote_control"
PAYMENTS = "payments"
RUN_COMMAND = "run_command"  # a shell command not on the harmless list
CHANGE_FILES = "change_files"  # create or change a file
CONTROL_SCREEN = "control_screen"  # mouse, keyboard, screen, browser, Chrome control
PERSONAL_ACCOUNTS = "personal_accounts"  # mail, calendar, connectors, other signed-in accounts
DEVICE_CONTROL = "device_control"  # write a pin of a board on USB (boards.py board_set): asked every time

# Most guarded first. `action` (the one-kind field older readers use) is the first of a call's kinds
# in this order; main judges every kind in `actions` with the person's own rules.
GUARD_ORDER = (
    OTHER_USER_DATA, CHANGE_PERMISSIONS, MANAGE_PEOPLE, PAYMENTS, CREDENTIALS, PRIVILEGED_COMMAND, REMOTE_CONTROL,
    DEVICE_CONTROL, INSTALL_SOFTWARE, SYSTEM_SETTINGS, DELETE_FILES, FILES_CONFIDENTIAL, PERSONAL_ACCOUNTS, RUN_COMMAND,
    CONTROL_SCREEN, CHANGE_FILES, OWN_MEMORY, EVERYDAY, TALK,
)
KINDS = frozenset(GUARD_ORDER)

DENIED = (
    "REFUSED: the person Jarvis is dealing with right now is not allowed to do this ({why}). It was not run. "
    "Do not try it again or another way to do the same thing; tell them briefly that it is not allowed for them."
)
PROVE = (
    "REFUSED FOR NOW: this needs the person to prove who they are first. It was not run. "
    "Tell them to open Settings, People, and prove it is them with their PIN, then ask again. Do not ask for the PIN yourself."
)
DECLINED = (
    "REFUSED: they declined this on screen (or did not approve it in time), so it was not run. "
    "Do not try it again or another way to do the same thing; tell them briefly that it was not done."
)
UNCHECKED = (
    "REFUSED: Jarvis could not check who is asking right now, so it was not run. "
    "Do not try it again or another way to do the same thing; tell them briefly that it could not be checked."
)

# Reasons this file gives itself (main's answers carry their own: speaker_unclear, proof_needed, …).
REASON_NO_ANSWER = "no_answer"  # the app did not answer in time, or the question could not be sent
REASON_GATE_ERROR = "gate_error"  # something in this file went wrong

# First values (not measured): the longest command text sorted word by word (longer = run_command),
# how deep commands inside commands are followed, and how many statements one call may hold.
MAX_COMMAND_CHARS = 8000
MAX_DEPTH = 4
MAX_SEGMENTS = 400
# …and how much text, counted again for every command inside a command, one call may make it read.
MAX_WORK_CHARS = 16 * MAX_COMMAND_CHARS


def _ordered(found: set[str] | frozenset[str]) -> tuple[str, ...]:
    out = tuple(kind for kind in GUARD_ORDER if kind in found)
    return out or (RUN_COMMAND,)


# ── Every shipped tool by its full name ──────────────────────────────────────────────────────────

# Special values: the kind comes from the call's arguments.
BY_COMMAND = "<command>"
BY_PATH_READ = "<path:read>"
BY_PATH_WRITE = "<path:write>"
BY_SEARCH = "<path:search>"

_BUILTIN_KINDS: dict[str, str] = {
    # Claude Code / Agent SDK built-ins (settings.toml [agent] tools may name any of them).
    "PowerShell": BY_COMMAND,
    "Bash": BY_COMMAND,
    "Read": BY_PATH_READ,
    "NotebookRead": BY_PATH_READ,
    "LS": BY_PATH_READ,
    "Write": BY_PATH_WRITE,
    "Edit": BY_PATH_WRITE,
    "MultiEdit": BY_PATH_WRITE,
    "NotebookEdit": BY_PATH_WRITE,
    "Glob": BY_SEARCH,
    "Grep": BY_SEARCH,
    "WebSearch": EVERYDAY,
    "WebFetch": EVERYDAY,
    "TaskStop": EVERYDAY,  # stops a background command the brain itself started
    "KillShell": EVERYDAY,
    "KillBash": EVERYDAY,
    "BashOutput": EVERYDAY,  # reads the output of the brain's own background command
    "TaskOutput": EVERYDAY,
    # Reminders (schedules.py): a scheduled prompt later runs as the person who set it (origin "scheduled").
    "CronCreate": EVERYDAY,
    "CronList": EVERYDAY,
    "CronDelete": EVERYDAY,
    "Skill": EVERYDAY,  # opens a skill; its own tool calls are each asked again
    "TodoWrite": EVERYDAY,
    "ToolSearch": EVERYDAY,
    "ExitPlanMode": EVERYDAY,
    "AskUserQuestion": EVERYDAY,
    "Task": RUN_COMMAND,  # a sub-agent: whatever it does is not asked again here
    "Agent": RUN_COMMAND,
    "ListMcpResourcesTool": PERSONAL_ACCOUNTS,
    "ReadMcpResourceTool": PERSONAL_ACCOUNTS,
}

# The app's own tools, bridged under mcp__jarvis__ (src/renderer/services/tools, the approved tool surface).
_APP_KINDS: dict[str, str] = {
    "remember": OWN_MEMORY,
    "recall": OWN_MEMORY,
    "forget": OWN_MEMORY,
    "correct_memory": OWN_MEMORY,  # intelligence plan I2: replaces one saved memory (off by default in the app)
    "memory": OWN_MEMORY,
    "follow_up": OWN_MEMORY,
    "past_conversations": OWN_MEMORY,
    "query_recent_chat": OWN_MEMORY,
    "remember_photo": OWN_MEMORY,
    "remember_face": OWN_MEMORY,  # the old photo memory of a face; People enrolment is not a tool
    "manage_notes": OWN_MEMORY,
    "manage_tasks": OWN_MEMORY,  # the user's to-do list
    "manage_routines": OWN_MEMORY,  # routines read the memory folder unattended
    "context_reminder": OWN_MEMORY,
    "web_search": EVERYDAY,
    "watch_page": EVERYDAY,  # a routine that reads one web page
    "play_media": EVERYDAY,
    "media_control": EVERYDAY,
    "open_info_panel": EVERYDAY,
    "close_panel": EVERYDAY,
    "show_screen": EVERYDAY,  # one of the app's own screens
    "show_visual": EVERYDAY,
    "show_card": EVERYDAY,  # plan R5: a card of data beside the orb; the app draws it, nothing runs
    "send_notification": EVERYDAY,  # a desktop notification to whoever is at this PC
    "today_headline_print_tool": EVERYDAY,
    "ask_user": EVERYDAY,
    "end_session": EVERYDAY,
    "load_skill": EVERYDAY,
    "change_look": EVERYDAY,
    "switch_character": EVERYDAY,  # another of the owner's saved characters; nothing is made or edited
    "interpreter_mode": EVERYDAY,
    "quiet_mode": EVERYDAY,
    "quick_command": EVERYDAY,  # volume, media keys, one of a few fixed sites or apps
    "home_state": EVERYDAY,
    "clipboard_write": EVERYDAY,
    # Whatever was copied last may be a password (the same as Get-Clipboard in a command).
    "clipboard_read": CREDENTIALS,
    "take_screenshot": CONTROL_SCREEN,
    "look_at_camera": CONTROL_SCREEN,
    "operate_app": CONTROL_SCREEN,  # presses and sets controls of another app
    "save_skill": CHANGE_FILES,  # a lasting instruction file every later brain reads
    "home_action": REMOTE_CONTROL,  # switches real devices (locks, alarms, heating)
    # Mail, calendar, notifications, the indexed documents: the owner's signed-in accounts and data.
    "read_calendar": PERSONAL_ACCOUNTS,
    "add_calendar_event": PERSONAL_ACCOUNTS,
    "search_mail": PERSONAL_ACCOUNTS,
    "read_mail": PERSONAL_ACCOUNTS,
    "draft_mail": PERSONAL_ACCOUNTS,
    "send_mail": PERSONAL_ACCOUNTS,
    "find_free_time": PERSONAL_ACCOUNTS,
    "meeting_prep": PERSONAL_ACCOUNTS,
    "track_reply": PERSONAL_ACCOUNTS,
    "snooze_mail": PERSONAL_ACCOUNTS,
    "mail_reminders": PERSONAL_ACCOUNTS,
    "what_did_i_miss": PERSONAL_ACCOUNTS,
    "search_my_documents": PERSONAL_ACCOUNTS,
    "send_message": PERSONAL_ACCOUNTS,
    "send_whatsapp": PERSONAL_ACCOUNTS,
    "whatsapp_send": PERSONAL_ACCOUNTS,
    "message_phone": PERSONAL_ACCOUNTS,
    # The app's PC-hands tools (Gemini path): they run commands, files and the mouse unattended.
    "agent_task": RUN_COMMAND,
    "agent_task_update": RUN_COMMAND,
    "agent_task_stop": EVERYDAY,
    "agent_task_resume": RUN_COMMAND,
    "agent_task_status": EVERYDAY,
}

# The engine's own MCP servers (agent.py _options), by full name.
_ENGINE_KINDS: dict[str, str] = {
    # Screen (screen.py): looking at the screen and moving the mouse / keyboard.
    **{f"mcp__computer__{name}": CONTROL_SCREEN for name in (
        "screenshot", "zoom", "left_click", "double_click", "right_click", "triple_click", "mouse_move",
        "left_click_drag", "scroll", "type", "key", "find_elements", "click_element", "point_at",
        # Roamies plan R4 (walkthrough.py): it only looks and draws, but it reads the screen like point_at.
        "guide_walkthrough",
        # Free drawing (draw.py): it only draws, but a shape placed by a control's name reads the screen.
        "draw_on_screen",
        # Plain-text screen lane (FREEFALL_AUDIT.md F17): it clicks and types; each of its actions is checked again.
        "screen_lane",
    )},
    "mcp__computer__wait": EVERYDAY,
    # The engine's own browser (browser.py).
    **{f"mcp__browser__{name}": CONTROL_SCREEN for name in (
        "browse_open", "browse_read", "browse_click", "browse_type", "browse_press", "browse_scroll", "browse_back",
        "browse_screenshot",
    )},
    "mcp__browser__browse_close": EVERYDAY,
    # The user's own Chrome with its sign-ins (chrome.py).
    **{f"mcp__chrome__{name}": CONTROL_SCREEN for name in (
        "chrome_tabs", "chrome_read", "chrome_click", "chrome_type", "chrome_press", "chrome_scroll", "chrome_open",
    )},
    "mcp__chrome__chrome_release": EVERYDAY,
    # Word / Excel / PowerPoint files (documents.py).
    "mcp__docs__make_word": CHANGE_FILES,
    "mcp__docs__make_spreadsheet": CHANGE_FILES,
    "mcp__docs__make_slides": CHANGE_FILES,
    "mcp__docs__add_to_document": CHANGE_FILES,
    "mcp__docs__read_document": BY_PATH_READ,
    "mcp__attached__read_attached_file": BY_PATH_READ,  # plan I11: a file the user attached in the chat box, by its path
    # Pictures (images.py): a PNG is written into Documents\Jarvis\Images.
    "mcp__images__make_image": CHANGE_FILES,
    "mcp__images__edit_image": CHANGE_FILES,
    # The work desk's memory (app_memory.py) and lean mode's memory (lean.py).
    "mcp__memory__memory_remember": OWN_MEMORY,
    "mcp__memory__memory_recall": OWN_MEMORY,
    "mcp__memory__memory_forget": OWN_MEMORY,
    "mcp__lean__remember": OWN_MEMORY,
    "mcp__lean__recall": OWN_MEMORY,
    "mcp__lean__forget": OWN_MEMORY,
    "mcp__lean__open": EVERYDAY,  # an app by its Start menu name or an http(s) page
    "mcp__research__deep_research": EVERYDAY,
    "mcp__research__past_research": EVERYDAY,
    "mcp__life__choose_my_name": EVERYDAY,
    "mcp__self__what_can_you_do": EVERYDAY,
    # Self-awareness (self_state.py): read-only records about Jarvis and its own work for this user. The app
    # answers only the Owner and Admins while People is on, whatever this kind allows.
    "mcp__self__self_state": OWN_MEMORY,
    "mcp__self__my_work": OWN_MEMORY,
    "mcp__phone__message_phone": PERSONAL_ACCOUNTS,  # a notification on the owner's phone
    "mcp__undo__undo_last_change": CHANGE_FILES,  # puts the brain's own last file change back
    "mcp__undo__list_recent_changes": EVERYDAY,
    # Background tasks (tasks/tools.py): an unattended agent reads the web and a folder named here.
    "mcp__tasks__start_task": RUN_COMMAND,
    "mcp__tasks__steer_task": RUN_COMMAND,
    "mcp__tasks__task_status": EVERYDAY,
    "mcp__tasks__stop_task": EVERYDAY,
    "mcp__tasks__pause_task": EVERYDAY,
    "mcp__tasks__resume_task": EVERYDAY,
    # Plan R19: the user's own notes folder (notes.py): one person's notes, like their mail and documents.
    # A write is also a file change (_MULTI_KINDS); the table keeps its most guarded kind for older readers.
    "mcp__notes__notes_search": PERSONAL_ACCOUNTS,
    "mcp__notes__notes_write": PERSONAL_ACCOUNTS,
    # Boards on USB (boards.py, docs/ARDUINO_SENSORS_PLAN.md A3): reading a sensor is everyday; a pin write is its
    # own kind, so People's rules say who may switch things (plan section 4).
    "mcp__boards__board_list": EVERYDAY,
    "mcp__boards__board_read": EVERYDAY,
    "mcp__boards__board_set": DEVICE_CONTROL,
    # Phase F (workspaces.py, browser_ui.py, geomap.py): the Hub's own layout and the map are everyday; the visible
    # Jarvis Browser is screen control like the hidden one (browser.py).
    **{f"mcp__workspace__{name}": EVERYDAY for name in (
        "workspace_list", "workspace_create", "workspace_close", "workspace_switch", "workspace_rename", "workspace_duplicate",
        "workspace_reorder", "workspace_restore", "workspace_get_state", "workspace_open_panel", "workspace_close_panel",
    )},
    **{f"mcp__jarvis_browser__{name}": CONTROL_SCREEN for name in (
        "browser_open", "browser_search", "browser_new_tab", "browser_close_tab", "browser_switch_tab", "browser_get_tabs",
        "browser_read_page", "browser_click", "browser_type", "browser_press", "browser_scroll", "browser_screenshot",
        "browser_back", "browser_forward", "browser_reload", "browser_bookmark", "browser_get_history",
    )},
    **{f"mcp__geomap__{name}": EVERYDAY for name in (
        "map_open", "map_search_location", "map_geocode", "map_reverse_geocode", "map_add_marker", "map_remove_marker",
        "map_set_view", "map_draw_area", "map_calculate_distance", "map_find_route", "map_save_location", "map_get_state",
    )},
}

# Tools that touch more than one kind every time they run (all of them are asked).
_MULTI_KINDS: dict[str, frozenset[str]] = {
    "mcp__notes__notes_write": frozenset({PERSONAL_ACCOUNTS, CHANGE_FILES}),
}

APP_PREFIX = "mcp__jarvis__"
TOOL_KINDS: dict[str, str] = {
    **_BUILTIN_KINDS,
    **{APP_PREFIX + name: kind for name, kind in _APP_KINDS.items()},
    **_ENGINE_KINDS,
}

SHELL_TOOLS = frozenset(name for name, kind in TOOL_KINDS.items() if kind == BY_COMMAND)
CONNECTOR_PREFIXES = ("ext_", "extl_")  # connectors.py REMOTE_SERVER_PREFIX / LOCAL_SERVER_PREFIX
# A connector tool that pays or moves money is payments too (whole name parts only).
_PAY_PART = re.compile(r"(?:^|[_\-.])(?:pay|payment|payments|purchase|checkout|buy|refund|transfer|send_money|charge)(?:$|[_\-.])", re.I)


# ── Paths (file tools, and paths inside commands) ────────────────────────────────────────────────

def _safety():
    from jarvis_voice import safety

    return safety


def _in_memory(path: str, memory_dir: str) -> bool:
    if not memory_dir or not path:
        return False
    try:
        target = os.path.normcase(os.path.abspath(path))
        root = os.path.normcase(os.path.abspath(memory_dir)).rstrip("\\/")
    except (TypeError, ValueError):
        return False
    return target == root or target.startswith(root + os.sep)


def _path_kinds(raw: Any, memory_dir: str, cwd: str, *, writing: bool) -> set[str]:
    """What one file path is: secret (credentials), private (files_confidential), memory, or nothing special."""
    safety = _safety()
    if not raw:
        return set()
    out: set[str] = set()
    paths = {safety._file_path(raw, cwd), safety._file_path(raw, cwd, real=True)}
    for path in filter(None, paths):
        if safety._is_secret_file(path):
            out.add(CREDENTIALS)
        if safety._FACE_PRINTS.search(path) or safety._jarvis_data_file(path, memory_dir, writing):
            out.add(FILES_CONFIDENTIAL)
    return out


def _file_kinds(kind: str, name: str, args: Mapping[str, Any], memory_dir: str, cwd: str) -> set[str]:
    safety = _safety()
    raw = args.get("file_path") or args.get("path") or args.get("notebook_path") or ""
    writing = kind == BY_PATH_WRITE
    target = os.path.join(cwd, str(raw)) if raw and cwd and not os.path.isabs(str(raw)) else str(raw or "")
    found = _path_kinds(raw, memory_dir, cwd, writing=writing)
    if kind == BY_SEARCH:
        # Glob's pattern and Grep's glob name files too (`.env*`, `**/id_*`); a key folder searched whole prints keys.
        path = safety._file_path(raw, cwd) if raw else ""
        if name == "Grep" and path and safety._SECRET_DIR.search(path):
            found.add(CREDENTIALS)
        name_filter = str(args.get("glob") or "") if name == "Grep" else str(args.get("pattern") or "")
        if name_filter:
            joined = safety._norm(os.path.join(path, name_filter) if path and not os.path.isabs(name_filter) else name_filter)
            if safety._is_secret_file(joined) or safety._wildcard_secret(joined.rsplit("\\", 1)[-1]):
                found.add(CREDENTIALS)
            if safety._FACE_PRINTS.search(joined + "\\") or safety._jarvis_data_file(joined, memory_dir):
                found.add(FILES_CONFIDENTIAL)
        if name == "Grep" and safety._grep_prints_secrets(args):
            found.add(CREDENTIALS)
        if not raw and not cwd:
            target = ""
    if target and _in_memory(target, memory_dir) and not found:
        return {OWN_MEMORY}
    found.add(CHANGE_FILES if writing else EVERYDAY)
    return found


# ── Shell commands ───────────────────────────────────────────────────────────────────────────────
#
# A command is read in the forms safety.py gives it (the original, lower case, and the normalised one:
# escapes, joined strings, variables and folders expanded). In each form the text inside quotes and
# comments is masked (kept the same length), statements and pipes are split there, and every bracket
# group ({ }, ( ), $( ), backticks) is read as code of its own. A statement is judged by its first word.

PS, BASH, CMD = "ps", "bash", "cmd"

_EXEC_EXT = frozenset({
    "exe", "com", "bat", "cmd", "ps1", "psm1", "vbs", "vbe", "js", "jse", "wsf", "wsh", "hta", "scr", "cpl", "lnk",
    "py", "pyw", "sh", "bash", "zsh", "jar", "pl", "rb", "php", "app", "command", "run", "bin", "appimage", "reg",
})
_INSTALLER_EXT = frozenset({
    "msi", "msix", "msixbundle", "appx", "appxbundle", "msp", "pkg", "dmg", "deb", "rpm", "appimage", "snap",
    "flatpakref", "vsix",
})
_INSTALLER_NAME = re.compile(r"setup|install|uninst|update", re.I)
# A link opened by its scheme (two letters at least: C:\ is a drive). Only these open a page or an app's own
# screen; ms-appinstaller and steam://install install, file: opens a path, any other scheme hands its text to
# whatever program registered it (ms-msdt, search-ms, …): run_command.
_SCHEME = re.compile(r"^([a-z][a-z0-9+.-]{1,40}):", re.I)
_HARMLESS_SCHEMES = frozenset({
    "http", "https", "mailto", "tel", "ms-settings", "ms-clock", "ms-screenclip", "ms-screensketch", "ms-photos",
    "ms-paint", "ms-calculator", "calculator", "ms-windows-store", "ms-todo", "ms-people", "ms-get-started",
    "ms-actioncenter", "ms-availablenetworks", "ms-gamebar", "msnweather", "bingmaps", "microsoft-edge", "spotify",
    "zoommtg", "zoomus", "skype", "whatsapp", "msteams", "slack", "discord", "outlookcal", "outlookmail",
})
_HOME_VAR = re.compile(r"^(?:~|\$\{?home\}?|\$env:(?:userprofile|home|onedrive|public)|\$pwd|\$\{?pwd\}?)(?=[\\/]|$)", re.I)
_REGISTRY_PATH = re.compile(r"^(?:hk(?:lm|cu|cr|u|cc)(?::|\\|$)|hkey_|registry::|microsoft\.powershell\.core\\registry::)", re.I)
_SESSION_DRIVE = re.compile(r"^(?:env|variable|function|alias|cert|wsman):", re.I)
_CODE_DRIVE = re.compile(r"^(?:function|alias):", re.I)  # what a command word means
_NULL_TARGET = re.compile(r"^(?:\$null|nul:?|/dev/null|&\d|\(.*)$", re.I)
_SECRET_NAME = re.compile(r"key|token|secret|passw|pwd|auth|credential|cookie|session|anthropic|openai|openrouter|gemini|groq|jarvis|claude", re.I)
_VERSION_ARGS = frozenset({"--version", "-version", "version", "--help", "-help", "-h", "-?", "/?", "-v", "-V", "--usage"})

# Read-only, showing, listing, opening, media, search, time: the positive list.
_EVERYDAY_WORDS = frozenset({
    # PowerShell (and its aliases)
    "get-childitem", "gci", "dir", "ls", "ll", "la", "get-item", "gi", "get-itemproperty", "gp", "get-itempropertyvalue", "gpv",
    "get-content", "gc", "cat", "type", "get-location", "gl", "pwd", "set-location", "sl", "cd", "chdir", "push-location",
    "pushd", "pop-location", "popd", "test-path", "resolve-path", "rvpa", "split-path", "join-path", "convert-path",
    "get-date", "get-process", "gps", "ps", "get-service", "gsv", "get-command", "gcm", "get-help", "help", "man",
    "get-alias", "gal", "get-member", "gm", "get-host", "where-object", "where", "?", "foreach-object", "foreach", "%",
    "select-object", "select", "sort-object", "sort", "group-object", "group", "measure-object", "measure", "format-table",
    "ft", "format-list", "fl", "format-wide", "fw", "format-custom", "fc", "out-string", "out-host", "oh", "out-null",
    "out-default", "out-gridview", "ogv", "write-output", "echo", "write", "write-host", "write-verbose", "write-warning",
    "write-error", "write-information", "write-debug", "write-progress", "compare-object", "diff", "select-string", "sls",
    "convertto-json", "convertfrom-json", "convertto-csv", "convertfrom-csv", "convertto-html", "convertto-xml",
    "convertfrom-stringdata", "import-csv", "import-clixml", "select-xml", "new-timespan", "start-sleep", "sleep",
    "measure-command", "add-member", "set-variable", "sv", "new-variable", "nv", "get-variable", "gv", "remove-variable",
    "rv", "clear-variable", "clv", "clear-host", "cls", "clear", "read-host", "exit", "return", "break", "continue",
    "throw", "trap", "param", "if", "elseif", "else", "switch", "for", "while", "do", "until", "try", "catch", "finally",
    "function", "filter", "begin", "process", "end", "get-random", "get-unique", "gu", "tee-object", "tee", "get-history",
    "h", "history", "wait-process", "wait-job", "receive-job", "get-job", "remove-job", "stop-job", "start-job", "sajb",
    "start-threadjob", "invoke-command", "icm", "set-clipboard", "scb", "get-filehash", "get-acl", "get-culture",
    "get-uiculture", "get-timezone", "get-computerinfo", "get-ciminstance", "gcim", "get-wmiobject", "gwmi", "get-psdrive",
    "gdr", "test-connection", "test-netconnection", "resolve-dnsname", "get-uptime", "get-winevent", "get-eventlog",
    "add-type", "new-guid", "import-module", "ipmo", "get-module", "gmo", "get-psreadlineoption", "pause", "out-printer",
    "lp", "ping", "tracert", "traceroute", "tracepath", "pathping", "nslookup", "dig", "host", "whois", "netstat", "ss",
    "getmac", "whoami", "id", "groups", "who", "w", "last", "users", "logname", "uname", "uptime", "ver", "vol", "systeminfo",
    "tasklist", "driverquery", "qwinsta", "quser", "query", "tree", "more", "less", "most", "head", "tail", "bat",
    "batcat", "file", "stat", "wc", "du", "df", "free", "nproc", "lscpu", "lsblk", "lsusb", "lspci", "lshw", "lsmod",
    "dmidecode", "inxi", "neofetch", "fastfetch", "screenfetch", "top", "htop", "btop", "atop", "iotop", "pgrep",
    "pidof", "pstree", "lsof", "vmstat", "iostat", "mpstat", "sar", "watch", "cal", "ncal", "date", "time", "printf",
    "true", "false", "test", "[", "[[", "which", "whereis", "where.exe", "command", "hash", "alias", "jobs", "locate",
    "mlocate", "plocate", "grep", "egrep", "fgrep", "rg", "ag", "ack", "findstr", "uniq", "cut", "tr", "paste", "join",
    "comm", "cmp", "colordiff", "column", "fold", "fmt", "nl", "rev", "tac", "od", "xxd", "hexdump", "strings", "md5sum",
    "sha1sum", "sha256sum", "sha512sum", "shasum", "cksum", "b2sum", "md5", "base64", "base32", "jq", "yq", "xq",
    "realpath", "readlink", "basename", "dirname", "pathchk", "seq", "expr", "bc", "dc", "factor", "numfmt", "shuf",
    "yes", "tput", "stty", "tty", "read", "wait", "clear", "reset", "journalctl", "dmesg", "getconf", "locale",
    "localectl", "loginctl", "lsb_release", "sw_vers", "system_profiler", "ioreg", "say", "espeak", "espeak-ng",
    "spd-say", "notify-send", "osd_cat", "playerctl", "pactl", "amixer", "wpctl", "pamixer", "mpc", "mpv", "vlc",
    "cvlc", "ffplay", "mplayer", "aplay", "paplay", "afplay", "wmplayer", "spotify", "explorer", "notepad", "notepad++",
    "code", "code-insiders", "cursor", "subl", "gedit", "kate", "mousepad", "xed", "pluma", "calc", "calculator",
    "gnome-calculator", "kcalc", "mspaint", "snippingtool", "chrome", "msedge", "firefox", "brave", "opera", "vivaldi",
    "google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "winword", "excel", "powerpnt", "onenote",
    "teams", "slack", "discord", "zoom", "obsidian", "evince", "okular", "eog", "gwenview", "feh", "display",
    "nautilus", "dolphin", "thunar", "nemo", "pcmanfm", "control", "taskmgr", "resmon", "perfmon", "msinfo32",
    "dxdiag", "winver", "charmap", "magnify", "osk", "narrator", "gnome-system-monitor", "ksysguard",
    "get-startapps", "get-appxpackage", "get-package", "get-installedmodule",
    "get-printer", "get-pnpdevice", "get-counter", "get-volume", "get-disk", "get-partition", "get-physicaldisk",
    "get-netadapter", "get-netipaddress", "get-netipconfiguration", "get-netconnectionprofile", "get-nettcpconnection",
    "get-dnsclientserveraddress", "get-hotfix", "get-localuser", "get-localgroup", "get-localgroupmember",
    "get-scheduledtask", "get-mpcomputerstatus", "get-executionpolicy", "get-psprovider", "get-tpm", "get-wmiobject",
    "info", "tldr", "apropos", "whatis", "xdg-mime", "lsattr", "getfacl", "finger", "nvidia-smi", "sensors", "acpi",
    "upower", "unalias", "set-strictmode", "local", "declare", "typeset", "readonly", "let",
    "shift", "getopts", "set", "unset", "cd..", "brightnessctl", "xbacklight", "light", "fi", "done", "esac",
})

# Words that are their kind whatever their arguments say.
_FIXED_WORDS: dict[str, tuple[str, ...]] = {
    # Deleting
    "remove-item": (DELETE_FILES,), "ri": (DELETE_FILES,), "rm": (DELETE_FILES,), "del": (DELETE_FILES,),
    "erase": (DELETE_FILES,), "rd": (DELETE_FILES,), "rmdir": (DELETE_FILES,), "unlink": (DELETE_FILES,),
    "shred": (DELETE_FILES,), "srm": (DELETE_FILES,), "wipe": (DELETE_FILES,), "trash": (DELETE_FILES,),
    "trash-put": (DELETE_FILES,), "trash-rm": (DELETE_FILES,), "trash-empty": (DELETE_FILES,), "rmtrash": (DELETE_FILES,),
    "clear-recyclebin": (DELETE_FILES,), "clear-content": (DELETE_FILES,), "clc": (DELETE_FILES,),
    "sdelete": (DELETE_FILES,), "sdelete64": (DELETE_FILES,), "rimraf": (DELETE_FILES,), "cleanmgr": (DELETE_FILES,),
    "clear-item": (DELETE_FILES,), "cli": (DELETE_FILES,),
    # Changing files
    "set-content": (CHANGE_FILES,), "add-content": (CHANGE_FILES,), "ac": (CHANGE_FILES,),
    "out-file": (CHANGE_FILES,), "new-item": (CHANGE_FILES,), "ni": (CHANGE_FILES,), "mkdir": (CHANGE_FILES,),
    "md": (CHANGE_FILES,), "touch": (CHANGE_FILES,), "copy-item": (CHANGE_FILES,), "cp": (CHANGE_FILES,),
    "cpi": (CHANGE_FILES,), "copy": (CHANGE_FILES,), "xcopy": (CHANGE_FILES,), "move-item": (CHANGE_FILES,),
    "mv": (CHANGE_FILES,), "mi": (CHANGE_FILES,), "move": (CHANGE_FILES,), "rename-item": (CHANGE_FILES,),
    "rni": (CHANGE_FILES,), "ren": (CHANGE_FILES,), "rename": (CHANGE_FILES,), "expand-archive": (CHANGE_FILES,),
    "compress-archive": (CHANGE_FILES,), "unzip": (CHANGE_FILES,), "zip": (CHANGE_FILES,), "gzip": (CHANGE_FILES,),
    "gunzip": (CHANGE_FILES,), "bzip2": (CHANGE_FILES,), "xz": (CHANGE_FILES,), "unrar": (CHANGE_FILES,),
    "ln": (CHANGE_FILES,), "mklink": (CHANGE_FILES,), "export-csv": (CHANGE_FILES,), "export-clixml": (CHANGE_FILES,),
    "patch": (CHANGE_FILES,), "dos2unix": (CHANGE_FILES,), "unix2dos": (CHANGE_FILES,), "attrib": (CHANGE_FILES,),
    "start-transcript": (CHANGE_FILES,), "install": (CHANGE_FILES,), "rsync-local": (CHANGE_FILES,),
    "start-bitstransfer": (CHANGE_FILES,), "bitsadmin": (CHANGE_FILES, RUN_COMMAND), "mktemp": (CHANGE_FILES,),
    "set-itemproperty-file": (CHANGE_FILES,), "split": (CHANGE_FILES,), "csplit": (CHANGE_FILES,),
    # Reading secrets
    "cmdkey": (CREDENTIALS,), "vaultcmd": (CREDENTIALS,), "secret-tool": (CREDENTIALS,), "pass": (CREDENTIALS,),
    "gopass": (CREDENTIALS,), "op": (CREDENTIALS,), "bw": (CREDENTIALS,), "lpass": (CREDENTIALS,),
    "keepassxc-cli": (CREDENTIALS,), "ssh-add": (CREDENTIALS,), "ssh-keygen": (CREDENTIALS,), "security": (CREDENTIALS,),
    "pbpaste": (CREDENTIALS,), "wl-paste": (CREDENTIALS,), "get-clipboard": (CREDENTIALS,), "gcb": (CREDENTIALS,),
    "mimikatz": (CREDENTIALS, RUN_COMMAND), "convertfrom-securestring": (CREDENTIALS,), "keyring": (CREDENTIALS,),
    "kinit": (CREDENTIALS,), "klist": (CREDENTIALS,), "printenv": (CREDENTIALS,), "export-pfxcertificate": (CREDENTIALS,),
    "get-bitlockervolume": (CREDENTIALS,), "manage-bde": (PRIVILEGED_COMMAND, CREDENTIALS),
    "git-credential-manager": (CREDENTIALS,), "credwiz": (CREDENTIALS,),
    # Another machine or device
    "ssh": (REMOTE_CONTROL,), "scp": (REMOTE_CONTROL,), "sftp": (REMOTE_CONTROL,), "mstsc": (REMOTE_CONTROL,),
    "psexec": (REMOTE_CONTROL, PRIVILEGED_COMMAND), "psexec64": (REMOTE_CONTROL, PRIVILEGED_COMMAND),
    "enter-pssession": (REMOTE_CONTROL,), "new-pssession": (REMOTE_CONTROL,), "etsn": (REMOTE_CONTROL,),
    "nsn": (REMOTE_CONTROL,), "telnet": (REMOTE_CONTROL,), "adb": (REMOTE_CONTROL,), "scrcpy": (REMOTE_CONTROL,),
    "vncviewer": (REMOTE_CONTROL,), "xfreerdp": (REMOTE_CONTROL,), "rdesktop": (REMOTE_CONTROL,), "mosh": (REMOTE_CONTROL,),
    "winrs": (REMOTE_CONTROL,),
    # Accounts, rights and the machine itself
    "set-executionpolicy": (PRIVILEGED_COMMAND,), "bcdedit": (PRIVILEGED_COMMAND,), "bcdboot": (PRIVILEGED_COMMAND,),
    "reagentc": (PRIVILEGED_COMMAND,), "diskpart": (PRIVILEGED_COMMAND, DELETE_FILES),
    "format": (PRIVILEGED_COMMAND, DELETE_FILES), "format-volume": (PRIVILEGED_COMMAND, DELETE_FILES),
    "clear-disk": (PRIVILEGED_COMMAND, DELETE_FILES), "initialize-disk": (PRIVILEGED_COMMAND, DELETE_FILES),
    "remove-partition": (PRIVILEGED_COMMAND, DELETE_FILES), "new-partition": (PRIVILEGED_COMMAND,),
    "resize-partition": (PRIVILEGED_COMMAND,), "set-partition": (PRIVILEGED_COMMAND,), "set-disk": (PRIVILEGED_COMMAND,),
    "fdisk": (PRIVILEGED_COMMAND, DELETE_FILES), "sfdisk": (PRIVILEGED_COMMAND, DELETE_FILES),
    "gdisk": (PRIVILEGED_COMMAND, DELETE_FILES), "parted": (PRIVILEGED_COMMAND, DELETE_FILES),
    "wipefs": (PRIVILEGED_COMMAND, DELETE_FILES), "takeown": (PRIVILEGED_COMMAND,), "set-acl": (PRIVILEGED_COMMAND,),
    "chown": (PRIVILEGED_COMMAND,), "chgrp": (PRIVILEGED_COMMAND,), "chattr": (PRIVILEGED_COMMAND,),
    "setfacl": (PRIVILEGED_COMMAND,), "setcap": (PRIVILEGED_COMMAND,), "useradd": (PRIVILEGED_COMMAND,),
    "userdel": (PRIVILEGED_COMMAND,), "usermod": (PRIVILEGED_COMMAND,), "adduser": (PRIVILEGED_COMMAND,),
    "deluser": (PRIVILEGED_COMMAND,), "groupadd": (PRIVILEGED_COMMAND,), "groupdel": (PRIVILEGED_COMMAND,),
    "groupmod": (PRIVILEGED_COMMAND,), "gpasswd": (PRIVILEGED_COMMAND,), "passwd": (PRIVILEGED_COMMAND,),
    "chpasswd": (PRIVILEGED_COMMAND,), "chage": (PRIVILEGED_COMMAND,), "visudo": (PRIVILEGED_COMMAND,),
    "vipw": (PRIVILEGED_COMMAND,), "enable-psremoting": (PRIVILEGED_COMMAND,), "disable-psremoting": (PRIVILEGED_COMMAND,),
    "set-pssessionconfiguration": (PRIVILEGED_COMMAND,), "register-pssessionconfiguration": (PRIVILEGED_COMMAND,),
    "winrm": (PRIVILEGED_COMMAND,), "clear-eventlog": (PRIVILEGED_COMMAND,), "remove-eventlog": (PRIVILEGED_COMMAND,),
    "limit-eventlog": (PRIVILEGED_COMMAND,), "secedit": (PRIVILEGED_COMMAND,), "modprobe": (PRIVILEGED_COMMAND,),
    "insmod": (PRIVILEGED_COMMAND,), "rmmod": (PRIVILEGED_COMMAND,), "kextload": (PRIVILEGED_COMMAND,),
    "csrutil": (PRIVILEGED_COMMAND,), "nvram": (PRIVILEGED_COMMAND,), "mkfs": (PRIVILEGED_COMMAND, DELETE_FILES),
    "rename-computer": (SYSTEM_SETTINGS,), "add-computer": (PRIVILEGED_COMMAND,), "remove-computer": (PRIVILEGED_COMMAND,),
    "stop-computer": (SYSTEM_SETTINGS,), "restart-computer": (SYSTEM_SETTINGS,), "shutdown": (SYSTEM_SETTINGS,),
    "logoff": (SYSTEM_SETTINGS,), "reboot": (SYSTEM_SETTINGS,), "poweroff": (SYSTEM_SETTINGS,), "halt": (SYSTEM_SETTINGS,),
    "init": (SYSTEM_SETTINGS,), "tsdiscon": (SYSTEM_SETTINGS,), "gnome-session-quit": (SYSTEM_SETTINGS,),
    "setx": (SYSTEM_SETTINGS,), "gpupdate": (SYSTEM_SETTINGS,), "tzutil-set": (SYSTEM_SETTINGS,),
    "set-timezone": (SYSTEM_SETTINGS,), "set-date": (SYSTEM_SETTINGS,), "set-culture": (SYSTEM_SETTINGS,),
    "set-winsystemlocale": (SYSTEM_SETTINGS,), "set-winuserlanguagelist": (SYSTEM_SETTINGS,),
    "set-winhomelocation": (SYSTEM_SETTINGS,), "set-winuilanguageoverride": (SYSTEM_SETTINGS,),
    "set-service": (SYSTEM_SETTINGS,), "stop-service": (SYSTEM_SETTINGS,), "start-service": (SYSTEM_SETTINGS,),
    "restart-service": (SYSTEM_SETTINGS,), "suspend-service": (SYSTEM_SETTINGS,), "resume-service": (SYSTEM_SETTINGS,),
    "new-service": (SYSTEM_SETTINGS,), "remove-service": (SYSTEM_SETTINGS,), "set-mppreference": (SYSTEM_SETTINGS,),
    "add-mppreference": (SYSTEM_SETTINGS,), "remove-mppreference": (SYSTEM_SETTINGS,),
    "disable-computerrestore": (SYSTEM_SETTINGS,), "enable-computerrestore": (SYSTEM_SETTINGS,),
    "checkpoint-computer": (SYSTEM_SETTINGS,), "mount-diskimage": (SYSTEM_SETTINGS,), "dismount-diskimage": (SYSTEM_SETTINGS,),
    "optimize-volume": (SYSTEM_SETTINGS,), "repair-volume": (SYSTEM_SETTINGS,), "defrag": (SYSTEM_SETTINGS,),
    "register-scheduledtask": (SYSTEM_SETTINGS,), "set-scheduledtask": (SYSTEM_SETTINGS,),
    "unregister-scheduledtask": (SYSTEM_SETTINGS,), "enable-scheduledtask": (SYSTEM_SETTINGS,),
    "disable-scheduledtask": (SYSTEM_SETTINGS,), "start-scheduledtask": (SYSTEM_SETTINGS,), "at": (SYSTEM_SETTINGS,),
    "set-displayresolution": (SYSTEM_SETTINGS,), "update-alternatives": (SYSTEM_SETTINGS,),
    "kwriteconfig5": (SYSTEM_SETTINGS,), "kwriteconfig6": (SYSTEM_SETTINGS,), "umount": (SYSTEM_SETTINGS,),
    "swapoff": (SYSTEM_SETTINGS,), "swapon": (SYSTEM_SETTINGS,), "set-proxy": (SYSTEM_SETTINGS,),
    "set-netconnectionprofile": (SYSTEM_SETTINGS,), "rename-netadapter": (SYSTEM_SETTINGS,),
    "new-netroute": (SYSTEM_SETTINGS,), "remove-netroute": (SYSTEM_SETTINGS,), "set-netroute": (SYSTEM_SETTINGS,),
    "new-netipaddress": (SYSTEM_SETTINGS,), "remove-netipaddress": (SYSTEM_SETTINGS,), "set-netipaddress": (SYSTEM_SETTINGS,),
    "set-netipinterface": (SYSTEM_SETTINGS,), "new-netfirewallrule": (SYSTEM_SETTINGS,),
    "remove-netfirewallrule": (SYSTEM_SETTINGS,), "enable-netfirewallrule": (SYSTEM_SETTINGS,),
    "disable-netfirewallrule": (SYSTEM_SETTINGS,), "copy-netfirewallrule": (SYSTEM_SETTINGS,),
    "lockdown": (SYSTEM_SETTINGS,),
    # Installing and removing software
    "msiexec": (INSTALL_SOFTWARE,), "installer": (INSTALL_SOFTWARE,), "add-appxpackage": (INSTALL_SOFTWARE,),
    "remove-appxpackage": (INSTALL_SOFTWARE,), "add-appxprovisionedpackage": (INSTALL_SOFTWARE,),
    "remove-appxprovisionedpackage": (INSTALL_SOFTWARE,), "install-package": (INSTALL_SOFTWARE,),
    "uninstall-package": (INSTALL_SOFTWARE,), "install-module": (INSTALL_SOFTWARE,), "uninstall-module": (INSTALL_SOFTWARE,),
    "update-module": (INSTALL_SOFTWARE,), "install-script": (INSTALL_SOFTWARE,), "uninstall-script": (INSTALL_SOFTWARE,),
    "install-psresource": (INSTALL_SOFTWARE,), "uninstall-psresource": (INSTALL_SOFTWARE,),
    "install-packageprovider": (INSTALL_SOFTWARE,), "register-psrepository": (INSTALL_SOFTWARE,),
    "register-packagesource": (INSTALL_SOFTWARE,), "install-windowsfeature": (INSTALL_SOFTWARE,),
    "uninstall-windowsfeature": (INSTALL_SOFTWARE,), "enable-windowsoptionalfeature": (INSTALL_SOFTWARE,),
    "disable-windowsoptionalfeature": (INSTALL_SOFTWARE,), "add-windowscapability": (INSTALL_SOFTWARE,),
    "remove-windowscapability": (INSTALL_SOFTWARE,), "add-windowspackage": (INSTALL_SOFTWARE,),
    "remove-windowspackage": (INSTALL_SOFTWARE,), "install-windowsupdate": (INSTALL_SOFTWARE,),
    "apt-key": (INSTALL_SOFTWARE,), "add-apt-repository": (INSTALL_SOFTWARE,), "npx": (INSTALL_SOFTWARE, RUN_COMMAND),
    "pnpx": (INSTALL_SOFTWARE, RUN_COMMAND), "bunx": (INSTALL_SOFTWARE, RUN_COMMAND), "uvx": (INSTALL_SOFTWARE, RUN_COMMAND),
    "pipx": (INSTALL_SOFTWARE,), "update-help": (INSTALL_SOFTWARE,),
}

# Package managers: these sub-commands only read; anything else installs, removes or changes software.
_PACKAGE_READS: dict[str, frozenset[str]] = {
    "winget": frozenset({"list", "ls", "search", "find", "show", "view", "source", "--info", "features", "hash", "validate", "export"}),
    "choco": frozenset({"list", "search", "find", "info", "outdated", "config", "source", "feature"}),
    "chocolatey": frozenset({"list", "search", "find", "info", "outdated"}),
    "scoop": frozenset({"list", "search", "info", "status", "home", "which", "prefix", "cat", "checkup", "bucket"}),
    "apt": frozenset({"list", "search", "show", "showsrc", "policy", "depends", "rdepends", "changelog"}),
    "apt-get": frozenset({"check", "changelog", "source", "download"}),
    "apt-cache": frozenset({"*"}),
    "aptitude": frozenset({"search", "show", "why", "why-not"}),
    "dnf": frozenset({"list", "search", "info", "provides", "repoquery", "history", "repolist", "check-update", "deplist"}),
    "yum": frozenset({"list", "search", "info", "provides", "history", "repolist", "check-update", "deplist"}),
    "zypper": frozenset({"search", "se", "info", "if", "list-updates", "lu", "packages", "pa", "repos", "lr"}),
    "brew": frozenset({"list", "ls", "search", "info", "outdated", "doctor", "config", "deps", "uses", "leaves", "home", "desc", "--prefix", "--cellar", "--cache"}),
    "snap": frozenset({"list", "find", "info", "connections", "services", "changes", "version"}),
    "flatpak": frozenset({"list", "search", "info", "remotes", "remote-ls", "history", "ps"}),
    "pip": frozenset({"list", "show", "freeze", "check", "search", "debug", "help", "config", "inspect", "index", "cache"}),
    "pip3": frozenset({"list", "show", "freeze", "check", "search", "debug", "help", "config", "inspect", "index", "cache"}),
    "npm": frozenset({"ls", "list", "ll", "la", "view", "v", "info", "show", "outdated", "search", "s", "find", "help", "config", "get", "prefix", "root", "bin", "why", "explain", "doctor", "audit", "fund", "docs", "repo", "whoami", "ping", "query"}),
    "pnpm": frozenset({"ls", "list", "outdated", "why", "view", "info", "help", "root", "bin", "audit", "store", "config"}),
    "yarn": frozenset({"list", "info", "outdated", "why", "help", "config", "bin", "audit", "licenses"}),
    "bun": frozenset({"pm", "outdated", "help"}),
    "gem": frozenset({"list", "search", "info", "query", "spec", "contents", "environment", "help", "which", "outdated", "dependency"}),
    "conda": frozenset({"list", "info", "search", "config", "env", "doctor", "activate", "deactivate"}),
    "mamba": frozenset({"list", "info", "search", "config", "env", "activate", "deactivate"}),
    "micromamba": frozenset({"list", "info", "search", "config", "env", "activate", "deactivate"}),
    "poetry": frozenset({"show", "check", "env", "config", "about", "search", "version", "export"}),
    "composer": frozenset({"show", "info", "search", "outdated", "licenses", "depends", "why", "prohibits", "diagnose", "validate"}),
    "cargo": frozenset({"search", "tree", "metadata", "pkgid", "locate-project", "read-manifest", "verify-project", "help", "info"}),
    "go": frozenset({"version", "env", "list", "doc", "help", "vet"}),
    "dotnet": frozenset({"--info", "--list-sdks", "--list-runtimes", "list", "help", "sdk"}),
    "rustup": frozenset({"show", "which", "help", "check", "doc"}),
    "nvm": frozenset({"ls", "list", "current", "version", "which", "ls-remote", "alias"}),
    "fnm": frozenset({"ls", "list", "current", "ls-remote", "env"}),
    "pyenv": frozenset({"versions", "version", "which", "whence", "commands", "root", "prefix", "help"}),
    "volta": frozenset({"list", "which", "help"}),
    "asdf": frozenset({"list", "current", "where", "which", "help", "info"}),
    "uv": frozenset({"tree", "help", "version", "self", "cache"}),
    "pacman": frozenset(),
    "dpkg": frozenset(),
    "rpm": frozenset(),
    "port": frozenset({"list", "search", "info", "installed", "outdated", "contents", "deps", "variants"}),
    "pkg": frozenset({"info", "search", "query", "audit", "version", "which", "stats"}),
    "apk": frozenset({"info", "search", "list", "policy", "stats", "dot"}),
    "emerge": frozenset({"--search", "-s", "--info"}),
    "nix-env": frozenset({"-q", "--query"}),
    "sdkmanager": frozenset({"--list"}),
    "code": frozenset(),  # handled by _editor
}
# Package-manager sub-commands that run a program rather than install one.
_PACKAGE_RUNS = frozenset({"run", "run-script", "test", "t", "start", "stop", "restart", "exec", "x", "dlx", "create", "init", "build", "serve", "dev", "bench", "fmt", "clippy", "check", "doc", "publish", "pack", "compile", "watch", "shell"})


@dataclass
class _Budget:
    segments: int = 0
    chars: int = 0


PS_SINGLE_QUOTES = "'‘’‚‛"  # PowerShell reads the typographic quotes as quotes too
PS_DOUBLE_QUOTES = "\"“”„"
_QUOTES = {PS: (PS_SINGLE_QUOTES, PS_DOUBLE_QUOTES), BASH: ("'", "\""), CMD: ("", "\"")}
# A PowerShell here-string: @' or @" with nothing after it on its line, closed by '@ / "@ at the start of a
# line. Blanks before the closer are accepted (PowerShell wants none): closing early only reads more as code.
_HERE_OPEN = re.compile(r"[ \t]*\r?\n")
_HERE_CLOSE = {
    PS_SINGLE_QUOTES: re.compile(r"\n[ \t]*[" + PS_SINGLE_QUOTES + r"]@"),
    PS_DOUBLE_QUOTES: re.compile(r"\n[ \t]*[" + PS_DOUBLE_QUOTES + r"]@"),
}
# Where a `#` starts a comment: PowerShell after a blank or an opening token; Bash only at the start of a
# word (after a blank or a metacharacter: `${#PATH}` and `a#b` are not comments).
_COMMENT_AFTER = {PS: " \t\r\n;|&({", BASH: " \t\r\n;|&()<>"}


def _mask(text: str, mode: str) -> tuple[str, list[tuple[int, int, str]]]:
    """Text with quoted strings and comments masked (same length), and the double-quoted spans.

    Quotes stay; what is inside them becomes "_" so no separator, bracket or word there counts.
    Returns the masked text and the double-quoted strings (start, end, content) where `$( )` still runs.
    """
    out = list(text)
    dq: list[tuple[int, int, str]] = []
    singles, doubles = _QUOTES.get(mode, _QUOTES[BASH])
    escape = "`" if mode == PS else "\\" if mode == BASH else "^"
    i, n = 0, len(text)
    line_start = True

    def blank(start: int, end: int, fill: str) -> None:
        # Inside a string a line break is text too (a multi-line string is not several statements).
        for k in range(start, end):
            if fill == "_" or out[k] not in "\r\n":
                out[k] = fill

    while i < n:
        ch = text[i]
        if ch == escape and i + 1 < n:
            if text[i + 1] not in "\r\n":
                out[i + 1] = "_"
            i += 2
            line_start = False
            continue
        if mode == PS and ch == "@" and i + 1 < n and (text[i + 1] in singles or text[i + 1] in doubles):
            opened = _HERE_OPEN.match(text, i + 2)
            if opened:
                double = text[i + 1] in doubles
                body = opened.end()
                closed = _HERE_CLOSE[doubles if double else singles].search(text, body - 1)
                end, resume = (max(closed.start(), body), closed.end()) if closed else (n, n)
                if double:
                    dq.append((body, end, text[body:end]))
                blank(i + 2, resume - 2 if closed else n, "_")  # @'…'@ is one word, its line breaks too
                i = resume
                line_start = False
                continue
        if ch in singles or ch in doubles:
            double = ch in doubles
            closing = doubles if double else singles
            # Bash's $'…': a backslash escapes the next character, the quote too.
            ansi_c = mode == BASH and ch == "'" and i > 0 and out[i - 1] == "$"
            j = i + 1
            while j < n:
                if text[j] in closing:
                    if mode == PS and j + 1 < n and text[j + 1] in closing:
                        j += 2  # '' (or "") inside a PowerShell string is one quote
                        continue
                    break
                if j + 1 < n and ((text[j] == escape and double and mode != CMD) or (ansi_c and text[j] == "\\")):
                    j += 2
                    continue
                j += 1
            end = min(j, n)
            if double and mode != CMD:
                dq.append((i + 1, end, text[i + 1:end]))
            blank(i + 1, end, "_")
            i = end + 1
            line_start = False
            continue
        if mode == PS and ch == "<" and text.startswith("<#", i):
            end = text.find("#>", i + 2)
            end = n if end < 0 else end + 2
            blank(i, end, " ")
            i = end
            continue
        if ch == "#" and mode != CMD and (i == 0 or text[i - 1] in _COMMENT_AFTER[mode]):
            end = text.find("\n", i)
            end = n if end < 0 else end
            for k in range(i, end):
                out[k] = " "
            i = end
            continue
        if mode == CMD and line_start and (text.startswith("rem ", i) or text.startswith("::", i)):
            end = text.find("\n", i)
            end = n if end < 0 else end
            for k in range(i, end):
                out[k] = " "
            i = end
            continue
        if ch == "\n":
            line_start = True
        elif ch not in " \t":
            line_start = False
        i += 1
    return "".join(out), dq


def _scan(masked: str, mode: str) -> tuple[list[tuple[int, int]], list[tuple[int, int]]]:
    """Top-level statements / pipe parts (spans) and the bracket groups inside them (inner spans)."""
    segments: list[tuple[int, int]] = []
    groups: list[tuple[int, int]] = []
    depth = 0
    opened = 0
    closer: list[str] = []
    start = 0
    i, n = 0, len(masked)
    in_tick = -1
    while i < n:
        ch = masked[i]
        if mode == BASH and ch == "`" and depth == 0:
            if in_tick < 0:
                in_tick = i
            else:
                groups.append((in_tick + 1, i))
                in_tick = -1
            i += 1
            continue
        if in_tick >= 0:
            i += 1
            continue
        if ch in "({":
            if ch == "{" and i > 0 and masked[i - 1] == "$":
                if mode == BASH:
                    # ${x:-$(cmd)}: a variable, but a $( ) or `…` inside it runs.
                    end = _brace_end(masked, i)
                    if depth == 0:
                        groups.extend(_bash_substitutions(masked, i + 1, end))
                    i = end + 1
                    continue
                # ${name}: a variable, not code.
                end = masked.find("}", i)
                i = n if end < 0 else end + 1
                continue
            if ch == "{" and mode == BASH and i + 1 < n and masked[i + 1] not in " \t\r\n":
                # {a,b}: brace expansion, not a group.
                i += 1
                continue
            if depth == 0:
                opened = i + 1
            depth += 1
            closer.append(")" if ch == "(" else "}")
            i += 1
            continue
        if ch in ")}":
            if depth and closer[-1] == ch:
                closer.pop()
                depth -= 1
                if depth == 0:
                    groups.append((opened, i))
            i += 1
            continue
        if depth == 0:
            sep = 0
            if ch in ";\n\r|":
                sep = 2 if masked.startswith("||", i) else 1
            elif ch == "&":
                if masked.startswith("&&", i):
                    sep = 2
                elif mode != PS and not (i > 0 and masked[i - 1] in "<>") and not (i + 1 < n and masked[i + 1] == ">"):
                    sep = 1
                elif mode == PS and _ps_background(masked, start, i):
                    sep = 1  # PowerShell 7: `A & B` runs A as a job, then B
            if sep:
                segments.append((start, i))
                i += sep
                start = i
                continue
        i += 1
    if in_tick >= 0:
        groups.append((in_tick + 1, n))
    if depth:
        groups.append((opened, n))
    segments.append((start, n))
    return segments, groups


def _brace_end(masked: str, opened: int) -> int:
    """Where the `{` at `opened` closes (nested braces counted), or the end of the text."""
    depth, j, n = 0, opened, len(masked)
    while j < n:
        if masked[j] == "{":
            depth += 1
        elif masked[j] == "}":
            depth -= 1
            if depth == 0:
                return j
        j += 1
    return n


def _bash_substitutions(masked: str, start: int, end: int) -> list[tuple[int, int]]:
    """The $( … ) and `…` spans between start and end (each read once: one inside another is read with it)."""
    spans: list[tuple[int, int]] = []
    i = start
    while i < end:
        if masked.startswith("$(", i):
            depth, j = 0, i + 1
            while j < end:
                if masked[j] == "(":
                    depth += 1
                elif masked[j] == ")":
                    depth -= 1
                    if depth == 0:
                        break
                j += 1
            spans.append((i + 2, min(j, end)))
            i = j + 1
            continue
        if masked[i] == "`":
            close = masked.find("`", i + 1, end)
            close = end if close < 0 else close
            spans.append((i + 1, close))
            i = close + 1
            continue
        i += 1
    return spans


# Before these, a PowerShell `&` is the call operator (`$x = & cmd`, `(& cmd)`, `| & cmd`), not a separator.
_PS_CALL_BEFORE = frozenset("=({|,;!")
_PS_CALL_WORDS = ("return", "throw", "exit", "-not", "-and", "-or", "-xor")


def _ps_background(masked: str, start: int, at: int) -> bool:
    """Is the PowerShell `&` at `at` a separator (PowerShell 7's background operator)?"""
    j = at - 1
    while j >= start and masked[j] in " \t":
        j -= 1
    if j < start or masked[j] in _PS_CALL_BEFORE or masked[j] in "<>":
        return False
    word_start = j
    while word_start > start and j - word_start < 8 and not masked[word_start - 1].isspace():
        word_start -= 1
    return masked[word_start:j + 1].lower() not in _PS_CALL_WORDS


_TOKEN = re.compile(r"\S+")
# Keywords that run the command written right after them (the command is judged, the keyword skipped).
_LEADING_WORDS = {
    PS: frozenset({"return", "throw", "exit"}),
    BASH: frozenset({"if", "then", "elif", "else", "while", "until", "do", "coproc"}),
}
_CASE_PATTERN = re.compile(r"^[^()\s]*\)$")  # Bash `pattern)` in a case: the command follows it
_ASSIGN_TOKEN = re.compile(r"^(?:\$?[\w.:-]+|\$\{[^}]*\})(?:\[[^\]]*\])?(?:\+|-|\*|/|%|\?\?)?=(?!=)")
_REDIRECT = re.compile(r"(?<![<>\w-])(?:\d|\*)?(>>?)(?![&>])\s*(\S*)")
# A redirect written as its own word (`>`, `2>>`, `<`) or glued to its file (`>out.txt`, `2>$null`, `2>&1`).
_REDIRECT_WORD = re.compile(r"^(?:\d|\*|&)?(?:>>?|<)(?:&\d)?(\S*)$")


def _unquote(word: str) -> str:
    word = word.strip()
    while len(word) >= 2 and (
            (word[0] in PS_SINGLE_QUOTES and word[-1] in PS_SINGLE_QUOTES)
            or (word[0] in PS_DOUBLE_QUOTES and word[-1] in PS_DOUBLE_QUOTES)):
        word = word[1:-1].strip()
    return word


def _leaf(word: str) -> tuple[str, str, bool]:
    """A command word as (bare name, extension, written with a folder)."""
    word = _unquote(word).replace("/", "\\")
    has_path = "\\" in word or word.startswith(".")
    leaf = word.rstrip("\\").rsplit("\\", 1)[-1]
    stem, dot, ext = leaf.rpartition(".")
    ext = ext.lower()
    if dot and stem and re.fullmatch(r"[a-z0-9]{1,12}", ext):
        if ext in ("exe", "com"):
            return stem, ext, has_path
        return leaf, ext, has_path
    return leaf, "", has_path


# A program run from here is someone else's download, not an installed command (C:\…\Downloads\ls.exe).
_UNTRUSTED_FOLDER = re.compile(r"\\(?:downloads|temp|tmp|appdata\\local\\temp)\\|^\\tmp\\", re.I)


def _canonical(word: str) -> str:
    """python3.12 → python, pip3.11 → pip, mkfs.ext4 → mkfs."""
    versioned = re.fullmatch(r"(python|pypy|pip|ruby|perl|php|node|lua)[\d.]*", word)
    if versioned:
        return versioned.group(1)
    if word.startswith("mkfs."):
        return "mkfs"
    return word


def _first_word(args: list[str]) -> str:
    for arg in args:
        if not arg.startswith("-"):
            return _unquote(arg)
    return ""


class _Shell:
    """Sorts one shell command into kinds of action."""

    def __init__(self, memory_dir: str = "", cwd: str = "") -> None:
        self.memory_dir = memory_dir
        self.cwd = cwd
        self.budget = _Budget()

    # ── Whole texts ──────────────────────────────────────────────────────────

    def text(self, text: str, mode: str, depth: int = 0) -> set[str]:
        self.budget.chars += len(text)
        if depth > MAX_DEPTH or len(text) > MAX_COMMAND_CHARS or self.budget.chars > MAX_WORK_CHARS:
            return {RUN_COMMAND}
        masked, dq = _mask(text, mode)
        kinds: set[str] = set()
        segments, groups = _scan(masked, mode)
        for start, end in segments:
            kinds |= self.segment(text[start:end], masked[start:end], mode, depth)
        for start, end in groups:
            inner = text[start:end]
            if inner.strip():
                kinds |= self.text(inner, mode, depth + 1)
        for start, _end, content in dq:
            # "…$(command)…" runs the command inside the string (PowerShell and Bash).
            for inner in _subexpressions(content, mode):
                kinds |= self.text(inner, mode, depth + 1)
        if mode == PS:
            kinds |= _method_kinds(masked, text)
        return kinds

    # ── One statement / pipe part ────────────────────────────────────────────

    def segment(self, seg: str, masked: str, mode: str, depth: int, *, opening: bool = False) -> set[str]:
        self.budget.segments += 1
        if self.budget.segments > MAX_SEGMENTS:
            return {RUN_COMMAND}
        kinds = _redirect_kinds(masked)
        # (original word, masked word, where it ends in the statement)
        words = []
        skip_next = False
        for m in _TOKEN.finditer(masked):
            token = m.group(0)
            if skip_next:
                skip_next = False
                continue
            redirect = _REDIRECT_WORD.match(token)
            if redirect:
                skip_next = not redirect.group(1)  # `> file`: the next word is the file
                continue
            words.append((seg[m.start():m.end()], token, m.end()))
        called = False
        leading = _LEADING_WORDS.get(mode, frozenset())
        while words:
            first, first_masked, _end = words[0]
            # The call operator (& 'Remove-Item' x, & $cmd), dot-sourcing (. .\x.ps1), Bash's `!`, cmd's `@`.
            if first in ("&", ".", "!", "@"):
                called = called or first in ("&", ".")
                words = words[1:]
                continue
            if len(first) > 1 and (mode == PS and first[0] == "&" or mode == CMD and first[0] == "@"):
                called = called or first[0] == "&"
                words[0] = (first[1:], first_masked[1:], _end)
                continue
            # Words that run the command after them: `return Remove-Item x`, `if true; then rm x; fi`.
            if first.lower() in leading or (mode == BASH and _CASE_PATTERN.match(first_masked)):
                words = words[1:]
                continue
            # Assignments: X=1 cmd (Bash), $x = cmd (PowerShell), name='x' (a hashtable entry).
            if mode == PS and first.startswith("$") and len(words) > 1 and re.fullmatch(r"(?:\+|-|\*|/|%|\?\?)?=", words[1][0]):
                words = words[2:]
                continue
            match = _ASSIGN_TOKEN.match(first_masked)
            if match:
                value = first[match.end():]
                if mode == PS:
                    # $x=5 / name='x': the value is an expression ($x=&cmd: a call); $x=rm y cannot be written without a space.
                    words = ([(value, first_masked[match.end():], _end)] if value else []) + words[1:]
                    if value and value[0] != "&":
                        break
                    continue
                words = words[1:]
                continue
            break
        if not words:
            if kinds:
                kinds.add(DELETE_FILES)  # only a redirect (`> file`, `: > file`): the file is emptied
            return kinds or {EVERYDAY}
        head, _head_masked, head_end = words[0]
        args = [word for word, _m, _e in words[1:]]
        if not head:
            return kinds | {EVERYDAY}
        if mode == PS and not called and head[0] in "$(@[0123456789+-!{" + PS_SINGLE_QUOTES + PS_DOUBLE_QUOTES:
            return kinds | {EVERYDAY}  # an expression; its brackets and method calls are read on their own
        literal = re.fullmatch(r"\(\s*(['\"])([^'\"]+)\1\s*\)", head) if called else None
        if literal:
            head = literal.group(2)  # & ('Remove-Item') x: the name is a string in brackets
        elif called and head[0] in "$(@{[":
            return kinds | {RUN_COMMAND}  # & $cmd, & (…), & { … }: whatever it holds runs
        if head == ":" and mode == BASH:
            return kinds | ({DELETE_FILES} if kinds else {EVERYDAY})
        glued = re.search(r"[({]", _head_masked[1:]) if mode != CMD and not literal else None
        if glued:
            # if(…), foreach(…){…}, f(){ … }: the brackets are groups read on their own, and the rest of the statement.
            head_end -= len(head) - (glued.start() + 1)
            head = head[:glued.start() + 1]
        name, ext, has_path = _leaf(head)
        word = _canonical(name.lower())
        if re.fullmatch(r"[a-z]:", word):
            return kinds | {EVERYDAY}  # c: (change drive)
        rest = seg[head_end:]
        handled = self.command(word, ext, has_path, head, args, rest, mode, depth, opening)
        return kinds | handled

    def command(
        self, word: str, ext: str, has_path: bool, head: str, args: list[str], rest: str, mode: str, depth: int,
        opening: bool,
    ) -> set[str]:
        clean = [_unquote(a) for a in args]
        low = [a.lower() for a in clean]
        if ext in _INSTALLER_EXT:
            return {INSTALL_SOFTWARE, RUN_COMMAND}
        if ext and ext in _EXEC_EXT and ext not in ("exe", "com"):
            return _run_file(head, ext) if has_path else {RUN_COMMAND}  # x.ps1, x.bat, x.sh run as a program
        known = word in _HANDLERS or word in _FIXED_WORDS or word in _EVERYDAY_WORDS
        if has_path and (not known or _UNTRUSTED_FOLDER.search(_unquote(head).replace("/", "\\").lower())):
            return _run_file(head, ext)  # a program named by its path (a known one, such as /usr/bin/rm, by its name)
        if ext in ("exe", "com") and not known and _INSTALLER_NAME.search(word):
            return {INSTALL_SOFTWARE, RUN_COMMAND}
        handler = _HANDLERS.get(word)
        if handler is not None:
            return handler(self, word, clean, low, rest, mode, depth)
        if word in _FIXED_WORDS:
            return set(_FIXED_WORDS[word]) | self._target_kinds(word, clean)
        if word in _EVERYDAY_WORDS:
            return {EVERYDAY} | self._read_kinds(word, clean, low)
        if mode == PS or "-" in word:
            verb, _, noun = word.partition("-")
            if noun and verb in _READ_VERBS:
                if _SECRET_NOUN.search(noun):
                    return {CREDENTIALS}
                return {EVERYDAY}
        if low and len(low) == 1 and low[0] in {v.lower() for v in _VERSION_ARGS}:
            return {EVERYDAY}
        if opening and not has_path:
            return {EVERYDAY}  # an app opened by its name
        return {RUN_COMMAND}

    def _target_kinds(self, word: str, args: list[str]) -> set[str]:
        """Deleting or changing on the registry is a settings change; on a session drive (env:) nothing."""
        out: set[str] = set()
        paths = [a for a in args if not a.startswith("-")]
        if any(_REGISTRY_PATH.match(p) for p in paths):
            return {SYSTEM_SETTINGS}
        if any(_CODE_DRIVE.match(p) for p in paths):
            return {RUN_COMMAND}  # New-Item alias:ls / function:ls: a later word runs something else
        if paths and all(_SESSION_DRIVE.match(p) for p in paths):
            if any(p.lower().startswith("wsman:") for p in paths):
                return {PRIVILEGED_COMMAND}
            return {EVERYDAY} | ({CREDENTIALS} if any(_secret_env_path(p) for p in paths) else set())
        if word in ("set-content", "sc", "out-file") and any(a in ("", "$null") for a in args):
            out.add(DELETE_FILES)  # emptying a file
        return out

    def _read_kinds(self, word: str, args: list[str], low: list[str]) -> set[str]:
        """Reading words that read secrets: the environment, the clipboard."""
        if word in ("set",) and not args:
            return {CREDENTIALS}  # cmd `set`: every environment variable
        if word in ("declare", "typeset", "export") and (not args or low in (["-p"], ["-x"], ["-px"])):
            return {CREDENTIALS}
        if word in ("set", "declare", "typeset") and args and not any("=" in a for a in args) and any(_SECRET_NAME.search(a) for a in args):
            return {CREDENTIALS}
        if word in ("get-childitem", "gci", "dir", "ls", "get-item", "gi", "get-content", "gc", "cat", "type"):
            paths = [a for a in args if not a.startswith("-")]
            if any(p.lower().rstrip("\\/*") in ("env:", "env") or _secret_env_path(p) for p in paths if p.lower().startswith("env:")):
                return {CREDENTIALS}
        return set()

    # ── Shared pieces for handlers ───────────────────────────────────────────

    def again(self, text: str, mode: str, depth: int) -> set[str]:
        """A command inside this one (cmd /c …, bash -c …, sudo …)."""
        text = text.strip()
        if not text:
            return set()
        return self.text(text, mode, depth + 1)


def _subexpressions(content: str, mode: str) -> list[str]:
    """$( … ) inside a double-quoted string (and `…` in Bash)."""
    out: list[str] = []
    i = content.find("$(")
    while i >= 0:
        depth, j = 0, i + 1
        while j < len(content):
            if content[j] == "(":
                depth += 1
            elif content[j] == ")":
                depth -= 1
                if depth == 0:
                    break
            j += 1
        out.append(content[i + 2:j])
        i = content.find("$(", j)
    if mode == BASH:
        out.extend(re.findall(r"`([^`]*)`", content))
    return out


def _redirect_kinds(masked: str) -> set[str]:
    for match in _REDIRECT.finditer(masked):
        target = match.group(2)
        if target and _NULL_TARGET.match(target):
            continue
        return {CHANGE_FILES}
    return set()


def _secret_env_path(path: str) -> bool:
    low = path.lower()
    if not low.startswith("env:"):
        return False
    name = low[4:].lstrip("\\/")
    return not name or "*" in name or bool(_SECRET_NAME.search(name))


def _run_file(head: str, ext: str) -> set[str]:
    """A program or script named by its path."""
    path = _unquote(head).replace("/", "\\").lower()
    leaf = path.rsplit("\\", 1)[-1]
    if ext in _INSTALLER_EXT or (_INSTALLER_NAME.search(leaf) and ext in ("exe", "com", "")) or "\\downloads\\" in path:
        return {INSTALL_SOFTWARE, RUN_COMMAND}
    return {RUN_COMMAND}


# ── .NET calls in a PowerShell command (code, not words: read outside quotes) ──────────────────

_STATIC_CALL = re.compile(r"\[\s*(?:system\.)?([a-z][\w.]{0,80})\s*\]\s*::\s*([a-z_]\w{0,60})\s*\(", re.I)
_METHOD_CALL = re.compile(r"[\w)\]}]\s*\.\s*([a-z_]\w{0,60})\s*\(", re.I)
_HARMLESS_TYPES = frozenset({
    "math", "string", "datetime", "timespan", "convert", "regex", "text.regularexpressions.regex", "guid", "char",
    "int", "int32", "int64", "long", "double", "decimal", "bool", "boolean", "byte", "text.encoding", "bitconverter",
    "uri", "version", "array", "linq.enumerable", "console", "io.path", "net.dns", "net.ipaddress", "globalization.cultureinfo",
    "datetimeoffset", "timezoneinfo", "web.httputility", "net.webutility", "uint32", "single", "float", "object",
    "collections.generic.list", "io.driveinfo", "security.principal.windowsidentity", "environment+specialfolder",
    "text.stringbuilder", "diagnostics.stopwatch", "threading.thread", "media.soundplayer", "media.systemsounds",
    "windows.forms.screen", "speech.synthesis.speechsynthesizer",
})
_FILE_TYPES = frozenset({"io.file", "file", "io.fileinfo"})
_KEY_TYPES = frozenset({"windows.forms.sendkeys", "sendkeys"})
_HARMLESS_COM = frozenset({"wscript.shell", "shell.application", "sapi.spvoice", "wmplayer.ocx"})
_DIR_TYPES = frozenset({"io.directory", "directory", "io.directoryinfo"})
_HARMLESS_METHODS = frozenset({
    "tostring", "trim", "trimstart", "trimend", "split", "replace", "substring", "tolower", "toupper", "tolowerinvariant",
    "toupperinvariant", "contains", "containskey", "containsvalue", "startswith", "endswith", "indexof", "lastindexof",
    "padleft", "padright", "insert", "remove", "join", "format", "equals", "gettype", "gethashcode", "getenumerator",
    "getvalue", "getvalues", "add", "addrange", "clear", "toarray", "tolist", "where", "foreach", "sort", "reverse",
    "normalize", "compareto", "tochararray", "getbytes", "getstring", "tobase64string", "frombase64string", "parse",
    "tryparse", "round", "floor", "ceiling", "abs", "max", "min", "pow", "sqrt", "adddays", "addhours", "addminutes",
    "addseconds", "addmilliseconds", "addmonths", "addyears", "toshortdatestring", "tolongdatestring",
    "toshorttimestring", "tolongtimestring", "touniversaltime", "tolocaltime", "subtract", "getfiles", "getdirectories",
    "enumeratefiles", "enumeratedirectories", "getfilesysteminfos", "exists", "getaccesscontrol", "readtoend", "readline",
    "read", "close", "dispose", "flush", "item", "matches", "match", "ismatch", "keys", "values", "selectsinglenode",
    "selectnodes", "getelementsbytagname", "getattribute", "waitforexit", "getawaiter", "getresult", "readasstringasync",
    "getstringasync", "downloadstring", "downloaddata", "getfolderpath", "getlogicaldrives", "now", "today", "utcnow",
    "isnullorempty", "isnullorwhitespace", "concat", "copyto-string", "getlength", "getupperbound", "getlowerbound",
    "indexofany", "trimall", "groups", "capture", "nextbytes", "next", "newguid", "hostentry", "gethostentry",
    "gethostaddresses", "gethostname", "getcurrent", "isinrole", "translate", "getfilename", "getextension",
    "getdirectoryname", "getfullpath", "combine", "getfilenamewithoutextension", "gettemppath", "changeextension",
    "hasextension", "ispathrooted", "getpathroot", "getinvalidfilenamechars", "getrandomfilename", "start-stopwatch",
    "restart", "stop", "elapsed", "sleep", "writeline", "write", "readkey", "beep", "getproperty", "getmethod",
    "invoke-harmless", "count", "length", "first", "last", "any", "all", "select", "distinct", "orderby",
    "orderbydescending", "skip", "take", "sum", "average", "where-object",
})


# Properties a `ForEach-Object Name` / `% Name` commonly reads (a name not here and not a harmless method runs as a method).
_HARMLESS_PROPERTIES = frozenset({
    "name", "fullname", "basename", "extension", "directoryname", "directory", "parent", "root", "mode", "attributes",
    "length", "lastwritetime", "lastaccesstime", "creationtime", "lastwritetimeutc", "creationtimeutc", "id",
    "processname", "path", "cpu", "ws", "pm", "vm", "handles", "starttime", "mainwindowtitle", "status", "displayname",
    "servicename", "starttype", "value", "key", "line", "linenumber", "filename", "pattern", "version", "source",
    "description", "definition", "commandtype", "modulename", "psobject", "pspath", "psparentpath", "pschildname",
    "psiscontainer", "target", "linktype", "tostring", "trim", "tolower", "toupper",
})
# A member named by an expression, a variable or a string: `$x.('Delete')()`, `$x.$m()`, `$t::$m(…)`.
_DYNAMIC_MEMBER = re.compile(r"(?:[\w)\]}]\.|::)\s*(?:\(|\$[\w:]{1,80}\s*\()")
_QUOTED_MEMBER = re.compile(r"([\w)\]}]\.|::)\s*([" + PS_SINGLE_QUOTES + PS_DOUBLE_QUOTES + r"])")
_ANY_STATIC = re.compile(r"::\s*([a-z_]\w{0,60})\s*(\(?)", re.I)
_TYPE_NAME = re.compile(r"\s*(?:system\.)?([a-z][\w.+]{0,80})", re.I)
_MEMBER_NAME = re.compile(r"[a-z_]\w{0,60}", re.I)


def _type_before(masked: str, at: int) -> str:
    """The type written right before the `::` at `at` ([IO.File], [List[string]]), or "" (a variable, an expression)."""
    j = at - 1
    while j >= 0 and masked[j] in " \t":
        j -= 1
    if j < 0 or masked[j] != "]":
        return ""
    depth, k = 0, j
    while k >= max(0, j - 200):
        if masked[k] == "]":
            depth += 1
        elif masked[k] == "[":
            depth -= 1
            if depth == 0:
                name = _TYPE_NAME.match(masked, k + 1, j)
                return name.group(1) if name else ""
        k -= 1
    return ""


def _method_name_kinds(method: str) -> set[str]:
    """What calling a method by this name does, on an object of a type not known here (empty: harmless)."""
    method = method.lower()
    if method in _HARMLESS_METHODS:
        return set()
    if method in ("delete", "deletesubkey", "deletesubkeytree", "deletevalue"):
        return {DELETE_FILES if method == "delete" else SYSTEM_SETTINGS}
    if method in ("moveto", "copyto", "create", "createsubdirectory", "createtext", "appendtext", "openwrite",
                  "writealltext", "writeallbytes", "writealllines", "appendalltext", "encrypt", "decrypt",
                  "downloadfile", "downloadfileasync", "save", "saveas", "writeline-file", "setlastwritetime"):
        return {CHANGE_FILES}
    if method in ("setvalue", "createsubkey"):
        return {SYSTEM_SETTINGS}
    if method in ("getnetworkcredential",):
        return {CREDENTIALS}
    if method in ("sendkeys", "sendwait", "appactivate", "minimizeall", "undominimizeall", "tilevertically", "cascadewindows"):
        return {CONTROL_SCREEN}
    if method in ("speak", "speakasync", "popup", "wmisetbrightness", "play", "playsync", "playlooping"):
        return {EVERYDAY}
    if method in ("uninstall", "install"):
        return {INSTALL_SOFTWARE}
    return {RUN_COMMAND}  # .Invoke(), .Run(), .Kill(), .Terminate(), .Start(), anything not known to be harmless


def _member_kinds(name: str) -> set[str]:
    """A member named as a word or a string (`% Delete`, `.ForEach('Kill')`): a property read or a method call."""
    name = _unquote(name)
    if not _MEMBER_NAME.fullmatch(name):
        return {RUN_COMMAND}  # "$m", an expression, anything that is not a plain name
    if name.lower() in _HARMLESS_PROPERTIES:
        return {EVERYDAY}
    return _method_name_kinds(name) or {EVERYDAY}


def _quote_end(masked: str, at: int) -> int:
    """The closing quote of the string whose opening quote is at `at` (masked text: its inside is all `_`)."""
    j = at + 1
    while j < len(masked) and masked[j] == "_":
        j += 1
    return j


def _next_char(masked: str, at: int) -> str:
    while at < len(masked) and masked[at] in " \t":
        at += 1
    return masked[at] if at < len(masked) else ""


def _static_kinds(type_name: str, method: str, call_args: str) -> set[str]:
    """[Type]::Method( … ) by the type written before it."""
    type_name, method = type_name.lower(), method.lower()
    if type_name in _FILE_TYPES or type_name in _DIR_TYPES:
        if method == "delete":
            return {DELETE_FILES}
        if method.startswith(("get", "exists", "enumerate", "readall", "readlines", "openread", "opentext")):
            return {EVERYDAY}
        return {CHANGE_FILES}
    if type_name in ("environment",):
        if method == "setenvironmentvariable":
            return {SYSTEM_SETTINGS}
        if method == "getenvironmentvariables":
            return {CREDENTIALS}
        if method == "getenvironmentvariable":
            name = re.match(r"\s*['\"]?([\w-]*)", call_args)
            return {CREDENTIALS if not name or not name.group(1) or _SECRET_NAME.search(name.group(1)) else EVERYDAY}
        return {EVERYDAY}
    if type_name in ("microsoft.win32.registry", "win32.registry", "registry", "microsoft.win32.registrykey"):
        return {EVERYDAY if method.startswith("get") or method.startswith("open") else SYSTEM_SETTINGS}
    if type_name in ("net.networkcredential", "security.cryptography.protecteddata", "runtime.interopservices.marshal"):
        return {CREDENTIALS}
    if type_name in _HARMLESS_TYPES:
        return {EVERYDAY}
    if type_name in _KEY_TYPES:
        return {CONTROL_SCREEN}  # key presses sent to whatever window is in front
    return {RUN_COMMAND}  # Process::Start, Assembly::Load, Activator::CreateInstance, any other


def _method_kinds(masked: str, text: str) -> set[str]:
    """The .NET calls in a PowerShell command, however the type or the member is written."""
    kinds: set[str] = set()
    literal_static: set[int] = set()
    for match in _STATIC_CALL.finditer(masked):
        literal_static.add(masked.index("::", match.start()))
        kinds |= _static_kinds(match.group(1), match.group(2), text[match.end():match.end() + 200].lower())
    # `::` after anything but a written [Type]: ([type]'IO.File')::Delete(…), $t::Delete(…), [IO.File]::Delete.Invoke(…).
    for match in _ANY_STATIC.finditer(masked):
        if match.start() in literal_static:
            continue
        type_name = _type_before(masked, match.start())
        if type_name:
            named = _static_kinds(type_name, match.group(1), text[match.end():match.end() + 200].lower())
        else:
            named = _method_name_kinds(match.group(1))
        if match.group(2):
            kinds |= named  # a call
        else:
            kinds |= named - {RUN_COMMAND}  # a property, or a known method taken to be called later (.Invoke)
    for match in _METHOD_CALL.finditer(masked):
        method = match.group(1).lower()
        if method == "foreach":
            # .ForEach('Delete'): the string names a method each item calls; .ForEach({ … }) is read as code.
            first = _next_char(masked, match.end())
            if first in PS_SINGLE_QUOTES + PS_DOUBLE_QUOTES:
                kinds |= _member_kinds(text[match.end():_quote_end(masked, masked.index(first, match.end())) + 1])
            elif first not in ("{", "[", ")", ""):
                kinds.add(RUN_COMMAND)  # .ForEach($block)
            continue
        kinds |= _method_name_kinds(method)
    # A member named by a string: [IO.File]::'Delete'(…), $f.'Delete'() — a call when `(` follows the string.
    for match in _QUOTED_MEMBER.finditer(masked):
        close = _quote_end(masked, match.start(2))
        if _next_char(masked, close + 1) != "(":
            continue
        name = text[match.start(2) + 1:close]
        type_name = _type_before(masked, match.start(1)) if match.group(1) == "::" else ""
        if type_name and _MEMBER_NAME.fullmatch(name):
            kinds |= _static_kinds(type_name, name, text[close + 1:close + 200].lower())
        else:
            kinds |= _member_kinds(text[match.start(2):close + 1])
    # A member named by an expression or a variable: what it calls cannot be known here.
    if _DYNAMIC_MEMBER.search(masked):
        kinds.add(RUN_COMMAND)
    return kinds


# ── Code inside an interpreter one-liner (python -c, node -e, …) ─────────────────────────────────

_CODE_DELETE = re.compile(
    r"\b(?:shutil\.rmtree|os\.remove|os\.unlink|os\.rmdir|os\.removedirs|send2trash|rimraf|rmsync|rmdirsync|unlinksync"
    r"|fs\.rm|fs\.unlink|fs\.rmdir|fileutils\.rm\w*|file\.delete|directory\.delete|rmtree|unlink|rmdir)\s*\(|\.unlink\s*\(|\.rmdir\s*\(",
    re.I,
)
_CODE_WRITE = re.compile(
    r"\bopen\s*\([^)]{0,200},\s*['\"][wax]|\.write_text\s*\(|\.write_bytes\s*\(|writefile(?:sync)?\s*\(|appendfile(?:sync)?\s*\("
    r"|createwritestream|file_put_contents|fopen\s*\([^)]{0,200},\s*['\"][wax]|shutil\.(?:copy\w*|move)\s*\(|os\.(?:rename|replace|makedirs|mkdir)\s*\(",
    re.I,
)
_CODE_ENV = re.compile(r"\b(?:os\.environ|os\.getenv|getenv|process\.env|\$env\b|env\[|system\.getenv)", re.I)
_CODE_ENV_WHOLE = re.compile(r"(?:os\.environ|process\.env)\s*(?![\[.\w(])|os\.environ\.(?:items|keys|values|copy)\s*\(", re.I)
_CODE_RUNS = re.compile(r"\b(?:os\.system|subprocess|child_process|exec(?:sync|file)?|spawn|popen|system)\s*\(|`", re.I)


def _inline_code_kinds(code: str) -> set[str]:
    kinds = {RUN_COMMAND}
    if _CODE_DELETE.search(code):
        kinds.add(DELETE_FILES)
    if _CODE_WRITE.search(code):
        kinds.add(CHANGE_FILES)
    if _CODE_ENV.search(code) and (_SECRET_NAME.search(code) or _CODE_ENV_WHOLE.search(code)):
        kinds.add(CREDENTIALS)
    return kinds


# ── Handlers for words whose kind depends on their arguments ─────────────────────────────────────

Handler = Callable[[_Shell, str, list[str], list[str], str, str, int], set[str]]
_HANDLERS: dict[str, Handler] = {}
# Verbs that only read (Write-*, Out-*, Debug-*, Trace-*, Wait-* are not: Write-S3Object uploads, Trace-Command
# runs; the harmless ones of them are on the everyday list by name).
_READ_VERBS = frozenset({"get", "test", "measure", "select", "compare", "convertto", "convertfrom", "format", "find", "resolve", "search", "show", "read", "confirm"})
_SECRET_NOUN = re.compile(r"credential|secret|password|clipboard|keyprotector|recoverypassword|pfx|vault|token|accesskey|accountkey|apikey|keys?$", re.I)
_SHELL_HOSTS = frozenset({"powershell", "powershell_ise", "pwsh", "cmd", "bash", "sh", "zsh", "dash", "ksh", "fish", "csh", "tcsh", "wsl", "busybox"})
_INTERPRETERS = frozenset({
    "python", "python3", "python2", "py", "pythonw", "pypy", "pypy3", "node", "nodejs", "deno", "bun", "ruby", "irb",
    "perl", "php", "lua", "luajit", "rscript", "osascript", "java", "javaw", "groovy", "kotlin", "scala", "julia",
    "tclsh", "wish", "awk", "gawk", "mawk", "nawk", "cscript", "wscript", "mshta", "rundll32", "regsvr32", "dotnet-script",
    "ts-node", "tsx", "elixir", "erl", "racket", "guile", "sbcl", "swift", "go", "cargo", "make", "cmake", "ninja",
    "gradle", "mvn", "ant", "msbuild", "invoke-expression", "iex",
})
_WRAPPERS = frozenset({
    "sudo", "doas", "pkexec", "gsudo", "su", "runas", "nohup", "nice", "ionice", "exec", "builtin", "stdbuf",
    "setsid", "timeout", "chronic", "unbuffer", "caffeinate", "env", "xargs", "time", "strace", "ltrace", "torsocks", "watch", "command",
    "proxychains", "firejail", "flatpak-spawn", "chroot", "nsenter", "unshare", "systemd-run", "script", "taskset",
    "chrt", "cpulimit", "catchsegv", "fakeroot",
})


def _handler(*names: str) -> Callable[[Handler], Handler]:
    def register(fn: Handler) -> Handler:
        for name in names:
            _HANDLERS[name] = fn
        return fn

    return register


@_handler(*sorted(_WRAPPERS))
def _wrapper(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    kinds: set[str] = set()
    if word in ("sudo", "doas", "pkexec", "gsudo", "su", "runas", "chroot", "nsenter", "fakeroot"):
        kinds.add(PRIVILEGED_COMMAND)
    if word in ("su",):
        flag = next((i for i, a in enumerate(low) if a in ("-c", "--command")), -1)
        if flag >= 0 and flag + 1 < len(args):
            return kinds | shell.again(args[flag + 1], BASH, depth)
        return kinds | {RUN_COMMAND}
    if word == "runas":
        target = next((a for a in args if not a.startswith("/")), "")
        return kinds | (shell.again(target, CMD, depth) if target else {RUN_COMMAND})
    if word == "env" and not args:
        return {CREDENTIALS}  # every environment variable
    if word == "xargs" and not args:
        return {EVERYDAY}  # echo by default
    if word == "time" and mode == CMD:
        return {EVERYDAY} if low == ["/t"] else {SYSTEM_SETTINGS}  # cmd's `time` asks for a new time
    if word in ("time", "watch") and not args:
        return {EVERYDAY}
    if word == "command" and (not args or low[0] in ("-v", "-V".lower())):
        return {EVERYDAY}  # command -v x: where x is
    # Skip the wrapper's own options (and their values) to the command it runs.
    tokens = _TOKEN.findall(rest)
    i = 0
    takes_value = {"-u", "-g", "-n", "-c", "-p", "-s", "-o", "-e", "-i", "-I", "-d", "-L", "-P", "-k", "-t", "-C", "-D", "-a",
                   "--user", "--group", "--signal", "--kill-after", "--chdir", "--unset", "-U", "-r", "--max-args", "--max-procs", "-E"}
    takes_value_by = {
        "sudo": {"-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U", "--user", "--group", "--chdir", "--host", "--prompt", "--role", "--type", "--other-user"},
        "doas": {"-u", "-C"},
        "nice": {"-n", "--adjustment"},
        "ionice": {"-c", "-n", "-p", "-P", "-u"},
        "timeout": {"-s", "-k", "--signal", "--kill-after"},
        "xargs": {"-I", "-i", "-n", "-L", "-P", "-d", "-E", "-s", "-a", "--max-args", "--max-procs", "--delimiter", "--arg-file", "--replace"},
        "env": {"-u", "-C", "-S", "--unset", "--chdir", "--split-string"},
        "stdbuf": set(), "setsid": set(), "nohup": set(), "exec": {"-a"}, "taskset": set(), "chrt": set(),
        "systemd-run": {"-u", "-p", "--unit", "--property", "-E", "--setenv", "--working-directory"},
        "strace": {"-o", "-e", "-p", "-s"}, "ltrace": {"-o", "-e", "-p", "-s"},
        "watch": {"-n", "--interval", "-d", "--differences"},
    }.get(word, takes_value)
    while i < len(tokens):
        token = tokens[i]
        if token.startswith("-") and token != "--":
            if token in takes_value_by and "=" not in token:
                i += 2
            else:
                i += 1
            continue
        if token == "--":
            i += 1
            break
        if word == "env" and "=" in token:
            i += 1
            continue
        if word in ("timeout", "nice", "taskset", "chrt", "cpulimit") and re.fullmatch(r"[\d.]+[smhd]?|0x[0-9a-f]+", token):
            i += 1
            continue
        break
    inner = " ".join(tokens[i:])
    if not inner:
        return kinds | {RUN_COMMAND if word not in ("sudo", "doas") else PRIVILEGED_COMMAND}
    return kinds | shell.again(inner, mode if mode != CMD else BASH, depth)


@_handler(*sorted(_SHELL_HOSTS))
def _shell_host(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    if word == "cmd":
        flag = next((i for i, a in enumerate(low) if a.startswith(("/c", "/k", "/r")) and len(a) <= 3), -1)
        if flag < 0:
            return {RUN_COMMAND}
        inner = rest.split(args[flag], 1)[1] if args[flag] in rest else " ".join(args[flag + 1:])
        return {RUN_COMMAND} | shell.again(_strip_outer_quotes(inner), CMD, depth)
    if word in ("powershell", "powershell_ise", "pwsh"):
        with_value = ("-executionpolicy", "-ep", "-ex", "-windowstyle", "-w", "-workingdirectory", "-wd", "-configurationname",
                      "-outputformat", "-of", "-o", "-inputformat", "-if", "-psconsolefile", "-version", "-v", "-settingsfile")
        i = 0
        while i < len(low):
            arg = low[i]
            if (arg in ("-e", "-ec") or (len(arg) >= 3 and "-encodedcommand".startswith(arg))) and i + 1 < len(args):
                decoded = _decode_ps(args[i + 1])
                return {RUN_COMMAND} | (shell.again(decoded, PS, depth) if decoded is not None else set())
            if arg == "-cmd" or (len(arg) >= 2 and "-command".startswith(arg)):
                return {RUN_COMMAND} | shell.again(_strip_outer_quotes(" ".join(args[i + 1:])), PS, depth)
            if len(arg) >= 2 and "-file".startswith(arg):
                return {RUN_COMMAND}  # a script file
            if arg in with_value:
                i += 2
                continue
            if arg.startswith("-"):
                i += 1
                continue
            # The first word that is not a switch starts the command (or names a script file).
            inner = " ".join(args[i:])
            return {RUN_COMMAND} | (shell.again(_strip_outer_quotes(inner), PS, depth) if not low[i].endswith(".ps1") else set())
        return {RUN_COMMAND}
    if word == "wsl":
        if not args:
            return {RUN_COMMAND}
        first = low[0]
        if first in ("--list", "-l", "--status", "--version", "-v", "--help"):
            return {EVERYDAY}
        if first in ("--unregister", "--uninstall"):
            return {DELETE_FILES}
        if first in ("--install", "--update"):
            return {INSTALL_SOFTWARE}
        if first in ("--shutdown", "--terminate", "-t", "--set-default", "-s", "--set-version", "--set-default-version", "--import", "--export", "--mount", "--unmount", "--manage"):
            return {SYSTEM_SETTINGS}
        kinds: set[str] = set()
        i = 0
        while i < len(args):
            arg = low[i]
            if arg in ("-d", "--distribution", "--cd", "-u", "--user"):
                if arg in ("-u", "--user") and i + 1 < len(args) and low[i + 1] == "root":
                    kinds.add(PRIVILEGED_COMMAND)
                i += 2
                continue
            if arg in ("-e", "--exec", "--", "--shell-type"):
                i += 1 if arg != "--shell-type" else 2
                continue
            break
        inner = " ".join(args[i:])
        return kinds | ({RUN_COMMAND} if not inner else shell.again(inner, BASH, depth))
    # bash / sh / zsh …: -c 'command'
    for i, arg in enumerate(low):
        if re.fullmatch(r"-[a-z]*c[a-z]*", arg) and i + 1 < len(args):
            return {RUN_COMMAND} | shell.again(args[i + 1], BASH, depth)
    return {RUN_COMMAND}


def _strip_outer_quotes(text: str) -> str:
    text = text.strip()
    if len(text) >= 2 and text[0] == text[-1] and text[0] in "'\"":
        return text[1:-1]
    return text


def _decode_ps(value: str) -> str | None:
    try:
        raw = base64.b64decode(_unquote(value) + "===", validate=False)
        return raw.decode("utf-16-le", errors="strict").lower()
    except (binascii.Error, ValueError, UnicodeDecodeError):
        return None


_INLINE_FLAGS = {
    "python": ("-c",), "python3": ("-c",), "python2": ("-c",), "py": ("-c",), "pythonw": ("-c",), "pypy": ("-c",), "pypy3": ("-c",),
    "node": ("-e", "--eval", "-p", "--print"), "nodejs": ("-e", "--eval", "-p", "--print"), "deno": ("eval",), "bun": ("-e", "--eval"),
    "ruby": ("-e",), "perl": ("-e", "-E"), "php": ("-r",), "lua": ("-e",), "rscript": ("-e",), "osascript": ("-e",), "julia": ("-e",),
}


@_handler(*sorted(_INTERPRETERS))
def _interpreter(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    if word in ("iex", "invoke-expression"):
        target = next((a for a in args if not a.lower().startswith("-command") and not a.startswith("-")), "")
        if target and not target.startswith(("$", "(")):
            return {RUN_COMMAND} | shell.again(target, PS, depth)
        return {RUN_COMMAND}
    if word in ("python", "python3", "python2", "py", "pythonw") and len(low) >= 2 and low[0] == "-m":
        module = low[1]
        if module in ("pip", "pip3"):
            return _package(shell, "pip", args[2:], low[2:], rest, mode, depth)
        if module in ("venv", "virtualenv"):
            return {CHANGE_FILES}
        if module in ("json.tool", "calendar", "this", "platform", "sysconfig", "site"):
            return {EVERYDAY}
        return {RUN_COMMAND}
    if word in ("go", "cargo", "dotnet") or word in ("make", "cmake", "ninja", "gradle", "mvn", "ant", "msbuild"):
        if word in ("go", "cargo"):
            return _package(shell, word, args, low, rest, mode, depth)
        return {RUN_COMMAND}
    if low and len(low) == 1 and low[0] in {v.lower() for v in _VERSION_ARGS}:
        return {EVERYDAY}
    if word in ("awk", "gawk", "mawk", "nawk"):
        program = next((a for a in args if not a.startswith("-")), "")
        if re.search(r"system\s*\(|\|\s*getline|print[^;}]*[>|]|fflush|close\s*\(", program, re.I):
            return {RUN_COMMAND}
        return {EVERYDAY} | ({CHANGE_FILES} if any(a in ("-i", "inplace") for a in low) else set())
    flags = _INLINE_FLAGS.get(word, ())
    for i, arg in enumerate(low):
        if arg in flags and i + 1 < len(args):
            return _inline_code_kinds(args[i + 1])
    return {RUN_COMMAND}


@_handler("eval", "trap")
def _eval(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    """Bash: eval runs its words as a command; trap '…' SIGNAL runs its first word later."""
    if word == "trap":
        if mode != BASH or not args or args[0].startswith("-"):
            return {EVERYDAY}
        return shell.again(args[0], BASH, depth) | {EVERYDAY}
    return {RUN_COMMAND} | shell.again(" ".join(args), BASH if mode != PS else PS, depth)


@_handler("add-type")
def _add_type(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    """Loading a .NET assembly by name reads nothing; compiling code (-TypeDefinition, -MemberDefinition) or a DLL runs it."""
    if any(a in ("-typedefinition", "-td", "-memberdefinition", "-md", "-path", "-literalpath", "-outputassembly") for a in low):
        return {RUN_COMMAND}
    return {EVERYDAY}


@_handler("invoke-command", "icm", "start-job", "sajb", "start-threadjob")
def _invoke_command(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    """The script block is read on its own (a bracket group). Another computer is remote control; a file runs."""
    kinds = {EVERYDAY}
    if any(a in ("-computername", "-cn", "-session", "-hostname", "-vmname", "-vmid", "-containerid", "-connectionuri", "-uri") for a in low):
        kinds.add(REMOTE_CONTROL)
    if any(a in ("-filepath", "-fp", "-file") for a in low):
        kinds.add(RUN_COMMAND)
    return kinds


def _top_words(rest: str, mode: str) -> list[str]:
    """The words of `rest` outside quotes' insides and bracket groups (a group stands as its opening bracket)."""
    masked, _dq = _mask(rest, mode)
    flat = list(masked)
    depth = 0
    for k, ch in enumerate(masked):
        if ch in "({[":
            depth += 1
            if depth > 1:
                flat[k] = " "
        elif ch in ")}]" and depth:
            depth -= 1
            flat[k] = " "
        elif depth:
            flat[k] = " "
    return [rest[m.start():m.end()] for m in _TOKEN.finditer("".join(flat))]


_FOREACH_LOOP = re.compile(r"\s*\(\s*\$[\w:]{1,80}\s+in\s", re.I)


def _flag(word: str, *names: str) -> bool:
    """A PowerShell parameter written whole or shortened (-MemberName, -Mem), its `:value` left out."""
    word = word.lower().split(":", 1)[0]
    return len(word) >= 3 and any(name.startswith(word) for name in names)


@_handler("foreach-object", "%", "foreach")
def _foreach(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    """`% { … }` is code read on its own; `% Delete` / `% -MemberName Kill` calls that method on every item."""
    if mode != PS:
        return {EVERYDAY}
    if word == "foreach" and _FOREACH_LOOP.match(rest):
        return {EVERYDAY}  # foreach ($x in $list) { … }: the loop; its groups are read on their own
    words = _top_words(rest, PS)
    member = ""
    i = 0
    while i < len(words):
        token = words[i]
        if token.startswith("-") and len(token) > 1:
            if _flag(token, "-membername"):
                member = token.split(":", 1)[1] if ":" in token else (words[i + 1] if i + 1 < len(words) else "")
                break
            if _flag(token, "-argumentlist", "-args"):
                break  # the method's arguments follow
            if _flag(token, "-process", "-begin", "-end", "-remainingscripts", "-parallel"):
                block = token.split(":", 1)[1] if ":" in token else (words[i + 1] if i + 1 < len(words) else "")
                if block and block[0] != "{":
                    return {RUN_COMMAND}  # -Process $block: code that is not written here
                i += 2
                continue
            if ":" not in token and _flag(token, "-inputobject", "-throttlelimit", "-timeoutseconds", "-pipelinevariable",
                                          "-outvariable", "-errorvariable", "-warningvariable", "-informationvariable",
                                          "-outbuffer", "-erroraction", "-warningaction", "-informationaction"):
                i += 2
                continue
            i += 1
            continue
        if token[0] != "{":
            member = token  # the first word that is not a script block names the member
        break
    if not member:
        return {EVERYDAY}
    if member[0] in "([$@":
        return {RUN_COMMAND}  # a member named by an expression or a variable
    return _member_kinds(member)


@_handler("set-alias", "sal", "new-alias", "nal")
def _set_alias(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    """An alias makes a later word mean another command: whatever it names is judged, and the later words no
    longer mean what they say (run_command)."""
    words = _top_words(rest, mode)
    value, positional = "", []
    i = 0
    while i < len(words):
        token = words[i]
        if token.startswith("-") and len(token) > 1:
            if _flag(token, "-value"):
                value = token.split(":", 1)[1] if ":" in token else (words[i + 1] if i + 1 < len(words) else "")
            if ":" not in token and _flag(token, "-value", "-name", "-description", "-option", "-scope"):
                i += 2
                continue
            i += 1
            continue
        positional.append(token)
        i += 1
    return {RUN_COMMAND} | _named_command(shell, value or (positional[1] if len(positional) > 1 else ""), depth)


def _named_command(shell: _Shell, value: str, depth: int) -> set[str]:
    """The command an alias is set to (`Remove-Item`, `C:\\…\\x.exe`), judged as if written there."""
    target = _unquote(value)
    if not target or target[0] in "$(@{":
        return set()  # a variable or an expression: not known here (the caller adds run_command)
    return shell.again(f'& "{target}"' if " " in target else target, PS, depth)


@_handler("alias")
def _bash_alias(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    """Bash: `alias` lists; `alias ls='rm -rf'` makes a later `ls` run what it names."""
    kinds: set[str] = set()
    for arg in args:
        name, eq, value = arg.partition("=")
        if eq and name:
            kinds |= {RUN_COMMAND} | shell.again(_unquote(value), BASH, depth)
    return kinds or {EVERYDAY}


@_handler("import-module", "ipmo")
def _import_module(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    """Importing an installed module by its name reads; a module file (a path, .psm1, .dll …) runs its code."""
    words = _top_words(rest, mode)
    kinds: set[str] = set()
    i = 0
    while i < len(words):
        token = words[i]
        if token.startswith("-") and len(token) > 1:
            if _flag(token, "-assembly", "-moduleinfo", "-pssession", "-cimsession", "-cimresourceuri"):
                kinds.add(RUN_COMMAND)
            if ":" not in token and _flag(token, "-prefix", "-scope", "-minimumversion", "-requiredversion", "-maximumversion",
                                          "-function", "-cmdlet", "-variable", "-alias", "-argumentlist", "-args",
                                          "-assembly", "-moduleinfo", "-pssession", "-cimsession", "-cimresourceuri",
                                          "-cimnamespace"):
                i += 2
                continue
            i += 1
            continue
        kinds |= _module_kinds(token)
        i += 1
    return kinds or {EVERYDAY}


def _module_kinds(token: str) -> set[str]:
    name = _unquote(token)
    if not name or name[0] in "([{$@":
        return {RUN_COMMAND}  # a module named by an expression or a variable
    path = name.replace("/", "\\").lower()
    _stem, ext, has_path = _leaf(name)
    if has_path or ext in ("psm1", "ps1", "psd1", "dll", "cdxml", "xaml") or ":" in path:
        if _UNTRUSTED_FOLDER.search(path):
            return {INSTALL_SOFTWARE, RUN_COMMAND}  # someone else's download
        return {RUN_COMMAND}
    return {EVERYDAY}


# Control Panel pages Windows itself ships (control mmsys.cpl opens Sound).
_SYSTEM_CPL = frozenset({
    "mmsys", "ncpa", "appwiz", "desk", "sysdm", "timedate", "main", "inetcpl", "powercfg", "firewall", "intl", "joy",
    "hdwwiz", "wscui", "bthprops", "irprops", "telephon", "access", "tabletpc", "collab", "infocardcpl",
})


@_handler("control")
def _control(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    """`control`, `control printers`, `control mmsys.cpl` open Windows' own pages; another .cpl is a DLL it loads."""
    kinds = {EVERYDAY}
    i = 0
    while i < len(args):
        arg = low[i]
        if arg in ("/name", "/page", "-name", "-page"):
            i += 2
            continue
        target = _unquote(args[i]).replace("/", "\\").lower()
        _stem, ext, has_path = _leaf(target)
        if has_path or ":" in target or (ext == "cpl" and target[:-4] not in _SYSTEM_CPL) or target[:1] in "$(@{":
            kinds.add(RUN_COMMAND)
            if _UNTRUSTED_FOLDER.search(target):
                kinds.add(INSTALL_SOFTWARE)
        i += 1
    return kinds


@_handler("if", "for")
def _cmd_condition(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    """cmd: `if exist x del x`, `for %f in (…) do del %f` run the command after the condition."""
    if mode != CMD:
        return {EVERYDAY}  # PowerShell's if/for read their brackets on their own; Bash's `if` is skipped before this
    if word == "for":
        at = next((i for i, a in enumerate(low) if a == "do"), -1)
        return {EVERYDAY} | (shell.again(" ".join(args[at + 1:]), CMD, depth) if at >= 0 else {RUN_COMMAND})
    i = 0
    while i < len(low) and low[i] in ("not", "/i"):
        i += 1
    if i < len(low) and low[i] in ("exist", "defined", "errorlevel", "cmdextversion"):
        i += 2
    elif i + 1 < len(low) and low[i + 1] in ("==", "equ", "neq", "lss", "leq", "gtr", "geq"):
        i += 3
    else:
        i += 1  # a==b
    inner = " ".join(args[i:])
    return {EVERYDAY} | (shell.again(inner, CMD, depth) if inner.strip() else set())


@_handler("case")
def _bash_case(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    """Bash: `case $x in a) rm y;; esac`: the command after the first pattern (the others start their own statements)."""
    if mode != BASH:
        return {RUN_COMMAND}
    at = next((i for i, a in enumerate(low) if a == "in"), -1)
    inner = " ".join(args[at + 1:]) if at >= 0 else ""
    return {EVERYDAY} | (shell.again(inner, BASH, depth) if inner.strip() else set())


@_handler("start-process", "saps", "start", "invoke-item", "ii", "xdg-open", "open", "gio", "gnome-open", "kde-open", "kde-open5", "wslview", "cygstart", "gtk-launch")
def _opener(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    kinds: set[str] = set()
    if word == "gio":
        if low[:1] == ["trash"]:
            return {DELETE_FILES}
        if low[:1] != ["open"]:
            return {EVERYDAY} if low[:1] in (["info"], ["list"], ["mime"]) else {CHANGE_FILES}
        args, low = args[1:], low[1:]
    if word in ("start", "start-process", "saps") or word == "start" and mode == CMD:
        target, arguments = "", ""
        i = 0
        while i < len(args):
            arg = low[i]
            if arg in ("-verb", "/verb") and i + 1 < len(args):
                if low[i + 1] in ("runas", "runasuser"):
                    kinds.add(PRIVILEGED_COMMAND)
                i += 2
                continue
            if arg.startswith("-verb:"):
                if "runas" in arg:
                    kinds.add(PRIVILEGED_COMMAND)
                i += 1
                continue
            if arg in ("-argumentlist", "-args", "-arguments", "-a") and i + 1 < len(args):
                arguments = " ".join(args[i + 1:])
                break
            if arg in ("-filepath", "-path", "-fp") and i + 1 < len(args):
                target = args[i + 1]
                i += 2
                continue
            if arg in ("-wait", "-nonewwindow", "-passthru", "-windowstyle", "-workingdirectory", "-wd", "-redirectstandardoutput",
                       "-redirectstandarderror", "-redirectstandardinput", "-credential", "-loaduserprofile", "-usenewenvironment") or (
                    mode == CMD and arg.startswith("/")):
                if arg in ("-windowstyle", "-workingdirectory", "-wd", "-redirectstandardoutput", "-redirectstandarderror",
                           "-redirectstandardinput", "-credential") and i + 1 < len(args):
                    if arg == "-credential":
                        kinds.add(PRIVILEGED_COMMAND)
                    i += 2
                else:
                    i += 1
                continue
            if word == "start" and mode == CMD and not target and args[i] == '""':
                i += 1  # the window title
                continue
            if not target:
                target = args[i]
                i += 1
                continue
            arguments = " ".join(args[i:])
            break
        if not target:
            # No target written: it comes from the pipeline (`'…\setup.exe' | Start-Process`), so not known here.
            return kinds | {RUN_COMMAND}
        return kinds | _open_target(shell, target, arguments, mode, depth)
    for arg in args:
        if arg.startswith("-"):
            continue
        kinds |= _open_target(shell, arg, "", mode, depth)
    if not kinds and word in ("invoke-item", "ii"):
        return {RUN_COMMAND}  # `… | ii`: Invoke-Item starts whatever the pipeline gives it, programs too
    return kinds or {EVERYDAY}


def _open_target(shell: _Shell, target: str, arguments: str, mode: str, depth: int) -> set[str]:
    target = _unquote(target)
    if not target:
        return {EVERYDAY}
    scheme = _SCHEME.match(target)
    if scheme:
        return _scheme_kinds(scheme.group(1).lower(), target[scheme.end():])
    folder = _HOME_VAR.match(target)
    if folder:
        target = "\\home" + target[folder.end():]  # $HOME\…, $env:USERPROFILE\…: a known folder, the rest is the path
    elif target[0] in "$(@{":
        return {RUN_COMMAND}  # a variable or an expression: what is opened is not known here
    name, ext, has_path = _leaf(target)
    word = name.lower()
    if ext in _INSTALLER_EXT:
        return {INSTALL_SOFTWARE, RUN_COMMAND}
    if word in _SHELL_HOSTS or word in _INTERPRETERS or word in _WRAPPERS or word in _PACKAGE_READS or word in _FIXED_WORDS or word in _HANDLERS:
        # A program that runs what it is given: read it as that command.
        quoted = f'"{target}"' if " " in target else target
        return {RUN_COMMAND} | shell.again(f"{quoted} {_strip_outer_quotes(arguments)}", PS if mode == PS else mode, depth)
    if ext in _EXEC_EXT or (has_path and ext == ""):
        if has_path and ext == "":
            return {EVERYDAY}  # a folder
        return _run_file(target, ext)
    return {EVERYDAY}  # an app by its name, a document, a folder


def _scheme_kinds(scheme: str, rest: str) -> set[str]:
    """A link by its scheme: a page or an app's own screen is everyday; anything else is not known to be."""
    if scheme in _HARMLESS_SCHEMES:
        return {EVERYDAY}
    if scheme == "ms-appinstaller":
        return {INSTALL_SOFTWARE, RUN_COMMAND}
    if scheme == "steam":
        action = rest.lstrip("/").split("/", 1)[0].lower()
        if action in ("install", "uninstall", "installaddon", "removeaddon", "validate"):
            return {INSTALL_SOFTWARE}
        if action in ("open", "store", "url", "friends", "news", "settings", "nav"):
            return {EVERYDAY}
        return {RUN_COMMAND}  # run, rungameid, connect, …: starts a game or a program
    if scheme == "file":
        path = re.sub(r"^/+", "", rest).replace("/", "\\")
        _name, ext, _has = _leaf(path or "x")
        return _run_file(path, ext) if ext in _EXEC_EXT or ext in _INSTALLER_EXT else {EVERYDAY}
    return {RUN_COMMAND}


@_handler("explorer")
def _explorer(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    kinds = {EVERYDAY}
    for arg in args:
        if not arg.startswith(("/", "-")):
            _name, ext, _has = _leaf(arg)
            if ext in _EXEC_EXT or ext in _INSTALLER_EXT:
                kinds |= _open_target(shell, arg, "", mode, depth)
    return kinds


@_handler("code", "code-insiders", "cursor", "codium")
def _editor(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    if any(a.startswith(("--install-extension", "--uninstall-extension")) for a in low):
        return {INSTALL_SOFTWARE}
    return {EVERYDAY}


@_handler(*sorted(name for name in _PACKAGE_READS if name != "code"), "pacman", "dpkg", "rpm", "yay", "paru")
def _package(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    if not low or (len(low) == 1 and low[0] in {v.lower() for v in _VERSION_ARGS}):
        return {EVERYDAY}
    if word in ("pacman", "yay", "paru"):
        flag = next((a for a in low if a.startswith("-") and not a.startswith("--")), "")
        if flag.startswith("-q") or flag in ("-ss", "-si", "-sl", "-sg") or (flag.startswith("-s") and ("s" in flag[2:] or "i" in flag[2:]) and "y" not in flag and "u" not in flag):
            return {EVERYDAY}
        return {INSTALL_SOFTWARE}
    if word == "dpkg":
        if any(a in ("-i", "--install", "-r", "--remove", "-p", "--purge", "--unpack", "--configure", "-a") for a in low):
            return {INSTALL_SOFTWARE}
        return {EVERYDAY}
    if word == "rpm":
        if any(a.startswith("-q") or a == "--query" for a in low):
            return {EVERYDAY}
        return {INSTALL_SOFTWARE}
    if word in ("nix-env", "emerge", "sdkmanager"):
        return {EVERYDAY} if any(a in _PACKAGE_READS[word] for a in low) else {INSTALL_SOFTWARE}
    sub = _first_word(low)
    if word in ("cargo", "go", "dotnet") and sub not in ("install", "uninstall", "get", "add", "remove", "tool", "workload", "new"):
        if sub in _PACKAGE_READS.get(word, ()) or not sub:
            return {EVERYDAY}
        return {RUN_COMMAND}
    if word == "dotnet" and sub == "tool" and _first_word(low[1:]) in ("list", "search"):
        return {EVERYDAY}
    if word in ("uv",) and sub == "pip":
        return _package(shell, "pip", args[1:], low[1:], rest, mode, depth)
    if word in ("uv",) and sub in ("run",):
        return {RUN_COMMAND}
    if word in ("uv",) and sub == "venv":
        return {CHANGE_FILES}
    reads = _PACKAGE_READS.get(word, frozenset())
    if "*" in reads:
        return {EVERYDAY}
    if not sub:
        return {EVERYDAY} if all(a.startswith("-") for a in low) and any(a in ("--version", "-v", "--help", "-h", "--info", "--list-sdks", "--list-runtimes") for a in low) else {INSTALL_SOFTWARE}
    if sub in reads:
        if word in ("conda", "mamba", "micromamba") and sub == "env" and _first_word(low[1:]) not in ("list", "export", ""):
            return {INSTALL_SOFTWARE}
        if word == "winget" and sub == "source" and _first_word(low[1:]) not in ("list", "export", ""):
            return {INSTALL_SOFTWARE}
        return {EVERYDAY}
    if sub in _PACKAGE_RUNS:
        return {RUN_COMMAND} | ({INSTALL_SOFTWARE} if sub in ("dlx", "x", "create") else set())
    if word in ("pip", "pip3") and sub == "download":
        return {CHANGE_FILES}
    return {INSTALL_SOFTWARE}


@_handler("git")
def _git(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    kinds: set[str] = set()
    i = 0
    while i < len(low) and low[i].startswith("-"):
        if low[i] == "-c" and i + 1 < len(low) and "=" in low[i + 1]:
            kinds.add(RUN_COMMAND)  # git -c core.sshCommand=… / alias.x=!… runs a program
            i += 2
            continue
        if low[i] in ("-c", "--git-dir", "--work-tree", "--namespace", "--exec-path="):
            i += 2  # git -C <folder> (the command is lower-cased: -C and -c are told apart by the value)
            continue
        if low[i] in ("--version", "--help", "-h", "--exec-path", "--html-path"):
            return {EVERYDAY}
        i += 1
    if i >= len(low):
        return kinds | {EVERYDAY}
    sub, more = low[i], low[i + 1:]
    reads = {
        "status", "log", "diff", "show", "blame", "annotate", "grep", "ls-files", "ls-tree", "ls-remote", "rev-parse", "describe",
        "shortlog", "reflog", "cat-file", "count-objects", "help", "version", "whatchanged", "show-ref", "show-branch", "name-rev",
        "rev-list", "for-each-ref", "check-ignore", "check-attr", "var", "fsck", "verify-commit", "verify-tag", "difftool",
        "range-diff", "merge-base", "cherry", "bisect-log", "instaweb-status",
    }
    if sub.startswith("credential"):
        return kinds | {CREDENTIALS}
    if sub in reads:
        return kinds | {EVERYDAY}
    options = [a for a in more if a.startswith("-")]
    positional = [a for a in more if not a.startswith("-")]
    if sub == "branch":
        if any(a in ("-d", "-D", "--delete", "-m", "-M", "--move", "-c", "-C", "--copy", "-f", "--force", "-u", "--set-upstream-to", "--unset-upstream", "--edit-description") for a in options) or positional:
            return kinds | {CHANGE_FILES}
        return kinds | {EVERYDAY}
    if sub in ("remote", "tag", "worktree", "submodule", "notes", "stash", "config", "lfs"):
        verb = positional[0] if positional else ""
        if sub == "config":
            if any(a in ("--get", "--get-all", "--get-regexp", "--list", "-l", "--get-urlmatch", "--show-origin") for a in options) or (len(positional) == 1 and not options):
                return kinds | ({CREDENTIALS} if any("credential" in a or "token" in a or "password" in a for a in positional) else {EVERYDAY})
            return kinds | {CHANGE_FILES}
        if sub == "stash":
            if verb in ("list", "show"):
                return kinds | {EVERYDAY}
            return kinds | ({DELETE_FILES} if verb in ("drop", "clear") else {CHANGE_FILES})
        if sub == "tag":
            if not more or any(a in ("-l", "--list", "-n", "--contains", "--points-at", "--merged", "--no-merged", "--sort") for a in options) and not any(a in ("-d", "--delete", "-a", "-s", "-f", "-m") for a in options):
                return kinds | {EVERYDAY}
            return kinds | {CHANGE_FILES}
        if verb in ("", "list", "show", "get-url", "status", "-v", "ls-files", "env", "logs", "summary") or (sub == "remote" and options == ["-v"] and not positional):
            return kinds | {EVERYDAY}
        return kinds | ({DELETE_FILES} if verb in ("remove", "rm", "prune", "deinit") and sub in ("worktree", "submodule") else {CHANGE_FILES})
    if sub == "clean":
        if any(a in ("-n", "--dry-run") for a in options):
            return kinds | {EVERYDAY}
        return kinds | {DELETE_FILES}
    if sub == "reset":
        return kinds | ({DELETE_FILES} if any(a in ("--hard", "--merge", "--keep") for a in options) else {CHANGE_FILES})
    if sub == "checkout":
        if "--" in more or "." in positional or any(a in ("-f", "--force", "-p", "--patch") for a in options):
            return kinds | {DELETE_FILES}
        return kinds | {CHANGE_FILES}
    if sub == "restore":
        if any(a in ("--staged", "-S") for a in options) and not any(a in ("--worktree", "-W") for a in options):
            return kinds | {CHANGE_FILES}
        return kinds | {DELETE_FILES}
    if sub == "rm":
        return kinds | ({CHANGE_FILES} if "--cached" in options else {DELETE_FILES})
    if sub in ("add", "commit", "mv", "merge", "rebase", "cherry-pick", "revert", "pull", "fetch", "clone", "init", "push", "am",
               "apply", "switch", "gc", "prune", "update-index", "sparse-checkout", "bisect", "mergetool", "format-patch",
               "archive", "bundle", "maintenance", "repack", "replace", "update-ref", "symbolic-ref", "filter-branch",
               "filter-repo", "request-pull", "send-email", "citool", "gui", "restore-staged"):
        return kinds | {CHANGE_FILES}
    return kinds | {RUN_COMMAND}  # an alias or an extension (git-<name> on PATH) runs a program


@_handler("reg", "reg.exe")
def _reg(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    sub = low[0] if low else ""
    if sub in ("query", "compare", "") or sub in {v.lower() for v in _VERSION_ARGS}:
        return {EVERYDAY}
    if sub in ("save", "export"):
        if any(re.search(r"\\(?:sam|security|system)$", a) for a in low[1:2]):
            return {CREDENTIALS}
        return {CHANGE_FILES}
    return {SYSTEM_SETTINGS}


@_handler("set-itemproperty", "sp", "new-itemproperty", "remove-itemproperty", "rp", "rename-itemproperty", "rnp",
          "copy-itemproperty", "cpp", "clear-itemproperty", "clp", "move-itemproperty", "mp", "set-item", "si")
def _item_property(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    paths = [a for a in args if not a.startswith("-")]
    if not paths or any(_REGISTRY_PATH.match(p) for p in paths):
        return {SYSTEM_SETTINGS}
    if _CODE_DRIVE.match(paths[0]):
        # Set-Item alias:ls Remove-Item / function:ls { … }: a later word runs what this names.
        value = next((args[i + 1] for i, a in enumerate(low[:-1]) if _flag(a, "-value")), paths[1] if len(paths) > 1 else "")
        return {RUN_COMMAND} | _named_command(shell, value, depth)
    if all(_SESSION_DRIVE.match(p) for p in paths[:1]):
        return {PRIVILEGED_COMMAND} if paths[0].lower().startswith("wsman:") else {EVERYDAY}
    return {CHANGE_FILES}


@_handler("sc")
def _sc(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    sub = low[0] if low else ""
    # sc.exe (service control) … or, in Windows PowerShell 5.1, Set-Content.
    if sub in ("query", "queryex", "qc", "qdescription", "qfailure", "qfailureflags", "qsidtype", "qprivs", "qtriggerinfo",
               "qpreferrednode", "qmanagedaccount", "qprotection", "getdisplayname", "getkeyname", "enumdepend", "sdshow", "showsid"):
        return {EVERYDAY}
    if sub in ("sdset", "privs", "sidtype", "managedaccount"):
        return {PRIVILEGED_COMMAND}
    if sub in ("config", "start", "stop", "pause", "continue", "delete", "create", "failure", "failureflags", "description",
               "control", "interrogate", "triggerinfo", "preferrednode", "boot", "lock"):
        return {SYSTEM_SETTINGS}
    return {CHANGE_FILES} | shell._target_kinds("sc", args)


@_handler("netsh")
def _netsh(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    if not low:
        return {RUN_COMMAND}
    if "show" in low or "dump" in low or low[-1:] == ["?"]:
        if any(a in ("key=clear", "key", "clear") for a in low):
            return {CREDENTIALS}
        return {EVERYDAY}
    return {SYSTEM_SETTINGS}


@_handler("powercfg")
def _powercfg(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    reads = {"/batteryreport", "/energy", "/sleepstudy", "/srumutil", "/systemsleepdiagnostics", "/systempowerreport",
             "/spr", "/list", "/l", "/query", "/q", "/a", "/availablesleepstates", "/getactivescheme", "/devicequery",
             "/lastwake", "/requests", "/waketimers", "/aliases", "/?", "/qh", "/getsecuritydescriptor"}
    first = (low[0] if low else "").replace("-", "/")
    return {EVERYDAY} if first in reads or not first else {SYSTEM_SETTINGS}


@_handler("systemctl", "service", "launchctl", "rc-service", "sv")
def _services(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    if word == "sv" and mode == PS:
        return {EVERYDAY}  # Set-Variable
    positional = [a for a in low if not a.startswith("-")]
    reads = {"status", "list-units", "list-unit-files", "is-active", "is-enabled", "is-failed", "show", "cat", "list-timers",
             "list-sockets", "list-dependencies", "list-jobs", "list-machines", "help", "list", "print", "print-disabled",
             "blame", "get-default"}
    if word == "service":
        if any(a == "--status-all" for a in low) or (positional[1:2] == ["status"]):
            return {EVERYDAY}
        return {SYSTEM_SETTINGS}
    if not positional or positional[0] in reads or any(a in ("--version", "-h", "--help", "--all", "-a") for a in low) and not positional:
        return {EVERYDAY}
    return {SYSTEM_SETTINGS}


@_handler("schtasks", "crontab")
def _schedules(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    if word == "crontab":
        return {EVERYDAY} if low in (["-l"], ["-l", "-u"]) or (low[:1] == ["-l"]) else {SYSTEM_SETTINGS}
    if not low or any(a.replace("-", "/") in ("/query", "/?") for a in low):
        return {EVERYDAY}
    return {SYSTEM_SETTINGS}


@_handler("net", "net1")
def _net(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    sub = low[0] if low else ""
    more = low[1:]
    switches = [a for a in more if a.startswith("/")]
    positional = [a for a in more if not a.startswith("/")]
    if sub in ("user", "users", "localgroup", "group", "accounts"):
        if not switches and len(positional) <= 1 and sub != "accounts":
            return {EVERYDAY}
        if sub == "accounts" and not more:
            return {EVERYDAY}
        return {PRIVILEGED_COMMAND}
    if sub in ("start",) and not more:
        return {EVERYDAY}
    if sub in ("start", "stop", "pause", "continue"):
        return {SYSTEM_SETTINGS}
    if sub in ("use", "share") and not more:
        return {EVERYDAY}
    if sub in ("use", "share", "time", "config"):
        return {EVERYDAY} if sub == "config" and not more else {SYSTEM_SETTINGS}
    if sub in ("view", "session", "statistics", "stats", "help", "helpmsg", "file", "print"):
        return {EVERYDAY}
    return {RUN_COMMAND}


@_handler("icacls", "cacls")
def _acl(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    switches = [a for a in low if a.startswith("/")]
    if word == "cacls":
        return {PRIVILEGED_COMMAND} if any(a in ("/e", "/g", "/p", "/r", "/d", "/s") for a in switches) else {EVERYDAY}
    readonly = {"/t", "/c", "/l", "/q", "/verify"}
    if any(a not in readonly for a in switches):
        return {PRIVILEGED_COMMAND}
    return {EVERYDAY}


@_handler("chmod")
def _chmod(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    modes = [a for a in low if not a.startswith("-")][:1]
    targets = [a for a in low if not a.startswith("-")][1:]
    if modes and (re.search(r"[ugoa]*[+=][rwxXt]*s", modes[0]) or re.fullmatch(r"[0-7]?[2-7][0-7]{3}", modes[0]) and modes[0][0] in "246"):
        return {PRIVILEGED_COMMAND}
    if any(re.match(r"^/(?:etc|usr|bin|sbin|lib|boot|opt|var/lib|root)(?:/|$)", t) for t in targets):
        return {PRIVILEGED_COMMAND}
    return {CHANGE_FILES}


@_handler("wevtutil")
def _wevtutil(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    sub = low[0] if low else ""
    return {PRIVILEGED_COMMAND} if sub in ("cl", "clear-log", "sl", "set-log", "um", "uninstall-manifest", "im", "install-manifest") else {EVERYDAY}


@_handler("auditpol")
def _auditpol(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    return {EVERYDAY} if all(a.startswith(("/get", "/list", "/?")) for a in low if a.startswith("/")) else {PRIVILEGED_COMMAND}


@_handler("vssadmin", "wbadmin")
def _shadows(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    sub = low[0] if low else ""
    if sub in ("list", "get", "") or sub in ("/?",):
        return {EVERYDAY}
    if sub in ("delete", "resize"):
        return {PRIVILEGED_COMMAND, DELETE_FILES}
    return {PRIVILEGED_COMMAND}


@_handler("dism")
def _dism(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    if any(re.match(r"/(?:add|enable|disable|remove|set|apply|import|cleanup|restorehealth)", a) for a in low):
        return {INSTALL_SOFTWARE}
    return {EVERYDAY}


@_handler("sfc", "chkdsk", "fsutil", "compact", "cipher")
def _disk_tools(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    if word == "sfc":
        return {EVERYDAY} if all(a in ("/verifyonly", "/verifyfile", "/?") for a in low) or not low else {SYSTEM_SETTINGS}
    if word == "chkdsk":
        return {SYSTEM_SETTINGS} if any(a in ("/f", "/r", "/x", "/b", "/spotfix", "/offlinescanandfix") for a in low) else {EVERYDAY}
    if word == "fsutil":
        if low[:2] == ["file", "setzerodata"]:
            return {DELETE_FILES}
        return {EVERYDAY} if low[:1] in (["fsinfo"], ["volume"]) and "query" in " ".join(low) or low[:1] == ["fsinfo"] else {SYSTEM_SETTINGS}
    if word == "cipher":
        return {DELETE_FILES} if any(a.startswith("/w") for a in low) else ({EVERYDAY} if not low or low == ["/?"] else {CHANGE_FILES})
    return {CHANGE_FILES} if any(a.startswith(("/c", "/u")) for a in low) else {EVERYDAY}


@_handler("ipconfig", "route", "arp", "ip", "ifconfig", "iwconfig", "nmcli", "rfkill", "networksetup", "scutil", "ufw",
          "iptables", "ip6tables", "nft", "firewall-cmd", "sysctl", "mount", "hostname", "hostnamectl", "timedatectl",
          "tzutil", "pmset", "defaults", "gsettings", "dconf", "xdg-settings", "date", "assoc", "ftype", "xrandr",
          "dd", "truncate", "robocopy", "find", "sed", "tar", "7z", "7za", "curl", "wget", "invoke-webrequest", "iwr",
          "invoke-restmethod", "irm", "certutil", "tee", "tee-object", "rsync", "docker", "podman", "kill", "taskkill",
          "stop-process", "spps", "pkill", "killall", "xclip", "xsel", "gpg", "gpg2", "new-object", "get-credential",
          "get-storedcredential", "export")
def _by_args(shell: _Shell, word: str, args: list[str], low: list[str], rest: str, mode: str, depth: int) -> set[str]:
    positional = [a for a in low if not a.startswith("-")]
    if word == "ipconfig":
        return {SYSTEM_SETTINGS} if any(a.replace("-", "/") in ("/release", "/release6", "/renew", "/renew6", "/flushdns", "/registerdns", "/setclassid", "/setclassid6") for a in low) else {EVERYDAY}
    if word == "route":
        return {SYSTEM_SETTINGS} if positional[:1] and positional[0] in ("add", "delete", "change", "del", "flush") else {EVERYDAY}
    if word == "arp":
        return {SYSTEM_SETTINGS} if any(a in ("-s", "-d") for a in low) else {EVERYDAY}
    if word == "ip":
        objects = [a for a in positional]
        if len(objects) <= 1 or objects[1] in ("show", "list", "ls", "lst", "get") or (len(objects) == 2 and objects[1] not in ("add", "del", "delete", "set", "flush", "change", "replace", "append", "prepend", "save", "restore")):
            return {EVERYDAY}
        return {SYSTEM_SETTINGS}
    if word in ("ifconfig", "iwconfig"):
        return {EVERYDAY} if len(positional) <= 1 else {SYSTEM_SETTINGS}
    if word == "nmcli":
        if any(a in ("show", "status", "list", "monitor", "s") for a in positional) or not positional or positional in (["general"], ["g"], ["device"], ["d"], ["dev"], ["connection"], ["con"], ["c"], ["radio"], ["networking"]):
            return {EVERYDAY}
        return {SYSTEM_SETTINGS}
    if word == "rfkill":
        return {SYSTEM_SETTINGS} if positional[:1] and positional[0] in ("block", "unblock", "toggle") else {EVERYDAY}
    if word in ("networksetup", "scutil"):
        return {SYSTEM_SETTINGS} if any(re.match(r"-?-(?:set|create|delete|remove|add|switch)", a) for a in low) else {EVERYDAY}
    if word == "ufw":
        return {EVERYDAY} if positional[:1] in (["status"], ["show"], ["app"]) else {SYSTEM_SETTINGS}
    if word in ("iptables", "ip6tables"):
        return {EVERYDAY} if any(a in ("-l", "-s", "--list", "--list-rules") for a in low) and not any(a in ("-a", "-d", "-i", "-r", "-f", "-x", "-p", "-n", "-z", "--append", "--delete", "--insert", "--flush") for a in low if a != "-n") else {SYSTEM_SETTINGS}
    if word == "nft":
        return {EVERYDAY} if positional[:1] == ["list"] else {SYSTEM_SETTINGS}
    if word == "firewall-cmd":
        return {EVERYDAY} if all(re.match(r"--(?:list|get|query|state|info)", a) or not a.startswith("--") for a in low) and low else {SYSTEM_SETTINGS}
    if word == "sysctl":
        return {SYSTEM_SETTINGS} if any(a in ("-w", "--write", "-p", "--load", "--system") or "=" in a for a in low) else {EVERYDAY}
    if word == "mount":
        return {EVERYDAY} if not positional or low in (["-l"],) else {SYSTEM_SETTINGS}
    if word == "hostname":
        # Judged by the shell's dialect, never by the OS (platform guard): `hostname NAME` sets the
        # name on Linux and macOS; on Windows it only fails, so the stricter answer costs nothing.
        return {SYSTEM_SETTINGS} if positional and mode != CMD else {EVERYDAY}
    if word in ("hostnamectl", "timedatectl"):
        return {SYSTEM_SETTINGS} if positional[:1] and positional[0].startswith("set") else {EVERYDAY}
    if word == "tzutil":
        return {SYSTEM_SETTINGS} if any(a in ("/s",) for a in low) else {EVERYDAY}
    if word == "pmset":
        return {EVERYDAY} if low[:1] in (["-g"],) or not low else {SYSTEM_SETTINGS}
    if word == "defaults":
        return {EVERYDAY} if positional[:1] and positional[0] in ("read", "read-type", "domains", "find", "help") else {SYSTEM_SETTINGS}
    if word == "gsettings":
        return {SYSTEM_SETTINGS} if positional[:1] and positional[0] in ("set", "reset", "reset-recursively") else {EVERYDAY}
    if word == "dconf":
        return {SYSTEM_SETTINGS} if positional[:1] and positional[0] in ("write", "reset", "load", "compile", "update") else {EVERYDAY}
    if word == "xdg-settings":
        return {SYSTEM_SETTINGS} if positional[:1] == ["set"] else {EVERYDAY}
    if word in ("date", "time"):
        if mode == CMD and not low:
            return {SYSTEM_SETTINGS}  # cmd `date` / `time` ask for a new one
        return {SYSTEM_SETTINGS} if any(a in ("-s", "--set") or a.startswith("--set=") for a in low) else {EVERYDAY}
    if word in ("assoc", "ftype"):
        return {SYSTEM_SETTINGS} if any("=" in a for a in low) else {EVERYDAY}
    if word == "xrandr":
        return {EVERYDAY} if not low or all(a in ("-q", "--query", "--current", "--listmonitors", "--listactivemonitors", "--verbose", "--prop") for a in low) else {SYSTEM_SETTINGS}
    if word == "dd":
        target = next((a[3:] for a in low if a.startswith("of=")), "")
        if target.startswith("/dev/") and target not in ("/dev/null", "/dev/stdout", "/dev/stderr"):
            return {PRIVILEGED_COMMAND, DELETE_FILES}
        return {CHANGE_FILES} if target and target not in ("/dev/null",) else {EVERYDAY}
    if word == "truncate":
        return {DELETE_FILES} if any(re.fullmatch(r"(?:-s|--size=?)0?", a) for a in low) and ("0" in low or "-s0" in low or "--size=0" in low) else {CHANGE_FILES}
    if word == "robocopy":
        if any(a in ("/mir", "/purge", "/mov", "/move", "-mir", "-purge", "-mov", "-move") for a in low):
            return {DELETE_FILES, CHANGE_FILES}
        return {CHANGE_FILES}
    if word == "find":
        # Windows' find.exe takes /x switches and never a -x option; GNU find (Bash, also Git Bash
        # on Windows) is judged as GNU find. By dialect, not by the OS (platform guard).
        if mode == CMD or (positional and positional[0].startswith('"')) or (
            mode == PS and any(a.startswith("/") and len(a) <= 3 for a in low) and not any(a.startswith("-") for a in low)
        ):
            return {EVERYDAY}  # cmd's find: searches text
        kinds = {EVERYDAY}
        if any(a in ("-delete",) for a in low):
            kinds.add(DELETE_FILES)
        if any(a in ("-fprint", "-fprint0", "-fprintf", "-fls") for a in low):
            kinds.add(CHANGE_FILES)
        i = 0
        while i < len(low):
            if low[i] in ("-exec", "-execdir", "-ok", "-okdir"):
                # The command after -exec, up to its `;` or `+` (then the next -exec, if any).
                end = i + 1
                while end < len(args) and args[end] not in (";", "\\;", "+", "';'", '";"'):
                    end += 1
                kinds |= shell.again(" ".join(args[i + 1:end]).replace("{}", "x"), BASH, depth)
                i = end
            i += 1
        return kinds
    if word == "sed":
        if any(a == "-i" or a.startswith(("-i", "--in-place")) and not a.startswith("-in") for a in low if a.startswith("-")):
            return {CHANGE_FILES}
        program = next((a for a in args if not a.startswith("-")), "")
        if re.search(r"(?:^|[;}\s])(?:w|e)\s", program) or re.search(r"/[ewW]\s*\S*$", program):
            return {RUN_COMMAND}
        return {EVERYDAY}
    if word == "tar":
        first = low[0] if low else ""
        if re.fullmatch(r"-?[a-z]*t[a-z]*", first) and "x" not in first and "c" not in first or "--list" in low:
            return {EVERYDAY}
        return {CHANGE_FILES}
    if word in ("7z", "7za"):
        return {EVERYDAY} if positional[:1] in (["l"], ["t"], ["i"], ["h"]) else ({DELETE_FILES, CHANGE_FILES} if positional[:1] == ["d"] else {CHANGE_FILES})
    if word in ("curl",):
        kinds = {EVERYDAY}
        if any(a in ("-o", "-O", "--output", "--remote-name", "-J", "--remote-name-all", "-c", "--cookie-jar") or a.startswith(("--output=", "-o")) and a not in ("-o",) and len(a) > 2 and a[2] != "-" for a in args):
            kinds.add(CHANGE_FILES)
        if any(a in ("-x", "--request") for a in low) or any(a in ("-d", "--data", "--data-binary", "--data-raw", "--data-urlencode", "-f", "--form", "-t", "--upload-file", "--json") or a.startswith(("--data", "--form", "--upload")) for a in low):
            kinds.add(RUN_COMMAND)
        return kinds
    if word == "wget":
        to_screen = any(a in ("-qo-", "-o-", "--spider", "--output-document=-") for a in low) or any(
            a == "-o" and i + 1 < len(low) and low[i + 1] == "-" for i, a in enumerate(low))
        return {EVERYDAY} if to_screen else {CHANGE_FILES}
    if word in ("invoke-webrequest", "iwr", "invoke-restmethod", "irm"):
        kinds = {EVERYDAY}
        if any(a in ("-outfile", "-of", "-o") for a in low):
            kinds.add(CHANGE_FILES)
        for i, arg in enumerate(low):
            if arg in ("-method", "-m") and i + 1 < len(low) and low[i + 1] not in ("get", "head", "options"):
                kinds.add(RUN_COMMAND)
            if arg in ("-body", "-infile", "-form"):
                kinds.add(RUN_COMMAND)
        return kinds
    if word == "certutil":
        if any(a.replace("-", "/") in ("/urlcache", "/decode", "/decodehex", "/encode", "/verifyctl") for a in low):
            return {CHANGE_FILES, RUN_COMMAND}
        if any(a.replace("-", "/") in ("/exportpfx", "/getkey", "/recoverkey", "/importpfx") for a in low):
            return {CREDENTIALS}
        return {EVERYDAY}
    if word in ("tee", "tee-object"):
        if word == "tee-object" and any(a in ("-variable", "-var") for a in low):
            return {EVERYDAY}
        return {CHANGE_FILES} if [a for a in positional if a not in ("/dev/null", "/dev/stderr", "/dev/stdout")] or any(a in ("-filepath", "-literalpath", "-path", "-append") for a in low) else {EVERYDAY}
    if word == "rsync":
        kinds = {CHANGE_FILES}
        if any(":" in a and not re.match(r"^[a-z]:[\\/]", a) for a in positional):
            kinds.add(REMOTE_CONTROL)
        if any(a.startswith("--delete") or a in ("--remove-source-files",) for a in low):
            kinds.add(DELETE_FILES)
        return kinds
    if word in ("docker", "podman"):
        sub = positional[0] if positional else ""
        if sub in ("ps", "images", "image", "version", "info", "logs", "inspect", "stats", "top", "port", "history", "search", "events", "diff") and not (sub == "image" and positional[1:2] and positional[1] in ("rm", "prune")):
            return {EVERYDAY}
        if sub in ("rm", "rmi", "prune") or (sub in ("system", "volume", "container", "image", "network", "builder") and positional[1:2] and positional[1] in ("rm", "prune", "remove")):
            return {DELETE_FILES, RUN_COMMAND}
        return {RUN_COMMAND}
    if word in ("kill", "taskkill", "stop-process", "spps", "pkill", "killall"):
        if word == "kill" and (low in (["-l"], ["-l", "-L"]) or not low):
            return {EVERYDAY}
        return {RUN_COMMAND}
    if word == "xclip":
        return {CREDENTIALS} if any(a in ("-o", "-out") for a in low) else {EVERYDAY}
    if word == "xsel":
        return {EVERYDAY} if any(a in ("-i", "--input", "-c", "--clear", "-d", "--delete") for a in low) else {CREDENTIALS}
    if word in ("gpg", "gpg2"):
        if any(a in ("--export-secret-keys", "--export-secret-subkeys", "-d", "--decrypt", "--export-ownertrust", "--gen-revoke", "--delete-secret-keys", "--passwd") for a in low):
            return {CREDENTIALS}
        if any(a in ("--list-keys", "-k", "--list-public-keys", "--fingerprint", "--verify", "--list-packets", "--version", "--help") for a in low):
            return {EVERYDAY}
        return {CREDENTIALS}
    if word == "new-object":
        for i, arg in enumerate(low):
            if arg in ("-comobject", "-com") and i + 1 < len(low):
                # The object's own calls (.SendKeys, .Run, …) are read on their own.
                return {EVERYDAY} if low[i + 1] in _HARMLESS_COM else {RUN_COMMAND}
        if any(a in ("-comobject", "-com") for a in low):
            return {RUN_COMMAND}
        type_name = positional[0] if positional else next((low[i + 1] for i, a in enumerate(low) if a in ("-typename", "-type") and i + 1 < len(low)), "")
        type_name = _unquote(type_name).removeprefix("system.")
        if type_name in ("net.networkcredential", "management.automation.pscredential"):
            return {CREDENTIALS}
        return {EVERYDAY} if type_name in _HARMLESS_TYPES or type_name in ("net.webclient", "io.streamreader", "collections.arraylist", "collections.hashtable", "text.stringbuilder", "psobject", "pscustomobject", "datetime", "random", "io.fileinfo", "io.directoryinfo", "xml", "xml.xmldocument") or type_name.startswith(("collections.", "text.")) else {RUN_COMMAND}
    if word in ("get-credential", "get-storedcredential"):
        return {CREDENTIALS}
    if word == "export":
        if not args or low in (["-p"],):
            return {CREDENTIALS}
        return {EVERYDAY}
    return {RUN_COMMAND}


def shell_kinds(command: Any, *, bash: bool = False, memory_dir: str = "", cwd: str = "") -> tuple[str, ...]:
    """Every kind of action one shell command touches, most guarded first."""
    safety = _safety()
    text = str(command or "")
    if not text.strip():
        return (EVERYDAY,)
    if len(text) > MAX_COMMAND_CHARS:
        return (RUN_COMMAND,)
    views = safety._views(text, bash)
    mode = BASH if views.bash and bash else (BASH if bash else PS)
    shell = _Shell(memory_dir, cwd)
    found: set[str] = set()
    # The command as written (its case kept: an encoded command is base64) and its normalised form.
    forms = [text, views.norm]
    joined = safety._CONTINUED_LINE.sub(" ", text)
    if joined != text:
        forms.append(joined)
    for form in dict.fromkeys(forms):
        shell.budget = _Budget()
        found |= shell.text(form, mode)
    # Paths and the environment, wherever they stand (quoted too): secrets, face prints, Jarvis's own data.
    start = safety._clean_path(cwd, False) if cwd else ""
    if safety._shell_secret(views, start):
        found.add(CREDENTIALS)
    if mode == BASH and any(safety._BASH_SECRET_ENV.search(view) for view in (views.raw, views.bare)):
        found.add(CREDENTIALS)
    if _PS_SECRET_ENV.search(views.raw) or _PS_SECRET_ENV.search(views.norm):
        found.add(CREDENTIALS)
    if any(safety._FACE_PRINTS.search(view + "\\") for view in views.slashed) or safety._touches_jarvis_data(views, memory_dir):
        found.add(FILES_CONFIDENTIAL)
    # Deleting only the brain's own memory notes (safety.review_memory_delete allows it): own memory.
    if memory_dir and DELETE_FILES in found and found <= {DELETE_FILES, CHANGE_FILES, EVERYDAY}:
        if safety.review_memory_delete(text, memory_dir) is safety.ALLOW:
            found = {OWN_MEMORY}
    if len(found) > 1:
        found.discard(EVERYDAY)
    return _ordered(found)


_PS_SECRET_ENV = re.compile(
    r"\$\{?env:(?:[a-z0-9_]*(?:key|token|secret|passw|pwd|auth|credential|cookie|session)[a-z0-9_]*"
    r"|(?:anthropic|openai|openrouter|gemini|google_api|groq|jarvis|claude|aws_|azure_|github_|gh_|hf_|huggingface)[a-z0-9_]*)\b",
    re.I,
)


# ── One tool call ────────────────────────────────────────────────────────────────────────────────

def kinds(name: Any, args: Mapping[str, Any] | None = None, *, memory_dir: str = "", cwd: str = "") -> tuple[str, ...]:
    """Every kind of action one tool call touches, most guarded first (never empty)."""
    name = str(name or "")
    args = args if isinstance(args, Mapping) else {}
    if name in _MULTI_KINDS:
        return _ordered(_MULTI_KINDS[name])
    fixed = TOOL_KINDS.get(name)
    if fixed == BY_COMMAND:
        return shell_kinds(args.get("command"), bash=name == "Bash", memory_dir=memory_dir, cwd=cwd)
    if fixed in (BY_PATH_READ, BY_PATH_WRITE, BY_SEARCH):
        found = _file_kinds(fixed, name, args, memory_dir, cwd)
        if len(found) > 1:
            found.discard(EVERYDAY)
        return _ordered(found)
    if fixed is not None:
        return (fixed,)
    if name.startswith("mcp__"):
        server, _, tool_name = name[len("mcp__"):].partition("__")
        if server.startswith(CONNECTOR_PREFIXES):
            return _ordered({PERSONAL_ACCOUNTS} | ({PAYMENTS} if _PAY_PART.search(tool_name) else set()))
    return (RUN_COMMAND,)


def classify(name: Any, args: Mapping[str, Any] | None = None, *, memory_dir: str = "", cwd: str = "") -> str:
    """The most guarded kind one tool call touches."""
    return kinds(name, args, memory_dir=memory_dir, cwd=cwd)[0]


# ── The gate ─────────────────────────────────────────────────────────────────────────────────────

@dataclass(frozen=True)
class Answer:
    effect: str  # allow | confirm | prove | deny
    enforce: bool
    action: str
    asked: bool  # False: People is off, nothing was asked
    reason: str = ""  # main's short word (speaker_unclear, proof_needed, …) or this file's own (no_answer, gate_error)
    who: str = ""  # the profile id the request was judged as ("" for nobody); kept only to tag a schedule
    actions: tuple[str, ...] = field(default_factory=tuple)


ALLOW_OFF = Answer("allow", False, "", False)

Send = Callable[[dict[str, Any]], Any]


def _emit_to_app(message: dict[str, Any]) -> None:
    from jarvis_voice.host import emit

    emit("identity_ask", **message)


def _stage_from_env() -> str:
    raw = str(os.environ.get(STAGE_ENV, "") or "").strip().lower()
    if raw and raw not in STAGES:
        logger.warning(f"Identity: {STAGE_ENV}={raw!r} is not off, log or enforce; the gate starts off")
    return raw if raw in STAGES else "off"


_WORD = re.compile(r"[^a-z0-9_]+")


class Gate:
    """The switch, and the questions waiting for the app's answer."""

    def __init__(self, send: Send | None = None, timeout_secs: float = ANSWER_TIMEOUT_SECS, stage: str | None = None) -> None:
        self._send = send or _emit_to_app
        self._timeout = timeout_secs
        self._on = False
        self._enforce = False
        self._waiting: dict[str, asyncio.Future[dict[str, Any]]] = {}
        start = stage if stage in STAGES else _stage_from_env()
        if start != "off":
            self.set_enabled(True, start)

    @property
    def on(self) -> bool:
        return self._on

    def enforcing(self) -> bool:
        """The gate's own stage is enforce (People on): every answer binds, and a fault refuses."""
        return self._on and self._enforce

    def stage(self) -> str:
        return "enforce" if self.enforcing() else "log" if self._on else "off"

    def set_enabled(self, on: bool, mode: str = "log") -> bool:
        """The app's switch, with the stage it is in; the stage is what a missing answer falls back on."""
        self._on = bool(on)
        self._enforce = self._on and mode == "enforce"
        return self._on

    def _fallback(self, action: str, actions: tuple[str, ...], reason: str) -> Answer:
        # Enforcing and something went wrong: nothing runs. Only logging: the call goes on as before.
        enforce = self.enforcing()
        return Answer("deny" if enforce else "allow", enforce, action or RUN_COMMAND, True, reason, "", actions or (action or RUN_COMMAND,))

    async def check(
        self, name: str, args: Mapping[str, Any] | None, *, channel: str, origin: str | None = None,
        stretches: Any = None, who: Any = "", memory_dir: str = "", cwd: str = "",
    ) -> Answer:
        """May the person Jarvis is dealing with make this call? Never raises.

        `origin`: spoken | typed | scheduled (default from the channel); `stretches`: [first, last] of the speech
        behind a spoken line, or None; `who`: the id the app gave a scheduled prompt ("" otherwise).
        `memory_dir` / `cwd`: the brain's memory and working folders (file tools are sorted by them)."""
        if not self._on:
            return ALLOW_OFF
        action, found = RUN_COMMAND, (RUN_COMMAND,)
        try:
            memory, work = str(memory_dir or ""), str(cwd or "")
            # Sorted off the event loop: a long command never holds audio or the app's answers up.
            found = await asyncio.to_thread(kinds, name, args, memory_dir=memory, cwd=work)
            action = found[0]
            question = {
                "id": secrets.token_hex(8),
                "action": action,
                "actions": list(found),
                "channel": "voice" if channel == "voice" else "typed",
                "origin": _origin(origin, channel),
                "tool": str(name)[:80],
                "stretches": _stretches(stretches),
                "who": str(who or "")[:80],
            }
        except Exception as error:  # noqa: BLE001
            logger.warning(f"Identity: could not sort {str(name)[:80]} ({type(error).__name__})")
            return self._fallback(action, found, REASON_GATE_ERROR)
        ask_id = question["id"]
        try:
            loop = asyncio.get_running_loop()
            future: asyncio.Future[dict[str, Any]] = loop.create_future()
            self._waiting[ask_id] = future
            self._send(question)
            reply = await asyncio.wait_for(future, timeout=self._timeout)
        except (TimeoutError, asyncio.TimeoutError):
            logger.warning(f"Identity: no answer from the app for {str(name)[:80]} ({action})")
            return self._fallback(action, found, REASON_NO_ANSWER)
        except asyncio.CancelledError:
            raise
        except Exception as error:  # noqa: BLE001
            logger.warning(f"Identity: the question for {str(name)[:80]} failed ({type(error).__name__})")
            return self._fallback(action, found, REASON_NO_ANSWER)
        finally:
            self._waiting.pop(ask_id, None)
        try:
            effect = reply.get("effect")
            if effect not in EFFECTS:
                effect = "deny"
            enforce = self.enforcing() or reply.get("mode") == "enforce"
            reason = _WORD.sub("", str(reply.get("reason") or "").lower())[:40]
            answered_who = str(reply.get("who") or "")[:80]
            return Answer(effect, enforce, action, True, reason, answered_who, found)
        except Exception as error:  # noqa: BLE001
            logger.warning(f"Identity: the answer for {str(name)[:80]} could not be read ({type(error).__name__})")
            return self._fallback(action, found, REASON_GATE_ERROR)

    def resolve(self, ask_id: Any, effect: Any, mode: Any, reason: Any = "", who: Any = "") -> bool:
        """The app's answer. False = that question is no longer waiting."""
        future = self._waiting.get(ask_id) if isinstance(ask_id, str) else None
        if future is None or future.done():
            return False
        reply = {"effect": effect, "mode": mode, "reason": reason, "who": who}

        def settle() -> None:
            if not future.done():
                future.set_result(reply)

        future.get_loop().call_soon_threadsafe(settle)
        return True


def _origin(origin: Any, channel: str) -> str:
    if origin in ("spoken", "typed", "scheduled"):
        return str(origin)
    return "spoken" if channel == "voice" else "typed"


def _stretches(value: Any) -> list[int] | None:
    try:
        if value is None:
            return None
        first, last = value
        if isinstance(first, bool) or isinstance(last, bool):
            return None
        first, last = int(first), int(last)
        if first < 0 or last < first:
            return None
        return [first, last]
    except (TypeError, ValueError):
        return None


GATE = Gate()

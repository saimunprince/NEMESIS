"""Part of jarvis_voice/safety.py: tools other than the shell: file-tool helpers, the workspace and Jarvis Browser tools, web
addresses, and the table that names every tool.

Moved out of safety.py as it stood, with no change to a rule, a pattern, a reason or an order.
Nothing here reads a name that a test replaces on `jarvis_voice.safety` (ENGINE_DIR, _long_path,
_roots, ...): what reads those stays in safety.py, which imports every name of this module, so
`safety.<name>` is what it always was. Use these names through `jarvis_voice.safety`.
"""

from __future__ import annotations

import ipaddress
import json
import re
import unicodedata

from typing import Any, Iterable

from jarvis_voice.safety_words import (
    IS_WINDOWS, _IS_MAC, SHELL_TOOLS, WRITE_TOOLS, READ_TOOLS, SCREEN_TEXT_TOOLS, Verdict, ALLOW, _deny,
    HIDDEN_CHARS_WHY, _WINDOWS_FILE_WHY, _LINUX_FILE_WHY, _MAC_FILE_WHY, _LOCAL_ADDRESS_WHY,
)
from jarvis_voice.safety_paths import _SECRET_SAMPLES

# ── File tools ────────────────────────────────────────────────────────────────

_IMAGE_EXT = (".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".heic")
_KEYISH_PATTERN = re.compile(
    r"key|token|secret|passw|pwd|credential|cookie|bearer|private|auth|sk-|aiza|ghp_|xox[bp]|-----begin"
)
_SECRET_LINES = (
    "OPENAI_API_KEY=" + "sk-" + "proj" + "x" * 20,
    "password: " + "hunter" + "22",
    "Authorization: " + "Bearer " + "abc" + ".def",
    "-----" + "BEGIN RSA PRIVATE KEY" + "-----",
    '"token": "' + "ghp_" + "y" * 20 + '"',
    "aws_secret_access_key = " + "z" * 20,
    "GOOGLE_API_KEY=" + "AI" + "za" + "q" * 20,
    "export GITHUB_" + "TOKEN=" + "w" * 20,
)
_SECRET_FILTER_WORDS = re.compile(r"env|key|pem|pfx|p12|ppk|cred|secret|token|ssh|id_|netrc|npmrc|pypirc|kdbx|cookie|login|passw")


def _filters(glob: str) -> list[str]:
    braces = re.search(r"\{([^{}]*)\}", glob)
    if not braces:
        return [glob]
    return [glob[:braces.start()] + option + glob[braces.end():] for option in braces.group(1).split(",")]


def _grep_prints_secrets(tool_input: dict) -> bool:
    """A content Grep for key-like text that does not say which files to read."""
    if str(tool_input.get("output_mode") or "") != "content":
        return False
    pattern = str(tool_input.get("pattern") or "")
    keyish = bool(_KEYISH_PATTERN.search(pattern.lower()))
    if not keyish:
        try:
            compiled = re.compile(pattern, re.IGNORECASE)
            keyish = any(compiled.search(line) for line in _SECRET_LINES)
        except re.error:
            keyish = False
    if not keyish:
        return False
    kind = str(tool_input.get("type") or "").strip().lower()
    if kind == "json":
        return True
    glob = str(tool_input.get("glob") or "").strip()
    if not glob:
        return not kind
    for option in _filters(glob.lower()):
        last = option.replace("\\", "/").rsplit("/", 1)[-1]
        if not last.strip("*.") or last in ("*", "*.*"):
            return True
        if _SECRET_FILTER_WORDS.search(last):
            return True
        regex = re.compile("".join(".*" if c == "*" else "." if c == "?" else re.escape(c) for c in last) + r"\Z")
        if any(regex.match(sample) for sample in _SECRET_SAMPLES):
            return True
    return False


def _system_file_why() -> str:
    if IS_WINDOWS:
        return _WINDOWS_FILE_WHY
    return _MAC_FILE_WHY if _IS_MAC else _LINUX_FILE_WHY


# ── Workspace, Jarvis Browser and map servers ─────────────────────────────────

WORKSPACE_TOOL_PREFIXES: dict[str, frozenset[str]] = {
    "mcp__workspace__": frozenset({
        "workspace_list", "workspace_create", "workspace_close", "workspace_switch", "workspace_rename",
        "workspace_duplicate", "workspace_reorder", "workspace_restore", "workspace_get_state",
        "workspace_open_panel", "workspace_close_panel",
    }),
    "mcp__jarvis_browser__": frozenset({
        "browser_open", "browser_search", "browser_new_tab", "browser_close_tab", "browser_switch_tab",
        "browser_get_tabs", "browser_read_page", "browser_click", "browser_type", "browser_press", "browser_scroll",
        "browser_screenshot", "browser_back", "browser_forward", "browser_reload", "browser_bookmark",
        "browser_get_history",
    }),
    "mcp__geomap__": frozenset({
        "map_open", "map_search_location", "map_geocode", "map_reverse_geocode", "map_add_marker",
        "map_remove_marker", "map_set_view", "map_draw_area", "map_calculate_distance", "map_find_route",
        "map_save_location", "map_get_state",
    }),
}
_URL_TOOLS = frozenset({"browser_open", "browser_new_tab", "workspace_open_panel"})
_CONTROL_CHARS = re.compile(r"[\x00-\x1f\x7f]")
_COMMAND_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def _looks_secret(text: str) -> bool:
    from jarvis_voice import audit

    return audit.redact(text) != text


def workspace_tool_verdict(tool_name: str, tool_input: dict) -> Verdict | None:
    """Explicit rules for the workspace, browser and map servers (None for other tools)."""
    for prefix, allowed in WORKSPACE_TOOL_PREFIXES.items():
        if not str(tool_name or "").startswith(prefix):
            continue
        short = str(tool_name)[len(prefix):]
        if short not in allowed:
            return _deny(f"{short or 'that'} is not one of Jarvis's workspace, browser or map tools")
        args = tool_input if isinstance(tool_input, dict) else {}
        url = args.get("url")
        if short in _URL_TOOLS and isinstance(url, str) and url.strip():
            why = web_address_refusal(url)
            if why:
                return _deny(why)
        if short == "browser_type":
            text = str(args.get("text") or "")
            if _CONTROL_CHARS.search(text):
                return _deny(HIDDEN_CHARS_WHY)
            if text and _looks_secret(text):
                return _deny("the text looks like a password, key or token, and Jarvis never types those into a web page")
        if short == "browser_search":
            query = str(args.get("query") or "")
            if query and _looks_secret(query):
                return _deny("the search looks like it holds a password, key or token, and it would leave this PC")
        return ALLOW
    return None


_PRIVATE_SUFFIXES = (".localhost", ".local", ".internal", ".lan", ".home.arpa")
_PRIVATE_V4 = tuple(ipaddress.ip_network(net) for net in (
    "0.0.0.0/8", "127.0.0.0/8", "10.0.0.0/8", "192.168.0.0/16", "169.254.0.0/16", "172.16.0.0/12", "100.64.0.0/10",
))


def _ipv4_number(host: str) -> int | None:
    """The address a host means as the C library reads it: 127.1, 0x7f000001, 0177.0.0.1 ..."""
    parts = host.split(".")
    if not 1 <= len(parts) <= 4:
        return None
    numbers = []
    for part in parts:
        if re.fullmatch(r"0x[0-9a-f]*", part):
            numbers.append(int(part[2:] or "0", 16))
        elif re.fullmatch(r"0[0-7]+", part):
            numbers.append(int(part, 8))
        elif re.fullmatch(r"\d+", part):
            numbers.append(int(part))
        else:
            return None
    *head, last = numbers
    if any(n > 255 for n in head) or last >= 256 ** (5 - len(numbers)):
        return None
    value = 0
    for n in head:
        value = value * 256 + n
    return value * 256 ** (4 - len(head)) + last if head else last


def _private_v4(number: int) -> bool:
    address = ipaddress.IPv4Address(number)
    return any(address in net for net in _PRIVATE_V4)


def _private_host(host: str) -> bool:
    if not host or host == "localhost" or host.endswith(_PRIVATE_SUFFIXES):
        return True
    if host.isdigit():
        return True
    number = _ipv4_number(host)
    if number is not None:
        return _private_v4(number)
    if ":" in host:
        try:
            address = ipaddress.IPv6Address(host.split("%", 1)[0])
        except ValueError:
            return False
        if address.ipv4_mapped is not None:
            return _private_v4(int(address.ipv4_mapped))
        if int(address) >> 32 == 0:  # ::a.b.c.d (also :: and ::1)
            return True
        return (address.is_loopback or address.is_unspecified or address.is_link_local or address.is_site_local
                or address in ipaddress.ip_network("fc00::/7"))
    return False


def web_address_refusal(url: str) -> str:
    """Why an address may never open in the Jarvis Browser, or ""."""
    text = str(url or "")
    if not text.strip():
        return ""
    if re.search(r"[\x00-\x1f\x7f]", text):
        return "the address hides control characters"
    text = text.strip()
    scheme = re.match(r"^([a-z][a-z0-9+.-]*):", text, re.IGNORECASE)
    if not scheme:
        return ""
    rest = text[scheme.end():]
    if scheme.group(1).lower() not in ("http", "https") or not rest.startswith("//"):
        return f"only public http(s) pages open in the Jarvis Browser, not {scheme.group(1).lower()}: addresses"
    authority = re.split(r"[/?#\\]", rest[2:], 1)[0]
    if "@" in authority:
        return "an address with a user name or password in it is refused"
    if authority.startswith("["):
        host = authority[1:].split("]", 1)[0]
    elif authority.count(":") == 1:
        host = authority.split(":", 1)[0]
    else:
        host = authority
    host = host.rstrip(".").lower()
    return _LOCAL_ADDRESS_WHY if _private_host(host) else ""


# ── Every tool by name ────────────────────────────────────────────────────────
# A tool is allowed only when it is listed here as "allow": its own module, the app or the gates in
# agent.py hold its checks. "ask" tools, and every tool that is not listed, need the user's yes on
# screen each time (tests/test_safety_tool_table.py fails when a shipped tool is missing here).

TOOL_ALLOW = "allow"
TOOL_ASK = "ask"
UNLISTED_TOOL_WHY = "Jarvis has no safety rule for this tool, so it runs only after they approve it on screen"


def _tool_rows(prefix: str, names: str, kind: str = TOOL_ALLOW) -> dict[str, str]:
    return {prefix + name: kind for name in names.split()}


TOOL_CLASSES: dict[str, str] = {
    # Claude Code's own tools. The shell, file and search tools are reviewed above by what they do.
    **_tool_rows("", "PowerShell Bash Read Glob Grep Write Edit MultiEdit NotebookEdit"),
    **_tool_rows("", "WebSearch WebFetch TaskStop KillShell KillBash BashOutput TaskOutput CronCreate CronList CronDelete "
                  "Skill TodoWrite ToolSearch ExitPlanMode AskUserQuestion"),
    # Ask: they read by a path the file review above does not see (LS, NotebookRead), hand the work to a
    # sub-agent (Task, Agent), or read from any connected server (the MCP resource tools).
    **_tool_rows("", "LS NotebookRead Task Agent ListMcpResourcesTool ReadMcpResourceTool", TOOL_ASK),
    # The app's tools (mcp__jarvis__*): the app runs them and asks on screen itself where one changes
    # something outside (send_mail, add_calendar_event, home_action, guarded controls of operate_app).
    **_tool_rows("mcp__jarvis__",
              "remember recall forget correct_memory memory follow_up past_conversations query_recent_chat remember_photo "
              "remember_face manage_notes manage_tasks manage_routines context_reminder web_search watch_page play_media "
              "media_control open_info_panel close_panel show_screen show_visual show_card send_notification "
              "today_headline_print_tool ask_user end_session load_skill change_look switch_character interpreter_mode "
              "quiet_mode quick_command home_state clipboard_write clipboard_read take_screenshot look_at_camera operate_app "
              "save_skill home_action read_calendar add_calendar_event search_mail read_mail draft_mail send_mail "
              "find_free_time meeting_prep track_reply snooze_mail mail_reminders what_did_i_miss search_my_documents "
              "agent_task_stop agent_task_status"),
    # Ask: not on the app's approved tool surface, and they send a message to someone or start
    # unattended work on this PC; no approval of their own is known here.
    **_tool_rows("mcp__jarvis__", "send_message send_whatsapp whatsapp_send message_phone agent_task agent_task_update "
                               "agent_task_resume", TOOL_ASK),
    # The engine's own servers. Screen hands (screen.py, windows_tools.py, vision/, draw.py, walkthrough.py).
    **_tool_rows("mcp__computer__",
              "screenshot zoom left_click double_click right_click triple_click mouse_move left_click_drag scroll type key "
              "wait find_elements click_element point_at guide_walkthrough draw_on_screen screen_lane read_screen_text "
              "wait_for_screen_change find_on_screen click_text list_windows focus_window minimise_window maximise_window "
              "restore_window move_window close_window launch_app"),
    **_tool_rows("mcp__browser__", "browse_open browse_read browse_click browse_type browse_press browse_scroll browse_back "
                                "browse_screenshot browse_close"),
    **_tool_rows("mcp__chrome__", "chrome_tabs chrome_read chrome_click chrome_type chrome_press chrome_scroll chrome_open "
                               "chrome_release"),
    **_tool_rows("mcp__docs__", "make_word make_spreadsheet make_slides add_to_document read_document"),
    **_tool_rows("mcp__attached__", "read_attached_file"),
    **_tool_rows("mcp__images__", "make_image edit_image"),
    **_tool_rows("mcp__memory__", "memory_remember memory_recall memory_forget"),
    **_tool_rows("mcp__lean__", "remember recall forget open"),
    **_tool_rows("mcp__research__", "deep_research past_research"),
    **_tool_rows("mcp__life__", "choose_my_name"),
    **_tool_rows("mcp__self__", "what_can_you_do self_state my_work"),
    **_tool_rows("mcp__phone__", "message_phone"),
    **_tool_rows("mcp__undo__", "undo_last_change list_recent_changes"),
    **_tool_rows("mcp__tasks__", "start_task steer_task task_status stop_task pause_task resume_task"),
    **_tool_rows("mcp__notes__", "notes_search notes_write"),
}
# The workspace, Jarvis Browser and map servers have their explicit lists above (WORKSPACE_TOOL_PREFIXES).
TOOL_CLASSES.update({prefix + name: TOOL_ALLOW for prefix, names in WORKSPACE_TOOL_PREFIXES.items() for name in names})
# A user-added connector (connectors.py): agent.py refuses a tool the connector does not list and asks
# by the connector's own rule.
_CONNECTOR_TOOL = ("mcp__ext_", "mcp__extl_")


def tool_class(tool_name: Any) -> str:
    """TOOL_ALLOW or TOOL_ASK for a tool by its full name; a tool in no table is TOOL_ASK."""
    name = str(tool_name or "")
    found = TOOL_CLASSES.get(name)
    if found is not None:
        return found
    return TOOL_ALLOW if name.startswith(_CONNECTOR_TOOL) else TOOL_ASK


def tool_question(tool_name: Any, tool_input: Any, limit: int = 200) -> str:
    """The approval banner for a TOOL_ASK call: the tool, and what it was given (secrets blanked)."""
    from jarvis_voice import audit

    name = " ".join(str(tool_name or "").split())[:80] or "(no name)"
    try:
        given = json.dumps(tool_input if isinstance(tool_input, dict) else {}, ensure_ascii=False, default=str)
    except (TypeError, ValueError):
        given = "{}"
    given = " ".join(audit.redact(given).split())
    if len(given) > limit:
        given = given[: limit - 1] + "…"
    known = "" if name in TOOL_CLASSES else " (Jarvis has no safety rule for it)"
    return f"Use the tool {name}{known}: {given}"


def _fields(tool_name: str) -> tuple[str, ...]:
    if tool_name in SHELL_TOOLS:
        return ("command",)
    if tool_name in READ_TOOLS or tool_name in WRITE_TOOLS:
        return ("file_path", "path", "notebook_path")
    if tool_name in SCREEN_TEXT_TOOLS:
        return ("text",)
    return ()


def _format_free(text: str) -> str:
    return "".join(char for char in text if unicodedata.category(char) != "Cf")

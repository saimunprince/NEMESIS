"""Tools on demand for the Gemini relay: send only the tools a request needs.

Every request of a conversation carried every tool (about 33,000 characters for the built-ins and
our servers, about 22,000 more for the app's tools), though one request uses a few. Here the tools
are sorted into groups:

  - Core, always sent: the CLI's own tools (Bash, Read, files …), the screen, memory, undo, self and
    the app's everyday tools (remember, web_search, show_card …). Anything not named below is core,
    so a new tool is never hidden by accident.
  - On demand: mail, calendar, documents, pictures, research, background tasks, browsers, the map …
    A group goes along when
      * the recent words of the user name it (keywords, English, Bangla and Banglish),
      * a tool of it was already used in this conversation (it is in the history),
      * the model loaded it earlier in this conversation, or `tool_choice` names one of its tools.
    For anything else the model calls `load_tools` (a relay-only function, never seen by the CLI):
    the relay adds those groups and asks Gemini again inside the same request (gemini_relay.events).

A call to a tool that was not sent still runs: the relay's name map has every tool, and the CLI has
them all. `JARVIS_VOICE_ALL_TOOLS=1` sends every tool as before.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
from collections import OrderedDict
from typing import Any

LOAD_TOOL = "load_tools"
# Below this many characters of on-demand tools everything is sent: the saving is not worth a step.
MIN_DEFERRED_CHARS = 3_000
# How many recent user texts the keywords are looked for in.
RECENT_TEXTS = 3
MAX_CONVERSATIONS = 64

# CLI built-ins that are on demand (everything else built in is core).
_BUILTIN_GROUPS = {"CronCreate": "schedule", "CronDelete": "schedule", "CronList": "schedule"}
# MCP servers that are core; any other server is its own on-demand group (connectors too).
_CORE_SERVERS = frozenset({"lean", "self", "life", "phone", "undo", "memory", "computer"})
# The app's tools (server "jarvis"): these are on demand, the rest of the app's tools are core.
_APP_GROUPS = {
    "read_mail": "mail", "search_mail": "mail", "send_mail": "mail", "draft_mail": "mail",
    "snooze_mail": "mail", "track_reply": "mail", "mail_reminders": "mail",
    "read_calendar": "calendar", "add_calendar_event": "calendar", "find_free_time": "calendar", "meeting_prep": "calendar",
    "home_action": "home", "home_state": "home",
    "play_media": "media", "media_control": "media",
    "manage_routines": "schedule", "context_reminder": "schedule",
    "watch_page": "watch",
    "change_look": "persona", "switch_character": "persona", "interpreter_mode": "persona",
}
# One line per group for the `load_tools` description.
_ABOUT = {
    "schedule": "timed and repeating jobs, routines, reminders tied to a situation (simple reminders: follow_up)",
    "watch": "watch a web page and tell the user when it changes",
    "persona": "change Jarvis's look or character, interpreter mode",
    "mail": "read, search, draft and send email",
    "calendar": "calendar events, meetings, free time",
    "home": "smart home devices (lights, fans, AC)",
    "media": "play music and videos, pause, skip, volume",
    "docs": "make or change Word, Excel and PowerPoint files",
    "images": "make or edit pictures",
    "research": "deep research reports on the web",
    "tasks": "long jobs that run in the background",
    "browser": "open and read web pages, fill forms",
    "chrome": "the user's own Chrome: tabs, pages, clicks",
    "jarvis_browser": "Jarvis's visible browser in the app",
    "workspace": "the Visual Hub workspaces and panels",
    "geomap": "the map: places, routes, distances",
    "boards": "boards on USB (Arduino, ESP32): pins, sensors",
    "notes": "the user's notes folder: search and write notes",
}
_LATIN = {
    "schedule": r"remind\w*|alarm\w*|timer|every (?:day|morning|night|evening|week|hour|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|"
                r"daily|weekly|schedul\w*|in \d+ (?:min\w*|hours?|seconds?)|cron|mone kor\w*|routines?|when i (?:open|get back|am back)|after (?:the|my) call",
    "watch": r"watch\w*|keep an eye|monitor\w*|track\w*|tell me when|let me know when|price|changes?",
    "persona": r"look|looks|character|persona|avatar|theme|colou?r|outfit|interpret\w*|translat\w*|switch to|be (?:like|more)",
    "mail": r"e-?mails?|mail\w*|inbox|gmail|outlook|unread",
    "calendar": r"calendar|meetings?|appointments?|events?|free time|busy|schedule",
    "home": r"lights?|lamp|fan|ac|air ?con\w*|thermostat|home assistant|switch (?:on|off)|turn (?:on|off)|batti|bati",
    "media": r"play\w*|pause|music|songs?|spotify|youtube|volume|next track|skip|gaan|gan",
    "docs": r"word|docx|excel|xlsx|spreadsheet|sheet|powerpoint|pptx|slides?|presentation|documents?|report|cv|resume",
    "images": r"images?|pictures?|photos?|draw\w*|logo|poster|wallpaper|illustration|chobi|sketch",
    "research": r"research\w*|deep dive|investigat\w*|in depth|report|khoj\w*",
    "tasks": r"background|long job|task status|keep working|stop the task|pause the task|resume",
    "browser": r"browse\w*|website|web ?page|site|url|https?|\w+\.(?:com|org|net|io|bd)|link|form|log ?in|sign ?in",
    "chrome": r"chrome|tabs?|browser",
    "jarvis_browser": r"browser|website|web ?page",
    "workspace": r"workspaces?|panels?|visual hub|hub",
    "geomap": r"maps?|where is|location|route|directions?|distance|how far|near(?:by| me)?|kothay",
    "boards": r"arduino|esp32|esp8266|board|pins?|led|sensor|servo|relay module|usb device",
    "notes": r"notes?|notebook|obsidian",
}
_BENGALI = {
    "schedule": "রুটিন|মনে করিয়ে|রিমাইন্ড|এলার্ম|অ্যালার্ম|টাইমার|প্রতিদিন|প্রতি সকালে|মিনিট পর|ঘণ্টা পর",
    "mail": "মেইল|ইমেইল|ইমেল|ইনবক্স",
    "watch": "নজর|দাম|পরিবর্তন",
    "persona": "চরিত্র|চেহারা|অনুবাদ|দোভাষী|রং",
    "calendar": "ক্যালেন্ডার|মিটিং|অ্যাপয়েন্টমেন্ট",
    "home": "বাতি|লাইট|ফ্যান|পাখা|এসি",
    "media": "গান|বাজাও|ভিডিও|ভলিউম|থামাও",
    "docs": "ডকুমেন্ট|ওয়ার্ড|এক্সেল|স্লাইড|প্রেজেন্টেশন|রিপোর্ট",
    "images": "ছবি|লোগো|পোস্টার",
    "research": "গবেষণা|রিসার্চ|খোঁজ",
    "tasks": "ব্যাকগ্রাউন্ড",
    "browser": "ওয়েবসাইট|সাইট|লিংক|পেজ",
    "chrome": "ক্রোম|ট্যাব|ব্রাউজার",
    "jarvis_browser": "ব্রাউজার",
    "workspace": "প্যানেল|ওয়ার্কস্পেস",
    "geomap": "ম্যাপ|কোথায়|রাস্তা|দূরত্ব",
    "boards": "আরডুইনো|বোর্ড|সেন্সর",
    "notes": "নোট",
}
_PATTERNS = {
    group: re.compile("|".join(filter(None, (
        rf"\b(?:{_LATIN[group]})\b" if group in _LATIN else "",
        _BENGALI.get(group, ""),
    ))), re.IGNORECASE)
    for group in set(_LATIN) | set(_BENGALI)
}

# Groups the model loaded, per conversation (the CLI sends the whole conversation each time).
_loaded: OrderedDict[str, set[str]] = OrderedDict()


def enabled() -> bool:
    return os.environ.get("JARVIS_VOICE_ALL_TOOLS", "").strip().lower() not in ("1", "true", "yes", "on")


def group_of(name: str) -> str:
    """The tool's group ('' = core)."""
    if name in _BUILTIN_GROUPS:
        return _BUILTIN_GROUPS[name]
    if not name.startswith("mcp__"):
        return ""
    server, _, tool = name[5:].partition("__")
    if server == "jarvis":
        return _APP_GROUPS.get(tool, "")
    return "" if server in _CORE_SERVERS else server


def short_name(name: str) -> str:
    """"mcp__docs__make_word" -> "make_word"."""
    if name.startswith("mcp__"):
        return name[5:].partition("__")[2] or name
    return name


# The CLI's own notes in user messages (attribution, sandbox paths such as "scheduled_tasks.json"):
# not the user's words, so not looked at for keywords.
_REMINDER = re.compile(r"<system-reminder>.*?(?:</system-reminder>|$)", re.DOTALL)


def _texts(content: Any) -> list[str]:
    if isinstance(content, str):
        content = [{"type": "text", "text": content}]
    out = []
    for block in content if isinstance(content, list) else []:
        if isinstance(block, dict) and block.get("type") == "text":
            out.append(_REMINDER.sub("", str(block.get("text") or "")))
    return out


def conversation_key(body: dict[str, Any]) -> str:
    """The same for every request of one conversation: the system prompt and the first message."""
    messages = body.get("messages") or []
    first = messages[0].get("content") if messages and isinstance(messages[0], dict) else ""
    seed = json.dumps([body.get("system"), first], ensure_ascii=False, default=str)[:20_000]
    return hashlib.sha256(seed.encode("utf-8", "replace")).hexdigest()


def wanted_groups(body: dict[str, Any], groups: set[str]) -> set[str]:
    """On-demand groups this request should carry (of `groups`, the ones its tools belong to)."""
    out: set[str] = set()
    messages = [m for m in body.get("messages") or [] if isinstance(m, dict)]
    for message in messages:
        if message.get("role") == "assistant" and isinstance(message.get("content"), list):
            for block in message["content"]:
                if isinstance(block, dict) and block.get("type") == "tool_use":
                    out.add(group_of(str(block.get("name") or "")))
    recent: list[str] = []
    for message in reversed(messages):
        if message.get("role") != "user":
            continue
        texts = [text for text in _texts(message.get("content")) if text.strip()]
        if texts:
            recent.append("\n".join(texts))
        if len(recent) >= RECENT_TEXTS:
            break
    words = "\n".join(recent)
    for group in groups:
        pattern = _PATTERNS.get(group)
        if pattern is None:
            # A connector (server named by its id): its name, with _ and - as spaces.
            name = re.escape(group).replace("_", "[ _-]?").replace(r"\-", "[ _-]?")
            pattern = re.compile(rf"\b{name}\b", re.IGNORECASE)
        if pattern.search(words):
            out.add(group)
    choice = body.get("tool_choice") if isinstance(body.get("tool_choice"), dict) else {}
    if choice.get("type") == "tool" and choice.get("name"):
        out.add(group_of(str(choice["name"])))
    out |= _loaded.get(conversation_key(body), set())
    out.discard("")
    return out & groups


class Picker:
    """Which declarations go to Gemini for one request, and the `load_tools` step."""

    def __init__(self, body: dict[str, Any], declarations: list[dict[str, Any]], names: dict[str, str]) -> None:
        # declarations: every tool, Gemini-shaped; names: Gemini name -> the CLI's name.
        self.all = list(declarations)
        self._key = conversation_key(body)
        self._group = {str(d["name"]): group_of(names.get(str(d["name"]), str(d["name"]))) for d in self.all}
        groups = {g for g in self._group.values() if g}
        deferred_chars = sum(len(json.dumps(d, ensure_ascii=False)) for d in self.all if self._group[str(d["name"])])
        self.active = bool(
            enabled() and groups and deferred_chars >= MIN_DEFERRED_CHARS and LOAD_TOOL not in self._group
        )
        self.open: set[str] = wanted_groups(body, groups) if self.active else set(groups)
        self._names = names

    def closed(self) -> list[str]:
        """On-demand groups not sent now, in the order their tools came."""
        seen: list[str] = []
        for decl in self.all:
            group = self._group[str(decl["name"])]
            if group and group not in self.open and group not in seen:
                seen.append(group)
        return seen

    def declarations(self) -> list[dict[str, Any]]:
        sent = [d for d in self.all if self._group[str(d["name"])] in self.open or not self._group[str(d["name"])]]
        closed = self.closed()
        if self.active and closed:
            sent.append(self._load_declaration(closed))
        return sent

    def _load_declaration(self, closed: list[str]) -> dict[str, Any]:
        lines = []
        for group in closed:
            tools = [short_name(self._names.get(str(d["name"]), str(d["name"]))) for d in self.all if self._group[str(d["name"])] == group]
            about = _ABOUT.get(group, f"the {group} connector")
            lines.append(f"- {group}: {about} ({', '.join(tools)})")
        return {
            "name": LOAD_TOOL,
            "description": (
                "Only the everyday tools are loaded. When the request needs a tool from one of these groups, "
                "call this first with the group names, then call the tool itself:\n" + "\n".join(lines)
            ),
            "parametersJsonSchema": {
                "type": "object",
                "properties": {"groups": {"type": "array", "items": {"type": "string", "enum": closed}}},
                "required": ["groups"],
            },
        }

    def load(self, groups: Any) -> list[str]:
        """Open these groups for this request and the rest of the conversation; returns the ones added."""
        if isinstance(groups, str):
            groups = [groups]
        closed = self.closed()
        added = [g for g in (str(x).strip() for x in groups or []) if g in closed]
        self.open.update(added)
        if added:
            remembered = _loaded.setdefault(self._key, set())
            remembered.update(added)
            _loaded.move_to_end(self._key)
            while len(_loaded) > MAX_CONVERSATIONS:
                _loaded.popitem(last=False)
        return added

    def load_all(self) -> list[str]:
        return self.load(self.closed())

    def loaded_note(self, added: list[str]) -> str:
        if not added:
            return "Nothing new to load: those tools are already available. Call the tool you need."
        tools = [short_name(self._names.get(str(d["name"]), str(d["name"]))) for d in self.all if self._group[str(d["name"])] in added]
        return f"Loaded: {', '.join(tools)}. Call the one you need now."


def forget_all() -> None:
    """Tests only."""
    _loaded.clear()

"""Runtime capability self-awareness (W7).

Builds a short, true list of what Jarvis can do in this session, ONLY from the live
configuration (config.Settings): the brain and its provider, the voice lane, the tools
the brain is actually given, skills, memory, phone, reminders, language and listen mode.

Used twice:
  - `prompt_block` — a short "## What you can do right now" section in the agent's
    system prompt (available items only, stable for the whole session).
  - `full_text` — what the brain's `what_can_you_do` tool returns: every item,
    including the ones that are off, each with the reason.

Nothing here ever reads a key, a token or a gateway address: only names, flags and counts.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Mapping

from jarvis_voice import schedules

# The SDK's own tools that work on the PC (the rest of `agent_limits.tools` are helpers).
_PC_TOOLS = ("PowerShell", "Bash", "Read", "Write", "Edit", "Glob", "Grep")
_PROVIDER_NAMES = {
    "anthropic": "Anthropic (own key)",
    "gemini": "Google Gemini (own key)",
    "groq": "Groq (own key)",
    "openrouter": "OpenRouter (own key)",
    "cloud": "Jarvis Cloud",
}
_LANGUAGE_TEXT = {
    "auto": "You answer in English, and in Bangla while they speak Bangla.",
    "en": "You always answer in English.",
    "bn": "You always answer in Bangla.",
}
_AIM_TEXT = {
    "claude": "aiming by pixels on a screenshot",
    "grid": "aiming on a 0-1000 grid over each screenshot",
    "uitars": "aiming through UI-TARS from a description",
}
# The prompt block: heading + at most this many items + the tool line (6-12 lines in all).
MAX_BLOCK_ITEMS = 10
_MAX_LISTED_TOOLS = 8


@dataclass(frozen=True)
class Capability:
    id: str
    text: str  # one short English sentence
    available: bool
    reason: str = ""  # why it is off (only when not available)
    detail: tuple[str, ...] = field(default_factory=tuple)  # e.g. tool names, shown on request


def _names(items: list[str], limit: int = _MAX_LISTED_TOOLS) -> str:
    shown = ", ".join(items[:limit])
    return shown + (f" and {len(items) - limit} more" if len(items) > limit else "")


def _no_agent_reason(settings: Any) -> str:
    """Why the brain cannot work on the PC (uses_agent is False)."""
    if not settings.agent_limits.enabled:
        return "the work engine is turned off in settings.toml"
    if settings.is_cloud:
        return "Jarvis Cloud is giving a talk-only brain right now"
    if settings.brain.provider == "openrouter":
        return "on OpenRouter only a Claude model (anthropic/...) can do work"
    return "needs a Claude or Gemini brain; this brain can only talk"


_NO_SCREEN = ("this desktop gives no way in for screen control (it works on Windows, on a Linux Wayland desktop with "
              "screen sharing, on a Linux X11 desktop with xdotool, and on a Mac with pyobjc in the voice runtime)")


def _no_screen_reason() -> str:
    """Why the screen hands are missing on this desktop: the desk's own "unavailable: <reason>" when it names one
    (screen_desks.unavailable_reason), else the general sentence."""
    try:
        from jarvis_voice import screen_desks

        why = screen_desks.unavailable_reason()
    except Exception:  # noqa: BLE001 - the reason is a courtesy; the capability stays off either way
        why = ""
    return f"{_NO_SCREEN}; here: {why}" if why else _NO_SCREEN


def describe(settings: Any, extras: Mapping[str, Any] | None = None) -> list[Capability]:
    """Every capability of this session, from the live settings.

    `extras` (optional) overrides what the engine actually built:
      - "builtin_tools": the SDK tool names given to the brain
      - "screen": whether the screen hands were really built
      - "phone": whether the phone tool was really registered
    """
    from jarvis_voice.config import MEMORY_TOOL_NAMES, agent_tools  # local: config imports nothing from here

    extras = dict(extras or {})
    agent = bool(settings.uses_agent)
    no_agent = "" if agent else _no_agent_reason(settings)
    builtin = list(extras.get("builtin_tools") or [
        *settings.agent_limits.tools, *(name for name in schedules.SCHEDULE_TOOLS if name not in settings.agent_limits.tools),
    ])
    app_tools = [tool.name for tool in agent_tools(settings)] if agent else []
    caps: list[Capability] = []

    # Brain (provider and model only, never a key).
    brain = settings.brain
    provider = _PROVIDER_NAMES.get(brain.provider, brain.provider)
    model = brain.model or "the model the server picks"
    caps.append(Capability(
        "brain", f"Your brain is {model} on {provider}, thinking {brain.thinking}"
        + (", and it can work on this PC." if agent else ", talk only."),
        True,
    ))

    # Voice lane.
    if settings.is_cloud:
        voice = "You hear and speak through Jarvis Cloud."
    elif settings.voice_engine == "live":
        voice = f"You speak with Gemini Live ({settings.voice_model}), voice {settings.voice_name}."
    else:
        voice = f"You speak with Gemini text-to-speech ({settings.voice_model}), voice {settings.voice_name}."
    caps.append(Capability("voice", voice, True))

    # Commands and files.
    pc = [name for name in builtin if name in _PC_TOOLS]
    caps.append(Capability(
        "pc_work", "You run commands and read, write and find files on this PC.",
        agent and bool(pc), no_agent or ("" if pc else "no command or file tools are given"), tuple(pc),
    ))

    # The app's own tools.
    if agent and app_tools:
        caps.append(Capability("app_tools", f"You have {len(app_tools)} Jarvis tools: {_names(app_tools)}.", True, "", tuple(app_tools)))
    else:
        caps.append(Capability("app_tools", "You use the Jarvis app's own tools.", False, no_agent or "the app gave no tools in this session"))
    if "show_visual" in app_tools:
        caps.append(Capability("visual_hub", "You can put a page on the Visual Hub panel.", True))

    # Phase F (workspaces.py, browser_ui.py, geomap.py): only what the app said is running, and never in lean mode.
    # Not in the prompt block (_BLOCK_ORDER): the tools describe themselves; what_can_you_do lists these.
    caps += _workspace_caps(settings, agent, no_agent)

    # Screen control and aim mode.
    screen = bool(extras["screen"]) if "screen" in extras else bool(settings.uses_screen)
    from jarvis_voice import sight

    # A brain that cannot see pictures gets no screen hands (sight.py), so the prompt never says it can see.
    sightless = "screen" not in extras and sight.blind(getattr(settings, "brain", None))
    screen = screen and not sightless
    if screen:
        caps.append(Capability(
            "screen", f"You can see the screen and use the mouse and keyboard, {_AIM_TEXT.get(settings.screen_pointing, settings.screen_pointing)}.", True,
        ))
    else:
        if not agent:
            reason = no_agent
        elif settings.screen_aim == "off":
            reason = "screen control is turned off in Settings"
        elif sightless:
            reason = "this model cannot see pictures"
        else:
            reason = _no_screen_reason()
        caps.append(Capability("screen", "You can see the screen and use the mouse and keyboard.", False, reason))

    from jarvis_voice import windows_tools

    here = windows_tools.switch_here()
    windows = agent and here and getattr(settings, "screen_windows", False) is True
    caps.append(Capability(
        "windows", "You can list their open windows and bring one to the front, minimise, maximise or restore it.", windows,
        "" if windows else (no_agent or ("switching windows is turned off in Settings" if here else "not possible on this desktop")),
    ))

    # Phone messaging.
    phone = bool(extras["phone"]) if "phone" in extras else bool(getattr(settings, "phone", False)) and agent
    caps.append(Capability(
        "phone", "You can send a short notification to their phone.", phone,
        "" if phone else (no_agent or "needs a Jarvis account sign-in"),
    ))

    # Reminders (the harness's Cron tools).
    reminders = agent and any(name in builtin for name in schedules.SCHEDULE_TOOLS)
    caps.append(Capability(
        "reminders", "You can set, list and remove reminders and timed jobs.", reminders,
        "" if reminders else (no_agent or "reminder tools are not given"),
    ))

    # Memory.
    if agent and settings.agent.memory_dir:
        photos = " and photo memories" if "remember_photo" in app_tools else ""
        caps.append(Capability("memory", f"You keep long-term memory notes{photos} about them.", True))
    elif agent and (settings.agent.memory.strip() or any(name in MEMORY_TOOL_NAMES for name in app_tools)):
        caps.append(Capability("memory", "You remember things about them through the app's memory.", True))
    else:
        caps.append(Capability("memory", "You keep long-term memory about them.", False, no_agent or "memory is off in this session"))

    # Skills.
    skills = settings.skills
    if agent and skills.on:
        caps.append(Capability("skills", f"You can use {len(skills.names)} of their saved skills: {_names(list(skills.names), 6)}.", True, "", tuple(skills.names)))
    else:
        caps.append(Capability("skills", "You use their saved skills.", False, no_agent or "no skills are turned on in the Skills card"))
    if agent and skills.dir:
        caps.append(Capability("save_skill", "You can save a new skill when they ask.", True))

    # Who is talking (Stay quiet).
    floor = bool(settings.uses_floor)
    caps.append(Capability(
        "stay_quiet", "You stay quiet when talk is not meant for you.", floor,
        "" if floor else (no_agent or "Stay quiet is off in Settings"),
    ))

    # Language and listen mode.
    caps.append(Capability("language", _LANGUAGE_TEXT.get(getattr(settings, "language", "auto"), _LANGUAGE_TEXT["auto"]), True))
    listen = "They talk to you with push-to-talk." if settings.push_to_talk else "You listen in open conversation and take turns by voice."
    caps.append(Capability("listen", listen, True))
    return caps


def _workspace_caps(settings: Any, agent: bool, no_agent: str) -> list[Capability]:
    from jarvis_voice import browser_ui, geomap, local_only, workspaces

    offline = local_only.active()

    def why(app_has: bool, network: bool, missing: str) -> str:
        if not agent:
            return no_agent
        if not app_has:
            return missing
        if network and offline:
            return "Local-only mode is on"
        return ""

    out: list[Capability] = []
    reason = why(workspaces.available(), False, "the app's workspace store is not running")
    out.append(Capability(
        "workspaces", "You can list, make, switch, rename, copy, reorder, close and reopen workspaces in the Visual Hub, and open or close their panels.",
        not reason, reason, tuple(workspaces.TOOL_NAMES) if not reason else (),
    ))
    reason = why(browser_ui.available(), True, "the app's Jarvis Browser is not running")
    out.append(Capability(
        "jarvis_browser", "You can browse public web pages in the Jarvis Browser the user sees in the Visual Hub (tabs, read, click, type, bookmarks, history).",
        not reason, reason, tuple(browser_ui.TOOL_NAMES) if not reason else (),
    ))
    reason = why(geomap.available(), True, "the app's map service is not running")
    out.append(Capability(
        "map", "You can work the map in the Visual Hub: find places, markers, areas, views, distances and saved places "
        "(places need a map provider set up in Settings > Map provider; routes only where the provider offers them).",
        not reason, reason, tuple(geomap.TOOL_NAMES) if not reason else (),
    ))
    return out


# Order of the prompt block: the most useful first (it is cut at MAX_BLOCK_ITEMS).
_BLOCK_ORDER = (
    "brain", "pc_work", "screen", "windows", "app_tools", "visual_hub", "reminders", "memory", "skills", "phone",
    "save_skill", "stay_quiet", "language", "listen", "voice",
)


def prompt_block(settings: Any, extras: Mapping[str, Any] | None = None, *, tool: bool = True) -> str:
    """The short "## What you can do right now" section: available items only."""
    caps = {cap.id: cap for cap in describe(settings, extras) if cap.available}
    items = [caps[key].text for key in _BLOCK_ORDER if key in caps][:MAX_BLOCK_ITEMS]
    lines = ["## What you can do right now", ""] + [f"- {text}" for text in items]
    if tool:
        lines.append("- When they ask what you can do, answer from this list; `what_can_you_do` gives the full list, with what is off and why.")
    return "\n".join(lines)


def full_text(caps: list[Capability], detail: bool = False) -> str:
    """What `what_can_you_do` returns: everything, the off items with their reasons."""
    on = [cap for cap in caps if cap.available]
    off = [cap for cap in caps if not cap.available]
    lines = ["Available now:"]
    for cap in on:
        lines.append(f"- {cap.text}" + (f" [{', '.join(cap.detail)}]" if detail and cap.detail else ""))
    if off:
        lines.append("Not available now:")
        lines += [f"- {cap.text.rstrip('.')} — off: {cap.reason}." for cap in off]
    return "\n".join(lines)

"""Lite mode (Roamies ideas plan, R9): one switch for small brains, off by default.

Small local models use a long tool list badly: they call the wrong tool, type tool calls out as
text, or claim an action they never took. With Lite mode on (the app sends `brain.lite: true`,
Settings > AI brain > Lite mode), a session keeps only

    chat            the conversation itself
    reminders       the harness's own Cron tools, follow-ups, context reminders, to-dos, notifications
    memory          remember / recall / forget, past conversations, notes, the work desk's memory tools
    web search      the app's `web_search` tool

and leaves out screen reading and screen hands, cards and pictures, app and browser control, file
changes, shell commands, documents, undo, skills, connectors, background tasks and research.

`apply()` trims an AgentConfig before the brain starts (pipeline.py, work.py); `servers()` is the
last word in agent.py `_options`, so a lean fallback that swaps the tool lists cannot bring a left-out
tool back. Nothing here loosens a gate: Lite mode only offers fewer tools.

The app suggests Lite mode when the user picks a small local model; it never turns it on by itself.
"""

from __future__ import annotations

from typing import Any

from loguru import logger

from jarvis_voice import schedules

# Built-in (Claude Code) tools that stay: the harness's reminders. No shell, no file tools.
LITE_BUILTIN_TOOLS: tuple[str, ...] = tuple(schedules.SCHEDULE_TOOLS)

# The app's own tools that stay (src/renderer/services/tools), by name.
LITE_APP_TOOLS: tuple[str, ...] = (
    # memory
    "remember", "recall", "forget", "past_conversations", "manage_notes",
    # reminders
    "follow_up", "context_reminder", "manage_tasks", "send_notification", "quiet_mode",
    # web search
    "web_search",
)

# Told to the brain so it does not promise what it cannot do.
LITE_RULE = (
    "## Lite mode\n\n"
    "Lite mode is on: you can talk, keep reminders and to-dos, remember and recall things, and search the web. "
    "You cannot look at the screen, control apps or the browser, change files, run commands or show cards. "
    "Save memories only with the `remember` tool. When they ask for something Lite mode leaves out, say so in one "
    "short line and tell them Lite mode can be turned off in Settings."
)


def _keep_servers() -> tuple[str, ...]:
    from jarvis_voice.agent_words import APP_MEMORY_SERVER, LIFE_SERVER, MCP_SERVER, PHONE_SERVER
    from jarvis_voice.attached import SERVER as ATTACHED_SERVER

    # Plan I11: read_attached_file only reads files they attached; it is there only while its switch is on
    # (agent.py `_options`), and the message's note names it (attached.note_for).
    return (MCP_SERVER, LIFE_SERVER, PHONE_SERVER, APP_MEMORY_SERVER, ATTACHED_SERVER)


def builtin_tools(names: list[str]) -> list[str]:
    """The built-in tools Lite mode keeps, in their order."""
    return [name for name in names if name in LITE_BUILTIN_TOOLS]


def app_tools(tools: list[Any]) -> list[Any]:
    """The app tools Lite mode keeps (anything with a `name`), in their order."""
    return [tool for tool in tools if str(getattr(tool, "name", "")) in LITE_APP_TOOLS]


def _with_rule(prompt: str | None) -> str | None:
    if prompt is None or LITE_RULE in prompt:
        return prompt
    return f"{prompt.rstrip()}\n\n{LITE_RULE}" if prompt.strip() else LITE_RULE


def apply(config: Any) -> Any:
    """Trim an agent.AgentConfig to Lite mode, in place (and return it). Safe to call again."""
    before = len(config.builtin_tools) + len(config.app_tools)
    config.builtin_tools = builtin_tools(list(config.builtin_tools))
    config.app_tools = app_tools(list(config.app_tools))
    config.images = None
    config.connectors = []
    config.tasks = False
    config.capabilities = []
    config.skills_plugin, config.skills, config.skill_permissions = "", [], {}
    config.system_prompt = _with_rule(config.system_prompt) or LITE_RULE
    config.fresh_system_prompt = _with_rule(config.fresh_system_prompt)
    if not getattr(config, "lite", False):
        logger.info(
            f"Lite mode: {len(config.builtin_tools) + len(config.app_tools)} of {before} tools kept "
            f"({', '.join([*config.builtin_tools, *(tool.name for tool in config.app_tools)]) or 'none'})"
        )
    config.lite = True
    return config


def servers(found: dict[str, Any]) -> dict[str, Any]:
    """The MCP servers Lite mode keeps: the app's tools, the name tool, phone messages, the desk's memory, attached files (I11)."""
    keep = _keep_servers()
    kept = {name: server for name, server in found.items() if name in keep}
    if len(kept) != len(found):
        logger.info(f"Lite mode: left out {', '.join(sorted(set(found) - set(kept)))}")
    return kept


def on(brain: Any) -> bool:
    """Is Lite mode on for this brain (config.Brain `lite`, only on an explicit true from the app)?"""
    return getattr(brain, "lite", False) is True


def prepare(config: Any, brain: Any, spares: Any = ()) -> Any:
    """pipeline.py / work.py, once the AgentConfig is built: Lite mode (R9) and a brain that cannot
    see (sight.py, R10). `spares` = the fallback ladder's brains after the main one (pipeline.py
    `agent_ladder` order): a spare marked text-only makes its rung blind, so a switch to it mid-session
    takes the pictures out too (agent.py `_options` -> finish_options). Returns the config; untouched
    when nothing applies."""
    from jarvis_voice import sight

    sight.apply(config, brain)
    if getattr(config, "ladder", None):
        brains = [brain, *(spares or ())]
        config.blind_rungs = tuple(index for index, rung in enumerate(brains) if sight.blind(rung))
    if on(brain):
        apply(config)
    return config


def _blind_now(config: Any) -> bool:
    """A brain that cannot see is running: the main brain, or the ladder rung the session moved to."""
    return bool(getattr(config, "blind", False)) or getattr(config, "rung", 0) in (getattr(config, "blind_rungs", ()) or ())


def finish_options(agent: Any, config: Any, kwargs: dict[str, Any], found: dict[str, Any]) -> dict[str, Any]:
    """The last step of agent.py `_options` for a trimmed session (Lite mode or a brain that cannot see).

    Applies the trims again — a lean fallback (`_go_lean`) swaps the prompt and tool lists — and
    rebuilds the app-tool server from the trimmed list. Returns the servers to use."""
    from jarvis_voice import lean, sight
    from jarvis_voice.agent_sdk import create_sdk_mcp_server
    from jarvis_voice.agent_words import MCP_SERVER

    # Every tool built here is tied to the brain's turn like the ones agent.py builds (`_server`): what it
    # asks the app carries the turn, so a Stop answers its open question no and refuses a call not yet started.
    tie = getattr(agent, "_in_turn", None)
    in_turn = tie if callable(tie) else (lambda one: one)
    blind = _blind_now(config)
    if blind:
        sight.apply(config, _Blind())
        # No screen hands (every answer of theirs is a screenshot) and no browser screenshot.
        found = sight.servers(found, in_turn)
    if getattr(config, "lite", False):
        apply(config)
        kwargs["tools"] = builtin_tools(list(kwargs.get("tools") or []))
        kwargs.pop("plugins", None)
        kwargs.pop("skills", None)
        found = servers(found)
        if config.lean is not None and config.memory_dir:
            # The lean memory tools stay (remember / recall / forget on the notes folder); its `open` does not.
            found[lean.LEAN_SERVER] = create_sdk_mcp_server(
                name=lean.LEAN_SERVER, version="1.0.0",
                tools=[in_turn(one) for one in (agent._remember_tool(), agent._recall_tool(), agent._forget_tool())],
            )
    prompt = kwargs.get("system_prompt")
    if isinstance(prompt, dict):
        kwargs["system_prompt"] = {**prompt, "prompt": config.system_prompt}
    found.pop(MCP_SERVER, None)
    if config.app_tools and getattr(agent, "_call_app", None) is not None:
        tools = [agent._bridge_tool(spec) for spec in config.app_tools]
        found[MCP_SERVER] = create_sdk_mcp_server(
            name=MCP_SERVER, version="1.0.0",
            tools=[in_turn(sight.no_pictures(tool) if blind else tool) for tool in tools],
        )
    return found


class _Blind:
    sees_images = False

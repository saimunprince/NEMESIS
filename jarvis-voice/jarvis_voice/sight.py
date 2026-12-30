"""Can this brain see pictures? (Roamies ideas plan, R10.)

A local server (Ollama) runs whatever model the user pulled; many of them read text only. Sending
such a model a screenshot makes it guess, and a guess about the screen is a lie. Settings > AI brain
lets the user say, per local server, whether its models can see images:

    not set (default)   the Ollama server's own word (its `capabilities` list has "vision" or not;
                        FREEFALL_AUDIT.md F9); a server that says nothing: nothing changes
    yes                screen and camera questions go to the model as today
    no                  the tools that hand the brain a picture (screenshot, screen share, camera) are
                        left out of the session, and the brain is told to say plainly
                        "I can't look with this model."

The app sends `brain.sees_images` (true / false) only for a local brain whose server the user
marked; a cloud brain never gets the field. `blind()` is the one rule, also for other features
that want to send a picture (an area of the screen, plan R2).
"""

from __future__ import annotations

import dataclasses
import threading
from typing import Any

from loguru import logger

# App tools (src/renderer/services/tools) whose result is a picture for the brain to look at.
PICTURE_TOOLS: tuple[str, ...] = ("take_screenshot", "show_screen", "look_at_camera")
# The app's browser (browser.py): its one tool whose answer is a picture of the page.
BROWSER_PICTURE_TOOLS: tuple[str, ...] = ("browse_screenshot",)
# Put in place of a picture block a tool still returned (a safety net: no tool left should return one).
PICTURE_LEFT_OUT = "(A picture was left out: this model cannot see pictures.)"

NO_LOOK = {
    "en": "I can't look with this model.",
    "bn": "এই মডেল দিয়ে আমি দেখতে পারি না।",
}

SIGHT_RULE = (
    "## Pictures\n\n"
    "This model cannot see pictures, so you have no screenshot, screen or camera tool. When they ask about "
    f"their screen, a picture or the camera, say plainly: \"{NO_LOOK['en']}\" (in Bangla: \"{NO_LOOK['bn']}\"). "
    "Never describe a screen or a picture you have not seen."
)


# FREEFALL_AUDIT.md F9: what the Ollama server itself says about a model (`capabilities` of /api/show,
# and of /api/tags on servers that list them there). (server, model) -> it reports "vision". Asked by
# lean.probe_context, which already reads /api/show once per session start; no extra request.
_reported: dict[tuple[str, str], bool] = {}
_reported_lock = threading.Lock()


def _key(url: Any, model: Any) -> tuple[str, str]:
    name = str(model or "").strip().lower()
    return (str(url or "").strip().rstrip("/").lower(), name[:-7] if name.endswith(":latest") else name)


def learn(url: Any, model: Any, capabilities: Any) -> bool | None:
    """Note what the server says this model can do. None = it said nothing usable (an old server)."""
    if not isinstance(capabilities, list) or not url or not model:
        return None
    sees = "vision" in [str(item).lower() for item in capabilities]
    with _reported_lock:
        _reported[_key(url, model)] = sees
    return sees


def reported(url: Any, model: Any) -> bool | None:
    """The server's own word on whether this model sees pictures; None = not known."""
    with _reported_lock:
        return _reported.get(_key(url, model))


def blind(brain: Any) -> bool:
    """Can this brain not see pictures?

    The user's mark wins (`sees_images` true or false). Not marked: a local (Ollama) model its own
    server reports without "vision" is blind (F9); a model the server said nothing about is not."""
    marked = getattr(brain, "sees_images", None)
    if isinstance(marked, bool):
        return not marked
    if getattr(brain, "provider", "") != "ollama":
        return False
    return reported(getattr(brain, "url", ""), getattr(brain, "model", "")) is False


def no_look(language: str = "en") -> str:
    """The plain sentence for a picture this brain cannot take."""
    return NO_LOOK["bn"] if str(language or "").lower().startswith("bn") else NO_LOOK["en"]


def _with_rule(prompt: str | None) -> str | None:
    if prompt is None or SIGHT_RULE in prompt:
        return prompt
    return f"{prompt.rstrip()}\n\n{SIGHT_RULE}" if prompt.strip() else SIGHT_RULE


def apply(config: Any, brain: Any) -> list[str]:
    """Take the picture tools out of an agent.AgentConfig for a brain that cannot see (in place).

    Returns the names taken out ([] when the brain can see, or nobody said)."""
    if not blind(brain):
        return []
    removed = [str(tool.name) for tool in config.app_tools if str(getattr(tool, "name", "")) in PICTURE_TOOLS]
    config.app_tools = [tool for tool in config.app_tools if str(getattr(tool, "name", "")) not in PICTURE_TOOLS]
    config.system_prompt = _with_rule(config.system_prompt) or SIGHT_RULE
    config.fresh_system_prompt = _with_rule(config.fresh_system_prompt)
    config.blind = True
    if removed:
        logger.info(f"Sight: this model cannot see pictures — left out {', '.join(removed)}")
    return removed


def no_pictures(tool: Any) -> Any:
    """The same SDK tool, with every picture block taken out of its answer (a short line instead)."""
    handler = tool.handler

    async def plain(args: Any) -> Any:
        result = await handler(args)
        content = result.get("content") if isinstance(result, dict) else None
        if not isinstance(content, list):
            return result
        kept = [block for block in content if not (isinstance(block, dict) and block.get("type") == "image")]
        if len(kept) == len(content):
            return result
        return {**result, "content": [*kept, {"type": "text", "text": PICTURE_LEFT_OUT}]}

    return dataclasses.replace(tool, handler=plain)


def servers(found: dict[str, Any], in_turn: Any = None) -> dict[str, Any]:
    """The MCP servers a brain that cannot see keeps (agent.py `_options`, through lite.finish_options):
    no screen hands (each of their answers carries a screenshot) and the app's browser without its
    screenshot. The rest is unchanged: their answers are words."""
    from jarvis_voice import browser
    from jarvis_voice.screen import SERVER as SCREEN_SERVER

    kept = {name: server for name, server in found.items() if name != SCREEN_SERVER}
    if browser.SERVER in kept:
        from jarvis_voice.agent_sdk import create_sdk_mcp_server

        tools = [no_pictures(tool) for tool in browser.sdk_tools() if tool.name not in BROWSER_PICTURE_TOOLS]
        if callable(in_turn):     # agent.py `_in_turn`: the rebuilt tools belong to the brain's turn like the others
            tools = [in_turn(tool) for tool in tools]
        kept[browser.SERVER] = create_sdk_mcp_server(name=browser.SERVER, version="1.0.0", tools=tools)
    if len(kept) != len(found):
        logger.info("Sight: this model cannot see pictures, so the screen hands are left out")
    return kept

"""Written from docs/cleanroom/agent-parts.md (clean-room, 24 Dec 2026).

The brain's settings (`AgentConfig`, `AppTool`) and the process environment the SDK child gets for
each provider route: an Anthropic key, OpenRouter, the local Gemini relay, an Ollama server and the
Jarvis Cloud gateway. Also the memory and skill options and two small labels.

Safety: `AgentConfig.env` holds keys and tickets, so it is left out of the repr. Routes that talk
to a third party set `ANTHROPIC_API_KEY` to an empty string, so a real Anthropic key never reaches
them. Every module-level name here is also reachable as `agent.<name>`.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable
from urllib.parse import urlparse

from jarvis_voice import hostos
from jarvis_voice.agent_words import _clip

Listener = Callable[[str, dict], Awaitable[None]]
AppCall = Callable[[str, dict], Awaitable[dict]]


@dataclass
class AppTool:
    """One tool as the app declared it (bridged to the brain through `call_app`)."""

    name: str
    description: str
    schema: dict


def _default_builtins() -> list[str]:
    # The shell's name differs per platform (Bash or PowerShell); the file tools and TaskStop do not.
    files = ["Read", "Write", "Edit", "Glob", "Grep"]
    return [hostos.SHELL_TOOL, *files, "TaskStop"]


def _many():
    """An empty list per instance."""
    return field(default_factory=list)


def _table():
    """An empty dict per instance."""
    return field(default_factory=dict)


@dataclass
class AgentConfig:
    """Everything one brain session needs. Callers build it by keyword (only the first four are required)."""

    model: str
    system_prompt: str
    env: dict = field(repr=False)          # keys and tickets: never in a repr or a log
    cwd: str

    # How the model works
    max_turns: int = 40
    effort: str = "low"
    thinking: dict | None = None
    retry_effort: Any = None               # plan I15 settings
    language: str = "auto"
    guards: Any = None

    # Tools
    app_tools: list = _many()          # AppTool items, bridged to the app
    builtin_tools: list = field(default_factory=_default_builtins)
    persona_tools: list = _many()      # the character's own tool limit
    capabilities: list = _many()       # for what_can_you_do
    connectors: list = _many()
    images: Any = None
    tasks: bool = False                    # background-task tools
    phone: bool = False                    # message_phone
    windows: bool = False                  # list and switch windows (windows_tools.switch_tools)
    approvals_mode: str = "full-trust"
    approve_irreversible: bool = False

    # Skills
    skills: list = _many()             # e.g. "jarvis:weekly-report"
    skills_plugin: str = ""
    skill_permissions: dict = _table()  # bare skill name -> permission words
    skills_locked_dirs: list = _many()

    # The notebook (session) and memory
    persist: bool = True                   # written to disk
    session_id: str = ""
    resume: bool = False
    fresh_system_prompt: str | None = None  # used when the saved notebook cannot be resumed
    memory_dir: str = ""                   # empty: the SDK's auto memory stays off
    memory_card: bool = False              # the talk began from the app's memory card
    app_memory: bool = False               # the work desk's own memory tools
    recall_retry: bool = False             # plan I14
    screen_consent: bool = False           # consent.py: the first screen picture for a cloud model asks (pipeline / work pass the setting)
    outbound_guard: bool = True            # outbound.py: ask before a key, encoded block or local file leaves the PC

    # Voice and character
    voice: bool = True                     # False: a work-desk report, nothing spoken
    floor: bool = False                    # may stay quiet with <quiet:...>
    voice_script: str = "bengali"          # "bengali" or "roman" for Jarvis's own Bangla lines
    voice_gender: str = "female"
    life: Any = None                       # life.Life, for a character that names itself

    # Which brain: the ladder, lean and lite plans
    brain_label: str = ""
    ladder: list = _many()            # brain_ladder.Rung items
    rung: int = 0
    strong_rung: Any = None
    lean: Any = None
    lean_rungs: dict = _table()
    lite: bool = False
    blind: bool = False
    blind_rungs: tuple = ()


_SHELL_ENV: dict[str, str] = {"CLAUDE_CODE_USE_POWERSHELL_TOOL": "1"} if hostos.IS_WINDOWS else {}


def base_env(home: str) -> dict[str, str]:
    """What every route shares. The SDK gets a home of its own, apart from the user's ~/.claude."""
    env = dict(_SHELL_ENV)
    env["CLAUDE_CONFIG_DIR"] = home
    env["CLAUDE_AGENT_SDK_CLIENT_APP"] = "jarvis-ai"
    # Security review E-03: commands started by the CLI's tools get no credentials or secret-looking
    # variables in their environment.
    env["CLAUDE_CODE_SUBPROCESS_ENV_SCRUB"] = "1"
    for switch in ("DISABLE_AUTOUPDATER", "CLAUDE_CODE_DISABLE_AUTO_MEMORY", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"):
        env[switch] = "1"
    env["ENABLE_TOOL_SEARCH"] = "false"
    return env


_AUTO_MEMORY_OFF = "CLAUDE_CODE_DISABLE_AUTO_MEMORY"


def memory_options(folder):
    """A pair for the SDK's own auto memory: the env switch, and the settings JSON naming the folder.

    No folder means the feature stays off and there is no settings text.
    """
    if folder:
        return {_AUTO_MEMORY_OFF: "0"}, json.dumps({"autoMemoryDirectory": folder})
    return {_AUTO_MEMORY_OFF: "1"}, None


SKILL_TOOL = "Skill"
# CLI settings: no bundled skills, and no `!` commands inside a skill (they would run past the gate).
SKILL_SETTINGS = {"disableBundledSkills": True, "disableSkillShellExecution": True}


def prompt_surface(config: AgentConfig) -> str:
    """One log line on the size of the stable part of every request (sizes only, never text)."""
    system = len(config.system_prompt or "")
    tools = list(config.app_tools or [])
    schema_chars = sum(len(t.name) + len(t.description or "") + len(json.dumps(t.schema or {})) for t in tools)
    builtin = len(config.builtin_tools or [])
    tokens = round((system + schema_chars) / 4)
    return (f"system {system} chars, {len(tools)} app tools {schema_chars} chars, {builtin} built-in tools; "
            f"about {tokens} tokens before the SDK's own")


def skill_options(plugin_dir, names):
    """Options that load the app's skill plugin, or nothing when either part is missing."""
    if plugin_dir and names:
        return {"plugins": [{"type": "local", "path": plugin_dir}], "skills": [*names]}
    return {}


def skill_label(args: Any) -> str:
    """Chat label of a Skill call: the skill's short name, never its `plugin:` part."""
    raw = str((args or {}).get("skill") or "").strip().lstrip("/")
    if ":" in raw:
        raw = raw.split(":", 1)[1]
    short = _clip(raw, 60)
    return f"Running the {short} skill" if short else "Starting a skill"


def _folded(where) -> str:
    """Absolute, case-folded on Windows, with no trailing slash."""
    return os.path.normcase(os.path.abspath(str(where))).rstrip("\\/")


def in_memory_dir(candidate, folder) -> bool:
    """True for the memory folder itself and anything under it; a sibling such as mem2 is outside."""
    if not candidate or not folder:
        return False
    try:
        root, spot = _folded(folder), _folded(candidate)
    except (TypeError, ValueError):
        return False
    return bool(root) and (spot == root or spot.startswith(root + os.sep))


def key_env(secret):
    """The plain Anthropic route: the user's own key and nothing else."""
    return {"ANTHROPIC_API_KEY": secret}


OPENROUTER_ANTHROPIC_URL = "https://openrouter.ai/api"
# Every model role the CLI may pick on its own; a third-party route pins them all to one model.
_MODEL_VARS = ("ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL",
               "ANTHROPIC_DEFAULT_HAIKU_MODEL", "CLAUDE_CODE_SUBAGENT_MODEL")
_LOCAL_HOSTS = ("127.0.0.1", "localhost")   # this order is the NO_PROXY text
# A local model cannot answer the CLI's side calls or its beta headers, so both are turned off.
_QUIET_EXTRAS = {}
_QUIET_EXTRAS["DISABLE_NON_ESSENTIAL_MODEL_CALLS"] = "1"
_QUIET_EXTRAS["CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS"] = "1"


def _third_party(url, bearer, model_id):
    """A non-Anthropic endpoint: its own bearer token, a blank API key, one model in every role."""
    env = dict.fromkeys(_MODEL_VARS, model_id)
    env["ANTHROPIC_API_KEY"] = ""          # a real Anthropic key must never travel to a third party
    env["ANTHROPIC_AUTH_TOKEN"] = bearer
    env["ANTHROPIC_BASE_URL"] = url
    return env


def _no_proxy(hosts) -> dict[str, str]:
    """Both spellings, since tools differ in which one they read."""
    value = ",".join(hosts)
    return dict.fromkeys(("NO_PROXY", "no_proxy"), value)


def _local_route(url, bearer, model_id, hosts) -> dict[str, str]:
    env = _third_party(url, bearer, model_id)
    env.update(_QUIET_EXTRAS)
    env.update(_no_proxy(hosts))
    return env


def openrouter_env(secret, model_id):
    """OpenRouter speaks the Anthropic wire format; its key rides as the bearer token."""
    return _third_party(OPENROUTER_ANTHROPIC_URL, secret, model_id)


def gemini_env(relay, one_time_ticket, model_id):
    """The local Gemini relay. It is handed a one-time ticket; the Gemini key stays in the app."""
    return _local_route(relay, one_time_ticket, model_id, _LOCAL_HOSTS)


_OLLAMA_TOKEN = "ollama"


def ollama_env(server, model_id):
    """An Ollama server, often on the LAN: no key at all, and its host is kept off any proxy."""
    hosts = [*_LOCAL_HOSTS]
    try:
        host = urlparse(server).hostname
    except ValueError:
        host = None
    if host and host not in hosts:
        hosts.append(host)
    return _local_route(server, _OLLAMA_TOKEN, model_id, hosts)


def ollama_base(env) -> str:
    """The server URL of an Ollama environment; "" for every other route."""
    if env and env.get("ANTHROPIC_AUTH_TOKEN") == _OLLAMA_TOKEN:
        return env.get("ANTHROPIC_BASE_URL") or ""
    return ""


def cloud_env(gateway, ticket, why):
    """The Jarvis Cloud gateway: a short ticket, and a header naming what the call is for."""
    env = {"ANTHROPIC_CUSTOM_HEADERS": "x-jarvis-purpose: " + why}
    env["ANTHROPIC_AUTH_TOKEN"] = ticket
    env["ANTHROPIC_BASE_URL"] = gateway
    return env

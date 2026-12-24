"""AgentBrain's settings (AgentConfig, AppTool) and the environment each brain runs in (Anthropic,
OpenRouter, Gemini relay, Ollama, cloud gateway), memory and skill options. Split out of agent.py."""

from __future__ import annotations

import json
import os
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, TYPE_CHECKING

from jarvis_voice import app_memory, connectors, host, hostos, images, lean
from jarvis_voice.agent_sdk import tool
from jarvis_voice.agent_words import _clip

if TYPE_CHECKING:
    from jarvis_voice import brain_ladder

Listener = Callable[[str, dict[str, Any]], Awaitable[None]]


AppCall = Callable[[str, dict[str, Any]], Awaitable[dict[str, Any]]]


@dataclass
class AppTool:
    """Jarvis ka apna tool, jaisa app ne bataya (naam, kaam, arguments ka naqsha)."""

    name: str
    description: str
    schema: dict[str, Any]


@dataclass
class AgentConfig:
    model: str
    system_prompt: str
    env: dict[str, str] = field(repr=False)  # keys / tickets: never in a repr or a log (E-10)
    cwd: str
    effort: str = "low"
    thinking: dict[str, Any] | None = None
    builtin_tools: list[str] = field(default_factory=lambda: [hostos.SHELL_TOOL, "Read", "Write", "Edit", "Glob", "Grep", "TaskStop"])
    app_tools: list[AppTool] = field(default_factory=list)
    max_turns: int = 40
    # Baat-cheet ka ehsaas (floor.py): dimagh `<quiet:…>` likh kar chup reh sakta hai.
    floor: bool = False
    # Beta ki "notebook" (SDK ka session, Claude Code jaisa): app har chat ko ek
    # UUID deta hai. Disk par ho to `resume` — poori pichli baat, tools samet;
    # na ho to isi naam se nayi. Khali = SDK khud naam rakhe.
    session_id: str = ""
    resume: bool = False
    # Resume nakaam ho (notebook kharab / gayab) to nayi notebook isi prompt se —
    # jis mein chat ki pichli baat likhi hai. None = `system_prompt` hi.
    fresh_system_prompt: str | None = None
    # Nayi yaadash: account ka folder. Ho to Claude Code / Agent SDK ki APNI auto
    # memory isi par chalti hai (`autoMemoryDirectory`): MEMORY.md SDK khud pehle
    # user message mein laata hai, model Read / Write / Edit / Grep se likhta
    # parhta hai, aur CLI note par `modified` ki mohar khud lagata hai. Khali =
    # auto memory band (pehle jaisa).
    memory_dir: str = ""
    # Intelligence plan I1: the conversation started from the app's memory card (off by default in the
    # app). A save into that memory after outside content then asks first (taint.gated_action).
    memory_card: bool = False
    # Saanjha waqt (life.Life): baat-cheet ka hisaab (code likhta hai) aur naam
    # khud chunne wale kirdar ka tool. Yaadash ki likhai yahan nahi — wo dimagh
    # baat ke dauran khud karta hai (chat mein nazar aati hai). None = yaadash band.
    life: Any = None
    # Signed-in account: the `message_phone` tool (engine event "phone" → the app sends a Web Push).
    phone: bool = False
    # W7: this session's capabilities (capabilities.describe). Empty = no `what_can_you_do` tool.
    capabilities: list[Any] = field(default_factory=list)
    # Background tasks (jarvis_voice/tasks): the start_task / task_status / stop_task / steer_task tools.
    tasks: bool = False
    # Classic work desk (work.py): the app's memory as memory_remember / memory_recall / memory_forget
    # (app_memory.py, round trip through the main process). The New lane has memory through the renderer.
    app_memory: bool = False
    # Dimagh ka text seedha awaaz banta hai (New). False = Classic ka kaam (work.py):
    # text ek report hai jo page par dikhti hai — "pehle bolo" aur "lamba
    # kaam chup" ke awaaz wale pehre yahan nahi lagte.
    voice: bool = True
    # Notebook disk par likhi jaye (SDK ka session, resume ke liye). False = sirf is
    # process ki yaad (Claude Code ka `--no-session-persistence`): Classic ka kaam.
    persist: bool = True
    # Cross-provider fallback ladder (brain_ladder.py): every configured brain in order,
    # main one first. `rung` = the one `model` / `env` / `thinking` belong to now.
    # Fewer than two rungs = no fallback (as before).
    ladder: list[brain_ladder.Rung] = field(default_factory=list)
    rung: int = 0
    # Label of the single brain when there is no ladder (provider health / usage log).
    brain_label: str = ""
    # User ki skills (app ka Skills card) — Claude Code ka official raasta: plugin folder
    # (`plugins`) + sirf chalu skills (`skills`, "jarvis:weekly-report"). Khali = koi skill nahi.
    skills_plugin: str = ""
    skills: list[str] = field(default_factory=list)
    # Declared permissions per skill (bare name -> skill_perms words). While a skill listed
    # here is running (from its Skill call to the end of the turn), tools outside its list
    # are refused (skill_perms.py). A skill missing here declared nothing: unrestricted.
    skill_permissions: dict[str, list[str]] = field(default_factory=dict)
    # Plan F5 (flag): folders the brain may not write a skill into by itself (the skills folder and
    # the plugin's view of it). A skill is saved with the app's `save_skill` tool instead.
    skills_locked_dirs: list[str] = field(default_factory=list)
    # Plan A4: the character's own tool limit (skill_perms words). Empty = no limit.
    persona_tools: list[str] = field(default_factory=list)
    # Awaaz ki jins aur Bangla ki likhai — compact ke waqt Jarvis ki apni line
    # (COMPACT_LINES) inhi se: "samet rahi hoon" / "samet raha hoon", Roman / Devanagari.
    voice_gender: str = "female"
    voice_script: str = "bengali"
    # "Ask before irreversible actions" (W9): OFF by default. On = shutdown, recursive /
    # many-file deletes, uninstalls… wait for the user's Approve on screen (approval.py).
    approve_irreversible: bool = False
    # Approvals mode (approval.py): "full-trust" (default) asks only after untrusted content this turn
    # (the taint gate) and never relaxes the hard-deny list; "ask" keeps the earlier questions.
    approvals_mode: str = "full-trust"
    # Lean mode (lean.py): a small-context local model gets a short setup. None = the full one.
    lean: Any = None
    # Lean plans for fallback ladder rungs (index -> plan): falling back to a small-context
    # Ollama brain switches this session to that plan (`_go_lean`) instead of the full setup.
    lean_rungs: dict[int, Any] = field(default_factory=dict)
    # The app's Language switch (auto / en / bn) — the lean notice is told in it.
    language: str = "auto"
    # settings.toml [guards] (config.Guards): no action on a line with no clear speech (unheard.py),
    # one nudge after an unkept "let me check" (promises.py). None = the defaults (all on).
    guards: Any = None
    # Pictures (images.py, B6): images.ImageSettings (the user's Gemini key + the catalogue's model). None = no picture tools.
    images: Any = None
    # User-added MCP connectors (connectors.py, B1): the app's switched-on, tested connectors. Empty = none.
    connectors: list[Any] = field(default_factory=list)
    # Roamies plan R9 (lite.py): Lite mode trimmed this session; agent.py `_options` trims again every start.
    lite: bool = False
    # Roamies plan R10 (sight.py): this brain cannot see pictures; its picture tools are left out.
    blind: bool = False
    # Roamies plan R10: the ladder rungs (index into `ladder`) whose brain cannot see; switching to one goes blind.
    blind_rungs: tuple[int, ...] = ()
    # Plan I15 (retry_effort.py): measure / raise the effort after a failed turn. None = neither.
    retry_effort: Any = None
    # Plan I15: the ladder rung of the brain the user marked as strong (plan I10). None = none.
    strong_rung: int | None = None
    # Intelligence plan I14 (recall_retry.py, settings.toml [agent] recall_retry): a typed turn's `recall`
    # that finds nothing is searched once more in other words. False = as before.
    recall_retry: bool = False
    # Production readiness (outbound.py, settings.toml [agent] outbound_guard): a call that reaches outside
    # the PC asks first when it carries a key, an encoded block or a local file, in every approvals mode.
    outbound_guard: bool = False


# ── SDK ke process ka mahaul ─────────────────────────────────────────────────


# Windows: commands run in PowerShell whether or not Git Bash is installed. Elsewhere the CLI
# has only Bash, so the switch is left out.
_SHELL_ENV: dict[str, str] = {"CLAUDE_CODE_USE_POWERSHELL_TOOL": "1"} if hostos.IS_WINDOWS else {}


def base_env(home: str) -> dict[str, str]:
    """Har raaste par ek jaisa hissa.

    `home` SDK ka apna ghar hai (CLAUDE_CONFIG_DIR): user ke apne Claude Code
    (~/.claude) se bilkul alag — na us ka login yahan chalta hai, na us ki
    settings, na us ki yaad.
    """
    return {
        **_SHELL_ENV,
        "CLAUDE_CONFIG_DIR": home,
        # Default band: auto memory sirf tab jab app yaadash ka folder de
        # (`memory_env` — ClaudeAgentBrain._options ise "0" kar deta hai).
        "CLAUDE_CODE_DISABLE_AUTO_MEMORY": "1",
        # Update ki jaanch, telemetry aur error report: Jarvis ke andar in ka koi kaam nahi.
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
        "DISABLE_AUTOUPDATER": "1",
        # Hamare apne tools thore hain: un ka naqsha shuru se saamne ho. (Default
        # mein SDK unhein "talash" ke peeche rakhta hai — har pehli call par ek
        # qadam zyada, aur awaaz mein wo qadam sunai deta hai.)
        "ENABLE_TOOL_SEARCH": "false",
        # SDK ka sarkari label (User-Agent): request kis app se aayi.
        "CLAUDE_AGENT_SDK_CLIENT_APP": "jarvis-ai",
        # Security review E-03: the CLI removes its own credentials (ANTHROPIC_API_KEY,
        # ANTHROPIC_AUTH_TOKEN, ANTHROPIC_CUSTOM_HEADERS, OAuth tokens) and other
        # secret-looking variables (*_TOKEN, *_KEY …) from the environment of the
        # commands its tools start, so `$env:ANTHROPIC_API_KEY` in PowerShell is empty.
        # Verified on the bundled CLI 2.1.318 with a local mock API: without it a
        # PowerShell tool call printed the key, the auth token and the custom header;
        # with it all three were empty. Side effect: the CLI forces permission mode
        # "default" — which is what every brain here already uses.
        "CLAUDE_CODE_SUBPROCESS_ENV_SCRUB": "1",
    }


def memory_options(memory_dir: str) -> tuple[dict[str, str], str | None]:
    """Claude Code ki auto memory hamare folder par: (env ka izafa, `settings` JSON).

    Docs (code.claude.com/docs/en/memory): `autoMemoryDirectory` kisi bhi settings
    scope se — `--settings` bhi — parha jata hai; `CLAUDE_CODE_DISABLE_AUTO_MEMORY=0`
    auto memory ko zabardasti ON rakhta hai. Lab mein naapa (CLI 2.1.294, custom
    prompt ke saath): MEMORY.md pehle user message mein aati hai. Folder na ho = band.
    """
    if not memory_dir:
        return {"CLAUDE_CODE_DISABLE_AUTO_MEMORY": "1"}, None
    return {"CLAUDE_CODE_DISABLE_AUTO_MEMORY": "0"}, json.dumps({"autoMemoryDirectory": memory_dir})


SKILL_TOOL = "Skill"


# Skills chalu hon to Claude Code ki apni settings (`--settings`, flag settings — `setting_sources=[]`
# ke bawajood parhi jati hain). Naapa (6 Nov 2026, CLI 2.1.318):
#   disableBundledSkills        Claude Code ki apni skills (code-review, loop, update-config …) fehrist
#                               se gayab — model ko sirf user ki skills dikhti hain.
#   disableSkillShellExecution  skill ke andar likha "!`command`" chalta NAHI ("[shell command execution
#                               disabled by policy]"). Warna skill kholte hi command chal jata — pehre
#                               (PreToolUse) se guzre baghair.
SKILL_SETTINGS: dict[str, Any] = {"disableBundledSkills": True, "disableSkillShellExecution": True}


def prompt_surface(config: AgentConfig) -> str:
    """Plan M2: how big the stable part of each request is (system prompt and app-tool schemas).

    Characters, and a rough token count (about 4 characters a token for English text and JSON).
    The SDK's own tools add their schemas on top; the per-turn "cache" figure in the turn log
    shows how much of it all the provider read from its cache.
    """
    import json as _json

    system = len(config.system_prompt or "")
    tools = sum(len(tool.name) + len(tool.description or "") + len(_json.dumps(tool.schema or {})) for tool in config.app_tools)
    return (
        f"system {system} chars, {len(config.app_tools)} app tools {tools} chars, "
        f"{len(config.builtin_tools)} built-in tools; about {round((system + tools) / 4)} tokens before the SDK's own"
    )


def skill_options(plugin: str, skills: list[str]) -> dict[str, Any]:
    """User ki skills ke liye SDK ke official options: plugin folder + sirf chalu skills.

    Docs (code.claude.com/docs/en/agent-sdk/skills): `skills` = model ko kaun si skills
    dikhen aur Skill tool kaun si khole (baqi "not in this session's skills allowlist");
    hamari apni `tools` list ho to us mein "Skill" khud dalna parta hai. `setting_sources=[]`
    par skills sirf plugin se aati hain. Khali = kuch nahi (pehle jaisa).
    """
    if not plugin or not skills:
        return {}
    return {"plugins": [{"type": "local", "path": plugin}], "skills": list(skills)}


def skill_label(args: dict[str, Any]) -> str:
    """Screen par: "Using your weekly-report skill" (plugin ka naam "jarvis:" nahi dikhta)."""
    name = str(args.get("skill") or "").strip().lstrip("/")
    short = name.split(":", 1)[1] if ":" in name else name
    return f"Using your {_clip(short, 60)} skill" if short else "Opening a skill"


def in_memory_dir(path: Any, memory_dir: str) -> bool:
    """Ye raasta yaadash ke folder ke andar hai? (Windows: chhote bare huroof barabar.)"""
    if not memory_dir or not path:
        return False
    try:
        target = os.path.normcase(os.path.abspath(str(path)))
        root = os.path.normcase(os.path.abspath(memory_dir)).rstrip("\\/")
    except (TypeError, ValueError):
        return False
    return target == root or target.startswith(root + os.sep)


def key_env(api_key: str) -> dict[str, str]:
    """Custom API: user ki apni Anthropic key, seedha Anthropic par."""
    return {"ANTHROPIC_API_KEY": api_key}


# OpenRouter ka Anthropic-jaisa raasta (openrouter.ai/docs, "Claude Code integration").
OPENROUTER_ANTHROPIC_URL = "https://openrouter.ai/api"


def openrouter_env(api_key: str, model: str) -> dict[str, str]:
    """Custom API, OpenRouter par Claude: request OpenRouter ke Anthropic-jaise raste se.

    OpenRouter ki hidayat: key `ANTHROPIC_AUTH_TOKEN` mein, aur `ANTHROPIC_API_KEY`
    saaf khali (warna SDK Anthropic ki key dhoondta hai). SDK ke andar ke chhote
    kaam (haiku / sonnet / opus ke naam se) bhi isi model par — OpenRouter ke naam
    "anthropic/…" hain, Anthropic ke apne naam wahan bharose se nahi chalte.
    """
    return {
        "ANTHROPIC_BASE_URL": OPENROUTER_ANTHROPIC_URL,
        "ANTHROPIC_AUTH_TOKEN": api_key,
        "ANTHROPIC_API_KEY": "",
        "ANTHROPIC_DEFAULT_HAIKU_MODEL": model,
        "ANTHROPIC_DEFAULT_SONNET_MODEL": model,
        "ANTHROPIC_DEFAULT_OPUS_MODEL": model,
        "CLAUDE_CODE_SUBAGENT_MODEL": model,
    }


def gemini_env(relay_url: str, ticket: str, model: str) -> dict[str, str]:
    """Custom API, muft Gemini key par: request isi engine ke pul (gemini_relay.py) se Google tak.

    CLI ke paas Gemini key NAHI — sirf pul ka ticket (`ANTHROPIC_AUTH_TOKEN`). SDK ke
    andar ke chhote kaam (haiku / sonnet / opus ke naam se) bhi isi model par. Beta
    fields band (Gemini un ka koi kaam nahi karta), aur "zaroori nahi" wali model
    calls bhi band — muft key par har request din ki hadd mein se kat-ti hai.
    """
    return {
        "ANTHROPIC_BASE_URL": relay_url,
        "ANTHROPIC_AUTH_TOKEN": ticket,
        "ANTHROPIC_API_KEY": "",
        "ANTHROPIC_DEFAULT_HAIKU_MODEL": model,
        "ANTHROPIC_DEFAULT_SONNET_MODEL": model,
        "ANTHROPIC_DEFAULT_OPUS_MODEL": model,
        "CLAUDE_CODE_SUBAGENT_MODEL": model,
        "CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS": "1",
        "DISABLE_NON_ESSENTIAL_MODEL_CALLS": "1",
        # Pul isi PC par hai: user ki machine ka proxy (agar ho) beech mein na aaye.
        "NO_PROXY": "127.0.0.1,localhost",
        "no_proxy": "127.0.0.1,localhost",
    }


def ollama_env(base_url: str, model: str) -> dict[str, str]:
    """Custom API on the owner's own Ollama server (>= 0.14 speaks the Anthropic Messages API).

    No relay: the CLI talks to `<base_url>/v1/messages` directly. Ollama wants no key, but the
    CLI needs a non-empty token, so a fixed placeholder goes in `ANTHROPIC_AUTH_TOKEN` and
    `ANTHROPIC_API_KEY` is cleared (no real key ever reaches a LAN box). The CLI's small
    side jobs use the same local model, beta fields are off, and the server's host bypasses
    any system proxy (it is usually on the LAN).
    """
    from urllib.parse import urlsplit

    host = urlsplit(base_url).hostname or ""
    bypass = ",".join(name for name in ("127.0.0.1", "localhost", host) if name)
    return {
        "ANTHROPIC_BASE_URL": base_url,
        "ANTHROPIC_AUTH_TOKEN": "ollama",
        "ANTHROPIC_API_KEY": "",
        "ANTHROPIC_DEFAULT_HAIKU_MODEL": model,
        "ANTHROPIC_DEFAULT_SONNET_MODEL": model,
        "ANTHROPIC_DEFAULT_OPUS_MODEL": model,
        "CLAUDE_CODE_SUBAGENT_MODEL": model,
        "CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS": "1",
        "DISABLE_NON_ESSENTIAL_MODEL_CALLS": "1",
        "NO_PROXY": bypass,
        "no_proxy": bypass,
    }


def ollama_base(env: dict[str, str] | None) -> str:
    """The Ollama server this brain env talks to ("" = not an Ollama brain)."""
    env = env or {}
    return str(env.get("ANTHROPIC_BASE_URL") or "") if env.get("ANTHROPIC_AUTH_TOKEN") == "ollama" else ""


def cloud_env(gateway_url: str, token: str, purpose: str) -> dict[str, str]:
    """Jarvis Cloud: Claude ki request hamare gateway se guzarti hai (`/v1/messages`).

    Key gateway ke paas hai; yahan sirf user ka Jarvis token jata hai. `purpose`
    se hisaab mein ye kharcha Beta ke dimagh ke naam likha jata hai.
    """
    return {
        "ANTHROPIC_BASE_URL": gateway_url,
        "ANTHROPIC_AUTH_TOKEN": token,
        "ANTHROPIC_CUSTOM_HEADERS": f"x-jarvis-purpose: {purpose}",
    }

"""Markdown agent definitions for background tasks.

A definition is a Markdown file with a small front-matter block and the agent's
instructions as the body:

    ---
    name: researcher
    description: Finds and compares sources on the web, then writes a short brief.
    tools: WebSearch, WebFetch, Read, Glob, Grep, write_file
    minutes: 30
    rounds: 20
    tool_calls: 120          (optional cap on tool calls for the whole task)
    workspace: read          (optional: may read a folder the user names, e.g. a code project)
    model: provider:model    (optional: which configured brain to try first)
    ---
    You are ...

`tools` is an allow-list: a tool that is not listed is never given to the agent
(not offered to the model, and refused by the guard if it is called anyway).
Always present, because they only touch the task's own record: finish_task,
set_plan, update_step, add_evidence, ask_user. `write_file` (save into the
task's files/ folder) must be listed like any other tool.

`model` (plan A4) names one of the brains the user already set up, as "provider:model"
or the bare model id; that brain is tried first and the others stay as the fallback. It
never adds a provider or a key: a name that matches no configured brain is ignored (logged).

Shipped definitions live in jarvis-voice/agents/; the user's own in
Documents/Jarvis Data/agents/*.md. A user file with the same `name` replaces the
shipped one. Parsing is strict: an unknown key, an unknown tool, a missing field
or a bad number rejects the whole file (it is skipped and the reason logged).
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

from jarvis_voice.tasks.store import MAX_MINUTES, MAX_ROUNDS, MIN_MINUTES, data_root

# The only tools a task agent can ever have: read-only files (inside its folder, or the
# workspace for agents that declare it), the web, and saving notes in its own folder.
SDK_TOOLS = ("Read", "Glob", "Grep", "WebSearch", "WebFetch")
OPTIONAL_TASK_TOOLS = ("write_file",)
KNOWN_TOOLS = SDK_TOOLS + OPTIONAL_TASK_TOOLS
# Task-record tools every agent has (they cannot reach anything outside the task).
CORE_TASK_TOOLS = ("finish_task", "set_plan", "update_step", "add_evidence", "ask_user")
_KEYS = ("name", "description", "tools", "minutes", "rounds", "tool_calls", "workspace", "model")
_MODEL = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,119}$")
_REQUIRED = ("name", "description", "tools")
_NAME = re.compile(r"^[a-z][a-z0-9-]{1,31}$")
DEFAULT_MINUTES = 30
DEFAULT_ROUNDS = 20
DEFAULT_TOOL_CALLS = 150
MAX_TOOL_CALLS = 1000
MAX_FILE_BYTES = 64 * 1024
MAX_BODY_CHARS = 12000


class AgentError(ValueError):
    pass


@dataclass(frozen=True)
class AgentDef:
    name: str
    description: str
    tools: tuple[str, ...]
    minutes: int
    rounds: int
    instructions: str
    source: str = ""
    tool_calls: int = DEFAULT_TOOL_CALLS
    workspace: bool = False
    # Plan A4: the configured brain to try first ("provider:model" or a model id). "" = the usual order.
    model: str = ""

    def sdk_tools(self) -> list[str]:
        """The built-in SDK tools to offer (only those listed)."""
        return [name for name in self.tools if name in SDK_TOOLS]

    def task_tools(self) -> list[str]:
        """The task's own tools to register: the core ones plus listed optional ones."""
        return list(CORE_TASK_TOOLS) + [name for name in OPTIONAL_TASK_TOOLS if name in self.tools]

    def allows(self, name: str) -> bool:
        """Is this tool (SDK name or bare task-tool name) on the allow-list?"""
        return name in self.tools or name in CORE_TASK_TOOLS


def shipped_dir() -> Path:
    return Path(__file__).resolve().parents[2] / "agents"


def user_dir() -> Path:
    return data_root() / "agents"


def _int(key: str, raw: str, low: int, high: int) -> int:
    if not re.fullmatch(r"\d{1,4}", raw):
        raise AgentError(f"{key} must be a whole number")
    value = int(raw)
    if not low <= value <= high:
        raise AgentError(f"{key} must be between {low} and {high}")
    return value


def _tools(raw: str) -> tuple[str, ...]:
    text = raw.strip()
    if text.startswith("[") and text.endswith("]"):
        text = text[1:-1]
    names = [part.strip().strip("'\"") for part in text.split(",")]
    names = [name for name in names if name]
    if not names:
        raise AgentError("tools must list at least one tool")
    unknown = [name for name in names if name not in KNOWN_TOOLS]
    if unknown:
        raise AgentError(f"unknown tool(s): {', '.join(unknown)} (allowed: {', '.join(KNOWN_TOOLS)})")
    if len(set(names)) != len(names):
        raise AgentError("a tool is listed twice")
    return tuple(names)


def _workspace(raw: str) -> bool:
    value = raw.strip().strip("'\"").lower()
    if value in ("", "none", "no"):
        return False
    if value == "read":
        return True
    raise AgentError("workspace must be 'read' or 'none'")


def _model(raw: str) -> str:
    value = raw.strip().strip("'\"")
    if value and not _MODEL.match(value):
        raise AgentError("model must be a brain's name such as provider:model, without spaces")
    return value


def parse_agent(text: str, source: str = "") -> AgentDef:
    text = text.lstrip("﻿").replace("\r\n", "\n")
    lines = text.split("\n")
    if not lines or lines[0].strip() != "---":
        raise AgentError("must start with a --- front-matter line")
    try:
        end = next(index for index in range(1, len(lines)) if lines[index].strip() == "---")
    except StopIteration:
        raise AgentError("front-matter is not closed with ---") from None
    fields: dict[str, str] = {}
    for raw in lines[1:end]:
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        key, sep, value = line.partition(":")
        key = key.strip()
        if not sep:
            raise AgentError(f"bad front-matter line: {line[:60]!r}")
        if key not in _KEYS:
            raise AgentError(f"unknown key: {key!r}")
        if key in fields:
            raise AgentError(f"{key} is given twice")
        fields[key] = value.strip()
    missing = [key for key in _REQUIRED if not fields.get(key)]
    if missing:
        raise AgentError(f"missing: {', '.join(missing)}")
    name = fields["name"].strip("'\"")
    if not _NAME.match(name):
        raise AgentError("name must be 2-32 lowercase letters, digits or dashes, starting with a letter")
    body = "\n".join(lines[end + 1:]).strip()
    if not body:
        raise AgentError("the instructions (body) are empty")
    if len(body) > MAX_BODY_CHARS:
        raise AgentError(f"the instructions are longer than {MAX_BODY_CHARS} characters")
    return AgentDef(
        name=name,
        description=fields["description"].strip("'\"")[:300],
        tools=_tools(fields["tools"]),
        minutes=_int("minutes", fields["minutes"], MIN_MINUTES, MAX_MINUTES) if "minutes" in fields else DEFAULT_MINUTES,
        rounds=_int("rounds", fields["rounds"], 1, MAX_ROUNDS) if "rounds" in fields else DEFAULT_ROUNDS,
        instructions=body,
        source=source,
        tool_calls=_int("tool_calls", fields["tool_calls"], 1, MAX_TOOL_CALLS) if "tool_calls" in fields else DEFAULT_TOOL_CALLS,
        workspace=_workspace(fields.get("workspace", "")),
        model=_model(fields.get("model", "")),
    )


def _read_folder(folder: Path, found: dict[str, AgentDef], errors: list[str]) -> None:
    if not folder.is_dir():
        return
    for path in sorted(folder.glob("*.md")):
        try:
            if path.stat().st_size > MAX_FILE_BYTES:
                raise AgentError("file is too large")
            agent = parse_agent(path.read_text(encoding="utf-8"), str(path))
        except (OSError, UnicodeDecodeError, AgentError) as error:
            errors.append(f"{path.name}: {error}")
            continue
        found[agent.name] = agent


def load_agents(shipped: Path | None = None, user: Path | None = None) -> tuple[dict[str, AgentDef], list[str]]:
    """All agents by name (user files override shipped ones) + reasons for rejected files."""
    found: dict[str, AgentDef] = {}
    errors: list[str] = []
    _read_folder(shipped if shipped is not None else shipped_dir(), found, errors)
    _read_folder(user if user is not None else user_dir(), found, errors)
    return found, errors

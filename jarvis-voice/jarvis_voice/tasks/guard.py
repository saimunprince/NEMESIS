"""What a background task agent may do — decided in code, not by the prompt.

  - Only the tools its definition lists (a subset of agents.KNOWN_TOOLS) plus the
    task's own record tools (finish_task, set_plan, update_step, add_evidence,
    ask_user). No shell, no Write / Edit, no sub-agents, no app tools, no screen,
    and never the brain's task tools: a task cannot start or steer another task.
  - Read / Glob / Grep only inside the task's folder (paths are resolved, so ".."
    and links out of the folder do not work) — or inside the task's workspace when
    its agent declares `workspace: read` (secret-looking files stay unreadable).
  - WebFetch only for http(s) to public hosts (no localhost, private or link-local
    address literals, no single-label intranet names).
  - Files are written only by write_file, which stays inside <task>/files/.

The runner applies this both as a PreToolUse hook (fail-closed) and as can_use_tool.
"""

from __future__ import annotations

import fnmatch
import ipaddress
import os
import re
import tempfile
from collections.abc import Iterable, Mapping
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

TASK_SERVER = "taskwork"
TASK_PREFIX = f"mcp__{TASK_SERVER}__"
CORE_TASK_TOOLS = ("finish_task", "set_plan", "update_step", "add_evidence", "ask_user")
TASK_TOOLS = tuple(f"{TASK_PREFIX}{name}" for name in CORE_TASK_TOOLS) + (f"{TASK_PREFIX}write_file",)
# The main brain's task tools (tools.py SERVER "tasks"): never reachable from inside a task.
BRAIN_TASK_PREFIX = "mcp__tasks__"
NO_DELEGATION = "A background task cannot start, stop or steer tasks (no recursive delegation)."
# Workflows (workflow.py): the screen is held only by a workflow the user asked for in a live turn
# (owner decision 19 Dec 2026: scheduled background jobs never touch the screen). Task agents above
# still get no screen tool at all.
LIVE_ORIGINS = ("spoken", "typed")
SCREEN_NOT_LIVE = (
    "a workflow that uses the screen runs only when the user asks for it themselves in this conversation, never from "
    "a schedule, a background job or the app's own moment. Tell them it needs their go-ahead now, or plan it without "
    "screen steps."
)


def workflow_screen_ok(origin: Any) -> tuple[bool, str]:
    """(allowed, reason) for a workflow with screen steps, by where the brain's turn came from."""
    return (True, "") if str(origin or "") in LIVE_ORIGINS else (False, SCREEN_NOT_LIVE)
# File names a workspace read never returns (keys, passwords, tokens).
SECRET_NAMES = (".env", "id_rsa", "id_dsa", "id_ed25519", "id_ecdsa", "credentials", "credentials.json", ".npmrc", ".pypirc",
                ".netrc", ".git-credentials", "secrets.json", "keys.json", "auth.json")
SECRET_SUFFIXES = (".pem", ".key", ".pfx", ".p12", ".kdbx", ".env")
# Never given to a task agent, whatever a definition says (belt and braces next to `tools=`).
BLOCKED_TOOLS = (
    "Bash", "PowerShell", "Write", "Edit", "NotebookEdit", "MultiEdit", "Task", "Agent", "TaskStop",
    "KillShell", "BashOutput", "Skill", "CronCreate", "CronDelete", "CronList", "ExitPlanMode", "TodoWrite",
)
_FILE_TOOLS = ("Read", "Glob", "Grep")
MAX_FILE_NAME = 80
MAX_FILE_CHARS = 200_000


def _norm(path: str | Path) -> str:
    return os.path.normcase(os.path.realpath(os.path.abspath(str(path))))


def inside(path: str | Path, folder: str | Path) -> bool:
    target, root = _norm(path), _norm(folder)
    try:
        return os.path.commonpath([target, root]) == root
    except ValueError:  # different drives
        return False


def _resolve(raw: Any, folder: Path) -> str:
    text = str(raw or "").strip()
    path = Path(os.path.expandvars(os.path.expanduser(text)))
    return str(path if path.is_absolute() else folder / path)


def _pattern_ok(pattern: Any) -> bool:
    text = str(pattern or "").replace("\\", "/")
    if not text:
        return True
    if text.startswith(("/", "~")) or (len(text) > 1 and text[1] == ":") or "$" in text or "%" in text:
        return False
    return ".." not in text.split("/")


def public_url(url: Any) -> bool:
    from jarvis_voice import url_gate

    # The engine's one reading of a web address (url_gate.py): no user name or password, no hidden
    # characters, no backslash, no numeric host in an unusual form.
    if not url_gate.check(url).ok:
        return False
    try:
        parts = urlsplit(str(url or "").strip())
    except ValueError:
        return False
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return False
    host = parts.hostname.rstrip(".").lower()
    if host == "localhost" or host.endswith((".localhost", ".local", ".internal", ".lan", ".home.arpa")):
        return False
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        if "." not in host:
            return False  # a single-label name is an intranet host
        # A public-looking name can still point at this PC or the LAN: look it up and require every
        # address to be public (the same rule as safe_fetch). Lookup failure = not allowed.
        from jarvis_voice import safe_fetch

        try:
            port = parts.port or (443 if parts.scheme == "https" else 80)
            found = resolve(host, port)
        except Exception:  # noqa: BLE001 — unresolvable or bad port: refuse
            return False
        if not found:
            return False
        try:
            return all(safe_fetch.is_public(ipaddress.ip_address(item)) for item in found)
        except ValueError:
            return False
    from jarvis_voice import safe_fetch

    return safe_fetch.is_public(address)


def resolve(host: str, port: int) -> list[str]:
    """Addresses for `host` (patched in tests)."""
    from jarvis_voice import safe_fetch

    return safe_fetch.default_resolve(host, port)


def secret_file(path: str | Path) -> bool:
    # Windows opens the same file for "name::$DATA" / "name:stream" and for a name with dots or spaces after it.
    name = Path(str(path)).name.lower().split(":", 1)[0].rstrip(" .")
    return name in SECRET_NAMES or name.endswith(SECRET_SUFFIXES) or name.startswith(".env.")


def _secret_glob(pattern: Any) -> bool:
    """A Grep `glob` that picks secret files: `.env`, `**/.env*`, `*.pem`, `id_*`, `*.{pem,key}`."""
    text = str(pattern or "").replace("\\", "/").lower().strip()
    braces = re.fullmatch(r"(.*)\{([^{}]*)\}(.*)", text)
    choices = [braces.group(1) + item + braces.group(3) for item in braces.group(2).split(",")] if braces else [text]
    for choice in choices:
        name = choice.rsplit("/", 1)[-1].strip()
        if not name or name.startswith("!"):
            continue
        if secret_file(name):
            return True
        # A wildcard after two or more letters that a secret name fits: `.env*`, `id_*`, `cred*` (not `*` or `*.json`).
        first = re.search(r"[*?\[]", name)
        if first and first.start() >= 2 and any(fnmatch.fnmatchcase(secret, name) for secret in (*SECRET_NAMES, ".env.local")):
            return True
    return False


def _glob_reaches_secret(pattern: Any) -> bool:
    """A Grep `glob` some secret file name fits without naming it: `*`, `*.json` (credentials.json), `*.{py,pem}`."""
    samples = (*SECRET_NAMES, ".env.local", *("x" + suffix for suffix in SECRET_SUFFIXES))
    for part in re.split(r"[\s,](?![^{]*\})", str(pattern or "").replace("\\", "/").lower()):
        braces = re.fullmatch(r"(.*)\{([^{}]*)\}(.*)", part.strip())
        choices = [braces.group(1) + item + braces.group(3) for item in braces.group(2).split(",")] if braces else [part.strip()]
        for choice in choices:
            name = choice.rsplit("/", 1)[-1].strip()
            if name and not name.startswith("!") and any(fnmatch.fnmatchcase(secret, name) for secret in samples):
                return True
    return False


def _prints_folder_secrets(args: Mapping[str, Any], target: str) -> bool:
    """A Grep printing lines from a whole workspace folder reads its .env / keys too, unless its glob or type
    keeps to other files (`*.py`, type `ts`). File names only (the default) and one named file are fine."""
    if str(args.get("output_mode") or "").lower() != "content" or not os.path.isdir(target):
        return False
    glob = str(args.get("glob") or "").strip()
    kind = str(args.get("type") or "").strip().lower()
    if kind and kind != "json":
        return False  # `type: py` keeps to .py files (a `.env` or a key has no such type)
    # Only `!` globs leave every other file in.
    return not glob or glob.startswith("!") or _glob_reaches_secret(glob)


def workspace_ok(raw: Any) -> tuple[str, str]:
    """(normalised folder, "") for a usable workspace, or ("", reason)."""
    text = str(raw or "").strip()
    if not text:
        return "", ""
    path = Path(os.path.expandvars(os.path.expanduser(text)))
    if not path.is_absolute():
        return "", "The workspace must be a full folder path."
    try:
        real = Path(os.path.realpath(path))
    except OSError:
        return "", "The workspace folder cannot be opened."
    if not real.is_dir():
        return "", "The workspace folder does not exist."
    home = os.path.expanduser("~")
    if real.parent == real or inside(home, real):
        return "", "The workspace must be a project folder, not a whole drive or the home folder."
    if {part.lower() for part in real.parts} & {".ssh", ".gnupg", ".aws", ".azure", ".kube"}:
        return "", "That folder is off limits for background tasks."
    if not inside(real, tempfile.gettempdir()):
        for name in ("APPDATA", "LOCALAPPDATA", "SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramData"):
            root = os.environ.get(name, "")
            if root and (inside(real, root) or inside(root, real)):
                return "", "That folder is off limits for background tasks."
        if os.name != "nt":
            # Linux / macOS: the system's own folders, and the user's settings and app data.
            system = ("/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/etc", "/boot", "/opt", "/snap", "/var", "/root",
                      "/sys", "/proc", "/dev", "/run", "/System", "/Library", "/Applications", "/private")
            private = (os.path.join(home, name) for name in (".config", ".local", ".cache", ".mozilla", ".var", "Library"))
            if any(inside(real, root) for root in system) or any(inside(real, root) or inside(root, real) for root in private):
                return "", "That folder is off limits for background tasks."
    return str(real), ""


def check(
    name: str, args: Mapping[str, Any] | None, folder: str | Path, allowed: Iterable[str],
    workspace: str | Path | None = None,
) -> tuple[bool, str]:
    """(allowed, reason) for one tool call of a task agent."""
    args = dict(args or {})
    folder = Path(folder)
    allowed = set(allowed)
    from jarvis_voice import local_only

    offline = local_only.tool_refusal(name, args)  # Local-only mode (L01): WebSearch / WebFetch and the like
    if offline:
        return False, offline
    if name.startswith(BRAIN_TASK_PREFIX):
        return False, NO_DELEGATION
    if name in TASK_TOOLS:
        bare = name[len(TASK_PREFIX):]
        if bare in CORE_TASK_TOOLS or bare in allowed:
            return True, ""
        return False, f"{bare} is not on this agent's tool list."
    if name in BLOCKED_TOOLS or name not in allowed:
        if name in ("Task", "Agent"):
            return False, NO_DELEGATION
        return False, f"{name} is not available to background tasks."
    if name in _FILE_TOOLS:
        key = "file_path" if name == "Read" else "path"
        raw = args.get(key)
        if isinstance(raw, str) and not raw.strip():
            raw = ""  # a blank path is no path
        if name == "Read" and not raw:
            return False, "Read needs a file_path inside the task folder."
        in_workspace = False
        if raw:
            target = _resolve(raw, folder)
            in_workspace = bool(workspace) and inside(target, workspace)
            if not inside(target, folder) and not in_workspace:
                where = f"the task folder ({folder})" + (f" or the workspace ({workspace})" if workspace else "")
                return False, f"Only files inside {where} can be read."
            if in_workspace and name in ("Read", "Grep") and secret_file(target):
                return False, "That file looks like it holds secrets; background tasks do not read it."
        if name == "Glob" and not _pattern_ok(args.get("pattern")):
            return False, "Glob patterns must stay inside the task folder (no absolute paths or '..')."
        if name == "Grep" and not _pattern_ok(args.get("glob")):
            return False, "Grep's glob must stay inside the task folder (no absolute paths or '..')."
        if name == "Grep" and in_workspace and _secret_glob(args.get("glob")):
            return False, "That glob picks files that look like they hold secrets; background tasks do not read them."
        if name == "Grep" and in_workspace and _prints_folder_secrets(args, target):
            return False, ("Printing matching lines from a whole folder would show its secret files (.env, keys) too: "
                           "add a glob or type for the files meant (for example *.py), or search for file names only.")
        return True, ""
    if name == "WebFetch":
        if not public_url(args.get("url")):
            return False, "Only public http(s) web addresses can be fetched."
        return True, ""
    if name == "WebSearch":
        return True, ""
    return False, f"{name} is not available to background tasks."


def safe_file_name(raw: Any) -> str | None:
    """A plain file name for write_file (no folders, no tricks); None = refuse."""
    name = str(raw or "").strip()
    if not name or len(name) > MAX_FILE_NAME or name in (".", ".."):
        return None
    if any(ch in name for ch in '/\\:*?"<>|') or any(ord(ch) < 32 for ch in name):
        return None
    if name.startswith(".") or name.rstrip(" .") != name:
        return None
    stem = name.split(".")[0].upper()
    if stem in {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}:
        return None
    return name

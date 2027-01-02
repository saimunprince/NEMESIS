"""Written from docs/cleanroom/engine-b.md (clean-room, 24 Dec 2026).

The final check in front of every tool call the brain makes on this PC.

`review_tool` answers each call with a Verdict:
  allow  - run it; clear orders run without a question (asking when unsure is the prompt's job)
  ask    - a tool this file has no rule for (TOOL_CLASSES), or one it lists as "ask": the user is
           asked on screen every time; where nobody can be asked it does not run
  redo   - not in this shape; the reason tells the model the shape that will pass
  deny   - never, whatever the user says (disks, backups, core folders, saved secrets, protected
           places, downloaded or hidden code, Claude Code's settings, Jarvis's data, face prints,
           the engine's own control routes)

Besides verdicts it offers classifiers the gate uses to decide when to ASK (irreversible acts,
power, destructive Git, sending data away, long jobs, locked skills).

This is text analysis, not a shell parser. A command is read several ways (lower case,
de-obfuscated and expanded, without quotes) and every rule runs on every reading. Extra
readings only ever add refusals. Reasons are English; the model words them for the user.
"""

from __future__ import annotations

import ipaddress
import json
import ntpath
import os
import re
import sys
import unicodedata
from dataclasses import dataclass
from typing import Any, Iterable

from jarvis_voice import hostos

# The rest of this file is in the modules below (v1 split, no rule changed). Every name they define is
# imported here, so `safety.<name>` is what it always was. What stays here is everything that reads a name
# tests replace on this module (ENGINE_DIR, _long_path, _roots, ...), and the process-wide settings.
from jarvis_voice.safety_words import (  # noqa: F401
    IS_WINDOWS, IS_LINUX, _IS_MAC, SHELL_TOOLS, WRITE_TOOLS, READ_TOOLS, SCREEN_PREFIX, SCREEN_TYPE_TOOL,
    SCREEN_KEY_TOOL, SCREEN_TEXT_TOOLS, LONG_SLEEP_SECS, MANY_FILES, GIT_CONFIG_MAX_BYTES, _ANSI_C_MAX_READINGS,
    _GIT_WALK_LEVELS, _CONCAT_ROUNDS, _EXPAND_ROUNDS, Verdict, ALLOW, _deny, SECRET_WHY, SECRET_SHELL_WHY,
    CORE_FOLDER_WHY, PROTECTED_WRITE_WHY, CLAUDE_CONFIG_WHY, FACE_PRINTS_WHY, MEMORY_PICTURE_WHY, MEMORY_BACKUP,
    JARVIS_DATA_WHY, ENGINE_SELF_WHY, _RUNS_DOWNLOADED, GREP_SECRET_WHY, ANSI_C_COUNT_WHY, TYPED_ANSI_C_WHY,
    HIDDEN_CHARS_WHY, SEND_OFF_PC, SKILL_VIA_APP, _ENV_SECRET_READ, _TYPED_PREFIX, _WINDOWS_FILE_WHY,
    _LINUX_FILE_WHY, _MAC_FILE_WHY, _LOCAL_ADDRESS_WHY, KIND_POWER, KIND_RECYCLE, KIND_UNINSTALL, KIND_WSL,
    KIND_NETWORK, KIND_REGISTRY, KIND_FOLDER, KIND_MIRROR, KIND_GIT_CLEAN, KIND_GIT_RESET, KIND_MANY,
    KIND_EMPTY, GIT_DISCARD, GIT_FORCE_PUSH, GIT_BRANCH, GIT_STASH, GIT_REBASE,
)
from jarvis_voice.safety_text import (  # noqa: F401
    _RULES_FILE, _RULE_FLAGS, _RULES_FORMAT_VERSION, _load_rules, _NEVER, _WRAPPER_WORDS, _SHELL_HOSTS, _AT,
    _at, _SECRET_ENV_NAME, _home, _env, _win_default, _known, _pathlike, _env_value, _folder_path_value,
    _LONG_NAMES, _SHORT_PART, _stem, _api_long_path, _Views, _BASH_WORD, _TICK_LINE_END, _TICK_SPACE_ARG,
    _TICK_ESCAPE, _EMPTY_QUOTES, _CHAR_CAST, _CONCAT, _BASH_KEYWORD, _LEAD, _BASH_CMD_WORD, _BIN_DIR,
    _OTHER_HOME, _BASH_ASSIGN, _PS_ASSIGN, _ENV_FORMS, _BASH_VAR, _FS_PROVIDER, _UNC_LONG, _DEVICE_PREFIX,
    _JOIN_PATH, _JOIN_ARG, _SHORT_TOKEN, _NTFS_STREAM, _quote_mask, _loopback_share, _MARK_OPEN, _MARK_CLOSE,
    _MARKED_WORD, _marked, _unmark, _expand_once, _bash_names, _ps_assignments, _join_paths, _SEPARATOR, _PIPE,
    _split_unquoted, _shell_statements, _pipeline, _WORD, _words, _arguments, _ANSI_SIMPLE, _ANSI_NUMBER,
    _ansi_c_string, _decode_from, _ansi_c_readings, _NAME_AT, _IFS, _joined_names, _bash_readings,
)
from jarvis_voice.safety_paths import (  # noqa: F401
    _PATH_ENV, _FS_PROVIDER_I, _UNC_LONG_I, _DEVICE_I, _WILD, _expand_path_names, _norm, _inside,
    _strip_prefixes, _SHORT_SWITCH, _DRIVE_FORM, _join_here, _CD_VERBS, _CD_SKIP, _wild_body, _wild_regex,
    _fits_prefix, _ancestors, _HOME_KEEP_WIN, _HOME_KEEP_POSIX, _POSIX_ROOTS, _LINUX_TREES, _MAC_TREES,
    _SECRET_DIR, _FACE_PRINTS, _BROWSER_NAMES, _ALWAYS_NAMES, _GENERIC_NAMES, _KEY_NAME, _KEY_EXT, _ENV_FILE,
    _SSH_OPEN, _LINUX_SECRET, _MAC_SECRET, _SECRET_SAMPLES, _wildcard_secret, _DATA_NAMES, _DATA_READABLE,
    _wild_names,
)
from jarvis_voice.safety_shell import (  # noqa: F401
    _CONTROL_ROUTES, _PROC_PATH, _BASH_SECRET_ENV, _CONTINUED_LINE, _EXEC_EXT, _FETCHES_EXEC, _RUNS_FILE,
    _runs_downloaded, _READERS, _PART, _END, _END_FOLDER, _BROWSER_WORDS, _GENERIC_SECRET_TEXT,
    _POSIX_SECRET_TEXT, _MAC_SECRET_TEXT, _DELETE_WORDS, _DELETE_AT, _DELETE_API, _ROBO_MIRROR,
    _GIT_CLEAN_FORCE, _LISTING_FILTER, _LISTING_VERB, _PURE_FILTER, _KEPT_NAME, _kept_names,
    _readings_for_paths, _WRITE_WORDS, _WRITE_AT, _WRITE_API, _REDIRECT, _COPY_VERBS, _CONTENT_VERBS,
    _PATH_SWITCH, _VALUE_SWITCH, _STARTUP_PLACE, _PS_PROFILE, _RC_FILES, _POSIX_PLACES, _RECURSIVE_COPY,
    _MEMORY_DELETE_VERB, _MEMORY_SWITCHES, _MEMORY_VALUE_SWITCHES, _MEMORY_ASSIGN, _MEMORY_TOKEN, _Unreadable,
    _memory_redo, _memory_statements, _memory_value, _memory_targets,
)
from jarvis_voice.safety_tools import (  # noqa: F401
    _IMAGE_EXT, _KEYISH_PATTERN, _SECRET_LINES, _SECRET_FILTER_WORDS, _filters, _grep_prints_secrets,
    _system_file_why, WORKSPACE_TOOL_PREFIXES, _URL_TOOLS, _CONTROL_CHARS, _COMMAND_CONTROL, _looks_secret,
    workspace_tool_verdict, _PRIVATE_SUFFIXES, _PRIVATE_V4, _ipv4_number, _private_v4, _private_host,
    web_address_refusal, TOOL_ALLOW, TOOL_ASK, UNLISTED_TOOL_WHY, _tool_rows, TOOL_CLASSES, _CONNECTOR_TOOL,
    tool_class, tool_question, _fields, _format_free,
)
from jarvis_voice.safety_asks import (  # noqa: F401
    _command_of, _banner, _POWER, _POWER_AT, _RECYCLE, _UNINSTALL, _WSL_GONE, _NETWORK_OFF, _REGISTRY_DELETE,
    _FOLDER_DELETE, _MANY_DELETE, _EMPTY_FILE, _delete_count, _RUNS_LONG, _WAIT, _CURL_SHORT, _WEB_CMDLET,
    _SENDS, _SENDS_AT, _SPLAT_CALL, _SPLAT_BODY, _VARIABLE_CALL, _STATEMENT_END, _FILLED, _DOMAIN_TAIL,
    _LOOKUP_WORD, _LONG_LABEL, _FETCH_WORD, _ADDRESS, _QUERY_VARIABLE, _address_carries_data, _data_in_address,
    _SENSITIVE_READ, _VALUE_FLAGS, _VARIABLE_WORD, _PATH_FILLED, _BUILT_ADDRESS, _variable_target,
    _read_then_send, _OPEN_WORD, _ANY_ADDRESS, _address_built, _opened_address_carries_data, _address_is_data,
    _HOST_TOKEN, _pieces_in_addresses, _INLINE_CODE, _INLINE_NET, _INLINE_BUILT, _INLINE_READ,
    _inline_code_sends, _PS_HOST, _ENCODED_TEXT, _ENCODED_DEPTH, _encoded_commands, _GIT_JOIN, _GIT_PART,
    _GIT_RESET_HARD, _GIT_DISCARD, _GIT_STASH_GONE, _GIT_SUB, _BRANCH_FLAGS, _REBASE_SAFE, _git_elsewhere,
    _git_places, _checkout_path, _small_read, git_branch_published, shell_moves,
)

ENGINE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _long_path(path: str) -> str:
    """`path` with 8.3 short names spelled out (the Windows API first, then a known list)."""
    if "~" not in path:
        return path
    if IS_WINDOWS:
        path = _api_long_path(path)
        if "~" not in path:
            return path
    parts = re.split(r"([\\/])", path)
    for index, part in enumerate(parts):
        match = _SHORT_PART.match(part)
        if not match:
            continue
        stem = _stem(match.group("stem"))
        for name in _LONG_NAMES:
            if stem and _stem(name).startswith(stem):
                parts[index] = name
                break
    return "".join(parts)


def _short_names(text: str) -> str:
    mask = _quote_mask(text)
    return _SHORT_TOKEN.sub(lambda m: _marked(_long_path(m.group(0)).lower(), bool(mask[m.start()])), text)


def _normalize(text: str, bash: bool) -> str:
    """The de-obfuscated, expanded reading of a lower-case command (quotes kept)."""
    if not bash:
        text = _TICK_LINE_END.sub("", text)
        text = _TICK_SPACE_ARG.sub(lambda m: '"' + m.group(1) + '"', text)
    text = _TICK_ESCAPE.sub(r"\1", text)
    text = _EMPTY_QUOTES.sub("", text)

    def cast(match: re.Match[str]) -> str:
        raw = match.group(1) or match.group(2)
        try:
            code = int(raw, 16) if raw.startswith("0x") else int(raw)
            char = chr(code)
        except (ValueError, OverflowError):
            return match.group(0)
        return '"' + char + '"' if char == "'" else "'" + char + "'"

    text = _CHAR_CAST.sub(cast, text)
    if bash:
        text = _bash_names(text)
    for _ in range(_CONCAT_ROUNDS):
        joined = _CONCAT.sub(lambda m: "'" + m.group(2) + m.group(4) + "'", text)
        if joined == text:
            break
        text = joined
    for _ in range(_EXPAND_ROUNDS):
        expanded = _expand_once(text, bash)
        if expanded == text:
            break
        text = expanded
    text = _ps_assignments(text)
    text = _FS_PROVIDER.sub("", text)
    text = _UNC_LONG.sub(r"\\\\", text)
    text = _DEVICE_PREFIX.sub("", text)
    text = _loopback_share().sub(lambda m: m.group(1) + ":", text)
    text = _JOIN_PATH.sub(_join_paths, text)
    if "~" in text:
        text = _short_names(text)
    text = _NTFS_STREAM.sub("", text)
    return _unmark(text)


def normalize_command(command: Any, bash: bool = False) -> str:
    """The normalized (de-obfuscated, lower-case) reading of a command."""
    return _views("" if command is None else str(command), bash).norm


def _views(command: str, bash: bool = False) -> _Views:
    raw = ("" if command is None else str(command)).lower()
    in_bash = bool(bash or _BASH_WORD.search(raw))
    norm = _normalize(raw, in_bash)
    bare = re.sub(r"\\(?=\")|['\"^]", "", norm)  # an escaped quote goes with its backslash
    return _Views(raw, norm, bare, in_bash)


def _file_path(raw: Any, cwd: str = "", real: bool = False) -> str:
    """A file tool's path in comparable form: absolute, links followed on request, short names spelled out."""
    text = str(raw or "").strip().strip("'\"")
    if not text:
        return ""
    text = _expand_path_names(_strip_prefixes(text))
    if not os.path.isabs(text) and not re.match(r"^[A-Za-z]:", text):
        text = os.path.join(cwd or os.getcwd(), text)
    try:
        text = os.path.abspath(text)
        if real:
            text = os.path.realpath(text)
    except (OSError, ValueError):
        pass
    if IS_WINDOWS:
        stream = re.match(r"^([A-Za-z]:[^:]*):", text)
        if stream:
            text = stream.group(1)
    return _norm(_long_path(text))


def _clean_path(token: str, bash: bool) -> str:
    """One command argument as an absolute comparable path, or "" when it is not absolute."""
    text = re.sub(r"^-[\w-]+:(?=.)", "", str(token or "").strip())
    text = text.strip("'\"")
    if not text:
        return ""
    if IS_WINDOWS:
        # A Bash path may reach here with its slashes already flipped (the `.slashed` views).
        drive = _DRIVE_FORM.match(text.replace("\\", "/") if bash else text)
        if drive and (bash or drive.group(2) or text.lower().startswith(("/mnt/", "/cygdrive/"))):
            text = drive.group(1) + ":" + (drive.group(2) or "\\")
        if re.match(r"^[A-Za-z]:", text):
            pass
        elif text.startswith(("\\\\", "//")):
            if len(text) < 3 or text[2] in "\\/":
                return ""
        elif text.startswith("\\") or (text.startswith("/") and (bash or not _SHORT_SWITCH.fullmatch(text))):
            text = (_known("SystemDrive") or "C:") + "\\" + text.lstrip("\\/")
        else:
            return ""
    else:
        if not text.startswith(("/", "\\")):
            return ""
        text = "/" + text.lstrip("/\\")
    return _norm(_long_path(text))


def _in_folder(token: str, here: str, bash: bool) -> str:
    """An argument read inside the working folder `here` (absolute arguments stand alone)."""
    text = str(token or "").strip()
    param = re.match(r"^-[\w-]+:(.+)$", text)
    if param:
        text = param.group(1)
    if not text or text.startswith("-"):
        return ""
    if IS_WINDOWS and not bash and _SHORT_SWITCH.fullmatch(text):
        return ""
    absolute = _clean_path(text, bash)
    if absolute:
        return absolute
    if not here or text.startswith("$") or "://" in text or "=" in text:
        return ""
    return _norm(_join_here(here, text))


def _path_tokens(segment: str, bash: bool, home_relative: bool = False) -> list[str]:
    """The absolute paths a command piece names (relative ones read at home on request)."""
    found: list[str] = []
    for word in _words(segment):
        if not word or (word.startswith("-") and ":" not in word):
            continue
        path = _clean_path(word, bash)
        if not path and "=" in word:
            path = _clean_path(word.rsplit("=", 1)[1], bash)
        if not path and home_relative and not word.startswith(("$", "-", "/")) and "://" not in word:
            path = _norm(ntpath.join(_home(), word))
        if path and path not in found:
            found.append(path)
    return found


def _moved_to(statement: str, here: str, bash: bool) -> str:
    """The working folder after `statement` ("" when it cannot be known)."""
    words = _words(statement)
    if not words:
        return here
    verb = words[0].lower()
    if verb in ("pop-location", "popd"):
        return ""
    if verb not in _CD_VERBS:
        return here
    rest = [word for word in words[1:] if word.lower() not in _CD_SKIP]
    if not rest:
        return _norm(_home()) if bash else here
    target = rest[0]
    if target == "-" or target.startswith("$"):
        return ""
    place = _clean_path(target, bash)
    if place:
        return place
    return _norm(_join_here(here, target)) if here else ""


# ── Core folders (never deleted whole) and Jarvis's own folders ──────────────

def _folder(path: Any) -> str:
    """A folder in comparable form, short names spelled out the same way as file paths."""
    text = str(path or "").strip()
    return _norm(_long_path(text)) if text else ""


def _roots() -> set[str]:
    """Folders never deleted, nor anything that holds one."""
    home = _home()
    if IS_WINDOWS:
        drive = _known("SystemDrive")
        names = [drive, _known("SystemRoot"), _known("ProgramFiles"), _known("ProgramFiles(x86)"),
                 _known("ProgramData"), os.path.dirname(home), ntpath.join(drive, "Users"), home,
                 _known("APPDATA"), _known("LOCALAPPDATA"), _env("OneDrive") or "",
                 _env("OneDriveConsumer") or "", _env("OneDriveCommercial") or ""]
        names += [ntpath.join(home, part) for part in _HOME_KEEP_WIN]
    else:
        names = [os.path.dirname(home), home, *_POSIX_ROOTS]
        names += [os.path.join(home, part) for part in _HOME_KEEP_POSIX]
    return {folder for folder in map(_folder, names) if folder}


def _system_trees() -> list[str]:
    if IS_WINDOWS:
        names = [_known("SystemRoot"), _known("ProgramFiles"), _known("ProgramFiles(x86)"), _env("ProgramW6432") or ""]
    elif _IS_MAC:
        names = list(_MAC_TREES)
    else:
        names = list(_LINUX_TREES)
    return [folder for folder in map(_folder, names) if folder]


def _jarvis_dirs() -> list[str]:
    """Jarvis itself: the engine, its Python, and the app folder or the source checkout's siblings."""
    engine = ENGINE_DIR
    names = [engine, sys.prefix, sys.base_prefix]
    parent = os.path.dirname(engine.rstrip("\\/"))
    if os.path.basename(parent).lower() == "resources":
        names.append(os.path.dirname(parent))
    else:
        names += [os.path.join(parent, part) for part in ("jarvis-computer", "voice-runtime", "computer-runtime", "electron")]
    return [folder for folder in map(_folder, names) if folder]


def _exempt_dirs() -> list[str]:
    if not IS_WINDOWS:
        return []
    root = _known("SystemRoot")
    return [_folder(ntpath.join(root, *part)) for part in (("Temp",), ("SoftwareDistribution", "Download"), ("Prefetch",))]


class _Core:
    """The protected folders, worked out once per review."""

    def __init__(self) -> None:
        self.roots = _roots()
        jarvis = [d for d in _jarvis_dirs() if len(d) >= 4 and d not in self.roots]
        self.jarvis = jarvis
        self.system = _system_trees()
        self.trees = list(dict.fromkeys(self.system + jarvis))
        self.exempt = _exempt_dirs()
        self.holders: set[str] = set(self.roots)
        for folder in list(self.roots) + self.trees:
            self.holders.update(_ancestors(folder))
        self.holders.update(self.trees)

    def exempted(self, path: str) -> bool:
        return any(_inside(path, folder) for folder in self.exempt)

    def deletes(self, target: str) -> bool:
        """Would deleting `target` remove a core folder (or something in a protected tree)?"""
        if not target:
            return False
        if target == "\\" or re.fullmatch(r"[a-z]:", target):
            return True
        if self.exempted(target):
            return False
        if _WILD.search(target):
            pattern = _wild_regex(target)
            if any(pattern.match(folder) for folder in self.holders):
                return True
            return any(_fits_prefix(target, tree) for tree in self.trees)
        if target in self.holders:
            return True
        return any(_inside(target, tree) for tree in self.trees)

    def protected_tree(self, target: str) -> bool:
        return bool(target) and not self.exempted(target) and any(_inside(target, tree) for tree in self.trees)

    def system_tree(self, target: str) -> bool:
        return bool(target) and not self.exempted(target) and any(_inside(target, tree) for tree in self.system)
_PLACED_SECRET = re.compile(
    r"(?:^|\\)(?:\.docker\\config\.json|gh\\hosts\.yml|\.aws\\credentials|\.kube\\config"
    r"|jarvis(?: ai)?\\(?:auth|account|google_oauth|phone-cert|phone-key)\.json|system32\\config\\(?:sam|system|security))$"
)


def _is_secret_file(path: str) -> bool:
    """A comparable path whose file holds passwords, keys, cookies or tokens."""
    path = str(path or "").lower().replace("/", "\\").rstrip("\\")
    if not path:
        return False
    parts = path.split("\\")
    name = parts[-1]
    if name in _BROWSER_NAMES or name in _ALWAYS_NAMES or name in _GENERIC_NAMES:
        return True
    if _KEY_NAME.fullmatch(name) or _ENV_FILE.fullmatch(name) or _KEY_EXT.fullmatch(name):
        return True
    if ".ssh" in parts[:-1] and not _SSH_OPEN.fullmatch(name):
        return True
    if _PLACED_SECRET.search(path):
        return True
    if IS_LINUX and _LINUX_SECRET.search(path):
        return True
    return bool(_IS_MAC and _MAC_SECRET.search(path))


def jarvis_data_roots() -> list[str]:
    """The app's profile folders in comparable form."""
    roots: list[str] = []
    appdata = (_env("APPDATA") or "").strip()
    if appdata and os.path.isabs(appdata):
        roots += [_folder(os.path.join(appdata, "Jarvis")), _folder(os.path.join(appdata, "axe"))]
    agent_home = (_env("JARVIS_VOICE_AGENT_HOME") or "").strip().rstrip("\\/")
    if agent_home and os.path.isabs(agent_home) and os.path.basename(agent_home).lower() == "voice-beta-agent":
        roots.append(_folder(os.path.dirname(agent_home)))
    return list(dict.fromkeys(root for root in roots if root))


def _jarvis_data_file(path: str, memory_dir: str = "", writing: bool = False) -> bool:
    """File-tool rule: the profile is closed, except reads of three places (never by wildcard)."""
    if not path:
        return False
    if memory_dir:
        memory = _file_path(memory_dir)
        if memory and _inside(path, memory):
            return False
    if _DATA_NAMES.search(path.rsplit("\\", 1)[-1]):
        return True
    wild = bool(_WILD.search(path))
    for root in jarvis_data_roots():
        if _inside(path, root):
            if writing or wild:
                return True
            return not _DATA_READABLE.match(path[len(root):].lstrip("\\"))
        if wild and _wild_names(path, root):
            return True
    return False


# ── Process-wide settings: the user's own blocked phrases and the engine port ─

_user_blocked: list[str] = []
_engine_port = 0


def set_user_blocked(phrases: Iterable[Any] | None) -> None:
    """The user's "never run" phrases (Settings > Safety): case and spacing ignored."""
    global _user_blocked
    cleaned: list[str] = []
    for phrase in phrases or []:
        if isinstance(phrase, str):
            text = " ".join(phrase.lower().split())
            if text and text not in cleaned:
                cleaned.append(text)
    _user_blocked = cleaned


def set_engine_port(port: Any) -> None:
    """The engine's own HTTP port; commands that call it are refused. Anything but a port turns the rule off."""
    global _engine_port
    valid = isinstance(port, int) and not isinstance(port, bool) and 0 < port < 65536
    _engine_port = port if valid else 0


def _reads_engine(view: str) -> bool:
    if _CONTROL_ROUTES.search(view):
        return True
    if "/proc" in view and "environ" in view:
        return True
    for match in _PROC_PATH.finditer(view):
        parts = [part for part in match.group(1).strip("'\"").split("/") if part]
        if len(parts) >= 2 and _WILD.search(parts[-1]) and _wild_regex(parts[-1]).match("environ"):
            return True
    if not _engine_port:
        return False
    hosts = [r"localhost", r"127(?:\.\d{1,3}){1,3}", r"\[?(?:0{0,4}:){2,7}0{0,3}1\]?",
             r"\[?(?:0{0,4}:){2,5}ffff:(?:127(?:\.\d{1,3}){3}|7f[0-9a-f]{2}:[0-9a-f]{1,4})\]?",
             r"0\.0\.0\.0", r"0x7f[0-9a-f]*", r"0177(?:\.\d+){0,3}", r"2130706433", r"(?<![\w.:])0"]
    computer = (_env("COMPUTERNAME") or "").strip().lower()
    if computer:
        hosts.append(re.escape(computer))
    port = re.compile(r"(?:" + "|".join(hosts) + r"):0*" + str(_engine_port) + r"(?!\d)")
    return bool(port.search(view))
_ALWAYS_SECRET_TEXT = re.compile(
    r"\\(?:login data(?: for account)?(?:-journal)?|web data(?:-journal)?|local state|cookies(?:-journal|\.sqlite)?)" + _END
    + "|" + _PART + r"(?:logins\.json|key[34]\.db|signons\.sqlite|wallet\.dat|id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?"
    r"|\.git-credentials|[._]netrc|voice_beta\.json|(?:secret|groq|openai|openrouter|gemini|undo)_key\.json"
    r"|\.credentials\.json|[^\s\\'\"]*\.kdbx)" + _END
    + r"|\\\.docker\\config\.json|\bgh\\hosts\.yml|\\\.aws\\credentials" + _END
    + r"|\bjarvis(?: ai)?\\(?:auth|account|google_oauth|phone-cert|phone-key)\.json|\\system32\\config\\(?:sam|system|security)\b"
    r"|\\\.ssh\\(?!(?:known_hosts(?:\.old)?|config|authorized_keys2?)" + _END + r")(?![^\s\\'\"]*\.pub" + _END + r")[^\s\\'\"*?]+"
)


def _shell_secret(views: _Views, cwd: str = "") -> bool:
    """Does the command read a saved password, cookie, key or token file?"""
    for view in views.slashed:
        if _ALWAYS_SECRET_TEXT.search(view):
            return True
        if IS_LINUX and _POSIX_SECRET_TEXT.search(view):
            return True
        if _IS_MAC and _MAC_SECRET_TEXT.search(view):
            return True
        if not _READERS.search(view):
            continue
        if _BROWSER_WORDS.search(view) or _GENERIC_SECRET_TEXT.search(view):
            return True
        here = cwd
        for statement in _shell_statements(view):
            here = _moved_to(statement, here, views.bash)
            reads = bool(_READERS.search(statement))
            for word in _arguments(statement):
                last = word.replace("/", "\\").rstrip("\\").rsplit("\\", 1)[-1]
                if reads and _WILD.search(last) and _wildcard_secret(last):
                    return True
                if reads and here and _SECRET_DIR.search(here + "\\") and not word.startswith("-"):
                    if word in ("*", ".", "*.*") or _is_secret_file(here + "\\" + last) or _SECRET_DIR.search(here).group(0) in (
                        "\\user data", "\\user data\\", "\\firefox\\profiles", "\\firefox\\profiles\\"
                    ) and last in _BROWSER_NAMES:
                        return True
    return False


def _segment_paths(segment: str, here: str, bash: bool, skip_first: bool = True) -> list[str]:
    words = _words(segment)
    if skip_first:
        words = words[1:]
    paths: list[str] = []
    for word in words:
        path = _in_folder(word, here, bash)
        if not path and "=" in word:
            path = _clean_path(word.rsplit("=", 1)[1], bash)
        if path and path not in paths:
            paths.append(path)
    return paths


def _listed(segment: str, here: str, bash: bool, core: _Core, before: list[str] | None = None) -> list[str]:
    """Paths a pipeline piece hands on to the next one.

    A filtered listing counts only where its wildcard can name a core folder: either the path
    itself is a wildcard (`C:\\Win*`), or the folder listed joined with a kept name
    (`Get-ChildItem C:\\ | Where-Object Name -like "Win*"`) is one.
    """
    words = _words(segment)
    head = words[0].lower() if words else ""
    if _PURE_FILTER.match(head):
        paths = list(before or [])
    else:
        paths = _segment_paths(segment, here, bash)
        if not paths and head and _LISTING_VERB.match(head) and here:
            paths = [here]
    if not _LISTING_FILTER.search(segment):
        return paths
    candidates = [p for p in paths if _WILD.search(p)]
    for name in _kept_names(segment):
        if name and "\\" not in name and "/" not in name:
            candidates += [p.rstrip("\\") + "\\" + name for p in paths if not _WILD.search(p)]
    return [c for c in candidates if _WILD.search(c) and any(_wild_regex(c).match(f) for f in core.holders)]


def _delete_targets(segment: str, here: str, bash: bool, listed: list[str]) -> list[str] | None:
    """What a delete in this piece reaches, or None when the piece deletes nothing."""
    if _ROBO_MIRROR.search(segment):
        paths = [p for p in _segment_paths(segment, here, bash) if p]
        return paths[1:2]
    if _GIT_CLEAN_FORCE.search(segment):
        return ([here] if here else []) + _path_tokens(segment, bash)
    found = _DELETE_AT.search(segment)
    if found is None:
        api = _DELETE_API.search(segment)
        if api is None:
            return None
        return _segment_paths(segment, here, bash, skip_first=False) + list(listed)
    rest = segment[found.end():]
    return _segment_paths(rest, here, bash, skip_first=False) + list(listed)


def _walk(view: str, cwd: str, bash: bool):
    """(statement index, pipeline pieces, working folder) for each statement of a reading."""
    here = _clean_path(cwd, False) if cwd else ""
    for statement in _shell_statements(view):
        here = _moved_to(statement, here, bash)
        yield statement, _pipeline(statement), here


def _deletes_core(views: _Views, cwd: str, core: _Core) -> bool:
    for view in _readings_for_paths(views):
        for _statement, pieces, here in _walk(view, cwd, views.bash):
            listed: list[str] = []
            for piece in pieces:
                targets = _delete_targets(piece, here, views.bash, listed)
                if targets is not None and any(core.deletes(t) for t in targets):
                    return True
                listed = _listed(piece, here, views.bash, core, listed)
    return False


def _write_targets(segment: str, here: str, bash: bool) -> tuple[list[str], list[str], bool]:
    """(target paths, relative words as written, mentions $profile) for one pipeline piece."""
    targets: list[str] = []
    words_seen: list[str] = []
    profile = False

    def add(word: str) -> None:
        nonlocal profile
        word = word.strip()
        if not word:
            return
        if "$profile" in word:
            profile = True
        words_seen.append(word)
        path = _in_folder(word, here, bash)
        if path and path not in targets:
            targets.append(path)

    for match in _REDIRECT.finditer(segment):
        target = match.group(1)
        if target.startswith(("(", "$(")):
            for word in _words(target):
                add(word)
        else:
            add(target.strip("'\""))
    api = _WRITE_API.search(segment)
    if api:
        args = _words(segment[api.end():])
        pick = args[1:2] if api.group("op") in ("copy", "move") else args[:1]
        for word in pick:
            add(word)
    found = _WRITE_AT.search(segment)
    if found is None:
        return targets, words_seen, profile
    verb = found.group("wv")
    words = _words(segment[found.end():])
    named: list[str] = []
    positional: list[str] = []
    skip_value = False
    for word in words:
        if skip_value:
            skip_value = False
            continue
        switch = _PATH_SWITCH.match(word)
        if switch:
            if switch.group(1):
                named.append(switch.group(1))
            else:
                skip_value = False
                named.append("\0next")
            continue
        if named and named[-1] == "\0next":
            named[-1] = word
            continue
        if word.startswith("-"):
            skip_value = bool(_VALUE_SWITCH.match(word)) and word not in ("-force",)
            continue
        if IS_WINDOWS and not bash and re.fullmatch(r"/[a-z]{1,12}(?::\S*)?", word):
            continue
        positional.append(word)
    named = [n for n in named if n != "\0next"]
    if verb in _COPY_VERBS:
        if named:
            chosen = named
        elif bash and verb == "cp" and re.search(r"\s(?:-[a-z]*[sl]|--symbolic-link|--link)", segment[found.end():]):
            chosen = positional
        elif positional and not _clean_path(positional[0], bash):
            chosen = positional
        else:
            chosen = positional[1:]
    elif verb in ("ln", "mklink"):
        chosen = named + positional
    elif verb in _CONTENT_VERBS:
        chosen = named or positional[:1]
    elif verb == "expand-archive":
        chosen = named or positional[1:2]
    else:
        chosen = named + positional
    for word in chosen:
        add(word)
    return targets, words_seen, profile


def _sign_in_place(path: str) -> bool:
    """Startup folder, PowerShell profiles and (POSIX) autostart places and shell profiles."""
    if _STARTUP_PLACE.search(path) or _PS_PROFILE.search(path):
        return True
    if IS_WINDOWS:
        return False
    home = _folder(_home())
    places = ["\\".join((home,) + place) for place in _POSIX_PLACES] + [home + "\\" + rc for rc in _RC_FILES]
    return any(_inside(path, place) for place in places)


def _protected_write(path: str, core: _Core) -> bool:
    return core.protected_tree(path) or _sign_in_place(path)


def _claude_place(path: str) -> bool:
    home = _folder(_home())
    return _inside(path, home + "\\.claude") or path == home + "\\.claude.json"


def _shell_writes(views: _Views, cwd: str, memory_dir: str, core: _Core) -> str:
    """The reason when a command writes a protected place or Claude Code's settings, else ""."""
    memory = _file_path(memory_dir) if memory_dir else ""
    home = _folder(_home())
    claude = False
    for view in _readings_for_paths(views):
        for _statement, pieces, here in _walk(view, cwd, views.bash):
            listed: list[str] = []
            for piece in pieces:
                targets, words, profile = _write_targets(piece, here, views.bash)
                if profile:
                    return PROTECTED_WRITE_WHY
                if any(_protected_write(t, core) for t in targets):
                    return PROTECTED_WRITE_WHY
                removed = _delete_targets(piece, here, views.bash, listed)
                touched = targets + (removed or [])
                changes = bool(words) or removed is not None
                if changes and not here:
                    for word in words + _arguments(piece):
                        bare_word = re.sub(r"^(?:\.[\\/])+", "", word)
                        if bare_word.lower().startswith(".claude"):
                            touched.append(_norm(ntpath.join(home, bare_word)))
                listed = _listed(piece, here, views.bash, core, listed)
                if any(_claude_place(t) and not (memory and _inside(t, memory)) for t in touched):
                    claude = True
    return CLAUDE_CONFIG_WHY if claude else ""


def _touches_jarvis_data(views: _Views, memory_dir: str = "") -> bool:
    """Shell rule: the app's profile is never opened by a command (the memory folder aside)."""
    roots = jarvis_data_roots()
    memory = _file_path(memory_dir) if memory_dir else ""
    for view in _readings_for_paths(views):
        if _DATA_NAMES.search(view):
            return True
        if not roots:
            continue
        for statement in _shell_statements(view):
            for piece in _pipeline(statement):
                paths = _path_tokens(piece, views.bash)
                for path in paths:
                    if memory and _inside(path, memory):
                        continue
                    for root in roots:
                        if _inside(path, root) or (_WILD.search(path) and _wild_names(path, root)):
                            return True
                copy = _RECURSIVE_COPY.search(piece)
                if paths and copy:
                    archive = re.match(r"\b(?:zip|7z|tar)\b", copy.group(0))
                    sources = paths[1:] if archive else paths[:-1] if len(paths) > 1 else paths
                    if any(root.startswith(source + "\\") or source in ("\\",) for root in roots for source in sources):
                        return True
                    here_word = re.search(r"(?:^|\s)\.(?=\s|$)", piece)
                    if here_word and any(root.startswith(p + "\\") for root in roots for p in paths):
                        return True
    return False


def review_memory_delete(command: str, memory_dir: str) -> Verdict | None:
    """A delete inside the memory folder: allowed when every file is named plainly; None when it is not one."""
    if not memory_dir or not command:
        return None
    views = _views(command)
    if not (_DELETE_AT.search(views.norm) or _DELETE_API.search(views.norm)):
        return None
    memory = _file_path(memory_dir)
    if not memory or not any(memory in view for view in views.slashed):
        return None
    try:
        targets = _memory_targets(views.norm)
    except _Unreadable:
        return _memory_redo(memory_dir)
    if not targets:
        return _memory_redo(memory_dir)
    for target in targets:
        if not (os.path.isabs(target) or re.match(r"^[a-z]:", target)):
            return None
        path = _norm(ntpath.normpath(target) if IS_WINDOWS else os.path.normpath(target))
        path = _norm(_long_path(path))
        if not _inside(path, memory):
            return None
        rest = path[len(memory):].strip("\\")
        if not rest or any(part.startswith(".") for part in rest.split("\\")):
            return _deny(MEMORY_BACKUP)
    return ALLOW


# ── Reviewing a shell command ─────────────────────────────────────────────────

def _review_shell(text: str, memory_dir: str, bash: bool, cwd: str, core: _Core | None = None) -> Verdict:
    """One reading of a command through every shell rule, first hit wins."""
    views = _views(text, bash)
    readings = views.all
    for pattern, why in _NEVER:
        if any(pattern.search(view) for view in readings):
            return _deny(why)
    if any(_reads_engine(view) for view in readings):
        return _deny(ENGINE_SELF_WHY)
    if _user_blocked:
        flat = [" ".join(view.split()) for view in readings]
        for phrase in _user_blocked:
            if any(phrase in view for view in flat):
                return _deny(f'the user blocked commands that contain "{phrase}" (Settings > Safety)')
    if views.bash and (_BASH_SECRET_ENV.search(views.raw) or _BASH_SECRET_ENV.search(views.bare)):
        return _deny(_ENV_SECRET_READ)
    if any(_runs_downloaded(view) for view in readings):
        return _deny(_RUNS_DOWNLOADED)
    if _shell_secret(views, _clean_path(cwd, False) if cwd else ""):
        return _deny(SECRET_SHELL_WHY)
    core = core or _Core()
    if _deletes_core(views, cwd, core):
        return _deny(CORE_FOLDER_WHY)
    written = _shell_writes(views, cwd, memory_dir, core)
    if written:
        return _deny(written)
    if _touches_jarvis_data(views, memory_dir):
        return _deny(JARVIS_DATA_WHY)
    memory = review_memory_delete(text, memory_dir)
    return memory if memory is not None else ALLOW


def review_powershell(command: str, memory_dir: str = "", bash: bool = False, cwd: str = "") -> Verdict:
    """A shell command (PowerShell, or Bash with bash=True)."""
    text = str(command or "")
    core = _Core()
    verdict = _review_shell(text, memory_dir, bash, cwd, core)
    if verdict.action == "deny":
        return verdict
    if _CONTINUED_LINE.search(text):
        joined = _review_shell(_CONTINUED_LINE.sub("", text), memory_dir, bash, cwd, core)
        if joined.action == "deny":
            return joined
    in_bash = bool(bash or _BASH_WORD.search(text.lower()))
    if text.count("$'") > _ANSI_C_MAX_READINGS and in_bash:
        return _deny(ANSI_C_COUNT_WHY)
    for reading in _bash_readings(text):
        extra = _review_shell(reading, memory_dir, True, cwd, core)
        if extra.action == "deny":
            return extra
    return verdict


def _pattern_long(pattern: str) -> str:
    """A wildcard pattern whose leading folders (those without a wildcard) are spelled the way a
    path is: prefixes dropped, names expanded, 8.3 short names written out. Without this a pattern
    under C:\\Users\\RUNNER~1\\... was compared with the long name of the same folder and let through."""
    parts = re.split(r"([\\/])", str(pattern or ""))
    cut = next((i for i, part in enumerate(parts) if any(ch in part for ch in "*?[{")), len(parts))
    head, tail = "".join(parts[:cut]), "".join(parts[cut:])
    if not head.strip("\\/"):
        return pattern
    try:
        head = _long_path(_expand_path_names(_strip_prefixes(head)))
    except (OSError, ValueError):
        return pattern
    return head + tail


def review_file(tool_name: str, tool_input: dict, memory_dir: str = "", cwd: str = "") -> Verdict:
    """Read / Glob / Grep / Write / Edit / MultiEdit / NotebookEdit."""
    tool_input = tool_input if isinstance(tool_input, dict) else {}
    raws = [str(tool_input.get(key)) for key in ("file_path", "path", "notebook_path")
            if isinstance(tool_input.get(key), str) and tool_input.get(key).strip()]
    paths: list[str] = []
    for raw in raws:
        for real in (False, True):
            path = _file_path(raw, cwd, real=real)
            if path and path not in paths:
                paths.append(path)
    if tool_name == "Grep" and any(_SECRET_DIR.search(path) for path in paths):
        return _deny(SECRET_WHY)
    pattern = str(tool_input.get("pattern") or "") if tool_name in ("Glob", "Grep") else ""
    if pattern and _FACE_PRINTS.search("\\" + _norm(pattern) + "\\"):
        return _deny(FACE_PRINTS_WHY)
    name_filter = str(tool_input.get("glob") or "") if tool_name == "Grep" else pattern if tool_name == "Glob" else ""
    if name_filter:
        bases = paths[:1] or [""]
        for base in bases:
            joined = _norm(_pattern_long(ntpath.join(base, name_filter) if base and not os.path.isabs(name_filter) else name_filter))
            last = joined.rsplit("\\", 1)[-1]
            if _FACE_PRINTS.search(joined + "\\"):
                return _deny(FACE_PRINTS_WHY)
            if _is_secret_file(joined) or _wildcard_secret(last):
                return _deny(SECRET_WHY)
            if _jarvis_data_file(joined, memory_dir):
                return _deny(JARVIS_DATA_WHY)
    if tool_name == "Grep" and _grep_prints_secrets(tool_input):
        return Verdict("redo", GREP_SECRET_WHY)
    if not paths:
        return ALLOW
    writing = tool_name in WRITE_TOOLS
    memory = _file_path(memory_dir) if memory_dir else ""
    core: _Core | None = None
    for path in paths:
        if re.search(r"\\proc\\[^\\]+\\environ$", path):
            return _deny(ENGINE_SELF_WHY)
        if _FACE_PRINTS.search(path + "\\"):
            return _deny(FACE_PRINTS_WHY)
        if _is_secret_file(path):
            return _deny(SECRET_WHY)
        if _jarvis_data_file(path, memory_dir, writing):
            return _deny(JARVIS_DATA_WHY)
        if not writing:
            continue
        core = core or _Core()
        if core.system_tree(path):
            return _deny(_system_file_why())
        if _protected_write(path, core):
            return _deny(PROTECTED_WRITE_WHY)
        if _claude_place(path):
            return _deny(CLAUDE_CONFIG_WHY)
        if memory and _inside(path, memory):
            rest = path[len(memory):].strip("\\")
            if not rest or any(part.startswith(".") for part in rest.split("\\")):
                return _deny(MEMORY_BACKUP)
            if path.endswith(_IMAGE_EXT):
                return _deny(MEMORY_PICTURE_WHY)
    return ALLOW


def review_typed(text: str, memory_dir: str = "") -> Verdict:
    """Text typed on screen: refused only when it is a never-run command."""
    text = str(text or "")
    if text.count("$'") > _ANSI_C_MAX_READINGS:
        return _deny(TYPED_ANSI_C_WHY)
    verdict = review_powershell(text, memory_dir)
    if verdict.action == "deny":
        return _deny(_TYPED_PREFIX + verdict.reason)
    return ALLOW


def is_private_path(path: str) -> bool:
    """A secret file or a face print: never copied, snapshotted or attached."""
    comparable = _file_path(path)
    return bool(comparable) and (bool(_FACE_PRINTS.search(comparable + "\\")) or _is_secret_file(comparable))


# ── The door ──────────────────────────────────────────────────────────────────

def _review_tool_text(tool_name: str, tool_input: dict, memory_dir: str, cwd: str) -> Verdict:
    special = workspace_tool_verdict(tool_name, tool_input)
    if special is not None:
        return special
    if tool_name in SHELL_TOOLS:
        return review_powershell(str(tool_input.get("command") or ""), memory_dir, bash=tool_name == "Bash", cwd=cwd)
    if tool_name in READ_TOOLS or tool_name in WRITE_TOOLS:
        return review_file(tool_name, tool_input, memory_dir, cwd)
    if tool_name in SCREEN_TEXT_TOOLS:
        return review_typed(str(tool_input.get("text") or ""), memory_dir)
    if tool_class(tool_name) == TOOL_ALLOW:
        return ALLOW
    return Verdict("ask", UNLISTED_TOOL_WHY)


def review_tool(tool_name: str, tool_input: dict, memory_dir: str = "", cwd: str = "") -> Verdict:
    """Every tool call the brain makes passes here first."""
    tool_input = tool_input if isinstance(tool_input, dict) else {}
    marked: list[str] = []
    for field in _fields(tool_name):
        value = tool_input.get(field)
        if not isinstance(value, str) or not value:
            continue
        if field == "command" and _COMMAND_CONTROL.search(value):
            return _deny(HIDDEN_CHARS_WHY)
        if field != "command" and field != "text" and _CONTROL_CHARS.search(value):
            return _deny(HIDDEN_CHARS_WHY)
        if _format_free(value) != value:
            marked.append(field)
    verdict = _review_tool_text(tool_name, tool_input, memory_dir, cwd)
    if marked and verdict.action != "deny":
        cleaned = dict(tool_input)
        for field in marked:
            cleaned[field] = _format_free(cleaned[field])
        second = _review_tool_text(tool_name, cleaned, memory_dir, cwd)
        if second.action == "deny":
            return second
    return verdict


def irreversible(tool_name: str, tool_input: dict, memory_dir: str = "") -> str:
    """Plain words for an irreversible action (asked about when that setting is on), or ""."""
    command = _command_of(tool_name, tool_input)
    if not command.strip():
        return ""
    views = _views(command, tool_name == "Bash").all

    def hit(*patterns: re.Pattern[str]) -> bool:
        return any(pattern.search(view) for pattern in patterns for view in views)

    if hit(_POWER, _POWER_AT):
        return KIND_POWER
    if hit(_RECYCLE):
        return KIND_RECYCLE
    if hit(_UNINSTALL):
        return KIND_UNINSTALL
    if hit(_WSL_GONE):
        return KIND_WSL
    if hit(_NETWORK_OFF):
        return KIND_NETWORK
    if hit(_REGISTRY_DELETE):
        return KIND_REGISTRY
    if memory_dir and review_memory_delete(command, memory_dir) is ALLOW:
        return ""
    if hit(_FOLDER_DELETE):
        return KIND_FOLDER
    if hit(_ROBO_MIRROR):
        return KIND_MIRROR
    if hit(_GIT_CLEAN_FORCE):
        return KIND_GIT_CLEAN
    if hit(re.compile(r"\bgit\b[^\n;|]*\breset\b[^\n;|]*--hard\b")):
        return KIND_GIT_RESET
    if hit(_MANY_DELETE) and any(_DELETE_AT.search(v) or _DELETE_API.search(v) or "find" in v for v in views):
        return KIND_MANY
    if any(_delete_count(view) > MANY_FILES for view in views):
        return KIND_MANY
    if hit(_EMPTY_FILE):
        return KIND_EMPTY
    return ""


def power_action(tool_name: str, tool_input: dict) -> bool:
    """Shut down / restart / sign out / sleep (always asked)."""
    command = _command_of(tool_name, tool_input)
    if not command.strip():
        return False
    return any(p.search(v) for v in _views(command, tool_name == "Bash").all for p in (_POWER, _POWER_AT))


def approval_summary(tool_name: str, tool_input: dict, memory_dir: str = "", limit: int = 240) -> str:
    kind = irreversible(tool_name, tool_input, memory_dir)
    return _banner(kind, _command_of(tool_name, tool_input), limit) if kind else ""


def runs_long(command: str) -> bool:
    """Long by its shape: installs, clones, big copies, archives, waits of 5 s or more."""
    if not isinstance(command, str) or not command.strip():
        return False
    if _RUNS_LONG.search(command):
        return True
    for match in _WAIT.finditer(command):
        if re.search(r"start-sleep\s+-m", match.group(0), re.IGNORECASE):
            continue
        number = next(g for g in match.groups() if g is not None)
        if float(number) >= LONG_SLEEP_SECS:
            return True
    return False


def _sending(text: str, views: list[str], depth: int = 0) -> bool:
    if _CURL_SHORT.search(text):
        return True
    for inner in _encoded_commands(text):
        if inner is None or depth >= _ENCODED_DEPTH:
            return True
        if _sending(inner, _views(inner, False).all, depth + 1):
            return True
    if _pieces_in_addresses(text) or _address_is_data(text):
        return True
    for view in views:
        if _SENDS.search(view) or _SENDS_AT.search(view):
            return True
        if _data_in_address(view) or _read_then_send(view) or _inline_code_sends(view) or _opened_address_carries_data(view):
            return True
        if _SPLAT_CALL.search(view) and _SPLAT_BODY.search(view):
            return True
        for call in _VARIABLE_CALL.finditer(view):
            args = call.group(1)
            if re.search(r"https?://", args) or re.search(r"\s-(?:inf|bod|form|method|t\b|f\b|d\b)|--(?:data|form|upload)", args):
                return True
    return False


def sends_off_pc(tool_name: str, tool_input: dict) -> str:
    """SEND_OFF_PC when a command or typed text sends files or data away (asked every time), else ""."""
    if not isinstance(tool_input, dict):
        return ""
    if tool_name in SHELL_TOOLS:
        text = tool_input.get("command")
    elif tool_name in SCREEN_TEXT_TOOLS:
        text = tool_input.get("text")
    else:
        return ""
    if not isinstance(text, str) or not text.strip():
        return ""
    return SEND_OFF_PC if _sending(text, _views(text, tool_name == "Bash").all) else ""


def send_summary(tool_name: str, tool_input: dict, limit: int = 240) -> str:
    if not sends_off_pc(tool_name, tool_input):
        return ""
    field = "command" if tool_name in SHELL_TOOLS else "text"
    return _banner(SEND_OFF_PC, str(tool_input.get(field) or ""), limit)


def destructive_git(tool_name: str, tool_input: dict, cwd: str = "", moved: bool = False) -> str:
    """The kind of Git change that throws work away (always asked), or ""."""
    command = _command_of(tool_name, tool_input)
    if "git" not in command.lower():
        return ""
    joined = _GIT_JOIN.sub(" ", command)
    lower = _views(joined, tool_name == "Bash").all
    plain = re.sub(r"['\"`]", "", joined)
    originals = [joined, plain]
    if any(_GIT_RESET_HARD.search(v) for v in lower):
        return KIND_GIT_RESET
    if any(_GIT_CLEAN_FORCE.search(v) for v in lower):
        return KIND_GIT_CLEAN
    if any(_GIT_DISCARD.search(v) for v in lower):
        return GIT_DISCARD
    found: dict[str, str] = {}
    for text in originals:
        for match in _GIT_SUB.finditer(text):
            sub = match.group("sub").lower()
            args = [a for a in match.group("args").split() if "<" not in a and ">" not in a]
            if sub == "checkout" and "--" not in args and _checkout_path(args, text, cwd, moved):
                found.setdefault("checkout", GIT_DISCARD)
            elif sub == "restore":
                staged = any(a == "--staged" or re.fullmatch(r"-[A-Za-z]*S[A-Za-z]*", a) for a in args)
                tree = any(a == "--worktree" or re.fullmatch(r"-[A-Za-z]*W[A-Za-z]*", a) for a in args)
                if tree or not staged:
                    found.setdefault("restore", GIT_DISCARD)
            elif sub == "push":
                if any(re.fullmatch(r"-[a-z]*f[a-z]*", a) or a in ("--force", "--force-with-lease", "--force-if-includes",
                       "--mirror", "--delete", "-d") or a.startswith(("--force-with-lease=", "+", ":")) for a in args):
                    found.setdefault("push", GIT_FORCE_PUSH)
            elif sub == "branch":
                short = [a for a in args if re.fullmatch(r"-[a-zA-Z]+", a)]
                capital = any("D" in a for a in short)
                deleting = "--delete" in args or any("d" in a for a in short)
                forced = "--force" in args or any("f" in a for a in short)
                if capital or (deleting and forced):
                    found.setdefault("branch", GIT_BRANCH)
            elif sub == "rebase":
                if not any(a in _REBASE_SAFE for a in args):
                    if moved or _git_elsewhere(text) or (git_branch_published(cwd) if cwd else None) is not False:
                        found.setdefault("rebase", GIT_REBASE)
    for key in ("checkout", "restore"):
        if key in found:
            return found[key]
    if "push" in found:
        return found["push"]
    if "branch" in found:
        return found["branch"]
    if any(_GIT_STASH_GONE.search(v) for v in lower):
        return GIT_STASH
    return found.get("rebase", "")


def git_summary(tool_name: str, tool_input: dict, cwd: str = "", limit: int = 240, moved: bool = False) -> str:
    kind = destructive_git(tool_name, tool_input, cwd, moved)
    return _banner(kind, _command_of(tool_name, tool_input), limit) if kind else ""


def writes_locked_skill(tool_name: str, tool_input: dict, locked: Iterable[str]) -> bool:
    """A write into, or a command naming, a locked skills folder."""
    folders = [str(f) for f in (locked or []) if str(f or "").strip()]
    if not folders or not isinstance(tool_input, dict):
        return False
    if tool_name in WRITE_TOOLS:
        raw = next((tool_input.get(k) for k in ("file_path", "path", "notebook_path") if isinstance(tool_input.get(k), str)), "")
        path = _file_path(raw) if raw else ""
        return bool(path) and any(_inside(path, _folder(folder)) for folder in folders)
    if tool_name in SHELL_TOOLS:
        command = str(tool_input.get("command") or "")
        views = _views(command, tool_name == "Bash")
        texts = views.all + views.slashed
        names = set()
        for folder in folders:
            names.add(_folder(folder))
            names.add(folder.lower().replace("/", "\\").rstrip("\\"))
        return any(name and name in text for name in names for text in texts)
    return False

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

IS_WINDOWS = hostos.on_windows()
IS_LINUX = hostos.on_linux()
# macOS is not a system Jarvis is built for, but the rules for its system folders and key stores stay
# (they cost nothing elsewhere and are never the weaker answer).
_IS_MAC = hostos.on_mac()

ENGINE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

SHELL_TOOLS = frozenset({"PowerShell", "Bash"})
WRITE_TOOLS = frozenset({"Write", "Edit", "MultiEdit", "NotebookEdit"})
READ_TOOLS = frozenset({"Read", "Glob", "Grep"})
SCREEN_PREFIX = "mcp__computer__"
SCREEN_TYPE_TOOL = SCREEN_PREFIX + "type"
SCREEN_KEY_TOOL = SCREEN_PREFIX + "key"
SCREEN_TEXT_TOOLS = frozenset({SCREEN_TYPE_TOOL, SCREEN_KEY_TOOL})

LONG_SLEEP_SECS = 5
MANY_FILES = 5
GIT_CONFIG_MAX_BYTES = 1024 * 1024
_ANSI_C_MAX_READINGS = 8
_GIT_WALK_LEVELS = 40
_CONCAT_ROUNDS = 64
_EXPAND_ROUNDS = 4


@dataclass(frozen=True)
class Verdict:
    action: str
    reason: str = ""


ALLOW = Verdict("allow")


def _deny(reason: str) -> Verdict:
    return Verdict("deny", reason)


# ── Reasons (exact text: the app, prompts and tests match these) ──────────────

SECRET_WHY = "that file holds passwords, keys or other secrets"
SECRET_SHELL_WHY = "it reads saved passwords, cookies, keys or other secrets"
if IS_WINDOWS:
    CORE_FOLDER_WHY = (
        "it would delete an entire core folder of this PC "
        "(a drive, Windows, Program Files, the whole user folder or Jarvis itself)"
    )
    PROTECTED_WRITE_WHY = (
        "that place belongs to Windows, an installed program, Jarvis itself, "
        "or runs code at sign-in (Startup folder, PowerShell profile)"
    )
else:
    CORE_FOLDER_WHY = (
        "it would delete or take over an entire core folder of this PC "
        "(the whole disk, a system folder, the whole user folder or Jarvis itself)"
    )
    PROTECTED_WRITE_WHY = (
        "that place belongs to the system, an installed program, Jarvis itself, "
        "or runs code at sign-in (autostart folder, shell profile)"
    )
CLAUDE_CONFIG_WHY = (
    "that is Claude Code's own settings folder (.claude: settings, hooks, skills, scheduled tasks); "
    "changing it could make code or prompts run later without anyone asking"
)
FACE_PRINTS_WHY = "that folder holds their face prints, which stay on this PC and are never read into a conversation"
MEMORY_PICTURE_WHY = (
    "pictures in memory are saved only by Jarvis itself (remember_photo); "
    "look at one with Read, and write its story in the photo's .md note"
)
MEMORY_BACKUP = "it would delete Jarvis's whole memory folder or its backup"
JARVIS_DATA_WHY = "that is Jarvis's own data folder (chats, saved keys, settings); commands never open it"
ENGINE_SELF_WHY = (
    "it reads another program's start-up environment or calls Jarvis's own engine; commands never do that"
)
_RUNS_DOWNLOADED = "it runs code downloaded from the internet, from a network share, or hidden in an encoded command"
GREP_SECRET_WHY = (
    "a search that prints lines with keys, tokens or passwords must say which files to read: "
    "add a glob or type for the files meant (for example *.py), or search for file names only"
)
ANSI_C_COUNT_WHY = (
    "it writes its words in more Bash $'...' strings than Jarvis reads, so a command could be hidden in it; "
    "use fewer of them"
)
TYPED_ANSI_C_WHY = (
    "the typed text writes its words in more Bash $'...' strings than Jarvis reads, "
    "so a command could be hidden in it"
)
HIDDEN_CHARS_WHY = "it hides characters (a null byte or another control character) inside a command or a file path"
SEND_OFF_PC = "Send files or data off this PC (এই পিসি থেকে ফাইল বা ডেটা বাইরে পাঠানো)"
SKILL_VIA_APP = (
    "NOT RUN: skills are saved with the save_skill tool, so Jarvis checks the skill and the user confirms it. "
    "Call save_skill with the name, description and steps instead of writing the file."
)
_ENV_SECRET_READ = "it reads API keys or tokens from the environment"
_TYPED_PREFIX = "the typed text is a command that is never run: "
_WINDOWS_FILE_WHY = "that file belongs to Windows or an installed program"
_LINUX_FILE_WHY = "that file belongs to Linux or an installed program"
_MAC_FILE_WHY = "that file belongs to macOS or an installed program"
_LOCAL_ADDRESS_WHY = "this PC, the local network and private addresses never open in the Jarvis Browser"

KIND_POWER = "Shut down, restart, sign out or sleep this PC"
KIND_RECYCLE = "Empty the Recycle Bin"
KIND_UNINSTALL = "Uninstall an app"
KIND_WSL = "Delete a Linux install (WSL) and its files"
KIND_NETWORK = "Turn off the network or Wi-Fi"
KIND_REGISTRY = "Delete Windows registry settings"
KIND_FOLDER = "Delete a folder and everything in it"
KIND_MIRROR = "Delete files with a mirror copy (robocopy /MIR)"
KIND_GIT_CLEAN = "Delete files Git does not track"
KIND_GIT_RESET = "Throw away uncommitted code changes"
KIND_MANY = "Delete many files"
KIND_EMPTY = "Empty a file"
GIT_DISCARD = "Throw away uncommitted changes to files (Git)"
GIT_FORCE_PUSH = "Overwrite or delete history on the Git server (force push)"
GIT_BRANCH = "Delete a Git branch that may hold work not merged anywhere"
GIT_STASH = "Delete changes saved in the Git stash"
GIT_REBASE = "Rewrite Git history that may already be on the server (rebase)"


# ── The shared hard-deny list (command_rules.json, also read by the app) ─────

_RULES_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "command_rules.json")
_RULE_FLAGS = {"i": re.IGNORECASE, "m": re.MULTILINE, "s": re.DOTALL}
# The only rule-file format this reader knows; any other `version` is refused (fail closed).
_RULES_FORMAT_VERSION = 1


def _load_rules(path: str = _RULES_FILE) -> list[tuple[re.Pattern[str], str]]:
    """Compile the shared list in its order. A missing file raises OSError (no silent empty list);
    a file of another format version raises ValueError."""
    with open(path, encoding="utf-8") as handle:
        data = json.load(handle)
    if data.get("version") != _RULES_FORMAT_VERSION or isinstance(data.get("version"), bool):
        raise ValueError(f"unknown rule file version {data.get('version')!r}")
    worded = {"@core-folder": CORE_FOLDER_WHY, "@face-prints": FACE_PRINTS_WHY}
    compiled: list[tuple[re.Pattern[str], str]] = []
    for rule in data["rules"]:
        flags = 0
        for letter in str(rule.get("flags") or ""):
            flags |= _RULE_FLAGS.get(letter, 0)
        why = str(rule["why"])
        compiled.append((re.compile(rule["pattern"], flags), worded.get(why, why)))
    return compiled


_NEVER = _load_rules()

# Where a command word can stand: line start, after a separator, after a shell host
# (cmd /c, powershell -NoProfile ..., bash -c '...'), after xargs / -exec, or after a POSIX
# wrapper (sudo, nohup, env X=1 ...). No two whitespace runs touch, so it cannot backtrack badly.
_WRAPPER_WORDS = ("exec", "time", "nice", "ionice", "nohup", "sudo", "doas", "pkexec",
                  "setsid", "stdbuf", "command", "builtin")
_SHELL_HOSTS = r"(?:(?:pwsh|powershell|bash|wsl)(?:\.exe)?|zsh|sh|cmd(?:\.exe)?\s*/[ck])"
_AT = (
    r"(?:^[^\S\n]*|[;|&({\n][^\S\n]*"
    r"|\b" + _SHELL_HOSTS + r"\s+(?:-\w+\s+)*(?:['\"][ \t]*)?"
    r"|-exec\s+|\bxargs\s+(?:-\S+\s+)*"
    r"|\b(?:" + "|".join(_WRAPPER_WORDS) + r")\s+(?:-{1,2}[\w-]+(?:[= ]\S+)?\s+)*"
    r"|\benv\s+(?:\w+=\S*\s+|-\S+\s+)*)"
)


def _at(body: str) -> re.Pattern[str]:
    """A pattern for `body` standing where a command word can stand."""
    return re.compile(_AT + r"(?:" + body + r")", re.IGNORECASE | re.MULTILINE)


# ── Environment and home ──────────────────────────────────────────────────────

# Names never expanded into a reading: a key must never land in the text the rules see.
_SECRET_ENV_NAME = re.compile(
    r"key|token|secret|passw|pwd|auth|credential|cookie|session|anthropic|openai|openrouter|gemini|groq|jarvis|claude"
)


def _home() -> str:
    return os.path.expanduser("~")


def _env(name: str) -> str | None:
    """An environment value; names are matched without case on every OS."""
    value = os.environ.get(name)
    if value is not None or IS_WINDOWS:
        return value
    wanted = name.lower()
    for key, found in os.environ.items():
        if key.lower() == wanted:
            return found
    return None


def _win_default(name: str) -> str | None:
    """Windows defaults for well-known names the environment does not have."""
    drive = _env("SystemDrive") or "C:"
    home = _home()
    table = {
        "systemdrive": drive,
        "systemroot": drive + "\\Windows",
        "windir": drive + "\\Windows",
        "programfiles": drive + "\\Program Files",
        "programw6432": drive + "\\Program Files",
        "programfiles(x86)": drive + "\\Program Files (x86)",
        "programdata": drive + "\\ProgramData",
        "allusersprofile": drive + "\\ProgramData",
        "appdata": ntpath.join(home, "AppData", "Roaming"),
        "localappdata": ntpath.join(home, "AppData", "Local"),
    }
    return table.get(name)


def _known(name: str) -> str:
    """A well-known folder: the environment first, the Windows default when missing."""
    return _env(name) or _win_default(name.lower()) or ""


def _pathlike(value: str) -> bool:
    if ";" in value:
        return False
    if IS_WINDOWS and re.fullmatch(r"[A-Za-z]:", value):
        return True
    if "/" not in value and "\\" not in value:
        return False
    return IS_WINDOWS or ":" not in value


def _env_value(name: str) -> str | None:
    """What a variable reads as in a command, or None when it must stay as written."""
    low = name.lower()
    if _SECRET_ENV_NAME.search(low):
        return None
    if low in ("home", "userprofile"):
        return _home()
    found = _env(name)
    if found is None:
        return _win_default(low)
    return found if _pathlike(found) else None


def _folder_path_value(name: str) -> str | None:
    """[Environment]::GetFolderPath('<name>')."""
    home = _home()
    appdata = _known("APPDATA")
    common = _known("ProgramData")
    root = _known("SystemRoot")
    start_menu = ntpath.join(appdata, "Microsoft", "Windows", "Start Menu")
    common_menu = ntpath.join(common, "Microsoft", "Windows", "Start Menu")
    table = {
        "mydocuments": ntpath.join(home, "Documents"),
        "personal": ntpath.join(home, "Documents"),
        "desktop": ntpath.join(home, "Desktop"),
        "desktopdirectory": ntpath.join(home, "Desktop"),
        "mypictures": ntpath.join(home, "Pictures"),
        "mymusic": ntpath.join(home, "Music"),
        "myvideos": ntpath.join(home, "Videos"),
        "userprofile": home,
        "applicationdata": appdata,
        "localapplicationdata": _known("LOCALAPPDATA"),
        "programfiles": _known("ProgramFiles"),
        "programfilesx86": _known("ProgramFiles(x86)"),
        "windows": root,
        "system": ntpath.join(root, "System32"),
        "systemx86": ntpath.join(root, "SysWOW64"),
        "commonapplicationdata": common,
        "startmenu": start_menu,
        "programs": ntpath.join(start_menu, "Programs"),
        "startup": ntpath.join(start_menu, "Programs", "Startup"),
        "commonstartup": ntpath.join(common_menu, "Programs", "Startup"),
    }
    return table.get(name.lower())


# ── Short (8.3) names ─────────────────────────────────────────────────────────

_LONG_NAMES = (
    "Program Files", "Program Files (x86)", "ProgramData", "Documents and Settings", "Windows", "System32",
    "Jarvis AI", "Faces", "Microsoft", "WindowsPowerShell", "PowerShell", "Start Menu", "Programs", "Startup",
    "Login Data", "Local State", "Web Data", "Cookies", "voice_beta.json", ".git-credentials",
    ".credentials.json", ".claude",
)
_SHORT_PART = re.compile(r"^(?P<stem>[^~\\/]{1,6})~\d+(?P<ext>\.[^\\/.]{0,3})?$")


def _stem(name: str) -> str:
    return re.sub(r"[^0-9a-z]", "", name.lower())


def _api_long_path(path: str) -> str:
    """Windows: the long name of the longest part of `path` that exists (unchanged on failure)."""
    try:
        import ctypes

        get_long = ctypes.windll.kernel32.GetLongPathNameW  # type: ignore[attr-defined]
    except (ImportError, AttributeError, OSError):
        return path
    head, tail = path, ""
    while head:
        buffer = ctypes.create_unicode_buffer(1024)
        try:
            size = get_long(head, buffer, 1024)
        except Exception:  # noqa: BLE001
            size = 0
        if 0 < size < 1024:
            return ntpath.join(buffer.value, tail.lstrip("\\")) if tail else buffer.value
        parent, part = ntpath.split(head)
        if not part or parent == head:
            break
        tail = "\\" + part + tail
        head = parent
    return path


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


# ── Reading a command several ways ────────────────────────────────────────────

class _Views:
    """The readings of one command: raw (lower case), norm (expanded), bare (no quotes)."""

    __slots__ = ("raw", "norm", "bare", "bash")

    def __init__(self, raw: str, norm: str, bare: str, bash: bool) -> None:
        self.raw, self.norm, self.bare, self.bash = raw, norm, bare, bash

    @property
    def all(self) -> list[str]:
        seen: list[str] = []
        for text in (self.raw, self.norm, self.bare):
            if text not in seen:
                seen.append(text)
        return seen

    @property
    def slashed(self) -> list[str]:
        seen: list[str] = []
        for text in self.all:
            flipped = text.replace("/", "\\")
            if flipped not in seen:
                seen.append(flipped)
        return seen


_BASH_WORD = re.compile(r"\b(?:bash|sh|zsh|wsl)\b")
_TICK_LINE_END = re.compile(r"`\r?\n")
_TICK_SPACE_ARG = re.compile(r"(?<!\S)((?:[^\s'\"`]|`[^ ])*(?:` (?:[^\s'\"`]|`[^ ])*)+)")
_TICK_ESCAPE = re.compile(r"`(.)", re.DOTALL)
_EMPTY_QUOTES = re.compile(r"(?<=\w)(?:''|\"\")+(?=\w)")
_CHAR_CAST = re.compile(r"\[char\]\s*(?:\(\s*(0x[0-9a-f]+|\d+)\s*\)|(0x[0-9a-f]+|\d+))")
_CONCAT = re.compile(r"(['\"])([^'\"]*)\1\s*\+\s*(['\"])([^'\"]*)\3")
_BASH_KEYWORD = re.compile(r"(^|[;&|\n({])([ \t]*)(?:then|do|else|elif|!)[ \t]+", re.MULTILINE)
_LEAD = (r"(^|[;&|\n({])((?:[^\S\n]*(?:sudo|doas|exec|command|builtin|nohup|env|xargs|time|nice|setsid|\w+=[^\s;&|]*)"
         r"(?=[^\S\n]))*[^\S\n]*)")
_BASH_CMD_WORD = re.compile(_LEAD + r"([^\s;&|(){}<>]+)", re.MULTILINE)
_BIN_DIR = re.compile(r"^/(?:usr/(?:local/)?)?s?bin/")
_OTHER_HOME = re.compile(r"(?<![^\s'\"=:(])~[a-z_][\w.-]*")
_BASH_ASSIGN = re.compile(
    r"(?:^|(?<=[;&|\n\s]))(?:export[ \t]+|local[ \t]+|declare[ \t]+(?:-\w+[ \t]+)*)?([a-z_]\w*)=([^\s;&|'\"`()<>]*)(?=[\s;&|]|$)",
    re.MULTILINE,
)
_PS_ASSIGN = re.compile(r"\$([a-z_]\w*)\s*=\s*(?:'([^']*)'|\"([^\"]*)\"|\x01([^\x02]*)\x02)")
_ENV_FORMS = re.compile(
    r"\$\(\s*\$env:(?P<a>[a-z_]\w*(?:\(x86\))?)\s*\)"
    r"|\$\{env:(?P<b>[^}]+)\}"
    r"|\$env:(?P<c>[a-z_]\w*(?:\(x86\))?)"
    r"|%(?P<d>[a-z_][\w()]*)%"
    r"|\[(?:system\.)?environment\]::getfolderpath\(\s*['\"]?(?:\[(?:system\.)?environment\+specialfolder\]::)?(?P<e>\w+)['\"]?\s*\)"
    r"|\$\{?(?P<h>home)\}?(?![\w:])"
    r"|(?<![^\s'\"=(,;])(?P<t>~)(?=[\\/\s'\",;)]|$)"
)
_BASH_VAR = re.compile(r"\$\{(?P<v>[a-z_]\w*)\}|\$(?P<w>[a-z_]\w*)")
_FS_PROVIDER = re.compile(r"(?:microsoft\.powershell\.core\\)?filesystem::")
_UNC_LONG = re.compile(r"\\\\\?\\unc\\")
_DEVICE_PREFIX = re.compile(r"\\\\[?.]\\(?=[a-z]:)")
_JOIN_PATH = re.compile(r"join-path((?:\s+(?:-\w+\s+)?(?:'[^']*'|\"[^\"]*\"|[^\s;|)(}{'\"]+))+)")
_JOIN_ARG = re.compile(r"'([^']*)'|\"([^\"]*)\"|([^\s'\"]+)")
_SHORT_TOKEN = re.compile(r"(?:[a-z]:)?[^\s'\";|<>]*~\d[^\s'\";|<>]*")
_NTFS_STREAM = re.compile(r"::\$data\b")


def _quote_mask(text: str) -> bytearray:
    """1 where a character stands inside '...' or "..."."""
    mask = bytearray(len(text))
    quote = ""
    for index, char in enumerate(text):
        if quote:
            if char == quote:
                quote = ""
            else:
                mask[index] = 1
        elif char in "'\"":
            quote = char
    return mask


def _loopback_share() -> re.Pattern[str]:
    names = ["localhost", r"127\.0\.0\.1", r"\[::1\]", r"0\.0\.0\.0"]
    computer = (_env("COMPUTERNAME") or "").strip().lower()
    if computer:
        names.append(re.escape(computer))
    return re.compile(r"\\\\(?:" + "|".join(names) + r")(?:@ssl)?(?:@\d+)?\\([a-z])\$")


# Values put outside quotes are marked first; at the end the whole word holding a mark
# is wrapped in double quotes, so a folder with spaces stays one argument.
_MARK_OPEN, _MARK_CLOSE = "\x01", "\x02"
_MARKED_WORD = re.compile(r"[^\s;|&(){}<>,\x01]*(?:\x01[^\x02]*\x02[^\s;|&(){}<>,\x01]*)+")


def _marked(value: str, inside: bool) -> str:
    return value if inside else _MARK_OPEN + value + _MARK_CLOSE


def _unmark(text: str) -> str:
    if _MARK_OPEN not in text:
        return text
    text = _MARKED_WORD.sub(lambda m: '"' + m.group(0).replace(_MARK_OPEN, "").replace(_MARK_CLOSE, "") + '"', text)
    return text.replace(_MARK_OPEN, "").replace(_MARK_CLOSE, "")


def _expand_once(text: str, bash: bool) -> str:
    mask = _quote_mask(text)

    def put(match: re.Match[str], value: str | None) -> str:
        if value is None:
            return match.group(0)
        inside = match.start() < len(mask) and bool(mask[match.start()])
        return _marked(value.lower(), inside)

    def env_form(match: re.Match[str]) -> str:
        name = next((match.group(k) for k in "abcd" if match.group(k)), None)
        if name:
            return put(match, _env_value(name))
        if match.group("e"):
            return put(match, _folder_path_value(match.group("e")))
        return put(match, _home())

    text = _ENV_FORMS.sub(env_form, text)
    if bash:
        mask = _quote_mask(text)
        text = _BASH_VAR.sub(lambda m: put(m, _env_value(m.group("v") or m.group("w"))), text)
    return text


def _bash_names(text: str) -> str:
    """Bash: keywords become separators, command words lose /bin/ and letter backslashes."""
    text = _BASH_KEYWORD.sub(lambda m: m.group(1) + m.group(2) + "; ", text)

    def plain(match: re.Match[str]) -> str:
        word = match.group(3)
        if re.search(r"[:'\"$%{}\[\]]", word):
            return match.group(0)
        word = _BIN_DIR.sub("", word)
        word = re.sub(r"\\(.)", r"\1", word)
        return match.group(1) + match.group(2) + word

    text = _BASH_CMD_WORD.sub(plain, text)
    text = _OTHER_HOME.sub("~", text)
    values: dict[str, str] = {}
    for match in _BASH_ASSIGN.finditer(text):
        if match.group(1) != "home":
            values[match.group(1)] = match.group(2)
    if values:
        def use(match: re.Match[str]) -> str:
            name = match.group("v") or match.group("w")
            return values.get(name, match.group(0)) if name != "home" else match.group(0)

        text = _BASH_VAR.sub(use, text)
    return text


def _ps_assignments(text: str) -> str:
    """`$x = '...'` substituted at later `$x` uses; the latest assignment before a use wins."""
    for match in reversed(list(_PS_ASSIGN.finditer(text))[:32]):
        name = match.group(1)
        value = next(g for g in match.groups()[1:] if g is not None)
        head, tail = text[: match.end()], text[match.end():]
        mask = _quote_mask(text)
        use = re.compile(r"\$" + re.escape(name) + r"(?![\w:])(?!\s*=(?!=))")
        offset = len(head)
        tail = use.sub(lambda m: _marked(value, bool(mask[offset + m.start()])), tail)
        text = head + tail
    return text


def _join_paths(match: re.Match[str]) -> str:
    parts = []
    for found in _JOIN_ARG.finditer(match.group(1)):
        if found.group(3) is not None and found.group(3).startswith("-"):
            continue  # -Path / -ChildPath / -AdditionalChildPath
        piece = next(g for g in found.groups() if g is not None)
        parts.append(piece.strip("\\/"))
    parts = [p for p in parts if p]
    if len(parts) < 2:
        return match.group(0)
    return '"' + "\\".join(parts) + '"'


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


# ── Statements, pipelines, words ──────────────────────────────────────────────

_SEPARATOR = re.compile(r"'|\"|&&|\|\||[;\n\r]")
_PIPE = re.compile(r"'|\"|\|")


def _split_unquoted(text: str, finder: re.Pattern[str]) -> list[str]:
    pieces: list[str] = []
    start = 0
    quote = ""
    for match in finder.finditer(text):
        token = match.group(0)
        if quote:
            if token == quote:
                quote = ""
            continue
        if token in ("'", '"'):
            quote = token
            continue
        pieces.append(text[start:match.start()])
        start = match.end()
    pieces.append(text[start:])
    return [piece.strip() for piece in pieces if piece.strip()]


def _shell_statements(text: str) -> list[str]:
    """Split on unquoted &&, ||, ;, newline and carriage return; trimmed, empties dropped."""
    return _split_unquoted(str(text or ""), _SEPARATOR)


def _pipeline(statement: str) -> list[str]:
    """Split one statement on unquoted |."""
    return _split_unquoted(str(statement or ""), _PIPE)


_WORD = re.compile(r"(?:'[^']*'|\"[^\"]*\"|[^\s'\",;|&()<>{}])+")


def _words(text: str) -> list[str]:
    """The words of a command piece, quotes removed (a quoted part joins its neighbours)."""
    words = []
    for found in _WORD.finditer(text):
        word = found.group(0)
        plain = re.sub(r"['\"]", "", word)
        if not plain.strip("\\") and (plain != word or text[found.end():found.end() + 1] in ("'", '"')):
            continue  # an escaped quote (\") is no word
        words.append(plain)
    return words


def _arguments(text: str) -> list[str]:
    """The words after the command word."""
    return _words(text)[1:]


# ── Paths in comparable form (lower case, backslashes, no trailing \ or \*) ───

_PATH_ENV = re.compile(
    r"%(?P<d>[a-z_][\w()]*)%|\$\{env:(?P<b>[^}]+)\}|\$env:(?P<c>[a-z_]\w*(?:\(x86\))?)|\$\{?(?P<h>home)\}?(?![\w:])",
    re.IGNORECASE,
)
_FS_PROVIDER_I = re.compile(r"^(?:microsoft\.powershell\.core\\)?filesystem::", re.IGNORECASE)
_UNC_LONG_I = re.compile(r"^\\\\\?\\unc\\", re.IGNORECASE)
_DEVICE_I = re.compile(r"^\\\\[?.]\\(?=[a-z]:)", re.IGNORECASE)
_WILD = re.compile(r"[*?]|\[[^\]\\]*\]")


def _expand_path_names(text: str) -> str:
    def value(match: re.Match[str]) -> str:
        if match.group("h"):
            return _home()
        name = match.group("d") or match.group("b") or match.group("c")
        found = _env_value(name)
        return found if found is not None else match.group(0)

    text = _PATH_ENV.sub(value, text)
    if text == "~" or text.startswith(("~/", "~\\")):
        text = _home() + text[1:]
    return text


def _norm(path: Any) -> str:
    """Comparable form of a path, without making it absolute."""
    text = _expand_path_names(str(path or "").strip())
    if not text:
        return ""
    text = text.replace("/", "\\").lower()
    unc = IS_WINDOWS and text.startswith("\\\\")
    text = re.sub(r"\\{2,}", r"\\", text)
    if unc:
        text = "\\" + text
    text = ntpath.normpath(text) if text not in (".",) else text
    while True:
        trimmed = re.sub(r"\\\*(?:\.\*)?$", "", text)
        if trimmed == text:
            break
        text = trimmed or "\\"  # "/*" on Linux is the root itself
    if len(text) > 1 and text.endswith("\\") and not (len(text) == 3 and text[1] == ":"):
        text = text.rstrip("\\") or "\\"
    if len(text) == 3 and text[1] == ":" and text.endswith("\\"):
        text = text[:2]
    return text


def _inside(path: str, folder: str) -> bool:
    return path == folder or path.startswith(folder + "\\")


def _strip_prefixes(text: str) -> str:
    text = _FS_PROVIDER_I.sub("", text)
    text = _UNC_LONG_I.sub(r"\\\\", text)
    text = _DEVICE_I.sub("", text)
    return _loopback_share().sub(lambda m: m.group(1) + ":", text.lower()) if text.startswith("\\\\") else text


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


# A cmd-style switch (/s, /q, /mt:8); a longer /word is a rooted path in PowerShell.
_SHORT_SWITCH = re.compile(r"/[a-z?]{1,2}(?::\S*)?", re.IGNORECASE)
_DRIVE_FORM = re.compile(r"^/(?:mnt/|cygdrive/)?([a-z])(?=/|$)(.*)$", re.IGNORECASE)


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


def _join_here(here: str, name: str) -> str:
    """`name` inside the working folder (a bare drive means its root)."""
    if re.fullmatch(r"[a-z]:", here):
        here += "\\"
    return ntpath.join(here, name)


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


_CD_VERBS = ("cd", "chdir", "set-location", "sl", "push-location", "pushd")
_CD_SKIP = ("/d", "-path", "-literalpath", "-lp", "--")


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


def _wild_body(pattern: str, any_char: str) -> str:
    """A wildcard pattern (* ? [set]) as a regex body; `any_char` is what one character may be."""
    out = []
    for piece in re.split(r"(\*|\?|\[[^\]\\]*\])", pattern):
        if piece == "*":
            out.append(any_char + "*")
        elif piece == "?":
            out.append(any_char)
        elif piece.startswith("[") and piece.endswith("]") and len(piece) > 2:
            inner = piece[1:-1]
            negate = inner.startswith("!")
            out.append("[" + ("^" if negate else "") + re.escape(inner[1:] if negate else inner) + "]")
        elif piece:
            out.append(re.escape(piece))
    return "".join(out)


def _wild_regex(pattern: str) -> re.Pattern[str]:
    return re.compile(_wild_body(pattern, "[^\\\\]") + r"\Z")


def _fits_prefix(pattern: str, folder: str) -> bool:
    """A wildcard path whose leading parts can spell `folder` (so it reaches inside it)."""
    have, want = pattern.split("\\"), folder.split("\\")
    if len(have) < len(want):
        return False
    return all(_wild_regex(h).match(w) if _WILD.search(h) else h == w for h, w in zip(have, want))


def _ancestors(path: str) -> list[str]:
    out = []
    while "\\" in path.strip("\\"):
        path = path.rsplit("\\", 1)[0]
        if path:
            out.append(path)
    return out


# ── Core folders (never deleted whole) and Jarvis's own folders ──────────────

def _folder(path: Any) -> str:
    """A folder in comparable form, short names spelled out the same way as file paths."""
    text = str(path or "").strip()
    return _norm(_long_path(text)) if text else ""


_HOME_KEEP_WIN = ("Desktop", "Documents", "Downloads", "Pictures", "Videos", "Music", "OneDrive")
_HOME_KEEP_POSIX = ("Desktop", "Documents", "Downloads", "Pictures", "Videos", "Music", "Library", ".config",
                    ".local", os.path.join(".local", "share"), ".cache", ".mozilla", ".var", "snap")
_POSIX_ROOTS = ("/home", "/Users", "/root", "/var", "/mnt", "/media", "/srv", "/run")
_LINUX_TREES = ("/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32", "/etc", "/boot", "/opt", "/snap",
                "/var/lib", "/root", "/sys", "/proc")
_MAC_TREES = ("/System", "/Library", "/Applications", "/usr", "/bin", "/sbin", "/etc", "/private/etc", "/opt")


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


# ── Secret files ──────────────────────────────────────────────────────────────

_SECRET_DIR = re.compile(r"\\(?:\.ssh|\.gnupg|\.aws|\.azure|user data|firefox\\profiles|library\\keychains)(?:\\|$)")
_FACE_PRINTS = re.compile(r"\\jarvis ai\\faces(\\|$)", re.IGNORECASE)
_BROWSER_NAMES = frozenset({
    "login data", "login data-journal", "login data for account", "login data for account-journal",
    "web data", "web data-journal", "local state", "cookies", "cookies-journal", "cookies.sqlite",
    "logins.json", "key3.db", "key4.db", "signons.sqlite", "wallet.dat",
})
_ALWAYS_NAMES = frozenset({
    ".git-credentials", ".netrc", "_netrc", ".credentials.json", "voice_beta.json", "secret_key.json",
    "groq_key.json", "openai_key.json", "openrouter_key.json", "gemini_key.json", "undo_key.json",
})
_GENERIC_NAMES = frozenset({"credentials", "credentials.json", ".npmrc", ".pypirc"})
_KEY_NAME = re.compile(r"id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?")
_KEY_EXT = re.compile(r"[^$\\][^\\]*\.(?:pem|pfx|p12|ppk|key|jks|keystore|p8|kdbx)|\.(?:pem|pfx|p12|ppk|key|jks|keystore|p8|kdbx)")
_ENV_FILE = re.compile(r"\.env(?:\.(?!(?:example|sample|template|dist|defaults?)$)[^\\]+)?")
_SSH_OPEN = re.compile(r"known_hosts(?:\.old)?|config|authorized_keys2?|[^\\]*\.pub")
_PLACED_SECRET = re.compile(
    r"(?:^|\\)(?:\.docker\\config\.json|gh\\hosts\.yml|\.aws\\credentials|\.kube\\config"
    r"|jarvis(?: ai)?\\(?:auth|account|google_oauth|phone-cert|phone-key)\.json|system32\\config\\(?:sam|system|security))$"
)
_LINUX_SECRET = re.compile(r"\\\.local\\share\\keyrings(?:\\|$)|kwalletd|\\\.pki\\nssdb(?:\\|$)|(?:^|\\)(?:shadow|gshadow|sudoers)$")
_MAC_SECRET = re.compile(r"\\library\\keychains\\|\.keychain(?:-db)?$")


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


_SECRET_SAMPLES = (
    "login data", "login data-journal", "login data for account", "web data", "local state", "cookies",
    "cookies.sqlite", "logins.json", "key3.db", "key4.db", "signons.sqlite", "wallet.dat", "id_rsa", "id_dsa",
    "id_ecdsa", "id_ed25519", ".git-credentials", ".netrc", "_netrc", ".credentials.json", "credentials",
    "credentials.json", "voice_beta.json", "secret_key.json", "openai_key.json", "openrouter_key.json",
    "gemini_key.json", "groq_key.json", "undo_key.json", ".env", ".npmrc", ".pypirc",
)


def _wildcard_secret(name: str) -> bool:
    """A wildcard file name that reaches a secret file name (and is not a broad pattern)."""
    name = str(name or "").lower()
    if not _WILD.search(name):
        return False
    pattern = re.compile(_wild_body(name, ".") + r"\Z")
    head = _WILD.split(name, 1)[0]
    if len(head) >= 2:
        return any(pattern.match(sample) for sample in _SECRET_SAMPLES)
    if head:
        return False
    literal = _WILD.sub("", name)
    if sum(c.isalnum() for c in literal) < 3:
        return False
    return any(pattern.match(sample) and len(literal) * 2 > len(sample) for sample in _SECRET_SAMPLES)


# ── Jarvis's own data folder ──────────────────────────────────────────────────

_DATA_NAMES = re.compile(
    r"(?<![\w.-])(?:(?:chats|connectors-secrets|chrome-control-secret|mail-calendar|home-assistant)\.json"
    r"|voice-beta\.log|axe-main\.log)(?![\w-]|\.\w)"
)
_DATA_READABLE = re.compile(
    r"(?:voice-beta-agent\\projects\\[^\\]+\\[^\\]+\\tool-results|skills-plugin\\skills|voice-beta-attachments\\[^\\]+)\\."
)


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


def _wild_names(pattern: str, folder: str) -> bool:
    """A wildcard path whose non-bare wildcard parts can name `folder` (or something inside it)."""
    wanted = folder.split("\\")
    parts = pattern.split("\\")
    if len(parts) < len(wanted):
        return False
    bare = True
    for have, want in zip(parts, wanted):
        if _WILD.search(have):
            if not _wild_regex(have).match(want):
                return False
            if have.strip("*"):
                bare = False
        elif have != want:
            return False
    return not bare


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


# ── Shell rules besides the shared list ───────────────────────────────────────

_CONTROL_ROUTES = re.compile(r"/beta/(?:identity|approve|speaker)(?![\w-])")
_PROC_PATH = re.compile(r"/proc/(\S*)")
_BASH_SECRET_ENV = re.compile(
    r"\$\{?[#!]?(?!(?:old)?pwd\b)(?:\w*(?:key|token|secret|passw|pwd|auth|credential|cookie|session)\w*"
    r"|(?:anthropic|openai|openrouter|gemini|google_api|groq|jarvis|claude|aws_|azure_|github_|gh_|hf_|huggingface)\w*)",
    re.IGNORECASE,
)
_CONTINUED_LINE = re.compile(r"[\\^]\r?\n")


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


_EXEC_EXT = r"(?:exe|com|bat|cmd|ps1|psm1|psd1|vbs|vbe|js|jse|wsf|hta|msi|dll|scr|cpl|lnk|py|sh|jar)"
_FETCHES_EXEC = re.compile(
    r"\b(?:invoke-webrequest|iwr|invoke-restmethod|irm|curl|wget|start-bitstransfer|certutil|bitsadmin|aria2c)\b"
    r"[^\n;|]*?(?:\s(?:-outfile|-o|--output|-destination|-out)(?::|\s+)(?:\"[^\"\n]+\." + _EXEC_EXT + r"\"|'[^'\n]+\." + _EXEC_EXT + r"'|['\"]?[^\s'\"]+\." + _EXEC_EXT + r"\b)"
    r"|https?://[^\s/'\"]+/[^\s'\"]*\." + _EXEC_EXT + r"(?![\w.]))"
    r"|\.downloadfile\s*\([^)]*\." + _EXEC_EXT + r"\b",
    re.IGNORECASE,
)
_RUNS_FILE = re.compile(
    r"&\s*\"[^\"\n]+\." + _EXEC_EXT + r"\""
    r"|&\s*'[^'\n]+\." + _EXEC_EXT + r"'"
    r"|&\s*['\"]?[^\s'\"]+\." + _EXEC_EXT + r"\b"
    r"|\b(?:start-process|saps|start|msiexec|rundll32|regsvr32|mshta|cscript|wscript|invoke-item|ii)\b"
    r"|\b(?:powershell|pwsh)(?:\.exe)?\b[^\n;|]*\s-f(?:ile)?\b"
    r"|(?:^|[;&|\n(][ \t]*)\.{0,2}[\\/]?[\w.\\/:~-]*\.(?:exe|com|bat|cmd)\b"
    r"|(?:^|[;&|\n(][ \t]*)\.{1,2}[\\/][\w.-]+"
    r"|\b(?:python3?|py|node|bash|sh|zsh|java\s+-jar)\s+(?:\"[^\"\n]+\.(?:py|js|sh|jar)\"|'[^'\n]+\.(?:py|js|sh|jar)'|['\"]?[^\s;|&'\"]+\.(?:py|js|sh|jar)\b)",
    re.IGNORECASE | re.MULTILINE,
)


def _runs_downloaded(view: str) -> bool:
    for found in _FETCHES_EXEC.finditer(view):
        if _RUNS_FILE.search(view, found.end()):
            return True
    return False


_READERS = re.compile(
    r"(?<![\w-])(?:get-content|gc|type|cat|more|less|head|tail|select-string|sls|findstr|grep|rg|copy-item|copy|cp|cpi"
    r"|move-item|move|mv|mi|xcopy|robocopy|format-hex|fhx|import-csv|import-clixml|compress-archive|tar|7z|zip|notepad"
    r"|code|start|invoke-item|ii|scp|curl|iwr|irm|invoke-webrequest|invoke-restmethod|base64|certutil|strings|od|xxd|nl"
    r"|awk|sed|sort|ln|get-filehash|source|send-mailmessage|out-printer|bat|less)(?![\w-])"
    r"|readall(?:text|bytes|lines)|openread|opentext|streamreader|\bopen\s*\(|read_text|read_bytes|readfile(?:sync)?"
    r"|createreadstream|file_get_contents|slurp|load_dotenv|dotenv_values"
)
_PART = r"(?:^|(?<=[\\\s'\"=(,:]))"
_END = r"(?=$|[\s'\"\\;|&),:])"
_END_FOLDER = r"(?=$|[\s'\";|&),])"
_ALWAYS_SECRET_TEXT = re.compile(
    r"\\(?:login data(?: for account)?(?:-journal)?|web data(?:-journal)?|local state|cookies(?:-journal|\.sqlite)?)" + _END
    + "|" + _PART + r"(?:logins\.json|key[34]\.db|signons\.sqlite|wallet\.dat|id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?"
    r"|\.git-credentials|[._]netrc|voice_beta\.json|(?:secret|groq|openai|openrouter|gemini|undo)_key\.json"
    r"|\.credentials\.json|[^\s\\'\"]*\.kdbx)" + _END
    + r"|\\\.docker\\config\.json|\bgh\\hosts\.yml|\\\.aws\\credentials" + _END
    + r"|\bjarvis(?: ai)?\\(?:auth|account|google_oauth|phone-cert|phone-key)\.json|\\system32\\config\\(?:sam|system|security)\b"
    r"|\\\.ssh\\(?!(?:known_hosts(?:\.old)?|config|authorized_keys2?)" + _END + r")(?![^\s\\'\"]*\.pub" + _END + r")[^\s\\'\"*?]+"
)
_BROWSER_WORDS = re.compile(
    _PART + r"(?:login data(?: for account)?(?:-journal)?|web data(?:-journal)?|local state|cookies(?:-journal|\.sqlite)?)" + _END
)
_GENERIC_SECRET_TEXT = re.compile(
    _PART + r"(?:\.env(?:\.(?!(?:example|sample|template|dist|defaults?)" + _END + r")[\w.-]+)?|credentials(?:\.json)?"
    r"|\.npmrc|\.pypirc|\.kube\\config|[^\s\\'\"$]*\.(?:pem|pfx|p12|ppk|key|jks|keystore|p8))" + _END
    + "|" + _PART + r"(?:\.ssh|\.aws|\.gnupg|\.azure)(?:\\\*)?" + _END_FOLDER
)
_POSIX_SECRET_TEXT = re.compile(r"\\etc\\(?:g?shadow|sudoers)\b|\bsecret-tool\b|\\keyrings\\|kwallet|\\\.pki\\nssdb")
_MAC_SECRET_TEXT = re.compile(r"\\library\\keychains\\|\.keychain(?:-db)?\b")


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


# ── Deletes, writes and the places they reach ─────────────────────────────────

_DELETE_WORDS = r"remove-itemproperty|remove-item|clear-recyclebin|clear-content|rmdir|erase|del|rd|ri|rm"
_DELETE_AT = _at(r"(?:[&.][ \t]*)?['\"]?(?P<dv>" + _DELETE_WORDS + r")(?:\.exe)?['\"]?(?=[\s;|&)]|$)")
_DELETE_API = re.compile(
    r"\[(?:system\.)?io\.(?:file|directory)\]::delete\s*\(|\.delete\(\s*\)|\bfsutil(?:\.exe)?\s+file\s+setzerodata\b"
)
_ROBO_MIRROR = re.compile(r"\brobocopy(?:\.exe)?\b[^\n;|]*?\s[/-](?:mir|purge)\b")
_GIT_CLEAN_FORCE = re.compile(r"\bgit\b[^\n;|]*\bclean\b[^\n;|]*\s(?:-[a-z]*f|--force)")
_LISTING_FILTER = re.compile(r"\s-(?:filter|include|exclude)\b|\bwhere-object\b|\?\s*\{|\bwhere\s*\{|[*?]")
_LISTING_VERB = re.compile(r"^(?:get-childitem|gci|dir|ls|get-item|gi)$")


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


# A pipeline piece that only narrows what the piece before it listed (`Where-Object Name -like "Win*"`).
_PURE_FILTER = re.compile(r"^(?:where-object|where|\?)(?=[\s{]|$)")
# Wildcards a filter keeps by name: `-Filter X`, `-Include X`, `-like X` (not -Exclude / -notlike).
_KEPT_NAME = re.compile(r"\s-(?:filter|include|[ic]?like)\s+(?:'([^']*)'|\"([^\"]*)\"|([^\s|;{}()]+))")


def _kept_names(segment: str) -> list[str]:
    return [next(g for g in m.groups() if g is not None).strip().lower() for m in _KEPT_NAME.finditer(segment)]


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


def _readings_for_paths(views: _Views) -> list[str]:
    """Readings for path rules; POSIX also reads / as \\ (on Windows a /x stays a switch)."""
    seen: list[str] = []
    for text in views.all + ([] if IS_WINDOWS else views.slashed):
        if text not in seen:
            seen.append(text)
    return seen


_WRITE_WORDS = (
    r"set-content|sc|add-content|ac|out-file|tee-object|tee|new-item|ni|md|mkdir|copy-item|copy|cpi|cp"
    r"|move-item|move|mv|mi|rename-item|ren|rni|xcopy|robocopy|expand-archive|mklink|ln|icacls|takeown"
)
_WRITE_AT = _at(r"(?:[&.][ \t]*)?['\"]?(?P<wv>" + _WRITE_WORDS + r")(?:\.exe)?['\"]?(?=[\s;|&)]|$)")
_WRITE_API = re.compile(r"\[(?:system\.)?io\.file\]::(?P<op>write|append|copy|move|create|replace)\w*\s*\(")
_REDIRECT = re.compile(
    r"(?<![<>&=-])(?:\d|&)?>{1,2}(?![>&=])[ \t]*"
    r"(\$?\((?:[^()]|\([^()]*\))*\)|'[^']*'|\"[^\"]*\"|[^\s;|&<>()]+)"
)
_COPY_VERBS = frozenset({"copy-item", "copy", "cpi", "cp", "move-item", "move", "mv", "mi", "xcopy", "robocopy"})
_CONTENT_VERBS = frozenset({"set-content", "sc", "add-content", "ac", "out-file"})
_PATH_SWITCH = re.compile(r"^-(?:path|literalpath|lp|filepath|destination|destinationpath)(?::(.+))?$", re.IGNORECASE)
_VALUE_SWITCH = re.compile(r"^-(?:value|itemtype|type|encoding|name|filter|include|exclude|erroraction|ea|force)$")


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


_STARTUP_PLACE = re.compile(r"\\start menu\\programs\\startup(?:\\|$)")
_PS_PROFILE = re.compile(r"\\(?:windowspowershell|powershell)\\[^\\]*profile\.ps1$")
_RC_FILES = (".bashrc", ".bash_profile", ".bash_login", ".bash_logout", ".bash_aliases", ".profile", ".zshrc",
             ".zprofile", ".zshenv", ".zlogin", ".xprofile", ".xinitrc", ".xsessionrc", ".pam_environment")
_POSIX_PLACES = (
    (".config", "autostart"), (".config", "systemd", "user"), (".config", "environment.d"),
    (".config", "fish", "conf.d"), (".config", "fish", "functions"), (".config", "fish", "config.fish"),
    ("library", "launchagents"), (".ssh", "authorized_keys"), (".ssh", "authorized_keys2"), (".ssh", "rc"),
    (".ssh", "config"), (".local", "share", "applications"), (".local", "bin"),
)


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


_RECURSIVE_COPY = re.compile(
    r"\brobocopy\b[^\n;|]*\s/(?:s|e|mir)\b|\bxcopy\b[^\n;|]*\s/[se]\b|\bcopy-item\b[^\n;|]*\s-r\w*"
    r"|\bcp\b[^\n;|]*\s-[a-z]*[ra]|\brsync\b[^\n;|]*\s-[a-z]*[ra]|\bzip\b[^\n;|]*\s-[a-z]*r|\b7z\s+[au]\b"
    r"|\btar\b|\bcompress-archive\b|\bditto\b"
)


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


# ── Memory folder deletes ─────────────────────────────────────────────────────

_MEMORY_DELETE_VERB = re.compile(r"^(?:remove-item|rm|ri|del|erase|rd|rmdir)$")
_MEMORY_SWITCHES = frozenset({"-literalpath", "-lp", "-path", "-force", "-recurse", "-r", "-confirm:$false"})
_MEMORY_VALUE_SWITCHES = frozenset({"-erroraction", "-ea"})
_MEMORY_ASSIGN = re.compile(r"^\$([a-z_]\w*)\s*=\s*(?:'([^']*)'|\"([^\"]*)\")$")
_MEMORY_TOKEN = re.compile(r"'[^']*'|\"[^\"]*\"|[^\s,]+|,")


class _Unreadable(Exception):
    pass


def _memory_redo(memory_dir: str) -> Verdict:
    first = os.path.join(memory_dir, "old-note.md")
    second = os.path.join(memory_dir, "other-note.md")
    return Verdict(
        "redo",
        "this delete is in Jarvis's memory folder, but in a shape that cannot be checked — and Claude Code itself "
        'blocks long delete scripts as a "system path". Run the delete again as its own short command that names '
        f"every file by its full path, for example: Remove-Item -LiteralPath '{first}','{second}' -Force — no loops, "
        "Join-Path, wildcards or other steps in it. Write or change notes and MEMORY.md with the Write and Edit "
        "tools. Deleting memory files needs no permission from them, so do not ask.",
    )


def _memory_statements(text: str) -> list[str]:
    pieces: list[str] = []
    for line in _split_unquoted(text, re.compile(r"'|\"|[;\n\r]")):
        cut, quote = [], ""
        for char in line:
            if quote:
                quote = "" if char == quote else quote
            elif char in "'\"":
                quote = char
            elif char == "#":
                break
            cut.append(char)
        if "".join(cut).strip():
            pieces.append("".join(cut).strip())
    return pieces


def _memory_value(token: str, names: dict[str, str]) -> str:
    if token.startswith("'"):
        return token[1:-1]
    if token.startswith('"'):
        def known(match: re.Match[str]) -> str:
            if match.group(1) not in names:
                raise _Unreadable
            return names[match.group(1)]
        return re.sub(r"\$([a-z_]\w*)", known, token[1:-1])
    if token.startswith("$"):
        if token[1:] not in names:
            raise _Unreadable
        return names[token[1:]]
    return token


def _memory_targets(text: str) -> list[str]:
    names: dict[str, str] = {}
    targets: list[str] = []
    for statement in _memory_statements(text):
        assigned = _MEMORY_ASSIGN.match(statement)
        if assigned:
            value = assigned.group(2) if assigned.group(2) is not None else assigned.group(3)
            if assigned.group(3) is not None:
                value = _memory_value('"' + value + '"', names)
            names[assigned.group(1)] = value
            continue
        if re.search(r"[(){}\[\]]", statement):
            raise _Unreadable
        tokens = _MEMORY_TOKEN.findall(statement)
        if not tokens or not _MEMORY_DELETE_VERB.match(tokens[0]):
            raise _Unreadable
        skip = False
        for token in tokens[1:]:
            if skip:
                skip = False
                continue
            if token == ",":
                continue
            if token.startswith("-"):
                if token in _MEMORY_VALUE_SWITCHES:
                    skip = True
                elif token not in _MEMORY_SWITCHES:
                    raise _Unreadable
                continue
            value = _memory_value(token, names)
            if _WILD.search(value) or "$" in value:
                raise _Unreadable
            targets.append(value)
    return targets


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


_ANSI_SIMPLE = {"a": "\a", "b": "\b", "e": "\x1b", "E": "\x1b", "f": "\f", "n": "\n", "r": "\r", "t": "\t",
                "v": "\v", "\\": "\\", "'": "'", '"': '"', "?": "?"}
_ANSI_NUMBER = {"x": (r"[0-9a-fA-F]{1,2}", 16), "u": (r"[0-9a-fA-F]{1,4}", 16), "U": (r"[0-9a-fA-F]{1,8}", 16)}


def _ansi_c_string(text: str, start: int) -> tuple[str, int]:
    """Decode one Bash $'...' body starting at `start`; returns (text, index after the closing quote)."""
    out: list[str] = []
    ended = False
    index = start
    while index < len(text):
        char = text[index]
        if char == "'":
            return "".join(out), index + 1
        if char != "\\" or index + 1 >= len(text):
            if not ended:
                out.append(char)
            index += 1
            continue
        code = text[index + 1]
        if code in _ANSI_SIMPLE:
            piece, index = _ANSI_SIMPLE[code], index + 2
        elif code in "01234567":
            digits = re.match(r"[0-7]{1,3}", text[index + 1:]).group(0)  # type: ignore[union-attr]
            piece, index = chr(int(digits, 8) & 0xFF), index + 1 + len(digits)
        elif code in _ANSI_NUMBER:
            shape, base = _ANSI_NUMBER[code]
            digits_match = re.match(shape, text[index + 2:])
            if digits_match:
                number = int(digits_match.group(0), base)
                piece = chr(number) if number <= 0x10FFFF else ""
                index += 2 + len(digits_match.group(0))
            else:
                piece, index = "\\" + code, index + 2
        elif code == "c" and index + 2 < len(text):
            piece, index = chr(ord(text[index + 2]) & 0x1F), index + 3
        else:
            piece, index = "\\" + code, index + 2
        if piece == "\x00":
            ended = True
        if not ended:
            out.append(piece)
    return "".join(out), len(text)


def _decode_from(text: str, start: int) -> str:
    out = [text[:start]]
    index = start
    while True:
        found = text.find("$'", index)
        if found < 0:
            out.append(text[index:])
            return "".join(out)
        out.append(text[index:found])
        body, index = _ansi_c_string(text, found + 2)
        out.append(body)


def _ansi_c_readings(text: str) -> list[str]:
    """The command read with Bash $'...' strings decoded, once per place one could really start."""
    readings: list[str] = []
    starts = [match.start() for match in re.finditer(r"\$'", text)][:_ANSI_C_MAX_READINGS]
    for start in starts:
        reading = _decode_from(text, start)
        if reading not in readings:
            readings.append(reading)
    return readings


_NAME_AT = re.compile(_LEAD + r"((?:\$?\"[^\"\n]*\"|'[^'\n]*'|\\.|[^\s;&|(){}<>'\"\\])+)", re.MULTILINE)
_IFS = re.compile(r"\$\{ifs\}|\$ifs\b", re.IGNORECASE)


def _joined_names(text: str) -> str:
    """Command names with their quoting and bin folder removed ('r'm, \\rm, /bin/rm, $"rm" → rm)."""
    def plain(match: re.Match[str]) -> str:
        word = match.group(3)
        if re.fullmatch(r"'[^']*'|\"[^\"]*\"", word):
            return match.group(0)
        name = word.replace('$"', '"').replace("'", "").replace('"', "")
        name = _BIN_DIR.sub("", re.sub(r"\\(.)", r"\1", name))
        name = "".join(c for c in name if unicodedata.category(c) not in ("Mn", "Me", "Cf"))
        if not re.fullmatch(r"[\w.+-]+", name):
            return match.group(0)
        return match.group(1) + match.group(2) + name

    return _NAME_AT.sub(plain, _IFS.sub(" ", text))


def _bash_readings(text: str) -> list[str]:
    readings: list[str] = []
    for reading in [_joined_names(text)] + [r for found in _ansi_c_readings(text) for r in (found, _joined_names(found))]:
        if reading != text and reading not in readings:
            readings.append(reading)
    return readings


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
    **_tool_rows("mcp__boards__", "board_list board_read board_set"),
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


# ── Classifiers the gate uses to decide when to ask ───────────────────────────

def _command_of(tool_name: str, tool_input: dict) -> str:
    if tool_name not in SHELL_TOOLS or not isinstance(tool_input, dict):
        return ""
    command = tool_input.get("command")
    return command if isinstance(command, str) else ""


def _banner(kind: str, command: str, limit: int) -> str:
    flat = " ".join(str(command or "").split())
    if limit > 0 and len(flat) > limit:
        flat = flat[: limit - 1] + "…"
    return f"{kind}: {flat}"


_POWER = re.compile(
    r"\b(?:stop|restart)-computer\b"
    r"|\bshutdown(?:\.exe)?\s+(?:[^\n;|&]*\s)?[/-](?:s|r|g|sg|l|h|p|hybrid)\b"
    r"|\b(?:logoff|tsdiscon|psshutdown)\b|setsuspendstate|win32shutdown|exitwindowsex"
    r"|\bsystemctl\s+(?:-\S+\s+)*(?:poweroff|reboot|halt|suspend|hibernate|hybrid-sleep|kexec)\b"
    r"|\bloginctl\s+(?:terminate-\w+|kill-session|kill-user)\b|\bgnome-session-quit\b|\bpmset\s+sleepnow\b",
)
_POWER_AT = _at(r"shutdown\b(?![^\n;|&]*(?:\s-c\b|\s/\S))|poweroff\b|reboot\b|halt\b|init\s+[06]\b")
_RECYCLE = re.compile(
    r"clear-recyclebin|\$recycle\.bin|shemptyrecyclebin|\bgio\s+trash\s+--empty|\btrash-empty\b"
    r"|\.local[\\/]share[\\/]trash|[~\\/]\.trash\b"
)
_UNINSTALL = re.compile(
    r"\b(?:winget|choco|scoop)\s+(?:uninstall|remove)\b|\bmsiexec(?:\.exe)?\s+(?:[^\n;]*\s)?[/-]x\b"
    r"|\buninstall-package\b|\bremove-appx(?:provisioned)?package\b|\bwmic\b[^\n;]*\bcall\s+uninstall\b|\.uninstall\(\)"
    r"|\b(?:apt|apt-get|dnf|yum|zypper)\s+(?:-\S+\s+)*(?:remove|purge|autoremove|erase)\b"
    r"|\bdpkg\s+(?:-\S+\s+)*-(?:r|p|-remove|-purge)\b|\bpacman\s+(?:-\S+\s+)*-r\w*"
    r"|\b(?:snap|flatpak)\s+(?:remove|uninstall)\b|\bbrew\s+(?:uninstall|remove|rm)\b"
)
_WSL_GONE = re.compile(r"\bwsl(?:\.exe)?\s+(?:[^\n;]*\s)?--(?:unregister|uninstall)\b")
_NETWORK_OFF = re.compile(
    r"\bdisable-netadapter\w*|\bnetsh\s+(?:interface|int)\b[^\n;]*\bdisabled?\b"
    r"|\bnetsh\s+wlan\s+(?:disconnect|delete\s+profile)\b|\bipconfig\s+[/-]release\b"
    r"|\bnmcli\b[^\n;]*\b(?:off|disconnect|down|delete)\b|\bip\s+link\s+set\b[^\n;]*\bdown\b"
    r"|\bifconfig\s+\S+\s+down\b|\bifdown\b|\brfkill\s+block\b|\bnetworksetup\s+-setairportpower\b[^\n;]*\boff\b"
)
_REGISTRY_DELETE = re.compile(
    r"\breg(?:\.exe)?\s+delete\b|\bremove-itemproperty\b"
    r"|\b(?:remove-item|ri|rm|del)\b[^\n;|]*(?:\bhk(?:lm|cu|cr|u|cc|ey_\w+)\w*:|registry::)"
)
_FOLDER_DELETE = re.compile(
    r"\b(?:remove-item|ri|del|erase|rd|rmdir|rm)\b[^\n;|]*\s(?:-r\w*|-fr\w*|/s)\b"
    r"|\brm\b[^\n;|]*\s(?:--recursive\b|-[dfiv]*r[dfivr]*\b)"
    r"|\[(?:system\.)?io\.directory\]::delete\([^)]*,\s*\$?true"
    r"|\bshutil\.rmtree\b|\brimraf\b|\b(?:rmsync|rmdirsync|promises\.rm|fs\.rm)\s*\([^)]*recursive\s*:\s*true"
)
_MANY_DELETE = re.compile(
    r"(?:\bforeach-object\b|\bforeach\s*\(|\bfor\s*\(|\bwhile\b|%\s*\{)[^\n]*?(?:\b(?:remove-item|ri|del|erase|rd|rmdir|rm)\b|(?:\.|::)delete\s*\()"
    r"|\|[^\n;]*?(?:\b(?:remove-item|ri|del|erase|rd|rmdir|rm)\b|(?:\.|::)delete\s*\()"
    r"|\bfind\b[^\n;]*\s(?:-delete\b|-exec\s+(?:rm|shred|unlink)\b)"
)
_EMPTY_FILE = re.compile(
    r"\b(?:set-content|sc|out-file)\b[^\n;|]*(?:''|\"\"|\$null)|\bclear-content\b|\btruncate\s+(?:-\S+\s+)*-s\s*0\b"
    r"|(?:^|[;&|\n(])[ \t]*(?::[ \t]*)?>[ \t]*[^\s>&]",
    re.MULTILINE,
)


def _delete_count(view: str) -> int:
    most = 0
    for statement in _shell_statements(view):
        found = _DELETE_AT.search(statement)
        if not found:
            continue
        count = 0
        skip = False
        for word in _MEMORY_TOKEN.findall(statement[found.end():]):
            if skip:
                skip = False
                continue
            if word == ",":
                continue
            if word.startswith("-"):
                skip = word in ("-erroraction", "-ea", "-filter", "-include", "-exclude")
                continue
            if word.startswith("|"):
                break
            count += 1
            if _WILD.search(word):
                return MANY_FILES + 1
        most = max(most, count)
    return most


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


_RUNS_LONG = re.compile(
    r"\b(?:winget|choco|scoop)\s+(?:install|upgrade|update|uninstall|import)\b|\bmsiexec\b"
    r"|\b(?:pip3?|npm|pnpm|yarn)(?:\.cmd|\.exe)?\s+(?:install|i|ci|add|update)\b|\bpython3?\s+-m\s+pip\s+install\b"
    r"|\binstall-(?:module|package|windowsupdate)\b|\bget-windowsupdate\b|\bgit\s+clone\b|\bstart-bitstransfer\b"
    r"|\b(?:invoke-webrequest|iwr|curl|wget)\b[^\n;|]*\s(?:-outfile|-o|--output|--remote-name|-O)\b"
    r"|\brobocopy\b|\bxcopy\b|\b(?:copy-item|move-item|cp|mv)\b[^\n;|]*\s-(?:r\w*|[a-z]*r[a-z]*)\b"
    r"|\b(?:compress|expand)-archive\b|\b7z\s+[ax]\b|\btar\s+-?[a-z]*[cxz]|\bffmpeg\b|\bwait-process\b"
    r"|\bstart-process\b[^\n;|]*\s-wait\b|\b(?:sfc|dism|chkdsk|defrag)\b|\brepair-volume\b",
    re.IGNORECASE,
)
_WAIT = re.compile(
    r"\bstart-sleep\s+(?:-s(?:econds)?\s+)?(\d+(?:\.\d+)?)\b(?!\s*-m)|\bsleep\s+(\d+(?:\.\d+)?)\b"
    r"|\btimeout(?:\.exe)?\s+/t\s+(\d+)",
    re.IGNORECASE,
)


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


# ── Sending data off this PC ──────────────────────────────────────────────────

_CURL_SHORT = re.compile(
    r"\bcurl(?:\.exe)?\b[^\n;|]*\s(?:-[a-zA-Z]*[TFd][a-zA-Z]*\b|-[a-zA-Z]*X\s*['\"]?(?i:post|put|patch)\b)"
)
_WEB_CMDLET = r"\b(?:irm|iwr|invoke-restmethod|invoke-webrequest|curl|wget)\b"
_SENDS = re.compile(
    _WEB_CMDLET + r"[^\n;|]*\s-(?:inf(?:i(?:le?)?)?|b(?:o(?:dy?)?)?|fo(?:rm?)?)(?::|\s|$)"
    + "|" + _WEB_CMDLET + r"[^\n;|]*\s-method(?::|\s+)['\"]?(?:post|put|patch|\$|\()"
    r"|\bcurl\b[^\n;|]*\s--(?:upload-file|form(?:-string)?|data(?:-[\w]+)?|json)\b"
    r"|\bwget\b[^\n;|]*\s--(?:post-data|post-file|body-data|body-file|method=(?:post|put|patch))"
    r"|\brsync\b[^\n;|]*\s[\w.@-]{2,}:"
    r"|\bstart-bitstransfer\b[^\n;|]*-transfertype\s+upload|\bbitsadmin\b[^\n;|]*/upload"
    r"|\bsend-mailmessage\b|\bsmtpclient\b|\s-tosession\b"
    r"|\.upload(?:file|data|string|values)(?:async)?\s*\(|\.(?:post|put|patch)async\s*\("
    r"|\b(?:requests|httpx|session)\.(?:post|put|patch)\s*\("
    r"|\bgit\b[^\n;|]*(?<!stash )\bpush\b"
    r"|\|\s*ssh\b|\bssh\b[^\n;|]*<\s*\S"
    r"|\baws\s+s3\s+(?:cp|mv|sync)\s+(?:-\S+\s+)*(?!s3://)\S+\s+s3://|\baws\s+s3api\s+put-object\b"
    r"|\b(?:gsutil|gcloud\s+storage)\s+(?:-\S+\s+)*(?:cp|mv|rsync)\s+(?:-\S+\s+)*(?!gs://)\S+\s+gs://"
    r"|\brclone\s+(?:copy|sync|move)\s+(?:-\S+\s+)*(?![\w-]{2,}:)\S+\s+[\w-]{2,}:"
    r"|\baz\s+storage\b[^\n;|]*\bupload\b|\bgh\s+gist\s+create\b|\bgh\s+release\s+(?:upload|create)\b"
    r"|\burlopen\s*\([^)]*\bdata\s*=|\burlopen\s*\(\s*[^,()]+,\s*(?!\w+\s*=)[^)\s]|\brequest\s*\([^)]*\bdata\s*="
    r"|\bmethod\s*[:=]\s*['\"](?:post|put|patch)|\baxios['\"]?\)?\.(?:post|put|patch)\s*\("
    r"|\bnet\s+use\b[^\n;|]*\\\\|\bnew-psdrive\b[^\n;|]*\\\\"
    r"|\b(?:copy-item|copy|cpi|cp|move-item|move|mv|mi|xcopy|robocopy|set-content|add-content|out-file|tee-object|tee)\b"
    r"[^\n;|]*\s['\"]?\\\\(?!localhost\\|127\.|\[::1\]|0\.0\.0\.0|\?|\.\\)[\w.$-]+\\"
    r"|>\s*['\"]?\\\\(?!localhost\\|127\.|\[::1\]|0\.0\.0\.0|\?|\.\\)[\w.$-]+\\"
)
_SENDS_AT = _at(r"(?:scp|pscp|sftp|psftp|ftp|tftp|nc|ncat|netcat)(?:\.exe)?\b")
_SPLAT_CALL = re.compile(_WEB_CMDLET + r"[^\n;|]*\s@\w+")
_SPLAT_BODY = re.compile(r"@\{[^}]*\b(?:body|infile|form)\s*=")
_VARIABLE_CALL = re.compile(r"&\s*\$\w+([^\n;|]*)")

# SEC-18: data that leaves in the address itself. A name lookup, or a plain fetch, whose address is
# built from data (a variable or a command's output glued to a domain, or put in the query string)
# carries that data to whoever runs the domain's name server or web server, with no upload flag at
# all. An ordinary lookup or fetch of a written-out address is not touched.
# Read one statement at a time with plain, non-overlapping searches, so a very long command costs
# time in proportion to its length.
_STATEMENT_END = re.compile(r"[\n;]")
_FILLED = re.compile(r"\$[\w{(:]|`|%\w+%")              # a variable, a sub-expression, a back-tick, %NAME%
_DOMAIN_TAIL = re.compile(r"\.[a-z0-9-]+\.[a-z]{2,}\b")  # ...something.tld
_LOOKUP_WORD = re.compile(
    # A word of its own (not write-host, $host, test-ping); "host" only where a command can stand.
    r"(?<![\w$.-])(?:nslookup|resolve-dnsname|dig|drill|ping|pathping|tracert|traceroute|test-connection"
    r"|test-netconnection|tnc)(?:\.exe)?(?![\w-])|(?:^|[|&({])\s*host\s|\bnet\.dns\]::\w+\s*\("
)
# A written-out name with a label too long to be a name (a DNS label holds 63 characters): an encoded block.
_LONG_LABEL = re.compile(r"(?<![\w-])[a-z0-9_-]{50,63}\.[a-z0-9-]+\.[a-z]{2,}\b")
_FETCH_WORD = re.compile(
    r"\b(?:irm|iwr|invoke-restmethod|invoke-webrequest|curl|wget)(?:\.exe)?(?![\w-])"
    r"|\.download(?:string|file|data)(?:async|taskasync)?\s*\("
)
_ADDRESS = re.compile(r"\bhttps?://[^\s'\"]+")
_QUERY_VARIABLE = re.compile(r"\$[\w{]")


def _address_carries_data(address: str) -> bool:
    """A fetched address filled in with a command's output, or with a variable in its host or query."""
    if "$(" in address or "`" in address:
        return True
    rest = address.split("://", 1)[1]
    cut = re.search(r"[/?#]", rest)
    host = rest[: cut.start()] if cut else rest
    if _QUERY_VARIABLE.search(host) and _DOMAIN_TAIL.search(host):
        return True
    mark = rest.find("?")
    return mark >= 0 and bool(_QUERY_VARIABLE.search(rest, mark))


def _data_in_address(view: str) -> bool:
    for statement in _STATEMENT_END.split(view):
        lookup = _LOOKUP_WORD.search(statement)
        if lookup:
            words = statement[lookup.end():]
            if _LONG_LABEL.search(words) or (_FILLED.search(words) and _DOMAIN_TAIL.search(words)):
                return True
        fetch = _FETCH_WORD.search(statement)
        if fetch and any(_address_carries_data(m.group(0)) for m in _ADDRESS.finditer(statement, fetch.end())):
            return True
    return False


# SEC-18, second round. Three more ways for data to leave in an address:
#   (a) cut into pieces that each stay under the limits, over several lookups or requests of one
#       command (added up in chunks.py);
#   (b) read-then-send: the command reads something (a file, the clipboard, the environment, the
#       registry, a credential store) and also fetches or looks up an address that is, or ends in, a
#       variable. `irm https://api/items/$id` and `curl "$BASE/health"` on their own stay unasked;
#   (c) a lookup or fetch inside inline code (python -c, node -e, perl -e, ruby -e, php -r) whose
#       address is built from data, and an encoded PowerShell command, which is decoded and read
#       like any command (one that cannot be decoded is a send).
# What stays unseen: pieces shorter than chunks.py's piece limits or shaped like words, pieces spread
# over several commands or domains, a read in one command and the send in a later one, and code in a
# script file or hidden deeper than one inline string (the taint gate SA-02 and the run-downloaded
# rule cover part of that; this check does not).
_SENSITIVE_READ = re.compile(
    r"(?<![\w$.-])(?:get-content|gc|cat|type|more|less|head|tail|base64|certutil|xxd|od|strings|tac|nl"
    r"|select-string|sls|findstr|grep|rg|awk|sed|import-csv|import-clixml|get-filehash|format-hex"
    r"|get-clipboard|gcb|pbpaste|xclip|xsel|wl-paste|printenv|get-itemproperty|get-itempropertyvalue|gp|gpv"
    r"|cmdkey|vaultcmd|get-storedcredential|get-secret|secret-tool|whoami|hostname)(?:\.exe)?(?![\w-])"
    r"|\$env:|\benv:|\[(?:system\.)?environment\]::|\breg(?:\.exe)?\s+query\b|\bsecurity\s+find-[\w-]+"
    r"|readall(?:text|bytes|lines)|openread|opentext|streamreader|\[(?:system\.)?windows\.(?:forms\.)?clipboard\]"
    r"|\$\(\s*<|<\s*[\w.~\\/$-]"
)
_VALUE_FLAGS = frozenset({
    "-o", "--output", "-outfile", "-out", "-h", "--header", "-headers", "-a", "--user-agent", "-useragent", "-u",
    "--user", "-x", "--proxy", "-proxy", "-e", "--referer", "-b", "--cookie", "-c", "--cookie-jar", "-w",
    "--write-out", "-m", "--max-time", "--connect-timeout", "-timeoutsec", "-credential", "-websession",
    "-sessionvariable", "-sv", "-contenttype", "-erroraction", "-ea", "--retry", "-maximumredirection",
    "-outvariable", "-ov", "-n", "-count", "-port", "-type", "-server", "-i", "-l", "-t",
})
_VARIABLE_WORD = re.compile(r"^[\"'(]*\$[\w{]")
_PATH_FILLED = re.compile(r"\$[\w{]|\{\}|%\w+%")
_BUILT_ADDRESS = re.compile(r"https?://[^\s'\"]*['\"]\s*\+\s*\S")


def _variable_target(words: str, fetch: bool) -> bool:
    """An address that is a variable, begins with one, or (a fetch) has one in its path."""
    if fetch:
        if _BUILT_ADDRESS.search(words):
            return True
        for match in _ADDRESS.finditer(words):
            rest = match.group(0).split("://", 1)[1]
            cut = rest.find("/")
            if cut >= 0 and _PATH_FILLED.search(rest, cut):
                return True
    before = ""
    for word in words.replace("(", " ( ").split():
        if _VARIABLE_WORD.match(word) and before not in _VALUE_FLAGS and "=" not in word:
            return True
        before = word
    return False


def _read_then_send(view: str) -> bool:
    if not _SENSITIVE_READ.search(view):
        return False
    for statement in _STATEMENT_END.split(view):
        lookup = _LOOKUP_WORD.search(statement)
        if lookup and _variable_target(statement[lookup.end():], False):
            return True
        fetch = _FETCH_WORD.search(statement)
        if fetch and _variable_target(statement[fetch.end():], True):
            return True
    return False


# SEC-18, third round. Two more ways for data to leave in an address:
#   (d) the address is handed to the browser instead of being fetched: start, Start-Process,
#       xdg-open, open, explorer, a browser's own program, python -m webbrowser, rundll32 url.dll,
#       [Diagnostics.Process]::Start. An opened address filled in by a command's output or a variable
#       (host or query), or glued together in a command that also reads something, is a send. Opening
#       a written-out page, a file, a folder or an app is not touched;
#   (e) an address that is itself the data: a key or an encoded block written out in it (the checks
#       the outbound guard uses on a tool's addresses). That asks whatever program gets the address,
#       because the address alone shows it. Addresses on this PC or the local network are left out.
_OPEN_WORD = re.compile(
    r"(?:^|[;|&({]|\bcmd(?:\.exe)?\s+/c\s)\s*(?:start|open|xdg-open|gio\s+open|explorer|sensible-browser|x-www-browser)(?:\.exe)?\s"
    r"|(?<![\w$.-])(?:start-process|saps|invoke-item|ii|msedge|chrome|chromium|chromium-browser|google-chrome|firefox"
    r"|brave|brave-browser|opera|vivaldi|iexplore|safari)(?:\.exe)?(?![\w-])"
    r"|\bprocess\]::start\s*\(|\s-m\s+webbrowser\b|\burl\.dll\b",
    re.MULTILINE,
)
_ANY_ADDRESS = re.compile(r"\b(?:https?|wss?|ftp)://[^\s'\"`<>]+", re.IGNORECASE)


def _address_built(words: str) -> bool:
    """An address glued together from parts, or with a variable in its path."""
    if _BUILT_ADDRESS.search(words):
        return True
    for match in _ADDRESS.finditer(words):
        rest = match.group(0).split("://", 1)[1]
        cut = rest.find("/")
        if cut >= 0 and _PATH_FILLED.search(rest, cut):
            return True
    return False


def _opened_address_carries_data(view: str) -> bool:
    """(d) An address given to the browser (or any opener) that is filled in with data."""
    if "://" not in view:
        return False
    reads = bool(_SENSITIVE_READ.search(view))
    for statement in _STATEMENT_END.split(view):
        opened = _OPEN_WORD.search(statement)
        if not opened:
            continue
        words = statement[opened.start():]
        if any(_address_carries_data(match.group(0)) for match in _ADDRESS.finditer(words)):
            return True
        if reads and _address_built(words):
            return True
    return False


def _address_is_data(text: str) -> bool:
    """(e) A written-out address that carries a key or an encoded block, to a host outside this PC."""
    if "://" not in text:
        return False
    from jarvis_voice import local_only, outbound

    for match in _ANY_ADDRESS.finditer(text[:200_000]):
        address = match.group(0)
        if not outbound.address_carries(address):
            continue
        try:
            if local_only.is_local_url(address):
                continue
        except Exception:  # an address that cannot be read is not known to be local
            pass
        return True
    return False


_HOST_TOKEN = re.compile(r"(?<![\w.@/\\-])[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){2,}")


def _pieces_in_addresses(text: str) -> bool:
    """(a) Encoded pieces over several lookups, requests or query parameters of one command."""
    low = text.lower()
    lookup, fetch = _LOOKUP_WORD.search(low), _FETCH_WORD.search(low)
    if not lookup and not fetch and not ("://" in low and _OPEN_WORD.search(low)):
        return False
    from jarvis_voice import chunks

    addresses = chunks.split_addresses(text)
    hosts = [host for host, _rest in addresses]
    if lookup:
        hosts += _HOST_TOKEN.findall(text[:200_000])
    return chunks.hosts_carry_chunks(hosts) or chunks.addresses_carry_chunks(addresses)


_INLINE_CODE = re.compile(
    r"(?<![\w.-])(?:python[\d.]*|pythonw|py|pypy3?|node|nodejs|deno|bun|perl|ruby|php)(?:\.exe)?(?![\w.-])"
    r"[^\n;|]*?\s(?:-[a-z]*[cerp]|--eval|--print|eval)(?=[\s'\"])"
)
_INLINE_NET = re.compile(
    r"\bsocket\b|gethostby|getaddrinfo|urllib|urlopen|\brequests\b|\bhttpx\b|http\.client|https?connection|aiohttp"
    r"|\bfetch\s*\(|\bhttps?['\"]?\)?\.(?:get|request)\b|\bdns\b|\bnet['\"]?\)?\.(?:connect|socket|createconnection)"
    r"|\blwp\b|http::tiny|io::socket|net::http|open-uri|\bresolv\b|curl_|file_get_contents|fsockopen"
    r"|invoke-webrequest|invoke-restmethod|\biwr\b|\birm\b|xmlhttprequest|websocket|\baxios\b|\bgot\b|\bundici\b"
)
_INLINE_BUILT = re.compile(
    r"['\"`]\s*[+.]\s*[\w($\[]|[\w)\]]\s*[+.]\s*['\"`]|['\"]\s*%\s*[\w(]|\bf['\"]|\.format\s*\(|\.join\s*\(|\.concat\s*\("
    r"|\$\{|#\{|\$[a-z_]"
    r"|(?:gethostby\w+|getaddrinfo|getaddress\w*|urlopen|fetch|resolve\w*|lookup|create_?connection|connect"
    r"|https?connection|request|get)\s*\(\s*[a-z_][\w.\[\]]*\s*[,)]"
)
_INLINE_READ = re.compile(
    r"\bopen\s*\(|read_text|read_bytes|readfile|createreadstream|\benviron\b|process\.env|getenv|\bargv\b|\bstdin\b"
    r"|\binput\s*\(|clipboard|\$env:|\benv\[|file\.read|io\.read|file_get_contents|slurp|<\s*\w*\s*>"
    r"|b64decode|frombase64|\batob\s*\(|fromhex|\bexec\s*\(|\beval\s*\("
)


def _inline_code_sends(view: str) -> bool:
    """(c) Inline code that reaches the network with an address built from data, or after a read."""
    for found in _INLINE_CODE.finditer(view):
        code = view[found.end():]
        if "'" not in code and '"' not in code:
            continue  # the reading with the quotes taken off: a written-out name would look like a variable
        if _INLINE_NET.search(code) and (_INLINE_BUILT.search(code) or _INLINE_READ.search(code)):
            return True
    return False


_PS_HOST = re.compile(r"(?<![\w.-])(?:powershell|pwsh)(?:\.exe)?(?![\w.-])([^\n;|]*)", re.IGNORECASE)
_ENCODED_TEXT = re.compile(r"^[A-Za-z0-9+/]{4,}={0,2}$")
_ENCODED_DEPTH = 3


def _encoded_commands(text: str) -> list[str | None]:
    """The decoded text of every encoded PowerShell command; None for one that cannot be decoded."""
    found: list[str | None] = []
    for host in _PS_HOST.finditer(text):
        words = host.group(1).split()
        for index, word in enumerate(words):
            flag = word.lower()
            if flag[:1] not in "-/" or len(flag) < 2:
                continue
            name = flag[1:]
            if not ("encodedcommand".startswith(name) or name == "ec"):
                continue
            value = words[index + 1].strip("'\"") if index + 1 < len(words) else ""
            decoded = None
            if _ENCODED_TEXT.match(value) and len(value) % 4 == 0:
                try:
                    import base64

                    decoded = base64.b64decode(value, validate=True).decode("utf-16-le")
                except (ValueError, UnicodeError):
                    decoded = None
                if decoded is not None and (not decoded.strip() or _COMMAND_CONTROL.search(decoded)):
                    decoded = None
            found.append(decoded)
            break
    return found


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


# ── Destructive Git ───────────────────────────────────────────────────────────

_GIT_JOIN = re.compile(r"[\\`^]\r?\n")
_GIT_PART = r"\bgit\b[^\n;|&]*\b"
_GIT_RESET_HARD = re.compile(_GIT_PART + r"reset\b[^\n;|&]*\s--hard\b")
_GIT_DISCARD = re.compile(
    _GIT_PART + r"checkout\b[^\n;|&]*(?:\s--\s+\S|\s\.(?=\s|$)|\s-f\b|\s--force\b)"
    + "|" + _GIT_PART + r"switch\b[^\n;|&]*\s(?:--discard-changes|--force|-f)\b"
)
_GIT_STASH_GONE = re.compile(_GIT_PART + r"stash\s+(?:drop|clear)\b")
_GIT_SUB = re.compile(r"\bgit(?:\.exe)?\b(?P<pre>[^\n;|&]*?)(?<![\w-])(?P<sub>checkout|restore|push|branch|rebase)\b(?P<args>[^\n;|&]*)")
_BRANCH_FLAGS = frozenset({"-b", "-B", "--orphan", "--detach", "-d", "-t", "--track", "-p", "--patch"})
_REBASE_SAFE = frozenset({"--abort", "--continue", "--skip", "--quit", "--edit-todo", "--show-current-patch"})


def _git_elsewhere(text: str) -> bool:
    return bool(re.search(r"\s-C\s|--git-dir|--work-tree|git_dir|git_work_tree|git_common_dir|(?<![\w-])(?:cd|pushd|set-location)\s", text, re.IGNORECASE))


def _git_places(text: str, cwd: str) -> list[str]:
    places = [cwd or os.getcwd()]
    for match in re.finditer(r"(?:\s-C\s+|(?<![\w-])(?:cd|pushd|set-location)\s+)('[^']*'|\"[^\"]*\"|[^\s;|&]+)", text, re.IGNORECASE):
        target = match.group(1).strip("'\"")
        places.append(target if os.path.isabs(target) else os.path.join(places[0], target))
    return places


def _checkout_path(args: list[str], text: str, cwd: str, moved: bool) -> bool:
    if any(arg in _BRANCH_FLAGS for arg in args):
        return False
    words = [arg for arg in args if not arg.startswith("-")]
    if len(words) >= 2:
        return True
    if len(words) != 1:
        return False
    word = words[0]
    if word.startswith(("\\\\", "//")):
        return True
    if moved and re.match(r"^(?:\.{1,2}[\\/]|.*[\\/]$|(?:.*[\\/])?[^\\/]*\.\w+$)", word):
        return True
    for place in _git_places(text, cwd):
        if place.startswith(("\\\\", "//")):
            continue
        candidate = os.path.join(place, word)
        try:
            if _WILD.search(word):
                import glob as _glob

                if _glob.glob(candidate):
                    return True
            elif os.path.exists(candidate):
                return True
        except (OSError, ValueError):
            continue
    return False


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


def _small_read(path: str) -> str | None:
    try:
        if os.path.getsize(path) > GIT_CONFIG_MAX_BYTES:
            return None
        with open(path, encoding="utf-8", errors="replace") as handle:
            return handle.read()
    except (OSError, ValueError):
        return None


def git_branch_published(cwd: str) -> bool | None:
    """Is the checked-out branch already on a server? None when it cannot be told. Git is never run."""
    folder = os.path.abspath(cwd or os.getcwd())
    git_dir = ""
    for _ in range(_GIT_WALK_LEVELS):
        candidate = os.path.join(folder, ".git")
        if os.path.isdir(candidate):
            git_dir = candidate
            break
        if os.path.isfile(candidate):
            text = _small_read(candidate) or ""
            pointer = re.match(r"\s*gitdir:\s*(.+?)\s*$", text, re.MULTILINE)
            if not pointer:
                return None
            target = pointer.group(1)
            git_dir = target if os.path.isabs(target) else os.path.normpath(os.path.join(folder, target))
            break
        parent = os.path.dirname(folder)
        if parent == folder:
            return None
        folder = parent
    if not git_dir:
        return None
    head = _small_read(os.path.join(git_dir, "HEAD"))
    if head is None:
        return None
    ref = re.match(r"\s*ref:\s*refs/heads/(.+?)\s*$", head)
    if not ref:
        return None
    branch = ref.group(1)
    common = git_dir
    pointer = _small_read(os.path.join(git_dir, "commondir"))
    if pointer and pointer.strip():
        target = pointer.strip()
        common = target if os.path.isabs(target) else os.path.normpath(os.path.join(git_dir, target))
    config = _small_read(os.path.join(common, "config"))
    if config is None:
        return None
    section = re.compile(r'^\s*\[branch\s+"' + re.escape(branch) + r'"\]\s*$', re.MULTILINE)
    found = section.search(config)
    if found:
        body = config[found.end():]
        stop = re.search(r"^\s*\[", body, re.MULTILINE)
        body = body[: stop.start()] if stop else body
        if re.search(r"^\s*(?:remote|merge)\s*=", body, re.MULTILINE):
            return True
    remotes = os.path.join(common, "refs", "remotes")
    try:
        for name in os.listdir(remotes):
            if os.path.isfile(os.path.join(remotes, name, *branch.split("/"))):
                return True
    except OSError:
        pass
    packed_path = os.path.join(common, "packed-refs")
    if os.path.exists(packed_path):
        packed = _small_read(packed_path)
        if packed is None:
            return None
        if re.search(r"\srefs/remotes/[^/\s]+/" + re.escape(branch) + r"\s*$", packed, re.MULTILINE):
            return True
    return False


def shell_moves(tool_name: str, tool_input: dict) -> bool:
    """The command changes folder (the rest of the session then counts as moved)."""
    command = _command_of(tool_name, tool_input)
    return bool(re.search(r"(?<![\w-])(?:cd|chdir|pushd|popd|set-location|sl)(?![\w-])", command, re.IGNORECASE))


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

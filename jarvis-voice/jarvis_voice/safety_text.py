"""Part of jarvis_voice/safety.py: reading a command as text: the shared hard-deny list, environment names, the tables and helpers
that read a command several ways, statements and words, and Bash's $'...' strings.

Moved out of safety.py as it stood, with no change to a rule, a pattern, a reason or an order.
Nothing here reads a name that a test replaces on `jarvis_voice.safety` (ENGINE_DIR, _long_path,
_roots, ...): what reads those stays in safety.py, which imports every name of this module, so
`safety.<name>` is what it always was. Use these names through `jarvis_voice.safety`.
"""

from __future__ import annotations

import json
import ntpath
import os
import re
import unicodedata

from jarvis_voice.safety_words import IS_WINDOWS, _ANSI_C_MAX_READINGS, CORE_FOLDER_WHY, FACE_PRINTS_WHY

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

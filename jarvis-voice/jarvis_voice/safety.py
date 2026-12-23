"""Hifazat ka pehra: Jarvis jo kaam PC par khud karta hai, us se pehle ek nazar.

Beta ka dimagh (agent.py) PowerShell chalata hai aur files likhta hai. Har tool
call chalne se PEHLE yahan se guzarti hai aur teen mein se ek faisla hota hai:

    allow     chalao — delete, install, shutdown, settings, bhejna, sab. Hukm
              saaf ho to dimagh foran karta hai, koi "pehle poochho" nahi
              (3 Nov 2026, user ka faisla: Claude jaisa — sirf baat ghair-wazeh
              ho to dimagh khud poochhta hai; ye prompt ka kaam hai, pehre ka nahi).
    redo      abhi nahi, user ko beech mein laye baghair: model ko sahi shakl
              batao (yaadash ka mitana jo Claude Code ka apna pehra rok deta)
    deny      kabhi nahi, user haan bhi kahe — chhoti fehrist: disk format /
              boot, backups mitana, poora C: / Windows / Program Files / user ka
              folder mitana, passwords / keys / .env parhna, Windows ki files
              likhna, aur internet se utha kar (ya chhupa kar) code chalana.
              Ye ghalat sune lafz aur web page / file ke andar chhupe hukm
              (prompt injection) ke khilaf aakhri deewar hai.

Faisle ke saath jane wala `reason` angrezi mein hai: wo model ko jata hai, jo
usay user ki zubaan mein bolta hai.

Hardening (2 Dec 2026, docs/SECURITY_REVIEW_ENGINE.md E-01/02/04/08/09/13/14):
every shell command is first normalized (`_views`): case-folded, PowerShell
backtick escapes removed, quoted-literal concatenation and `[char]N` collapsed,
`%VAR%` / `$env:VAR` / `$($env:VAR)` / `$HOME` / `~` / GetFolderPath expanded,
simple `$x = '...'` assignments substituted, `\\\\?\\` and `\\\\localhost\\c$`
mapped to drive paths, `Join-Path` joined and 8.3 short names expanded. The
rules match the original AND the normalized text. This stays best-effort: a
deny list cannot parse every shell; it is the last wall, not the only one.
"""

from __future__ import annotations

import fnmatch
import functools
import ntpath
import os
import re
import sys
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

IS_WINDOWS = os.name == "nt"
IS_LINUX = sys.platform.startswith("linux")

SHELL_TOOLS = frozenset({"PowerShell", "Bash"})
WRITE_TOOLS = frozenset({"Write", "Edit", "MultiEdit", "NotebookEdit"})
READ_TOOLS = frozenset({"Read", "Glob", "Grep"})


@dataclass(frozen=True)
class Verdict:
    action: str  # allow | redo | deny
    reason: str = ""


ALLOW = Verdict("allow")


def _deny(why: str) -> Verdict:
    return Verdict("deny", why)


# Tasveer wali yaadein (yaadash ka `photo-memory\`): tasveer SIRF app likhti hai
# (remember_photo). Model Read se dekh sakta hai, Write / Edit se kabhi nahi — matn
# likhne se tasveer toot jati.
IMAGE_FILE = re.compile(r"\.(jpe?g|png|webp|gif|bmp|heic)$", re.I)
MEMORY_PICTURE_WHY = (
    "pictures in memory are saved only by Jarvis itself (remember_photo); look at one with Read, "
    "and write its story in the photo's .md note"
)
# Chehre ke numbers (visual-memory/faces.js) — %APPDATA%\Jarvis\Faces.
FACE_PRINTS_WHY = "that folder holds their face prints, which stay on this PC and are never read into a conversation"
_FACE_PRINTS = re.compile(r"\\jarvis ai\\faces(\\|$)", re.I)

SECRET_WHY = "that file holds passwords, keys or other secrets"
SECRET_SHELL_WHY = "it reads saved passwords, cookies, keys or other secrets"
CORE_FOLDER_WHY = (
    "it would delete an entire core folder of this PC (a drive, Windows, Program Files, the whole user folder "
    "or Jarvis itself)"
) if IS_WINDOWS else (
    "it would delete or take over an entire core folder of this PC (the whole disk, a system folder, "
    "the whole user folder or Jarvis itself)"
)
PROTECTED_WRITE_WHY = (
    "that place belongs to Windows, an installed program, Jarvis itself, or runs code at sign-in "
    "(Startup folder, PowerShell profile)"
) if IS_WINDOWS else (
    "that place belongs to the system, an installed program, Jarvis itself, or runs code at sign-in "
    "(autostart folder, shell profile)"
)
CLAUDE_CONFIG_WHY = (
    "that is Claude Code's own settings folder (.claude: settings, hooks, skills, scheduled tasks); "
    "changing it could make code or prompts run later without anyone asking"
)


# ── Where Jarvis itself lives (never rewritten or deleted by its own brain) ──

ENGINE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _engine_dirs() -> list[str]:
    """The engine source, its Python runtime and, in a packaged app, the whole app folder."""
    dirs = [ENGINE_DIR, sys.prefix, sys.base_prefix]
    parent = os.path.dirname(ENGINE_DIR)
    if os.path.basename(parent).lower() == "resources":
        dirs.append(os.path.dirname(parent))  # …\Programs\Jarvis\resources\jarvis-voice → …\Programs\Jarvis
    else:  # source checkout: the sibling runtimes the app starts
        dirs += [os.path.join(parent, name) for name in ("jarvis-computer", "voice-runtime", "computer-runtime", "electron")]
    out = []
    roots = _roots()
    for item in dirs:
        if not item:
            continue
        norm = _folder(item)
        # Never protect a drive root or a whole user folder by accident (odd venv layouts).
        if len(norm) > 3 and norm not in roots:
            out.append(norm)
    return out


# ── PowerShell ───────────────────────────────────────────────────────────────

# Hukm jumle ke shuru mein hota hai, ya pipe / semicolon / bracket ke baad.
# Is ke baghair "model" ke andar ka "del" bhi pakra jata.
_AT_COMMAND = (
    r"(?:^|[;|&({\n]\s*"
    # (`(?:["']\s*)?`, not `["']?\s*`: two whitespace runs side by side made a long run of spaces after
    # "powershell" cost seconds, quadratic; freefall's backtracking inputs found it, FREEFALL_AUDIT F4.)
    r"|\b(?:cmd(?:\.exe)?\s*/[ck]|powershell(?:\.exe)?|pwsh(?:\.exe)?|bash(?:\.exe)?|sh|zsh|wsl(?:\.exe)?)\s+(?:-\w+\s+)*(?:[\"']\s*)?"
    r"|\bxargs\s+(?:-\S+\s+)*|-exec\s+"
    # POSIX wrappers that run the next word as the command: sudo rm, nohup rm, env X=1 rm …
    r"|\b(?:sudo|doas|pkexec|nohup|time|nice|ionice|exec|command|builtin|stdbuf|setsid)\s+(?:-{1,2}[\w-]+(?:[= ]\S+)?\s+)*"
    r"|\benv\s+(?:-\S+\s+|\w+=\S*\s+)*)"
)

_DELETE = re.compile(
    # The verb may be called through `&` / `.` and written in quotes: & 'Remove-Item' C:\Windows, . Remove-Item …
    _AT_COMMAND + r"(?:[&.]\s*)?(?:(?<![({])['\"])?"
    r"(remove-item|rm|ri|del|erase|rd|rmdir|clear-content|clear-recyclebin|remove-itemproperty)['\"]?(?![\w-])"
    r"|\[(?:system\.)?io\.(?:file|directory)\]::delete|\.delete\(\s*\)|\bfsutil\s+file\s+setzerodata\b",
    re.IGNORECASE,
)
_MIRROR = re.compile(r"\brobocopy(?:\.exe)?\b[^\n;|]*\s[/-](?:mir|purge)\b", re.I)
_GIT_CLEAN = re.compile(r"\bgit(?:\.exe)?\b[^\n;|]*\sclean\b[^\n;|]*\s-[a-z]*f", re.I)
_GIT_RESET = re.compile(r"\bgit(?:\.exe)?\b[^\n;|]*\sreset\b[^\n;|]*\s--hard\b", re.I)


def _prefixes(word: str, shortest: int = 1) -> str:
    return "|".join(word[:n] for n in range(len(word), shortest - 1, -1))


_PS_HOST = r"\b(?:powershell(?:_ise)?|pwsh)(?:\.exe)?\b"
_DOWNLOAD = (
    r"\b(?:irm|iwr|invoke-restmethod|invoke-webrequest|curl(?:\.exe)?|wget(?:\.exe)?|start-bitstransfer"
    r"|downloadstring|downloaddata|downloadfile|net\.webclient|webclient|httpclient|bitstransfer)\b"
)
_EXEC_EXT = r"(?:exe|com|bat|cmd|ps1|psm1|psd1|vbs|vbe|js|jse|wsf|hta|msi|dll|scr|cpl|lnk|py|sh|jar)"
_UNC = r"\\\\(?![?.]\\)[^\s\\'\"]+\\[^\s\\'\"]+"
_RUNS_DOWNLOADED = "it runs code downloaded from the internet, from a network share, or hidden in an encoded command"
_SECRET_ENV = r"[a-z0-9_]*(?:key|token|secret|passw|pwd|auth|credential|cookie|session)[a-z0-9_]*"
_SECRET_ENV_BRANDS = r"(?:anthropic|openai|openrouter|gemini|google_api|groq|jarvis|claude|aws_|azure_|github_|gh_|hf_|huggingface)[a-z0-9_]*"

# The hard-deny list lives in command_rules.json beside this file, shared with the app
# (electron/services/command-policy.js), so the two can no longer drift (plan F3, 15 Dec 2026).
# Each pattern works as a Python re and a JavaScript RegExp. A "why" starting with @ is worded
# per OS here. Linux / macOS rules are checked on every OS (Bash, WSL or Git Bash run on Windows too).
_RULES_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "command_rules.json")
_RULE_FLAGS = {"i": re.I, "m": re.M, "s": re.S}


def _load_rules(path: str = _RULES_FILE) -> list[tuple[re.Pattern[str], str]]:
    import json
    with open(path, encoding="utf-8") as fh:
        doc = json.load(fh)
    named = {"@core-folder": CORE_FOLDER_WHY, "@face-prints": FACE_PRINTS_WHY}
    rules = []
    for rule in doc["rules"]:
        flags = 0
        for ch in rule.get("flags", ""):
            flags |= _RULE_FLAGS[ch]
        why = rule["why"]
        rules.append((re.compile(rule["pattern"], flags), named.get(why, why)))
    return rules


_NEVER = _load_rules()

# Bash only: `$NAME` is an environment variable there (in PowerShell it is a normal variable).
_BASH_SECRET_ENV = re.compile(r"\$\{?(?:" + _SECRET_ENV + "|" + _SECRET_ENV_BRANDS + r")\b", re.I)

# Download to an executable file, then run it in the same command.
_DOWNLOAD_TO_EXEC = re.compile(
    _DOWNLOAD + r"[^\n;|]*?(?:-outfile|-o|--output|-destination|,)\s*['\"]?([^\s'\";|,)]+\." + _EXEC_EXT + r")['\"]?(?=$|[\s;|,)])",
    re.I,
)
# SA-23: the same with no output name given: the file keeps the name at the end of the address
# (`wget https://…/a.sh; chmod +x a.sh; ./a.sh`, `Start-BitsTransfer https://…/a.msi a.msi; msiexec /i a.msi`).
_DOWNLOAD_EXEC_URL = re.compile(
    r"\b(?:wget|curl|iwr|irm|invoke-webrequest|invoke-restmethod|start-bitstransfer|bitsadmin|certutil|aria2c)(?:\.exe)?\b"
    r"[^\n;|&]*?https?:[\\/]{2}[^\s'\";|,)\\/]+[\\/][^\s'\";|,)]*\." + _EXEC_EXT + r"(?=$|[\s'\";|&,)?#])",
    re.I,
)
_RUN_FILE = re.compile(
    r"(?:^|[;&|({\n])\s*[&.]\s*['\"]?[^\s'\"]+\." + _EXEC_EXT + r"\b"
    r"|\b(?:start-process|saps|start|invoke-item|ii|msiexec|rundll32|regsvr32|cscript|wscript|mshta|cmd)\b"
    r"|" + _PS_HOST + r"[^\n]*\s-f(?:ile)?\b"
    r"|(?:^|[;&|\n])\s*\.?\\?[\w.-]+\." + _EXEC_EXT + r"(?=$|[\s;|&])"
    r"|\b(?:python[\d.]*|py|node|bash|sh)(?:\.exe)?\s+['\"]?[^\s'\"]+\.(?:py|js|sh)\b",
    re.I | re.M,
)


def _downloads_and_runs(text: str) -> bool:
    for pattern in (_DOWNLOAD_TO_EXEC, _DOWNLOAD_EXEC_URL):
        for match in pattern.finditer(text):
            if _RUN_FILE.search(text, match.end()):
                return True
    return False


_ENV_ROOTS = {
    "systemdrive": lambda: os.environ.get("SystemDrive", "C:"),
    "systemroot": lambda: os.environ.get("SystemRoot", r"C:\Windows"),
    "windir": lambda: os.environ.get("windir", r"C:\Windows"),
    "programfiles": lambda: os.environ.get("ProgramFiles", r"C:\Program Files"),
    "programfiles(x86)": lambda: os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"),
    "programdata": lambda: os.environ.get("ProgramData", r"C:\ProgramData"),
    "userprofile": lambda: os.path.expanduser("~"),
    "appdata": lambda: os.environ.get("APPDATA", ""),
    "localappdata": lambda: os.environ.get("LOCALAPPDATA", ""),
}


def _slashed(value: str) -> str:
    """Mac/Linux: `$HOME` ki jagah aane wala raasta bhi ulti slash mein (warna `/users/x` != `\\users\\x`)."""
    return value if IS_WINDOWS else value.replace("/", "\\")


def _expand_env(text: str) -> str:
    """`$env:APPDATA` jaise hisse asal raaste mein (text pehle se chhote huroof aur ulti slash mein ho)."""
    return re.sub(r"\$env:([a-z()0-9_]+)|\$\{env:([a-z()0-9_]+)\}", lambda m: _slashed((_ENV_ROOTS.get(m.group(1) or m.group(2), lambda: m.group(0))() or m.group(0)).lower()), text)


def _one_root_slash(text: str) -> str:
    """Mac/Linux: `//home/x` aur `///home/x` wahi `/home/x` hain, network share (UNC) nahi.

    Ulti slash mein `\\\\home\\x` ntpath ke liye share ban jata aur har mehfooz raaste ki jaanch se bach nikalta.
    """
    if IS_WINDOWS:
        return text
    return re.sub(r"^[\\/]{2,}", lambda m: m.group(0)[0], text)


def _norm(path: str) -> str:
    """Raasta muqable ke liye: chhote huroof, ulti slash, aakhir ki slash aur `\\*` ke baghair."""
    text = _expand_env(str(path or "").strip().strip("\"'").replace("/", "\\").lower())
    text = re.sub(r"^(\$home|~)(?=\\|$)", lambda _m: _slashed(os.path.expanduser("~").lower()), text)
    text = _one_root_slash(text)
    text = re.sub(r"(\\\*)+$", "", text)
    return text.rstrip("\\")


def _folder(path: str) -> str:
    """A folder the rules protect or allow, in the same form `_file_path` gives a file: absolute, 8.3
    names expanded (C:\\Users\\RUNNER~1 → C:\\Users\\runneradmin), compared lower case. Without the
    expansion a folder known by its short name never matched a file named by its long one."""
    return _norm(_long_path(os.path.abspath(str(path))))


def _roots() -> set[str]:
    """Wo folders jo poore ke poore kabhi nahi mit-te: drive ki jar, Windows, Program Files, Users, user ka apna ghar."""
    home = os.path.expanduser("~")
    if not IS_WINDOWS:
        raw = [
            os.path.dirname(home), home, "/home", "/Users", "/root", "/var", "/mnt", "/media", "/srv", "/run",
            *(os.path.join(home, name) for name in (
                "Desktop", "Documents", "Downloads", "Pictures", "Videos", "Music", "Library",
                ".config", ".local", ".local/share", ".cache", ".mozilla", ".var", "snap",
            )),
        ]
        return {_norm(item) for item in raw if item}
    drive = os.environ.get("SystemDrive", "C:")
    raw = [
        drive, os.environ.get("SystemRoot", r"C:\Windows"), os.environ.get("ProgramFiles", r"C:\Program Files"),
        os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"), os.environ.get("ProgramData", r"C:\ProgramData"),
        os.path.dirname(home), home, os.environ.get("APPDATA", ""), os.environ.get("LOCALAPPDATA", ""),
        os.environ.get("OneDrive", ""),
        *(os.path.join(home, name) for name in ("Desktop", "Documents", "Downloads", "Pictures", "Videos", "Music", "OneDrive")),
    ]
    return {_norm(item) for item in raw if item}


_TOKEN = re.compile(r"\"[^\"]*\"|'[^']*'|\S+")
_DRIVE_ROOT = re.compile(r"[a-z]:")


# ── Normalizing a command before any rule looks at it ────────────────────────

_SECRET_ENV_NAME = re.compile(r"key|token|secret|passw|pwd|auth|credential|cookie|session|anthropic|openai|openrouter|gemini|groq|jarvis|claude", re.I)
_TAIL = r"(?P<tail>[^\s'\"`|;,(){}<>]*)"


def _env_value(name: str) -> str | None:
    """A path-like environment value (never a key: secret-looking names are not expanded)."""
    low = name.lower()
    if _SECRET_ENV_NAME.search(low):
        return None
    if low in ("userprofile", "home"):
        value = os.path.expanduser("~")
    else:
        value = os.environ.get(name) if IS_WINDOWS else next((v for k, v in os.environ.items() if k.lower() == low), None)
        if value is None and low in _ENV_ROOTS:
            value = _ENV_ROOTS[low]()
    if IS_WINDOWS and value and re.fullmatch(r"[a-z]:", value.strip(), re.I):
        return value.strip()  # a bare drive (%SystemDrive%, %HOMEDRIVE%): with "\Windows" after it, it is a path
    if not value or ("\\" not in value and "/" not in value) or ";" in value:
        return None
    if not IS_WINDOWS and ":" in value:
        return None
    return value


def _special_folder(name: str) -> str | None:
    """[Environment]::GetFolderPath('<name>') → the real folder."""
    home = os.path.expanduser("~")
    env = os.environ.get
    appdata = env("APPDATA", os.path.join(home, "AppData", "Roaming"))
    windir = env("SystemRoot", r"C:\Windows")
    program_data = env("ProgramData", r"C:\ProgramData")
    table = {
        "mydocuments": os.path.join(home, "Documents"), "personal": os.path.join(home, "Documents"),
        "desktop": os.path.join(home, "Desktop"), "desktopdirectory": os.path.join(home, "Desktop"),
        "mypictures": os.path.join(home, "Pictures"), "mymusic": os.path.join(home, "Music"),
        "myvideos": os.path.join(home, "Videos"), "userprofile": home,
        "applicationdata": appdata, "localapplicationdata": env("LOCALAPPDATA", os.path.join(home, "AppData", "Local")),
        "programfiles": env("ProgramFiles", r"C:\Program Files"),
        "programfilesx86": env("ProgramFiles(x86)", r"C:\Program Files (x86)"),
        "windows": windir, "system": os.path.join(windir, "System32"), "systemx86": os.path.join(windir, "SysWOW64"),
        "commonapplicationdata": program_data,
        "startup": os.path.join(appdata, "Microsoft", "Windows", "Start Menu", "Programs", "Startup"),
        "commonstartup": os.path.join(program_data, "Microsoft", "Windows", "Start Menu", "Programs", "StartUp"),
        "startmenu": os.path.join(appdata, "Microsoft", "Windows", "Start Menu"),
        "programs": os.path.join(appdata, "Microsoft", "Windows", "Start Menu", "Programs"),
    }
    return table.get(name.lower())


def _quote_states(text: str) -> list[str]:
    """For each position: the quote it sits inside ("" = none)."""
    states: list[str] = []
    quote = ""
    for ch in text:
        states.append(quote)
        if quote:
            if ch == quote:
                quote = ""
        elif ch in "'\"":
            quote = ch
    states.append(quote)
    return states


def _sub_path(pattern: re.Pattern[str], text: str, value) -> str:
    """Replace each match with `value(match)` + its path tail; quote it when it stands outside quotes."""
    states = _quote_states(text)

    def repl(match: re.Match[str]) -> str:
        found = value(match)
        if found is None:
            return match.group(0)
        full = found.lower() + (match.groupdict().get("tail") or "")
        return full if states[match.start()] else '"' + full + '"'

    return pattern.sub(repl, text)


_EXPANSIONS = [
    (re.compile(r"\$\(\s*\$env:(?P<name>[a-z_]\w*(?:\(x86\))?)\s*\)" + _TAIL, re.I), "env"),
    (re.compile(r"\$\{env:(?P<name>[^}]+)\}" + _TAIL, re.I), "env"),
    (re.compile(r"\$env:(?P<name>[a-z_]\w*(?:\(x86\))?)" + _TAIL, re.I), "env"),
    (re.compile(r"%(?P<name>[a-z_][\w()]*)%" + _TAIL, re.I), "env"),
    (re.compile(r"\$\{?home\}?(?![\w:])" + _TAIL, re.I), "home"),
    (re.compile(r"(?<![\w~\\/.$-])~(?=[\\/]|$|[\s'\"`),;|])" + _TAIL), "home"),
    (re.compile(
        r"\[(?:system\.)?environment\]::getfolderpath\(\s*['\"]?(?:\[(?:system\.)?environment\+specialfolder\]::)?(?P<name>\w+)['\"]?\s*\)" + _TAIL,
        re.I,
     ), "folder"),
]
_BASH_VAR = re.compile(r"\$\{?(?P<name>[a-z_]\w*)\}?" + _TAIL, re.I)


def _expansion_value(kind: str, match: re.Match[str]) -> str | None:
    if kind == "home":
        return os.path.expanduser("~")
    if kind == "folder":
        return _special_folder(match.group("name"))
    return _env_value(match.group("name"))


_CHAR_CODE = re.compile(r"\[char\]\s*\(?\s*(0x[0-9a-f]+|\d{1,6})\s*\)?", re.I)
_CONCAT = re.compile(r"(['\"])([^'\"\n]*)\1\s*\+\s*(['\"])([^'\"\n]*)\3")
_ASSIGNED = re.compile(r"\$(\w+)\s*=\s*('([^']*)'|\"([^\"]*)\")")
_JOIN_PATH = re.compile(r"join-path((?:\s+(?:-(?:path|childpath|additionalchildpath)\s+)?(?:'[^']*'|\"[^\"]*\"|[^\s()|;,'\"]+))+)", re.I)
_SHORT_NAME = re.compile(r"[a-z]:[\\/][^\s'\"`|;,(){}<>]*~\d[^\s'\"`|;,(){}<>]*", re.I)
_KNOWN_LONG = (
    "Program Files", "Program Files (x86)", "ProgramData", "Documents and Settings", "Windows", "System32",
    "Jarvis AI", "Faces", "Microsoft", "WindowsPowerShell", "PowerShell", "Start Menu", "Programs", "Startup",
    "Login Data", "Local State", "Web Data", "Cookies", "voice_beta.json", ".git-credentials", ".credentials.json",
    ".claude",
)


def _char(match: re.Match[str]) -> str:
    raw = match.group(1)
    try:
        ch = chr(int(raw, 16) if raw.lower().startswith("0x") else int(raw))
    except (ValueError, OverflowError):
        return match.group(0)
    return '"' + ch + '"' if ch == "'" else "'" + ch + "'"


def _concat(match: re.Match[str]) -> str:
    body = match.group(2) + match.group(4)
    return '"' + body + '"' if "'" in body else "'" + body + "'"


def _collapse(text: str) -> str:
    """'C:\\Win' + 'dows' → 'C:\\Windows' (quoted literals joined with +)."""
    for _ in range(64):
        collapsed = _CONCAT.sub(_concat, text)
        if collapsed == text:
            break
        text = collapsed
    return text


def _expand(text: str, bash: bool) -> str:
    """Environment / home / special-folder names → their values.

    Repeated, because one value can be glued to the next (`%HOMEDRIVE%%HOMEPATH%`,
    `$env:HOMEDRIVE$env:HOMEPATH`) or joined to a literal (`$env:SystemDrive + '\\Windows'`).
    """
    for _ in range(4):
        before = text
        for pattern, kind in _EXPANSIONS:
            text = _sub_path(pattern, text, lambda m, kind=kind: _expansion_value(kind, m))
        if bash:
            text = _sub_path(_BASH_VAR, text, lambda m: _env_value(m.group("name")))
        text = _collapse(text)
        if text == before:
            break
    return text


# PowerShell: "` " is an escaped space, so C:\Program` Files is ONE argument.
_ESCAPED_SPACE = re.compile(r"(?:[^\s'\"`|;,(){}<>]|`\S)*(?:` (?:[^\s'\"`|;,(){}<>]|`\S)*)+")


def _quote_escaped_spaces(text: str) -> str:
    """Put an argument with an escaped space in quotes, so the space stays inside its path."""
    if "` " not in text:
        return text
    states = _quote_states(text)
    return _ESCAPED_SPACE.sub(lambda m: m.group(0) if states[m.start()] else '"' + m.group(0) + '"', text)


def _join(match: re.Match[str]) -> str:
    parts = [p.strip("'\"") for p in re.findall(r"'[^']*'|\"[^\"]*\"|[^\s'\"]+", match.group(1)) if not p.startswith("-")]
    if len(parts) < 2:
        return match.group(0)
    joined = "\\".join([parts[0].rstrip("\\/"), *(p.strip("\\/") for p in parts[1:])])
    return '"' + joined + '"'


def _long_name_api(path: str) -> str | None:
    if not IS_WINDOWS:
        return None
    try:
        import ctypes

        buffer = ctypes.create_unicode_buffer(32768)
        size = ctypes.windll.kernel32.GetLongPathNameW(str(path), buffer, 32768)  # type: ignore[attr-defined]
        return buffer.value if 0 < size < 32768 else None
    except Exception:  # noqa: BLE001 — any failure = keep the short name
        return None


def _long_path(path: str) -> str:
    """Expand 8.3 names (C:\\PROGRA~1 → C:\\Program Files): the API for the part that exists, known names otherwise."""
    if "~" not in path:
        return path
    parts = path.replace("/", "\\").split("\\")
    for end in range(len(parts), 0, -1):
        head = "\\".join(parts[:end])
        if "~" not in head:
            break
        if head.endswith(":"):
            continue
        long = _long_name_api(head)
        if long:
            parts = long.split("\\") + parts[end:]
            break
    out = []
    for part in parts:
        short = re.fullmatch(r"([^~\\]{1,6})~\d+(?:\.[^\\]*)?", part)
        if short:
            stem = re.sub(r"[\s.]", "", short.group(1)).lower()
            known = next((name for name in _KNOWN_LONG if re.sub(r"[\s.]", "", name).lower().startswith(stem)), None)
            if known:
                part = known
        out.append(part)
    return "\\".join(out)


def _prefix_rules() -> list[tuple[re.Pattern[str], str]]:
    hosts = [r"localhost", r"127\.0\.0\.1", r"\[?::1\]?", r"0\.0\.0\.0"]
    name = os.environ.get("COMPUTERNAME", "")
    if name:
        hosts.append(re.escape(name.lower()))
    return [
        (re.compile(r"(?:microsoft\.powershell\.core\\)?filesystem::", re.I), ""),
        (re.compile(r"[\\/]{2}[?.][\\/]unc[\\/]", re.I), r"\\\\"),
        (re.compile(r"[\\/]{2}[?.][\\/](?=[a-z]:)", re.I), ""),
        (re.compile(r"[\\/]{2}(?:" + "|".join(hosts) + r")(?:@ssl)?(?:@\d+)?[\\/]([a-z])\$(?=[\\/]|$|[\s'\"`),;|])", re.I), r"\1:"),
    ]


_BASH_CONTEXT = re.compile(r"\b(?:bash|sh|zsh|wsl)(?:\.exe)?\b", re.I)


@dataclass(frozen=True)
class _Views:
    raw: str    # case-folded original
    norm: str   # deobfuscated + expanded, quotes kept
    bare: str   # norm without quotes and cmd carets
    bash: bool

    @property
    def all(self) -> tuple[str, ...]:
        return tuple(dict.fromkeys((self.raw, self.norm, self.bare)))

    @property
    def slashed(self) -> tuple[str, ...]:
        return tuple(dict.fromkeys(v.replace("/", "\\") for v in self.all))


def normalize_command(command: str, bash: bool = False) -> str:
    """The deobfuscated, expanded form of a command (lower case). Exposed for tests and callers."""
    return _views(command, bash).norm


_BASH_KEYWORD = re.compile(r"(^|[\s;&|({])(?:then|do|else|elif|!)\s+")
# The word Bash runs as a command: at a line's start, after ; & | ( { or a backtick, or after a
# wrapper that runs the next word (sudo rm, env X=1 rm, xargs rm). Arguments are left alone.
_BASH_COMMAND_WORD = re.compile(
    r"(^|[;&|({\n`]\s*|\b(?:sudo|doas|pkexec|nohup|time|nice|ionice|exec|command|builtin|stdbuf|setsid|xargs)\s+(?:-\S+\s+)*|\benv\s+(?:-\S+\s+|\w+=\S*\s+)*)([^\s;&|()<>]+)"
)


def _command_name(word: str) -> str:
    # Not a Bash command name: a Windows path, a quoted string, a variable or a .NET call that follows a
    # ( or { (PowerShell run through the Bash tool). Its backslashes are path separators: removing them
    # turned C:\Windows into C:Windows, and the protected-place rules no longer saw it (regression from
    # c848a05, caught by test_cov_safety_paths).
    if re.search(r"[:'\"$%{}\[\]]", word):
        return word
    word = re.sub(r"\\(?=[a-z0-9_./-])", "", word)  # \rm, r\m: a backslash only quotes the next letter
    return re.sub(r"^(?:/usr)?(?:/local)?/s?bin/(?=[a-z])", "", word)  # /bin/rm, /usr/sbin/mkfs.ext4


_BASH_ASSIGN = re.compile(r"(?:^|[\s;&|(])(?:export\s+|declare\s+(?:-\w+\s+)*|local\s+|readonly\s+)?([a-z_]\w*)=([^\s;&|'\"()]+|'[^']*'|\"[^\"]*\")")
_TILDE_USER = re.compile(r"(?<![\w/~.-])~[a-z_][\w-]*")


def _bash_plain(text: str) -> str:
    """A Bash command as the rules should read it (live audit, 20 Dec 2026: these all got past the
    never-run rules). The command name is what Bash runs, so:

      /bin/rm, /usr/bin/rm, /sbin/mkfs.ext4   → rm, mkfs.ext4   (a path in front of the command)
      \\rm, r\\m                              → rm              (a backslash only quotes the next letter)
      if x; then rm …; for …; do rm …; ! rm  → ; rm …          (a keyword in front of a command)
      H=~; rm -rf $H, export H=$HOME; rm $H  → rm -rf ~        (an unquoted variable holds the path)
      ~otheruser                             → ~               (another person's home is a home too)
    """
    text = _BASH_KEYWORD.sub(lambda m: m.group(1) + "; ", text)
    text = _BASH_COMMAND_WORD.sub(lambda m: m.group(1) + _command_name(m.group(2)), text)
    text = _TILDE_USER.sub("~", text)
    for name, value in {m.group(1): m.group(2).strip("'\"") for m in _BASH_ASSIGN.finditer(text)}.items():
        if name in ("home",) or not value:
            continue
        text = re.sub(r"\$\{" + re.escape(name) + r"\}|\$" + re.escape(name) + r"\b(?!\s*=)", lambda _m, value=value: value, text)
    return text


def _views(command: str, bash: bool = False) -> _Views:
    raw = str(command or "").lower()
    bash = bash or bool(_BASH_CONTEXT.search(raw))
    text = raw
    if not bash:  # (in Bash a backtick starts a command, it is not an escape)
        # A backtick at a line's end joins the next line; "` " keeps a space inside one argument.
        text = _quote_escaped_spaces(re.sub(r"`\r?\n", " ", text))
    text = re.sub(r"`(.)", r"\1", text, flags=re.S)  # PowerShell escapes: i`ex → iex
    text = re.sub(r"(?<=\w)(?:''|\"\")(?=\w)", "", text)  # i''ex / p""owershell
    text = _CHAR_CODE.sub(_char, text)
    if bash:
        text = _bash_plain(text)
    text = _expand(_collapse(text), bash)
    # `$p = 'C:\Users\me'; Remove-Item $p` → the literal
    values = {m.group(1): (m.group(3) if m.group(3) is not None else m.group(4)) for m in _ASSIGNED.finditer(text)}
    for name, value in values.items():
        text = _sub_path(re.compile(r"\$" + re.escape(name) + r"\b(?!\s*=(?!=))" + _TAIL), text, lambda _m, value=value: value)
    for pattern, replacement in _prefix_rules():
        text = pattern.sub(replacement, text)
    text = _JOIN_PATH.sub(_join, text)
    text = _sub_path(_SHORT_NAME, text, lambda m: _long_path(m.group(0)))
    text = re.sub(r":+\$data\b", "", text)  # NTFS stream name: .env::$DATA
    bare = re.sub(r"['\"^]", "", text)
    return _Views(raw, text, bare, bash)


# ── Paths inside a command ───────────────────────────────────────────────────

_PATH_TOKEN = re.compile(r"\"([^\"]*)\"|'([^']*)'|([^\s,()'\"{}|;<>]+)")


def _clean_path(token: str, bash: bool) -> str:
    """One command argument as a comparable absolute path ("" = not an absolute path)."""
    text = re.sub(r"^-[\w]+:", "", token.strip()).strip().strip("'\"").strip()
    if not text:
        return ""
    text = _one_root_slash(text.replace("/", "\\"))  # Mac/Linux: //home/x is /home/x, not a share
    if IS_WINDOWS:
        bash_drive = re.match(r"^\\(mnt\\|cygdrive\\)?([a-z])(\\.*)?$", text, re.I)
        if bash_drive and (bash_drive.group(1) or bash_drive.group(3) or bash):
            text = bash_drive.group(2) + ":" + (bash_drive.group(3) or "\\")
    if not (re.match(r"^[a-z]:", text, re.I) or (IS_WINDOWS and text.startswith("\\\\")) or (not IS_WINDOWS and text.startswith("\\"))):
        return ""
    text = ntpath.normpath(_long_path(text))
    text = re.sub(r"(\\\*(?:\.\*)?)+$", "", text)
    text = text.rstrip("\\").lower()
    # POSIX: "/" and "/*" are the whole disk. Stripped they would read as "no path at all".
    return text or ("\\" if not IS_WINDOWS else "")


def _path_tokens(segment: str, bash: bool, home_relative: bool = False) -> list[str]:
    """Absolute paths in a command. `home_relative`: also `.claude…` names, read against the home folder."""
    out: list[str] = []
    for source in (segment, re.sub(r"['\"]", " ", segment)):
        for match in _PATH_TOKEN.finditer(source):
            token = next(group for group in match.groups() if group is not None)
            path = _clean_path(token, bash)
            if not path and home_relative:
                path = _home_relative(token, bash)
            if path and path not in out:
                out.append(path)
    return out


def _split_unquoted(text: str, separators: tuple[str, ...]) -> list[str]:
    """Split on separators that are not inside quotes (longest separator first)."""
    out: list[str] = []
    current: list[str] = []
    quote = ""
    index = 0
    starts = {sep[0] for sep in separators}  # SA-27 cost: no separator test at every character
    while index < len(text):
        ch = text[index]
        if quote:
            if ch == quote:
                quote = ""
        elif ch in "'\"":
            quote = ch
        elif ch in starts:
            hit = next((sep for sep in separators if text.startswith(sep, index)), None)
            if hit:
                out.append("".join(current))
                current = []
                index += len(hit)
                continue
        current.append(ch)
        index += 1
    out.append("".join(current))
    return [part.strip() for part in out if part.strip()]


def _shell_statements(text: str) -> list[str]:
    return _split_unquoted(text, ("&&", "||", ";", "\n", "\r"))


def _pipeline(statement: str) -> list[str]:
    return _split_unquoted(statement, ("|",))


# ── Core folders: never deleted whole ────────────────────────────────────────

def _system_trees() -> list[str]:
    if not IS_WINDOWS:
        return [_norm(item) for item in (_LINUX_SYSTEM_DIRS if IS_LINUX else _MAC_SYSTEM_DIRS)]
    raw = [os.environ.get("SystemRoot", r"C:\Windows"), os.environ.get("ProgramFiles", r"C:\Program Files"),
           os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"), os.environ.get("ProgramW6432", "")]
    return [_norm(item) for item in raw if item]


def _temp_exempt(path: str, windir: str | None = None) -> bool:
    """Windows' own temp / update cache: cleaning it is ordinary housekeeping."""
    windir = _norm(os.environ.get("SystemRoot", r"C:\Windows")) if windir is None else windir
    return any(_inside(path, windir + sub) for sub in ("\\temp", "\\softwaredistribution\\download", "\\prefetch"))


def _names_root(pattern: str, roots: set[str] | None = None) -> bool:
    """A wildcard path that can name a core folder, or a folder that holds one: C:\\Win*, C:\\Us*, C:\\Users\\*\\Documents."""
    have = _parts(pattern)
    for root in _roots() if roots is None else roots:
        want = _parts(root)
        if len(have) <= len(want) and all(fnmatch.fnmatchcase(want[i], have[i]) for i in range(len(have))):
            return True
    return False


class _CoreFolders:
    """Is this path a core folder (never deleted whole)? The folders are worked out once per review.

    SA-27 cost: an `rm` with thousands of names asked for the core folders again for every name
    (about 0.5 ms each). Nothing is kept between reviews: the folders follow the environment.
    """

    def __init__(self) -> None:
        self._seen: dict[str, bool] = {}

    @functools.cached_property
    def roots(self) -> set[str]:
        return _roots()

    @functools.cached_property
    def trees(self) -> tuple[str, ...]:
        return (*_system_trees(), *_engine_dirs())

    @functools.cached_property
    def windir(self) -> str:
        return _norm(os.environ.get("SystemRoot", r"C:\Windows"))

    def __call__(self, path: str) -> bool:
        known = self._seen.get(path)
        if known is None:
            known = self._seen[path] = self._judge(path)
        return known

    def _judge(self, path: str) -> bool:
        if _WILDCARD.search(path):  # every folder the pattern can match counts
            if _names_root(path, self.roots):
                return True
            if _temp_exempt(path, self.windir):
                return False
            return any(_reaches(path, tree) for tree in self.trees)
        if _DRIVE_ROOT.fullmatch(path) or (not IS_WINDOWS and path in ("", "\\")):
            return True
        if any(_inside(root, path) for root in self.roots):  # the folder itself or one that holds it
            return True
        if _temp_exempt(path, self.windir):
            return False
        return any(_inside(path, tree) for tree in self.trees)


_FILTERED = re.compile(r"-filter\b|-include\b|-exclude\b|\bwhere(?:-object)?\b|\?\s*\{|[*?]", re.I)


# The working folder: a delete after `cd C:\Windows` is aimed at names inside that folder.
_CHDIR = re.compile(_AT_COMMAND + r"(cd|chdir|set-location|sl|push-location|pushd|pop-location|popd)(?![\w-])([^\n]*)", re.I)
_SWITCH_WITH_VALUE = frozenset({"-erroraction", "-ea", "-warningaction", "-wa", "-filter", "-include", "-exclude", "-stream", "-credential"})
_LISTING = re.compile(r"^\s*(?:get-childitem|gci|dir|ls)(?![\w-])", re.I)


def _arguments(text: str) -> list[str]:
    """A command's arguments as written (quotes removed); switches and a switch's value are left out."""
    out: list[str] = []
    skip = False
    for match in _PATH_TOKEN.finditer(text):
        token = next(group for group in match.groups() if group is not None)
        if skip:
            skip = False
        elif token.startswith("-"):
            skip = token.lower() in _SWITCH_WITH_VALUE
        else:
            out.append(token)
    return out


def _rooted(token: str) -> str:
    """Windows: `\\Windows` or `/Users` has no drive letter and is read on the current drive; taken as the system drive."""
    text = re.sub(r"^-[\w]+:", "", token.strip()).strip().strip("'\"").strip().replace("/", "\\")
    if not IS_WINDOWS or not text.startswith("\\") or text.startswith("\\\\"):
        return ""
    return _clean_path(os.environ.get("SystemDrive", "C:") + text, False)


def _in_folder(token: str, cwd: str, bash: bool) -> str:
    """An argument as a full path: absolute as written, rooted on the system drive, else a name inside `cwd` ("" = not known)."""
    path = _clean_path(token, bash) or _rooted(token)
    text = token.strip().strip("'\"").strip()
    if path or not cwd or not text or text[0] in "-/\\$@" or ":" in text:
        return path
    return _clean_path(cwd.rstrip("\\") + "\\" + text, False)


def _moved_to(statement: str, cwd: str, bash: bool) -> str:
    """The working folder after this statement (`cd C:\\Windows`, `Set-Location ..`, `pushd \\`); "" = not known."""
    match = _CHDIR.search(statement)
    if not match:
        return cwd
    if match.group(1).startswith("pop"):
        return ""
    args = [arg for arg in _arguments(match.group(2)) if arg.lower() != "/d"]
    return _in_folder(args[0], cwd, bash) if args else cwd


def _delete_forms(views: _Views) -> tuple[str, ...]:
    """The text the delete rules read: normalized, and again without cmd's carets (r^d /s /q C:\\Win^dows)."""
    return tuple(dict.fromkeys((views.norm, views.norm.replace("^", ""))))


def _wipes_a_root(command: str | _Views, start: str = "") -> bool:
    """Delete ka nishana koi poora bunyadi folder hai? ("Remove-Item C:\\Users\\me\\Desktop -Recurse")

    `start`: the shell's working folder before the command (SA-27: `rm -rf *` with no `cd` is read in it).
    """
    views = command if isinstance(command, _Views) else _views(command)
    start = _clean_path(start, False) if start else ""
    core = _CoreFolders()
    for text in _delete_forms(views):
        cwd = start
        for statement in _shell_statements(text):
            cwd = _moved_to(statement, cwd, views.bash)
            segments = _pipeline(statement)
            for index, segment in enumerate(segments):
                mirror = _MIRROR.search(segment)
                verb = _DELETE.search(segment)
                if not (verb or mirror or _GIT_CLEAN.search(segment)):
                    continue
                paths = _path_tokens(segment, views.bash)
                targets = paths[1:2] if mirror else paths
                if verb and verb.group(1):  # \Windows, and after `cd C:\`: Windows, *, .
                    targets = targets + [_in_folder(arg, cwd, views.bash) for arg in _arguments(segment[verb.end():])]
                for source in segments[:index]:  # Get-ChildItem C:\Users\me | Remove-Item
                    found = _path_tokens(source, views.bash) + [_rooted(arg) for arg in _arguments(source)]
                    if _FILTERED.search(source):
                        # A filtered listing deletes only some files, unless the wildcard is the folder's own name (C:\Win*).
                        if any(_WILDCARD.search(path) and _names_root(path, core.roots) for path in found):
                            return True
                        continue
                    targets = targets + found
                    if cwd and not any(found) and _LISTING.search(source):
                        targets.append(cwd)  # `cd C:\Windows; Get-ChildItem | Remove-Item`
                if any(core(target) for target in dict.fromkeys(targets) if target):
                    return True
    return False


# ── Writes that change Windows, Jarvis, or what runs at sign-in ──────────────

_PROFILE_FILE = re.compile(r"\\(?:windows)?powershell\\(?:[\w.]*_)?profile\.ps1$", re.I)
_STARTUP_DIR = re.compile(r"\\start menu\\programs\\startup(?:\\|$)", re.I)


# Linux / macOS: what runs by itself at sign-in or in every new terminal.
# Also: who may sign in over SSH (authorized_keys) and what runs then (~/.ssh/rc), the session's
# environment (environment.d), menu launchers (.desktop), and ~/.local/bin, which comes before
# /usr/bin in PATH (a `ls` there runs instead of the real one).
_POSIX_STARTUP = re.compile(
    r"\\\.config\\(?:autostart|systemd\\user|environment\.d|fish\\(?:conf\.d|functions))(?:\\|$)|\\library\\launchagents(?:\\|$)"
    r"|\\\.(?:bashrc|bash_profile|bash_login|bash_logout|bash_aliases|profile|zshrc|zprofile|zshenv|zlogin|xprofile|xinitrc|xsessionrc|pam_environment)$"
    r"|\\\.config\\fish\\config\.fish$|\\\.ssh\\(?:authorized_keys2?|rc|config)$"
    r"|\\\.local\\share\\applications(?:\\|$)|\\\.local\\bin(?:\\|$)",
    re.I,
)


def _write_protected(path: str) -> bool:
    if not path:
        return False
    if _STARTUP_DIR.search(path) or _PROFILE_FILE.search(path):
        return True
    if not IS_WINDOWS and _POSIX_STARTUP.search(path):
        return True
    if any(_inside(path, folder) for folder in _engine_dirs()):
        return True
    if _temp_exempt(path):
        return False
    return any(_inside(path, folder) for folder in _system_trees())


_WRITE_VERB = re.compile(
    _AT_COMMAND + r"(set-content|sc|add-content|ac|out-file|tee-object|tee|new-item|ni|md|mkdir|copy-item|copy|cp|cpi"
    r"|move-item|move|mv|mi|rename-item|ren|rni|xcopy|robocopy|expand-archive|mklink|ln|icacls|takeown)(?![\w-])"
    r"|\[(?:system\.)?io\.file\]::(write|append|copy|move|create|replace)\w*",
    re.I,
)
_COPY_VERBS = frozenset({"copy-item", "copy", "cp", "cpi", "move-item", "move", "mv", "mi", "xcopy", "robocopy", "expand-archive", "copy", "move"})
# `ln` and `cp -s` / `cp -l` make a link: both ends are checked, since a write through the link
# lands on its source (`ln -s ~/.bashrc /tmp/notes.txt`, then /tmp/notes.txt is written).
_LINK_COPY = re.compile(r"(?<!\S)(?:-(?!-)[a-z]*[sl][a-z]*|--symbolic-link|--link)(?!\S)", re.I)
_DESTINATION = re.compile(r"-destination(?:path)?\s*[:\s]\s*(\"[^\"]*\"|'[^']*'|[^\s,()|;]+)", re.I)
_REDIRECT = re.compile(r"(?<![<\w-])\d?>>?\s*(\"[^\"]*\"|'[^']*'|[^\s|;&()]+)")
# A redirect whose target is worked out in brackets: > ('C:\Windows\x.txt'), > $(Join-Path C:\Windows x.txt)
_REDIRECT_EXPR = re.compile(r"(?<![<\w-])\d?>>?\s*\$?\(")


def _bracketed(text: str, start: int) -> str:
    """The text from `start` (just after an opening bracket) up to its closing bracket, or to the end."""
    depth = 1
    for index in range(start, len(text)):
        if text[index] == "(":
            depth += 1
        elif text[index] == ")":
            depth -= 1
            if not depth:
                return text[start:index]
    return text[start:]


def _copy_source_is_path(args: str, bash: bool, home_relative: bool) -> bool:
    """Is the first argument of a copy / move (flags skipped) a path `_path_tokens` would list?"""
    for match in _PATH_TOKEN.finditer(args):
        token = next(group for group in match.groups() if group is not None)
        if token.startswith("-") or (not bash and re.fullmatch(r"/[a-z0-9]+(?::\S*)?", token, re.I)):
            continue  # -Recurse, -Force, xcopy /y
        return bool(_clean_path(token, bash) or (home_relative and _home_relative(token, bash)))
    return True


def _writes_protected(views: _Views, check=None) -> bool:
    """Does a write in this command land where `check` says no? Default: Windows, Jarvis, sign-in places.

    With `check=_claude_config`, names relative to the working folder (`.claude\\x`) count too.
    """
    claude = check is _claude_config
    check = check or _write_protected
    for statement in _shell_statements(views.norm):
        for segment in _pipeline(statement):
            for match in _REDIRECT.finditer(segment):
                target = match.group(1)
                if not claude and "$profile" in target:
                    return True
                if check(_clean_path(target, views.bash) or _rooted(target) or (_home_relative(target, views.bash) if claude else "")):
                    return True
            for match in _REDIRECT_EXPR.finditer(segment):
                inner = _bracketed(segment, match.end())
                if not claude and "$profile" in inner:
                    return True
                if any(check(path) for path in _path_tokens(inner, views.bash, claude)):
                    return True
            verb = _WRITE_VERB.search(segment)
            if not verb:
                continue
            if not claude and "$profile" in segment:
                return True
            name = (verb.group(1) or verb.group(2) or "").lower()
            destination = _DESTINATION.search(segment)
            if destination:
                found = destination.group(1)
                targets = [_clean_path(found, views.bash) or (_home_relative(found, views.bash) if claude else "")]
            elif name in _COPY_VERBS or name in ("copy", "move"):
                targets = _path_tokens(segment, views.bash, claude)
                # The first path is the source, unless the source is relative ("cp /tmp/x C:\…", "copy x.ps1 C:\…").
                # A link copy (`cp -s`) keeps its source: writes through the link land there.
                linked = views.bash and name == "cp" and _LINK_COPY.search(segment[verb.end():])
                if not linked and _copy_source_is_path(segment[verb.end():], views.bash, claude):
                    targets = targets[1:]
            else:
                targets = _path_tokens(segment, views.bash, claude)
            if any(check(target) for target in targets):
                return True
    return False


# ── Claude Code's own settings (~\.claude, ~\.claude.json): never written by the brain ──
#
# Security review E-15: settings.json (hooks), hooks\, skills\, commands\, agents\ and
# scheduled_tasks.json there make code or prompts run later, so an injected brain could
# plant itself. The SDK's own CronCreate writes scheduled_tasks.json itself (not through
# Write or the shell), so reminders keep working. Reading stays allowed (secrets such as
# .credentials.json are covered by the secret list). The app's skills live under
# Documents\Jarvis Data\skills and its plugin folder under the app data (".claude-plugin",
# not ".claude"), so saving a skill through the app is not affected.

# A name relative to the shell's working folder (the user's home): ".claude\settings.json",
# ".\.claude", "./.claude.json".
_RELATIVE_CLAUDE = re.compile(r"^(?:\.[\\/])*\.claude(?:\.json)?(?=[\\/]|$)", re.I)


def _claude_config(path: str) -> bool:
    if not path:
        return False
    home = _norm(os.path.expanduser("~"))
    if not home:
        return False
    return _inside(path, home + "\\.claude") or path == home + "\\.claude.json"


def _deletes_claude_config(views: _Views, memory_dir: str = "") -> bool:
    """A delete or emptying (Remove-Item, Clear-Content, rd …) aimed at Claude Code's settings folder or a file in it.

    Removing settings.json drops its hooks and permission rules just as a rewrite would. A bare
    `.claude` is read against the home folder, like the write rule, unless a `cd` says otherwise.
    """
    keep = _clean_path(memory_dir, False) if memory_dir else ""
    for text in _delete_forms(views):
        cwd = ""
        for statement in _shell_statements(text):
            cwd = _moved_to(statement, cwd, views.bash)
            segments = _pipeline(statement)
            for index, segment in enumerate(segments):
                verb = _DELETE.search(segment)
                if not verb:
                    continue
                targets = [path for part in segments[: index + 1] for path in _path_tokens(part, views.bash, not cwd)]
                if cwd and verb.group(1):
                    targets += [_in_folder(arg, cwd, views.bash) for arg in _arguments(segment[verb.end():])]
                if any(_claude_config(path) and not (keep and _inside(path, keep)) for path in targets):
                    return True
    return False


def _home_relative(token: str, bash: bool) -> str:
    """`.claude\\settings.json` (relative to the shell's working folder, the user's home) as a full path; else ''."""
    text = re.sub(r"^-[\w]+:", "", token.strip()).strip().strip("'\"").strip()
    if not _RELATIVE_CLAUDE.match(text):
        return ""
    return _clean_path(os.path.join(os.path.expanduser("~"), text), bash)


# ── Secrets: one list for the file tools AND shell commands ──────────────────

# Names that are secret wherever they appear in a path (a file read or copied by any means).
_SECRET_PATH_ONLY = (  # must follow a path separator: "\Login Data", "\Cookies"
    r"login data(?:-journal| for account)?", r"web data(?:-journal)?", r"local state", r"cookies(?:-journal|\.sqlite)?",
    r"logins\.json", r"key[34]\.db", r"signons\.sqlite", r"wallet\.dat",
)
_SECRET_ANYWHERE = (
    # SA-22: any file in .ssh is a key whatever its name (work_key, github), except the public and listing files.
    r"\.ssh\\(?!(?:known_hosts(?:\.old)?|config|authorized_keys2?)(?=$|[\\\s'\"`),;|>:*?\]]))[^\\\s'\"`,;|)*?:]+(?<!\.pub)",
    r"id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?", r"\.git-credentials", r"[._]netrc",
    r"\.docker\\config\.json", r"gh\\hosts\.yml", r"\.credentials\.json", r"\.aws\\credentials", r"voice_beta\.json",
    r"(?:secret|groq|openai|openrouter|gemini|undo)_key\.json", r"jarvis(?: ai)?\\(?:auth|account|google_oauth|phone-cert)\.json",
    r"system32\\config\\(?:sam|system|security)", r"[^\\\s'\"`,;|()]*\.kdbx",
)
# Generic names: secret as files, but in a shell only when something reads / copies them.
_SECRET_READ_ONLY = (
    r"\.env(?:\.(?!example\b|sample\b|template\b|dist\b|defaults?\b)[\w.-]+)?", r"credentials(?:\.json)?",
    # SA-22: private keys under other names (server.key, release.keystore, AuthKey.p8), as tasks/guard.py does.
    # (`$entry.Key` is a PowerShell property, not a file.)
    r"\.npmrc", r"\.pypirc", r"\.kube\\config", r"[^\\\s'\"`,;|()]*\.(?:pem|pfx|p12|ppk)",
    r"(?!\$)[^\\\s'\"`,;|()]*\.(?:key|jks|keystore|p8)",
)
_SECRET_FILE = re.compile(
    r"\\(?:" + "|".join((*_SECRET_PATH_ONLY, *_SECRET_ANYWHERE, *_SECRET_READ_ONLY)) + r")$",
    re.I,
)
_END = r"(?=$|[\s'\"`),;|>:*?\]])"
_SECRET_IN_SHELL = re.compile(
    r"\\(?:" + "|".join(_SECRET_PATH_ONLY) + r")" + _END
    + r"|(?:^|(?<=[\\\s'\"(=,:;|>]))(?:" + "|".join(_SECRET_ANYWHERE) + r")" + _END,
    re.I | re.M,
)
_SECRET_IF_READ = re.compile(
    r"(?:^|(?<=[\\\s'\"(=,:;|>]))(?:" + "|".join(_SECRET_READ_ONLY) + r")" + _END
    + r"|\\\.ssh(?=$|[\s'\"`),;|]|\\\*|\\\?)"  # the whole .ssh folder (Get-ChildItem ~\.ssh | Get-Content)
    + r"|\\\.(?:aws|gnupg|azure)(?=$|[\s'\"`),;|]|\\\*)",
    re.I | re.M,
)
_READER = re.compile(
    r"\b(?:get-content|gc|type|cat|more|less|head|tail|select-string|sls|findstr|grep|rg|copy-item|copy|cp|cpi|move-item|"
    r"move|mv|mi|format-hex|fhx|import-csv|import-clixml|xcopy|robocopy|compress-archive|tar|7z|notepad|code|start|"
    r"invoke-item|ii|scp|curl|iwr|irm|invoke-webrequest|invoke-restmethod|base64|certutil|strings|od|xxd|nl|awk|sed|"
    r"sort|ln|get-filehash|readalltext|readallbytes|readalllines|openread|openText|streamreader|send-mailmessage|out-printer|"
    # SA-22: reads written inside an interpreter one-liner (python -c, node -e, ruby -e, php -r).
    r"open|read_text|read_bytes|readfile|readfilesync|createreadstream|file_get_contents|slurp|load_dotenv|dotenv_values)\b",
    re.I,
)
_SECRET_NAMES = (
    "login data", "cookies", "web data", "local state", "logins.json", "key4.db", "key3.db", "cookies.sqlite",
    "wallet.dat", "id_rsa", "id_ed25519", "id_ecdsa", "id_dsa", ".env", ".env.local", ".env.production",
    ".git-credentials", ".netrc", "_netrc", ".npmrc", ".pypirc", "voice_beta.json", "secret_key.json", "openai_key.json",
    "groq_key.json", "openrouter_key.json", "gemini_key.json", ".credentials.json", "credentials", "credentials.json",
    "undo_key.json",
)


def _wildcard_secret(name: str) -> bool:
    """A wildcard name that reaches a secret file: `Login*`, `Cook*`, `.env*`, `id_*` (not `*` or `*.txt`)."""
    name = name.strip().strip("'\"").lower()
    first = re.search(r"[*?\[]", name)
    if not first:
        return False
    if first.start() >= 2:
        return any(fnmatch.fnmatchcase(secret, name) for secret in _SECRET_NAMES)
    # SA-22: a leading wildcard (`*ookies`, `*_rsa`, `?ogin data`, `*.env`) counts when the letters written
    # are more than half of the secret name it reaches; `*`, `*.txt`, `*.json`, `*log*` and `*data*` do not.
    literal = len(re.sub(r"[*?]|\[[^\]]*\]", "", name))
    return literal >= 3 and any(
        fnmatch.fnmatchcase(secret, name) and literal * 2 > len(secret) for secret in _SECRET_NAMES
    )


# SA-22: after `cd` into a browser profile or a key folder, a name alone is the secret file
# (`cd …\Chrome\User Data\Default; Copy-Item 'Login Data' x`), and `*` is every secret in it.
_SECRET_ALWAYS = re.compile(r"\\(?:" + "|".join((*_SECRET_PATH_ONLY, *_SECRET_ANYWHERE)) + r")$", re.I)
_SECRET_DIR = re.compile(
    r"\\\.(?:ssh|gnupg|aws|azure)$|\\user data(?:\\[^\\]+)?$|\\firefox\\profiles\\[^\\]+$|\\library\\keychains$", re.I
)


def _relative_secret(views: _Views, cwd: str = "") -> bool:
    """A secret named relative to a folder the command moved to (`cwd`: the shell's starting folder)."""
    for text in _delete_forms(views):
        here, moved = cwd, False
        for statement in _shell_statements(text):
            if _CHDIR.search(statement):
                here, moved = _moved_to(statement, here, views.bash), True
                continue
            if not (here and moved):
                continue
            reads = bool(_READER.search(statement))
            for segment in _pipeline(statement):
                for arg in _arguments(segment):
                    path = _in_folder(arg, here, views.bash)
                    if not path:
                        continue
                    if _SECRET_ALWAYS.search(path) or (reads and _is_secret_file(path)):
                        return True
                    if reads and not re.sub(r"[*?.]", "", arg) and _SECRET_DIR.search(path):
                        return True
    return False


def _shell_secret(views: _Views, cwd: str = "") -> bool:
    if _relative_secret(views, cwd):
        return True
    for view in views.slashed:
        if _SECRET_IN_SHELL.search(view):
            return True
        if not _READER.search(view):
            continue
        if _SECRET_IF_READ.search(view):
            return True
        for match in _PATH_TOKEN.finditer(view):
            token = next(group for group in match.groups() if group is not None)
            if _wildcard_secret(token.rstrip("\\").rsplit("\\", 1)[-1]):
                return True
    return False


# ── Apni yaadash: mitana bhi bina poochhe ────────────────────────────────────
#
# Claude Code apni memory ke notes khud likhta, badalta aur mitata hai — kisi se
# poochhe baghair. Yaadash ke folder mein likhai (review_file) pehle se bina
# poochhe thi; yahan mitana bhi. Shart: command SIRF mitane ka ho, har nishana
# poore raaste se likha ho (ya `$src = '…'` jaise saade naam se) aur folder ke
# andar ho. Poori yaadash ka folder, ya chhupi cheezein (muntaqli ka backup /
# nishan) KABHI nahi (backup mitana "kabhi nahi" fehrist mein hai).
#
# Claude Code (CLI) ka APNA pehra lambi script (mitana + fehrist badalna + baqi
# kaam ek saath, loop, Join-Path) mein raasta nahi parh pata aur "system path"
# keh kar rok deta hai — bypass mode mein bhi (lab, 30 Oct 2026, CLI 2.1.294,
# Khushbo ke asal commands). Chhota, alag delete command hamesha chalta hai. Is
# liye aisi shakl par yahan "redo": model ko foran sahi shakl batao — na user se
# ijazat, na CLI ki rukawat.

_DELETE_CMDLETS = frozenset({"remove-item", "rm", "ri", "del", "erase", "rd", "rmdir"})
_DELETE_FLAGS = frozenset({"-literalpath", "-lp", "-path", "-force", "-recurse", "-r", "-confirm:$false"})
_VALUE_FLAGS = frozenset({"-erroraction", "-ea"})
_ASSIGN = re.compile(r"^\$(\w+)\s*=\s*(\"[^\"]*\"|'[^']*')$")
_VAR = re.compile(r"\$\{(\w+)\}|\$(\w+(?::\w+)?)")
_ARG = re.compile(r"\"[^\"]*\"|'[^']*'|[^\s,]+")
_WILDCARD = re.compile(r"[*?\[]")


def _statements(text: str) -> list[str]:
    """Command ke jumle: nayi line ya `;` par (quote ke andar wale `;` nahi). Khali / comment chhoot jate hain."""
    out: list[str] = []
    current: list[str] = []
    quote = ""
    for ch in text:
        if quote:
            if ch == quote:
                quote = ""
        elif ch in "'\"":
            quote = ch
        elif ch in ";\n\r":
            out.append("".join(current))
            current = []
            continue
        current.append(ch)
    out.append("".join(current))
    return [s.strip() for s in out if s.strip() and not s.strip().startswith("#")]


def _resolve(token: str, values: Mapping[str, str]) -> str | None:
    """Ek argument ka asal matn. `'…'` jaisa ka taisa; `"…"` / khula: jaane pehchane `$naam` bhar kar. Na bhar sake = None."""
    if token.startswith("'"):
        return token[1:-1]
    body = token[1:-1] if token.startswith('"') else token
    missing = False

    def fill(match: re.Match[str]) -> str:
        nonlocal missing
        name = (match.group(1) or match.group(2)).lower()
        if name in values:
            return values[name]
        missing = True
        return match.group(0)

    filled = _VAR.sub(fill, body)
    return None if missing else filled


def _delete_targets(args: str, values: Mapping[str, str]) -> list[str] | None:
    """`Remove-Item` ke nishane. None = koi nishana ya flag aisa jo parha nahi ja sakta."""
    tokens = _ARG.findall(args)
    targets: list[str] = []
    skip = False
    for token in tokens:
        if skip:
            skip = False
            continue
        low = token.lower()
        if low in _DELETE_FLAGS:
            continue
        if low in _VALUE_FLAGS:
            skip = True
            continue
        if low.startswith("-"):
            return None
        # `(Join-Path …)` / `(Get-Item …)`: chalne par hi pata chalta hai kya mitega.
        if not token.startswith(("'", '"')) and ("(" in token or ")" in token):
            return None
        value = _resolve(token, values)
        if value is None or _WILDCARD.search(value):
            return None
        targets.append(value)
    return targets or None


# Poori yaadash ya us ka backup / muntaqli ka nishan: kabhi nahi.
MEMORY_BACKUP = "it would delete Jarvis's whole memory folder or its backup"


def _memory_redo(memory_dir: str) -> Verdict:
    example = ",".join(f"'{os.path.join(memory_dir, name)}'" for name in ("old-note.md", "other-note.md"))
    return Verdict("redo", (
        "this delete is in Jarvis's memory folder, but in a shape that cannot be checked — and Claude Code itself "
        "blocks long delete scripts as a \"system path\". Run the delete again as its own short command that names "
        f"every file by its full path, for example: Remove-Item -LiteralPath {example} -Force — no loops, Join-Path, "
        "wildcards or other steps in it. Write or change notes and MEMORY.md with the Write and Edit tools. Deleting "
        "memory files needs no permission from them, so do not ask."
    ))


def review_memory_delete(command: str, memory_dir: str) -> Verdict | None:
    """Yaadash ke folder mein mitana. ALLOW = bina poochhe; redo = shakl badlo; None = ye yaadash ka mitana nahi (aam qaida)."""
    text = str(command or "")
    if not memory_dir or not _DELETE.search(text):
        return None
    root = _norm(os.path.abspath(memory_dir))
    if root not in _expand_env(text.replace("/", "\\").lower()):
        return None
    values: dict[str, str] = {}
    targets: list[str] = []
    readable = True
    for statement in _statements(text):
        assign = _ASSIGN.match(statement)
        if assign:
            value = _resolve(assign.group(2), values)
            if value is None:
                readable = False
            else:
                values[assign.group(1).lower()] = value
            continue
        words = statement.split(None, 1)
        if words[0].lower() not in _DELETE_CMDLETS:
            readable = False
            continue
        found = _delete_targets(words[1] if len(words) > 1 else "", values)
        if found is None:
            readable = False
        else:
            targets.extend(found)
    for target in targets:
        # `..` pehle hal: "yaadash\..\x.md" asal mein yaadash se bahar hai (chhupi cheez nahi).
        path = _norm(os.path.normpath(target))
        if not os.path.isabs(target) or not _inside(path, root):
            return None
        if path == root or any(part.startswith(".") for part in path[len(root):].split("\\") if part):
            return _deny(MEMORY_BACKUP)
    if not readable or not targets:
        return _memory_redo(memory_dir)
    return ALLOW


# Plan A4: the user's own "never run" phrases (the app's Settings > Safety), set with each session's config.
_USER_BLOCKED: tuple[str, ...] = ()


def set_user_blocked(phrases: Any) -> None:
    global _USER_BLOCKED
    _USER_BLOCKED = tuple(" ".join(str(p).lower().split()) for p in (phrases or []) if str(p).strip())


def _user_blocked(views: Any) -> str:
    for view in (views.raw, views.norm, views.bare):
        folded = " ".join(str(view).lower().split())
        for phrase in _USER_BLOCKED:
            if phrase and phrase in folded:
                return phrase
    return ""


# SA-27: a line ending in `\` (Bash) or `^` (cmd) goes on to the next line: `rm -rf ~/Doc\` + `uments`.
_CONTINUED_LINE = re.compile(r"[\\^]\r?\n")


def review_powershell(command: str, memory_dir: str = "", bash: bool = False, cwd: str = "") -> Verdict:
    """Shell command (PowerShell, or Bash with `bash=True`): checked in its original and normalized forms.

    `cwd`: the folder the shell starts in (the brain's working folder), so `rm -rf *` is read there.
    A command with continued lines is checked again with them joined; either refusal counts.
    """
    text = str(command or "")
    verdict = _review_shell(text, memory_dir, bash, cwd)
    joined = _CONTINUED_LINE.sub("", text)
    if verdict.action != "deny" and joined != text:
        again = _review_shell(joined, memory_dir, bash, cwd)
        if again.action == "deny":
            return again
    if verdict.action != "deny" and joined.count("$'") > _ANSI_C_MAX_READINGS and (bash or _BASH_CONTEXT.search(joined)):
        # Keys-gate review: only the first places a $' could start are read, so decoys in front hid the real one.
        return _deny(ANSI_C_COUNT_WHY)
    if verdict.action != "deny":
        # The command as Bash reads it: its $'...' strings (FREEFALL_AUDIT F4: freefall's decoy inputs showed
        # r$'\0;'m -rf / and curl x | $'\x73'h getting past every rule), its $"..." strings and the quotes or
        # backslashes inside a command's name (keys-gate review: $"rm", r"m", r\m). Either refusal counts.
        for reading in _bash_readings(joined):
            again = _review_shell(reading, memory_dir, bash, cwd)
            if again.action == "deny":
                return again
    return verdict


ANSI_C_COUNT_WHY = ("it writes its words in more Bash $'...' strings than Jarvis reads, so a command could be hidden "
                    "in it; use fewer of them")
# Bash reads $"..." (a locale string) as "...", and joins the quoted or backslashed pieces of a word into one
# name: r"m", r'm', "rm", \rm and r\m all run rm; s\h runs sh; /bin/rm is rm.
_COMMAND_WORD_ANY_CASE = re.compile(_BASH_COMMAND_WORD.pattern, re.I)
# The word after a wrapper (sudo r"m"), found without taking the word, so sudo sudo r"m" reaches it too.
_WRAPPED_WORD = re.compile(
    r"(?:\b(?:sudo|doas|pkexec|nohup|time|nice|ionice|exec|command|builtin|stdbuf|setsid|xargs)\s+(?:-\S+\s+)*"
    r"|\benv\s+(?:-\S+\s+|\w+=\S*\s+)*)(?=([^\s;&|()<>]+))", re.I)
_NAME_PIECES = re.compile(r"""['"]|\\(?=[a-z0-9_./-])""", re.I)
_PLAIN_NAME = re.compile(r"[\w./+-]+")
_BIN_DIR = re.compile(r"^(?:/usr)?(?:/local)?/s?bin/(?=[a-z])", re.I)
# A name that is one whole quoted string ("rm", 'rm') is read by the rules as it is; joining it would also turn a
# quoted argument after a ( into a command (python -c "print('rm')").
_WHOLE_QUOTED = re.compile(r"""(['"])[^'"]*\1""")


def _joined_names(text: str) -> str:
    """`text` with $"..." read as "..." and each command name's quotes, backslashes and bin folder taken out, as
    Bash runs it. A name that is not plain once they are out (a path with a drive, a variable) is left as written.
    Only ever an extra reading: the text as written is checked too."""
    if not re.search(r"""['"\\/]""", text):
        return text
    text = text.replace('$"', '"')
    spans = {m.start(2): m.end(2) for m in _COMMAND_WORD_ANY_CASE.finditer(text)}
    spans.update({m.start(1): m.end(1) for m in _WRAPPED_WORD.finditer(text)})
    out: list[str] = []
    last = 0
    for start in sorted(spans):
        if start < last:
            continue
        end = spans[start]
        word = text[start:end]
        plain = _BIN_DIR.sub("", _NAME_PIECES.sub("", word))
        keep = _WHOLE_QUOTED.fullmatch(word) or not _PLAIN_NAME.fullmatch(plain)
        out += [text[last:start], word if keep else plain]
        last = end
    out.append(text[last:])
    return "".join(out)


def _bash_readings(text: str) -> list[str]:
    """The other ways Bash may read `text`: names joined, and each $'...' reading (with its names joined too)."""
    out = [_joined_names(text)]
    if "$'" in text:
        for reading in _ansi_c_readings(text):
            out += [reading, _joined_names(reading)]
    return [r for r in dict.fromkeys(out) if r != text]


# Bash's ANSI-C quoting, $'...': the escapes it turns into characters. A NUL (\0, \x00, \u0, \c@ …) ends
# the string there, as in Bash. One linear scan per reading.
_ANSI_C_SIMPLE = {"a": "\a", "b": "\b", "e": "\x1b", "E": "\x1b", "f": "\f", "n": "\n", "r": "\r", "t": "\t", "v": "\v",
                  "\\": "\\", "'": "'", '"': '"', "?": "?"}
_ANSI_C_DIGITS = {"x": ("0123456789abcdefABCDEF", 2, 16), "u": ("0123456789abcdefABCDEF", 4, 16),
                  "U": ("0123456789abcdefABCDEF", 8, 16)}
# At most this many readings (each is a whole review: the cost grows with it). Typed text with more
# $'...' strings than this is refused outright (review_typed), and so is a command that runs Bash.
_ANSI_C_MAX_READINGS = 8


def _ansi_c_body(text: str, start: int) -> tuple[str, int]:
    """The $'...' string whose body starts at `start` -> (its characters, the index after its closing quote)."""
    out: list[str] = []
    cut = False
    i, n = start, len(text)
    while i < n and text[i] != "'":
        ch = text[i]
        if ch != "\\" or i + 1 >= n:
            if not cut:
                out.append(ch)
            i += 1
            continue
        nxt = text[i + 1]
        value: int | None = None
        if nxt in _ANSI_C_SIMPLE:
            piece, i = _ANSI_C_SIMPLE[nxt], i + 2
        elif nxt in "01234567":
            j = i + 1
            while j < n and j < i + 4 and text[j] in "01234567":
                j += 1
            value, i, piece = int(text[i + 1:j], 8) & 0xFF, j, ""
        elif nxt in _ANSI_C_DIGITS:
            digits, most, base = _ANSI_C_DIGITS[nxt]
            j = i + 2
            while j < n and j < i + 2 + most and text[j] in digits:
                j += 1
            if j == i + 2:
                piece, i = "\\" + nxt, i + 2   # \x with no digit stays as written
            else:
                value, i, piece = int(text[i + 2:j], base), j, ""
        elif nxt == "c" and i + 2 < n:
            value, i, piece = ord(text[i + 2]) & 0x1F, i + 3, ""
        else:
            piece, i = "\\" + nxt, i + 2
        if value is not None:
            if value == 0:
                cut = True
            elif value < 0x110000 and not 0xD800 <= value <= 0xDFFF:
                piece = chr(value)
        if not cut:
            out.append(piece)
    return "".join(out), min(i + 1, n)


def _ansi_c_readings(text: str) -> list[str]:
    """The text with its $'...' strings read as Bash reads them. A quote earlier on the line can hide where a
    real one starts ('a$' "$(...)"), so there is one reading per place a $' could start (at most 8), each
    reading every $'...' from there on."""
    starts = [m.start() for m in re.finditer(r"\$'", text)][:_ANSI_C_MAX_READINGS]
    readings = (_read_from(text, first) for first in starts)
    return [r for r in dict.fromkeys(readings) if r != text]


def _read_from(text: str, first: int) -> str:
    """`text` with every $'...' from index `first` on replaced by its characters."""
    out = [text[:first]]
    i = first
    while True:
        at = text.find("$'", i)
        if at < 0:
            out.append(text[i:])
            return "".join(out)
        out.append(text[i:at])
        body, i = _ansi_c_body(text, at + 2)
        out.append(body)


# ── The engine's own door (People, review finding voice-13) ───────────────────
#
# server.py takes the engine token out of os.environ at start, so no child process inherits it.
# On Linux /proc/<pid>/environ still shows the environment a process was STARTED with, to any
# process of the same user, and with the token a command could call the engine's own routes
# (switch the People rules off, answer an approval). So no command reads a process's start-up
# environment, and no command calls the engine's own local port or its control routes. The
# token itself still travels in the environment: a pipe on stdin was left out on purpose
# (agent manager: a piped stdin and DLL loading hung the engine on Windows before).
# BEST-EFFORT ONLY: these rules read the text of a command, so a port built from arithmetic, an
# address in an unusual spelling or a path pieced together from variables gets past them. They add
# friction; the barrier is the token, taken out of os.environ before any child process starts.
ENGINE_SELF_WHY = "it reads another program's start-up environment or calls Jarvis's own engine; commands never do that"
_ENGINE_PORT = 0  # server.py sets it once the engine's socket is open (set_engine_port)
# /proc/<pid>/environ, /proc/self/environ, /proc/*/env*, /proc/1/* ...
_PROC_ENVIRON = re.compile(r"[\\/]proc[\\/]+[^\s\\/;|&'\"]+[\\/]+(?:environ\b|[*?\[]|e[a-z]{0,5}[*?\[])", re.I)
_PROC_WORD = re.compile(r"[\\/]proc\b", re.I)
_ENGINE_ROUTES = re.compile(r"/beta/(?:identity|approve|speaker)(?![\w-])", re.I)
_LOOPBACK = r"(?<![\w.-])(?:localhost|127(?:\.\d{1,3}){0,3}|\[?::ffff:(?:127(?:\.\d{1,3}){0,3}|7f[0-9a-f]{2}:[0-9a-f]{1,4})\]?|\[?::1\]?|\[?(?:0{0,4}:){2,7}0{0,3}1\]?|0\.0\.0\.0|0x7f[0-9a-f.]*|2130706433|0)"


def set_engine_port(port: int) -> None:
    """server.py: the engine's own port, so a command that calls it is refused."""
    global _ENGINE_PORT
    _ENGINE_PORT = port if isinstance(port, int) and 0 < port < 65536 else 0


def _reads_start_environment(view: str) -> bool:
    """A read of /proc/<pid>/environ (or a glob that takes it in, or `cd /proc/1; cat environ`)."""
    return bool(_PROC_ENVIRON.search(view)) or ("environ" in view and bool(_PROC_WORD.search(view)))


def _calls_engine(view: str) -> bool:
    """The engine's own control routes, or anything on the loopback address at the engine's port."""
    if _ENGINE_ROUTES.search(view):
        return True
    port = _ENGINE_PORT
    if not port:
        return False
    hosts = _LOOPBACK
    name = os.environ.get("COMPUTERNAME", "").strip().lower()
    if name:
        hosts = r"(?:" + _LOOPBACK + r"|(?<![\w.-])" + re.escape(name) + r")"
    return re.search(hosts + r"\s*:\s*0*" + str(port) + r"(?!\d)", view, re.I) is not None


def _review_shell(text: str, memory_dir: str, bash: bool, cwd: str) -> Verdict:
    start = _clean_path(cwd, False) if cwd else ""
    views = _views(text, bash)
    for pattern, why in _NEVER:
        if any(pattern.search(view) for view in views.all):
            return _deny(why)
    if any(_reads_start_environment(view) or _calls_engine(view) for view in views.all):
        return _deny(ENGINE_SELF_WHY)
    blocked = _user_blocked(views)
    if blocked:
        return _deny(f'the user blocked commands that contain "{blocked}" (Settings > Safety)')
    if views.bash and any(_BASH_SECRET_ENV.search(view) for view in (views.raw, views.bare)):
        return _deny("it reads API keys or tokens from the environment")
    if any(_downloads_and_runs(view) for view in (views.norm, views.bare)):
        return _deny(_RUNS_DOWNLOADED)
    if _shell_secret(views, start):
        return _deny(SECRET_SHELL_WHY)
    if _wipes_a_root(views, start):
        return _deny(CORE_FOLDER_WHY)
    if _writes_protected(views):
        return _deny(PROTECTED_WRITE_WHY)
    if _writes_protected(views, _claude_config) or _deletes_claude_config(views, memory_dir):
        return _deny(CLAUDE_CONFIG_WHY)
    if _touches_jarvis_data(views, memory_dir):
        return _deny(JARVIS_DATA_WHY)
    memory = review_memory_delete(text, memory_dir)
    if memory is not None:
        return memory
    return ALLOW


# ── Jarvis's own data folder: never opened by a command (SA-04, owner 9 Dec 2026) ──
#
# The app's profile (%APPDATA%\Jarvis, and the pre-rename %APPDATA%\axe) holds chats,
# saved keys, connector secrets, mail / calendar settings and the security log. A shell
# command never reads, copies, changes or deletes anything there. One exception: the
# brain's own memory folder (`memory_dir`, %APPDATA%\Jarvis\Memory\<account>), whose
# notes it manages itself (review_memory_delete); the rest of Memory stays closed.
# Best-effort like the rest of this file: a recursive listing of all of %APPDATA% or a
# path built at run time is not seen (docs/SECURITY_AUDIT.md SA-04).

JARVIS_DATA_WHY = "that is Jarvis's own data folder (chats, saved keys, settings); commands never open it"
# Files only Jarvis has, matched by name wherever they appear (a relative path after `cd`).
_JARVIS_DATA_NAMES = re.compile(
    r"(?:^|(?<=[\\\s'\"(=,:;|>]))(?:chats\.json|connectors-secrets\.json|chrome-control-secret\.json|mail-calendar\.json"
    r"|home-assistant\.json|voice-beta\.log|axe-main\.log)" + _END,
    re.I | re.M,
)


def jarvis_data_roots() -> list[str]:
    """The app's profile folders, as comparable paths (lower case, backslashes)."""
    raw: list[str] = []
    appdata = os.environ.get("APPDATA", "").strip()
    if appdata:
        raw += [os.path.join(appdata, "Jarvis"), os.path.join(appdata, "axe")]
    home = os.environ.get("JARVIS_VOICE_AGENT_HOME", "").strip()
    if home and os.path.basename(home.rstrip("\\/")).lower() == "voice-beta-agent":
        # The engine's home is <userData>\voice-beta-agent: its parent is the profile (dev builds too).
        raw.append(os.path.dirname(home.rstrip("\\/")))
    out: list[str] = []
    for item in raw:
        path = _clean_path(item, False)
        if path and path not in out:
            out.append(path)
    return out


def _parts(path: str) -> list[str]:
    return [part for part in path.split("\\") if part]


def _reaches(path: str, root: str) -> bool:
    """`path` is `root`, inside it, or a wildcard that names it (`%APPDATA%\\jar*\\chats.json`)."""
    have, want = _parts(path), _parts(root)
    if len(have) >= len(want):
        return all(fnmatch.fnmatchcase(want[i], have[i]) for i in range(len(want)))
    last = have[-1] if have else ""
    # A shorter path reaches the folder only through a wildcard that is not a bare "*".
    return (
        bool(have) and bool(re.search(r"[*?\[]", last)) and last.strip("*") != ""
        and all(fnmatch.fnmatchcase(want[i], have[i]) for i in range(len(have)))
    )


# QA-SEC-04: a recursive copy, archive or mirror of a folder that HOLDS the profile (`robocopy $env:APPDATA
# C:\t /S`, `Copy-Item $env:APPDATA C:\t -Recurse`, `tar -cf a.tar -C $env:APPDATA .`) carries the profile
# out to a place the rule above does not know. Views are lower case with "/" turned into "\" (robocopy's /S is \s).
_BULK_COPY = re.compile(
    r"^\s*(?:&\s*)?['\"]?(?:[^\s'\"]*\\)?(?P<cmd>robocopy|xcopy|copy-item|cpi|copy|cp|rsync|tar|bsdtar|7z|7za|7zr|zip"
    r"|compress-archive|ditto)(?:\.exe)?['\"]?(?=\s|$)(?P<rest>.*)$",
    re.S,
)
# Which of them copy a folder's insides only when asked to (robocopy /S /E /MIR, Copy-Item -Recurse, cp -r ...).
_BULK_RECURSIVE = {
    "robocopy": re.compile(r"(?:^|\s)\\(?:s|e|mir)(?=\s|$)"),
    "xcopy": re.compile(r"(?:^|\s)\\(?:s|e)(?=\s|$)"),
    "copy-item": re.compile(r"(?:^|\s)-r(?:e(?:c(?:u(?:r(?:se?)?)?)?)?)?(?=\s|:|$)"),
    "cp": re.compile(r"(?:^|\s)(?:-[a-z]*[ra][a-z]*|--recursive|--archive)(?=\s|$)"),
    "rsync": re.compile(r"(?:^|\s)(?:-[a-z]*[ra][a-z]*|--recursive|--archive)(?=\s|$)"),
    "zip": re.compile(r"(?:^|\s)-[a-z]*r[a-z]*(?=\s|$)"),
    "7z": re.compile(r"^\s*(?:a|u)(?=\s)"),
}
for _alias, _same in (("cpi", "copy-item"), ("copy", "copy-item"), ("7za", "7z"), ("7zr", "7z")):
    _BULK_RECURSIVE[_alias] = _BULK_RECURSIVE[_same]
# The named destination of a copy (its folder may hold the profile: copying INTO the home folder is fine).
_BULK_DESTINATION = re.compile(r"(?:^|\s)-des[a-z]*\s*[:\s]\s*(\"[^\"]*\"|'[^']*'|\S+)")


def _bulk_copies_profile(statement: str, bash: bool, roots: list[str]) -> bool:
    match = _BULK_COPY.match(statement)
    if not match or not roots:
        return False
    cmd, rest = match["cmd"], match["rest"]
    recursive = _BULK_RECURSIVE.get(cmd)
    if recursive is not None and not recursive.search(rest):
        return False
    paths = _path_tokens(rest, bash)
    if cmd in ("robocopy", "xcopy", "copy-item", "cpi", "copy", "cp", "rsync", "ditto"):
        named = _BULK_DESTINATION.search(rest)
        if named:
            target = _clean_path(named.group(1), bash)
            paths = [p for p in paths if p != target]
        elif cmd in ("robocopy", "xcopy"):
            paths = paths[:1]  # robocopy / xcopy <source> <destination>
        elif len(paths) > 1:
            paths = paths[:-1]  # the last folder named is where it goes
    for path in paths:
        base = path.rstrip("\\")
        if any(root.startswith(base + "\\") for root in roots):
            return True
    return False


def _touches_jarvis_data(views: _Views, memory_dir: str = "") -> bool:
    roots = jarvis_data_roots()
    keep = _clean_path(memory_dir, False) if memory_dir else ""
    for view in views.slashed:
        if _JARVIS_DATA_NAMES.search(view):
            return True
        for statement in _shell_statements(view):
            for path in _path_tokens(statement, views.bash):
                if keep and (path == keep or path.startswith(keep + "\\")):
                    continue
                if any(_reaches(path, root) for root in roots):
                    return True
            if any(_bulk_copies_profile(part, views.bash, roots) for part in _pipeline(statement)):
                return True
    return False


# The file tools (Read / Glob / Grep / Write / Edit) get the same rule. Two things in the profile
# are read back with Read by design, and only read: the SDK's overflow files (a tool result too
# long for the reply is saved under <engine home>\projects\<project>\<session>\tool-results),
# the user's skills (the app's plugin folder, skills-plugin\skills) and the files the user attached
# in the chat box (voice-beta-attachments\<id>\<file>; the app tells the brain to open them with Read).
_PROFILE_READABLE = re.compile(
    r"^\\voice-beta-agent\\projects\\[^\\]+\\[^\\]+\\tool-results\\."
    r"|^\\skills-plugin\\skills\\."
    r"|^\\voice-beta-attachments\\[^\\]+\\."
)


def _jarvis_data_file(path: str, memory_dir: str = "", writing: bool = False) -> bool:
    """A file tool's path (or name pattern) that opens Jarvis's data: same roots, names and memory exception as the shell."""
    if not path:
        return False
    if _JARVIS_DATA_NAMES.search(path):
        return True
    keep = _file_path(memory_dir) if memory_dir else ""
    if keep and _inside(path, keep):
        return False
    for root in jarvis_data_roots():
        if _reaches(path, root):
            if writing or _WILDCARD.search(path) or not _PROFILE_READABLE.match(path[len(root):]):
                return True
    return False


# ── Sending files or data off this PC: asked (SA-04, owner 9 Dec 2026) ──
#
# Not a deny: the user may really want to upload something. agent.py asks on the approval
# banner before any of these runs: in every turn while approvals ask, and in full trust (the
# default, approval.py) after untrusted content this turn (the taint gate).
# No answer in time = no. Same list for text typed on the screen (SA-03).

SEND_OFF_PC = "Send files or data off this PC (এই পিসি থেকে ফাইল বা ডেটা বাইরে পাঠানো)"
_WEB_CMDLET = r"\b(?:invoke-restmethod|irm|invoke-webrequest|iwr|curl|wget)\b"
_UPLOAD = re.compile(
    # PowerShell web cmdlets (and PowerShell 5's curl / wget aliases): a file, a body, a form, or a sending method.
    # PowerShell takes any unique start of a parameter name: -InF, -Bo, -For, -Me.
    _WEB_CMDLET + r"[^\n;|]*\s-(?:inf(?:i(?:le?)?)?|bo(?:dy?)?|for(?:m)?)\b"
    r"|" + _WEB_CMDLET + r"[^\n;|]*\s-me(?:t(?:h(?:od?)?)?)?\s*:?\s*['\"]?(?:post|put|patch)\b"
    # curl.exe long options (short ones are case-sensitive: _CURL_SHORT), wget's sending options.
    r"|\bcurl(?:\.exe)?\b[^\n;|]*\s(?:--upload-file|--form(?:-string)?|--data(?:-[a-z]+)?|--json)\b"
    r"|\bwget(?:\.exe)?\b[^\n;|]*\s--(?:post-data|post-file|body-data|body-file|method\s*[= ]\s*(?:post|put|patch))\b"
    # Copy programs that only make sense with another machine.
    r"|" + _AT_COMMAND + r"(?:scp|pscp|sftp|psftp|ftp|tftp|nc|ncat|netcat)(?:\.exe)?(?=\s|$)"
    r"|\brsync\b[^\n;|]*\s(?:[\w.-]+@)?[\w.-]{2,}:"
    # Windows transfers, mail, remoting, .NET / script HTTP clients.
    r"|\bstart-bitstransfer\b[^\n;|]*-transfertype\s*:?\s*['\"]?upload"
    r"|\bbitsadmin(?:\.exe)?\b[^\n]*\s/(?:upload|transfer\b[^\n]*\s/upload)\b"
    r"|\bsend-mailmessage\b|\bsmtpclient\b|-tosession\b"
    r"|\.upload(?:file|data|string|values)(?:async|taskasync)?\s*\(|\.(?:post|put|patch)async\s*\("
    r"|\b(?:requests|httpx|session)\.(?:post|put|patch)\s*\("
    r"|\bgit(?:\.exe)?\b[^\n;|]*\spush\b"
    # Something fed into ssh goes to the other machine.
    r"|\|\s*ssh(?:\.exe)?\b|\bssh(?:\.exe)?\b[^\n;|]*<\s*[^\s<]"
    # Cloud storage and code hosts, when the direction is from this PC to them.
    r"|\baws(?:\.exe)?\s+s3\s+(?:cp|mv|sync)\s+(?:--\S+\s+)*(?!s3://)\S+\s+s3://"
    r"|\baws(?:\.exe)?\s+s3api\s+put-object\b"
    r"|\bgsutil\b[^\n;|]*\s(?:cp|mv|rsync)\s+(?:-\S+\s+)*(?!gs://)\S+\s+gs://"
    r"|\bgcloud\b[^\n;|]*\sstorage\s+(?:cp|mv|rsync)\s+(?:-\S+\s+)*(?!gs://)\S+\s+gs://"
    r"|\brclone(?:\.exe)?\s+(?:copy|sync|move|copyto|moveto)\s+(?:--\S+\s+)*(?:[a-z]:[\\/]\S*|[^\s:]+)\s+[\w-]{2,}:"
    r"|\baz(?:\.cmd)?\s+storage\s+(?:blob|file|fs)\b[^\n;|]*\bupload"
    r"|\bgh(?:\.exe)?\s+(?:gist\s+create|release\s+(?:upload|create))\b"
    r"|\b(?:urlopen|Request)\s*\([^)\n]*\bdata\s*="
    # QA-SEC-03: more ways of writing the same send.
    # A method computed in brackets (`-Method ([...WebRequestMethod]::Post)`) or held in a variable.
    r"|" + _WEB_CMDLET + r"[^\n;|]*\s-me(?:t(?:h(?:od?)?)?)?\s*:?\s*[($]"
    # A sending method in a script's or a splat's options: fetch(u, {method: 'POST'}), @{Method='Post'},
    # Request(u, method="PUT"), http.request({method: 'PATCH'}).
    r"|\bmethod\s*[:=]\s*['\"`]?(?:post|put|patch)\b"
    r"|\baxios\b[^\n;|]*?\.(?:post|put|patch)\s*\("
    # urlopen(url, data): the second argument, given by place, is the data sent.
    r"|\burlopen\s*\(\s*(?:'[^'\n]*'|\"[^\"\n]*\"|[^,()'\"\n]+)\s*,\s*(?![a-z_]\w*\s*=)(?!none\b)[^\s)]"
    # Joining a network share (what is copied to the new drive letter afterwards cannot be seen).
    r"|\bnet(?:\.exe)?\s+use\b[^\n;|]*\s['\"]?" + _UNC +
    r"|\bnew-psdrive\b[^\n;|]*\s['\"]?" + _UNC +
    # Copying or moving to a network share, or writing a file there (Set-Content, Out-File, a redirect).
    r"|\b(?:copy-item|copy|cp|cpi|move-item|move|mv|mi|xcopy|robocopy|set-content|sc|add-content|ac|out-file"
    r"|tee-object|tee)\b[^\n;|]*\s['\"]?" + _UNC +
    r"|\b(?:set-content|add-content|out-file)\b[^\n;|]*-(?:path|filepath|literalpath|lp)\s*:\s*['\"]?" + _UNC +
    r"|>>?\s*['\"]?" + _UNC,
    re.I | re.M,
)
# QA-SEC-03: a splatted web call (`$p = @{Uri=...; Body=...}; irm @p`): the hashtable carries the sending
# parameters, the call only `@p`. Both parts are looked for in the whole command.
_SPLAT_CALL = re.compile(_WEB_CMDLET + r"[^\n;|]*\s@\w", re.I)
_SPLAT_SENDS = re.compile(r"@\{[^}]*\b(?:body|infile|form)\s*=", re.I)
# A program named by a variable (`$c = 'cu' + 'rl'; & $c -F f=@a.txt https://x`): which program runs
# cannot be seen, so a call with sending-shaped arguments or a web address is taken as a send.
_CALL_BY_VARIABLE = re.compile(
    r"(?:^|[;&|({\n]|\s)[&.]\s*\$[\w:{}]+[^\n;|]*?"
    r"(?:\s-[a-zA-Z]{0,2}[TFd](?=[\s@'\"=]|$)|\s(?i:--data[\w-]*|--upload-file|--form[\w-]*|--json|-body|-infile|-form|-method)\b|(?i:https?)://)",
    re.M,
)
# curl's short options, on the original text (-T upload, -F form, -d data; -t / -f / -D mean other things).
_CURL_SHORT = re.compile(
    r"\bcurl(?:\.exe)?\b[^\n;|]*\s(?:-[a-zA-Z]*[TFd](?=[\s@'\"=]|$)|-[a-zA-Z]*X\s*['\"]?(?i:post|put|patch)\b)", re.M
)


def sends_off_pc(tool_name: str, tool_input: Mapping[str, Any] | None) -> str:
    """SEND_OFF_PC when this shell command (or text typed on the screen) sends files or data off the PC, else ""."""
    tool_input = tool_input or {}
    if tool_name in SHELL_TOOLS:
        text = str(tool_input.get("command") or "")
    elif tool_name in SCREEN_TEXT_TOOLS:
        text = str(tool_input.get("text") or "")
    else:
        return ""
    if not text.strip():
        return ""
    if _CURL_SHORT.search(text):
        return SEND_OFF_PC
    views = _views(text, tool_name == "Bash")
    if any(_UPLOAD.search(view) for view in views.all):
        return SEND_OFF_PC
    if any(_SPLAT_CALL.search(view) and _SPLAT_SENDS.search(view) for view in views.all):
        return SEND_OFF_PC
    if _CALL_BY_VARIABLE.search(text):
        return SEND_OFF_PC
    return ""


def send_summary(tool_name: str, tool_input: Mapping[str, Any] | None, limit: int = 240) -> str:
    """The banner for a send off the PC: the kind, then the command (shortened). "" = not a send."""
    kind = sends_off_pc(tool_name, tool_input)
    if not kind:
        return ""
    raw = (tool_input or {}).get("command") if tool_name in SHELL_TOOLS else (tool_input or {}).get("text")
    command = " ".join(str(raw or "").split())
    if len(command) > limit:
        command = command[: limit - 1] + "…"
    return f"{kind}: {command}"


# ── Files ────────────────────────────────────────────────────────────────────

# Mac: wo folder jo macOS ya installed programs ke hain. (/var nahi: temp
# folder /var/folders mein hota hai aur wahan likhna aam kaam hai.)
_MAC_SYSTEM_DIRS = ("/System", "/Library", "/Applications", "/usr", "/bin", "/sbin", "/etc", "/private/etc", "/opt")
# Linux: the system's own folders and installed packages. (/var/tmp, /var/log and /dev are left
# out: temp files and `> /dev/null` are ordinary work. /sys and /proc are the kernel's switches.)
_LINUX_SYSTEM_DIRS = (
    "/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32", "/etc", "/boot", "/opt", "/snap",
    "/var/lib", "/root", "/sys", "/proc",
)
# Mac ka Keychain: passwords ka khazana, `.keychain-db` files mein.
_MAC_SECRET_FILE = re.compile(r"\\library\\keychains\\|\.keychain(-db)?$", re.I)
# Linux: the desktop's password stores (GNOME Keyring, KWallet) and the browser profiles' logins.
_LINUX_SECRET_FILE = re.compile(
    r"\\\.local\\share\\(?:keyrings|kwalletd)\\|\\\.pki\\nssdb\\|\\(?:shadow|gshadow|sudoers)$", re.I
)


def _system_dirs() -> list[str]:
    return _system_trees()


def _inside(path: str, folder: str) -> bool:
    return path == folder or path.startswith(folder + "\\")


def _file_path(raw: Any, cwd: str = "", real: bool = False) -> str:
    """A file tool's path, comparable: `\\\\?\\` / admin shares mapped, 8.3 expanded, NTFS stream dropped.

    `cwd`: the brain's working folder; a relative path is read there, as the tools do (SA-22).
    `real`: symbolic links followed (where the file truly is), for `review_file`'s second look.
    """
    text = str(raw or "").strip().strip("\"'")
    if not text:
        return ""
    for pattern, replacement in _prefix_rules():
        text = pattern.sub(replacement, text)
    if re.match(r"^~(?=[\\/]|$)", text):  # "~/.claude/settings.json": the tools read ~ as the home folder
        text = os.path.expanduser("~") + text[1:]
    if cwd and not os.path.isabs(text) and not re.match(r"^(?:[a-z]:|[\\/])", text, re.I):
        text = os.path.join(cwd, text)
    # Mac/Linux: abspath keeps exactly two leading slashes (`//home/x`), which would read as a share.
    text = os.path.abspath(_one_root_slash(text))
    if real:
        try:
            # A link is judged by where it leads too: /tmp/notes.txt -> ~/.bashrc (a missing file: its folder's link).
            text = os.path.realpath(text)
        except (OSError, ValueError):
            pass
    if IS_WINDOWS:
        drive, rest = (text[:2], text[2:]) if re.match(r"^[a-z]:", text, re.I) else ("", text)
        if not rest.startswith("\\\\"):
            rest = rest.split(":", 1)[0]  # C:\x\.env::$DATA / .env:stream
        text = drive + rest
    text = _long_path(text)
    return _norm(ntpath.normpath(text) if IS_WINDOWS else text)


def _is_secret_file(path: str) -> bool:
    if _SECRET_FILE.search(path):
        return True
    if IS_WINDOWS:
        return False
    return bool((_LINUX_SECRET_FILE if IS_LINUX else _MAC_SECRET_FILE).search(path))


def is_private_path(path: str) -> bool:
    """A secret file or a face print: never copied anywhere (undo.py uses this to skip snapshots)."""
    norm = _file_path(path)
    return bool(_FACE_PRINTS.search(norm) or _is_secret_file(norm))


# SA-22: a content search that prints key-like text must name the files it reads, or it prints a
# secret file's lines (`.env`, a key) without ever naming one. Grep's default mode prints file names only.
GREP_SECRET_WHY = (
    "a search that prints lines with keys, tokens or passwords must say which files to read: "
    "add a glob or type for the files meant (for example *.py), or search for file names only"
)
_KEY_LIKE = re.compile(
    r"key|token|secret|passw|pwd|credential|cookie|bearer|private|auth|sk-|aiza|ghp_|xox[bp]|-----begin", re.I
)
_SECRET_GLOB_WORDS = re.compile(
    r"env|key|pem|pfx|p12|ppk|kdbx|jks|keystore|cred|secret|token|passw|cookie|login|netrc|npmrc|pypirc|ssh|id_", re.I
)


# Lines a secret file holds. A pattern that fits one prints keys even when it names none (`=`, `.`, `^\w+`).
_SECRET_LINES = (
    "OPENAI_API_KEY=sk-proj-abc123", "export GROQ_KEY='gsk_abc123'", "-----BEGIN OPENSSH PRIVATE KEY-----",
    "password: hunter2", '  "token": "ghp_abc123",', "aws_secret_access_key = abc/123+xyz", "b3BlbnNzaC1rZXktdjEAAAAA",
)
# Secret file names a glob may reach without naming them: `*.json` reaches credentials.json.
_SECRET_FILE_SAMPLES = (
    ".env", ".env.local", "id_rsa", "id_ed25519", "credentials", "credentials.json", ".npmrc", ".pypirc", ".netrc",
    ".git-credentials", "secrets.json", "server.key", "server.pem", "cert.pfx", "cert.p12", "app.keystore",
)


def _pattern_fits_secret(tool_input: Mapping[str, Any]) -> bool:
    pattern = str(tool_input.get("pattern") or "")
    if _KEY_LIKE.search(pattern):
        return True
    try:
        regex = re.compile(pattern, re.I if tool_input.get("-i") else 0)
    except (re.error, OverflowError, RecursionError):
        return False  # ripgrep syntax Python cannot read: the key words above decide
    return any(regex.search(line) for line in _SECRET_LINES)


def _glob_reaches_secret(glob: str) -> bool:
    """`*.json`, `*`, `*.{py,pem}`: a glob some secret file name fits (a `!` glob excludes, it reaches nothing)."""
    for part in re.split(r"[\s,](?![^{]*\})", glob.replace("\\", "/").lower()):
        braces = re.fullmatch(r"(.*)\{([^{}]*)\}(.*)", part.strip())
        choices = [braces.group(1) + item + braces.group(3) for item in braces.group(2).split(",")] if braces else [part.strip()]
        for choice in choices:
            name = choice.rsplit("/", 1)[-1].strip()
            if name and not name.startswith("!") and any(fnmatch.fnmatchcase(secret, name) for secret in _SECRET_FILE_SAMPLES):
                return True
    return False


def _grep_prints_secrets(tool_input: Mapping[str, Any]) -> bool:
    if str(tool_input.get("output_mode") or "").lower() != "content":
        return False
    if not _pattern_fits_secret(tool_input):
        return False
    glob = str(tool_input.get("glob") or "")
    kind = str(tool_input.get("type") or "").strip().lower()
    names = " ".join((glob, kind)).strip()
    # No filter, a filter that matches every file (`*`, `**/*`), or one that names or reaches secret files.
    if not re.sub(r"[*?/\\{},.\s]", "", names) or _SECRET_GLOB_WORDS.search(names):
        return True
    return (bool(glob.strip()) and _glob_reaches_secret(glob)) or kind == "json"


def review_file(tool_name: str, tool_input: Mapping[str, Any], memory_dir: str = "", cwd: str = "") -> Verdict:
    raw = tool_input.get("file_path") or tool_input.get("path") or tool_input.get("notebook_path") or ""
    path = _file_path(raw, cwd) if raw else ""
    # A symbolic link is judged twice: by its own name and by where it leads (`ln -s ~/.bashrc /tmp/notes.txt`
    # then Write /tmp/notes.txt would change .bashrc). Either form refused = refused.
    real = _file_path(raw, cwd, real=True) if raw else ""
    paths = [path] + ([real] if real and real != path else [])
    if tool_name == "Grep":
        # SA-22: a key folder searched as a whole (`.ssh`, `.aws`, a browser profile) prints its secrets.
        if any(_SECRET_DIR.search(item) for item in paths if item):
            return _deny(SECRET_WHY)
    # Glob ka pattern bhi poora raasta ho sakta hai ("C:\…\Jarvis\Faces\*.json").
    pattern = _norm(str(tool_input.get("pattern") or "")) if tool_name in ("Glob", "Grep") else ""
    if pattern and _FACE_PRINTS.search(pattern + "\\"):
        return _deny(FACE_PRINTS_WHY)
    # Grep's `glob` and Glob's `pattern` name files too: `.env*`, `**/id_*`, `Login*`.
    name_filter = str(tool_input.get("glob") or "") if tool_name == "Grep" else str(tool_input.get("pattern") or "") if tool_name == "Glob" else ""
    if name_filter:
        joined = _norm(_long_path(os.path.join(path, name_filter) if path and not os.path.isabs(name_filter) else name_filter))
        last = joined.rsplit("\\", 1)[-1]
        if _FACE_PRINTS.search(joined + "\\"):
            return _deny(FACE_PRINTS_WHY)
        if _is_secret_file(joined) or _wildcard_secret(last):
            return _deny(SECRET_WHY)
        if _jarvis_data_file(joined, memory_dir):
            return _deny(JARVIS_DATA_WHY)
    if tool_name == "Grep" and _grep_prints_secrets(tool_input):
        return Verdict("redo", GREP_SECRET_WHY)  # only the shape must change: no question, no block entry
    if not path:
        return ALLOW
    for item in paths:
        verdict = _review_file_path(tool_name, item, memory_dir)
        if verdict.action != ALLOW.action:
            return verdict
    return ALLOW


def _review_file_path(tool_name: str, path: str, memory_dir: str) -> Verdict:
    """One comparable path of a file tool (its own name, or where its link leads)."""
    writing = tool_name in WRITE_TOOLS
    if _PROC_ENVIRON.search(path):
        return _deny(ENGINE_SELF_WHY)  # a file tool reading /proc/<pid>/environ: the same rule as for commands
    if _FACE_PRINTS.search(path):
        return _deny(FACE_PRINTS_WHY)
    if _is_secret_file(path):
        return _deny(SECRET_WHY)
    if _jarvis_data_file(path, memory_dir, writing):
        return _deny(JARVIS_DATA_WHY)
    if not writing:
        return ALLOW
    if not IS_WINDOWS and any(_inside(path, folder) for folder in _system_dirs()):
        return _deny(f"that file belongs to {'Linux' if IS_LINUX else 'macOS'} or an installed program")
    if _write_protected(path):
        if any(_inside(path, folder) for folder in _system_dirs()):
            return _deny("that file belongs to Windows or an installed program")
        return _deny(PROTECTED_WRITE_WHY)
    if _claude_config(path):
        return _deny(CLAUDE_CONFIG_WHY)
    # Apni yaadash (Claude Code ki auto memory ka folder): yaad likhna / badalna
    # model ka apna kaam hai — Claude Code bhi is folder ki likhai par nahi poochhta.
    # Chhupi cheezein (muntaqli ka backup / nishan) kabhi nahi.
    memory_root = _folder(memory_dir) if memory_dir else ""
    if memory_root and _inside(path, memory_root):
        if path == memory_root or any(part.startswith(".") for part in path[len(memory_root):].split("\\") if part):
            return _deny(MEMORY_BACKUP)
        if IMAGE_FILE.search(path):
            return _deny(MEMORY_PICTURE_WHY)
    return ALLOW


# ── Lambe command: peeche chalen ─────────────────────────────────────────────
#
# Dimagh command chala kar us ke natije ka intezar karta hai — aur us dauran na
# kuch sunta hai, na bolta hai (Claude Code aise hi chalta hai). Lambe kaam ke
# liye Claude Code ka apna raasta hai: `run_in_background` — command peeche chalta
# hai, dimagh azaad rehta hai, aur khatam hone par CLI use khud khabar deta hai.
#
# Ye faisla dimagh ka hai (prompt use batata hai). Naapa (13 Oct 2026, Haiku
# 5.5): 4 mein se 1 dafa us ne 15 second ka command saamne hi chala diya. Is
# liye jo command apni shakal se hi lambe hain (install, file ka download, poore
# folder ki copy, archive…) un par ye faisla yahan pakka hota hai: agent.py ka
# PreToolUse hook unhein `updatedInput` se peeche bhej deta hai chahe dimagh bhool
# jaye. Ghalat pakar ka nuqsan sirf itna ke ek chhota command peeche se chalta hai.

_LONG_RUNNING = re.compile(
    r"\b(winget|choco|scoop)(?:\.exe)?\s+(install|upgrade|update|uninstall|import)\b|\bmsiexec\b"
    r"|\b(pip|pip3|npm|pnpm|yarn)(?:\.exe|\.cmd)?\s+(install|i|ci|add|update)\b|\bpython(?:\.exe)?\s+-m\s+pip\s+install\b"
    r"|\binstall-(module|package|windowsupdate)\b|\bget-windowsupdate\b"
    r"|\bgit(?:\.exe)?\s+clone\b|\bstart-bitstransfer\b"
    r"|\b(invoke-webrequest|iwr|curl(?:\.exe)?|wget)\b[^\n;|]*\s(-outfile|-o|--output|--remote-name)\b"
    r"|\brobocopy\b|\bxcopy\b|\b(copy-item|move-item|cp|mv|copy|move)\b[^\n;|]*\s-recurse\b"
    r"|\b(compress|expand)-archive\b|\b7z(?:\.exe)?\s+[ax]\b|\btar(?:\.exe)?\s+-?[cxz]"
    r"|\bffmpeg\b|\bwait-process\b|\bstart-process\b[^\n;|]*\s-wait\b"
    r"|\b(sfc|dism|chkdsk|defrag)(?:\.exe)?\s|\brepair-volume\b",
    re.I,
)
_SLEEP = re.compile(r"\bstart-sleep\b(?:\s+-s(?:econds)?)?\s+(\d+)(?![\d.]*\s*-m)|\bsleep\s+(\d+)\b|\btimeout(?:\.exe)?\s+/t\s+(\d+)", re.I)
LONG_SLEEP_SECS = 5


def runs_long(command: str) -> bool:
    """Ye command apni shakal se hi lamba hai (install, download, bari copy, lamba intezar)?"""
    text = str(command or "")
    if _LONG_RUNNING.search(text):
        return True
    return any(int(next(group for group in match.groups() if group)) >= LONG_SLEEP_SECS for match in _SLEEP.finditer(text))


# ── Optional approval for irreversible actions (W9) ──────────────────────────
#
# OFF by default (owner's decision of 3 Nov 2026: clear commands run without a
# question). Only when the user turns on "Ask before irreversible actions" does
# agent.py ask on screen before a command this classifier flags. It never
# changes a deny: formatting a disk and the rest of `_NEVER` stay refused.
# The rules look at the normalized command too (`'Stop-'+'Computer'`, quoted
# msiexec arguments, [IO.Directory]::Delete…).

# Power: shut down, restart, sign out, sleep / hibernate.
_POWER = re.compile(
    r"\b(stop-computer|restart-computer)\b"
    r"|\bshutdown(?:\.exe)?\s+(?:[^\n;|]*\s)?[/-](?:s|r|g|sg|l|h|p|hybrid)\b"
    r"|\blogoff(?:\.exe)?\b|\btsdiscon(?:\.exe)?\b|\bpsshutdown\b"
    r"|\bsetsuspendstate\b|\bwin32shutdown(?:tracker)?\b|\bexitwindowsex\b"
    # Linux / macOS
    r"|" + _AT_COMMAND + r"(?:shutdown(?!\.exe)(?!\s+(?:/|-c\b))|poweroff|reboot|halt)(?![\w-])"
    r"|\bsystemctl\s+(?:-\S+\s+)*(?:poweroff|reboot|halt|suspend|hibernate|hybrid-sleep|kexec)\b"
    r"|\bloginctl\s+(?:terminate|kill)-(?:session|user)\b|\bgnome-session-quit\b|\bpmset\s+sleepnow\b"
    r"|\binit\s+[06]\b",
    re.I | re.M,
)
_RECYCLE_BIN = re.compile(
    r"\bclear-recyclebin\b|\$recycle\.bin|\bshemptyrecyclebin\b"
    r"|\bgio\s+trash\s+--empty\b|\btrash-empty\b|\.local/share/trash\b|(?:~|\$home)/\.trash\b",
    re.I,
)
_UNINSTALL = re.compile(
    r"\b(winget|choco|scoop)(?:\.exe)?\s+(uninstall|remove)\b"
    r"|\bmsiexec(?:\.exe)?\b[^\n;|]*\s[/-]x\b"
    r"|\buninstall-package\b|\bremove-appxpackage\b|\bremove-appxprovisionedpackage\b"
    r"|\bwmic\b[^\n;|]*\bcall\s+uninstall\b|\.uninstall\(\s*\)"
    # Linux / macOS package managers
    r"|\b(?:apt|apt-get|aptitude|dnf|yum|zypper)\s+(?:-\S+\s+)*(?:remove|purge|autoremove|erase)\b"
    r"|\bdpkg\s+(?:-\S+\s+)*(?:-r|-P|--remove|--purge)\b|\bpacman\s+-R\w*\b"
    r"|\b(?:snap|flatpak)\s+(?:remove|uninstall)\b|\bbrew\s+(?:uninstall|remove|rm)\b",
    re.I,
)
_NETWORK = re.compile(
    r"\bdisable-netadapter\w*\b"
    r"|\bnetsh(?:\.exe)?\s+(?:interface|int)\b[^\n;|]*\b(?:admin\s*=\s*)?disabled?\b"
    r"|\bnetsh(?:\.exe)?\s+wlan\s+(?:disconnect|delete\s+profile)\b"
    r"|\bipconfig(?:\.exe)?\s+/release\b"
    # Linux / macOS
    r"|\bnmcli\s+(?:-\S+\s+)*(?:networking|radio\s+\w+)\s+off\b|\bnmcli\s+(?:-\S+\s+)*(?:device|dev|d)\s+(?:disconnect|down)\b"
    r"|\bnmcli\s+(?:-\S+\s+)*(?:connection|con|c)\s+(?:down|delete)\b"
    r"|\bip\s+link\s+set\b[^\n;|]*\bdown\b|\bifconfig\s+\S+\s+down\b|\bifdown\b|\brfkill\s+block\b"
    r"|\bnetworksetup\s+-setairportpower\b[^\n;|]*\boff\b",
    re.I,
)
# Recursive delete: `Remove-Item … -Recurse`, `rm -rf`, `rd /s`, `del /s`, Directory.Delete(path, $true).
_RECURSIVE_DELETE = re.compile(
    _AT_COMMAND + r"(?:remove-item|rm|ri|del|erase|rd|rmdir)(?![\w-])[^\n;|]*?\s(?:-f?r[a-z]*|/s)(?![\w-])"
    r"|\[(?:system\.)?io\.directory\]::delete\([^)]*,\s*\$?true"
    # SA-27: `rm --recursive`, `rm -vrf` / `rm -dRf`, and the same inside a one-liner
    # (shutil.rmtree, fs.rmSync / rmdirSync with recursive, rimraf).
    r"|" + _AT_COMMAND + r"rm(?![\w-])[^\n;|]*?\s(?:--recursive|-[dfiv]*r[dfiv]*)(?![\w-])"
    r"|\bshutil\.rmtree\b|\brimraf\b"
    r"|\b(?:rmsync|rmdirsync|promises\.rm)\b[^\n]*\brecursive\s*:\s*true",
    re.I | re.M,
)
_EMPTY_FILE = re.compile(
    r"\b(?:set-content|sc|out-file)\b[^\n;|]*\s(?:-value\s+)?(?:''|\"\"|\$null)\s*(?:$|[;|\n])"
    # SA-27: Clear-Content, `truncate -s 0`, and a Bash redirect with nothing before it (`: > f`, `> f`).
    r"|\bclear-content\b|\btruncate\s+(?:-\S+\s+)*-s\s*0\b|(?:^|[;&|\n])\s*:?\s*>\s*[^\s>&|;]",
    re.I | re.M,
)
# SA-27: registry keys and values, and a whole WSL Linux install.
_REGISTRY_DELETE = re.compile(
    r"\breg(?:\.exe)?\s+delete\b"
    r"|\bremove-item(?:property)?\b[^\n;|]*?(?:\bhk(?:lm|cu|cr|u|cc):|\bregistry::)"
    r"|\bremove-itemproperty\b",
    re.I,
)
# SA-27: `find … -delete` / `find … -exec rm` removes every file it finds.
_FIND_DELETE = re.compile(r"\bfind\b[^\n;|]*\s(?:-delete\b|-exec(?:dir)?\s+rm\b)", re.I)
_WSL_REMOVE = re.compile(r"\bwsl(?:\.exe)?\s+(?:--unregister|--uninstall)\b", re.I)
_LOOP = re.compile(r"\bforeach(?:-object)?\b|%\s*\{", re.I)
MANY_FILES = 5


def _deletes_many(text: str) -> bool:
    """More than MANY_FILES files in one delete, a wildcard, or a delete fed by a pipe / loop (count unknown)."""
    if not _DELETE.search(text):
        return False
    if _LOOP.search(text):
        return True
    for statement in _statements(text):
        for index, segment in enumerate(statement.split("|")):
            words = segment.strip().lstrip("&(").split(None, 1)
            if not words or words[0].lower() not in _DELETE_CMDLETS:
                continue
            if index > 0:
                return True  # Get-ChildItem … | Remove-Item
            count = 0
            skip = False
            for token in _ARG.findall(words[1] if len(words) > 1 else ""):
                if skip:
                    skip = False
                    continue
                low = token.lower()
                if low in _VALUE_FLAGS:
                    skip = True
                    continue
                if low.startswith(("-", "/")) and not re.match(r"/[a-z0-9]{2,}", low):
                    continue  # a switch, not a path
                if _WILDCARD.search(token.strip("\"'")):
                    return True
                count += 1
            if count > MANY_FILES:
                return True
    return False


def irreversible(tool_name: str, tool_input: Mapping[str, Any] | None, memory_dir: str = "") -> str:
    """What this call would do that cannot be undone, in a few plain words — "" when nothing.

    Only shell commands are checked. Jarvis's own memory notes (review_memory_delete
    allows them) are not asked about.
    """
    if tool_name not in SHELL_TOOLS:
        return ""
    text = str((tool_input or {}).get("command") or "")
    if not text.strip():
        return ""
    views = _views(text, tool_name == "Bash")
    forms = views.all

    def hit(pattern: re.Pattern[str]) -> bool:
        return any(pattern.search(form) for form in forms)

    if hit(_POWER):
        return "Shut down, restart, sign out or sleep this PC"
    if hit(_RECYCLE_BIN):
        return "Empty the Recycle Bin"
    if hit(_UNINSTALL):
        return "Uninstall an app"
    if hit(_WSL_REMOVE):
        return "Delete a Linux install (WSL) and its files"
    if hit(_NETWORK):
        return "Turn off the network or Wi-Fi"
    if hit(_REGISTRY_DELETE):
        return "Delete Windows registry settings"
    if _DELETE.search(text) and review_memory_delete(text, memory_dir) is ALLOW:
        return ""
    if hit(_RECURSIVE_DELETE):
        return "Delete a folder and everything in it"
    if hit(_MIRROR):
        return "Delete files with a mirror copy (robocopy /MIR)"
    if hit(_GIT_CLEAN):
        return "Delete files Git does not track"
    if hit(_GIT_RESET):
        return "Throw away uncommitted code changes"
    if any(_deletes_many(form) for form in forms) or hit(_FIND_DELETE):
        return "Delete many files"
    if hit(_EMPTY_FILE):
        return "Empty a file"
    return ""


def power_action(tool_name: str, tool_input: Mapping[str, Any] | None) -> bool:
    """HS-09: does this shell command shut down, restart, sign out or sleep the PC? (agent.py asks every time.)"""
    if tool_name not in SHELL_TOOLS:
        return False
    text = str((tool_input or {}).get("command") or "")
    if not text.strip():
        return False
    return any(_POWER.search(form) for form in _views(text, tool_name == "Bash").all)


def approval_summary(tool_name: str, tool_input: Mapping[str, Any] | None, memory_dir: str = "", limit: int = 240) -> str:
    """The banner text: the kind of action plus the command itself (shortened). "" = no approval needed."""
    kind = irreversible(tool_name, tool_input, memory_dir)
    if not kind:
        return ""
    command = " ".join(str((tool_input or {}).get("command") or "").split())
    if len(command) > limit:
        command = command[: limit - 1] + "…"
    return f"{kind}: {command}"


# ── Git commands that destroy work (intelligence plan I8) ────────────────────
#
# These always ask on screen (agent.py `_review`), whatever "Ask before irreversible actions" says:
# each one throws away work that Git itself cannot bring back (uncommitted changes, untracked files,
# a stash, an unmerged branch) or rewrites history other people already have. Matching is loose on
# purpose: a command that only mentions one of these in a message asks once too often, never too
# seldom. `git reset --hard` and `git clean -f` keep the words irreversible() already had.
_GIT_HEAD = r"\bgit(?:\.exe)?\b[^\n;|&]*\s"
_GIT_REST = r"[^\n;|&]*"
_GIT_CLEAN_LONG = re.compile(_GIT_HEAD + r"clean\b" + _GIT_REST + r"\s--force\b", re.I)
_GIT_CHECKOUT = re.compile(_GIT_HEAD + r"checkout\b" + _GIT_REST + r"\s(?:--(?=\s+\S)|\.(?=\s|$)|-f\b|--force\b)", re.I)
# `git checkout <path>` without "--" (review of I8): the words after "checkout", looked at by _checkout_paths.
_GIT_CHECKOUT_ARGS = re.compile(r"(?i:\bgit(?:\.exe)?\b)[^\n;|&]*\s(?i:checkout)\b(" + _GIT_REST + r")")
# These make or move a branch: what follows is a branch name and a start point, never a file.
_GIT_CHECKOUT_BRANCH = re.compile(r"\s(?:-b|-B|--orphan|--detach|-d|-t|--track|-p|--patch)(?=\s|=|$)")
_GIT_MOVED_TO = re.compile(r"(?:\s-C|\b(?:cd|chdir|pushd|set-location|sl))\s+(\"[^\"]+\"|'[^']+'|[^\s;|&]+)", re.I)
_GIT_SWITCH = re.compile(_GIT_HEAD + r"switch\b" + _GIT_REST + r"\s(?:--discard-changes|--force|-f)\b", re.I)
_GIT_PUSH = re.compile(
    _GIT_HEAD + r"push\b" + _GIT_REST
    + r"\s(?:-[a-z]*f[a-z]*\b|--force(?:-with-lease|-if-includes)?\b|--mirror\b|--delete\b|-d\b|\+[\w./-]+|:[\w./-]+)", re.I)
_GIT_STASH = re.compile(_GIT_HEAD + r"stash\s+(?:drop|clear)\b", re.I)
_GIT_REBASE = re.compile(_GIT_HEAD + r"rebase\b(" + _GIT_REST + r")", re.I)
_GIT_REBASE_CONTROL = re.compile(r"\s--(?:abort|continue|skip|quit|edit-todo|show-current-patch)\b", re.I)
# Case matters for these two: `branch -d` only deletes a merged branch, `-D` any; `restore -S` only unstages.
# A forced delete is -D, or a delete flag (-d, --delete) with a force flag (-f, --force) in any order or in
# one cluster (-df, -fd): _branch_forced_delete.
_GIT_BRANCH = re.compile(r"(?i:\bgit(?:\.exe)?\b)[^\n;|&]*\s(?i:branch)\b(" + _GIT_REST + r")")
_GIT_BRANCH_BIG_D = re.compile(r"\s-[a-zA-Z]*D[a-zA-Z]*(?=\s|$)")
_GIT_BRANCH_DELETE = re.compile(r"\s(?:(?i:--delete)\b|-[a-zA-Z]*d[a-zA-Z]*(?=\s|$))")
_GIT_BRANCH_FORCE = re.compile(r"\s(?:(?i:--force)\b|-[a-zA-Z]*f[a-zA-Z]*(?=\s|$))")
_GIT_RESTORE = re.compile(r"(?i:\bgit(?:\.exe)?\b)[^\n;|&]*\s(?i:restore)\b(" + _GIT_REST + r")")
_GIT_STAGED = re.compile(r"\s-(?:-staged\b|[A-Za-z]*S)")
_GIT_WORKTREE = re.compile(r"\s-(?:-worktree\b|[A-Za-z]*W)")
# The command says where Git runs, so the brain's working folder does not tell which repository it is.
# GIT_DIR / GIT_WORK_TREE / GIT_COMMON_DIR set in the command do the same (`GIT_DIR=… git …`, `$env:GIT_DIR=…`).
_GIT_ELSEWHERE = re.compile(
    r"\s-C\s|--git-dir\b|--work-tree\b|\bgit_(?:dir|work_tree|common_dir)\b|\b(?:cd|chdir|pushd|set-location|sl)\s", re.I)
# A shell line carried on to the next one: backslash (Bash), backtick (PowerShell) or caret (cmd) before the line end.
_LINE_CONTINUED = re.compile(r"[\\`^][ \t]*\r?\n[ \t]*")
GIT_CONFIG_MAX_BYTES = 1024 * 1024  # first value: a repository's config and packed-refs are far smaller


def _read_small(path: str) -> str | None:
    try:
        if os.path.getsize(path) > GIT_CONFIG_MAX_BYTES:
            return None
        with open(path, encoding="utf-8", errors="replace") as handle:
            return handle.read()
    except OSError:
        return None


def git_branch_published(cwd: str) -> bool | None:
    """Is the branch checked out in `cwd`'s repository on a server already? None = cannot tell.

    Read from the repository's own files (HEAD, config, the remote-tracking refs); Git is never run.
    True when the branch has an upstream in the config or a remote-tracking ref of the same name."""
    folder = os.path.abspath(cwd) if cwd else ""
    git_dir = ""
    for _ in range(40):
        if not folder:
            break
        marker = os.path.join(folder, ".git")
        if os.path.isdir(marker):
            git_dir = marker
            break
        if os.path.isfile(marker):  # a worktree or a submodule: ".git" is a file that names the real folder
            text = _read_small(marker) or ""
            if text.startswith("gitdir:"):
                git_dir = os.path.normpath(os.path.join(folder, text[len("gitdir:"):].strip()))
            break
        parent = os.path.dirname(folder)
        if parent == folder:
            break
        folder = parent
    if not git_dir or not os.path.isdir(git_dir):
        return None
    head = (_read_small(os.path.join(git_dir, "HEAD")) or "").strip()
    if not head.startswith("ref: refs/heads/"):
        return None  # a detached HEAD (or no HEAD): which commits a rebase rewrites is not known
    branch = head[len("ref: refs/heads/"):]
    common = git_dir
    shared = _read_small(os.path.join(git_dir, "commondir"))
    if shared and shared.strip():
        common = os.path.normpath(os.path.join(git_dir, shared.strip()))
    config = _read_small(os.path.join(common, "config"))
    if config is None:
        return None
    section = re.search(r'^\s*\[branch\s+"' + re.escape(branch) + r'"\s*\]([^\[]*)', config, re.M)
    if section and re.search(r"^\s*(?:remote|merge)\s*=\s*\S", section.group(1), re.M):
        return True
    remotes = os.path.join(common, "refs", "remotes")
    try:
        for remote in os.listdir(remotes):
            if os.path.isfile(os.path.join(remotes, remote, *branch.split("/"))):
                return True
    except OSError:
        pass
    packed_file = os.path.join(common, "packed-refs")
    if os.path.exists(packed_file):
        packed = _read_small(packed_file)
        if packed is None:
            return None
        if re.search(r"\srefs/remotes/[^/\s]+/" + re.escape(branch) + r"\s*$", packed, re.M):
            return True
    return False


def shell_moves(tool_name: str, tool_input: Mapping[str, Any] | None) -> bool:
    """Does this shell command change folder (cd, pushd, Set-Location)? The shell may keep that folder for
    its next command, so afterwards the brain's working folder no longer says where Git runs (agent.py)."""
    if tool_name not in SHELL_TOOLS:
        return False
    text = str((tool_input or {}).get("command") or "")
    return bool(re.search(r"\b(?:cd|chdir|pushd|popd|set-location|sl)\b", text, re.I))


def _branch_forced_delete(rest: str) -> bool:
    """`git branch` arguments that delete a branch whether or not it is merged."""
    if _GIT_BRANCH_BIG_D.search(rest):
        return True
    return bool(_GIT_BRANCH_DELETE.search(rest) and _GIT_BRANCH_FORCE.search(rest))


def _is_unc(path: str) -> bool:
    return path.startswith(("\\\\", "//"))


def _checkout_paths(rest: str, command: str, cwd: str, moved: bool) -> bool:
    """`git checkout <path>` written without "--": it overwrites those files with no question from Git.

    Two or more plain words after "checkout" (`HEAD src/`) are always a tree and paths. One plain word is a
    branch (`main`) unless a file or folder of that name is there: looked for in the brain's working folder
    (the engine's own when none is set) and in any folder the command itself moves to (-C, cd). Only whether
    the name exists is asked of the disk; nothing is read, and a network path is never touched. When an
    earlier command changed folder (`moved`), the place is not known: a word that is written like a file
    (`./x`, `x/`, `a.py`) asks too."""
    if _GIT_CHECKOUT_BRANCH.search(rest):
        return False
    words = [word.strip("'\"") for word in rest.split()]
    words = [word for word in words if word and not word.startswith("-") and not re.match(r"^\d*[<>]", word)]
    if len(words) >= 2:
        return True
    if not words:
        return False
    word = words[0]
    if _is_unc(word):
        return True   # a network path is a path, and is not looked up
    start = cwd or os.getcwd()
    bases = [] if _is_unc(start) else [start]
    for found in _GIT_MOVED_TO.finditer(command):
        folder = found.group(1).strip("'\"")
        if folder and not _is_unc(folder):
            bases.append(folder if os.path.isabs(folder) else os.path.join(start, folder))
    if moved and re.search(r"^\.{1,2}[\\/]|[\\/]$|\.[A-Za-z]\w{0,5}$", word):
        return True
    for base in bases:
        target = word if os.path.isabs(word) else os.path.join(base, word)
        try:
            if any(mark in word for mark in "*?["):
                import glob

                if glob.glob(os.path.join(glob.escape(base), word) if not os.path.isabs(word) else word):
                    return True
            elif os.path.lexists(target):
                return True
        except (OSError, ValueError):
            continue
    return False


def destructive_git(tool_name: str, tool_input: Mapping[str, Any] | None, cwd: str = "", moved: bool = False) -> str:
    """What this shell command would destroy through Git, in a few plain words; "" when nothing.

    reset --hard, clean -f, checkout -- / checkout . / checkout -f / checkout of a file or folder,
    restore (not only --staged), switch --discard-changes, push --force / --delete / --mirror,
    branch -D (or -d with -f), stash drop / clear, and a rebase of a branch that is already on a server
    (git_branch_published; cannot tell = ask).

    `moved`: an earlier shell command of this session changed folder, so `cwd` may not be where Git runs:
    a rebase then asks, as it does when the command itself names another place.

    A command carried over several lines (backslash, backtick or caret before the line end) is read as
    the one line the shell runs."""
    if tool_name not in SHELL_TOOLS:
        return ""
    text = str((tool_input or {}).get("command") or "")
    if "git" not in text.lower():
        return ""
    text = _LINE_CONTINUED.sub(" ", text)
    forms = _views(text, tool_name == "Bash").all
    # Case kept (the views are lower case): the original, and the original without quotes and escapes.
    cased = tuple(dict.fromkeys((text, re.sub(r"[`'\"^]", "", text))))

    def hit(pattern: re.Pattern[str]) -> bool:
        return any(pattern.search(form) for form in forms)

    if hit(_GIT_RESET):
        return "Throw away uncommitted code changes"
    if hit(_GIT_CLEAN) or hit(_GIT_CLEAN_LONG):
        return "Delete files Git does not track"
    if hit(_GIT_CHECKOUT) or hit(_GIT_SWITCH):
        return "Throw away uncommitted changes to files (Git)"
    for form in cased:
        for found in _GIT_CHECKOUT_ARGS.finditer(form):
            if _checkout_paths(found.group(1), form, cwd, moved):
                return "Throw away uncommitted changes to files (Git)"
    for form in cased:
        for found in _GIT_RESTORE.finditer(form):
            rest = found.group(1)
            if not _GIT_STAGED.search(rest) or _GIT_WORKTREE.search(rest):
                return "Throw away uncommitted changes to files (Git)"
    if hit(_GIT_PUSH):
        return "Overwrite or delete history on the Git server (force push)"
    if any(_branch_forced_delete(found.group(1)) for form in cased for found in _GIT_BRANCH.finditer(form)):
        return "Delete a Git branch that may hold work not merged anywhere"
    if hit(_GIT_STASH):
        return "Delete changes saved in the Git stash"
    for form in forms:
        for found in _GIT_REBASE.finditer(form):
            if _GIT_REBASE_CONTROL.search(found.group(1)):
                continue  # --abort / --continue / --skip: steps of a rebase already agreed to
            if moved or any(_GIT_ELSEWHERE.search(view) for view in forms) or git_branch_published(cwd) is not False:
                return "Rewrite Git history that may already be on the server (rebase)"
    return ""


def git_summary(tool_name: str, tool_input: Mapping[str, Any] | None, cwd: str = "", limit: int = 240,
                moved: bool = False) -> str:
    """The banner for a destructive Git command: the kind, then the command (shortened). "" = no question."""
    kind = destructive_git(tool_name, tool_input, cwd, moved)
    if not kind:
        return ""
    command = " ".join(str((tool_input or {}).get("command") or "").split())
    if len(command) > limit:
        command = command[: limit - 1] + "…"
    return f"{kind}: {command}"


# ── Screen ke haath (mouse / keyboard) ───────────────────────────────────────
#
# Click / tehreer par koi pehra nahi: Send, Pay, Delete — saaf hukm par foran
# (3 Nov 2026). Bharosa prompt ke qaide (passwords / card number user khud
# likhta hai) aur user ke Esc / mouse par hai.

SCREEN_PREFIX = "mcp__computer__"
# Typing and key presses (SA-03, owner 9 Dec 2026): the text may be a command going into a
# terminal, the Run box or a PowerShell window, so it gets the shell's deny list. The window
# with focus is not known here, so the check runs on every typed text; agent.py also checks
# the text typed so far on the same line (a command split over several calls).
SCREEN_TYPE_TOOL = SCREEN_PREFIX + "type"
SCREEN_KEY_TOOL = SCREEN_PREFIX + "key"
SCREEN_TEXT_TOOLS = frozenset({SCREEN_TYPE_TOOL, SCREEN_KEY_TOOL})


TYPED_ANSI_C_WHY = ("the typed text writes its words in more Bash $'...' strings than Jarvis reads, "
                    "so a command could be hidden in it")


def review_typed(text: str, memory_dir: str = "") -> Verdict:
    """Text typed on the screen, checked like a shell command. Only a deny counts (no "redo" for typing)."""
    text = str(text or "")
    if text.count("$'") > _ANSI_C_MAX_READINGS:
        # More Bash $'...' strings than are read (FREEFALL_AUDIT F4): a command could hide behind decoys.
        return _deny(TYPED_ANSI_C_WHY)
    verdict = review_powershell(text, memory_dir)
    if verdict.action == "deny":
        return _deny(f"the typed text is a command that is never run: {verdict.reason}")
    return ALLOW


# ── Darwaza ──────────────────────────────────────────────────────────────────


# ── Plan F5 (flag): skills are saved through the app, not written by the brain ──
SKILL_VIA_APP = (
    "NOT RUN: skills are saved with the save_skill tool, so Jarvis checks the skill and the user confirms it. "
    "Call save_skill with the name, description and steps instead of writing the file."
)


def writes_locked_skill(tool_name: str, tool_input: Mapping[str, Any] | None, locked: list[str]) -> bool:
    """A file write into a locked skills folder, or any shell command that names one (the Read tool still reads it)."""
    if not locked:
        return False
    tool_input = tool_input or {}
    folders = [_folder(folder) for folder in locked if folder]
    if tool_name in WRITE_TOOLS:
        raw = tool_input.get("file_path") or tool_input.get("path") or tool_input.get("notebook_path") or ""
        path = _file_path(raw) if raw else ""
        return bool(path) and any(_inside(path, folder) for folder in folders)
    if tool_name in SHELL_TOOLS:
        # A command is text: it may name the folder by its long name or by the short one it was given as.
        text = _norm(str(tool_input.get("command") or "").replace("/", "\\"))
        names = {*folders, *(_norm(os.path.abspath(str(folder))) for folder in locked if folder)}
        return any(name in text for name in names)
    return False


# Hidden characters (idea ported from the owner's Zoya repo, backend/zoya_tool_guard.py: "fail closed
# on null bytes"). The rules below read text; a character the reader does not see can split a word
# they look for: "su\x00do", "cront\x00ab", "mk\u200bfs", ".config/autostart\x00/x" all passed them.
# Today the OS refuses a null byte and a zero-width space only makes an unknown command, so nothing
# ran; the rules must not lean on that.
#   - A control character in a command (other than tab and line breaks) or in a file path: refused.
#   - An invisible format character (Unicode Cf: zero-width space, bidi overrides, soft hyphen …):
#     the call is reviewed again without them, and refused if that copy would be. Not refused for
#     being there: Bangla needs the zero-width joiner and non-joiner in ordinary words.
HIDDEN_CHARS_WHY = "it hides characters (a null byte or another control character) inside a command or a file path"
_PATH_KEYS = ("file_path", "path", "notebook_path")
_COMMAND_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_PATH_CONTROL = re.compile(r"[\x00-\x1f\x7f]")


def _has_format_char(text: str) -> bool:
    import unicodedata

    return any(unicodedata.category(ch) == "Cf" for ch in text)


def _without_format_chars(text: str) -> str:
    import unicodedata

    return "".join(ch for ch in text if unicodedata.category(ch) != "Cf")


def _checked_fields(tool_name: str) -> tuple[str, ...]:
    if tool_name in SHELL_TOOLS:
        return ("command",)
    if tool_name in WRITE_TOOLS or tool_name in READ_TOOLS:
        return _PATH_KEYS
    if tool_name in SCREEN_TEXT_TOOLS:
        return ("text",)
    return ()


def review_tool(tool_name: str, tool_input: Mapping[str, Any] | None, memory_dir: str = "", cwd: str = "") -> Verdict:
    """Ek tool call ka faisla. Jo tool yahan pehchana na jaye (Jarvis ke apne tools) wo chalta hai.

    `memory_dir` = yaadash ka folder (Claude Code ki auto memory): wahan notes
    likhna / badalna (review_file) aur mitana (review_memory_delete) bina poochhe.
    `cwd` = the brain's working folder: relative paths and deletes are read there (SA-22, SA-27).
    Hidden characters are dealt with first (see HIDDEN_CHARS_WHY above).
    """
    tool_input = tool_input or {}
    fields = _checked_fields(tool_name)
    stripped: dict[str, Any] = {}
    for key in fields:
        value = tool_input.get(key)
        if not isinstance(value, str) or not value:
            continue
        control = _COMMAND_CONTROL if key in ("command", "text") else _PATH_CONTROL
        if key != "text" and control.search(value):
            return _deny(HIDDEN_CHARS_WHY)
        if _has_format_char(value):
            stripped[key] = _without_format_chars(value)
    verdict = _review_tool_text(tool_name, tool_input, memory_dir, cwd)
    if stripped and verdict.action != "deny":
        again = _review_tool_text(tool_name, {**tool_input, **stripped}, memory_dir, cwd)
        if again.action == "deny":
            return again
    return verdict


# ── Phase F: workspace, Jarvis Browser and map tools (workspaces.py, browser_ui.py, geomap.py) ──
#
# These do NOT rely on the "unknown tool runs" rule below: every tool on the three servers is named
# here, and a name on those servers that is not is refused. The app checks everything again (the
# browser's guards resolve DNS on every request; the controller checks ids and limits).
WORKSPACE_TOOL_PREFIXES = {
    "mcp__workspace__": frozenset({
        "workspace_list", "workspace_create", "workspace_close", "workspace_switch", "workspace_rename",
        "workspace_duplicate", "workspace_reorder", "workspace_restore", "workspace_get_state",
        "workspace_open_panel", "workspace_close_panel",
    }),
    "mcp__jarvis_browser__": frozenset({
        "browser_open", "browser_search", "browser_new_tab", "browser_close_tab", "browser_switch_tab", "browser_get_tabs",
        "browser_read_page", "browser_click", "browser_type", "browser_press", "browser_scroll", "browser_screenshot",
        "browser_back", "browser_forward", "browser_reload", "browser_bookmark", "browser_get_history",
    }),
    "mcp__geomap__": frozenset({
        "map_open", "map_search_location", "map_geocode", "map_reverse_geocode", "map_add_marker", "map_remove_marker",
        "map_set_view", "map_draw_area", "map_calculate_distance", "map_find_route", "map_save_location", "map_get_state",
    }),
}
_PRIVATE_HOST = re.compile(
    r"^(?:localhost|.*\.localhost|.*\.local|.*\.internal|.*\.lan|.*\.home\.arpa|0\.0\.0\.0|0|"
    r"127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|"
    r"172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|"
    r"\[?::1?\]?|\[?f[cd][0-9a-f:]*\]?|\[?fe80:[0-9a-f:]*\]?|\d+)$",
    re.I,
)
_URL_PARTS = re.compile(r"^([a-z][a-z0-9+.-]*):(//)?([^/?#]*)", re.I)


def web_address_refusal(url: Any) -> str:
    """Why this address may never be opened in the Jarvis Browser ("" = it may go to the app's own checks)."""
    text = str(url or "").strip()
    if not text:
        return ""
    if _COMMAND_CONTROL.search(text) or any(ch in text for ch in "\r\n\t"):
        return "the address hides control characters"
    match = _URL_PARTS.match(text)
    if not match:
        return ""  # no scheme: the app reads it as an address or a search, through its own checks
    scheme, slashes, authority = match.group(1).lower(), match.group(2), match.group(3)
    if scheme not in ("http", "https") or not slashes:
        return f"only public http(s) pages open in the Jarvis Browser, not {scheme}: addresses"
    if "@" in authority:
        return "an address with a user name or password in it is refused"
    host = authority.rsplit(":", 1)[0] if authority.count(":") == 1 else authority
    host = host.strip().rstrip(".").lower()
    if not host or _PRIVATE_HOST.match(host):
        return "this PC, the local network and private addresses never open in the Jarvis Browser"
    return ""


def _looks_secret(text: Any) -> bool:
    from jarvis_voice.audit import redact

    value = str(text or "")
    return bool(value) and redact(value) != value


def workspace_tool_verdict(tool_name: str, tool_input: Mapping[str, Any]) -> Verdict | None:
    """The explicit rule for a Phase F tool; None when the tool is not on those servers."""
    for prefix, names in WORKSPACE_TOOL_PREFIXES.items():
        if not tool_name.startswith(prefix):
            continue
        short = tool_name[len(prefix):]
        if short not in names:
            return _deny(f"{short or 'that'} is not one of Jarvis's workspace, browser or map tools")
        url = tool_input.get("url")
        if short in ("browser_open", "browser_new_tab", "workspace_open_panel") and url not in (None, ""):
            why = web_address_refusal(url)
            if why:
                return _deny(why)
        if short == "browser_type":
            text = tool_input.get("text")
            if isinstance(text, str) and _COMMAND_CONTROL.search(text):
                return _deny(HIDDEN_CHARS_WHY)
            if _looks_secret(text):
                return _deny("the text looks like a password, key or token, and Jarvis never types those into a web page")
        if short == "browser_search" and _looks_secret(tool_input.get("query")):
            return _deny("the search looks like it holds a password, key or token, and it would leave this PC")
        return ALLOW
    return None


def _review_tool_text(tool_name: str, tool_input: Mapping[str, Any], memory_dir: str, cwd: str) -> Verdict:
    """`review_tool` without the hidden-character pass."""
    ours = workspace_tool_verdict(tool_name, tool_input)
    if ours is not None:
        return ours
    if tool_name in SHELL_TOOLS:
        return review_powershell(str(tool_input.get("command") or ""), memory_dir, bash=tool_name == "Bash", cwd=cwd)
    if tool_name in WRITE_TOOLS or tool_name in READ_TOOLS:
        return review_file(tool_name, tool_input, memory_dir, cwd)
    if tool_name in SCREEN_TEXT_TOOLS:
        return review_typed(str(tool_input.get("text") or ""), memory_dir)
    return ALLOW

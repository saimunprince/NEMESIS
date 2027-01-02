"""Part of jarvis_voice/safety.py: tables and helpers for shell commands: downloaded code, readers of secrets, deletes, writes,
and deletes inside the memory folder.

Moved out of safety.py as it stood, with no change to a rule, a pattern, a reason or an order.
Nothing here reads a name that a test replaces on `jarvis_voice.safety` (ENGINE_DIR, _long_path,
_roots, ...): what reads those stays in safety.py, which imports every name of this module, so
`safety.<name>` is what it always was. Use these names through `jarvis_voice.safety`.
"""

from __future__ import annotations

import os
import re

from jarvis_voice.safety_words import IS_WINDOWS, Verdict
from jarvis_voice.safety_text import _at, _Views, _split_unquoted
from jarvis_voice.safety_paths import _WILD

# ── Shell rules besides the shared list ───────────────────────────────────────

_CONTROL_ROUTES = re.compile(r"/beta/(?:identity|approve|speaker)(?![\w-])")
_PROC_PATH = re.compile(r"/proc/(\S*)")
_BASH_SECRET_ENV = re.compile(
    r"\$\{?[#!]?(?!(?:old)?pwd\b)(?:\w*(?:key|token|secret|passw|pwd|auth|credential|cookie|session)\w*"
    r"|(?:anthropic|openai|openrouter|gemini|google_api|groq|jarvis|claude|aws_|azure_|github_|gh_|hf_|huggingface)\w*)",
    re.IGNORECASE,
)
_CONTINUED_LINE = re.compile(r"[\\^]\r?\n")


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


# A pipeline piece that only narrows what the piece before it listed (`Where-Object Name -like "Win*"`).
_PURE_FILTER = re.compile(r"^(?:where-object|where|\?)(?=[\s{]|$)")
# Wildcards a filter keeps by name: `-Filter X`, `-Include X`, `-like X` (not -Exclude / -notlike).
_KEPT_NAME = re.compile(r"\s-(?:filter|include|[ic]?like)\s+(?:'([^']*)'|\"([^\"]*)\"|([^\s|;{}()]+))")


def _kept_names(segment: str) -> list[str]:
    return [next(g for g in m.groups() if g is not None).strip().lower() for m in _KEPT_NAME.finditer(segment)]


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


_RECURSIVE_COPY = re.compile(
    r"\brobocopy\b[^\n;|]*\s/(?:s|e|mir)\b|\bxcopy\b[^\n;|]*\s/[se]\b|\bcopy-item\b[^\n;|]*\s-r\w*"
    r"|\bcp\b[^\n;|]*\s-[a-z]*[ra]|\brsync\b[^\n;|]*\s-[a-z]*[ra]|\bzip\b[^\n;|]*\s-[a-z]*r|\b7z\s+[au]\b"
    r"|\btar\b|\bcompress-archive\b|\bditto\b"
)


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

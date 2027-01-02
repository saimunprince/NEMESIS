"""Part of jarvis_voice/safety.py: paths in comparable form: wildcards, the folder lists, and the tables that name secret files
and Jarvis's own data.

Moved out of safety.py as it stood, with no change to a rule, a pattern, a reason or an order.
Nothing here reads a name that a test replaces on `jarvis_voice.safety` (ENGINE_DIR, _long_path,
_roots, ...): what reads those stays in safety.py, which imports every name of this module, so
`safety.<name>` is what it always was. Use these names through `jarvis_voice.safety`.
"""

from __future__ import annotations

import ntpath
import os
import re

from typing import Any, Iterable

from jarvis_voice.safety_words import IS_WINDOWS
from jarvis_voice.safety_text import _home, _env_value, _loopback_share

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


# A cmd-style switch (/s, /q, /mt:8); a longer /word is a rooted path in PowerShell.
_SHORT_SWITCH = re.compile(r"/[a-z?]{1,2}(?::\S*)?", re.IGNORECASE)
_DRIVE_FORM = re.compile(r"^/(?:mnt/|cygdrive/)?([a-z])(?=/|$)(.*)$", re.IGNORECASE)


def _join_here(here: str, name: str) -> str:
    """`name` inside the working folder (a bare drive means its root)."""
    if re.fullmatch(r"[a-z]:", here):
        here += "\\"
    return ntpath.join(here, name)


_CD_VERBS = ("cd", "chdir", "set-location", "sl", "push-location", "pushd")
_CD_SKIP = ("/d", "-path", "-literalpath", "-lp", "--")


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


_HOME_KEEP_WIN = ("Desktop", "Documents", "Downloads", "Pictures", "Videos", "Music", "OneDrive")
_HOME_KEEP_POSIX = ("Desktop", "Documents", "Downloads", "Pictures", "Videos", "Music", "Library", ".config",
                    ".local", os.path.join(".local", "share"), ".cache", ".mozilla", ".var", "snap")
_POSIX_ROOTS = ("/home", "/Users", "/root", "/var", "/mnt", "/media", "/srv", "/run")
_LINUX_TREES = ("/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32", "/etc", "/boot", "/opt", "/snap",
                "/var/lib", "/root", "/sys", "/proc")
_MAC_TREES = ("/System", "/Library", "/Applications", "/usr", "/bin", "/sbin", "/etc", "/private/etc", "/opt")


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
_LINUX_SECRET = re.compile(r"\\\.local\\share\\keyrings(?:\\|$)|kwalletd|\\\.pki\\nssdb(?:\\|$)|(?:^|\\)(?:shadow|gshadow|sudoers)$")
_MAC_SECRET = re.compile(r"\\library\\keychains\\|\.keychain(?:-db)?$")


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

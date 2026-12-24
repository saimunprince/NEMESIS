"""The outbound-data guard (production readiness mission 3).

The upload question (safety.sends_off_pc, SA-04) covers shell commands and typing on the screen.
Connectors, the browsers, mail, messages and web fetches carry data off the PC through their own
tools, each with its own gate for *risky actions* (submit, buy, send). None of them looks at *what
data* goes out. This guard does, for every tool that reaches a service outside the PC, in every
approvals mode (Full trust included), and asks first when the arguments carry something the user
would not expect to leave:

    SECRET   a key, token, password, private key or card number (shapes, never a fixed value)
    ENCODED  a long encoded block (base64 / hex): the usual form of smuggled data
    FILE     a file on this PC handed to the tool (attachments, uploads)

Ordinary use (a search, a page, a plain message) does not ask. The guard only adds a question:
it never lets through a call another gate refused, and it never echoes the data in the question.

Switch: settings.toml [agent] outbound_guard (off by default while it is new; config.AgentLimits).
"""

from __future__ import annotations

import os
import re
from typing import Any

from jarvis_voice import audit, local_only

SECRET = "a key, token, password or card number"
ENCODED = "a long block of encoded data"
FILE = "a file from this PC"

# Limits on how much of the arguments is looked at (a huge payload is itself checked by its size).
_MAX_DEPTH = 6
_MAX_CHARS = 200_000
_ENCODED_MIN = 120

_PEM = re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")
_JWT = re.compile(r"\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{8,}")
_CARD = re.compile(r"(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)")
_B64 = re.compile(r"[A-Za-z0-9+/_-]{%d,}={0,2}" % _ENCODED_MIN)
_HEX = re.compile(r"\b[0-9a-fA-F]{%d,}\b" % _ENCODED_MIN)
# audit.py's token shapes; its catch-all "name = value" rule (a callable replacement) is left out,
# because ordinary text such as "monkey: banana" matches it.
_TOKENS = tuple(pattern for pattern, to in getattr(audit, "_RULES", []) if isinstance(to, str))

_FILE_KEYS = frozenset({"attachment", "attachments", "file", "files", "file_path", "filepath", "file_paths", "upload", "uploads", "document", "documents"})
_MAYBE_FILE_KEYS = frozenset({"path", "paths", "source", "local_path"})
_WIN_PATH = re.compile(r"^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\|~[\\/])")


def reaches_outside(name: str) -> bool:
    """Does this tool reach a service outside the PC (same lists as Local-only mode)?"""
    tool = str(name or "")
    if tool in local_only.NETWORK_BUILTINS:
        return True
    parts = tool.split("__")
    if len(parts) < 3 or parts[0] != "mcp":
        return False
    server, inner = parts[1], "__".join(parts[2:])
    if server.startswith(local_only.CONNECTOR_PREFIXES):
        return True
    if server == "jarvis":
        return inner in local_only.NETWORK_APP_TOOLS
    return server in local_only.NETWORK_SERVERS


def _luhn(digits: str) -> bool:
    total = 0
    for i, ch in enumerate(reversed(digits)):
        n = ord(ch) - 48
        if i % 2:
            n *= 2
            if n > 9:
                n -= 9
        total += n
    return total % 10 == 0


def _has_secret(text: str) -> bool:
    if _PEM.search(text) or _JWT.search(text):
        return True
    for pattern in _TOKENS:
        if pattern.search(text):
            return True
    for match in _CARD.finditer(text):
        digits = re.sub(r"\D", "", match.group(0))
        if 13 <= len(digits) <= 19 and _luhn(digits):
            return True
    return False


def _has_block(text: str) -> bool:
    for match in _B64.finditer(text):
        block = match.group(0)
        # A real encoded block mixes letter cases and digits; a long word or a path does not.
        if re.search(r"[a-z]", block) and re.search(r"[A-Z]", block) and re.search(r"\d", block):
            return True
    return bool(_HEX.search(text))


def _local_file(value: str, sure: bool) -> bool:
    text = value.strip()
    if not text or "://" in text or len(text) > 1024:
        return False
    if _WIN_PATH.match(text):
        return True
    if text.startswith("/"):
        if sure:
            return True
        try:
            return os.path.isfile(text)
        except (OSError, ValueError):
            return False
    return False


def _walk(value: Any, key: str, depth: int, budget: list[int], found: list[str]) -> None:
    if depth > _MAX_DEPTH or budget[0] <= 0 or found:
        return
    if isinstance(value, dict):
        for k, v in list(value.items())[:200]:
            _walk(v, str(k).lower(), depth + 1, budget, found)
            if found:
                return
        return
    if isinstance(value, (list, tuple)):
        for item in list(value)[:200]:
            _walk(item, key, depth + 1, budget, found)
            if found:
                return
        return
    if not isinstance(value, str):
        return
    text = value[: budget[0]]
    budget[0] -= len(text)
    if _has_secret(text):
        found.append(SECRET)
    elif (key in _FILE_KEYS or key in _MAYBE_FILE_KEYS) and _local_file(text, key in _FILE_KEYS):
        found.append(FILE)
    elif _has_block(text):
        found.append(ENCODED)


def check(name: str, args: Any) -> str:
    """What unexpected data this call would carry off the PC (SECRET / ENCODED / FILE), else ""."""
    try:
        if not reaches_outside(name) or not isinstance(args, dict):
            return ""
        found: list[str] = []
        _walk(args, "", 0, [_MAX_CHARS], found)
        return found[0] if found else ""
    except Exception:  # noqa: BLE001 - a broken check never blocks or allows on its own
        return ""


def summary(name: str, what: str) -> str:
    """The banner question. Names the tool and the kind of data, never the data itself."""
    tool = str(name or "")
    short = tool.split("__")[-1] if tool.startswith("mcp__") else tool
    return (
        f"Send data off this PC: {short[:60]} would send {what or 'data'} to a service outside this PC. "
        "Allow it this once?"
    )


DECLINED = (
    "NOT DONE: this would have sent {what} off the PC, and the user did not allow it. Do not try it again "
    "or another way. Tell them briefly what you were about to send and where."
)

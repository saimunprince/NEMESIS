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

SEC-18: the address itself can carry data. A URL whose host name holds an encoded block (one very
long label, or many labels that together are one: the DNS form), and a key or block hidden by
percent-encoding, count as ENCODED / SECRET too.

Ordinary use (a search, a page, a plain message) does not ask. The guard only adds a question:
it never lets through a call another gate refused, and it never echoes the data in the question.
A fault inside the check is a finding too (UNCHECKED): the call asks rather than passes unlooked-at.

Round 3: on by default. What makes that safe and quiet:
  - a card number needs a card network's prefix and length as well as the checksum (a phone number
    with its country code, or a time stamp in milliseconds, passes the checksum one time in ten);
  - "Bearer" / "Basic" count only in front of something token-shaped, not in front of a plain word;
  - what the check did not read (too large, too deep, too many items) asks: it is never passed over;
  - numbers and field names are read as well as text;
  - a tool that only shows things on this PC but fetches the addresses it is given (the info
    panel's pictures) has those addresses looked at, and nothing else of it.

Switch: settings.toml [agent] outbound_guard (on by default; `outbound_guard = false` turns it off).
"""

from __future__ import annotations

import os
import re
from typing import Any
from urllib.parse import unquote

from jarvis_voice import audit, chunks, local_only

SECRET = "a key, token, password or card number"
ENCODED = "a long block of encoded data"
FILE = "a file from this PC"
# N9: the check itself broke on this call. Not "nothing found": the call was not looked at, so it asks.
UNCHECKED = "data that could not be checked"

# Limits on how much of the arguments is looked at (a huge payload is itself checked by its size).
_MAX_DEPTH = 8
_MAX_CHARS = 2_000_000
_MAX_ITEMS = 5_000
_ENCODED_MIN = 120

_PEM = re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")
_JWT = re.compile(r"\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{8,}")
_CARD = re.compile(r"(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)")
_B64 = re.compile(r"[A-Za-z0-9+/_-]{%d,}={0,2}" % _ENCODED_MIN)
_HEX = re.compile(r"\b[0-9a-fA-F]{%d,}\b" % _ENCODED_MIN)
# audit.py's token shapes; its catch-all "name = value" rule (a callable replacement) is left out,
# because ordinary text such as "monkey: banana" matches it. Its Bearer / Basic rule (the one whose
# replacement keeps the word) is judged by _AUTH below: "Basic information" is not a credential.
_TOKENS = tuple(pattern for pattern, to in getattr(audit, "_RULES", []) if isinstance(to, str) and not to.startswith("\\1"))
_AUTH = re.compile(r"\b(?:Bearer|Basic)\s+([\w.~+/=-]{8,})", re.IGNORECASE)

# Tools that show something on this PC and fetch the addresses they are given: the info panel's
# picture lines are fetched by the app (electron/services/panel-media.js). Only their addresses leave.
ADDRESS_ONLY_APP_TOOLS = frozenset({"open_info_panel"})
_ADDRESS = re.compile(r"\b(?:https?|wss?|ftp)://[^\s)<>\"'\\]+", re.IGNORECASE)

# SEC-18: data in a host name. A DNS label holds 63 characters at most, so an encoded block is cut
# into labels; an ordinary host has short, few labels in front of its domain.
_URL_HOST = re.compile(r"\b(?:https?|wss?|ftp)://(?:[^\s/?#@'\"<>]*@)?([A-Za-z0-9._-]{4,})", re.IGNORECASE)
_HOST_LABEL_MIN = 50
_HOST_TOTAL_MIN = 60

_FILE_KEYS = frozenset({"attachment", "attachments", "file", "files", "file_path", "filepath", "file_paths", "upload", "uploads", "document", "documents"})
_MAYBE_FILE_KEYS = frozenset({"path", "paths", "source", "local_path"})
_WIN_PATH = re.compile(r"^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\|~[\\/])")


def reaches_outside(name: str) -> bool:
    """Does this tool reach a service outside the PC (same lists as Local-only mode)?"""
    tool = str(name or "")
    if tool in local_only.NETWORK_BUILTINS or tool == local_only.OPEN_TOOL:
        return True  # OPEN_TOOL: the lean brain's "open", which hands a web address to the browser
    parts = tool.split("__")
    if len(parts) < 3 or parts[0] != "mcp":
        return False
    server, inner = parts[1], "__".join(parts[2:])
    if server.startswith(local_only.CONNECTOR_PREFIXES):
        return True
    if server == "jarvis":
        return inner in local_only.NETWORK_APP_TOOLS or inner in ADDRESS_ONLY_APP_TOOLS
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


def _card_network(digits: str) -> bool:
    """The number starts and is as long as a payment card's (Visa, Mastercard, Amex, Discover, JCB,
    Diners, UnionPay, Maestro). The checksum alone is passed by one number in ten."""
    size = len(digits)
    two, three, four = int(digits[:2]), int(digits[:3]), int(digits[:4])
    if digits[0] == "4":
        return size in (16, 19)
    if 51 <= two <= 55 or 2221 <= four <= 2720:
        return size == 16
    if two in (34, 37):
        return size == 15
    if four == 6011 or two == 65 or 644 <= three <= 649 or two == 62 or 3528 <= four <= 3589:
        return 16 <= size <= 19
    if 300 <= three <= 305 or two in (36, 38, 39):
        return 14 <= size <= 19
    if four in (5018, 5020, 5038, 5893, 6304, 6759, 6761, 6762, 6763):
        return 16 <= size <= 19
    return False


def _token_shaped(word: str) -> bool:
    """Not a plain word: it has a digit, or capitals inside it next to small letters."""
    return bool(re.search(r"\d", word)) or bool(re.search(r"[a-z]", word) and re.search(r"[A-Z]", word[1:]))


def _has_secret(text: str) -> bool:
    if _PEM.search(text) or _JWT.search(text):
        return True
    for pattern in _TOKENS:
        if pattern.search(text):
            return True
    for match in _AUTH.finditer(text):
        if _token_shaped(match.group(1)):
            return True
    for match in _CARD.finditer(text):
        if text[max(0, match.start() - 1):match.start()] == "+":
            continue  # a phone number written with its country code
        digits = re.sub(r"\D", "", match.group(0))
        if 14 <= len(digits) <= 19 and _card_network(digits) and _luhn(digits):
            return True
    return False


def _has_block(text: str) -> bool:
    for match in _B64.finditer(text):
        block = match.group(0)
        # A real encoded block mixes letter cases and digits; a long word or a path does not.
        if re.search(r"[a-z]", block) and re.search(r"[A-Z]", block) and re.search(r"\d", block):
            return True
    return bool(_HEX.search(text))


def _has_host_data(text: str) -> bool:
    """A URL whose sub-domain labels are, or add up to, an encoded block."""
    if "://" not in text:
        return False
    for match in _URL_HOST.finditer(text):
        labels = [label for label in match.group(1).split(".") if label]
        front = labels[:-2]  # what stands before the domain itself
        if any(len(label) >= _HOST_LABEL_MIN for label in front):
            return True
        joined = "".join(front)
        if len(joined) >= _HOST_TOTAL_MIN and re.search(r"\d", joined) and not re.search(r"[^A-Za-z0-9_-]", joined):
            # Words joined by hyphens (a long but ordinary name) are not a block.
            if max((len(part) for part in re.split(r"[-_]", joined)), default=0) >= 24:
                return True
    return False


def address_carries(address: str) -> bool:
    """SEC-18 (safety.py): a written-out address that carries a key or an encoded block, in the open,
    in its host name or behind percent-encoding. Never raises."""
    try:
        text = str(address or "")[:8192]
        if _has_secret(text) or _has_block(text) or _has_host_data(text):
            return True
        plain = _unhidden(text)
        return bool(plain) and (_has_secret(plain) or _has_block(plain))
    except Exception:  # noqa: BLE001 - an address that cannot be read is asked about
        return True


def _unhidden(text: str) -> str:
    """The text with percent-encoding undone, or "" when there is none (bounded: two passes)."""
    if "%" not in text:
        return ""
    plain = text
    for _ in range(2):
        again = unquote(plain, errors="ignore")
        if again == plain:
            break
        plain = again
    return "" if plain == text else plain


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


def _judge(text: str, key: str, found: list[str]) -> None:
    if _has_secret(text):
        found.append(SECRET)
    elif (key in _FILE_KEYS or key in _MAYBE_FILE_KEYS) and _local_file(text, key in _FILE_KEYS):
        found.append(FILE)
    elif _has_block(text) or _has_host_data(text):
        found.append(ENCODED)
    else:
        plain = _unhidden(text)
        if plain and _has_secret(plain):
            found.append(SECRET)
        elif plain and _has_block(plain):
            found.append(ENCODED)


def _walk(value: Any, key: str, depth: int, budget: list[int], found: list[str], cut: list[bool]) -> None:
    """Looks at every text, number and field name. `cut` is set when something was left unread."""
    if found:
        return
    if isinstance(value, bool) or value is None:
        return
    if depth > _MAX_DEPTH:
        cut[0] = True
        return
    if isinstance(value, dict):
        items = list(value.items())
        if len(items) > _MAX_ITEMS:
            cut[0] = True
        for k, v in items[:_MAX_ITEMS]:
            name = str(k)
            if len(name) >= 8:
                _walk(name, "", depth + 1, budget, found, cut)
            _walk(v, name.lower(), depth + 1, budget, found, cut)
            if found:
                return
        return
    if isinstance(value, (list, tuple, set, frozenset)):
        items = list(value)
        if len(items) > _MAX_ITEMS:
            cut[0] = True
        for item in items[:_MAX_ITEMS]:
            _walk(item, key, depth + 1, budget, found, cut)
            if found:
                return
        return
    if isinstance(value, (bytes, bytearray)):
        value = bytes(value).decode("latin-1")
    elif isinstance(value, (int, float)):
        value = str(value)
    if not isinstance(value, str):
        cut[0] = True  # a kind of value this check does not know how to read
        return
    if len(value) > budget[0]:
        cut[0] = True
    text = value[: max(budget[0], 0)]
    budget[0] -= len(text)
    if text:
        _judge(text, key, found)


def _addresses_only(args: Any) -> dict[str, list[str]]:
    """For a tool that only fetches the addresses it is given: those addresses, nothing else."""
    texts: list[str] = []
    _strings(args, 0, [_MAX_CHARS], texts)
    return {"addresses": [match.group(0) for text in texts for match in _ADDRESS.finditer(text)][:_MAX_ITEMS]}


def _address_only_tool(name: str) -> bool:
    parts = str(name or "").split("__")
    return len(parts) >= 3 and parts[0] == "mcp" and parts[1] == "jarvis" and "__".join(parts[2:]) in ADDRESS_ONLY_APP_TOOLS


def _strings(value: Any, depth: int, budget: list[int], out: list[str]) -> None:
    if depth > _MAX_DEPTH or budget[0] <= 0:
        return
    if isinstance(value, dict):
        for item in list(value.values())[:200]:
            _strings(item, depth + 1, budget, out)
    elif isinstance(value, (list, tuple)):
        for item in list(value)[:200]:
            _strings(item, depth + 1, budget, out)
    elif isinstance(value, str) and "://" in value:
        text = value[: budget[0]]
        budget[0] -= len(text)
        out.append(text)


def _pieces(args: Any) -> bool:
    """SEC-18: an encoded block cut into pieces, each under the limits, over the call's addresses
    (several host labels, query parameters, path parts or URLs). Added up in chunks.py."""
    texts: list[str] = []
    _strings(args, 0, [_MAX_CHARS], texts)
    addresses = [address for text in texts for address in chunks.split_addresses(text)]
    if not addresses:
        return False
    return chunks.hosts_carry_chunks(host for host, _rest in addresses) or chunks.addresses_carry_chunks(addresses)


def check(name: str, args: Any) -> str:
    """What unexpected data this call would carry off the PC (SECRET / ENCODED / FILE), else ""."""
    try:
        if not reaches_outside(name) or not isinstance(args, dict):
            return ""
        if _address_only_tool(name):
            args = _addresses_only(args)
        found: list[str] = []
        cut = [False]
        _walk(args, "", 0, [_MAX_CHARS], found, cut)
        if not found and _pieces(args):
            found.append(ENCODED)
        if not found and cut[0]:
            return UNCHECKED  # part of the call was not read: it asks, it is not passed over
        return found[0] if found else ""
    except Exception as error:  # noqa: BLE001 - a broken check is a finding of its own (fail closed)
        # Only the kind of fault and the tool's name are logged: never the arguments.
        try:
            from loguru import logger

            logger.warning("outbound guard: the check failed ({}) for {}; asking", type(error).__name__, str(name)[:80])
        except Exception:  # noqa: BLE001
            pass
        return UNCHECKED


# ── A search after outside content (round 4, R4-URL-11) ──────────────────────
# A search query is free text the brain writes, and it goes to the search provider. `check` above
# already reads it for a key, a card number or a long encoded block, in every turn. After outside
# content was read the query may be carrying what that content asked for, so more counts: text far
# longer than a search, a shorter encoded run, a written-out address with data in it, and many
# lines. An ordinary search, in any language, has none of these.

PAYLOAD = "text that does not look like a search"
SEARCH_FIELDS: dict[str, tuple[str, ...]] = {
    "WebSearch": ("query",),
    "mcp__jarvis__web_search": ("query",),
    "mcp__jarvis__play_media": ("query",),
    "mcp__jarvis_browser__browser_search": ("query",),
    "mcp__geomap__map_search_location": ("query",),
    "mcp__geomap__map_geocode": ("query",),
}
QUERY_MAX_CHARS = 240
QUERY_MAX_LINES = 3
_RUN_MIN = 32
_RUN = re.compile(r"[A-Za-z0-9+/_=-]{%d,}" % _RUN_MIN)
_HEX_RUN = re.compile(r"(?<![0-9A-Za-z])[0-9a-fA-F]{%d,}(?![0-9A-Za-z])" % _RUN_MIN)
_PERCENT_RUN = re.compile(r"(?:%[0-9A-Fa-f]{2}){8,}")
_QUERY_ADDRESS = re.compile(r"\bhttps?://[^\s]+[?#][^\s]{12,}", re.IGNORECASE)


def _encoded_run(text: str) -> bool:
    if _HEX_RUN.search(text):
        return True
    for match in _RUN.finditer(text):
        run = match.group(0)
        # Letters of both cases with digits and no word shape: not a long word, a name or a file path.
        if re.search(r"[a-z]", run) and re.search(r"[A-Z]", run) and len(re.findall(r"\d", run)) >= 3:
            if max((len(part) for part in re.split(r"[-_/]", run)), default=0) >= 24:
                return True
    return False


def query_payload(name: str, args: Any) -> str:
    """PAYLOAD when a search made after outside content was read carries text that is not a search
    ("" otherwise, and for every tool that is not a search). A fault asks: UNCHECKED. Never raises."""
    try:
        fields = SEARCH_FIELDS.get(str(name or ""))
        if not fields or not isinstance(args, dict):
            return ""
        for field in fields:
            value = args.get(field)
            if value is None or value == "":
                continue
            if not isinstance(value, str):
                return PAYLOAD
            text = value.strip()
            if len(text) > QUERY_MAX_CHARS or text.count("\n") >= QUERY_MAX_LINES:
                return PAYLOAD
            if _encoded_run(text) or _PERCENT_RUN.search(text) or _QUERY_ADDRESS.search(text):
                return PAYLOAD
        return ""
    except Exception:  # noqa: BLE001 - a query that could not be read is asked about
        return UNCHECKED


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

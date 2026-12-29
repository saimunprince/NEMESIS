"""SEC-18: data cut into pieces that each stay under a guard's threshold.

One encoded block of 120 characters in an address asks (outbound.check, safety.sends_off_pc). The same
block cut into four short pieces, each in its own host label, query parameter, path part or request,
did not. These two functions add the pieces up: over every address of one command or one tool call.

Pure text work, no imports from the rest of the engine (safety.py and outbound.py both use it).

What it cannot see is stated where it is used: pieces shorter than the piece limits below, pieces
that look like words, pieces spread over different domains, and pieces spread over several commands.
"""

from __future__ import annotations

import re
from urllib.parse import unquote

HOST_PIECE_MIN = 10      # a host label shorter than this is a name (www, api, web12), not a piece
HOST_TOTAL_MIN = 60      # pieces under one domain that add up to this are a block
ADDRESS_PIECE_MIN = 16   # a query value or path part shorter than this is an id, not a piece
ADDRESS_TOTAL_MIN = 120  # the single-block threshold of outbound.py

_LABEL = re.compile(r"^[A-Za-z0-9_]+$")
_PIECE = re.compile(r"^[A-Za-z0-9+/_=-]+$")
_HEX = re.compile(r"^[0-9a-fA-F]+$")
_BASE32 = re.compile(r"^[a-z2-7]+=*$|^[A-Z2-7]+=*$")
_ADDRESS = re.compile(r"\b(?:https?|wss?|ftp)://(?:[^\s/?#@'\"<>]*@)?([^\s/?#'\"<>]*)([^\s'\"<>]*)", re.IGNORECASE)


def _mixed(text: str) -> bool:
    return bool(re.search(r"\d", text)) and bool(re.search(r"[A-Za-z]", text))


def _host_piece(label: str) -> bool:
    if len(label) < HOST_PIECE_MIN or not _LABEL.match(label):
        return False
    return _mixed(label) or len(label) >= 24


def hosts_carry_chunks(hosts) -> bool:
    """Do the sub-domain labels of these host names, added up per domain, make an encoded block?"""
    by_domain: dict[str, list[str]] = {}
    for host in list(hosts)[:400]:
        labels = [label for label in str(host).strip(".").split(".") if label]
        if len(labels) < 3:
            continue
        seen = by_domain.setdefault(".".join(labels[-2:]).lower(), [])
        for label in labels[:-2]:
            if _host_piece(label) and label not in seen:
                seen.append(label)
    return any(len(pieces) >= 2 and sum(map(len, pieces)) >= HOST_TOTAL_MIN for pieces in by_domain.values())


def _address_piece(value: str) -> bool:
    if len(value) < ADDRESS_PIECE_MIN or not _PIECE.match(value):
        return False
    if _HEX.match(value):
        return _mixed(value)
    if _BASE32.match(value):
        return _mixed(value)
    return bool(re.search(r"[a-z]", value)) and bool(re.search(r"[A-Z]", value)) and bool(re.search(r"\d", value))


def split_addresses(text: str) -> list[tuple[str, str]]:
    """(host, rest) of every web address in a text."""
    return [(m.group(1), m.group(2)) for m in _ADDRESS.finditer(text[:200_000])]


def addresses_carry_chunks(addresses) -> bool:
    """Do the query values and path parts of these (host, rest) addresses, added up per host, make a block?"""
    by_host: dict[str, list[str]] = {}
    for host, rest in list(addresses)[:400]:
        seen = by_host.setdefault(str(host).lower(), [])
        for part in re.split(r"[/?&#;,]", str(rest)[:20_000]):
            value = part.split("=", 1)[1] if "=" in part else part
            if "%" in value:
                value = unquote(value, errors="ignore")
            if _address_piece(value) and value not in seen:
                seen.append(value)
    return any(len(pieces) >= 2 and sum(map(len, pieces)) >= ADDRESS_TOTAL_MIN for pieces in by_host.values())

"""Guarded web fetch for deep research (W3).

Only public web pages are fetched — never this PC, the home network or cloud
metadata endpoints — whatever a search result or a redirect points at:

  - http / https only, no user:password@ in the URL;
  - the host is resolved here and EVERY address must be global
    (`ipaddress.is_global`); the connection then goes to that vetted address
    (no second DNS lookup, so DNS rebinding cannot swap in a private address);
  - each redirect is checked the same way, at most MAX_REDIRECTS;
  - connect/read timeouts and an overall deadline;
  - at most MAX_BYTES of body (the rest is cut, `truncated=True`);
  - only text/html and text/plain responses are accepted (and application/pdf when
    the caller asks for it with `allow_pdf=True`: the raw bytes come back in `data`).

Standard library only (http.client, socket, ssl, ipaddress). Synchronous: call it
through `asyncio.to_thread` from async code.
"""

from __future__ import annotations

import http.client
import ipaddress
import re
import socket
import ssl
import time
import zlib
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urljoin, urlsplit

MAX_REDIRECTS = 5
MAX_BYTES = 2 * 1024 * 1024
TIMEOUT_SECS = 10.0
DEADLINE_SECS = 25.0
ALLOWED_TYPES = ("text/html", "text/plain")
PDF_TYPE = "application/pdf"
REDIRECT_CODES = frozenset({301, 302, 303, 307, 308})
# Generic browser-like agent: some sites refuse unknown clients. Nothing personal in it.
USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
_CHUNK = 64 * 1024


class FetchError(Exception):
    """The page could not be fetched (network, status, type)."""


class UnsafeURL(FetchError):
    """The URL (or a redirect) points somewhere we never fetch."""


@dataclass
class Page:
    url: str                  # the URL asked for
    final_url: str            # after redirects
    status: int
    content_type: str         # e.g. "text/html"
    text: str                 # decoded body
    truncated: bool = False
    redirects: list[str] = field(default_factory=list)
    data: bytes = b""         # raw body of a PDF (allow_pdf=True); empty for text pages


@dataclass
class Raw:
    """What one HTTP request returned (before any policy is applied)."""

    status: int
    headers: dict[str, str]   # lower-case names
    body: bytes
    truncated: bool = False


Resolver = Callable[[str, int], list[str]]
Requester = Callable[[str, str, float], Raw]   # (url, vetted ip, timeout) -> Raw
Allow = Callable[[ipaddress.IPv4Address | ipaddress.IPv6Address], bool]


# ── Address policy ───────────────────────────────────────────────────────────


_NAT64 = ipaddress.ip_network("64:ff9b::/96")


def is_public(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    """True only for globally routable addresses.

    IPv6 forms that carry an IPv4 address are judged by that IPv4 address: IPv4-mapped
    (::ffff:a.b.c.d), NAT64 64:ff9b::/96 (on a NAT64 network 64:ff9b::a00:1 reaches
    10.0.0.1, yet Python calls it global — E-20) and 6to4 2002::/16.
    """
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.ipv4_mapped is not None:
            ip = ip.ipv4_mapped
        elif ip in _NAT64:
            ip = ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF)
        elif ip.sixtofour is not None:
            ip = ip.sixtofour
    return bool(ip.is_global) and not ip.is_multicast


def default_resolve(host: str, port: int) -> list[str]:
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except socket.gaierror as error:
        raise FetchError(f"could not resolve {host}: {error}") from error
    seen: list[str] = []
    for info in infos:
        address = str(info[4][0]).split("%", 1)[0]
        if address not in seen:
            seen.append(address)
    return seen


def check_url(url: str) -> tuple[str, str, int]:
    """(scheme, host, port) of an allowed URL shape, else UnsafeURL."""
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError as error:
        raise UnsafeURL(f"bad URL: {error}") from error
    scheme = (parts.scheme or "").lower()
    if scheme not in ("http", "https"):
        raise UnsafeURL(f"only http/https URLs are fetched (got {scheme or 'none'})")
    if parts.username or parts.password:
        raise UnsafeURL("URLs with credentials are not fetched")
    host = (parts.hostname or "").strip().rstrip(".")
    if not host:
        raise UnsafeURL("URL has no host")
    return scheme, host, port or (443 if scheme == "https" else 80)


def vet(url: str, resolve: Resolver = default_resolve, allow: Allow = is_public) -> str:
    """Check a URL and return the one address to connect to. Raises UnsafeURL."""
    _scheme, host, port = check_url(url)
    try:
        literal = ipaddress.ip_address(host)
        addresses = [str(literal)]
    except ValueError:
        if host.lower() == "localhost" or host.lower().endswith(".localhost"):
            raise UnsafeURL("localhost is never fetched") from None
        addresses = resolve(host, port)
    if not addresses:
        raise FetchError(f"no address for {host}")
    for address in addresses:
        try:
            ip = ipaddress.ip_address(address)
        except ValueError:
            raise UnsafeURL(f"{host} resolved to a strange address") from None
        if not allow(ip):
            raise UnsafeURL(f"{host} points to a non-public address ({ip})")
    return addresses[0]


# ── One request to a vetted address ──────────────────────────────────────────


class _PinnedHTTP(http.client.HTTPConnection):
    def __init__(self, host: str, ip: str, port: int, timeout: float) -> None:
        super().__init__(host, port, timeout=timeout)
        self._ip = ip

    def connect(self) -> None:
        self.sock = socket.create_connection((self._ip, self.port), self.timeout)


class _PinnedHTTPS(http.client.HTTPSConnection):
    def __init__(self, host: str, ip: str, port: int, timeout: float) -> None:
        super().__init__(host, port, timeout=timeout, context=ssl.create_default_context())
        self._ip = ip

    def connect(self) -> None:
        sock = socket.create_connection((self._ip, self.port), self.timeout)
        # Certificate and SNI are checked against the real host name.
        self.sock = self._context.wrap_socket(sock, server_hostname=self.host)


def default_request(url: str, ip: str, timeout: float, deadline_at: float | None = None) -> Raw:
    """One GET to the vetted address. `deadline_at` (time.monotonic()) bounds the whole body read (E-17)."""
    scheme, host, port = check_url(url)
    parts = urlsplit(url)
    path = parts.path or "/"
    if parts.query:
        path = f"{path}?{parts.query}"
    connection_type = _PinnedHTTPS if scheme == "https" else _PinnedHTTP
    connection = connection_type(host, ip, port, timeout)
    try:
        connection.request("GET", path, headers={
            "User-Agent": USER_AGENT,
            "Accept": "text/html,text/plain;q=0.9,application/pdf;q=0.8,*/*;q=0.1",
            "Accept-Encoding": "gzip, deflate",
            "Accept-Language": "en;q=0.9",
            "Connection": "close",
        })
        response = connection.getresponse()
        headers = {name.lower(): value for name, value in response.getheaders()}
        if response.status in REDIRECT_CODES:
            return Raw(response.status, headers, b"")
        body, truncated = _read_capped(
            response, headers.get("content-encoding", ""), deadline_at, timeout,
            lambda left: connection.sock.settimeout(left) if connection.sock is not None else None,
        )
        return Raw(response.status, headers, body, truncated)
    except (OSError, http.client.HTTPException, ssl.SSLError) as error:
        raise FetchError(f"{type(error).__name__}: {error}") from error
    finally:
        connection.close()


def _read_capped(
    response: Any,
    encoding: str,
    deadline_at: float | None = None,
    timeout: float = TIMEOUT_SECS,
    set_timeout: Callable[[float], Any] | None = None,
) -> tuple[bytes, bool]:
    """Read at most MAX_BYTES of (decompressed) body, and stop at `deadline_at`.

    The socket timeout alone applies per read(): a server sending one byte every few
    seconds would hold the worker forever. So the deadline is checked before every read,
    and each read may wait only for the time that is left (E-17).
    """
    encoding = encoding.strip().lower()
    decoder = None
    if encoding == "gzip":
        decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
    elif encoding == "deflate":
        decoder = zlib.decompressobj()
    elif encoding not in ("", "identity"):
        raise FetchError(f"unsupported content encoding {encoding}")
    out = bytearray()
    read_some = getattr(response, "read1", None) or response.read

    def wait_left() -> None:
        if deadline_at is None:
            return
        left = deadline_at - time.monotonic()
        if left <= 0:
            raise FetchError("took too long")
        if set_timeout is not None:
            set_timeout(max(0.05, min(timeout, left)))

    while len(out) < MAX_BYTES:
        wait_left()
        # read1: at most one socket read, so the deadline is checked between trickles
        # (a buffered read(n) keeps waiting until n bytes have come).
        chunk = read_some(_CHUNK)
        if not chunk:
            break
        if decoder is None:
            out.extend(chunk)
            continue
        # Decompress with a cap, then keep feeding what the cap left unread
        # (`unconsumed_tail`) before the next network read — dropping it corrupted the text.
        data = chunk
        while data and len(out) <= MAX_BYTES:
            try:
                piece = decoder.decompress(data, MAX_BYTES + 1 - len(out))
            except zlib.error as error:
                raise FetchError(f"bad compressed body: {error}") from error
            out.extend(piece)
            if not piece and decoder.unconsumed_tail == data:
                break  # no progress (should not happen with max_length > 0): never spin
            data = decoder.unconsumed_tail
    more = False
    if len(out) == MAX_BYTES:
        if decoder is not None and decoder.unconsumed_tail:
            more = True
        else:
            wait_left()
            more = bool(response.read(1))
    truncated = len(out) > MAX_BYTES or more
    return bytes(out[:MAX_BYTES]), truncated


# ── Decoding ─────────────────────────────────────────────────────────────────

_META_CHARSET = re.compile(rb"""<meta[^>]+charset=["']?([A-Za-z0-9_\-]+)""", re.IGNORECASE)


def _content_type(headers: dict[str, str]) -> tuple[str, str]:
    raw = headers.get("content-type", "")
    kind = raw.split(";", 1)[0].strip().lower()
    match = re.search(r"charset=([A-Za-z0-9_\-]+)", raw, re.IGNORECASE)
    return kind, match.group(1) if match else ""


def decode(body: bytes, charset: str) -> str:
    if not charset:
        match = _META_CHARSET.search(body[:4096])
        charset = match.group(1).decode("ascii", "ignore") if match else "utf-8"
    try:
        return body.decode(charset, errors="replace")
    except LookupError:
        return body.decode("utf-8", errors="replace")


# ── The fetch ────────────────────────────────────────────────────────────────


def fetch(
    url: str,
    *,
    resolve: Resolver = default_resolve,
    request: Requester = default_request,
    allow: Allow = is_public,
    timeout: float = TIMEOUT_SECS,
    deadline: float = DEADLINE_SECS,
    allow_pdf: bool = False,
) -> Page:
    """Fetch one public text page (or a PDF when `allow_pdf`). Raises UnsafeURL or FetchError."""
    started = time.monotonic()
    current = url
    redirects: list[str] = []
    while True:
        ip = vet(current, resolve, allow)
        left = deadline - (time.monotonic() - started)
        if left <= 0:
            raise FetchError("took too long")
        if request is default_request:
            raw = default_request(current, ip, min(timeout, left), deadline_at=started + deadline)
        else:
            raw = request(current, ip, min(timeout, left))
        if raw.status in REDIRECT_CODES:
            location = raw.headers.get("location", "").strip()
            if not location:
                raise FetchError(f"redirect {raw.status} without a location")
            if len(redirects) >= MAX_REDIRECTS:
                raise FetchError(f"more than {MAX_REDIRECTS} redirects")
            current = urljoin(current, location)
            redirects.append(current)
            continue
        if raw.status != 200:
            raise FetchError(f"HTTP {raw.status}")
        kind, charset = _content_type(raw.headers)
        if allow_pdf and (kind == PDF_TYPE or (kind in ("application/octet-stream", "") and raw.body[:5] == b"%PDF-")):
            return Page(
                url=url, final_url=current, status=raw.status, content_type=PDF_TYPE,
                text="", truncated=raw.truncated, redirects=redirects, data=raw.body,
            )
        if kind not in ALLOWED_TYPES:
            raise FetchError(f"not a text page ({kind or 'no content type'})")
        return Page(
            url=url, final_url=current, status=raw.status, content_type=kind,
            text=decode(raw.body, charset), truncated=raw.truncated, redirects=redirects,
        )

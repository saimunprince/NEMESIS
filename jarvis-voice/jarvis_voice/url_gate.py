"""The engine's one place that reads a web address before it is fetched, opened or navigated to
(production readiness round 4, R4-URL).

Three questions, each answered here and nowhere else in the engine:

  check          Is this a plain web address? Only http / https (mailto where the caller says so).
                 Refused: every other scheme (javascript, data, file, vbscript, blob, about, chrome,
                 ms-*, search-ms and any other protocol handler), a network share (`\\\\host\\share`,
                 `//host/share`), a backslash anywhere, `user:password@`, white space, control,
                 invisible and text-direction characters, a percent-encoded host, a numeric host in
                 any form but four plain decimal parts (2130706433, 0x7f.1, 0177.0.0.1, 127.1), a bad
                 port, and an address that starts with `-` (it would be read as an option).
  local_reason   Does it point at this PC, the local network or a cloud metadata address? By its
                 form here; `resolves_local` looks a name up and says the same for a name that
                 points there.
  Known          Was this address given by the user, or shown by a tool result, with nothing added?
                 After outside content was read (taint.py), an address the brain wants to fetch or
                 open that is not known is asked about (agent.py `_approval`): the content may be
                 telling it where to go and what to carry there. Same host, port and path as seen;
                 the query may lose parts but not gain or change one; the fragment may be dropped.

The host handed back by `check` is plain ASCII: an international name comes in its `xn--` form, so
a look-alike letter cannot pass for a known site in a question (`shown_host`).

Pure but for `resolves_local`'s lookup, which the caller passes in. No address is ever put in a
refusal or a question in full: the reason names the kind of problem, the question names the host.
"""

from __future__ import annotations

import ipaddress
import re
import unicodedata
from collections import OrderedDict
from collections.abc import Callable, Iterable
from typing import Any, NamedTuple
from urllib.parse import parse_qsl, unquote

MAX_URL_CHARS = 4000
WEB_SCHEMES = ("http", "https")

_SCHEME = re.compile(r"^([A-Za-z][A-Za-z0-9+.\-]*):")
_LABEL = re.compile(r"^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$")
_NUMBER_LABEL = re.compile(r"^(?:\d+|0x[0-9a-f]*)$")
_PLAIN_PART = re.compile(r"^(?:0|[1-9]\d{0,2})$")
_LOCAL_NAMES = frozenset({"localhost", "metadata", "wpad"})
_LOCAL_SUFFIXES = (".localhost", ".local", ".internal", ".lan", ".home.arpa")
# Joiners that Bangla and other scripts need inside a word: allowed after the host, never in it.
_JOINERS = frozenset({"\u200c", "\u200d"})

UNREADABLE_HOST = "an address that could not be read"


class Verdict(NamedTuple):
    ok: bool
    code: str = ""       # why not, as one word ("" when ok)
    reason: str = ""     # why not, for the model and the log; never holds the address
    scheme: str = ""
    host: str = ""       # ASCII, lower case, no brackets, no trailing dot
    port: int = 0
    path: str = ""
    query: str = ""
    fragment: str = ""
    ip: Any = None       # ipaddress object when the host is an address


def _no(code: str, reason: str) -> Verdict:
    return Verdict(False, code, reason)


def _hidden(text: str, *, joiners: bool) -> str:
    for ch in text:
        if ch in _JOINERS and joiners:
            continue
        kind = unicodedata.category(ch)
        if ch.isspace() or kind in ("Zs", "Zl", "Zp"):
            return "white space"
        if kind == "Cc":
            return "a control character"
        if kind == "Cf":
            return "an invisible or text-direction character"
        if kind in ("Co", "Cn", "Cs"):
            return "a character that cannot be shown"
    return ""


def _plain_ipv4(host: str) -> Any:
    parts = host.split(".")
    if len(parts) != 4 or not all(_PLAIN_PART.match(part) and int(part) <= 255 for part in parts):
        return None
    return ipaddress.IPv4Address(host)


def check(url: Any, *, mailto: bool = False) -> Verdict:
    """Read one address. Never raises."""
    try:
        return _check(url, mailto)
    except Exception:  # noqa: BLE001 - an address that cannot be read is not opened
        return _no("invalid", "the address could not be read")


def _check(url: Any, mailto: bool) -> Verdict:
    if not isinstance(url, str):
        return _no("invalid", "no address was given as text")
    text = url.strip(" ")
    if not text:
        return _no("invalid", "no address was given")
    if len(text) > MAX_URL_CHARS:
        return _no("too_long", f"the address is longer than {MAX_URL_CHARS} characters")
    hidden = _hidden(text, joiners=True)
    if hidden:
        return _no("hidden_chars", f"the address holds {hidden}")
    if "\\" in text:
        return _no("backslash", "the address holds a backslash (a network share, or a host written to look like another)")
    if text.startswith("-"):
        return _no("option", "the address starts with a dash and would be read as an option")
    found = _SCHEME.match(text)
    if not found:
        return _no("no_scheme", "the address does not start with http:// or https://")
    scheme = found.group(1).lower()
    if scheme == "mailto" and mailto:
        return Verdict(True, scheme=scheme, path=text[found.end():])
    if scheme not in WEB_SCHEMES:
        return _no("scheme", f"only http and https addresses are opened, never {scheme[:20]}:")
    rest = text[found.end():]
    if not rest.startswith("//") or rest.startswith("///"):
        return _no("malformed", "the address is not written as http(s)://host/…")
    rest = rest[2:]
    cut = min([at for at in (rest.find(mark) for mark in "/?#") if at >= 0], default=len(rest))
    authority, tail = rest[:cut], rest[cut:]
    if "@" in authority:
        return _no("credentials", "the address carries a user name or password before the host")
    hidden = _hidden(authority, joiners=False)
    if hidden:
        return _no("hidden_chars", f"the host name holds {hidden}")
    if "%" in authority:
        return _no("host", "the host name is hidden behind encoding")
    ip: Any = None
    if authority.startswith("["):
        end = authority.find("]")
        if end < 0:
            return _no("host", "the host name is not valid")
        host, after = authority[1:end].lower(), authority[end + 1:]
        if after and not after.startswith(":"):
            return _no("host", "the host name is not valid")
        port_text = after[1:] if after else ""
        has_port = bool(after)
        try:
            ip = ipaddress.IPv6Address(host)
        except ValueError:
            return _no("host", "the host name is not valid")
        host = str(ip)
    else:
        host, colon, port_text = authority.partition(":")
        has_port = bool(colon)
        host = host.lower()
        if host.endswith("."):
            host = host[:-1]
        if not host:
            return _no("host", "the address has no host")
        if not host.isascii():
            try:
                host = host.encode("idna").decode("ascii").lower()
            except (UnicodeError, ValueError):
                return _no("host", "the host name is not valid")
        labels = host.split(".")
        if len(host) > 253 or not all(_LABEL.match(label) for label in labels):
            return _no("host", "the host name is not valid")
        if _NUMBER_LABEL.match(labels[-1]):
            # A browser reads a host whose last label is a number as an IPv4 address, in decimal,
            # octal or hex and with one to four parts. Only four plain decimal parts are taken.
            ip = _plain_ipv4(host)
            if ip is None:
                return _no("numeric_host", "the host is a number in a form that hides which address it is")
    default = 443 if scheme == "https" else 80
    port = default
    if has_port:
        if not port_text.isascii() or not port_text.isdigit() or len(port_text) > 5 or not 0 < int(port_text) <= 65535:
            return _no("port", "the port is not valid")
        port = int(port_text)
    tail, _, fragment = tail.partition("#")
    path, _, query = tail.partition("?")
    return Verdict(True, scheme=scheme, host=host, port=port, path=path, query=query, fragment=fragment, ip=ip)


# ── This PC and the local network ────────────────────────────────────────────

LOCAL_ADDRESS = "it points at this PC, the local network or a cloud metadata address"
LOCAL_NAME = "it names a machine on this PC or the local network"


def _public(ip: Any) -> bool:
    from jarvis_voice import safe_fetch

    return safe_fetch.is_public(ip)


def local_reason(verdict: Verdict) -> str:
    """Why this address is not one for a fetch the brain chose, judged by its form ("" = public by form)."""
    if not verdict.ok or verdict.scheme not in WEB_SCHEMES:
        return ""
    if verdict.ip is not None:
        return "" if _public(verdict.ip) else LOCAL_ADDRESS
    host = verdict.host
    if host in _LOCAL_NAMES or host.endswith(_LOCAL_SUFFIXES) or "." not in host:
        return LOCAL_NAME
    return ""


Resolver = Callable[[str, int], Iterable[str]]


def resolves_local(verdict: Verdict, resolve: Resolver) -> str:
    """LOCAL_ADDRESS when the name points at an address that is not public. A name that does not
    resolve here is not judged: the fetch itself fails the same way. Never raises."""
    if not verdict.ok or verdict.ip is not None or verdict.scheme not in WEB_SCHEMES:
        return ""
    try:
        found = list(resolve(verdict.host, verdict.port))
    except Exception:  # noqa: BLE001 - no answer: nothing to judge
        return ""
    for item in found:
        try:
            if not _public(ipaddress.ip_address(str(item).split("%", 1)[0])):
                return LOCAL_ADDRESS
        except ValueError:
            return LOCAL_ADDRESS
    return ""


NOT_LOOKED_UP = "where that name points could not be looked up, so it was not fetched"


def points_local(verdict: Verdict, resolve: Resolver) -> str:
    """Like `resolves_local`, for a fetch made on the brain's own choice by a tool that looks the
    name up again itself (R4-URL-10): a name that gives no answer is not passed unjudged, it is
    NOT_LOOKED_UP. Never raises."""
    if not verdict.ok or verdict.ip is not None or verdict.scheme not in WEB_SCHEMES:
        return ""
    try:
        found = list(resolve(verdict.host, verdict.port))
    except Exception:  # noqa: BLE001 - no answer is not "public"
        return NOT_LOOKED_UP
    if not found:
        return NOT_LOOKED_UP
    for item in found:
        try:
            if not _public(ipaddress.ip_address(str(item).split("%", 1)[0])):
                return LOCAL_ADDRESS
        except ValueError:
            return LOCAL_ADDRESS
    return ""


def lookup(host: str, port: int) -> list[str]:
    """The addresses a name points at (patched in tests)."""
    from jarvis_voice import safe_fetch

    return safe_fetch.default_resolve(host, port)


# ── What a question shows ────────────────────────────────────────────────────

_SHOWN_LABELS = 3


def shown_host(found: Any) -> str:
    """The host for a question: ASCII (an international name as xn--…), and of a long name only the
    last labels, since the front ones can carry data."""
    verdict = found if isinstance(found, Verdict) else check(found)
    if not verdict.ok or not verdict.host:
        return UNREADABLE_HOST
    if verdict.ip is not None:
        return verdict.host
    labels = verdict.host.split(".")
    if len(labels) > _SHOWN_LABELS:
        return "…." + ".".join(labels[-_SHOWN_LABELS:])
    return verdict.host[:80]


# ── Addresses in text ────────────────────────────────────────────────────────

_FOUND = re.compile(r"\bhttps?://[^\s<>\"'`\\^{}|]+", re.IGNORECASE)
_BARE = re.compile(
    r"(?<![\w@/.:%-])((?:[a-z0-9](?:[a-z0-9-]{0,62})\.)+[a-z]{2,24}|\d{1,3}(?:\.\d{1,3}){3})(:\d{1,5})?(/[^\s<>\"'`\\^{}|]*)?",
    re.IGNORECASE,
)
_TRAILING = ".,;:!?*_~"
_PAIRS = {")": "(", "]": "["}
_MAX_TEXT = 1_000_000
_MAX_FOUND = 2000
_MAX_DEPTH = 8


def _trim(url: str) -> str:
    while url:
        last = url[-1]
        if last in _TRAILING or (last in _PAIRS and url.count(last) > url.count(_PAIRS[last])):
            url = url[:-1]
            continue
        break
    return url


def _plain(text: str) -> str:
    # JSON writes "/" as "\/" and "&" as "\u0026"; HTML writes "&" as "&amp;".
    return text.replace("\\/", "/").replace("\\u0026", "&").replace("&amp;", "&")


def urls_in(text: Any, limit: int = _MAX_FOUND) -> list[str]:
    """The http(s) addresses written in a text, in order, each once."""
    if not isinstance(text, str) or "://" not in text and ":\\/\\/" not in text:
        return []
    out: list[str] = []
    for match in _FOUND.finditer(_plain(text[:_MAX_TEXT])):
        url = _trim(match.group(0))
        if url and url not in out:
            out.append(url)
            if len(out) >= limit:
                break
    return out


def _bare_urls_in(text: str) -> list[str]:
    """What a person writes without a scheme: "github.com/anthropics", "192.168.1.20:8123/api"."""
    out: list[str] = []
    for match in _BARE.finditer(text[:_MAX_TEXT]):
        url = _trim(match.group(0))
        if url:
            out.extend((f"https://{url}", f"http://{url}"))
    return out


def _strings(value: Any, depth: int = 0) -> Iterable[str]:
    if depth > _MAX_DEPTH:
        return
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for item in list(value.values())[:_MAX_FOUND]:
            yield from _strings(item, depth + 1)
    elif isinstance(value, (list, tuple)):
        for item in list(value)[:_MAX_FOUND]:
            yield from _strings(item, depth + 1)


# ── Known addresses ──────────────────────────────────────────────────────────


def _bare_host(host: str) -> str:
    return host[4:] if host.startswith("www.") and host.count(".") >= 2 else host


def _place(verdict: Verdict) -> tuple[str, int, str]:
    path = unquote(verdict.path).rstrip("/") or "/"
    usual = verdict.port == (443 if verdict.scheme == "https" else 80)
    return _bare_host(verdict.host), 0 if usual else verdict.port, path


def _pairs(query: str) -> frozenset[tuple[str, str]]:
    return frozenset(parse_qsl(query, keep_blank_values=True)) if query else frozenset()


class Known:
    """The addresses of one conversation that did not come from the brain itself.

    `add_user_text`  what the user wrote (with or without a scheme);
    `add_result`     what a tool result showed;
    `add`            one address the user approved on screen;
    `note_written`   what the brain wrote into a call: such an address does not become known when a
                     later result repeats it (a search that echoes its query, a file written and read back).
    """

    def __init__(self, limit: int = 6000) -> None:
        self._limit = max(1, int(limit))
        self._seen: OrderedDict[tuple[str, int, str], list[tuple[str, frozenset[tuple[str, str]], str]]] = OrderedDict()
        self._written: OrderedDict[tuple[Any, ...], None] = OrderedDict()
        self._user_hosts: set[str] = set()

    def __len__(self) -> int:
        return len(self._seen)

    def add(self, url: Any, *, user: bool = False) -> bool:
        verdict = check(url)
        if not verdict.ok:
            return False
        if user and len(self._user_hosts) < self._limit:
            self._user_hosts.add(verdict.host)
        place = _place(verdict)
        entry = (verdict.scheme, _pairs(verdict.query), verdict.fragment)
        entries = self._seen.setdefault(place, [])
        self._seen.move_to_end(place)
        if entry not in entries:
            entries.append(entry)
            del entries[:-50]
        while len(self._seen) > self._limit:
            self._seen.popitem(last=False)
        return True

    def add_user_text(self, text: Any) -> None:
        if not isinstance(text, str):
            return
        for url in (*urls_in(text), *_bare_urls_in(text)):
            self.add(url, user=True)

    def add_result(self, value: Any) -> None:
        count = 0
        for text in _strings(value):
            for url in urls_in(text):
                verdict = check(url)
                if verdict.ok and self._signature(verdict) not in self._written:
                    self.add(url)
                count += 1
                if count >= _MAX_FOUND:
                    return

    def note_written(self, args: Any) -> None:
        for text in _strings(args):
            for url in urls_in(text):
                verdict = check(url)
                if not verdict.ok or self._knows(verdict):
                    continue
                self._written[self._signature(verdict)] = None
                while len(self._written) > self._limit:
                    self._written.popitem(last=False)

    @staticmethod
    def _signature(verdict: Verdict) -> tuple[Any, ...]:
        return (*_place(verdict), _pairs(verdict.query), verdict.fragment)

    def _knows(self, verdict: Verdict) -> bool:
        wanted = _pairs(verdict.query)
        for scheme, pairs, fragment in self._seen.get(_place(verdict), ()):
            if verdict.scheme not in (scheme, "https"):
                continue  # seen as https: not opened without it
            if wanted <= pairs and verdict.fragment in ("", fragment):
                return True
        return False

    def knows(self, url: Any) -> bool:
        verdict = check(url)
        return verdict.ok and verdict.scheme in WEB_SCHEMES and self._knows(verdict)

    def user_host(self, host: Any) -> bool:
        """A host the user wrote themselves in this conversation (their own server on the local network)."""
        return str(host or "").lower() in self._user_hosts


# ── The calls that take an address ───────────────────────────────────────────

# Tool -> the fields that hold the one address it fetches, opens or navigates to.
URL_FIELDS: dict[str, tuple[str, ...]] = {
    "WebFetch": ("url",),
    "mcp__browser__browse_open": ("url",),
    "mcp__jarvis_browser__browser_open": ("url",),
    "mcp__jarvis_browser__browser_new_tab": ("url",),
    "mcp__chrome__chrome_open": ("url",),
    "mcp__jarvis__play_media": ("url",),
    "mcp__jarvis__watch_page": ("url",),
    # R4-URL-13: a browser panel opened at an address is an opened address like browser_open's.
    "mcp__workspace__workspace_open_panel": ("url",),
}
# Fetched by the engine or the CLI itself, not by the app's guarded browser: a local address is
# refused here unless the user wrote that host themselves.
FETCHED_HERE = frozenset({"WebFetch"})
LEAN_OPEN_TOOL = "mcp__lean__open"
PANEL_TOOL = "mcp__jarvis__open_info_panel"
_PANEL_PICTURE = re.compile(r"!\[[^\]]*\]\((https?://[^)\s]+)\)", re.IGNORECASE)
# Servers that fetch whatever address their arguments name: user connectors and deep research.
_FETCHING_SERVERS = ("mcp__ext_", "mcp__extl_", "mcp__research__")


def _address_like(text: str) -> bool:
    return "://" in text or bool(_SCHEME.match(text)) or text.startswith(("\\\\", "//"))


def _single(name: str, args: Any) -> list[str]:
    """The one-address fields of this call, as given (also when they are not a web address)."""
    if not isinstance(args, dict):
        return []
    if name == LEAN_OPEN_TOOL:
        target = args.get("target")
        text = " ".join(target.split()) if isinstance(target, str) else ""
        return [text] if text and _address_like(text) else []
    return [value for value in (args.get(field) for field in URL_FIELDS.get(name, ())) if isinstance(value, str) and value.strip()]


def targets(name: Any, args: Any) -> list[str]:
    """The addresses this call would fetch, open or navigate to."""
    name = str(name or "")
    if name in URL_FIELDS or name == LEAN_OPEN_TOOL:
        return _single(name, args)
    found: list[str] = []
    if name == PANEL_TOOL:
        # Only the picture lines are fetched by the app; a link is opened by the user's own click.
        for text in _strings(args):
            for url in _PANEL_PICTURE.findall(_plain(text[:_MAX_TEXT])):
                if url not in found:
                    found.append(url)
    elif name.startswith(_FETCHING_SERVERS):
        for text in _strings(args):
            for url in urls_in(text):
                if url not in found:
                    found.append(url)
    return found[:_MAX_FOUND]


REFUSED = (
    "REFUSED: that address was not opened: {reason}. Nothing was fetched or opened. Do not try the same "
    "place in another form; tell them briefly that it could not be opened and why."
)


def refusal(name: Any, args: Any, known: Known | None = None) -> str:
    """The refusal for a call whose address is not a plain web address, or that would fetch from this
    PC or the local network on the brain's own choice ("" = nothing to refuse)."""
    name = str(name or "")
    for url in _single(name, args):
        verdict = check(url)
        if not verdict.ok:
            return REFUSED.format(reason=verdict.reason)
        if name in FETCHED_HERE:
            local = local_reason(verdict)
            if local and not (known is not None and known.user_host(verdict.host)):
                return REFUSED.format(reason=local)
    return ""


KIND = "Open a web address"


def question_action(urls: list[str]) -> str:
    """What the brain wants to do, for taint.summary: the host only, never the address."""
    hosts = list(dict.fromkeys(shown_host(url) for url in urls))
    more = f" (and {len(hosts) - 1} more)" if len(hosts) > 1 else ""
    return f"open an address on {hosts[0] if hosts else UNREADABLE_HOST}{more} that neither you nor what it read gave it"


def unknown(name: Any, args: Any, known: Known | None) -> list[str]:
    """The addresses of this call that neither the user nor a tool result gave."""
    return [url for url in targets(name, args) if known is None or not known.knows(url)]

"""Local-only mode (remediation plan L01): one switch, off by default, that keeps Jarvis on this PC
and its local network.

The app sends `local_only: true` in every engine config (Settings > Safety > Local-only mode,
electron/services/local-only.js). With it on:

    brain        only the user's own Ollama server, at a localhost or LAN address
                 (`brain_problem`); spare brains elsewhere are dropped; Jarvis Cloud refused
    speech       the offline models already installed (offline_voice.py), never cloud speech;
                 when they are missing the session is refused and the message says what is missing
    memory       the app's embeddings refuse a server that is not local (main process)
    connectors   none: every user-added connector is dropped and refused
    web tools    web search, research, the browser, Chrome control, pictures, mail, calendar and
                 phone messages are taken out of the session and refused at the tool gate
    network      a process-wide guard (`set_active`): an audit hook on socket connect / sendto /
                 name lookups, plus the Windows event loop's own connect (IocpProactor, which
                 does not raise the audit event), refuses every address that is not local; and
                 no HTTP(S) proxy is used (proxy variables cleared, NO_PROXY='*', which also
                 stops the Windows system proxy), so a proxy on this PC or the LAN cannot carry
                 a cloud request past the guard

The switch follows the last config the app sent (conversation, work desk, visual, world, meeting):
the app adds `local_only: true` to every one of them while it is on, so a config without it means
the app's switch is off.

Nothing here weakens another gate: this only refuses more. Turning the switch off restores
today's behaviour (the guard stays installed but does nothing while off; the proxy settings come back).

Limits, said plainly:
  - child processes (the Claude Code CLI, PowerShell / Bash commands, a background task's own
    tools) are not covered by the in-process guard. The CLI only ever gets the local Ollama
    address and CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC (and no proxy); shell commands are
    judged by `tool_refusal` from their words: any URL to an outside host, and any network
    program or fetch / send that does not name only local hosts, is refused. Words cannot show
    a script file's contents or a host kept in a config file (git remotes, ~/.ssh/config);
  - an HTTP client made before the switch went on keeps the proxy it read then (none of the
    engine's cloud clients is used while on);
  - the operating system's own DNS resolver is not ours: a name lookup the guard allows (a LAN
    name) is answered by whatever resolver the PC uses.
"""

from __future__ import annotations

import ipaddress
import os
import re
import sys
import threading
from dataclasses import replace
from typing import Any, Iterable
from urllib.parse import urlsplit

from loguru import logger

CODE_CLOUD = "local_only_cloud"
CODE_BRAIN = "local_only_brain"
CODE_MISSING = "local_only_missing"
CODE_REFUSED = "local_only_refused"

SETTINGS_PLACE = "Settings > Safety > Local-only mode"

# Addresses that count as "this PC or its local network". Loopback, the private ranges (RFC 1918),
# link-local, and IPv6 unique-local. Carrier-grade NAT (100.64.0.0/10) is NOT local: it is the
# provider's network, not the user's.
_LOCAL_NETS = tuple(ipaddress.ip_network(net) for net in (
    "127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "0.0.0.0/32",
    "::1/128", "::/128", "fe80::/10", "fc00::/7",
))
# Host names that are local by their form: mDNS (.local), the home-network names routers hand out,
# and single-label names (no dot). Anything else needs an address, or the user's own server name.
_LOCAL_SUFFIXES = (".localhost", ".local", ".lan", ".home.arpa", ".internal")
_NAME = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)*")

# The app's own tools (bridged as mcp__jarvis__<name>) that reach a service outside the PC.
NETWORK_APP_TOOLS = frozenset({
    "web_search", "play_media", "watch_page", "home_action", "home_state",
    "send_message", "send_whatsapp", "whatsapp_send", "message_phone",
    "read_calendar", "add_calendar_event", "find_free_time", "meeting_prep",
    "search_mail", "read_mail", "draft_mail", "send_mail", "track_reply", "snooze_mail", "mail_reminders",
})
# The engine's own MCP servers that reach the internet (agent_words.py names).
# Phase F: the visible Jarvis Browser (browser_ui.py) and the map (geomap.py, its provider is on the internet).
NETWORK_SERVERS = frozenset({"research", "browser", "chrome", "images", "phone", "whatsapp", "jarvis_browser", "geomap"})
# User-added connectors (connectors.py): a server by URL (ext_) or a program on this PC (extl_),
# which may itself go online. Both are refused.
CONNECTOR_PREFIXES = ("ext_", "extl_")
NETWORK_BUILTINS = frozenset({"WebFetch", "WebSearch"})
SHELL_TOOLS = frozenset({"PowerShell", "Bash"})
OPEN_TOOL = "mcp__lean__open"

REFUSED = (
    "NOT ALLOWED: Local-only mode is on, so nothing may leave this PC and its local network; {what} "
    "would. Do not try another way around this. Tell the user plainly that it cannot be done in "
    f"Local-only mode, and that they can turn it off in {SETTINGS_PLACE}."
)

_URL_HOST = re.compile(r"\b[a-z][a-z0-9+.-]{0,15}://(?:[^\s/@'\"]*@)?(\[[0-9a-f:.]+\]|[^\s/:'\"`)\\]+)", re.I)
# Host-like words with no scheme (shell commands): a dotted name or an IPv4 address, not inside a path.
_BARE_HOST = re.compile(
    r"(?<![\w@./\\:-])((?:[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}|\d{1,3}(?:\.\d{1,3}){3})(?::\d{1,5})?(?![\w.\\-])",
    re.I,
)
_USER_HOST = re.compile(r"[\w.+-]+@((?:[a-z0-9-]+\.)+[a-z0-9-]+|\[[0-9a-f:.]+\])", re.I)
# Word endings that make a dotted word a file name, not a host (notes.txt, out.json).
_FILE_ENDINGS = frozenset((
    "txt json md py js ts tsx jsx mjs cjs csv tsv log ps1 psm1 psd1 sh bat cmd exe dll msi zip 7z tar gz tgz rar "
    "html htm xml yml yaml ini cfg conf toml lock png jpg jpeg gif bmp ico svg webp pdf doc docx xls xlsx ppt pptx "
    "wav mp3 mp4 m4a ogg webm tmp bak db sqlite env pem crt key out err css scss map whl onnx bin"
).split())
# Programs whose job is the network: package installs, git's remote verbs, remote shells, lookups, probes, downloads.
_NETWORK_PROGRAM = re.compile(
    r"(?:^|[\s;&|(){}`'\"])(?:"
    r"git\s+(?:-\S+\s+)*(?:clone|fetch|pull|push|ls-remote|remote\s+update|submodule\s+(?:update|add|sync))"
    r"|pip[0-9.]*\s+(?:install|download)"
    r"|py(?:thon[0-9.]*)?(?:\.exe)?\s+(?:-\S+\s+)*-m\s+pip\s+(?:install|download)"
    r"|(?:npm|pnpm|yarn|bun)(?:\.cmd)?\s+(?:install|i|add|ci|update|upgrade|up|publish|dlx)"
    r"|npx|bunx|uvx|pipx|uv\s+(?:pip\s+install|add|sync|tool\s+install)"
    r"|winget\s+(?:install|upgrade|download|source|import)|choco\s+(?:install|upgrade)|scoop\s+(?:install|update|bucket)"
    r"|(?:apt|apt-get|dnf|yum|zypper|brew|snap|flatpak)\s+(?:install|update|upgrade|refresh)|pacman\s+-S"
    r"|Install-Module|Install-Package|Install-Script|Update-Module|Save-Module|Find-Module"
    r"|ssh|scp|sftp|telnet|ftp|tftp|ncat|netcat"
    r"|nslookup|dig|Resolve-DnsName|Test-NetConnection|tnc|Test-Connection|ping|tracert|traceroute|pathping"
    r"|curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod|Start-BitsTransfer|bitsadmin"
    r")(?:\.exe)?(?=$|[\s;&|(){}`'\"])",
    re.I,
)


# ── Local or not ─────────────────────────────────────────────────────────────


def is_local_ip(value: Any) -> bool:
    """An IP address on this PC or its local network. Anything that is not an IP address is False."""
    text = str(value or "").strip().strip("[]")
    if "%" in text:  # fe80::1%eth0 — the zone does not change where it is
        text = text.split("%", 1)[0]
    try:
        address = ipaddress.ip_address(text)
    except ValueError:
        return False
    if address.version == 6 and address.ipv4_mapped is not None:
        address = address.ipv4_mapped
    return any(address in net for net in _LOCAL_NETS if net.version == address.version)


def _is_ip(text: str) -> bool:
    try:
        ipaddress.ip_address(text.strip("[]").split("%", 1)[0])
        return True
    except ValueError:
        return False


_NUMBER = re.compile(r"0x[0-9a-f]*|[0-9]+")


def numeric_ipv4(name: str) -> str | None:
    """The dotted address a numeric host stands for, read the way URL parsers, curl and inet_aton read
    it: '134744072', '0x08080808', '010.0.0.1' (octal), '8.526344' are all IPv4 addresses.
    None = not a numeric host (its last label is not a number); '' = numeric but not a valid address."""
    labels = name.split(".")
    if labels and labels[-1] == "" and len(labels) > 1:
        labels = labels[:-1]
    if not labels or not _NUMBER.fullmatch(labels[-1]):
        return None
    values: list[int] = []
    for label in labels:
        if not _NUMBER.fullmatch(label):
            return ""
        try:
            if label.startswith("0x"):
                values.append(int(label[2:] or "0", 16))
            elif len(label) > 1 and label.startswith("0"):
                values.append(int(label[1:], 8))
            else:
                values.append(int(label))
        except ValueError:  # an octal label with 8 or 9 in it
            return ""
    if len(values) > 4 or any(value > 255 for value in values[:-1]) or values[-1] >= 256 ** (5 - len(values)):
        return ""
    number = values[-1]
    for index, value in enumerate(values[:-1]):
        number += value << (8 * (3 - index))
    return str(ipaddress.IPv4Address(number))


def is_local_host(host: Any, allowed: Iterable[str] = ()) -> bool:
    """A host (name or address) Local-only mode may reach.

    Addresses: loopback, private, link-local, unique-local. Names: localhost, *.localhost, *.local,
    *.lan, *.home.arpa, *.internal, single-label names, and the names in `allowed` (the user's own
    server names, from their settings). In this process the guard checks the address again when the
    connection opens, so a local-looking name that resolves outside is still refused. A numeric host
    ('134744072', '0x08080808') is the address it stands for, never a "single-label name".
    """
    if isinstance(host, bytes):
        host = host.decode("ascii", "ignore")
    name = str(host or "").strip().lower().rstrip(".")
    if not name:
        return False
    if _is_ip(name):
        return is_local_ip(name)
    numeric = numeric_ipv4(name)
    if numeric is not None:
        return bool(numeric) and is_local_ip(numeric)
    if not _NAME.fullmatch(name):
        return False
    if name == "localhost" or name.endswith(_LOCAL_SUFFIXES) or "." not in name:
        return True
    return name in {str(item).strip().lower().rstrip(".") for item in allowed}


def url_host(url: Any) -> str:
    try:
        return (urlsplit(str(url or "").strip()).hostname or "").lower()
    except ValueError:
        return ""


def is_local_url(url: Any, allowed: Iterable[str] = ()) -> bool:
    host = url_host(url)
    return bool(host) and is_local_host(host, allowed)


# ── The switch and the process-wide guard ───────────────────────────────────


class LocalOnlyRefused(ConnectionRefusedError):
    """A connection Local-only mode refused before it was made. An OSError, so every caller that
    handles "the server cannot be reached" handles this too."""

    def __init__(self, host: Any):
        self.host = str(host or "")
        super().__init__(f"Local-only mode: {self.host or 'this address'} is not on this PC or its local network — refused")


_active = False
_names: frozenset[str] = frozenset()
_installed = False
_install_lock = threading.Lock()
_refused_count = 0
# The proxy settings this process had before the mode went on (restored when it goes off).
# A proxy on this PC or the LAN (Clash, Fiddler, a VPN or company tool) would carry a cloud request
# past the guard, which only sees the proxy's local address; so while on, no proxy is used at all.
_PROXY_VARS = (
    "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "FTP_PROXY", "WS_PROXY", "WSS_PROXY",
    "http_proxy", "https_proxy", "all_proxy", "ftp_proxy", "ws_proxy", "wss_proxy",
)
_NO_PROXY_VARS = ("NO_PROXY", "no_proxy")
_saved_proxies: dict[str, str | None] | None = None


def active() -> bool:
    """Is Local-only mode on in this engine (the app's last config said so)?"""
    return _active


def allowed_names() -> frozenset[str]:
    return _names


def refused_count() -> int:
    """How many connections the guard refused since the engine started (logs and tests)."""
    return _refused_count


def _no_proxies() -> None:
    """While on: no HTTP(S) proxy in this process or its children. NO_PROXY='*' also turns off the
    Windows system (registry) proxy for urllib, requests and httpx: with any proxy variable set,
    urllib.getproxies() does not read the registry, and '*' bypasses every host."""
    global _saved_proxies
    if _saved_proxies is None:
        _saved_proxies = {name: os.environ.get(name) for name in (*_PROXY_VARS, *_NO_PROXY_VARS)}
    for name in _PROXY_VARS:
        os.environ.pop(name, None)
    for name in _NO_PROXY_VARS:
        os.environ[name] = "*"


def _restore_proxies() -> None:
    global _saved_proxies
    if _saved_proxies is None:
        return
    saved, _saved_proxies = _saved_proxies, None
    for name in (*_PROXY_VARS, *_NO_PROXY_VARS):
        os.environ.pop(name, None)
    for name, value in saved.items():  # Windows: one case-blind key; the last saved value wins (they are the same)
        if value is not None:
            os.environ[name] = value


def set_active(on: bool, names: Iterable[str] | None = None) -> None:
    """Follow the app's switch. On: the guard refuses every non-local address in this process, and no
    proxy is used. `names` = the user's own server names that count as local (None keeps the current)."""
    global _active, _names
    on = bool(on)
    if names is not None:
        _names = frozenset(str(name).strip().lower() for name in names if str(name or "").strip() and not _is_ip(str(name)))
    if on:
        install_guard()
        _no_proxies()
    else:
        _restore_proxies()
    if on != _active:
        logger.info(f"Local-only mode {'on' if on else 'off'}")
    _active = on


def _refuse(host: Any) -> None:
    global _refused_count
    _refused_count += 1
    logger.warning(f"Local-only mode: refused a connection to {str(host or '')[:80]}")
    raise LocalOnlyRefused(host)


def check_address(address: Any) -> None:
    """Raise LocalOnlyRefused when the guard is on and this socket address is not local."""
    if not _active:
        return
    if isinstance(address, (str, bytes)) or not isinstance(address, tuple) or not address:
        return  # a Unix socket path or a family we do not route (nothing that leaves the PC by IP)
    host = address[0]
    if isinstance(host, bytes):
        host = host.decode("ascii", "ignore")
    if not is_local_host(host, _names):
        _refuse(host)


def check_name(host: Any) -> None:
    """Raise LocalOnlyRefused when the guard is on and looking up this name would leave the PC."""
    if not _active or host is None:
        return
    if isinstance(host, bytes):
        host = host.decode("ascii", "ignore")
    text = str(host).strip()
    if not text:
        return
    if not is_local_host(text, _names):
        _refuse(text)


def _audit(event: str, args: tuple[Any, ...]) -> None:
    if not _active or not event.startswith("socket."):
        return
    if event in ("socket.connect", "socket.sendto"):
        check_address(args[1] if len(args) > 1 else None)
    elif event in ("socket.getaddrinfo", "socket.gethostbyname", "socket.gethostbyname_ex", "socket.gethostbyaddr", "socket.getnameinfo"):
        target = args[0] if args else None
        if event == "socket.getnameinfo" and isinstance(target, tuple):
            target = target[0] if target else None
        check_name(target)


def _patch_proactor() -> None:
    """Windows: asyncio's IocpProactor connects with ConnectEx and sends with WSASendTo, which raise
    no audit event (measured 19 Dec 2026, Python 3.11.16: an open_connection to 127.0.0.1 raised
    only socket.__new__). Its connect and sendto check the address first."""
    try:
        from asyncio import windows_events
    except ImportError:
        return
    proactor = getattr(windows_events, "IocpProactor", None)
    if proactor is None or getattr(proactor, "_local_only_guard", False):
        return
    connect, sendto = proactor.connect, proactor.sendto

    def guarded_connect(self: Any, conn: Any, address: Any) -> Any:
        check_address(address)
        return connect(self, conn, address)

    def guarded_sendto(self: Any, conn: Any, buf: Any, flags: int = 0, addr: Any = None) -> Any:
        check_address(addr)
        return sendto(self, conn, buf, flags, addr)

    proactor.connect = guarded_connect
    proactor.sendto = guarded_sendto
    proactor._local_only_guard = True


def install_guard() -> None:
    """Install the guard once (an audit hook cannot be removed; it does nothing while the switch is off)."""
    global _installed
    with _install_lock:
        if _installed:
            return
        sys.addaudithook(_audit)
        _patch_proactor()
        _installed = True


# ── The app's config under Local-only mode ───────────────────────────────────


def brain_problem(brain: Any) -> str:
    """Why this brain cannot run in Local-only mode ('' = it can): only the user's own Ollama at a local address."""
    provider = str(getattr(brain, "provider", "") or "")
    if provider != "ollama":
        name = "Jarvis Cloud" if provider == "cloud" else (provider or "this brain")
        return (
            f"Local-only mode is on, so the brain must be your own Ollama server on this PC or your local network; "
            f"{name} is a cloud service. Choose Ollama in Settings > AI, or turn Local-only mode off."
        )
    url = str(getattr(brain, "url", "") or "")
    if not url:
        return "Local-only mode is on, but no Ollama server address is set. Add it in Settings > AI (Ollama), for example http://127.0.0.1:11434."
    host = url_host(url)
    if not is_local_host(host):
        return (
            f"Local-only mode is on, but the Ollama address {host or url} is not on this PC or your local network. "
            "Use a localhost or LAN address (for example http://127.0.0.1:11434 or http://192.168.1.5:11434)."
        )
    return ""


CLOUD_REFUSED = (
    "Local-only mode is on, so Jarvis Cloud cannot be used. Choose your own Ollama server in Settings > AI, "
    "or turn Local-only mode off."
)


def refuse_cloud(payload: Any) -> None:
    """Jarvis Cloud is refused before its config is even read (its gateway is outside the network)."""
    from jarvis_voice.config import ConfigError

    if isinstance(payload, dict) and str(payload.get("mode") or "").strip().lower() == "cloud":
        raise ConfigError(CODE_CLOUD, CLOUD_REFUSED)


def speech_problem(problem: str) -> str:
    """The sentence the app shows when offline speech cannot run in Local-only mode."""
    return (
        f"Local-only mode is on, but offline listening and speaking cannot run on this PC: {problem}. "
        "Jarvis does not fall back to cloud speech. Install the offline voice models, or turn Local-only mode off."
    )


def _tool_name(tool: Any) -> str:
    return str(getattr(tool, "name", "") or (tool.get("name") if isinstance(tool, dict) else "") or "")


def local_app_tools(tools: list[Any]) -> list[Any]:
    """The app's tools without the ones that reach a service outside the PC."""
    return [tool for tool in tools if _tool_name(tool) not in NETWORK_APP_TOOLS]


def _server_names(brains: Iterable[Any]) -> list[str]:
    return [url_host(getattr(brain, "url", "")) for brain in brains if getattr(brain, "provider", "") == "ollama"]


def apply(app: Any, need_brain: bool = True) -> Any:
    """The app's config made local: refused (ConfigError) when its brain cannot run locally, else a copy
    with no cloud keys, offline speech, no connectors, no phone, no pictures, no network app tools and
    only local spare brains. Sets the guard's allowed server names (the user's own Ollama host names).

    `need_brain=False`: a config whose brain is never called (meeting.py only writes speech down, the
    app sends a placeholder brain): the brain is not judged, everything else is made local the same way,
    and the allowed server names stay as the last conversation set them."""
    from jarvis_voice.config import ConfigError, Keys

    if getattr(app, "mode", "custom") != "custom":
        raise ConfigError(CODE_CLOUD, CLOUD_REFUSED)
    problem = brain_problem(app.brain) if need_brain else ""
    if problem:
        raise ConfigError(CODE_BRAIN, problem)
    fallback = [rung for rung in app.fallback if not brain_problem(rung)]
    dropped = len(app.fallback) - len(fallback)
    if dropped:
        logger.info(f"Local-only mode: {dropped} spare brain(s) outside this PC / network left out")
    set_active(True, _server_names([app.brain, *fallback]) if need_brain else None)
    agent = replace(app.agent, tools=local_app_tools(list(app.agent.tools)))
    return replace(
        app,
        keys=Keys(),
        fallback=fallback,
        speech="offline",
        clip=False,
        phone=False,
        connectors=[],
        image_model="",
        # UI-TARS aims through OpenRouter; the brain's own aim stays (its screenshots go to the local brain).
        screen_aim="claude" if app.screen_aim == "uitars" else app.screen_aim,
        agent=agent,
        local_only=True,
    )


def local_servers(servers: dict[str, Any]) -> dict[str, Any]:
    """The engine's MCP servers for one brain without the ones that reach the internet."""
    kept = {name: server for name, server in servers.items() if name not in NETWORK_SERVERS and not name.startswith(CONNECTOR_PREFIXES)}
    if len(kept) != len(servers):
        logger.info(f"Local-only mode: left out {', '.join(sorted(set(servers) - set(kept)))}")
    return kept


# ── The tool gate ────────────────────────────────────────────────────────────


def _command_hosts(command: str) -> list[str]:
    """The hosts of the URLs (any scheme) written in a command."""
    return [host.strip("[]").lower() for host in _URL_HOST.findall(command)]


def _command_bare_hosts(command: str) -> list[str]:
    """Host-like words written without a scheme: names with a dot (not a file name), IPv4 addresses, user@host."""
    hosts = [host.strip("[]").lower() for host in _USER_HOST.findall(command)]
    for host in _BARE_HOST.findall(command):
        host = host.lower()
        if host.rsplit(".", 1)[-1] in _FILE_ENDINGS:
            continue
        hosts.append(host)
    return hosts


# QA-SEC-05: an address written as a literal anywhere in the command (inside one-line code too:
# `python -c "socket.create_connection(('93.184.215.14', 443))"`). Only a real IP address counts.
_IPV4_LITERAL = re.compile(r"(?<![\w.])\d{1,3}(?:\.\d{1,3}){3}(?![\w.])")
_IPV6_LITERAL = re.compile(r"(?<![\w:.])\[?((?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4})\]?(?![\w:.])", re.I)
# Name lookups and raw connections from a script or .NET: they reach the network without a network program.
_NETWORK_API = re.compile(
    r"\[(?:system\.)?net\.(?:dns|sockets\.\w+|webclient|webrequest|httpwebrequest|http\.httpclient)\]"
    r"|\bsystem\.net\.(?:dns|sockets|webclient|webrequest|http)\b"
    r"|\bnet\.(?:sockets\.\w+|webclient)\b"
    r"|\bsocket\.(?!gethostname\b)\w+\s*\(|\bgetaddrinfo\b|\bgethostbyname(?:_ex)?\b|\bcreate_connection\b"
    r"|\bdns\.(?:lookup|resolve\w*)\s*\(|\bnet\.(?:connect|createconnection)\s*\("
    r"|\brequire\s*\(\s*['\"](?:node:)?(?:dns|net|tls|http|https|http2|dgram)['\"]\s*\)",
    re.I,
)
# .NET type names look like dotted host names ("Net.Dns"); they are taken out before hosts are looked for.
_DOTNET_NAME = re.compile(r"\[(?:system\.)?net\.[\w.]+\]|\bsystem\.net\.[\w.]+|\bnet\.(?:sockets\.[\w.]+|webclient)\b", re.I)


def _outside_ip_literal(text: str) -> bool:
    for found in _IPV4_LITERAL.findall(text):
        if _is_ip(found) and not is_local_ip(found):
            return True
    for found in _IPV6_LITERAL.findall(text):
        if found.count(":") >= 2 and _is_ip(found) and not is_local_ip(found):
            return True
    return False


def _shell_refusal(command: Any) -> str:
    """A shell command that reaches a place outside the PC / network.

    1. Any URL (any scheme) to a non-local host is refused, whatever the command does with it
       (git clone, Start-Process, a script's -c argument): a literal outside address is cheap to see.
    2. A command that fetches or sends (taint.py / safety.py judge the words) or runs a network
       program (git clone/fetch/pull/push, pip / npm / winget / choco installs, ssh, scp, nslookup,
       ping, Test-NetConnection, curl ...) runs only when it names at least one host and every host
       it names (URLs, bare names, IP addresses, user@host) is on this PC or the LAN.
    What words cannot show (a script file's contents, a host kept in a config file such as git's
    remote or ~/.ssh/config, a single-label name) is a stated limit; the in-process guard and main's
    guard do not reach child processes."""
    from jarvis_voice import safety, taint

    text = str(command or "")
    if not text.strip():
        return ""
    url_hosts = _command_hosts(text)
    if any(not is_local_host(host, _names) for host in url_hosts) or _outside_ip_literal(text):
        return "this command names an address outside this PC and its local network"
    fetches = taint.shell_source(text) == taint.WEB_PAGE
    sends = bool(safety.sends_off_pc("PowerShell", {"command": text}))
    if not (fetches or sends or _NETWORK_PROGRAM.search(text) or _NETWORK_API.search(text)):
        return ""
    hosts = [*url_hosts, *_command_bare_hosts(_DOTNET_NAME.sub(" ", text))]
    if hosts and all(is_local_host(host, _names) for host in hosts):
        return ""
    return "this command reaches the internet"


def tool_refusal(name: Any, args: dict[str, Any] | None = None) -> str:
    """'' when this tool call may run in Local-only mode, else the refusal the brain gets. '' while off."""
    if not _active:
        return ""
    name = str(name or "")
    args = args or {}
    what = ""
    if name in NETWORK_BUILTINS:
        what = "a web search or a web page"
    elif name in SHELL_TOOLS:
        what = _shell_refusal(args.get("command"))
    elif name == OPEN_TOOL:
        target = str(args.get("target") or "")
        if "://" in target and not is_local_url(target, _names):
            what = "opening a web page"
    elif name.startswith("mcp__"):
        server, _, short = name[len("mcp__"):].partition("__")
        if server == "jarvis" and short in NETWORK_APP_TOOLS:
            what = f"the {short.replace('_', ' ')} tool"
        elif server in NETWORK_SERVERS:
            what = f"the {server} tools"
        elif server.startswith(CONNECTOR_PREFIXES):
            what = "a connector"
    if not what:
        return ""
    logger.info(f"Local-only mode: refused {name}")
    return REFUSED.format(what=what)


def world_refusal(asked: bool = False) -> dict[str, Any] | None:
    """The answer to a World Feed brief (world.py, it searches the web) while Local-only mode is on
    (in this engine, or in the brief's own config: `asked`)."""
    if not (_active or asked):
        return None
    return {
        "ok": False,
        "code": CODE_REFUSED,
        "message": f"Local-only mode is on, so the news brief (it searches the web) does not run. Turn it off in {SETTINGS_PLACE}.",
    }


def models_refusal(provider: str, url: str = "") -> dict[str, Any] | None:
    """The answer to Settings' "Check" (providers.list_models) for a provider Local-only mode does not reach."""
    if not _active:
        return None
    if provider == "ollama":
        if url and not is_local_url(url if "://" in url else f"http://{url}", _names):
            return {"ok": False, "code": CODE_REFUSED, "message": f"Local-only mode: {url_host(url) or url} is not on this PC or your local network."}
        return None
    return {"ok": False, "code": CODE_REFUSED, "message": f"Local-only mode is on, so {provider} (a cloud service) is not contacted."}

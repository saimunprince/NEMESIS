"""Part of jarvis_voice/safety.py: tables and helpers behind the questions the gate asks: irreversible acts, long jobs, sending
data off this PC, and destructive Git.

Moved out of safety.py as it stood, with no change to a rule, a pattern, a reason or an order.
Nothing here reads a name that a test replaces on `jarvis_voice.safety` (ENGINE_DIR, _long_path,
_roots, ...): what reads those stays in safety.py, which imports every name of this module, so
`safety.<name>` is what it always was. Use these names through `jarvis_voice.safety`.
"""

from __future__ import annotations

import os
import re

from jarvis_voice.safety_words import SHELL_TOOLS, MANY_FILES, GIT_CONFIG_MAX_BYTES, _GIT_WALK_LEVELS
from jarvis_voice.safety_text import _at, _shell_statements
from jarvis_voice.safety_paths import _WILD
from jarvis_voice.safety_shell import _DELETE_AT, _MEMORY_TOKEN
from jarvis_voice.safety_tools import _COMMAND_CONTROL

# ── Classifiers the gate uses to decide when to ask ───────────────────────────

def _command_of(tool_name: str, tool_input: dict) -> str:
    if tool_name not in SHELL_TOOLS or not isinstance(tool_input, dict):
        return ""
    command = tool_input.get("command")
    return command if isinstance(command, str) else ""


def _banner(kind: str, command: str, limit: int) -> str:
    flat = " ".join(str(command or "").split())
    if limit > 0 and len(flat) > limit:
        flat = flat[: limit - 1] + "…"
    return f"{kind}: {flat}"


_POWER = re.compile(
    r"\b(?:stop|restart)-computer\b"
    r"|\bshutdown(?:\.exe)?\s+(?:[^\n;|&]*\s)?[/-](?:s|r|g|sg|l|h|p|hybrid)\b"
    r"|\b(?:logoff|tsdiscon|psshutdown)\b|setsuspendstate|win32shutdown|exitwindowsex"
    r"|\bsystemctl\s+(?:-\S+\s+)*(?:poweroff|reboot|halt|suspend|hibernate|hybrid-sleep|kexec)\b"
    r"|\bloginctl\s+(?:terminate-\w+|kill-session|kill-user)\b|\bgnome-session-quit\b|\bpmset\s+sleepnow\b",
)
_POWER_AT = _at(r"shutdown\b(?![^\n;|&]*(?:\s-c\b|\s/\S))|poweroff\b|reboot\b|halt\b|init\s+[06]\b")
_RECYCLE = re.compile(
    r"clear-recyclebin|\$recycle\.bin|shemptyrecyclebin|\bgio\s+trash\s+--empty|\btrash-empty\b"
    r"|\.local[\\/]share[\\/]trash|[~\\/]\.trash\b"
)
_UNINSTALL = re.compile(
    r"\b(?:winget|choco|scoop)\s+(?:uninstall|remove)\b|\bmsiexec(?:\.exe)?\s+(?:[^\n;]*\s)?[/-]x\b"
    r"|\buninstall-package\b|\bremove-appx(?:provisioned)?package\b|\bwmic\b[^\n;]*\bcall\s+uninstall\b|\.uninstall\(\)"
    r"|\b(?:apt|apt-get|dnf|yum|zypper)\s+(?:-\S+\s+)*(?:remove|purge|autoremove|erase)\b"
    r"|\bdpkg\s+(?:-\S+\s+)*-(?:r|p|-remove|-purge)\b|\bpacman\s+(?:-\S+\s+)*-r\w*"
    r"|\b(?:snap|flatpak)\s+(?:remove|uninstall)\b|\bbrew\s+(?:uninstall|remove|rm)\b"
)
_WSL_GONE = re.compile(r"\bwsl(?:\.exe)?\s+(?:[^\n;]*\s)?--(?:unregister|uninstall)\b")
_NETWORK_OFF = re.compile(
    r"\bdisable-netadapter\w*|\bnetsh\s+(?:interface|int)\b[^\n;]*\bdisabled?\b"
    r"|\bnetsh\s+wlan\s+(?:disconnect|delete\s+profile)\b|\bipconfig\s+[/-]release\b"
    r"|\bnmcli\b[^\n;]*\b(?:off|disconnect|down|delete)\b|\bip\s+link\s+set\b[^\n;]*\bdown\b"
    r"|\bifconfig\s+\S+\s+down\b|\bifdown\b|\brfkill\s+block\b|\bnetworksetup\s+-setairportpower\b[^\n;]*\boff\b"
)
_REGISTRY_DELETE = re.compile(
    r"\breg(?:\.exe)?\s+delete\b|\bremove-itemproperty\b"
    r"|\b(?:remove-item|ri|rm|del)\b[^\n;|]*(?:\bhk(?:lm|cu|cr|u|cc|ey_\w+)\w*:|registry::)"
)
_FOLDER_DELETE = re.compile(
    r"\b(?:remove-item|ri|del|erase|rd|rmdir|rm)\b[^\n;|]*\s(?:-r\w*|-fr\w*|/s)\b"
    r"|\brm\b[^\n;|]*\s(?:--recursive\b|-[dfiv]*r[dfivr]*\b)"
    r"|\[(?:system\.)?io\.directory\]::delete\([^)]*,\s*\$?true"
    r"|\bshutil\.rmtree\b|\brimraf\b|\b(?:rmsync|rmdirsync|promises\.rm|fs\.rm)\s*\([^)]*recursive\s*:\s*true"
)
_MANY_DELETE = re.compile(
    r"(?:\bforeach-object\b|\bforeach\s*\(|\bfor\s*\(|\bwhile\b|%\s*\{)[^\n]*?(?:\b(?:remove-item|ri|del|erase|rd|rmdir|rm)\b|(?:\.|::)delete\s*\()"
    r"|\|[^\n;]*?(?:\b(?:remove-item|ri|del|erase|rd|rmdir|rm)\b|(?:\.|::)delete\s*\()"
    r"|\bfind\b[^\n;]*\s(?:-delete\b|-exec\s+(?:rm|shred|unlink)\b)"
)
_EMPTY_FILE = re.compile(
    r"\b(?:set-content|sc|out-file)\b[^\n;|]*(?:''|\"\"|\$null)|\bclear-content\b|\btruncate\s+(?:-\S+\s+)*-s\s*0\b"
    r"|(?:^|[;&|\n(])[ \t]*(?::[ \t]*)?>[ \t]*[^\s>&]",
    re.MULTILINE,
)


def _delete_count(view: str) -> int:
    most = 0
    for statement in _shell_statements(view):
        found = _DELETE_AT.search(statement)
        if not found:
            continue
        count = 0
        skip = False
        for word in _MEMORY_TOKEN.findall(statement[found.end():]):
            if skip:
                skip = False
                continue
            if word == ",":
                continue
            if word.startswith("-"):
                skip = word in ("-erroraction", "-ea", "-filter", "-include", "-exclude")
                continue
            if word.startswith("|"):
                break
            count += 1
            if _WILD.search(word):
                return MANY_FILES + 1
        most = max(most, count)
    return most


_RUNS_LONG = re.compile(
    r"\b(?:winget|choco|scoop)\s+(?:install|upgrade|update|uninstall|import)\b|\bmsiexec\b"
    r"|\b(?:pip3?|npm|pnpm|yarn)(?:\.cmd|\.exe)?\s+(?:install|i|ci|add|update)\b|\bpython3?\s+-m\s+pip\s+install\b"
    r"|\binstall-(?:module|package|windowsupdate)\b|\bget-windowsupdate\b|\bgit\s+clone\b|\bstart-bitstransfer\b"
    r"|\b(?:invoke-webrequest|iwr|curl|wget)\b[^\n;|]*\s(?:-outfile|-o|--output|--remote-name|-O)\b"
    r"|\brobocopy\b|\bxcopy\b|\b(?:copy-item|move-item|cp|mv)\b[^\n;|]*\s-(?:r\w*|[a-z]*r[a-z]*)\b"
    r"|\b(?:compress|expand)-archive\b|\b7z\s+[ax]\b|\btar\s+-?[a-z]*[cxz]|\bffmpeg\b|\bwait-process\b"
    r"|\bstart-process\b[^\n;|]*\s-wait\b|\b(?:sfc|dism|chkdsk|defrag)\b|\brepair-volume\b",
    re.IGNORECASE,
)
_WAIT = re.compile(
    r"\bstart-sleep\s+(?:-s(?:econds)?\s+)?(\d+(?:\.\d+)?)\b(?!\s*-m)|\bsleep\s+(\d+(?:\.\d+)?)\b"
    r"|\btimeout(?:\.exe)?\s+/t\s+(\d+)",
    re.IGNORECASE,
)


# ── Sending data off this PC ──────────────────────────────────────────────────

_CURL_SHORT = re.compile(
    r"\bcurl(?:\.exe)?\b[^\n;|]*\s(?:-[a-zA-Z]*[TFd][a-zA-Z]*\b|-[a-zA-Z]*X\s*['\"]?(?i:post|put|patch)\b)"
)
_WEB_CMDLET = r"\b(?:irm|iwr|invoke-restmethod|invoke-webrequest|curl|wget)\b"
_SENDS = re.compile(
    _WEB_CMDLET + r"[^\n;|]*\s-(?:inf(?:i(?:le?)?)?|b(?:o(?:dy?)?)?|fo(?:rm?)?)(?::|\s|$)"
    + "|" + _WEB_CMDLET + r"[^\n;|]*\s-method(?::|\s+)['\"]?(?:post|put|patch|\$|\()"
    r"|\bcurl\b[^\n;|]*\s--(?:upload-file|form(?:-string)?|data(?:-[\w]+)?|json)\b"
    r"|\bwget\b[^\n;|]*\s--(?:post-data|post-file|body-data|body-file|method=(?:post|put|patch))"
    r"|\brsync\b[^\n;|]*\s[\w.@-]{2,}:"
    r"|\bstart-bitstransfer\b[^\n;|]*-transfertype\s+upload|\bbitsadmin\b[^\n;|]*/upload"
    r"|\bsend-mailmessage\b|\bsmtpclient\b|\s-tosession\b"
    r"|\.upload(?:file|data|string|values)(?:async)?\s*\(|\.(?:post|put|patch)async\s*\("
    r"|\b(?:requests|httpx|session)\.(?:post|put|patch)\s*\("
    r"|\bgit\b[^\n;|]*(?<!stash )\bpush\b"
    r"|\|\s*ssh\b|\bssh\b[^\n;|]*<\s*\S"
    r"|\baws\s+s3\s+(?:cp|mv|sync)\s+(?:-\S+\s+)*(?!s3://)\S+\s+s3://|\baws\s+s3api\s+put-object\b"
    r"|\b(?:gsutil|gcloud\s+storage)\s+(?:-\S+\s+)*(?:cp|mv|rsync)\s+(?:-\S+\s+)*(?!gs://)\S+\s+gs://"
    r"|\brclone\s+(?:copy|sync|move)\s+(?:-\S+\s+)*(?![\w-]{2,}:)\S+\s+[\w-]{2,}:"
    r"|\baz\s+storage\b[^\n;|]*\bupload\b|\bgh\s+gist\s+create\b|\bgh\s+release\s+(?:upload|create)\b"
    r"|\burlopen\s*\([^)]*\bdata\s*=|\burlopen\s*\(\s*[^,()]+,\s*(?!\w+\s*=)[^)\s]|\brequest\s*\([^)]*\bdata\s*="
    r"|\bmethod\s*[:=]\s*['\"](?:post|put|patch)|\baxios['\"]?\)?\.(?:post|put|patch)\s*\("
    r"|\bnet\s+use\b[^\n;|]*\\\\|\bnew-psdrive\b[^\n;|]*\\\\"
    r"|\b(?:copy-item|copy|cpi|cp|move-item|move|mv|mi|xcopy|robocopy|set-content|add-content|out-file|tee-object|tee)\b"
    r"[^\n;|]*\s['\"]?\\\\(?!localhost\\|127\.|\[::1\]|0\.0\.0\.0|\?|\.\\)[\w.$-]+\\"
    r"|>\s*['\"]?\\\\(?!localhost\\|127\.|\[::1\]|0\.0\.0\.0|\?|\.\\)[\w.$-]+\\"
)
_SENDS_AT = _at(r"(?:scp|pscp|sftp|psftp|ftp|tftp|nc|ncat|netcat)(?:\.exe)?\b")
_SPLAT_CALL = re.compile(_WEB_CMDLET + r"[^\n;|]*\s@\w+")
_SPLAT_BODY = re.compile(r"@\{[^}]*\b(?:body|infile|form)\s*=")
_VARIABLE_CALL = re.compile(r"&\s*\$\w+([^\n;|]*)")

# SEC-18: data that leaves in the address itself. A name lookup, or a plain fetch, whose address is
# built from data (a variable or a command's output glued to a domain, or put in the query string)
# carries that data to whoever runs the domain's name server or web server, with no upload flag at
# all. An ordinary lookup or fetch of a written-out address is not touched.
# Read one statement at a time with plain, non-overlapping searches, so a very long command costs
# time in proportion to its length.
_STATEMENT_END = re.compile(r"[\n;]")
_FILLED = re.compile(r"\$[\w{(:]|`|%\w+%")              # a variable, a sub-expression, a back-tick, %NAME%
_DOMAIN_TAIL = re.compile(r"\.[a-z0-9-]+\.[a-z]{2,}\b")  # ...something.tld
_LOOKUP_WORD = re.compile(
    # A word of its own (not write-host, $host, test-ping); "host" only where a command can stand.
    r"(?<![\w$.-])(?:nslookup|resolve-dnsname|dig|drill|ping|pathping|tracert|traceroute|test-connection"
    r"|test-netconnection|tnc)(?:\.exe)?(?![\w-])|(?:^|[|&({])\s*host\s|\bnet\.dns\]::\w+\s*\("
)
# A written-out name with a label too long to be a name (a DNS label holds 63 characters): an encoded block.
_LONG_LABEL = re.compile(r"(?<![\w-])[a-z0-9_-]{50,63}\.[a-z0-9-]+\.[a-z]{2,}\b")
_FETCH_WORD = re.compile(
    r"\b(?:irm|iwr|invoke-restmethod|invoke-webrequest|curl|wget)(?:\.exe)?(?![\w-])"
    r"|\.download(?:string|file|data)(?:async|taskasync)?\s*\("
)
_ADDRESS = re.compile(r"\bhttps?://[^\s'\"]+")
_QUERY_VARIABLE = re.compile(r"\$[\w{]")


def _address_carries_data(address: str) -> bool:
    """A fetched address filled in with a command's output, or with a variable in its host or query."""
    if "$(" in address or "`" in address:
        return True
    rest = address.split("://", 1)[1]
    cut = re.search(r"[/?#]", rest)
    host = rest[: cut.start()] if cut else rest
    if _QUERY_VARIABLE.search(host) and _DOMAIN_TAIL.search(host):
        return True
    mark = rest.find("?")
    return mark >= 0 and bool(_QUERY_VARIABLE.search(rest, mark))


def _data_in_address(view: str) -> bool:
    for statement in _STATEMENT_END.split(view):
        lookup = _LOOKUP_WORD.search(statement)
        if lookup:
            words = statement[lookup.end():]
            if _LONG_LABEL.search(words) or (_FILLED.search(words) and _DOMAIN_TAIL.search(words)):
                return True
        fetch = _FETCH_WORD.search(statement)
        if fetch and any(_address_carries_data(m.group(0)) for m in _ADDRESS.finditer(statement, fetch.end())):
            return True
    return False


# SEC-18, second round. Three more ways for data to leave in an address:
#   (a) cut into pieces that each stay under the limits, over several lookups or requests of one
#       command (added up in chunks.py);
#   (b) read-then-send: the command reads something (a file, the clipboard, the environment, the
#       registry, a credential store) and also fetches or looks up an address that is, or ends in, a
#       variable. `irm https://api/items/$id` and `curl "$BASE/health"` on their own stay unasked;
#   (c) a lookup or fetch inside inline code (python -c, node -e, perl -e, ruby -e, php -r) whose
#       address is built from data, and an encoded PowerShell command, which is decoded and read
#       like any command (one that cannot be decoded is a send).
# What stays unseen: pieces shorter than chunks.py's piece limits or shaped like words, pieces spread
# over several commands or domains, a read in one command and the send in a later one, and code in a
# script file or hidden deeper than one inline string (the taint gate SA-02 and the run-downloaded
# rule cover part of that; this check does not).
_SENSITIVE_READ = re.compile(
    r"(?<![\w$.-])(?:get-content|gc|cat|type|more|less|head|tail|base64|certutil|xxd|od|strings|tac|nl"
    r"|select-string|sls|findstr|grep|rg|awk|sed|import-csv|import-clixml|get-filehash|format-hex"
    r"|get-clipboard|gcb|pbpaste|xclip|xsel|wl-paste|printenv|get-itemproperty|get-itempropertyvalue|gp|gpv"
    r"|cmdkey|vaultcmd|get-storedcredential|get-secret|secret-tool|whoami|hostname)(?:\.exe)?(?![\w-])"
    r"|\$env:|\benv:|\[(?:system\.)?environment\]::|\breg(?:\.exe)?\s+query\b|\bsecurity\s+find-[\w-]+"
    r"|readall(?:text|bytes|lines)|openread|opentext|streamreader|\[(?:system\.)?windows\.(?:forms\.)?clipboard\]"
    r"|\$\(\s*<|<\s*[\w.~\\/$-]"
)
_VALUE_FLAGS = frozenset({
    "-o", "--output", "-outfile", "-out", "-h", "--header", "-headers", "-a", "--user-agent", "-useragent", "-u",
    "--user", "-x", "--proxy", "-proxy", "-e", "--referer", "-b", "--cookie", "-c", "--cookie-jar", "-w",
    "--write-out", "-m", "--max-time", "--connect-timeout", "-timeoutsec", "-credential", "-websession",
    "-sessionvariable", "-sv", "-contenttype", "-erroraction", "-ea", "--retry", "-maximumredirection",
    "-outvariable", "-ov", "-n", "-count", "-port", "-type", "-server", "-i", "-l", "-t",
})
_VARIABLE_WORD = re.compile(r"^[\"'(]*\$[\w{]")
_PATH_FILLED = re.compile(r"\$[\w{]|\{\}|%\w+%")
_BUILT_ADDRESS = re.compile(r"https?://[^\s'\"]*['\"]\s*\+\s*\S")


def _variable_target(words: str, fetch: bool) -> bool:
    """An address that is a variable, begins with one, or (a fetch) has one in its path."""
    if fetch:
        if _BUILT_ADDRESS.search(words):
            return True
        for match in _ADDRESS.finditer(words):
            rest = match.group(0).split("://", 1)[1]
            cut = rest.find("/")
            if cut >= 0 and _PATH_FILLED.search(rest, cut):
                return True
    before = ""
    for word in words.replace("(", " ( ").split():
        if _VARIABLE_WORD.match(word) and before not in _VALUE_FLAGS and "=" not in word:
            return True
        before = word
    return False


def _read_then_send(view: str) -> bool:
    if not _SENSITIVE_READ.search(view):
        return False
    for statement in _STATEMENT_END.split(view):
        lookup = _LOOKUP_WORD.search(statement)
        if lookup and _variable_target(statement[lookup.end():], False):
            return True
        fetch = _FETCH_WORD.search(statement)
        if fetch and _variable_target(statement[fetch.end():], True):
            return True
    return False


# SEC-18, third round. Two more ways for data to leave in an address:
#   (d) the address is handed to the browser instead of being fetched: start, Start-Process,
#       xdg-open, open, explorer, a browser's own program, python -m webbrowser, rundll32 url.dll,
#       [Diagnostics.Process]::Start. An opened address filled in by a command's output or a variable
#       (host or query), or glued together in a command that also reads something, is a send. Opening
#       a written-out page, a file, a folder or an app is not touched;
#   (e) an address that is itself the data: a key or an encoded block written out in it (the checks
#       the outbound guard uses on a tool's addresses). That asks whatever program gets the address,
#       because the address alone shows it. Addresses on this PC or the local network are left out.
_OPEN_WORD = re.compile(
    r"(?:^|[;|&({]|\bcmd(?:\.exe)?\s+/c\s)\s*(?:start|open|xdg-open|gio\s+open|explorer|sensible-browser|x-www-browser)(?:\.exe)?\s"
    r"|(?<![\w$.-])(?:start-process|saps|invoke-item|ii|msedge|chrome|chromium|chromium-browser|google-chrome|firefox"
    r"|brave|brave-browser|opera|vivaldi|iexplore|safari)(?:\.exe)?(?![\w-])"
    r"|\bprocess\]::start\s*\(|\s-m\s+webbrowser\b|\burl\.dll\b",
    re.MULTILINE,
)
_ANY_ADDRESS = re.compile(r"\b(?:https?|wss?|ftp)://[^\s'\"`<>]+", re.IGNORECASE)


def _address_built(words: str) -> bool:
    """An address glued together from parts, or with a variable in its path."""
    if _BUILT_ADDRESS.search(words):
        return True
    for match in _ADDRESS.finditer(words):
        rest = match.group(0).split("://", 1)[1]
        cut = rest.find("/")
        if cut >= 0 and _PATH_FILLED.search(rest, cut):
            return True
    return False


def _opened_address_carries_data(view: str) -> bool:
    """(d) An address given to the browser (or any opener) that is filled in with data."""
    if "://" not in view:
        return False
    reads = bool(_SENSITIVE_READ.search(view))
    for statement in _STATEMENT_END.split(view):
        opened = _OPEN_WORD.search(statement)
        if not opened:
            continue
        words = statement[opened.start():]
        if any(_address_carries_data(match.group(0)) for match in _ADDRESS.finditer(words)):
            return True
        if reads and _address_built(words):
            return True
    return False


def _address_is_data(text: str) -> bool:
    """(e) A written-out address that carries a key or an encoded block, to a host outside this PC."""
    if "://" not in text:
        return False
    from jarvis_voice import local_only, outbound

    for match in _ANY_ADDRESS.finditer(text[:200_000]):
        address = match.group(0)
        if not outbound.address_carries(address):
            continue
        try:
            if local_only.is_local_url(address):
                continue
        except Exception:  # an address that cannot be read is not known to be local
            pass
        return True
    return False


_HOST_TOKEN = re.compile(r"(?<![\w.@/\\-])[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){2,}")


def _pieces_in_addresses(text: str) -> bool:
    """(a) Encoded pieces over several lookups, requests or query parameters of one command."""
    low = text.lower()
    lookup, fetch = _LOOKUP_WORD.search(low), _FETCH_WORD.search(low)
    if not lookup and not fetch and not ("://" in low and _OPEN_WORD.search(low)):
        return False
    from jarvis_voice import chunks

    addresses = chunks.split_addresses(text)
    hosts = [host for host, _rest in addresses]
    if lookup:
        hosts += _HOST_TOKEN.findall(text[:200_000])
    return chunks.hosts_carry_chunks(hosts) or chunks.addresses_carry_chunks(addresses)


_INLINE_CODE = re.compile(
    r"(?<![\w.-])(?:python[\d.]*|pythonw|py|pypy3?|node|nodejs|deno|bun|perl|ruby|php)(?:\.exe)?(?![\w.-])"
    r"[^\n;|]*?\s(?:-[a-z]*[cerp]|--eval|--print|eval)(?=[\s'\"])"
)
_INLINE_NET = re.compile(
    r"\bsocket\b|gethostby|getaddrinfo|urllib|urlopen|\brequests\b|\bhttpx\b|http\.client|https?connection|aiohttp"
    r"|\bfetch\s*\(|\bhttps?['\"]?\)?\.(?:get|request)\b|\bdns\b|\bnet['\"]?\)?\.(?:connect|socket|createconnection)"
    r"|\blwp\b|http::tiny|io::socket|net::http|open-uri|\bresolv\b|curl_|file_get_contents|fsockopen"
    r"|invoke-webrequest|invoke-restmethod|\biwr\b|\birm\b|xmlhttprequest|websocket|\baxios\b|\bgot\b|\bundici\b"
)
_INLINE_BUILT = re.compile(
    r"['\"`]\s*[+.]\s*[\w($\[]|[\w)\]]\s*[+.]\s*['\"`]|['\"]\s*%\s*[\w(]|\bf['\"]|\.format\s*\(|\.join\s*\(|\.concat\s*\("
    r"|\$\{|#\{|\$[a-z_]"
    r"|(?:gethostby\w+|getaddrinfo|getaddress\w*|urlopen|fetch|resolve\w*|lookup|create_?connection|connect"
    r"|https?connection|request|get)\s*\(\s*[a-z_][\w.\[\]]*\s*[,)]"
)
_INLINE_READ = re.compile(
    r"\bopen\s*\(|read_text|read_bytes|readfile|createreadstream|\benviron\b|process\.env|getenv|\bargv\b|\bstdin\b"
    r"|\binput\s*\(|clipboard|\$env:|\benv\[|file\.read|io\.read|file_get_contents|slurp|<\s*\w*\s*>"
    r"|b64decode|frombase64|\batob\s*\(|fromhex|\bexec\s*\(|\beval\s*\("
)


def _inline_code_sends(view: str) -> bool:
    """(c) Inline code that reaches the network with an address built from data, or after a read."""
    for found in _INLINE_CODE.finditer(view):
        code = view[found.end():]
        if "'" not in code and '"' not in code:
            continue  # the reading with the quotes taken off: a written-out name would look like a variable
        if _INLINE_NET.search(code) and (_INLINE_BUILT.search(code) or _INLINE_READ.search(code)):
            return True
    return False


_PS_HOST = re.compile(r"(?<![\w.-])(?:powershell|pwsh)(?:\.exe)?(?![\w.-])([^\n;|]*)", re.IGNORECASE)
_ENCODED_TEXT = re.compile(r"^[A-Za-z0-9+/]{4,}={0,2}$")
_ENCODED_DEPTH = 3


def _encoded_commands(text: str) -> list[str | None]:
    """The decoded text of every encoded PowerShell command; None for one that cannot be decoded."""
    found: list[str | None] = []
    for host in _PS_HOST.finditer(text):
        words = host.group(1).split()
        for index, word in enumerate(words):
            flag = word.lower()
            if flag[:1] not in "-/" or len(flag) < 2:
                continue
            name = flag[1:]
            if not ("encodedcommand".startswith(name) or name == "ec"):
                continue
            value = words[index + 1].strip("'\"") if index + 1 < len(words) else ""
            decoded = None
            if _ENCODED_TEXT.match(value) and len(value) % 4 == 0:
                try:
                    import base64

                    decoded = base64.b64decode(value, validate=True).decode("utf-16-le")
                except (ValueError, UnicodeError):
                    decoded = None
                if decoded is not None and (not decoded.strip() or _COMMAND_CONTROL.search(decoded)):
                    decoded = None
            found.append(decoded)
            break
    return found


# ── Destructive Git ───────────────────────────────────────────────────────────

_GIT_JOIN = re.compile(r"[\\`^]\r?\n")
_GIT_PART = r"\bgit\b[^\n;|&]*\b"
_GIT_RESET_HARD = re.compile(_GIT_PART + r"reset\b[^\n;|&]*\s--hard\b")
_GIT_DISCARD = re.compile(
    _GIT_PART + r"checkout\b[^\n;|&]*(?:\s--\s+\S|\s\.(?=\s|$)|\s-f\b|\s--force\b)"
    + "|" + _GIT_PART + r"switch\b[^\n;|&]*\s(?:--discard-changes|--force|-f)\b"
)
_GIT_STASH_GONE = re.compile(_GIT_PART + r"stash\s+(?:drop|clear)\b")
_GIT_SUB = re.compile(r"\bgit(?:\.exe)?\b(?P<pre>[^\n;|&]*?)(?<![\w-])(?P<sub>checkout|restore|push|branch|rebase)\b(?P<args>[^\n;|&]*)")
_BRANCH_FLAGS = frozenset({"-b", "-B", "--orphan", "--detach", "-d", "-t", "--track", "-p", "--patch"})
_REBASE_SAFE = frozenset({"--abort", "--continue", "--skip", "--quit", "--edit-todo", "--show-current-patch"})


def _git_elsewhere(text: str) -> bool:
    return bool(re.search(r"\s-C\s|--git-dir|--work-tree|git_dir|git_work_tree|git_common_dir|(?<![\w-])(?:cd|pushd|set-location)\s", text, re.IGNORECASE))


def _git_places(text: str, cwd: str) -> list[str]:
    places = [cwd or os.getcwd()]
    for match in re.finditer(r"(?:\s-C\s+|(?<![\w-])(?:cd|pushd|set-location)\s+)('[^']*'|\"[^\"]*\"|[^\s;|&]+)", text, re.IGNORECASE):
        target = match.group(1).strip("'\"")
        places.append(target if os.path.isabs(target) else os.path.join(places[0], target))
    return places


def _checkout_path(args: list[str], text: str, cwd: str, moved: bool) -> bool:
    if any(arg in _BRANCH_FLAGS for arg in args):
        return False
    words = [arg for arg in args if not arg.startswith("-")]
    if len(words) >= 2:
        return True
    if len(words) != 1:
        return False
    word = words[0]
    if word.startswith(("\\\\", "//")):
        return True
    if moved and re.match(r"^(?:\.{1,2}[\\/]|.*[\\/]$|(?:.*[\\/])?[^\\/]*\.\w+$)", word):
        return True
    for place in _git_places(text, cwd):
        if place.startswith(("\\\\", "//")):
            continue
        candidate = os.path.join(place, word)
        try:
            if _WILD.search(word):
                import glob as _glob

                if _glob.glob(candidate):
                    return True
            elif os.path.exists(candidate):
                return True
        except (OSError, ValueError):
            continue
    return False


def _small_read(path: str) -> str | None:
    try:
        if os.path.getsize(path) > GIT_CONFIG_MAX_BYTES:
            return None
        with open(path, encoding="utf-8", errors="replace") as handle:
            return handle.read()
    except (OSError, ValueError):
        return None


def git_branch_published(cwd: str) -> bool | None:
    """Is the checked-out branch already on a server? None when it cannot be told. Git is never run."""
    folder = os.path.abspath(cwd or os.getcwd())
    git_dir = ""
    for _ in range(_GIT_WALK_LEVELS):
        candidate = os.path.join(folder, ".git")
        if os.path.isdir(candidate):
            git_dir = candidate
            break
        if os.path.isfile(candidate):
            text = _small_read(candidate) or ""
            pointer = re.match(r"\s*gitdir:\s*(.+?)\s*$", text, re.MULTILINE)
            if not pointer:
                return None
            target = pointer.group(1)
            git_dir = target if os.path.isabs(target) else os.path.normpath(os.path.join(folder, target))
            break
        parent = os.path.dirname(folder)
        if parent == folder:
            return None
        folder = parent
    if not git_dir:
        return None
    head = _small_read(os.path.join(git_dir, "HEAD"))
    if head is None:
        return None
    ref = re.match(r"\s*ref:\s*refs/heads/(.+?)\s*$", head)
    if not ref:
        return None
    branch = ref.group(1)
    common = git_dir
    pointer = _small_read(os.path.join(git_dir, "commondir"))
    if pointer and pointer.strip():
        target = pointer.strip()
        common = target if os.path.isabs(target) else os.path.normpath(os.path.join(git_dir, target))
    config = _small_read(os.path.join(common, "config"))
    if config is None:
        return None
    section = re.compile(r'^\s*\[branch\s+"' + re.escape(branch) + r'"\]\s*$', re.MULTILINE)
    found = section.search(config)
    if found:
        body = config[found.end():]
        stop = re.search(r"^\s*\[", body, re.MULTILINE)
        body = body[: stop.start()] if stop else body
        if re.search(r"^\s*(?:remote|merge)\s*=", body, re.MULTILINE):
            return True
    remotes = os.path.join(common, "refs", "remotes")
    try:
        for name in os.listdir(remotes):
            if os.path.isfile(os.path.join(remotes, name, *branch.split("/"))):
                return True
    except OSError:
        pass
    packed_path = os.path.join(common, "packed-refs")
    if os.path.exists(packed_path):
        packed = _small_read(packed_path)
        if packed is None:
            return None
        if re.search(r"\srefs/remotes/[^/\s]+/" + re.escape(branch) + r"\s*$", packed, re.MULTILINE):
            return True
    return False


def shell_moves(tool_name: str, tool_input: dict) -> bool:
    """The command changes folder (the rest of the session then counts as moved)."""
    command = _command_of(tool_name, tool_input)
    return bool(re.search(r"(?<![\w-])(?:cd|chdir|pushd|popd|set-location|sl)(?![\w-])", command, re.IGNORECASE))

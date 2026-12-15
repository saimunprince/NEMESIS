"""Tool calls written as plain text ("pseudo calls") — find them, take them out, read them.

Gemini (Flash-Lite most of all) sometimes writes a function call into its reply text instead of
making a real function call:

    দেখছি, sir।<default_api:Read file_path="C:\\...\\phone-photo.jpg"/>
    On it. print(default_api.mcp__jarvis__play_media(query="In the End Linkin Park"))
    <tool_call>{"name": "Read", "arguments": {"file_path": "C:\\a.txt"}}</tool_call>

Nothing runs, and the markup is shown in the chat and read aloud. `PseudoCalls` is a streaming
filter: `feed()` returns the text that is safe to pass on now (a possible call is held back until it
is complete), `finish()` returns the rest and every call it took out. `strip()` does the same for a
finished text. `to_call()` turns a parsed call into a real one when the tool is declared.

Only these shapes are touched: `<default_api:NAME …>` (also `default_api.NAME`), the block tags in
BLOCK_TAGS, `default_api.NAME(...)` (with or without `print(`), a ``` fence that holds one of
them, a markdown link whose target is arguments, `[NAME](key="value")` (hunter-fast, 8 Dec:
`[recall](query="favourite fruit")`), and `<call:default_api:NAME{key:value, …}>` with bare values
and often no closing `>` (Flash-Lite 3.1, 16 Dec: `<call:default_api:Bash{command:date,description:Get
current date and time}`). Every other tag (`<for-me>`, `<quiet:aside>`, `<b>`), a real
link (`[docs](https://…)`) and a bracket word (`[warm]`) pass through unchanged.
"""

from __future__ import annotations

import ast
import json
import re
from dataclasses import dataclass, field
from typing import Any

BLOCK_TAGS = ("tool_call", "tool_calls", "tool_code", "tool_use", "function_call", "function_calls", "functioncall")
_API = "default_api"
_CALL = "call"
_OPENER_NAMES = (_API, _CALL) + BLOCK_TAGS
# How far a held, unfinished pseudo call may grow before it is given up as ordinary text.
MAX_HOLD = 4000

_NAME_SO_FAR = re.compile(r"<\s*/?\s*([A-Za-z_]\w*)?")
_API_TAG = re.compile(
    r"<\s*/?\s*default_api\s*[:.]\s*([A-Za-z_][\w.\-]*)"
    r"((?:\s+[\w\-]+\s*=\s*(?:\"[^\"]*\"|'[^']*'|[^\s/>\"']+))*)\s*(/?)\s*>",
    re.IGNORECASE,
)
_ATTR = re.compile(r"([\w\-]+)\s*=\s*(?:\"([^\"]*)\"|'([^']*)'|([^\s/>\"']+))")
_PY_CALL = re.compile(r"(print\s*\(\s*)?default_api\s*\.\s*([A-Za-z_]\w*)\s*\(")
_PY_PREFIXES = ("default_api", "print(default_api")
_FENCE = "```"
# `[NAME](key=…)`: the name, then the start of keyword arguments.
_LINK_NAME = re.compile(r"\[\s*`?([A-Za-z_][\w.\-]{0,80})`?\s*\]")
_LINK_NAME_SO_FAR = re.compile(r"\[\s*`?(?:[A-Za-z_][\w.\-]{0,80})?`?\s*")
_LINK_ARGS = re.compile(r"\(\s*[A-Za-z_]\w*\s*=")
_LINK_ARGS_SO_FAR = re.compile(r"\(\s*(?:[A-Za-z_]\w*)?\s*")
# `<call:default_api:NAME{…}` (the `default_api:` part may be missing), up to the opening brace.
_CALL_HEAD = re.compile(r"<\s*call\s*:\s*(?:default_api\s*[:.]\s*)?([A-Za-z_][\w.\-]*)\s*([{(])")
_CALL_HEAD_SO_FAR = re.compile(r"<\s*call\s*(?::\s*(?:[\w.\-]+\s*(?:[:.]\s*[\w.\-]*)?)?\s*)?")
# In `{a:1,b:some words}` a new key starts at a comma followed by `name:`.
_BARE_KEY = re.compile(r"(?:^|,)\s*[\"']?([A-Za-z_]\w*)[\"']?\s*:")


@dataclass
class Call:
    """One pseudo call taken out of the text. `name` is empty when it could not be read."""

    name: str = ""
    args: dict[str, Any] = field(default_factory=dict)
    raw: str = ""
    complete: bool = True


def _attrs(text: str) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for match in _ATTR.finditer(text or ""):
        value = next((group for group in match.groups()[1:] if group is not None), "")
        out[match.group(1)] = value
    return out


def _json_call(text: str) -> Call:
    """`{"name": …, "arguments"|"args"|"parameters"|"input": {…}}` inside a block tag."""
    raw = text.strip()
    try:
        data = json.loads(raw)
    except ValueError:
        py = _PY_CALL.search(raw)
        if py:
            end = _close_paren(raw, py.end() - 1)
            if end > 0:
                return _py_call(py.group(2), raw[py.end():end - 1], raw)
        return Call(raw=raw)
    if isinstance(data, list) and data:
        data = data[0]
    if not isinstance(data, dict):
        return Call(raw=raw)
    name = str(data.get("name") or data.get("tool") or data.get("function") or "")
    args = next((data[key] for key in ("arguments", "args", "parameters", "input") if isinstance(data.get(key), dict)), {})
    if isinstance(data.get("arguments"), str):
        try:
            args = json.loads(data["arguments"])
        except ValueError:
            args = {}
    return Call(name=name, args=args if isinstance(args, dict) else {}, raw=raw)


def _bare_args(inner: str) -> dict[str, Any] | None:
    """`a:1,b:some words, with a comma` or JSON: the arguments; None when no `key:` starts it."""
    text = inner.strip()
    try:
        data = json.loads("{" + text + "}")
        if isinstance(data, dict):
            return data
    except ValueError:
        pass
    keys = list(_BARE_KEY.finditer(text))
    if not keys or keys[0].start() != 0:
        return None if text else {}
    args: dict[str, Any] = {}
    for at, key in enumerate(keys):
        end = keys[at + 1].start() if at + 1 < len(keys) else len(text)
        value = text[key.end():end].strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        args[key.group(1)] = value
    return args


def _match_call_tag(rest: str, i: int, final: bool) -> tuple[str, int, Call | None]:
    """`<call:default_api:NAME{key:value, …}` (a `>` after the brace is optional)."""
    head = _CALL_HEAD.match(rest)
    if not head:
        if not final and len(rest) < 200 and _CALL_HEAD_SO_FAR.fullmatch(rest):
            return "more", -1, None  # the name or the brace is still arriving
        return "text", i + 1, None
    end = _close_paren(rest, head.end() - 1)
    if end < 0:
        if not final and len(rest) < MAX_HOLD:
            return "more", -1, None
        stop = rest.find("\n")
        stop = stop if stop >= 0 else len(rest)
        return "call", i + stop, Call(name=head.group(1), raw=rest[:stop], complete=False)
    tail = re.match(r"\s*/?\s*>", rest[end:])
    if tail:
        end += tail.end()
    elif not final and not rest[end:].strip():
        return "more", -1, None  # a closing ">" may still come
    args = _bare_args(rest[head.end():_close_paren(rest, head.end() - 1) - 1])
    if args is None:
        return "call", i + end, Call(name=head.group(1), raw=rest[:end], complete=False)
    return "call", i + end, Call(name=head.group(1), args=args, raw=rest[:end])


def _py_call(name: str, inner: str, raw: str) -> Call:
    """`default_api.NAME(a="x", b=2)` — keyword arguments with plain values only."""
    try:
        node = ast.parse(f"f({inner})", mode="eval").body
    except SyntaxError:
        return Call(name=name, raw=raw, complete=False)
    if not isinstance(node, ast.Call) or node.args:
        return Call(name=name, raw=raw, complete=False)
    args: dict[str, Any] = {}
    for keyword in node.keywords:
        if keyword.arg is None:
            return Call(name=name, raw=raw, complete=False)
        try:
            args[keyword.arg] = ast.literal_eval(keyword.value)
        except (ValueError, SyntaxError):
            return Call(name=name, raw=raw, complete=False)
    return Call(name=name, args=args, raw=raw)


def _close_paren(text: str, open_at: int) -> int:
    """Index just past the `)` that closes the `(` at `open_at` (quotes respected); -1 if not yet."""
    depth = 0
    quote = ""
    i = open_at
    while i < len(text):
        char = text[i]
        if quote:
            if char == "\\":
                i += 1
            elif char == quote:
                quote = ""
        elif char in "\"'":
            quote = char
        elif char in "([{":
            depth += 1
        elif char in ")]}":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return -1


def _next_suspect(buf: str, start: int) -> int:
    found = [index for index in (buf.find("<", start), buf.find(_FENCE, start), buf.find(_API, start), buf.find("print(", start), buf.find("[", start)) if index >= 0]
    return min(found) if found else -1


def _partial_tail(buf: str, start: int) -> int:
    """Where a trailing piece that could still grow into a pseudo call starts ("…def", "…pri", "…``")."""
    for size in range(min(len(buf) - start, len("print(default_api")), 0, -1):
        tail = buf[len(buf) - size:]
        if any(prefix.startswith(tail) for prefix in _PY_PREFIXES + (_FENCE,)):
            return len(buf) - size
    return -1


def _match_at(buf: str, i: int, final: bool) -> tuple[str, int, Call | None]:
    """At a suspect position: ("call", end, call) | ("text", end, None) | ("more", -1, None)."""
    rest = buf[i:]
    if rest.startswith("["):
        return _match_link(rest, i, final)
    if rest.startswith(_FENCE):
        close = buf.find(_FENCE, i + 3)
        if close < 0:
            if not final:
                return "more", -1, None
            body = rest[3:]
            if _API in body or body.lower().startswith(BLOCK_TAGS):
                return "call", len(buf), _json_call(body.split("\n", 1)[-1]) if _API in body else Call(raw=body, complete=False)
            return "text", len(buf), None
        body = buf[i + 3:close]
        lang, _, code = body.partition("\n")
        if _API in body or lang.strip().lower() in BLOCK_TAGS:
            return "call", close + 3, _json_call(code if lang.strip() else body)
        return "text", close + 3, None
    if rest.startswith("<"):
        so_far = _NAME_SO_FAR.match(rest)
        name = (so_far.group(1) or "") if so_far else ""
        if so_far and so_far.end() == len(rest):
            # The tag's name is still arriving.
            if not final and any(opener.startswith(name.lower()) for opener in _OPENER_NAMES):
                return "more", -1, None
            if final and name.lower() in _OPENER_NAMES:
                return "call", len(buf), Call(raw=rest, complete=False)
            return "text", i + 1, None
        low = name.lower()
        if low == _CALL:
            return _match_call_tag(rest, i, final)
        if low == _API:
            tag = _API_TAG.match(rest)
            if tag:
                end = i + tag.end()
                call = Call(name=tag.group(1), args=_attrs(tag.group(2)), raw=tag.group(0))
                if rest.lstrip("< ").startswith("/") or tag.group(3):
                    return "call", end, call  # self-closing, or a stray closing tag
                close = re.compile(r"<\s*/\s*default_api\s*(?:[:.]\s*[\w.\-]*)?\s*>", re.IGNORECASE).search(buf, end)
                if close:
                    inner = buf[end:close.start()].strip()
                    if inner and not call.args:
                        call.args = _json_call(inner).args or _json_call('{"arguments": ' + inner + "}").args
                    call.raw = buf[i:close.end()]
                    return "call", close.end(), call
                if not final and len(rest) < MAX_HOLD:
                    return "more", -1, None
                return "call", end, call
            if ">" in rest or final or len(rest) >= MAX_HOLD:
                # A broken tag (or one cut off): take it out up to its end, unread.
                stop = rest.find(">")
                return "call", (i + stop + 1) if stop >= 0 else len(buf), Call(raw=rest[: stop + 1] if stop >= 0 else rest, complete=False)
            return "more", -1, None
        if low in BLOCK_TAGS:
            opened = rest.find(">")
            if opened < 0:
                return ("call", len(buf), Call(raw=rest, complete=False)) if final else ("more", -1, None)
            if rest.lstrip("< ").startswith("/"):
                return "call", i + opened + 1, None  # a stray closing tag
            close = re.compile(rf"<\s*/\s*{low}\s*>", re.IGNORECASE).search(buf, i + opened + 1)
            if close:
                return "call", close.end(), _json_call(buf[i + opened + 1:close.start()])
            if not final and len(rest) < MAX_HOLD:
                return "more", -1, None
            return "call", len(buf), Call(raw=rest, complete=False)
        return "text", i + 1, None
    # default_api.NAME( … ) or print(default_api.NAME( … ))
    py = _PY_CALL.match(rest)
    if py:
        end = _close_paren(rest, py.end() - 1)
        if end < 0:
            if not final and len(rest) < MAX_HOLD:
                return "more", -1, None
            return "call", len(buf), Call(name=py.group(2), raw=rest, complete=False)
        call = _py_call(py.group(2), rest[py.end():end - 1], rest[:end])
        if py.group(1):
            after = re.match(r"\s*\)", rest[end:])
            if after:
                end += after.end()
            elif not final and not rest[end:].strip():
                return "more", -1, None  # the closing ")" of print( is still to come
        return "call", i + end, call
    if not final and len(rest) < 200:
        compact = re.sub(r"\s+", "", rest)
        # Still arriving: "defau", "print(def", "default_api.mcp__jar" (no "(" yet).
        if any(prefix.startswith(compact) for prefix in _PY_PREFIXES) or re.fullmatch(r"(print\()?default_api(\.\w*)?", compact):
            return "more", -1, None
    return "text", i + 1, None


def _match_link(rest: str, i: int, final: bool) -> tuple[str, int, Call | None]:
    """`[NAME](key="value", …)` at `rest`: a call; a real link or a bracket word: text."""
    head = _LINK_NAME.match(rest)
    if not head:
        if not final and len(rest) < 200 and _LINK_NAME_SO_FAR.fullmatch(rest):
            return "more", -1, None  # the name is still arriving
        return "text", i + 1, None
    after = rest[head.end():]
    if not after:
        return ("text", i + head.end(), None) if final else ("more", -1, None)
    if not after.startswith("("):
        return "text", i + head.end(), None
    if not _LINK_ARGS.match(after):
        if not final and len(after) < 200 and _LINK_ARGS_SO_FAR.fullmatch(after):
            return "more", -1, None
        return "text", i + head.end(), None
    end = _close_paren(rest, head.end())
    if end < 0:
        line_end = rest.find("\n")
        if not final and line_end < 0 and len(rest) < MAX_HOLD:
            return "more", -1, None
        # Not closed by the end of its line: taken out up to there (a link is one line).
        stop = line_end if line_end >= 0 else len(rest)
        return "call", i + stop, Call(name=head.group(1), raw=rest[:stop], complete=False)
    return "call", i + end, _py_call(head.group(1), rest[head.end() + 1:end - 1], rest[:end])


def _scan(buf: str, final: bool) -> tuple[str, str, list[Call]]:
    out: list[str] = []
    calls: list[Call] = []
    i = 0
    while i < len(buf):
        j = _next_suspect(buf, i)
        if j < 0:
            if not final:
                cut = _partial_tail(buf, i)
                if cut >= 0:
                    out.append(buf[i:cut])
                    return "".join(out), buf[cut:], calls
            out.append(buf[i:])
            i = len(buf)
            break
        out.append(buf[i:j])
        kind, end, call = _match_at(buf, j, final)
        if kind == "more":
            return "".join(out), buf[j:], calls
        if kind == "call":
            if call is not None:
                calls.append(call)
            i = end
            continue
        out.append(buf[j:end])
        i = end
    return "".join(out), "", calls


# ReAct-style lines a small model writes instead of acting (live, hunter-fast, 7 Dec 2026):
#     Action: Saving memory note …
# Nothing runs. A line that starts with one of these heads (after spaces or markdown marks) is
# taken out whole; text elsewhere in a line ("the action: …") is left alone.
_ACTION_HEAD = re.compile(r"[ \t]*(?:[*_>#\-][ \t]*)*(?:action(?:[ \t]+input)?|observation)[ \t]*[*_]*[ \t]*:", re.IGNORECASE)
def _prefixes(word: str) -> str:
    """Regex for any prefix of `word` ("", "a", "ac", … "action")."""
    return "".join(f"(?:{re.escape(char)}" for char in word) + ")?" * len(word)


_ACTION_SO_FAR = re.compile(
    r"[ \t]*(?:[*_>#\-][ \t]*)*(?:" + _prefixes("action") + r"(?:[ \t]+" + _prefixes("input") + r")?|"
    + _prefixes("observation") + r")[ \t]*[*_]*[ \t]*",
    re.IGNORECASE,
)


def _could_be_action(text: str) -> bool:
    """A line start that may still grow into an action head ("Act", "**Action", "Action ")."""
    return "\n" not in text and len(text) <= 40 and _ACTION_SO_FAR.fullmatch(text) is not None


class ActionLines:
    """Streaming: lines that start with "Action:" / "Action Input:" / "Observation:" are dropped."""

    def __init__(self) -> None:
        self._state = "start"  # "start" (at a line start) | "pass" | "drop"
        self._buf = ""
        self._dropped = ""
        self.lines: list[str] = []

    def _run(self, text: str, final: bool) -> str:
        buf, self._buf = self._buf + (text or ""), ""
        out: list[str] = []
        i = 0
        while i < len(buf):
            if self._state == "pass":
                end = buf.find("\n", i)
                if end < 0:
                    out.append(buf[i:])
                    break
                out.append(buf[i:end + 1])
                i = end + 1
                self._state = "start"
            elif self._state == "drop":
                end = buf.find("\n", i)
                if end < 0:
                    self._dropped += buf[i:]
                    break
                self.lines.append((self._dropped + buf[i:end]).strip())
                self._dropped = ""
                i = end + 1
                self._state = "start"
            else:
                rest = buf[i:]
                head = _ACTION_HEAD.match(rest)
                if head:
                    self._state = "drop"
                    self._dropped = head.group(0)
                    i += head.end()
                elif not final and _could_be_action(rest):
                    self._buf = rest
                    break
                else:
                    self._state = "pass"
        if final and self._state == "drop" and self._dropped:
            self.lines.append(self._dropped.strip())
            self._dropped = ""
        return "".join(out)

    def feed(self, text: str) -> str:
        return self._run(text, final=False)

    def finish(self) -> str:
        return self._run("", final=True)


def _tidy(text: str) -> str:
    """Spaces left where a call was taken out."""
    text = re.sub(r"[ \t]{2,}", " ", text)
    return re.sub(r"\n{3,}", "\n\n", text)


class PseudoCalls:
    """Streaming filter. feed() → text to pass on now; finish() → (rest of the text, calls found).

    "Action: …" lines (ActionLines) are taken out too; they are kept in `actions`, not `calls`
    (nothing in them can be run)."""

    def __init__(self) -> None:
        self._held = ""
        self._lines = ActionLines()
        self.calls: list[Call] = []

    @property
    def actions(self) -> list[str]:
        return list(self._lines.lines)

    def feed(self, text: str) -> str:
        clean, self._held, calls = _scan(self._held + self._lines.feed(text), final=False)
        self.calls.extend(calls)
        return clean

    def finish(self) -> tuple[str, list[Call]]:
        clean, _, calls = _scan(self._held + self._lines.finish(), final=True)
        self._held = ""
        self.calls.extend(calls)
        return clean, list(self.calls)


def strip(text: str) -> tuple[str, list[Call]]:
    """A finished text without its pseudo calls (and "Action: …" lines), and the calls."""
    lines = ActionLines()
    kept = lines.feed(text or "") + lines.finish()
    clean, _, calls = _scan(kept, final=True)
    return (_tidy(clean) if calls or lines.lines else clean), calls


def _coerce(value: Any, schema: dict[str, Any]) -> Any:
    kind = str(schema.get("type") or "").lower() if isinstance(schema, dict) else ""
    if not isinstance(value, str):
        return value
    try:
        if kind == "integer":
            return int(float(value))
        if kind == "number":
            return float(value)
        if kind == "boolean":
            return value.strip().lower() in ("true", "1", "yes")
        if kind in ("array", "object"):
            return json.loads(value)
    except ValueError:
        return value
    return value


def to_call(call: Call, declarations: list[dict[str, Any]], aliases: dict[str, str] | None = None) -> tuple[str, dict[str, Any]] | None:
    """(declared Gemini name, arguments) when the pseudo call names a declared tool and has every
    required argument; None otherwise. `aliases` maps a declared name to the tool's real name."""
    if not call.complete or not call.name:
        return None
    wanted = call.name.strip()
    by_name: dict[str, dict[str, Any]] = {}
    for decl in declarations or []:
        if isinstance(decl, dict) and decl.get("name"):
            by_name[str(decl["name"])] = decl
            if aliases and aliases.get(str(decl["name"])):
                by_name.setdefault(aliases[str(decl["name"])], decl)
    decl = by_name.get(wanted)
    if decl is None:
        # The model often drops the server part: "play_media" for "mcp__jarvis__play_media".
        tails = [d for name, d in by_name.items() if name.endswith("__" + wanted)]
        decl = tails[0] if len(tails) == 1 else None
    if decl is None:
        return None
    schema = decl.get("parametersJsonSchema") or decl.get("parameters") or {}
    props = schema.get("properties") if isinstance(schema, dict) and isinstance(schema.get("properties"), dict) else {}
    args = {key: _coerce(value, props.get(key, {})) for key, value in call.args.items() if not props or key in props}
    required = schema.get("required") if isinstance(schema, dict) and isinstance(schema.get("required"), list) else []
    if any(key not in args for key in required):
        return None
    return str(decl["name"]), args

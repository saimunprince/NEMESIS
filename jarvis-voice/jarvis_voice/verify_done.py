"""Verified completion (remediation plan, P1 intelligence): a tool that was accepted is not "done".

honesty.py holds back a reply that claims finished work ("I've saved it", "opened", "sent") until a
matching tool has run. Before this file, any matching tool that came back without an error made
the claim true. Now the effect is checked where it can be, and the check decides:

    seen     the effect was looked at and is there: the file exists and holds what was written,
             the edited text is in the file
    receipt  the tool's own success report, the only proof there is (a command that finished,
             one of Jarvis's app tools, a reminder the harness took); trusted as before
    asked    accepted, but the effect is not there yet or cannot be checked: a command moved to
             the background (only for the kinds its own text could be doing), a command that
             hands a program, file or link to the system to open (Start-Process, start,
             xdg-open...: "opened" only), an app tool whose answer says it only handed the
             request on (`checked: false` → `asked_note`). A claim of done work is then said as
             "asked", never as "done" (honesty.ClaimGuard.tool_asked / honesty.asked_line)
    missing  the check ran and did not find the effect: no file, or not what was written. The
             claim stays held and the honest "I couldn't" line is said (honesty.honest_line),
             even when another tool in the same turn was only asked (ClaimGuard.tool_missing)
    none     the tool claims no effect (reads, searches)
    unchanged  a screen click or Enter (mcp__computer__) whose own effect check (screen.py,
             ScreenTools.effect_of, never the result's text) saw no change: nothing was seen to
             happen. Only with [screen] unchanged_claims (off by default: a page that changes
             after the check's settle time would be held although it worked). Not "done": while the turn's latest click or Enter is unchanged, a claim of
             done work is held and said as "nothing changed" (honesty.ClaimGuard.screen_unchanged);
             a later click or Enter that is not unchanged brings back the old rule (its receipt)
             (FREEFALL_AUDIT.md F7). An action meant to change nothing is still reportable: the
             brain is told, and says what it sees ("it was already open"), which claims nothing

`note()` is the short engine note the brain gets with the tool result for the cases that change
what it should say (missing, asked) and for files it wrote outside the memory folder (what was
seen), so the answer says what was actually seen.

Pure apart from reading the file that was just written (size capped, local only, nothing sent).
"""

from __future__ import annotations

import os
import re
from dataclasses import dataclass, field
from typing import Any

from jarvis_voice import honesty

SEEN, RECEIPT, ASKED, MISSING, NONE = "seen", "receipt", "asked", "missing", "none"
UNCHANGED = "unchanged"

# The screen hands' tools (screen.py SERVER "computer") and the words their effect check adds to a
# result when an action changed nothing (screen.py NO_CHANGE_NOTE is built from this). The words are
# for the brain only: `check` never looks for them (the same text holds names read off the screen).
SCREEN_PREFIX = "mcp__computer__"
NO_CHANGE_MARK = "No visible change on the screen."
# The screen tools whose "nothing changed" means the turn's work may not be done: the clicks
# (vision/tools.py click_text goes through them) and a key press ending in Enter.
SCREEN_CLICKS = frozenset({"left_click", "double_click", "triple_click", "right_click", "click_element", "click_text"})
_ENTER_KEYS = frozenset({"return", "enter", "kp_enter"})

# Files up to this size are read back and compared; bigger ones are checked by existence and
# size only. First value (not measured): a written report or note is far smaller.
READ_BACK_BYTES = 2 * 1024 * 1024

WRITE_TOOLS = frozenset({"Write"})
EDIT_TOOLS = frozenset({"Edit", "MultiEdit"})
NOTEBOOK_TOOLS = frozenset({"NotebookEdit"})
SHELL_TOOLS = frozenset({"Bash", "PowerShell"})

# An app tool that only handed the request on (a link given to the browser, a message queued)
# says so with this mark in its text (`asked_note`); the engine adds it for a bridge result with
# `checked: false` (agent_gate._bridge_tool). It is honoured only on Jarvis's own app tools and
# only as the engine's closing note: the same words inside a file, a page or a command's output
# never change what is said about completion.
ASKED_MARK = "[Engine note, not their words: accepted, not checked"
_ASKED_TAIL = re.compile(
    re.escape(ASKED_MARK) + r"(?: \([^()\n]{0,80}\))?\. Say it was asked for or started, not that it is done\.\]\s*$"
)
APP_TOOL_PREFIX = "mcp__jarvis__"  # agent_words.MCP_SERVER: the app tools the bridge runs
# Claude Code's answer for a command it moved to the background.
_BACKGROUND = re.compile(r"running in (?:the )?background|background (?:task|shell|job) (?:id|started)|backgroundTaskId", re.I)

# A command that hands something to the system to open (a program, a file, a link) and returns:
# its exit says the request was taken, not that a window is there. Said as asked for the
# "opened" kind until a window check exists (the desktop team's window tools).
_STATEMENT = r"(?:^|[;&|({=\n]|\bcmd(?:\.exe)?\s+/[ck])\s*(?:&\s*)?"
_LAUNCH = re.compile(
    _STATEMENT + r"(?:Start-Process|saps|start|Invoke-Item|ii|explorer(?:\.exe)?|xdg-open|gio\s+open|open|"
    r"rundll32(?:\.exe)?\s+url(?:\.dll)?,)(?=[\s\"'])",
    re.I | re.M,
)
# What a command running in the background could plausibly be doing, from its own text. Only
# these kinds are said as asked; a claim of anything else (a build in the background and "I've
# sent the email") gets the honest "I couldn't" line. First values, judged loosely on purpose.
_SHELL_KINDS: tuple[tuple[frozenset[str], re.Pattern[str]], ...] = (
    (frozenset({honesty.OPENED}), _LAUNCH),
    (frozenset({honesty.SENT}), re.compile(
        r"Send-MailMessage|\bsendmail\b|\bmailx?\s|\bsmtp|\bcurl\b[^\n]*(?:-X\s*POST|--data|\s-d\s|-F\s)|"
        r"Invoke-(?:RestMethod|WebRequest)[^\n]*-Method\s+Post", re.I)),
    (frozenset({honesty.REMINDER}), re.compile(
        r"\bschtasks\b|Register-ScheduledTask|New-ScheduledTask|\bcrontab\b|\bat\s+\d|\bsystemd-run\b", re.I)),
    (frozenset({honesty.MEMORY, honesty.TODO, honesty.REMINDER}), re.compile(
        r"(?<![\d<>=-])>>?(?![>=&])(?!\s*(?:\$null|/dev/null|nul\b))|\bOut-File\b|\bSet-Content\b|\bAdd-Content\b|"
        r"\btee\b|\bNew-Item\b|\bCopy-Item\b|\bMove-Item\b|(?:^|[;&|\s])(?:cp|mv|copy|move)\s", re.I | re.M)),
    (frozenset({honesty.FORGOT}), re.compile(r"\bRemove-Item\b|(?:^|[;&|\s])(?:rm|del|erase)\s", re.I | re.M)),
    # A command in the background is itself something started: "the task has started" is said as asked.
    (frozenset({honesty.STARTED}), re.compile(r"\S")),
)
# A Git Bash drive path (/c/Users/...): on Windows os.path.isabs says yes, but it means C:\Users\...
_GIT_BASH_DRIVE = re.compile(r"^/([a-zA-Z])(?=/)")
_WINDOWS_ABS = re.compile(r"^(?:[a-zA-Z]:[\\/]|\\\\|//)")


@dataclass(frozen=True)
class Check:
    status: str
    seen: str = ""                     # what was actually seen, in plain words ("" = nothing to add)
    kinds: frozenset[str] = field(default_factory=frozenset)
    path: str = ""                     # the file checked, when there was one
    # ASKED only: kinds the same call still makes true on its own receipt (a finished command
    # that launched a program: "opened" is asked, the rest is its exit as before).
    also_true: frozenset[str] = field(default_factory=frozenset)

    @property
    def makes_true(self) -> bool:
        """The claim of done work may be said as it is."""
        return self.status in (SEEN, RECEIPT)


def presses_enter(text: Any) -> bool:
    """Does this key text (the screen `key` tool's, hands.parse_keys form) end with Enter ("Return",
    "ctrl+Return", "h i Return")?"""
    cleaned = re.sub(r"\s*\+\s*(?=\S)", "+", str(text or "").strip())
    last = cleaned.split()[-1] if cleaned.split() else ""
    return any(part.casefold() in _ENTER_KEYS for part in re.split(r"\+(?=.)", last) if part)


def screen_effect_call(name: Any, args: dict[str, Any] | None) -> bool:
    """A screen click, or a key press ending in Enter: the actions whose "nothing changed" means the
    turn's work may not be done (`UNCHANGED`)."""
    name = str(name or "")
    if not name.startswith(SCREEN_PREFIX):
        return False
    short = name[len(SCREEN_PREFIX):]
    return short in SCREEN_CLICKS or (short == "key" and presses_enter((args or {}).get("text")))


def asked_note(what: str = "") -> str:
    """The mark an app tool's text carries when it handed the request on without seeing the effect."""
    thing = " ".join(str(what or "").split())[:80]
    return (
        f"{ASKED_MARK}{f' ({thing})' if thing else ''}. Say it was asked for or started, not that it is done.]"
    )


def _text_of(response: Any) -> str:
    if response is None:
        return ""
    if isinstance(response, str):
        return response
    if isinstance(response, dict):
        parts = [str(response.get(key) or "") for key in ("stdout", "output", "text", "result", "content")]
        if response.get("backgroundTaskId"):
            parts.append("backgroundTaskId")
        return "\n".join(part for part in parts if part)
    if isinstance(response, list):
        return "\n".join(_text_of(item.get("text") if isinstance(item, dict) else item) for item in response)
    return str(response)


_QUOTES = str.maketrans({"‘": "'", "’": "'", "“": '"', "”": '"'})


def _norm(text: str) -> str:
    """Text as compared: the file tools may change line endings, curly quotes (Edit keeps the
    file's quote style) and trailing spaces, so those never count as a difference; every run of
    white space is one space. The words and their order still have to match."""
    return " ".join(str(text or "").translate(_QUOTES).split())


def _decode(data: bytes) -> str:
    if data.startswith(b"\xef\xbb\xbf"):
        return data[3:].decode("utf-8", errors="replace")
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16", errors="replace")
    return data.decode("utf-8", errors="replace")


def _size_words(size: int) -> str:
    if size < 1024:
        return f"{size} bytes"
    if size < 1024 * 1024:
        return f"{size / 1024:.1f} KB"
    return f"{size / (1024 * 1024):.1f} MB"


def _read_back(path: str) -> tuple[int, str | None]:
    """(size, text) of a file just written; text None when it is too big to read back. Raises OSError when absent."""
    size = os.path.getsize(path)
    if size > READ_BACK_BYTES:
        return size, None
    with open(path, "rb") as handle:
        return size, _decode(handle.read())


def native_path(raw: Any, *, windows: bool | None = None) -> str:
    """An absolute path this machine can open, or "" (then the tool's own word is kept).

    On Windows a Git Bash drive path (/c/Users/x) becomes C:/Users/x, and a path with no drive
    (/Users/x, which os.path.isabs accepts and resolves on the current drive) is not looked at."""
    windows = os.name == "nt" if windows is None else windows
    path = str(raw or "").strip()
    if not path:
        return ""
    if windows:
        path = _GIT_BASH_DRIVE.sub(lambda match: f"{match.group(1).upper()}:", path, count=1)
        return path if _WINDOWS_ABS.match(path) else ""
    return path if os.path.isabs(path) else ""


def _file_path(args: dict[str, Any], response: Any = None) -> str:
    # The tool's own answer names the file it wrote (the SDK's Write / Edit: `filePath`); prefer it.
    if isinstance(response, dict):
        told = native_path(response.get("filePath") or response.get("file_path"))
        if told:
            return told
    return native_path(args.get("file_path") or args.get("notebook_path") or args.get("path"))


def _check_write(args: dict[str, Any], kinds: frozenset[str], response: Any = None) -> Check:
    path = _file_path(args, response)
    if not path:
        return Check(RECEIPT, kinds=kinds)  # no absolute path to look at: the tool's word is all there is
    name = os.path.basename(path)
    try:
        size, text = _read_back(path)
    except OSError:
        return Check(MISSING, f"{name} is not there", kinds, path)
    if text is not None and _norm(text) != _norm(str(args.get("content") or "")):
        return Check(MISSING, f"{name} is there ({_size_words(size)}) but does not hold what was written", kinds, path)
    return Check(SEEN, f"{name} is there ({_size_words(size)})", kinds, path)


def _check_edit(name: str, args: dict[str, Any], kinds: frozenset[str], response: Any = None) -> Check:
    path = _file_path(args, response)
    if not path:
        return Check(RECEIPT, kinds=kinds)
    base = os.path.basename(path)
    try:
        size, text = _read_back(path)
    except OSError:
        return Check(MISSING, f"{base} is not there", kinds, path)
    if text is None:
        return Check(SEEN, f"{base} is there ({_size_words(size)})", kinds, path)
    edits = args.get("edits") if name == "MultiEdit" else [args]
    body = _norm(text)
    for edit in edits if isinstance(edits, list) else []:
        if not isinstance(edit, dict):
            continue
        new, old = _norm(str(edit.get("new_string") or "")), _norm(str(edit.get("old_string") or ""))
        if new and new not in body:
            return Check(MISSING, f"{base} does not hold the change", kinds, path)
        if not new and old and edit.get("replace_all") and old in body:
            return Check(MISSING, f"{base} still holds the text that was to be removed", kinds, path)
    return Check(SEEN, f"{base} is there with the change ({_size_words(size)})", kinds, path)


def _check_notebook(args: dict[str, Any], kinds: frozenset[str], response: Any = None) -> Check:
    path = _file_path(args, response)
    if not path:
        return Check(RECEIPT, kinds=kinds)
    if not os.path.isfile(path):
        return Check(MISSING, f"{os.path.basename(path)} is not there", kinds, path)
    return Check(SEEN, f"{os.path.basename(path)} is there", kinds, path)


def check(name: str, args: dict[str, Any] | None, response: Any = None, *, kinds: frozenset[str] | None = None,
          screen_changed: bool | None = None) -> Check:
    """What can be said about a tool call that came back without an error.

    `kinds` are the claim kinds the call could make true (honesty.kinds_for_tool, plus the memory
    kinds for a memory save); None = work them out from the name. `response` is the tool's
    answer (text, the SDK's tool_response, or result blocks). `screen_changed`: for a screen click
    or Enter, the screen hands' own effect check of this call (screen.ScreenTools.effect_of: False =
    no visible change; None = not known, or [screen] unchanged_claims is off). Never taken from the
    result's text: that also holds the names of controls on the screen, which anyone can set.
    """
    name = str(name or "")
    args = dict(args or {})
    kinds = frozenset(honesty.kinds_for_tool(name) if kinds is None else kinds)
    text = _text_of(response)
    if name.startswith(APP_TOOL_PREFIX) and _ASKED_TAIL.search(text):
        return Check(ASKED, "it was handed on; the result was not checked", kinds)
    if screen_effect_call(name, args):
        if screen_changed is False:
            what = "Enter" if name == SCREEN_PREFIX + "key" else "click"
            return Check(UNCHANGED, f"nothing changed on the screen after the {what}", kinds or frozenset({honesty.OPENED}))
        if name == SCREEN_PREFIX + "key":
            return Check(NONE)  # a key press never makes a claim of done work true on its own
    if not kinds:
        return Check(NONE)
    if name in WRITE_TOOLS:
        return _check_write(args, kinds, response)
    if name in EDIT_TOOLS:
        return _check_edit(name, args, kinds, response)
    if name in NOTEBOOK_TOOLS:
        return _check_notebook(args, kinds, response)
    if name in SHELL_TOOLS:
        return _check_shell(args, kinds, text)
    return Check(RECEIPT, kinds=kinds)


def shell_kinds(command: str) -> frozenset[str]:
    """The claim kinds a command's own text makes plausible (judged loosely; empty = none of them)."""
    found: set[str] = set()
    for kinds, pattern in _SHELL_KINDS:
        if pattern.search(command):
            found |= kinds
    return frozenset(found)


def _check_shell(args: dict[str, Any], kinds: frozenset[str], text: str) -> Check:
    command = str(args.get("command") or "")
    if args.get("run_in_background") is True or _BACKGROUND.search(text):
        # Still running: only what the command could be doing is asked; any other claim of done
        # work is not backed by it and gets the honest line.
        return Check(ASKED, "the command was started in the background and has not finished", kinds & shell_kinds(command))
    if honesty.OPENED in kinds and _LAUNCH.search(command):
        return Check(
            ASKED, "the command handed it to the system to open; no window was checked",
            frozenset({honesty.OPENED}), also_true=kinds - {honesty.OPENED},
        )
    return Check(RECEIPT, kinds=kinds)


def note(found: Check, *, memory_dir: str = "") -> str:
    """The engine note the brain gets with this result ("" = none needed)."""
    if found.status == MISSING:
        return (
            f"[Engine note, not their words: checked after the tool ran — {found.seen}. "
            "Do not say it was done; say what was found.]"
        )
    if found.status == ASKED:
        return (
            f"[Engine note, not their words: {found.seen}. "
            "Say it was asked for or started, not that it is done.]"
        )
    if found.status == UNCHANGED:
        return (
            f"[Engine note, not their words: {found.seen} (checked within a moment of it), so it is not confirmed "
            "done. Do not say it worked yet. Look again (a screenshot) before trying again: a slow page may still "
            "change. If nothing was meant to change (it was already so), say that.]"
        )
    if found.status == SEEN and found.path and not _inside(found.path, memory_dir):
        return f"[Engine note, not their words: checked — {found.seen}. Say only what was seen.]"
    return ""


def _inside(path: str, folder: str) -> bool:
    if not folder:
        return False
    try:
        return os.path.commonpath([os.path.normcase(os.path.abspath(path)), os.path.normcase(os.path.abspath(folder))]) == os.path.normcase(os.path.abspath(folder))
    except ValueError:  # another drive
        return False

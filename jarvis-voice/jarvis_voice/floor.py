"""Written from docs/cleanroom/engine-b.md (clean-room, 24 Dec 2026).

Turn-taking sense for a microphone that stays open. Every voice in the room reaches the brain, and
the brain (not this file) decides whether a line was meant for Jarvis. This file supplies three
pieces of that:

* a short `[moment: ...]` note glued to each heard line: wall clock, time since Jarvis last talked,
  recent side talk, and a handful of PC facts;
* the verdict at the head of each reply. `<for-me>` means talk, `<quiet:why>` means hold back. Stray
  copies of the tag never reach the speaker, nor does a tag that is still half written;
* `Floor.due()`, which says when a pause is the moment to call the user one more time, or to pick up
  a line that someone else's talk drowned.

The PC facts are cheap local reads (front window, other microphone users, a display kept on by a
video, a locked session). This module writes nothing and never touches a camera or the network.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Iterable, Iterator, Optional

from jarvis_voice import desk, hostos

Runner = Callable[[list], Optional[str]]
ParentLookup = Callable[[int], int]
Clock = Callable[[], float]
MaybeSignals = Optional["Signals"]

# ════════════════════════════════════════════════════════════════════════════
# The verdict at the start of a reply
# ════════════════════════════════════════════════════════════════════════════

QUIET_TAG = "<quiet"
SPEAK_TAG = "<for-me>"
WHYS = ("aside", "self", "media", "wait", "rest")
TAG_LIMIT = 32          # characters a tag may take before we stop waiting for its ">"

_HUSH = re.compile(r"^<\s*quiet\b([^>]*)>", re.IGNORECASE)
_TALK = re.compile(r"^<\s*for[\s_-]*me\s*/?\s*>", re.IGNORECASE)
_TALK_ANYWHERE = re.compile(r"[<\[]\s*/?\s*for[\s_-]*me\s*/?\s*[>\]]", re.IGNORECASE)

_WAIT = ("wait", "", "")


def _why_from(text: str) -> str:
    lowered = text.lower()
    return next((word for word in WHYS if word in lowered), "other")


def open_reply(start: str) -> tuple[str, str, str]:
    """Judge the opening of a reply. Gives (state, why, speakable text); state is wait/speak/quiet."""
    body = start.lstrip()
    if body == "":
        return _WAIT
    if body[0] != "<":
        return ("speak", "", start)
    end = body.find(">")
    if end == -1:
        # No closing bracket yet: keep waiting while it could still be a short tag.
        if len(body) < TAG_LIMIT:
            return _WAIT
        if body.lower().startswith(QUIET_TAG):
            return ("quiet", _why_from(body), "")
        return ("speak", "", start)
    first_tag = body[: end + 1]
    hushed = _HUSH.match(first_tag)
    if hushed is not None:
        return ("quiet", _why_from(hushed.group(1)), "")
    if _TALK.match(first_tag) is not None:
        return ("speak", "", body[end + 1:].lstrip())
    return ("speak", "", start)


def settle_reply(start: str, *, at_end: bool) -> tuple[str, str, str]:
    """Force a verdict when the reply stopped (message over, or a tool call) while still undecided."""
    judged = open_reply(start)
    if judged[0] != "wait":
        return judged
    body = start.lstrip()
    if body == "":
        return ("quiet", "other", "") if at_end else ("speak", "", "")
    if body[:2].lower() == "<q":
        return ("quiet", _why_from(body), "")
    return ("speak", "", "")    # a half tag is dropped, never read aloud


class SpeakTagScrubber:
    """Strips leftover `<for-me>` tags (any spelling) out of streamed text; a tag split across two
    pieces is held back until it can be judged."""

    def __init__(self) -> None:
        self._carry = ""

    @staticmethod
    def _maybe_tag(piece: str) -> bool:
        return "<forme".startswith(re.sub(r"[\s_\-/]", "", piece).lower())

    def feed(self, text: str) -> str:
        cleaned = _TALK_ANYWHERE.sub("", self._carry + text)
        self._carry = ""
        open_at = cleaned.rfind("<")
        if open_at == -1:
            return cleaned
        tail = cleaned[open_at:]
        if ">" in tail or len(tail) >= TAG_LIMIT or not self._maybe_tag(tail):
            return cleaned
        self._carry = tail
        return cleaned[:open_at]

    def flush(self) -> None:
        self._carry = ""


# ════════════════════════════════════════════════════════════════════════════
# Settings and PC facts
# ════════════════════════════════════════════════════════════════════════════


@dataclass
class FloorLimits:
    enabled: bool = True
    max_nudges: int = 2
    # seconds of quiet after a question before the first call, then before the second
    nudge_after_secs: float = 8.0
    nudge_again_secs: float = 20.0
    # seconds of quiet before offering to finish a line that side talk drowned
    resume_after_secs: float = 5.0
    # no cue this soon after side talk; side talk older than the memory is not mentioned
    aside_hold_secs: float = 15.0
    aside_memory_secs: float = 180.0


@dataclass
class Signals:
    own_window: bool = False     # Jarvis's own window is in front (title then left out)
    app: str = ""
    title: str = ""
    locked: bool = False
    video: bool = False
    mic_apps: list = field(default_factory=list)


TITLE_LIMIT = 70
LINE_LIMIT = 160
LINUX_KEEP_SECS = 5.0
LINUX_TOOL_SECS = 1.5
MAX_MIC_APPS = 4
_APP_NAME_MAX = 40
_MAX_ANCESTORS = 64


def _shorten(value: Any, limit: int) -> str:
    """Whitespace squeezed to single spaces; past `limit` the text ends in an ellipsis."""
    squeezed = " ".join(str(value or "").split())
    return squeezed if len(squeezed) <= limit else squeezed[: limit - 1].rstrip() + "…"


def asks(line: str) -> bool:
    """True when the closing sentence or two of `line` carry a question mark."""
    spoken = re.sub(r"\[[^\]]*\]", " ", line or "").strip()
    if not spoken:
        return False
    pieces = [p for p in re.split(r"(?<=[.!?।؟])\s+", spoken) if p.strip()]
    ending = " ".join(pieces[-2:])
    return any(mark in ending for mark in ("?", "؟"))


def _first_unique(names: Iterable[str], skip: str = "") -> list[str]:
    """Up to MAX_MIC_APPS names, case-insensitively unique, without blanks or `skip`."""
    kept: dict[str, str] = {}
    for name in names:
        key = name.lower()
        if name and key != skip and key not in kept:
            kept[key] = name
            if len(kept) == MAX_MIC_APPS:
                break
    return list(kept.values())


def _program_name(path: str) -> str:
    base = hostos.leaf(path)
    stem, dot, _suffix = base.rpartition(".")
    return stem if (dot and stem) else base


# ── Linux: read-only desktop tools ──────────────────────────────────────────


def run_tool(argv: list[str]) -> Optional[str]:
    """Stdout of a quick desktop tool when it exits cleanly; None otherwise. Never raises."""
    try:
        if not argv or shutil.which(argv[0]) is None:
            return None
        finished = subprocess.run(argv, capture_output=True, text=True, stdin=subprocess.DEVNULL,
                                  timeout=LINUX_TOOL_SECS)
    except Exception:
        return None
    return finished.stdout if finished.returncode == 0 else None


def parent_of(pid: int) -> int:
    """The parent pid as /proc reports it; 0 if it cannot be read."""
    try:
        with open(f"/proc/{int(pid)}/stat", encoding="utf-8", errors="replace") as stat_file:
            after_name = stat_file.read().rsplit(")", 1)[1]
        return int(after_name.split()[1])
    except Exception:
        return 0


def is_ours(pid: int, own: set, parent: ParentLookup = parent_of) -> bool:
    """Walk up from `pid`: True if it, or an ancestor within _MAX_ANCESTORS steps, is in `own`."""
    step = 0
    node = pid
    while step < _MAX_ANCESTORS and isinstance(node, int) and node > 1:
        if node in own:
            return True
        up = parent(node)
        if up == node:
            break
        node = up
        step += 1
    return False


def _yes(value: Any) -> bool:
    return value is True or str(value).strip().lower() in {"true", "1", "yes"}


def _pid_or_zero(value: Any) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def _recorder_name(props: dict, own: set, parent: ParentLookup) -> str:
    """Name of the app behind a capture stream; "" for monitors, our own process tree, or no name."""
    monitor = _yes(props.get("stream.capture.sink")) or str(props.get("target.object") or "").endswith(".monitor")
    if monitor:
        return ""
    owner = _pid_or_zero(props.get("application.process.id"))
    if owner and is_ours(owner, own, parent):
        return ""
    candidates = (props.get(k) for k in ("application.name", "application.process.binary", "node.name"))
    return next((n for n in (_shorten(c, _APP_NAME_MAX) for c in candidates) if n), "")


def _json_rows(text: str) -> Optional[list]:
    try:
        rows = json.loads(text)
    except (TypeError, ValueError):
        return None
    return rows if isinstance(rows, list) else None


def _pactl_props(rows: list) -> Iterator[dict]:
    for row in rows:
        if isinstance(row, dict) and not _yes(row.get("corked")):
            props = row.get("properties")
            if isinstance(props, dict):
                yield props


def _pipewire_props(rows: list) -> Iterator[dict]:
    for row in rows:
        if not isinstance(row, dict) or row.get("type") != "PipeWire:Interface:Node":
            continue
        info = row.get("info") or {}
        if not isinstance(info, dict) or info.get("state") != "running":
            continue
        props = info.get("props")
        if (isinstance(props, dict) and props.get("media.class") == "Stream/Input/Audio"
                and not _yes(props.get("pulse.corked"))):
            yield props


def _names_from(text: str, pick: Callable[[list], Iterator[dict]], own: set,
                parent: ParentLookup) -> Optional[list]:
    rows = _json_rows(text)
    if rows is None:
        return None
    return _first_unique(_recorder_name(props, own, parent) for props in pick(rows))


def mic_apps_from_pactl(text: str, own: set, parent: ParentLookup = parent_of) -> Optional[list]:
    """Recording apps from `pactl -f json list source-outputs`; None when the text is not a JSON list."""
    return _names_from(text, _pactl_props, own, parent)


def mic_apps_from_pw_dump(text: str, own: set, parent: ParentLookup = parent_of) -> Optional[list]:
    """Recording apps from `pw-dump`; None when the text is not a JSON list."""
    return _names_from(text, _pipewire_props, own, parent)


def _gnome_call(service: str, method: str, *extra: str) -> list[str]:
    """argv for a session-bus `gdbus call`; GNOME's object path mirrors the service name."""
    return ["gdbus", "call", "--session", "--dest", service,
            "--object-path", "/" + service.replace(".", "/"),
            "--method", service + "." + method, *extra]


_INHIBITED = _gnome_call("org.gnome.SessionManager", "IsInhibited", "8")   # flag 8: idle / blanking
_SAVER_ACTIVE = _gnome_call("org.gnome.ScreenSaver", "GetActive")
_SAFE_SESSION = re.compile(r"[A-Za-z0-9_.-]{1,40}")


def screen_kept_awake(run: Runner = run_tool) -> bool:
    reply = run(list(_INHIBITED))
    return bool(reply) and reply.strip().startswith("(true")


def screen_locked(run: Runner = run_tool) -> bool:
    reply = (run(list(_SAVER_ACTIVE)) or "").strip()
    for prefix, verdict in (("(true", True), ("(false", False)):
        if reply.startswith(prefix):
            return verdict
    # No screensaver answer: ask logind, but only with a session id that looks sane.
    session = os.environ.get("XDG_SESSION_ID", "")
    if _SAFE_SESSION.fullmatch(session) is None:
        return False
    hint = run(["loginctl", "show-session", session, "-p", "LockedHint", "--value"]) or ""
    return hint.strip() == "yes"


_MIC_SOURCES: tuple = (
    (("pactl", "-f", "json", "list", "source-outputs"), mic_apps_from_pactl),
    (("pw-dump",), mic_apps_from_pw_dump),
)


def mic_apps_linux(parent_pid: int, run: Runner = run_tool, parent: ParentLookup = parent_of) -> list:
    own = {pid for pid in (os.getpid(), parent_pid) if pid}
    for argv, parse in _MIC_SOURCES:
        output = run(list(argv))
        result = parse(output, own, parent) if output is not None else None
        if result is not None:
            return result
    return []


_linux_kept: dict = {"at": None, "value": ([], False, False)}
_linux_lock = threading.Lock()


def _safely(probe: Callable[[], Any], fallback: Any) -> Any:
    try:
        return probe()
    except Exception:
        return fallback


def linux_signals(parent_pid: int, *, run: Runner = run_tool, parent: ParentLookup = parent_of,
                  clock: Clock = time.monotonic) -> tuple:
    """(microphone apps, display kept awake, session locked), reused for LINUX_KEEP_SECS."""
    with _linux_lock:
        now = clock()
        stamp = _linux_kept.get("at")
        if stamp is not None and now - stamp < LINUX_KEEP_SECS:
            return _linux_kept["value"]
        fresh = (
            _safely(lambda: mic_apps_linux(parent_pid, run, parent), []),
            _safely(lambda: screen_kept_awake(run), False),
            _safely(lambda: screen_locked(run), False),
        )
        _linux_kept["at"], _linux_kept["value"] = now, fresh
        return fresh


# ── Windows: Win32 and the registry, bound once at import ───────────────────

winreg: Any = None
_user32: Any = None
_kernel32: Any = None
_powrprof: Any = None
_ctypes: Any = None

if hostos.on_windows():
    try:
        import ctypes as _ctypes
        import winreg  # noqa: F811
        from ctypes import wintypes as _w

        _user32 = _ctypes.WinDLL("user32")
        _kernel32 = _ctypes.WinDLL("kernel32")
        _powrprof = _ctypes.WinDLL("powrprof")
        _user32.GetForegroundWindow.restype = _w.HWND
        _kernel32.OpenProcess.argtypes = [_w.DWORD, _w.BOOL, _w.DWORD]
        _kernel32.OpenProcess.restype = _w.HANDLE
        _kernel32.QueryFullProcessImageNameW.argtypes = [
            _w.HANDLE, _w.DWORD, _w.LPWSTR, _ctypes.POINTER(_w.DWORD)]
        _kernel32.CloseHandle.argtypes = [_w.HANDLE]
    except Exception:   # without these DLLs we simply report fewer facts
        _user32 = _kernel32 = _powrprof = None

_QUERY_LIMITED_INFO = 0x1000        # PROCESS_QUERY_LIMITED_INFORMATION
_SYSTEM_EXECUTION_STATE = 16        # CallNtPowerInformation level
_ES_DISPLAY_REQUIRED = 0x2
_CONSENT_MIC = "\\".join(("Software", "Microsoft", "Windows", "CurrentVersion",
                          "CapabilityAccessManager", "ConsentStore", "microphone"))


def _image_of(pid: int) -> str:
    """Full executable path of a process, "" when it cannot be opened or named."""
    if not pid:
        return ""
    proc = _kernel32.OpenProcess(_QUERY_LIMITED_INFO, False, pid)
    if not proc:
        return ""
    try:
        path = _ctypes.create_unicode_buffer(1024)
        capacity = _ctypes.c_ulong(1024)
        ok = _kernel32.QueryFullProcessImageNameW(proc, 0, path, _ctypes.byref(capacity))
        return path.value if ok else ""
    finally:
        _kernel32.CloseHandle(proc)


def _win_foreground(parent_pid: int) -> tuple[str, str, bool]:
    hwnd = _user32.GetForegroundWindow()
    if not hwnd:
        return ("", "", False)
    owner = _ctypes.c_ulong(0)
    _user32.GetWindowThreadProcessId(hwnd, _ctypes.byref(owner))
    if parent_pid and owner.value == parent_pid:
        return ("", "", True)
    size = 1 + int(_user32.GetWindowTextLengthW(hwnd) or 0)
    text = _ctypes.create_unicode_buffer(size)
    _user32.GetWindowTextW(hwnd, text, size)
    return (_program_name(_image_of(owner.value)), _shorten(text.value, TITLE_LIMIT), False)


def _win_video() -> bool:
    flags = _ctypes.c_ulong(0)
    rc = _powrprof.CallNtPowerInformation(_SYSTEM_EXECUTION_STATE, None, 0,
                                          _ctypes.byref(flags), _ctypes.sizeof(flags))
    return rc == 0 and (flags.value & _ES_DISPLAY_REQUIRED) != 0


def _subkeys(key: Any) -> Iterator[str]:
    position = 0
    while True:
        try:
            yield winreg.EnumKey(key, position)
        except OSError:
            return
        position += 1


def _recording_now(holder: Any, name: str) -> bool:
    """A consent entry is live when it has a start time and no stop time."""
    try:
        with winreg.OpenKey(holder, name) as entry:
            began = winreg.QueryValueEx(entry, "LastUsedTimeStart")[0]
            ended = winreg.QueryValueEx(entry, "LastUsedTimeStop")[0]
    except OSError:
        return False
    return bool(began) and ended == 0


def _open_or_none(holder: Any, name: str) -> Any:
    try:
        return winreg.OpenKey(holder, name)
    except OSError:
        return None


def _win_mic_apps(parent_pid: int) -> list:
    skip = _program_name(_image_of(parent_pid)).lower() if parent_pid else ""
    store = _open_or_none(winreg.HKEY_CURRENT_USER, _CONSENT_MIC)
    if store is None:
        return []
    found: list[str] = []
    with store as mic:
        # Store apps: "Vendor.Product_publisherid" -> "Product".
        found += [n.split("_", 1)[0].rsplit(".", 1)[-1] for n in _subkeys(mic)
                  if n != "NonPackaged" and _recording_now(mic, n)]
        desktop_apps = _open_or_none(mic, "NonPackaged")
        if desktop_apps is not None:
            # Desktop programs: the exe path with "#" in place of the separators.
            with desktop_apps as plain:
                found += [_program_name(n.replace("#", "/")) for n in _subkeys(plain)
                          if _recording_now(plain, n)]
    return _first_unique(found, skip)


# ── putting the facts together ──────────────────────────────────────────────


def _desk_foreground(parent_pid: int, the_desk: Any) -> tuple[str, str, bool]:
    window = the_desk.front_window()
    if window is None:
        return ("", "", False)
    if parent_pid and (getattr(window, "pid", 0) or 0) == parent_pid:
        return ("", "", True)
    program = hostos.leaf(getattr(window, "exe", "") or "")
    if program.lower().endswith(".exe"):
        program = program[:-4]
    return (program, _shorten(getattr(window, "title", ""), TITLE_LIMIT), False)


def _foreground(parent_pid: int) -> tuple[str, str, bool]:
    return _desk_foreground(parent_pid, desk.current())


def read_signals(parent_pid: int) -> Signals:
    """Facts about the PC right now. Never raises; a probe that fails only blanks its own fields."""
    facts = Signals()
    on_win32 = _user32 is not None
    front = _safely(lambda: (_win_foreground if on_win32 else _foreground)(parent_pid), None)
    if front is not None:
        facts.app, facts.title, facts.own_window = front
    if on_win32:
        facts.mic_apps = _safely(lambda: _win_mic_apps(parent_pid), [])
        facts.video = _safely(_win_video, False)
    elif hostos.on_linux():
        linux = _safely(lambda: linux_signals(parent_pid), None)
        if linux is not None:
            mic, video, locked = linux
            facts.mic_apps, facts.video, facts.locked = list(mic), bool(video), bool(locked)
    return facts


def signal_parts(signals: MaybeSignals) -> list[str]:
    if signals is None:
        return []
    out: list[str] = []
    if signals.own_window:
        out.append("on screen: your own window")
    elif signals.app or signals.title:
        shown = f'"{signals.title}"' if signals.title else "a window"
        suffix = f" in {signals.app}" if signals.app else ""
        out.append(f"on screen: {shown}{suffix}")
    if signals.mic_apps:
        out.append("also using the microphone: " + ", ".join(signals.mic_apps))
    if signals.video:
        out.append("a video or call is keeping the screen awake, so its sound may be what you heard")
    if signals.locked:
        out.append("the screen is locked, so they may be away from the desk")
    return out


# ════════════════════════════════════════════════════════════════════════════
# The floor
# ════════════════════════════════════════════════════════════════════════════

NUDGE_FIRST = (
    "(moment: it has been quiet for {silence} since you asked them something — \"{line}\" — and they have "
    "not answered.{between} A person sitting with them would call them once, gently — a few words, the way "
    "you would say their name to get their attention. If something shows they are busy right now (on a "
    "call, talking with someone), let it rest with <quiet:rest> instead.)"
)
NUDGE_AGAIN = (
    "(moment: still no answer — {silence} of quiet since your last line.{between} They are probably busy or "
    "away from the desk. A few easy words that leave it with them (\"no rush, tell me when you are free\") or "
    "simply <quiet:rest>. After this you wait for them.)"
)
RESUME = (
    "(moment: your last line was cut off by talk that was not meant for you, and now it has been quiet for "
    "{silence}. They did not hear the end of: \"{line}\". If it still matters, pick it back up in a sentence; "
    "otherwise let it rest with <quiet:rest>.)"
)
BETWEEN = " In between they were talking with someone else."
NOW = " Right now — {parts}."


def _span(secs: float) -> str:
    whole = max(0.0, secs)
    for size, unit in ((3600, "h"), (60, "min")):
        if whole >= size:
            return f"{int(whole // size)} {unit}"
    return f"{int(whole)} s"


def _clock_text(stamp: float) -> str:
    # Assembled by hand: "%p" would follow the machine locale, the note must always say AM/PM.
    tm = time.localtime(stamp)
    suffix = "PM" if tm.tm_hour >= 12 else "AM"
    return f"{(tm.tm_hour % 12) or 12}:{tm.tm_min:02d} {suffix}"


@dataclass
class _Voice:
    """One side of the conversation: talking now, and when its last talk ended/changed."""
    talking: bool = False
    mark: Optional[float] = None


@dataclass
class _SideTalk:
    """Lines judged not meant for Jarvis since it last answered."""
    count: int = 0
    last: Optional[float] = None

    def clear(self) -> None:
        self.count, self.last = 0, None


class Floor:
    """Who holds the floor in one conversation, and which pauses invite Jarvis to speak."""

    def __init__(self, limits: FloorLimits, *, clock: Clock = time.monotonic, wall: Clock = time.time) -> None:
        self._limits = limits
        self._now = clock
        self._wall = wall
        self._me = _Voice()          # Jarvis
        self._them = _Voice()        # the user
        self._side = _SideTalk()
        self._draft = ""             # the reply being spoken
        self._finished = ""          # the last reply that finished playing
        self._interrupted = False    # they began while Jarvis was still talking
        self._question_open = False
        self._typed_turn = False
        self._told_to_wait = False
        self._self_started = False   # next reply is Jarvis's own initiative
        self._cue_answer = False     # next reply answers a silence cue
        self._drowned = ""           # a line cut off by side talk
        self._may_resume = False
        self._calls = 0
        self._awaiting: Optional[str] = None   # "user" or "cue": whose verdict is outstanding

    @property
    def limits(self) -> FloorLimits:
        return self._limits

    @property
    def pending(self) -> bool:
        return self._awaiting is not None

    # ── Jarvis talking ──────────────────────────────────────────────────

    def reply_started(self) -> None:
        self._draft = ""

    def jarvis_text(self, text: str) -> None:
        self._draft += text

    def bot_speaking(self, speaking: bool) -> None:
        if speaking:
            if self._awaiting is None and not self._me.talking:
                self._interrupted = False
            self._me.talking = True
            return
        if not self._me.talking:
            return
        self._me.talking = False
        self._me.mark = self._now()
        self._finished = self._draft
        if self._interrupted:
            self._drowned = self._draft
            self._question_open = False
        else:
            self._question_open = (not self._self_started) and asks(self._draft)
        if not self._cue_answer:
            self._calls = 0

    def initiative(self) -> None:
        self._self_started, self._cue_answer = True, False

    # ── the user talking ────────────────────────────────────────────────

    def user_speaking(self, speaking: bool) -> None:
        if speaking and self._me.talking:
            self._interrupted = True
        self._them.talking = speaking
        self._them.mark = self._now()

    def _since_jarvis(self, now: float) -> str:
        if self._interrupted:
            return "they started while you were still speaking"
        if self._me.mark is None:
            return "you have not spoken yet"
        text = f"you last spoke {_span(now - self._me.mark)} ago"
        return text + " and asked them something" if self._question_open else text

    def _recent_side_talk(self, now: float) -> Optional[str]:
        side = self._side
        if not side.count or side.last is None or now - side.last > self._limits.aside_memory_secs:
            return None
        lines = "1 line" if side.count == 1 else f"{side.count} lines"
        return (f"just before this, {lines} not meant for you (last {_span(now - side.last)} ago)"
                " — they may still be talking with that person")

    def heard(self, signals: MaybeSignals = None, *, typed: bool = False) -> str:
        """The moment note for a line the user just finished; the floor now awaits its verdict."""
        self._awaiting = "user"
        self._typed_turn = typed
        self._self_started = self._cue_answer = False
        now = self._now()
        bits = [_clock_text(self._wall()), self._since_jarvis(now)]
        side = self._recent_side_talk(now)
        if side:
            bits.append(side)
        if self._told_to_wait:
            bits.append("they had asked you to wait")
        bits += signal_parts(signals)
        bits.append("begin with <for-me> or <quiet:…>")
        return "[moment: " + " · ".join(bits) + "]"

    def decided(self, kind: str, why: str = "") -> None:
        """The brain's verdict on whatever the floor was waiting on."""
        origin = self._awaiting
        self._awaiting = None
        if origin == "cue":
            if kind == "speak":
                self._cue_answer = True
        elif origin == "user":
            if kind == "speak":
                self._side.clear()
                self._told_to_wait = self._may_resume = False
                self._drowned = ""
            elif why == "wait":
                self._told_to_wait = True
                self._question_open = self._may_resume = False
            else:
                self._side.count += 1
                self._side.last = self._now()
                if self._interrupted and self._drowned:
                    self._may_resume = True

    # ── pauses ──────────────────────────────────────────────────────────

    def _blocked(self, busy: bool) -> bool:
        return (busy or self._awaiting is not None or self._told_to_wait
                or self._me.talking or self._them.talking)

    def due(self, *, busy: bool) -> Optional[str]:
        """A cue to hand the brain when this pause calls for one, else None."""
        if self._blocked(busy):
            return None
        stamps = [m for m in (self._me.mark, self._them.mark) if m is not None]
        if not stamps:
            return None
        now = self._now()
        cfg = self._limits
        if self._side.last is not None and now - self._side.last < cfg.aside_hold_secs:
            return None
        quiet_for = now - max(stamps)
        if self._may_resume and quiet_for >= cfg.resume_after_secs:
            self._may_resume = False
            self._awaiting = "cue"
            return RESUME.format(silence=_span(quiet_for), line=_shorten(self._drowned, LINE_LIMIT))
        if self._typed_turn or not self._question_open or self._calls >= cfg.max_nudges:
            return None
        first = self._calls == 0
        if quiet_for < (cfg.nudge_after_secs if first else cfg.nudge_again_secs):
            return None
        self._calls += 1
        self._awaiting = "cue"
        return (NUDGE_FIRST if first else NUDGE_AGAIN).format(
            silence=_span(quiet_for), line=_shorten(self._finished, LINE_LIMIT),
            between=BETWEEN if self._side.count else "")

    @staticmethod
    def with_signals(cue: str, signals: MaybeSignals) -> str:
        """Append the PC facts inside a cue's closing parenthesis."""
        parts = signal_parts(signals)
        if parts and cue.endswith(")"):
            return cue[:-1] + NOW.format(parts="; ".join(parts)) + ")"
        return cue

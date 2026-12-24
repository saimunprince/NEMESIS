"""Written from docs/cleanroom/engine-b.md (clean-room, 24 Dec 2026).

The microphone never closes, so the brain hears the whole room and must judge for itself whether
a line was addressed to it. This module gives that judgement its inputs and reads its output:

- `Floor.heard()` builds the bracketed moment note that rides along with every heard line (clock,
  how long since the assistant talked, recent talk aimed elsewhere, a few PC facts);
- `open_reply()` / `settle_reply()` read the `<for-me>` or `<quiet:why>` tag a reply opens with,
  and `SpeakTagScrubber` keeps tag debris away from the speaker;
- `Floor.due()` spots a silence worth breaking (an unanswered question, a line drowned out).

PC facts come from quick local, read-only probes. Nothing here writes, films or goes online.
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
from typing import Any, Optional

from jarvis_voice import desk, hostos


# --------------------------------------------------------------------- reply tags

TAG_LIMIT = 32  # an unclosed "<..." longer than this is no tag
SPEAK_TAG = "<for-me>"
QUIET_TAG = "<quiet"
# reasons a quiet tag may give, checked in this order
WHYS = ("aside", "self", "media", "wait", "rest")

_QUIET_HEAD = re.compile(r"^<\s*quiet\b([^>]*)>", re.IGNORECASE)
_SPEAK_HEAD = re.compile(r"^<\s*for[\s_-]*me\s*/?\s*>", re.IGNORECASE)
_SPEAK_ANY = re.compile(r"[<\[]\s*/?\s*for[\s_-]*me\s*/?\s*[>\]]", re.IGNORECASE)
_UNDECIDED = ("wait", "", "")


def _reason(blob):
    low = blob.lower()
    for word in WHYS:
        if word in low:
            return word
    return "other"


def open_reply(start):
    """(state, why, text to speak) for the start of a reply; state is "wait", "speak" or "quiet"."""
    head = start.lstrip()
    if not head:
        return _UNDECIDED
    if not head.startswith("<"):
        return "speak", "", start
    close = head.find(">")
    if close < 0:
        if len(head) < TAG_LIMIT:
            return _UNDECIDED
        return ("quiet", _reason(head), "") if head.lower().startswith(QUIET_TAG) else ("speak", "", start)
    tag = head[: close + 1]
    quiet = _QUIET_HEAD.match(tag)
    if quiet:
        return "quiet", _reason(quiet.group(1)), ""
    if _SPEAK_HEAD.match(tag):
        return "speak", "", head[close + 1:].lstrip()
    return "speak", "", start


def settle_reply(start, *, at_end):
    """A reply can stop before its tag is complete: the message ends, or the brain jumps straight
    to a tool. There is no more text to wait for then, so this always gives a final verdict."""
    verdict = open_reply(start)
    if verdict[0] != "wait":
        return verdict
    head = start.lstrip()
    if not head:
        return ("quiet", "other", "") if at_end else ("speak", "", "")
    if head[:2].lower() == "<q":
        return "quiet", _reason(head), ""
    return "speak", "", ""  # an unfinished tag is thrown away, not spoken


class SpeakTagScrubber:
    """Removes `<for-me>` leftovers from streamed text, holding a possible half tag for the next piece."""

    def __init__(self):
        self._held = ""

    @staticmethod
    def _could_grow_into_tag(tail):
        squashed = re.sub(r"[\s_\-/]", "", tail).lower()
        return "<forme".startswith(squashed)

    def feed(self, text):
        """Clean one streamed piece. What comes back is safe to speak now; a trailing fragment
        that might still become a tag is kept back and joined to the next piece."""
        joined = _SPEAK_ANY.sub("", self._held + text)
        self._held = ""
        cut = joined.rfind("<")
        if cut < 0:
            return joined
        tail = joined[cut:]
        if ">" not in tail and len(tail) < TAG_LIMIT and self._could_grow_into_tag(tail):
            self._held = tail
            return joined[:cut]
        return joined

    def flush(self):
        self._held = ""


# --------------------------------------------------------------------- limits, facts


@dataclass
class FloorLimits:
    """The `[floor]` table of settings.toml. When `enabled` is false the floor never runs."""

    enabled: bool = True
    max_nudges: int = 2
    nudge_after_secs: float = 8.0     # quiet after a question before calling them the first time
    nudge_again_secs: float = 20.0    # ... and before the second call
    resume_after_secs: float = 5.0    # quiet before offering the end of a drowned line
    aside_hold_secs: float = 15.0     # no cue this soon after talk aimed elsewhere
    aside_memory_secs: float = 180.0  # how long such talk is still mentioned


@dataclass
class Signals:
    """A snapshot of the PC. Any probe that fails simply leaves its fields at these defaults."""

    own_window: bool = False
    app: str = ""
    title: str = ""
    locked: bool = False
    video: bool = False
    mic_apps: list = field(default_factory=list)


MAX_MIC_APPS = 4
TITLE_LIMIT = 70
_NAME_CAP = 40


def _clip(value, limit):
    """Squeeze runs of whitespace; text over `limit` keeps its first limit-1 characters and an ellipsis."""
    text = " ".join(str(value or "").split())
    if len(text) <= limit:
        return text
    return text[: limit - 1].rstrip() + "…"


def asks(line):
    """Does one of the last two sentences of `line` end in a question?"""
    words = re.sub(r"\[[^\]]*\]", " ", line or "").strip()
    if not words:
        return False
    sentences = [s for s in re.split(r"(?<=[.!?।؟])\s+", words) if s.strip()]
    tail = " ".join(sentences[-2:])
    return "?" in tail or "؟" in tail


def _distinct(names, skip=""):
    """First few names, compared without case, skipping blanks and the name equal to `skip`."""
    seen: dict[str, str] = {}
    for name in names:
        if not name:
            continue
        low = name.lower()
        if low == skip or low in seen:
            continue
        seen[low] = name
        if len(seen) >= MAX_MIC_APPS:
            break
    return list(seen.values())


def _bare_program(path):
    """File name of an executable without its extension (chrome.exe gives chrome)."""
    leaf = hostos.leaf(path)
    root, dot, _ext = leaf.rpartition(".")
    return root if dot and root else leaf


def _guard(fn, default):
    """Run one probe; any exception gives `default`, so one broken reading spoils nothing else."""
    try:
        return fn()
    except Exception:
        return default


# Linux ---------------------------------------------------------------------------

LINUX_TOOL_SECS = 1.5  # a desktop tool slower than this gives no answer
LINUX_KEEP_SECS = 5.0  # answers reused this long
_WALK_CAP = 64


def run_tool(argv):
    """Run a short read-only desktop command. The answer is its stdout when it ran and exited with
    code 0; a missing program, an error or a slow tool all give None. Never raises."""
    if not argv:
        return None
    try:
        if not shutil.which(argv[0]):
            return None
        done = subprocess.run(
            argv, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=LINUX_TOOL_SECS
        )
    except Exception:
        return None
    if done.returncode:
        return None
    return done.stdout


def parent_of(pid):
    """Read a process's parent id from its stat file under /proc; 0 when that is impossible."""
    try:
        with open(f"/proc/{int(pid)}/stat", encoding="utf-8", errors="replace") as handle:
            fields = handle.read().rsplit(")", 1)[1].split()
        return int(fields[1])
    except Exception:
        return 0


def is_ours(pid, own, parent=parent_of):
    """Follow parent links from `pid` towards init. Meeting a pid from `own` (the engine, the app)
    on the way means the process belongs to us. The walk is capped so a loop cannot hang it."""
    current = pid
    for _ in range(_WALK_CAP):
        if not isinstance(current, int) or current <= 1:
            return False
        if current in own:
            return True
        above = parent(current)
        if above == current:
            return False
        current = above
    return False


def _truthy(value):
    return value is True or str(value).strip().lower() in ("true", "1", "yes")


def _as_pid(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def _stream_owner(props, own, parent):
    """Who is recording in this capture stream. Speaker monitors, our own processes and
    nameless streams give an empty name and so are left out."""
    if _truthy(props.get("stream.capture.sink")):
        return ""
    if str(props.get("target.object") or "").endswith(".monitor"):
        return ""
    pid = _as_pid(props.get("application.process.id"))
    if pid and is_ours(pid, own, parent):
        return ""
    labels = (_clip(props.get(k), _NAME_CAP) for k in _NAME_KEYS)
    return next(filter(None, labels), "")


# where a stream's program name may be found, best first
_NAME_KEYS = ("application.name", "application.process.binary", "node.name")


def _streams_pactl(rows):
    """Live (not corked) source outputs from pactl's JSON, as property dicts."""
    for row in rows:
        if not isinstance(row, dict) or _truthy(row.get("corked")):
            continue
        props = row.get("properties")
        if isinstance(props, dict):
            yield props


def _streams_pw(rows):
    """Running audio input streams from a pw-dump node list, as property dicts."""
    for row in rows:
        if not isinstance(row, dict) or row.get("type") != "PipeWire:Interface:Node":
            continue
        info = row.get("info") or {}
        props = info.get("props") if isinstance(info, dict) and info.get("state") == "running" else None
        if not isinstance(props, dict):
            continue
        if props.get("media.class") == "Stream/Input/Audio" and not _truthy(props.get("pulse.corked")):
            yield props


def _recorders(text, streams, own, parent):
    """Parse a JSON listing; None when it is not a JSON list, so the caller tries the next tool."""
    try:
        rows = json.loads(text)
    except (TypeError, ValueError):
        return None
    if not isinstance(rows, list):
        return None
    return _distinct(_stream_owner(p, own, parent) for p in streams(rows))


def mic_apps_from_pactl(text, own, parent=parent_of):
    """Names of the other programs recording now, from pactl's source-output listing."""
    return _recorders(text, _streams_pactl, own, parent)


def mic_apps_from_pw_dump(text, own, parent=parent_of):
    """Names of the other programs recording now, from a PipeWire object dump."""
    return _recorders(text, _streams_pw, own, parent)


def _bus_argv(name, method, *args):
    """Command line for a GNOME D-Bus method call; the object path follows the bus name."""
    path = "/" + name.replace(".", "/")
    return ["gdbus", "call", "--session", "--dest", name, "--object-path", path, "--method", f"{name}.{method}", *args]


_ASK_INHIBIT = _bus_argv("org.gnome.SessionManager", "IsInhibited", "8")
_ASK_SAVER = _bus_argv("org.gnome.ScreenSaver", "GetActive")
_SESSION_ID_OK = re.compile(r"[A-Za-z0-9_.-]{1,40}")


def screen_kept_awake(run=run_tool):
    """True when something (a film, a call) asks GNOME to keep the display from idling."""
    out = run(list(_ASK_INHIBIT))
    return bool(out) and out.strip().startswith("(true")


def screen_locked(run=run_tool):
    """True when the GNOME screensaver says it is active. Without that answer, logind's lock
    hint for this session is asked, but only for a session id made of plain characters."""
    out = (run(list(_ASK_SAVER)) or "").strip()
    if out.startswith("(true"):
        return True
    if out.startswith("(false"):
        return False
    sid = os.environ.get("XDG_SESSION_ID", "")
    if not _SESSION_ID_OK.fullmatch(sid):
        return False
    return (run(["loginctl", "show-session", sid, "-p", "LockedHint", "--value"]) or "").strip() == "yes"


_MIC_READERS = (
    (("pactl", "-f", "json", "list", "source-outputs"), mic_apps_from_pactl),
    (("pw-dump",), mic_apps_from_pw_dump),
)


def mic_apps_linux(parent_pid, run=run_tool, parent=parent_of):
    """Try pactl first and pw-dump second; the first readable answer wins, nothing readable gives []."""
    own = {p for p in (os.getpid(), parent_pid) if p}
    for argv, reader in _MIC_READERS:
        raw = run(list(argv))
        if raw is None:
            continue
        names = reader(raw, own, parent)
        if names is not None:
            return names
    return []


_linux_kept: dict = {"at": None, "value": ([], False, False)}
_linux_lock = threading.Lock()


def linux_signals(parent_pid, *, run=run_tool, parent=parent_of, clock=time.monotonic):
    """(mic apps, kept awake, locked); one probe per LINUX_KEEP_SECS, cached in between."""
    with _linux_lock:
        t = clock()
        last = _linux_kept.get("at")
        if last is not None and t - last < LINUX_KEEP_SECS:
            return _linux_kept["value"]
        value = (
            _guard(lambda: mic_apps_linux(parent_pid, run, parent), []),
            _guard(lambda: screen_kept_awake(run), False),
            _guard(lambda: screen_locked(run), False),
        )
        _linux_kept.update(at=t, value=value)
        return value


# Windows -------------------------------------------------------------------------

winreg: Any = None
_user32: Any = None
_kernel32: Any = None
_powrprof: Any = None
_ctypes: Any = None


def _bind_win32():
    """Load the three system DLLs and the registry module once, and declare the argument types
    of the kernel calls that take handles so 64-bit values pass intact."""
    global winreg, _user32, _kernel32, _powrprof, _ctypes
    import ctypes
    import winreg as registry
    from ctypes import wintypes as wt

    user, kern, power = (ctypes.WinDLL(n) for n in ("user32", "kernel32", "powrprof"))
    user.GetForegroundWindow.restype = wt.HWND
    signatures = {
        "OpenProcess": ([wt.DWORD, wt.BOOL, wt.DWORD], wt.HANDLE),
        "QueryFullProcessImageNameW": ([wt.HANDLE, wt.DWORD, wt.LPWSTR, ctypes.POINTER(wt.DWORD)], None),
        "CloseHandle": ([wt.HANDLE], None),
    }
    for name, (args, result) in signatures.items():
        fn = getattr(kern, name)
        fn.argtypes = args
        if result is not None:
            fn.restype = result
    winreg, _ctypes = registry, ctypes
    _user32, _kernel32, _powrprof = user, kern, power


if hostos.on_windows():
    try:
        _bind_win32()
    except Exception:  # fewer facts, never a crash
        _user32 = _kernel32 = _powrprof = None

_STAMPS = ("LastUsedTimeStart", "LastUsedTimeStop")
_LIMITED_QUERY = 0x1000
_EXEC_STATE_LEVEL = 16
_DISPLAY_BIT = 0x2
_MIC_CONSENT = "\\".join(
    ["Software", "Microsoft", "Windows", "CurrentVersion"] + ["CapabilityAccessManager", "ConsentStore", "microphone"]
)


def _exe_path(pid):
    """Path of the program behind a process id, or an empty string when the process cannot be
    opened. The handle is always closed again."""
    handle = _kernel32.OpenProcess(_LIMITED_QUERY, False, pid) if pid else 0
    if not handle:
        return ""
    try:
        buf = _ctypes.create_unicode_buffer(1024)
        size = _ctypes.c_ulong(1024)
        if _kernel32.QueryFullProcessImageNameW(handle, 0, buf, _ctypes.byref(size)):
            return buf.value
        return ""
    finally:
        _kernel32.CloseHandle(handle)


def _win_front(parent_pid):
    """(program, caption, is ours) for the window in front. Our own window reports no caption."""
    win = _user32.GetForegroundWindow()
    if not win:
        return "", "", False
    pid = _ctypes.c_ulong(0)
    _user32.GetWindowThreadProcessId(win, _ctypes.byref(pid))
    if parent_pid and pid.value == parent_pid:
        return "", "", True
    room = int(_user32.GetWindowTextLengthW(win) or 0) + 1
    caption = _ctypes.create_unicode_buffer(room)
    _user32.GetWindowTextW(win, caption, room)
    return _bare_program(_exe_path(pid.value)), _clip(caption.value, TITLE_LIMIT), False


def _win_video():
    """True when some program currently requires the display to stay on."""
    state = _ctypes.c_ulong(0)
    status = _powrprof.CallNtPowerInformation(_EXEC_STATE_LEVEL, None, 0, _ctypes.byref(state), _ctypes.sizeof(state))
    return status == 0 and bool(state.value & _DISPLAY_BIT)


def _child_names(key):
    """Names of the subkeys of an open registry key, in order, until the list runs out."""
    i = 0
    while True:
        try:
            name = winreg.EnumKey(key, i)
        except OSError:
            return
        yield name
        i += 1


def _live_entry(parent_key, name):
    """A consent record is in use right now when it has a start stamp and its stop stamp is zero."""
    try:
        with winreg.OpenKey(parent_key, name) as entry:
            began, ended = (winreg.QueryValueEx(entry, stamp)[0] for stamp in _STAMPS)
    except OSError:
        return False
    return ended == 0 and bool(began)


def _try_open(parent_key, name):
    try:
        return winreg.OpenKey(parent_key, name)
    except OSError:
        return None


def _store_app(name):
    # "Publisher.App_hash" -> "App"
    return name.split("_", 1)[0].rsplit(".", 1)[-1]


def _win_mic_apps(parent_pid):
    """Programs Windows says are using the microphone right now, from the privacy consent
    store: packaged apps first, then classic desktop programs. Our own program is skipped."""
    own = _bare_program(_exe_path(parent_pid)).lower() if parent_pid else ""
    root = _try_open(winreg.HKEY_CURRENT_USER, _MIC_CONSENT)
    if root is None:
        return []
    names: list[str] = []
    with root as consent:
        names.extend(_store_app(n) for n in _child_names(consent) if n != "NonPackaged" and _live_entry(consent, n))
        classic = _try_open(consent, "NonPackaged")
        if classic is not None:
            with classic as programs:
                # entries are exe paths with "#" for each separator
                names.extend(_bare_program(n.replace("#", "/")) for n in _child_names(programs)
                             if _live_entry(programs, n))
    return _distinct(names, own)


# Assembly ------------------------------------------------------------------------


def _desk_foreground(parent_pid, the_desk):
    """Front window through the desk layer, for systems without the Win32 readers."""
    win = the_desk.front_window()
    if win is None:
        return "", "", False
    if parent_pid and (getattr(win, "pid", 0) or 0) == parent_pid:
        return "", "", True
    exe = hostos.leaf(getattr(win, "exe", "") or "")
    if exe.lower().endswith(".exe"):
        exe = exe[:-4]
    return exe, _clip(getattr(win, "title", ""), TITLE_LIMIT), False


def _foreground(parent_pid):
    return _desk_foreground(parent_pid, desk.current())


def read_signals(parent_pid):
    """What the PC looks like now. A failing probe only leaves its own fields empty."""
    out = Signals()
    win32 = _user32 is not None
    front = _guard(lambda: _win_front(parent_pid) if win32 else _foreground(parent_pid), None)
    if front is not None:
        out.app, out.title, out.own_window = front
    if win32:
        out.mic_apps = _guard(lambda: _win_mic_apps(parent_pid), [])
        out.video = _guard(_win_video, False)
    elif hostos.on_linux():
        got = _guard(lambda: linux_signals(parent_pid), None)
        if got is not None:
            out.mic_apps, out.video, out.locked = list(got[0]), bool(got[1]), bool(got[2])
    return out


def signal_parts(signals):
    """The PC facts as short English phrases for the moment note and for cues."""
    if signals is None:
        return []
    found = []
    shown = _window_phrase(signals)
    if shown:
        found.append(shown)
    if signals.mic_apps:
        found.append(_MIC_LEAD + ", ".join(signals.mic_apps))
    found.extend(text for flag, text in _FLAG_PHRASES if getattr(signals, flag))
    return found


_MIC_LEAD = "also using the microphone: "
# boolean facts and how the note words them, in the order they are listed
_FLAG_PHRASES = (
    ("video", "a video or call is keeping the screen awake, so its sound may be what you heard"),
    ("locked", "the screen is locked, so they may be away from the desk"),
)


def _window_phrase(snap):
    """`on screen: ...` for the front window; our own window is named without its caption."""
    if snap.own_window:
        return "on screen: your own window"
    if not (snap.app or snap.title):
        return ""
    label = '"' + snap.title + '"' if snap.title else "a window"
    return "on screen: " + label + (" in " + snap.app if snap.app else "")


# --------------------------------------------------------------------- the floor

# Offered once the line a side conversation drowned has had a quiet moment.
RESUME = (
    "(moment: your last line was cut off by talk that was not meant for you, and now it has been quiet for "
    "{silence}. They did not hear the end of: \"{line}\". If it still matters, pick it back up in a sentence; "
    "otherwise let it rest with <quiet:rest>.)"
)

# A second and last call; after it the assistant waits to be spoken to.
NUDGE_AGAIN = (
    "(moment: still no answer — {silence} of quiet since your last line.{between} They are probably busy or "
    "away from the desk. A few easy words that leave it with them (\"no rush, tell me when you are free\") or "
    "simply <quiet:rest>. After this you wait for them.)"
)

# The first, gentle call after a question went unanswered.
NUDGE_FIRST = (
    "(moment: it has been quiet for {silence} since you asked them something — \"{line}\" — and they have "
    "not answered.{between} A person sitting with them would call them once, gently — a few words, the way "
    "you would say their name to get their attention. If something shows they are busy right now (on a "
    "call, talking with someone), let it rest with <quiet:rest> instead.)"
)

LINE_LIMIT = 160
BETWEEN = " In between they were talking with someone else."
NOW = " Right now — {parts}."


# Pieces of the moment note.
_CUT_IN_NOTE = "they started while you were still speaking"
_SILENT_SO_FAR = "you have not spoken yet"
_SPOKE_AGO = "you last spoke {ago} ago"
_ASKED_TAIL = " and asked them something"
_ASIDE_NOTE = "just before this, {n} not meant for you (last {ago} ago) — they may still be talking with that person"
_WAIT_NOTE = "they had asked you to wait"
_TAG_REMINDER = "begin with <for-me> or <quiet:…>"


def _span(secs):
    """A rough age: whole seconds, minutes or hours, rounded down."""
    s = max(0.0, secs)
    if s >= 3600:
        return f"{int(s // 3600)} h"
    if s >= 60:
        return f"{int(s // 60)} min"
    return f"{int(s)} s"


def _clock_text(stamp):
    # Built by hand so the note says AM/PM whatever the machine locale is.
    t = time.localtime(stamp)
    hour = t.tm_hour % 12 or 12
    return f"{hour}:{t.tm_min:02d} {'PM' if t.tm_hour >= 12 else 'AM'}"


@dataclass
class _Voice:
    talking: bool = False
    mark: Optional[float] = None  # when its talking last changed / ended


@dataclass
class _SideTalk:
    count: int = 0
    last: Optional[float] = None

    def clear(self):
        self.count = 0
        self.last = None


class Floor:
    """Turn-taking state for one conversation."""

    def __init__(self, limits, *, clock=time.monotonic, wall=time.time):
        # `clock` measures pauses, `wall` only prints the time of day; tests pass fakes for both.
        self._limits, self._now, self._wall = limits, clock, wall
        self._me, self._them, self._side = _Voice(), _Voice(), _SideTalk()
        # whose verdict is outstanding: None, "user" (a heard line) or "cue" (a silence cue)
        self._awaiting: Optional[str] = None
        # the reply being spoken, and the last one that played to the end
        self._draft = self._finished = ""
        # a line the user cut off by talking to someone else, and whether to offer its end
        self._drowned, self._may_resume = "", False
        self._calls = 0  # nudges sent for the current open question
        for flag in ("_interrupted", "_question_open", "_typed_turn", "_told_to_wait",
                     "_self_started", "_cue_answer"):
            setattr(self, flag, False)

    @property
    def pending(self):
        """True while a verdict on a heard line or a cue has not come back yet."""
        return self._awaiting is not None

    @property
    def limits(self):
        """The settings this floor was built with."""
        return self._limits

    # assistant side

    def reply_started(self):
        """A new reply begins; forget the text of the previous one."""
        self._draft = ""

    def jarvis_text(self, text):
        """More text of the reply that is being spoken."""
        self._draft += text

    def bot_speaking(self, speaking):
        """The speaker started or finished a line. Finishing records the time, keeps the line, and
        works out whether it left a question hanging (unless the user cut it off)."""
        me = self._me
        if speaking:
            if not me.talking and self._awaiting is None:
                self._interrupted = False
            me.talking = True
            return
        if not me.talking:
            return
        me.talking, me.mark = False, self._now()
        self._finished = self._draft
        if self._interrupted:
            self._drowned, self._question_open = self._draft, False
        else:
            self._question_open = asks(self._draft) and not self._self_started
        if not self._cue_answer:
            self._calls = 0

    def initiative(self):
        """The next line is the assistant's own idea, so a question in it is never chased."""
        self._self_started = True
        self._cue_answer = False

    # user side

    def user_speaking(self, speaking):
        """Voice activity from the user; starting over the assistant counts as cutting in."""
        if speaking and self._me.talking:
            self._interrupted = True
        self._them.talking, self._them.mark = speaking, self._now()

    def _last_spoke(self, now):
        """Second part of the note: where the assistant's own talk stands."""
        if self._interrupted:
            return _CUT_IN_NOTE
        if self._me.mark is None:
            return _SILENT_SO_FAR
        ago = _span(now - self._me.mark)
        return _SPOKE_AGO.format(ago=ago) + (_ASKED_TAIL if self._question_open else "")

    def _aside_note(self, now):
        """Recent lines judged not for the assistant, while they are fresh enough to matter."""
        count, last = self._side.count, self._side.last
        if count == 0 or last is None or now - last > self._limits.aside_memory_secs:
            return None
        how_many = "1 line" if count == 1 else str(count) + " lines"
        return _ASIDE_NOTE.format(n=how_many, ago=_span(now - last))

    def heard(self, signals=None, *, typed=False):
        """Moment note for a finished user line; a verdict is now expected."""
        self._awaiting, self._typed_turn = "user", typed
        self._self_started = self._cue_answer = False
        now = self._now()
        optional = (self._aside_note(now), _WAIT_NOTE if self._told_to_wait else None)
        note = [_clock_text(self._wall()), self._last_spoke(now)]
        note += [bit for bit in optional if bit]
        note += signal_parts(signals) + [_TAG_REMINDER]
        return "[moment: " + " · ".join(note) + "]"

    def decided(self, kind, why=""):
        """Apply the brain's verdict to what was pending: a cue, or the user's last line."""
        source, self._awaiting = self._awaiting, None
        if source == "cue":
            if kind == "speak":
                self._cue_answer = True
            return
        if source != "user":
            return
        if kind == "speak":
            self._side.clear()
            self._told_to_wait = False
            self._may_resume = False
            self._drowned = ""
        elif why == "wait":
            self._told_to_wait = True
            self._question_open = False
            self._may_resume = False
        else:
            self._side.count += 1
            self._side.last = self._now()
            if self._interrupted and self._drowned:
                self._may_resume = True

    # silences

    def _held_back(self, busy):
        """Moments when no cue may be offered at all."""
        return any((busy, self._awaiting is not None, self._told_to_wait, self._me.talking, self._them.talking))

    def due(self, *, busy):
        """The cue this silence calls for, if any. Offering one makes the floor wait for its verdict."""
        quiet = None if self._held_back(busy) else self._silence()
        if quiet is None:
            return None
        cue = self._resume_cue(quiet) or self._nudge_cue(quiet)
        if cue:
            self._awaiting = "cue"
        return cue

    def _silence(self):
        """Seconds since anyone last made a sound, or None when it is too early to judge."""
        stamps = [t for t in (self._me.mark, self._them.mark) if t is not None]
        t_now = self._now()
        aside_at = self._side.last
        if not stamps or (aside_at is not None and t_now - aside_at < self._limits.aside_hold_secs):
            return None
        return t_now - max(stamps)

    def _resume_cue(self, quiet):
        if not self._may_resume or quiet < self._limits.resume_after_secs:
            return None
        self._may_resume = False  # offered once only
        return RESUME.format(line=_clip(self._drowned, LINE_LIMIT), silence=_span(quiet))

    def _nudge_cue(self, quiet):
        cfg = self._limits
        chasing = self._question_open and not self._typed_turn
        if not chasing or self._calls >= cfg.max_nudges:
            return None
        wait_for = cfg.nudge_after_secs if self._calls == 0 else cfg.nudge_again_secs
        if quiet < wait_for:
            return None
        template = NUDGE_FIRST if self._calls == 0 else NUDGE_AGAIN
        self._calls += 1
        between = BETWEEN if self._side.count else ""
        return template.format(between=between, line=_clip(self._finished, LINE_LIMIT), silence=_span(quiet))

    @staticmethod
    def with_signals(cue, signals):
        """Add the current PC facts to a cue, just inside its closing bracket."""
        parts = signal_parts(signals)
        if not parts or not cue.endswith(")"):
            return cue
        return cue[:-1] + NOW.format(parts="; ".join(parts)) + ")"

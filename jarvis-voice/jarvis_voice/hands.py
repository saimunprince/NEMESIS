"""Written from docs/cleanroom/engine-b.md (clean-room, 24 Dec 2026).

Low-level desktop control for the screen tools: grabbing pictures, moving and clicking the pointer,
turning the wheel, pressing keys and typing.

This layer only carries out orders; screen.py makes the decisions. Coordinates are real pixels on
the virtual desktop (the primary monitor starts at 0, 0; monitors left of it are negative). One
worker thread sends everything, in order.

Backends: on Windows, SendInput (each record carries the input watch's tag) plus Pillow's ImageGrab,
with the worker thread made per-monitor DPI aware; elsewhere, a desk object from screen_desks.

Guards kept here: the engine-wide emergency-stop latch, the cancel flag, detection of the user's own
mouse or keys, a refusal while they hold a modifier, and a watch on the window during typing. Keys
and buttons pressed by an action are always released, even after a failure. No clipboard.

Parts adapted from freefall (https://github.com/walidboulanouar/freefall, commit 67d3757), MIT License,
Copyright (c) 2026 Freefall contributors
"""

from __future__ import annotations

import asyncio
import base64
import ctypes
import functools
import io
import math
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Any, Callable, Optional, Sequence

from jarvis_voice import action_checks, desktop, input_watch
from jarvis_voice import desk as desks

IS_WINDOWS = os.name == "nt"

Rect4 = tuple  # (left, top, width, height) or (x0, y0, x1, y1), all ints


# ── what can go wrong ────────────────────────────────────────────────────────


class HandsError(Exception):
    """An action failed; the message is plain English for the model."""


class HandsStopped(HandsError):
    """Cut short by a stop (the Stop button, the emergency stop or Esc)."""

    def __init__(self, message="Stopped."):
        super().__init__(message)


class UserTookMouse(HandsError):
    """The person at the PC took over. by_input=True: the watch caught their key, click or wheel."""

    def __init__(self, message="", *, by_input=False):
        super().__init__(message)
        self.by_input = by_input


class TypingCut(HandsError):
    """Typing ended early; `sent` of `total` characters went out."""

    def __init__(self, why, sent, total):
        self.why, self.sent, self.total = why, sent, total
        super().__init__(f"{why}: {sent} of {total} characters were typed, the rest was not.")


# ── numbers ──────────────────────────────────────────────────────────────────

# Caps on one call.
MAX_CHORDS = 40              # key presses in one key call
MAX_CHORD_KEYS = 6           # keys in one chord
MAX_KEY_REPEAT = 100
MAX_SCROLL = 30              # wheel notches
MAX_WAIT_SECS = 30.0
MAX_TYPE_CHARS = 8000

# Timing.
WINDOW_GRACE_SECS = 0.3      # the Start-to-Search hop is accepted this soon after typing began
MODIFIER_STEP_SECS = 0.05
MODIFIER_WAIT_SECS = 0.5
TYPE_GAP_ONE_SECS = 0.015    # between characters when typing one at a time
_TYPE_GAP_SECS = 0.012       # after a burst, after each held key, every few characters on a desk
_CORNER_CACHE_SECS = 1.0
_BURST_RECORDS = 24          # a burst: 12 characters of down+up records
_DESK_BURST_CHARS = 12

# The Windows shell's Search / Start processes (typing on Start opens Search).
SHELL_SEARCH_EXES = frozenset({"startmenuexperiencehost.exe", "searchhost.exe", "searchui.exe", "searchapp.exe"})

MODIFIER_HELD = ("{keys} is held down on the keyboard right now, so nothing was sent: with it down, the input "
                 "would turn into shortcuts. Ask them to let go of the key, then try again.")


def too_long(count):
    """The typing-limit message; screen.py uses this too, so there is one wording."""
    return f"That is {count} characters; type at most {MAX_TYPE_CHARS} at a time, or write a file instead."


@dataclass(frozen=True)
class InputStyle:
    """How typing and input go out ([screen] settings)."""

    one_by_one: bool = False
    gap_secs: float = TYPE_GAP_ONE_SECS
    modifier_guard: bool = True
    window_lock: bool = True


@dataclass(frozen=True)
class Shot:
    """An encoded picture for the model and the desktop area (`region`) it covers.

    A changed-part shot has `part` (a box in the scaled picture), a small `overview` and keeps the
    scaled `picture` so the whole can still be sent."""

    data: bytes
    width: int
    height: int
    mime: str = "image/jpeg"
    region: Rect4 = (0, 0, 0, 0)
    hidden: int = 0
    fp: Any = field(default=None, compare=False, repr=False)
    part: Optional[Rect4] = None
    overview: bytes = field(default=b"", compare=False, repr=False)
    picture: Any = field(default=None, compare=False, repr=False)

    def b64(self):
        return base64.b64encode(self.data).decode("ascii")

    def overview_b64(self):
        return base64.b64encode(self.overview).decode("ascii")


@dataclass(frozen=True, eq=False)
class Grab:
    """A raw grab at full size (`area` in desktop pixels), with its fingerprint."""

    image: Any
    hidden: int
    area: Rect4
    fp: Any = None


# ── coordinate arithmetic ────────────────────────────────────────────────────


def _clamp01(v):
    return min(1.0, max(0.0, v))


def fit_size(width, height, max_dim, multiple=1):
    """The size to scale a picture down to (never up): longest side <= max_dim, then rounded to `multiple`."""
    k = min(1.0, max_dim / max(width, height, 1))
    size = [max(1, round(width * k)), max(1, round(height * k))]
    if multiple > 1:
        size = [max(multiple, multiple * round(v / multiple)) for v in size]
    return size[0], size[1]


def to_fraction(x, y, width, height):
    """Picture pixel -> where its centre falls, as 0..1 of the picture's width and height."""
    return _clamp01((x + 0.5) / max(width, 1)), _clamp01((y + 0.5) / max(height, 1))


def to_desktop(fx, fy, region):
    """0..1 shares of a desktop region (left, top, width, height) -> a pixel that lies inside it."""
    left, top, width, height = region
    col = min(int(_clamp01(fx) * width), max(0, width - 1))
    row = min(int(_clamp01(fy) * height), max(0, height - 1))
    return left + col, top + row


def absolute_input(x, y, virtual):
    """Desktop pixel -> SendInput's absolute 0..65535 scale across the virtual desktop (pixel centres)."""
    origin_x, origin_y, span_x, span_y = virtual

    def norm(pos, origin, span):
        return min(65535, max(0, ((2 * (pos - origin) + 1) * 32768) // max(span, 1)))

    return norm(x, origin_x, span_x), norm(y, origin_y, span_y)


# ── key names ─────────────────────────────────────────────────────────────────

MODIFIERS = frozenset({0x10, 0x11, 0x12, 0x5B, 0x5C, 0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5})


# Every key name the brain may use, by Windows virtual-key code (ascending). Letters, digits, F1-F24
# and the numpad digits are added in code below.
_KEY_NAMES = """
08 backspace | 09 tab | 0D return enter kp_enter | 10 shift | 11 ctrl control | 12 alt option | 13 pause
14 caps_lock capslock | 1B escape esc | 20 space | 21 page_up pageup pgup prior | 22 page_down pagedown pgdn next
23 end | 24 home | 25 left | 26 up | 27 right | 28 down | 2C print printscreen print_screen prtsc
2D insert ins | 2E delete del | 5B super super_l win windows meta cmd command | 5C super_r | 5D menu apps
6A kp_multiply | 6B kp_add | 6D kp_subtract | 6E kp_decimal | 6F kp_divide | 90 num_lock numlock
91 scroll_lock | A0 shift_l | A1 shift_r | A2 control_l ctrl_l | A3 control_r ctrl_r | A4 alt_l | A5 alt_r
AD volumemute mute | AE volumedown volume_down | AF volumeup volume_up | B0 nexttrack | B1 prevtrack
B3 playpause play_pause | BA semicolon ; | BB plus equal + = | BC comma , | BD minus - | BE period .
BF slash / | C0 grave ` | DB bracketleft [ | DC backslash \\ | DD bracketright ] | DE apostrophe '
"""


def _key_table():
    table: dict[str, int] = {}
    for entry in _KEY_NAMES.replace("\n", " | ").split("|"):
        bits = entry.split()
        if bits:
            table.update(dict.fromkeys(bits[1:], int(bits[0], 16)))
    table.update({chr(97 + i): 0x41 + i for i in range(26)})          # a-z
    table.update({str(d): 0x30 + d for d in range(10)})                # top-row digits
    table.update({f"kp_{d}": 0x60 + d for d in range(10)})             # numpad digits
    table.update({f"f{n}": 0x6F + n for n in range(1, 25)})            # F1-F24
    return table


_VK: dict[str, int] = _key_table()

# Navigation, numpad-divide, right-hand modifiers and media keys need the "extended" flag, or
# Windows reads Shift+arrow as a numpad digit.
_EXTENDED = frozenset((0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2C, 0x2D, 0x2E, 0x5B, 0x5C, 0x5D,
                       0x6F, 0x90, 0xA3, 0xA5, 0xAD, 0xAE, 0xAF, 0xB0, 0xB1, 0xB3))

_UNKNOWN_KEY = ('"{name}" is not a key I know. Use names like ctrl, shift, alt, win, Return, Escape, Tab, Up, F5, '
                'or a single letter.')


def _code_for(name):
    for candidate in (name.lower(), name):
        if candidate in _VK:
            return _VK[candidate]
    raise HandsError(_UNKNOWN_KEY.format(name=name))


def _one_chord(word):
    parts = re.split(r"\+(?=.)", word)
    if len(parts) > MAX_CHORD_KEYS or not all(parts):
        raise HandsError(f'"{word}" is not a key press.')
    return [_code_for(part) for part in parts]


def parse_keys(text):
    """"ctrl+s Return" -> [[VK_CONTROL, 'S'], [VK_RETURN]]: one chord per space-separated word.

    Spaces around a plus are allowed ("ctrl + s"); the computer tool's names and common aliases work."""
    presses = re.sub(r"\s*\+\s*(?=\S)", "+", str(text or "")).split()
    if not presses:
        raise HandsError("No key was given.")
    if len(presses) > MAX_CHORDS:
        raise HandsError(f"That is {len(presses)} key presses in one call; send at most {MAX_CHORDS}.")
    return [_one_chord(word) for word in presses]


def modifier_keys(text):
    """The `text` of a click, drag or scroll: keys held meanwhile, which must all be modifiers."""
    if text is None or not str(text).strip():
        return []
    codes = [code for chord in parse_keys(str(text)) for code in chord]
    if not set(codes) <= MODIFIERS:
        raise HandsError("Only ctrl, shift, alt or win can be held during a click.")
    return codes


# ── emergency stop: one latch for every Hands in the process ─────────────────

_stop_latched = False


def latch_stop():
    """Block all input until release_stop (the user's next turn, or a restart); pictures still work."""
    global _stop_latched
    _stop_latched = True


def release_stop():
    """Lift the latch. Returns whether it had been set."""
    global _stop_latched
    had = _stop_latched
    _stop_latched = False
    return had


def stop_latched():
    return _stop_latched


# ── when the hands last made input: one mark for every Hands in the process ──
#
# The app's Approve button counts only when a person pressed it. Input from these hands reaches the
# app's window like a person's own, so the app asks the engine (GET /beta/input-age) before it takes
# an Approve and refuses one that came during or right after hands input. Every sender marks before
# and after it sends, so the mark is never younger than the input it stands for. Monotonic clock.

_input_at: Optional[float] = None


def note_synthetic_input():
    global _input_at
    _input_at = time.monotonic()


def synthetic_input_age_ms():
    """Milliseconds since the hands last made input (0 or more); None when they never have."""
    at = _input_at
    return None if at is None else max(0, int((time.monotonic() - at) * 1000))


# ── SendInput constants (winuser.h) ──────────────────────────────────────────

_INPUT_MOUSE, _INPUT_KEYBOARD = 0, 1
_MOVE, _ABSOLUTE, _VIRTUALDESK = 0x0001, 0x8000, 0x4000
_WHEEL, _HWHEEL, _WHEEL_STEP = 0x0800, 0x1000, 120
_BUTTONS = {"left": (0x0002, 0x0004), "right": (0x0008, 0x0010), "middle": (0x0020, 0x0040)}   # (down, up)
_KEY_EXTENDED, _KEY_UP, _KEY_UNICODE = 0x0001, 0x0002, 0x0004
_VK_TAB, _VK_RETURN = 0x09, 0x0D
_DPI_PER_MONITOR_V2 = -4


def _record_type(name, layout, base=ctypes.Structure):
    """A ctypes record from "field:type field:type ..." (types: long, ulong, ushort, size)."""
    kinds = {"long": ctypes.c_long, "ulong": ctypes.c_ulong, "ushort": ctypes.c_ushort, "size": ctypes.c_size_t}
    pairs = [tuple(item.split(":")) for item in layout.split()]
    return type(name, (base,), {"_fields_": [(field_name, kinds[kind]) for field_name, kind in pairs]})


# The SendInput records, as the Windows SDK lays them out.
_MouseRec = _record_type("_MouseRec", "dx:long dy:long mouseData:ulong dwFlags:ulong time:ulong dwExtraInfo:size")
_KeyRec = _record_type("_KeyRec", "wVk:ushort wScan:ushort dwFlags:ulong time:ulong dwExtraInfo:size")
_HardwareRec = _record_type("_HardwareRec", "uMsg:ulong wParamL:ushort wParamH:ushort")
_Point = _record_type("_Point", "x:long y:long")
_AnyRec = type("_AnyRec", (ctypes.Union,), {"_fields_": [("mi", _MouseRec), ("ki", _KeyRec), ("hi", _HardwareRec)]})
_Input = type("_Input", (ctypes.Structure,), {"_anonymous_": ("u",), "_fields_": [("type", ctypes.c_ulong),
                                                                                    ("u", _AnyRec)]})


_user32: Any = None
if IS_WINDOWS:
    _user32 = ctypes.WinDLL("user32", use_last_error=True)
    _user32.GetAsyncKeyState.restype = ctypes.c_short


def _thread_init():
    """Runs once on the worker thread: per-monitor DPI awareness, so positions are real pixels."""
    try:
        ctypes.windll.user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(_DPI_PER_MONITOR_V2))
    except (AttributeError, OSError):
        pass   # Windows before 10 1703: nothing to do


def _tagged_key(vk, scan, flags):
    record = _Input(type=_INPUT_KEYBOARD)
    record.ki = _KeyRec(vk, scan, flags, 0, input_watch.INPUT_TAG)
    return record


def _mouse(flags, dx=0, dy=0, data=0):
    record = _Input(type=_INPUT_MOUSE)
    record.mi = _MouseRec(dx, dy, data & 0xFFFFFFFF, flags, 0, input_watch.INPUT_TAG)
    return record


def _key(code, up=False):
    flags = _KEY_UP if up else 0
    if code in _EXTENDED:
        flags |= _KEY_EXTENDED
    return _tagged_key(code, int(_user32.MapVirtualKeyW(code, 0)) & 0xFFFF, flags)


def _unicode(unit, up=False):
    return _tagged_key(0, unit, _KEY_UNICODE | (_KEY_UP if up else 0))


def _char_inputs(ch):
    """Down/up Unicode records for each UTF-16 code unit of `ch` (characters outside the BMP need two)."""
    data = ch.encode("utf-16-le")
    units = [int.from_bytes(data[k:k + 2], "little") for k in range(0, len(data), 2)]
    return [rec for unit in units for rec in (_unicode(unit), _unicode(unit, up=True))]


def _send(*inputs):
    """SendInput, all or nothing from the caller's view: fewer accepted than given is an error."""
    probe = input_watch.before_send()
    n = len(inputs)
    note_synthetic_input()
    try:
        accepted = int(_user32.SendInput(n, (_Input * n)(*inputs), ctypes.sizeof(_Input)))
    finally:
        note_synthetic_input()
    if accepted >= n:
        return
    if accepted == 0 and probe is not None:
        probe.not_sent()   # tell the watch: none of ours will arrive
    raise HandsError("Windows did not accept the input (a protected or administrator window may be in front).")


def _shell_search(hwnd):
    """Does this window belong to the shell's Start or Search process? False when it cannot be told."""
    try:
        exe = str(desktop._exe_of(hwnd) or "")
    except Exception:  # noqa: BLE001
        return False
    return os.path.basename(exe.replace("\\", "/")).casefold() in SHELL_SEARCH_EXES


# For "which modifier is down": each family's name with its left and right key; and the generic
# codes (shift/ctrl/alt) that stand for both sides when the hands hold them on purpose.
_HELD_SIDES = (("Shift", (0xA0, 0xA1)), ("Ctrl", (0xA2, 0xA3)), ("Alt", (0xA4, 0xA5)), ("Win", (0x5B, 0x5C)))
_SIDES_OF = {0x10: (0xA0, 0xA1), 0x11: (0xA2, 0xA3), 0x12: (0xA4, 0xA5)}

# Small waits between the parts of one action (seconds): long enough for apps to see each step.
_AFTER_HOLD = 0.03        # modifiers down before the pointer moves
_AFTER_AIM = 0.06         # pointer arrived, before the button
_BETWEEN_CLICKS = 0.07
_BUTTON_DOWN = 0.03
_DRAG_GRIP = 0.08         # before pressing at the start of a drag
_DRAG_LIFT = 0.1          # after pressing, and again before letting go
_DRAG_STEP = 0.02
_DRAG_STEPS = 14
_WHEEL_AIM = 0.05
_WHEEL_NOTCH = 0.015
_AFTER_CHORD = 0.03


def _scaled(image, max_dim, multiple):
    from PIL import Image

    target = fit_size(image.width, image.height, max_dim, multiple)
    if target == tuple(image.size):
        return image
    return image.resize(target, Image.LANCZOS)


def _jpeg(image, quality):
    buffer = io.BytesIO()
    (image if image.mode == "RGB" else image.convert("RGB")).save(buffer, format="JPEG", quality=int(quality))
    return buffer.getvalue()


# ── watching one line of typing ──────────────────────────────────────────────


class _LineWatch:
    """Between bursts of one typed line: a modifier pressed by the user, or a new window in front, cuts it."""

    def __init__(self, owner, total):
        self.owner = owner
        self.total = total
        self.window = owner._front()
        self.started = time.monotonic()
        self.followed = False

    def _window_problem(self):
        now = self.owner._front()
        if not now or now == self.window:
            return ""
        if not self.window:                 # nothing was known at the start: take this one
            self.window = now
            return ""
        young = time.monotonic() - self.started <= WINDOW_GRACE_SECS
        if young and not self.followed and _shell_search(now):
            # Typing on the Start menu opens the shell's Search window: that one hop is expected.
            self.window, self.followed = now, True
            return ""
        return "Another window came to the front while typing"

    def check(self, sent):
        if sent >= self.total:
            return
        style = self.owner.style
        if style.modifier_guard:
            down = self.owner._held_modifiers()
            if down:
                raise TypingCut(f"{down} went down on the keyboard while typing", sent, self.total)
        if style.window_lock:
            problem = self._window_problem()
            if problem:
                raise TypingCut(problem, sent, self.total)


# ── the hands ────────────────────────────────────────────────────────────────


class Hands:
    """One mouse and one keyboard for the whole engine, driven on one worker thread."""

    def __init__(self, desk=None):
        self._desk = desk
        self.reads = desks.windows_desk() if desk is None else desk
        self.available = desk is not None or IS_WINDOWS
        self.style = InputStyle()
        self._cancel = threading.Event()
        self._left_at: Optional[tuple[int, int]] = None
        self._corners: list[tuple[int, int]] = []
        self._corners_at = -math.inf
        setup = _thread_init if IS_WINDOWS else None
        self._pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="jarvis-hands", initializer=setup)

    def configure(self, style):
        self.style = style

    async def run(self, fn, *args, **kwargs):
        """Run one hands call on the worker thread and wait for it."""
        work = functools.partial(fn, *args, **kwargs)
        return await asyncio.get_running_loop().run_in_executor(self._pool, work)

    def _call(self, fn, *args):
        """A call into the desk object; any failure there comes back as a HandsError the brain can read."""
        try:
            return fn(*args)
        except HandsError:
            raise
        except Exception as error:  # noqa: BLE001
            raise HandsError(str(error) or "The desktop refused it.") from error

    def _input(self, fn, *args):
        """A desk call that makes input (pointer, button, key, wheel, text): marked before and after."""
        note_synthetic_input()
        try:
            return self._call(fn, *args)
        finally:
            note_synthetic_input()

    # ── stopping ─────────────────────────────────────────────────────────────

    def cancel(self):
        self._cancel.set()

    def resume(self):
        if _stop_latched:
            return                          # only the user's next turn lifts the emergency stop
        self._cancel.clear()

    def forget_cursor(self):
        self._left_at = None

    def _stopped(self):
        if _stop_latched or self._cancel.is_set():
            raise HandsStopped("Stopped.")

    @staticmethod
    def _watch():
        watch = input_watch.current()
        if watch is None:
            return
        broken = watch.problem()
        if broken:
            raise HandsError(broken)        # the watch itself failed: no more input without it
        if watch.user_input():
            raise UserTookMouse("They pressed a key or a mouse button themselves.", by_input=True)

    def _check(self):
        self._stopped()
        self._watch()

    def ready(self):
        """The gate for input that does not go through these hands (an accessibility press)."""
        self._check()
        if self.user_moved():
            raise UserTookMouse()
        note_synthetic_input()

    def _pause(self, seconds):
        """Sleep in slices of at most 0.1 s; Stop, a pointer thrown into a corner or their input ends it."""
        deadline = time.monotonic() + max(0.0, float(seconds))
        while True:
            self._stopped()
            if self.thrown_to_corner():
                raise UserTookMouse("The pointer was thrown into a screen corner.")
            self._watch()
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return
            time.sleep(min(remaining, 0.1))

    # ── screens and the pointer ──────────────────────────────────────────────

    def screens(self):
        if self._desk is None:
            return desktop.read_screens()
        return list(self._call(self._desk.screens))

    def _pointer_known(self):
        return self._desk is None or getattr(self._desk, "reads_pointer", False) is True

    def cursor(self):
        if self._desk is None:
            spot = _Point()
            _user32.GetCursorPos(ctypes.byref(spot))
            return int(spot.x), int(spot.y)
        px, py = self._call(self._desk.cursor)
        return int(px), int(py)

    def user_moved(self):
        """True when the pointer is further from where the hands left it than a hand's tremble."""
        left = self._left_at
        if left is None or not self._pointer_known():
            return False
        screens = self.screens()
        home = desktop.screen_at(screens, *left)
        if home is None and screens:
            home = screens[0]
        allowed = max(40.0, (home.width if home is not None else 1920) * 0.031)
        now = self.cursor()
        return math.hypot(now[0] - left[0], now[1] - left[1]) > allowed

    def thrown_to_corner(self):
        if not (self.available and self._pointer_known()):
            return False
        clock = time.monotonic()
        if clock - self._corners_at >= _CORNER_CACHE_SECS:
            self._corners, self._corners_at = desktop.stuck_corners(self.screens()), clock
        spot = self.cursor()
        return spot != self._left_at and spot in self._corners

    def _virtual(self):
        """The virtual desktop's left, top, width and height (SM_XVIRTUALSCREEN .. SM_CYVIRTUALSCREEN)."""
        left, top, wide, high = (int(_user32.GetSystemMetrics(n)) for n in (76, 77, 78, 79))
        return left, top, max(1, wide), max(1, high)

    # ── keys held by the user, the window in front ───────────────────────────

    def _held_modifiers(self, ours=()):
        if self._desk is not None:
            # A desk that can read the physical key state offers held_modifiers(ours); the others cannot.
            read = getattr(self._desk, "held_modifiers", None)
            try:
                return str(read(ours) or "") if callable(read) else ""
            except Exception:  # noqa: BLE001 - an unreadable key state types as before
                return ""
        if not IS_WINDOWS:
            return ""
        mine = {side for code in ours for side in _SIDES_OF.get(code, (code,))}
        names = [label for label, pair in _HELD_SIDES
                 if any(key not in mine and _user32.GetAsyncKeyState(key) & 0x8000 for key in pair)]
        return " and ".join(names)

    def _modifier_guard(self, ours=()):
        """Wait up to half a second for the user to let go of a modifier; then refuse."""
        if not self.style.modifier_guard:
            return
        tries = round(MODIFIER_WAIT_SECS / MODIFIER_STEP_SECS)
        while tries > 0 and self._held_modifiers(ours):
            self._pause(MODIFIER_STEP_SECS)
            tries -= 1
        still = self._held_modifiers(ours)
        if still:
            raise HandsError(MODIFIER_HELD.format(keys=still))

    def _front(self):
        if self._desk is None and IS_WINDOWS:
            return int(_user32.GetForegroundWindow() or 0)
        return 0

    # ── what the checks read ─────────────────────────────────────────────────

    def foreground(self):
        return self.reads.front_window()

    def own_rects(self):
        return action_checks.own_window_rects() if self._desk is None else []

    def focused_password(self):
        return self.reads.focused_password()

    def _optional_read(self, name):
        fn = getattr(self.reads, name, None)
        return fn() if callable(fn) else None

    def field_check(self):
        return self._optional_read("field_check")

    def field_value(self):
        return self._optional_read("focused_value")

    def focused_place(self):
        return self._optional_read("focused")

    # ── pictures ─────────────────────────────────────────────────────────────

    def _region(self, region):
        if region and int(region[2]) > 0 and int(region[3]) > 0:
            return tuple(int(v) for v in region)  # type: ignore[return-value]
        everything = desktop.bounds(self.screens())
        if min(everything[2], everything[3]) <= 0:
            raise HandsError("No screen was found.")
        return everything

    def _grab(self, area):
        """(full-size picture of `area`, number of private windows blacked out in it)."""
        left, top, width, height = (int(v) for v in area)
        if self._desk is not None:
            picture, hidden = self._call(self._desk.grab, (left, top, width, height))
            return picture, hidden
        from PIL import ImageGrab

        picture = ImageGrab.grab(bbox=(left, top, left + width, top + height), all_screens=True)
        return picture, desktop.cover(picture, self.reads.private_windows(), (left, top))

    @staticmethod
    def _fingerprint_of(image, area):
        try:
            return action_checks.fingerprint(image, tuple(area))
        except Exception:  # noqa: BLE001 - no fingerprint, but the picture is still good
            return None

    @staticmethod
    def _encode(image, quality):
        return _jpeg(image, quality)

    def grab(self, region=None):
        area = self._region(region)
        picture, hidden = self._grab(area)
        return Grab(picture, hidden, area, self._fingerprint_of(picture, area))

    def shot_of(self, grab, max_dim, quality=85, multiple=1, *,
                since=None, keep=False):
        """A grab made ready for the brain. With `since` (the picture sent last) only a changed part may go,
        plus a small overview; the scaled picture is then kept for whole_of."""
        picture = _scaled(grab.image, max_dim, multiple)
        width, height = picture.size
        common = dict(region=grab.area, hidden=grab.hidden, fp=grab.fp)
        if since is not None:
            from jarvis_voice.vision import frames

            box = frames.changed_part(since, picture)
            if box is not None:
                from PIL import Image

                overview = picture.resize(frames.overview_size(width, height), Image.BILINEAR)
                return Shot(_jpeg(picture.crop(box), quality), width, height, part=tuple(box),
                            overview=_jpeg(overview, quality), picture=picture, **common)
        return Shot(_jpeg(picture, quality), width, height, picture=picture if keep else None, **common)

    def whole_of(self, shot, quality=85):
        """The whole picture behind a changed-part shot (the same shot when it is already whole)."""
        picture = shot.picture
        if shot.part is None or picture is None:
            return shot
        return Shot(_jpeg(picture, quality), picture.width, picture.height, region=shot.region,
                    hidden=shot.hidden, fp=shot.fp, picture=picture)

    def capture(self, max_dim, quality=85, multiple=1,
                region=None):
        return self.shot_of(self.grab(region), max_dim, quality, multiple)

    def fingerprint(self, region=None):
        area = self._region(region)
        return action_checks.fingerprint(self._grab(area)[0], area)

    def zoom(self, box, max_dim, quality=90):
        xa, ya, xb, yb = (int(v) for v in box)
        area = (min(xa, xb), min(ya, yb), abs(xb - xa), abs(yb - ya))
        if area[2] < 8 or area[3] < 8:
            raise HandsError("That region is too small to zoom into. Give two opposite corners of the area.")
        from PIL import Image

        picture, hidden = self._grab(area)
        scale = min(3.0, max_dim / max(area[2], area[3]))
        out = (max(1, round(area[2] * scale)), max(1, round(area[3] * scale)))
        picture = picture.resize(out, Image.LANCZOS)
        return Shot(_jpeg(picture, quality), out[0], out[1], region=area, hidden=hidden)

    # ── the senders: a desk object, or SendInput ─────────────────────────────

    def _move(self, x, y):
        x, y = int(x), int(y)
        if self._desk is None:
            ax, ay = absolute_input(x, y, self._virtual())
            _send(_mouse(_MOVE | _ABSOLUTE | _VIRTUALDESK, ax, ay))
            if self.cursor() != (x, y):     # rounding on odd DPI setups: put it exactly there
                _user32.SetCursorPos(x, y)
        else:
            self._input(self._desk.move, x, y)
        self._left_at = (x, y)

    def _button(self, name, down):
        if self._desk is None:
            press_flag, release_flag = _BUTTONS[name]
            _send(_mouse(press_flag if down else release_flag))
        else:
            self._input(self._desk.button, name, down)

    def _key_down(self, code):
        if self._desk is None:
            _send(_key(code))
        else:
            self._input(self._desk.key, code, True)

    def _key_up(self, code):
        if self._desk is None:
            _send(_key(code, up=True))
        else:
            self._input(self._desk.key, code, False)

    def _wheel(self, direction):
        if self._desk is not None:
            self._input(self._desk.wheel, direction)
            return
        sideways = direction in ("left", "right")
        amount = _WHEEL_STEP if direction in ("up", "right") else -_WHEEL_STEP
        _send(_mouse(_HWHEEL if sideways else _WHEEL, data=amount))

    def _hold(self, codes, held):
        for code in codes:
            self._key_down(code)
            held.append(code)

    @staticmethod
    def _let_go(release, items):
        """Release last-pressed first. A release that fails must not replace the action's own outcome."""
        for item in list(items)[::-1]:
            try:
                release(item)
            except Exception:  # noqa: BLE001
                pass

    # ── actions ──────────────────────────────────────────────────────────────

    def move(self, x, y):
        self._check()
        self._move(x, y)

    def click(self, x, y, button="left", count=1, modifiers=None):
        self._check()
        if button not in _BUTTONS:
            raise HandsError(f"Unknown mouse button {button!r}.")
        self._modifier_guard()
        presses = max(1, min(int(count), 3))
        held: list[int] = []
        try:
            self._hold(modifiers or (), held)
            if held:
                self._pause(_AFTER_HOLD)
            self._move(x, y)
            self._pause(_AFTER_AIM)
            for index in range(presses):
                if index > 0:
                    self._pause(_BETWEEN_CLICKS)
                self._button(button, True)
                self._pause(_BUTTON_DOWN)
                self._button(button, False)
        finally:
            self._let_go(self._key_up, held)

    def drag(self, start, end, modifiers=None):
        self._check()
        self._modifier_guard()
        x0, y0 = int(start[0]), int(start[1])
        x1, y1 = int(end[0]), int(end[1])
        held: list[int] = []
        try:
            self._hold(modifiers or (), held)
            self._move(x0, y0)
            self._pause(_DRAG_GRIP)
            self._button("left", True)
            try:
                self._pause(_DRAG_LIFT)
                for n in range(1, _DRAG_STEPS + 1):
                    share = n / _DRAG_STEPS
                    self._move(round(x0 + (x1 - x0) * share), round(y0 + (y1 - y0) * share))
                    self._pause(_DRAG_STEP)
                self._pause(_DRAG_LIFT)
            finally:
                self._let_go(lambda name: self._button(name, False), ["left"])
        finally:
            self._let_go(self._key_up, held)

    def scroll(self, direction, amount, at=None, modifiers=None):
        self._check()
        notches = max(1, min(int(amount), MAX_SCROLL))
        if direction not in ("up", "down", "left", "right"):
            raise HandsError(f"Unknown scroll direction {direction!r}.")
        self._modifier_guard()
        held: list[int] = []
        try:
            self._hold(modifiers or (), held)
            if at is not None:
                self._move(int(at[0]), int(at[1]))
                self._pause(_WHEEL_AIM)
            for _ in range(notches):
                self._wheel(direction)
                self._pause(_WHEEL_NOTCH)
        finally:
            self._let_go(self._key_up, held)
        if at is None:
            self._left_at = self.cursor()

    def type_text(self, text):
        self._check()
        if len(text) > MAX_TYPE_CHARS:
            raise HandsError(too_long(len(text)))
        plain = text.replace("\r\n", "\n").replace("\r", "\n")
        (self._type_on_windows if self._desk is None else self._type_on_desk)(plain)
        self._left_at = self.cursor()

    def _type_on_desk(self, text):
        """Keyable characters one by one (a short rest every few), anything else inserted as one run."""
        from jarvis_voice.linux_hands import keyable

        self._modifier_guard()
        pos, typed = 0, 0
        end = len(text)
        while pos < end:
            self._check()
            if not keyable(text[pos]):
                stop = pos
                while stop < end and not keyable(text[stop]):
                    stop += 1
                self._input(self._desk.insert, text[pos:stop])
                pos = stop
                self._pause(_TYPE_GAP_SECS)
                continue
            self._input(self._desk.char, text[pos])
            pos += 1
            typed += 1
            if typed % _DESK_BURST_CHARS == 0:
                self._pause(_TYPE_GAP_SECS)
                down = self._held_modifiers() if self.style.modifier_guard and pos < end else ""
                if down:
                    raise TypingCut(f"{down} went down on the keyboard while typing", pos, end)

    @staticmethod
    def _records_for(ch):
        """Return and Tab go as real keys (apps treat them as keys), the rest as Unicode characters."""
        special = {"\n": _VK_RETURN, "\t": _VK_TAB}.get(ch)
        if special is None:
            return _char_inputs(ch)
        return [_key(special), _key(special, up=True)]

    def _type_on_windows(self, text):
        self._modifier_guard()
        watch = _LineWatch(self, len(text))
        if self.style.one_by_one:
            for index, ch in enumerate(text):
                if index:
                    self._pause(self.style.gap_secs)
                    watch.check(index)
                _send(*self._records_for(ch))
            return
        done = 0
        batch: list[_Input] = []
        in_batch = 0

        def flush(records, chars):
            nonlocal done
            _send(*records)
            done += chars
            self._pause(_TYPE_GAP_SECS)
            watch.check(done)

        for ch in text:
            if ch == "\n" or ch == "\t":
                if batch:
                    flush(batch, in_batch)
                    batch, in_batch = [], 0
                flush(self._records_for(ch), 1)
                continue
            batch.extend(_char_inputs(ch))
            in_batch += 1
            if len(batch) >= _BURST_RECORDS:
                flush(batch, in_batch)
                batch, in_batch = [], 0
        if batch:
            flush(batch, in_batch)

    def press(self, chords, repeat=1):
        self._check()
        self._modifier_guard()
        rounds = max(1, min(int(repeat), MAX_KEY_REPEAT))
        for _ in range(rounds):
            for chord in chords:
                down: list[int] = []
                try:
                    for code in chord:
                        self._key_down(code)
                        down.append(code)
                        self._pause(_TYPE_GAP_SECS)
                finally:
                    self._let_go(self._key_up, down)
                self._pause(_AFTER_CHORD)
        self._left_at = self.cursor()

    def wait(self, seconds):
        self._pause(min(MAX_WAIT_SECS, max(0.0, float(seconds))))


_shared: Optional[Hands] = None
_shared_lock = threading.Lock()


def shared_hands():
    """The engine's one Hands, made the first time anyone asks (on the desk screen_desks picks)."""
    global _shared
    with _shared_lock:
        if _shared is None:
            from jarvis_voice import screen_desks

            _shared = Hands(screen_desks.shared_desk())
        return _shared

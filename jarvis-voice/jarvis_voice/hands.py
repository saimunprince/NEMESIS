"""Screen ke haath: dekhna, mouse aur keyboard.

Beta ka dimagh (agent.py) screen par kaam kare to ye us ke haath hain. Is file
mein koi model nahi aur koi faisla nahi — sirf "tasveer lo", "yahan click
karo", "ye likho". Kahan click karna hai ye dimagh batata hai (ya UI-TARS,
aim.py); yahan sirf wo kaam hota hai. Jor screen.py mein hai.

Teen baatein jo is file ko seedha rakhti hain:

  1. Jagah hamesha poore desktop ke ASLI pixel hain (desktop.py): main screen
     ka upar-baayan kona (0, 0), baqi screens us ke gird (baayen wali ka x
     manfi). Tasveer kis naap ki bheji gayi, ye upar wale (screen.py) ka masla
     hai: wo tasveer ka pixel desktop ke pixel mein badalta hai.
  2. Haathon ka thread per-monitor DPI aware hai (_thread_init): cursor, screens
     ke naap aur windows ke rect sab asli pixels mein aate hain, scaling
     (125%, 150%) jo bhi ho. Mouse Windows ke "absolute" raaste se poore virtual
     desktop par chalta hai (VIRTUALDESK), aur aakhir mein SetCursorPos se
     theek us pixel par baithta hai.
  3. Tasveer Pillow ka ImageGrab leta hai (all_screens), jo khud asli pixels
     deta hai. Private windows (private browsing, password manager) tasveer
     mein kaali kar di jati hain (desktop.private_windows).

Likhna Unicode ke raaste se hai (har harf seedha), clipboard ke zariye nahi:
Urdu, Hindi aur emoji waise hi likhe jate hain aur user ka clipboard nahi badalta.

Windows par apne raaste se; Linux (Wayland) par linux_hands.LinuxDesk ke zariye (portal ki live
tasveer aur input), har screen par. Sab kaam ek hi thread par, ek ke baad ek: mouse
ek hai.

Rokna haath ke andar bhi: user pointer ko kisi screen ke aise kone mein phenk de
jahan wo atak jata hai (desktop.stuck_corners), to chalta kaam (lambi tehreer,
drag, intezar) wahin ruk jata hai.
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
from typing import Any, Callable

from jarvis_voice import action_checks, desktop
from jarvis_voice.desktop import Screen

IS_WINDOWS = os.name == "nt"


class HandsError(Exception):
    """Haath ye kaam na kar sake. Matn angrezi mein: dimagh ko jata hai."""


class HandsStopped(HandsError):
    """Kaam beech mein roka gaya (Stop, "ruk jao", Esc)."""


class UserTookMouse(HandsError):
    """User ne khud mouse hilaya: machine wapas us ki."""


# ── Naap (sirf hisaab — koi Windows call nahi, is liye akele test hota hai) ───


def fit_size(width: int, height: int, max_dim: int, multiple: int = 1) -> tuple[int, int]:
    """Tasveer ka naap: lamba rukh `max_dim` tak, bari kabhi nahi hoti.

    `multiple` > 1 ho to dono rukh us ke qareeb tareen mazrab par aate hain.
    UI-TARS tasveer ko 28 ke mazrab par khud le aata hai aur jawab usi naap mein
    deta hai; hum pehle hi wahan hon to us ka jawab seedha hamari tasveer ka hai.
    """
    scale = min(1.0, max_dim / max(width, height, 1))
    out_w, out_h = max(1, round(width * scale)), max(1, round(height * scale))
    if multiple > 1:
        out_w = max(multiple, round(out_w / multiple) * multiple)
        out_h = max(multiple, round(out_h / multiple) * multiple)
    return out_w, out_h


def to_fraction(x: float, y: float, width: int, height: int) -> tuple[float, float]:
    """Tasveer ka pixel -> screen ka hissa (pixel ka beech)."""
    return (
        min(max((float(x) + 0.5) / max(width, 1), 0.0), 1.0),
        min(max((float(y) + 0.5) / max(height, 1), 0.0), 1.0),
    )


def to_desktop(fx: float, fy: float, region: tuple[int, int, int, int]) -> tuple[int, int]:
    """Tasveer ka hissa (0..1) -> desktop ka asli pixel, us hisse ke andar jo tasveer mein tha."""
    left, top, width, height = region
    x = left + min(int(min(max(fx, 0.0), 1.0) * width), max(width - 1, 0))
    y = top + min(int(min(max(fy, 0.0), 1.0) * height), max(height - 1, 0))
    return x, y


def absolute_input(x: int, y: int, virtual: tuple[int, int, int, int]) -> tuple[int, int]:
    """Desktop pixel -> SendInput ke 0..65535 (poora virtual desktop), us pixel ki patti ke beech mein."""
    left, top, width, height = virtual
    dx = ((2 * (x - left) + 1) * 32768) // max(width, 1)
    dy = ((2 * (y - top) + 1) * 32768) // max(height, 1)
    return min(max(dx, 0), 65535), min(max(dy, 0), 65535)


@dataclass(frozen=True)
class Shot:
    """Ek tasveer, model ko bhejne ke liye tayyar.

    `region` desktop ka wo hissa hai jo tasveer mein hai (left, top, width, height
    asli pixels mein); `hidden` = kitni private windows kaali ki gayin.
    """

    data: bytes
    width: int
    height: int
    mime: str = "image/jpeg"
    region: tuple[int, int, int, int] = (0, 0, 0, 0)
    hidden: int = 0
    # A tiny grey copy of the full-size picture (action_checks.Fingerprint), for
    # the checks before and after an action. Stays in memory; never sent.
    fp: Any = field(default=None, compare=False, repr=False)
    # Only with `[screen] changed_part` (shot_of below). `part`: `data` is not the whole picture but
    # this box of it (left, top, right, bottom in the whole picture's pixels; `width` and `height`
    # stay the whole picture's), and `overview` is the whole picture, small. `picture`: the whole
    # downscaled picture, kept in memory for the next comparison; never sent, never written.
    part: tuple[int, int, int, int] | None = None
    overview: bytes = field(default=b"", compare=False, repr=False)
    picture: Any = field(default=None, compare=False, repr=False)

    def b64(self) -> str:
        return base64.b64encode(self.data).decode("ascii")

    def overview_b64(self) -> str:
        return base64.b64encode(self.overview).decode("ascii")


@dataclass(frozen=True)
class Grab:
    """One grab of a desktop region, still at full size, with the checks' fingerprint of it.

    Lives in memory for a moment only (the speed settings of `[screen]`): either it becomes the
    brain's picture (Hands.shot_of) or it is dropped. Private windows are already black in it."""

    image: Any = field(repr=False)
    hidden: int
    area: tuple[int, int, int, int]
    fp: Any = field(default=None, compare=False, repr=False)


# ── Keyboard ke naam ─────────────────────────────────────────────────────────
#
# Dimagh keys ke wohi naam likhta hai jo Anthropic ke computer tool mein hain
# ("Return", "ctrl+s", "Page_Down", "super"); aam naam ("enter", "win") bhi.

_VK: dict[str, int] = {
    "ctrl": 0x11, "control": 0x11, "control_l": 0xA2, "control_r": 0xA3, "ctrl_l": 0xA2, "ctrl_r": 0xA3,
    "shift": 0x10, "shift_l": 0xA0, "shift_r": 0xA1,
    "alt": 0x12, "alt_l": 0xA4, "alt_r": 0xA5, "option": 0x12,
    "super": 0x5B, "super_l": 0x5B, "super_r": 0x5C, "win": 0x5B, "windows": 0x5B, "meta": 0x5B, "cmd": 0x5B, "command": 0x5B,
    "return": 0x0D, "enter": 0x0D, "kp_enter": 0x0D,
    "escape": 0x1B, "esc": 0x1B, "tab": 0x09, "space": 0x20, "backspace": 0x08,
    "delete": 0x2E, "del": 0x2E, "insert": 0x2D, "ins": 0x2D,
    "home": 0x24, "end": 0x23,
    "page_up": 0x21, "pageup": 0x21, "pgup": 0x21, "prior": 0x21,
    "page_down": 0x22, "pagedown": 0x22, "pgdn": 0x22, "next": 0x22,
    "up": 0x26, "down": 0x28, "left": 0x25, "right": 0x27,
    "caps_lock": 0x14, "capslock": 0x14, "num_lock": 0x90, "numlock": 0x90, "scroll_lock": 0x91,
    "print": 0x2C, "printscreen": 0x2C, "print_screen": 0x2C, "prtsc": 0x2C, "pause": 0x13,
    "menu": 0x5D, "apps": 0x5D,
    "kp_add": 0x6B, "kp_subtract": 0x6D, "kp_multiply": 0x6A, "kp_divide": 0x6F, "kp_decimal": 0x6E,
    "volumeup": 0xAF, "volume_up": 0xAF, "volumedown": 0xAE, "volume_down": 0xAE, "volumemute": 0xAD, "mute": 0xAD,
    "playpause": 0xB3, "play_pause": 0xB3, "nexttrack": 0xB0, "prevtrack": 0xB1,
    # Alamaton ke naam (US keyboard ki jagah — shortcuts isi par likhe jate hain).
    "plus": 0xBB, "equal": 0xBB, "minus": 0xBD, "comma": 0xBC, "period": 0xBE, "slash": 0xBF,
    "semicolon": 0xBA, "apostrophe": 0xDE, "grave": 0xC0, "backslash": 0xDC, "bracketleft": 0xDB, "bracketright": 0xDD,
    "+": 0xBB, "=": 0xBB, "-": 0xBD, ",": 0xBC, ".": 0xBE, "/": 0xBF, ";": 0xBA, "'": 0xDE, "`": 0xC0, "\\": 0xDC, "[": 0xDB, "]": 0xDD,
}
_VK.update({f"f{n}": 0x6F + n for n in range(1, 25)})
_VK.update({f"kp_{n}": 0x60 + n for n in range(10)})
_VK.update({chr(code).lower(): code for code in range(0x41, 0x5B)})  # a-z
_VK.update({chr(code): code for code in range(0x30, 0x3A)})  # 0-9

MODIFIERS = frozenset({0x10, 0x11, 0x12, 0x5B, 0x5C, 0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5})
# Wo keys jin ke saath "extended" ka nishan lazmi hai — warna Shift ke saath
# teer (arrow) number pad ke ginti ban jate hain.
_EXTENDED = frozenset({0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E, 0x5B, 0x5C, 0x5D, 0xA3, 0xA5, 0x6F, 0x90, 0x2C,
                       0xAD, 0xAE, 0xAF, 0xB0, 0xB1, 0xB3})

MAX_CHORD_KEYS = 6
MAX_CHORDS = 40


def parse_keys(text: str) -> list[list[int]]:
    """"ctrl+s" / "Return" / "Down Down Return" -> har dabao ki keys (virtual key codes).

    `+` keys ko ek saath dabata hai; khali jagah alag alag dabao hain.
    """
    cleaned = re.sub(r"\s*\+\s*(?=\S)", "+", str(text or "").strip())
    chords: list[list[int]] = []
    for word in cleaned.split():
        keys: list[int] = []
        for name in re.split(r"\+(?=.)", word):
            code = _VK.get(name.lower()) or _VK.get(name)
            if code is None:
                raise HandsError(f'"{name}" is not a key I know. Use names like ctrl, shift, alt, win, Return, Escape, Tab, Up, F5, or a single letter.')
            keys.append(code)
        if not keys or len(keys) > MAX_CHORD_KEYS:
            raise HandsError(f'"{word}" is not a key press.')
        chords.append(keys)
    if not chords:
        raise HandsError("No key was given.")
    if len(chords) > MAX_CHORDS:
        raise HandsError(f"That is {len(chords)} key presses in one call; send at most {MAX_CHORDS}.")
    return chords


def modifier_keys(text: str) -> list[int]:
    """Click ya scroll ke saath dabi hui keys ("shift", "ctrl+shift"). Khali = koi nahi."""
    if not str(text or "").strip():
        return []
    keys = [code for chord in parse_keys(text) for code in chord]
    if any(code not in MODIFIERS for code in keys):
        raise HandsError("Only ctrl, shift, alt or win can be held during a click.")
    return keys


# ── Windows ka SendInput ─────────────────────────────────────────────────────

_INPUT_MOUSE, _INPUT_KEYBOARD = 0, 1
_MOVE, _ABSOLUTE, _VIRTUALDESK = 0x0001, 0x8000, 0x4000
_SM_XVIRTUALSCREEN, _SM_YVIRTUALSCREEN, _SM_CXVIRTUALSCREEN, _SM_CYVIRTUALSCREEN = 76, 77, 78, 79
_WHEEL, _HWHEEL, _WHEEL_NOTCH = 0x0800, 0x1000, 120
_BUTTONS = {"left": (0x0002, 0x0004), "right": (0x0008, 0x0010), "middle": (0x0020, 0x0040)}
_KEY_EXTENDED, _KEY_UP, _KEY_UNICODE = 0x0001, 0x0002, 0x0004
_VK_RETURN, _VK_TAB = 0x0D, 0x09

if IS_WINDOWS:
    from ctypes import wintypes

    _ULONG_PTR = ctypes.c_size_t

    class _MouseInput(ctypes.Structure):
        _fields_ = [("dx", wintypes.LONG), ("dy", wintypes.LONG), ("mouseData", wintypes.DWORD),
                    ("dwFlags", wintypes.DWORD), ("time", wintypes.DWORD), ("dwExtraInfo", _ULONG_PTR)]

    class _KeyInput(ctypes.Structure):
        _fields_ = [("wVk", wintypes.WORD), ("wScan", wintypes.WORD), ("dwFlags", wintypes.DWORD),
                    ("time", wintypes.DWORD), ("dwExtraInfo", _ULONG_PTR)]

    class _InputUnion(ctypes.Union):
        _fields_ = [("mi", _MouseInput), ("ki", _KeyInput)]

    class _Input(ctypes.Structure):
        _anonymous_ = ("u",)
        _fields_ = [("type", wintypes.DWORD), ("u", _InputUnion)]

    _user32 = ctypes.WinDLL("user32", use_last_error=True)
    _user32.SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(_Input), ctypes.c_int]
    _user32.SendInput.restype = wintypes.UINT
    _user32.GetCursorPos.argtypes = [ctypes.POINTER(wintypes.POINT)]
    _user32.SetCursorPos.argtypes = [ctypes.c_int, ctypes.c_int]
    _user32.GetSystemMetrics.argtypes = [ctypes.c_int]
    _user32.MapVirtualKeyW.argtypes = [wintypes.UINT, wintypes.UINT]
    _user32.MapVirtualKeyW.restype = wintypes.UINT


def _send(*inputs: Any) -> None:
    batch = (_Input * len(inputs))(*inputs)
    if _user32.SendInput(len(inputs), batch, ctypes.sizeof(_Input)) != len(inputs):
        raise HandsError("Windows did not accept the input (a protected or administrator window may be in front).")


def _mouse(flags: int, dx: int = 0, dy: int = 0, data: int = 0) -> Any:
    return _Input(type=_INPUT_MOUSE, mi=_MouseInput(dx, dy, data & 0xFFFFFFFF, flags, 0, 0))


def _key(code: int, up: bool = False) -> Any:
    flags = (_KEY_EXTENDED if code in _EXTENDED else 0) | (_KEY_UP if up else 0)
    return _Input(type=_INPUT_KEYBOARD, ki=_KeyInput(code, _user32.MapVirtualKeyW(code, 0), flags, 0, 0))


def _unicode(unit: int, up: bool = False) -> Any:
    return _Input(type=_INPUT_KEYBOARD, ki=_KeyInput(0, unit, _KEY_UNICODE | (_KEY_UP if up else 0), 0, 0))


def _thread_init() -> None:
    """Haathon ka thread asli pixels mein dekhe (cursor ki jagah, windows ke naap)."""
    try:
        ctypes.windll.user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))  # PER_MONITOR_AWARE_V2
    except Exception:  # noqa: BLE001 — purana Windows: naap phir bhi aapas mein mutabiq rehte hain
        pass


# Ek lambi tehreer ke harf ek saath nahi bheje jate: kuch apps tez aamad mein
# harf gira deti hain. Itne harf, phir chhota sa waqfa.
_TYPE_BURST = 12
_TYPE_GAP_SECS = 0.012
MAX_TYPE_CHARS = 8000
MAX_WAIT_SECS = 30.0
MAX_SCROLL = 30
MAX_KEY_REPEAT = 100


class Hands:
    """Mouse, keyboard aur tasveer. `run()` ke zariye bulao: har kaam apne thread par, ek ke baad ek."""

    def __init__(self, desk: Any = None) -> None:
        # `desk`: a desktop other than Windows' own (linux_hands.LinuxDesk on a Wayland session).
        self._desk = desk
        self.available = IS_WINDOWS or desk is not None
        self._pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="jarvis-hands", initializer=_thread_init if IS_WINDOWS else None)
        self._cancel = threading.Event()
        # Jahan haathon ne cursor chhora (desktop ka pixel). User ne is ke baad
        # mouse hilaya ho to agla kaam nahi hota.
        self._left_at: tuple[int, int] | None = None
        # Atakne wale kone (desktop.stuck_corners), thori der ke liye yaad: screen jur / hat sakti hai.
        self._corners: list[tuple[int, int]] = []
        self._corners_at = -1.0

    async def run(self, fn: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
        return await asyncio.get_running_loop().run_in_executor(self._pool, functools.partial(fn, *args, **kwargs))

    # ── Rokna ───────────────────────────────────────────────────────────────

    def cancel(self) -> None:
        """Chalta kaam (lambi tehreer, drag, intezar) abhi ruke. Kisi bhi thread se."""
        self._cancel.set()

    def resume(self) -> None:
        # After the emergency stop (latch_stop below) the stop holds until the user's next turn.
        if not _stop_latched:
            self._cancel.clear()

    def forget_cursor(self) -> None:
        """Naya kaam: pichhli jagah ka hisaab nahi (user beech mein mouse chala chuka hoga)."""
        self._left_at = None

    def _pause(self, seconds: float) -> None:
        """Waqfa jo Stop sunta hai, aur kone mein phenka hua pointer bhi (kaam ke beech)."""
        end = time.monotonic() + max(0.0, seconds)
        while True:
            left = end - time.monotonic()
            if _stop_latched or self._cancel.wait(max(0.0, min(left, 0.1))):
                raise HandsStopped("Stopped.")
            if self.thrown_to_corner():
                raise UserTookMouse("The pointer was thrown into a screen corner.")
            if left <= 0.1:
                return

    def _check(self) -> None:
        # The emergency stop's latch holds for every pair of hands, also one made after the stop.
        if self._cancel.is_set() or _stop_latched:
            raise HandsStopped("Stopped.")

    # ── Screens ─────────────────────────────────────────────────────────────

    def screens(self) -> list[Screen]:
        """Har screen abhi (asli pixels). Haathon ke thread par bulao."""
        if self._desk is not None:
            return self._call(self._desk.screens)
        return desktop.read_screens()

    def _call(self, fn: Callable[..., Any], *args: Any) -> Any:
        """A desk call; its failure is the hands' failure (the text goes to the brain)."""
        try:
            return fn(*args)
        except HandsError:
            raise
        except Exception as error:  # noqa: BLE001 — linux_hands.DeskError and the like
            raise HandsError(str(error) or "The desktop refused it.") from error

    def thrown_to_corner(self) -> bool:
        """User ne pointer kisi atakne wale kone mein phenka? (Haathon ka apna rakha hua cursor nahi ginta.)"""
        if not self.available or self._desk is not None:
            return False   # Wayland does not tell where the pointer is
        now = time.monotonic()
        if now - self._corners_at > 1.0:
            self._corners = desktop.stuck_corners(self.screens())
            self._corners_at = now
        if not self._corners:
            return False
        here = self.cursor()
        return here != self._left_at and here in self._corners

    # ── Dekhna ──────────────────────────────────────────────────────────────

    def _grab(self, region: tuple[int, int, int, int]) -> Any:
        """Desktop ka ye hissa (asli pixels), private windows kaali. Lautata hai (tasveer, kitni kaali hui)."""
        if self._desk is not None:
            return self._call(self._desk.grab, tuple(int(v) for v in region))
        from PIL import ImageGrab

        left, top, width, height = region
        image = ImageGrab.grab(bbox=(left, top, left + width, top + height), all_screens=True)
        hidden = desktop.blank(image, desktop.private_windows(), (left, top))
        return image, hidden

    def _region(self, region: tuple[int, int, int, int] | None) -> tuple[int, int, int, int]:
        if region is not None and region[2] > 0 and region[3] > 0:
            return region
        box = desktop.bounds(self.screens())
        if box[2] <= 0 or box[3] <= 0:
            raise HandsError("No screen was found.")
        return box

    @staticmethod
    def _encode(image: Any, quality: int, region: tuple[int, int, int, int], hidden: int, fp: Any = None) -> Shot:
        buffer = io.BytesIO()
        image.convert("RGB").save(buffer, format="JPEG", quality=quality)
        return Shot(data=buffer.getvalue(), width=image.width, height=image.height, region=region, hidden=hidden, fp=fp)

    @staticmethod
    def _fingerprint_of(image: Any, area: tuple[int, int, int, int]) -> Any:
        """The checks' fingerprint of a full-size grab; None if it cannot be made (the picture still goes out)."""
        try:
            return action_checks.fingerprint(image, area)
        except Exception:  # noqa: BLE001 — a check must never cost the brain its picture
            return None

    def capture(self, max_dim: int, quality: int = 85, multiple: int = 1, region: tuple[int, int, int, int] | None = None) -> Shot:
        """Desktop ka ek hissa (na diya ho to saari screens ek saath, jaise wo rakhi hain), lamba rukh `max_dim` tak."""
        from PIL import Image

        area = self._region(region)
        image, hidden = self._grab(area)
        fp = self._fingerprint_of(image, area)
        size = fit_size(image.width, image.height, max_dim, multiple)
        if size != image.size:
            image = image.resize(size, Image.LANCZOS)
        return self._encode(image, quality, area, hidden, fp)

    # ── The speed settings of `[screen]` (quick_settle, changed_part): read-only ─

    def grab(self, region: tuple[int, int, int, int] | None = None) -> Grab:
        """The first half of `capture`: the grab and its fingerprint, kept so that the same grab can
        become the brain's picture (`shot_of`) without grabbing the screen a second time."""
        area = self._region(region)
        image, hidden = self._grab(area)
        return Grab(image, hidden, area, self._fingerprint_of(image, area))

    def shot_of(self, grab: Grab, max_dim: int, quality: int = 85, multiple: int = 1, *, since: Any = None, keep: bool = False) -> Shot:
        """The second half of `capture`: a grab -> the brain's picture, scaled and encoded exactly as `capture` does.

        `since`: the downscaled picture the brain already has of the same area. When only a part of
        the new one differs from it (vision/frames.changed_part), the Shot holds that part and a small
        overview in place of the whole picture. `keep`: the Shot also carries the downscaled picture
        itself (in memory only), for the next call's `since`."""
        from PIL import Image

        from jarvis_voice.vision import frames

        image = grab.image
        size = fit_size(image.width, image.height, max_dim, multiple)
        if size != image.size:
            image = image.resize(size, Image.LANCZOS)
        picture = image if keep else None
        box = frames.changed_part(since, image) if since is not None else None
        if box is None:
            whole = self._encode(image, quality, grab.area, grab.hidden, grab.fp)
            return whole if picture is None else Shot(data=whole.data, width=whole.width, height=whole.height, region=whole.region,
                                                      hidden=whole.hidden, fp=whole.fp, picture=picture)
        part = self._encode(image.crop(box), quality, grab.area, grab.hidden)
        small = self._encode(image.resize(frames.overview_size(image.width, image.height), Image.BILINEAR), quality, grab.area, grab.hidden)
        return Shot(data=part.data, width=image.width, height=image.height, region=grab.area, hidden=grab.hidden, fp=grab.fp,
                    part=box, overview=small.data, picture=picture)

    def whole_of(self, shot: Shot, quality: int = 85) -> Shot:
        """A Shot that holds a changed part -> the whole picture of the same grab (the one kept in
        `shot.picture`), encoded as `capture` does. No new grab: the fingerprint stays that grab's."""
        if shot.part is None or shot.picture is None:
            return shot
        whole = self._encode(shot.picture, quality, shot.region, shot.hidden, shot.fp)
        return Shot(data=whole.data, width=whole.width, height=whole.height, region=whole.region,
                    hidden=whole.hidden, fp=whole.fp, picture=shot.picture)

    # ── Checks around an action (action_checks.py): read-only ───────────────

    def fingerprint(self, region: tuple[int, int, int, int] | None = None) -> Any:
        """A fresh fingerprint of a desktop region (every screen when None), private windows black as in a screenshot."""
        area = self._region(region)
        image, _hidden = self._grab(area)
        return action_checks.fingerprint(image, area)

    def foreground(self) -> Any:
        """The window in front (action_checks.WindowInfo), or None."""
        if self._desk is not None:
            front = self._desk.front()
            if not front or not (front.get("title") or front.get("app")):
                return None
            return action_checks.WindowInfo(hwnd=int(front.get("pid") or 0), title=str(front.get("title") or ""), exe=str(front.get("app") or ""))
        return action_checks.foreground_window()

    def own_rects(self) -> list[tuple[int, int, int, int]]:
        """The parts of Jarvis's own windows that can be seen (not under another app's window): their changes are not the screen changing."""
        if self._desk is not None:
            return []   # Wayland does not say where windows are
        return action_checks.own_window_rects()

    def focused_password(self) -> bool | None:
        """Is the focused control a password box? None = unknown. Runs its own time-boxed thread: call it off the hands' thread."""
        if self._desk is not None:
            front = self._desk.front()
            return None if not front else front.get("password")
        return action_checks.focused_is_password()

    def zoom(self, box: tuple[int, int, int, int], max_dim: int, quality: int = 90) -> Shot:
        """Desktop ka ek hissa (asli pixels: baayan, upar, daayan, neeche), bara kar ke."""
        from PIL import Image

        left, top, right, bottom = (int(value) for value in box)
        if right - left < 8 or bottom - top < 8:
            raise HandsError("That region is too small to zoom into. Give two opposite corners of the area.")
        area = (left, top, right - left, bottom - top)
        crop, hidden = self._grab(area)
        # Chhota hissa bara dikhe (parhne ke liye), magar teen guna se zyada nahi: us ke aage sirf dhundla hota hai.
        scale = min(max_dim / max(crop.width, crop.height), 3.0)
        size = (max(1, round(crop.width * scale)), max(1, round(crop.height * scale)))
        return self._encode(crop.resize(size, Image.LANCZOS), quality, area, hidden)

    # ── Mouse ───────────────────────────────────────────────────────────────

    @staticmethod
    def _virtual() -> tuple[int, int, int, int]:
        return (
            _user32.GetSystemMetrics(_SM_XVIRTUALSCREEN), _user32.GetSystemMetrics(_SM_YVIRTUALSCREEN),
            max(_user32.GetSystemMetrics(_SM_CXVIRTUALSCREEN), 1), max(_user32.GetSystemMetrics(_SM_CYVIRTUALSCREEN), 1),
        )

    def _move(self, x: int, y: int) -> None:
        """Pointer desktop ke is pixel par: input ke raaste (apps ko asli chaal dikhe), phir theek us pixel par."""
        x, y = int(x), int(y)
        if self._desk is not None:
            self._call(self._desk.move, x, y)
            self._left_at = (x, y)
            return
        dx, dy = absolute_input(x, y, self._virtual())
        _send(_mouse(_MOVE | _ABSOLUTE | _VIRTUALDESK, dx, dy))
        if self.cursor() != (x, y):
            _user32.SetCursorPos(x, y)
        self._left_at = (x, y)

    def cursor(self) -> tuple[int, int]:
        """Cursor abhi kahan hai (desktop ka pixel)."""
        if self._desk is not None:
            return self._desk.cursor()
        point = wintypes.POINT()
        _user32.GetCursorPos(ctypes.byref(point))
        return point.x, point.y

    def user_moved(self) -> bool:
        """Haathon ke aakhri kaam ke baad user ne khud mouse hilaya?"""
        if self._left_at is None or self._desk is not None:
            return False
        x, y = self.cursor()
        moved = math.hypot(x - self._left_at[0], y - self._left_at[1])
        screens = self.screens()
        here = desktop.screen_at(screens, *self._left_at) or (screens[0] if screens else None)
        width = here.width if here is not None else 1920
        # 1080p par 60 pixel (asal computer agent wali hadd), bari screen par usi nisbat se.
        return moved > max(40.0, width * 0.031)

    def _key_event(self, code: int, up: bool = False) -> None:
        if self._desk is not None:
            self._call(self._desk.key, code, not up)
        else:
            _send(_key(code, up=up))

    def _button(self, button: str, up: bool = False) -> None:
        if self._desk is not None:
            self._call(self._desk.button, button, not up)
        else:
            down_flag, up_flag = _BUTTONS[button]
            _send(_mouse(up_flag if up else down_flag))

    def _wheel_notch(self, direction: str) -> None:
        if self._desk is not None:
            self._call(self._desk.wheel, direction)
        else:
            flag, sign = {"up": (_WHEEL, 1), "down": (_WHEEL, -1), "right": (_HWHEEL, 1), "left": (_HWHEEL, -1)}[direction]
            _send(_mouse(flag, data=sign * _WHEEL_NOTCH))

    def _with_modifiers(self, modifiers: list[int], action: Callable[[], None]) -> None:
        held: list[int] = []
        try:
            for code in modifiers:
                self._key_event(code)
                held.append(code)
            if held:
                self._pause(0.03)
            action()
        finally:
            for code in reversed(held):
                try:
                    self._key_event(code, up=True)
                except HandsError:
                    pass  # keep releasing the other held keys; the error from the action itself (if any) still propagates

    def move(self, x: int, y: int) -> None:
        self._check()
        self._move(x, y)

    def click(self, x: int, y: int, button: str = "left", count: int = 1, modifiers: list[int] | None = None) -> None:
        self._check()
        if button not in _BUTTONS:
            raise HandsError(f"Unknown mouse button {button!r}.")

        def press() -> None:
            self._move(x, y)
            self._pause(0.06)  # app ko cursor ke aane ki khabar ho (hover), phir dabao
            for index in range(max(1, min(int(count), 3))):
                if index:
                    self._pause(0.07)
                self._button(button)
                self._pause(0.03)
                self._button(button, up=True)

        self._with_modifiers(modifiers or [], press)

    def drag(self, start: tuple[int, int], end: tuple[int, int], modifiers: list[int] | None = None) -> None:
        self._check()

        def pull() -> None:
            self._move(*start)
            self._pause(0.08)
            self._button("left")
            try:
                self._pause(0.1)
                # Beech ke qadam: bohat si apps drag tab hi manti hain jab mouse chalta hua aaye.
                steps = 14
                for step in range(1, steps + 1):
                    ratio = step / steps
                    self._move(round(start[0] + (end[0] - start[0]) * ratio), round(start[1] + (end[1] - start[1]) * ratio))
                    self._pause(0.02)
                self._pause(0.1)
            finally:
                self._button("left", up=True)

        self._with_modifiers(modifiers or [], pull)

    def scroll(self, direction: str, amount: int, at: tuple[int, int] | None = None, modifiers: list[int] | None = None) -> None:
        self._check()
        notches = max(1, min(int(amount), MAX_SCROLL))
        if direction not in ("up", "down", "left", "right"):
            raise HandsError(f"Unknown scroll direction {direction!r}.")

        def roll() -> None:
            if at is not None:
                self._move(*at)
                self._pause(0.05)
            for _ in range(notches):
                self._wheel_notch(direction)
                self._pause(0.015)
            if at is None:
                self._left_at = self.cursor()

        self._with_modifiers(modifiers or [], roll)

    # ── Keyboard ────────────────────────────────────────────────────────────

    def type_text(self, text: str) -> None:
        """Tehreer, harf ba harf — kisi bhi zubaan mein. Nayi line = Enter, tab = Tab."""
        self._check()
        text = str(text or "")
        if len(text) > MAX_TYPE_CHARS:
            raise HandsError(f"That is {len(text)} characters; type at most {MAX_TYPE_CHARS} at a time, or write a file instead.")
        if self._desk is not None:
            from jarvis_voice.linux_hands import keyable

            text = text.replace("\r\n", "\n").replace("\r", "\n")
            index = 0
            while index < len(text):
                self._check()
                if keyable(text[index]):
                    self._call(self._desk.char, text[index])
                    index += 1
                    if index % _TYPE_BURST == 0:
                        self._pause(_TYPE_GAP_SECS)
                    continue
                end = index
                while end < len(text) and not keyable(text[end]):
                    end += 1
                self._call(self._desk.insert, text[index:end])   # a run with no keys on the layout, in one go
                index = end
                self._pause(_TYPE_GAP_SECS)
            self._left_at = self.cursor()
            return
        burst: list[Any] = []

        def flush() -> None:
            if burst:
                _send(*burst)
                burst.clear()
                self._pause(_TYPE_GAP_SECS)

        for char in text.replace("\r\n", "\n").replace("\r", "\n"):
            if char in "\n\t":
                flush()
                code = _VK_RETURN if char == "\n" else _VK_TAB
                _send(_key(code), _key(code, up=True))
                self._pause(_TYPE_GAP_SECS)
                continue
            encoded = char.encode("utf-16-le")
            for offset in range(0, len(encoded), 2):
                unit = int.from_bytes(encoded[offset:offset + 2], "little")
                burst.extend((_unicode(unit), _unicode(unit, up=True)))
            if len(burst) >= _TYPE_BURST * 2:
                flush()
        flush()
        self._left_at = self.cursor()

    def press(self, chords: list[list[int]], repeat: int = 1) -> None:
        """Keys dabana. Har dabao mein keys tarteeb se dabti hain aur ulti tarteeb se uthti hain."""
        self._check()
        for _ in range(max(1, min(int(repeat), MAX_KEY_REPEAT))):
            for chord in chords:
                held: list[int] = []
                try:
                    for code in chord:
                        self._key_event(code)
                        held.append(code)
                        self._pause(0.012)
                finally:
                    for code in reversed(held):
                        try:
                            self._key_event(code, up=True)
                        except HandsError:
                            pass  # keep releasing the other held keys; the error from the chord itself (if any) still propagates
                self._pause(0.03)
        self._left_at = self.cursor()

    def wait(self, seconds: float) -> None:
        self._pause(min(max(float(seconds), 0.0), MAX_WAIT_SECS))

# Mouse ek hai, aur Jarvis mein use chalane wale do hain: ye haath (Beta ka
# dimagh) aur asal computer agent (chat, phone ya asal voice assistant ka diya
# hua kaam — jarvis-computer/runner.py). App batati hai ke doosra kab chal raha
# hai (POST /beta/mouse); us dauran ye haath screen nahi chherte.
_taken_elsewhere = False


def set_mouse_taken(taken: bool) -> None:
    global _taken_elsewhere
    _taken_elsewhere = bool(taken)


def mouse_taken() -> bool:
    return _taken_elsewhere


# The emergency stop's latch (stop_all.py, from the app's stop-all): while it is set, every pair of
# hands stays stopped, because `Hands.resume()` no longer clears the stop, so each new click, key,
# typing, drag, scroll or wait ends as "Stopped." before any input is sent. Looking (screenshot, zoom)
# still works. It is released on the user's next turn (screen.py `ScreenTools.user_spoke`), or when
# the engine restarts. The reset rule is a first value: one user turn.
_stop_latched = False


def latch_stop() -> None:
    global _stop_latched
    _stop_latched = True


def release_stop() -> bool:
    """End the latch. True when it was set."""
    global _stop_latched
    was, _stop_latched = _stop_latched, False
    return was


def stop_latched() -> bool:
    return _stop_latched


_shared: Hands | None = None


def shared_hands() -> Hands:
    """Mouse ek hai, is liye haath bhi ek: har baat-cheet yehi istemal karti hai."""
    global _shared
    if _shared is None:
        desk = None
        if not IS_WINDOWS:
            from jarvis_voice import linux_hands

            desk = linux_hands.shared_desk() if linux_hands.supported() else None
        _shared = Hands(desk)
    return _shared

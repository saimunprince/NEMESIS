"""Teach by showing (R6): raw clicks and keys -> the steps of a recording. Pure; tested on any OS.

watch.py reads each input from passive hooks and asks UI Automation where it landed (a `Place`);
this file decides what becomes a step:

    click      a mouse button went down on a control: app, window, control name and role, which
               button, and whether it was a double click (same control, same button, soon after)
    type       characters typed into one control, joined into one step until the control changes
               or another kind of step comes. A password box (UI Automation's IsPassword, the
               desktop agent's own check, action_checks.focused_is_password) is NEVER recorded:
               the step only says "a password went here", with no characters and no count. A
               character whose box could not be checked, or that was read too late to be sure of
               the box (`stale`), is not kept either (counted in `dropped`, never written).
    key        a named key alone (Return, Tab, Escape, arrows, F-keys...), repeats joined
    shortcut   a key with ctrl, alt or win held ("ctrl+s"). The emergency stop's own keys
               (ctrl+alt+Escape) are not a step.

Inputs on the app's own windows (`own`) and in private windows (private browsing, a password
manager: desktop.is_private, the same rule as the desktop agent's) are not recorded at all; they
are only counted, so the draft can say "3 inputs in private windows were left out".

Every limit here is a FIRST VALUE, chosen to fit a short task, not measured on real recordings.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

MAX_STEPS = 200          # steps in one recording; later inputs are counted, not kept
MAX_TEXT = 500           # characters kept in one typing step
MAX_REPEAT = 50          # one key pressed again and again (screen.py's key tool repeats up to this)
DOUBLE_MS = 500          # a second click on the same control this soon is a double click
NAME_CHARS = 60          # control names (uia.NAME_MAX_CHARS)
TITLE_CHARS = 80         # window titles
APP_CHARS = 60

KINDS = ("click", "type", "key", "shortcut")
BUTTONS = ("left", "right", "middle")
# Roles where a typed space presses the control instead of writing a space.
PRESS_ROLES = frozenset({"Button", "SplitButton", "CheckBox", "RadioButton", "MenuItem", "TabItem", "Hyperlink"})

# Virtual keys (WinUser.h).
VK_SHIFT, VK_CONTROL, VK_MENU = 0x10, 0x11, 0x12
VK_LWIN, VK_RWIN = 0x5B, 0x5C
VK_CAPITAL = 0x14
VK_BACK, VK_ESCAPE = 0x08, 0x1B
SHIFT_VKS = frozenset({0x10, 0xA0, 0xA1})
CTRL_VKS = frozenset({0x11, 0xA2, 0xA3})
ALT_VKS = frozenset({0x12, 0xA4, 0xA5})
WIN_VKS = frozenset({0x5B, 0x5C})
MODIFIER_VKS = SHIFT_VKS | CTRL_VKS | ALT_VKS | WIN_VKS

# Names the engine's key tool understands (hands.py _VK, tested against it).
NAMED_KEYS: dict[int, str] = {
    0x0D: "Return", 0x1B: "Escape", 0x09: "Tab", 0x08: "BackSpace", 0x2E: "Delete", 0x2D: "Insert",
    0x24: "Home", 0x23: "End", 0x21: "Page_Up", 0x22: "Page_Down",
    0x26: "Up", 0x28: "Down", 0x25: "Left", 0x27: "Right", 0x20: "space", 0x5D: "menu",
    **{0x6F + n: f"F{n}" for n in range(1, 25)},
}
# Keys that only make sense inside a shortcut (ctrl+s, ctrl+1, ctrl+plus): letters, digits, signs.
CHORD_KEYS: dict[int, str] = {
    **{code: chr(code).lower() for code in range(0x41, 0x5B)},
    **{code: chr(code) for code in range(0x30, 0x3A)},
    **{0x60 + n: f"kp_{n}" for n in range(10)},
    0xBB: "equal", 0xBD: "minus", 0xBC: "comma", 0xBE: "period", 0xBF: "slash", 0xBA: "semicolon",
    0xDE: "apostrophe", 0xC0: "grave", 0xDC: "backslash", 0xDB: "bracketleft", 0xDD: "bracketright",
}
# The emergency stop's shortcut (electron/services/emergency-stop.js): never a recorded step.
EMERGENCY = "ctrl+alt+Escape"


def _clip(text: Any, limit: int) -> str:
    """One line, no double quotes, capped: screen text is untrusted (uia.clean's rule)."""
    s = " ".join(str(text or "").split()).replace('"', "'")
    return s if len(s) <= limit else s[: limit - 1].rstrip() + "…"


@dataclass(frozen=True)
class Place:
    """Where one input landed, as UI Automation told it right after the input.

    `password`: the focused control is a password box (keys only): True, False, or None = could
    not tell (then nothing typed there is kept)."""

    hwnd: int = 0
    app: str = ""
    window: str = ""
    name: str = ""
    role: str = ""
    private: bool = False
    own: bool = False
    password: bool | None = False

    def where(self) -> dict[str, str]:
        return {"app": _clip(self.app, APP_CHARS).lower(), "window": _clip(self.window, TITLE_CHARS),
                "name": _clip(self.name, NAME_CHARS), "role": _clip(self.role, 20)}

    def same_control(self, other: "Place | None") -> bool:
        return other is not None and (self.hwnd, self.name, self.role) == (other.hwnd, other.name, other.role)


class Mods:
    """Which modifiers are held, from the key events themselves (the hook sees every one)."""

    def __init__(self, caps: bool = False) -> None:
        self.held: set[int] = set()
        self.caps = bool(caps)

    def feed(self, vk: int, down: bool) -> None:
        if vk in MODIFIER_VKS:
            if down:
                self.held.add(vk)
            else:
                self.held.discard(vk)
        elif vk == VK_CAPITAL and down:
            self.caps = not self.caps

    def snapshot(self) -> tuple[bool, bool, bool, bool]:
        """(shift, ctrl, alt, win)."""
        h = self.held
        return bool(h & SHIFT_VKS), bool(h & CTRL_VKS), bool(h & ALT_VKS), bool(h & WIN_VKS)


def chord_name(vk: int, mods: tuple[bool, bool, bool, bool]) -> str | None:
    """"ctrl+shift+s" for a key with ctrl, alt or win; "shift+Tab" for a named key with shift; else None."""
    shift, ctrl, alt, win = mods
    key = NAMED_KEYS.get(vk) or CHORD_KEYS.get(vk)
    if key is None:
        return None
    parts = [name for name, on in (("ctrl", ctrl), ("alt", alt), ("shift", shift), ("win", win)) if on]
    if not (ctrl or alt or win) and not (shift and vk in NAMED_KEYS):
        return None
    return "+".join(parts + [key])


def is_typing(char: str | None, mods: tuple[bool, bool, bool, bool]) -> bool:
    """A printable character from the keyboard layout, with no shortcut modifier held.

    AltGr (ctrl+alt on many layouts) that gives a character is typing, not a shortcut."""
    if not char or any(ord(c) < 0x20 or ord(c) == 0x7F for c in char):
        return False
    _shift, ctrl, alt, win = mods
    if win:
        return False
    return not (ctrl or alt) or (ctrl and alt)


@dataclass
class Notes:
    """What was left out, counted only (the draft tells the user)."""

    own: int = 0          # inputs on the app's own windows
    private: int = 0      # inputs in private windows
    password: int = 0     # typing steps that went into a password box (no characters kept)
    dropped: int = 0      # characters not kept (box not checkable, read too late, too long)
    over: int = 0         # inputs after MAX_STEPS

    def as_dict(self) -> dict[str, int]:
        return {"own": self.own, "private": self.private, "password": self.password, "dropped": self.dropped, "over": self.over}


@dataclass
class StepBuilder:
    max_steps: int = MAX_STEPS
    max_text: int = MAX_TEXT
    double_ms: int = DOUBLE_MS
    steps: list[dict[str, Any]] = field(default_factory=list)
    notes: Notes = field(default_factory=Notes)
    _place: Place | None = None       # the control of the last step (for typing and double clicks)

    # ── helpers ─────────────────────────────────────────────────────────
    def _skip(self, place: Place) -> bool:
        if place.own:
            self.notes.own += 1
        elif place.private:
            self.notes.private += 1
        else:
            return False
        self._place = None   # the next typing starts a new step
        return True

    def _add(self, step: dict[str, Any], place: Place) -> bool:
        if len(self.steps) >= self.max_steps:
            self.notes.over += 1
            return False
        self.steps.append(step)
        self._place = place
        return True

    def _last(self, kind: str, place: Place) -> dict[str, Any] | None:
        if self.steps and self.steps[-1]["kind"] == kind and place.same_control(self._place):
            return self.steps[-1]
        return None

    # ── inputs ──────────────────────────────────────────────────────────
    def click(self, at_ms: int, button: str, place: Place) -> None:
        if self._skip(place):
            return
        button = button if button in BUTTONS else "left"
        last = self._last("click", place)
        if last is not None and last["button"] == button and not last["double"] and at_ms - last["at"] <= self.double_ms:
            last["double"] = True
            return
        self._add({"kind": "click", "at": int(at_ms), **place.where(), "button": button, "double": False}, place)

    def key(self, at_ms: int, vk: int, mods: tuple[bool, bool, bool, bool], char: str | None, place: Place, stale: bool = False) -> None:
        """One key going down (modifiers alone are not steps)."""
        if vk in MODIFIER_VKS or vk == VK_CAPITAL:
            return
        if self._skip(place):
            return
        chord = chord_name(vk, mods)
        if chord == EMERGENCY:
            return
        altgr = mods[1] and mods[2] and not mods[3]
        if (chord is None or altgr) and is_typing(char, mods) and not (char == " " and place.role in PRESS_ROLES):
            self._type(at_ms, str(char), place, stale)
            return
        if vk == VK_BACK and chord is None:
            last = self._last("type", place)
            if last is not None:
                if not last["password"] and last["text"]:
                    last["text"] = last["text"][:-1]
                return
        name = chord or NAMED_KEYS.get(vk)
        if not name:
            # A key with no name and no character (a media key, an IME key): nothing to replay.
            return
        kind = "shortcut" if chord and any(mods[1:]) else "key"
        last = self._last(kind, place)
        if last is not None and last["keys"] == name and last["repeat"] < MAX_REPEAT:
            last["repeat"] += 1
            return
        self._add({"kind": kind, "at": int(at_ms), **place.where(), "keys": name, "repeat": 1}, place)

    def _type(self, at_ms: int, char: str, place: Place, stale: bool) -> None:
        last = self._last("type", place)
        if last is None:
            step = {"kind": "type", "at": int(at_ms), **place.where(), "text": "", "password": place.password is True, "dropped": 0}
            if not self._add(step, place):
                return
            if step["password"]:
                self.notes.password += 1
            last = step
        if place.password is True and not last["password"]:
            # The box turned out to be a password box: everything typed into it so far goes too.
            self.notes.dropped += len(last["text"])
            last["text"] = ""
            last["password"] = True
            self.notes.password += 1
        if last["password"]:
            return   # never a character, never a count
        if place.password is None or stale or len(last["text"]) + len(char) > self.max_text:
            last["dropped"] += len(char)
            self.notes.dropped += len(char)
            return
        last["text"] += char

    def result(self) -> dict[str, Any]:
        """The recording: steps (copies) and what was left out."""
        return {"steps": [dict(step) for step in self.steps], "notes": self.notes.as_dict()}

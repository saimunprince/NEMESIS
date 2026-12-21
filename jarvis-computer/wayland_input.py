"""pyautogui's input calls on a Wayland session, sent through the one shared screen session.

`PortalGui` stands where the pyautogui module stands in the runner (`Runner._gui`): the action
code the agent writes calls `pyautogui.click(...)`, `pyautogui.write(...)` and so on, and
`GuardedGui` wraps whichever object is given. Only the calls that send input are replaced; every
other name (constants, `FailSafeException`, `screenshot`) falls through to the real module.

The input goes through `screen_link.ScreenLink`: the RemoteDesktop portal session of the engine's
screen helper, which the whole app shares (one consent, one restore token, one pointer).

Limits, stated so nobody assumes otherwise:
  - The pointer cannot be read back on Wayland. `position()` is the last place this object put
    it, so "the user moved the mouse" is not detected here, and the screen-corner failsafe does
    not apply. Ctrl+Alt+Esc and the Stop button still stop a task.
  - A character with no key on the current keyboard layout may be dropped by the desktop. The
    agent pastes non-ASCII text from the clipboard, which does not depend on this.
"""

from __future__ import annotations

import time
from typing import Any, Iterable, List, Optional, Sequence, Tuple

from screen_link import ScreenLink, ScreenLinkError

# The name the runner and older callers use for "the session refused or failed".
PortalError = ScreenLinkError

__all__ = ["PortalGui", "PortalError", "keysym_for_key", "keysym_for_char"]

# X11 keysyms for pyautogui's key names.
_NAMED = {
    "enter": 0xFF0D, "return": 0xFF0D, "\n": 0xFF0D, "\r": 0xFF0D,
    "tab": 0xFF09, "\t": 0xFF09,
    "esc": 0xFF1B, "escape": 0xFF1B,
    "backspace": 0xFF08, "\b": 0xFF08,
    "delete": 0xFFFF, "del": 0xFFFF,
    "insert": 0xFF63,
    "space": 0x20, " ": 0x20,
    "home": 0xFF50, "end": 0xFF57,
    "pageup": 0xFF55, "pgup": 0xFF55, "pagedown": 0xFF56, "pgdn": 0xFF56,
    "left": 0xFF51, "up": 0xFF52, "right": 0xFF53, "down": 0xFF54,
    "shift": 0xFFE1, "shiftleft": 0xFFE1, "shiftright": 0xFFE2,
    "ctrl": 0xFFE3, "ctrlleft": 0xFFE3, "ctrlright": 0xFFE4, "control": 0xFFE3,
    "alt": 0xFFE9, "altleft": 0xFFE9, "altright": 0xFFEA, "option": 0xFFE9,
    "win": 0xFFEB, "winleft": 0xFFEB, "winright": 0xFFEC, "super": 0xFFEB, "command": 0xFFEB, "cmd": 0xFFEB, "meta": 0xFFEB,
    "capslock": 0xFFE5, "numlock": 0xFF7F, "scrolllock": 0xFF14,
    "printscreen": 0xFF61, "prtsc": 0xFF61, "prtscr": 0xFF61, "print": 0xFF61,
    "pause": 0xFF13, "menu": 0xFF67, "apps": 0xFF67,
    "volumemute": 0x1008FF12, "volumedown": 0x1008FF11, "volumeup": 0x1008FF13,
    "playpause": 0x1008FF14, "nexttrack": 0x1008FF17, "prevtrack": 0x1008FF16, "stop": 0x1008FF15,
}
_NAMED.update({f"f{n}": 0xFFBE + n - 1 for n in range(1, 25)})
_NAMED.update({f"num{n}": 0xFFB0 + n for n in range(10)})

_BUTTONS = {"left": "left", "primary": "left", "right": "right", "secondary": "right", "middle": "middle", 1: "left", 2: "middle", 3: "right"}


def keysym_for_char(ch: str) -> int:
    """The keysym that types one character."""
    if ch in ("\n", "\r", "\t", "\b"):
        return _NAMED[ch]
    cp = ord(ch)
    # Latin-1 keysyms equal their code points; the rest use the Unicode keysym range.
    return cp if 0x20 <= cp <= 0x7E or 0xA0 <= cp <= 0xFF else 0x01000000 + cp


def keysym_for_key(key: Any) -> Optional[int]:
    """The keysym for a pyautogui key name, or None when the name is not known."""
    if not isinstance(key, str) or not key:
        return None
    if len(key) == 1:
        # A hotkey names letters in lower case ('ctrl', 'A' would add Shift).
        return keysym_for_char(key)
    return _NAMED.get(key.lower())


class PortalGui:
    """The input half of pyautogui, over the shared screen session (`ScreenLink`)."""

    def __init__(self, fallback: Any, session: Optional[ScreenLink] = None, sleep: Any = time.sleep) -> None:
        self._fallback = fallback
        self._session = session or ScreenLink()
        self._sleep = sleep
        self._pos: Optional[Tuple[int, int]] = None

    def __getattr__(self, name: str) -> Any:
        return getattr(self._fallback, name)

    # -- session --
    def ensure_ready(self) -> None:
        """Open (or join) the screen session now, so the desktop's question comes before the first
        action. Raises PortalError with a plain reason."""
        self._session.start()

    def close(self) -> None:
        self._session.close()

    # -- pointer --
    def size(self) -> Tuple[int, int]:
        w, h = self._session.size()
        return (w, h) if w and h else tuple(self._fallback.size())

    def position(self) -> Tuple[int, int]:
        if self._pos is None:
            w, h = self.size()
            return (w // 2, h // 2)
        return self._pos

    def _go(self, x: Any, y: Any) -> None:
        cx, cy = self.position()
        nx = cx if x is None else int(round(float(x)))
        ny = cy if y is None else int(round(float(y)))
        self._session.send(op="move", x=nx, y=ny)
        self._pos = (nx, ny)

    def moveTo(self, x: Any = None, y: Any = None, duration: float = 0.0, *_a: Any, **_k: Any) -> None:  # noqa: N802 - pyautogui's name
        if isinstance(x, (tuple, list)):
            x, y = x[0], x[1]
        steps = max(1, min(30, int(float(duration or 0) * 60)))
        sx, sy = self.position()
        tx = sx if x is None else float(x)
        ty = sy if y is None else float(y)
        for i in range(1, steps + 1):
            self._go(sx + (tx - sx) * i / steps, sy + (ty - sy) * i / steps)
            if steps > 1:
                self._sleep(float(duration) / steps)

    def moveRel(self, xOffset: Any = 0, yOffset: Any = 0, duration: float = 0.0, *_a: Any, **_k: Any) -> None:  # noqa: N802, N803
        x, y = self.position()
        self.moveTo(x + float(xOffset or 0), y + float(yOffset or 0), duration)

    move = moveRel

    def mouseDown(self, x: Any = None, y: Any = None, button: Any = "left", *_a: Any, **_k: Any) -> None:  # noqa: N802
        if x is not None or y is not None:
            self.moveTo(x, y)
        self._session.send(op="button", button=_button(button), down=True)

    def mouseUp(self, x: Any = None, y: Any = None, button: Any = "left", *_a: Any, **_k: Any) -> None:  # noqa: N802
        if x is not None or y is not None:
            self.moveTo(x, y)
        self._session.send(op="button", button=_button(button), down=False)

    def click(self, x: Any = None, y: Any = None, clicks: int = 1, interval: float = 0.0, button: Any = "left", duration: float = 0.0, *_a: Any, **_k: Any) -> None:
        if x is not None or y is not None:
            self.moveTo(x, y, duration)
            self._sleep(0.02)  # let the desktop place the pointer before the press
        name = _button(button)
        for i in range(max(0, int(clicks))):
            self._session.send(op="button", button=name, down=True)
            self._session.send(op="button", button=name, down=False)
            if i + 1 < int(clicks):
                self._sleep(max(0.05, float(interval or 0)))

    def doubleClick(self, x: Any = None, y: Any = None, interval: float = 0.0, button: Any = "left", *_a: Any, **_k: Any) -> None:  # noqa: N802
        self.click(x, y, 2, interval, button)

    def tripleClick(self, x: Any = None, y: Any = None, interval: float = 0.0, button: Any = "left", *_a: Any, **_k: Any) -> None:  # noqa: N802
        self.click(x, y, 3, interval, button)

    def rightClick(self, x: Any = None, y: Any = None, *_a: Any, **_k: Any) -> None:  # noqa: N802
        self.click(x, y, 1, 0.0, "right")

    def middleClick(self, x: Any = None, y: Any = None, *_a: Any, **_k: Any) -> None:  # noqa: N802
        self.click(x, y, 1, 0.0, "middle")

    def dragTo(self, x: Any = None, y: Any = None, duration: float = 0.0, *_a: Any, button: Any = "left", mouseDownUp: bool = True, **_k: Any) -> None:  # noqa: N802, N803
        if mouseDownUp:
            self.mouseDown(button=button)
        self.moveTo(x, y, max(0.2, float(duration or 0)))
        if mouseDownUp:
            self.mouseUp(button=button)

    def dragRel(self, xOffset: Any = 0, yOffset: Any = 0, duration: float = 0.0, *_a: Any, button: Any = "left", **_k: Any) -> None:  # noqa: N802, N803
        x, y = self.position()
        self.dragTo(x + float(xOffset or 0), y + float(yOffset or 0), duration, button=button)

    drag = dragRel

    def scroll(self, clicks: Any, x: Any = None, y: Any = None, *_a: Any, **_k: Any) -> None:
        if x is not None or y is not None:
            self.moveTo(x, y)
        self._session.send(op="scroll", dx=0, dy=int(clicks))

    vscroll = scroll

    def hscroll(self, clicks: Any, x: Any = None, y: Any = None, *_a: Any, **_k: Any) -> None:
        if x is not None or y is not None:
            self.moveTo(x, y)
        self._session.send(op="scroll", dx=int(clicks), dy=0)

    # -- keyboard --
    def _key(self, key: Any, down: bool) -> None:
        sym = keysym_for_key(key)
        if sym is None:
            raise ValueError(f"unknown key {key!r}")
        self._session.send(op="key", keysym=sym, down=down)

    def keyDown(self, key: Any, *_a: Any, **_k: Any) -> None:  # noqa: N802
        self._key(key, True)

    def keyUp(self, key: Any, *_a: Any, **_k: Any) -> None:  # noqa: N802
        self._key(key, False)

    def press(self, keys: Any, presses: int = 1, interval: float = 0.0, *_a: Any, **_k: Any) -> None:
        names: Sequence[Any] = [keys] if isinstance(keys, str) else list(keys)
        for i in range(max(0, int(presses))):
            for key in names:
                self._key(key, True)
                self._key(key, False)
            if interval and i + 1 < int(presses):
                self._sleep(float(interval))

    def hotkey(self, *keys: Any, interval: float = 0.0, **_k: Any) -> None:
        names: List[Any] = list(keys[0]) if len(keys) == 1 and isinstance(keys[0], (list, tuple)) else list(keys)
        held: List[Any] = []
        try:
            for key in names:
                self._key(key, True)
                held.append(key)
                if interval:
                    self._sleep(float(interval))
        finally:
            for key in reversed(held):
                try:
                    self._key(key, False)
                except Exception:  # noqa: BLE001 - keep releasing the rest
                    pass

    def write(self, message: Any, interval: float = 0.0, *_a: Any, **_k: Any) -> None:
        if not isinstance(message, str):
            self.press(list(_as_keys(message)), 1, interval)
            return
        for ch in message:
            sym = keysym_for_char(ch)
            self._session.send(op="key", keysym=sym, down=True)
            self._session.send(op="key", keysym=sym, down=False)
            if interval:
                self._sleep(float(interval))

    typewrite = write


def _button(button: Any) -> str:
    name = _BUTTONS.get(button.lower() if isinstance(button, str) else button)
    if name is None:
        raise ValueError(f"unknown mouse button {button!r}")
    return name


def _as_keys(message: Any) -> Iterable[Any]:
    return message if isinstance(message, (list, tuple)) else [message]

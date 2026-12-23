"""The screen hands on a Linux X11 session: xdotool for the pointer and keys, the X display for pictures,
AT-SPI for the window in front and the controls by name.

`hands.Hands` keeps every rule (stop, pauses, limits, the checks); on an X11 session it hands the few
things that touch the desktop to `X11Desk`, the same way it does to `linux_hands.LinuxDesk` on Wayland.
What differs from Wayland:

  - input    `xdotool` (XTEST) on the X display. No portal and no question from the desktop: an X11
             session lets every program of the user send input, so the approvals, the deny list and the
             checks in screen.py are the gate, as on Windows.
  - pictures the X display itself (Pillow's ImageGrab over XCB), or one of the X11 screenshot tools
             (ImageMagick `import`, `scrot`, `gnome-screenshot`) when Pillow was built without XCB.
  - pointer  X11 tells where the pointer is (`xdotool getmouselocation`), so "the user took the mouse"
             and the screen-corner stop work here (`reads_pointer`), unlike Wayland.
  - controls the read helper of linux_screen_helper.py with `--reads --act`: AT-SPI lists the controls of
             the window in front and runs a control's own action. Password fields are flagged in the list
             and refused for text, by the helper, exactly as on Wayland and as UI Automation does on Windows.

Never used on a Wayland session, not even through XWayland: there xdotool reaches X11 windows only, and a
step that did nothing would be reported as done (PY-01). `route()` says why not, in plain words.

Private windows: AT-SPI gives no window positions here either, so a picture with a private window open is
black as a whole (fail closed), the rule linux_hands.LinuxDesk.grab already follows.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import tempfile
from typing import Any, Callable

from jarvis_voice import desktop
from jarvis_voice.desktop import Screen
from jarvis_voice.linux_hands import DeskError, HelperLink, LinuxDesk, _VK_KEYSYM

RUN_TIMEOUT_S = 8.0
BUTTONS = {"left": "1", "middle": "2", "right": "3"}
WHEEL = {"up": "4", "down": "5", "left": "6", "right": "7"}

# X keysym values (linux_hands._VK_KEYSYM) -> the keysym names xdotool takes.
_KEYSYM_NAMES: dict[int, str] = {
    0xFFE3: "Control_L", 0xFFE4: "Control_R", 0xFFE1: "Shift_L", 0xFFE2: "Shift_R", 0xFFE9: "Alt_L", 0xFFEA: "Alt_R",
    0xFFEB: "Super_L", 0xFFEC: "Super_R", 0xFF0D: "Return", 0xFF1B: "Escape", 0xFF09: "Tab", 0x0020: "space",
    0xFF08: "BackSpace", 0xFFFF: "Delete", 0xFF63: "Insert", 0xFF50: "Home", 0xFF57: "End", 0xFF55: "Prior",
    0xFF56: "Next", 0xFF52: "Up", 0xFF54: "Down", 0xFF51: "Left", 0xFF53: "Right", 0xFFE5: "Caps_Lock",
    0xFF7F: "Num_Lock", 0xFF14: "Scroll_Lock", 0xFF61: "Print", 0xFF13: "Pause", 0xFF67: "Menu",
    0xFFAB: "KP_Add", 0xFFAD: "KP_Subtract", 0xFFAA: "KP_Multiply", 0xFFAF: "KP_Divide", 0xFFAE: "KP_Decimal",
    0x1008FF13: "XF86AudioRaiseVolume", 0x1008FF11: "XF86AudioLowerVolume", 0x1008FF12: "XF86AudioMute",
    0x1008FF14: "XF86AudioPlay", 0x1008FF17: "XF86AudioNext", 0x1008FF16: "XF86AudioPrev",
    0x003D: "equal", 0x002D: "minus", 0x002C: "comma", 0x002E: "period", 0x002F: "slash", 0x003B: "semicolon",
    0x0027: "apostrophe", 0x0060: "grave", 0x005C: "backslash", 0x005B: "bracketleft", 0x005D: "bracketright",
}
_KEYSYM_NAMES.update({0xFFBE + n - 1: f"F{n}" for n in range(1, 25)})
_KEYSYM_NAMES.update({0xFFB0 + n: f"KP_{n}" for n in range(10)})
_KEYSYM_NAMES.update({code: chr(code) for code in range(0x61, 0x7B)})   # a..z
_KEYSYM_NAMES.update({code: chr(code) for code in range(0x30, 0x3A)})   # 0..9


def key_name(code: int) -> str:
    """The xdotool key name for a Windows virtual-key code (hands.parse_keys gives those). Raises DeskError."""
    sym = _VK_KEYSYM.get(int(code))
    name = _KEYSYM_NAMES.get(sym) if sym is not None else None
    if not name:
        raise DeskError(f"That key cannot be pressed on this desktop (code {code}).")
    return name


def x11_session(env: dict[str, str]) -> bool:
    """An X11 session (not Wayland, not XWayland): XDG_SESSION_TYPE says x11, or says nothing and only DISPLAY is set."""
    declared = str(env.get("XDG_SESSION_TYPE", "")).lower()
    if declared == "wayland" or env.get("WAYLAND_DISPLAY"):
        return False
    return bool(env.get("DISPLAY")) and declared in ("x11", "")


def route(env: dict[str, str] | None = None, which: Callable[[str], str | None] | None = None) -> tuple[str, str]:
    """("x11", "") when the X11 desk can work here, else ("", why not). Checks the real backend: an X display
    named in DISPLAY and the xdotool tool on PATH, not the name of the distribution or desktop."""
    env = os.environ if env is None else env
    which = which or shutil.which
    if not x11_session(env):
        if env.get("DISPLAY") or env.get("WAYLAND_DISPLAY"):
            return "", "this desktop session is neither an X11 session nor a Wayland session the screen helper knows"
        return "", "no graphical session was found (no DISPLAY or WAYLAND_DISPLAY; start Jarvis from the desktop)"
    if not which("xdotool"):
        return "", "this X11 session needs the xdotool tool for screen control (package xdotool on Ubuntu and Arch)"
    return "x11", ""


def _run(args: list[str], timeout: float = RUN_TIMEOUT_S) -> subprocess.CompletedProcess:
    return subprocess.run(args, capture_output=True, text=True, timeout=timeout, check=False)  # noqa: S603 - fixed tools, no shell


_MONITOR = re.compile(r"^\s*\d+:\s+\S+\s+(\d+)/\d+x(\d+)/\d+\+(-?\d+)\+(-?\d+)")


def parse_monitors(text: str) -> list[tuple[int, int, int, int, bool]]:
    """`xrandr --listmonitors` -> (x, y, width, height, primary) per monitor. The primary carries `*`."""
    out: list[tuple[int, int, int, int, bool]] = []
    for line in str(text or "").splitlines():
        m = _MONITOR.match(line)
        if m:
            width, height, x, y = (int(v) for v in m.groups())
            out.append((x, y, width, height, "*" in line.split()[1]))
    return out


class X11Desk(LinuxDesk):
    """What `hands.Hands` needs from an X11 desktop. One helper link (AT-SPI reads and controls, no portal)."""

    positions = False      # AT-SPI rectangles are not trusted for clicks; a control is used through its own action
    reads_pointer = True   # X11 tells where the pointer is: the user-took-the-mouse halt and the corner stop work

    def __init__(self, reader: HelperLink | None = None, run: Callable[..., Any] | None = None,
                 which: Callable[[str], str | None] | None = None, grabber: Callable[[tuple[int, int, int, int]], Any] | None = None,
                 env: dict[str, str] | None = None) -> None:
        reader = reader or HelperLink(reads=True, act=True)
        super().__init__(link=reader, reader=reader)
        self._run = run or _run
        self._which = which or shutil.which
        self._env = os.environ if env is None else env
        self._grabber = grabber

    # ── tools ──────────────────────────────────────────────────────────────

    def _tool(self, name: str, *args: Any) -> str:
        path = self._which(name)
        if not path:
            raise DeskError(f"unavailable: the {name} tool is not installed, so this cannot be done on this X11 desktop.")
        try:
            got = self._run([path, *(str(a) for a in args)])
        except (OSError, subprocess.SubprocessError) as error:
            raise DeskError(f"{name} did not run ({error}).") from error
        if got.returncode != 0:
            detail = (got.stderr or got.stdout or "").strip().splitlines()
            raise DeskError(f"{name} refused it ({detail[-1][:160] if detail else f'exit {got.returncode}'}).")
        return got.stdout or ""

    def _xdo(self, *args: Any) -> str:
        return self._tool("xdotool", *args)

    # ── screens and pictures ───────────────────────────────────────────────

    def screens(self) -> list[Screen]:
        found: list[tuple[int, int, int, int, bool]] = []
        if self._which("xrandr"):
            try:
                found = parse_monitors(self._tool("xrandr", "--listmonitors"))
            except DeskError:
                found = []
        if not found:
            parts = self._xdo("getdisplaygeometry").split()
            if len(parts) < 2:
                raise DeskError("The size of the X display could not be read.")
            found = [(0, 0, int(parts[0]), int(parts[1]), True)]
        if not any(primary for *_rest, primary in found):
            found[0] = (*found[0][:4], True)
        return desktop.order(found)

    def _grab_image(self, area: tuple[int, int, int, int]) -> Any:
        if self._grabber is not None:
            return self._grabber(area)
        left, top, width, height = area
        try:
            from PIL import ImageGrab

            return ImageGrab.grab(bbox=(left, top, left + width, top + height), xdisplay=self._env.get("DISPLAY") or None).convert("RGB")
        except Exception as first:  # noqa: BLE001 - Pillow without XCB: an X11 screenshot tool instead
            return self._tool_grab(area, first)

    def _tool_grab(self, area: tuple[int, int, int, int], why: Exception) -> Any:
        from PIL import Image

        left, top, width, height = area
        folder = tempfile.mkdtemp(prefix="jarvis-x11-shot-")
        path = os.path.join(folder, "shot.png")
        try:
            if self._which("import"):
                self._tool("import", "-silent", "-window", "root", "-crop", f"{width}x{height}+{left}+{top}", "+repage", path)
                return Image.open(path).convert("RGB")
            if self._which("scrot"):
                self._tool("scrot", "--overwrite", path)
            elif self._which("gnome-screenshot"):
                self._tool("gnome-screenshot", "-f", path)
            else:
                raise DeskError(f"unavailable: no way to take a picture of this X11 screen (Pillow: {why}); install "
                                "ImageMagick (import), scrot or gnome-screenshot.")
            with Image.open(path) as whole:
                return whole.convert("RGB").crop((left, top, left + width, top + height))
        finally:
            shutil.rmtree(folder, ignore_errors=True)

    def grab(self, area: tuple[int, int, int, int]) -> tuple[Any, int]:
        """The desktop region at the X display's resolution, private windows blacked out (the whole picture when
        one is open: AT-SPI gives no window positions here)."""
        image = self._grab_image(tuple(int(v) for v in area))
        return image, desktop.cover(image, self.private_windows(), (0, 0))

    # ── input ──────────────────────────────────────────────────────────────

    def move(self, x: int, y: int) -> None:
        self._xdo("mousemove", int(x), int(y))
        self._pos = (int(x), int(y))

    def cursor(self) -> tuple[int, int]:
        """Where the pointer really is (X11 says so), so a move by the user is seen."""
        values: dict[str, int] = {}
        for line in self._xdo("getmouselocation", "--shell").splitlines():
            key, _sep, value = line.partition("=")
            if key in ("X", "Y"):
                try:
                    values[key] = int(value)
                except ValueError:
                    pass
        if "X" not in values or "Y" not in values:
            raise DeskError("Where the pointer is could not be read from the X display.")
        return values["X"], values["Y"]

    def button(self, name: str, down: bool) -> None:
        if name not in BUTTONS:
            raise DeskError(f"There is no {name} mouse button.")
        self._xdo("mousedown" if down else "mouseup", BUTTONS[name])

    def wheel(self, direction: str) -> None:
        self._xdo("click", WHEEL[direction])

    def key(self, code: int, down: bool) -> None:
        self._xdo("keydown" if down else "keyup", key_name(code))

    def char(self, ch: str) -> None:
        self._xdo("type", "--delay", "0", "--", ch)

    def close(self) -> None:
        self.link.close()

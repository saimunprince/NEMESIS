"""The screen hands on macOS: Quartz for pictures, pointer and keys; AppKit and Accessibility for windows and controls.

`hands.Hands` keeps every rule (stop, pauses, limits, the checks); on macOS it hands the few things that
touch the desktop to `MacDesk`, the same way it does to `linux_hands.LinuxDesk` on Linux:

  - screens   CGGetActiveDisplayList + CGDisplayBounds. Coordinates are macOS's global display points
              (the main display's top-left is (0, 0), y grows down, a display on the left has x < 0), the
              same space CGEvent posts to, so a place read off a picture is the place clicked. A grab is
              made at the displays' real pixel size (2x on a Retina display) and covers the asked region
              (PY-15: points for input, pixels for pictures, one scale per grab).
  - pictures  CGWindowListCreateImage, or `screencapture -x -R` when that gives nothing. Without the Screen
              Recording permission macOS returns the wallpaper and the menu bar only and no error, so the
              permission is read first (CGPreflightScreenCaptureAccess) and a grab without it is refused
              with PERMISSION_DENIED and the fix, never handed on as a picture of the screen.
  - input     CGEventPost of mouse, wheel and key events, every one tagged with input_watch.INPUT_TAG in
              kCGEventSourceUserData. Without the Accessibility permission macOS drops posted events
              without an error, so AXIsProcessTrusted is read before each input and a refusal is
              PERMISSION_DENIED, never "done".
  - pointer   macOS says where the pointer is (CGEventGetLocation), so "the user took the mouse" and the
              screen-corner stop work here (`reads_pointer`).
  - windows   CGWindowListCopyWindowInfo (front to back) and NSWorkspace.frontmostApplication. Window titles
              of other apps are only given with Screen Recording; app names always are.
  - controls  the Accessibility tree (AXUIElement) of the focused window of the app in front: role, name,
              place and enabled state. Password boxes (subrole AXSecureTextField) are flagged; text is never
              typed into one (screen.py refuses through `field_check`, as UI Automation does on Windows).
              Controls have trusted positions here (`positions`), so a control is clicked by its middle
              after every check the click by position goes through.
  - private   private windows (private browsing, password managers: desktop.is_private) are blacked out by
              their own rectangles; macOS gives every window's place, unlike Wayland.

Nothing here asks macOS for a permission or opens a prompt: only the Preflight / IsProcessTrusted readers are
called. The user grants a permission in System Settings > Privacy & Security; TCC is never bypassed.

pyobjc (pyobjc-framework-Quartz, -Cocoa, -ApplicationServices) is installed into the voice runtime on macOS only
(jarvis-voice/requirements.txt, `sys_platform == "darwin"`) and imported lazily here, so Windows and Linux never
import it. Tests give fake `Quartz`, `AppKit` and `ApplicationServices` modules (tests/test_mac_desk.py).
Never run on a Mac: predicted from Apple's documentation and pyobjc's bindings.
"""

from __future__ import annotations

import importlib
import importlib.util
import os
import shutil
import subprocess
import tempfile
import threading
import time
from typing import Any, Callable

from jarvis_voice import desktop, input_watch
from jarvis_voice.desktop import Screen
from jarvis_voice.linux_hands import DeskError

MODULES = ("Quartz", "AppKit", "ApplicationServices")
RUN_TIMEOUT_S = 8.0
MAX_DISPLAYS = 16
# Two presses of the same button closer than this (seconds, points) are one double click (macOS needs the
# click count on the event itself; the hands send presses one by one).
DOUBLE_CLICK_S = 0.5
DOUBLE_CLICK_PT = 4
# CGEventKeyboardSetUnicodeString takes at most this many UTF-16 units per event.
UNICODE_CHUNK = 20

PERMISSION_DENIED = "PERMISSION_DENIED"
DEPENDENCY_MISSING = "DEPENDENCY_MISSING"

ACCESSIBILITY_FIX = ("System Settings > Privacy & Security > Accessibility: switch on the app (when run from source, the "
                     "terminal or Electron that started it), then start it again")
SCREEN_FIX = ("System Settings > Privacy & Security > Screen & System Audio Recording: switch on the app (when run from "
              "source, the terminal or Electron that started it), then start it again")
NO_ACCESSIBILITY = ("permission denied: macOS has not given this app the Accessibility permission, so it cannot move the "
                    "pointer or press keys (macOS would drop them without saying so). Nothing was done. Tell the user: "
                    + ACCESSIBILITY_FIX + ".")
NO_SCREEN = ("permission denied: macOS has not given this app the Screen Recording permission, so a picture would show "
             "only the wallpaper and the menu bar. No picture was taken. Tell the user: " + SCREEN_FIX + ".")


class MacDeskError(DeskError):
    """A DeskError with one of the contract's codes (docs/PLATFORM_ARCHITECTURE.md 4.2)."""

    def __init__(self, message: str, code: str = "") -> None:
        super().__init__(message)
        self.code = code


# ── pyobjc, loaded only when used ──────────────────────────────────────────


def _find(name: str) -> bool:
    try:
        return importlib.util.find_spec(name) is not None
    except (ImportError, ValueError):
        return False


def pyobjc_missing(find: Callable[[str], bool] = _find) -> list[str]:
    """The pyobjc modules the hands need that cannot be imported here ([] = all there)."""
    return [name for name in MODULES if not find(name)]


class Api:
    """The few Quartz, AppKit and Accessibility calls the desk makes, as plain Python values.

    Modules are imported on first use (`load`), never at import time. `modules` lets a test give fakes."""

    def __init__(self, modules: dict[str, Any] | None = None) -> None:
        self._mods = dict(modules) if modules else None
        self._lock = threading.Lock()
        self._source: Any = None

    def load(self) -> tuple[Any, Any, Any]:
        with self._lock:
            if self._mods is None:
                try:
                    self._mods = {name: importlib.import_module(name) for name in MODULES}
                except Exception as error:  # noqa: BLE001 - not macOS, or pyobjc not installed
                    raise MacDeskError(f"unavailable: pyobjc is not installed in the voice runtime ({error}); run "
                                       "`pnpm engines:setup` on this Mac again", DEPENDENCY_MISSING) from error
            return self._mods["Quartz"], self._mods["AppKit"], self._mods["ApplicationServices"]

    # ── permissions: read only, never a prompt ──

    def accessibility_trusted(self) -> bool | None:
        try:
            _q, _k, ax = self.load()
            return bool(ax.AXIsProcessTrusted())
        except Exception:  # noqa: BLE001
            return None

    def screen_capture_allowed(self) -> bool | None:
        """CGPreflightScreenCaptureAccess (macOS 11+). None = cannot be read here."""
        try:
            q, _k, _a = self.load()
            check = getattr(q, "CGPreflightScreenCaptureAccess", None)
            return bool(check()) if callable(check) else None
        except Exception:  # noqa: BLE001
            return None

    def listen_allowed(self) -> bool | None:
        """CGPreflightListenEventAccess (Input Monitoring, macOS 10.15+). None = cannot be read here."""
        try:
            q, _k, _a = self.load()
            check = getattr(q, "CGPreflightListenEventAccess", None)
            return bool(check()) if callable(check) else None
        except Exception:  # noqa: BLE001
            return None

    # ── displays ──

    def displays(self) -> list[tuple[int, int, int, int, bool, float]]:
        """(left, top, width, height in points, main, pixels per point) per active display."""
        q, _k, _a = self.load()
        got = q.CGGetActiveDisplayList(MAX_DISPLAYS, None, None)
        err, ids = (got[0], got[1]) if isinstance(got, tuple) else (0, got)
        if err:
            raise MacDeskError(f"macOS did not list the displays (error {err}).")
        main = q.CGMainDisplayID()
        out = []
        for did in list(ids or [])[:MAX_DISPLAYS]:
            rect = q.CGDisplayBounds(did)
            width, height = float(rect.size.width), float(rect.size.height)
            scale = 1.0
            mode = q.CGDisplayCopyDisplayMode(did)
            if mode is not None and width > 0:
                pixels = float(q.CGDisplayModeGetPixelWidth(mode) or 0)
                scale = pixels / width if pixels > 0 else 1.0
            out.append((round(rect.origin.x), round(rect.origin.y), round(width), round(height), did == main, scale))
        return out

    # ── pictures ──

    def window_image(self, area: tuple[int, int, int, int]) -> Any:
        """CGWindowListCreateImage of the region (points) as a Pillow RGB image, or None when macOS gave none."""
        from PIL import Image

        q, _k, _a = self.load()
        left, top, width, height = area
        image = q.CGWindowListCreateImage(q.CGRectMake(left, top, width, height), q.kCGWindowListOptionOnScreenOnly,
                                          q.kCGNullWindowID, q.kCGWindowImageDefault)
        if image is None:
            return None
        w, h = int(q.CGImageGetWidth(image)), int(q.CGImageGetHeight(image))
        stride = int(q.CGImageGetBytesPerRow(image))
        data = bytes(q.CGDataProviderCopyData(q.CGImageGetDataProvider(image)))
        if w <= 0 or h <= 0 or len(data) < stride * h:
            return None
        # macOS's default window image: 32 bits per pixel, little-endian, alpha first (bytes B, G, R, A).
        return Image.frombuffer("RGBA", (w, h), data, "raw", "BGRA", stride, 1).convert("RGB")

    # ── windows ──

    def window_list(self) -> list[dict[str, Any]]:
        """On-screen windows front to back: number, pid, app, title ('' without Screen Recording), layer, bounds, alpha."""
        q, _k, _a = self.load()
        raw = q.CGWindowListCopyWindowInfo(q.kCGWindowListOptionOnScreenOnly | q.kCGWindowListExcludeDesktopElements,
                                           q.kCGNullWindowID) or []
        out = []
        for info in raw:
            bounds = info.get("kCGWindowBounds") or {}
            out.append({
                "number": int(info.get("kCGWindowNumber") or 0), "pid": int(info.get("kCGWindowOwnerPID") or 0),
                "app": str(info.get("kCGWindowOwnerName") or ""), "title": str(info.get("kCGWindowName") or ""),
                "layer": int(info.get("kCGWindowLayer") or 0), "alpha": float(info.get("kCGWindowAlpha", 1.0) or 0.0),
                "rect": (round(float(bounds.get("X", 0))), round(float(bounds.get("Y", 0))),
                         round(float(bounds.get("X", 0)) + float(bounds.get("Width", 0))),
                         round(float(bounds.get("Y", 0)) + float(bounds.get("Height", 0)))),
            })
        return out

    def frontmost(self) -> tuple[int, str]:
        """(pid, name) of the app in front; (0, '') when there is none."""
        _q, kit, _a = self.load()
        app = kit.NSWorkspace.sharedWorkspace().frontmostApplication()
        if app is None:
            return 0, ""
        return int(app.processIdentifier()), str(app.localizedName() or "")

    # ── input ──

    def _src(self) -> Any:
        q, _k, _a = self.load()
        if self._source is None:
            self._source = q.CGEventSourceCreate(q.kCGEventSourceStateHIDSystemState)
        return self._source

    def _post(self, event: Any, flags: int | None = None) -> None:
        q, _k, _a = self.load()
        if event is None:
            raise MacDeskError("macOS did not make the input event.")
        q.CGEventSetIntegerValueField(event, q.kCGEventSourceUserData, input_watch.INPUT_TAG)
        if flags is not None:
            q.CGEventSetFlags(event, flags)
        q.CGEventPost(q.kCGHIDEventTap, event)

    def mouse(self, kind: str, button: str, x: int, y: int, clicks: int = 1, flags: int = 0) -> None:
        """kind: move / down / up / drag; button: left / right / middle."""
        q, _k, _a = self.load()
        names = {
            ("move", "left"): "kCGEventMouseMoved", ("move", "right"): "kCGEventMouseMoved", ("move", "middle"): "kCGEventMouseMoved",
            ("down", "left"): "kCGEventLeftMouseDown", ("up", "left"): "kCGEventLeftMouseUp", ("drag", "left"): "kCGEventLeftMouseDragged",
            ("down", "right"): "kCGEventRightMouseDown", ("up", "right"): "kCGEventRightMouseUp", ("drag", "right"): "kCGEventRightMouseDragged",
            ("down", "middle"): "kCGEventOtherMouseDown", ("up", "middle"): "kCGEventOtherMouseUp", ("drag", "middle"): "kCGEventOtherMouseDragged",
        }
        buttons = {"left": "kCGMouseButtonLeft", "right": "kCGMouseButtonRight", "middle": "kCGMouseButtonCenter"}
        event = q.CGEventCreateMouseEvent(self._src(), getattr(q, names[(kind, button)]), (float(x), float(y)), getattr(q, buttons[button]))
        if kind in ("down", "up"):
            q.CGEventSetIntegerValueField(event, q.kCGMouseEventClickState, max(1, int(clicks)))
        self._post(event, flags)

    def scroll(self, dy: int, dx: int, flags: int = 0) -> None:
        q, _k, _a = self.load()
        self._post(q.CGEventCreateScrollWheelEvent(self._src(), q.kCGScrollEventUnitLine, 2, int(dy), int(dx)), flags)

    def key(self, keycode: int, down: bool, flags: int) -> None:
        q, _k, _a = self.load()
        self._post(q.CGEventCreateKeyboardEvent(self._src(), int(keycode), bool(down)), flags)

    def text(self, chunk: str) -> None:
        """Characters as one key down / up pair carrying the text itself (any language, no keyboard layout)."""
        q, _k, _a = self.load()
        units = len(chunk.encode("utf-16-le")) // 2
        for down in (True, False):
            event = q.CGEventCreateKeyboardEvent(self._src(), 0, down)
            q.CGEventKeyboardSetUnicodeString(event, units, chunk)
            self._post(event, 0)

    def pointer(self) -> tuple[int, int]:
        q, _k, _a = self.load()
        point = q.CGEventGetLocation(q.CGEventCreate(None))
        return round(point.x), round(point.y)

    # ── Accessibility ──

    def ax_attr(self, element: Any, name: str) -> Any:
        _q, _k, ax = self.load()
        got = ax.AXUIElementCopyAttributeValue(element, name, None)
        err, value = (got[0], got[1]) if isinstance(got, tuple) else (0, got)
        return None if err else value

    def ax_rect(self, element: Any) -> tuple[int, int, int, int] | None:
        _q, _k, ax = self.load()
        pos, size = self.ax_attr(element, "AXPosition"), self.ax_attr(element, "AXSize")
        if pos is None or size is None:
            return None
        okp, point = ax.AXValueGetValue(pos, ax.kAXValueCGPointType, None)
        oks, extent = ax.AXValueGetValue(size, ax.kAXValueCGSizeType, None)
        if not okp or not oks:
            return None
        return (round(point.x), round(point.y), round(point.x + extent.width), round(point.y + extent.height))

    def ax_focused(self) -> Any:
        _q, _k, ax = self.load()
        return self.ax_attr(ax.AXUIElementCreateSystemWide(), "AXFocusedUIElement")

    def ax_app(self, pid: int) -> Any:
        _q, _k, ax = self.load()
        return ax.AXUIElementCreateApplication(int(pid))

    def ax_pid(self, element: Any) -> int:
        _q, _k, ax = self.load()
        got = ax.AXUIElementGetPid(element, None)
        err, pid = (got[0], got[1]) if isinstance(got, tuple) else (0, got)
        return 0 if err else int(pid or 0)

    def ax_press(self, element: Any, action: str = "AXPress") -> bool:
        _q, _k, ax = self.load()
        return ax.AXUIElementPerformAction(element, action) == 0


# ── keys: Windows virtual-key codes (hands.parse_keys gives those) -> macOS key codes ──

_FLAG_SHIFT, _FLAG_CONTROL, _FLAG_OPTION, _FLAG_COMMAND = 0x20000, 0x40000, 0x80000, 0x100000
_MODIFIER_FLAGS = {0x10: _FLAG_SHIFT, 0xA0: _FLAG_SHIFT, 0xA1: _FLAG_SHIFT, 0x11: _FLAG_CONTROL, 0xA2: _FLAG_CONTROL,
                   0xA3: _FLAG_CONTROL, 0x12: _FLAG_OPTION, 0xA4: _FLAG_OPTION, 0xA5: _FLAG_OPTION, 0x5B: _FLAG_COMMAND,
                   0x5C: _FLAG_COMMAND}

_VK_MAC: dict[int, int] = {
    0x10: 0x38, 0xA0: 0x38, 0xA1: 0x3C, 0x11: 0x3B, 0xA2: 0x3B, 0xA3: 0x3E, 0x12: 0x3A, 0xA4: 0x3A, 0xA5: 0x3D,
    0x5B: 0x37, 0x5C: 0x36,                                   # Win / Super / Cmd -> Command
    0x0D: 0x24, 0x1B: 0x35, 0x09: 0x30, 0x20: 0x31, 0x08: 0x33, 0x2E: 0x75, 0x2D: 0x72,   # Insert -> Help
    0x24: 0x73, 0x23: 0x77, 0x21: 0x74, 0x22: 0x79, 0x26: 0x7E, 0x28: 0x7D, 0x25: 0x7B, 0x27: 0x7C,
    0x14: 0x39, 0x90: 0x47,                                   # Num Lock -> keypad Clear
    0x6B: 0x45, 0x6D: 0x4E, 0x6A: 0x43, 0x6F: 0x4B, 0x6E: 0x41,
    0xAF: 0x48, 0xAE: 0x49, 0xAD: 0x4A,
    0xBB: 0x18, 0xBD: 0x1B, 0xBC: 0x2B, 0xBE: 0x2F, 0xBF: 0x2C, 0xBA: 0x29, 0xDE: 0x27, 0xC0: 0x32, 0xDC: 0x2A,
    0xDB: 0x21, 0xDD: 0x1E,
}
_LETTERS = {"A": 0x00, "S": 0x01, "D": 0x02, "F": 0x03, "H": 0x04, "G": 0x05, "Z": 0x06, "X": 0x07, "C": 0x08, "V": 0x09,
            "B": 0x0B, "Q": 0x0C, "W": 0x0D, "E": 0x0E, "R": 0x0F, "Y": 0x10, "T": 0x11, "O": 0x1F, "U": 0x20, "I": 0x22,
            "P": 0x23, "L": 0x25, "J": 0x26, "K": 0x28, "N": 0x2D, "M": 0x2E}
_VK_MAC.update({ord(letter): code for letter, code in _LETTERS.items()})
_VK_MAC.update({0x30 + n: code for n, code in enumerate((0x1D, 0x12, 0x13, 0x14, 0x15, 0x17, 0x16, 0x1A, 0x1C, 0x19))})
_VK_MAC.update({0x60 + n: code for n, code in enumerate((0x52, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5B, 0x5C))})
_F_KEYS = (0x7A, 0x78, 0x63, 0x76, 0x60, 0x61, 0x62, 0x64, 0x65, 0x6D, 0x67, 0x6F, 0x69, 0x6B, 0x71, 0x6A, 0x40, 0x4F, 0x50, 0x5A)
_VK_MAC.update({0x70 + n: code for n, code in enumerate(_F_KEYS)})   # F1..F20 (macOS has no F21-F24)


def keycode_for_vk(code: int) -> int:
    try:
        return _VK_MAC[int(code)]
    except KeyError:
        raise MacDeskError(f"That key cannot be pressed on a Mac (code {code}); media keys, Print Screen, Pause and "
                           "Scroll Lock have no Mac key.") from None


# ── Accessibility roles -> the control kinds uia.py offers ──

_AX_ROLES = {
    "AXButton": "Button", "AXMenuButton": "SplitButton", "AXPopUpButton": "ComboBox", "AXComboBox": "ComboBox",
    "AXTextField": "Edit", "AXSecureTextField": "Edit", "AXSearchField": "Edit", "AXTextArea": "Document",
    "AXCheckBox": "CheckBox", "AXRadioButton": "RadioButton", "AXLink": "Hyperlink", "AXMenuItem": "MenuItem",
    "AXMenuBarItem": "MenuItem", "AXRow": "ListItem", "AXCell": "DataItem", "AXDisclosureTriangle": "Button",
    "AXTab": "TabItem",
}
_AX_SUBROLES = {"AXTabButton": "TabItem", "AXOutlineRow": "TreeItem", "AXSwitch": "CheckBox", "AXSecureTextField": "Edit",
                "AXSearchField": "Edit"}


def is_secure(role: Any, subrole: Any) -> bool:
    """A password box: Accessibility's secure text field, by role or subrole."""
    return str(role or "") == "AXSecureTextField" or str(subrole or "") == "AXSecureTextField"


def control_kind(role: Any, subrole: Any) -> str:
    return _AX_SUBROLES.get(str(subrole or "")) or _AX_ROLES.get(str(role or ""), "")


# ── the desk ───────────────────────────────────────────────────────────────


def _run(args: list[str], timeout: float = RUN_TIMEOUT_S) -> subprocess.CompletedProcess:
    return subprocess.run(args, capture_output=True, text=True, timeout=timeout, check=False)  # noqa: S603 - fixed tool, no shell


class MacDesk:
    """What `hands.Hands` needs from a Mac, and the desk (desk.py) of a Mac."""

    positions = True       # Accessibility gives every control's place in the same points the input uses
    reads_pointer = True   # macOS says where the pointer is: the user-took-the-mouse halt and the corner stop work

    def __init__(self, api: Api | None = None, run: Callable[..., Any] | None = None,
                 which: Callable[[str], str | None] | None = None, clock: Callable[[], float] = time.monotonic) -> None:
        self.api = api or Api()
        self._run = run or _run
        self._which = which or shutil.which
        self._clock = clock
        self._held: dict[int, int] = {}            # virtual key -> its modifier flag, while the hands hold it
        self._buttons: set[str] = set()            # buttons the hands hold down (a move is then a drag)
        self._pos: tuple[int, int] | None = None
        self._last_up: tuple[str, int, int, float, int] | None = None   # button, x, y, when, click count
        self._clicks = 1                           # the click count of the press now down

    # ── permissions ──

    def permissions(self) -> dict[str, bool | None]:
        """Read without a prompt: True / False, or None when macOS cannot tell here."""
        return {"accessibility": self.api.accessibility_trusted(), "screen_recording": self.api.screen_capture_allowed(),
                "input_monitoring": self.api.listen_allowed()}

    def _need_accessibility(self) -> None:
        if self.api.accessibility_trusted() is not True:
            raise MacDeskError(NO_ACCESSIBILITY, PERMISSION_DENIED)

    def capture_allowed(self) -> bool:
        """Is a picture of the screen more than the wallpaper? CGPreflightScreenCaptureAccess where macOS has it;
        else other apps' window titles (macOS hides them without the permission, the same TCC rule)."""
        allowed = self.api.screen_capture_allowed()
        if allowed is not None:
            return allowed
        own = os.getpid()
        others = [w for w in self.api.window_list() if w["pid"] != own and w["layer"] == 0]
        return not others or any(w["title"] for w in others)

    # ── screens and pictures ──

    def screens(self) -> list[Screen]:
        found = [(left, top, width, height, main) for left, top, width, height, main, _scale in self.api.displays()]
        if not found:
            raise MacDeskError("macOS listed no active display.", "DEVICE_UNAVAILABLE")
        if not any(main for *_rest, main in found):
            found[0] = (*found[0][:4], True)
        return desktop.order(found)

    def _screencapture(self, area: tuple[int, int, int, int]) -> Any:
        from PIL import Image

        tool = self._which("screencapture") or ("/usr/sbin/screencapture" if os.path.exists("/usr/sbin/screencapture") else "")
        if not tool:
            raise MacDeskError("No picture of the screen could be taken (CGWindowListCreateImage gave none and "
                               "screencapture was not found).")
        left, top, width, height = area
        folder = tempfile.mkdtemp(prefix="jarvis-mac-shot-")
        path = os.path.join(folder, "shot.png")
        try:
            got = self._run([tool, "-x", "-t", "png", f"-R{left},{top},{width},{height}", path])
            if getattr(got, "returncode", 1) != 0 or not os.path.exists(path):
                detail = (getattr(got, "stderr", "") or "").strip().splitlines()
                raise MacDeskError(f"screencapture did not take the picture ({detail[-1][:160] if detail else 'no file'}).")
            with Image.open(path) as shot:
                return shot.convert("RGB")
        finally:
            shutil.rmtree(folder, ignore_errors=True)

    def grab(self, area: tuple[int, int, int, int]) -> tuple[Any, int]:
        """The desktop region (points) at the displays' pixel size, private windows blacked out by their rectangles."""
        area = tuple(int(v) for v in area)
        if not self.capture_allowed():
            raise MacDeskError(NO_SCREEN, PERMISSION_DENIED)
        try:
            image = self.api.window_image(area)
        except MacDeskError:
            raise
        except Exception:  # noqa: BLE001 - CGWindowListCreateImage is deprecated on newer macOS: the tool instead
            image = None
        if image is None:
            image = self._screencapture(area)
        return image, self.cover(image, area)

    def cover(self, image: Any, area: tuple[int, int, int, int]) -> desktop.Hidden:
        """Black out the private windows on a picture of `area` (points) whose pixels may be finer than points."""
        private = self.private_windows()
        if private.unplaced:
            return desktop.cover(image, private, (0, 0))
        left, top, width, height = area
        sx, sy = image.width / max(width, 1), image.height / max(height, 1)
        rects = [(round((l - left) * sx), round((t - top) * sy), round((r - left) * sx), round((b - top) * sy))
                 for l, t, r, b in private.rects]
        return desktop.Hidden(desktop.blank(image, rects, (0, 0)))

    # ── input ──

    def _flags(self) -> int:
        out = 0
        for flag in self._held.values():
            out |= flag
        return out

    def move(self, x: int, y: int) -> None:
        self._need_accessibility()
        pressed = next((b for b in ("left", "right", "middle") if b in self._buttons), None)
        self.api.mouse("drag" if pressed else "move", pressed or "left", int(x), int(y), flags=self._flags())
        self._pos = (int(x), int(y))

    def cursor(self) -> tuple[int, int]:
        """Where the pointer really is (macOS says so), so a move by the user is seen."""
        return self.api.pointer()

    def button(self, name: str, down: bool) -> None:
        if name not in ("left", "right", "middle"):
            raise MacDeskError(f"There is no {name} mouse button.")
        self._need_accessibility()
        x, y = self._pos if self._pos is not None else self.cursor()
        now = self._clock()
        if down:
            clicks = 1
            if self._last_up is not None:
                b, lx, ly, at, count = self._last_up
                if b == name and now - at <= DOUBLE_CLICK_S and abs(lx - x) <= DOUBLE_CLICK_PT and abs(ly - y) <= DOUBLE_CLICK_PT:
                    clicks = min(count + 1, 3)
            self._clicks = clicks
        else:
            clicks = self._clicks
        self.api.mouse("down" if down else "up", name, x, y, clicks, self._flags())
        if down:
            self._buttons.add(name)
        else:
            self._buttons.discard(name)
            self._last_up = (name, x, y, now, clicks)

    def wheel(self, direction: str) -> None:
        self._need_accessibility()
        dy, dx = {"up": (1, 0), "down": (-1, 0), "left": (0, 1), "right": (0, -1)}[direction]
        self.api.scroll(dy, dx, self._flags())

    def key(self, code: int, down: bool) -> None:
        keycode = keycode_for_vk(code)
        self._need_accessibility()
        flag = _MODIFIER_FLAGS.get(int(code))
        if flag is not None:
            if down:
                self._held[int(code)] = flag
            else:
                self._held.pop(int(code), None)
        self.api.key(keycode, down, self._flags())

    def char(self, ch: str) -> None:
        self._need_accessibility()
        if ch in ("\n", "\t"):
            code = 0x24 if ch == "\n" else 0x30
            self.api.key(code, True, 0)
            self.api.key(code, False, 0)
            return
        self.api.text(ch)

    def insert(self, text: str) -> None:
        """Characters with no ASCII key (Bangla, emoji...): sent as Unicode text, a few at a time."""
        self._need_accessibility()
        units: list[str] = []
        size = 0
        for ch in text:
            width = len(ch.encode("utf-16-le")) // 2
            if size + width > UNICODE_CHUNK:
                self.api.text("".join(units))
                units, size = [], 0
            units.append(ch)
            size += width
        if units:
            self.api.text("".join(units))

    # ── the desk (desk.py): the window in front, focus, open windows ──

    def _windows(self) -> list[dict[str, Any]]:
        try:
            return [w for w in self.api.window_list() if w["layer"] == 0 and w["alpha"] > 0]
        except MacDeskError:
            raise
        except Exception as error:  # noqa: BLE001
            raise MacDeskError(f"The window list could not be read ({error}).") from error

    def front_window(self) -> Any:
        """action_checks.WindowInfo of the front window of the app in front, or None."""
        from jarvis_voice import action_checks

        try:
            pid, name = self.api.frontmost()
            windows = self._windows()
        except Exception:  # noqa: BLE001 - unknown, never an error
            return None
        if not pid:
            return None
        win = next((w for w in windows if w["pid"] == pid), None)
        if win is None:
            return action_checks.WindowInfo(hwnd=pid, title="", exe=name, pid=pid)
        return action_checks.WindowInfo(hwnd=win["number"] or pid, title=win["title"], exe=win["app"] or name, pid=pid)

    def focused(self, timeout_s: float = 0.5) -> Any:  # noqa: ARG002 - Accessibility reads are short
        """desk.Focused of the focused control (kind, name, box in points, password flag), or None (unknown)."""
        from jarvis_voice import desk, uia

        if self.api.accessibility_trusted() is not True:
            return None
        try:
            element = self.api.ax_focused()
            if element is None:
                return None
            role, subrole = self.api.ax_attr(element, "AXRole"), self.api.ax_attr(element, "AXSubrole")
            name = next((str(v) for v in (self.api.ax_attr(element, a) for a in ("AXTitle", "AXDescription", "AXPlaceholderValue")) if v), "")
            rect = self.api.ax_rect(element)
        except Exception:  # noqa: BLE001
            return None
        return desk.Focused(control_kind(role, subrole) or str(role or ""), uia.clean(name, 80), rect, is_secure(role, subrole))

    def focused_password(self, timeout_s: float = 0.5) -> bool | None:
        got = self.focused(timeout_s)
        return None if got is None else bool(got.password)

    def field_check(self, timeout_s: float = 0.5) -> Any:
        """The typing checks' view of the focused box (screen.py `_secret_box`): password by subrole, a box named for a
        PIN or code, or `failed` when it cannot be read (no Accessibility permission): that box is not typed into."""
        from jarvis_voice import action_checks

        got = self.focused(timeout_s)
        if got is None:
            return action_checks.FieldCheck(failed=True)
        return action_checks.FieldCheck(password=bool(got.password), credential=action_checks.credential_name(got.name))

    def open_windows(self) -> list[Any]:
        """desk.OpenWindow for every on-screen app window, with its rectangle in points. [] when unreadable."""
        from jarvis_voice import desk

        try:
            front_pid, _name = self.api.frontmost()
            windows = self._windows()
        except Exception:  # noqa: BLE001
            return []
        out, front_seen = [], False
        for w in windows:
            front = not front_seen and w["pid"] == front_pid
            front_seen = front_seen or front
            out.append(desk.OpenWindow(handle=w["number"], title=w["title"], app=w["app"], pid=w["pid"], rect=w["rect"],
                                       front=front, minimised=False, shown=True))
        return out

    def private_windows(self) -> Any:
        """desk.PrivateWindows by rectangle. Unreadable list: nothing known (as on Windows)."""
        from jarvis_voice import desk

        return desk.private_of(self.open_windows())

    def close(self) -> None:
        self._held.clear()
        self._buttons.clear()


class MacFinder:
    """uia.Finder for a Mac: the Accessibility tree of the focused window of the app in front."""

    positions = True

    def __init__(self, desk: MacDesk, max_nodes: int | None = None, max_depth: int | None = None) -> None:
        from jarvis_voice import uia

        self._desk = desk
        self._max_nodes = max_nodes or uia.MAX_NODES_VISITED
        self._max_depth = max_depth or uia.MAX_DEPTH
        self._pid = 0

    def snapshot(self) -> Any:
        from jarvis_voice import uia

        api = self._desk.api
        if api.accessibility_trusted() is not True:
            return uia.Snapshot(error="macOS has not given this app the Accessibility permission, so the controls cannot be "
                                      f"read ({ACCESSIBILITY_FIX}). Work by position from a screenshot instead.")
        front = self._desk.front_window()
        if front is None or not front.pid:
            return uia.Snapshot(error="No app is in front.")
        if desktop.is_private(front.title, front.exe):
            return uia.Snapshot(window_title=front.title, window_exe=front.exe, error=uia.PRIVATE)
        try:
            root = api.ax_attr(api.ax_app(front.pid), "AXFocusedWindow")
        except Exception as error:  # noqa: BLE001 - never an exception: the brain works by position instead
            return uia.Snapshot(error=f"The controls could not be read ({error}).")
        if root is None:
            return uia.Snapshot(window_title=front.title, window_exe=front.exe, error="The app in front shows no window to Accessibility.")
        title = str(api.ax_attr(root, "AXTitle") or front.title or "")
        if desktop.is_private(title, front.exe):
            return uia.Snapshot(window_title=title, window_exe=front.exe, error=uia.PRIVATE)
        self._pid = front.pid
        elements, cut = self._walk(root, uia.MAX_ELEMENTS)
        note = None if elements else ("This app shows no controls to Accessibility (some Electron apps and games do not); "
                                      "work by position from a screenshot instead.")
        return uia.Snapshot(window_title=title, window_exe=front.exe, window=int(front.hwnd or front.pid), elements=elements,
                            truncated=cut, error=note)

    def _walk(self, root: Any, limit: int) -> tuple[list[Any], bool]:
        from jarvis_voice import uia

        api = self._desk.api
        out: list[Any] = []
        queue: list[tuple[Any, int]] = [(root, 0)]
        visited = 0
        while queue:
            node, depth = queue.pop(0)
            visited += 1
            if visited > self._max_nodes:
                return out, True
            role, subrole = api.ax_attr(node, "AXRole"), api.ax_attr(node, "AXSubrole")
            kind = control_kind(role, subrole)
            if kind in uia.ACTIONABLE_ROLES:
                rect = api.ax_rect(node)
                if rect is not None and rect[2] > rect[0] and rect[3] > rect[1]:
                    name = next((v for v in (api.ax_attr(node, a) for a in ("AXTitle", "AXDescription", "AXPlaceholderValue", "AXHelp")) if v), "")
                    enabled = api.ax_attr(node, "AXEnabled")
                    out.append(uia.Element(role=kind, name=uia.clean(name, 200), automation_id=str(api.ax_attr(node, "AXIdentifier") or ""),
                                           enabled=enabled is not False, rect=rect, is_password=is_secure(role, subrole)))
                    if len(out) >= limit:
                        return out, True
            if depth < self._max_depth:
                queue.extend((child, depth + 1) for child in list(api.ax_attr(node, "AXChildren") or []))
        return out, False

    def reachable(self, snap: Any, el: Any) -> bool:
        """The control's middle is still in the app in front, and no other app's window covers it there."""
        if not snap.window or not self._pid:
            return False
        try:
            pid, _name = self._desk.api.frontmost()
            if pid != self._pid:
                return False
            x, y = el.center()
            for w in self._desk._windows():  # noqa: SLF001 - same module: front to back
                left, top, right, bottom = w["rect"]
                if left <= x < right and top <= y < bottom:
                    return w["pid"] == self._pid
        except Exception:  # noqa: BLE001
            return False
        return False

    def private_rects(self) -> list[tuple[int, int, int, int]]:
        try:
            return list(self._desk.private_windows().rects)
        except Exception:  # noqa: BLE001
            return []


# ── the route: does this machine give the hands a Mac desk? ────────────────


def route(environ: dict[str, str] | None = None, find: Callable[[str], bool] = _find,
          on_mac: Callable[[], bool] | None = None) -> tuple[str, str]:
    """("macos", "") when the Quartz desk can work here (pyobjc importable), ("", why not) on a Mac without it,
    ("", "") elsewhere. Permissions are not part of the route: each action reads them and refuses with the fix."""
    env = os.environ if environ is None else environ
    if str(env.get("JARVIS_SCREEN_HANDS", "")).lower() == "off":
        return "", "screen control is switched off for this run"
    if on_mac is None:
        from jarvis_voice import hostos

        on_mac = hostos.on_mac
    if not on_mac():
        return "", ""
    missing = pyobjc_missing(find)
    if missing:
        return "", (f"the voice runtime has no pyobjc ({', '.join(missing)} cannot be imported); run `pnpm engines:setup` "
                    "on this Mac again")
    return "macos", ""

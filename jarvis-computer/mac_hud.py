"""The computer-control HUD on macOS: the Mac side of overlay_hud.py.

Runs on the computer runtime's Python (uv's CPython, which carries Tk), started by the app
(electron/services/computer-overlay.js, launch picked by electron/platform/hud.js). It speaks the same line
protocol as overlay_hud.py and linux_hud.py and reuses linux_hud's core and Tk view unchanged (HudCore, TkView),
so the app's state, marks and walkthrough logic are the same on every system. What is Mac-only lives here:

  - Esc-to-stop (MacEscWatch): a LISTEN-ONLY Quartz event tap on key-down while a task runs or a walkthrough
    ring shows. It never blocks, changes or swallows a key: the Esc also reaches the app in front. A key posted
    by a program (the screen hands tag theirs with INPUT_TAG, and every posted event names its process) is not
    the user's Esc and never stops the task. macOS lets a program listen to the keyboard only with the Input
    Monitoring permission: it is read first (CGPreflightListenEventAccess, no prompt) and without it there is
    no Esc watch; the pill then says "Control+Option+Esc to stop" (the app's global emergency shortcut, which
    needs no permission), and voice, the app's window and moving the mouse still stop the hands.
  - The windows are made a Mac accessory (no Dock icon, never the active app, so the HUD never takes the
    keyboard from the app the hands type into), float above other windows on every Space, and are marked
    NSWindowSharingNone so screen pictures leave them out. Apple documents that for captures by other
    processes; whether every capture route of every macOS version honours it (ScreenCaptureKit on macOS 15
    and newer is reported not to) is not known: never run on a Mac.
  - The pill and the ring ignore the mouse (setIgnoresMouseEvents): a click there reaches the app under them.
    The "show me how" card takes clicks (its Next / Done buttons).

pyobjc (Quartz, AppKit) is installed into the computer runtime on macOS only (jarvis-computer/requirements.txt,
`sys_platform == "darwin"`) and imported lazily: without it the HUD still draws, with no Esc watch and no
window tuning, and says so in its ready line. Free drawing and the recording sign are not drawn (as on Linux).
"""

from __future__ import annotations

import os
import queue
import sys
import threading
from typing import Any, Callable, Optional, Tuple

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import linux_hud  # noqa: E402 - the shared core and Tk view (no Linux-only imports at load time)
from linux_hud import HudCore, TkView, emit  # noqa: E402

# dwExtraInfo / kCGEventSourceUserData of every input the screen hands send (jarvis_voice/input_watch.py).
INPUT_TAG = 0x4A52564E
KEY_ESCAPE = 53                     # kVK_Escape
_MODIFIER_MASK = 0x20000 | 0x40000 | 0x80000 | 0x100000   # Shift, Control, Option, Command
STOP_HINT = "Control+Option+Esc to stop"
HUD_TITLES = {"pill": "hud-pill", "ring": "hud-ring", "card": "hud-card"}


def load_quartz() -> Tuple[Any, str]:
    """(Quartz module, '') or (None, why not)."""
    try:
        import Quartz  # noqa: PLC0415 - macOS only, optional
        return Quartz, ""
    except Exception as err:  # noqa: BLE001
        return None, f"pyobjc Quartz is not installed in the computer runtime ({str(err)[:120]})"


class EscFilter:
    """Is this key-down the user's own lone Esc? Pure, so it is tested without a Mac."""

    @staticmethod
    def users_esc(keycode: int, flags: int, user_data: int, source_pid: int) -> bool:
        if int(keycode) != KEY_ESCAPE or int(flags) & _MODIFIER_MASK:
            return False
        if int(user_data) == INPUT_TAG:
            return False      # the screen hands' own Esc
        return int(source_pid) == 0   # posted by a program (any pid): not a key the user pressed


class MacEscWatch:
    """A listen-only CGEventTap on its own thread while armed. Never raises; `why` says why it is not armed."""

    def __init__(self, on_esc: Callable[[], None], quartz: Any = None, thread: Callable[..., Any] = threading.Thread) -> None:
        self.on_esc = on_esc
        self._q = quartz
        self._thread = thread
        self._loop: Any = None
        self._tap: Any = None
        self.why = ""
        self.armed = False

    def available(self) -> Tuple[bool, str]:
        q = self._q
        if q is None:
            q, why = load_quartz()
            if q is None:
                return False, why
            self._q = q
        check = getattr(q, "CGPreflightListenEventAccess", None)
        if not callable(check):
            return False, "this macOS cannot say whether the Input Monitoring permission is given"
        if not check():
            return False, ("macOS has not given the Input Monitoring permission (System Settings > Privacy & Security > "
                           "Input Monitoring), so Esc cannot be watched")
        return True, ""

    def _callback(self, _proxy: Any, kind: Any, event: Any, _refcon: Any) -> Any:
        q = self._q
        try:
            if kind in (getattr(q, "kCGEventTapDisabledByTimeout", -1), getattr(q, "kCGEventTapDisabledByUserInput", -2)):
                if self._tap is not None:
                    q.CGEventTapEnable(self._tap, True)   # macOS turned a slow tap off: on again
                return event
            if kind == q.kCGEventKeyDown and EscFilter.users_esc(
                    q.CGEventGetIntegerValueField(event, q.kCGKeyboardEventKeycode), q.CGEventGetFlags(event),
                    q.CGEventGetIntegerValueField(event, q.kCGEventSourceUserData),
                    q.CGEventGetIntegerValueField(event, q.kCGEventSourceUnixProcessID)):
                self.on_esc()
        except Exception:  # noqa: BLE001 - a tap callback must never raise
            pass
        return event   # listen-only: the key goes on unchanged

    def arm(self) -> bool:
        if self.armed:
            return True
        ok, why = self.available()
        if not ok:
            self.why = why
            return False
        q = self._q
        ready = threading.Event()

        def run() -> None:
            try:
                tap = q.CGEventTapCreate(q.kCGSessionEventTap, q.kCGHeadInsertEventTap, q.kCGEventTapOptionListenOnly,
                                         q.CGEventMaskBit(q.kCGEventKeyDown), self._callback, None)
                if tap is None:
                    self.why = "macOS refused the keyboard watch (Input Monitoring)"
                    return
                source = q.CFMachPortCreateRunLoopSource(None, tap, 0)
                loop = q.CFRunLoopGetCurrent()
                q.CFRunLoopAddSource(loop, source, q.kCFRunLoopCommonModes)
                q.CGEventTapEnable(tap, True)
                self._tap, self._loop, self.armed = tap, loop, True
            finally:
                ready.set()
            q.CFRunLoopRun()
            self.armed = False

        self._thread(target=run, name="mac-esc-watch", daemon=True).start()
        ready.wait(1.0)
        return self.armed

    def disarm(self) -> None:
        loop, tap, self._loop, self._tap = self._loop, self._tap, None, None
        self.armed = False
        q = self._q
        try:
            if tap is not None:
                q.CGEventTapEnable(tap, False)
            if loop is not None:
                q.CFRunLoopStop(loop)
        except Exception:  # noqa: BLE001
            pass


def tune_windows(appkit: Any) -> int:
    """Every HUD window: out of screen pictures, above other windows on every Space; the pill and the ring take no
    clicks. Returns how many windows were tuned. Windows are found by the titles MacTkView gives them."""
    if appkit is None:
        return 0
    tuned = 0
    try:
        for window in list(appkit.NSApplication.sharedApplication().windows() or []):
            title = str(window.title() or "")
            if title not in HUD_TITLES.values():
                continue
            window.setSharingType_(appkit.NSWindowSharingNone)
            window.setLevel_(appkit.NSStatusWindowLevel)
            window.setCollectionBehavior_(appkit.NSWindowCollectionBehaviorCanJoinAllSpaces
                                          | appkit.NSWindowCollectionBehaviorFullScreenAuxiliary)
            window.setIgnoresMouseEvents_(title != HUD_TITLES["card"])
            tuned += 1
    except Exception:  # noqa: BLE001 - tuning is a courtesy; the HUD still draws
        return tuned
    return tuned


class MacTkView(TkView):
    """linux_hud's view with titled windows (so tune_windows finds them) and the Mac tuning after each show."""

    def __init__(self, tk: Any, root: Any, q: "queue.Queue[Any]", appkit: Any = None) -> None:
        self._appkit = appkit
        self._titles = iter(("pill", *["ring"] * 4, "card"))
        super().__init__(tk, root, q)
        self.tuned = tune_windows(appkit)

    def _window(self, w: int, h: int, x: int, y: int, alpha: float = 0.92) -> Any:
        win = super()._window(w, h, x, y, alpha)
        try:
            win.title(HUD_TITLES[next(self._titles)])
        except Exception:  # noqa: BLE001
            pass
        return win

    def _retune(self) -> None:
        if self._appkit is not None:
            tune_windows(self._appkit)

    def pill(self, head: str, detail: str, status: str) -> None:
        super().pill(head, detail, status)
        self._retune()

    def ring(self, x: int, y: int, kind: str, *size: int) -> None:
        super().ring(x, y, kind, *size)
        self._retune()

    def card(self, title: str, text: str, buttons: Optional[list]) -> None:
        super().card(title, text, buttons)
        self._retune()


def load_appkit() -> Any:
    try:
        import AppKit  # noqa: PLC0415 - macOS only, optional
        return AppKit
    except Exception:  # noqa: BLE001
        return None


def main() -> int:
    try:
        import tkinter as tk
    except Exception as err:  # noqa: BLE001
        emit("unavailable", reason=f"Tk is not in the computer runtime's Python: {err}")
        return 3
    appkit = load_appkit()
    if appkit is not None:
        try:
            # An accessory app: no Dock icon and never made the active app, so the HUD never takes the keyboard.
            appkit.NSApplication.sharedApplication().setActivationPolicy_(appkit.NSApplicationActivationPolicyAccessory)
        except Exception:  # noqa: BLE001
            pass
    try:
        root = tk.Tk()
    except Exception as err:  # noqa: BLE001 - no window server (an SSH session)
        emit("unavailable", reason=f"no window server for the HUD window ({str(err)[:160]})")
        return 3
    root.withdraw()
    q: "queue.Queue[Any]" = queue.Queue()
    view = MacTkView(tk, root, q, appkit)
    watch = MacEscWatch(lambda: q.put({"cmd": "esc_key"}))
    ok, why = watch.available()
    core = HudCore(view, watch, esc_ok=ok)
    if not ok:
        core.stop_hint = STOP_HINT
    threading.Thread(target=linux_hud._reader, args=(q,), name="hud-stdin", daemon=True).start()  # noqa: SLF001
    emit("ready", screen={"width": view.sw, "height": view.sh}, screens=1, pid=os.getpid(), esc=ok, esc_why=why,
         backend="tk-macos", excluded_from_capture=bool(view.tuned), window_tuning=appkit is not None)

    def pump() -> None:
        while True:
            try:
                msg = q.get_nowait()
            except queue.Empty:
                break
            if msg is None:
                core.running = False
                break
            try:
                core.apply(msg)
            except Exception as err:  # noqa: BLE001 - one bad message never ends the HUD
                emit("error", message=str(err)[:200])
        if not core.running:
            watch.disarm()
            root.destroy()
            return
        root.after(30, pump)

    root.after(30, pump)
    root.mainloop()
    return 0


if __name__ == "__main__":
    sys.exit(main())

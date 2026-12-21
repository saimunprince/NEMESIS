"""Teach by showing (R6): the Windows side of a recording. Run by the app as its own process.

    python teach_watch.py          (jarvis-voice/teach_watch.py; the app starts it, never the brain)

stdin   "stop" (or the pipe closing: the app went away) ends the recording.
stdout  JSON lines:
          {"event":"ready"}                              the hooks are in; inputs are noted from now
          {"event":"count","steps":n}                    the number of steps so far (for the app's timer line)
          {"event":"done","steps":[...],"notes":{...}}   the recording (steps.py), once, at the end
          {"event":"fatal","code":"...","message":"..."} nothing could be recorded

Passive, read-only hooks. The low-level mouse and keyboard hooks (WH_MOUSE_LL, WH_KEYBOARD_LL) only
LOOK: the callback copies a few numbers into a queue and always passes the input on
(CallNextHookEx), never swallowing, changing, delaying or sending one (`passive_proc`, tested).
Injected input (software, including the assistant's own hands during a replay) is ignored: only the
user's real keyboard and mouse are noted. Everything slow (UI Automation, the keyboard layout)
happens on a separate worker thread, after the fact.

Per input, the worker reads, with the desktop agent's own pieces:
  - the window: under the pointer for a click, the window in front for a key; its program and
    title (desktop._exe_of), and whether it is private (desktop.is_private) or one of the app's own
    windows (its process is the app's: JARVIS_TEACH_APP_PID). Private and own windows are skipped.
  - the control: UI Automation's element at the click point (walked up to a control worth naming,
    uia.ACTIONABLE_ROLES), or the focused element for a key. Only names and roles, never a value.
  - for a key that types: whether the focused control is a password box, read through the desk
    (desk.py, `focused_place`) in the same read as its name (the screen hands' desk). The box read
    is trusted for that key only when it is sure to be the box the key went to (`read_too_late`):
      - the reads FINISHED (timed after them, not before) within STALE_MS of the key press, and
      - no later key or click (a modifier alone does not count) was pressed before they finished:
        Tab, Enter or a click can move the focus away from a password box before the read lands.
    Otherwise its character is not kept (steps.py `stale`: counted in `dropped`, never written).
    Why the second rule is enough: a hook sees an input BEFORE the app does, so a later input that
    moved the focus by the time of the read was already noted (and queued) when the read ran.
  - the character a key gives, from the window's own keyboard layout (ToUnicodeEx with the flag
    that leaves the keyboard's state alone, so dead keys in the user's app keep working).
    Input methods that compose text (IME) are not seen as characters: those keys are left out.

Limits (first values, not measured): STALE_MS, the time-box of each UI Automation read
(READ_TIMEOUT_S), and the recording's own cap MAX_SECONDS (the app stops it sooner).
"""

from __future__ import annotations

import ctypes
import json
import os
import queue
import sys
import threading
import time
from typing import Any, Callable

from jarvis_voice import hostos
from jarvis_voice.teach import steps as steps_mod

IS_WINDOWS = hostos.on_windows()

STALE_MS = 250           # a key whose box read FINISHED later than this after it was pressed: its character is not kept
READ_TIMEOUT_S = 0.6     # one UI Automation read
MAX_SECONDS = 15 * 60    # a recording never runs longer than this, whatever the app says
PARENT_UP = 6            # levels walked up from the element under the pointer to a named control

WH_KEYBOARD_LL, WH_MOUSE_LL = 13, 14
HC_ACTION = 0
WM_QUIT = 0x0012
WM_KEYDOWN, WM_KEYUP, WM_SYSKEYDOWN, WM_SYSKEYUP = 0x0100, 0x0101, 0x0104, 0x0105
WM_LBUTTONDOWN, WM_RBUTTONDOWN, WM_MBUTTONDOWN = 0x0201, 0x0204, 0x0207
BUTTON_OF = {WM_LBUTTONDOWN: "left", WM_RBUTTONDOWN: "right", WM_MBUTTONDOWN: "middle"}
LLKHF_INJECTED = 0x10
LLMHF_INJECTED, LLMHF_LOWER_IL_INJECTED = 0x01, 0x02
PM_NOREMOVE = 0x0000

_A_ELEMENT_FROM_POINT = 7         # IUIAutomation::ElementFromPoint
_W_PARENT = 3                     # IUIAutomationTreeWalker::GetParentElement
_TOUNICODE_KEEP_STATE = 0x4       # ToUnicodeEx: do not change the keyboard state (Windows 10 1607+)


# ── The hook callbacks (passive) ────────────────────────────────────────────


class HookFeed:
    """What the hooks do with one input: note it in the queue. Fast, no I/O, never raises."""

    def __init__(self, put: Callable[[tuple], None], clock: Callable[[], float] = time.perf_counter, caps: bool = False) -> None:
        self._put = put
        self._clock = clock
        self.mods = steps_mod.Mods(caps)

    def keyboard(self, w_param: int, vk: int, scan: int, flags: int) -> None:
        if flags & LLKHF_INJECTED:
            return
        down = w_param in (WM_KEYDOWN, WM_SYSKEYDOWN)
        if not down and w_param not in (WM_KEYUP, WM_SYSKEYUP):
            return
        before = self.mods.snapshot()
        self.mods.feed(vk, down)
        if down:
            self._put(("key", self._clock(), int(vk), int(scan), before, self.mods.caps))

    def mouse(self, w_param: int, x: int, y: int, flags: int) -> None:
        if flags & (LLMHF_INJECTED | LLMHF_LOWER_IL_INJECTED):
            return
        button = BUTTON_OF.get(w_param)
        if button:
            self._put(("click", self._clock(), button, int(x), int(y)))


def passive_proc(note: Callable[[int, int], None], call_next: Callable[[Any, int, int, int], int]) -> Callable[[int, int, int], int]:
    """A hook callback that only looks: it notes the input and ALWAYS returns what the next hook
    returns (the input goes on unchanged). An error while noting is swallowed, never the input."""

    def proc(n_code: int, w_param: int, l_param: int) -> int:
        if n_code == HC_ACTION:
            try:
                note(w_param, l_param)
            except Exception:  # noqa: BLE001 — an error here must never touch the input
                pass
        return call_next(None, n_code, w_param, l_param)

    return proc


# ── Windows ─────────────────────────────────────────────────────────────────

if IS_WINDOWS:
    from ctypes import wintypes

    _user32 = ctypes.WinDLL("user32", use_last_error=True)
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _LRESULT = ctypes.c_ssize_t
    _HOOKPROC = ctypes.WINFUNCTYPE(_LRESULT, ctypes.c_int, wintypes.WPARAM, wintypes.LPARAM)

    class _KBD(ctypes.Structure):
        _fields_ = [("vkCode", wintypes.DWORD), ("scanCode", wintypes.DWORD), ("flags", wintypes.DWORD),
                    ("time", wintypes.DWORD), ("dwExtraInfo", ctypes.c_size_t)]

    class _MSLL(ctypes.Structure):
        _fields_ = [("pt", wintypes.POINT), ("mouseData", wintypes.DWORD), ("flags", wintypes.DWORD),
                    ("time", wintypes.DWORD), ("dwExtraInfo", ctypes.c_size_t)]

    _user32.SetWindowsHookExW.argtypes = [ctypes.c_int, _HOOKPROC, ctypes.c_void_p, wintypes.DWORD]
    _user32.SetWindowsHookExW.restype = ctypes.c_void_p
    _user32.UnhookWindowsHookEx.argtypes = [ctypes.c_void_p]
    _user32.UnhookWindowsHookEx.restype = wintypes.BOOL
    _user32.CallNextHookEx.argtypes = [ctypes.c_void_p, ctypes.c_int, wintypes.WPARAM, wintypes.LPARAM]
    _user32.CallNextHookEx.restype = _LRESULT
    _user32.GetMessageW.argtypes = [ctypes.POINTER(wintypes.MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT]
    _user32.GetMessageW.restype = ctypes.c_int
    _user32.PeekMessageW.argtypes = [ctypes.POINTER(wintypes.MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT, wintypes.UINT]
    _user32.PostThreadMessageW.argtypes = [wintypes.DWORD, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    _user32.GetKeyState.argtypes = [ctypes.c_int]
    _user32.GetKeyState.restype = ctypes.c_short
    _user32.WindowFromPoint.argtypes = [wintypes.POINT]
    _user32.WindowFromPoint.restype = wintypes.HWND
    _user32.GetAncestor.argtypes = [wintypes.HWND, wintypes.UINT]
    _user32.GetAncestor.restype = wintypes.HWND
    _user32.GetForegroundWindow.restype = wintypes.HWND
    _user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    _user32.GetWindowThreadProcessId.restype = wintypes.DWORD
    _user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    _user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    _user32.GetKeyboardLayout.argtypes = [wintypes.DWORD]
    _user32.GetKeyboardLayout.restype = ctypes.c_void_p
    _user32.ToUnicodeEx.argtypes = [wintypes.UINT, wintypes.UINT, ctypes.c_void_p, wintypes.LPWSTR, ctypes.c_int, wintypes.UINT, ctypes.c_void_p]
    _user32.ToUnicodeEx.restype = ctypes.c_int
    _kernel32.GetCurrentThreadId.restype = wintypes.DWORD
    _kernel32.GetModuleHandleW.argtypes = [wintypes.LPCWSTR]
    _kernel32.GetModuleHandleW.restype = ctypes.c_void_p
    _GA_ROOT = 2


def _title(hwnd: Any) -> str:
    length = _user32.GetWindowTextLengthW(hwnd)
    if length <= 0:
        return ""
    buffer = ctypes.create_unicode_buffer(length + 1)
    _user32.GetWindowTextW(hwnd, buffer, length + 1)
    return buffer.value


def _pid_of(hwnd: Any) -> int:
    pid = wintypes.DWORD()
    _user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    return int(pid.value)


def to_char(vk: int, scan: int, mods: tuple[bool, bool, bool, bool], caps: bool, hwnd: Any) -> str | None:
    """The character this key gives in the window's own layout, or None (no character, a dead key)."""
    shift, ctrl, alt, _win = mods
    state = (ctypes.c_ubyte * 256)()
    if shift:
        state[0x10] = state[0xA0] = 0x80
    if ctrl:
        state[0x11] = state[0xA2] = 0x80
    if alt:
        state[0x12] = state[0xA5] = 0x80
    if caps:
        state[0x14] = 0x01
    layout = _user32.GetKeyboardLayout(_user32.GetWindowThreadProcessId(hwnd, None)) if hwnd else None
    buffer = ctypes.create_unicode_buffer(8)
    n = _user32.ToUnicodeEx(vk, scan, state, buffer, 8, _TOUNICODE_KEEP_STATE, layout)
    return buffer.value[:n] if n > 0 else None


def _control_at(x: int, y: int) -> tuple[str, str]:
    """(name, role) of the control under a point, walked up to one worth naming. ("", "") = none."""
    from jarvis_voice import uia

    def work() -> tuple[str, str]:
        with uia._Uia() as reader:  # noqa: SLF001 — same package: one IUIAutomation, released on exit
            out = ctypes.c_void_p()
            method = uia._method(reader._uia, _A_ELEMENT_FROM_POINT, wintypes.POINT, ctypes.POINTER(ctypes.c_void_p))  # noqa: SLF001
            if method(wintypes.POINT(x, y), ctypes.byref(out)) < 0 or not out.value:
                return "", ""
            node = reader._keep(out.value)  # noqa: SLF001
            first = node
            for _ in range(PARENT_UP):
                if node is None:
                    break
                role = node.role
                if role in uia.ACTIONABLE_ROLES and node.name:
                    return node.name, role
                node = reader.walker_step(_W_PARENT, node._ptr)  # noqa: SLF001
            return (first.name, first.role) if first is not None else ("", "")

    try:
        finished, result = uia._timed(work, READ_TIMEOUT_S, "jarvis-teach-point")  # noqa: SLF001
    except Exception:  # noqa: BLE001
        return "", ""
    return result if finished and result else ("", "")


def focused_place(reads: Any = None, typing_maybe: bool = True) -> tuple[str, str, bool | None]:
    """(name, role, password box) of the control with the keyboard focus, read through the desk (desk.py:
    UI Automation on Windows, AT-SPI on Linux) in one read, so the password flag is that control's.
    Password is False when no character can be typed, None when it could not be told (the key's
    character is then not kept). Never raises."""
    from jarvis_voice import desk

    try:
        got = (reads if reads is not None else desk.current()).focused(READ_TIMEOUT_S)
    except Exception:  # noqa: BLE001
        got = None
    name, role = (got.name, got.role) if got is not None else ("", "")
    password = (got.password if got is not None else None) if typing_maybe else False
    return name, role, password


class Recorder:
    """One recording: hooks on their own thread, the worker on another, stdin on a third."""

    def __init__(self, app_pid: int, emit: Callable[[dict[str, Any]], None], max_seconds: float = MAX_SECONDS) -> None:
        self.app_pid = int(app_pid or 0)
        self.emit = emit
        self.max_seconds = max(1.0, min(float(max_seconds), MAX_SECONDS))
        self.queue: "queue.Queue[tuple]" = queue.Queue()
        self.builder = steps_mod.StepBuilder()
        self.stop = threading.Event()
        self.t0 = time.perf_counter()
        self._hook_thread_id = 0
        self._hooks_ok = threading.Event()
        self._hooks_done = threading.Event()

    # ── where an input landed ───────────────────────────────────────────
    def _window(self, hwnd: Any) -> tuple[str, str, bool, bool]:
        from jarvis_voice import desktop

        if not hwnd:
            return "", "", False, False
        title = _title(hwnd)
        exe = desktop._exe_of(hwnd)  # noqa: SLF001 — the privacy rule's own reader
        own = bool(self.app_pid) and _pid_of(hwnd) == self.app_pid
        app = hostos.leaf(str(exe or ""))
        return app, title, desktop.is_private(title, exe), own

    def place_for_click(self, x: int, y: int) -> steps_mod.Place:
        hwnd = _user32.GetAncestor(_user32.WindowFromPoint(wintypes.POINT(x, y)), _GA_ROOT)
        app, title, private, own = self._window(hwnd)
        if private or own:
            return steps_mod.Place(hwnd=int(hwnd or 0), private=private, own=own)
        name, role = _control_at(x, y)
        return steps_mod.Place(hwnd=int(hwnd or 0), app=app, window=title, name=name, role=role)

    def place_for_key(self, typing_maybe: bool) -> steps_mod.Place:
        hwnd = _user32.GetForegroundWindow()
        app, title, private, own = self._window(hwnd)
        if private or own:
            return steps_mod.Place(hwnd=int(hwnd or 0), private=private, own=own)
        # The desktop agent's own password check; None = could not tell (nothing typed is kept then).
        name, role, password = focused_place(typing_maybe=typing_maybe)
        return steps_mod.Place(hwnd=int(hwnd or 0), app=app, window=title, name=name, role=role, password=password)

    # ── the worker ──────────────────────────────────────────────────────
    def _later_input_before(self, done: float) -> bool:
        """Was a key (not a modifier alone) or a click pressed after the item being handled and at or
        before `done`? Such inputs wait in the queue (the worker handles them in order)."""
        with self.queue.mutex:   # the queue's own lock: a consistent look, nothing taken off
            waiting = list(self.queue.queue)
        for later in waiting:
            if later[1] > done:
                break   # queued in time order: the rest are later still
            if later[0] == "click" or (later[0] == "key" and later[2] not in steps_mod.MODIFIER_VKS and later[2] != steps_mod.VK_CAPITAL):
                return True
        return False

    def read_too_late(self, at: float, done: float) -> bool:
        """The focus and password reads for a key pressed at `at` finished at `done`: are they too
        late to be sure of the box the key went to? (See the module notes.)"""
        return (done - at) * 1000 > STALE_MS or self._later_input_before(done)

    def _handle(self, item: tuple) -> None:
        if item[0] == "click":
            _, at, button, x, y = item
            self.builder.click(int((at - self.t0) * 1000), button, self.place_for_click(x, y))
            return
        _, at, vk, scan, mods, caps = item
        if vk in steps_mod.MODIFIER_VKS or vk == steps_mod.VK_CAPITAL:
            return
        hwnd = _user32.GetForegroundWindow()
        shortcut = steps_mod.chord_name(vk, mods) is not None
        char = None if shortcut and not (mods[1] and mods[2]) else to_char(vk, scan, mods, caps, hwnd)
        typing_maybe = steps_mod.is_typing(char, mods)
        place = self.place_for_key(typing_maybe)
        # Timed AFTER the slow reads (window, focus, password box): the box is the one read at `done`.
        stale = typing_maybe and self.read_too_late(at, time.perf_counter())
        self.builder.key(int((at - self.t0) * 1000), vk, mods, char, place, stale=stale)

    def _work(self) -> None:
        from jarvis_voice import uia

        uia._thread_init()  # noqa: SLF001 — COM and real pixels on this thread
        count = 0
        try:
            while not (self.stop.is_set() and self.queue.empty()):
                try:
                    item = self.queue.get(timeout=0.2)
                except queue.Empty:
                    if time.perf_counter() - self.t0 > self.max_seconds:
                        self.stop.set()
                    continue
                try:
                    self._handle(item)
                except Exception:  # noqa: BLE001 — one odd input never ends the recording
                    continue
                if len(self.builder.steps) != count:
                    count = len(self.builder.steps)
                    self.emit({"event": "count", "steps": count})
        finally:
            uia._thread_done()  # noqa: SLF001

    # ── the hooks ───────────────────────────────────────────────────────
    def _hooks(self) -> None:
        caps = bool(_user32.GetKeyState(steps_mod.VK_CAPITAL) & 1)
        feed = HookFeed(self.queue.put, caps=caps)

        def note_key(w_param: int, l_param: int) -> None:
            kb = ctypes.cast(l_param, ctypes.POINTER(_KBD)).contents
            feed.keyboard(int(w_param), int(kb.vkCode), int(kb.scanCode), int(kb.flags))

        def note_mouse(w_param: int, l_param: int) -> None:
            ms = ctypes.cast(l_param, ctypes.POINTER(_MSLL)).contents
            feed.mouse(int(w_param), int(ms.pt.x), int(ms.pt.y), int(ms.flags))

        key_proc = _HOOKPROC(passive_proc(note_key, _user32.CallNextHookEx))      # kept alive until unhooked
        mouse_proc = _HOOKPROC(passive_proc(note_mouse, _user32.CallNextHookEx))
        msg = wintypes.MSG()
        self._hook_thread_id = _kernel32.GetCurrentThreadId()
        _user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, PM_NOREMOVE)   # makes this thread's message queue
        module = _kernel32.GetModuleHandleW(None)
        kb_hook = _user32.SetWindowsHookExW(WH_KEYBOARD_LL, key_proc, module, 0) or _user32.SetWindowsHookExW(WH_KEYBOARD_LL, key_proc, None, 0)
        ms_hook = _user32.SetWindowsHookExW(WH_MOUSE_LL, mouse_proc, module, 0) or _user32.SetWindowsHookExW(WH_MOUSE_LL, mouse_proc, None, 0)
        try:
            if kb_hook and ms_hook:
                self._hooks_ok.set()
            self._hooks_done.set()
            if not (kb_hook and ms_hook):
                return
            while not self.stop.is_set():
                got = _user32.GetMessageW(ctypes.byref(msg), None, 0, 0)
                if got in (0, -1):
                    break
        finally:
            for hook in (kb_hook, ms_hook):
                if hook:
                    _user32.UnhookWindowsHookEx(hook)
            self._hooks_done.set()

    def _stdin(self) -> None:
        try:
            for line in sys.stdin:
                if line.strip().lower() == "stop":
                    break
        except Exception:  # noqa: BLE001
            pass
        self.stop.set()   # "stop", or the pipe closed: the app is gone

    def run(self) -> int:
        hooks = threading.Thread(target=self._hooks, name="teach-hooks", daemon=True)
        hooks.start()
        self._hooks_done.wait(3.0)
        if not self._hooks_ok.is_set():
            self.emit({"event": "fatal", "code": "hooks", "message": "The input hooks could not be installed."})
            return 3
        threading.Thread(target=self._stdin, name="teach-stdin", daemon=True).start()
        worker = threading.Thread(target=self._work, name="teach-worker", daemon=True)
        worker.start()
        self.emit({"event": "ready"})
        while not self.stop.wait(0.5):
            if time.perf_counter() - self.t0 > self.max_seconds:
                self.stop.set()
        if self._hook_thread_id:
            _user32.PostThreadMessageW(self._hook_thread_id, WM_QUIT, 0, 0)   # hooks off first: nothing new comes
        hooks.join(2.0)
        worker.join(5.0)
        self.emit({"event": "done", **self.builder.result()})
        return 0


def main() -> int:
    out_lock = threading.Lock()

    def emit(message: dict[str, Any]) -> None:
        with out_lock:
            sys.stdout.write(json.dumps(message, ensure_ascii=False) + "\n")
            sys.stdout.flush()

    if not IS_WINDOWS:
        # The recorder needs the user's own clicks and keys as they happen (global input hooks). A Linux
        # Wayland desktop gives no app those, by design; what lies under an input would be read through the
        # desk (focused_place) like on Windows.
        emit({"event": "fatal", "code": "not_windows",
              "message": "Teach by showing records on Windows only: this desktop does not let an app watch the user's own clicks and keys."})
        return 2
    try:
        app_pid = int(os.environ.get("JARVIS_TEACH_APP_PID") or 0)
    except ValueError:
        app_pid = 0
    try:
        max_s = float(os.environ.get("JARVIS_TEACH_MAX_S") or MAX_SECONDS)
    except ValueError:
        max_s = MAX_SECONDS
    return Recorder(app_pid, emit, max_s).run()

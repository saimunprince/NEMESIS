"""Written from docs/cleanroom/extras.md (clean-room, 24 Dec 2026).

Notices the user's own keyboard and mouse while the screen hands are working, so the hands can stop
and give the controls back, even half way through an action. Opt-in: `[screen] input_watch` (off by
default), and armed only while a screen job runs.

How: two low-level Windows hooks (keyboard and mouse) run on a thread of their own with their own
message loop. They only listen. Every event is passed on unchanged, nothing is blocked or swallowed,
and the key code is never read: the watch keeps counts and a time, not keys. Every input the hands
send carries INPUT_TAG in its extra-info field (on macOS, mac_desk.py puts it in the event's source
user data); tagged events are the hands' own and are counted apart, everything else in USER_KINDS is
the user.

The watch also checks itself: after the hands send input, the hooks must see that tagged input come
by within HEALTH_S. If not (Windows can drop a slow hook without a word), the watch is lost for good,
problem() says so, and hands.py refuses to act. Doubt fails closed for the agent and open for the user.

Ideas taken from freefall: listen-only hooks with their own message pump, a tag in the extra-info
field to mark the agent's own input, and "count real input, ignore our own".
Parts adapted from freefall (https://github.com/walidboulanouar/freefall, commit 67d3757), MIT License,
Copyright (c) 2026 Freefall contributors
"""

from __future__ import annotations

import threading
import time
from typing import Callable, Optional

from jarvis_voice import hostos

INPUT_TAG = 0x4A52564E

HEALTH_S = 1.0
START_TIMEOUT_S = 2.0

# Windows numbers: hook kinds, the hook code that carries an event, the message that ends a loop.
WH_KEYBOARD_LL, WH_MOUSE_LL = 13, 14
HC_ACTION, WM_QUIT, PM_NOREMOVE = 0, 0x0012, 0
# Message ids the hooks are handed.
WM_KEYDOWN, WM_SYSKEYDOWN = 0x0100, 0x0104
WM_LBUTTONDOWN, WM_RBUTTONDOWN, WM_MBUTTONDOWN, WM_XBUTTONDOWN = 0x0201, 0x0204, 0x0207, 0x020B
WM_MOUSEWHEEL, WM_MOUSEHWHEEL = 0x020A, 0x020E

# Presses, clicks and wheel turns. Pointer moves are left to the hands' own drift check
# (hands.user_moved); releases would only count the same act twice.
USER_KINDS = frozenset({
    WM_KEYDOWN, WM_SYSKEYDOWN,
    WM_LBUTTONDOWN, WM_RBUTTONDOWN, WM_MBUTTONDOWN, WM_XBUTTONDOWN,
    WM_MOUSEWHEEL, WM_MOUSEHWHEEL,
})

LOST = ("Screen actions are halted: the keyboard and mouse watch stopped working ({why}). While "
        "[screen] input_watch is on, nothing is done without it. Let them know; they can turn the "
        "watch off in the settings if it keeps failing.")

_THREAD_NAME = "jarvis-input-watch"
_JOIN_S = 2.0


class InputWatch:
    """Counts the user's own presses and clicks; tells the hands when it can no longer be trusted."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self.user_events = 0
        self.baseline = 0
        self.last_user_at: Optional[float] = None
        self.tagged_seen = 0
        self.error: Optional[str] = None
        self._ready = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._stopping = False
        self._thread_id = 0
        self._guard = threading.Lock()
        self._check_since: Optional[float] = None
        self._check_tagged = 0

    # ── counting (called from the hook thread) ──

    def handle(self, kind: int, tagged: bool, now: Optional[float] = None) -> None:
        try:
            if tagged:
                self.tagged_seen += 1
            elif kind in USER_KINDS:
                self.last_user_at = self._clock() if now is None else now
                self.user_events += 1
        except Exception:  # noqa: BLE001 - a hook callback must never raise
            pass

    def user_input(self) -> bool:
        return self.user_events > self.baseline

    def rebase(self) -> None:
        self.baseline = self.user_events

    def idle_for(self) -> float:
        if self.last_user_at is None:
            return float("inf")
        return max(0.0, self._clock() - self.last_user_at)

    # ── the health check on the hands' own input ──

    def before_send(self) -> bool:
        with self._guard:
            if self._check_since is not None:
                return False
            self._check_since = self._clock()
            self._check_tagged = self.tagged_seen
            return True

    def not_sent(self) -> None:
        with self._guard:
            self._check_since = None

    def _lose(self, why: str) -> None:
        if self.error is None:
            self.error = why

    def problem(self) -> Optional[str]:
        if self.error is None:
            thread = self._thread
            if thread is not None and not thread.is_alive() and not self._stopping:
                self._lose("its hook thread ended")
        if self.error is None:
            with self._guard:
                since = self._check_since
                if since is not None:
                    if self.tagged_seen > self._check_tagged:
                        self._check_since = None
                    elif self._clock() - since > HEALTH_S:
                        self._check_since = None
                        self._lose("the hands' own input never reached it")
        if self.error is None:
            return None
        return LOST.format(why=self.error)

    # ── life cycle ──

    def start(self, install: Optional[Callable[["InputWatch"], None]] = None) -> "InputWatch":
        body = install if install is not None else _run_hooks

        def run() -> None:
            try:
                body(self)
            except BaseException as exc:  # noqa: BLE001 - reported through problem(), never raised here
                self._lose(f"the hooks failed to start: {type(exc).__name__}")
            finally:
                self._ready.set()

        self._thread = threading.Thread(target=run, name=_THREAD_NAME, daemon=True)
        self._thread.start()
        if not self._ready.wait(START_TIMEOUT_S):
            self._lose("it was not ready in time")
        return self

    def stop(self) -> None:
        self._stopping = True
        if hostos.on_windows() and self._thread_id:
            try:
                _user32.PostThreadMessageW(self._thread_id, WM_QUIT, 0, 0)
            except Exception:  # noqa: BLE001 - the thread may be gone already
                pass
        thread = self._thread
        if thread is not None and thread is not threading.current_thread():
            thread.join(_JOIN_S)


# ── one shared watch for every owner ──

installer: Optional[Callable[[InputWatch], None]] = None

_current: Optional[InputWatch] = None
_owners: set[int] = set()
_lock = threading.Lock()


def arm(owner: object) -> InputWatch:
    global _current
    with _lock:
        watch = _current
        if watch is None:
            watch = InputWatch()
            if installer is None and not hostos.on_windows():
                watch.error = "there is no such watch on this desktop"
                watch._ready.set()
            else:
                watch.start(installer)
            _current = watch
        _owners.add(id(owner))
        watch.rebase()
        return watch


def disarm(owner: object) -> None:
    global _current
    with _lock:
        _owners.discard(id(owner))
        if _owners or _current is None:
            return
        watch, _current = _current, None
    watch.stop()


def current() -> Optional[InputWatch]:
    return _current


def before_send() -> Optional[InputWatch]:
    watch = _current
    if watch is not None and watch.before_send():
        return watch
    return None


# ── the Windows hooks ──

if hostos.on_windows():
    import ctypes
    from ctypes import wintypes

    _ULONG_PTR = ctypes.c_size_t
    _LRESULT = ctypes.c_ssize_t

    # Only the tag is ever read, so everything in front of it is opaque padding: the key code is not
    # even a named field. Keyboard: four DWORDs come first; mouse: a POINT and three DWORDs (five).
    class _KeyInfo(ctypes.Structure):
        _fields_ = [("_before", wintypes.DWORD * 4), ("dwExtraInfo", _ULONG_PTR)]

    class _MouseInfo(ctypes.Structure):
        _fields_ = [("_before", wintypes.DWORD * 5), ("dwExtraInfo", _ULONG_PTR)]

    _HOOKPROC = ctypes.WINFUNCTYPE(_LRESULT, ctypes.c_int, wintypes.WPARAM, wintypes.LPARAM)

    # Private library handles, so these signatures never clash with other modules' use of user32.
    _user32 = ctypes.WinDLL("user32", use_last_error=True)
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    def _declare(lib, name, result, *params):
        func = getattr(lib, name)
        func.restype = result
        func.argtypes = params

    _MSG_P = ctypes.POINTER(wintypes.MSG)
    for _name, _result, _params in (
        ("SetWindowsHookExW", wintypes.HHOOK, (ctypes.c_int, _HOOKPROC, wintypes.HINSTANCE, wintypes.DWORD)),
        ("CallNextHookEx", _LRESULT, (wintypes.HHOOK, ctypes.c_int, wintypes.WPARAM, wintypes.LPARAM)),
        ("UnhookWindowsHookEx", wintypes.BOOL, (wintypes.HHOOK,)),
        ("GetMessageW", wintypes.BOOL, (_MSG_P, wintypes.HWND, wintypes.UINT, wintypes.UINT)),
        ("PeekMessageW", wintypes.BOOL, (_MSG_P, wintypes.HWND, wintypes.UINT, wintypes.UINT, wintypes.UINT)),
        ("PostThreadMessageW", wintypes.BOOL, (wintypes.DWORD, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)),
    ):
        _declare(_user32, _name, _result, *_params)
    _declare(_kernel32, "GetCurrentThreadId", wintypes.DWORD)
    _declare(_kernel32, "GetModuleHandleW", wintypes.HMODULE, wintypes.LPCWSTR)
else:
    _user32 = None


def _run_hooks(watch: InputWatch) -> None:
    """Runs on the watch's own thread until WM_QUIT. Never used by tests."""
    msg = wintypes.MSG()
    # The thread needs a message queue before anyone can post WM_QUIT to it.
    _user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, PM_NOREMOVE)

    def make_callback(info_type):
        def callback(code, wparam, lparam):
            try:
                if code == HC_ACTION:
                    info = ctypes.cast(lparam, ctypes.POINTER(info_type)).contents
                    watch.handle(int(wparam), info.dwExtraInfo == INPUT_TAG)
            except Exception:  # noqa: BLE001 - input must always go on
                pass
            return _user32.CallNextHookEx(None, code, wparam, lparam)
        return _HOOKPROC(callback)

    # Held in locals for the whole loop so ctypes does not free them while hooked.
    on_key = make_callback(_KeyInfo)
    on_mouse = make_callback(_MouseInfo)
    module = _kernel32.GetModuleHandleW(None)
    key_hook = _user32.SetWindowsHookExW(WH_KEYBOARD_LL, on_key, module, 0)
    failure = 0 if key_hook else ctypes.get_last_error()
    mouse_hook = _user32.SetWindowsHookExW(WH_MOUSE_LL, on_mouse, module, 0) if key_hook else None
    if key_hook and not mouse_hook:
        failure = ctypes.get_last_error()
    try:
        if not key_hook or not mouse_hook:
            watch._lose(f"Windows refused the hooks (error {failure})")
            return
        watch._thread_id = int(_kernel32.GetCurrentThreadId())
        watch._ready.set()
        while True:
            got = _user32.GetMessageW(ctypes.byref(msg), None, 0, 0)
            if got == 0:
                break
            if got == -1:
                watch._lose("its message loop broke")
                break
    finally:
        if mouse_hook:
            _user32.UnhookWindowsHookEx(mouse_hook)
        if key_hook:
            _user32.UnhookWindowsHookEx(key_hook)
        watch._thread_id = 0
        del on_key, on_mouse

"""The user's own keys and clicks while the screen hands work (freefall audit F3).

Parts adapted from freefall (https://github.com/walidboulanouar/freefall, commit 67d3757), MIT License,
Copyright (c) 2026 Freefall contributors: the listen-only low-level hooks and their message pump
(src/freefall/act/interrupt_win.py run_hook / stop_hook), the tag in dwExtraInfo that marks the
agent's own input (act/windows.py OUR_TAG), and the "count real input, ignore our own" rule
(act/interrupt.py UserInputMonitor.handle). docs/SOURCE_PROVENANCE.md has the row.

The screen hands notice the user moving the pointer between two actions (hands.user_moved). This
watch also notices a key, a click or the wheel, and also in the middle of an action (a long line of
typing, a drag). It is off by default ([screen] input_watch); when it is on:

  - It is armed only while a screen job runs (screen.py arms it at the first screen action of a
    brain turn and lets go at the end of that turn), never all the time.
  - Two LISTEN-ONLY hooks (WH_KEYBOARD_LL, WH_MOUSE_LL) run on their own thread. The callback only
    counts: it never blocks, changes or swallows an input, and it always passes the input on
    (CallNextHookEx). Which key was pressed is never read, kept or logged; only "a key went down".
  - Every input the hands send carries INPUT_TAG in dwExtraInfo (hands.py), so the hands' own keys
    and clicks are not counted. Input injected by any other program counts as the user's (the safe
    side: a remote-desktop or on-screen keyboard is the user too).
  - Fail-open for the user: each key, click and pointer move runs a small Python callback on the
    hooks' thread, which must take the GIL; while another thread holds it, the user's input can wait,
    but at most LowLevelHooksTimeout, after which Windows passes it on without the hook (and may take
    the hook out, which the health check below turns into a stop of the screen work). Not measured.
    Fail-closed for the agent: if the watch could not start, its thread ended, or it did not see
    the hands' own tagged input arrive within HEALTH_S (Windows removes a hook that was too slow
    without saying so), `problem()` says so and the hands refuse to act (hands.py).

Thresholds are first values, not measured on real desktops.
"""

from __future__ import annotations

import ctypes
import threading
import time
from typing import Any, Callable, Optional

from jarvis_voice import hostos

# dwExtraInfo of every input record the screen hands send ("JRVN"). Not the pen / touch signature
# 0xFF5157xx, which some apps test the extra info for.
INPUT_TAG = 0x4A52564E

# After the hands send input, the hooks must see at least one of their own tagged inputs within this
# long, else the watch counts as lost (first value).
HEALTH_S = 1.0
# How long `start` waits for the hooks to be installed.
START_TIMEOUT_S = 2.0

WH_KEYBOARD_LL, WH_MOUSE_LL = 13, 14
HC_ACTION = 0
WM_QUIT = 0x0012
PM_NOREMOVE = 0x0000
WM_KEYDOWN, WM_SYSKEYDOWN = 0x0100, 0x0104
WM_LBUTTONDOWN, WM_RBUTTONDOWN, WM_MBUTTONDOWN, WM_XBUTTONDOWN = 0x0201, 0x0204, 0x0207, 0x020B
WM_MOUSEWHEEL, WM_MOUSEHWHEEL = 0x020A, 0x020E
# What counts as the user acting: a key or a button going down, or the wheel. Pointer moves are left
# to the hands' own drift check (hands.user_moved), which already halts the work.
USER_KINDS = frozenset({WM_KEYDOWN, WM_SYSKEYDOWN, WM_LBUTTONDOWN, WM_RBUTTONDOWN, WM_MBUTTONDOWN, WM_XBUTTONDOWN,
                        WM_MOUSEWHEEL, WM_MOUSEHWHEEL})

LOST = ("Screen actions are stopped: the watch on the keyboard and mouse stopped working ({why}), and with it on "
        "nothing is done without it. Tell them; they can switch the watch off in the settings ([screen] input_watch).")


class InputWatch:
    """Counts the user's own keys, clicks and wheel turns. `handle` is the whole hook logic (no Windows in it)."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self.user_events = 0              # the user's own keys, clicks and wheel turns since the hooks went in
        self.baseline = 0                 # user_events when this screen job began (or the user last spoke)
        self.last_user_at: Optional[float] = None
        self.tagged_seen = 0              # the hands' own inputs the hooks saw (the health check)
        self.error: Optional[str] = None  # why the watch is not working; set once, never cleared
        self._probe_at: Optional[float] = None
        self._probe_seen = 0
        self._thread: Optional[threading.Thread] = None
        self._thread_id = 0
        self._ready = threading.Event()
        self._stopping = False

    # ── The hook logic (called from the hooks' thread; tiny, never raises) ─────

    def handle(self, kind: int, tagged: bool, now: Optional[float] = None) -> None:
        """One input the hooks saw: `kind` is its window message. Nothing about which key is kept."""
        if tagged:
            self.tagged_seen += 1
            return
        if kind in USER_KINDS:
            self.last_user_at = self._clock() if now is None else now
            self.user_events += 1

    # ── What the hands ask ────────────────────────────────────────────────────

    def user_input(self) -> bool:
        """Did the user press a key, click or turn the wheel since this screen job began?"""
        return self.user_events > self.baseline

    def rebase(self) -> None:
        """From now on, only new input counts (a new screen job, or the user's own new turn)."""
        self.baseline = self.user_events

    def idle_for(self) -> float:
        """Seconds since the user's last key, click or wheel turn (infinite when none was seen)."""
        if self.last_user_at is None:
            return float("inf")
        return max(0.0, self._clock() - self.last_user_at)

    def before_send(self) -> bool:
        """The hands are about to send tagged input: the hooks must see some of it within HEALTH_S.
        True when this call started the check (an earlier send's check still waiting is left as it is)."""
        if self._probe_at is None:
            self._probe_at, self._probe_seen = self._clock(), self.tagged_seen
            return True
        return False

    def not_sent(self) -> None:
        """Windows took none of the input whose send started the check (SendInput gave 0): nothing tagged can
        arrive, so the check is dropped instead of failing the watch later for good."""
        self._probe_at = None

    def problem(self) -> Optional[str]:
        """Why the watch cannot be trusted now (the hands then refuse to act), or None."""
        if self.error:
            return LOST.format(why=self.error)
        if self._thread is not None and not self._thread.is_alive() and not self._stopping:
            self.error = "its thread ended"
            return LOST.format(why=self.error)
        if self._probe_at is not None:
            if self.tagged_seen > self._probe_seen:
                self._probe_at = None
            elif self._clock() - self._probe_at > HEALTH_S:
                self.error = "it did not see the screen hands' own input arrive"
                return LOST.format(why=self.error)
        return None

    # ── Start and stop (the hooks' own thread) ───────────────────────────────

    def start(self, install: Optional[Callable[["InputWatch"], None]] = None) -> "InputWatch":
        """Install the hooks on their own thread. `install` stands in for the Windows hooks in tests."""
        runner = install or _run_hooks
        self._thread = threading.Thread(target=self._run, args=(runner,), name="jarvis-input-watch", daemon=True)
        self._thread.start()
        if not self._ready.wait(START_TIMEOUT_S):
            self.error = self.error or "it did not start in time"
        return self

    def _run(self, runner: Callable[["InputWatch"], None]) -> None:
        try:
            runner(self)
        except Exception as err:  # noqa: BLE001 — the watch failing must stop the agent, never the engine
            self.error = self.error or f"{type(err).__name__}"
        finally:
            self._ready.set()

    def stop(self) -> None:
        self._stopping = True
        if self._thread_id and hostos.on_windows():
            try:
                _user32.PostThreadMessageW(self._thread_id, WM_QUIT, 0, 0)
            except Exception:  # noqa: BLE001
                pass
        thread = self._thread
        if thread is not None and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=2.0)


# ── Which watch is armed (one at a time: the hands are one pair) ─────────────

_lock = threading.Lock()
_current: Optional[InputWatch] = None
_owners: set[int] = set()
# Tests put a stand-in here; None = the Windows hooks (_run_hooks).
installer: Optional[Callable[[InputWatch], None]] = None


def arm(owner: Any) -> InputWatch:
    """A screen job starts: the hooks go in (once for all owners), and only input from now on counts."""
    global _current
    with _lock:
        if _current is None:
            watch = InputWatch()
            if installer is None and not hostos.on_windows():
                watch.error = "this desktop has no such watch"
                watch._ready.set()
            else:
                watch.start(installer)   # may raise (its thread could not start): the owner is then not kept
            _current = watch
        _owners.add(id(owner))
        _current.rebase()
        return _current


def disarm(owner: Any) -> None:
    """A screen job ended: when no other one runs, the hooks come out."""
    global _current
    with _lock:
        _owners.discard(id(owner))
        if _owners or _current is None:
            return
        watch, _current = _current, None
    watch.stop()


def current() -> Optional[InputWatch]:
    """The armed watch, or None (the setting is off, or no screen job runs)."""
    return _current


def before_send() -> Optional[InputWatch]:
    """The hands are about to send: the armed watch when this send started its health check, else None."""
    watch = _current
    if watch is not None and watch.before_send():
        return watch
    return None


# ── Windows ───────────────────────────────────────────────────────────────────

if hostos.on_windows():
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
    _kernel32.GetCurrentThreadId.restype = wintypes.DWORD
    _kernel32.GetModuleHandleW.argtypes = [wintypes.LPCWSTR]
    _kernel32.GetModuleHandleW.restype = ctypes.c_void_p


def _run_hooks(watch: InputWatch) -> None:
    """Install both hooks on this thread and pump its messages until `stop` (WM_QUIT). Windows only.

    Never run by the tests (they give `installer`): a real hook sees the real keyboard."""
    msg = wintypes.MSG()
    _user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, PM_NOREMOVE)   # this thread's queue, before stop can post to it

    def keyboard(n_code: int, w_param: int, l_param: int) -> int:
        if n_code == HC_ACTION:
            try:
                info = ctypes.cast(l_param, ctypes.POINTER(_KBD)).contents
                watch.handle(int(w_param), int(info.dwExtraInfo) == INPUT_TAG)   # vkCode is never read
            except Exception:  # noqa: BLE001 — an error here must never touch the input
                pass
        return _user32.CallNextHookEx(None, n_code, w_param, l_param)

    def mouse(n_code: int, w_param: int, l_param: int) -> int:
        if n_code == HC_ACTION:
            try:
                info = ctypes.cast(l_param, ctypes.POINTER(_MSLL)).contents
                watch.handle(int(w_param), int(info.dwExtraInfo) == INPUT_TAG)
            except Exception:  # noqa: BLE001
                pass
        return _user32.CallNextHookEx(None, n_code, w_param, l_param)

    key_proc, mouse_proc = _HOOKPROC(keyboard), _HOOKPROC(mouse)   # kept alive in this frame until unhooked
    module = _kernel32.GetModuleHandleW(None)
    kb_hook = _user32.SetWindowsHookExW(WH_KEYBOARD_LL, key_proc, module, 0)
    ms_hook = _user32.SetWindowsHookExW(WH_MOUSE_LL, mouse_proc, module, 0)
    try:
        if not (kb_hook and ms_hook):
            watch.error = f"Windows did not take the hooks (error {ctypes.get_last_error()})"
            return
        watch._thread_id = int(_kernel32.GetCurrentThreadId())  # noqa: SLF001 — its own watch
        watch._ready.set()  # noqa: SLF001
        while True:
            got = _user32.GetMessageW(ctypes.byref(msg), None, 0, 0)
            if got == -1:
                watch.error = "its message loop failed"
                return
            if got == 0:
                return
    finally:
        for hook in (kb_hook, ms_hook):
            if hook:
                _user32.UnhookWindowsHookEx(hook)
        watch._thread_id = 0  # noqa: SLF001

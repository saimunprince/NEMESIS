"""Esc as a stop key for the agent. Written from docs/cleanroom/ipc-misc.md (clean-room, 24 Dec 2026).

When a person sees the agent doing something wrong, they reach for Esc. This module listens for it
with a low-level keyboard hook on its own thread. Keys that software typed (the agent's own) carry
Windows' "injected" mark and pass untouched; so does Esc pressed together with Shift, Ctrl, Alt or
a Windows key, because those are system shortcuts. A lone, physical Esc calls the stop callback and,
when `take` is on (a task is running), is kept from the app in front, both its press and its release.

`EscFilter` holds only the decision and is tested on any OS. `EscGuard` installs the hook. The hook
procedure does no I/O, and anything that goes wrong inside it lets the key through: a hook that
raises would freeze the keyboard. Elevated windows, Remote Desktop and the on-screen keyboard are
out of its reach; the title-bar Stop and Ctrl+Alt+Esc cover those.
"""

from __future__ import annotations

import ctypes
import logging
import os
import threading
from ctypes import POINTER, byref, c_int, c_long, c_short, c_size_t, c_ssize_t, c_uint, c_uint32, c_void_p, c_wchar_p
from typing import Optional

log = logging.getLogger("esc_guard")

_WINDOWS = os.name == "nt"

ESCAPE = 0x1B
# Shift, Ctrl, Alt (generic, left and right) and the two Windows keys.
_CHORD_KEYS = frozenset([0x10, 0x11, 0x12, 0x5B, 0x5C] + list(range(0xA0, 0xA6)))

LLKHF_INJECTED = 0x10    # flag bit: the key came from software, not the keyboard
WM_QUIT = 0x12           # ends the hook thread's message loop
WH_KEYBOARD_LL = 13      # the low-level keyboard hook
_PRESS = frozenset((0x100, 0x104))      # WM_KEYDOWN, WM_SYSKEYDOWN
_RELEASE = frozenset((0x101, 0x105))    # WM_KEYUP, WM_SYSKEYUP


class _KBDLLHOOKSTRUCT(ctypes.Structure):
    _fields_ = [(name, c_uint32) for name in ("vkCode", "scanCode", "flags", "time")] + [("dwExtraInfo", c_size_t)]


class _Msg(ctypes.Structure):
    # Only its size matters here: the loop never looks inside.
    _fields_ = [("window", c_void_p), ("code", c_uint), ("word_arg", c_size_t), ("long_arg", c_ssize_t),
                ("stamp", c_uint32), ("cursor_x", c_long), ("cursor_y", c_long)]


_callback_type = getattr(ctypes, "WINFUNCTYPE", None) or ctypes.CFUNCTYPE   # stdcall on Windows
_HookProc = _callback_type(c_ssize_t, c_int, c_size_t, c_ssize_t)

# name: (result type, argument types); applied to a private copy of each DLL.
_USER32_API = {
    "SetWindowsHookExW": (c_void_p, [c_int, _HookProc, c_void_p, c_uint32]),
    "CallNextHookEx": (c_ssize_t, [c_void_p, c_int, c_size_t, c_ssize_t]),
    "UnhookWindowsHookEx": (c_int, [c_void_p]),
    "GetMessageW": (c_int, [POINTER(_Msg), c_void_p, c_uint, c_uint]),
    "PeekMessageW": (c_int, [POINTER(_Msg), c_void_p, c_uint, c_uint, c_uint]),
    "PostThreadMessageW": (c_int, [c_uint32, c_uint, c_size_t, c_ssize_t]),
    "GetAsyncKeyState": (c_short, [c_int]),
}
_KERNEL32_API = {
    "GetModuleHandleW": (c_void_p, [c_wchar_p]),
    "GetCurrentThreadId": (c_uint32, []),
}


def _load(dll_name: str, api: dict):
    lib = ctypes.WinDLL(dll_name, use_last_error=True)
    for fn_name, (result, args) in api.items():
        fn = getattr(lib, fn_name)
        fn.restype, fn.argtypes = result, args
    return lib


_user32 = None
_kernel32 = None
if _WINDOWS:
    try:
        _user32, _kernel32 = _load("user32", _USER32_API), _load("kernel32", _KERNEL32_API)
    except (OSError, AttributeError):  # pragma: no cover - a stripped-down Windows
        _user32 = _kernel32 = None


def _key_is_down(vk: int) -> bool:
    """True while the key is physically held (bit 15 of its async state); True when that cannot be asked."""
    return True if _user32 is None else (_user32.GetAsyncKeyState(vk) & 0x8000) != 0


_LET_PASS = (False, False)   # (swallow, fire) for a key that is none of our business


class EscFilter:
    """Per key event: feed(vk, down, injected) -> (swallow, fire)."""

    def __init__(self, is_down=None, take=None):
        # is_down(vk): is that key held right now; take(): keep a fired Esc from the app?
        self._physically_down = is_down if is_down is not None else (lambda _vk: True)
        self._should_take = take if take is not None else (lambda: True)
        self._chord = set()                 # chord keys whose press we saw and whose release we have not
        self._mine: Optional[bool] = None   # None: no Esc of the user's in progress; else whether it is kept

    def feed(self, vk, down, injected):
        if injected:
            return _LET_PASS
        if vk in _CHORD_KEYS:
            (self._chord.add if down else self._chord.discard)(vk)
            return _LET_PASS
        if vk != ESCAPE:
            return _LET_PASS
        if not down:
            kept, self._mine = bool(self._mine), None
            return (kept, False)            # the release follows its press
        if self._mine is not None:
            return (self._mine, False)      # auto-repeat while held
        # A chord key seen pressed but whose release we missed counts only if it is still held.
        if any(self._physically_down(k) for k in self._chord):
            return _LET_PASS
        self._mine = bool(self._should_take())
        return (self._mine, True)


class _Session:
    """One installed hook and its thread. A new one is made for every arm()."""

    __slots__ = ("callback", "cancelled", "hook", "ok", "ready", "thread", "thread_id")

    def __init__(self):
        for slot in self.__slots__:
            setattr(self, slot, None)
        self.ok = self.cancelled = False
        self.ready = threading.Event()    # set once the hook is in (or could not be put in)


class EscGuard:
    """Installs and removes the keyboard hook; `take` says whether a fired Esc is kept from the app."""

    def __init__(self, on_escape):
        self._on_escape = on_escape
        self.take = True
        self._session: Optional[_Session] = None
        self._guard = threading.Lock()

    @property
    def armed(self):
        s = self._session
        if s is None or not s.ok or s.thread is None:
            return False
        return s.thread.is_alive()

    def arm(self, timeout=1.0):
        if not _WINDOWS:
            return False
        with self._guard:
            if self.armed:
                return True
            s = _Session()
            s.thread = threading.Thread(target=self._run, args=(s,), name="esc-guard", daemon=True)
            self._session = s
            s.thread.start()
        s.ready.wait(timeout)
        if s.ok:
            return True
        log.warning("Esc stop is not available (keyboard hook refused); the other stop controls still work.")
        with self._guard:
            if self._session is s:
                self._session = None
        return False

    def disarm(self):
        with self._guard:
            s = self._session
            self._session = None
        if s is None:
            return
        s.cancelled = True
        s.ready.wait(1.0)
        if s.thread_id is not None and _user32 is not None:
            try:
                _user32.PostThreadMessageW(s.thread_id, WM_QUIT, 0, 0)
            except Exception:  # noqa: BLE001 - the thread is already gone
                pass
        if s.thread is not None and s.thread is not threading.current_thread():
            s.thread.join(1.0)

    def _proc_for(self, s: _Session):
        u32 = _user32
        keys = EscFilter(_key_is_down, lambda: bool(self.take))

        def on_key(code, kind, data):
            try:
                if code == 0 and (kind in _PRESS or kind in _RELEASE):
                    info = ctypes.cast(data, POINTER(_KBDLLHOOKSTRUCT)).contents
                    swallow, fire = keys.feed(int(info.vkCode), kind in _PRESS, bool(info.flags & LLKHF_INJECTED))
                    if fire:
                        self._on_escape()   # a failure here lands in the except below: the key goes on
                    if swallow:
                        return 1
            except Exception:  # noqa: BLE001
                pass
            return u32.CallNextHookEx(s.hook, code, kind, data)

        return _HookProc(on_key)

    def _run(self, s: _Session) -> None:
        u32, k32 = _user32, _kernel32
        try:
            s.thread_id = k32.GetCurrentThreadId()
            scratch = _Msg()
            u32.PeekMessageW(byref(scratch), None, 0, 0, 0)     # makes this thread's message queue
            s.callback = self._proc_for(s)
            handle = u32.SetWindowsHookExW(WH_KEYBOARD_LL, s.callback, k32.GetModuleHandleW(None), 0)
            if not handle:
                handle = u32.SetWindowsHookExW(WH_KEYBOARD_LL, s.callback, None, 0)
            s.hook = handle or None
            s.ok = bool(handle)
        except Exception:  # noqa: BLE001 - reported as not armed
            log.exception("could not set the Esc hook")
            s.ok = False
        finally:
            s.ready.set()
        if not s.ok:
            return
        try:
            pump = _Msg()
            while not s.cancelled:
                if u32.GetMessageW(byref(pump), None, 0, 0) <= 0:
                    break
        finally:
            try:
                u32.UnhookWindowsHookEx(s.hook)
            except Exception:  # noqa: BLE001
                pass

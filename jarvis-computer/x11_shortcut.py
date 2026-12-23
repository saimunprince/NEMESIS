"""A global hold-to-talk shortcut on an X11 session, through an X key grab.

Runs on the system Python with python-xlib (python3-xlib on Ubuntu, python-xlib on Arch):

    /usr/bin/python3 -I x11_shortcut.py --trigger "CTRL+space" [--parent-pid N]

It speaks the protocol of the other push-to-talk helpers (electron/services/push-to-talk.js), so the
gesture logic there is used unchanged. One JSON object per line on stdout:

    {"ev": "ready", "ok": 1, "delay": 250, "interval": 33}               the key is grabbed
    {"ev": "ready", "ok": 0, "error": 1409, "why": "..."}                another program holds that key
    {"ev": "ready", "ok": 0, "error": 1, "fallback": 1, "why": "..."}    no python-xlib or no X display:
                                                                         the app tries the portal helper
    {"ev": "hk"}                                                         the key is down (repeats while held)
    {"ev": "up"}                                                         the key was let go (a real release)

Electron's own globalShortcut on X11 reports a press only, never the release, so hold-to-talk could
not end on key-up with it. An X key grab gets both. The X server's auto-repeat sends a release and a
press with the same time stamp while the key is held; those pairs are recognised and dropped, so "up"
is the real release. The grab is the same right any X11 program has: no root, nothing system-wide
beyond this one key combination, given back when the helper ends ("quit", stdin closed, parent gone).

The trigger uses the portal's spelling (push-to-talk-keys.js xdgTrigger): CTRL, ALT, SHIFT, LOGO and an
X keysym name, joined with "+".
"""

from __future__ import annotations

import json
import os
import sys
import threading
import time
from typing import Any, Optional, Tuple

DELAY_MS = 250
INTERVAL_MS = 33
ERROR_REGISTER = 1
ERROR_HOTKEY_TAKEN = 1409
MOD_NAMES = ("CTRL", "ALT", "SHIFT", "LOGO")


def say(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def parse_trigger(trigger: str) -> Tuple[Tuple[str, ...], str]:
    """"CTRL+ALT+j" -> (("CTRL", "ALT"), "j"). Raises ValueError for an empty or unknown part."""
    parts = [p for p in str(trigger or "").split("+") if p]
    if not parts:
        raise ValueError("no shortcut was given")
    *mods, key = parts
    bad = [m for m in mods if m.upper() not in MOD_NAMES]
    if bad:
        raise ValueError(f"unknown modifier {bad[0]!r}")
    return tuple(m.upper() for m in mods), key


def modifier_mask(mods: Tuple[str, ...], X: Any) -> int:
    table = {"CTRL": X.ControlMask, "ALT": X.Mod1Mask, "SHIFT": X.ShiftMask, "LOGO": X.Mod4Mask}
    mask = 0
    for m in mods:
        mask |= table[m]
    return mask


def lock_variants(X: Any) -> Tuple[int, ...]:
    """Caps Lock and Num Lock change the modifier state: the grab is made for each combination of them."""
    return (0, X.LockMask, X.Mod2Mask, X.LockMask | X.Mod2Mask)


class Repeater:
    """One "hk" at the press, then one every INTERVAL_MS after DELAY_MS, until stop()."""

    def __init__(self, out=say, sleep=time.sleep) -> None:
        self._out, self._sleep = out, sleep
        self._run: Optional[threading.Event] = None

    def start(self) -> None:
        self.stop()
        flag = threading.Event()
        self._run = flag
        self._out({"ev": "hk"})

        def loop() -> None:
            self._sleep(DELAY_MS / 1000)
            while not flag.is_set():
                self._out({"ev": "hk"})
                self._sleep(INTERVAL_MS / 1000)

        threading.Thread(target=loop, name="ptt-repeat", daemon=True).start()

    def stop(self) -> None:
        if self._run is not None:
            self._run.set()
            self._run = None


class KeyState:
    """Press / release events of the grabbed key -> "hk" stream and one "up" per real release.

    `peek()` returns the next queued event or None; an auto-repeat release is followed at once by a
    press with the same time stamp."""

    def __init__(self, repeater: Any, out=say) -> None:
        self.repeater, self.out = repeater, out
        self.down = False

    def press(self) -> None:
        if not self.down:
            self.down = True
            self.repeater.start()

    def release(self, time_stamp: int, peek) -> bool:
        """True when this release was real (sent "up"); False for an auto-repeat pair (the press is consumed)."""
        nxt = peek()
        if nxt is not None and nxt[0] == "press" and nxt[1] == time_stamp:
            return False
        if self.down:
            self.down = False
            self.repeater.stop()
            self.out({"ev": "up"})
        if nxt is not None and nxt[0] == "press":
            self.press()   # let go and pressed again at once: the new press is not lost
        return True


def main(argv: list) -> int:
    trigger, parent = "", 0
    if "--trigger" in argv:
        try:
            trigger = argv[argv.index("--trigger") + 1]
        except IndexError:
            pass
    if "--parent-pid" in argv:
        try:
            parent = int(argv[argv.index("--parent-pid") + 1])
        except (IndexError, ValueError):
            pass
    try:
        mods, keyname = parse_trigger(trigger)
    except ValueError as err:
        say({"ev": "ready", "ok": 0, "error": ERROR_REGISTER, "why": f"the shortcut cannot be grabbed on X11 ({err})"})
        return 1
    try:
        from Xlib import X, XK, display, error
    except Exception as err:  # noqa: BLE001
        say({"ev": "ready", "ok": 0, "error": ERROR_REGISTER, "fallback": 1,
             "why": f"python-xlib is not installed for the system Python (python3-xlib on Ubuntu, python-xlib on Arch): {err}"})
        return 1
    try:
        disp = display.Display()
    except Exception as err:  # noqa: BLE001
        say({"ev": "ready", "ok": 0, "error": ERROR_REGISTER, "fallback": 1, "why": f"no X display ({err})"})
        return 1
    root = disp.screen().root
    keysym = XK.string_to_keysym(keyname)
    code = disp.keysym_to_keycode(keysym) if keysym else 0
    if not code:
        say({"ev": "ready", "ok": 0, "error": ERROR_REGISTER, "why": f"this keyboard has no key {keyname!r}"})
        return 1
    mask = modifier_mask(mods, X)
    catcher = error.CatchError(error.BadAccess)
    for extra in lock_variants(X):
        root.grab_key(code, mask | extra, True, X.GrabModeAsync, X.GrabModeAsync, onerror=catcher)
    disp.sync()
    if catcher.get_error():
        say({"ev": "ready", "ok": 0, "error": ERROR_HOTKEY_TAKEN, "why": "another program already holds this key combination"})
        return 1
    say({"ev": "ready", "ok": 1, "delay": DELAY_MS, "interval": INTERVAL_MS})

    stop = threading.Event()

    def watch_stdin() -> None:
        for line in sys.stdin:
            if line.strip() == "quit":
                break
        stop.set()

    threading.Thread(target=watch_stdin, name="ptt-stdin", daemon=True).start()
    state = KeyState(Repeater())

    def peek() -> Optional[Tuple[str, int]]:
        if not disp.pending_events():
            return None
        ev = disp.next_event()
        if ev.type == X.KeyPress and ev.detail == code:
            return ("press", ev.time)
        return None

    last_parent_check = time.monotonic()
    while not stop.is_set():
        if parent > 0 and time.monotonic() - last_parent_check > 2:
            last_parent_check = time.monotonic()
            try:
                os.kill(parent, 0)
            except OSError:
                break
        if not disp.pending_events():
            time.sleep(0.01)
            continue
        ev = disp.next_event()
        if ev.type == X.KeyPress and ev.detail == code:
            state.press()
        elif ev.type == X.KeyRelease and ev.detail == code:
            state.release(ev.time, peek)
    state.repeater.stop()
    for extra in lock_variants(X):
        try:
            root.ungrab_key(code, mask | extra)
        except Exception:  # noqa: BLE001 - the grab ends with the connection anyway
            pass
    try:
        disp.close()
    except Exception:  # noqa: BLE001
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

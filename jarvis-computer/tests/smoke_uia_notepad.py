"""REAL smoke test for uia.py on this PC (not part of the unit suite).

Opens Notepad, snapshots its UIA tree, and works ONLY in a new tab of its
own (Windows 11 Notepad restores the user's previous tabs, which must not be
touched):

1. click_element on "Add New Tab" (real UIA re-resolve + real mouse click),
2. new snapshot, find the empty text area, type_into a short harmless line
   (UIA focus, then real keyboard through GuardedGui),
3. read it back through UIA,
4. close only that tab through its own close button and answer the save
   prompt with "Don't save" through UIA,
5. close the window; if any prompt appears there, choose Cancel (never
   discard anything of the user's).

Element names of the user's tabs are never printed.

Run (needs the desktop, ~15 s):
  computer-runtime\\venv\\Scripts\\python.exe jarvis-computer\\tests\\smoke_uia_notepad.py
"""

import collections
import os
import re
import subprocess
import sys
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

import runner  # noqa: E402,F401  (DPI awareness + pyautogui, like the sidecar)
import pyautogui  # noqa: E402

import action_safety  # noqa: E402
import uia  # noqa: E402

TEXT = "Jarvis UIA smoke test 123"

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:  # noqa: BLE001
    pass


class Stopped(BaseException):
    pass


def notepad_windows():
    from pywinauto import Desktop

    return [w for w in Desktop(backend="uia").windows()
            if re.search(r"Notepad", w.window_text() or "")]


def wait_for(pred, timeout, step=0.2):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        v = pred()
        if v:
            return v
        time.sleep(step)
    return None


def norm(s):
    return re.sub(r"[^a-z]", "", (s or "").lower())


def find_button(win, wanted):
    for d in win.descendants(control_type="Button"):
        if norm(d.window_text()) == wanted:
            return d
    return None


def selected_tab(win):
    for t in win.descendants(control_type="TabItem"):
        try:
            if t.is_selected():
                return t
        except Exception:  # noqa: BLE001
            pass
    return None


def main() -> int:
    if notepad_windows():
        print("ABORT: a Notepad window is already open; not touching the user's window.")
        return 2
    subprocess.Popen(["notepad.exe"])
    wins = wait_for(notepad_windows, 15)
    if not wins:
        print("FAIL: Notepad window did not appear")
        return 1
    win = wins[0]
    win.set_focus()
    time.sleep(1.0)

    stop = threading.Event()
    gui = action_safety.GuardedGui(pyautogui, stop, Stopped)
    state = uia.UiaState()
    acts = uia.UiaActions(gui, state)
    result = 1
    our_tab = None
    try:
        snap = uia.take_snapshot()
        roles = collections.Counter(e.role for e in snap.elements)
        print(f"snapshot 1: {len(snap.elements)} elements in {snap.seconds}s, "
              f"truncated={snap.truncated}, roles={dict(roles)}")
        add = next((e for e in snap.elements if e.automation_id == "AddButton"), None)
        if add is None:
            print("FAIL: no 'Add New Tab' button in the snapshot")
            return 1
        state.set(snap)
        print(f"click_element([{add.index}] {add.describe()}) verify ->", acts.verify(add.index, snap.id))
        acts.click_element(add.index, snap.id)
        time.sleep(1.0)
        our_tab = selected_tab(win)
        print("new tab selected:", our_tab is not None)

        snap = uia.take_snapshot()
        state.set(snap)
        print(f"snapshot 2: {len(snap.elements)} elements in {snap.seconds}s")
        edits = [e for e in snap.elements if e.role in uia.TYPABLE_ROLES and not e.is_password]
        if not edits or our_tab is None:
            print("FAIL: no text area / new tab")
            return 1
        edit = max(edits, key=lambda e: (e.rect[2] - e.rect[0]) * (e.rect[3] - e.rect[1]))
        _, node = acts._resolve(edit.index, snap.id)
        if node.read_text().strip():
            print("ABORT: the text area of the new tab is not empty; nothing typed.")
            our_tab = None
            return 2
        print(f"type_into([{edit.index}] {edit.describe()}) verify ->", acts.verify(edit.index, snap.id))
        acts.type_into(edit.index, TEXT, False, False, snap.id)
        time.sleep(0.5)
        _, node = acts._resolve(edit.index, snap.id)
        after = node.read_text()
        print(f"read back via UIA: {after.strip()!r}")
        if TEXT in after:
            print("PASS: typed text verified through UIA")
            result = 0
        else:
            print("FAIL: typed text not found")
    finally:
        if our_tab is not None:
            # Close ONLY our tab, then "Don't save".
            close = None
            for b in our_tab.descendants(control_type="Button"):
                if "close" in norm(b.window_text()):
                    close = b
                    break
            if close is not None:
                close.invoke()
            else:
                our_tab.select()
                pyautogui.hotkey("ctrl", "w")
            btn = wait_for(lambda: next((b for w in notepad_windows() for b in [find_button(w, "dontsave")] if b), None), 5)
            if btn is not None:
                print(f"save prompt for our tab: choosing {btn.window_text()!r} via UIA Invoke")
                btn.invoke()
                time.sleep(1.0)
            else:
                print("no save prompt for our tab")
                result = result or 1
        # Close the window itself; never discard anything of the user's.
        for w in notepad_windows():
            try:
                w.close()
            except Exception as err:  # noqa: BLE001
                print("close failed:", err)
        time.sleep(2.0)
        for w in notepad_windows():
            cancel = find_button(w, "cancel")
            if cancel is not None:
                print("a prompt appeared on window close -> Cancel (user's content kept)")
                cancel.invoke()
        gone = wait_for(lambda: not notepad_windows(), 5)
        print("Notepad closed:", bool(gone))
    return result


if __name__ == "__main__":
    sys.exit(main())

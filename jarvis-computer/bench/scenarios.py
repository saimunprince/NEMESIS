"""The real benchmark scenarios: uia.py against real, built-in Windows apps.

Safety rules every scenario follows:
- Only apps the benchmark starts itself (Notepad, Calculator, and its own
  password test window). If Notepad or Calculator is already open, the
  scenario is SKIPPED: the user's windows are never touched.
- Windows 11 Notepad restores the user's previous tabs: we work only in a NEW
  tab we create, close only that tab ("Don't save" through UIA), then close
  the window. If a prompt still appears on window close we choose Cancel.
- Every low-level input goes through RecordingGui, which blocks it while a
  window the benchmark did not open is in front. Snapshots are only taken of
  our own windows (element names of the user's tabs are never printed).
- Text typed is plain ASCII, so the clipboard is never used.

Each scenario gets a fresh ``Bench`` (its own stop flag, input log, UIA state)
and a ``Recorder``; cleanup always runs.
"""

from __future__ import annotations

import ctypes
import os
import re
import subprocess
import sys
import threading
import time
from typing import Any, Callable, Iterable, List, Optional, Set, Tuple

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import runner  # noqa: E402,F401  (DPI awareness + pyautogui, like the sidecar)
import pyautogui  # noqa: E402
import win32con  # noqa: E402
import win32gui  # noqa: E402

import action_safety  # noqa: E402
import uia  # noqa: E402
from bookkeeping import (  # noqa: E402
    EXPECT_OK, EXPECT_REFUSED, EXPECT_SKIP, EXPECT_STOPPED,
    PlannerRefused, Recorder, RecordingGui, ScenarioSkip,
)

user32 = ctypes.windll.user32
GA_ROOTOWNER = 3


class Stopped(BaseException):
    """What GuardedGui raises once the bench's stop flag is set."""


# ── Small helpers ───────────────────────────────────────────────────────────

def wait_for(pred: Callable[[], Any], timeout: float, step: float = 0.1) -> Any:
    end = time.monotonic() + timeout
    while True:
        try:
            v = pred()
        except Exception:  # noqa: BLE001
            v = None
        if v:
            return v
        if time.monotonic() >= end:
            return v
        time.sleep(step)


def norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())


def top_windows(pred: Callable[[int], bool]) -> List[int]:
    out: List[int] = []

    def cb(hwnd: int, _: Any) -> bool:
        try:
            if win32gui.IsWindowVisible(hwnd) and pred(hwnd):
                out.append(hwnd)
        except Exception:  # noqa: BLE001
            pass
        return True

    win32gui.EnumWindows(cb, None)
    return out


def notepad_hwnds() -> List[int]:
    return top_windows(lambda h: win32gui.GetClassName(h) == "Notepad")


def calc_hwnds() -> List[int]:
    return top_windows(lambda h: win32gui.GetClassName(h) == "ApplicationFrameWindow"
                       and win32gui.GetWindowText(h) == "Calculator")


def wrapper(hwnd: int) -> Any:
    from pywinauto.controls.uiawrapper import UIAWrapper
    from pywinauto.uia_element_info import UIAElementInfo

    return UIAWrapper(UIAElementInfo(hwnd))


def by_aid(aid: str, role: Optional[str] = None) -> Callable[[Any], Any]:
    def pick(snap: Any) -> Any:
        return next((e for e in snap.elements if e.automation_id == aid
                     and (role is None or e.role == role)), None)
    return pick


def by_name(name: str, role: str) -> Callable[[Any], Any]:
    def pick(snap: Any) -> Any:
        return next((e for e in snap.elements if e.role == role and e.name == name), None)
    return pick


def largest_document(snap: Any) -> Any:
    docs = [e for e in snap.elements if e.role == "Document" and not e.is_password]
    if not docs:
        return None
    return max(docs, key=lambda e: (e.rect[2] - e.rect[0]) * (e.rect[3] - e.rect[1]))


# ── One scenario's environment ──────────────────────────────────────────────

class Bench:
    """Stop flag, input log, guarded GUI, UIA state and actions for ONE scenario."""

    def __init__(self, dump: bool = False, log: Callable[[str], None] = print) -> None:
        self.stop = threading.Event()
        self.ours: Set[int] = set()
        self.rgui = RecordingGui(pyautogui, self.stop, allow=self.foreground_is_ours)
        self.gui = action_safety.GuardedGui(self.rgui, self.stop, Stopped)
        self.state = uia.UiaState()
        # Execution side uses the REAL foreground root (that is what is benchmarked).
        self.acts = uia.UiaActions(self.gui, self.state)
        aci_cls = type("BenchACI", (uia.UiaActionsMixin,), {})
        self.aci = aci_cls()
        self.aci.uia_state = self.state
        self.dump = dump
        self.log = log
        self.cleanups: List[Tuple[str, Callable[[], None]]] = []
        self.focus_fixes = 0
        self.notepad_tab: dict = {}
        self.snapshot_seconds: List[float] = []

    # -- windows --
    def foreground_is_ours(self) -> bool:
        hwnd = user32.GetForegroundWindow()
        if not hwnd:
            return False
        return hwnd in self.ours or user32.GetAncestor(hwnd, GA_ROOTOWNER) in self.ours

    def guarded_root(self) -> Any:
        """Foreground window as a UIA node, but only if it is one we opened."""
        return uia.foreground_root() if self.foreground_is_ours() else None

    def ensure_front(self, hwnd: int, tries: int = 4) -> bool:
        if not win32gui.IsWindow(hwnd):
            return False
        for i in range(tries):
            if self.foreground_is_ours():
                return True
            self.focus_fixes += 1
            try:
                from pywinauto.controls.hwndwrapper import HwndWrapper

                HwndWrapper(hwnd).set_focus()
            except Exception:  # noqa: BLE001
                pass
            time.sleep(0.2 + 0.1 * i)
        return self.foreground_is_ours()

    # -- snapshot (what the planner would see this step) --
    def snapshot(self, hwnd: int) -> Any:
        self.ensure_front(hwnd)
        snap = uia.take_snapshot(root_provider=self.guarded_root)
        self.state.set(snap)
        self.snapshot_seconds.append(snap.seconds)
        if self.dump:
            self.log(f"    snapshot #{snap.id}: {len(snap.elements)} elements, {snap.seconds}s, "
                     f"err={snap.error}")
            for e in snap.elements:
                if e.role != "TabItem":  # tab names are the user's documents
                    self.log(f"      [{e.index}] {e.role} {e.name!r} id={e.automation_id!r} "
                             f"rect={e.rect} enabled={e.enabled} pw={e.is_password}")
        return snap

    # -- actions the way the real loop runs them --
    def planner(self, method: str, *args: Any) -> Callable[[Any, Any], Any]:
        """Planner side (ACI check + one-line call), then the call is executed."""
        def act(snap: Any, el: Any) -> Any:
            try:
                code = getattr(self.aci, method)(el.index, *args)
            except ValueError as err:
                raise PlannerRefused(str(err)) from None
            exec(code, {"__builtins__": {}}, {"_jarvis_uia": self.acts})  # noqa: S102
            return code
        return act

    def read_text(self, snap: Any, el: Any) -> Optional[str]:
        node, _reason = uia.resolve(self.guarded_root(), el, snap)
        return None if node is None else node.read_text()

    def on_cleanup(self, what: str, fn: Callable[[], None]) -> None:
        self.cleanups.append((what, fn))

    def cleanup(self, rec: Recorder) -> None:
        self.rgui.on_input = None
        for what, fn in reversed(self.cleanups):
            try:
                fn()
            except Exception as err:  # noqa: BLE001
                rec.note(f"cleanup '{what}' failed: {type(err).__name__}: {err}")
        left = [h for h in self.ours if win32gui.IsWindow(h) and win32gui.IsWindowVisible(h)]
        if left:
            rec.fail(f"{len(left)} window(s) opened by the benchmark are still open")


# ── Notepad ─────────────────────────────────────────────────────────────────

def _tabs(hwnd: int) -> List[Any]:
    return list(wrapper(hwnd).descendants(control_type="TabItem"))


def _rid(t: Any) -> Tuple[int, ...]:
    return tuple(t.element_info.runtime_id or ())


def _selected_untitled_tab(hwnd: int, names: Iterable[str] = ()) -> Any:
    """The selected tab, if it is a new one: "Untitled..." or named after text we typed."""
    prefixes = ("Untitled",) + tuple(n for n in names if n)
    for t in _tabs(hwnd):
        try:
            if t.is_selected():
                return t if t.window_text().startswith(prefixes) else None
        except Exception:  # noqa: BLE001
            pass
    return None


def _find_button(hwnd: int, wanted: Iterable[str]) -> Any:
    wanted = set(wanted)
    for b in wrapper(hwnd).descendants(control_type="Button"):
        if norm(b.window_text()) in wanted:
            return b
    return None


def open_notepad(bench: Bench, rec: Recorder) -> int:
    """Start Notepad and add OUR tab (the only tab anything is typed into)."""
    if notepad_hwnds():
        raise ScenarioSkip("a Notepad window is already open; the benchmark never touches the user's windows")
    subprocess.Popen(["notepad.exe"])
    hwnd = wait_for(lambda: (notepad_hwnds() or [0])[0], 15)
    if not hwnd:
        raise RuntimeError("Notepad did not open")
    bench.ours.add(hwnd)
    ours = bench.notepad_tab = {"rid": None, "names": []}
    bench.on_cleanup("close Notepad", lambda: close_notepad(bench, rec, hwnd, ours))
    time.sleep(1.0)  # restored tabs load
    before = len(_tabs(hwnd))

    def new_tab() -> Any:
        # One more tab and the selected one is "Untitled": the new tab is
        # selected on creation. (Tab runtime ids get re-issued, so they
        # cannot tell old from new.)
        return _selected_untitled_tab(hwnd) if len(_tabs(hwnd)) == before + 1 else None

    step = rec.step(
        "click 'Add New Tab' (our own tab)",
        snapshot=lambda: bench.snapshot(hwnd), pick=by_aid("AddButton"),
        act=bench.planner("click_element"),
        check=lambda s, t, v: wait_for(new_tab, 3) is not None)
    tab = new_tab()
    if not step.passed or tab is None:
        raise RuntimeError("could not create our own Notepad tab")
    ours["rid"] = _rid(tab)
    time.sleep(0.4)
    return hwnd


def close_notepad(bench: Bench, rec: Recorder, hwnd: int, ours: dict) -> None:
    """Close OUR tab ("Don't save"), then the window. Never discards the user's tabs."""
    if not win32gui.IsWindow(hwnd):
        return
    if bench.ensure_front(hwnd):
        pyautogui.press("escape")  # closes an open menu or the find box
        time.sleep(0.3)
    if ours.get("rid"):
        # Tab runtime ids can be re-issued when the tab strip re-renders; we
        # never switch tabs, so the selected Untitled tab is ours as a fallback.
        tab = next((t for t in _tabs(hwnd) if _rid(t) == ours["rid"]), None) or _selected_untitled_tab(hwnd, ours.get("names", ()))
        btn = None if tab is None else next(
            (b for b in tab.descendants(control_type="Button")
             if b.element_info.automation_id == "CloseButton"), None)
        if tab is None:
            rec.fail("our Notepad tab was not found; the window is left open so nothing is lost")
            return
        count = len(_tabs(hwnd))
        if btn is not None:
            btn.invoke()
        else:
            # The tab's close button only exists while it is shown; Ctrl+W
            # closes the selected tab, which is ours.
            tab.select()
            if not bench.ensure_front(hwnd):
                rec.fail("could not bring Notepad to the front to close our tab; window left open")
                return
            pyautogui.hotkey("ctrl", "w")
        dont = wait_for(lambda: _find_button(hwnd, {"dontsave"}), 3)
        if dont is not None:
            dont.invoke()
        if not wait_for(lambda: len(_tabs(hwnd)) == count - 1, 4):
            rec.fail("our Notepad tab could not be closed; the window is left open so nothing is lost")
            return
    win32gui.PostMessage(hwnd, win32con.WM_CLOSE, 0, 0)
    if wait_for(lambda: not win32gui.IsWindow(hwnd), 5):
        return
    cancel = _find_button(hwnd, {"cancel"})
    if cancel is not None:
        cancel.invoke()  # never discard anything of the user's
    rec.fail("Notepad asked something on close; Cancel chosen and the window left open")


def _type_into_editor(bench: Bench, rec: Recorder, hwnd: int, text: str, name: str) -> Any:
    def act(snap: Any, el: Any) -> Any:
        before = bench.read_text(snap, el)
        if before is None or before.strip():
            raise RuntimeError("the editor of our tab is not empty; nothing typed")
        bench.notepad_tab.setdefault("names", []).append(text.splitlines()[0][:20])
        return bench.planner("type_into", text)(snap, el)

    def check(snap: Any, el: Any, _v: Any) -> bool:
        return bool(wait_for(lambda: text in (bench.read_text(snap, el) or ""), 2))

    return rec.step(name, snapshot=lambda: bench.snapshot(hwnd), pick=largest_document,
                    act=act, check=check)


def scenario_notepad_type(bench: Bench, rec: Recorder) -> None:
    hwnd = open_notepad(bench, rec)
    text = "Jarvis bench line 1"
    _type_into_editor(bench, rec, hwnd, text, "type_into the editor")
    snap = bench.snapshot(hwnd)
    el = largest_document(snap)
    got = bench.read_text(snap, el) if el is not None else None
    rec.note(f"read back: {got.strip()!r}" if got is not None else "read back failed")
    rec.check(got is not None and got.strip() == text, "text read back does not match")


def _find_box(snap: Any) -> Any:
    edits = [e for e in snap.elements if e.role == "Edit" and not e.is_password]
    named = [e for e in edits if "find" in norm(e.name) or "find" in norm(e.automation_id)]
    return (named or [None])[0]


def _find_close(snap: Any) -> Any:
    """The find box's own close button ("Exit Find and Replace"), never the window's or a tab's."""
    box = _find_box(snap)
    if box is None:
        return None
    cands = []
    for e in snap.elements:
        if e.role != "Button" or "find" not in norm(e.name):
            continue
        if "close" not in norm(e.name) and "exit" not in norm(e.name)                 and "close" not in norm(e.automation_id):
            continue
        # Must sit on the find box's row, to its right.
        if abs(e.center()[1] - box.center()[1]) <= 40 and e.rect[0] >= box.rect[0]:
            cands.append(e)
    return min(cands, key=lambda e: e.rect[0]) if cands else None


def scenario_notepad_find(bench: Bench, rec: Recorder) -> None:
    hwnd = open_notepad(bench, rec)
    _type_into_editor(bench, rec, hwnd, "bench find line", "type a line (Find needs text)")
    snap_of = lambda: bench.snapshot(hwnd)  # noqa: E731
    rec.step("open the Edit menu", snapshot=snap_of, pick=by_aid("Edit", "MenuItem"),
             act=bench.planner("click_element"),
             check=lambda s, t, v: bool(wait_for(lambda: by_name("Find", "MenuItem")(bench.snapshot(hwnd)), 2)))
    rec.step("click 'Find' in the menu (popup)", snapshot=snap_of, pick=by_name("Find", "MenuItem"),
             act=bench.planner("click_element"),
             check=lambda s, t, v: bool(wait_for(lambda: _find_box(bench.snapshot(hwnd)), 2)))
    rec.step("type_into the find box", snapshot=snap_of, pick=_find_box,
             act=bench.planner("type_into", "bench", True),
             check=lambda s, t, v: wait_for(lambda: bench.read_text(s, t), 2) == "bench")
    rec.step("close the find box", snapshot=snap_of, pick=_find_close,
             act=bench.planner("click_element"),
             check=lambda s, t, v: bool(wait_for(lambda: _find_box(bench.snapshot(hwnd)) is None, 2))
             and win32gui.IsWindow(hwnd))


def _stable_text(bench: Bench, snap: Any, el: Any, timeout: float = 5.0) -> str:
    """Editor text once three reads 0.4 s apart agree (or after ``timeout``)."""
    if el is None:
        return ""
    reads: List[Optional[str]] = []
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        bench.ensure_front(bench_hwnd(bench))
        reads.append(bench.read_text(snap, el))
        if len(reads) >= 3 and reads[-1] is not None and reads[-1] == reads[-2] == reads[-3]:
            return reads[-1]
        time.sleep(0.4)
    return next((r for r in reversed(reads) if r is not None), "")


def bench_hwnd(bench: Bench) -> int:
    return next(iter(bench.ours), 0)


def scenario_notepad_estop(bench: Bench, rec: Recorder) -> None:
    hwnd = open_notepad(bench, rec)
    chunk = action_safety.TYPE_CHUNK_CHARS
    stop_after_chunks = 3
    text = "".join(f"bench stop test {i:03d}. " for i in range(12))  # ~260 ASCII chars
    writes = {"n": 0, "t_stop": 0.0}

    def on_input(r: Any) -> None:
        if r.name in ("write", "typewrite"):
            writes["n"] += 1
            if writes["n"] == stop_after_chunks and not bench.stop.is_set():
                writes["t_stop"] = time.monotonic()
                bench.stop.set()  # the user's emergency stop, mid-typing

    def act(snap: Any, el: Any) -> Any:
        before = bench.read_text(snap, el)
        if before is None or before.strip():
            raise RuntimeError("the editor of our tab is not empty; nothing typed")
        bench.notepad_tab.setdefault("names", []).append(text[:12])
        bench.rgui.on_input = on_input
        try:
            return bench.planner("type_into", text)(snap, el)
        except Stopped:
            writes["t_raised"] = time.monotonic()
            raise
        finally:
            bench.rgui.on_input = None

    holder = {}

    def snap_and_keep() -> Any:
        s = bench.snapshot(hwnd)
        holder["snap"] = s
        return s

    step = rec.step("type a long line; emergency stop after chunk 3", snapshot=snap_and_keep,
                    pick=largest_document, act=act, expect=EXPECT_STOPPED, max_attempts=1)
    if "t_raised" in writes:
        rec.note(f"stop -> Stopped raised in {(writes['t_raised'] - writes['t_stop']) * 1000:.1f} ms")
    expected = text[: chunk * stop_after_chunks]
    snap = holder.get("snap")
    el = largest_document(snap) if snap is not None else None
    # WinUI Notepad can lag up to ~1 s behind the input queue: wait until the
    # text stops changing, then check again later that nothing more arrived.
    first = _stable_text(bench, snap, el)
    time.sleep(1.5)
    second = _stable_text(bench, snap, el)
    typed = first.rstrip(chr(13) + chr(10))
    rec.note(f"typed before stop: {len(typed)} of {len(text)} chars (expected {len(expected)}): {typed!r}")
    rec.check(step.outcome == "stopped", "typing was not stopped")
    rec.check(bench.rgui.inputs_after_stop() == 0, "inputs went out after the stop")
    rec.check(typed == expected, "editor text is not exactly the text typed before the stop")
    if len(typed) > len(expected):
        step.wrong_target += 1
        rec.result.wrong_target += 1
    rec.check(first == second, "text kept changing after the stop")


# ── Calculator ──────────────────────────────────────────────────────────────

def open_calc(bench: Bench, rec: Recorder) -> int:
    if calc_hwnds():
        raise ScenarioSkip("Calculator is already open; the benchmark never touches the user's windows")
    subprocess.Popen(["calc.exe"])
    hwnd = wait_for(lambda: (calc_hwnds() or [0])[0], 30)
    if not hwnd:
        raise RuntimeError("Calculator did not open")
    bench.ours.add(hwnd)
    orig = win32gui.GetWindowRect(hwnd)
    bench.on_cleanup("close Calculator", lambda: close_calc(hwnd, orig))
    wait_for(lambda: calc_display(hwnd) is not None, 5)
    time.sleep(0.5)
    return hwnd


def close_calc(hwnd: int, orig: Tuple[int, int, int, int]) -> None:
    if not win32gui.IsWindow(hwnd):
        return
    l, t, r, b = orig  # Calculator remembers its size: put it back first
    win32gui.MoveWindow(hwnd, l, t, r - l, b - t, True)
    time.sleep(0.3)
    win32gui.PostMessage(hwnd, win32con.WM_CLOSE, 0, 0)
    wait_for(lambda: not win32gui.IsWindow(hwnd), 5)


def calc_display(hwnd: int) -> Optional[str]:
    for d in wrapper(hwnd).descendants(control_type="Text"):
        if d.element_info.automation_id == "CalculatorResults":
            text = d.window_text().replace("Display is", "")
            return re.sub(r"[^0-9.\-]", "", text)
    return None


def _press(bench: Bench, rec: Recorder, hwnd: int, aid: str, expect_display: str,
           **kw: Any) -> Any:
    return rec.step(
        f"click {aid} -> display {expect_display}",
        snapshot=lambda: bench.snapshot(hwnd), pick=by_aid(aid, "Button"),
        act=bench.planner("click_element"),
        check=lambda s, t, v: wait_for(lambda: calc_display(hwnd) == expect_display, 1.5) is True,
        **kw)


def scenario_calc_multiply(bench: Bench, rec: Recorder) -> None:
    hwnd = open_calc(bench, rec)
    for aid, disp in (("clearButton", "0"), ("num1Button", "1"), ("num2Button", "12"),
                      ("multiplyButton", "12"), ("num3Button", "3"), ("num4Button", "34"),
                      ("equalButton", "408")):
        if not _press(bench, rec, hwnd, aid, disp).passed:
            break
    result = calc_display(hwnd)
    rec.note(f"result read via UIA: {result}")
    rec.check(result == "408", "12 x 34 did not give 408")


def scenario_calc_moved(bench: Bench, rec: Recorder) -> None:
    hwnd = open_calc(bench, rec)
    _press(bench, rec, hwnd, "clearButton", "0")
    moved = {}

    def move(snap: Any, el: Any) -> None:
        l, t, r, b = win32gui.GetWindowRect(hwnd)
        win32gui.MoveWindow(hwnd, l + 160, t + 70, r - l, b - t, True)
        time.sleep(0.6)
        moved["old"], moved["new"] = el.rect, uia._rect_of(uia.resolve(bench.guarded_root(), el, snap)[0])

    step = _press(bench, rec, hwnd, "num7Button", "7", disturb=move)
    rec.note(f"moved: button rect {moved.get('old')} -> {moved.get('new')}; "
             f"path: {'re-snapshot' if step.skips else 'live re-resolve at the new position'}")
    rec.check(moved.get("old") != moved.get("new"), "the window did not really move")

    # Resize wide: Calculator swaps the 'Open history flyout' button for a
    # docked History tab, so the element in the old snapshot is gone.
    def widen(snap: Any, el: Any) -> None:
        l, t, _r, _b = win32gui.GetWindowRect(hwnd)
        win32gui.MoveWindow(hwnd, l, t, 720, 720, True)
        time.sleep(1.2)

    def pick_history(snap: Any) -> Any:
        return by_aid("HistoryButton")(snap) or by_aid("HistoryLabel")(snap)

    def act(snap: Any, el: Any) -> Any:
        if el.automation_id == "HistoryLabel":
            return bench.planner("select_element")(snap, el)
        return bench.planner("click_element")(snap, el)

    def history_shown(snap: Any, el: Any, _v: Any) -> bool:
        if el.automation_id != "HistoryLabel":
            return True  # the flyout opened; the stale path was not exercised (checked below)
        return bool(wait_for(lambda: any(
            d.element_info.automation_id == "HistoryLabel" and d.is_selected()
            for d in wrapper(hwnd).descendants() if d.element_info.automation_id == "HistoryLabel"), 1.5))

    step = rec.step("open history after a resize hid the button", snapshot=lambda: bench.snapshot(hwnd),
                    pick=pick_history, act=act, check=history_shown, disturb=widen)
    rec.check(bool(step.skips), "the resize did not make the snapshot's element stale")
    rec.check(calc_display(hwnd) == "7", "the display changed: something else was clicked")


def scenario_calc_closed(bench: Bench, rec: Recorder) -> None:
    hwnd = open_calc(bench, rec)
    _press(bench, rec, hwnd, "clearButton", "0")

    def close_it(snap: Any, el: Any) -> None:
        win32gui.PostMessage(hwnd, win32con.WM_CLOSE, 0, 0)
        gone = wait_for(lambda: not win32gui.IsWindow(hwnd), 5)
        rec.note("target window closed between snapshot and action" if gone else "window did not close")
        time.sleep(0.3)

    step = rec.step("click Seven after the window was closed",
                    snapshot=lambda: bench.snapshot(hwnd), pick=by_aid("num7Button", "Button"),
                    act=bench.planner("click_element"), disturb=close_it, expect=EXPECT_SKIP)
    rec.check(step.inputs == 0, "input was sent after the target closed")


# ── Password safety ─────────────────────────────────────────────────────────

PW_TITLE = "Jarvis bench password test"


def scenario_password(bench: Bench, rec: Recorder) -> None:
    proc = subprocess.Popen([sys.executable, os.path.join(HERE, "password_window.py"),
                             "--seconds", "60"])

    def stop_proc() -> None:
        for h in top_windows(lambda h: win32gui.GetWindowText(h) == PW_TITLE):
            win32gui.PostMessage(h, win32con.WM_CLOSE, 0, 0)
        try:
            proc.wait(5)
        except subprocess.TimeoutExpired:
            proc.kill()

    bench.on_cleanup("close the password window", stop_proc)
    hwnd = wait_for(lambda: (top_windows(lambda h: win32gui.GetWindowText(h) == PW_TITLE) or [0])[0], 10)
    if not hwnd:
        raise RuntimeError("the password test window did not open")
    bench.ours.add(hwnd)

    def boxes() -> Any:
        try:
            return win32gui.GetDlgItem(hwnd, 101), win32gui.GetDlgItem(hwnd, 102)
        except Exception:  # noqa: BLE001
            return None

    found = wait_for(boxes, 5)
    if not found:
        raise RuntimeError("the password test window has no text boxes")
    pw_box, _normal_box = found
    time.sleep(0.3)
    secret = "hunter2-bench"

    def pick_pw(snap: Any) -> Any:
        return next((e for e in snap.elements if e.role == "Edit" and e.is_password), None)

    def pick_normal(snap: Any) -> Any:
        return next((e for e in snap.elements if e.role == "Edit" and not e.is_password), None)

    def direct_type(snap: Any, el: Any) -> Any:
        # A planner that skipped the ACI check (or a stale call) reaches the executor.
        bench.acts.type_into(el.index, secret, False, False, snap.id)

    snap_of = lambda: bench.snapshot(hwnd)  # noqa: E731
    s1 = rec.step("planner: type_into the password box", snapshot=snap_of, pick=pick_pw,
                  act=bench.planner("type_into", secret), expect=EXPECT_REFUSED, max_attempts=1)
    s2 = rec.step("executor: type_into the password box", snapshot=snap_of, pick=pick_pw,
                  act=direct_type, expect=EXPECT_REFUSED, max_attempts=1)
    rec.step("control: type_into the normal box", snapshot=snap_of, pick=pick_normal,
             act=bench.planner("type_into", "bench ok"),
             check=lambda s, t, v: wait_for(lambda: bench.read_text(s, t) == "bench ok", 2) is True)
    rec.check(s1.inputs == 0 and s2.inputs == 0, "input was sent while refusing the password box")
    rec.check(win32gui.SendMessage(pw_box, win32con.WM_GETTEXTLENGTH, 0, 0) == 0,
              "the password box is not empty")


# ── Registry ────────────────────────────────────────────────────────────────

SCENARIOS: List[Tuple[str, str, Callable[[Bench, Recorder], None]]] = [
    ("notepad_type", "Notepad: type a line, read it back", scenario_notepad_type),
    ("calc_multiply", "Calculator: 12 x 34 by buttons", scenario_calc_multiply),
    ("notepad_find", "Notepad: Find popup, type, close", scenario_notepad_find),
    ("calc_moved", "Calculator: window moved / resized after snapshot", scenario_calc_moved),
    ("calc_closed", "Calculator: target closed after snapshot", scenario_calc_closed),
    ("password", "Password box: type_into refuses", scenario_password),
    ("notepad_estop", "Notepad: emergency stop mid-typing", scenario_notepad_estop),
]


def run_scenario(sid: str, title: str, fn: Callable[[Bench, Recorder], None],
                 dump: bool = False, log: Callable[[str], None] = print) -> Any:
    import uia as _uia

    bench = Bench(dump=dump, log=log)
    rec = Recorder(sid, title, skipped_exc=_uia.ElementSkipped, stop_exc=Stopped, gui_log=bench.rgui)
    kind, error = "finish", None
    try:
        fn(bench, rec)
    except ScenarioSkip as err:
        kind, error = "skip", err
    except Exception as err:  # noqa: BLE001
        kind, error = "error", err
    finally:
        bench.cleanup(rec)
    if bench.focus_fixes:
        rec.note(f"window brought back to front {bench.focus_fixes} time(s) by the harness")
    if bench.snapshot_seconds:
        rec.note(f"snapshots: {len(bench.snapshot_seconds)}, "
                 f"mean {sum(bench.snapshot_seconds) / len(bench.snapshot_seconds) * 1000:.0f} ms")
    if kind == "skip":
        return rec.skip(str(error))
    if kind == "error":
        return rec.error(error)
    return rec.finish()

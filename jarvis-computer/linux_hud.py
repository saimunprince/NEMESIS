"""The computer-control HUD on a Linux desktop: the Linux side of overlay_hud.py.

Runs on the SYSTEM Python with Tk (`/usr/bin/python3 -I linux_hud.py`), started by the app
(electron/services/computer-overlay.js, launch picked by electron/platform/hud.js). It speaks the same
line protocol as overlay_hud.py, so the app's state, marks and walkthrough logic are used unchanged:

    stdin   {"cmd":"state","state":{...}}  {"cmd":"hide"}  {"cmd":"marks","marks":{...}}
            {"cmd":"pointer","pointer":{...}|null}  {"cmd":"recording",...,"seq":n}  {"cmd":"shutdown"}  {"cmd":"ping"}
    stdout  {"event":"ready",...}  {"event":"layout","pill":[x,y,w,h],"panel":null}
            {"event":"stop","id":"t1","via":"esc"}  {"event":"guide_stop","via":"esc"}
            {"event":"pointer","action":"next"|"done"}  {"event":"recording","seq":n,"shown":false}
            {"event":"unavailable","reason":"..."}   (Tk missing or no X display: the app runs without a HUD)

What it shows: a small status pill at the top middle of the main screen (the task's step and the latest
thought, or how it ended), a ring where the next input goes (the engine's own target and ripple marks),
a red ring with the reason when a check refused an input, and the "show me how" card with Next / Done.

What Linux does not allow, said here so nobody assumes otherwise:
  - The HUD is in screen pictures. Linux has no way to keep a window out of a capture (Windows uses
    WDA_EXCLUDEFROMCAPTURE), so the pill is kept small and away from the middle of the screen.
  - Tk draws through X11. On a Wayland session it is an XWayland window: the compositor decides whether
    it stays on top and where it goes, and it may not follow the pointer across native windows.
  - Click-through: the pill and the ring take no focus and sit where little is clicked; the X server is
    not asked to make them input-transparent (that needs an X extension library Tk does not have).
  - Free drawing and the recording sign are not drawn here; the app does not offer them on Linux.

Esc-to-stop (EscWatch): only on an X11 session, and only while a task runs or a walkthrough ring shows.
It reads the X server's raw key events through the `xinput` tool (`xinput test-xi2 --root`, no root
needed) and ignores every key from the XTEST device, which is how xdotool (the hands on X11) sends keys:
the agent's own Esc never stops its task. Unlike Windows, the real Esc is not taken from the app in
front: it still reaches that app. On Wayland no program may read the keyboard outside its own window;
there the task stops with Ctrl+Alt+Esc (the app's global shortcut, through the desktop's portal where it
has one), from the app's window, or by voice.
"""

from __future__ import annotations

import json
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Set, Tuple

DONE_LABEL = {"done": "Done", "failed": "Couldn't finish", "error": "Error", "stopped": "Stopped",
              "interrupted": "Paused", "max_steps": "Step limit"}
LIVE = ("starting", "running", "stopping")
PILL_W, PILL_H = 420, 58
RING_D = 44
RING_W, RING_GAP = 4, 8   # the ring's line, and its distance from a control's edge
CARD_W, CARD_H = 300, 96
TEXT_MAX = 90


def emit(event: str, **fields: Any) -> None:
    sys.stdout.write(json.dumps({"event": event, **fields}, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def short(text: Any, limit: int = TEXT_MAX) -> str:
    t = " ".join(str(text or "").split())
    return t if len(t) <= limit else t[: limit - 1] + "…"


def pill_lines(state: Dict[str, Any], stop_hint: str = "Esc to stop") -> Tuple[str, str]:
    """(headline, detail) for the pill from the app's state snapshot. ("", "") = nothing to show.
    `stop_hint` names the stop key that really works here (Esc only where EscWatch can watch it)."""
    phase = str(state.get("phase") or "idle")
    if phase == "idle":
        return "", ""
    if phase == "done":
        label = DONE_LABEL.get(str(state.get("status") or "done"), "Done")
        n = state.get("steps") if state.get("steps") is not None else (state.get("step") or 0)
        return f"{label} · {n} step{'' if n == 1 else 's'}", short(state.get("summary") or state.get("task"))
    if phase == "starting":
        return f"Starting · {stop_hint}", short(state.get("task"))
    if phase == "stopping":
        return "Stopping…", short(state.get("task"))
    step = state.get("step") or 0
    total = state.get("maxSteps")
    head = f"Step {step} of {total}" if total else f"Step {step}"
    return f"{head} · {stop_hint}", short(state.get("thought") or state.get("task"))


def mark_point(marks: Dict[str, Any]) -> Optional[Tuple[int, int, str]]:
    """Where a ring goes for these marks, and its kind: a refusal (red) wins, then a ripple, then the target."""
    m = marks or {}
    refused = m.get("refused")
    if isinstance(refused, dict) and isinstance(refused.get("x"), (int, float)) and isinstance(refused.get("y"), (int, float)):
        return int(refused["x"]), int(refused["y"]), "refused"
    ripple = m.get("ripple")
    if isinstance(ripple, dict) and isinstance(ripple.get("x"), (int, float)) and isinstance(ripple.get("y"), (int, float)):
        return int(ripple["x"]), int(ripple["y"]), "ripple"
    target = m.get("target")
    points = target.get("points") if isinstance(target, dict) else None
    if isinstance(points, list) and points and isinstance(points[-1], (list, tuple)) and len(points[-1]) >= 2:
        return int(points[-1][0]), int(points[-1][1]), "target"
    ring = m.get("ring")
    rect = ring.get("rect") if isinstance(ring, dict) else None
    if isinstance(rect, list) and len(rect) == 4:
        return int((rect[0] + rect[2]) / 2), int((rect[1] + rect[3]) / 2), "ring"
    return None


# ── Esc on X11 ────────────────────────────────────────────────────────────────

_ID = re.compile(r"\bid=(\d+)\b")
_EVENT = re.compile(r"^EVENT type \d+ \((\w+)\)")
_DEVICE = re.compile(r"^\s*device:\s*(\d+)\s*\((\d+)\)")
_DETAIL = re.compile(r"^\s*detail:\s*(\d+)")
_KEYCODE = re.compile(r"^\s*keycode\s+(\d+)\s*=\s*(.*)$")
MODIFIER_SYMS = {"Shift_L", "Shift_R", "Control_L", "Control_R", "Alt_L", "Alt_R", "Super_L", "Super_R", "Meta_L", "Meta_R", "ISO_Level3_Shift"}


def xtest_ids(listing: str) -> Set[int]:
    """`xinput list --short` -> the ids of the XTEST devices (where xdotool's keys come from)."""
    return {int(m.group(1)) for line in listing.splitlines() if "XTEST" in line for m in [_ID.search(line)] if m}


def keycodes(table: str) -> Tuple[Set[int], Set[int]]:
    """`xmodmap -pke` -> (keycodes of Escape, keycodes of the modifiers). Escape defaults to 9 (evdev)."""
    esc: Set[int] = set()
    mods: Set[int] = set()
    for line in table.splitlines():
        m = _KEYCODE.match(line)
        if not m:
            continue
        syms = m.group(2).split()
        if syms and syms[0] == "Escape":
            esc.add(int(m.group(1)))
        if syms and syms[0] in MODIFIER_SYMS:
            mods.add(int(m.group(1)))
    return esc or {9}, mods or {37, 105, 50, 62, 64, 108, 133, 134}


class RawKeys:
    """Turns `xinput test-xi2 --root` output into "a real Esc, alone, was pressed" calls.

    Raw events carry `device: <device> (<source>)`. A key whose source is an XTEST device was sent by a
    program (xdotool): it never counts, and neither does it count as a held modifier. A key is tracked by
    its source device and key code, so the X server's second copy of a raw event (slave and master) and
    the keyboard's auto-repeat are one press."""

    def __init__(self, on_esc: Callable[[], None], xtest: Set[int], esc: Set[int], mods: Set[int]) -> None:
        self.on_esc, self.xtest, self.esc, self.mods = on_esc, set(xtest), set(esc), set(mods)
        self._kind = ""
        self._device: Optional[Tuple[int, int]] = None
        self._down: Set[Tuple[int, int]] = set()   # (source device, key code) held on a real keyboard

    def line(self, text: str) -> None:
        m = _EVENT.match(text)
        if m:
            self._kind, self._device = m.group(1), None
            return
        m = _DEVICE.match(text)
        if m:
            self._device = (int(m.group(1)), int(m.group(2)))
            return
        m = _DETAIL.match(text)
        if m and self._kind in ("RawKeyPress", "RawKeyRelease") and self._device is not None:
            source = self._device[1]
            self._kind, kind = "", self._kind
            if source not in self.xtest:   # a program's key never counts
                self._key(source, int(m.group(1)), kind == "RawKeyPress")

    def _key(self, source: int, code: int, down: bool) -> None:
        key = (source, code)
        if not down:
            self._down.discard(key)
            return
        if key in self._down:
            return   # the second copy of this press, or the key repeating
        self._down.add(key)
        if code in self.esc and not any(c in self.mods for _s, c in self._down):
            self.on_esc()


def esc_watch_route(env: Optional[Dict[str, str]] = None, which: Callable[[str], Optional[str]] = shutil.which) -> Tuple[bool, str]:
    """(can watch Esc, why not). X11 sessions only, with the `xinput` tool; never on Wayland."""
    env = os.environ if env is None else env
    if str(env.get("XDG_SESSION_TYPE", "")).lower() == "wayland" or env.get("WAYLAND_DISPLAY"):
        return False, "Wayland lets no program read the keyboard outside its own window; stop with Ctrl+Alt+Esc or from the app"
    if not env.get("DISPLAY"):
        return False, "no X display"
    if not which("xinput"):
        return False, "the xinput tool is not installed (package xinput on Ubuntu, xorg-xinput on Arch)"
    return True, ""


class EscWatch:
    """The `xinput test-xi2 --root` process while armed; RawKeys decides. Never raises."""

    def __init__(self, on_esc: Callable[[], None], which: Callable[[str], Optional[str]] = shutil.which,
                 run: Callable[..., Any] = subprocess.run, popen: Callable[..., Any] = subprocess.Popen) -> None:
        self.on_esc, self._which, self._run, self._popen = on_esc, which, run, popen
        self.proc: Any = None
        self.why = ""

    def _text(self, args: List[str]) -> str:
        try:
            return self._run(args, capture_output=True, text=True, timeout=5, check=False).stdout or ""
        except Exception:  # noqa: BLE001
            return ""

    def arm(self) -> bool:
        if self.proc is not None:
            return True
        ok, why = esc_watch_route(which=self._which)
        if not ok:
            self.why = why
            return False
        xinput = self._which("xinput") or "xinput"
        xmodmap = self._which("xmodmap")
        esc, mods = keycodes(self._text([xmodmap, "-pke"]) if xmodmap else "")
        raw = RawKeys(self.on_esc, xtest_ids(self._text([xinput, "list", "--short"])), esc, mods)
        stdbuf = self._which("stdbuf")
        args = ([stdbuf, "-oL"] if stdbuf else []) + [xinput, "test-xi2", "--root"]
        try:
            self.proc = self._popen(args, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL, text=True, bufsize=1)
        except OSError as err:
            self.why = f"xinput did not start ({err})"
            return False
        proc = self.proc

        def read() -> None:
            for text in proc.stdout:
                raw.line(text)

        threading.Thread(target=read, name="esc-watch", daemon=True).start()
        return True

    def disarm(self) -> None:
        proc, self.proc = self.proc, None
        if proc is not None:
            try:
                proc.terminate()
            except Exception:  # noqa: BLE001
                pass


# ── The core: protocol in, events and drawing out ────────────────────────────

class HudCore:
    """Everything but Tk: keeps the state, decides what the view shows and what goes back to the app."""

    def __init__(self, view: Any, esc: Any, out: Callable[..., None] = emit, esc_ok: bool = True) -> None:
        self.view, self.esc, self.out = view, esc, out
        self.stop_hint = "Esc to stop" if esc_ok else "Ctrl+Alt+Esc to stop"
        self.state: Dict[str, Any] = {"phase": "idle"}
        self.marks: Dict[str, Any] = {}
        self.pointer: Optional[Dict[str, Any]] = None
        self.running = True

    def _ring_up(self) -> bool:
        return isinstance(self.marks.get("ring"), dict)

    def _guard(self) -> None:
        if self.state.get("phase") in LIVE or self._ring_up():
            self.esc.arm()
        else:
            self.esc.disarm()

    def apply(self, msg: Dict[str, Any]) -> None:
        cmd = msg.get("cmd")
        if cmd == "state":
            self.state = msg.get("state") if isinstance(msg.get("state"), dict) else {"phase": "idle"}
            self._guard()
            head, detail = pill_lines(self.state, self.stop_hint)
            if head:
                self.view.pill(head, detail, str(self.state.get("status") or ""))
            else:
                self.view.hide_pill()
        elif cmd == "hide":
            self.state, self.marks = {"phase": "idle"}, {k: v for k, v in self.marks.items() if k == "ring"}
            self.view.hide_pill()
            self._show_marks()
            self._guard()
        elif cmd == "marks":
            self.marks = msg.get("marks") if isinstance(msg.get("marks"), dict) else {}
            self._show_marks()
            self._guard()
        elif cmd == "pointer":
            p = msg.get("pointer")
            self.pointer = p if isinstance(p, dict) and isinstance(p.get("steps"), list) and p["steps"] else None
            self._show_pointer()
            self._guard()
        elif cmd == "recording":
            seq = msg.get("seq")
            if isinstance(seq, int) and not isinstance(seq, bool):
                self.out("recording", seq=seq, shown=False)   # never drawn here: said, not assumed
        elif cmd == "esc_key":
            if self.state.get("phase") in ("starting", "running"):
                self.out("stop", id=self.state.get("id"), via="esc")
            elif isinstance(self.marks.get("ring"), dict):
                self.out("guide_stop", via="esc")
        elif cmd == "pointer_action":
            self.out("pointer", action=str(msg.get("action") or "done"))
        elif cmd == "shutdown":
            self.running = False
            self.esc.disarm()
        elif cmd == "ping":
            self.out("pong")

    def _show_marks(self) -> None:
        spot = mark_point(self.marks)
        refused = self.marks.get("refused") if isinstance(self.marks.get("refused"), dict) else None
        if spot is None:
            self.view.hide_ring()
        else:
            x, y, kind = spot
            if kind == "ring":   # a walkthrough's step: round the whole control
                left, top, right, bottom = self.marks["ring"]["rect"]
                self.view.ring(x, y, kind, int(right - left) + 2 * RING_GAP, int(bottom - top) + 2 * RING_GAP)
            else:
                self.view.ring(x, y, kind)
        if refused and self.state.get("phase") in LIVE:
            self.view.pill("Refused", short(refused.get("reason")), "bad")
        ring = self.marks.get("ring")
        if isinstance(ring, dict) and self.pointer is None:
            self.view.card(f"Step {int(ring.get('index', 0)) + 1} of {ring.get('total') or '?'}", short(ring.get("label") or ring.get("say")), None)
        elif self.pointer is None:
            self.view.hide_card()

    def _show_pointer(self) -> None:
        if self.pointer is None:
            self.view.hide_card()
            if mark_point(self.marks) is None:
                self.view.hide_ring()
            return
        steps = self.pointer["steps"]
        index = max(0, min(int(self.pointer.get("index") or 0), len(steps) - 1))
        step = steps[index] if isinstance(steps[index], dict) else {}
        if isinstance(step.get("x"), (int, float)) and isinstance(step.get("y"), (int, float)):
            self.view.ring(int(step["x"]), int(step["y"]), "ring")
        last = index >= len(steps) - 1
        self.view.card(f"Step {index + 1} of {len(steps)}", short(step.get("label")), ["done"] if last else ["done", "next"])


# ── Tk ───────────────────────────────────────────────────────────────────────

COLORS = {"": "#5b8cff", "ok": "#3fb950", "done": "#3fb950", "bad": "#f85149", "failed": "#f85149", "error": "#f85149",
          "warn": "#d29922", "stopped": "#d29922", "interrupted": "#d29922", "max_steps": "#d29922",
          "target": "#5b8cff", "ripple": "#5b8cff", "refused": "#f85149", "ring": "#ffb000"}


class TkView:
    """Three small borderless always-on-top windows: the pill, the ring and the card."""

    def __init__(self, tk: Any, root: Any, q: "queue.Queue[Any]") -> None:
        self.tk, self.root, self.q = tk, root, q
        self.sw, self.sh = root.winfo_screenwidth(), root.winfo_screenheight()
        self._pill = self._window(PILL_W, PILL_H, (self.sw - PILL_W) // 2, 8)
        self._pill_canvas = tk.Canvas(self._pill, width=PILL_W, height=PILL_H, bg="#16181d", highlightthickness=0)
        self._pill_canvas.pack()
        # Four thin bars, nothing in the middle: a window over the control would hide its name and take the click.
        self._ring = [self._window(RING_W, RING_W, 0, 0) for _side in range(4)]
        self._card = self._window(CARD_W, CARD_H, 0, 0, alpha=0.96)
        self._card_title = tk.Label(self._card, fg="#ffffff", bg="#16181d", font=("Sans", 10, "bold"), anchor="w")
        self._card_text = tk.Label(self._card, fg="#d0d4dc", bg="#16181d", font=("Sans", 10), anchor="w", wraplength=CARD_W - 20, justify="left")
        self._card_buttons = tk.Frame(self._card, bg="#16181d")
        self._card.configure(bg="#16181d")
        self._card_title.pack(fill="x", padx=10, pady=(8, 0))
        self._card_text.pack(fill="x", padx=10)
        self._card_buttons.pack(anchor="e", padx=10, pady=6)
        self._layout_sent: Optional[List[int]] = None

    def _window(self, w: int, h: int, x: int, y: int, alpha: float = 0.92) -> Any:
        win = self.tk.Toplevel(self.root)
        win.overrideredirect(True)
        win.geometry(f"{w}x{h}+{x}+{y}")
        for attr, value in (("-topmost", True), ("-alpha", alpha), ("-type", "notification")):
            try:
                win.attributes(attr, value)
            except Exception:  # noqa: BLE001 - not every window manager knows every hint
                pass
        win.withdraw()
        return win

    def pill(self, head: str, detail: str, status: str) -> None:
        c = self._pill_canvas
        c.delete("all")
        color = COLORS.get(status, COLORS[""])
        c.create_oval(14, 22, 26, 34, fill=color, outline="")
        c.create_text(36, 18, text=head, anchor="w", fill="#ffffff", font=("Sans", 10, "bold"))
        c.create_text(36, 39, text=detail, anchor="w", fill="#c8ccd4", font=("Sans", 9))
        self._pill.deiconify()
        self._pill.lift()
        layout = [(self.sw - PILL_W) // 2, 8, PILL_W, PILL_H]
        if layout != self._layout_sent:
            self._layout_sent = layout
            emit("layout", pill=layout, panel=None)

    def hide_pill(self) -> None:
        self._pill.withdraw()

    def ring(self, x: int, y: int, kind: str, w: int = RING_D, h: int = RING_D) -> None:
        left, top = x - w // 2, y - h // 2
        sides = ((w, RING_W, left, top), (w, RING_W, left, top + h - RING_W),
                 (RING_W, h, left, top), (RING_W, h, left + w - RING_W, top))
        for bar, (bw, bh, bx, by) in zip(self._ring, sides):
            bar.configure(bg=COLORS.get(kind, COLORS["target"]))
            bar.geometry(f"{bw}x{bh}+{bx}+{by}")
            bar.deiconify()
            bar.lift()

    def hide_ring(self) -> None:
        for bar in self._ring:
            bar.withdraw()

    def card(self, title: str, text: str, buttons: Optional[List[str]]) -> None:
        self._card_title.configure(text=title)
        self._card_text.configure(text=text)
        for child in self._card_buttons.winfo_children():
            child.destroy()
        for name in buttons or []:
            self.tk.Button(self._card_buttons, text="Next" if name == "next" else "Done",
                           command=lambda n=name: self.q.put({"cmd": "pointer_action", "action": n})).pack(side="left", padx=4)
        # Under the pill, never beside the control: there it would cover what they look for next, and the
        # engine must know its place (vision/tools.py HUD_CARD) to keep its words out of what it reads.
        self._card.geometry(f"{CARD_W}x{CARD_H}+{(self.sw - CARD_W) // 2}+{8 + PILL_H + 8}")
        self._card.deiconify()
        self._card.lift()

    def hide_card(self) -> None:
        self._card.withdraw()


def _reader(q: "queue.Queue[Any]") -> None:
    for raw in sys.stdin:
        raw = raw.strip()
        if not raw:
            continue
        try:
            q.put(json.loads(raw))
        except ValueError:
            emit("error", message="invalid json")
    q.put(None)


def main() -> int:
    try:
        import tkinter as tk
    except Exception as err:  # noqa: BLE001
        emit("unavailable", reason=f"Tk is not installed for the system Python (python3-tk on Ubuntu, tk on Arch): {err}")
        return 3
    try:
        root = tk.Tk()
    except Exception as err:  # noqa: BLE001 - no X display (Wayland without XWayland, or a TTY)
        emit("unavailable", reason=f"no X display for the HUD window ({str(err)[:160]})")
        return 3
    root.withdraw()
    q: "queue.Queue[Any]" = queue.Queue()
    view = TkView(tk, root, q)
    watch = EscWatch(lambda: q.put({"cmd": "esc_key"}))
    ok, why = esc_watch_route()
    core = HudCore(view, watch, esc_ok=ok)
    threading.Thread(target=_reader, args=(q,), name="hud-stdin", daemon=True).start()
    emit("ready", screen={"width": view.sw, "height": view.sh}, screens=1, pid=os.getpid(), esc=ok, esc_why=why, backend="tk")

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

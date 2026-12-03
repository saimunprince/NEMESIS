"""Screen-control safety checks (Wave E1).

Three things live here, all free of gui_agents and of a real screen so they
can be unit-tested with fakes:

1. Freshness (stale-screenshot check). The planner decides on a screenshot,
   but its cloud call takes 5-15 s. Before any input action (click, type,
   key, scroll, drag ...) a fresh grab is compared with the planning
   screenshot. If the screen changed materially the action is NOT run: the
   loop re-observes and the planner plans again on the new screen. If the
   fresh grab fails, a plan older than ``MAX_SHOT_AGE_S`` is refused as stale.

2. Progress (state verify). After an action that should change the screen,
   the next screenshot is compared with the one taken just before the action.
   ``MAX_NO_CHANGE`` such actions in a row with no visible change stop the
   task with a "no progress" reason instead of looping.

3. Emergency stop inside an action. ``GuardedGui`` wraps the pyautogui module
   that the exec'd action code uses. Every pyautogui call checks the task's
   stop flag first, long typed text is sent in small chunks with a check
   between chunks, and a drag is split into short moves with a check between
   moves. Keys and mouse buttons held down by the action are released when it
   is interrupted, so a stop never leaves Ctrl or the left button pressed.
"""

from __future__ import annotations

import builtins as _builtins
import threading
import time
import types
from typing import Any, Callable, Dict, List, Optional, Tuple

# ── Tunables (tests override them through constructor arguments) ───────────

# A planning screenshot younger than this counts as recent on its own.
MAX_SHOT_AGE_S = 4.0
# Fingerprint size: small enough to compare in a few ms, big enough that a
# few typed characters still show up.
FP_SIZE = (160, 90)
# A fingerprint cell counts as "different" when its grey level moved more
# than this (0-255). Below it is resampling / compression noise.
CELL_NOISE = 12
# Stale check: more than this share of cells different = screen changed
# materially since the plan (a dialog opened, the page moved ...).
STALE_CHANGE_FRAC = 0.02
# Progress check: at least this many different cells = the action did something.
PROGRESS_MIN_CELLS = 3
# This many screen-changing actions in a row with no visible effect = stop.
MAX_NO_CHANGE = 3
# This many stale refusals in a row = the screen never settles; stop.
MAX_STALE_REPLANS = 3
# Typed text goes out in pieces of this size, with a stop check between.
TYPE_CHUNK_CHARS = 16
# A drag is split into this many short moves, with a stop check between.
DRAG_SEGMENTS = 10

# Actions that send input to the screen: these need a fresh screen first.
INPUT_ACTIONS = frozenset({
    "click", "type", "drag_and_drop", "highlight_text_span", "scroll",
    "hotkey", "hold_and_press", "open", "switch_applications",
    # Gap #18: element actions (uia.py) also re-resolve their element first.
    "click_element", "type_into", "select_element",
})
# Actions that should visibly change the screen. hotkey / hold_and_press are
# left out on purpose: Ctrl+C and similar legitimately change nothing.
EXPECTS_CHANGE = frozenset({
    "click", "type", "drag_and_drop", "highlight_text_span", "scroll",
    "open", "switch_applications",
    "click_element", "type_into", "select_element",
})


# ── Fingerprints ───────────────────────────────────────────────────────────

class Fingerprint:
    """Downscaled greyscale copy of a screenshot."""

    __slots__ = ("size", "data")

    def __init__(self, size: Tuple[int, int], data: bytes) -> None:
        self.size = size
        self.data = data


def fingerprint(image: Any, size: Tuple[int, int] = FP_SIZE) -> Fingerprint:
    """PIL image -> Fingerprint. Raw screen grab and scaled copy give the same result."""
    from PIL import Image

    small = image.convert("L").resize(size, Image.BILINEAR)
    return Fingerprint(size, small.tobytes())


def changed_cells(a: Fingerprint, b: Fingerprint, noise: int = CELL_NOISE) -> int:
    """How many cells differ by more than the noise level."""
    if a.size != b.size or len(a.data) != len(b.data):
        return len(a.data) or 1  # different shape = treat as fully changed
    return sum(1 for x, y in zip(a.data, b.data) if abs(x - y) > noise)


def changed_fraction(a: Fingerprint, b: Fingerprint, noise: int = CELL_NOISE) -> float:
    total = len(a.data) or 1
    return changed_cells(a, b, noise) / total


# ── 1. Freshness ───────────────────────────────────────────────────────────

class FreshnessGuard:
    """Is the screenshot the plan was made on still what is on screen?

    ``grab`` returns a PIL image of the screen now. ``clock`` is monotonic
    seconds. Both are injectable for tests.
    """

    def __init__(
        self,
        grab: Callable[[], Any],
        clock: Callable[[], float] = time.monotonic,
        max_age_s: float = MAX_SHOT_AGE_S,
        change_frac: float = STALE_CHANGE_FRAC,
        noise: int = CELL_NOISE,
    ) -> None:
        self._grab = grab
        self._clock = clock
        self.max_age_s = max_age_s
        self.change_frac = change_frac
        self.noise = noise
        self._basis: Optional[Fingerprint] = None
        self._basis_at: float = 0.0

    def set_basis(self, fp: Fingerprint, taken_at: Optional[float] = None) -> None:
        """Record the screenshot the planner is about to see."""
        self._basis = fp
        self._basis_at = self._clock() if taken_at is None else taken_at

    def age(self) -> float:
        return self._clock() - self._basis_at

    def verify(self) -> Tuple[Optional[str], Optional[Fingerprint]]:
        """Right before an input action.

        Returns ``(reason, fresh)``. ``reason`` is None when acting is safe,
        otherwise a plain sentence for the planner loop and the log. ``fresh``
        is the fingerprint of the screen just before the action (None if the
        grab failed) — the state-verify check uses it as the "before" picture.
        """
        if self._basis is None:
            return "no screenshot to base the action on", None
        age = self.age()
        try:
            fresh = fingerprint(self._grab(), self._basis.size)
        except Exception as err:  # noqa: BLE001
            if age <= self.max_age_s:
                return None, None  # recent enough on its own
            return (f"screenshot is stale ({age:.1f} s old) and the screen could not be "
                    f"re-checked ({type(err).__name__})"), None
        frac = changed_fraction(self._basis, fresh, self.noise)
        if frac > self.change_frac:
            return (f"screen changed since the plan ({frac * 100:.1f}% different, "
                    f"screenshot {age:.1f} s old); looking again before acting"), fresh
        # Still the same screen: the fresh grab becomes the new, recent basis.
        self._basis, self._basis_at = fresh, self._clock()
        return None, fresh


# ── 2. Progress ────────────────────────────────────────────────────────────

class ProgressTracker:
    """Counts screen-changing actions that changed nothing, in a row."""

    def __init__(self, max_no_change: int = MAX_NO_CHANGE,
                 min_cells: int = PROGRESS_MIN_CELLS, noise: int = CELL_NOISE) -> None:
        self.max_no_change = max_no_change
        self.min_cells = min_cells
        self.noise = noise
        self.no_change = 0
        self.history: List[Tuple[str, Optional[bool]]] = []

    def record(self, action: str, before: Optional[Fingerprint],
               after: Optional[Fingerprint]) -> Tuple[Optional[bool], Optional[str]]:
        """Returns ``(changed, stop_reason)``. ``changed`` is None when unknown."""
        if before is None or after is None:
            self.history.append((action, None))
            return None, None
        changed = changed_cells(before, after, self.noise) >= self.min_cells
        self.history.append((action, changed))
        if action not in EXPECTS_CHANGE:
            return changed, None
        if changed:
            self.no_change = 0
            return True, None
        self.no_change += 1
        if self.no_change >= self.max_no_change:
            return False, (f"no progress: the last {self.no_change} actions did not change "
                           f"the screen (last one: {action})")
        return False, None


# ── 3. Stop between any two input calls ────────────────────────────────────

def _arg(args: tuple, kwargs: dict, index: int, name: str, default: Any = None) -> Any:
    if len(args) > index:
        return args[index]
    return kwargs.get(name, default)


class GuardedGui:
    """pyautogui stand-in for exec'd action code.

    Every callable checks ``stop`` before it runs and raises ``stopped_exc``
    if it is set. keyUp / mouseUp are always allowed (they only release).
    """

    _RELEASE = frozenset({"keyUp", "mouseUp"})

    def __init__(self, gui: Any, stop: threading.Event, stopped_exc: Callable[[], BaseException],
                 chunk_chars: int = TYPE_CHUNK_CHARS, drag_segments: int = DRAG_SEGMENTS) -> None:
        self._gui = gui
        self._stop = stop
        self._stopped_exc = stopped_exc
        self._chunk = max(1, int(chunk_chars))
        self._segments = max(1, int(drag_segments))
        self._held_keys: List[Any] = []
        self._held_buttons: List[Any] = []

    # -- plumbing --
    def check(self) -> None:
        if self._stop.is_set():
            raise self._stopped_exc()

    def __getattr__(self, name: str) -> Any:
        attr = getattr(self._gui, name)
        if not callable(attr) or isinstance(attr, type):
            return attr  # constants and exception classes pass straight through
        special = _SPECIAL.get(name)
        if special is not None:
            return lambda *a, **k: special(self, attr, *a, **k)
        if name in self._RELEASE:
            return attr

        def guarded(*a: Any, **k: Any) -> Any:
            self.check()
            return attr(*a, **k)

        return guarded

    def release_all(self) -> None:
        """Let go of every key / button this action pressed. Never raises."""
        while self._held_keys:
            key = self._held_keys.pop()
            try:
                self._gui.keyUp(key)
            except Exception:  # noqa: BLE001
                pass
        while self._held_buttons:
            button = self._held_buttons.pop()
            try:
                self._gui.mouseUp(button=button)
            except Exception:  # noqa: BLE001
                pass

    # -- calls with state or many steps --
    def _key_down(self, real: Callable, *a: Any, **k: Any) -> Any:
        self.check()
        out = real(*a, **k)
        self._held_keys.append(_arg(a, k, 0, "key"))
        return out

    def _key_up(self, real: Callable, *a: Any, **k: Any) -> Any:
        key = _arg(a, k, 0, "key")
        if key in self._held_keys:
            self._held_keys.remove(key)
        return real(*a, **k)

    def _mouse_down(self, real: Callable, *a: Any, **k: Any) -> Any:
        self.check()
        out = real(*a, **k)
        self._held_buttons.append(k.get("button", "primary") if len(a) < 3 else a[2])
        return out

    def _mouse_up(self, real: Callable, *a: Any, **k: Any) -> Any:
        button = k.get("button", "primary") if len(a) < 3 else a[2]
        if button in self._held_buttons:
            self._held_buttons.remove(button)
        elif self._held_buttons:
            self._held_buttons.pop()
        return real(*a, **k)

    def _write(self, real: Callable, *a: Any, **k: Any) -> Any:
        message = _arg(a, k, 0, "message", "")
        rest = dict(k)
        rest.pop("message", None)
        if len(a) > 1:
            rest.setdefault("interval", a[1])
        if not isinstance(message, str):
            # A list of key names: one at a time, a check before each.
            for item in list(message):
                self.check()
                real([item], **rest)
            return None
        if not message:
            self.check()
            return real(message, **rest)
        last = len(message) - self._chunk
        for i in range(0, len(message), self._chunk):
            self.check()
            # pyautogui pauses 0.1 s after every call; only after the last chunk.
            extra = {} if i >= last or "_pause" in rest else {"_pause": False}
            real(message[i:i + self._chunk], **rest, **extra)
        return None

    def _drag_to(self, real: Callable, *a: Any, **k: Any) -> Any:
        x = _arg(a, k, 0, "x")
        y = _arg(a, k, 1, "y")
        duration = float(_arg(a, k, 2, "duration", 0.0) or 0.0)
        button = k.get("button", "primary")
        self.check()
        sx, sy = self._gui.position()
        if x is None:
            x = sx
        if y is None:
            y = sy
        self._mouse_down(self._gui.mouseDown, button=button)
        n = self._segments
        for i in range(1, n + 1):
            self.check()
            self._gui.moveTo(round(sx + (x - sx) * i / n), round(sy + (y - sy) * i / n),
                             duration=duration / n, _pause=False)
        self._mouse_up(self._gui.mouseUp, button=button)
        return None


_SPECIAL: Dict[str, Callable[..., Any]] = {
    "keyDown": GuardedGui._key_down,
    "keyUp": GuardedGui._key_up,
    "mouseDown": GuardedGui._mouse_down,
    "mouseUp": GuardedGui._mouse_up,
    "write": GuardedGui._write,
    "typewrite": GuardedGui._write,
    "dragTo": GuardedGui._drag_to,
}


def stoppable_time(sleep: Callable[[float], None]) -> types.ModuleType:
    """A ``time`` module whose ``sleep`` is the task's interruptible sleep."""
    mod = types.ModuleType("time")
    for name in dir(time):
        if not name.startswith("__"):
            setattr(mod, name, getattr(time, name))
    mod.sleep = sleep
    return mod


def exec_builtins(overrides: Dict[str, Any]) -> Dict[str, Any]:
    """Builtins for exec'd action code: ``import <name>`` returns the override.

    The ACI's code always starts with ``import pyautogui`` / ``import time``;
    without this hook those imports would rebind the names to the real,
    unguarded modules.
    """
    real_import = _builtins.__import__
    b = dict(vars(_builtins))

    def _import(name: str, globals: Any = None, locals: Any = None,
                fromlist: Any = (), level: int = 0) -> Any:
        if level == 0 and name in overrides:
            return overrides[name]
        return real_import(name, globals, locals, fromlist, level)

    b["__import__"] = _import
    return b

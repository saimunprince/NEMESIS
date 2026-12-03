"""E1: stale-screenshot check, state verify and stop inside multi-step actions.

Run:
  computer-runtime\\venv\\Scripts\\python.exe -m unittest discover -s jarvis-computer/tests
"""

import os
import sys
import threading
import unittest

from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

import action_guard  # noqa: E402
import action_safety  # noqa: E402
from action_safety import (  # noqa: E402
    FreshnessGuard, GuardedGui, ProgressTracker, exec_builtins, fingerprint, stoppable_time,
)


def screen(boxes=(), size=(320, 180), bg=40):
    """A fake screenshot: flat background plus white boxes."""
    img = Image.new("RGB", size, (bg, bg, bg))
    d = ImageDraw.Draw(img)
    for box in boxes:
        d.rectangle(box, fill=(255, 255, 255))
    return img


class Stopped(BaseException):
    pass


class FakeGui:
    """Records pyautogui calls. `stop_on=(name, nth)` sets the stop flag during that call."""

    def __init__(self, stop=None, stop_on=None):
        self.calls = []
        self.stop = stop
        self.stop_on = stop_on
        self.pos = (100, 100)
        self.PAUSE = 0.1

    class FailSafeException(Exception):
        pass

    def _rec(self, name, *a, **k):
        self.calls.append((name, a, k))
        if self.stop_on and self.stop_on[0] == name:
            n = sum(1 for c in self.calls if c[0] == name)
            if n == self.stop_on[1]:
                self.stop.set()

    def click(self, *a, **k): self._rec("click", *a, **k)
    def press(self, *a, **k): self._rec("press", *a, **k)
    def hotkey(self, *a, **k): self._rec("hotkey", *a, **k)
    def write(self, *a, **k): self._rec("write", *a, **k)
    def typewrite(self, *a, **k): self._rec("typewrite", *a, **k)
    def keyDown(self, *a, **k): self._rec("keyDown", *a, **k)
    def keyUp(self, *a, **k): self._rec("keyUp", *a, **k)
    def mouseDown(self, *a, **k): self._rec("mouseDown", *a, **k)
    def mouseUp(self, *a, **k): self._rec("mouseUp", *a, **k)
    def vscroll(self, *a, **k): self._rec("vscroll", *a, **k)

    def moveTo(self, x, y, **k):
        self._rec("moveTo", x, y, **k)
        self.pos = (x, y)

    def dragTo(self, *a, **k):  # must never be reached: GuardedGui splits drags
        self._rec("REAL_dragTo", *a, **k)

    def position(self):
        return self.pos

    def names(self):
        return [c[0] for c in self.calls]


class Clock:
    def __init__(self, t=1000.0):
        self.t = t

    def __call__(self):
        return self.t


# ── fingerprints ─────────────────────────────────────────────────────────────

class FingerprintTests(unittest.TestCase):
    def test_same_screen_has_no_changed_cells(self):
        a, b = fingerprint(screen()), fingerprint(screen())
        self.assertEqual(action_safety.changed_cells(a, b), 0)

    def test_small_text_change_is_seen(self):
        # About the size of a few typed characters on a 1920-wide screen.
        a = fingerprint(screen(size=(1920, 1080)))
        b = fingerprint(screen([(400, 300, 450, 316)], size=(1920, 1080)))
        self.assertGreaterEqual(action_safety.changed_cells(a, b), action_safety.PROGRESS_MIN_CELLS)

    def test_raw_grab_and_scaled_copy_match(self):
        raw = screen([(100, 100, 900, 500)], size=(2560, 1440))
        scaled = raw.resize((1920, 1080), Image.LANCZOS)
        self.assertEqual(action_safety.changed_cells(fingerprint(raw), fingerprint(scaled)), 0)


# ── 1. freshness ─────────────────────────────────────────────────────────────

class FreshnessTests(unittest.TestCase):
    def setUp(self):
        self.now = Clock()
        self.current = screen()
        self.guard = FreshnessGuard(lambda: self.current, clock=self.now)

    def test_no_basis_is_refused(self):
        reason, _ = self.guard.verify()
        self.assertIn("no screenshot", reason)

    def test_unchanged_screen_allows_action_even_after_slow_plan(self):
        self.guard.set_basis(fingerprint(self.current))
        self.now.t += 12.0  # a slow cloud call
        reason, before = self.guard.verify()
        self.assertIsNone(reason)
        self.assertIsNotNone(before)
        self.assertEqual(self.guard.age(), 0.0)  # fresh grab became the basis

    def test_changed_screen_blocks_action(self):
        self.guard.set_basis(fingerprint(self.current))
        self.current = screen([(0, 0, 200, 120)])  # a dialog popped up
        self.now.t += 1.0
        reason, _ = self.guard.verify()
        self.assertIsNotNone(reason)
        self.assertIn("screen changed", reason)

    def test_tiny_change_below_threshold_is_not_material(self):
        self.guard.set_basis(fingerprint(self.current))
        self.current = screen([(10, 10, 12, 14)])  # caret blink
        reason, _ = self.guard.verify()
        self.assertIsNone(reason)

    def test_old_shot_with_failed_grab_is_stale(self):
        def broken():
            raise OSError("grab failed")
        g = FreshnessGuard(broken, clock=self.now, max_age_s=4.0)
        g.set_basis(fingerprint(screen()))
        self.now.t += 5.0
        reason, _ = g.verify()
        self.assertIn("stale", reason)

    def test_recent_shot_with_failed_grab_is_allowed(self):
        def broken():
            raise OSError("grab failed")
        g = FreshnessGuard(broken, clock=self.now, max_age_s=4.0)
        g.set_basis(fingerprint(screen()))
        self.now.t += 1.0
        self.assertIsNone(g.verify()[0])

    def test_thresholds_are_injectable(self):
        g = FreshnessGuard(lambda: self.current, clock=self.now, change_frac=0.0)
        g.set_basis(fingerprint(screen()))
        self.current = screen([(10, 10, 30, 30)])
        self.assertIsNotNone(g.verify()[0])


# ── 2. progress ──────────────────────────────────────────────────────────────

class ProgressTests(unittest.TestCase):
    def setUp(self):
        self.a = fingerprint(screen())
        self.b = fingerprint(screen([(50, 50, 150, 100)]))

    def test_three_dead_clicks_stop(self):
        p = ProgressTracker(max_no_change=3)
        self.assertEqual(p.record("click", self.a, self.a), (False, None))
        self.assertEqual(p.record("click", self.a, self.a), (False, None))
        changed, reason = p.record("click", self.a, self.a)
        self.assertFalse(changed)
        self.assertIn("no progress", reason)

    def test_a_change_resets_the_count(self):
        p = ProgressTracker(max_no_change=3)
        p.record("click", self.a, self.a)
        p.record("click", self.a, self.a)
        self.assertEqual(p.record("type", self.a, self.b), (True, None))
        p.record("click", self.a, self.a)
        self.assertIsNone(p.record("click", self.a, self.a)[1])

    def test_actions_that_may_change_nothing_do_not_count(self):
        p = ProgressTracker(max_no_change=2)
        for _ in range(5):
            self.assertIsNone(p.record("hotkey", self.a, self.a)[1])
            self.assertIsNone(p.record("wait", self.a, self.a)[1])

    def test_unknown_before_picture_is_not_counted(self):
        p = ProgressTracker(max_no_change=1)
        self.assertEqual(p.record("click", None, self.a), (None, None))


# ── 3. stop inside actions ───────────────────────────────────────────────────

class GuardedGuiTests(unittest.TestCase):
    def test_no_call_after_stop_in_a_multi_call_action(self):
        stop = threading.Event()
        fake = FakeGui(stop, stop_on=("click", 1))
        gui = GuardedGui(fake, stop, Stopped)
        with self.assertRaises(Stopped):
            gui.click(1, 2)
            gui.write("hello")
            gui.press("enter")
        self.assertEqual(fake.names(), ["click"])

    def test_typed_text_stops_between_chunks(self):
        stop = threading.Event()
        fake = FakeGui(stop, stop_on=("write", 2))
        gui = GuardedGui(fake, stop, Stopped, chunk_chars=4)
        with self.assertRaises(Stopped):
            gui.write("abcdefghijklmnop")
        self.assertEqual([c[1][0] for c in fake.calls], ["abcd", "efgh"])

    def test_typed_text_unchanged_without_stop(self):
        stop = threading.Event()
        fake = FakeGui(stop)
        gui = GuardedGui(fake, stop, Stopped, chunk_chars=3)
        gui.write("hello world", interval=0.0)
        self.assertEqual("".join(c[1][0] for c in fake.calls), "hello world")

    def test_drag_stops_midway_and_releases_the_button(self):
        stop = threading.Event()
        fake = FakeGui(stop, stop_on=("moveTo", 3))
        gui = GuardedGui(fake, stop, Stopped, drag_segments=10)
        gui.moveTo(0, 0)
        with self.assertRaises(Stopped):
            gui.dragTo(100, 100, duration=1.0, button="left")
        gui.release_all()
        names = fake.names()
        self.assertNotIn("REAL_dragTo", names)
        self.assertEqual(names.count("moveTo"), 3)  # 1 start + 2 drag segments
        self.assertEqual(names[-1], "mouseUp")

    def test_full_drag_reaches_target(self):
        stop = threading.Event()
        fake = FakeGui(stop)
        gui = GuardedGui(fake, stop, Stopped, drag_segments=4)
        gui.moveTo(0, 0)
        gui.dragTo(40, 80, duration=1.0, button="left")
        self.assertEqual(fake.pos, (40, 80))
        self.assertEqual(fake.names().count("mouseDown"), 1)
        self.assertEqual(fake.names().count("mouseUp"), 1)
        gui.release_all()
        self.assertEqual(fake.names().count("mouseUp"), 1)  # nothing left held

    def test_held_keys_are_released_on_stop(self):
        stop = threading.Event()
        fake = FakeGui(stop, stop_on=("keyDown", 2))
        gui = GuardedGui(fake, stop, Stopped)
        with self.assertRaises(Stopped):
            gui.keyDown("ctrl")
            gui.keyDown("shift")
            gui.click(5, 5)
        gui.release_all()
        self.assertNotIn("click", fake.names())
        ups = [c[1][0] for c in fake.calls if c[0] == "keyUp"]
        self.assertEqual(sorted(ups), ["ctrl", "shift"])

    def test_constants_and_exceptions_pass_through(self):
        stop = threading.Event()
        fake = FakeGui(stop)
        gui = GuardedGui(fake, stop, Stopped)
        self.assertEqual(gui.PAUSE, 0.1)
        self.assertIs(gui.FailSafeException, FakeGui.FailSafeException)

    def test_exec_code_imports_get_the_guarded_modules(self):
        """The ACI's own code does `import pyautogui; import time`."""
        stop = threading.Event()
        fake = FakeGui(stop, stop_on=("click", 1))
        gui = GuardedGui(fake, stop, Stopped)
        slept = []

        def sleep(s):
            if stop.is_set():
                raise Stopped()
            slept.append(s)

        tmod = stoppable_time(sleep)
        ns = {"__builtins__": exec_builtins({"pyautogui": gui, "time": tmod})}
        code = ("import pyautogui; import time; pyautogui.click(1, 2); "
                "time.sleep(0.5); pyautogui.write('secret'); pyautogui.press('enter')")
        with self.assertRaises(Stopped):
            exec(code, ns)  # noqa: S102 — test
        self.assertEqual(fake.names(), ["click"])
        self.assertEqual(slept, [])

    def test_other_imports_still_work_in_exec(self):
        ns = {"__builtins__": exec_builtins({})}
        exec("import json\nout = json.dumps([1])", ns)  # noqa: S102 — test
        self.assertEqual(ns["out"], "[1]")


class AllowListIntactTests(unittest.TestCase):
    def test_thirteen_actions_plus_three_element_actions(self):
        # 13 upstream actions + click_element / type_into / select_element (gap #18).
        self.assertEqual(len(action_guard.ALLOWED_ACTIONS), 16)
        self.assertTrue({"click_element", "type_into", "select_element"} <= set(action_guard.ALLOWED_ACTIONS))

    def test_input_actions_are_all_allowed_actions(self):
        self.assertTrue(action_safety.INPUT_ACTIONS <= set(action_guard.ALLOWED_ACTIONS))
        self.assertTrue(action_safety.EXPECTS_CHANGE <= action_safety.INPUT_ACTIONS)


if __name__ == "__main__":
    unittest.main()

"""E1, the remaining rules of action_safety: releases after a stop, key lists,
empty text, one-axis drags, mismatched fingerprints, the exec import hook.

Run:
  computer-runtime\\venv\\Scripts\\python.exe -m unittest discover -s jarvis-computer/tests
"""

import os
import sys
import threading
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))

import action_safety  # noqa: E402
from action_safety import (  # noqa: E402
    Fingerprint, FreshnessGuard, GuardedGui, ProgressTracker, exec_builtins, fingerprint, stoppable_time,
)
from test_action_safety import Clock, FakeGui, Stopped, screen  # noqa: E402


class FingerprintShapes(unittest.TestCase):
    def test_different_shapes_count_as_fully_changed(self):
        a = fingerprint(screen(), (16, 9))
        b = fingerprint(screen(), (32, 18))
        self.assertEqual(action_safety.changed_cells(a, b), 16 * 9)
        self.assertEqual(action_safety.changed_fraction(a, b), 1.0)

    def test_empty_fingerprints_never_divide_by_zero(self):
        empty = Fingerprint((0, 0), b"")
        self.assertEqual(action_safety.changed_fraction(empty, empty), 0.0)
        # An empty one against a real one is "changed", not "same".
        real = fingerprint(screen(), (4, 4))
        self.assertGreater(action_safety.changed_cells(empty, real), 0)

    def test_noise_level_is_a_strict_threshold(self):
        a = Fingerprint((2, 1), bytes([100, 100]))
        b = Fingerprint((2, 1), bytes([112, 113]))
        self.assertEqual(action_safety.changed_cells(a, b, noise=12), 1)   # +12 is noise, +13 is a change
        self.assertEqual(action_safety.changed_cells(a, b, noise=0), 2)

    def test_fingerprint_uses_the_asked_size(self):
        fp = fingerprint(screen([(0, 0, 100, 100)]), (8, 4))
        self.assertEqual(fp.size, (8, 4))
        self.assertEqual(len(fp.data), 32)


class FreshnessBasis(unittest.TestCase):
    def test_age_follows_the_clock_and_the_given_time(self):
        clock = Clock(1000.0)
        guard = FreshnessGuard(lambda: screen(), clock=clock)
        guard.set_basis(fingerprint(screen()), taken_at=990.0)
        self.assertEqual(guard.age(), 10.0)
        guard.set_basis(fingerprint(screen()))
        clock.t = 1003.0
        self.assertEqual(guard.age(), 3.0)

    def test_a_matching_fresh_grab_becomes_the_new_recent_basis(self):
        clock = Clock(1000.0)
        state = {"fail": False}

        def grab():
            if state["fail"]:
                raise OSError("screen locked")
            return screen()

        guard = FreshnessGuard(grab, clock=clock, max_age_s=4.0)
        guard.set_basis(fingerprint(screen()))
        clock.t = 1020.0                      # the plan took 20 s, the screen did not move
        reason, fresh = guard.verify()
        self.assertIsNone(reason)
        self.assertIsNotNone(fresh)
        self.assertEqual(guard.age(), 0.0)    # checked just now
        state["fail"] = True
        clock.t = 1022.0
        self.assertEqual(guard.verify(), (None, None))       # 2 s old: recent enough on its own
        clock.t = 1030.0
        reason, fresh = guard.verify()
        self.assertIn("stale (10.0 s old)", reason)
        self.assertIn("OSError", reason)
        self.assertIsNone(fresh)

    def test_changed_screen_keeps_the_old_basis(self):
        clock = Clock(1000.0)
        shots = [screen([(0, 0, 200, 120)]), screen()]
        guard = FreshnessGuard(lambda: shots.pop(0), clock=clock)
        guard.set_basis(fingerprint(screen()))
        clock.t = 1007.0
        reason, fresh = guard.verify()
        self.assertIn("screen changed since the plan", reason)
        self.assertIn("7.0 s old", reason)
        self.assertIsNotNone(fresh)
        # The basis was not replaced by the changed picture: the old screen still matches it.
        self.assertIsNone(guard.verify()[0])


class ProgressHistory(unittest.TestCase):
    def test_history_records_every_action_with_what_was_seen(self):
        same, other = fingerprint(screen()), fingerprint(screen([(0, 0, 200, 120)]))
        tracker = ProgressTracker(max_no_change=2)
        self.assertEqual(tracker.record("click", same, other), (True, None))
        self.assertEqual(tracker.record("hotkey", same, same), (False, None))   # may change nothing
        self.assertEqual(tracker.record("type", None, same), (None, None))
        self.assertEqual(tracker.record("click", same, same), (False, None))
        changed, reason = tracker.record("scroll", same, same)
        self.assertFalse(changed)
        self.assertEqual(reason, "no progress: the last 2 actions did not change the screen (last one: scroll)")
        self.assertEqual(tracker.history, [("click", True), ("hotkey", False), ("type", None), ("click", False), ("scroll", False)])

    def test_min_cells_decides_what_counts_as_a_change(self):
        a = Fingerprint((4, 1), bytes([0, 0, 0, 0]))
        b = Fingerprint((4, 1), bytes([255, 255, 0, 0]))
        self.assertEqual(ProgressTracker(min_cells=3).record("click", a, b)[0], False)
        self.assertEqual(ProgressTracker(min_cells=2).record("click", a, b)[0], True)


class Releases(unittest.TestCase):
    def setUp(self):
        self.stop = threading.Event()
        self.fake = FakeGui(self.stop)
        self.gui = GuardedGui(self.fake, self.stop, Stopped)

    def test_key_up_and_mouse_up_work_after_a_stop(self):
        self.gui.keyDown("ctrl")
        self.gui.mouseDown(button="left")
        self.stop.set()
        self.gui.keyUp("ctrl")
        self.gui.mouseUp(button="left")
        self.assertEqual(self.fake.names(), ["keyDown", "mouseDown", "keyUp", "mouseUp"])
        with self.assertRaises(Stopped):
            self.gui.keyDown("shift")
        with self.assertRaises(Stopped):
            self.gui.mouseDown()
        self.assertEqual(len(self.fake.calls), 4)

    def test_a_key_the_action_released_itself_is_not_released_twice(self):
        self.gui.keyDown("ctrl")
        self.gui.keyDown("shift")
        self.gui.keyUp("ctrl")
        self.gui.release_all()
        ups = [c[1][0] for c in self.fake.calls if c[0] == "keyUp"]
        self.assertEqual(ups, ["ctrl", "shift"])
        self.gui.release_all()                                 # nothing left
        self.assertEqual(len([c for c in self.fake.calls if c[0] == "keyUp"]), 2)

    def test_key_given_by_keyword_is_tracked(self):
        self.gui.keyDown(key="alt")
        self.gui.release_all()
        self.assertEqual(self.fake.calls[-1], ("keyUp", ("alt",), {}))

    def test_mouse_button_given_by_position_is_tracked(self):
        self.gui.mouseDown(10, 20, "right")
        self.gui.release_all()
        self.assertEqual(self.fake.calls[-1], ("mouseUp", (), {"button": "right"}))

    def test_default_mouse_button_is_primary(self):
        self.gui.mouseDown()
        self.gui.release_all()
        self.assertEqual(self.fake.calls[-1], ("mouseUp", (), {"button": "primary"}))

    def test_mouse_up_of_another_button_still_lets_go_of_the_held_one(self):
        # mouseDown() holds "primary"; the action's mouseUp names "left": same button.
        self.gui.mouseDown()
        self.gui.mouseUp(button="left")
        self.gui.release_all()
        self.assertEqual(self.fake.names(), ["mouseDown", "mouseUp"])

    def test_mouse_up_by_position_releases_that_button(self):
        self.gui.mouseDown(1, 2, "middle")
        self.gui.mouseUp(1, 2, "middle")
        self.gui.release_all()
        self.assertEqual(self.fake.names(), ["mouseDown", "mouseUp"])

    def test_release_all_goes_on_when_a_release_fails(self):
        self.gui.keyDown("ctrl")
        self.gui.keyDown("shift")
        self.gui.mouseDown(button="left")
        self.gui.mouseDown(button="right")
        released = []

        def key_up(key):
            released.append(key)
            if key == "shift":
                raise OSError("input blocked")

        def mouse_up(button="primary"):
            released.append(button)
            if button == "right":
                raise OSError("input blocked")

        self.fake.keyUp, self.fake.mouseUp = key_up, mouse_up
        self.gui.release_all()                                 # never raises
        self.assertEqual(released, ["shift", "ctrl", "right", "left"])
        released.clear()
        self.gui.release_all()
        self.assertEqual(released, [])


class TypedText(unittest.TestCase):
    def setUp(self):
        self.stop = threading.Event()
        self.fake = FakeGui(self.stop)

    def test_a_list_of_key_names_goes_one_key_at_a_time(self):
        gui = GuardedGui(self.fake, self.stop, Stopped)
        gui.write(["a", "enter", "tab"], interval=0.25)
        self.assertEqual(self.fake.calls, [("write", (["a"],), {"interval": 0.25}),
                                           ("write", (["enter"],), {"interval": 0.25}),
                                           ("write", (["tab"],), {"interval": 0.25})])

    def test_a_list_of_key_names_stops_between_keys(self):
        self.fake.stop_on = ("write", 2)
        gui = GuardedGui(self.fake, self.stop, Stopped)
        with self.assertRaises(Stopped):
            gui.write(["a", "b", "c", "d"])
        self.assertEqual([c[1][0] for c in self.fake.calls], [["a"], ["b"]])

    def test_empty_text_is_passed_on_once_and_refused_after_a_stop(self):
        gui = GuardedGui(self.fake, self.stop, Stopped)
        gui.write("")
        self.assertEqual(self.fake.calls, [("write", ("",), {})])
        self.stop.set()
        with self.assertRaises(Stopped):
            gui.write("")
        self.assertEqual(len(self.fake.calls), 1)

    def test_message_by_keyword_and_interval_by_position(self):
        gui = GuardedGui(self.fake, self.stop, Stopped, chunk_chars=100)
        gui.write(message="hi")
        gui.write("yo", 0.5)
        self.assertEqual(self.fake.calls, [("write", ("hi",), {}), ("write", ("yo",), {"interval": 0.5})])

    def test_only_the_last_chunk_keeps_the_pause(self):
        gui = GuardedGui(self.fake, self.stop, Stopped, chunk_chars=4)
        gui.write("abcdefghij")
        self.assertEqual(self.fake.calls, [("write", ("abcd",), {"_pause": False}),
                                           ("write", ("efgh",), {"_pause": False}),
                                           ("write", ("ij",), {})])

    def test_a_pause_choice_of_the_caller_is_kept(self):
        gui = GuardedGui(self.fake, self.stop, Stopped, chunk_chars=4)
        gui.write("abcdefgh", _pause=True)
        self.assertEqual([c[2] for c in self.fake.calls], [{"_pause": True}, {"_pause": True}])

    def test_chunk_size_is_at_least_one(self):
        gui = GuardedGui(self.fake, self.stop, Stopped, chunk_chars=0)
        gui.write("abc")
        self.assertEqual([c[1][0] for c in self.fake.calls], ["a", "b", "c"])


class Drags(unittest.TestCase):
    def setUp(self):
        self.stop = threading.Event()
        self.fake = FakeGui(self.stop)
        self.fake.pos = (10, 20)

    def test_drag_along_one_axis_keeps_the_other(self):
        gui = GuardedGui(self.fake, self.stop, Stopped, drag_segments=2)
        gui.dragTo(x=50)
        self.assertEqual(self.fake.pos, (50, 20))
        gui.dragTo(y=80)
        self.assertEqual(self.fake.pos, (50, 80))
        self.assertNotIn("REAL_dragTo", self.fake.names())

    def test_drag_time_is_shared_by_the_segments_and_the_button_is_passed(self):
        gui = GuardedGui(self.fake, self.stop, Stopped, drag_segments=4)
        gui.dragTo(50, 60, 2.0, button="right")
        moves = [c for c in self.fake.calls if c[0] == "moveTo"]
        self.assertEqual([c[1] for c in moves], [(20, 30), (30, 40), (40, 50), (50, 60)])
        self.assertTrue(all(c[2] == {"duration": 0.5, "_pause": False} for c in moves))
        self.assertEqual(self.fake.calls[0], ("mouseDown", (), {"button": "right"}))
        self.assertEqual(self.fake.calls[-1], ("mouseUp", (), {"button": "right"}))

    def test_a_drag_after_stop_presses_nothing(self):
        gui = GuardedGui(self.fake, self.stop, Stopped)
        self.stop.set()
        with self.assertRaises(Stopped):
            gui.dragTo(50, 60)
        self.assertEqual(self.fake.calls, [])

    def test_segment_count_is_at_least_one(self):
        gui = GuardedGui(self.fake, self.stop, Stopped, drag_segments=0)
        gui.dragTo(50, 60)
        self.assertEqual(self.fake.names(), ["mouseDown", "moveTo", "mouseUp"])


class ExecEnvironment(unittest.TestCase):
    def test_stoppable_time_only_swaps_sleep(self):
        slept = []
        mod = stoppable_time(slept.append)
        mod.sleep(3)
        self.assertEqual(slept, [3])
        self.assertIs(mod.monotonic, time.monotonic)
        self.assertIs(mod.time, time.time)
        self.assertIsNot(time.sleep, slept.append)             # the real module is untouched

    def test_from_import_gets_the_override_too(self):
        stop = threading.Event()
        fake = FakeGui(stop)
        gui = GuardedGui(fake, stop, Stopped)
        ns = {"__builtins__": exec_builtins({"pyautogui": gui})}
        stop.set()
        with self.assertRaises(Stopped):
            exec("from pyautogui import click\nclick(1, 2)", ns)  # noqa: S102 - test
        self.assertEqual(fake.calls, [])

    def test_the_real_builtins_are_not_changed(self):
        import builtins

        real = builtins.__import__
        b = exec_builtins({"time": object()})
        self.assertIsNot(b["__import__"], real)
        self.assertIs(builtins.__import__, real)
        self.assertIs(b["len"], len)

    def test_a_relative_import_is_not_replaced(self):
        marker = object()
        b = exec_builtins({"os": marker})
        self.assertIs(b["__import__"]("os"), marker)
        # level > 0 is a relative import inside a package: it goes to the real importer,
        # which refuses it here because there is no parent package.
        with self.assertRaises((ImportError, KeyError, TypeError, ValueError)):
            b["__import__"]("os", {"__name__": "x", "__package__": "x"}, None, (), 1)


if __name__ == "__main__":
    unittest.main()

"""Clean-room black-box tests for jarvis_voice/input_watch.py (docs/cleanroom/extras.md, section 5).

No real hook is ever installed: every test that starts a watch passes a stand-in installer.
"""
from __future__ import annotations

import threading
import unittest
from unittest import mock

from jarvis_voice import input_watch


class Clock:
    def __init__(self) -> None:
        self.now = 100.0

    def __call__(self) -> float:
        return self.now


def holding_installer(watch: input_watch.InputWatch) -> None:
    """Stands in for the Windows hooks: ready at once, then waits until the watch is stopped."""
    watch._ready.set()
    while not watch._stopping:
        threading.Event().wait(0.01)


class ConstantsTest(unittest.TestCase):
    def test_tag_and_timing_values(self):
        self.assertEqual(input_watch.INPUT_TAG, 0x4A52564E)
        self.assertEqual(input_watch.HEALTH_S, 1.0)
        self.assertEqual(input_watch.START_TIMEOUT_S, 2.0)

    def test_window_message_numbers(self):
        self.assertEqual((input_watch.WM_KEYDOWN, input_watch.WM_SYSKEYDOWN), (0x0100, 0x0104))
        self.assertEqual((input_watch.WM_LBUTTONDOWN, input_watch.WM_RBUTTONDOWN, input_watch.WM_MBUTTONDOWN,
                          input_watch.WM_XBUTTONDOWN), (0x0201, 0x0204, 0x0207, 0x020B))
        self.assertEqual((input_watch.WM_MOUSEWHEEL, input_watch.WM_MOUSEHWHEEL), (0x020A, 0x020E))
        self.assertEqual((input_watch.WH_KEYBOARD_LL, input_watch.WH_MOUSE_LL), (13, 14))

    def test_what_counts_as_the_user(self):
        self.assertEqual(input_watch.USER_KINDS, frozenset({0x0100, 0x0104, 0x0201, 0x0204, 0x0207, 0x020B, 0x020A, 0x020E}))
        self.assertNotIn(0x0200, input_watch.USER_KINDS, "a pointer move is not counted")
        self.assertNotIn(0x0101, input_watch.USER_KINDS, "a key going up is not counted")


class CountingTest(unittest.TestCase):
    def test_user_keys_clicks_and_wheel_count_tagged_input_does_not(self):
        clock = Clock()
        watch = input_watch.InputWatch(clock)
        watch.handle(input_watch.WM_KEYDOWN, tagged=True)
        self.assertEqual(watch.user_events, 0)
        self.assertEqual(watch.tagged_seen, 1)
        self.assertFalse(watch.user_input())
        for kind in input_watch.USER_KINDS:
            watch.handle(kind, tagged=False)
        self.assertEqual(watch.user_events, len(input_watch.USER_KINDS))
        self.assertTrue(watch.user_input())

    def test_moves_and_key_ups_are_ignored(self):
        watch = input_watch.InputWatch(Clock())
        watch.handle(0x0200, tagged=False)
        watch.handle(0x0101, tagged=False)
        self.assertEqual(watch.user_events, 0)
        self.assertEqual(watch.idle_for(), float("inf"))

    def test_rebase_counts_only_new_input(self):
        watch = input_watch.InputWatch(Clock())
        watch.handle(input_watch.WM_LBUTTONDOWN, tagged=False)
        watch.rebase()
        self.assertFalse(watch.user_input())
        watch.handle(input_watch.WM_MOUSEWHEEL, tagged=False)
        self.assertTrue(watch.user_input())

    def test_idle_for_uses_the_clock_or_the_given_time(self):
        clock = Clock()
        watch = input_watch.InputWatch(clock)
        watch.handle(input_watch.WM_KEYDOWN, tagged=False)
        clock.now += 2.5
        self.assertAlmostEqual(watch.idle_for(), 2.5)
        watch.handle(input_watch.WM_KEYDOWN, tagged=False, now=clock.now + 10)
        self.assertEqual(watch.idle_for(), 0.0, "never negative")


class HealthTest(unittest.TestCase):
    def test_tagged_input_seen_in_time_clears_the_check(self):
        clock = Clock()
        watch = input_watch.InputWatch(clock)
        self.assertTrue(watch.before_send())
        self.assertFalse(watch.before_send(), "a waiting check is left as it is")
        watch.handle(input_watch.WM_KEYDOWN, tagged=True)
        clock.now += input_watch.HEALTH_S + 5
        self.assertIsNone(watch.problem())
        self.assertTrue(watch.before_send(), "the check was cleared, a new send starts a new one")

    def test_no_tagged_input_within_the_limit_loses_the_watch_for_good(self):
        clock = Clock()
        watch = input_watch.InputWatch(clock)
        watch.before_send()
        clock.now += input_watch.HEALTH_S / 2
        self.assertIsNone(watch.problem(), "still within the limit")
        clock.now += input_watch.HEALTH_S
        problem = watch.problem()
        self.assertIsNotNone(problem)
        self.assertIn("[screen] input_watch", problem)
        self.assertIn(watch.error, problem)
        watch.handle(input_watch.WM_KEYDOWN, tagged=True)
        self.assertIsNotNone(watch.problem(), "set once, never cleared")

    def test_not_sent_drops_the_check(self):
        clock = Clock()
        watch = input_watch.InputWatch(clock)
        watch.before_send()
        watch.not_sent()
        clock.now += input_watch.HEALTH_S * 10
        self.assertIsNone(watch.problem())

    def test_lost_message_names_the_reason(self):
        watch = input_watch.InputWatch(Clock())
        watch.error = "test reason"
        self.assertEqual(watch.problem(), input_watch.LOST.format(why="test reason"))
        self.assertIn("{why}", input_watch.LOST)


class StartStopTest(unittest.TestCase):
    def test_an_installer_that_raises_is_a_problem_not_a_crash(self):
        def refuse(_watch):
            raise PermissionError("no")
        watch = input_watch.InputWatch().start(refuse)
        self.assertIsNotNone(watch.problem())
        self.assertIn("PermissionError", watch.error)

    def test_an_installer_that_returns_is_a_thread_that_ended(self):
        def ends(watch):
            watch._ready.set()
        watch = input_watch.InputWatch().start(ends)
        watch._thread.join(2)
        problem = watch.problem()
        self.assertIsNotNone(problem)
        self.assertTrue(watch.error)
        self.assertIn(watch.error, problem)

    def test_a_running_watch_stops_cleanly(self):
        watch = input_watch.InputWatch().start(holding_installer)
        self.assertIsNone(watch.problem())
        watch.stop()
        self.assertFalse(watch._thread.is_alive())
        self.assertIsNone(watch.problem(), "a stopped watch is not a lost one")


class ArmTest(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.object(input_watch, "installer", holding_installer)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(self._reset)

    def _reset(self):
        watch = input_watch._current
        input_watch._owners.clear()
        input_watch._current = None
        if watch is not None:
            watch.stop()

    def test_one_watch_for_all_owners_out_when_the_last_lets_go(self):
        self.assertIsNone(input_watch.current())
        a, b = object(), object()
        first = input_watch.arm(a)
        self.assertIs(input_watch.arm(b), first)
        self.assertIs(input_watch.current(), first)
        input_watch.disarm(a)
        self.assertIs(input_watch.current(), first)
        input_watch.disarm(b)
        self.assertIsNone(input_watch.current())
        self.assertFalse(first._thread.is_alive())

    def test_arming_rebases(self):
        owner = object()
        watch = input_watch.arm(owner)
        watch.handle(input_watch.WM_KEYDOWN, tagged=False)
        self.assertTrue(watch.user_input())
        input_watch.arm(owner)
        self.assertFalse(watch.user_input())

    def test_module_before_send(self):
        self.assertIsNone(input_watch.before_send(), "no armed watch")
        watch = input_watch.arm(object())
        self.assertIs(input_watch.before_send(), watch)
        self.assertIsNone(input_watch.before_send(), "the check already waits")

    def test_disarm_of_an_unknown_owner_is_harmless(self):
        input_watch.disarm(object())
        self.assertIsNone(input_watch.current())

    def test_without_windows_hooks_the_watch_reports_a_problem(self):
        with mock.patch.object(input_watch, "installer", None), \
                mock.patch.object(input_watch.hostos, "on_windows", return_value=False):
            watch = input_watch.arm(object())
        self.assertTrue(watch.error)
        self.assertIsNotNone(watch.problem())
        self.assertFalse(watch._thread is not None and watch._thread.is_alive(), "no hook thread on such a desktop")


if __name__ == "__main__":
    unittest.main()

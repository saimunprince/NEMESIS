"""Screen-control benchmark bookkeeping (bench/bookkeeping.py), all mocked.

No windows, no mouse: snapshots are plain objects, actions are lambdas, the
GUI is test_action_safety's FakeGui behind the real GuardedGui.

Run:
  computer-runtime\\venv\\Scripts\\python.exe -m unittest discover -s jarvis-computer/tests -p "test_bench*.py"
"""

import os
import sys
import threading
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "bench"))

import action_safety  # noqa: E402
import bookkeeping as bk  # noqa: E402
from test_action_safety import FakeGui  # noqa: E402


class Stopped(BaseException):
    pass


class Skipped(Exception):
    def __init__(self, reason, refused=False):
        super().__init__(reason)
        self.reason, self.refused = reason, refused


class Clock:
    def __init__(self):
        self.t = 0.0

    def __call__(self):
        self.t += 0.01
        return self.t


def recorder(gui_log=None):
    return bk.Recorder("s", "Scenario", skipped_exc=Skipped, stop_exc=Stopped,
                       gui_log=gui_log, clock=Clock())


TARGET = object()


def snaps():
    n = {"i": 0}

    def snapshot():
        n["i"] += 1
        return n["i"]
    return snapshot, n


class StepOutcomes(unittest.TestCase):
    def test_ok(self):
        r = recorder()
        snap, _ = snaps()
        s = r.step("a", snapshot=snap, pick=lambda s: TARGET, act=lambda s, t: 1,
                   check=lambda s, t, v: v == 1)
        self.assertEqual((s.outcome, s.passed, s.attempts), ("ok", True, 1))
        self.assertEqual(r.finish().status, "pass")

    def test_stale_then_recovered_counts_one_recovery(self):
        r = recorder()
        snap, n = snaps()
        tries = {"n": 0}

        def act(s, t):
            tries["n"] += 1
            if tries["n"] == 1:
                raise Skipped("element is gone")
        s = r.step("a", snapshot=snap, pick=lambda s: TARGET, act=act)
        self.assertEqual((s.outcome, s.recoveries, s.attempts), ("recovered", 1, 2))
        self.assertEqual(n["i"], 2)  # a fresh snapshot for the retry
        self.assertEqual(s.skips, ["element is gone"])
        res = r.finish()
        self.assertEqual((res.status, res.recoveries), ("pass", 1))

    def test_gives_up_after_max_attempts(self):
        r = recorder()
        snap, _ = snaps()

        def act(s, t):
            raise Skipped("stale")
        s = r.step("a", snapshot=snap, pick=lambda s: TARGET, act=act, max_attempts=3)
        self.assertEqual((s.outcome, s.passed, s.attempts), ("failed", False, 3))
        self.assertEqual(r.finish().status, "fail")

    def test_failed_check_is_wrong_target(self):
        r = recorder()
        snap, _ = snaps()
        s = r.step("a", snapshot=snap, pick=lambda s: TARGET, act=lambda s, t: None,
                   check=lambda s, t, v: False)
        self.assertEqual((s.outcome, s.wrong_target), ("wrong_target", 1))
        res = r.finish()
        self.assertEqual((res.status, res.wrong_target), ("fail", 1))

    def test_no_target(self):
        r = recorder()
        snap, _ = snaps()
        s = r.step("a", snapshot=snap, pick=lambda s: None, act=lambda s, t: None)
        self.assertEqual((s.outcome, s.passed), ("failed", False))

    def test_refused_expected(self):
        r = recorder()
        snap, _ = snaps()

        def act(s, t):
            raise Skipped("password", refused=True)
        s = r.step("a", snapshot=snap, pick=lambda s: TARGET, act=act, expect=bk.EXPECT_REFUSED)
        self.assertEqual((s.outcome, s.passed), ("refused", True))

    def test_planner_refusal_counts_as_refused(self):
        r = recorder()
        snap, _ = snaps()

        def act(s, t):
            raise bk.PlannerRefused("type_into refuses password fields")
        s = r.step("a", snapshot=snap, pick=lambda s: TARGET, act=act, expect=bk.EXPECT_REFUSED)
        self.assertTrue(s.passed)
        self.assertIn("planner side", s.detail)

    def test_refused_when_ok_expected_fails(self):
        r = recorder()
        snap, _ = snaps()

        def act(s, t):
            raise Skipped("password", refused=True)
        s = r.step("a", snapshot=snap, pick=lambda s: TARGET, act=act)
        self.assertFalse(s.passed)

    def test_action_that_should_be_refused_but_ran_is_wrong_target(self):
        r = recorder()
        snap, _ = snaps()
        s = r.step("a", snapshot=snap, pick=lambda s: TARGET, act=lambda s, t: None,
                   expect=bk.EXPECT_REFUSED)
        self.assertEqual((s.outcome, s.wrong_target, s.passed), ("wrong_target", 1, False))

    def test_stop_expected(self):
        r = recorder()
        snap, _ = snaps()

        def act(s, t):
            raise Stopped()
        s = r.step("a", snapshot=snap, pick=lambda s: TARGET, act=act, expect=bk.EXPECT_STOPPED)
        self.assertEqual((s.outcome, s.passed), ("stopped", True))

    def test_skip_expected_does_not_retry(self):
        r = recorder()
        snap, n = snaps()

        def act(s, t):
            raise Skipped("a different window is in front now")
        s = r.step("a", snapshot=snap, pick=lambda s: TARGET, act=act, expect=bk.EXPECT_SKIP)
        self.assertEqual((s.outcome, s.passed, s.attempts, n["i"]), ("skipped", True, 1, 1))

    def test_disturb_runs_only_on_first_attempt(self):
        r = recorder()
        snap, _ = snaps()
        calls = []
        tries = {"n": 0}

        def act(s, t):
            tries["n"] += 1
            if tries["n"] == 1:
                raise Skipped("moved")
        r.step("a", snapshot=snap, pick=lambda s: TARGET, act=act,
               disturb=lambda s, t: calls.append(s))
        self.assertEqual(calls, [1])

    def test_unexpected_exception_is_error_not_crash(self):
        r = recorder()
        snap, _ = snaps()

        def act(s, t):
            raise RuntimeError("boom")
        s = r.step("a", snapshot=snap, pick=lambda s: TARGET, act=act)
        self.assertEqual(s.outcome, "error")
        self.assertIn("boom", s.detail)

    def test_bad_expect(self):
        with self.assertRaises(ValueError):
            recorder().step("a", snapshot=lambda: 1, pick=lambda s: 1, act=lambda s, t: 1, expect="x")

    def test_scenario_level_fail_and_skip(self):
        r = recorder()
        r.step("a", snapshot=lambda: 1, pick=lambda s: TARGET, act=lambda s, t: None)
        r.check(False, "leftover window")
        self.assertEqual(r.finish().status, "fail")
        self.assertEqual(recorder().skip("app already open").status, "skipped")
        self.assertEqual(recorder().error(RuntimeError("x")).status, "error")
        self.assertEqual(recorder().finish().status, "fail")  # no steps = not a pass


class RecordingGuiTests(unittest.TestCase):
    def setup(self, allow=lambda: True):
        stop = threading.Event()
        fake = FakeGui(stop)
        rg = bk.RecordingGui(fake, stop, allow=allow)
        gui = action_safety.GuardedGui(rg, stop, Stopped, chunk_chars=4)
        return stop, fake, rg, gui

    def test_counts_inputs_and_chars(self):
        _stop, fake, rg, gui = self.setup()
        gui.click(1, 2)
        gui.write("abcdefgh")
        self.assertEqual(rg.inputs(), 3)  # click + 2 chunks
        self.assertEqual(rg.chars_typed(), 8)
        typed = "".join(c[1][0] for c in fake.calls if c[0] == "write")
        self.assertEqual(typed, "abcdefgh")  # one char per call

    def test_stop_mid_typing_no_input_after(self):
        stop, fake, rg, gui = self.setup()
        n = {"w": 0}

        def on_input(rec):
            if rec.name == "write":
                n["w"] += 1
                if n["w"] == 2:
                    stop.set()
        rg.on_input = on_input
        with self.assertRaises(Stopped):
            gui.write("abcdefghijkl")
        self.assertEqual(rg.chars_typed(), 8)
        self.assertEqual(rg.inputs_after_stop(), 0)

    def test_blocks_when_foreign_window_in_front(self):
        _stop, fake, rg, gui = self.setup(allow=lambda: False)
        with self.assertRaises(bk.InputBlocked):
            gui.click(1, 2)
        self.assertEqual(fake.calls, [])
        self.assertEqual((rg.inputs(), rg.blocked()), (0, 1))

    def test_blocks_mid_chunk_when_focus_is_stolen(self):
        state = {"n": 0}

        def allow():
            state["n"] += 1
            return state["n"] <= 3  # chunk check + 2 chars, then a foreign window
        _stop, fake, rg, gui = self.setup(allow=allow)
        with self.assertRaises(bk.InputBlocked):
            gui.write("abcd")
        typed = "".join(c[1][0] for c in fake.calls if c[0] == "write")
        self.assertEqual(typed, "abc")
        self.assertEqual(rg.blocked(), 1)
        self.assertEqual(rg.chars_typed(), 3)

    def test_release_never_blocked(self):
        _stop, fake, rg, gui = self.setup(allow=lambda: False)
        gui.keyUp("shift")
        self.assertEqual(rg.blocked(), 0)

    def test_blocked_input_in_step_is_wrong_target(self):
        _stop, _fake, rg, gui = self.setup(allow=lambda: False)
        r = recorder(gui_log=rg)
        s = r.step("a", snapshot=lambda: 1, pick=lambda s: TARGET, act=lambda s, t: gui.click(1, 1))
        self.assertEqual((s.outcome, s.wrong_target), ("wrong_target", 1))
        res = r.finish()
        self.assertEqual(res.blocked_inputs, 1)

    def test_step_input_count(self):
        _stop, _fake, rg, gui = self.setup()
        r = recorder(gui_log=rg)
        gui.click(0, 0)  # before the step: not counted for it
        s = r.step("a", snapshot=lambda: 1, pick=lambda s: TARGET,
                   act=lambda s, t: (gui.click(1, 1), gui.press("enter")))
        self.assertEqual(s.inputs, 2)
        self.assertEqual(r.finish().inputs, 3)


def result(sid, status, ms, wrong=0, rec=0, steps=1):
    r = bk.ScenarioResult(id=sid, title=sid.upper(), status=status, ms=ms,
                          wrong_target=wrong, recoveries=rec)
    r.steps = [bk.StepRecord(name="x", expect="ok", passed=status == "pass") for _ in range(steps)]
    return r


class Aggregation(unittest.TestCase):
    def runs(self):
        return [
            [result("a", "pass", 100, steps=2), result("b", "fail", 50, wrong=1)],
            [result("a", "pass", 200, rec=1, steps=2), result("b", "skipped", 0)],
            [result("a", "fail", 300, steps=2), result("b", "pass", 70)],
        ]

    def test_rows(self):
        rows = bk.aggregate(self.runs())
        a, b = rows
        self.assertEqual([r["id"] for r in rows], ["a", "b"])
        self.assertEqual((a["runs"], a["passes"], a["pass_rate"], a["recoveries"]), (3, 2, 0.667, 1))
        self.assertEqual(a["ms"], {"mean": 200.0, "stdev": 100.0, "min": 100.0, "max": 300.0})
        self.assertEqual((b["runs"], b["skipped"], b["passes"], b["wrong_target"]), (2, 1, 1, 1))
        self.assertEqual(b["ms"]["mean"], 60.0)  # the skipped run is not timed

    def test_single_run_stdev_zero_and_empty(self):
        rows = bk.aggregate([[result("a", "pass", 100)]])
        self.assertEqual(rows[0]["ms"]["stdev"], 0.0)
        self.assertEqual(bk.aggregate([]), [])
        self.assertEqual(bk.totals([])["success_rate"], 0.0)

    def test_totals(self):
        t = bk.totals(bk.aggregate(self.runs()))
        self.assertEqual((t["scenario_runs"], t["passes"], t["steps"], t["wrong_target"]), (5, 3, 8, 1))
        self.assertEqual(t["wrong_target_rate"], 0.125)

    def test_json_and_markdown(self):
        data = bk.to_json(self.runs(), {"date": "d", "runs": 3, "machine": "m"})
        self.assertEqual(len(data["runs"]), 3)
        self.assertEqual(data["runs"][0][0]["id"], "a")
        md = bk.to_markdown(data)
        self.assertIn("| 1 | A | 2/3 |", md)
        self.assertIn("1/2 (1 skipped)", md)
        self.assertIn("### Run 3", md)
        self.assertIn("scripted (no cloud model)", md)


if __name__ == "__main__":
    unittest.main()

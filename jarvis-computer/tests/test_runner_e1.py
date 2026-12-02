"""E1 in the real planner loop (runner.ComputerAgent._loop) with fakes.

No gui_agents, no cloud, no real mouse: the agent object is built without
__init__ and its screen grab, pyautogui and planner are swapped for fakes.

Run:
  computer-runtime\\venv\\Scripts\\python.exe -m unittest discover -s jarvis-computer/tests
"""

import os
import sys
import threading
import unittest

from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))

import runner  # noqa: E402
from test_action_safety import FakeGui  # noqa: E402


def screen(boxes=()):
    img = Image.new("RGB", (320, 180), (40, 40, 40))
    d = ImageDraw.Draw(img)
    for box in boxes:
        d.rectangle(box, fill=(255, 255, 255))
    return img


CLICK = ('agent.click("The OK button", 1, "left")',
         "import pyautogui; pyautogui.click(10, 20, clicks=1, button='left'); ")
TYPE = ('agent.type("Search box", "hello world")',
        "import pyautogui; pyautogui.click(5, 5); pyautogui.write('hello world'); pyautogui.press('enter'); ")
DONE = ("agent.done()", "DONE")


class FakeExecutor:
    turn_count = 0
    worker_history = []


class FakePlanner:
    """Scripted planner. `on_predict(step)` runs during the 'cloud call'."""

    def __init__(self, script, on_predict=None):
        self.script = list(script)
        self.on_predict = on_predict
        self.calls = 0
        self.executor = FakeExecutor()

    def predict(self, instruction, observation):
        self.calls += 1
        if self.on_predict:
            self.on_predict(self.calls)
        plan_code, code = self.script.pop(0) if self.script else DONE
        return {"plan": "(Next Action) do it", "plan_code": plan_code}, [code]


class Events:
    def __init__(self):
        self.sent = []

    def send(self, event, **fields):
        self.sent.append((event, fields))

    def steps(self):
        return [f for e, f in self.sent if e == "step"]


class LoopTests(unittest.TestCase):
    def setUp(self):
        self._emit, self._wait = runner.emit, runner.POST_ACTION_WAIT_S
        self.events = Events()
        runner.emit = self.events
        runner.POST_ACTION_WAIT_S = 0.0
        self.task = runner.Task("t1", "do it", max_steps=10, overlay=False, fast=False)
        self.gui = FakeGui(self.task.stop)
        self.screens = []  # what the next grabs return; last one repeats
        self.grabs = 0

    def tearDown(self):
        runner.emit, runner.POST_ACTION_WAIT_S = self._emit, self._wait

    def grab(self):
        self.grabs += 1
        if len(self.screens) > 1:
            return self.screens.pop(0)
        return self.screens[0]

    def agent(self, planner):
        a = runner.ComputerAgent.__new__(runner.ComputerAgent)
        a.agent = planner
        a.scaled_w, a.scaled_h = 160, 90
        a._gui = self.gui
        a._grab = self.grab
        a._prepare_exec(self.task)
        return a

    # ── stale screenshot ────────────────────────────────────────────────────

    def test_click_on_changed_screen_is_skipped_and_replanned(self):
        # grab 1 = planning shot, grab 2 = fresh check (a dialog appeared),
        # grab 3 = new planning shot, grab 4 = fresh check (unchanged).
        dialog = screen([(0, 0, 200, 120)])
        self.screens = [screen(), dialog, dialog]
        planner = FakePlanner([CLICK, CLICK, DONE])
        status = self.agent(planner)._loop(self.task)
        self.assertEqual(status, "done")
        self.assertEqual(self.gui.names().count("click"), 1)  # only the second plan ran
        steps = self.events.steps()
        self.assertIn("skipped", steps[0])
        self.assertIn("screen changed", steps[0]["skipped"])
        self.assertNotIn("skipped", steps[1])

    def test_screen_that_never_settles_stops_the_task(self):
        frames = [screen([(i * 40, 0, i * 40 + 120, 150)]) for i in range(8)]
        self.screens = frames
        planner = FakePlanner([CLICK] * 6)
        with self.assertRaises(RuntimeError) as cm:
            self.agent(planner)._loop(self.task)
        self.assertIn("kept changing", str(cm.exception))
        self.assertNotIn("click", self.gui.names())

    def test_wait_and_done_need_no_fresh_check(self):
        self.screens = [screen()]
        planner = FakePlanner([("agent.wait(0.0)", "import time; time.sleep(0.0)"), DONE])
        self.assertEqual(self.agent(planner)._loop(self.task), "done")
        self.assertEqual(self.grabs, 2)  # one planning shot per step, no extra checks

    # ── state verify ────────────────────────────────────────────────────────

    def test_three_clicks_with_no_effect_stop_with_no_progress(self):
        self.screens = [screen()]
        planner = FakePlanner([CLICK] * 8)
        with self.assertRaises(RuntimeError) as cm:
            self.agent(planner)._loop(self.task)
        self.assertIn("no progress", str(cm.exception))
        self.assertEqual(self.gui.names().count("click"), 3)
        self.assertEqual(planner.calls, 3)  # stopped before a 4th cloud call
        self.assertFalse(self.events.steps()[1]["prev_screen_changed"])

    def test_clicks_that_change_the_screen_keep_going(self):
        a, b = screen(), screen([(10, 10, 100, 60)])
        # per step: planning shot, fresh check (same) -> alternate screens
        self.screens = [a, a, b, b, a, a, b, b, a, a]
        planner = FakePlanner([CLICK] * 4 + [DONE])
        self.assertEqual(self.agent(planner)._loop(self.task), "done")
        self.assertEqual(self.gui.names().count("click"), 4)
        self.assertTrue(self.events.steps()[1]["prev_screen_changed"])

    # ── emergency stop ──────────────────────────────────────────────────────

    def test_stop_during_cloud_call_runs_no_action(self):
        self.screens = [screen()]
        planner = FakePlanner([CLICK, CLICK], on_predict=lambda n: self.task.stop.set())
        with self.assertRaises(runner.TaskStopped):
            self.agent(planner)._loop(self.task)
        self.assertEqual(self.gui.calls, [])

    def test_stop_inside_an_action_runs_nothing_after_it(self):
        """Stop arrives while the first click of a type action runs: the
        typed text, the Enter key and every later step never happen."""
        self.screens = [screen()]
        self.gui.stop_on = ("click", 1)
        planner = FakePlanner([TYPE, CLICK, CLICK])
        with self.assertRaises(runner.TaskStopped):
            self.agent(planner)._loop(self.task)
        self.assertEqual(self.gui.names(), ["click"])
        self.assertEqual(planner.calls, 1)

    def test_stop_from_another_thread_mid_typing(self):
        self.screens = [screen()]
        long_text = "x" * 400
        code = f"import pyautogui; pyautogui.write({long_text!r}); pyautogui.press('enter'); "
        planner = FakePlanner([(f'agent.type(None, {long_text!r})', code)])
        stop = self.task.stop
        gui = self.gui
        orig_write = gui.write

        def slow_write(*a, **k):
            orig_write(*a, **k)
            if sum(1 for c in gui.calls if c[0] == "write") == 3:
                t = threading.Thread(target=stop.set)
                t.start()
                t.join()

        gui.write = slow_write
        with self.assertRaises(runner.TaskStopped):
            self.agent(planner)._loop(self.task)
        names = gui.names()
        self.assertEqual(names.count("write"), 3)
        self.assertNotIn("press", names)

    def test_keys_held_by_an_action_are_released_on_stop(self):
        self.screens = [screen()]
        self.gui.stop_on = ("keyDown", 1)
        code = ("import pyautogui; pyautogui.keyDown('ctrl'); "
                "pyautogui.click(1, 1, clicks=1, button='left'); pyautogui.keyUp('ctrl'); ")
        planner = FakePlanner([('agent.click("x", 1, "left", ["ctrl"])', code)])
        with self.assertRaises(runner.TaskStopped):
            self.agent(planner)._loop(self.task)
        self.assertEqual(self.gui.names(), ["keyDown", "keyUp"])

    def test_refused_action_is_still_not_executed(self):
        self.screens = [screen()]
        planner = FakePlanner([("agent.open(__import__('os').system('calc'))", "import os"), DONE])
        self.assertEqual(self.agent(planner)._loop(self.task), "done")
        self.assertEqual(self.gui.calls, [])
        self.assertIn("refused", self.events.steps()[0])


if __name__ == "__main__":
    unittest.main()

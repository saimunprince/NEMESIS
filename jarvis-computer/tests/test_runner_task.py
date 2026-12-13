"""runner.py with a scripted planner: how a task ends (ComputerAgent.run), the
rest of the loop's stop rules, and the resident process's commands (Runner).

No cloud, no real mouse, no screenshot, no process exit: the planner, the gui,
the screen grab, the cursor restore and os._exit are stand-ins.

Run:
  computer-runtime\\venv\\Scripts\\python.exe -m unittest discover -s jarvis-computer/tests
"""

import os
import sys
import threading
import time
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))

import action_guard  # noqa: E402
import desktop_layout as dl  # noqa: E402
import runner  # noqa: E402
import uia  # noqa: E402
from test_action_safety import FakeGui  # noqa: E402
from test_runner_e1 import CLICK, DONE, Events, FakePlanner, screen  # noqa: E402
from test_runner_units import ApiError  # noqa: E402
from test_uia import notepad_tree  # noqa: E402

WAIT = ("agent.wait(0.0)", "import time; time.sleep(0.0)")
FAIL = ("agent.fail()", "FAIL")
UNSAFE = ("agent.open(__import__('os').system('calc'))", "import os")
SINGLE = [(0, 0, 1920, 1080, True)]


class Executor:
    def __init__(self):
        self.turn_count = 0
        self.worker_history = []


class Planner(FakePlanner):
    """FakePlanner plus what ComputerAgent.run reads from Agent S3."""

    def __init__(self, script, on_predict=None, history=()):
        super().__init__(script, on_predict)
        self.executor = Executor()
        self.enable_reflection = None
        self.resets = 0
        self._history = list(history)

    def reset(self):
        self.resets += 1

    def predict(self, instruction, observation):
        out = super().predict(instruction, observation)
        self.executor.turn_count = self.calls
        self.executor.worker_history = list(self._history)
        self.instruction = instruction
        return out


class Notes:
    notes = ["saved a note"]


class Base(unittest.TestCase):
    def setUp(self):
        self.events = Events()
        for name, value in (("emit", self.events), ("POST_ACTION_WAIT_S", 0.0)):
            patcher = mock.patch.object(runner, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.task = runner.Task("t1", "open notepad", max_steps=10, overlay=False, fast=False)
        self.gui = FakeGui(self.task.stop)
        self.screens = [screen()]

    def grab(self):
        if len(self.screens) > 1:
            return self.screens.pop(0)
        return self.screens[0]

    def agent(self, planner, gui=None):
        a = runner.ComputerAgent.__new__(runner.ComputerAgent)
        a.agent = planner
        a.scaled_w, a.scaled_h = 160, 90
        a._gui = gui if gui is not None else self.gui
        a._grab = self.grab
        a.uia_state = uia.UiaState()
        a._uia_snap = lambda: None
        a.grounding_agent = Notes()
        return a

    def event_names(self):
        return [e for e, _ in self.events.sent]


class HowATaskEnds(Base):
    def test_done(self):
        planner = Planner([WAIT, DONE], history=["(Previous action verification) Saved. (Screenshot Analysis) Notepad shows hello."])
        result = self.agent(planner).run(self.task)
        self.assertEqual(result["status"], "done")
        self.assertEqual(result["steps"], 2)
        self.assertEqual(result["id"], "t1")
        self.assertIsNone(result["error"])
        self.assertIsNone(result["error_kind"])
        self.assertEqual(result["notes"], ["saved a note"])
        self.assertEqual(result["summary"], "Task completed in 2 steps. Last check: Saved. Final screen: Notepad shows hello.")
        self.assertEqual(self.events.sent[0], ("task_started", {"id": "t1", "max_steps": 10}))
        self.assertEqual(planner.instruction, "open notepad")
        self.assertEqual(planner.resets, 1)                       # every task starts with a clean memory

    def test_fast_turns_reflection_off(self):
        planner = Planner([DONE])
        self.agent(planner).run(self.task)
        self.assertTrue(planner.enable_reflection)
        fast = runner.Task("t2", "x", max_steps=3, overlay=False, fast=True)
        planner = Planner([DONE])
        self.agent(planner).run(fast)
        self.assertFalse(planner.enable_reflection)

    def test_agent_gives_up(self):
        result = self.agent(Planner([WAIT, FAIL])).run(self.task)
        self.assertEqual(result["status"], "failed")
        self.assertIn("judged the task impossible", result["summary"])

    def test_step_limit(self):
        task = runner.Task("t1", "x", max_steps=3, overlay=False, fast=False)
        planner = Planner([WAIT] * 10)
        result = self.agent(planner).run(task)
        self.assertEqual((result["status"], result["steps"], planner.calls), ("max_steps", 3, 3))
        self.assertIn("Step limit reached after 3 steps", result["summary"])
        self.assertEqual([s["step"] for s in self.events.steps()], [1, 2, 3])
        self.assertTrue(all(s["max_steps"] == 3 for s in self.events.steps()))

    def test_stop_before_the_first_step(self):
        self.task.stop.set()
        planner = Planner([CLICK])
        result = self.agent(planner).run(self.task)
        self.assertEqual((result["status"], planner.calls, self.gui.calls), ("stopped", 0, []))
        self.assertEqual(result["summary"], "Task stopped by request after 0 steps.")

    def test_stop_while_waiting_after_an_action(self):
        # The stop arrives during the click itself; the wait after it sees it.
        self.gui.stop_on = ("click", 1)
        code = "import pyautogui; pyautogui.click(1, 2); "
        planner = Planner([(CLICK[0], code), CLICK])
        result = self.agent(planner).run(self.task)
        self.assertEqual((result["status"], planner.calls), ("stopped", 1))
        self.assertEqual(self.gui.names(), ["click"])

    def test_user_takes_the_mouse(self):
        positions = [(100, 100), (400, 100)]                      # after the agent's click, then where the user left it
        self.gui.position = lambda: positions.pop(0) if len(positions) > 1 else positions[0]
        self.screens = [screen(), screen(), screen([(0, 0, 200, 120)])]
        planner = Planner([CLICK, CLICK, CLICK])
        result = self.agent(planner).run(self.task)
        self.assertEqual(result["status"], "interrupted")
        self.assertEqual(planner.calls, 1)                        # no second plan, no second click
        self.assertEqual(self.gui.names().count("click"), 1)
        self.assertIn("because the user took the mouse", result["summary"])

    def test_a_small_drift_of_the_pointer_is_not_the_user(self):
        positions = [(100, 100), (130, 140), (130, 140)]          # 50 px away: under the 60 px limit
        self.gui.position = lambda: positions.pop(0) if len(positions) > 1 else positions[0]
        a, b = screen(), screen([(0, 0, 200, 120)])
        self.screens = [a, a, b]
        result = self.agent(Planner([CLICK, DONE])).run(self.task)
        self.assertEqual(result["status"], "done")

    def test_pointer_thrown_into_a_corner(self):
        def click(*a, **k):
            raise runner.pyautogui.FailSafeException("corner")

        self.gui.click = click
        self.gui.FailSafeException = runner.pyautogui.FailSafeException
        result = self.agent(Planner([CLICK, CLICK])).run(self.task)
        self.assertEqual(result["status"], "stopped")
        self.assertEqual(result["error"], "failsafe: the pointer was thrown into a screen corner")

    def test_a_crash_is_reported_with_its_type(self):
        def boom(n):
            raise ValueError("model returned nothing")

        result = self.agent(Planner([CLICK], on_predict=boom)).run(self.task)
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"], "ValueError: model returned nothing")
        self.assertEqual(result["summary"], "Task aborted after 0 steps: ValueError: model returned nothing.")
        self.assertIsNone(result["error_kind"])

    def test_cloud_quota_is_reported_in_plain_words(self):
        def quota(n):
            raise ApiError(429, text='{"error":"daily_limit"}')

        with mock.patch.object(runner, "ROUTE", "cloud"):
            result = self.agent(Planner([CLICK], on_predict=quota)).run(self.task)
        self.assertEqual(result["status"], "error")
        self.assertIn("Aaj ki usage limit", result["error"])
        self.assertNotIn("429", result["error"])
        self.assertIsNone(result["error_kind"])

    def test_own_key_problem_carries_its_kind(self):
        def no_credits(n):
            raise ApiError(402)

        with mock.patch.object(runner, "ROUTE", "byok"):
            result = self.agent(Planner([CLICK], on_predict=no_credits)).run(self.task)
        self.assertEqual((result["status"], result["error_kind"]), ("error", "no_credits"))
        self.assertIn("no credits left", result["error"])

    def test_three_refused_actions_in_a_row_stop_the_task(self):
        planner = Planner([UNSAFE] * 6)
        result = self.agent(planner).run(self.task)
        self.assertEqual((result["status"], planner.calls), ("error", 3))
        self.assertIn("kept proposing actions that are not allowed", result["error"])
        self.assertEqual(self.gui.calls, [])
        steps = self.events.steps()
        self.assertEqual(len(steps), 3)
        self.assertTrue(all(s["action"].startswith("blocked unsafe action:") and "refused" in s for s in steps))

    def test_an_allowed_action_resets_the_refusal_count(self):
        planner = Planner([UNSAFE, UNSAFE, WAIT, UNSAFE, UNSAFE, DONE])
        result = self.agent(planner).run(self.task)
        self.assertEqual((result["status"], planner.calls), ("done", 6))

    def test_stop_during_the_pause_after_a_refusal(self):
        planner = Planner([UNSAFE, CLICK], on_predict=lambda n: self.task.stop.set())
        result = self.agent(planner).run(self.task)
        self.assertEqual((result["status"], planner.calls), ("stopped", 1))
        self.assertEqual(self.gui.calls, [])

    def test_no_progress_ends_as_an_error_with_the_reason(self):
        result = self.agent(Planner([CLICK] * 8)).run(self.task)
        self.assertEqual(result["status"], "error")
        self.assertIn("no progress: the last 3 actions did not change the screen (last one: click)", result["error"])
        self.assertTrue(result["summary"].startswith("Task aborted after 3 steps: RuntimeError: Stopped: no progress"))

    def test_a_plan_with_no_code_runs_nothing(self):
        planner = Planner([("", ""), DONE])
        result = self.agent(planner).run(self.task)
        self.assertEqual(result["status"], "done")
        self.assertEqual(self.gui.calls, [])
        self.assertIn("refused", self.events.steps()[0])

    def test_step_event_carries_the_thought_and_the_action(self):
        self.screens = [screen()]
        self.agent(Planner([CLICK, DONE])).run(self.task)
        first = self.events.steps()[0]
        self.assertEqual((first["id"], first["step"], first["thought"], first["action"]),
                         ("t1", 1, "do it", 'agent.click("The OK button", 1, "left")'))
        self.assertNotIn("prev_screen_changed", first)


class FakeOverlay:
    made = []
    fail_start = False

    def __init__(self):
        self.started = self.stopped = 0
        FakeOverlay.made.append(self)

    def start(self):
        if FakeOverlay.fail_start:
            raise OSError("no cursor file")
        self.started += 1
        return self

    def stop(self):
        self.stopped += 1


class OverlayAndInputSession(Base):
    def setUp(self):
        super().setUp()
        FakeOverlay.made, FakeOverlay.fail_start = [], False
        patcher = mock.patch.object(runner, "AgentOverlay", FakeOverlay)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.task.overlay = True

    def test_agent_cursor_is_on_for_the_task_and_off_after_it(self):
        result = self.agent(Planner([WAIT, DONE])).run(self.task)
        self.assertEqual(result["status"], "done")
        self.assertEqual([(o.started, o.stopped) for o in FakeOverlay.made], [(1, 1)])

    def test_agent_cursor_is_given_back_after_a_crash_and_after_a_stop(self):
        def boom(n):
            raise ValueError("x")

        self.agent(Planner([CLICK], on_predict=boom)).run(self.task)
        self.task.stop.set()
        self.agent(Planner([CLICK])).run(self.task)
        self.assertEqual([(o.started, o.stopped) for o in FakeOverlay.made], [(1, 1), (1, 1)])

    def test_no_agent_cursor_when_the_task_asks_for_none(self):
        self.task.overlay = False
        self.agent(Planner([DONE])).run(self.task)
        self.assertEqual(FakeOverlay.made, [])

    def test_a_cursor_that_cannot_be_set_does_not_stop_the_task(self):
        FakeOverlay.fail_start = True
        result = self.agent(Planner([WAIT, DONE])).run(self.task)
        self.assertEqual(result["status"], "done")
        self.assertEqual(FakeOverlay.made[0].stopped, 0)

    def test_input_session_is_opened_before_the_first_step(self):
        order = []

        class SessionGui(FakeGui):
            def ensure_ready(inner):
                order.append("ready")

        planner = Planner([DONE], on_predict=lambda n: order.append("plan"))
        result = self.agent(planner, gui=SessionGui(self.task.stop)).run(self.task)
        self.assertEqual((result["status"], order), ("done", ["ready", "plan"]))

    def test_a_refused_input_session_ends_the_task_with_its_reason(self):
        class RefusedGui(FakeGui):
            def ensure_ready(inner):
                raise RuntimeError("remote control was not allowed")

        planner = Planner([CLICK])
        result = self.agent(planner, gui=RefusedGui(self.task.stop)).run(self.task)
        self.assertEqual((result["status"], planner.calls), ("error", 0))
        self.assertIn("remote control was not allowed", result["error"])
        self.assertEqual(FakeOverlay.made[0].stopped, 1)


class ElementActionsAtRunTime(Base):
    """An element action passes the check before the step, then is refused or goes stale when it runs."""

    def setUp(self):
        super().setUp()
        self.root, self.nodes = notepad_tree()

    def agent(self, planner, gui=None):
        a = super().agent(planner, gui)
        a._uia_snap = lambda: uia.take_snapshot(lambda: self.root)
        a._prepare_exec(self.task)
        acts = uia.UiaActions(a._guarded_gui, a.uia_state, root_provider=lambda: self.root,
                              point_provider=lambda x, y: None, focus_wait_s=0.05, sleep=lambda s: None)
        a._uia_actions = acts
        a._exec_ns["_jarvis_uia"] = acts
        return a

    def run_loop(self, planner):
        a = self.agent(planner)
        # run() builds a fresh exec namespace; keep the stand-in element actions in it.
        prepare = a._prepare_exec

        def keep(t):
            acts = a._uia_actions
            prepare(t)
            acts._gui = a._guarded_gui
            a._uia_actions = acts
            a._exec_ns["_jarvis_uia"] = acts

        a._prepare_exec = keep
        return a.run(self.task)

    def test_typing_into_a_password_field_is_refused_and_three_times_stops_the_task(self):
        step = ("agent.type_into(3, 'hunter2')", "_jarvis_uia.type_into(3, 'hunter2')")
        planner = Planner([step] * 6)
        result = self.run_loop(planner)
        self.assertEqual((result["status"], planner.calls), ("error", 3))
        self.assertIn("typing into a password field is not allowed", result["error"])
        self.assertEqual(self.gui.calls, [])                       # not one key went out

    def test_one_refused_element_action_then_done(self):
        step = ("agent.type_into(3, 'hunter2')", "_jarvis_uia.type_into(3, 'hunter2')")
        result = self.run_loop(Planner([step, DONE]))
        self.assertEqual(result["status"], "done")
        self.assertEqual(self.gui.calls, [])

    def test_a_list_from_an_earlier_screen_is_skipped_and_keys_held_are_released(self):
        step = ("agent.click_element(0)", "import pyautogui; pyautogui.keyDown('ctrl'); _jarvis_uia.click_element(0, -1)")
        result = self.run_loop(Planner([step, DONE]))
        self.assertEqual(result["status"], "done")
        self.assertEqual(self.gui.names(), ["keyDown", "keyUp"])    # Ctrl was let go, nothing was clicked

    def test_an_element_that_goes_stale_every_time_stops_the_task(self):
        step = ("agent.click_element(0)", "_jarvis_uia.click_element(0, -1)")
        planner = Planner([step] * 6)
        result = self.run_loop(planner)
        self.assertEqual((result["status"], planner.calls), ("error", 3))
        self.assertIn("the screen kept changing before each action", result["error"])
        self.assertEqual(self.gui.calls, [])

    def test_stop_during_the_pause_after_a_skipped_element(self):
        step = ("agent.click_element(0)", "_jarvis_uia.click_element(0, -1)")
        planner = Planner([step, step], on_predict=lambda n: None)
        a = self.agent(planner)
        acts = a._uia_actions
        orig = acts.click_element

        def click_then_stop(*args):
            self.task.stop.set()
            return orig(*args)

        acts.click_element = click_then_stop
        with self.assertRaises(runner.TaskStopped):
            a._loop(self.task)
        self.assertEqual(planner.calls, 1)

    def test_element_check_without_the_accessibility_side(self):
        a = runner.ComputerAgent.__new__(runner.ComputerAgent)
        self.assertEqual(a._element_stale("agent.click_element(0)"), "accessibility actions are not available")

    def test_element_check_names_the_problem(self):
        a = self.agent(Planner([]))
        a.uia_state.set(uia.take_snapshot(lambda: self.root))
        self.assertIsNone(a._element_stale("agent.click_element(0)"))
        self.assertIsNone(a._element_stale("agent.click_element(element_index=0)"))
        self.assertIn("is not in the current UI element list", a._element_stale("agent.click_element(77)"))
        self.assertIn("must be a literal", a._element_stale("agent.click_element(__import__('os'))"))
        self.nodes["save"].enabled = False
        self.assertIn("disabled now", a._element_stale("agent.click_element(0)"))

    def test_snapshot_id_of_an_agent_without_a_state(self):
        self.assertIsNone(runner.uia_state_id(object()))
        a = self.agent(Planner([]))
        a.uia_state.set(uia.take_snapshot(lambda: self.root))
        self.assertEqual(runner.uia_state_id(a), a.uia_state.current.id)


# ── the resident process ────────────────────────────────────────────────────


class FakeAgent:
    """Stands where ComputerAgent stands in Runner. `gate` holds run() open."""

    def __init__(self, gate=None, fail=None):
        self.gate = gate
        self.fail = fail
        self.ran = []

    def run(self, t):
        self.ran.append(t)
        if self.gate is not None:
            self.gate.wait(10)
        if self.fail is not None:
            raise self.fail
        return {"id": t.id, "status": "done", "steps": 1, "seconds": 0.0, "summary": "ok", "notes": [], "error": None}


def wait_for(predicate, seconds=5.0):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.01)
    return predicate()


class RunnerBase(unittest.TestCase):
    def setUp(self):
        self.events = Events()
        self.cursor_restores = []
        patches = [
            mock.patch.object(runner, "emit", self.events),
            mock.patch.object(runner, "restore_system_cursors", lambda: self.cursor_restores.append(1) or True),
            mock.patch.object(runner.pyautogui, "size", lambda: (1920, 1080)),
            mock.patch.object(dl, "read_screens", lambda: dl.order(SINGLE)),
        ]
        for patcher in patches:
            patcher.start()
            self.addCleanup(patcher.stop)
        saved = list(runner._engines)
        runner._engines.clear()
        self.addCleanup(lambda: [runner._engines.add(e) for e in saved])
        self.runner = runner.Runner()
        self.gates = []
        self.addCleanup(self._release_workers)

    def _release_workers(self):
        # Let every held worker end while the stand-in emitter is still in place.
        for g in self.gates:
            g.set()
        for th in threading.enumerate():
            if th.name.startswith(("task-", "stop-")):
                th.join(5)

    def use(self, agent):
        self.runner._get_agent = lambda: agent
        return agent

    def gate(self):
        g = threading.Event()
        self.gates.append(g)
        return g

    def of(self, name):
        return [f for e, f in self.events.sent if e == name]

    def join(self):
        t = self.runner._current
        if t is not None and t.thread is not None:
            t.thread.join(5)


class Commands(RunnerBase):
    def test_ping_says_idle_and_not_loaded(self):
        self.runner.handle({"cmd": "ping"})
        self.assertEqual(self.events.sent, [("pong", {"busy": False, "loaded": False})])

    def test_warm_reports_the_load_state(self):
        self.runner.handle({"cmd": "warm"})
        self.runner._agent = object()
        self.runner.handle({"cmd": "warm"})
        self.assertEqual(self.of("warm"), [{"state": "loading"}, {"state": "ready"}])

    def test_unknown_command(self):
        self.runner.handle({"cmd": "format-disk"})
        self.runner.handle({})
        self.assertEqual(self.of("error"), [{"message": "unknown cmd: format-disk"}, {"message": "unknown cmd: None"}])

    def test_empty_task_is_refused(self):
        agent = self.use(FakeAgent())
        for msg in ({"cmd": "run", "id": "t1"}, {"cmd": "run", "id": "t1", "task": "   "}, {"cmd": "run", "id": "t1", "task": None}):
            self.runner.handle(msg)
        self.assertEqual(self.of("error"), [{"id": "t1", "message": "task is empty"}] * 3)
        self.assertEqual(agent.ran, [])
        self.assertIsNone(self.runner._current)

    def test_a_task_runs_and_is_reported_once(self):
        agent = self.use(FakeAgent())
        self.runner.handle({"cmd": "run", "id": "t1", "task": " open notepad ", "max_steps": 7, "fast": True, "overlay": False})
        self.assertTrue(wait_for(lambda: self.of("task_done")))
        self.assertEqual(self.of("task_done"), [{"id": "t1", "status": "done", "steps": 1, "seconds": 0.0, "summary": "ok", "notes": [], "error": None}])
        t = agent.ran[0]
        self.assertEqual((t.id, t.text, t.max_steps, t.fast, t.overlay), ("t1", "open notepad", 7, True, False))
        self.assertTrue(wait_for(lambda: self.runner._current is None))
        self.runner.handle({"cmd": "ping"})
        self.assertEqual(self.of("pong"), [{"busy": False, "loaded": False}])

    def test_step_limit_is_kept_between_1_and_200(self):
        agent = self.use(FakeAgent())
        for i, given in enumerate([None, 0, -3, 1, 200, 201, 5000, "12"]):
            self.runner.handle({"cmd": "run", "id": f"t{i}", "task": "x", "max_steps": given})
            self.assertTrue(wait_for(lambda: len(self.of("task_done")) == i + 1 and self.runner._current is None))
        self.assertEqual([t.max_steps for t in agent.ran], [50, 50, 1, 1, 200, 200, 200, 12])
        self.assertTrue(all(t.overlay and not t.fast for t in agent.ran))      # the defaults

    def test_a_task_without_an_id_gets_one(self):
        agent = self.use(FakeAgent())
        self.runner.handle({"cmd": "run", "task": "x"})
        self.assertTrue(wait_for(lambda: self.of("task_done")))
        self.assertTrue(agent.ran[0].id.startswith("task-"))

    def test_second_task_while_one_runs_is_refused_as_busy(self):
        agent = self.use(FakeAgent(self.gate()))
        self.runner.handle({"cmd": "run", "id": "t1", "task": "x"})
        self.assertTrue(wait_for(lambda: agent.ran))
        self.runner.handle({"cmd": "run", "id": "t2", "task": "y"})
        self.assertEqual(self.of("error"), [{"id": "t2", "message": "busy", "busy_with": "t1"}])
        self.runner.handle({"cmd": "ping"})
        self.assertEqual(self.of("pong"), [{"busy": True, "loaded": False}])
        self.assertEqual(len(agent.ran), 1)
        agent.gate.set()
        self.assertTrue(wait_for(lambda: self.of("task_done")))
        self.assertEqual([d["id"] for d in self.of("task_done")], ["t1"])

    def test_an_agent_that_cannot_start_ends_the_task_as_an_error(self):
        def broken():
            raise RuntimeError("JARVIS_COMPUTER_API_URL / JARVIS_COMPUTER_API_KEY set nahi hain.")

        self.runner._get_agent = broken
        self.runner.handle({"cmd": "run", "id": "t1", "task": "x"})
        self.assertTrue(wait_for(lambda: self.of("task_done")))
        done = self.of("task_done")[0]
        self.assertEqual((done["id"], done["status"], done["steps"]), ("t1", "error", 0))
        self.assertIn("Computer agent could not start", done["summary"])
        self.assertIn("JARVIS_COMPUTER_API_KEY", done["error"])
        self.assertTrue(wait_for(lambda: self.runner._current is None))        # the next task can start

    def test_a_crash_inside_the_run_ends_the_task_as_an_error(self):
        self.use(FakeAgent(fail=ValueError("boom")))
        self.runner.handle({"cmd": "run", "id": "t1", "task": "x"})
        self.assertTrue(wait_for(lambda: self.of("task_done")))
        self.assertEqual(self.of("task_done")[0]["error"], "boom")


class Stopping(RunnerBase):
    def test_stop_with_nothing_running(self):
        self.runner.handle({"cmd": "stop", "id": "t1"})
        self.runner.handle({"cmd": "stop"})
        self.assertEqual(self.of("error"), [{"message": "no such task running", "id": "t1"}, {"message": "no such task running", "id": None}])
        self.assertEqual(self.cursor_restores, [])

    def test_stop_for_another_task_leaves_the_running_one_alone(self):
        agent = self.use(FakeAgent(self.gate()))
        self.runner.handle({"cmd": "run", "id": "t1", "task": "x"})
        self.assertTrue(wait_for(lambda: agent.ran))
        self.runner.handle({"cmd": "stop", "id": "t9"})
        self.assertEqual(self.of("error"), [{"message": "no such task running", "id": "t9"}])
        self.assertFalse(agent.ran[0].stop.is_set())
        self.assertEqual(self.of("stopping"), [])

    def test_stop_sets_the_tasks_flag_gives_the_cursor_back_and_the_worker_reports(self):
        gate = self.gate()

        class Obedient(FakeAgent):
            def run(inner, t):
                inner.ran.append(t)
                t.stop.wait(10)
                return {"id": t.id, "status": "stopped", "steps": 2, "seconds": 0.1, "summary": "s", "notes": [], "error": None}

        agent = self.use(Obedient(gate))
        self.runner.handle({"cmd": "run", "id": "t1", "task": "x"})
        self.assertTrue(wait_for(lambda: agent.ran))
        self.runner.handle({"cmd": "stop"})                         # no id = whatever runs
        self.assertTrue(wait_for(lambda: self.of("task_done")))
        self.assertEqual(self.of("stopping"), [{"id": "t1"}])
        self.assertEqual(self.cursor_restores, [1])
        self.assertEqual([(d["status"], d["steps"]) for d in self.of("task_done")], [("stopped", 2)])
        self.assertTrue(wait_for(lambda: self.runner._current is None))
        self.assertIsNone(self.runner._abandoned)

    def test_stop_cuts_the_cloud_calls_in_flight(self):
        from test_runner_units import FakeClient, FakeEngine

        engine = FakeEngine(FakeClient())
        client = engine.llm_client
        runner._engines.add(engine)
        agent = self.use(FakeAgent(self.gate()))
        self.runner.handle({"cmd": "run", "id": "t1", "task": "x"})
        self.assertTrue(wait_for(lambda: agent.ran))
        self.runner.handle({"cmd": "stop", "id": "t1"})
        self.assertEqual(client.closed, 1)
        with self.assertRaises(runner.TaskStopped):
            engine.llm_client.chat

    def test_a_worker_that_does_not_stop_in_time_is_left_behind_and_the_next_task_waits_for_it(self):
        gate = self.gate()
        agent = self.use(FakeAgent(gate))
        with mock.patch.object(runner, "STOP_JOIN_S", 0.05), mock.patch.object(runner, "ABANDON_WAIT_S", 0.05):
            self.runner.handle({"cmd": "run", "id": "t1", "task": "x"})
            self.assertTrue(wait_for(lambda: agent.ran))
            first = agent.ran[0]
            self.runner.handle({"cmd": "stop", "id": "t1"})
            # The user is told at once; the stuck thread is left behind.
            self.assertTrue(wait_for(lambda: self.of("task_done")))
            done = self.of("task_done")[0]
            self.assertEqual((done["id"], done["status"], done["summary"]), ("t1", "stopped", "Task stopped by request after 0 steps."))
            self.assertTrue(first.abandoned)
            self.assertIsNone(self.runner._current)
            self.assertIs(self.runner._abandoned, first)

            # The mouse is still held by the old thread: a new task does not run beside it.
            self.runner.handle({"cmd": "run", "id": "t2", "task": "y"})
            self.assertTrue(wait_for(lambda: len(self.of("task_done")) == 2))
            second = self.of("task_done")[1]
            self.assertEqual((second["id"], second["status"]), ("t2", "error"))
            self.assertIn("previous task is still releasing the mouse", second["error"])
            self.assertEqual(len(agent.ran), 1)

            # The old thread ends: its own (late) report is not sent a second time.
            gate.set()
            first.thread.join(5)
            self.assertEqual([d["id"] for d in self.of("task_done")], ["t1", "t2"])

            self.assertTrue(wait_for(lambda: self.runner._current is None))
            self.runner.handle({"cmd": "run", "id": "t3", "task": "z"})
            self.assertTrue(wait_for(lambda: len(self.of("task_done")) == 3))
            self.assertEqual(self.of("task_done")[2]["status"], "done")
            self.assertIsNone(self.runner._abandoned)


class Lifecycle(RunnerBase):
    def exits(self):
        patcher = mock.patch.object(runner.os, "_exit", side_effect=SystemExit)
        fake = patcher.start()
        self.addCleanup(patcher.stop)
        return fake

    def test_serve_boots_reads_commands_and_says_bye_when_stdin_ends(self):
        exit_ = self.exits()
        lines = ["\n", "   ", "not json\n", '{"cmd":"ping"}\n', "[1, 2]\n", '{"cmd":"nope"}']
        self.runner._load_agent = lambda: self.events.send("loaded-stub")
        with mock.patch.object(runner.Runner, "_stdin_lines", staticmethod(lambda: iter(lines))):
            with self.assertRaises(SystemExit):
                self.runner.serve()
        names = [e for e, _ in self.events.sent]
        self.assertEqual(names, ["booting", "loaded-stub", "error", "pong", "error", "error", "bye"])
        booting = self.events.sent[0][1]
        self.assertEqual(booting["screen"], {"width": 1920, "height": 1080})
        self.assertEqual(booting["pid"], os.getpid())
        errors = [f["message"] for f in self.of("error")]
        self.assertEqual(errors[0], "invalid json")
        self.assertIn("has no attribute 'get'", errors[1])           # a JSON list is not a command; the loop goes on
        self.assertEqual(errors[2], "unknown cmd: nope")
        exit_.assert_called_once_with(0)

    def test_shutdown_stops_the_running_task_first(self):
        exit_ = self.exits()
        agent = self.use(FakeAgent(self.gate()))
        self.runner.handle({"cmd": "run", "id": "t1", "task": "x"})
        self.assertTrue(wait_for(lambda: agent.ran))
        with self.assertRaises(SystemExit):
            self.runner.handle({"cmd": "shutdown"})
        self.assertTrue(agent.ran[0].stop.is_set())
        self.assertEqual(self.cursor_restores, [1])
        self.assertEqual(self.events.sent[-1], ("bye", {}))
        exit_.assert_called_once_with(0)

    def test_load_reports_ready_with_the_screen_and_the_models(self):
        self.use(FakeAgent())
        self.runner._load_agent()
        ready = self.of("ready")
        self.assertEqual(len(ready), 1)
        self.assertEqual(ready[0]["screen"], {"width": 1920, "height": 1080})
        self.assertEqual(ready[0]["pid"], os.getpid())
        self.assertEqual((ready[0]["planner"], ready[0]["grounding"]), (runner.PLANNER_MODEL, runner.GROUNDING_MODEL))
        self.runner.handle({"cmd": "ping"})
        self.assertEqual(self.of("pong"), [{"busy": False, "loaded": True}])

    def test_a_failed_load_says_why_and_exits_with_2(self):
        exit_ = mock.patch.object(runner.os, "_exit", side_effect=SystemExit(2)).start()
        self.addCleanup(mock.patch.stopall)

        def broken():
            raise ApiError(401)

        self.runner._get_agent = broken
        with self.assertRaises(SystemExit):
            self.runner._load_agent()
        self.assertEqual(len(self.of("load_error")), 1)
        self.assertIn("dobara sign in", self.of("load_error")[0]["message"])
        self.assertEqual(self.of("ready"), [])
        exit_.assert_called_once_with(2)

    def test_a_failed_load_of_an_unknown_kind_names_the_error(self):
        mock.patch.object(runner.os, "_exit", side_effect=SystemExit(2)).start()
        self.addCleanup(mock.patch.stopall)

        def broken():
            raise ImportError("No module named 'gui_agents'")

        self.runner._get_agent = broken
        with self.assertRaises(SystemExit):
            self.runner._load_agent()
        self.assertEqual(self.of("load_error"), [{"message": "ImportError: No module named 'gui_agents'"}])

    def test_the_agent_is_built_once(self):
        built = []

        class Once:
            def __init__(inner):
                built.append(inner)

        with mock.patch.object(runner, "ComputerAgent", Once):
            a = self.runner._get_agent()
            b = self.runner._get_agent()
        self.assertIs(a, b)
        self.assertEqual(len(built), 1)

    @unittest.skipUnless(sys.platform == "win32", "the whole-desktop size is read from the Windows monitor list")
    def test_screen_in_the_boot_message_is_the_whole_desktop(self):
        with mock.patch.object(dl, "read_screens", lambda: dl.order([(-1920, -48, 1920, 1080, False), (0, 0, 1920, 1080, True)])):
            r = runner.Runner()
        self.assertEqual(r._screen, (3840, 1128))


# ── the real agent object, built offline ────────────────────────────────────


class RealAgentOffline(unittest.TestCase):
    """ComputerAgent.__init__ with the real gui_agents, a dead local URL and a stand-in screen list.

    Building it makes no network call. Skipped where gui_agents is not installed.
    """

    @classmethod
    def setUpClass(cls):
        try:
            from gui_agents.s3.agents import grounding  # noqa: F401
        except Exception as err:  # noqa: BLE001
            raise unittest.SkipTest(f"gui_agents not importable: {err}")
        cls._engines_before = list(runner._engines)
        cls._points = list(runner.pyautogui.FAILSAFE_POINTS)
        screens = [(-1920, -48, 1920, 1080, False), (0, 0, 1920, 1080, True)]
        env = {k: v for k, v in os.environ.items() if k != "WAYLAND_DISPLAY"}
        with mock.patch.object(runner, "API_URL", "http://127.0.0.1:9/v1"), mock.patch.object(runner, "API_KEY", "test-key"), \
                mock.patch.object(runner, "GROUNDING_W", 0), mock.patch.object(runner, "GROUNDING_H", 0), \
                mock.patch.object(runner.pyautogui, "size", lambda: (2560, 1440)), \
                mock.patch.object(dl, "read_screens", lambda: dl.order(screens)), \
                mock.patch.dict(os.environ, env, clear=True):
            cls.agent = runner.ComputerAgent()

    @classmethod
    def tearDownClass(cls):
        runner.pyautogui.FAILSAFE_POINTS[:] = cls._points
        for eng in list(runner._engines):
            client = getattr(eng, "llm_client", None)
            if eng not in cls._engines_before and hasattr(client, "close"):
                try:
                    client.close()
                except Exception:  # noqa: BLE001 - already closed by a test
                    pass

    def test_no_api_settings_no_agent(self):
        for url, key in (("", "k"), ("http://127.0.0.1:9/v1", ""), ("", "")):
            with mock.patch.object(runner, "API_URL", url), mock.patch.object(runner, "API_KEY", key):
                with self.assertRaises(RuntimeError) as cm:
                    runner.ComputerAgent()
            self.assertIn("JARVIS_COMPUTER_API_URL", str(cm.exception))

    def test_the_model_is_told_the_size_of_the_picture_it_gets(self):
        a = self.agent
        params = a.grounding_agent.engine_params_for_grounding
        self.assertEqual((params["grounding_width"], params["grounding_height"]), (a.scaled_w, a.scaled_h))
        self.assertEqual((a.grounding_agent.width, a.grounding_agent.height), (a.screen_w, a.screen_h))
        self.assertLessEqual(max(a.scaled_w, a.scaled_h), dl.DESKTOP_MAX_DIM)

    @unittest.skipUnless(sys.platform == "win32", "the whole desktop is the agent's screen on Windows only")
    def test_windows_every_screen_is_the_agents_screen(self):
        a = self.agent
        self.assertEqual((a.origin, a.screen_w, a.screen_h, a.scaled_w, a.scaled_h), ((-1920, -48), 3840, 1128, 3840, 1128))
        # A point in the model's picture lands on the left screen (negative x).
        self.assertEqual(a.grounding_agent.resize_coordinates([100, 200]), [-1820, 152])
        self.assertEqual(a._grab, a._grab_desktop)

    @unittest.skipIf(sys.platform == "win32", "off Windows the agent's screen is pyautogui's one screen")
    def test_elsewhere_the_screen_is_shrunk_to_the_models_size(self):
        a = self.agent
        self.assertEqual((a.origin, a.screen_w, a.screen_h, a.scaled_w, a.scaled_h), ((0, 0), 2560, 1440, 1920, 1080))
        self.assertEqual(a.grounding_agent.resize_coordinates([960, 540]), [1280, 720])

    def test_the_planner_has_the_element_actions_and_no_code_agent(self):
        aci = self.agent.grounding_agent
        for name in ("click_element", "type_into", "select_element"):
            self.assertTrue(getattr(getattr(type(aci), name), "is_agent_action", False), name)
        self.assertIs(aci.uia_state, self.agent.uia_state)
        self.assertIsNone(aci.env)                                 # arbitrary Python / Bash stays off

    def test_every_eval_path_is_guarded_after_the_build(self):
        from gui_agents.s3.agents import worker
        from gui_agents.s3.utils import common_utils, formatters

        for mod in (common_utils, formatters, worker):
            self.assertIs(mod.create_pyautogui_code, action_guard.guarded_create_pyautogui_code)

    def test_the_agents_cloud_clients_have_a_timeout_and_can_be_cut_and_revived(self):
        mine = [e for e in runner._engines if e not in self._engines_before]
        self.assertGreaterEqual(len(mine), 2)                      # planner and grounding at least
        for eng in mine:
            self.assertEqual(eng.llm_client.timeout.read, runner.LLM_TIMEOUT_S)
            self.assertEqual(eng.llm_client.max_retries, 1)
        self.assertGreaterEqual(runner._abort_llm_calls(), len(mine))
        for eng in mine:
            with self.assertRaises(runner.TaskStopped):
                eng.llm_client.chat
        runner._revive_llm_clients()
        for eng in mine:
            self.assertEqual(eng.llm_client.timeout.read, runner.LLM_TIMEOUT_S)

    def test_a_payment_error_is_not_retried_for_a_minute(self):
        import httpx
        import openai
        from gui_agents.s3.core.engine import LMMEngineOpenRouter

        def status_error(status, text):
            response = httpx.Response(status, text=text, request=httpx.Request("POST", "http://127.0.0.1:9/v1/chat/completions"))
            return openai.APIStatusError(f"Error code: {status}", response=response, body=None)

        class Completions:
            def __init__(inner, errors):
                inner.errors, inner.calls = list(errors), 0

            def create(inner, **kwargs):
                inner.calls += 1
                if inner.errors:
                    raise inner.errors.pop(0)
                message = type("M", (), {"content": "ok"})()
                return type("R", (), {"choices": [type("C", (), {"message": message})()]})()

        def engine(errors):
            eng = LMMEngineOpenRouter(base_url="http://127.0.0.1:9/v1", api_key="k", model="m")
            real = eng.llm_client
            if hasattr(real, "close"):
                real.close()
            completions = Completions(errors)
            eng.llm_client = type("Client", (), {"chat": type("Chat", (), {"completions": completions})()})()
            return eng, completions

        for status, text in ((402, "insufficient_balance"), (401, "bad key"), (429, '{"error":"daily_limit"}'), (503, "billing_not_configured")):
            eng, completions = engine([status_error(status, text)] * 50)
            t0 = time.monotonic()
            with self.assertRaises(openai.APIStatusError):
                eng.generate([{"role": "user", "content": "hi"}])
            self.assertEqual(completions.calls, 1, status)
            self.assertLess(time.monotonic() - t0, 5, status)
        # A busy gateway (plain 429) is still retried, and the retry can succeed.
        eng, completions = engine([status_error(429, "queue full")])
        self.assertEqual(eng.generate([{"role": "user", "content": "hi"}]), "ok")
        self.assertEqual(completions.calls, 2)


if __name__ == "__main__":
    unittest.main()

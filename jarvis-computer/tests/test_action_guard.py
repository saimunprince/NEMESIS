"""E-05: planner code is never eval'd; only allow-listed literal agent calls run.

Run:
  computer-runtime\\venv\\Scripts\\python.exe -m unittest discover -s jarvis-computer/tests
"""

import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

import action_guard  # noqa: E402
from action_guard import ActionRefused  # noqa: E402


class FakeACI:
    """Same signatures as gui_agents OSWorldACI's @agent_action methods."""

    def __init__(self):
        self.calls = []
        self.obs = None

    def assign_screenshot(self, obs):
        self.obs = obs

    def _rec(self, name, **kw):
        self.calls.append((name, kw))
        return f"CODE:{name}"

    def click(self, element_description, num_clicks=1, button_type="left", hold_keys=[]):
        return self._rec("click", element_description=element_description, num_clicks=num_clicks,
                         button_type=button_type, hold_keys=hold_keys)

    def switch_applications(self, app_code):
        return self._rec("switch_applications", app_code=app_code)

    def open(self, app_or_filename):
        return self._rec("open", app_or_filename=app_or_filename)

    def type(self, element_description=None, text="", overwrite=False, enter=False):
        return self._rec("type", element_description=element_description, text=text,
                         overwrite=overwrite, enter=enter)

    def save_to_knowledge(self, text):
        return self._rec("save_to_knowledge", text=text)

    def drag_and_drop(self, starting_description, ending_description, hold_keys=[]):
        return self._rec("drag_and_drop", starting_description=starting_description,
                         ending_description=ending_description, hold_keys=hold_keys)

    def highlight_text_span(self, starting_phrase, ending_phrase, button="left"):
        return self._rec("highlight_text_span", starting_phrase=starting_phrase,
                         ending_phrase=ending_phrase, button=button)

    def set_cell_values(self, cell_values, app_name, sheet_name):
        return self._rec("set_cell_values")

    def call_code_agent(self, task=None):
        return self._rec("call_code_agent")

    def scroll(self, element_description, clicks, shift=False):
        return self._rec("scroll", element_description=element_description, clicks=clicks, shift=shift)

    def hotkey(self, keys):
        return self._rec("hotkey", keys=keys)

    def hold_and_press(self, hold_keys, press_keys):
        return self._rec("hold_and_press", hold_keys=hold_keys, press_keys=press_keys)

    def wait(self, time):
        return self._rec("wait", time=time)

    def done(self):
        return self._rec("done")

    def fail(self):
        return self._rec("fail")


class AllowedActions(unittest.TestCase):
    def run_ok(self, code):
        agent = FakeACI()
        out = action_guard.guarded_create_pyautogui_code(agent, code, {"screenshot": b"x"})
        self.assertEqual(agent.obs, {"screenshot": b"x"})
        self.assertEqual(len(agent.calls), 1)
        name, kw = agent.calls[0]
        self.assertEqual(out, f"CODE:{name}")
        return name, kw

    def test_click(self):
        name, kw = self.run_ok('agent.click("The OK button", 2, "right", ["ctrl"])')
        self.assertEqual(name, "click")
        self.assertEqual(kw, {"element_description": "The OK button", "num_clicks": 2,
                              "button_type": "right", "hold_keys": ["ctrl"]})

    def test_click_kwargs_and_whitespace(self):
        name, kw = self.run_ok('\n  agent.click(element_description="Save", num_clicks=1)  # go\n')
        self.assertEqual(kw["element_description"], "Save")
        self.assertEqual(kw["num_clicks"], 1)

    def test_type(self):
        _, kw = self.run_ok("agent.type(\"Search box\", \"hello 'world'; __import__('os')\", "
                            "overwrite=True, enter=True)")
        self.assertEqual(kw["text"], "hello 'world'; __import__('os')")
        self.assertTrue(kw["overwrite"] and kw["enter"])

    def test_type_no_element(self):
        _, kw = self.run_ok('agent.type(None, "abc")')
        self.assertIsNone(kw["element_description"])

    def test_hotkey(self):
        _, kw = self.run_ok("agent.hotkey(['ctrl', 'shift', 'esc'])")
        self.assertEqual(kw["keys"], ["ctrl", "shift", "esc"])

    def test_scroll_negative(self):
        _, kw = self.run_ok('agent.scroll("The page", -5, shift=False)')
        self.assertEqual(kw["clicks"], -5)

    def test_drag_and_drop(self):
        name, _ = self.run_ok('agent.drag_and_drop("file icon", "trash icon")')
        self.assertEqual(name, "drag_and_drop")

    def test_highlight(self):
        name, _ = self.run_ok('agent.highlight_text_span("Hello", "world", button="left")')
        self.assertEqual(name, "highlight_text_span")

    def test_hold_and_press(self):
        _, kw = self.run_ok("agent.hold_and_press(['alt'], ['tab', 'tab'])")
        self.assertEqual(kw["press_keys"], ["tab", "tab"])

    def test_misc(self):
        self.assertEqual(self.run_ok("agent.wait(1.5)")[1], {"time": 1.5})
        self.assertEqual(self.run_ok("agent.open('Notepad')")[0], "open")
        self.assertEqual(self.run_ok("agent.switch_applications('chrome')")[0], "switch_applications")
        self.assertEqual(self.run_ok("agent.save_to_knowledge(['a', 'b'])")[1], {"text": ["a", "b"]})
        self.assertEqual(self.run_ok("agent.done()")[0], "done")
        self.assertEqual(self.run_ok("agent.fail()")[0], "fail")

    def test_check_helper(self):
        self.assertIsNone(action_guard.check("agent.done()"))
        self.assertIsInstance(action_guard.check("open('x')"), str)


class RefusedActions(unittest.TestCase):
    BAD = [
        "__import__('os').system('x')",
        "agent.click(__import__('os'))",
        "open('x')",
        "agent.__class__",
        "agent.__class__()",
        "getattr(agent,'x')()",
        'agent.type(f"{x}")',
        "agent.type('a', f'{x}')",
        "agent.click(1)+1",
        "agent.click('a'); agent.done()",
        "agent.click('a')\nagent.done()",
        "(lambda: 0)()",
        "agent.click(lambda: 0)",
        "agent.click([x for x in 'ab'])",
        "agent.save_to_knowledge([x for x in 'ab'])",
        "agent.click(*['a'])",
        "agent.click(**{'element_description': 'a'})",
        "agent.click(x)",
        "agent.click(agent)",
        "agent.click('a'.upper())",
        "agent.click(('a')[0])",
        "agent.click('a' + 'b')",
        "agent.obs.click('a')",
        "self.click('a')",
        "agent.click('a')()",
        "agent.set_cell_values({'A1': 1}, 'x', 'Sheet1')",
        "agent.call_code_agent('rm -rf')",
        "agent.assign_screenshot({})",
        "agent.generate_coords('a', {})",
        "agent._rec('click')",
        "agent.click(b'bytes')",
        "agent.wait(1j)",
        "agent.click({**{}})",
        "agent.click(element_description='a', element_description='b')",
        "import os",
        "",
        "   ",
        "agent.click(",
        "[agent.done()]",
        "agent.done() if 1 else agent.fail()",
        "(yield)",
        "agent.click(-'a')",
        "agent.click(not 1)",
    ]

    def test_refused(self):
        for code in self.BAD:
            with self.subTest(code=code):
                agent = FakeACI()
                with self.assertRaises(ActionRefused):
                    action_guard.guarded_create_pyautogui_code(agent, code, {"screenshot": b""})
                self.assertEqual(agent.calls, [], "nothing must run")
                self.assertIsNone(agent.obs, "refused before touching the agent")
                self.assertIsInstance(action_guard.check(code), str)

    # Values that ACI splices into exec'd pyautogui code without repr().
    BAD_ARGS = [
        "agent.wait('1); __import__(\"os\").system(\"x\")#')",
        "agent.wait(10000)",
        "agent.wait(-1)",
        "agent.wait(True)",
        "agent.scroll('page', '1); import os')",
        "agent.scroll('page', 1.5)",
        "agent.click('a', '1); import os')",
        "agent.click('a', 99)",
        "agent.click('a', 1, \"left'); import os; ('\")",
        "agent.hotkey([\"ctrl'); __import__('os').system('x'); ('\"])",
        "agent.hotkey('ctrl')",
        "agent.hotkey(['a\\nb'])",
        "agent.hold_and_press(['alt'], [\"x\\\\\"])",
        "agent.highlight_text_span('a', 'b', button=\"left'); import os; ('\")",
        "agent.type(123)",
        "agent.type('a', 'b', overwrite='yes')",
        "agent.save_to_knowledge('not a list')",
        "agent.click('a', bogus=1)",
        "agent.click()",
        "agent.done(1)",
    ]

    def test_bad_args(self):
        for code in self.BAD_ARGS:
            with self.subTest(code=code):
                agent = FakeACI()
                with self.assertRaises(ActionRefused):
                    action_guard.guarded_create_pyautogui_code(agent, code, {"screenshot": b""})
                self.assertEqual(agent.calls, [])

    def test_too_long_and_deep(self):
        with self.assertRaises(ActionRefused):
            action_guard.parse_action("agent.type('a', '" + "x" * 30000 + "')")
        with self.assertRaises(ActionRefused):
            action_guard.parse_action("agent.save_to_knowledge(" + "[" * 50 + "]" * 50 + ")")
        with self.assertRaises(ActionRefused):
            action_guard.parse_action("agent.click(" + "(" * 5000 + "1" + ")" * 5000 + ")")


class AgainstRealGuiAgents(unittest.TestCase):
    """Runs only inside the computer-runtime venv where gui_agents is installed."""

    @classmethod
    def setUpClass(cls):
        try:
            from gui_agents.s3.agents import grounding  # noqa: F401
        except Exception as err:  # noqa: BLE001
            raise unittest.SkipTest(f"gui_agents not importable: {err}")

    def test_allow_list_matches_real_actions(self):
        from gui_agents.s3.agents.grounding import OSWorldACI as _Upstream
        import uia

        # The runner uses Agent S3's ACI plus the accessibility actions (gap #18).
        OSWorldACI = uia.make_aci_class(_Upstream)
        real = {n for n in dir(OSWorldACI)
                if getattr(getattr(OSWorldACI, n), "is_agent_action", False)}
        allowed = set(action_guard.ALLOWED_ACTIONS)
        self.assertTrue(allowed <= real, f"allow-list has unknown actions: {allowed - real}")
        self.assertEqual(real - allowed, set(action_guard.REFUSED_ACTIONS),
                         "a new upstream action must be reviewed and added or refused")
        # Our per-argument specs must name exactly the real parameters.
        import inspect
        for name, spec in action_guard.ALLOWED_ACTIONS.items():
            params = [p for p in inspect.signature(getattr(OSWorldACI, name)).parameters if p != "self"]
            self.assertEqual(sorted(params), sorted(spec), name)

    def test_install_patches_every_eval_path(self):
        action_guard.install()
        from gui_agents.s3.agents import worker
        from gui_agents.s3.utils import common_utils, formatters

        for mod in (common_utils, formatters, worker):
            self.assertIs(mod.create_pyautogui_code, action_guard.guarded_create_pyautogui_code)

        # The formatter's validity check (used to re-prompt the planner) now refuses.
        agent = FakeACI()
        ok, _ = formatters.CODE_VALID_FORMATTER(
            agent, {"screenshot": b""}, "```python\nagent.open(__import__('os').system('calc'))\n```")
        self.assertFalse(ok)
        self.assertEqual(agent.calls, [])
        ok, _ = formatters.CODE_VALID_FORMATTER(agent, {"screenshot": b""}, "```python\nagent.done()\n```")
        self.assertTrue(ok)

    def test_real_aci_generates_safe_code(self):
        """Literal args through the real OSWorldACI (no model calls needed)."""
        from gui_agents.s3.agents.grounding import OSWorldACI

        aci = OSWorldACI.__new__(OSWorldACI)  # skip engine setup; these actions need no model
        aci.platform = "windows"
        aci.notes = []
        out = action_guard.guarded_create_pyautogui_code(aci, "agent.hotkey(['ctrl', 'c'])", {"screenshot": b""})
        self.assertEqual(out, "import pyautogui; pyautogui.hotkey('ctrl', 'c')")
        out = action_guard.guarded_create_pyautogui_code(aci, "agent.wait(2)", {"screenshot": b""})
        self.assertEqual(out, "import time; time.sleep(2)")
        self.assertEqual(action_guard.guarded_create_pyautogui_code(aci, "agent.done()", {}), "DONE")


if __name__ == "__main__":
    unittest.main()

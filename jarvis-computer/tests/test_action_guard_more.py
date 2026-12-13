"""E-05, the corners of the allow-list: nested literals, odd inputs, an agent
that lacks the action, and the fail-closed install.

Run:
  computer-runtime\\venv\\Scripts\\python.exe -m unittest discover -s jarvis-computer/tests
"""

import os
import sys
import types
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))

import action_guard  # noqa: E402
from action_guard import ActionRefused  # noqa: E402
from test_action_guard import FakeACI  # noqa: E402


class LiteralArguments(unittest.TestCase):
    def refused(self, code, why):
        with self.assertRaises(ActionRefused) as cm:
            action_guard.parse_action(code)
        self.assertIn(why, str(cm.exception))

    def test_starred_element_inside_a_list_is_refused(self):
        self.refused("agent.hotkey([*['ctrl'], 'c'])", "starred element")
        self.refused("agent.hotkey(('ctrl', *('c',)))", "starred element")

    def test_dict_unpacking_inside_a_dict_is_refused(self):
        self.refused("agent.save_to_knowledge({**{'a': 'b'}})", "dict unpacking")

    def test_a_dict_literal_parses_to_its_value_but_no_action_takes_one(self):
        name, args, kwargs = action_guard.parse_action("agent.save_to_knowledge({'a': 1, 'b': [True, None]})")
        self.assertEqual((name, args, kwargs), ("save_to_knowledge", [{"a": 1, "b": [True, None]}], {}))
        # The type check then refuses it: the action takes a list of strings.
        agent = FakeACI()
        with self.assertRaises(ActionRefused) as cm:
            action_guard.dispatch(agent, "agent.save_to_knowledge({'a': 1})")
        self.assertIn("invalid value for 'text'", str(cm.exception))
        self.assertEqual(agent.calls, [])

    def test_a_call_hidden_in_a_dict_key_or_value_is_refused(self):
        self.refused("agent.save_to_knowledge({'a': open('x')})", "must be a literal")
        self.refused("agent.save_to_knowledge({len('a'): 'b'})", "must be a literal")

    def test_sign_only_on_a_plain_number(self):
        self.assertEqual(action_guard.parse_action("agent.scroll('list', +3)")[1], ["list", 3])
        self.assertEqual(action_guard.parse_action("agent.scroll('list', -3)")[1], ["list", -3])
        self.refused("agent.scroll('list', -'3')", "sign is only allowed on a number")
        self.refused("agent.scroll('list', -True)", "sign is only allowed on a number")
        self.refused("agent.scroll('list', --3)", "sign is only allowed on a number")
        self.refused("agent.scroll('list', ~3)", "must be a literal")

    def test_bytes_complex_and_ellipsis_literals_are_refused(self):
        self.refused("agent.open(b'calc')", "literal of type bytes")
        self.refused("agent.wait(2j)", "literal of type complex")
        self.refused("agent.open(...)", "literal of type ellipsis")

    def test_a_set_literal_is_refused(self):
        self.refused("agent.hotkey({'ctrl', 'c'})", "must be a literal")

    def test_code_that_is_not_a_string_is_refused(self):
        for bad in (None, 42, b"agent.done()", ["agent.done()"]):
            with self.assertRaises(ActionRefused) as cm:
                action_guard.parse_action(bad)
            self.assertIn("not a string", str(cm.exception))
            self.assertEqual(action_guard.check(bad), "action code is not a string")

    def test_blank_code_is_refused(self):
        self.refused("", "empty")
        self.refused("   \n\t ", "empty")

    def test_a_null_byte_in_the_code_is_refused_not_raised(self):
        # ast.parse raises ValueError (not SyntaxError) on a null byte on some Pythons.
        reason = action_guard.check("agent.done()\x00")
        self.assertIsNotNone(reason)

    def test_duplicate_keyword_is_refused(self):
        # Python's own parser rejects a repeated keyword; either way nothing runs.
        self.assertIsNotNone(action_guard.check("agent.wait(time=1, time=2)"))

    def test_nesting_limit_is_exactly_four_levels(self):
        ok = "agent.save_to_knowledge([[[['x']]]])"       # the string sits at depth 4
        self.assertEqual(action_guard.parse_action(ok)[1], [[[[["x"]]]]])
        self.refused("agent.save_to_knowledge([[[[['x']]]]])", "nested too deeply")


class Dispatch(unittest.TestCase):
    def test_parameter_the_spec_does_not_know_is_refused(self):
        class Wider(FakeACI):
            def wait(self, time, reason="because"):  # an upstream signature that grew a parameter
                return self._rec("wait", time=time, reason=reason)

        agent = Wider()
        with self.assertRaises(ActionRefused) as cm:
            action_guard.dispatch(agent, "agent.wait(1, 'now')")
        self.assertIn("does not take 'reason'", str(cm.exception))
        self.assertEqual(agent.calls, [])
        # Without the extra argument the same call is fine.
        self.assertEqual(action_guard.dispatch(agent, "agent.wait(1)"), "CODE:wait")

    def test_agent_without_the_action_is_refused(self):
        class Bare:
            done = "not callable"

            def assign_screenshot(self, obs):
                self.obs = obs

        with self.assertRaises(ActionRefused) as cm:
            action_guard.dispatch(Bare(), "agent.wait(1)")
        self.assertIn("agent has no action 'wait'", str(cm.exception))
        with self.assertRaises(ActionRefused) as cm:
            action_guard.dispatch(Bare(), "agent.done()")
        self.assertIn("agent has no action 'done'", str(cm.exception))

    def test_refused_code_does_not_even_get_the_screenshot(self):
        agent = FakeACI()
        with self.assertRaises(ActionRefused):
            action_guard.guarded_create_pyautogui_code(agent, "agent.call_code_agent('rm -rf')", {"screenshot": b"x"})
        self.assertIsNone(agent.obs)
        self.assertEqual(agent.calls, [])

    def test_wrong_arity_names_the_action(self):
        agent = FakeACI()
        with self.assertRaises(ActionRefused) as cm:
            action_guard.dispatch(agent, "agent.done(1)")
        self.assertIn("bad arguments for agent.done", str(cm.exception))
        with self.assertRaises(ActionRefused):
            action_guard.dispatch(agent, "agent.click()")
        self.assertEqual(agent.calls, [])

    def test_value_limits(self):
        agent = FakeACI()
        allowed = [
            "agent.wait(60)", "agent.wait(0)", "agent.wait(0.5)",
            "agent.click('x', 5)", "agent.scroll('x', 100)", "agent.scroll('x', -100)",
            "agent.hotkey(['f1','f2','f3','f4','f5','f6','f7','f8','f9','f10'])",
            "agent.hotkey(('ctrl', 'c'))",
        ]
        for code in allowed:
            action_guard.dispatch(agent, code)
        refused = [
            "agent.wait(60.5)", "agent.wait(-1)", "agent.wait(True)", "agent.wait('1')",
            "agent.wait(1e999)",                      # inf
            "agent.click('x', 0)", "agent.click('x', 6)", "agent.click('x', 1.0)", "agent.click('x', True)",
            "agent.click('x', 1, 'LEFT')", "agent.click('x', 1, 'left; import os')",
            "agent.scroll('x', 101)", "agent.scroll('x', -101)", "agent.scroll('x', 1, 1)",
            "agent.hotkey(['f1','f2','f3','f4','f5','f6','f7','f8','f9','f10','f11'])",
            "agent.hotkey(['a\\'b'])", "agent.hotkey(['a\\\\'])", "agent.hotkey(['a\"'])",
            "agent.hotkey([''])", "agent.hotkey(['" + "k" * 33 + "'])", "agent.hotkey(['\\n'])",
            "agent.hotkey('ctrl')", "agent.hotkey([1])",
            "agent.type(1, 'x')", "agent.type(None, None)", "agent.type(None, 'x', 1)",
            "agent.save_to_knowledge('one string')", "agent.save_to_knowledge([1])",
            "agent.click_element(-1)", "agent.click_element(1000)", "agent.click_element('3')",
            "agent.select_element(True)", "agent.type_into(1, 5)",
        ]
        before = len(agent.calls)
        for code in refused:
            with self.assertRaises(ActionRefused, msg=code):
                action_guard.dispatch(agent, code)
        self.assertEqual(len(agent.calls), before)


class InstallFailsClosed(unittest.TestCase):
    """install() with stand-in gui_agents modules (the real ones are in test_action_guard)."""

    def setUp(self):
        self._saved = {n: sys.modules.get(n) for n in self.names()}

    def tearDown(self):
        for name, mod in self._saved.items():
            if mod is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = mod

    @staticmethod
    def names():
        out = set()
        for target in action_guard._PATCH_TARGETS:
            parts = target.split(".")
            for i in range(1, len(parts) + 1):
                out.add(".".join(parts[:i]))
        return sorted(out)

    def fake_packages(self, without=None, readonly=None):
        mods = {}
        for name in self.names():
            mod = types.ModuleType(name)
            mod.__path__ = []
            mods[name] = mod
        for target in action_guard._PATCH_TARGETS:
            if target != without:
                mods[target].create_pyautogui_code = lambda agent, code, obs: eval(code)  # noqa: S307 - the thing being replaced
        if readonly:
            class Sticky(types.ModuleType):
                def __setattr__(self, key, value):
                    if key == "create_pyautogui_code" and "create_pyautogui_code" in self.__dict__:
                        return  # keeps the unguarded one, silently
                    super().__setattr__(key, value)

            sticky = Sticky(readonly)
            sticky.__path__ = []
            sticky.create_pyautogui_code = mods[readonly].create_pyautogui_code
            mods[readonly] = sticky
        sys.modules.update(mods)
        return mods

    def test_every_target_gets_the_guard(self):
        mods = self.fake_packages()
        action_guard.install()
        for target in action_guard._PATCH_TARGETS:
            self.assertIs(mods[target].create_pyautogui_code, action_guard.guarded_create_pyautogui_code)

    def test_a_missing_eval_path_stops_the_install(self):
        self.fake_packages(without="gui_agents.s3.utils.formatters")
        with self.assertRaises(RuntimeError) as cm:
            action_guard.install()
        self.assertIn("gui_agents.s3.utils.formatters.create_pyautogui_code not found", str(cm.exception))
        self.assertIn("refusing to run unguarded", str(cm.exception))

    def test_a_patch_that_did_not_stick_stops_the_install(self):
        self.fake_packages(readonly="gui_agents.s3.agents.worker")
        with self.assertRaises(RuntimeError) as cm:
            action_guard.install()
        self.assertIn("gui_agents.s3.agents.worker.create_pyautogui_code is not guarded", str(cm.exception))


if __name__ == "__main__":
    unittest.main()

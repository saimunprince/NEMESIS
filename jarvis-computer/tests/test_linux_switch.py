"""Linux `switch_applications`: the launcher, not wmctrl. Other platforms keep the upstream action."""

import ast
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import uia  # noqa: E402


class Base:
    def __init__(self, platform):
        self.platform = platform

    def switch_applications(self, app_code):
        return f"UPSTREAM {app_code}"


class SwitchApplications(unittest.TestCase):
    def setUp(self):
        self.cls = uia.make_aci_class(Base)

    def test_linux_uses_the_launcher_with_plain_pyautogui_calls(self):
        code = self.cls("linux").switch_applications("Fire'fox")
        self.assertNotIn("wmctrl", code)
        self.assertNotIn("subprocess", code)
        tree = ast.parse(code)  # the quote in the name must not break the code
        imports = {a.name for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names}
        self.assertEqual(imports, {"pyautogui", "time"})
        self.assertIn("pyautogui.hotkey('win')", code)
        self.assertIn(repr("Fire'fox"), code)

    def test_other_platforms_keep_upstream(self):
        self.assertEqual(self.cls("windows").switch_applications("x"), "UPSTREAM x")
        self.assertEqual(self.cls("darwin").switch_applications("x"), "UPSTREAM x")

    def test_it_is_an_agent_action(self):
        self.assertTrue(getattr(self.cls.switch_applications, "is_agent_action", False))


if __name__ == "__main__":
    unittest.main()

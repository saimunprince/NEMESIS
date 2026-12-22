"""Wayland on a scaled display: clicks follow the input portal's (logical) desktop size, not
XWayland's physical root size (audit, 20 Dec 2026: at 200% every click landed twice as far out)."""

import os
import sys
import types
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))

import runner  # noqa: E402


class FitPortal(unittest.TestCase):
    def agent(self, portal_size):
        a = runner.ComputerAgent.__new__(runner.ComputerAgent)
        a.screen_w, a.screen_h = 3840, 2160  # XWayland root at 200%
        a.scaled_w, a.scaled_h = runner._scaled_size(3840, 2160, runner.SCREENSHOT_MAX_DIM)
        a._gui = types.SimpleNamespace(size=lambda: portal_size)
        a.grounding_agent = types.SimpleNamespace(width=3840, height=2160, engine_params_for_grounding={})
        return a

    def test_takes_the_portal_size(self):
        a = self.agent((1920, 1080))
        a._fit_portal()
        self.assertEqual((a.screen_w, a.screen_h), (1920, 1080))
        self.assertEqual((a.grounding_agent.width, a.grounding_agent.height), (1920, 1080))
        # A point in the model's picture now lands on the portal's desktop.
        x = round(a.scaled_w / 2 * a.screen_w / a.scaled_w)
        self.assertEqual(x, 960)

    def test_keeps_its_size_when_the_portal_has_none(self):
        a = self.agent((0, 0))
        a._fit_portal()
        self.assertEqual((a.screen_w, a.screen_h), (3840, 2160))


if __name__ == "__main__":
    unittest.main()

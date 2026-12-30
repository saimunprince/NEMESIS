"""The screen lane (vision/text_lane.py) as a tool: a job that did not finish is not a success.

Before round 3 only "stopped" and "failed" came back as an error. A lane that ran out of model
rounds ("NOT FINISHED") or hit its step limit ("STOPPED at the step limit") came back as a fine
result, so the chat step showed done and a later "I've done it" had a successful tool behind it.

Run (from jarvis-voice/):  python -m unittest tests.test_text_lane_unfinished -v
"""

from __future__ import annotations

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from tests.test_text_lane import SAVE, FakeBrain, body, run_lane, screen_with  # noqa: E402


class Unfinished(unittest.TestCase):
    def test_rounds_run_out_is_an_error_result(self) -> None:
        _fake, tools = screen_with([SAVE], text_lane=True)
        result, _model = run_lane(tools, FakeBrain(), [""] * 10)
        self.assertIn("NOT FINISHED", body(result))
        self.assertTrue(result["is_error"])

    def test_the_step_limit_is_an_error_result(self) -> None:
        _fake, tools = screen_with([SAVE], text_lane=True, text_lane_steps=2)
        result, _model = run_lane(tools, FakeBrain(), ["click 1\n" * 5 + "done\n"] * 4)
        self.assertIn("STOPPED at the step limit", body(result))
        self.assertTrue(result["is_error"])

    def test_done_and_a_question_stay_fine_results(self) -> None:
        _fake, tools = screen_with([SAVE], text_lane=True)
        result, _model = run_lane(tools, FakeBrain(), ["click 1\ndone saved\n"])
        self.assertFalse(result["is_error"], body(result))
        result, _model = run_lane(tools, FakeBrain(), ["ask Which one?\n"])
        self.assertFalse(result["is_error"], body(result))


if __name__ == "__main__":
    unittest.main()

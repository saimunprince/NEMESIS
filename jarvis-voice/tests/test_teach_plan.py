"""R6 teach by showing: the workflow plan a taught skill carries is a valid workflow for tasks/plan.py.

The plan comes from electron/services/teach/draft.js (written to teach_plan_vectors.json by
tools/gen-teach-plan-vectors.js; the Node test fails when that file is out of date). Here it goes
through the engine's own plan checks: every step is accepted, clicks make the workflow dry-run
first (the user's yes before anything runs), a control named "Delete ..." is high risk (asked again
right before it), and every step acts on the screen (so it runs only from a live request).
"""

from __future__ import annotations

import json
import os
import unittest

from jarvis_voice.tasks import plan as plan_mod

HERE = os.path.dirname(os.path.abspath(__file__))


class TaughtPlanTests(unittest.TestCase):
    def setUp(self):
        with open(os.path.join(HERE, "teach_plan_vectors.json"), encoding="utf-8") as fh:
            self.parts = json.load(fh)["parts"]

    def test_every_part_is_a_valid_workflow(self):
        self.assertEqual(len(self.parts), 1)
        steps = plan_mod.make_steps(self.parts[0])
        self.assertEqual(len(steps), len(self.parts[0]))
        self.assertTrue(plan_mod.needs_dry_run(steps))
        self.assertTrue(plan_mod.touches_screen(steps))

    def test_risks_follow_the_controls(self):
        steps = plan_mod.make_steps(self.parts[0])
        by_name = {str(s["args"].get("name")): s for s in steps if s["tool"].endswith("click_element")}
        self.assertEqual(by_name["Delete account"]["risk"], "high")
        self.assertIn(by_name["Text editor"]["risk"], ("medium", "high"))
        for step in steps:
            self.assertFalse(step["retry_safe"] and step["kind"] in ("click", "type", "key", "delete"))

    def test_a_key_that_can_send_or_submit_is_high(self):
        # A recorded Return (a login form here) is asked again right before it, like a Send click;
        # an arrow key stays medium.
        steps = plan_mod.make_steps(self.parts[0])
        keys = {s["args"]["text"]: s for s in steps if s["tool"] == "mcp__computer__key"}
        self.assertEqual(keys["Return"]["risk"], "high")
        self.assertEqual(keys["Return"]["kind"], "submit")
        self.assertEqual(keys["Down"]["risk"], "medium")
        self.assertEqual(keys["ctrl+s"]["risk"], "medium")

    def test_no_password_or_masked_text_is_typed(self):
        steps = plan_mod.make_steps(self.parts[0])
        typed = [s["args"]["text"] for s in steps if s["tool"] == "mcp__computer__type"]
        self.assertEqual(typed[0], "Dear team")             # the user kept this text
        self.assertTrue(typed[1].startswith("<ASK THE USER"))  # masked: asked at run time
        self.assertEqual(len(typed), 2)                      # the password step types nothing


if __name__ == "__main__":
    unittest.main()

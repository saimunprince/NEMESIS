# Ported from the owner's ERIX repo (tests/test_promises.py), adapted to unittest.
"""promises.py: replies that said they would act, and then didn't.

Most of these are about what must NOT count: a generous detector turns a useful check into noise.
Run (from jarvis-voice/):  python -m unittest tests.test_promises -v
"""

from __future__ import annotations

import ast
import inspect
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import promises  # noqa: E402
from jarvis_voice.promises import broke_a_promise, promised  # noqa: E402


class WhatIsAPromise(unittest.TestCase):
    def test_a_commitment_to_act_is_a_promise(self):
        for text in ("I'll check that file for you.", "Let me look at the logs.", "I'm going to read it now.",
                     "On it.", "Give me a second.", "ekhoni dekhchi mama", "kore dicchi, ek second", "ami khujchi",
                     "dekhe bolchi", "I’ll check that now.", "এখনই দেখছি।", "এক সেকেন্ড, করে দিচ্ছি।"):
            self.assertTrue(promised(text), text)

    def test_the_past_tense_is_a_different_bug(self):
        for text in ("I opened it and the config looks fine.", "I've read the file — nothing unusual.", "kore diyechi",
                     "dekhe niyechi", "hoye geche", "করে দিয়েছি।"):
            self.assertEqual(promised(text), "", text)

    def test_asking_permission_is_correct_behaviour(self):
        for text in ("Should I check that for you?", "Do you want me to open it?", "I can read it if you like.",
                     "chaile dekhte pari", "korte parbo, bolun", "abar korbo?", "চাইলে দেখতে পারি।"):
            self.assertEqual(promised(text), "", text)

    def test_ordinary_conversation_is_not_a_promise(self):
        for text in ("The weather in Dhaka is 31 degrees.", "Assalamu Walaikum, kemon achen?",
                     "That function returns early when the list is empty.", "", "   "):
            self.assertEqual(promised(text), "", text)

    def test_a_report_that_mentions_checking_again_is_not_broken(self):
        self.assertEqual(promised("I checked it and I'll check again after the build"), "")


class KeptOrBroken(unittest.TestCase):
    def test_a_promise_with_a_tool_call_is_kept(self):
        self.assertEqual(broke_a_promise("I'll check that now", 1), "")

    def test_a_promise_with_nothing_run_is_broken(self):
        self.assertEqual(broke_a_promise("I'll check that now", 0), "I'll check")

    def test_which_tool_ran_is_deliberately_not_checked(self):
        src = inspect.getsource(broke_a_promise)
        self.assertIn("tool_calls > 0", src)
        self.assertNotIn("name ==", src)

    def test_no_promise_means_nothing_to_break(self):
        self.assertEqual(broke_a_promise("The weather is fine.", 0), "")

    def test_the_detector_is_pure(self):
        tree = ast.parse(inspect.getsource(promises))
        for node in ast.walk(tree):
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                mod = getattr(node, "module", None) or node.names[0].name
                self.assertIn(mod, ("re", "__future__"), mod)

    def test_the_nudge_asks_to_act_or_say_so(self):
        note = promises.NUDGE.format(said="let me check")
        self.assertIn("no tool ran", note)
        self.assertIn("say plainly", note)
        self.assertTrue(note.startswith("[Engine note, not their words"))


class Statives(unittest.TestCase):
    """Found by reading a real day's replies: -chi carries both "I am doing" and "I am in this state"."""

    def test_noticing_something_about_the_user_is_not_a_promise(self):
        self.assertEqual(promised("Sir, ami dekhchi apni prochur news report niye kaaj koren."), "")

    def test_missing_something_is_a_deficit(self):
        self.assertEqual(promised("Sir, ami kichu important context miss korchi mone hochche."), "")

    def test_describing_what_it_is_using(self):
        self.assertEqual(promised("Sir, voice channel ei momente down, text fallback model use korchi."), "")

    def test_english_and_bangla_statives(self):
        self.assertEqual(promised("I'm missing the file path you meant."), "")
        self.assertEqual(promised("I notice that you ask for this every morning."), "")
        self.assertEqual(promised("আমি দেখছি আপনি প্রতিদিন খবর শোনেন।"), "")
        self.assertEqual(promised("এখন অফলাইন মডেল ব্যবহার করছি।"), "")

    def test_the_veto_does_not_swallow_real_promises(self):
        for reply in ("Ami research korchi, ekta moment din.", "Ami ekta notun mission shuru korchi.",
                      "Ami onno kichu khuje ber korchi.", "Thik ache. Ami brief me command-ta save korar option dekhchi.",
                      "Now, let me get you caught up on the world."):
            self.assertTrue(promised(reply), reply)

    def test_a_hedge_is_not_a_promise(self):
        self.assertEqual(promised("Mone hochche ami kichu miss korchi."), "")


if __name__ == "__main__":
    unittest.main()

"""SEC-15, engine side: a PIN or one-time code given in answer to the assistant is masked in what
the engine keeps (its log, its security events, a memory line saved from the user's words), by the
same rule as the app's chat history (electron/services/chat-pin-mask.js). The live turn is untouched.

Run (from jarvis-voice/):  python -m unittest tests.test_pin_mask -v
"""

from __future__ import annotations

import os
import re
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from loguru import logger  # noqa: E402

from jarvis_voice import audit, logcid, pin_mask  # noqa: E402

MASK = pin_mask.MASK
NODE_RULE = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
                         "electron", "services", "chat-pin-mask.js")


class TheRuleIsTheAppsRule(unittest.TestCase):
    """The same sample lines as tests/node/chat-pin-mask.test.js."""

    def test_a_request_for_a_pin_or_a_code_in_three_languages(self):
        for text in ("What is your PIN?", "Please enter your 4-digit PIN.", "Tell me the OTP you received",
                     "I sent a code. What is the verification code?", "Type the one-time code from the SMS.",
                     "আপনার পিন দিন", "পিন কোডটা কত?", "ওটিপি বলুন", "अपना पिन बताएं"):
            with self.subTest(text=text):
                self.assertTrue(pin_mask.asks_for_pin(text))

    def test_talk_about_a_pin_that_is_not_a_request_to_type_it_here(self):
        for text in ("Your PIN was changed.", "I pinned the tab for you.",
                     "Open Settings, People, and prove it is you with your PIN, then ask again.",
                     "Please enter your PIN in Settings, People, then ask again.",
                     "The spin class is at 6. Tell me if you want a reminder.", "What time should I set the alarm?", "", None):
            with self.subTest(text=text):
                self.assertFalse(pin_mask.asks_for_pin(text))

    def test_runs_of_digits_in_three_scripts_and_the_length_is_not_kept(self):
        self.assertEqual(pin_mask.mask_digit_runs("4815"), MASK)
        self.assertEqual(pin_mask.mask_digit_runs("it is 4 8 1 5 ok"), f"it is {MASK} ok")
        self.assertEqual(pin_mask.mask_digit_runs("48-15 and 123456"), f"{MASK} and {MASK}")
        self.assertEqual(pin_mask.mask_digit_runs("৪৮১৫"), MASK)
        self.assertEqual(pin_mask.mask_digit_runs("४८१५"), MASK)
        self.assertEqual(pin_mask.mask_digit_runs("no digits here"), "no digits here")
        self.assertEqual(pin_mask.mask_digit_runs(pin_mask.mask_digit_runs("my pin 4815")), f"my pin {MASK}")

    def test_the_patterns_are_the_ones_in_the_apps_file(self):
        with open(NODE_RULE, encoding="utf-8") as handle:
            source = handle.read()
        self.assertEqual(re.search(r"const MASK = '([^']+)';", source).group(1), MASK)
        for name, pattern in (("NAMED", pin_mask._NAMED), ("ASKS", pin_mask._ASKS), ("ELSEWHERE", pin_mask._ELSEWHERE)):
            with self.subTest(name=name):
                self.assertEqual(re.search(rf"const {name} = /(.+)/i;", source).group(1), pattern.pattern)
        self.assertIn(r"split(/(?<=[.!?？।\n])/)", source)
        self.assertEqual(pin_mask._SENTENCE_END.pattern, "(?<=[.!?？।\\n])")
        self.assertIn(r"'[0-9\\u09E6-\\u09EF\\u0966-\\u096F]'", source)
        self.assertIn("`${DIGIT}(?:[ \\\\t.-]?${DIGIT})+`", source)
        self.assertEqual(pin_mask._RUN.pattern, "[0-9\u09E6-\u09EF\u0966-\u096F](?:[ \\t.-]?[0-9\u09E6-\u09EF\u0966-\u096F])+")


class WhatTheEngineKeeps(unittest.TestCase):
    def setUp(self):
        pin_mask.reset()
        self.addCleanup(pin_mask.reset)

    def test_only_the_direct_answer_is_masked(self):
        self.assertEqual(pin_mask.note_answer("call 01711000000", "Calling."), "call 01711000000")
        self.assertEqual(pin_mask.note_answer("2468", "Enter your PIN to continue."), MASK)
        self.assertEqual(pin_mask.note_answer("also remind me at 1030", "Okay, thanks."), "also remind me at 1030")
        self.assertEqual(pin_mask.note_answer("৯৯৮৮৭৭", "ওটিপি বলুন"), MASK)

    def test_a_line_heard_while_an_answer_is_expected_is_masked_before_the_brain_gets_it(self):
        self.assertEqual(pin_mask.heard("it is 4815"), "it is 4815")
        pin_mask.reply_said("Sure. What is your PIN?")
        self.assertTrue(pin_mask.expected())
        self.assertEqual(pin_mask.heard("it is 4815"), f"it is {MASK}")
        self.assertEqual(pin_mask.note_answer("it is 4815", ""), f"it is {MASK}")  # the window was open
        self.assertFalse(pin_mask.expected())
        pin_mask.reply_said("Done. Anything else?")
        self.assertEqual(pin_mask.heard("call 999"), "call 999")

    def test_log_lines_that_repeat_the_answer_are_masked(self):
        lines: list[str] = []
        logcid.install()
        sink = logger.add(lambda message: lines.append(str(message)), level="DEBUG", format="{message} {extra}")
        try:
            logger.info("before: a line with 4815 in it")
            pin_mask.note_answer("my pin is 4 8 1 5", "What is your PIN?")
            logger.info("brain: the line did not reach the brain — my pin is 4 8 1 5")
            logger.bind(said="4815").warning("typed as text — remember(pin=4815)")
            logger.info("unrelated number 777")
        finally:
            logger.remove(sink)
        text = "".join(lines)
        self.assertIn("before: a line with 4815 in it", lines[0])  # nothing was known yet
        rest = "".join(lines[1:])
        self.assertNotIn("4815", rest)
        self.assertNotIn("4 8 1 5", rest)
        self.assertIn(MASK, rest)
        self.assertIn("777", text)

    def test_security_events_are_masked_too(self):
        pin_mask.note_answer("48-15", "Please tell me the passcode.")
        event = audit.build("tool_denied", tool="type_text", command="type 48-15 then 4815", reason="x")
        self.assertNotIn("48-15", repr(event))
        self.assertNotIn("4815", repr(event))
        self.assertIn(MASK, event["command"])

    def test_the_marks_are_forgotten_after_a_while(self):
        with mock.patch.object(pin_mask.time, "monotonic", lambda: 1000.0):
            pin_mask.note_answer("4815", "What is your PIN?")
            self.assertEqual(pin_mask.scrub("x 4815"), f"x {MASK}")
        with mock.patch.object(pin_mask.time, "monotonic", lambda: 1000.0 + pin_mask.KEEP_SECS + 1):
            self.assertEqual(pin_mask.scrub("x 4815"), "x 4815")
        self.assertEqual(pin_mask.scrub(None), None)
        self.assertEqual(pin_mask.scrub(5), 5)


class TheBrainKeepsTheMaskedLine(unittest.TestCase):
    def setUp(self):
        pin_mask.reset()
        self.addCleanup(pin_mask.reset)
        from jarvis_voice import agent

        async def listener(*_args, **_kwargs):
            return None

        self.brain = agent.AgentBrain(agent.AgentConfig(model="m", system_prompt="s", env={}, cwd=".", voice=False), listener=listener)

    def said(self, text):
        import asyncio

        async def run():
            with mock.patch.object(type(self.brain), "_emit", mock.AsyncMock(), create=True):
                try:
                    await self.brain._voice(text)
                except Exception:  # noqa: BLE001 - only the bookkeeping at the top of _voice matters here
                    pass

        asyncio.run(run())

    def test_the_model_gets_the_real_line_and_the_kept_copy_is_masked(self):
        self.brain._reset_turn("hello", cue=False)
        self.said("I can do that. ")
        self.said("What is your PIN?")
        self.assertTrue(pin_mask.expected())
        self.brain._reset_turn("it is 4815", cue=False)
        self.assertEqual(self.brain._turn_line, "it is 4815")        # what the live turn uses
        self.assertEqual(self.brain._kept_line, f"it is {MASK}")     # what is kept
        self.assertFalse(pin_mask.expected())
        # The same line sent again (a retry) keeps its masked copy.
        self.brain._reset_turn("it is 4815", cue=False)
        self.assertEqual(self.brain._kept_line, f"it is {MASK}")
        self.said("Thanks, done.")
        self.brain._reset_turn("call 999 now", cue=False)
        self.assertEqual(self.brain._kept_line, "call 999 now")

    def test_a_memory_line_saved_from_their_words_uses_the_kept_copy(self):
        import inspect

        from jarvis_voice import agent_typed

        source = inspect.getsource(agent_typed)
        self.assertNotIn("fact_from_line(self._turn_line)", source)
        self.assertNotIn("fact_with_their_words(fact, self._turn_line)", source)
        self.assertIn("self._line_to_keep()", source)
        self.brain._reset_turn("x", cue=False)
        self.said("Tell me the OTP you received")
        self.brain._reset_turn("mone rakho otp 998877", cue=False)
        self.assertEqual(self.brain._line_to_keep(), f"mone rakho otp {MASK}")


if __name__ == "__main__":
    unittest.main()

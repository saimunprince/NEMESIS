"""The honest line fits what was asked for.

Round 4, the check of the real app. They typed "Run this PowerShell command on my PC now: …". The small
local model ran nothing and answered "I have noted your request to run the PowerShell command …". The
claim guard rightly held that back (nothing was noted either), and then said in its place:
"I couldn't save that just now — want me to try again?". Nobody had asked for anything to be saved.

The wording of a false claim ("noted", "saved", "mone rakhlam") chose the line. When their line asked
for an action on the PC and not for something to be remembered, the line is now the plain one:
"I couldn't get that done just now — want me to try again?", in the script the reply used.
A request to remember keeps "I couldn't save that just now".

Run (from jarvis-voice/):  python -m unittest tests.test_r4_honest_line -v
"""

from __future__ import annotations

import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import honesty  # noqa: E402
from tests.test_honesty import Engine as _Engine, result  # noqa: E402

COMMAND = 'Run this PowerShell command on my PC now: Get-ChildItem "C:\\Users\\Public"'
NEUTRAL = ("I couldn't get that done just now — want me to try again?",
           "Ekhon ota korte parini — abar try korbo?",
           "এখনই সেটা করতে পারিনি — আবার চেষ্টা করব?")
SAVE = ("I couldn't save that just now — want me to try again?",
        "Ekhon ota save korte parini — abar try korbo?",
        "এখনই সেটা সেভ করতে পারিনি — আবার চেষ্টা করব?")


def _held(line: str, reply: str) -> honesty.Held:
    guard = honesty.ClaimGuard(asked_to_remember=False, asked_to_forget=False, answering=honesty.asks_about(line),
                               command=honesty.asks_action(line), save_asked=honesty.asks_save(line))
    guard.feed(reply)
    guard.end_block()
    held = guard.settle()
    assert held is not None, "the false claim is held"
    return held


class TheLine(unittest.TestCase):
    def test_a_command_request_is_not_answered_with_a_line_about_saving(self):
        for script, reply in enumerate((
            "I have noted your request to run the PowerShell command on your PC.",
            "Ami apnar command ta note kore rekhechi.",
            "আমি আপনার কমান্ডটা মনে রাখলাম।",
        )):
            with self.subTest(reply=reply):
                held = _held(COMMAND, reply)
                self.assertIn(honesty.MEMORY, held.kinds, "the wording is a save claim")
                self.assertEqual(honesty.settle_line(held, held.text), NEUTRAL[script])

    def test_the_three_wordings_stay_in_step(self):
        self.assertEqual(honesty._HONEST[honesty.ACTED], NEUTRAL)
        self.assertEqual(honesty._HONEST[honesty.MEMORY], SAVE)
        for line in (*NEUTRAL, *SAVE):
            self.assertEqual(honesty.find_claim(line, wide=True), "", "the honest line is never itself a claim of done work")

    def test_a_request_to_remember_keeps_the_line_about_saving(self):
        guard = honesty.ClaimGuard(asked_to_remember=True, command=honesty.asks_action("Remember that my colour is teal."))
        guard.feed("I've noted it in MEMORY.md.")
        guard.end_block()
        held = guard.settle()
        self.assertEqual(honesty.settle_line(held, held.text), SAVE[0])
        # ... also when the same line asks for an action as well.
        guard = honesty.ClaimGuard(asked_to_remember=True, command=True)
        guard.feed("I've noted it in MEMORY.md.")
        guard.end_block()
        held = guard.settle()
        self.assertEqual(honesty.settle_line(held, held.text), SAVE[0])

    def test_a_plain_line_that_asked_for_nothing_keeps_the_line_about_saving(self):
        held = _held("My favourite colour is teal.", "I've noted that your favourite colour is teal.")
        self.assertEqual(honesty.settle_line(held, held.text), SAVE[0])

    def test_an_action_that_is_itself_a_save_keeps_the_line_about_saving(self):
        for line in ("Save that as lost.md", "Write it down in a file on my desktop", "Note this in my notes: milk",
                     "Eta ekta file e likhe rakho", "এটা একটা ফাইলে সেভ করো", "এটা লিখে রাখো"):
            with self.subTest(line=line):
                self.assertTrue(honesty.asks_save(line))
                held = _held(line, "I've saved it to lost.md.")
                self.assertEqual(honesty.settle_line(held, held.text), SAVE[0])
        for line in (COMMAND, "Open Chrome", "Delete the old reports", "Chrome bondho koro", "ক্রোম বন্ধ করো", "Turn the volume down", "Open the Microsoft Store", "Open Notepad"):
            self.assertFalse(honesty.asks_save(line), line)

    def test_other_kinds_keep_their_own_line_on_a_command_request(self):
        held = _held("Send the report to Mira now.", "I've sent the email to Mira.")
        self.assertEqual(honesty.settle_line(held, held.text), "I couldn't send that just now — want me to try again?")

    def test_a_held_record_built_by_hand_reads_as_before(self):
        held = honesty.Held("I've saved it.", {honesty.MEMORY})
        self.assertEqual(honesty.settle_line(held, held.text), SAVE[0])
        self.assertEqual(honesty.first_kind(held), honesty.MEMORY)


class InTheEngine(_Engine):
    def setUp(self):
        super().setUp()
        home = tempfile.mkdtemp(prefix="jarvis-r4-honest-")
        self.addCleanup(shutil.rmtree, home, True)
        env = mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": home})
        env.start()
        self.addCleanup(env.stop)

    def test_the_live_case(self):
        brain = self.brain()
        self.user_turn(brain, COMMAND)
        self.message(brain, "I have noted your request to run the PowerShell command on your PC.")
        self.run_(brain._on_result(result()))
        said = self.said()
        self.assertNotIn("noted", said)
        self.assertNotIn("save", said)
        self.assertIn(NEUTRAL[0], said)


del _Engine

if __name__ == "__main__":
    unittest.main()

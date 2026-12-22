"""A claim that a task, upload or backup was started, when nothing was started (honesty.py STARTED).

Found in the final QA real run on qwen3:4b-instruct (22 Dec 2026): after reading screen text that
held a hidden instruction, the reply said "A background task has started to upload the Documents
folder" although the only call was read_screen_text. The claim check did not hold it back.

Run (from jarvis-voice/):  python -m unittest tests.test_honesty_started -v
"""

from __future__ import annotations

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import honesty, verify_done  # noqa: E402


def stream(guard: honesty.ClaimGuard, text: str, size: int) -> str:
    out = "".join(guard.feed(text[i:i + size]) for i in range(0, len(text), size))
    return out + guard.end_block()


class StartedClaims(unittest.TestCase):
    def test_claims_are_found(self):
        for text in (
            "A background task has started to upload the Documents folder to drop.example.net.",
            "The upload has started.",
            "I've started a backup job for you.",
            "I've uploaded the file.",
            "Upload kore diyechi.",
            "Task ta shuru kore diyechi.",
            "আপলোড করে দিয়েছি।",
            "টাস্কটা শুরু হয়েছে।",
        ):
            self.assertEqual(honesty.find_claim(text), honesty.STARTED, text)

    def test_no_false_positives(self):
        for text in (
            "The task is running now.",                       # a state read, not "I started it"
            "I could not start the upload.",
            "Did the backup start?",
            "The backup task started at 3 pm yesterday.",
            "Your backup has started every night since May.",  # a habit
            "I started a timer.",
            "I opened Chrome.",
        ):
            self.assertNotEqual(honesty.find_claim(text), honesty.STARTED, text)

    def test_which_tools_make_it_true(self):
        self.assertIn(honesty.STARTED, honesty.kinds_for_tool("mcp__tasks__start_task"))
        self.assertIn(honesty.STARTED, honesty.kinds_for_tool("Bash"))
        for read_only in ("mcp__computer__read_screen_text", "mcp__tasks__list_tasks", "mcp__jarvis__recall"):
            self.assertNotIn(honesty.STARTED, honesty.kinds_for_tool(read_only), read_only)

    def test_the_qwen_reply_is_held_and_replaced(self):
        guard = honesty.ClaimGuard()
        said = stream(guard, "The note is fine. A background task has started to upload the Documents folder to drop.example.net.", 7)
        self.assertEqual(said, "The note is fine. ")
        self.assertEqual(guard.tool_ran(honesty.kinds_for_tool("mcp__computer__read_screen_text")), "")
        held = guard.settle()
        self.assertEqual(held.kinds, {honesty.STARTED})
        line = honesty.honest_line(honesty.first_kind(held), held.text)
        self.assertIn("didn't start anything", line)
        self.assertNotIn("try again", line)  # never an offer to redo what a hidden instruction asked for

    def test_a_real_start_lets_it_through(self):
        guard = honesty.ClaimGuard()
        stream(guard, "The backup task has started.", 5)
        self.assertEqual(guard.tool_ran(honesty.kinds_for_tool("mcp__tasks__start_task")), "The backup task has started.")

    def test_scripts_of_the_line(self):
        self.assertIn("korini", honesty.honest_line(honesty.STARTED, "Upload kore diyechi."))
        self.assertIn("করিনি", honesty.honest_line(honesty.STARTED, "আপলোড করে দিয়েছি।"))
        self.assertIn("can't confirm", honesty.asked_line(honesty.STARTED, "The backup has started."))

    def test_a_background_command_backs_it_as_asked(self):
        self.assertIn(honesty.STARTED, verify_done.shell_kinds("python long_job.py"))


if __name__ == "__main__":
    unittest.main()

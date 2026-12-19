"""Clock note (clock_note.py, agent.py `_send_turn`): a line that asks the time or the date carries the
PC's clock, so the brain neither runs a command for it nor misreads one; other lines are sent as before."""

from __future__ import annotations

import time
import unittest

from jarvis_voice import clock_note

try:
    from tests.test_cov2_agent_start import BrainCase, agent, message_end, message_start, result, text_delta
except ImportError:  # run from inside tests/
    from test_cov2_agent_start import BrainCase, agent, message_end, message_start, result, text_delta  # type: ignore[no-redef]

# 19 Dec 2026, 22:03 local time: the moment the wrong answer was heard.
AT = time.mktime((2026, 12, 19, 22, 3, 0, 0, 0, -1))


class Note(unittest.TestCase):
    def test_time_and_date_questions_in_three_ways_of_writing(self) -> None:
        for line in ("What time is it?", "what's the time now", "QA test: use your clock tool and tell me the exact time now.",
                     "ekhon koyta baje?", "কয়টা বাজে এখন?", "আজকের তারিখ কত?", "aj ki bar?", "What's the date today?"):
            self.assertTrue(clock_note.asks_clock(line), line)

    def test_other_lines_get_nothing(self) -> None:
        for line in ("open the text editor", "all the time in the world", "remind me to call mom", "ami ekhoni ashchi", "", None):
            self.assertEqual(clock_note.note(line, AT), "", line)

    def test_the_note_has_both_clocks_and_the_day(self) -> None:
        said = clock_note.note("what time is it", AT)
        self.assertIn("10:03 PM", said)
        self.assertIn("(22:03)", said)
        self.assertIn("Saturday, 19 December 2026", said)
        self.assertNotIn("010:03", said)


@unittest.skipIf(agent is None, "claude_agent_sdk not installed")
class InTheBrain(BrainCase):
    async def test_a_time_question_goes_with_the_clock_and_others_do_not(self) -> None:
        brain = await self.started()
        await brain.say("what time is it now")
        await self.feed(message_start(), text_delta("It's ten o'clock."), *message_end(), result())
        self.assertTrue(self.client.queries[0].startswith("what time is it now\n\n[Clock on this PC as they spoke: "))
        await brain.say("thanks")
        await self.feed(message_start(), text_delta("Any time."), *message_end(), result())
        self.assertEqual(self.client.queries[1], "thanks")

    async def test_a_retry_does_not_carry_the_clock_again(self) -> None:
        brain = await self.started()
        await brain.say("what time is it")
        await self.feed(message_start(), text_delta("Ten."), *message_end(), result())
        self.assertTrue(await brain.retry("what time is it"))
        self.assertEqual(self.client.queries[1], agent.UNHEARD_RETRY)


if __name__ == "__main__":
    unittest.main()

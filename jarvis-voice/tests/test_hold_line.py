"""Hold lines (hold_line.py, agent.py `_arm_hold`): one short line into the silence while a slow
brain thinks, in the conversation's language, never over anyone, never twice running."""

from __future__ import annotations

import asyncio
import random
import unittest
from unittest import mock

from jarvis_voice import hold_line

try:
    from tests.test_cov2_agent_start import BrainCase, agent, message_end, message_start, reply, result, text_delta, thinking_delta
except ImportError:  # run from inside tests/
    from test_cov2_agent_start import BrainCase, agent, message_end, message_start, reply, result, text_delta, thinking_delta  # type: ignore[no-redef]


class Words(unittest.TestCase):
    def test_language_from_their_line_then_from_the_talk(self) -> None:
        self.assertEqual(hold_line.language("আজকের আবহাওয়া কেমন", ""), "bangla")
        self.assertEqual(hold_line.language("ami ekta gaan shunte chai ekhon", ""), "bangla")
        self.assertEqual(hold_line.language("what is the weather like today", "ami tumi kemon acho"), "en")
        # Too short to tell: the language Jarvis was just speaking.
        self.assertEqual(hold_line.language("ok", "ami tumi kemon acho"), "bangla")
        self.assertEqual(hold_line.language("ok", "Sure, here it is."), "en")

    def test_script_follows_the_voice_settings(self) -> None:
        picker = hold_line.Picker(random.Random(1))
        self.assertIn(picker.pick("আজকের খবর কী", "", "bengali"), hold_line.LINES["bengali"])
        self.assertIn(picker.pick("আজকের খবর কী", "", "roman"), hold_line.LINES["roman"])
        self.assertIn(picker.pick("tell me the news for today", "", "bengali"), hold_line.LINES["en"])

    def test_never_the_same_line_twice_running(self) -> None:
        picker = hold_line.Picker(random.Random(7))
        said = [picker.pick("tell me the news for today", "", "bengali") for _ in range(200)]
        self.assertTrue(all(a != b for a, b in zip(said, said[1:])))
        self.assertGreater(len(set(said)), 3)

    def test_the_lines_are_short_and_calm(self) -> None:
        for pool in hold_line.LINES.values():
            for text in pool:
                self.assertLessEqual(len(text.split()), 4, text)
                self.assertNotIn("!", text)


@unittest.skipIf(agent is None, "claude_agent_sdk not installed")
class InTheBrain(BrainCase):
    def setUp(self) -> None:
        super().setUp()
        for name, value in (("HOLD_LINE_SECS", 0.05), ("HOLD_LINE_GAP_SECS", 0.0)):
            patch = mock.patch.object(agent, name, value)
            patch.start()
            self.addCleanup(patch.stop)

    async def wait(self) -> None:
        await asyncio.sleep(agent.HOLD_LINE_SECS * 4)

    def hold_lines(self) -> list[str]:
        every = {text for pool in hold_line.LINES.values() for text in pool}
        return [data["text"] for data in self.of("text") if data["text"] in every]

    async def test_silence_gets_one_line_then_the_answer(self) -> None:
        brain = await self.started()
        await brain.say("what is the tallest mountain in the world")
        await self.feed(message_start(), thinking_delta("Everest is 8,849 m…"))  # thinking, no words yet
        await self.wait()
        self.assertEqual(len(self.hold_lines()), 1)
        self.assertIn(self.hold_lines()[0], hold_line.LINES["en"])
        # Its own short reply: opened and closed, before the answer.
        kinds = self.kinds()
        at = kinds.index("text")
        self.assertEqual(kinds[at - 1], "reply_start")
        await self.feed(text_delta("Mount Everest."), *message_end(), result())
        self.assertTrue(self.spoken().endswith("Mount Everest."))
        # Not in the brain's notebook: nothing more went to the CLI.
        self.assertEqual(self.client.queries, ["what is the tallest mountain in the world"])
        await self.wait()
        self.assertEqual(len(self.hold_lines()), 1, "one per line, never more")

    async def test_a_quick_answer_gets_none(self) -> None:
        brain = await self.started()
        await brain.say("what time is it right now")
        await self.feed(reply("Four o'clock."))
        await self.wait()
        self.assertEqual(self.hold_lines(), [])

    async def test_bangla_talk_gets_a_bangla_line(self) -> None:
        brain = await self.started(voice_script="bengali")
        await brain.say("আজকের খবরগুলো একটু বলো তো")
        await self.wait()
        self.assertEqual(len(self.hold_lines()), 1)
        self.assertIn(self.hold_lines()[0], hold_line.LINES["bengali"])

    async def test_never_over_the_user_nor_in_typed_chat_nor_mid_job(self) -> None:
        brain = await self.started()
        await brain.say("summarise my unread mail for me")
        brain.user_speaking(True)
        await self.wait()
        self.assertEqual(self.hold_lines(), [])
        brain.user_speaking(False)

        typed = await self.started(voice=False)
        await typed.say("summarise my unread mail for me")
        await self.wait()
        self.assertEqual(self.hold_lines(), [])

        brain3 = await self.started()
        await brain3.say("also check the calendar please", mid_job=True)
        await self.wait()
        self.assertEqual(self.hold_lines(), [])

    async def test_not_after_the_turn_ended_or_the_brain_stopped(self) -> None:
        brain = await self.started()
        await brain.say("tell me a long story about dragons")
        await brain.stop()
        await self.wait()
        self.assertEqual(self.hold_lines(), [])

    async def test_not_again_inside_the_gap(self) -> None:
        brain = await self.started()
        with mock.patch.object(agent, "HOLD_LINE_GAP_SECS", 60.0):
            await brain.say("what is the tallest mountain in the world")
            await self.wait()
            await self.feed(reply("Everest."), result())
            await brain.say("and the deepest ocean trench on earth")
            await self.wait()
        self.assertEqual(len(self.hold_lines()), 1)

    async def test_floor_waits_for_the_brain_to_decide_the_words_were_for_jarvis(self) -> None:
        brain = await self.started(floor=True)
        await brain.say("did you feed the cat this morning")
        await self.wait()
        self.assertEqual(self.hold_lines(), [], "maybe they were talking to someone else")


if __name__ == "__main__":
    unittest.main()

"""A turn never ends in silence (21 Dec 2026, live, gemini-3.5-flash-lite in voice).

The live log: the hold line "এক মুহূর্ত।" at 12:58:04; the brain's first tool call at 12:59:31 was
still sent back for not speaking first; then nothing — the user never got an answer. Now:

  - any line said this turn (the engine's hold line too) counts as having spoken first;
  - a call sent back for speak-first gets a short line from the engine itself, and the retry runs;
  - a turn silent for agent.PROGRESS_SECS gets a short progress line (voice);
  - a brain silent for agent.STALL_SECS mid-turn: the turn ends with a plain "it took too long";
  - a brain that fails on quota hands the line to the spare brain with a short spoken reason.

All with fake brains (the fake SDK of test_cov2_agent_start).
"""

from __future__ import annotations

import asyncio
import unittest
from unittest import mock

from jarvis_voice import hold_line

try:
    from tests.test_cov2_agent_start import (
        BrainCase, agent, base_env, key_env, message_start, result, text_delta, thinking_delta,
    )
except ImportError:  # run from inside tests/
    from test_cov2_agent_start import (  # type: ignore[no-redef]
        BrainCase, agent, base_env, key_env, message_start, result, text_delta, thinking_delta,
    )


def lines_of(kind: str) -> set[str]:
    return {text for pool in hold_line.KINDS[kind].values() for text in pool}


@unittest.skipIf(agent is None, "claude_agent_sdk not installed")
class TurnWatch(BrainCase):
    def setUp(self) -> None:
        super().setUp()
        for name, value in (
            ("HOLD_LINE_SECS", 0.05), ("HOLD_LINE_GAP_SECS", 0.0), ("TURN_TICK_SECS", 0.01),
            ("PROGRESS_SECS", 0.15), ("STALL_SECS", 30.0), ("GIVE_UP_WAIT_SECS", 0.2),
        ):
            patch = mock.patch.object(agent, name, value)
            patch.start()
            self.addCleanup(patch.stop)

    def said(self, kind: str) -> list[str]:
        pool = lines_of(kind)
        return [data["text"].strip() for data in self.of("text") if data["text"].strip() in pool]

    async def gate(self, brain, name: str, args: dict) -> tuple[bool, str]:
        return await brain._decide(name, dict(args), None)

    # ── Speak first ─────────────────────────────────────────────────────────

    async def test_a_spoken_hold_line_counts_as_having_spoken_first(self) -> None:
        brain = await self.started()
        await brain.say("which wifi am I on and what is the volume")
        await self.feed(message_start(), thinking_delta("thinking it over"))
        await self.until(lambda: self.said("hold"), "the hold line")
        # The live failure: the first tool call after the hold line was sent back. Not any more.
        allowed, message = await self.gate(brain, "Bash", {"command": "nmcli -t -f active,ssid dev wifi"})
        self.assertTrue(allowed, message)
        self.assertEqual(brain._handed_back, [])

    async def test_a_hand_back_gets_a_line_from_the_engine_and_the_retry_runs(self) -> None:
        brain = await self.started()
        with mock.patch.object(agent, "HOLD_LINE_SECS", 30.0):
            await brain.say("which wifi am I on and what is the volume")
            await self.feed(message_start())
            allowed, message = await self.gate(brain, "Bash", {"command": "nmcli"})
            self.assertFalse(allowed)
            self.assertEqual(message, agent.SPEAK_FIRST)
            # The user heard something at once, from the engine itself.
            self.assertEqual(len(self.said("hold")), 1)
            # Another call of the same message is handed back too (none of them ran)...
            self.assertFalse((await self.gate(brain, "Bash", {"command": "pactl get-sink-volume @DEFAULT_SINK@"}))[0])
            self.assertEqual(len(self.said("hold")), 1, "one line, not one per call")
            # ...and the brain's retry in its next message, even with no words of its own, runs.
            await self.feed(message_start())
            self.assertEqual(await self.gate(brain, "Bash", {"command": "nmcli"}), (True, ""))

    async def test_typed_chat_never_hands_back_nor_speaks_for_the_brain(self) -> None:
        brain = await self.started(voice=False)
        await brain.say("which wifi am I on")
        await self.feed(message_start())
        self.assertEqual(await self.gate(brain, "Bash", {"command": "nmcli"}), (True, ""))
        self.assertEqual(self.said("hold"), [])

    # ── Progress line ───────────────────────────────────────────────────────

    async def test_a_long_silent_turn_gets_a_progress_line_at_most_twice(self) -> None:
        brain = await self.started()
        await brain.say("which wifi am I on and what is the volume")
        await self.feed(message_start(), thinking_delta("hmm"))
        await self.until(lambda: len(self.said("progress")) >= 1, "a progress line")
        await asyncio.sleep(agent.PROGRESS_SECS * 5)
        self.assertEqual(len(self.said("progress")), agent.PROGRESS_MAX)
        self.assertTrue(brain.working, "a progress line does not end the turn")

    async def test_no_progress_line_while_a_tool_runs_or_after_the_brain_spoke(self) -> None:
        brain = await self.started()
        await brain.say("which wifi am I on and what is the volume")
        brain._tools["t1"] = "Bash"  # a slow tool is running: the silence is the tool's
        await asyncio.sleep(agent.PROGRESS_SECS * 3)
        self.assertEqual(self.said("progress"), [])
        brain._tools.clear()
        await self.feed(message_start(), text_delta("You are on HomeNet."))
        await asyncio.sleep(agent.PROGRESS_SECS / 2)
        self.assertEqual(self.said("progress"), [])

    async def test_typed_chat_gets_no_progress_line(self) -> None:
        brain = await self.started(voice=False)
        await brain.say("which wifi am I on")
        await asyncio.sleep(agent.PROGRESS_SECS * 3)
        self.assertEqual(self.said("progress"), [])
        self.assertTrue(brain.working)

    # ── A brain that went quiet mid-turn ────────────────────────────────────

    async def test_a_brain_quiet_mid_turn_ends_the_turn_with_a_plain_message(self) -> None:
        with mock.patch.object(agent, "STALL_SECS", 0.3), mock.patch.object(agent, "PROGRESS_SECS", 30.0):
            brain = await self.started()
            await brain.say("which wifi am I on and what is the volume")
            await self.feed(message_start(), text_delta("Let me check."))
            await self.until(lambda: self.of("turn_end"), "the turn to end")
        errors = self.of("error")
        self.assertEqual(len(errors), 1)
        self.assertIn("jarvis:brain_no_answer:", errors[0]["detail"])
        self.assertIn("stopped answering", errors[0]["detail"])
        self.assertEqual(len(self.said("stalled")), 1, "said out loud, not only shown")
        self.assertGreaterEqual(self.sdk.clients[0].interrupts, 1)
        self.assertFalse(brain.working)

    async def test_no_give_up_while_a_tool_runs_or_a_question_is_on_screen(self) -> None:
        with mock.patch.object(agent, "STALL_SECS", 0.2):
            brain = await self.started()
            await brain.say("research the history of the bicycle")
            await self.feed(message_start(), text_delta("On it."))
            brain._tools["t1"] = "deep_research"
            await asyncio.sleep(0.5)
            self.assertEqual(self.of("error"), [])
            brain._tools.clear()
            brain._deciding = 1  # an approval question waits for the user
            await asyncio.sleep(0.5)
            self.assertEqual(self.of("error"), [])
            self.assertTrue(brain.working)
            brain._deciding = 0
            await asyncio.sleep(0.05)  # several ticks: the wait itself never counts as the brain's silence
            self.assertEqual(self.of("error"), [])
            await self.feed(result())
        self.assertEqual(self.of("error"), [])

    # ── Quota: the spare brain, with a short spoken reason ──────────────────

    async def test_quota_hands_the_line_to_the_spare_brain_with_a_spoken_reason(self) -> None:
        from jarvis_voice import brain_ladder

        env = {**base_env(self.home), **key_env("sk-test")}
        ladder = [brain_ladder.Rung(f"gemini:{model}", model, dict(env)) for model in ("main-model", "spare-model")]
        brain = self.brain(model="main-model", ladder=ladder, rung=0, builtin_tools=[])
        await brain.start()
        await brain.say("which wifi am I on")
        first = self.client
        await self.feed(result(is_error=True, errors=["429 RESOURCE_EXHAUSTED quota"], api_error_status=429), client=first)
        self.assertEqual(self.client.options.model, "spare-model")
        self.assertEqual(self.client.queries, ["which wifi am I on"])
        self.assertEqual(len(self.said("fallback")), 1)
        self.assertEqual(self.of("error"), [], "the spare took the line: no error card")
        # The engine's own line does not count as the brain's words: the spare can still answer.
        self.assertTrue(brain.working)


if __name__ == "__main__":
    unittest.main()

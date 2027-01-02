"""Words of a stopped reply never come out in front of the next reply.

Round 4, the check of the real app (brain: a local Ollama model through the agent path, lean mode).
After Stop in the middle of a long essay the next reply began with a word of the stopped one:
"Reply with exactly one word: ok" was answered "Emperorok", another reply began "ofI cannot look at …".

Where it came from. Text goes through a row of stream filters before it is said (the speak-tag scrubber,
typed memory calls, tool calls typed as text, and in lean mode the echo guard). Each keeps back the last
word or two until it has seen what follows, and is emptied when the model's message ends. After a stop
the rest of the stopped turn is dropped BEFORE it reaches the filters, so its message never ends there:
the held words stayed inside, and the next turn's first delta pushed them out.

Also here: a line sent right after Stop, before the stopped turn's own end has come back. That end
belongs to the stopped turn; it must not close the new line's turn, and what the stopped turn still
sends must not be said, while the new line's first words always are.

Run (from jarvis-voice/):  python -m unittest tests.test_r4_stop_leak -v
"""

from __future__ import annotations

import asyncio
import os
import shutil
import sys
import tempfile
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import lean  # noqa: E402
from tests.test_honesty import Engine as _Engine, result  # noqa: E402

ESSAY = ["The", " history", " of", " tea", " began", " with", " the", " first", " Emperor"]
LATE = [" Shennong", ",", " who", " tasted", " it", "."]


def _plan() -> lean.LeanPlan:
    return lean.LeanPlan(context=8192, source="test", budget=6144, base_prompt="THE SHORT SETUP", prompt="THE SHORT SETUP",
                         fixed_tokens=4800, history_budget=800)


class _Stops(_Engine):
    LEAN = False

    def setUp(self):
        super().setUp()
        home = tempfile.mkdtemp(prefix="jarvis-r4-stop-")
        self.addCleanup(shutil.rmtree, home, True)
        env = mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": home})
        env.start()
        self.addCleanup(env.stop)

    def make(self):
        extra = {"lean": _plan(), "builtin_tools": []} if self.LEAN else {}
        brain = self.brain(**extra)
        self.stops = 0

        async def interrupt():
            self.stops += 1

        brain._client.interrupt = interrupt
        brain._ready.set()          # as after start(): a line is not kept waiting for the process
        return brain

    def run_(self, coro):
        """Never a hang: a step that waits for something that does not come fails the test."""
        return asyncio.run(asyncio.wait_for(coro, timeout=20))

    # ── the stream, piece by piece ──

    def open(self, brain):
        self.run_(brain._on_stream({"type": "message_start", "message": {}}))
        self.run_(brain._on_stream({"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}))

    def words(self, brain, pieces):
        for piece in pieces:
            self.run_(brain._on_stream({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": piece}}))

    def close(self, brain):
        self.run_(brain._on_stream({"type": "content_block_stop", "index": 0}))
        self.run_(brain._on_stream({"type": "message_delta", "delta": {"stop_reason": "end_turn"}}))
        self.run_(brain._on_stream({"type": "message_stop"}))

    def reply(self, brain, pieces):
        self.open(brain)
        self.words(brain, pieces)
        self.close(brain)
        self.run_(brain._on_result(result()))

    def stop(self, brain):
        self.run_(brain.stop_turn())

    def stopped_end(self, brain, *, marked=True):
        """The stopped turn's own end, as the brain's process sends it after an interrupt."""
        self.run_(brain._on_result(result(terminal_reason="aborted_streaming" if marked else "")))

    def kinds(self) -> list[str]:
        return [kind for kind, _ in self.events]

    def said_since(self, mark: int) -> str:
        return "".join(payload.get("text", "") for kind, payload in self.events[mark:] if kind == "text")

    def essay_stopped(self, brain):
        """A long reply, stopped in the middle; the events so far are forgotten."""
        self.user_turn(brain, "Write a long essay about the history of tea.")
        self.open(brain)
        self.words(brain, ESSAY)
        self.stop(brain)
        return len(self.events)

    # ── late delta after stop, then a new line ──

    def test_the_next_reply_begins_with_its_own_words(self):
        brain = self.make()
        mark = self.essay_stopped(brain)
        self.words(brain, LATE)                 # the stopped turn is still writing
        self.close(brain)
        self.stopped_end(brain)
        self.assertEqual(self.said_since(mark), "", "nothing of the stopped turn after the stop")
        mark = len(self.events)
        self.user_turn(brain, "Reply with exactly one word: ok")
        self.reply(brain, ["ok"])
        self.assertEqual(self.said_since(mark), "ok")
        self.assertEqual(self.kinds()[mark:], ["reply_start", "text", "reply_end", "turn_end"])

    def test_no_filter_keeps_words_of_the_stopped_turn(self):
        brain = self.make()
        self.user_turn(brain, "Write a long essay about the history of tea.")
        self.open(brain)
        # A line a filter must hold until it has seen its end: it could still become a typed tool call.
        self.words(brain, ["Tea", " is", " old", ".", "\n", "Action", ": Sav"])
        self.stop(brain)
        self.assertEqual(brain._gate_buf, "")
        self.assertIsNone(brain._echo)
        self.assertEqual(brain._pseudo.finish()[0], "")
        self.assertEqual(brain._typed.finish(), "")
        mark = len(self.events)
        self.stopped_end(brain)
        self.user_turn(brain, "And now?")
        self.reply(brain, ["Now", " we", " wait", "."])
        self.assertEqual(self.said_since(mark), "Now we wait.")

    def test_the_new_turns_first_words_are_never_dropped(self):
        brain = self.make()
        mark = self.essay_stopped(brain)
        self.stopped_end(brain)
        self.assertEqual(brain._drop_until, 0.0, "the stopped turn has ended: nothing more is dropped")
        self.user_turn(brain, "Say the alphabet.")
        self.open(brain)
        self.words(brain, ["A"])
        self.close(brain)
        self.run_(brain._on_result(result()))
        self.assertEqual(self.said_since(mark), "A")

    def test_a_turn_that_broke_off_leaves_nothing_for_the_next(self):
        brain = self.make()
        self.user_turn(brain, "Write a long essay about the history of tea.")
        self.open(brain)
        self.words(brain, ESSAY)
        self.run_(brain._on_result(result(is_error=True)))      # the stream broke: no end of the message came
        mark = len(self.events)
        self.user_turn(brain, "Reply with exactly one word: ok")
        self.reply(brain, ["ok"])
        self.assertEqual(self.said_since(mark), "ok")

    # ── stop, then a new line at once ──

    def test_a_line_sent_before_the_stopped_turn_ended_gets_its_own_turn(self):
        for marked in (True, False):
            with self.subTest(end_marked_as_aborted=marked):
                self.events.clear()
                brain = self.make()
                mark = self.essay_stopped(brain)
                self.user_turn(brain, "Reply with exactly one word: ok")        # before the stopped turn's end
                self.assertTrue(brain._working)
                self.words(brain, LATE)                                          # the stopped turn, still writing
                self.close(brain)
                self.stopped_end(brain, marked=marked)                           # ... and its end
                self.assertEqual(self.said_since(mark), "")
                self.assertNotIn("turn_end", self.kinds()[mark:], "the stopped turn's end does not close the new line's turn")
                self.assertNotIn("error", self.kinds()[mark:])
                self.assertTrue(brain._working, "the new line's turn is still open")
                self.assertEqual(brain._drop_until, 0.0)
                self.reply(brain, ["ok"])
                self.assertEqual(self.said_since(mark), "ok")
                self.assertEqual(self.kinds()[mark:].count("turn_end"), 1)
                self.assertEqual(self.events[-1], ("turn_end", {"aborted": False, "steps": 1, "cost_usd": 0.0}))
                self.assertFalse(brain._working)
                self.assertEqual(brain._stale_results, 0)

    def test_a_line_spoken_into_stopped_work_starts_a_turn_of_its_own(self):
        brain = self.make()
        self.user_turn(brain, "Tidy my notes.")
        self.open(brain)
        self.words(brain, ESSAY)
        brain._used_tools = True                 # the turn had run a tool: a new line would have joined it
        self.stop(brain)
        mark = len(self.events)
        self.run_(brain.say("Reply with exactly one word: ok", mid_job=True))
        self.assertEqual(brain._stale_results, 1)
        self.assertFalse(brain._interrupted)
        self.stopped_end(brain)
        self.assertNotIn("turn_end", self.kinds()[mark:])
        self.reply(brain, ["ok"])
        self.assertEqual(self.said_since(mark), "ok")
        self.assertEqual(self.kinds()[mark:].count("turn_end"), 1)

    # ── repeated stops ──

    def test_stop_pressed_again_and_again(self):
        brain = self.make()
        mark = self.essay_stopped(brain)
        self.words(brain, LATE[:2])
        self.stop(brain)
        self.words(brain, LATE[2:])
        self.stop(brain)
        self.close(brain)
        self.stopped_end(brain)
        self.assertEqual(self.said_since(mark), "")
        self.assertEqual(self.kinds()[mark:].count("turn_end"), 1)
        mark = len(self.events)
        self.user_turn(brain, "Reply with exactly one word: ok")
        self.reply(brain, ["ok"])
        self.assertEqual(self.said_since(mark), "ok")

    def test_stop_line_stop_line(self):
        brain = self.make()
        mark = self.essay_stopped(brain)
        self.user_turn(brain, "Then write about coffee.")       # before the first end
        self.stop(brain)                                         # ... and stopped as well
        self.user_turn(brain, "Reply with exactly one word: ok")
        self.assertEqual(brain._stale_results, 2)
        self.words(brain, LATE)                                  # the first stopped turn
        self.close(brain)
        self.stopped_end(brain)
        self.open(brain)                                         # the second stopped turn had begun to write
        self.words(brain, ["Coffee", " came", " from", " Ethiopia"])
        self.stopped_end(brain)
        self.assertEqual(self.said_since(mark), "")
        self.assertNotIn("turn_end", self.kinds()[mark:])
        self.reply(brain, ["ok"])
        self.assertEqual(self.said_since(mark), "ok")
        self.assertEqual(self.kinds()[mark:].count("turn_end"), 1)

    def test_a_new_line_that_is_stopped_too_stays_stopped(self):
        brain = self.make()
        mark = self.essay_stopped(brain)
        self.user_turn(brain, "Then write about coffee.")
        self.stop(brain)
        self.stopped_end(brain)                                  # the first turn's end
        self.assertTrue(brain._dropping(), "the second turn was stopped: its output is still dropped")
        self.open(brain)
        self.words(brain, ["Coffee", " came", " from", " Ethiopia", "."])
        self.close(brain)
        self.stopped_end(brain)
        self.assertEqual(self.said_since(mark), "")
        self.assertEqual(self.events[-1][0], "turn_end")
        self.assertTrue(self.events[-1][1]["aborted"])
        self.assertFalse(brain._working)

    def test_an_end_that_never_comes_is_not_waited_for_longer_than_the_drop_window(self):
        brain = self.make()
        mark = self.essay_stopped(brain)
        self.user_turn(brain, "Reply with exactly one word: ok")
        self.assertEqual(brain._stale_results, 1)
        with mock.patch.object(time, "monotonic", return_value=time.monotonic() + self.agent.DROP_FAILSAFE_SECS + 1):
            self.reply(brain, ["ok"])
        self.assertEqual(self.said_since(mark), "ok")
        self.assertEqual(self.kinds()[mark:].count("turn_end"), 1)
        self.assertEqual(brain._stale_results, 0)


class PlainBrain(_Stops):
    LEAN = False


class LeanBrain(_Stops):
    """The brain of the live check: a small local model with the short setup (the echo guard is on)."""

    LEAN = True

    def test_the_words_the_echo_guard_held_are_what_leaked(self):
        brain = self.make()
        self.user_turn(brain, "Write a long essay about the history of tea.")
        self.open(brain)
        self.words(brain, ESSAY)
        self.assertIsNotNone(brain._echo, "lean mode reads the reply through the echo guard")
        self.stop(brain)
        self.assertIsNone(brain._echo)


del _Stops, _Engine

if __name__ == "__main__":
    unittest.main()

"""Tool calls a small model writes as a markdown link, `[recall](query="favourite fruit")` (hunter-fast,
probe 8 Dec): never spoken. In lean mode remember / forget / recall run (lean.TypedRemember); any
other name in that shape is taken out by pseudo_calls.

    python -m unittest tests.test_lean_typed_links -v
"""

from __future__ import annotations

import asyncio
import os
import shutil
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import lean, pseudo_calls  # noqa: E402


def _typed(text: str, size: int) -> tuple[str, lean.TypedRemember]:
    filt = lean.TypedRemember(forget=True)
    out = "".join(filt.feed(text[i:i + size]) for i in range(0, len(text), size)) + filt.finish()
    return out, filt


def _pseudo(text: str, size: int) -> tuple[str, list[pseudo_calls.Call]]:
    filt = pseudo_calls.PseudoCalls()
    out = "".join(filt.feed(text[i:i + size]) for i in range(0, len(text), size))
    rest, calls = filt.finish()
    return out + rest, calls


SIZES = (1, 2, 3, 7, 1000)


class TestTypedLinks(unittest.TestCase):
    def test_recall_link_taken_out_with_its_query(self) -> None:
        for size in SIZES:
            out, filt = _typed('[recall](query="favourite fruit")  \nYour favourite fruit is mango.', size)
            self.assertEqual(out.strip(), "Your favourite fruit is mango.", size)
            self.assertEqual(filt.recalls, ["favourite fruit"])
            self.assertEqual(filt.facts, [])

    def test_remember_and_forget_links_run_like_typed_calls(self) -> None:
        for size in SIZES:
            out, filt = _typed('[remember](fact="Their favourite fruit is mango.")\nNoted.', size)
            self.assertEqual(out.strip(), "Noted.")
            self.assertEqual(filt.facts, ["Their favourite fruit is mango."])
            out, filt = _typed("[mcp__lean__forget](query='favourite colour') Done.", size)
            self.assertEqual(out.strip(), "Done.")
            self.assertEqual(filt.forgets, ["favourite colour"])

    def test_unquoted_link_values(self) -> None:
        out, filt = _typed("[recall](favourite fruit)", 3)
        self.assertEqual((out, filt.recalls), ("", ["favourite fruit"]))
        out, filt = _typed("[forget](favourite_colour_teal) ok", 3)
        self.assertEqual(filt.forgets, ["favourite_colour_teal"])
        # An unclear forget link is taken out but deletes nothing.
        out, filt = _typed("[forget](that day) ok", 3)
        self.assertEqual((out.strip(), filt.forgets), ("ok", []))

    def test_plain_typed_recall(self) -> None:
        out, filt = _typed('recall(query="sister") One moment.', 4)
        self.assertEqual((out.strip(), filt.recalls), ("One moment.", ["sister"]))

    def test_ordinary_text_untouched(self) -> None:
        for text in ("I recall the day we met.", "See [the docs](https://example.com) [warm] please.", "[remember] this", "list [1] item"):
            for size in SIZES:
                out, filt = _typed(text, size)
                self.assertEqual(out, text, (text, size))
                self.assertEqual(filt.facts + filt.forgets + filt.recalls, [])

    def test_remember_only_filter_takes_remember_link(self) -> None:
        filt = lean.TypedRemember()
        out = filt.feed('[remember](fact="x y") ok') + filt.finish()
        self.assertEqual((out.strip(), filt.facts), ("ok", ["x y"]))
        filt = lean.TypedRemember()
        self.assertEqual(filt.feed('[recall](query="x")') + filt.finish(), '[recall](query="x")')  # left to pseudo_calls


class TestPseudoLinks(unittest.TestCase):
    def test_other_tool_links_dropped(self) -> None:
        for size in SIZES:
            out, calls = _pseudo('Sure. [manage_tasks](action="add", title="milk") Done.', size)
            self.assertEqual(out, "Sure.  Done.", size)
            self.assertEqual((calls[0].name, calls[0].args, calls[0].complete), ("manage_tasks", {"action": "add", "title": "milk"}, True))
            out, calls = _pseudo('[recall](query="favourite fruit")\nHi.', size)
            self.assertEqual(out, "\nHi.")
            self.assertEqual(calls[0].name, "recall")

    def test_unreadable_or_unclosed_dropped_to_line_end(self) -> None:
        for size in SIZES:
            out, calls = _pseudo("[play_media](query=In the End) ok", size)
            self.assertEqual((out, calls[0].name, calls[0].complete), (" ok", "play_media", False))
            out, calls = _pseudo('[x](y="never closed\nnext line', size)
            self.assertEqual(out, "\nnext line")

    def test_links_and_brackets_pass(self) -> None:
        for text in ("See [docs](https://example.com) now.", "[warm] Hello [laugh]", "[a b](c)", "x [1] y", "[", "[note](", "[n](a"):
            for size in SIZES:
                out, calls = _pseudo(text, size)
                self.assertEqual((out, calls), (text, []), (text, size))

    def test_strip(self) -> None:
        clean, calls = pseudo_calls.strip('a [recall](query="x") b')
        self.assertEqual((clean, [c.name for c in calls]), ("a b", ["recall"]))


class FakeClient:
    def __init__(self) -> None:
        self.queries: list[str] = []

    async def query(self, text: str) -> None:
        self.queries.append(text)


def _result() -> SimpleNamespace:
    return SimpleNamespace(
        is_error=False, errors=[], result="", session_id="", terminal_reason="", usage={}, num_turns=1,
        duration_ms=10, total_cost_usd=0.0, subtype="success", api_error_status=None,
    )


class TestAgentTypedRecall(unittest.TestCase):
    def setUp(self) -> None:
        try:
            from jarvis_voice import agent
        except ImportError as error:  # pragma: no cover — runtime without the SDK
            self.skipTest(f"Claude Agent SDK missing: {error}")
        self.agent = agent
        self.memory = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.memory, True)
        data = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, data, True)
        for patch in (mock.patch.dict(os.environ, {"JARVIS_DATA_DIR": data}), mock.patch.object(agent, "audit", lambda *_a, **_k: None)):
            patch.start()
            self.addCleanup(patch.stop)
        lean.save_memory(self.memory, 'They said: "amar priyo phol aam" (phol: fruit, aam: mango)')

    def brain(self):
        async def listener(kind, payload=None):
            pass

        config = self.agent.AgentConfig(model="m", system_prompt="s", env={}, cwd=".", voice=True, memory_dir=self.memory + os.sep)
        brain = self.agent.AgentBrain(config, listener=listener)
        brain._config.lean = SimpleNamespace(rotate_at=10**9, base_prompt="", kind="chat", history_budget=1000, who="User")
        brain._client = FakeClient()
        asyncio.run(brain._send_turn(brain._client, "What is my favourite fruit?", line="What is my favourite fruit?", mid_job=False))
        brain._message_seq += 1
        return brain

    def reply(self, brain, text: str) -> None:
        async def run() -> None:
            await brain._speak(text)
            await brain._flush_pseudo()

        asyncio.run(run())

    def test_reply_that_is_only_a_typed_recall_gets_the_result_back_once(self) -> None:
        brain = self.brain()
        self.reply(brain, '[recall](query="favourite fruit")')
        sent = len(brain._client.queries)
        asyncio.run(brain._on_result(_result()))
        self.assertEqual(len(brain._client.queries), sent + 1)
        note = brain._client.queries[-1]
        self.assertTrue(note.startswith("[Engine note, not their words: you wrote recall('favourite fruit')"))
        self.assertIn("aam: mango", note)
        # The answer comes; the turn ends without a second note.
        brain._message_seq += 1
        self.reply(brain, "Your favourite fruit is mango.")
        asyncio.run(brain._on_result(_result()))
        self.assertEqual(len(brain._client.queries), sent + 1)

    def test_typed_recall_with_an_answer_is_not_handed_back(self) -> None:
        brain = self.brain()
        self.reply(brain, '[recall](query="favourite fruit")\nYour favourite fruit is mango.')
        sent = len(brain._client.queries)
        asyncio.run(brain._on_result(_result()))
        self.assertEqual(len(brain._client.queries), sent)

    def test_other_tool_link_never_spoken(self) -> None:
        brain = self.brain()
        spoken: list[str] = []

        async def voice(text: str) -> None:
            spoken.append(text)

        brain._voice = voice
        self.reply(brain, 'On it. [manage_tasks](action="add", title="milk") Added.')
        self.assertNotIn("manage_tasks", "".join(spoken))
        self.assertIn("Added.", "".join(spoken))


if __name__ == "__main__":
    unittest.main()

"""Brain honesty (honesty.py + agent.py): a claim of done work that no tool did is not said,
"Action: …" lines are taken out, and a failed tool tells the brain not to make up its result.

Run (from jarvis-voice/):  python -m unittest discover -s tests -p "test_honesty*.py" -v
"""

from __future__ import annotations

import asyncio
import os
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import honesty  # noqa: E402
from jarvis_voice.pseudo_calls import PseudoCalls, strip  # noqa: E402


def stream(guard: honesty.ClaimGuard, text: str, size: int) -> str:
    out = "".join(guard.feed(text[i:i + size]) for i in range(0, len(text), size))
    return out + guard.end_block()


class FindClaim(unittest.TestCase):
    def test_claims_are_found(self):
        cases = [
            ("I've noted it in MEMORY.md.", False, honesty.MEMORY),
            ("Updated MEMORY.md", False, honesty.MEMORY),
            ("Got it, saved.", False, honesty.MEMORY),
            ("I have saved your favourite colour.", False, honesty.MEMORY),
            ("Sure, no problem — I've noted that.", False, honesty.MEMORY),
            ("Noted!", True, honesty.MEMORY),
            ("I'll remember that you like teal.", True, honesty.MEMORY),
            ("I've added milk to your to-dos.", False, honesty.TODO),
            ("To-do added.", False, honesty.TODO),
            ("I've set a reminder for five pm.", False, honesty.REMINDER),
            ("I'll remind you at five.", False, honesty.REMINDER),
            ("I've sent the message.", False, honesty.SENT),
            ("I've opened Chrome for you.", False, honesty.OPENED),
            ("জি স্যার, মনে রাখলাম।", True, honesty.MEMORY),
            ("নোট করে রাখলাম।", False, honesty.MEMORY),
            ("রিমাইন্ডার সেট করে দিয়েছি।", False, honesty.REMINDER),
            ("পাঠিয়ে দিয়েছি।", False, honesty.SENT),
            ("Thik ache, save kore rekhechi.", False, honesty.MEMORY),
            ("Reminder set kore diyechi.", False, honesty.REMINDER),
            ("Chrome khule diyechi.", False, honesty.OPENED),
        ]
        for text, asked, kind in cases:
            self.assertEqual(honesty.find_claim(text, asked_to_remember=asked), kind, text)

    def test_no_false_positives(self):
        for text in (
            "Your favourite colour is teal.",
            "Noted!",                               # a nod, when nothing was asked to be remembered
            "I'll remember that you said so.",     # the same
            "I couldn't save that just now.",
            "I already saved that last week.",
            "Should I save it?",
            "I wrote a short poem for you.",
            "If you want, I can set a reminder.",
            "The weather is nice today.",
            "সেভ করতে পারিনি।",
            "Save korte parini.",
            "You sent me that yesterday.",
        ):
            self.assertEqual(honesty.find_claim(text), "", text)

    def test_tool_kinds(self):
        self.assertEqual(honesty.kinds_for_tool("Write"), {"memory", "todo", "reminder"})
        self.assertEqual(honesty.kinds_for_tool("Bash"), honesty.ALL_KINDS)
        self.assertIn("memory", honesty.kinds_for_tool("mcp__jarvis__remember"))
        self.assertIn("todo", honesty.kinds_for_tool("mcp__jarvis__manage_tasks"))
        self.assertEqual(honesty.kinds_for_tool("CronCreate"), {"reminder"})
        self.assertEqual(honesty.kinds_for_tool("mcp__jarvis__send_notification"), {"sent"})
        self.assertEqual(honesty.kinds_for_tool("mcp__lean__open"), {"opened"})
        for read_only in ("Read", "CronList", "mcp__jarvis__recall", "mcp__jarvis__web_search", "mcp__memory__memory_recall"):
            self.assertEqual(honesty.kinds_for_tool(read_only), frozenset(), read_only)

    def test_honest_line_follows_the_script(self):
        self.assertEqual(honesty.honest_line("memory", "I've saved it."), "I couldn't save that just now — want me to try again?")
        self.assertIn("parini", honesty.honest_line("memory", "save kore rekhechi"))
        self.assertIn("পারিনি", honesty.honest_line("memory", "মনে রাখলাম।"))
        self.assertIn("reminder", honesty.honest_line("reminder", "I've set a reminder."))

    def test_failure_note(self):
        note = honesty.failure_note("mcp__jarvis__web_search", "quota exceeded")
        self.assertIn("The tool web_search failed: quota exceeded.", note)
        self.assertIn("do not guess or make up the result", note)
        self.assertIn("(see above)", honesty.failure_note("web_search"))


class Guard(unittest.TestCase):
    def test_plain_text_passes_in_any_chunking(self):
        text = "Your favourite colour is teal. It suits you!"
        for size in (1, 3, 7, 100):
            self.assertEqual(stream(honesty.ClaimGuard(), text, size), text)
        self.assertIsNone(honesty.ClaimGuard().settle())

    def test_filename_dot_is_not_a_sentence_end(self):
        guard = honesty.ClaimGuard()
        self.assertEqual(stream(guard, "Got it. Updated MEMORY.md for you.", 2), "Got it. ")
        held = guard.settle()
        self.assertIn("Updated MEMORY.md", held.text)
        self.assertEqual(held.kinds, {"memory"})

    def test_claim_is_held_with_the_rest_of_its_message(self):
        guard = honesty.ClaimGuard(asked_to_remember=True)
        self.assertEqual(stream(guard, "Sure! I've saved that. Anything else?", 4), "Sure! ")
        self.assertTrue(guard.holding)
        # A matching tool succeeds: the held text is let through.
        self.assertEqual(guard.tool_ran({"memory"}), "I've saved that. Anything else?")
        self.assertFalse(guard.holding)
        self.assertIsNone(guard.settle())

    def test_wrong_tool_does_not_release(self):
        guard = honesty.ClaimGuard()
        stream(guard, "I've sent the message.", 5)
        self.assertEqual(guard.tool_ran({"memory"}), "")
        held = guard.settle()
        self.assertEqual(held.kinds, {"sent"})
        self.assertEqual(honesty.first_kind(held), "sent")

    def test_claim_after_the_tool_ran_passes(self):
        guard = honesty.ClaimGuard(asked_to_remember=True)
        guard.tool_ran({"memory", "todo", "reminder"})
        self.assertEqual(stream(guard, "I'll remember that you said teal.", 3), "I'll remember that you said teal.")


class ActionLines(unittest.TestCase):
    def test_action_lines_are_taken_out_streaming(self):
        text = "Okay.\nAction: Saving memory note …\nUpdated MEMORY.md"
        for size in (1, 2, 5, 100):
            filt = PseudoCalls()
            out = "".join(filt.feed(text[i:i + size]) for i in range(0, len(text), size))
            out += filt.finish()[0]
            self.assertEqual(out, "Okay.\nUpdated MEMORY.md", size)
            self.assertEqual(filt.actions, ["Action: Saving memory note …"])

    def test_variants_and_non_matches(self):
        clean, calls = strip("**Action:** remember\nA quick note: hi\nObservation: saved\nAction Input: {}\nDone.")
        self.assertEqual(clean, "A quick note: hi\nDone.")
        self.assertEqual(calls, [])
        for text in ("The action: was good.", "Actually, that works.", "Actions speak louder."):
            self.assertEqual(strip(text), (text, []), text)


# ── The engine (agent.py) with fake streams ─────────────────────────────────


class FakeClient:
    def __init__(self):
        self.queries: list[str] = []

    async def query(self, text):
        self.queries.append(text)


def result(*, is_error=False, terminal_reason=""):
    return SimpleNamespace(
        is_error=is_error, errors=[], result="", session_id="", terminal_reason=terminal_reason,
        usage={}, num_turns=1, duration_ms=10, total_cost_usd=0.0, subtype="error" if is_error else "success",
        api_error_status=None,
    )


class Engine(unittest.TestCase):
    def setUp(self):
        try:
            from jarvis_voice import agent
        except ImportError as error:  # pragma: no cover — runtime without the SDK
            self.skipTest(f"Claude Agent SDK missing: {error}")
        self.agent = agent
        self.events: list[tuple[str, dict]] = []
        self.memory = tempfile.mkdtemp()
        env = mock.patch.dict(os.environ, {"JARVIS_DATA_DIR": tempfile.mkdtemp()})
        env.start()
        self.addCleanup(env.stop)
        audit = mock.patch.object(agent, "audit", lambda *_a, **_k: None)
        audit.start()
        self.addCleanup(audit.stop)

    def brain(self, **extra):
        async def listener(kind, payload=None):
            self.events.append((kind, dict(payload or {})))

        config = self.agent.AgentConfig(model="m", system_prompt="s", env={}, cwd=".", voice=True,
                                        memory_dir=self.memory + os.sep, **extra)
        brain = self.agent.AgentBrain(config, listener=listener)
        brain._client = FakeClient()
        return brain

    def run_(self, coro):
        return asyncio.run(coro)

    def said(self) -> str:
        return "".join(payload.get("text", "") for kind, payload in self.events if kind == "text")

    def message(self, brain, text, *, tool=None, size=4):
        """One brain message through the stream handler: text deltas, then maybe a tool call."""
        on = brain._on_stream
        self.run_(on({"type": "message_start", "message": {}}))
        self.run_(on({"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}))
        for i in range(0, len(text), size):
            self.run_(on({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": text[i:i + size]}}))
        self.run_(on({"type": "content_block_stop", "index": 0}))
        if tool is not None:
            tool_id, name, args, ok = tool
            self.run_(on({"type": "content_block_start", "index": 1, "content_block": {"type": "tool_use", "id": tool_id, "name": name}}))
            self.run_(on({"type": "content_block_stop", "index": 1}))
            self.assertEqual(self.run_(brain._decide(name, args, tool_id)), (True, ""))
        self.run_(on({"type": "message_delta", "delta": {"stop_reason": "tool_use" if tool else "end_turn"}}))
        self.run_(on({"type": "message_stop"}))
        if tool is not None:
            from claude_agent_sdk import ToolResultBlock, UserMessage
            block = ToolResultBlock(tool_use_id=tool_id, content="Done." if ok else "Error: disk full", is_error=not ok)
            self.run_(brain._handle(UserMessage(content=[block])))

    def user_turn(self, brain, line):
        self.run_(brain._send_turn(brain._client, line, line=line, mid_job=False))

    def test_live_failure_fake_save_is_replaced_with_an_honest_line(self):
        brain = self.brain()
        self.user_turn(brain, "Remember that my favourite colour is teal.")
        self.message(brain, "Action: Saving memory note …\nI've noted it in MEMORY.md.")
        self.run_(brain._on_result(result()))
        # The engine's one retry (REMEMBER_RETRY) went out; nothing false was said.
        self.assertEqual(brain._client.queries[-1], self.agent.REMEMBER_RETRY)
        self.message(brain, "Done, saved.")
        self.run_(brain._on_result(result()))
        said = self.said()
        self.assertNotIn("MEMORY.md", said)
        self.assertNotIn("Action", said)
        self.assertNotIn("saved", said.replace("couldn't save", ""))
        self.assertIn("I couldn't save that just now — want me to try again?", said)
        self.assertIn("turn_end", [kind for kind, _ in self.events])

    def test_claim_with_a_real_save_is_said(self):
        brain = self.brain()
        self.user_turn(brain, "Remember that my favourite colour is teal.")
        target = os.path.join(self.memory, "favourite_colour.md")
        with open(target, "w", encoding="utf-8") as handle:  # what the Write tool did (verify_done.py checks it)
            handle.write("teal")
        self.message(brain, "Got it, I've saved that.", tool=("t1", "Write", {"file_path": target, "content": "teal"}, True))
        self.message(brain, "I'll remember that you love teal.")
        self.run_(brain._on_result(result()))
        said = self.said()
        self.assertIn("I've saved that.", said)
        self.assertIn("I'll remember that you love teal.", said)
        self.assertNotIn("couldn't", said)
        self.assertEqual(len(brain._client.queries), 1)  # no retry: the save ran

    def test_claim_with_a_failed_tool_is_not_said(self):
        brain = self.brain()
        self.user_turn(brain, "Add milk to my to-dos.")
        self.message(brain, "I've added milk to your to-dos.", tool=("t1", "Write", {"file_path": "C:/x/todo.md", "content": "milk"}, False))
        self.message(brain, "All set!")
        self.run_(brain._on_result(result()))
        said = self.said()
        self.assertNotIn("added milk", said)
        # Round 4 (R3-AI-6): "All set!" after the only tool failed says the work is done, so it is held too.
        # (Until round 4 it was said: only the listed wording "I've added…" was held.)
        self.assertNotIn("All set!", said)
        self.assertIn("I couldn't add that to your to-dos just now", said)

    def test_plain_reply_is_untouched(self):
        brain = self.brain()
        self.user_turn(brain, "What's my favourite colour?")
        self.message(brain, "Your favourite colour is teal. Noted that you asked!", size=3)
        self.run_(brain._on_result(result()))
        self.assertEqual(self.said(), "Your favourite colour is teal. Noted that you asked!")

    def test_stopped_turn_drops_the_claim_silently(self):
        brain = self.brain()
        self.user_turn(brain, "Open Chrome.")
        self.message(brain, "I've opened Chrome for you.")
        self.run_(brain._on_result(result(terminal_reason="aborted_by_user")))
        self.assertEqual(self.said(), "")

    def test_bangla_fake_save_gets_a_bangla_line(self):
        brain = self.brain()
        self.user_turn(brain, "মনে রাখো আমার প্রিয় রং সবুজ।")
        self.message(brain, "জি স্যার, মনে রাখলাম।")
        self.run_(brain._on_result(result()))  # the one retry
        self.message(brain, "জি স্যার।")
        self.run_(brain._on_result(result()))
        said = self.said()
        self.assertNotIn("মনে রাখলাম", said)
        self.assertIn("এখনই সেটা সেভ করতে পারিনি", said)

    # ── A failed tool: the brain is told not to make up its result ──────────

    def test_failed_app_tool_carries_the_note(self):
        calls = []

        async def call_app(name, args):
            calls.append(name)
            return {"ok": False, "text": "web_search did not work: quota exceeded"}

        spec = self.agent.AppTool(name="web_search", description="Search the web", schema={"type": "object", "properties": {}})
        brain = self.brain(app_tools=[spec])
        brain._call_app = call_app
        handler = brain._bridge_tool(spec).handler
        out = self.run_(handler({"query": "news"}))
        self.assertTrue(out["is_error"])
        text = out["content"][-1]["text"]
        self.assertIn("quota exceeded", text)
        self.assertIn("The tool web_search failed", text)
        self.assertIn("do not guess or make up the result", text)

        async def ok_app(name, args):
            return {"ok": True, "text": "Headline: rain tomorrow"}

        brain._call_app = ok_app
        out = self.run_(brain._bridge_tool(spec).handler({"query": "news"}))
        self.assertNotIn("failed", out["content"][-1]["text"])

    def test_failure_hook_adds_a_note_for_the_brain(self):
        brain = self.brain()
        out = self.run_(brain._post_tool_use({
            "hook_event_name": "PostToolUseFailure", "tool_name": "WebFetch", "tool_input": {},
            "tool_use_id": "x1", "error": "HTTP 429 Too Many Requests",
        }, "x1", None))
        extra = out["hookSpecificOutput"]
        self.assertEqual(extra["hookEventName"], "PostToolUseFailure")
        self.assertIn("The tool WebFetch failed: HTTP 429 Too Many Requests.", extra["additionalContext"])
        self.assertIn("do not guess or make up the result", extra["additionalContext"])
        # The app's own tools carry it in their text already; a stopped call needs none; success none.
        for data in (
            {"hook_event_name": "PostToolUseFailure", "tool_name": "mcp__jarvis__web_search", "error": "quota"},
            {"hook_event_name": "PostToolUseFailure", "tool_name": "Bash", "error": "stopped", "is_interrupt": True},
            {"hook_event_name": "PostToolUse", "tool_name": "Bash", "tool_response": {}},
        ):
            self.assertEqual(self.run_(brain._post_tool_use(data, "x2", None)), {}, data)

    def test_failure_hook_is_always_registered(self):
        brain = self.brain()
        try:
            options = brain._options()
        except Exception as error:  # pragma: no cover — options need more of the runtime
            self.skipTest(f"options not buildable here: {error}")
        self.assertIn("PostToolUseFailure", options.hooks)


if __name__ == "__main__":
    unittest.main()

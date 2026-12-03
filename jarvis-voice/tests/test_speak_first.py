"""Speak first, then act" (agent.py SPEAK_FIRST): quick tools run at once, long work waits
for a spoken line, and a handed-back call the brain never retried gets one engine nudge.

Run (from jarvis-voice/):  python -m unittest discover -s tests -p "test_speak_first*.py" -v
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


class SpeakFirst(unittest.TestCase):
    def setUp(self):
        try:
            from jarvis_voice import agent
        except ImportError as error:  # pragma: no cover — runtime without the SDK
            self.skipTest(f"Claude Agent SDK missing: {error}")
        self.agent = agent
        self.events: list[tuple[str, dict]] = []
        self.memory = tempfile.mkdtemp()
        data = tempfile.mkdtemp()
        env = mock.patch.dict(os.environ, {"JARVIS_DATA_DIR": data})
        env.start()
        self.addCleanup(env.stop)
        audit = mock.patch.object(agent, "audit", lambda *_a, **_k: None)
        audit.start()
        self.addCleanup(audit.stop)

    def brain(self, voice=True):
        async def listener(kind, payload=None):
            self.events.append((kind, dict(payload or {})))

        config = self.agent.AgentConfig(
            model="m", system_prompt="s", env={}, cwd=".", voice=voice, memory_dir=self.memory + os.sep,
        )
        brain = self.agent.AgentBrain(config, listener=listener)
        brain._client = FakeClient()
        return brain

    def run_(self, coro):
        return asyncio.run(coro)

    def decide(self, brain, name, args=None):
        return self.run_(brain._decide(name, dict(args or {}), None))

    def user_turn(self, brain, text="do it"):
        self.run_(brain._send_turn(brain._client, text, line=text, mid_job=False))
        brain._message_seq += 1  # the brain's first message of the reply (message_start)

    def kinds(self):
        return [kind for kind, _ in self.events]

    # ── Quick tools run on the first call ───────────────────────────────────

    def test_quick_app_tools_run_without_speaking_first(self):
        for tool in ("remember", "recall", "manage_notes", "manage_tasks", "send_notification",
                     "media_control", "clipboard_read", "follow_up"):
            brain = self.brain()
            self.user_turn(brain, "Remember that my favourite colour is teal.")
            allowed, message = self.decide(brain, f"mcp__jarvis__{tool}", {"text": "favourite colour: teal"})
            self.assertTrue(allowed, f"{tool}: {message}")
            self.assertEqual(brain._handed_back, [])

    def test_memory_folder_write_and_reminder_run_at_once(self):
        brain = self.brain()
        self.user_turn(brain)
        target = os.path.join(self.memory, "user_preferences.md")
        self.assertEqual(self.decide(brain, "Write", {"file_path": target, "content": "teal"}), (True, ""))
        brain2 = self.brain()
        self.user_turn(brain2)
        allowed, _ = self.decide(brain2, "CronCreate", {"cron": "0 9 * * *", "prompt": "Call mum", "recurring": False})
        self.assertTrue(allowed)

    # ── Long work still needs the spoken line ───────────────────────────────

    def test_slow_tool_is_handed_back_until_a_line_is_spoken(self):
        brain = self.brain()
        self.user_turn(brain, "What time is it on the PC?")
        allowed, message = self.decide(brain, "PowerShell", {"command": "Get-Date"})
        self.assertFalse(allowed)
        self.assertEqual(message, self.agent.SPEAK_FIRST)
        self.assertIn("same reply", message)
        self.assertEqual(brain._handed_back, [("PowerShell", {"command": "Get-Date"})])
        # The brain speaks, then calls again in the same message: it runs.
        self.run_(brain._speak("Checking now."))
        self.assertEqual(self.decide(brain, "PowerShell", {"command": "Get-Date"}), (True, ""))
        self.assertEqual(brain._handed_back, [])

    def test_hand_back_happens_only_once_per_turn(self):
        brain = self.brain()
        self.user_turn(brain)
        self.assertFalse(self.decide(brain, "PowerShell", {"command": "Get-Date"})[0])
        brain._message_seq += 1  # next message, still silent: runs anyway (no loop)
        self.assertEqual(self.decide(brain, "PowerShell", {"command": "Get-Date"}), (True, ""))

    def test_classic_desk_never_hands_back(self):
        brain = self.brain(voice=False)
        self.user_turn(brain)
        self.assertEqual(self.decide(brain, "PowerShell", {"command": "Get-Date"}), (True, ""))

    # ── The brain answered in words and never retried ───────────────────────

    def test_unretried_hand_back_gets_one_engine_nudge(self):
        brain = self.brain()
        self.user_turn(brain)
        self.assertFalse(self.decide(brain, "PowerShell", {"command": "Get-Date"})[0])
        self.run_(brain._speak("Sure, the time is coming up."))
        sent_before = len(brain._client.queries)
        self.run_(brain._on_result(result()))
        self.assertEqual(len(brain._client.queries), sent_before + 1)
        note = brain._client.queries[-1]
        self.assertIn("PowerShell", note)
        self.assertIn("Get-Date", note)
        self.assertNotIn("turn_end", self.kinds())  # the same turn carries on
        self.assertTrue(brain._working)
        # The retried call runs now, and the turn then ends normally — no second nudge.
        brain._message_seq += 1
        self.assertEqual(self.decide(brain, "PowerShell", {"command": "Get-Date"}), (True, ""))
        self.run_(brain._on_result(result()))
        self.assertEqual(len(brain._client.queries), sent_before + 1)
        self.assertIn("turn_end", self.kinds())
        self.assertFalse(brain._working)

    def test_nudge_never_repeats_even_if_brain_ignores_it(self):
        brain = self.brain()
        self.user_turn(brain)
        self.decide(brain, "PowerShell", {"command": "Get-Date"})
        self.run_(brain._on_result(result()))
        sent = len(brain._client.queries)
        # Even if something hands a call back again, the same user turn is never nudged twice.
        brain._handed_back = [("PowerShell", {"command": "Get-Date"})]
        self.run_(brain._on_result(result()))
        self.assertEqual(len(brain._client.queries), sent)
        self.assertIn("turn_end", self.kinds())

    def test_next_user_turn_can_be_nudged_again(self):
        brain = self.brain()
        self.user_turn(brain)
        self.decide(brain, "PowerShell", {"command": "Get-Date"})
        self.run_(brain._on_result(result()))
        self.run_(brain._on_result(result()))
        sent = len(brain._client.queries)
        self.user_turn(brain, "And the disk space?")
        sent += 1  # the user's own line
        self.decide(brain, "PowerShell", {"command": "Get-PSDrive C"})
        self.run_(brain._on_result(result()))
        self.assertEqual(len(brain._client.queries), sent + 1)

    def test_no_nudge_when_another_tool_ran_or_turn_was_stopped_or_failed(self):
        brain = self.brain()
        self.user_turn(brain)
        self.decide(brain, "PowerShell", {"command": "Get-Date"})
        self.run_(brain._speak("On it."))
        self.decide(brain, "Bash", {"command": "date"})  # changed plan: it acted
        sent = len(brain._client.queries)
        self.run_(brain._on_result(result()))
        self.assertEqual(len(brain._client.queries), sent)

        for message in (result(is_error=True), result(terminal_reason="aborted_by_user")):
            brain = self.brain()
            self.user_turn(brain)
            self.decide(brain, "PowerShell", {"command": "Get-Date"})
            sent = len(brain._client.queries)
            self.run_(brain._on_result(message))
            self.assertEqual(len(brain._client.queries), sent)


    # ── "Remember that…" answered in words, nothing saved ───────────────────

    def test_remember_request_without_save_gets_one_nudge(self):
        brain = self.brain()
        self.user_turn(brain, "Remember that my favourite colour is teal.")
        self.run_(brain._speak("জি স্যার, মনে রাখলাম।"))  # the live failure: words, no tool
        sent = len(brain._client.queries)
        self.run_(brain._on_result(result()))
        self.assertEqual(len(brain._client.queries), sent + 1)
        self.assertEqual(brain._client.queries[-1], self.agent.REMEMBER_RETRY)
        self.assertNotIn("turn_end", self.kinds())
        # It saves now; the turn then ends with no second nudge.
        brain._message_seq += 1
        target = os.path.join(self.memory, "favourite_colour.md")
        self.assertEqual(self.decide(brain, "Write", {"file_path": target, "content": "teal"}), (True, ""))
        self.run_(brain._on_result(result()))
        self.assertEqual(len(brain._client.queries), sent + 1)
        self.assertIn("turn_end", self.kinds())

    def test_remember_request_that_saved_is_left_alone(self):
        brain = self.brain()
        self.user_turn(brain, "yaad rakhna, kal meeting 10 baje hai")
        self.assertEqual(self.decide(brain, "mcp__jarvis__remember", {"text": "meeting 10"}), (True, ""))
        sent = len(brain._client.queries)
        self.run_(brain._on_result(result()))
        self.assertEqual(len(brain._client.queries), sent)

    def test_recall_is_not_a_save_and_other_lines_never_nudge(self):
        brain = self.brain()
        self.user_turn(brain, "Remember that I like tea")
        self.decide(brain, "mcp__jarvis__recall", {"query": "tea"})
        sent = len(brain._client.queries)
        self.run_(brain._on_result(result()))
        self.assertEqual(len(brain._client.queries), sent + 1)

        for line in ("Do you remember my birthday?", "What is 6 times 7?"):
            brain = self.brain()
            self.user_turn(brain, line)
            sent = len(brain._client.queries)
            self.run_(brain._on_result(result()))
            self.assertEqual(len(brain._client.queries), sent, line)

    def test_remember_ask_patterns(self):
        ask = self.agent.REMEMBER_ASK
        for line in ("Remember that my favourite colour is teal.", "please remember this", "don't forget my keys",
                     "isko yaad kar lo", "mone rekho amar jonmodin", "মনে রাখবেন আমার নাম প্রিন্স"):
            self.assertTrue(ask.search(line), line)
        for line in ("Do you remember my birthday?", "I can't remember where I put it", "what time is it"):
            self.assertFalse(ask.search(line), line)


if __name__ == "__main__":
    unittest.main()

"""The ported guards wired into the brain (agent.py): unheard.py at the tool gate, promises.py in
the one-retry honesty flow, and config.py's settings.toml [guards] switches.

Fake brain streams only (no CLI process, nothing leaves the PC).
Run (from jarvis-voice/):  python -m unittest tests.test_guards_agent -v
"""

from __future__ import annotations

import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import config as cfg  # noqa: E402
from jarvis_voice import promises, unheard  # noqa: E402


class FakeClient:
    def __init__(self):
        self.queries: list[str] = []

    async def query(self, text):
        self.queries.append(text)


def result():
    return SimpleNamespace(
        is_error=False, errors=[], result="", session_id="", terminal_reason="",
        usage={}, num_turns=1, duration_ms=10, total_cost_usd=0.0, subtype="success", api_error_status=None,
    )


class Brain(unittest.TestCase):
    def setUp(self):
        try:
            from jarvis_voice import agent
        except ImportError as error:  # pragma: no cover — runtime without the SDK
            self.skipTest(f"Claude Agent SDK missing: {error}")
        self.agent = agent
        self.events: list[tuple[str, dict]] = []
        env = mock.patch.dict(os.environ, {"JARVIS_DATA_DIR": tempfile.mkdtemp()})
        env.start()
        self.addCleanup(env.stop)
        audit = mock.patch.object(agent, "audit", lambda *_a, **_k: None)
        audit.start()
        self.addCleanup(audit.stop)

    def brain(self, *, voice=False, **guards):
        async def listener(kind, payload=None):
            self.events.append((kind, dict(payload or {})))

        config = self.agent.AgentConfig(model="m", system_prompt="s", env={}, cwd=".", voice=voice,
                                        memory_dir=tempfile.mkdtemp() + os.sep, guards=cfg.Guards(**guards))
        brain = self.agent.AgentBrain(config, listener=listener)
        brain._client = FakeClient()
        brain._ready.set()
        return brain

    def run_(self, coro):
        return asyncio.run(coro)

    def said(self) -> str:
        return "".join(payload.get("text", "") for kind, payload in self.events if kind == "text")

    def message(self, brain, text, size=5):
        on = brain._on_stream
        self.run_(on({"type": "message_start", "message": {}}))
        self.run_(on({"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}))
        for i in range(0, len(text), size):
            self.run_(on({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": text[i:i + size]}}))
        self.run_(on({"type": "content_block_stop", "index": 0}))
        self.run_(on({"type": "message_delta", "delta": {"stop_reason": "end_turn"}}))
        self.run_(on({"type": "message_stop"}))


class Unheard(Brain):
    def test_a_noise_line_asks_again_and_acts_on_nothing(self):
        brain = self.brain()
        self.run_(brain.say("<noise>"))
        self.assertIn(unheard.NOTE, brain._client.queries[-1])
        allowed, why = self.run_(brain._review("PowerShell", {"command": "Start-Process notepad"}))
        self.assertFalse(allowed)
        self.assertEqual(why, unheard.REFUSED)
        allowed, why = self.run_(brain._review("Write", {"file_path": "C:/x/a.html", "content": "<html>"}))
        self.assertFalse(allowed)
        # A lookup still runs.
        self.assertEqual(self.run_(brain._review("WebSearch", {"query": "weather"})), (True, ""))

    def test_the_misheard_language_incident(self):
        brain = self.brain()
        self.run_(brain.say("ഞാൻ കാണാം"))
        self.assertFalse(self.run_(brain._review("mcp__browser__browse_open", {"url": "https://example.com"}))[0])

    def test_the_block_outlives_the_turn_briefly_and_a_real_line_lifts_it(self):
        brain = self.brain()
        self.run_(brain.say("."))
        self.message(brain, "Sorry, say that again?")
        self.run_(brain._on_result(result()))
        self.assertFalse(self.run_(brain._review("PowerShell", {"command": "Get-Date"}))[0])  # inside the window
        self.run_(brain.say("open notepad"))
        self.assertNotIn(unheard.NOTE, brain._client.queries[-1])
        self.assertEqual(self.run_(brain._review("PowerShell", {"command": "Get-Date"})), (True, ""))

    def test_real_short_lines_are_untouched(self):
        brain = self.brain()
        for line in ("ok", "hi", "জি", "koro to"):
            self.run_(brain.say(line))
            self.assertNotIn(unheard.NOTE, brain._client.queries[-1], line)
            self.assertEqual(self.run_(brain._review("PowerShell", {"command": "Get-Date"})), (True, ""), line)
            self.run_(brain._on_result(result()))

    def test_switched_off(self):
        brain = self.brain(unheard=False)
        self.run_(brain.say("<noise>"))
        self.assertNotIn(unheard.NOTE, brain._client.queries[-1])
        self.assertEqual(self.run_(brain._review("PowerShell", {"command": "Get-Date"})), (True, ""))

    def test_the_log_line_never_carries_their_words(self):
        brain = self.brain()
        with mock.patch.object(self.agent.logger, "info") as info:
            self.run_(brain.say("[inaudible]"))
        logged = " ".join(str(call.args[0]) for call in info.call_args_list)
        self.assertIn("no clear speech", logged)
        self.assertNotIn("[inaudible]", logged)


class Promises(Brain):
    def test_an_unkept_promise_gets_one_nudge(self):
        brain = self.brain(voice=True)
        self.run_(brain._send_turn(brain._client, "check my downloads folder", line="check my downloads folder", mid_job=False))
        self.message(brain, "Let me check that for you.")
        self.run_(brain._on_result(result()))
        note = brain._client.queries[-1]
        self.assertTrue(note.startswith("[Engine note"), note)
        self.assertIn("Let me check", note)
        self.assertIn("no tool ran", note)
        # The brain answers in words again: no second nudge (one per turn, never a loop).
        count = len(brain._client.queries)
        self.message(brain, "Sorry, I did not check it — want me to look now?")
        self.run_(brain._on_result(result()))
        self.assertEqual(len(brain._client.queries), count)

    def test_banglish_promise(self):
        brain = self.brain(voice=True)
        self.run_(brain._send_turn(brain._client, "amar downloads dekho", line="amar downloads dekho", mid_job=False))
        self.message(brain, "Thik ache sir, ekhoni dekhchi.")
        self.run_(brain._on_result(result()))
        self.assertIn("ekhoni dekhchi", brain._client.queries[-1])

    def test_a_kept_promise_is_left_alone(self):
        brain = self.brain(voice=True)
        self.run_(brain._send_turn(brain._client, "check my downloads", line="check my downloads", mid_job=False))
        self.message(brain, "Let me check.")
        self.run_(brain._review("PowerShell", {"command": "Get-ChildItem $HOME\\Downloads"}))  # it tried to act
        self.run_(brain._on_result(result()))
        self.assertEqual(len(brain._client.queries), 1)

    def test_no_promise_no_nudge_and_switch_off(self):
        brain = self.brain(voice=True)
        self.run_(brain._send_turn(brain._client, "how are you", line="how are you", mid_job=False))
        self.message(brain, "I am fine, sir. Should I check your mail?")
        self.run_(brain._on_result(result()))
        self.assertEqual(len(brain._client.queries), 1)
        brain = self.brain(voice=True, promise_nudge=False)
        self.run_(brain._send_turn(brain._client, "check it", line="check it", mid_job=False))
        self.message(brain, "Let me check that.")
        self.run_(brain._on_result(result()))
        self.assertEqual(len(brain._client.queries), 1)

    def test_no_nudge_after_a_line_with_no_clear_speech(self):
        brain = self.brain(voice=True)
        self.run_(brain.say("<noise>"))
        self.message(brain, "One moment, let me check.")
        self.run_(brain._on_result(result()))
        self.assertEqual(len(brain._client.queries), 1)

    def test_the_nudge_text(self):
        self.assertIn("say plainly", promises.NUDGE)


class Settings(unittest.TestCase):
    def test_guards_defaults_and_settings_file(self):
        guards = cfg.Guards()
        self.assertTrue(guards.unheard and guards.promise_nudge and guards.garbled_filter)
        self.assertEqual(guards.unheard_window_secs, 8.0)
        real = cfg._file_settings()
        self.assertTrue(real.guards.unheard)
        self.assertIn("bn-BD", real.guards.languages)
        self.assertIn("en-US", real.guards.languages)

    def test_a_guard_can_be_switched_off_in_settings_toml(self):
        folder = tempfile.mkdtemp()
        path = Path(folder, "settings.toml")
        path.write_text('[ears]\nlanguages = ["hi-IN"]\n[guards]\nunheard = false\ngarbled_filter = false\n', encoding="utf-8")
        with mock.patch.object(cfg, "SETTINGS_FILE", path):
            loaded = cfg._file_settings()
        self.assertFalse(loaded.guards.unheard)
        self.assertFalse(loaded.guards.garbled_filter)
        self.assertTrue(loaded.guards.promise_nudge)
        self.assertEqual(loaded.guards.languages[0], "hi-IN")
        path.write_text('[guards]\nlanguages = ["xx"]\n', encoding="utf-8")
        with mock.patch.object(cfg, "SETTINGS_FILE", path), self.assertRaises(cfg.ConfigError):
            cfg._file_settings()


if __name__ == "__main__":
    unittest.main()

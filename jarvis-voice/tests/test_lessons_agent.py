"""lessons.py wired into the brain (agent.py): a failed tool step is recorded, and the next user
line carries the lessons that fit it, once per session. The app's switch turns both off.

Fake brain streams only (no CLI process, nothing leaves the PC).
Run (from jarvis-voice/):  python -m unittest tests.test_lessons_agent -v
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
import threading
import unittest
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import lessons  # noqa: E402


class FakeClient:
    def __init__(self):
        self.queries: list[str] = []

    async def query(self, text):
        self.queries.append(text)


class LessonsInTheBrain(unittest.TestCase):
    def setUp(self):
        try:
            from jarvis_voice import agent
        except ImportError as error:  # pragma: no cover — runtime without the SDK
            self.skipTest(f"Claude Agent SDK missing: {error}")
        self.agent = agent
        self.home = tempfile.mkdtemp(prefix="jarvis-agent-home-")
        env = mock.patch.dict(os.environ, {"JARVIS_DATA_DIR": tempfile.mkdtemp(), "JARVIS_VOICE_AGENT_HOME": self.home})
        env.start()
        self.addCleanup(env.stop)
        audit = mock.patch.object(agent, "audit", lambda *_a, **_k: None)
        audit.start()
        self.addCleanup(audit.stop)

    def brain(self):
        async def listener(kind, payload=None):
            return None

        config = self.agent.AgentConfig(model="m", system_prompt="s", env={}, cwd=".", voice=False,
                                        memory_dir=tempfile.mkdtemp() + os.sep)
        brain = self.agent.AgentBrain(config, listener=listener)
        brain._client = FakeClient()
        brain._ready.set()
        return brain

    def folder(self):
        return os.path.join(self.home, "lessons")

    def test_a_failed_tool_step_is_recorded_without_its_text(self):
        brain = self.brain()
        done = threading.Event()
        real = lessons.record

        def record(name, text):
            try:
                return real(name, text)
            finally:
                done.set()

        with mock.patch.object(self.agent.lessons, "record", side_effect=record):
            brain._run_begin("user")
            brain._run_tool("call-1", "Glob")
            brain._run_result(SimpleNamespace(is_error=True, tool_use_id="call-1",
                                              content=[{"type": "text", "text": "No such file: C:\\Users\\me\\taxes 2026.pdf"}]), True)
            self.assertTrue(done.wait(5))
        with open(os.path.join(self.folder(), "lessons.json"), encoding="utf-8") as handle:
            body = handle.read()
        rows = json.loads(body)["lessons"]
        self.assertEqual([(row["tool"], row["kind"]) for row in rows], [("Glob", "not_found")])
        self.assertNotIn("taxes", body)

    def test_a_refused_or_successful_step_teaches_nothing(self):
        brain = self.brain()
        with mock.patch.object(self.agent.lessons, "record") as record:
            brain._run_begin("user")
            brain._run_tool("call-2", "Read")
            brain._run_result(SimpleNamespace(is_error=False, tool_use_id="call-2", content="ok"), True)
            brain._run_result(SimpleNamespace(is_error=True, tool_use_id="call-3", content="REFUSED: no"), False)
        record.assert_not_called()

    def test_the_next_line_carries_a_fitting_lesson_once(self):
        lessons.record("Glob", "File not found", where=self.folder())
        brain = self.brain()
        asyncio.run(brain.say("find the folder with my files"))
        self.assertIn("lessons from earlier tool failures", brain._client.queries[-1])
        self.assertIn("Glob", brain._client.queries[-1])
        asyncio.run(brain.say("find it again please"))
        self.assertNotIn("lessons from earlier tool failures", brain._client.queries[-1])

    def test_switched_off_in_the_app_means_no_note(self):
        lessons.record("Glob", "File not found", where=self.folder())
        with open(os.path.join(self.folder(), "settings.json"), "w", encoding="utf-8") as handle:
            json.dump({"enabled": False}, handle)
        brain = self.brain()
        asyncio.run(brain.say("find the folder with my files"))
        self.assertNotIn("lessons from earlier", brain._client.queries[-1])

    def test_document_search_is_untrusted_and_labelled(self):
        self.assertIn("search_my_documents", self.agent.UNTRUSTED_APP_TOOLS)
        self.assertEqual(self.agent.describe_tool("mcp__jarvis__search_my_documents", {}), "Searching your documents")


if __name__ == "__main__":
    unittest.main()

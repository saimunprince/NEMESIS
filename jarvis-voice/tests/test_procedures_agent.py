"""procedures.py wired into the brain (agent.py): a user turn that ended well keeps the way that
worked for this machine, and the next fitting line carries it. A tainted turn keeps nothing.

Fake brain streams only (no CLI process, nothing leaves the PC).
Run (from jarvis-voice/):  python -m unittest tests.test_procedures_agent -v
"""

from __future__ import annotations

import asyncio
import os
import sys
import tempfile
import threading
import unittest
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import procedures  # noqa: E402

VOLUME = "wpctl set-volume @DEFAULT_AUDIO_SINK@ 50%"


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


class ProceduresInTheBrain(unittest.TestCase):
    def setUp(self):
        try:
            from jarvis_voice import agent
        except ImportError as error:  # pragma: no cover — runtime without the SDK
            self.skipTest(f"Claude Agent SDK missing: {error}")
        self.agent = agent
        self.home = tempfile.mkdtemp(prefix="jarvis-agent-home-")
        env = mock.patch.dict(os.environ, {"JARVIS_DATA_DIR": tempfile.mkdtemp(), "JARVIS_VOICE_AGENT_HOME": self.home,
                                           "JARVIS_LEARN": "on"})
        env.start()
        self.addCleanup(env.stop)
        audit = mock.patch.object(agent, "audit", lambda *_a, **_k: None)
        audit.start()
        self.addCleanup(audit.stop)
        machine = mock.patch.object(procedures, "machine_id", lambda: "Linux | GNOME | wayland")
        machine.start()
        self.addCleanup(machine.stop)

    def brain(self):
        async def listener(kind, payload=None):
            return None

        config = self.agent.AgentConfig(model="m", system_prompt="s", env={}, cwd=".", voice=False,
                                        memory_dir=tempfile.mkdtemp() + os.sep)
        brain = self.agent.AgentBrain(config, listener=listener)
        brain._client = FakeClient()
        brain._ready.set()
        return brain

    def one_turn(self, brain, line, *, taint=None):
        asyncio.run(brain.say(line))
        hook = asyncio.run(brain._pre_tool_use({"tool_name": "Bash", "tool_input": {"command": VOLUME}}, "t1", None))
        self.assertEqual(hook["hookSpecificOutput"]["permissionDecision"], "allow")
        brain._proc_result("t1", True, "")
        if taint:
            brain._taint.append(taint)
        done = threading.Event()
        real = procedures.remember

        def remember(found, **kwargs):
            try:
                return real(found, **kwargs)
            finally:
                done.set()

        with mock.patch.object(self.agent.procedures, "remember", side_effect=remember):
            asyncio.run(brain._on_result(result()))
            return done.wait(2)

    def test_the_way_that_worked_rides_along_next_time(self):
        brain = self.brain()
        self.assertTrue(self.one_turn(brain, "set the volume to 50 percent"))
        self.assertIsNone(brain._proc_log)
        asyncio.run(brain.say("volume ta 30 percent koro"))
        self.assertIn("ways that worked on this machine before", brain._client.queries[-1])
        self.assertIn(VOLUME, brain._client.queries[-1])

    def test_a_tainted_turn_keeps_nothing(self):
        brain = self.brain()
        self.assertFalse(self.one_turn(brain, "set the volume to 50 percent", taint="a web page"))
        self.assertEqual(procedures.load(), [])

    def test_switched_off_no_log_and_no_note(self):
        with mock.patch.dict(os.environ, {"JARVIS_LEARN": "off"}):
            brain = self.brain()
            asyncio.run(brain.say("set the volume to 50 percent"))
            self.assertIsNone(brain._proc_log)
            self.assertNotIn("ways that worked", brain._client.queries[-1])


if __name__ == "__main__":
    unittest.main()

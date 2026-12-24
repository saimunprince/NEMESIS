"""Clean-room rewrite (engine-b), safety tightening (e) for agent.py.

- PreToolUse (the hook every tool call passes before it may run) is assigned exactly once, with the
  approval timeout plus slack and "block" on failure. A second assignment could quietly replace it.
- A retry asked while the emergency stop holds is refused (returns False) and sends nothing, so the
  caller's MAX_RETRIES budget is not spent on a retry that never happened (the counting itself is
  in agent_service.py, see test_cleanroom_eb_tightening_agent_service.py).
- The `usage` module is never shadowed by a local name in agent.py (cost records stay reachable).
"""
from __future__ import annotations

import ast
import asyncio
import inspect
import os
import tempfile
import unittest
from unittest import mock

try:
    from jarvis_voice import agent, approval, hands
    from jarvis_voice import usage as usage_module
    from jarvis_voice.agent import AgentBrain, AgentConfig, base_env, key_env

    AGENT_ERROR = ""
except ImportError as error:  # the Claude Agent SDK is not in this Python
    agent = None
    AGENT_ERROR = str(error)

# Not a real key: built by concatenation so it never looks like one.
PLACEHOLDER_KEY = "test" + "-" + "placeholder"


class _Client:
    made: list["_Client"] = []

    def __init__(self, options=None) -> None:
        self.options = options
        self.queries: list[str] = []
        _Client.made.append(self)

    async def connect(self) -> None:
        return None

    async def query(self, text: str) -> None:
        self.queries.append(text)

    async def interrupt(self) -> None:
        return None

    async def disconnect(self) -> None:
        return None

    async def get_context_usage(self):
        raise RuntimeError("not offered")

    async def receive_messages(self):
        await asyncio.Event().wait()
        yield None  # pragma: no cover


@unittest.skipIf(agent is None, f"Claude Agent SDK missing: {AGENT_ERROR}")
class PreToolUseOnce(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = os.path.realpath(tmp.name)
        patch = mock.patch.dict(os.environ, {
            "JARVIS_DATA_DIR": os.path.join(self.tmp, "data"), "APPDATA": os.path.join(self.tmp, "appdata"),
            "JARVIS_VOICE_UNDO_DIR": os.path.join(self.tmp, "undo"),
        })
        patch.start()
        self.addCleanup(patch.stop)

    def _brain(self, **fields) -> AgentBrain:
        async def listener(event, data):
            return None

        env = {**base_env(self.tmp), **key_env(PLACEHOLDER_KEY)}
        config = AgentConfig(model="test-model", system_prompt="p", env=env, cwd=self.tmp, memory_dir="", **fields)
        return AgentBrain(config, listener=listener)

    def test_one_pre_tool_use_hook_with_the_approval_timeout(self) -> None:
        for voice in (True, False):
            with self.subTest(voice=voice):
                options = self._brain(voice=voice, builtin_tools=["PowerShell"])._options()
                matchers = options.hooks["PreToolUse"]
                self.assertEqual(len(matchers), 1)
                self.assertEqual(len(matchers[0].hooks), 1)
                self.assertEqual(matchers[0].timeout, approval.APPROVALS.timeout_secs + 30)
                self.assertEqual(getattr(matchers[0], "on_failure", "block"), "block")

    def test_the_source_names_pre_tool_use_once(self) -> None:
        source = inspect.getsource(agent)
        self.assertEqual(source.count('"PreToolUse"'), 1, "PreToolUse must be assigned in one place only")

    def test_usage_module_is_not_shadowed(self) -> None:
        self.assertIs(agent.usage, usage_module)
        tree = ast.parse(inspect.getsource(agent))
        for node in ast.walk(tree):
            if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
                self.assertNotEqual(node.id, "usage", f"line {node.lineno} rebinds `usage`")
            if isinstance(node, ast.arg):
                self.assertNotEqual(node.arg, "usage", f"line {node.lineno} has a `usage` parameter")


@unittest.skipIf(agent is None, f"Claude Agent SDK missing: {AGENT_ERROR}")
class RetryUnderEmergencyStop(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = os.path.realpath(tmp.name)
        _Client.made = []
        for patch in (
            mock.patch.object(agent, "ClaudeSDKClient", _Client),
            mock.patch.object(agent.lessons, "note_for", lambda *a, **k: ""),
            mock.patch.dict(os.environ, {
                "JARVIS_DATA_DIR": os.path.join(self.tmp, "data"), "APPDATA": os.path.join(self.tmp, "appdata"),
                "JARVIS_VOICE_UNDO_DIR": os.path.join(self.tmp, "undo"),
            }),
        ):
            patch.start()
            self.addCleanup(patch.stop)
        self.addCleanup(hands.release_stop)

        async def listener(event, data):
            return None

        env = {**base_env(self.tmp), **key_env(PLACEHOLDER_KEY)}
        self.brain = AgentBrain(AgentConfig(model="test-model", system_prompt="p", env=env, cwd=self.tmp,
                                            memory_dir="", builtin_tools=[]), listener=listener)
        await self.brain.start()

    async def asyncTearDown(self) -> None:
        await self.brain.stop()

    async def test_refused_retry_sends_nothing_and_starts_no_turn(self) -> None:
        hands.latch_stop()
        self.assertFalse(await self.brain.retry("open the report and send it"))
        self.assertEqual(_Client.made[0].queries, [])
        self.assertFalse(self.brain.working)
        self.assertIsNone(self.brain._run)  # no run opened: nothing for a retry budget to count

    async def test_retry_goes_once_the_stop_is_lifted(self) -> None:
        hands.latch_stop()
        self.assertFalse(await self.brain.retry("open the report"))
        hands.release_stop()
        self.assertTrue(await self.brain.retry("open the report"))
        self.assertEqual(len(_Client.made[0].queries), 1)


if __name__ == "__main__":
    unittest.main()

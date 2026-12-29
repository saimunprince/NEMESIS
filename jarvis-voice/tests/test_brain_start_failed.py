"""A fallback brain that does not start (7 Dec 2026): the ladder moved to the next rung, its
Claude Code process failed to start, the session was left with no process and every later
line was dropped without a word.

  - a rung that does not start is logged and the next rung is tried;
  - none left = the turn fails plainly (`brain_start_failed`), never in silence;
  - a later line tries to start a brain again, or gets the same plain error.

Run from jarvis-voice/ with the engine's venv:

    python -m unittest tests.test_brain_start_failed -v
"""

from __future__ import annotations

import asyncio
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from jarvis_voice import agent, brain_ladder, errors  # noqa: E402
from jarvis_voice.agent import AgentBrain, AgentConfig, base_env, key_env  # noqa: E402
from claude_agent_sdk import ResultMessage, StreamEvent  # noqa: E402


def _result(is_error: bool, status: int | None = None) -> ResultMessage:
    return ResultMessage(
        subtype="error_during_execution" if is_error else "success", duration_ms=1, duration_api_ms=1,
        is_error=is_error, num_turns=1, session_id="s", errors=["429 rate limit"] if is_error else None,
        api_error_status=status, terminal_reason="completed",
    )


class _Client:
    """A ClaudeSDKClient stand-in. Its model decides what it does: in `broken` = connect() raises;
    in `quota` = every line ends in a 429; otherwise it answers."""

    instances: list["_Client"] = []
    broken: set[str] = set()
    quota: set[str] = set()

    def __init__(self, options=None) -> None:
        self.options = options
        self.model = getattr(options, "model", "")
        self.queries: list[str] = []
        self.disconnected = False
        self.queue: asyncio.Queue = asyncio.Queue()
        _Client.instances.append(self)

    async def connect(self) -> None:
        if self.model in _Client.broken:
            raise RuntimeError(f"CLI for {self.model} would not spawn")

    async def query(self, text: str) -> None:
        self.queries.append(text)
        if self.model in _Client.quota:
            await self.queue.put(_result(True, 429))
            return
        await self.queue.put(StreamEvent(uuid="u", session_id="s", event={"type": "message_start", "message": {}}))
        # An answer has words in it: a turn with none is an empty reply, which is a failure of its own.
        await self.queue.put(StreamEvent(uuid="u", session_id="s", event={
            "type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "Yes."}}))
        await self.queue.put(_result(False))

    async def interrupt(self) -> None:
        pass

    async def disconnect(self) -> None:
        self.disconnected = True

    async def receive_messages(self):
        while True:
            yield await self.queue.get()


class BrainStartFailedTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        brain_ladder.reset()
        self.addCleanup(brain_ladder.reset)
        _Client.instances.clear()
        _Client.broken = set()
        _Client.quota = {"main-model"}
        self.home = tempfile.mkdtemp(prefix="jarvis-startfail-")
        self.events: list[tuple[str, dict]] = []
        self.done = asyncio.Event()
        for patcher in (
            mock.patch.object(agent, "ClaudeSDKClient", _Client),
            mock.patch.object(agent.usage, "record", lambda *a, **k: None),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    async def _listener(self, event: str, data: dict) -> None:
        self.events.append((event, data))
        if event == "turn_end":
            self.done.set()

    def _brain(self, models: list[str]) -> AgentBrain:
        env = {**base_env(self.home), **key_env("sk-test")}
        ladder = [brain_ladder.Rung(f"anthropic:{model}", model, dict(env)) for model in models]
        cfg = AgentConfig(
            model=models[0], system_prompt="test", env=env, cwd=self.home, builtin_tools=[],
            persist=False, ladder=ladder if len(ladder) > 1 else [], rung=0, brain_label=f"anthropic:{models[0]}",
        )
        return AgentBrain(cfg, listener=self._listener)

    def _of(self, name: str) -> list[dict]:
        return [data for event, data in self.events if event == name]

    async def _say(self, brain: AgentBrain, line: str) -> None:
        self.done.clear()
        await brain.say(line)
        await asyncio.wait_for(self.done.wait(), 5)

    def _clients(self, model: str) -> list[_Client]:
        return [client for client in _Client.instances if client.model == model]

    async def test_rung_two_does_not_start_rung_three_answers(self) -> None:
        _Client.broken = {"spare-one"}
        brain = self._brain(["main-model", "spare-one", "spare-two"])
        await brain.start()
        with mock.patch.object(agent.logger, "error") as logged:
            await self._say(brain, "hello")
        self.assertEqual(brain._config.rung, 2)
        self.assertEqual(self._clients("spare-two")[0].queries, ["hello"])
        self.assertIs(brain._client, self._clients("spare-two")[0])
        self.assertEqual(self._of("error"), [])
        self.assertEqual([r["status"] for r in self._of("run")], ["failed"] if self._of("error") else [])
        reasons = " ".join(str(call.args[0]) for call in logged.call_args_list)
        self.assertIn("spare-one", reasons)
        self.assertIn("would not spawn", reasons)  # the reason is in the log
        self.assertEqual(brain._lost, "")
        await brain.stop()

    async def test_no_rung_starts_the_turn_fails_plainly(self) -> None:
        _Client.broken = {"spare-one", "spare-two"}
        brain = self._brain(["main-model", "spare-one", "spare-two"])
        await brain.start()
        await self._say(brain, "hello")
        error = self._of("error")
        self.assertEqual([e["kind"] for e in error], ["brain_start_failed"])
        self.assertTrue(error[0]["detail"].startswith(f"jarvis:brain_start_failed: {agent.START_FAILED_MESSAGE}"))
        self.assertIn("couldn't start", self._of("thinking")[-1]["text"])
        self.assertEqual(len(self._of("turn_end")), 1)
        self.assertFalse(self._of("turn_end")[0]["aborted"])
        run = self._of("run")[-1]
        self.assertEqual((run["status"], run["error_kind"]), ("failed", "brain_start_failed"))
        self.assertIsNone(brain._client)
        self.assertIn("spare-one", brain._lost)
        self.assertIn("spare-two", brain._lost)
        self.assertFalse(brain.working)
        await brain.stop()

    async def test_later_line_gets_the_same_error_while_no_brain_starts(self) -> None:
        _Client.broken = {"spare-one", "spare-two"}
        brain = self._brain(["main-model", "spare-one", "spare-two"])
        await brain.start()
        await self._say(brain, "hello")
        _Client.broken.add("main-model")  # nothing starts now
        await self._say(brain, "are you there?")
        self.assertEqual([e["kind"] for e in self._of("error")], ["brain_start_failed", "brain_start_failed"])
        self.assertEqual(len(self._of("turn_end")), 2)
        self.assertIsNone(brain._client)
        self.assertFalse(brain.working)
        await brain.stop()

    async def test_later_line_starts_a_brain_again(self) -> None:
        _Client.broken = {"spare-one", "spare-two"}
        brain = self._brain(["main-model", "spare-one", "spare-two"])
        await brain.start()
        await self._say(brain, "hello")
        _Client.broken = set()  # the spare can start now (the main one still rests on its 429)
        await self._say(brain, "are you there?")
        self.assertEqual([e["kind"] for e in self._of("error")], ["brain_start_failed"])
        self.assertIsNotNone(brain._client)
        self.assertEqual(brain._client.queries, ["are you there?"])
        self.assertNotEqual(brain._client.model, "main-model")
        self.assertEqual([r["status"] for r in self._of("run")], ["failed"] if self._of("error") else [])
        self.assertEqual(brain._lost, "")
        await brain.stop()

    async def test_no_ladder_failed_restart_fails_the_line_then_recovers(self) -> None:
        # The single brain's process was lost (e.g. a restart that did not start): same rules.
        brain = self._brain(["main-model"])
        _Client.quota = set()
        await brain.start()
        brain._client, brain._lost = None, "RuntimeError: restart failed"
        _Client.broken = {"main-model"}
        await self._say(brain, "hello")
        self.assertEqual([e["kind"] for e in self._of("error")], ["brain_start_failed"])
        _Client.broken = set()
        await self._say(brain, "hello again")
        self.assertEqual(brain._client.queries, ["hello again"])
        self.assertEqual(len(self._of("error")), 1)
        await brain.stop()

    def test_code_is_named_and_not_fatal(self) -> None:
        keys = SimpleNamespace(gemini="", gemini_backup="", anthropic="", groq="", openrouter="")
        settings = SimpleNamespace(is_cloud=False, brain=SimpleNamespace(provider="anthropic"), keys=keys, cloud=SimpleNamespace(token=""))
        frame = SimpleNamespace(error=f"jarvis:brain_start_failed: {agent.START_FAILED_MESSAGE}", processor=None, category=None)
        out = errors.describe(frame, settings)
        self.assertEqual(out["code"], "brain_start_failed")
        self.assertFalse(out["fatal"])
        self.assertFalse(out["permanent"])  # trying again may work
        self.assertEqual(out["detail"], agent.START_FAILED_MESSAGE)

class CliMissingWordsTests(unittest.TestCase):
    """The installer no longer carries the Claude Code program: a start that fails because it is
    missing says the brain is not set up yet (Settings > Brain), not just "couldn't start"."""

    def test_missing_program_has_its_own_words(self):
        me = SimpleNamespace(_cli_missing=True, _lost="")
        self.assertEqual(AgentBrain._start_failed_message(me), agent.CLI_MISSING_MESSAGE)
        me = SimpleNamespace(_cli_missing=False, _lost="CLINotFoundError: Claude Code not found")
        self.assertEqual(AgentBrain._start_failed_message(me), agent.CLI_MISSING_MESSAGE)

    def test_other_failures_keep_the_plain_words(self):
        me = SimpleNamespace(_cli_missing=False, _lost="ProcessError: exit 1")
        self.assertEqual(AgentBrain._start_failed_message(me), agent.START_FAILED_MESSAGE)


if __name__ == "__main__":
    unittest.main()

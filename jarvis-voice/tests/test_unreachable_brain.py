"""A brain that does not answer (7 Dec 2026): the owner's Ollama box was off, the CLI waited and
retried for minutes, the chat sat on "Thinking…" and the log said nothing.

  - lean.check_reachable / probe_context notice a server that never answers (short connect limit);
  - agent.py fails such a turn at once (`ollama_unreachable`), or hands it to the next rung;
  - a turn with no output at all is given up after agent.NO_OUTPUT_SECS (`brain_no_answer`);
  - the CLI's own `api_retry` on a dead Ollama server ends the turn early;
  - errors.describe turns the coded error into a permanent, named one.

Run from jarvis-voice/ with the engine's venv:

    python -m unittest tests.test_unreachable_brain -v
"""

from __future__ import annotations

import asyncio
import http.server
import socket
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from jarvis_voice import agent, brain_ladder, errors, lean  # noqa: E402
from jarvis_voice.agent import AgentBrain, AgentConfig, base_env, key_env, ollama_env  # noqa: E402
from claude_agent_sdk import ResultMessage, StreamEvent, SystemMessage  # noqa: E402


_HOME = None


def setUpModule():
    """These tests pin the exact line the brain is sent, so the engine's scratch folder is their own:
    lessons left in the shared default folder (by a run of the engine or by another test) are not read."""
    import os

    global _HOME
    _HOME = mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": tempfile.mkdtemp(prefix="unreachable-home-")})
    _HOME.start()


def tearDownModule():
    _HOME.stop()


def _closed_port_url() -> str:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    return f"http://127.0.0.1:{port}"


class _Quiet(http.server.BaseHTTPRequestHandler):
    def do_GET(self) -> None:  # noqa: N802
        self.send_response(404)
        self.end_headers()

    def log_message(self, *args) -> None:
        pass


class _Server:
    def __enter__(self) -> str:
        self.httpd = http.server.HTTPServer(("127.0.0.1", 0), _Quiet)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        return f"http://127.0.0.1:{self.httpd.server_address[1]}"

    def __exit__(self, *exc) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()


class _Reset(unittest.TestCase):
    def setUp(self) -> None:
        lean._cache.clear()
        lean._learned.clear()
        lean._reach.clear()
        brain_ladder.reset()

    def tearDown(self) -> None:
        lean._reach.clear()
        brain_ladder.reset()


# ── lean.py: is the server there? ────────────────────────────────────────────


class ReachTest(_Reset):
    def test_closed_port_is_down_fast_and_cached(self) -> None:
        url = _closed_port_url()
        started = time.monotonic()
        ok, why = lean.check_reachable(url, timeout=2.0)
        self.assertFalse(ok)
        self.assertIn("Connect", why)
        self.assertLess(time.monotonic() - started, 3.0)
        self.assertEqual(lean.known_reach(url), (False, why))
        # A second ask inside REACH_FRESH_SECS costs nothing (no network).
        with mock.patch("httpx.Client", side_effect=AssertionError("network")):
            self.assertEqual(lean.check_reachable(url + "/"), (False, why))

    def test_any_http_answer_counts(self) -> None:
        with _Server() as url:
            self.assertEqual(lean.check_reachable(url), (True, ""))

    def test_stale_answer_is_asked_again(self) -> None:
        lean.note_reach("http://h:1", False, "old", now=time.monotonic() - 60)
        self.assertIsNone(lean.known_reach("http://h:1"))
        self.assertEqual(lean.known_reach("http://h:1", fresh=float("inf")), (False, "old"))

    def test_no_answer_kinds(self) -> None:
        import httpx

        self.assertTrue(lean.no_answer(httpx.ConnectTimeout("x")))
        self.assertTrue(lean.no_answer(httpx.ConnectError("refused")))
        self.assertTrue(lean.no_answer(ConnectionRefusedError()))
        self.assertFalse(lean.no_answer(httpx.ReadTimeout("slow")))  # somebody is there
        self.assertFalse(lean.no_answer(ValueError("bad json")))

    def test_probe_notices_a_dead_server(self) -> None:
        url = _closed_port_url()
        with mock.patch.object(lean.logger, "warning") as warn:
            self.assertIsNone(lean.probe_context(url, "hunter-fast:latest"))
        self.assertIn("not answering", warn.call_args[0][0])
        self.assertFalse(lean.known_reach(url)[0])
        self.assertEqual(lean.context_size(url, "hunter-fast:latest"), (lean.DEFAULT_CONTEXT, "default, server not answering"))

    def test_probe_marks_a_live_server(self) -> None:
        with _Server() as url:
            lean.probe_context(url, "m:latest")
            self.assertEqual(lean.known_reach(url), (True, ""))
            self.assertEqual(lean.context_size(url, "m:latest"), (lean.DEFAULT_CONTEXT, "default"))

    def test_host_of(self) -> None:
        self.assertEqual(lean.host_of("http://192.168.10.249:11434/"), "192.168.10.249:11434")
        self.assertEqual(agent.ollama_base(ollama_env("http://h:11434", "m")), "http://h:11434")
        self.assertEqual(agent.ollama_base(key_env("sk-x")), "")


# ── errors.py ────────────────────────────────────────────────────────────────


class ErrorCodeTest(unittest.TestCase):
    def _settings(self):
        keys = SimpleNamespace(gemini="", gemini_backup="", anthropic="", groq="", openrouter="")
        return SimpleNamespace(is_cloud=False, brain=SimpleNamespace(provider="ollama"), keys=keys, cloud=SimpleNamespace(token=""))

    def test_unreachable_is_named_and_permanent(self) -> None:
        text = "Your local model server at 192.168.10.249:11434 isn't answering. Check it's on, or switch the brain in Settings."
        frame = SimpleNamespace(error=f"jarvis:ollama_unreachable: {text}", processor=None, category=None)
        out = errors.describe(frame, self._settings())
        self.assertEqual(out["code"], "ollama_unreachable")
        self.assertTrue(out["permanent"])
        self.assertFalse(out["fatal"])
        self.assertEqual(out["detail"], text)

    def test_no_answer_is_not_permanent(self) -> None:
        frame = SimpleNamespace(error="jarvis:brain_no_answer: The brain gave no answer.", processor=None, category=None)
        out = errors.describe(frame, self._settings())
        self.assertEqual(out["code"], "brain_no_answer")
        self.assertFalse(out["permanent"])

    def test_plain_text_is_never_guessed_as_unreachable(self) -> None:
        self.assertFalse(errors.is_permanent("host unreachable", cloud=False))


# ── agent.py ─────────────────────────────────────────────────────────────────


class _Client:
    """A ClaudeSDKClient stand-in. `mode`: "silent" (never answers), "stops" (interrupt ends the
    turn with an aborted result), "stuck" (interrupt does nothing), "hangs" (interrupt never returns), "talks" (a stream event)."""

    instances: list["_Client"] = []
    mode = "silent"

    def __init__(self, options=None) -> None:
        self.options = options
        self.queries: list[str] = []
        self.interrupts = 0
        self.disconnected = False
        self.queue: asyncio.Queue = asyncio.Queue()
        _Client.instances.append(self)

    async def connect(self) -> None:
        return None

    async def query(self, text: str) -> None:
        self.queries.append(text)
        if _Client.mode == "talks":
            await self.queue.put(StreamEvent(uuid="u", session_id="s", event={"type": "message_start", "message": {}}))
            await asyncio.sleep(0.3)
            # A model that talks says something: a turn with no words is an empty reply, a failure of its own.
            await self.queue.put(StreamEvent(uuid="u", session_id="s", event={
                "type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "Yes."}}))
            await self.queue.put(_result(False, "completed"))

    async def interrupt(self) -> None:
        self.interrupts += 1
        if _Client.mode == "hangs":
            await asyncio.sleep(3600)
        if _Client.mode == "stops":
            await self.queue.put(_result(True, "aborted_streaming"))

    async def disconnect(self) -> None:
        self.disconnected = True

    async def receive_messages(self):
        while True:
            yield await self.queue.get()


def _result(is_error: bool, reason: str) -> ResultMessage:
    return ResultMessage(
        subtype="error_during_execution" if is_error else "success", duration_ms=1, duration_api_ms=1,
        is_error=is_error, num_turns=1, session_id="s", terminal_reason=reason,
    )


class AgentTurnTest(_Reset, unittest.IsolatedAsyncioTestCase):
    URL = "http://192.168.10.249:11434"

    def setUp(self) -> None:
        super().setUp()
        _Client.instances.clear()
        _Client.mode = "silent"
        self.home = tempfile.mkdtemp(prefix="jarvis-unreach-")
        self.events: list[tuple[str, dict]] = []
        self.done = asyncio.Event()
        patcher = mock.patch.object(agent, "ClaudeSDKClient", _Client)
        patcher.start()
        self.addCleanup(patcher.stop)
        usage = mock.patch.object(agent.usage, "record", lambda *a, **k: None)
        usage.start()
        self.addCleanup(usage.stop)

    async def _listener(self, event: str, data: dict) -> None:
        self.events.append((event, data))
        if event == "turn_end":
            self.done.set()

    def _brain(self, *, spare: bool = False) -> AgentBrain:
        env = {**base_env(self.home), **ollama_env(self.URL, "hunter-fast:latest")}
        ladder = []
        if spare:
            ladder = [
                brain_ladder.Rung("ollama:hunter-fast:latest", "hunter-fast:latest", {**env, "CLAUDE_CODE_MAX_RETRIES": "1"}),
                brain_ladder.Rung("anthropic:claude-haiku-5-5", "claude-haiku-5-5", {**base_env(self.home), **key_env("sk-test")}),
            ]
        cfg = AgentConfig(
            model="hunter-fast:latest", system_prompt="test", env=env, cwd=self.home, builtin_tools=[],
            persist=False, ladder=ladder, rung=0, brain_label="ollama:hunter-fast:latest",
        )
        return AgentBrain(cfg, listener=self._listener)

    def _of(self, name: str) -> list[dict]:
        return [data for event, data in self.events if event == name]

    async def test_down_server_fails_the_turn_at_once(self) -> None:
        brain = self._brain()
        await brain.start()
        with mock.patch.object(lean, "check_reachable", return_value=(False, "ConnectTimeout: timed out")):
            started = time.monotonic()
            await brain.say("hello")
            await asyncio.wait_for(self.done.wait(), 5)
        self.assertLess(time.monotonic() - started, 2.0)
        self.assertEqual(_Client.instances[0].queries, [])  # the CLI never got the line
        error = self._of("error")
        self.assertEqual(len(error), 1)
        self.assertTrue(error[0]["detail"].startswith("jarvis:ollama_unreachable: Your local model server at 192.168.10.249:11434 isn't answering"))
        self.assertEqual(error[0]["kind"], "ollama_unreachable")
        self.assertIn("isn't answering", self._of("thinking")[0]["text"])
        self.assertEqual(self._of("turn_end")[0]["aborted"], False)
        run = self._of("run")[0]
        self.assertEqual((run["status"], run["error_kind"]), ("failed", "ollama_unreachable"))
        self.assertFalse(brain.working)
        await brain.stop()

    async def test_reachable_server_sends_the_line(self) -> None:
        _Client.mode = "talks"
        brain = self._brain()
        await brain.start()
        with mock.patch.object(lean, "check_reachable", return_value=(True, "")):
            await brain.say("hello")
            await asyncio.wait_for(self.done.wait(), 5)
        self.assertEqual(_Client.instances[0].queries, ["hello"])
        self.assertEqual(self._of("error"), [])
        self.assertIsNone(brain._watchdog)  # the stream event disarmed it
        await brain.stop()

    async def test_down_server_hands_the_line_to_the_spare(self) -> None:
        _Client.mode = "talks"
        brain = self._brain(spare=True)
        await brain.start()
        with mock.patch.object(lean, "check_reachable", return_value=(False, "ConnectError: refused")):
            await brain.say("hello")
            await asyncio.wait_for(self.done.wait(), 5)
        self.assertEqual(brain._config.rung, 1)
        self.assertEqual(_Client.instances[-1].queries, ["hello"])
        self.assertEqual(self._of("error"), [])
        self.assertTrue(brain_ladder.cooling("ollama:hunter-fast:latest"))
        await brain.stop()

    async def test_fallback_skips_an_ollama_rung_known_down(self) -> None:
        brain = self._brain(spare=True)
        brain._config.ladder.reverse()  # cloud first, the dead Ollama second
        brain._config.rung = 0
        lean.note_reach(self.URL, False, "ConnectTimeout")
        await brain.start()
        brain._last_query = "hello"
        self.assertFalse(await brain._fall_back("server", "503"))
        await brain.stop()

    async def test_fallback_skips_a_spare_whose_provider_circuit_is_open(self) -> None:
        brain = self._brain(spare=True)
        for _ in range(3):  # three failures in a row: anthropic's circuit opens (its rung is not resting)
            brain_ladder.provider_health.record("anthropic", False, None, "server")
        self.assertFalse(brain_ladder.provider_health.healthy("anthropic"))
        self.assertFalse(brain_ladder.cooling("anthropic:claude-haiku-5-5"))
        await brain.start()
        brain._last_query = "hello"
        self.assertFalse(await brain._fall_back("server", "503"), "no spare left to try")
        self.assertEqual(brain._config.rung, 0)
        self.assertEqual(len(_Client.instances), 1, "no CLI was started on the failing provider")
        await brain.stop()

    async def test_no_output_is_given_up(self) -> None:
        _Client.mode = "stops"
        brain = self._brain()
        await brain.start()
        with mock.patch.object(agent, "NO_OUTPUT_SECS", 0.2), mock.patch.object(lean, "check_reachable", return_value=(True, "")):
            await brain.say("hello")
            await asyncio.wait_for(self.done.wait(), 5)
        self.assertEqual(_Client.instances[0].interrupts, 1)
        error = self._of("error")
        self.assertEqual([e["kind"] for e in error], ["brain_no_answer"])
        self.assertEqual(len(self._of("turn_end")), 1)
        self.assertFalse(self._of("turn_end")[0]["aborted"])  # a failure, not the user's stop
        self.assertEqual(self._of("run")[0]["status"], "failed")
        await brain.stop()

    async def test_no_output_while_a_tool_runs_keeps_waiting(self) -> None:
        _Client.mode = "stops"
        brain = self._brain()
        await brain.start()
        with mock.patch.object(agent, "NO_OUTPUT_SECS", 0.2), mock.patch.object(lean, "check_reachable", return_value=(True, "")):
            await brain.say("hello")
            brain._tools["t1"] = "Deep research"  # a long tool is in flight: the CLI says nothing
            await asyncio.sleep(0.7)
            self.assertEqual(self._of("error"), [])
            self.assertEqual(_Client.instances[0].interrupts, 0)
            self.assertIsNotNone(brain._watchdog)  # re-armed, still watching
            brain._tools.clear()  # the tool is over and the brain still says nothing
            await asyncio.wait_for(self.done.wait(), 5)
        self.assertEqual([e["kind"] for e in self._of("error")], ["brain_no_answer"])
        await brain.stop()

    async def test_interrupt_does_not_wait_forever(self) -> None:
        _Client.mode = "hangs"
        brain = self._brain()
        await brain.start()
        with mock.patch.object(agent, "INTERRUPT_WAIT_SECS", 0.2), mock.patch.object(lean, "check_reachable", return_value=(True, "")):
            await brain.say("hello")
            self.assertTrue(brain.working)
            await asyncio.wait_for(brain.interrupt(), 3)
        self.assertEqual(_Client.instances[0].interrupts, 1)
        _Client.mode = "silent"
        await brain.stop()

    async def test_no_output_and_server_gone_names_the_server(self) -> None:
        _Client.mode = "stops"
        brain = self._brain()
        await brain.start()
        answers = iter([(True, ""), (False, "ConnectTimeout: timed out")])
        with mock.patch.object(agent, "NO_OUTPUT_SECS", 0.2), mock.patch.object(lean, "check_reachable", side_effect=lambda *a, **k: next(answers)):
            await brain.say("hello")
            await asyncio.wait_for(self.done.wait(), 5)
        self.assertEqual([e["kind"] for e in self._of("error")], ["ollama_unreachable"])
        await brain.stop()

    async def test_stuck_cli_is_replaced(self) -> None:
        _Client.mode = "stuck"
        brain = self._brain()
        await brain.start()
        with mock.patch.object(agent, "NO_OUTPUT_SECS", 0.2), mock.patch.object(agent, "GIVE_UP_WAIT_SECS", 0.3), \
                mock.patch.object(lean, "check_reachable", return_value=(True, "")):
            await brain.say("hello")
            await asyncio.wait_for(self.done.wait(), 5)
            await asyncio.wait_for(brain.wait_ready(), 5)
        self.assertTrue(_Client.instances[0].disconnected)
        self.assertEqual(len(_Client.instances), 2)  # a fresh process for the next line
        self.assertIs(brain._client, _Client.instances[1])
        self.assertEqual(len(self._of("turn_end")), 1)
        self.assertFalse(brain.working)
        await brain.stop()

    async def test_api_retry_on_a_dead_server_ends_the_turn(self) -> None:
        _Client.mode = "stops"
        brain = self._brain()
        await brain.start()
        answers = iter([(True, ""), (False, "ConnectError: unreachable")])
        with mock.patch.object(lean, "check_reachable", side_effect=lambda *a, **k: next(answers)):
            await brain.say("hello")
            retry = SystemMessage(subtype="api_retry", data={"attempt": 1, "max_retries": 10, "error_status": None, "error": "unknown"})
            await _Client.instances[0].queue.put(retry)
            await asyncio.wait_for(self.done.wait(), 5)
        self.assertEqual([e["kind"] for e in self._of("error")], ["ollama_unreachable"])
        self.assertFalse(self._of("turn_end")[0]["aborted"])
        await brain.stop()

    async def test_api_retry_with_an_http_status_is_left_to_the_cli(self) -> None:
        brain = self._brain()
        await brain.start()
        brain._working = True
        with mock.patch.object(lean, "check_reachable", side_effect=AssertionError("no check")):
            await brain._on_api_retry({"attempt": 1, "max_retries": 10, "error_status": 503, "error": "server_error"})
        self.assertEqual(self._of("error"), [])
        brain._working = False
        await brain.stop()


if __name__ == "__main__":
    unittest.main()

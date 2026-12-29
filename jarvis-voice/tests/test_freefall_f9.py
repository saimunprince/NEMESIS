"""FREEFALL_AUDIT.md item F9: what a model's name or its server says about it.

  (a) the 0-1000 grid aim for models trained on it (model_traits.points_on_grid, config.screen_pointing);
  (b) a local model its Ollama server reports without "vision" is treated as unable to see (sight.py),
      the user's own mark still winning;
  (c) one more ask when Ollama ends the reply with its own parse error, only before anything ran;
  (d) one more ask without the thinking setting when Gemini refuses it (gemini_relay._open).

No real server, model or network: Ollama answers and Google's replies are fakes.
Run from jarvis-voice/:  python -m unittest tests.test_freefall_f9 -v
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

os.environ.setdefault("JARVIS_VOICE_AGENT_HOME", tempfile.mkdtemp(prefix="jarvis-f9-home-"))

import httpx  # noqa: E402

from jarvis_voice import agent, capabilities, config, lean, model_traits, providers, sight  # noqa: E402
from jarvis_voice import gemini_relay as relay  # noqa: E402
from jarvis_voice.agent import REREAD_NOTE, AgentBrain, AgentConfig, base_env, key_env, ollama_env  # noqa: E402
from claude_agent_sdk import ResultMessage, StreamEvent  # noqa: E402

URL = "http://192.168.10.249:11434"


def _forget_sight() -> None:
    with sight._reported_lock:
        sight._reported.clear()


# ── (a) the grid aim ─────────────────────────────────────────────────────────


class GridNameTests(unittest.TestCase):
    def test_models_trained_on_the_grid(self) -> None:
        for name in (
            "qwen3-vl:8b", "qwen3-vl:4b-instruct", "Qwen3-VL-30B-A3B", "qwen3.5:9b", "holo3:7b", "holo-3.1:latest",
            "hf.co/Hcompany/Holo3-7B-GGUF:Q4_K_M", "huihui_ai/qwen3-vl-abliterated:8b", "gemini-3.5-flash",
        ):
            self.assertTrue(model_traits.points_on_grid(name), name)

    def test_everything_else_stays_in_pixels(self) -> None:
        # Qwen2.5-VL was trained on absolute pixels (freefall's model_space keeps it in pixels too).
        for name in (
            "", None, "hunter:latest", "hunter-fast", "qwen3:4b-instruct", "JOSIEFIED-Qwen3:4b", "qwen2.5vl:7b",
            "qwen2.5-vl:7b", "holo1.5:7b", "llava:13b", "claude-haiku-5-5", "gemma3:12b", "qwen3-vlx:1b",
        ):
            self.assertFalse(model_traits.points_on_grid(name), name)


class PointingTests(unittest.TestCase):
    def _settings(self, provider: str, model: str, *, pointing: str = "auto", aim: str = "claude", mode: str = "custom") -> config.Settings:
        settings = config.Settings()
        settings.mode = mode
        settings.screen_aim = aim
        settings.brain = config.Brain(provider=provider, model=model, url=URL if provider == "ollama" else "")
        settings.screen_limits.pointing = pointing
        return settings

    def test_a_local_grid_model_gets_the_grid(self) -> None:
        self.assertEqual(self._settings("ollama", "qwen3-vl:8b").screen_pointing, "grid")
        self.assertEqual(self._settings("ollama", "holo3:7b").screen_pointing, "grid")

    def test_other_local_models_and_claude_stay_in_pixels(self) -> None:
        self.assertEqual(self._settings("ollama", "hunter:latest").screen_pointing, "claude")
        self.assertEqual(self._settings("ollama", "qwen2.5vl:7b").screen_pointing, "claude")
        self.assertEqual(self._settings("anthropic", "claude-haiku-5-5").screen_pointing, "claude")

    def test_gemini_is_unchanged(self) -> None:
        self.assertEqual(self._settings("gemini", "gemini-3.5-flash").screen_pointing, "grid")

    def test_the_setting_forces_one_way(self) -> None:
        self.assertEqual(self._settings("ollama", "qwen3-vl:8b", pointing="pixels").screen_pointing, "claude")
        self.assertEqual(self._settings("gemini", "gemini-3.5-flash", pointing="pixels").screen_pointing, "claude")
        self.assertEqual(self._settings("ollama", "hunter:latest", pointing="grid").screen_pointing, "grid")

    def test_off_and_uitars_are_never_changed(self) -> None:
        self.assertEqual(self._settings("ollama", "qwen3-vl:8b", aim="off").screen_pointing, "off")
        self.assertEqual(self._settings("ollama", "qwen3-vl:8b", aim="uitars", pointing="grid").screen_pointing, "uitars")

    def test_the_settings_file_says_auto_and_a_bad_value_is_refused(self) -> None:
        self.assertEqual(config._file_settings().screen_limits.pointing, "auto")
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "settings.toml"
            path.write_text('[screen]\npointing = "sideways"\n', encoding="utf-8")
            with mock.patch.object(config, "SETTINGS_FILE", path), self.assertRaises(config.ConfigError):
                config._file_settings()


# ── (b) can the local model see? ─────────────────────────────────────────────


class SightReportTests(unittest.TestCase):
    def setUp(self) -> None:
        _forget_sight()
        lean._cache.clear()
        lean._reach.clear()
        self.addCleanup(_forget_sight)
        self.addCleanup(lean._cache.clear)
        self.addCleanup(lean._reach.clear)

    def test_a_model_reported_without_vision_is_blind(self) -> None:
        self.assertIs(sight.learn(URL, "hunter:latest", ["completion", "tools"]), False)
        self.assertTrue(sight.blind(config.Brain(provider="ollama", model="hunter", url=URL + "/")))

    def test_a_model_reported_with_vision_sees(self) -> None:
        sight.learn(URL, "qwen3-vl:8b", ["completion", "vision", "tools"])
        self.assertFalse(sight.blind(config.Brain(provider="ollama", model="qwen3-vl:8b", url=URL)))

    def test_the_users_mark_wins_both_ways(self) -> None:
        sight.learn(URL, "hunter:latest", ["completion", "tools"])
        sight.learn(URL, "qwen3-vl:8b", ["vision"])
        self.assertFalse(sight.blind(config.Brain(provider="ollama", model="hunter:latest", url=URL, sees_images=True)))
        self.assertTrue(sight.blind(config.Brain(provider="ollama", model="qwen3-vl:8b", url=URL, sees_images=False)))

    def test_nothing_reported_changes_nothing(self) -> None:
        self.assertIsNone(sight.learn(URL, "old:latest", None))
        self.assertFalse(sight.blind(config.Brain(provider="ollama", model="old:latest", url=URL)))
        self.assertFalse(sight.blind(config.Brain(provider="ollama", model="never-asked", url=URL)))

    def test_a_cloud_brain_is_never_judged_by_a_local_report(self) -> None:
        sight.learn(URL, "claude-haiku-5-5", ["completion"])
        self.assertFalse(sight.blind(config.Brain(provider="anthropic", model="claude-haiku-5-5")))

    def test_the_session_probe_reads_it_from_the_same_api_show_answer(self) -> None:
        asked: list[str] = []

        def fake_get(url, body, timeout):
            asked.append(url.rsplit("/", 1)[-1])
            if url.endswith("/api/show"):
                return {"capabilities": ["completion", "tools"], "parameters": "num_ctx 8192"}
            raise httpx.ConnectError("no /api/ps here")

        with mock.patch.object(lean, "_get_json", fake_get):
            lean.probe_context(URL, "hunter:latest")
        self.assertEqual(asked, ["show", "ps"], "no extra request for the sight check")
        self.assertIs(sight.reported(URL, "hunter:latest"), False)

    def test_the_settings_model_list_teaches_it_too(self) -> None:
        tags = {"models": [
            {"name": "hunter:latest", "model": "hunter:latest", "capabilities": ["completion", "tools"], "details": {}},
            {"name": "qwen3-vl:8b", "model": "qwen3-vl:8b", "capabilities": ["completion", "tools", "vision"], "details": {}},
        ]}
        transport = httpx.MockTransport(lambda request: httpx.Response(200, json=tags))
        real = httpx.AsyncClient

        def client(*args, **kwargs):
            kwargs.pop("trust_env", None)
            return real(transport=transport, timeout=kwargs.get("timeout"))

        with mock.patch.object(httpx, "AsyncClient", client):
            listed = asyncio.run(providers._ollama_models(URL))
        self.assertTrue(listed["ok"])
        self.assertIs(sight.reported(URL, "hunter"), False)
        self.assertIs(sight.reported(URL, "qwen3-vl:8b"), True)

    def test_a_blind_local_brain_is_not_told_it_can_see_the_screen(self) -> None:
        payload = {
            "mode": "custom", "voice": "live",
            "brain": {"provider": "ollama", "model": "hunter:latest", "thinking": "low", "url": URL},
            "keys": {"gemini": "AIza-test"}, "screen": {"aim": "claude"},
            "character": {"id": "t", "name": "Jarvis", "prompt": "You are Jarvis.", "voice": "Charon", "gender": "male"},
        }
        config.set_app_config(payload)
        self.addCleanup(config.clear_app_config)
        with mock.patch.object(config, "screen_hands_here", return_value=True):
            settings = config.load_settings()
            seeing = {cap.id: cap for cap in capabilities.describe(settings)}
            sight.learn(URL, "hunter:latest", ["completion", "tools"])
            blind = {cap.id: cap for cap in capabilities.describe(settings)}
        self.assertTrue(seeing["screen"].available)
        self.assertFalse(blind["screen"].available)
        self.assertIn("cannot see pictures", blind["screen"].reason)


# ── (c) Ollama could not read the model's reply ──────────────────────────────


def _result(is_error: bool, errors: list[str] | None = None) -> ResultMessage:
    return ResultMessage(
        subtype="error_during_execution" if is_error else "success", duration_ms=1, duration_api_ms=1,
        is_error=is_error, num_turns=1, session_id="s", terminal_reason="completed", errors=errors,
    )


XML_ERROR = "API Error: 500 {\"type\":\"error\",\"error\":{\"message\":\"XML syntax error on line 3: unexpected EOF\"}}"


class _Client:
    """A ClaudeSDKClient stand-in that answers each query from `script` ("xml" = the parse error)."""

    instances: list["_Client"] = []
    script: list[str] = []

    def __init__(self, options=None) -> None:
        self.queries: list[str] = []
        self.queue: asyncio.Queue = asyncio.Queue()
        _Client.instances.append(self)

    async def connect(self) -> None:
        return None

    async def query(self, text: str) -> None:
        self.queries.append(text)
        kind = _Client.script.pop(0) if _Client.script else "ok"
        if kind == "ok":
            # An answer has words in it (a turn with none is an empty reply, a failure of its own).
            for event in ({"type": "message_start", "message": {}},
                          {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "Half past four."}}):
                await self.queue.put(StreamEvent(uuid="u", session_id="s", event=event))
        await self.queue.put(_result(True, [XML_ERROR if kind == "xml" else "API Error: 400 bad request"]) if kind != "ok" else _result(False))

    async def interrupt(self) -> None:
        return None

    async def disconnect(self) -> None:
        return None

    async def receive_messages(self):
        while True:
            yield await self.queue.get()


class RereadTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        _Client.instances.clear()
        _Client.script = []
        self.home = tempfile.mkdtemp(prefix="jarvis-f9-")
        self.events: list[tuple[str, dict]] = []
        self.done = asyncio.Event()
        for target, name, value in (
            (agent, "ClaudeSDKClient", _Client),
            (agent.usage, "record", lambda *a, **k: None),
            (lean, "check_reachable", lambda *a, **k: (True, "")),
        ):
            patcher = mock.patch.object(target, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    async def _listener(self, event: str, data: dict) -> None:
        self.events.append((event, data))
        if event == "turn_end":
            self.done.set()

    def _brain(self, *, local: bool = True) -> AgentBrain:
        env = {**base_env(self.home), **(ollama_env(URL, "qwen3:4b-instruct") if local else key_env("sk-test"))}
        cfg = AgentConfig(model="qwen3:4b-instruct", system_prompt="test", env=env, cwd=self.home, builtin_tools=[], persist=False)
        return AgentBrain(cfg, listener=self._listener)

    def _errors(self) -> list[dict]:
        return [data for event, data in self.events if event == "error"]

    async def _say(self, brain: AgentBrain, line: str) -> None:
        await brain.start()
        await brain.say(line)
        await asyncio.wait_for(self.done.wait(), 5)

    async def test_the_parse_error_is_asked_once_more_and_the_turn_goes_on(self) -> None:
        _Client.script = ["xml", "ok"]
        brain = self._brain()
        await self._say(brain, "what time is it in Dhaka")
        queries = _Client.instances[0].queries
        self.assertEqual(len(queries), 2)
        self.assertTrue(queries[0].startswith("what time is it in Dhaka"))
        self.assertTrue(queries[1].startswith(queries[0]) and queries[1].endswith(REREAD_NOTE))
        self.assertEqual(self._errors(), [])
        await brain.stop()

    async def test_only_once_per_line(self) -> None:
        _Client.script = ["xml", "xml"]
        brain = self._brain()
        await self._say(brain, "hello")
        self.assertEqual(len(_Client.instances[0].queries), 2)
        self.assertEqual(len(self._errors()), 1)
        await brain.stop()

    async def test_other_errors_are_not_asked_again(self) -> None:
        _Client.script = ["bad"]
        brain = self._brain()
        await self._say(brain, "hello")
        self.assertEqual(len(_Client.instances[0].queries), 1)
        await brain.stop()

    async def test_never_after_a_tool_ran_or_words_were_said_or_off_ollama_or_under_the_emergency_stop(self) -> None:
        brain = self._brain()
        await brain.start()
        brain._last_query = "hello"
        brain._used_tools = True
        self.assertFalse(await brain._reread_once(XML_ERROR))
        brain._used_tools, brain._turn_spoken = False, 12
        self.assertFalse(await brain._reread_once(XML_ERROR))
        brain._turn_spoken = 0
        with mock.patch("jarvis_voice.hands.stop_latched", return_value=True):
            self.assertFalse(await brain._reread_once(XML_ERROR))
        await brain.stop()
        cloud = self._brain(local=False)
        await cloud.start()
        cloud._last_query = "hello"
        self.assertFalse(await cloud._reread_once(XML_ERROR))
        await cloud.stop()

    def test_the_error_words(self) -> None:
        self.assertTrue(model_traits.unreadable_reply(XML_ERROR))
        self.assertTrue(model_traits.unreadable_reply("qwen Tool Call Parsing Failed"))
        self.assertFalse(model_traits.unreadable_reply("API Error: 500 internal server error"))
        self.assertFalse(model_traits.unreadable_reply(None))


# ── (d) Gemini refuses the thinking setting ──────────────────────────────────


class ThinkingRetryTests(unittest.IsolatedAsyncioTestCase):
    MODEL = "gemini-f9-test"  # not a sibling: no saved rests are read

    def setUp(self) -> None:
        relay._no_thinking.clear()
        self.addCleanup(relay._no_thinking.clear)
        self.bodies: list[dict] = []

    async def _open(self, answers: list[tuple[int, str]]) -> httpx.Response | relay.RelayError:
        def handler(request: httpx.Request) -> httpx.Response:
            self.bodies.append(json.loads(request.content))
            status, message = answers.pop(0)
            if status == 200:
                return httpx.Response(200, text="data: {}\n\n")
            return httpx.Response(status, json={"error": {"code": status, "status": "INVALID_ARGUMENT", "message": message}})

        client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        payload = {"contents": [], "generationConfig": {"maxOutputTokens": 512, "thinkingConfig": {"thinkingLevel": "low"}}}
        route = relay.Route(key="AIza-test", model=self.MODEL, thinking="low")
        try:
            with mock.patch.object(relay, "_http", lambda: client):
                try:
                    response = await relay._open(route, payload)
                    await response.aclose()
                    return response
                except relay.RelayError as error:
                    return error
        finally:
            self.assertIn("thinkingConfig", payload["generationConfig"], "the caller's payload is never changed")
            await client.aclose()

    async def test_a_refused_thinking_setting_is_dropped_once_and_remembered(self) -> None:
        result = await self._open([(400, "Thinking level is not supported for this model."), (200, "")])
        self.assertIsInstance(result, httpx.Response)
        self.assertIn("thinkingConfig", self.bodies[0]["generationConfig"])
        self.assertNotIn("thinkingConfig", self.bodies[1]["generationConfig"])
        self.assertIn(self.MODEL, relay._no_thinking)
        await self._open([(200, "")])
        self.assertNotIn("thinkingConfig", self.bodies[2]["generationConfig"], "the next request leaves it out at once")

    async def test_only_one_more_ask_and_nothing_remembered_when_that_fails_too(self) -> None:
        result = await self._open([(400, "thinking_config is invalid"), (400, "Invalid argument: contents")])
        self.assertIsInstance(result, relay.RelayError)
        self.assertEqual(len(self.bodies), 2)
        self.assertNotIn(self.MODEL, relay._no_thinking)

    async def test_another_400_is_not_asked_again(self) -> None:
        result = await self._open([(400, "Request contains an invalid argument.")])
        self.assertIsInstance(result, relay.RelayError)
        self.assertEqual(len(self.bodies), 1)

    def test_the_error_words(self) -> None:
        self.assertTrue(model_traits.thinking_refused(400, "Thinking is not enabled for models/x"))
        self.assertFalse(model_traits.thinking_refused(429, "thinking"))
        self.assertFalse(model_traits.thinking_refused(400, "API key not valid"))
        self.assertFalse(model_traits.thinking_refused(None, "thinking"))


if __name__ == "__main__":
    unittest.main()

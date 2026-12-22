"""Ollama brain + cross-provider fallback ladder (roadmap W1).

Run from jarvis-voice/ with the engine's venv:

    python -m unittest tests.test_ollama_provider -v

A fake local HTTP server stands in for Ollama (GET /api/tags, POST /v1/messages in
the Anthropic format). The end-to-end ladder tests start the real Claude Code CLI
(the SDK's bundled one) against it. The live tests run only when JARVIS_OLLAMA_URL names
a server (for example http://192.168.1.5:11434) and it answers; with the variable unset
no test touches the network beyond 127.0.0.1.
"""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import socket
import sys
import tempfile
import threading
import unittest
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from jarvis_voice import hostos
from jarvis_voice import brain_ladder, config, providers  # noqa: E402
from jarvis_voice.config import ConfigError, ollama_url  # noqa: E402

LIVE_URL = os.environ.get("JARVIS_OLLAMA_URL", "").strip().rstrip("/")
LIVE_MODEL = os.environ.get("JARVIS_OLLAMA_MODEL", "hunter-fast:latest")
FAKE_REPLY = "Paris is the capital of France."

TAGS = {
    "models": [
        {"name": "tiny:latest", "model": "tiny:latest", "details": {"parameter_size": "4.0B"}, "capabilities": ["tools", "completion"]},
        {"name": "chat-only:1b", "model": "chat-only:1b", "details": {"parameter_size": "1B"}, "capabilities": ["completion"]},
        {"name": "nomic-embed:latest", "model": "nomic-embed:latest", "details": {}, "capabilities": ["embedding"]},
        {"name": "old-server-model", "model": "old-server-model", "details": {}},
    ]
}


class FakeOllama:
    """A tiny Ollama look-alike. `mode`: "ok" | "429" | "500"."""

    def __init__(self, mode: str = "ok") -> None:
        self.mode = mode
        self.requests: list[tuple[str, str, str]] = []  # (method, path, model)
        fake = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *_args) -> None:  # quiet
                pass

            def _send(self, status: int, body: bytes, content_type: str, extra: dict[str, str] | None = None) -> None:
                self.send_response(status)
                self.send_header("content-type", content_type)
                self.send_header("content-length", str(len(body)))
                for name, value in (extra or {}).items():
                    self.send_header(name, value)
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self) -> None:
                fake.requests.append(("GET", self.path, ""))
                if self.path == "/api/tags":
                    self._send(200, json.dumps(TAGS).encode(), "application/json")
                else:
                    self._send(404, b"{}", "application/json")

            def do_HEAD(self) -> None:
                self._send(200, b"", "text/plain")

            def do_POST(self) -> None:
                length = int(self.headers.get("content-length") or 0)
                raw = self.rfile.read(length) if length else b"{}"
                try:
                    body = json.loads(raw or b"{}")
                except ValueError:
                    body = {}
                path = self.path.split("?", 1)[0]
                fake.requests.append(("POST", path, str(body.get("model") or "")))
                if path.endswith("/count_tokens"):
                    self._send(200, b'{"input_tokens": 10}', "application/json")
                    return
                if not path.endswith("/v1/messages"):
                    self._send(404, b"{}", "application/json")
                    return
                if fake.mode == "429":
                    error = {"type": "error", "error": {"type": "rate_limit_error", "message": "quota exceeded"}}
                    self._send(429, json.dumps(error).encode(), "application/json", {"retry-after": "0"})
                    return
                if fake.mode == "500":
                    error = {"type": "error", "error": {"type": "api_error", "message": "internal error"}}
                    self._send(500, json.dumps(error).encode(), "application/json")
                    return
                model = str(body.get("model") or "fake")
                if body.get("stream"):
                    self._send(200, _sse(model, FAKE_REPLY), "text/event-stream", {"cache-control": "no-cache"})
                else:
                    message = {
                        "id": "msg_fake", "type": "message", "role": "assistant", "model": model,
                        "content": [{"type": "text", "text": FAKE_REPLY}], "stop_reason": "end_turn", "stop_sequence": None,
                        "usage": {"input_tokens": 10, "output_tokens": 7},
                    }
                    self._send(200, json.dumps(message).encode(), "application/json")

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.server.server_address[1]}"

    def message_posts(self) -> int:
        return sum(1 for method, path, _model in self.requests if method == "POST" and path.endswith("/v1/messages"))

    def __enter__(self) -> "FakeOllama":
        self.thread.start()
        return self

    def __exit__(self, *_exc) -> None:
        self.server.shutdown()
        self.server.server_close()


def _sse(model: str, text: str) -> bytes:
    events = [
        ("message_start", {"type": "message_start", "message": {
            "id": "msg_fake", "type": "message", "role": "assistant", "model": model, "content": [],
            "stop_reason": None, "stop_sequence": None, "usage": {"input_tokens": 10, "output_tokens": 1}}}),
        ("content_block_start", {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}),
        ("content_block_delta", {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": text}}),
        ("content_block_stop", {"type": "content_block_stop", "index": 0}),
        ("message_delta", {"type": "message_delta", "delta": {"stop_reason": "end_turn", "stop_sequence": None}, "usage": {"output_tokens": 7}}),
        ("message_stop", {"type": "message_stop"}),
    ]
    return "".join(f"event: {name}\ndata: {json.dumps(data)}\n\n" for name, data in events).encode()


def _closed_port_url() -> str:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    return f"http://127.0.0.1:{port}"


def _live_up() -> bool:
    if not LIVE_URL:
        return False
    try:
        with urllib.request.urlopen(f"{LIVE_URL}/api/tags", timeout=3) as response:
            return response.status == 200
    except Exception:  # noqa: BLE001
        return False


def _payload(brain: dict, fallback: list | None = None, keys: dict | None = None) -> dict:
    payload = {
        "mode": "custom",
        "voice": "live",
        "keys": {"gemini": "g-test", **(keys or {})},
        "brain": brain,
        "character": {"id": "jarvis", "name": "Jarvis", "gender": "male", "prompt": "You are Jarvis."},
    }
    if fallback is not None:
        payload["fallback"] = fallback
    return payload


def _settings(payload: dict) -> config.Settings:
    return config._with_app_config(config._file_settings(), config.parse_app_config(payload))


# ── URL, env, config ─────────────────────────────────────────────────────────


class OllamaUrlTest(unittest.TestCase):
    def test_accepts_plain_server_addresses(self) -> None:
        self.assertEqual(ollama_url("http://192.168.10.249:11434/"), "http://192.168.10.249:11434")
        self.assertEqual(ollama_url(" https://ollama.lan "), "https://ollama.lan")
        self.assertEqual(ollama_url("http://host:11434/v1"), "http://host:11434")  # SDK adds /v1 itself
        self.assertEqual(ollama_url(""), "")

    def test_rejects_credentials_schemes_and_junk(self) -> None:
        for bad in ("http://user:pass@host:11434", "http://token@host", "ftp://host", "host:11434", "http://host:99999", "http://host/?a=1", "http://"):
            with self.subTest(url=bad), self.assertRaises(ConfigError) as caught:
                ollama_url(bad)
            self.assertEqual(caught.exception.code, "ollama_bad_url")


class OllamaEnvTest(unittest.TestCase):
    def test_env_points_the_sdk_at_ollama_without_a_real_key(self) -> None:
        from jarvis_voice.agent import ollama_env

        env = ollama_env("http://192.168.10.249:11434", "hunter-fast:latest")
        self.assertEqual(env["ANTHROPIC_BASE_URL"], "http://192.168.10.249:11434")
        self.assertTrue(env["ANTHROPIC_AUTH_TOKEN"])  # the CLI needs a non-empty token
        self.assertEqual(env["ANTHROPIC_API_KEY"], "")
        self.assertEqual(env["ANTHROPIC_DEFAULT_HAIKU_MODEL"], "hunter-fast:latest")
        self.assertIn("192.168.10.249", env["NO_PROXY"])


class OllamaConfigTest(unittest.TestCase):
    def test_ollama_brain_is_an_agent_brain(self) -> None:
        settings = _settings(_payload({"provider": "ollama", "model": "hunter-fast:latest", "url": "http://192.168.10.249:11434/"}))
        self.assertEqual(settings.brain.url, "http://192.168.10.249:11434")
        self.assertTrue(settings.uses_agent)
        self.assertEqual(config.missing_keys(settings), [])
        self.assertEqual(config.work_missing(settings), "")

    def test_missing_url_is_reported_like_a_missing_key(self) -> None:
        settings = _settings(_payload({"provider": "ollama", "model": "qwen3:8b"}))
        self.assertEqual(config.missing_keys(settings), ["ollama"])
        self.assertEqual(config.work_missing(settings), "ollama_key_missing")

    def test_bad_url_is_refused(self) -> None:
        with self.assertRaises(ConfigError) as caught:
            config.parse_app_config(_payload({"provider": "ollama", "model": "qwen3:8b", "url": "http://a:b@host"}))
        self.assertEqual(caught.exception.code, "ollama_bad_url")

    def test_fallback_ladder_keeps_only_runnable_rungs(self) -> None:
        settings = _settings(_payload(
            {"provider": "anthropic", "model": "claude-haiku-5-5"},
            fallback=[
                {"provider": "ollama", "model": "hunter-fast:latest", "url": "http://192.168.10.249:11434"},
                {"provider": "groq", "model": "llama-3.3-70b-versatile"},             # cannot drive the agent
                {"provider": "openrouter", "model": "anthropic/claude-haiku-5.5"},     # no key
                {"provider": "ollama", "model": "qwen3:8b", "url": "http://x:y@host"},  # bad URL
                {"provider": "anthropic", "model": "claude-haiku-5-5"},                # the main brain again
                "junk",
            ],
            keys={"anthropic": "sk-test"},
        ))
        self.assertEqual([(b.provider, b.model) for b in settings.fallback], [("ollama", "hunter-fast:latest")])

    def test_agent_ladder_builds_rungs_with_fast_fail(self) -> None:
        from jarvis_voice.pipeline import LOCAL_BUILTIN_TOOLS, agent_ladder

        settings = _settings(_payload(
            {"provider": "anthropic", "model": "claude-haiku-5-5"},
            fallback=[{"provider": "ollama", "model": "hunter-fast:latest", "url": "http://192.168.10.249:11434"}],
            keys={"anthropic": "sk-test"},
        ))
        with tempfile.TemporaryDirectory() as home:
            rungs = agent_ladder(settings, home)
        self.assertEqual([r.label for r in rungs], ["anthropic:claude-haiku-5-5", "ollama:hunter-fast:latest"])
        self.assertEqual(rungs[0].env["ANTHROPIC_API_KEY"], "sk-test")
        self.assertEqual(rungs[0].env["CLAUDE_CODE_MAX_RETRIES"], brain_ladder.FAST_FAIL_RETRIES)
        self.assertNotIn("CLAUDE_CODE_MAX_RETRIES", rungs[1].env)  # the last rung keeps the CLI's own retries
        self.assertEqual(rungs[1].env["ANTHROPIC_BASE_URL"], "http://192.168.10.249:11434")
        self.assertNotIn("sk-test", json.dumps(rungs[1].env))  # a cloud key never goes to the LAN box
        self.assertIn(hostos.SHELL_TOOL, LOCAL_BUILTIN_TOOLS)

    def test_no_fallback_means_no_ladder(self) -> None:
        from jarvis_voice.pipeline import agent_ladder

        settings = _settings(_payload({"provider": "ollama", "model": "qwen3:8b", "url": "http://h:11434"}))
        self.assertEqual(agent_ladder(settings, tempfile.gettempdir()), [])


# ── The ladder's rules ───────────────────────────────────────────────────────


class LadderRulesTest(unittest.TestCase):
    def setUp(self) -> None:
        brain_ladder.reset()

    def test_classify(self) -> None:
        self.assertEqual(brain_ladder.classify("rate_limit"), "quota")
        self.assertEqual(brain_ladder.classify("billing_error"), "quota")
        self.assertEqual(brain_ladder.classify(None, 429), "quota")
        self.assertEqual(brain_ladder.classify("unknown", None, "API Error: 429 RESOURCE_EXHAUSTED quota"), "quota")
        self.assertEqual(brain_ladder.classify("server_error"), "server")
        self.assertEqual(brain_ladder.classify(None, 503), "server")
        self.assertEqual(brain_ladder.classify("unknown", None, "API Error: Connection error."), "unreachable")
        self.assertEqual(brain_ladder.classify("unknown", None, "connect ECONNREFUSED 127.0.0.1:1"), "unreachable")
        self.assertEqual(brain_ladder.classify("unknown", None, "Request timed out."), "unreachable")
        self.assertEqual(brain_ladder.classify("authentication_failed", None, "429"), "")  # a setting to fix
        self.assertEqual(brain_ladder.classify(None, 401), "")
        self.assertEqual(brain_ladder.classify("unknown", None, "something odd"), "")

    def test_cooldowns(self) -> None:
        rungs = [brain_ladder.Rung("a:1", "1"), brain_ladder.Rung("b:2", "2"), brain_ladder.Rung("c:3", "3")]
        self.assertEqual(brain_ladder.cool("a:1", "quota", now=100.0), brain_ladder.QUOTA_COOLDOWN_SECS)
        self.assertEqual(brain_ladder.cool("b:2", "unreachable", now=100.0), brain_ladder.UNREACHABLE_COOLDOWN_SECS)
        self.assertEqual(brain_ladder.first_ready(rungs, now=110.0), 2)
        self.assertEqual(brain_ladder.next_rung(rungs, {0}, now=110.0), 2)
        self.assertEqual(brain_ladder.first_ready(rungs, now=131.0), 1)  # unreachable rested 30 s
        self.assertEqual(brain_ladder.first_ready(rungs, now=399.0), 1)
        self.assertEqual(brain_ladder.first_ready(rungs, now=401.0), 0)  # quota rested 5 min
        self.assertIsNone(brain_ladder.next_rung(rungs, {0, 1, 2}, now=500.0))
        self.assertEqual(brain_ladder.cool("c:3", "", now=0.0), 0)

    def test_next_rung_skips_a_provider_whose_circuit_is_open(self) -> None:
        from jarvis_voice import provider_health

        rungs = [brain_ladder.Rung("a:1", "1"), brain_ladder.Rung("b:2", "2"), brain_ladder.Rung("b:3", "3"), brain_ladder.Rung("c:4", "4")]
        health = provider_health.ProviderHealth()
        for _ in range(provider_health.FAIL_THRESHOLD):
            health.record("b", False, None, "server")
        self.assertEqual(brain_ladder.next_rung(rungs, {0}, now=0.0, health=health), 3, "both b rungs skipped, not only on cooldown")
        self.assertIsNone(brain_ladder.next_rung(rungs, {0, 3}, now=0.0, health=health))
        self.assertEqual(brain_ladder.next_rung(rungs, {0}, now=0.0, health=provider_health.ProviderHealth()), 1, "healthy: the order stays")
        # The engine's own health is the default.
        try:
            for _ in range(provider_health.FAIL_THRESHOLD):
                provider_health.record("b", False, None, "server")
            self.assertEqual(brain_ladder.next_rung(rungs, {0}, now=0.0), 3)
        finally:
            provider_health.reset()


# ── Provider check (Settings "Check" + model list) ──────────────────────────


class ProviderCheckTest(unittest.IsolatedAsyncioTestCase):
    async def test_lists_tool_capable_models_from_api_tags(self) -> None:
        with FakeOllama() as fake:
            result = await providers.list_models("ollama", "", fake.url + "/")
        self.assertTrue(result["ok"], result)
        self.assertEqual([m["id"] for m in result["models"]], ["old-server-model", "tiny:latest"])
        self.assertEqual(result["models"][1]["note"], "4.0B local")
        self.assertIn(("GET", "/api/tags", ""), fake.requests)

    async def test_models_that_is_not_a_list_is_a_plain_failure(self) -> None:
        for odd in (5, True, {"a": 1}, "tiny:latest"):
            with mock.patch.dict(TAGS, {"models": odd}), FakeOllama() as fake:
                result = await providers.list_models("ollama", "", fake.url)
            self.assertEqual((result["ok"], result["code"]), (False, "ollama_failed"), odd)
        with mock.patch.dict(TAGS, {"models": None}), FakeOllama() as fake:
            result = await providers.list_models("ollama", "", fake.url)
        self.assertEqual((result["ok"], result["models"]), (True, []))

    async def test_gemini_check_has_a_network_timeout(self) -> None:
        with mock.patch.object(providers.genai, "Client") as client:
            result = await providers._gemini_models("AIza-test")
        self.assertFalse(result["ok"])  # the stand-in client cannot list anything
        options = client.call_args.kwargs["http_options"]
        self.assertEqual(options.timeout, int(providers.TIMEOUT_SECS * 1000))
        self.assertEqual(options.timeout, 15_000)

    def test_gemini_speech_clients_have_a_network_timeout(self) -> None:
        from jarvis_voice import tts_gemini

        lanes = tts_gemini.SpeechLanes(keys=[("key", "AIza-test")], models=["gemini-tts"])
        self.assertEqual(lanes.primary.client._api_client._http_options.timeout, int(tts_gemini.SPEECH_TIMEOUT_SECS * 1000))
        live = tts_gemini.LiveSpeech(api_key="AIza-test", model="gemini-live", voice="Kore")
        self.assertEqual(live._client._api_client._http_options.timeout, int(tts_gemini.LIVE_CONNECT_TIMEOUT_SECS * 1000))

    async def test_url_in_key_field_still_works(self) -> None:
        with FakeOllama() as fake:
            result = await providers.list_models("ollama", fake.url)
        self.assertTrue(result["ok"], result)

    async def test_unreachable_and_bad_urls(self) -> None:
        result = await providers.list_models("ollama", "", _closed_port_url())
        self.assertEqual(result["code"], "network")
        self.assertEqual((await providers.list_models("ollama", "", ""))["code"], "ollama_url_missing")
        self.assertEqual((await providers.list_models("ollama", "", "http://u:p@h"))["code"], "ollama_bad_url")


# ── End to end: the real Claude Code CLI on the ladder ──────────────────────


def _cli_available() -> bool:
    try:
        import claude_agent_sdk

        return (Path(claude_agent_sdk.__file__).parent / "_bundled").exists() or bool(shutil.which("claude"))
    except ImportError:
        return False


@unittest.skipUnless(_cli_available(), "Claude Agent SDK / CLI not installed")
class LadderEndToEndTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        brain_ladder.reset()
        self.home = tempfile.mkdtemp(prefix="jarvis-w1-")

    async def asyncTearDown(self) -> None:
        shutil.rmtree(self.home, ignore_errors=True)

    async def _turn(self, urls: list[str], *, fast_last: bool = False) -> tuple[list[tuple[str, dict]], object]:
        from jarvis_voice.agent import AgentBrain, AgentConfig, base_env, ollama_env

        rungs = []
        for index, url in enumerate(urls):
            model = f"rung{index}:latest"
            env = {**base_env(self.home), **ollama_env(url, model)}
            if index < len(urls) - 1 or fast_last:
                env["CLAUDE_CODE_MAX_RETRIES"] = brain_ladder.FAST_FAIL_RETRIES
            rungs.append(brain_ladder.Rung(label=brain_ladder.rung_label("ollama", model), model=model, env=env))
        events: list[tuple[str, dict]] = []
        done = asyncio.Event()

        async def listener(event: str, data: dict) -> None:
            events.append((event, data))
            if event == "turn_end" or (event == "error" and data.get("fatal")):
                done.set()

        agent_config = AgentConfig(
            model=rungs[0].model, system_prompt="You are a test assistant. Answer in one sentence.", env=rungs[0].env,
            cwd=self.home, builtin_tools=[], max_turns=2, persist=False, ladder=rungs, rung=0,
        )
        brain = AgentBrain(agent_config, listener=listener)
        await brain.start()
        try:
            await brain.say("What is the capital of France?")
            await asyncio.wait_for(done.wait(), timeout=180)
        finally:
            await brain.stop()
        return events, agent_config

    def _spoken(self, events: list[tuple[str, dict]]) -> str:
        return "".join(str(data.get("text") or "") for event, data in events if event == "text")

    async def test_quota_on_main_brain_falls_back(self) -> None:
        with FakeOllama("429") as dead, FakeOllama("ok") as spare:
            events, agent_config = await self._turn([dead.url, spare.url])
        self.assertIn("Paris", self._spoken(events), events)
        self.assertFalse([d for e, d in events if e == "error"], events)
        self.assertEqual(agent_config.rung, 1)
        self.assertGreaterEqual(dead.message_posts(), 1)
        self.assertGreaterEqual(spare.message_posts(), 1)
        self.assertTrue(brain_ladder.cooling("ollama:rung0:latest"))

    async def test_unreachable_main_brain_falls_back(self) -> None:
        with FakeOllama("ok") as spare:
            events, agent_config = await self._turn([_closed_port_url(), spare.url])
        self.assertIn("Paris", self._spoken(events), events)
        self.assertEqual(agent_config.rung, 1)

    async def test_no_ladder_reports_the_error(self) -> None:
        with FakeOllama("500") as dead:
            dead_url = dead.url
            # fast_last: the CLI's own ~10 retries with backoff on a 500 would take minutes.
            events, _config = await self._turn([dead_url], fast_last=True)
        self.assertEqual(self._spoken(events), "")
        self.assertTrue([d for e, d in events if e == "error"], events)


# ── Live: the owner's own Ollama ─────────────────────────────────────────────


@unittest.skipUnless(_live_up(), "set JARVIS_OLLAMA_URL to a reachable Ollama server to run the live tests")
class LiveOllamaTest(unittest.IsolatedAsyncioTestCase):
    async def test_live_model_list(self) -> None:
        result = await providers.list_models("ollama", "", LIVE_URL)
        self.assertTrue(result["ok"], result)
        self.assertIn(LIVE_MODEL, [m["id"] for m in result["models"]])

    @unittest.skipUnless(_cli_available(), "Claude Agent SDK / CLI not installed")
    async def test_live_agent_turn(self) -> None:
        from jarvis_voice.agent import AgentBrain, AgentConfig, base_env, ollama_env

        home = tempfile.mkdtemp(prefix="jarvis-w1-live-")
        events: list[tuple[str, dict]] = []
        done = asyncio.Event()

        async def listener(event: str, data: dict) -> None:
            events.append((event, data))
            if event == "turn_end" or (event == "error" and data.get("fatal")):
                done.set()

        agent_config = AgentConfig(
            model=LIVE_MODEL, system_prompt="You are Jarvis, a voice assistant. Answer in one short sentence.",
            env={**base_env(home), **ollama_env(LIVE_URL, LIVE_MODEL)}, cwd=home, builtin_tools=[], max_turns=2, persist=False,
        )
        brain = AgentBrain(agent_config, listener=listener)
        try:
            await brain.start()
            await brain.say("What is the capital of France?")
            await asyncio.wait_for(done.wait(), timeout=240)
        finally:
            await brain.stop()
            shutil.rmtree(home, ignore_errors=True)
        spoken = "".join(str(d.get("text") or "") for e, d in events if e == "text")
        self.assertIn("paris", spoken.lower(), events)


if __name__ == "__main__":
    unittest.main()

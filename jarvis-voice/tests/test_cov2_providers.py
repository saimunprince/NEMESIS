"""Settings "Check" (jarvis_voice/providers.py): does this key work, and which models are on it.

No network: the real anthropic / openai libraries and httpx run against an in-memory HTTP
transport, so their own error mapping (401 -> AuthenticationError ...) is the real one. Google's
client is replaced at `genai.Client` (it builds its own transport).
"""

from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import anthropic  # noqa: E402
import httpx  # noqa: E402
import httpx2  # noqa: E402  (what the anthropic and openai SDKs use)
import openai  # noqa: E402
from google.genai import errors as genai_errors  # noqa: E402

from jarvis_voice import model_catalog, providers  # noqa: E402
from jarvis_voice.config import Ears, Voice  # noqa: E402

REAL_HTTPX_CLIENT = httpx.AsyncClient


class Wire:
    """An HTTP server in memory: records requests, answers from `routes` ({path ending: reply}).

    `lib` is the HTTP library of the client under test: httpx2 for the anthropic / openai
    SDKs, httpx for the module's own Ollama request.
    """

    def __init__(self, routes: dict | None = None, error: str = "", lib=httpx2) -> None:
        self.routes = routes or {}
        self.error = error
        self.lib = lib
        self.requests: list = []

    def __call__(self, request):
        self.requests.append(request)
        if self.error:
            raise self.lib.ConnectError(self.error)
        for ending, reply in self.routes.items():
            if request.url.path.endswith(ending):
                status, body = reply
                if isinstance(body, (dict, list)):
                    return self.lib.Response(status, json=body)
                return self.lib.Response(status, text=body)
        return self.lib.Response(404, json={"error": {"message": "no such route"}})

    @property
    def paths(self) -> list[str]:
        return [request.url.path for request in self.requests]


class WireCase(unittest.IsolatedAsyncioTestCase):
    wire: Wire

    def setUp(self) -> None:
        self.wire = Wire()
        real_anthropic, real_openai = anthropic.AsyncAnthropic, openai.AsyncOpenAI
        case = self

        def sdk_http() -> httpx2.AsyncClient:
            return httpx2.AsyncClient(transport=httpx2.MockTransport(case.wire))

        class Wired(REAL_HTTPX_CLIENT):
            def __init__(self, **kwargs) -> None:
                kwargs.pop("transport", None)
                super().__init__(transport=httpx.MockTransport(case.wire), **kwargs)

        for patch in (
            mock.patch.object(anthropic, "AsyncAnthropic", lambda **kw: real_anthropic(http_client=sdk_http(), **kw)),
            mock.patch.object(openai, "AsyncOpenAI", lambda **kw: real_openai(http_client=sdk_http(), **kw)),
            mock.patch.object(httpx, "AsyncClient", Wired),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    def on_the_wire(self, wire: Wire) -> None:
        """Every client the module builds from now on talks to `wire`."""
        self.wire = wire

    def httpx_on_the_wire(self, wire: Wire) -> None:
        wire.lib = httpx
        self.wire = wire


def anthropic_page(*models: tuple[str, str]) -> dict:
    data = [{"id": mid, "display_name": label, "type": "model", "created_at": "2026-01-01T00:00:00Z"} for mid, label in models]
    return {"data": data, "has_more": False, "first_id": data[0]["id"] if data else None, "last_id": data[-1]["id"] if data else None}


def openai_page(*ids: str, **extra: dict) -> dict:
    return {"object": "list", "data": [{"id": mid, "object": "model", "created": 1, "owned_by": "x", **extra.get(mid, {})} for mid in ids]}


ERROR_BODY = {"error": {"type": "error", "message": "the provider's own words"}}


# ── The front door ───────────────────────────────────────────────────────────


class ListModelsTest(WireCase):
    async def test_no_key_is_reported_without_asking_anyone(self) -> None:
        wire = Wire()
        self.on_the_wire(wire)
        for provider in ("anthropic", "gemini", "groq", "openrouter"):
            self.assertEqual(await providers.list_models(provider, ""), {"ok": False, "code": f"{provider}_key_missing", "message": ""})
        self.assertEqual(wire.requests, [])

    async def test_an_unknown_provider(self) -> None:
        wire = Wire()
        self.on_the_wire(wire)
        result = await providers.list_models("openai", "sk-test")
        self.assertEqual((result["ok"], result["code"]), (False, "bad_provider"))
        self.assertEqual(wire.requests, [])

    async def test_a_good_list_refreshes_the_model_catalogue_when_it_is_on(self) -> None:
        self.on_the_wire(Wire({"/v1/models": (200, anthropic_page(("claude-sonnet-5-5", "Claude Sonnet 5.5"), ("claude-haiku-5-5", "Claude Haiku 5.5")))}))
        with tempfile.TemporaryDirectory() as folder, mock.patch.dict(os.environ, {"JARVIS_DATA_DIR": folder}), mock.patch("jarvis_voice.host.emit"):
            model_catalog._reset_for_tests()
            self.addCleanup(model_catalog._reset_for_tests)
            # Off (tests, tools): nothing is cached.
            self.assertTrue((await providers.list_models("anthropic", "sk-ant-test"))["ok"])
            self.assertIsNone(model_catalog.cached_models("anthropic"))
            model_catalog.start()
            self.assertTrue((await providers.list_models("anthropic", "sk-ant-test"))["ok"])
            self.assertEqual(sorted(model_catalog.cached_models("anthropic")), ["claude-haiku-5-5", "claude-sonnet-5-5"])

    async def test_a_refused_key_does_not_touch_the_catalogue(self) -> None:
        self.on_the_wire(Wire({"/v1/models": (401, ERROR_BODY)}))
        with tempfile.TemporaryDirectory() as folder, mock.patch.dict(os.environ, {"JARVIS_DATA_DIR": folder}), mock.patch("jarvis_voice.host.emit"):
            model_catalog._reset_for_tests()
            self.addCleanup(model_catalog._reset_for_tests)
            model_catalog.start()
            self.assertFalse((await providers.list_models("anthropic", "sk-ant-bad"))["ok"])
            self.assertIsNone(model_catalog.cached_models("anthropic"))


# ── Anthropic ────────────────────────────────────────────────────────────────


class AnthropicTest(WireCase):
    async def test_models_are_listed_with_the_featured_ones_first(self) -> None:
        wire = Wire({"/v1/models": (200, anthropic_page(
            ("claude-old-3", "Claude Old 3"), ("claude-opus-5-5", "Claude Opus 5.5"), ("claude-haiku-5-5", "Claude Haiku 5.5"),
            ("claude-sonnet-5-5", "Claude Sonnet 5.5"), ("claude-nameless", ""),
        ))})
        self.on_the_wire(wire)
        result = await providers.list_models("anthropic", "sk-ant-test")
        self.assertTrue(result["ok"])
        self.assertEqual([m["id"] for m in result["models"]], ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5", "claude-old-3", "claude-nameless"])
        by_id = {m["id"]: m for m in result["models"]}
        self.assertEqual(by_id["claude-haiku-5-5"]["label"], "Claude Haiku 5.5")
        self.assertTrue(all(by_id[mid]["note"] for mid in ("claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5")))
        self.assertEqual(by_id["claude-old-3"]["note"], "")
        # A model without a display name is shown by its id.
        self.assertEqual(by_id["claude-nameless"]["label"], "claude-nameless")
        # One request, with the user's key, and no retries.
        self.assertEqual(len(wire.requests), 1)
        self.assertEqual(wire.requests[0].headers["x-api-key"], "sk-ant-test")
        self.assertEqual(wire.requests[0].url.params["limit"], "100")

    async def test_failures_become_codes(self) -> None:
        for status, code in ((401, "anthropic_key_invalid"), (403, "anthropic_key_invalid"), (429, "anthropic_rate_limit"), (500, "anthropic_failed"), (400, "anthropic_failed")):
            wire = Wire({"/v1/models": (status, ERROR_BODY)})
            self.on_the_wire(wire)
            result = await providers.list_models("anthropic", "sk-ant-test")
            self.assertEqual((result["ok"], result["code"]), (False, code), status)
            self.assertLessEqual(len(result["message"]), 240)
            self.assertEqual(len(wire.requests), 1, "a check never retries")

    async def test_no_connection_is_a_network_failure(self) -> None:
        self.on_the_wire(Wire(error="no route to host"))
        result = await providers.list_models("anthropic", "sk-ant-test")
        self.assertEqual((result["ok"], result["code"]), (False, "network"))


# ── Groq ─────────────────────────────────────────────────────────────────────


class GroqTest(WireCase):
    async def test_only_chat_models_are_listed(self) -> None:
        wire = Wire({"/models": (200, openai_page(
            "whisper-large-v3", "zeta/chat-1", "llama-3.3-70b-versatile", "playai-tts", "meta-llama/llama-guard-4-12b",
            "openai/gpt-oss-120b", "groq/compound", "canopylabs/orpheus-v1-english", "alpha/chat-2", "nomic-embed-text", "openai/gpt-oss-safeguard-20b",
        ))})
        self.on_the_wire(wire)
        result = await providers.list_models("groq", "gsk-test")
        self.assertTrue(result["ok"])
        self.assertEqual([m["id"] for m in result["models"]], ["openai/gpt-oss-120b", "llama-3.3-70b-versatile", "alpha/chat-2", "zeta/chat-1"])
        self.assertTrue(all(m["label"] == m["id"] for m in result["models"]))
        self.assertTrue(result["models"][0]["note"])
        self.assertEqual(result["models"][-1]["note"], "")
        self.assertEqual(str(wire.requests[0].url), providers.GROQ_BASE_URL + "/models")
        self.assertEqual(wire.requests[0].headers["authorization"], "Bearer gsk-test")

    async def test_failures_become_codes(self) -> None:
        for status, code in ((401, "groq_key_invalid"), (403, "groq_key_invalid"), (429, "groq_rate_limit"), (503, "groq_failed")):
            wire = Wire({"/models": (status, ERROR_BODY)})
            self.on_the_wire(wire)
            result = await providers.list_models("groq", "gsk-test")
            self.assertEqual((result["ok"], result["code"]), (False, code), status)
            self.assertEqual(len(wire.requests), 1)
        self.on_the_wire(Wire(error="offline"))
        self.assertEqual((await providers.list_models("groq", "gsk-test"))["code"], "network")


# ── OpenRouter ───────────────────────────────────────────────────────────────


class OpenRouterTest(WireCase):
    MODELS = openai_page(
        "anthropic/claude-sonnet-5.5", "openai/gpt-5", "anthropic/claude-haiku-5.5", "anthropic/claude-haiku-5.5:batch",
        "anthropic/claude-opus-5.5", "anthropic/claude-image-1", "anthropic/claude-old-3", "~anthropic/claude-sonnet-latest",
        **{
            "anthropic/claude-sonnet-5.5": {"name": "Anthropic: Claude Sonnet 5.5", "architecture": {"output_modalities": ["text"]}},
            "anthropic/claude-haiku-5.5": {"name": "Anthropic: Claude Haiku 5.5"},
            "anthropic/claude-opus-5.5": {"name": "Anthropic: Claude Opus 5.5", "architecture": {}},
            "anthropic/claude-image-1": {"name": "Anthropic: Claude Image", "architecture": {"output_modalities": ["image"]}},
        },
    )

    async def test_the_key_is_checked_first_then_only_claude_chat_models_are_listed(self) -> None:
        wire = Wire({"/key": (200, {"data": {"label": "k"}}), "/models": (200, self.MODELS)})
        self.on_the_wire(wire)
        result = await providers.list_models("openrouter", "sk-or-test")
        self.assertTrue(result["ok"])
        self.assertEqual(wire.paths, ["/api/v1/key", "/api/v1/models"])
        ids = [m["id"] for m in result["models"]]
        self.assertEqual(ids[:3], ["anthropic/claude-haiku-5.5", "anthropic/claude-sonnet-5.5", "anthropic/claude-opus-5.5"])
        self.assertEqual(ids[3:], ["anthropic/claude-old-3"])
        by_id = {m["id"]: m for m in result["models"]}
        self.assertEqual(by_id["anthropic/claude-haiku-5.5"]["label"], "Claude Haiku 5.5")
        # No name from OpenRouter: the id is the label.
        self.assertEqual(by_id["anthropic/claude-old-3"]["label"], "anthropic/claude-old-3")
        self.assertTrue(by_id["anthropic/claude-haiku-5.5"]["note"])
        self.assertEqual(wire.requests[0].headers["authorization"], "Bearer sk-or-test")

    async def test_a_bad_key_stops_at_the_key_check(self) -> None:
        wire = Wire({"/key": (401, ERROR_BODY), "/models": (200, self.MODELS)})
        self.on_the_wire(wire)
        result = await providers.list_models("openrouter", "sk-or-bad")
        self.assertEqual((result["ok"], result["code"]), (False, "openrouter_key_invalid"))
        self.assertEqual(wire.paths, ["/api/v1/key"])

    async def test_failures_become_codes(self) -> None:
        for status, code in ((402, "openrouter_no_credit"), (403, "openrouter_key_invalid"), (429, "openrouter_rate_limit"), (500, "openrouter_failed")):
            self.on_the_wire(Wire({"/key": (status, ERROR_BODY)}))
            result = await providers.list_models("openrouter", "sk-or-test")
            self.assertEqual((result["ok"], result["code"]), (False, code), status)
        self.on_the_wire(Wire(error="offline"))
        self.assertEqual((await providers.list_models("openrouter", "sk-or-test"))["code"], "network")


# ── Gemini ───────────────────────────────────────────────────────────────────


class FakeGoogle:
    """Stands in for genai.Client: `client.aio.models.list()` and `client.aio.aclose()`."""

    def __init__(self, models: list | None = None, error: BaseException | None = None, close_error: BaseException | None = None) -> None:
        self.models = models or []
        self.error = error
        self.close_error = close_error
        self.closed = False
        self.keys: list[str] = []
        self.aio = SimpleNamespace(models=SimpleNamespace(list=self._list), aclose=self._aclose)

    def __call__(self, api_key: str = "", http_options=None):
        self.keys.append(api_key)
        return self

    async def _list(self):
        if self.error is not None and not self.models:
            raise self.error

        async def pages():
            for model in self.models:
                yield model
            if self.error is not None:
                raise self.error

        return pages()

    async def _aclose(self) -> None:
        self.closed = True
        if self.close_error is not None:
            raise self.close_error


def google_model(name: str, actions: tuple[str, ...] = ("generateContent",), display_name: str = "") -> SimpleNamespace:
    return SimpleNamespace(name=name, supported_actions=list(actions), display_name=display_name)


class GeminiTest(unittest.IsolatedAsyncioTestCase):
    async def check(self, fake: FakeGoogle) -> dict:
        with mock.patch.object(providers.genai, "Client", fake):
            return await providers.list_models("gemini", "AIza-test")

    async def test_only_chat_brains_are_listed_and_speech_models_are_checked(self) -> None:
        fake = FakeGoogle([
            google_model("models/gemini-3.8-flash", display_name=" Gemini 3.8 Flash "),
            google_model("models/gemini-3.5-flash-lite"),
            google_model("models/gemini-3.1-pro-preview"),
            google_model("models/gemini-flash-latest"),
            google_model("models/gemini-3.8-flash-tts"),
            google_model("models/gemini-3.8-live", actions=("bidiGenerateContent",)),
            google_model("models/gemini-3.9-pro", actions=("embedContent",)),
            google_model("models/text-embedding-004", actions=("embedContent",)),
            google_model("models/imagen-5"),
            google_model(f"models/{Ears().model}", actions=("bidiGenerateContent",)),
            google_model(f"models/{Voice().model}"),
            google_model("", display_name="no name"),
            google_model(None),
        ])
        result = await self.check(fake)
        self.assertTrue(result["ok"])
        ids = [m["id"] for m in result["models"]]
        # Featured first, then the rest, newest names first.
        self.assertEqual(ids, ["gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-flash-latest", "gemini-3.1-pro-preview"])
        by_id = {m["id"]: m for m in result["models"]}
        self.assertEqual(by_id["gemini-3.8-flash"]["label"], "Gemini 3.8 Flash")
        self.assertEqual(by_id["gemini-flash-latest"]["label"], "gemini-flash-latest")
        self.assertTrue(by_id["gemini-3.5-flash-lite"]["note"])
        self.assertEqual(by_id["gemini-3.1-pro-preview"]["note"], "")
        self.assertTrue(result["ears"])
        self.assertTrue(result["voice"])
        self.assertEqual([entry["id"] for entry in result["images"]][: len(model_catalog.IMAGE_MODELS)], [entry["id"] for entry in model_catalog.IMAGE_MODELS])
        self.assertEqual(fake.keys, ["AIza-test"])
        self.assertTrue(fake.closed)

    async def test_a_key_without_the_speech_models_says_so(self) -> None:
        result = await self.check(FakeGoogle([google_model("models/gemini-3.8-flash")]))
        self.assertTrue(result["ok"])
        self.assertFalse(result["ears"])
        self.assertFalse(result["voice"])
        self.assertTrue(all(entry["offered"] is False for entry in result["images"]))

    async def test_googles_refusals_become_codes(self) -> None:
        cases = [
            (genai_errors.ClientError(400, {"error": {"message": "API key not valid. Please pass a valid API key.", "status": "INVALID_ARGUMENT"}}), "gemini_key_invalid"),
            (genai_errors.ClientError(403, {"error": {"message": "denied", "status": "PERMISSION_DENIED"}}), "gemini_key_invalid"),
            (genai_errors.ClientError(429, {"error": {"message": "Quota exceeded for quota metric generate_requests_per_minute", "status": "RESOURCE_EXHAUSTED"}}), "gemini_rate_limit"),
            (genai_errors.ClientError(429, {"error": {"message": "Quota exceeded: generate_requests_per_model_per_day", "status": "RESOURCE_EXHAUSTED"}}), "gemini_daily_quota"),
            (genai_errors.ServerError(503, {"error": {"message": "overloaded", "status": "UNAVAILABLE"}}), "gemini_failed"),
            (OSError("getaddrinfo failed"), "network"),
        ]
        for error, code in cases:
            fake = FakeGoogle(error=error)
            result = await self.check(fake)
            self.assertEqual((result["ok"], result["code"]), (False, code), repr(error))
            self.assertLessEqual(len(result["message"]), 240)
            self.assertTrue(fake.closed)

    async def test_a_list_that_breaks_half_way_is_a_failure_not_a_short_list(self) -> None:
        fake = FakeGoogle([google_model("models/gemini-3.8-flash")], error=OSError("connection reset"))
        result = await self.check(fake)
        self.assertEqual((result["ok"], result["code"]), (False, "network"))

    async def test_a_client_that_will_not_close_does_not_spoil_the_answer(self) -> None:
        result = await self.check(FakeGoogle([google_model("models/gemini-3.8-flash")], close_error=RuntimeError("already closed")))
        self.assertTrue(result["ok"])
        self.assertEqual([m["id"] for m in result["models"]], ["gemini-3.8-flash"])


# ── Ollama (what test_ollama_provider.py leaves out) ─────────────────────────


class OllamaTest(WireCase):
    async def test_only_usable_models_are_listed(self) -> None:
        wire = Wire({"/api/tags": (200, {"models": [
            {"model": "qwen3:8b", "capabilities": ["completion", "tools"], "details": {"parameter_size": "8.2B"}},
            {"name": "by-name-only:latest"},
            {"model": "no-tools:1b", "capabilities": ["completion"]},
            {"model": "embedder:latest", "capabilities": ["tools", "embedding"]},
            {"model": "bad name with spaces"},
            {"model": ""},
            "not an object",
            None,
            {"model": "odd-details:1b", "details": "x"},
        ]})})
        self.httpx_on_the_wire(wire)
        result = await providers.list_models("ollama", "", "http://127.0.0.1:11434/")
        self.assertTrue(result["ok"])
        self.assertEqual([m["id"] for m in result["models"]], ["by-name-only:latest", "odd-details:1b", "qwen3:8b"])
        by_id = {m["id"]: m for m in result["models"]}
        self.assertIn("8.2B", by_id["qwen3:8b"]["note"])
        self.assertTrue(by_id["by-name-only:latest"]["note"])
        self.assertEqual(str(wire.requests[0].url), "http://127.0.0.1:11434/api/tags")

    async def test_a_server_with_no_models_is_fine_and_empty(self) -> None:
        for body in ({"models": []}, {}, {"models": None}, []):
            self.httpx_on_the_wire(Wire({"/api/tags": (200, body)}))
            self.assertEqual(await providers.list_models("ollama", "", "http://127.0.0.1:11434"), {"ok": True, "models": []}, body)

    async def test_something_else_on_that_port(self) -> None:
        self.httpx_on_the_wire(Wire({"/api/tags": (500, "boom")}))
        result = await providers.list_models("ollama", "", "http://127.0.0.1:11434")
        self.assertEqual((result["ok"], result["code"]), (False, "ollama_failed"))
        self.httpx_on_the_wire(Wire({"/api/tags": (200, "<html>router login</html>")}))
        result = await providers.list_models("ollama", "", "http://127.0.0.1:11434")
        self.assertEqual((result["ok"], result["code"]), (False, "ollama_failed"))
        self.httpx_on_the_wire(Wire({}))
        self.assertEqual((await providers.list_models("ollama", "", "http://127.0.0.1:11434"))["code"], "ollama_failed")


if __name__ == "__main__":
    unittest.main()

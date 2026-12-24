"""Clean-room black-box tests for providers.py (group engine-b). No network: local-only refusals,
early refusals and the Gemini path with a stubbed client. Key strings are built by concatenation."""

from __future__ import annotations

import asyncio
import unittest
from types import SimpleNamespace
from unittest import mock

from jarvis_voice import local_only, model_catalog, providers
from jarvis_voice.config import Ears, Voice

FAKE = "fake-" + "key"


def run(coro):
    return asyncio.run(coro)


class ConstantsTest(unittest.TestCase):
    def test_values(self):
        self.assertEqual(providers.TIMEOUT_SECS, 15.0)
        self.assertEqual(providers.GROQ_BASE_URL, "https://api.groq.com/openai/v1")
        self.assertEqual(providers.OPENROUTER_BASE_URL, "https://openrouter.ai/api/v1")


class EarlyAnswersTest(unittest.TestCase):
    def tearDown(self):
        local_only.set_active(False)

    def test_missing_key_and_bad_provider(self):
        self.assertEqual(run(providers.list_models("groq", "")), {"ok": False, "code": "groq_key_missing", "message": ""})
        self.assertEqual(run(providers.list_models("mistral", FAKE)), {"ok": False, "code": "bad_provider", "message": "mistral"})

    def test_ollama_url_problems(self):
        self.assertEqual(run(providers.list_models("ollama", "")), {"ok": False, "code": "ollama_url_missing", "message": ""})
        bad = run(providers.list_models("ollama", "", "ftp://x"))
        self.assertEqual(bad["code"], "ollama_bad_url")
        self.assertFalse(bad["ok"])

    def test_local_only_refuses_cloud_providers_without_asking(self):
        local_only.set_active(True)
        with mock.patch.object(providers, "_anthropic_models") as fetch:
            answer = run(providers.list_models("anthropic", FAKE))
        fetch.assert_not_called()
        self.assertEqual(answer["code"], "local_only_refused")
        self.assertEqual(answer["message"], "Local-only mode is on, so anthropic (a cloud service) is not contacted.")
        far = run(providers.list_models("ollama", "", "http://8.8.8.8:11434"))
        self.assertEqual(far["code"], "local_only_refused")


class GeminiListTest(unittest.TestCase):
    def fake_client(self, models):
        async def listing():
            for m in models:
                yield m

        class Models:
            async def list(self):
                return listing()

        aio = SimpleNamespace(models=Models(), aclose=mock.AsyncMock())
        return SimpleNamespace(aio=aio)

    def test_brains_filtered_sorted_and_featured(self):
        def model(name, actions=("generateContent",), label=""):
            return SimpleNamespace(name=f"models/{name}", supported_actions=list(actions), display_name=label)

        models = [
            model("gemini-3.8-flash", label="Gemini 3.8 Flash"),
            model("gemini-3.5-flash-lite"),
            model("gemini-3.1-pro-preview"),
            model("gemini-3.8-flash-tts"),
            model("gemini-embedding-001", actions=("embedContent",)),
            model("gemini-flash-latest", actions=()),
            model(Ears().model, actions=("bidiGenerateContent",)),
            model(Voice().model),
        ]
        with mock.patch.object(providers.genai, "Client", return_value=self.fake_client(models)) as client, \
                mock.patch.object(model_catalog, "remember"):
            answer = run(providers.list_models("gemini", FAKE))
        options = client.call_args.kwargs["http_options"]
        self.assertEqual(options.api_version, "v1beta")
        self.assertEqual(options.timeout, 15000)
        self.assertTrue(answer["ok"])
        self.assertEqual([m["id"] for m in answer["models"]], ["gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-3.1-pro-preview"])
        self.assertEqual(answer["models"][0]["note"], "Recommended for free keys")
        self.assertEqual(answer["models"][0]["label"], "gemini-3.5-flash-lite")
        self.assertEqual(answer["models"][1]["label"], "Gemini 3.8 Flash")
        self.assertEqual(answer["models"][2]["note"], "")
        self.assertTrue(answer["ears"])
        self.assertTrue(answer["voice"])
        self.assertIn("images", answer)


if __name__ == "__main__":
    unittest.main()

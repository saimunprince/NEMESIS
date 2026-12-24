"""Clean-room black-box tests for jarvis_voice/visual.py (engine-b spec, section E3).

No Claude Code process: route checks use plain stand-ins for Settings, and the run tests stop
before a brain would start (bad requests, missing routes, the duplicate check).
"""

from __future__ import annotations

import asyncio
import os
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

from jarvis_voice import visual
from jarvis_voice.config import Brain, ConfigError, Keys


def custom(provider: str = "anthropic", model: str = "claude-sonnet-5-5", **keys) -> SimpleNamespace:
    return SimpleNamespace(
        is_cloud=False,
        brain=Brain(provider=provider, model=model),
        keys=Keys(**keys),
        cloud=SimpleNamespace(brain_provider="", url="", token="", brain_model=""),
    )


def cloud(brain_provider: str) -> SimpleNamespace:
    return SimpleNamespace(is_cloud=True, cloud=SimpleNamespace(brain_provider=brain_provider), brain=None, keys=None)


class ConstantsTest(unittest.TestCase):
    def test_values(self) -> None:
        self.assertEqual(visual.KINDS, frozenset({"page", "meeting"}))
        self.assertEqual(visual.PURPOSE, "visual")
        self.assertEqual(visual.MAX_SYSTEM_CHARS, 20_000)
        self.assertEqual(visual.MAX_PROMPT_CHARS, 160_000)
        self.assertEqual(visual.MAX_OUTPUT_TOKENS, {"page": 16_000, "meeting": 4_000})
        self.assertEqual(visual.RUN_TIMEOUT_SECS, 200.0)
        self.assertEqual(visual.MAX_RUNS, 2)
        self.assertEqual(visual.DELTA_FLUSH_SECS, 0.05)
        self.assertEqual(visual.SPARE_IDLE_SECS, 180)


class ClassifyTest(unittest.TestCase):
    def test_order_and_fallbacks(self) -> None:
        self.assertEqual(visual.classify("HTTP 402 usage limit reached"), "blocked")
        self.assertEqual(visual.classify("API key not valid"), "auth")
        self.assertEqual(visual.classify("Your credit balance is too low"), "no_credit")
        self.assertEqual(visual.classify("RESOURCE_EXHAUSTED"), "rate_limit")
        self.assertEqual(visual.classify("weird", "billing_error"), "no_credit")
        self.assertEqual(visual.classify("weird", "authentication_failed"), "auth")
        self.assertEqual(visual.classify("weird", "invalid_request"), "upstream")
        self.assertEqual(visual.classify("weird", "something_new"), "upstream")
        self.assertEqual(visual.classify(""), "upstream")
        # Words win over the SDK error name.
        self.assertEqual(visual.classify("429 too many", "authentication_failed"), "rate_limit")


class RouteTest(unittest.TestCase):
    def test_cloud(self) -> None:
        self.assertEqual(visual.route_missing(cloud("anthropic")), "")
        self.assertEqual(visual.route_missing(cloud("google")), "cloud_no_agent")

    def test_custom(self) -> None:
        self.assertEqual(visual.route_missing(custom("anthropic", anthropic="k")), "")
        self.assertEqual(visual.route_missing(custom("anthropic")), "anthropic_key_missing")
        self.assertEqual(visual.route_missing(custom("openrouter", "anthropic/claude-sonnet-5")), "openrouter_key_missing")
        self.assertEqual(visual.route_missing(custom("groq", "llama")), "brain_not_claude")
        self.assertEqual(visual.route_missing(custom("openrouter", "openai/gpt-5")), "brain_not_claude")


class SummaryBrainTest(unittest.TestCase):
    def test_off_by_default_and_never_on_cloud(self) -> None:
        settings = custom()
        self.assertIsNone(visual.summary_brain(settings))
        settings.summary_local = "yes"  # only the literal True turns it on
        self.assertIsNone(visual.summary_brain(settings))
        settings = cloud("anthropic")
        settings.summary_local = True
        self.assertIsNone(visual.summary_brain(settings))

    def test_may_follow(self) -> None:
        main = SimpleNamespace(provider="anthropic", model="m", url="")
        self.assertTrue(visual._may_follow(SimpleNamespace(local_only=False), main))
        self.assertTrue(visual._may_follow(SimpleNamespace(), main))
        with mock.patch("jarvis_voice.brain_ladder.is_local", return_value=False):
            self.assertFalse(visual._may_follow(SimpleNamespace(local_only=True), main))
        with mock.patch("jarvis_voice.brain_ladder.is_local", return_value=True):
            self.assertTrue(visual._may_follow(SimpleNamespace(local_only=True), main))


class RequestChecksTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        env = mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": os.path.join(self._tmp.name, "home")})
        env.start()
        self.addCleanup(env.stop)
        self.events: list[dict] = []
        emit = mock.patch.object(visual.host, "emit", lambda event, **fields: self.events.append({"event": event, **fields}))
        emit.start()
        self.addCleanup(emit.stop)

    def _payload(self, **over) -> dict:
        base = {"run": "r1", "kind": "page", "system": "Design a page.", "prompt": "A clock",
                "config": {"mode": "custom", "voice": "live", "keys": {"gemini": "g"}, "brain": {"provider": "anthropic", "model": "claude-sonnet-5-5"}}}
        base.update(over)
        return base

    async def test_bad_run_names(self) -> None:
        for bad in ("", "has space", "x" * 65, "slash/name", None):
            with self.assertRaises(ConfigError) as caught:
                await visual.run(self._payload(run=bad))
            self.assertEqual(caught.exception.code, "bad_request")
        with self.assertRaises(ConfigError):
            await visual.stop("bad name")

    async def test_bad_bodies(self) -> None:
        for payload in ([], self._payload(kind="poster"), self._payload(system=""), self._payload(system="s" * 20_001),
                        self._payload(prompt="   ")):
            with self.assertRaises(ConfigError) as caught:
                await visual.run(payload)
            self.assertEqual(caught.exception.code, "bad_request")
        with self.assertRaises(ConfigError):
            await visual.warm("nope")

    async def test_missing_key_is_a_code_not_an_error(self) -> None:
        result = await visual.run(self._payload())
        self.assertEqual(result, {"ok": False, "code": "anthropic_key_missing"})
        self.assertEqual(await visual.warm(self._payload()), {"ok": False, "code": "anthropic_key_missing"})
        self.assertEqual(self.events, [])

    async def test_stop_unknown_and_status(self) -> None:
        self.assertFalse(await visual.stop("never-started"))
        state = visual.status()
        self.assertEqual(set(state), {"runs", "warm"})
        self.assertIsInstance(state["runs"], list)

    async def test_close_all_with_nothing_running(self) -> None:
        await visual.close_all()
        self.assertEqual(visual.status()["runs"], [])


if __name__ == "__main__":
    unittest.main()

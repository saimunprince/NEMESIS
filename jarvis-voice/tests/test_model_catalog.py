"""Model catalogue (model_catalog.py): family matching, Claude tier rule, cache expiry,
offline fallback, the once-only event, and the config.py wiring. No network."""

from __future__ import annotations

import asyncio
import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from jarvis_voice import config, model_catalog
from jarvis_voice.model_catalog import closest, family, resolve_model

ANTHROPIC = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5", "claude-sonnet-5-5-20261001"]
GEMINI = ["gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-3.9-flash-preview-11-20", "gemini-3.1-pro-preview", "gemini-3.2-pro", "gemini-flash-latest"]
GROQ = ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "llama-3.3-70b-versatile", "llama-3.1-8b-instant"]
OPENROUTER = ["anthropic/claude-haiku-5.5", "anthropic/claude-sonnet-5.5", "anthropic/claude-opus-5.5"]


class Base(unittest.TestCase):
    def setUp(self):
        model_catalog._reset_for_tests()
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / "cache" / "models.json"
        env = mock.patch.dict(os.environ, {"JARVIS_DATA_DIR": self.tmp.name})
        env.start()
        self.addCleanup(env.stop)
        emit = mock.patch("jarvis_voice.host.emit")
        self.emit = emit.start()
        self.addCleanup(emit.stop)
        self.addCleanup(model_catalog._reset_for_tests)

    def tearDown(self):
        self.tmp.cleanup()


class FamilyTest(Base):
    def test_family_shapes(self):
        self.assertEqual(family("gemini-3.8-flash"), "gemini-#.#-flash")
        self.assertEqual(family("gemini-3.9-flash-preview-11-20"), "gemini-#.#-flash")
        self.assertEqual(family("claude-sonnet-5-5-20261001"), "claude-sonnet-#-#")
        self.assertEqual(family("llama-3.3-70b-versatile"), "llama-#.#-70b-versatile")
        self.assertNotEqual(family("gemini-3.5-flash-lite"), family("gemini-3.8-flash"))

    def test_live_model_is_kept(self):
        self.assertEqual(closest("claude-haiku-5-5", ANTHROPIC), "claude-haiku-5-5")
        self.assertEqual(closest("gemini-3.8-flash", GEMINI), "gemini-3.8-flash")

    def test_retired_gemini_goes_to_newest_same_family(self):
        # 3.9 preview is newer, but a stable model of the family wins over any preview.
        self.assertEqual(closest("gemini-3.0-flash", GEMINI), "gemini-3.8-flash")  # stable beats a newer preview
        self.assertEqual(closest("gemini-2.5-flash-lite", GEMINI), "gemini-3.5-flash-lite")
        self.assertEqual(closest("gemini-2.5-pro", GEMINI), "gemini-3.2-pro")

    def test_stable_preferred_at_same_version(self):
        self.assertEqual(closest("gemini-3.1-pro", ["gemini-3.1-pro-preview", "gemini-3.1-pro"]), "gemini-3.1-pro")

    def test_typo_is_corrected(self):
        self.assertEqual(closest("gemini-3.8-flahs", GEMINI), "gemini-3.8-flash")
        self.assertEqual(closest("GEMINI-3.8-FLASH", GEMINI), "gemini-3.8-flash")

    def test_unrelated_name_is_kept(self):
        self.assertEqual(closest("totally-unknown-model", GEMINI), "totally-unknown-model")

    def test_groq_size_is_part_of_family(self):
        self.assertEqual(closest("llama-3.1-70b-versatile", GROQ), "llama-3.3-70b-versatile")
        self.assertEqual(closest("llama-3.0-8b-instant", GROQ), "llama-3.1-8b-instant")
        # Never a bigger model: no 405b in the list -> keep.
        self.assertEqual(closest("llama-3.1-405b-reasoning", GROQ), "llama-3.1-405b-reasoning")
        # A close spelling with another size is not a typo fix.
        self.assertEqual(closest("openai/gpt-oss-20b", ["openai/gpt-oss-120b"]), "openai/gpt-oss-20b")


class TierRuleTest(Base):
    def test_same_tier_only(self):
        self.assertEqual(closest("claude-sonnet-4-5", ANTHROPIC), "claude-sonnet-5-5")
        self.assertEqual(closest("claude-haiku-4-5", ANTHROPIC), "claude-haiku-5-5")
        self.assertEqual(closest("claude-sonnet-4-5-20250929", ANTHROPIC), "claude-sonnet-5-5")

    def test_no_same_tier_keeps_wanted(self):
        only_expensive = ["claude-sonnet-5-5", "claude-opus-5-5"]
        self.assertEqual(closest("claude-haiku-4-5", only_expensive), "claude-haiku-4-5")
        self.assertEqual(closest("claude-sonnet-4-5", ["claude-opus-5-5"]), "claude-sonnet-4-5")

    def test_typo_never_changes_tier(self):
        # Close by spelling, but a different tier: keep.
        self.assertEqual(closest("claude-hauku-5-5", ANTHROPIC), "claude-hauku-5-5")

    def test_openrouter_claude(self):
        self.assertEqual(closest("anthropic/claude-haiku-4.5", OPENROUTER), "anthropic/claude-haiku-5.5")
        # Another shape, but close by spelling and the same tier.
        self.assertEqual(closest("anthropic/claude-sonnet-4", OPENROUTER), "anthropic/claude-sonnet-5.5")
        self.assertEqual(closest("anthropic/claude-opus-4", OPENROUTER[:2]), "anthropic/claude-opus-4")


class CacheTest(Base):
    def test_store_and_read(self):
        model_catalog.store("gemini", GEMINI, path=self.path)
        self.assertEqual(model_catalog.cached_models("gemini", path=self.path), GEMINI)
        self.assertIsNone(model_catalog.cached_models("groq", path=self.path))

    def test_expiry(self):
        now = time.time()
        model_catalog.store("gemini", GEMINI, path=self.path, now=now - model_catalog.CACHE_TTL_SECS - 1)
        self.assertIsNone(model_catalog.cached_models("gemini", path=self.path, now=now))
        model_catalog.store("gemini", GEMINI, path=self.path, now=now - model_catalog.CACHE_TTL_SECS + 60)
        self.assertEqual(model_catalog.cached_models("gemini", path=self.path, now=now), GEMINI)
        # An expired cache = no list = keep wanted.
        model_catalog.store("anthropic", ANTHROPIC, path=self.path, now=now - model_catalog.CACHE_TTL_SECS - 1)
        self.assertEqual(resolve_model("anthropic", "claude-sonnet-4-5", path=self.path), "claude-sonnet-4-5")

    def test_corrupt_cache_is_no_list(self):
        self.path.parent.mkdir(parents=True)
        self.path.write_text("{not json", encoding="utf-8")
        self.assertIsNone(model_catalog.cached_models("gemini", path=self.path))
        model_catalog.store("gemini", GEMINI, path=self.path)  # rewritten cleanly
        self.assertEqual(model_catalog.cached_models("gemini", path=self.path), GEMINI)

    def test_ollama_and_unknown_not_cached(self):
        model_catalog.store("ollama", ["qwen3:8b"], path=self.path)
        self.assertFalse(self.path.exists())

    def test_cache_holds_no_key(self):
        model_catalog.start()
        model_catalog.remember("gemini", {"ok": True, "models": [{"id": m} for m in GEMINI]})
        text = model_catalog.cache_path().read_text(encoding="utf-8")
        self.assertEqual(json.loads(text)["gemini"]["models"], GEMINI)

    def test_remember_off_by_default(self):
        model_catalog.remember("gemini", {"ok": True, "models": [{"id": "gemini-3.8-flash"}]})
        self.assertFalse(model_catalog.cache_path().exists())


class ResolveTest(Base):
    def test_offline_no_list_keeps_wanted(self):
        self.assertEqual(resolve_model("anthropic", "claude-sonnet-4-5", path=self.path), "claude-sonnet-4-5")
        self.assertEqual(resolve_model("gemini", "gemini-2.5-flash", [], path=self.path), "gemini-2.5-flash")
        self.emit.assert_not_called()

    def test_never_other_provider_and_ollama_untouched(self):
        self.assertEqual(resolve_model("ollama", "qwen3:8b", ["qwen3:14b"]), "qwen3:8b")
        # The resolver only ever sees the provider's own list: a Claude id on Groq stays.
        self.assertEqual(resolve_model("groq", "claude-sonnet-4-5", GROQ), "claude-sonnet-4-5")
        self.assertEqual(resolve_model("cloud", "claude-sonnet-4-5", ANTHROPIC), "claude-sonnet-4-5")

    def test_event_once(self):
        for _ in range(3):
            self.assertEqual(resolve_model("anthropic", "claude-sonnet-4-5", ANTHROPIC), "claude-sonnet-5-5")
        self.emit.assert_called_once_with("model_resolved", provider="anthropic", wanted="claude-sonnet-4-5", using="claude-sonnet-5-5")

    def test_no_event_when_unchanged(self):
        resolve_model("anthropic", "claude-haiku-5-5", ANTHROPIC)
        self.emit.assert_not_called()


def _payload(**brain):
    return {
        "mode": "custom",
        "keys": {"anthropic": "sk-test", "gemini": "g-test"},
        "brain": {"provider": "anthropic", "model": "claude-haiku-5-5", "thinking": "low", **brain},
        "character": {"id": "test", "name": "Test", "gender": "male", "prompt": "You are a test."},
    }


class ConfigWiringTest(Base):
    def setUp(self):
        super().setUp()
        self.addCleanup(config.clear_app_config)

    def test_off_by_default_parsing_stays_pure(self):
        model_catalog.store("anthropic", ANTHROPIC)
        settings = config.set_app_config(_payload(model="claude-sonnet-4-5"))
        self.assertEqual(settings.brain.model, "claude-sonnet-4-5")

    def test_on_resolves_from_cache_without_touching_app_config(self):
        model_catalog.start()
        model_catalog.store("anthropic", ANTHROPIC)
        settings = config.set_app_config(_payload(model="claude-sonnet-4-5"))
        self.assertEqual(settings.brain.model, "claude-sonnet-5-5")
        self.assertEqual(config._app_config.brain.model, "claude-sonnet-4-5")  # the app's choice stays
        self.assertEqual(config.load_settings().brain.model, "claude-sonnet-5-5")

    def test_on_without_cache_keeps_and_schedules_no_network_outside_loop(self):
        model_catalog.start()
        with mock.patch("jarvis_voice.providers.list_models") as fetch:
            settings = config.set_app_config(_payload(model="claude-sonnet-4-5"))
        self.assertEqual(settings.brain.model, "claude-sonnet-4-5")
        fetch.assert_not_called()  # no running loop here: nothing scheduled


class RefreshTest(Base):
    def test_refresh_soon_runs_in_background_once(self):
        model_catalog.start()
        calls = []

        async def fake_list(provider, key, url=""):
            calls.append((provider, key))
            await asyncio.sleep(0)
            result = {"ok": True, "models": [{"id": m} for m in GEMINI]}
            model_catalog.remember(provider, result)
            return result

        async def run():
            with mock.patch("jarvis_voice.providers.list_models", fake_list):
                self.assertTrue(model_catalog.refresh_soon("gemini", "g-test"))
                self.assertFalse(model_catalog.refresh_soon("gemini", "g-test"))  # already in flight
                await asyncio.gather(*list(model_catalog._tasks))
                self.assertFalse(model_catalog.refresh_soon("gemini", "g-test"))  # fresh cache now

        asyncio.run(run())
        self.assertEqual(calls, [("gemini", "g-test")])
        self.assertEqual(model_catalog.cached_models("gemini"), GEMINI)

    def test_failed_refresh_leaves_cache(self):
        async def fake_list(provider, key, url=""):
            return {"ok": False, "code": "network", "message": "offline"}

        async def run():
            with mock.patch("jarvis_voice.providers.list_models", fake_list):
                return await model_catalog.refresh("anthropic", "sk")

        self.assertFalse(asyncio.run(run()))
        self.assertIsNone(model_catalog.cached_models("anthropic"))

    def test_refresh_needs_key(self):
        model_catalog.start()
        self.assertFalse(model_catalog.refresh_soon("anthropic", ""))
        self.assertFalse(model_catalog.refresh_soon("ollama", "x"))


if __name__ == "__main__":
    unittest.main()

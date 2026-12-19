"""brain_ladder.route(): which configured brains to try for each kind of work."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from jarvis_voice import brain_ladder  # noqa: E402
from jarvis_voice.config import Brain, Keys  # noqa: E402
from jarvis_voice.provider_health import ProviderHealth  # noqa: E402

OLLAMA_URL = "http://192.168.10.249:11434"


def claude():
    return Brain(provider="anthropic", model="claude-sonnet-5")


def local(model="qwen3:8b"):
    return Brain(provider="ollama", model=model, url=OLLAMA_URL)


def settings(main, fallback=(), keys=None, cloud=False):
    return SimpleNamespace(brain=main, fallback=list(fallback), keys=keys or Keys(anthropic="sk-test"), is_cloud=cloud)


def down(*providers):
    clock = [0.0]
    health = ProviderHealth(clock=lambda: clock[0])
    for provider in providers:
        for _ in range(3):
            health.record(provider, False, None, "unreachable")
    return health


def names(brains):
    return [f"{b.provider}:{b.model}" for b in brains]


class RouteTests(unittest.TestCase):
    def test_user_choice_first_for_voice_and_work(self):
        s = settings(claude(), [local()])
        for kind in ("voice_turn", "work", "research"):
            self.assertEqual(names(brain_ladder.route(kind, s, None)), ["anthropic:claude-sonnet-5", "ollama:qwen3:8b"])

    def test_summary_prefers_local_when_configured(self):
        s = settings(claude(), [local()])
        self.assertEqual(names(brain_ladder.route("summary", s, None))[0], "ollama:qwen3:8b")

    def test_background_task_keeps_user_choice_first(self):
        s = settings(claude(), [local()])
        self.assertEqual(names(brain_ladder.route("background_task", s, None)), ["anthropic:claude-sonnet-5", "ollama:qwen3:8b"])

    def test_no_local_configured_means_no_local(self):
        s = settings(claude())
        self.assertEqual(names(brain_ladder.route("summary", s, None)), ["anthropic:claude-sonnet-5"])

    def test_open_circuit_is_skipped(self):
        s = settings(claude(), [local()])
        self.assertEqual(names(brain_ladder.route("voice_turn", s, down("anthropic"))), ["ollama:qwen3:8b"])
        self.assertEqual(names(brain_ladder.route("summary", s, down("ollama"))), ["anthropic:claude-sonnet-5"])

    def test_all_down_still_returns_first_choice(self):
        s = settings(claude(), [local()])
        self.assertEqual(names(brain_ladder.route("voice_turn", s, down("anthropic", "ollama"))), ["anthropic:claude-sonnet-5"])
        self.assertEqual(names(brain_ladder.route("summary", s, down("anthropic", "ollama"))), ["ollama:qwen3:8b"])

    def test_never_adds_unconfigured_cloud(self):
        # Only Ollama configured, Claude down or not: route never invents an Anthropic brain.
        s = settings(local(), [], keys=Keys(anthropic="sk-present-but-not-chosen"))
        for kind in brain_ladder.ROUTE_KINDS:
            routed = brain_ladder.route(kind, s, down("ollama"))
            self.assertEqual({b.provider for b in routed}, {"ollama"})

    def test_fallback_without_access_is_dropped(self):
        s = settings(local(), [Brain(provider="openrouter", model="anthropic/claude-sonnet-5")], keys=Keys())
        self.assertEqual(names(brain_ladder.route("voice_turn", s, None)), ["ollama:qwen3:8b"])

    def test_cloud_mode_is_untouched(self):
        main = Brain(provider="cloud", model="m")
        s = settings(main, [local()], cloud=True)
        self.assertEqual(brain_ladder.route("summary", s, down("cloud")), [main])

    def test_unknown_kind_behaves_like_voice_turn(self):
        s = settings(claude(), [local()])
        self.assertEqual(brain_ladder.route("whatever", s, None), brain_ladder.route("voice_turn", s, None))

    def test_health_forms(self):
        s = settings(claude(), [local()])
        self.assertEqual(names(brain_ladder.route("voice_turn", s, lambda p: p != "anthropic")), ["ollama:qwen3:8b"])
        summary = {"providers": {"anthropic": {"state": "open"}}}
        self.assertEqual(names(brain_ladder.route("voice_turn", s, summary)), ["ollama:qwen3:8b"])

    def test_pure(self):
        s = settings(claude(), [local(), local("llama3")])
        before = names(s.fallback)
        brain_ladder.route("summary", s, None)
        self.assertEqual(names(s.fallback), before)

    def test_no_brain(self):
        self.assertEqual(brain_ladder.route("voice_turn", SimpleNamespace(), None), [])

    # ── Privacy (local-only) and availability (remediation P1, task-aware routing) ──

    def test_local_only_keeps_only_brains_on_this_pc_or_its_network_in_the_users_order(self):
        here = Brain(provider="ollama", model="qwen3:8b", url="http://localhost:11434")
        far = Brain(provider="ollama", model="far", url="https://ollama.example.com")
        s = settings(claude(), [here, far, local("lan")])
        for kind in brain_ladder.ROUTE_KINDS:
            self.assertEqual(names(brain_ladder.route(kind, s, None, local_only=True)), ["ollama:qwen3:8b", "ollama:lan"], kind)
        # Off (the default): unchanged.
        self.assertEqual(names(brain_ladder.route("voice_turn", s, None))[0], "anthropic:claude-sonnet-5")

    def test_local_only_never_falls_back_to_the_cloud(self):
        # No local brain: nothing, never Claude as a last resort.
        s = settings(claude(), [Brain(provider="ollama", model="far", url="https://ollama.example.com")])
        self.assertEqual(brain_ladder.route("voice_turn", s, None, local_only=True), [])
        cloud = settings(Brain(provider="cloud", model="m"), cloud=True)
        self.assertEqual(brain_ladder.route("voice_turn", cloud, None, local_only=True), [])
        here = Brain(provider="ollama", model="qwen3:8b", url="http://localhost:11434")
        s = settings(claude(), [here])
        self.assertEqual(names(brain_ladder.route("voice_turn", s, down("ollama"), local_only=True)), ["ollama:qwen3:8b"],
                         "all local circuits open: the first local choice is still tried, never Claude")

    def test_local_only_is_read_from_the_settings_when_not_given(self):
        here = Brain(provider="ollama", model="qwen3:8b", url="http://localhost:11434")
        s = settings(claude(), [here])
        s.local_only = True
        self.assertEqual(names(brain_ladder.route("work", s, None)), ["ollama:qwen3:8b"])
        self.assertEqual(names(brain_ladder.route("work", s, None, local_only=False))[0], "anthropic:claude-sonnet-5")

    def test_is_local(self):
        for url, want in (("", False), ("http://localhost:11434", True), ("http://127.0.0.1:11434", True), ("http://[::1]:11434", True),
                          ("http://192.168.10.249:11434", True), ("https://ollama.example.com", False)):
            self.assertEqual(brain_ladder.is_local(Brain(provider="ollama", model="m", url=url)), want, url)
        self.assertFalse(brain_ladder.is_local(claude()))

    def test_a_resting_rung_is_skipped_without_changing_state(self):
        brain_ladder.reset()
        self.addCleanup(brain_ladder.reset)
        s = settings(claude(), [local()])
        brain_ladder.cool(brain_ladder.rung_label("anthropic", "claude-sonnet-5"), "quota", now=100.0)
        self.assertEqual(names(brain_ladder.route("voice_turn", s, None, now=101.0)), ["ollama:qwen3:8b"])
        # The rest is over: the user's choice is first again (and route() forgot nothing on its own).
        after = 100.0 + brain_ladder.QUOTA_COOLDOWN_SECS + 1
        self.assertEqual(names(brain_ladder.route("voice_turn", s, None, now=after)), ["anthropic:claude-sonnet-5", "ollama:qwen3:8b"])
        self.assertIn(brain_ladder.rung_label("anthropic", "claude-sonnet-5"), brain_ladder._cooling)
        # Everything resting: the first choice is still tried.
        brain_ladder.cool(brain_ladder.rung_label("ollama", "qwen3:8b"), "quota", now=100.0)
        self.assertEqual(names(brain_ladder.route("voice_turn", s, None, now=101.0)), ["anthropic:claude-sonnet-5"])


if __name__ == "__main__":
    unittest.main()

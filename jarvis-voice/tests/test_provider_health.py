"""provider_health.py: rolling record, circuit breaker (closed / open / half_open), summary, listener."""

from __future__ import annotations

import sys
import threading
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from jarvis_voice import brain_ladder, provider_health  # noqa: E402
from jarvis_voice.provider_health import CLOSED, HALF_OPEN, OPEN, ProviderHealth, error_kind  # noqa: E402


class Clock:
    def __init__(self, now: float = 1000.0):
        self.now = now

    def __call__(self) -> float:
        return self.now


def make(**kwargs):
    clock = Clock()
    return ProviderHealth(clock=clock, wall=lambda: 1.7e9, **kwargs), clock


class ErrorKindTests(unittest.TestCase):
    def test_mapping(self):
        self.assertEqual(error_kind("quota"), "rate_limit")
        self.assertEqual(error_kind("rate_limit"), "rate_limit")
        self.assertEqual(error_kind("billing_error"), "rate_limit")
        self.assertEqual(error_kind("unreachable"), "unreachable")
        self.assertEqual(error_kind("authentication_failed"), "auth")
        self.assertEqual(error_kind("server"), "other")
        self.assertEqual(error_kind(None), "other")


class CircuitTests(unittest.TestCase):
    def test_unknown_provider_is_healthy(self):
        health, _ = make()
        self.assertTrue(health.healthy("anthropic"))
        self.assertEqual(health.state("anthropic"), CLOSED)

    def test_three_failures_open_then_half_open_then_close(self):
        health, clock = make()
        self.assertFalse(health.record("ollama", False, 10, "unreachable"))
        self.assertFalse(health.record("ollama", False, 10, "unreachable"))
        self.assertTrue(health.healthy("ollama"))
        self.assertTrue(health.record("ollama", False, 10, "unreachable"))  # opened
        self.assertFalse(health.healthy("ollama"))
        self.assertEqual(health.state("ollama"), OPEN)
        clock.now += 59
        self.assertFalse(health.healthy("ollama"))
        clock.now += 1.5
        self.assertEqual(health.state("ollama"), HALF_OPEN)
        self.assertTrue(health.healthy("ollama"))  # the probe may go
        self.assertTrue(health.record("ollama", True, 200))
        self.assertEqual(health.state("ollama"), CLOSED)

    def test_half_open_failure_reopens(self):
        health, clock = make()
        for _ in range(3):
            health.record("anthropic", False, None, "quota")
        clock.now += 61
        self.assertEqual(health.state("anthropic"), HALF_OPEN)
        self.assertTrue(health.record("anthropic", False, None, "quota"))
        self.assertEqual(health.state("anthropic"), OPEN)
        clock.now += 30
        self.assertFalse(health.healthy("anthropic"))

    def test_success_resets_streak(self):
        health, _ = make()
        health.record("p", False)
        health.record("p", False)
        health.record("p", True)
        health.record("p", False)
        health.record("p", False)
        self.assertEqual(health.state("p"), CLOSED)

    def test_window_is_rolling(self):
        health, _ = make(window=5)
        for index in range(12):
            health.record("p", True, index)
        calls = health.calls("p")
        self.assertEqual(len(calls), 5)
        self.assertEqual([c["latency_ms"] for c in calls], [7, 8, 9, 10, 11])
        self.assertEqual(set(calls[0]), {"ok", "latency_ms", "error_kind", "ts"})

    def test_provider_names_normalised_and_empty_ignored(self):
        health, _ = make()
        self.assertFalse(health.record("", False))
        health.record(" Ollama ", True, 5)
        self.assertEqual(len(health.calls("ollama")), 1)

    def test_bad_latency_is_none(self):
        health, _ = make()
        health.record("p", True, "fast")
        self.assertIsNone(health.calls("p")[0]["latency_ms"])


class SummaryTests(unittest.TestCase):
    def test_summary_shape(self):
        health, clock = make()
        health.record("anthropic", True, 100)
        health.record("anthropic", True, 300)
        for _ in range(3):
            health.record("ollama", False, None, "unreachable")
        clock.now += 20
        summary = health.summary()["providers"]
        self.assertEqual(summary["anthropic"]["state"], CLOSED)
        self.assertEqual(summary["anthropic"]["avg_latency_ms"], 200)
        self.assertEqual(summary["anthropic"]["ok"], 2)
        self.assertIsNone(summary["anthropic"]["last_error"])
        self.assertEqual(summary["ollama"]["state"], OPEN)
        self.assertEqual(summary["ollama"]["fail"], 3)
        self.assertEqual(summary["ollama"]["last_error"], "unreachable")
        self.assertEqual(summary["ollama"]["retry_in"], 40)


class ListenerTests(unittest.TestCase):
    def test_listener_hears_changes_only(self):
        health, clock = make()
        heard = []
        health.set_listener(lambda p, old, new: heard.append((p, old, new)))
        health.record("p", False)
        health.record("p", False)
        self.assertEqual(heard, [])
        health.record("p", False)
        self.assertEqual(heard, [("p", CLOSED, OPEN)])
        clock.now += 61
        health.healthy("p")
        self.assertEqual(heard[-1], ("p", OPEN, HALF_OPEN))
        health.record("p", True)
        self.assertEqual(heard[-1], ("p", HALF_OPEN, CLOSED))
        self.assertEqual(len(heard), 3)

    def test_broken_listener_is_harmless(self):
        health, _ = make(threshold=1)

        def boom(*_):
            raise RuntimeError("x")

        health.set_listener(boom)
        self.assertTrue(health.record("p", False))


class ThreadTests(unittest.TestCase):
    def test_parallel_records(self):
        health, _ = make(window=10000, threshold=10**9)

        def work():
            for _ in range(500):
                health.record("p", False)
                health.summary()

        threads = [threading.Thread(target=work) for _ in range(8)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(len(health.calls("p")), 4000)


class LadderHookTests(unittest.TestCase):
    def setUp(self):
        self.heard = []
        provider_health.HEALTH.set_listener(lambda p, old, new: self.heard.append((p, new)))
        brain_ladder.reset()

    def tearDown(self):
        brain_ladder.reset()
        provider_health.HEALTH.set_listener(brain_ladder._tell_app)

    def test_cool_records_failure_once(self):
        brain_ladder.cool("ollama:qwen3:8b", "unreachable", now=0.0)
        self.assertEqual(len(provider_health.HEALTH.calls("ollama")), 1)
        # The same failure reported again at turn end is not counted twice.
        self.assertFalse(brain_ladder.observe("ollama:qwen3:8b", False, kind="unreachable"))
        self.assertEqual(len(provider_health.HEALTH.calls("ollama")), 1)
        # A later failure is counted.
        brain_ladder.observe("ollama:qwen3:8b", False, kind="unreachable")
        self.assertEqual(len(provider_health.HEALTH.calls("ollama")), 2)

    def test_unknown_kind_does_not_record(self):
        brain_ladder.cool("anthropic:claude-haiku-5-5", "", now=0.0)
        self.assertEqual(provider_health.HEALTH.calls("anthropic"), [])

    def test_observe_opens_circuit_and_notifies(self):
        for _ in range(3):
            brain_ladder.observe("anthropic:claude-haiku-5-5", False, kind="authentication_failed", latency_ms=50)
        self.assertFalse(provider_health.healthy("anthropic"))
        self.assertEqual(self.heard, [("anthropic", OPEN)])
        self.assertEqual(provider_health.HEALTH.calls("anthropic")[-1]["error_kind"], "auth")

    def test_provider_of(self):
        self.assertEqual(brain_ladder.provider_of("ollama:hunter-fast:latest"), "ollama")
        self.assertEqual(brain_ladder.provider_of(""), "")

    def test_tell_app_event_shape(self):
        import io
        import json
        from unittest import mock

        provider_health.record("ollama", False, None, "unreachable")
        out = io.StringIO()
        with mock.patch.object(sys, "stdout", out):
            brain_ladder._tell_app("ollama", CLOSED, OPEN)
        event = json.loads(out.getvalue())
        self.assertEqual(event["event"], "brain_health")
        self.assertEqual(event["changed"], "ollama")
        self.assertEqual(event["state"], OPEN)
        self.assertIn("ollama", event["providers"])


if __name__ == "__main__":
    unittest.main()

"""Safety tightenings made in the engine-b clean-room rewrite (24 Dec 2026), config.py and gemini_relay.py.

(b) gemini_relay: a new key drops the tickets and routes that hold the old key, and an idle ticket expires.
(c) config: a malformed app config never switches the Local-only network guard (or self-awareness) off.
Fake keys are built by concatenation.
"""

from __future__ import annotations

import unittest

from jarvis_voice import config, gemini_relay as relay, local_only, self_state
from jarvis_voice.config import ConfigError

KEY_A = "AIza" + "-test-old-" + "a" * 8
KEY_B = "AIza" + "-test-new-" + "b" * 8


class RelayKeyChangeTest(unittest.TestCase):
    def tearDown(self) -> None:
        relay.forget_all()

    def test_a_new_key_drops_the_old_tickets_and_the_old_key(self) -> None:
        old_low = relay.ticket_for(KEY_A, "gemini-3.5-flash", "low")
        old_high = relay.ticket_for(KEY_A, "gemini-3.5-flash", "high")
        self.assertIsNotNone(relay.route_for({"x-api-key": old_low}))
        new = relay.ticket_for(KEY_B, "gemini-3.5-flash", "low")
        self.assertNotEqual(new, old_low)
        self.assertIsNone(relay.route_for({"x-api-key": old_low}))
        self.assertIsNone(relay.route_for({"authorization": f"Bearer {old_high}"}))
        self.assertEqual(relay.route_for({"x-api-key": new}).key, KEY_B)
        # The old key is no longer held anywhere in the relay's memory.
        self.assertTrue(all(route.key != KEY_A for route in relay._routes.values()))
        self.assertEqual(len(relay._tickets), 1)

    def test_the_same_key_keeps_its_tickets(self) -> None:
        first = relay.ticket_for(KEY_A, "m", "low")
        relay.ticket_for(KEY_A, "other-model", "low")
        self.assertEqual(relay.ticket_for(KEY_A, "m", "low"), first)
        self.assertIsNotNone(relay.route_for({"x-api-key": first}))

    def test_an_idle_ticket_expires(self) -> None:
        ticket = relay.ticket_for(KEY_A, "m", "low")
        relay._used[ticket] -= relay.TICKET_IDLE_SECS + 1
        self.assertIsNone(relay.route_for({"x-api-key": ticket}))
        self.assertNotIn(ticket, relay._routes)
        # Asking again gives a fresh ticket, not the expired one.
        self.assertNotEqual(relay.ticket_for(KEY_A, "m", "low"), ticket)

    def test_use_keeps_a_ticket_alive(self) -> None:
        ticket = relay.ticket_for(KEY_A, "m", "low")
        relay._used[ticket] -= relay.TICKET_IDLE_SECS - 60
        self.assertIsNotNone(relay.route_for({"x-api-key": ticket}))  # used: the idle clock starts again
        relay._used[ticket] -= 120
        self.assertIsNotNone(relay.route_for({"x-api-key": ticket}))


def local_payload(**extra) -> dict:
    base = {
        "mode": "custom",
        "voice": "live",
        "keys": {},
        "brain": {"provider": "ollama", "model": "qwen3", "url": "http://127.0.0.1:11434"},
        "character": {"id": "", "name": "Jarvis", "gender": "male", "prompt": "You are Jarvis."},
        "speech": "cloud",
        "local_only": True,
        "self": True,
    }
    base.update(extra)
    return base


class LocalOnlyGuardTest(unittest.TestCase):
    def tearDown(self) -> None:
        config.clear_app_config()
        local_only.set_active(False)
        self_state.set_active(False)

    def test_a_malformed_config_does_not_switch_the_guard_off(self) -> None:
        config.parse_app_config(local_payload())
        self.assertTrue(local_only.active())
        self.assertTrue(self_state.active())
        broken = local_payload(mode="sideways")
        del broken["local_only"]
        del broken["self"]
        with self.assertRaises(ConfigError):
            config.parse_app_config(broken)
        self.assertTrue(local_only.active(), "a bad payload must leave the network guard on")
        self.assertTrue(self_state.active())
        for junk in (None, [], "local_only", {"local_only": "yes", "mode": 3}):
            with self.assertRaises(ConfigError):
                config.parse_app_config(junk)
            self.assertTrue(local_only.active())

    def test_set_app_config_with_a_bad_payload_keeps_the_guard_on(self) -> None:
        config.parse_app_config(local_payload())
        with self.assertRaises(ConfigError):
            config.set_app_config({"mode": "custom", "brain": {"provider": "nobody"}})
        self.assertTrue(local_only.active())

    def test_only_a_valid_config_without_local_only_turns_it_off(self) -> None:
        config.parse_app_config(local_payload())
        valid = local_payload(brain={"provider": "anthropic", "model": "claude-haiku-5-5"}, keys={"anthropic": "fake-" + "key"})
        del valid["local_only"]
        config.parse_app_config(valid)
        self.assertFalse(local_only.active())

    def test_asking_for_local_only_turns_it_on_even_when_refused(self) -> None:
        with self.assertRaises(ConfigError):
            config.parse_app_config(local_payload(brain={"provider": "ollama", "model": "m", "url": "https://ollama.example.com"}))
        self.assertTrue(local_only.active())


if __name__ == "__main__":
    unittest.main()

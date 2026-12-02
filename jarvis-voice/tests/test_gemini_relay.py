"""gemini_relay.py pure helpers: tool names, schema clean-up, tickets, Google error mapping."""

from __future__ import annotations

import json
import unittest

from jarvis_voice import gemini_relay as relay
from jarvis_voice.gemini_relay import Route


class NameTests(unittest.TestCase):
    def test_valid_names_unchanged(self):
        self.assertEqual(relay.gemini_name("open_app"), "open_app")

    def test_invalid_names_are_stable_and_valid(self):
        name = relay.gemini_name("mcp__computer__click-at")
        self.assertRegex(name, r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")
        self.assertEqual(name, relay.gemini_name("mcp__computer__click-at"))
        self.assertNotEqual(name, relay.gemini_name("mcp__computer__click_at-"))
        self.assertLessEqual(len(relay.gemini_name("x-" * 100)), 64)

    def test_name_map(self):
        body = {"tools": [{"name": "Read"}, {"name": "a-b"}, {"nope": 1}, "x"]}
        mapping = relay.name_map(body)
        self.assertEqual(mapping["Read"], "Read")
        self.assertEqual(mapping[relay.gemini_name("a-b")], "a-b")
        self.assertEqual(len(mapping), 2)


class SchemaTests(unittest.TestCase):
    def test_unknown_keys_dropped_and_rewritten(self):
        schema = {
            "type": "object",
            "$schema": "http://json-schema.org/draft-07/schema#",
            "properties": {
                "mode": {"const": "fast"},
                "count": {"type": "integer", "exclusiveMinimum": 0, "exclusiveMaximum": 10, "default": 1},
                "tags": {"type": "array", "items": {"type": "string", "pattern": "^x"}},
            },
            "additionalProperties": False,
            "required": ["mode"],
        }
        self.assertEqual(relay.clean_schema(schema), {
            "type": "object",
            "properties": {
                "mode": {"enum": ["fast"]},
                "count": {"type": "integer", "minimum": 0, "maximum": 10},
                "tags": {"type": "array", "items": {"type": "string"}},
            },
            "additionalProperties": False,
            "required": ["mode"],
        })

    def test_bool_bounds_are_not_numbers(self):
        self.assertEqual(relay.clean_schema({"exclusiveMinimum": True}), {})

    def test_any_of(self):
        self.assertEqual(relay.clean_schema({"anyOf": [{"type": "string", "x": 1}, {"type": "null"}]}), {"anyOf": [{"type": "string"}, {"type": "null"}]})


class TicketTests(unittest.TestCase):
    def setUp(self):
        relay.forget_all()
        self.addCleanup(relay.forget_all)

    def test_same_inputs_same_ticket(self):
        first = relay.ticket_for("key", "gemini-3.5-flash", "high")
        self.assertEqual(first, relay.ticket_for("key", "gemini-3.5-flash", "high"))
        self.assertNotEqual(first, relay.ticket_for("key", "gemini-3.5-flash", "low"))
        self.assertTrue(first.startswith("jarvis-relay-"))
        secret = "AIzaSecretKeyValue"
        self.assertNotIn(secret, relay.ticket_for(secret, "m"))  # the key itself never leaves in the ticket

    def test_unknown_thinking_falls_back_to_low(self):
        ticket = relay.ticket_for("key", "m", "max")
        self.assertEqual(relay.route_for({"authorization": f"Bearer {ticket}"}), Route("key", "m", "low"))

    def test_empty_key_rejected(self):
        with self.assertRaises(ValueError):
            relay.ticket_for("", "m")

    def test_route_lookup(self):
        ticket = relay.ticket_for("key", "m")
        self.assertEqual(relay.route_for({"authorization": f"Bearer {ticket}"}).key, "key")
        self.assertEqual(relay.route_for({"x-api-key": ticket}).model, "m")
        self.assertIsNone(relay.route_for({"authorization": "Bearer wrong"}))
        self.assertIsNone(relay.route_for({}))

    def test_base_url_needs_a_port(self):
        relay.set_port(0)
        with self.assertRaises(RuntimeError):
            relay.base_url()
        relay.set_port(8123)
        self.addCleanup(relay.set_port, 0)
        self.assertEqual(relay.base_url(), "http://127.0.0.1:8123/relay/gemini")


class ThinkingTests(unittest.TestCase):
    def test_lite_needs_medium(self):
        self.assertEqual(relay.thinking_level(Route("k", "gemini-3.5-flash-lite", "low")), "medium")
        self.assertEqual(relay.thinking_level(Route("k", "gemini-3.5-flash-lite", "high")), "high")
        self.assertEqual(relay.thinking_level(Route("k", "gemini-3.5-flash", "low")), "low")


class CandidatesTests(unittest.TestCase):
    def setUp(self):
        relay._resting.clear()
        self.addCleanup(relay._resting.clear)

    def test_other_models_are_never_swapped(self):
        self.assertEqual(relay.candidates(Route("k", "gemini-3.5-pro")), ["gemini-3.5-pro"])

    def test_siblings_follow_and_resting_ones_are_skipped(self):
        route = Route("k", "gemini-3.1-flash-lite")
        self.assertEqual(relay.candidates(route, now=0), ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite", "gemini-3-flash-preview"])
        relay._resting[("k", "gemini-3.1-flash-lite")] = 100.0
        self.assertEqual(relay.candidates(route, now=50), ["gemini-3.5-flash-lite", "gemini-3-flash-preview"])
        for name in relay.SIBLINGS:
            relay._resting[("k", name)] = 100.0
        self.assertEqual(relay.candidates(route, now=50), ["gemini-3.1-flash-lite"])  # all resting: the chosen one


def google(status: str, message: str, *details) -> str:
    return json.dumps({"error": {"status": status, "message": message, "details": list(details)}})


class GoogleErrorTests(unittest.TestCase):
    def test_parse_details(self):
        raw = google(
            "RESOURCE_EXHAUSTED", "Quota  exceeded",
            {"@type": "type.googleapis.com/google.rpc.QuotaFailure", "violations": [{"quotaId": "GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]},
            {"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "12s"},
            {"@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": "RATE_LIMIT_EXCEEDED"},
        )
        error = relay.parse_google_error(429, raw.encode())
        self.assertEqual(error.code, "RESOURCE_EXHAUSTED")
        self.assertEqual(error.message, "Quota exceeded")
        self.assertEqual(error.retry_delay, 12.0)
        self.assertEqual(error.reasons, ["RATE_LIMIT_EXCEEDED"])
        self.assertTrue(error.daily)
        self.assertTrue(error.free_tier)

    def test_parse_list_and_plain_text(self):
        error = relay.parse_google_error(400, "[" + google("INVALID_ARGUMENT", "bad") + "]")
        self.assertEqual(error.code, "INVALID_ARGUMENT")
        plain = relay.parse_google_error(502, b"<html>Bad Gateway</html>")
        self.assertEqual(plain.message, "<html>Bad Gateway</html>")
        self.assertEqual(plain.code, "")

    def test_mapping(self):
        daily = relay.relay_error(relay.GoogleError(429, quotas=["GenerateRequestsPerDay-FreeTier"]), "m")
        self.assertEqual((daily.status, daily.kind), (400, "invalid_request_error"))
        self.assertIn("free daily limit", str(daily))
        minute = relay.relay_error(relay.GoogleError(429, retry_delay=7.0), "m")
        self.assertEqual((minute.status, minute.kind, minute.retry_after), (429, "rate_limit_error", 7.0))
        self.assertEqual(relay.relay_error(relay.GoogleError(429), "m").retry_after, 10.0)
        bad_key = relay.relay_error(relay.GoogleError(400, reasons=["API_KEY_INVALID"]), "m")
        self.assertIn("API key not valid", str(bad_key))
        self.assertIn("model_not_found", str(relay.relay_error(relay.GoogleError(404), "m")))
        self.assertIn("insufficient credits", str(relay.relay_error(relay.GoogleError(402), "m")))
        self.assertIn("PERMISSION_DENIED", str(relay.relay_error(relay.GoogleError(403, message="denied"), "m")))
        self.assertIn("region", str(relay.relay_error(relay.GoogleError(400, message="User location is not supported"), "m")))
        busy = relay.relay_error(relay.GoogleError(503), "m")
        self.assertEqual((busy.status, busy.kind), (529, "overloaded_error"))
        other = relay.relay_error(relay.GoogleError(400, code="INVALID_ARGUMENT", message="x"), "m")
        self.assertEqual(other.status, 400)
        self.assertIn("INVALID_ARGUMENT", str(other))


if __name__ == "__main__":
    unittest.main()

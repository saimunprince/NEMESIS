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


def _picture(tag: str) -> dict:
    return {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": tag}}


def _result(number: int, name: str, tags: list[str]) -> list[dict]:
    return [
        {"role": "assistant", "content": [{"type": "tool_use", "id": f"t{number}", "name": name, "input": {}}]},
        {"role": "user", "content": [{"type": "tool_result", "tool_use_id": f"t{number}",
                                      "content": [{"type": "text", "text": f"result {number}"}, *(_picture(tag) for tag in tags)]}]},
    ]


def _history(*results: tuple[str, list[str]]) -> list[dict]:
    messages: list[dict] = [{"role": "user", "content": "do it"}]
    for number, (name, tags) in enumerate(results):
        messages += _result(number, name, tags)
    return messages


def _sent(messages: list[dict], tags: list[str]) -> list[str]:
    out = json.dumps(relay.build_contents(messages))
    return [tag for tag in tags if f'"{tag}"' in out]


class KeptPicturesTests(unittest.TestCase):
    """KEEP_IMAGES, and the screen tools' changed parts (`[screen] changed_part`, off by default)."""

    CLICK = relay.SCREEN_PREFIX + "left_click"
    LOOK = relay.SCREEN_PREFIX + "screenshot"
    ZOOM = relay.SCREEN_PREFIX + "zoom"

    def test_the_prefix_is_the_screen_tools_own(self):
        from jarvis_voice import screen

        self.assertEqual(relay.SCREEN_PREFIX, screen.PREFIX)

    def test_without_a_part_the_count_is_the_old_one(self):
        # Whole pictures, a zoom, another tool with two pictures: only the newest KEEP_IMAGES pictures go, as before.
        shapes = [
            [(self.LOOK, ["A"]), (self.CLICK, ["B"]), (self.CLICK, ["C"]), (self.CLICK, ["D"]), (self.CLICK, ["E"])],
            [(self.LOOK, ["A"]), (self.ZOOM, ["B"]), (self.CLICK, ["C"]), (self.ZOOM, ["D"]), (self.CLICK, ["E"])],
            [(self.LOOK, ["A"]), ("mcp__images__make", ["B", "C"]), (self.CLICK, ["D"]), ("Read", ["E", "F"])],
            [(self.LOOK, ["A"]), (self.CLICK, ["B"])],
            [(self.CLICK, ["A", "B", "C"]), (self.CLICK, ["D"]), ("Read", ["E"])],
        ]
        for results in shapes:
            messages = _history(*results)
            tags = [tag for _name, group in results for tag in group]
            total = relay._image_count(messages)  # noqa: SLF001
            self.assertEqual(total, len(tags))
            old = set(range(1, max(0, total - relay.KEEP_IMAGES) + 1))
            self.assertEqual(relay.dropped_images(messages, relay.KEEP_IMAGES), old, results)
            self.assertEqual(_sent(messages, tags), tags[-relay.KEEP_IMAGES:], results)

    def test_a_part_and_its_overview_count_as_one_and_the_whole_picture_stays(self):
        messages = _history(
            (self.LOOK, ["WHOLE"]), (self.CLICK, ["PART1", "OVER1"]), (self.CLICK, ["PART2", "OVER2"]), (self.CLICK, ["PART3", "OVER3"]),
        )
        tags = ["WHOLE", "PART1", "OVER1", "PART2", "OVER2", "PART3", "OVER3"]
        self.assertEqual(_sent(messages, tags), tags)
        self.assertEqual(relay.dropped_images(messages, relay.KEEP_IMAGES), set())

    def test_pictures_older_than_the_whole_picture_still_give_way(self):
        messages = _history(
            (self.LOOK, ["OLD1"]), (self.ZOOM, ["OLD2"]), (self.CLICK, ["OLD3"]),
            (self.LOOK, ["WHOLE"]), (self.CLICK, ["PART1", "OVER1"]), (self.CLICK, ["PART2", "OVER2"]), (self.CLICK, ["PART3", "OVER3"]),
        )
        tags = ["OLD1", "OLD2", "OLD3", "WHOLE", "PART1", "OVER1", "PART2", "OVER2", "PART3", "OVER3"]
        self.assertEqual(_sent(messages, tags), tags[3:])
        out = json.dumps(relay.build_contents(messages))
        self.assertEqual(out.count(relay.OLD_IMAGE), 3)

    def test_a_zoom_between_is_not_taken_for_the_whole_picture(self):
        messages = _history(
            (self.LOOK, ["WHOLE"]), (self.CLICK, ["PART1", "OVER1"]), (self.ZOOM, ["ZOOM1"]), (self.ZOOM, ["ZOOM2"]),
            (self.CLICK, ["PART2", "OVER2"]),
        )
        # Newest three: PART2, ZOOM2, ZOOM1. PART2 rests on PART1 and WHOLE: both stay.
        tags = ["WHOLE", "PART1", "OVER1", "ZOOM1", "ZOOM2", "PART2", "OVER2"]
        self.assertEqual(_sent(messages, tags), tags)
        messages += _result(9, self.ZOOM, ["ZOOM3"]) + _result(10, self.ZOOM, ["ZOOM4"]) + _result(11, self.ZOOM, ["ZOOM5"])
        # No part is among the newest three any more: nothing before them is held.
        self.assertEqual(_sent(messages, tags + ["ZOOM3", "ZOOM4", "ZOOM5"]), ["ZOOM3", "ZOOM4", "ZOOM5"])

    def test_a_new_whole_picture_ends_what_the_older_parts_hold(self):
        messages = _history(
            (self.LOOK, ["WHOLE1"]), (self.CLICK, ["PART1", "OVER1"]), (self.LOOK, ["WHOLE2"]), (self.CLICK, ["A"]), (self.CLICK, ["B"]),
            (self.CLICK, ["PART2", "OVER2"]),
        )
        tags = ["WHOLE1", "PART1", "OVER1", "WHOLE2", "A", "B", "PART2", "OVER2"]
        self.assertEqual(_sent(messages, tags), ["A", "B", "PART2", "OVER2"])   # PART2 rests on B, which is among the newest three

    def test_at_most_one_chain_more_than_the_old_count(self):
        from jarvis_voice.vision import frames

        chain = [(self.LOOK, ["W"])] + [(self.CLICK, [f"P{n}", f"O{n}"]) for n in range(frames.PART_MAX_IN_A_ROW)]
        messages = _history(*(chain * 6))
        units = relay._picture_units(messages)  # noqa: SLF001
        dropped = relay.dropped_images(messages, relay.KEEP_IMAGES)
        kept_groups = 0
        number = 0
        for _kind, count in units:
            if number + 1 not in dropped:
                kept_groups += 1
            number += count
        self.assertLessEqual(kept_groups, relay.KEEP_IMAGES + frames.PART_MAX_IN_A_ROW)

    def test_another_tools_two_pictures_are_not_a_part(self):
        messages = _history(("mcp__images__make", ["A"]), ("mcp__images__make", ["B", "C"]), ("mcp__images__make", ["D", "E"]))
        self.assertEqual(_sent(messages, ["A", "B", "C", "D", "E"]), ["C", "D", "E"])


if __name__ == "__main__":
    unittest.main()

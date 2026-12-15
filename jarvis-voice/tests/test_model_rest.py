"""A model out of its day's requests stays out across engine restarts (gemini_relay, plan R7)."""

import calendar
import json
import os
import tempfile
import time
import unittest
from unittest import mock

from jarvis_voice import gemini_relay as relay


def utc(ts: str) -> float:
    return calendar.timegm(time.strptime(ts, "%Y-%m-%d %H:%M"))


class PacificMidnightTest(unittest.TestCase):
    def test_winter_and_summer(self):
        self.assertEqual(relay.next_pacific_midnight(utc("2026-12-15 11:20")), utc("2026-12-16 08:00"))
        self.assertEqual(relay.next_pacific_midnight(utc("2026-07-01 06:59")), utc("2026-07-01 07:00"))
        self.assertEqual(relay.next_pacific_midnight(utc("2026-07-01 07:01")), utc("2026-07-02 07:00"))

    def test_daylight_time_switch(self):
        self.assertEqual(relay.next_pacific_midnight(utc("2026-03-08 09:59")), utc("2026-03-09 08:00"))
        self.assertEqual(relay.next_pacific_midnight(utc("2026-03-08 10:01")), utc("2026-03-09 07:00"))


class SavedRestTest(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp()
        env = mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": self.home})
        env.start()
        self.addCleanup(env.stop)
        relay._resting.clear()
        self.addCleanup(relay._resting.clear)
        relay._daily_loaded.clear()
        self.addCleanup(relay._daily_loaded.clear)
        self.route = relay.Route(key="test-key-not-real", model="gemini-3.5-flash-lite")

    def daily_error(self):
        return relay.GoogleError(status=429, code="RESOURCE_EXHAUSTED", message="", quotas=["GenerateRequestsPerDayPerProjectPerModel-FreeTier"])

    def test_daily_limit_is_saved_without_the_key_and_read_by_the_next_engine(self):
        error = self.daily_error()
        self.assertTrue(error.daily)
        relay._rest(self.route, "gemini-3.5-flash-lite", error)
        raw = open(os.path.join(self.home, relay.DAILY_FILE), encoding="utf-8").read()
        self.assertNotIn("test-key-not-real", raw)
        saved = json.loads(raw)
        self.assertEqual(list(saved.values())[0].keys(), {"gemini-3.5-flash-lite"})
        # A new engine run: nothing in memory, the file says the model is out.
        relay._resting.clear()
        relay._daily_loaded.clear()
        self.assertEqual(relay.candidates(self.route)[0], "gemini-3.1-flash-lite")
        self.assertNotIn("gemini-3.5-flash-lite", relay.candidates(self.route))

    def test_expired_rest_is_ignored(self):
        path = os.path.join(self.home, relay.DAILY_FILE)
        with open(path, "w", encoding="utf-8") as f:
            json.dump({relay._fingerprint("test-key-not-real"): {"gemini-3.5-flash-lite": time.time() - 5}}, f)
        self.assertEqual(relay.candidates(self.route)[0], "gemini-3.5-flash-lite")

    def test_no_home_no_file(self):
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": ""}):
            relay._rest(self.route, "gemini-3.5-flash-lite", self.daily_error())
        self.assertFalse(os.path.exists(os.path.join(self.home, relay.DAILY_FILE)))


if __name__ == "__main__":
    unittest.main()


class CachedTokensTest(unittest.TestCase):
    def test_gemini_cache_is_reported_apart(self):
        self.assertEqual(
            relay._usage({"promptTokenCount": 27597, "cachedContentTokenCount": 24203, "candidatesTokenCount": 8}),
            {"input_tokens": 3394, "output_tokens": 8, "cache_read_input_tokens": 24203},
        )
        self.assertEqual(relay._usage({"promptTokenCount": 10, "candidatesTokenCount": 2}), {"input_tokens": 10, "output_tokens": 2})

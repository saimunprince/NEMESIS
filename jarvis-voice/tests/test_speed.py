"""speed.py: per-answer timing, numbers only (plan M1)."""

import unittest
from types import SimpleNamespace as NS

from jarvis_voice import speed


def breakdown(total, parts, measured="user_silence", tools=()):
    return NS(
        total_secs=total,
        measured_from=NS(value=measured),
        contributions=[NS(key=k, duration_secs=v) for k, v in parts],
        function_calls=[NS(duration_secs=t) for t in tools],
    )


class SpeedTest(unittest.TestCase):
    def setUp(self):
        speed.reset()

    def test_compact_keeps_numbers_and_part_names(self):
        row = speed.record(breakdown(2.345, [("vad_wait", 0.2), ("llm_ttfb", 1.5), ("tts_ttfb", 0.6), ("llm_ttfb", 0.045)], tools=[0.3]))
        self.assertEqual(row, {"total_ms": 2345, "from": "user_silence", "parts": {"vad_wait": 200, "llm_ttfb": 1545, "tts_ttfb": 600}, "tools_ms": 300})
        self.assertEqual(speed.line(row), "2345 ms (llm_ttfb 1545, tts_ttfb 600, vad_wait 200)")

    def test_bad_breakdown_is_ignored(self):
        self.assertIsNone(speed.record(NS(total_secs=None)))
        self.assertIsNone(speed.record(object()))
        self.assertEqual(speed.report(), {"turns": 0})

    def test_report_medians_without_greetings(self):
        speed.record(breakdown(9.0, [("x", 9.0)], measured="client_connected"))
        for t in (1.0, 2.0, 3.0, 10.0):
            speed.record(breakdown(t, [("llm_ttfb", t / 2)]))
        r = speed.report()
        self.assertEqual(r["turns"], 4)
        self.assertEqual(r["median_ms"], 2500)
        self.assertEqual(r["last_ms"], 10000)
        self.assertEqual(r["p90_ms"], 10000)
        self.assertEqual(r["parts"], {"llm_ttfb": 1250})

    def test_keeps_only_the_last_answers(self):
        for i in range(speed.KEEP + 5):
            speed.record(breakdown(1.0, []))
        self.assertEqual(speed.report()["turns"], speed.KEEP)


if __name__ == "__main__":
    unittest.main()

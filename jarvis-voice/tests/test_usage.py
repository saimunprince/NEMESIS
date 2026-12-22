"""usage.py: JSON-lines usage log (whitelisted fields only) and totals(days)."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from jarvis_voice import usage  # noqa: E402

DAY = 86400.0


class UsageTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.now = time.mktime((2026, 12, 2, 12, 0, 0, 0, 0, -1))

    def tearDown(self):
        self.tmp.cleanup()

    def lines(self):
        out = []
        for path in sorted(self.root.glob("usage-*.jsonl")):
            out += [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]
        return out

    def test_record_writes_whitelisted_fields(self):
        entry = usage.record("Ollama", "qwen3:8b", kind="summary", input_tokens=120, output_tokens=30,
                             duration_ms=900, now=self.now, root=self.root)
        self.assertIsNotNone(entry)
        [stored] = self.lines()
        # The whole whitelist (plan I4 added cache_read_tokens and rung: numbers, like the rest).
        self.assertEqual(set(stored), {"ts", "provider", "model", "kind", "ok", "input_tokens", "output_tokens", "cache_read_tokens",
                                       "cost_usd", "duration_ms", "rung"})
        self.assertEqual(stored["provider"], "ollama")
        self.assertEqual(stored["model"], "qwen3:8b")
        self.assertIsNone(stored["cost_usd"])
        self.assertTrue((self.root / "usage-2026-12.jsonl").exists())

    def test_never_stores_free_text(self):
        secret = "my prompt says hello world please"
        usage.record(secret, secret, kind=secret, now=self.now, root=self.root)
        raw = (self.root / "usage-2026-12.jsonl").read_text(encoding="utf-8")
        self.assertNotIn(" ", json.loads(raw)["model"])
        self.assertNotIn("hello world", raw)
        self.assertEqual(json.loads(raw)["kind"], "other")
        # record() takes no free-text argument at all.
        with self.assertRaises(TypeError):
            usage.record("anthropic", "m", prompt="hi", root=self.root)  # type: ignore[call-arg]

    def test_unknown_counts_are_null(self):
        usage.record("anthropic", "m", input_tokens="lots", output_tokens=-4, cost_usd="?", duration_ms=None,
                     now=self.now, root=self.root)
        [stored] = self.lines()
        self.assertIsNone(stored["input_tokens"])
        self.assertIsNone(stored["output_tokens"])
        self.assertIsNone(stored["cost_usd"])
        self.assertIsNone(stored["duration_ms"])

    def test_totals(self):
        usage.record("anthropic", "a", kind="voice_turn", input_tokens=100, output_tokens=10, cost_usd=0.01,
                     duration_ms=1000, now=self.now - 1 * DAY, root=self.root)
        usage.record("anthropic", "a", kind="work", input_tokens=50, output_tokens=5, cost_usd=0.02,
                     duration_ms=500, now=self.now - 2 * DAY, root=self.root)
        usage.record("ollama", "q", kind="summary", input_tokens=None, output_tokens=7, ok=False,
                     duration_ms=100, now=self.now - 3 * DAY, root=self.root)
        usage.record("anthropic", "a", kind="voice_turn", input_tokens=999, now=self.now - 40 * DAY, root=self.root)

        result = usage.totals(30, now=self.now, root=self.root)
        self.assertEqual(result["calls"], 3)
        self.assertEqual(result["ok"], 2)
        self.assertEqual(result["input_tokens"], 150)
        self.assertEqual(result["output_tokens"], 22)
        self.assertAlmostEqual(result["cost_usd"], 0.03)
        self.assertEqual(result["duration_ms"], 1600)
        self.assertEqual(result["by_provider"]["anthropic"]["calls"], 2)
        self.assertIsNone(result["by_provider"]["ollama"]["cost_usd"])
        self.assertEqual(result["by_kind"]["summary"]["output_tokens"], 7)

        week = usage.totals(1.5, now=self.now, root=self.root)
        self.assertEqual(week["calls"], 1)

        everything = usage.totals(60, now=self.now, root=self.root)
        self.assertEqual(everything["calls"], 4)  # spans the October/November/December files

    def test_torn_line_is_skipped(self):
        usage.record("anthropic", "a", now=self.now, root=self.root)
        with open(self.root / "usage-2026-12.jsonl", "a", encoding="utf-8") as handle:
            handle.write('{"ts": 1, "prov')
        self.assertEqual(usage.totals(1, now=self.now, root=self.root)["calls"], 1)

    def test_empty_totals(self):
        result = usage.totals(7, now=self.now, root=self.root)
        self.assertEqual(result["calls"], 0)
        self.assertIsNone(result["cost_usd"])

    def test_default_folder_is_data_root(self):
        with mock.patch.dict(os.environ, {"JARVIS_DATA_DIR": str(self.root)}):
            self.assertEqual(usage.usage_dir(), self.root / "usage")
            usage.record("ollama", "q", now=self.now)
            self.assertEqual(usage.totals(1, now=self.now)["calls"], 1)

    def test_unwritable_folder_returns_none(self):
        blocker = self.root / "file"
        blocker.write_text("x")
        self.assertIsNone(usage.record("ollama", "q", now=self.now, root=blocker / "sub"))


if __name__ == "__main__":
    unittest.main()

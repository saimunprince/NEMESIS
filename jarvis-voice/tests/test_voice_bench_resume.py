"""run.py writes each result to a .jsonl as it goes and can resume from it (fake Whisper, no models)."""

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

BENCH = Path(__file__).resolve().parents[2] / "tools" / "voice-bench"
sys.path.insert(0, str(BENCH))

import benchlib as bl  # noqa: E402
import run  # noqa: E402

ITEMS = [
    {"id": "en01", "category": "english", "lang": "en", "text": "open the calculator"},
    {"id": "bn01", "category": "bangla", "lang": "bn", "text": "কেমন আছো"},
]


class FakeWhisper:
    loads = []

    def __init__(self, name, language="", threads=4, root=None):
        FakeWhisper.loads.append((name, language))


def fake_decode(recognizer, samples, rate):
    return "open the calculator", "open the calculator", "en"


class TestPartialResults(unittest.TestCase):
    def setUp(self):
        FakeWhisper.loads = []
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / "audio"
        for item in ITEMS:
            for variant in ("clean", "noise"):
                bl.write_wav(bl.clip_path("tts", variant, item["id"], self.root), np.zeros(8000, dtype=np.float32))
        self.partial = Path(self.tmp.name) / "tts-partial.jsonl"
        self.patches = [
            mock.patch.object(bl, "whisper_installed", lambda name, root=None: True),
            mock.patch.object(bl, "load_whisper", FakeWhisper),
            mock.patch.object(bl, "decode", fake_decode),
        ]
        for patch in self.patches:
            patch.start()

    def tearDown(self):
        for patch in self.patches:
            patch.stop()
        self.tmp.cleanup()

    def go(self, variants, resume=False, models=("base",)):
        return run.run(ITEMS, "tts", list(models), list(variants), threads=1, log=lambda *_: None, root=self.root,
                       partial=self.partial, resume=resume)

    def test_each_clip_is_appended(self):
        report = self.go(["clean"])
        rows, loads = run.read_partial(self.partial)
        # en01: auto + en; bn01: auto + bn.
        self.assertEqual(len(report["rows"]), 4)
        self.assertEqual(sorted(run.row_key(r) for r in rows), sorted(run.row_key(r) for r in report["rows"]))
        self.assertEqual(set(loads), {"base/auto", "base/bn", "base/en"})

    def test_resume_skips_done_clips_and_unneeded_loads(self):
        self.go(["clean"])
        FakeWhisper.loads = []
        report = self.go(["clean", "noise"], resume=True)
        self.assertEqual(len(report["rows"]), 8)
        self.assertEqual(len({run.row_key(r) for r in report["rows"]}), 8)
        lines = [line for line in self.partial.read_text(encoding="utf-8").splitlines() if '"model"' in line]
        self.assertEqual(len(lines), 8)  # the 4 clean results were not decoded again
        FakeWhisper.loads = []
        self.go(["clean", "noise"], resume=True)
        self.assertEqual(FakeWhisper.loads, [])  # everything done: no model is loaded

    def test_without_resume_starts_fresh(self):
        self.go(["clean"])
        self.go(["noise"])
        rows, _ = run.read_partial(self.partial)
        self.assertEqual({r["variant"] for r in rows}, {"noise"})

    def test_torn_last_line_is_ignored(self):
        self.go(["clean"])
        with open(self.partial, "a", encoding="utf-8") as handle:
            handle.write('{"model": "base", "mode": "au')
        rows, _ = run.read_partial(self.partial)
        self.assertEqual(len(rows), 4)
        report = self.go(["clean"], resume=True)
        self.assertEqual(len(report["rows"]), 4)

    def test_report_only_builds_tables_from_the_file(self):
        self.go(["clean", "noise"])
        out = Path(self.tmp.name)
        with mock.patch.object(bl, "load_dataset", lambda *a: ITEMS), mock.patch("sys.stdout"):
            self.assertEqual(run.main(["--report-only", "--models", "base", "--variants", "clean,noise", "--out", str(out)]), 0)
        report = json.loads((out / "tts-latest.json").read_text(encoding="utf-8"))
        self.assertEqual(len(report["rows"]), 8)
        text = (out / "tts-latest.md").read_text(encoding="utf-8")
        self.assertIn("## By audio variant, Language = Auto", text)
        self.assertIn("| noise |", text)


if __name__ == "__main__":
    unittest.main()

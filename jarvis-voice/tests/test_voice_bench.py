"""The offline speech benchmark (tools/voice-bench): metrics, dataset, audio helpers, runner."""

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

BENCH = Path(__file__).resolve().parents[2] / "tools" / "voice-bench"
sys.path.insert(0, str(BENCH))

import benchlib as bl  # noqa: E402


class TestMetrics(unittest.TestCase):
    def test_wer_basics(self):
        self.assertEqual(bl.wer("open the calculator app", "open the calculator app"), 0.0)
        self.assertAlmostEqual(bl.wer("open the calculator app", "open calculator app"), 0.25)  # one deletion
        self.assertAlmostEqual(bl.wer("stop the music", "stop the magic now"), 2 / 3)  # sub + insert
        self.assertEqual(bl.wer_counts("a b c", ""), (3, 3))

    def test_wer_ignores_case_and_punctuation(self):
        self.assertEqual(bl.wer("What is the weather like today?", "what is the weather, like today"), 0.0)

    def test_cer_bangla(self):
        self.assertEqual(bl.cer("গানটা বন্ধ করো।", "গানটা বন্ধ করো"), 0.0)
        errors, total = bl.cer_counts("করো", "কর")
        self.assertEqual((errors, total), (1, 3))

    def test_bangla_digits_normalised(self):
        self.assertEqual(bl.normalize("১২ তারিখ"), "12 তারিখ")

    def test_edit_distance(self):
        self.assertEqual(bl.edit_distance(list("kitten"), list("sitting")), 3)
        self.assertEqual(bl.edit_distance([], list("abc")), 3)

    def test_empty_reference(self):
        self.assertEqual(bl.wer("", ""), 0.0)
        self.assertEqual(bl.wer("", "hello"), 1.0)

    def test_transliteration(self):
        self.assertEqual(bl.bengali_to_latin("কেমন"), "kemon")
        self.assertEqual(bl.bengali_to_latin("আবহাওয়া"), "abohaoya")
        self.assertEqual(bl.bengali_to_latin("বন্ধ"), "bondh")

    def test_roman_cer_is_script_blind(self):
        # The same words in Bengali, Devanagari and Latin letters score close to zero.
        self.assertLess(bl.roman_cer("লাইটটা বন্ধ করো", "লাইটটা বন্ধ করো"), 0.01)
        self.assertLess(bl.roman_cer("বন্ধ করো", "बंध करो"), 0.35)
        self.assertLess(bl.roman_cer("আজকে কেমন", "ajke kemon"), 0.25)
        self.assertGreater(bl.roman_cer("আজকে কেমন", "what is the time"), 0.5)

    def test_bengali_share(self):
        self.assertEqual(bl.bengali_share("কেমন"), 1.0)
        self.assertEqual(bl.bengali_share("kemon"), 0.0)
        self.assertEqual(bl.bengali_share(""), 0.0)

    def test_lang_check(self):
        self.assertTrue(bl.expected_lang_ok("bn", "bn"))
        self.assertTrue(bl.expected_lang_ok("en", "<|en|>"))
        self.assertFalse(bl.expected_lang_ok("bn", "hi"))
        self.assertTrue(bl.expected_lang_ok("mixed", "en"))
        self.assertFalse(bl.expected_lang_ok("mixed", "ur"))

    def test_hex_tokens_rejoin_split_letters(self):
        # "বা" is e0a6ac e0a6be; Whisper may emit it as two tokens split mid-letter.
        real, app = bl.texts_from_hex_tokens(["20e0a6", "ace0a6be"])
        self.assertEqual(real, "বা")
        self.assertNotEqual(app, "বা")  # what sherpa's per-token decoding leaves

    def test_hex_tokens_file_uses_shared_helper(self):
        import base64

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "models"
            folder, _enc, _dec, tokens = bl.WHISPER["base"]
            (root / folder).mkdir(parents=True)
            (root / folder / tokens).write_text(base64.b64encode(" বা".encode()).decode() + " 0\n", encoding="utf-8")
            path = bl.hex_tokens_file("base", root, Path(tmp) / "cache")
            token = base64.b64decode(path.read_text(encoding="utf-8").split()[0]).decode()
            self.assertEqual(bytes.fromhex(token).decode(), " বা")
            self.assertEqual(path.parent, Path(tmp) / "cache")


class TestDataset(unittest.TestCase):
    def test_dataset_is_valid(self):
        items = bl.load_dataset()
        self.assertGreaterEqual(len(items), 55)
        self.assertEqual({item["category"] for item in items}, set(bl.CATEGORIES))
        self.assertEqual({item["lang"] for item in items}, set(bl.LANGS))

    def test_validation_catches_problems(self):
        bad = {"items": [
            {"id": "bn01", "category": "bangla", "lang": "bn", "text": "hello"},
            {"id": "bn01", "category": "bangla", "lang": "bn", "text": "কেমন"},
            {"id": "x", "category": "nope", "lang": "en", "text": "hi"},
            {"id": "mx01", "category": "banglish", "lang": "mixed", "text": "only english"},
            {"id": "en01", "category": "english", "lang": "en"},
        ]}
        problems = " | ".join(bl.validate_dataset(bad))
        for expected in ("Bengali script only", "duplicate id", "id must look like", "unknown category", "lang mixed needs", "missing text"):
            self.assertIn(expected, problems)
        self.assertEqual(bl.validate_dataset({"items": []}), ["'items' must be a non-empty list"])

    def test_script_segments(self):
        self.assertEqual(
            bl.script_segments("Jarvis, আজকে weather কেমন?"),
            [("en", "Jarvis,"), ("bn", "আজকে"), ("en", "weather"), ("bn", "কেমন?")],
        )
        self.assertEqual(bl.script_segments("আমার phone এর battery"), [("bn", "আমার"), ("en", "phone"), ("bn", "এর"), ("en", "battery")])


class TestAudio(unittest.TestCase):
    def test_noise_hits_the_snr(self):
        t = np.arange(16000) / 16000
        clean = (0.3 * np.sin(2 * np.pi * 220 * t)).astype(np.float32)
        noisy = bl.add_noise(clean, 15.0, seed=1)
        self.assertAlmostEqual(bl.snr_db(clean, noisy), 15.0, delta=0.2)
        np.testing.assert_array_equal(noisy, bl.add_noise(clean, 15.0, seed=1))  # reproducible

    def test_wav_round_trip(self):
        samples = (0.5 * np.sin(np.linspace(0, 100, 8000))).astype(np.float32)
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "a" / "x.wav"
            bl.write_wav(path, samples)
            back, rate = bl.read_wav(path)
        self.assertEqual(rate, 16000)
        self.assertLess(float(np.max(np.abs(back - samples))), 1e-3)


@unittest.skipUnless(bl.whisper_installed("base") and bl.voices_installed(), "offline speech models are not installed")
class TestRunnerOnTinySamples(unittest.TestCase):
    """make_audio + run.py end to end on 2 lines, Whisper base only (about 10 s)."""

    def test_two_samples(self):
        import make_audio
        import run

        items = [i for i in bl.load_dataset() if i["id"] in ("en01", "cm09")]
        with tempfile.TemporaryDirectory() as folder:
            audio_root = Path(folder) / "audio"
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(make_audio.main(["--only", "en01,cm09", "--out", str(audio_root)]), 0)
            self.assertTrue(bl.clip_path("tts", "noise", "cm09", audio_root).exists())
            report = run.run(items, "tts", ["base"], ["clean"], threads=2, log=lambda *_: None, root=audio_root)
            text = run.markdown(report)
            json.dumps(report, ensure_ascii=False)
        rows = report["rows"]
        # en01: auto + en; cm09 (Bangla): auto + bn.
        self.assertEqual(sorted((r["id"], r["mode"]) for r in rows), [("cm09", "auto"), ("cm09", "bn"), ("en01", "auto"), ("en01", "en")])
        english = next(r for r in rows if r["id"] == "en01" and r["mode"] == "en")
        self.assertLessEqual(english["wer"][0] / english["wer"][1], 0.34)  # clean TTS English: near perfect
        self.assertGreater(english["decode_secs"], 0)
        self.assertIn("| base | auto |", text)


if __name__ == "__main__":
    unittest.main()

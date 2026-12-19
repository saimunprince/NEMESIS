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


# ── The harness (bench.py, manifest.py, engines.py, scoring.py, intent.mjs) ─────────────────

import shutil  # noqa: E402

import bench  # noqa: E402
import engines as en  # noqa: E402
import manifest as mf  # noqa: E402
import record  # noqa: E402
import scoring as sc  # noqa: E402

NODE = shutil.which("node")


class TestBengaliNormalisation(unittest.TestCase):
    def test_zero_width_joiners_do_not_split_words(self):
        self.assertEqual(bl.normalize("র‍্যাব"), bl.normalize("র্যাব"))
        self.assertEqual(len(bl.normalize("র‍্যাব").split()), 1)

    def test_khanda_ta_old_spelling(self):
        self.assertEqual(bl.normalize("হঠাত্‌"), bl.normalize("হঠাৎ"))

    def test_ya_with_nukta_one_spelling(self):
        self.assertEqual(bl.normalize("য়"), bl.normalize("য়"))
        self.assertEqual(bl.wer("আবহাওয়া", "আবহাওয়া"), 0.0)

    def test_tolerant_wer_folds_spelling_variants_only(self):
        self.assertEqual(bl.wer_counts("রাতের খাবারে কী রান্না", "রাতের খাবারে কি রান্না"), (1, 4))
        self.assertEqual(sc.wer_tolerant_counts("রাতের খাবারে কী রান্না", "রাতের খাবারে কি রান্না"), (0, 4))
        self.assertEqual(sc.wer_tolerant_counts("কী রান্না", "কী খাবার"), (1, 2))


class TestDatasetLabels(unittest.TestCase):
    def test_labels_in_the_dataset(self):
        items = {i["id"]: i for i in bl.load_dataset()}
        self.assertEqual(bl.command_label(items["qc01"]), "quick:key/volume_up")
        self.assertEqual(bl.command_label(items["en01"]), "brain")  # unlabelled = brain
        quick = [i for i in items.values() if bl.command_label(i) != "brain"]
        self.assertGreaterEqual(len(quick), 18)
        self.assertEqual({i["lang"] for i in quick}, {"bn", "en", "mixed"})

    def test_bad_labels_are_caught(self):
        data = {"items": [
            {"id": "aa01", "category": "commands", "lang": "en", "text": "Volume up", "command": "volume_up"},
            {"id": "aa02", "category": "commands", "lang": "en", "text": "Call Rahim", "keywords": "Rahim"},
            {"id": "aa03", "category": "commands", "lang": "en", "text": "Mute", "command": "quick:key/mute"},
        ]}
        problems = bl.validate_dataset(data)
        self.assertEqual(len(problems), 2, problems)
        self.assertTrue(any("aa01" in p and "command" in p for p in problems))
        self.assertTrue(any("aa02" in p and "keywords" in p for p in problems))

    def test_wake_set_is_valid(self):
        items = mf.load_wake_set()
        self.assertTrue(any(i["wake"] for i in items))
        self.assertTrue(any(not i["wake"] for i in items))
        self.assertEqual(mf.validate_wake_set({"items": [{"id": "wk01", "text": "x", "lang": "en"}]}), ["wk01: wake must be true or false"])


class TestMixedAndKeywords(unittest.TestCase):
    def test_words_through_by_language(self):
        ref = "আজকে office এ অনেক কাজ ছিল"
        perfect = sc.words_through(ref, ref)
        self.assertEqual(perfect, {"bn": [5, 5], "en": [1, 1]})
        # Bangla heard in Latin letters still counts; the lost English word does not.
        latin = sc.words_through(ref, "ajke e onek kaj chilo")
        self.assertEqual(latin["en"], [0, 1])
        self.assertGreaterEqual(latin["bn"][0], 4)
        english_only = sc.words_through(ref, "today office work")
        self.assertEqual(english_only["en"], [1, 1])
        self.assertLessEqual(english_only["bn"][0], 1)

    def test_keywords(self):
        self.assertEqual(sc.keyword_hits(["Rahim", "WhatsApp"], "send a message to rahim on whats app"), [2, 2])
        self.assertEqual(sc.keyword_hits(["10", "minutes"], "set a timer for ten minutes"), [1, 2])
        self.assertEqual(sc.keyword_hits(["সাকিব"], "call sakib and tanvir"), [1, 1])


def _clip(key, text, lang, command="brain", condition="quiet", kind="utterance", wake=None, keywords=()):
    return {"key": key, "path": None, "kind": kind, "item": key, "speaker": "s01", "mic": "laptop", "condition": condition,
            "distance": "", "synthetic": False, "text": text, "lang": lang, "command": command, "keywords": list(keywords),
            "wake": wake, "category": "commands"}


class FakeAsr(en.AsrEngine):
    name = "fake-asr"
    description = "test double"

    def __init__(self, answers):
        self.answers = answers
        self.loads = []

    def load(self, setting):
        self.loads.append(setting)

    def transcribe(self, samples, rate, setting):
        return en.Transcript(self.answers.get(round(samples.size / rate, 1), ""), "en")


class FakeWake(en.WakeEngine):
    name = "fake-wake"

    def spot(self, samples, rate):
        return ["HEY_JARVIS"] if samples.size / rate > 1.05 else []


class TestHarnessWithFakes(unittest.TestCase):
    """bench.run_asr / run_wake + scoring on fake engines and silent clips told apart by length."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def wav(self, name, secs):
        path = self.root / name
        bl.write_wav(path, np.zeros(int(secs * bl.SAMPLE_RATE), dtype=np.float32))
        return path

    def test_report_names_windows_11_by_build(self):
        # platform.release() says "10" on Windows 11; the build number decides.
        self.assertEqual(bench.os_name("Windows", "10", "10.0.26300"), "Windows 11 (build 26300)")
        self.assertEqual(bench.os_name("Windows", "10", "10.0.22000"), "Windows 11 (build 22000)")
        self.assertEqual(bench.os_name("Windows", "10", "10.0.19045"), "Windows 10 (build 19045)")
        self.assertEqual(bench.os_name("Windows", "10", "odd"), "Windows 10")
        self.assertEqual(bench.os_name("Linux", "6.8.0-45-generic", "#45-Ubuntu"), "Linux 6.8.0-45-generic")
        self.assertTrue(bench.machine().startswith(bench.os_name() + " · "))

    def test_asr_rows_settings_routes_and_report(self):
        clips = [_clip("a", "Volume up.", "en", "quick:key/volume_up"), _clip("b", "ভলিউম বাড়াও।", "bn", "quick:key/volume_up"),
                 _clip("c", "Tell me a story.", "en"), _clip("d", "আজকে office এ অনেক কাজ ছিল।", "mixed", condition="fan")]
        for clip, secs in zip(clips, (0.5, 0.6, 0.7, 0.8)):
            clip["path"] = self.wav(clip["key"] + ".wav", secs)
        fake = FakeAsr({0.5: "volume up", 0.6: "bholiyum barao", 0.7: "mute", 0.8: "ajke office e onek kaj chilo"})
        rows, loads = bench.run_asr(clips, [fake], ["auto", "bn", "en"], log=lambda *_: None)
        self.assertEqual(sorted((r["key"], r["setting"]) for r in rows),
                         [("a", "auto"), ("a", "en"), ("b", "auto"), ("b", "bn"), ("c", "auto"), ("c", "en"),
                          ("d", "auto"), ("d", "bn"), ("d", "en")])
        self.assertEqual(set(loads), {"fake-asr/auto", "fake-asr/bn", "fake-asr/en"})

        table = {"volume up": "quick:key/volume_up", "mute": "quick:key/mute", "ভলিউম বাড়াও।": "quick:key/volume_up", "Volume up.": "quick:key/volume_up"}
        why = sc.add_routes(rows, route_fn=lambda lines: ([table.get(line, "brain") for line in lines], ""))
        self.assertEqual(why, "")
        s = sc.summarize_asr([r for r in rows if r["setting"] == "auto"])
        self.assertEqual(s["command_clips"], 2)
        self.assertEqual(s["command_acc"], 0.5)        # a right, b heard in Latin letters is not matched
        self.assertEqual(s["command_ceiling"], 1.0)    # both are matched on the perfect transcript
        self.assertEqual(s["brain_clips"], 2)
        self.assertEqual(s["false_command"], 0.5)      # "mute" heard for a story request
        self.assertEqual(s["mixed_en_words"], 1.0)
        self.assertGreater(s["mixed_bn_words"], 0.6)
        self.assertAlmostEqual(s["en_wer"], 4 / 6)      # a: 0 of 2 words wrong, c: 4 of 4 -> pooled 4/6
        self.assertEqual(s["lang_id"], 0.75)           # detected "en": right for a, c, d (Banglish), wrong for b
        self.assertNotIn("lang_id", summary_for(rows, "en"))  # a forced setting is not language ID

        report = {"set": "t", "synthetic": True, "when": "now", "machine": "m", "commit": "c", "clip_count": 4,
                  "notes": [], "asr_rows": rows, "load_secs": loads}
        text = sc.markdown(report)
        self.assertIn("SYNTHETIC AUDIO", text)
        self.assertIn("| fake-asr | auto | 4* | 0 |", text)
        self.assertIn("## By condition", text)
        self.assertIn("Command misses", text)
        report["synthetic"] = False
        self.assertNotIn("SYNTHETIC AUDIO", sc.markdown(report))

    def test_routes_failure_is_reported_not_guessed(self):
        rows = [{"command": "brain", "ref": "x", "hyp": "y"}]
        self.assertEqual(sc.add_routes(rows, route_fn=lambda lines: (None, "node is not on PATH")), "node is not on PATH")
        self.assertNotIn("route_hyp", rows[0])
        self.assertNotIn("command_acc", sc.summarize_asr([dict(rows[0], lang="en", wer=[0, 1], wer_tolerant=[0, 1], roman_cer=[0, 1],
                                                                 words={"bn": [0, 0], "en": [1, 1]}, audio_secs=1, decode_secs=0.1)]))

    def test_wake_rows_and_rates(self):
        clips = [_clip("w1", "Hey Jarvis", "en", kind="wake", wake=True), _clip("w2", "Travis", "en", kind="wake", wake=False),
                 _clip("w3", "Jars", "en", kind="wake", wake=False), _clip("bg", None, None, kind="background")]
        for clip, secs in zip(clips, (1.2, 1.1, 0.5, 2.0)):
            clip["path"] = self.wav(clip["key"] + ".wav", secs)
        rows = bench.run_wake(clips, [FakeWake()], log=lambda *_: None)
        s = sc.summarize_wake(rows)
        self.assertEqual((s["wake_clips"], s["hit_rate"]), (1, 1.0))
        self.assertEqual((s["not_wake_clips"], s["false_wakes"], s["false_wake_rate"]), (2, 1, 0.5))
        self.assertEqual(s["background_wakes"], 1)
        self.assertAlmostEqual(s["false_wakes_per_hour"], 1 / (2.0 / 3600))
        text = sc.markdown({"set": "t", "synthetic": False, "when": "", "machine": "", "commit": "", "clip_count": 4, "wake_rows": rows})
        self.assertIn("## Wake word", text)
        self.assertIn("| fake-wake | w2 | no wake | HEY_JARVIS |", text)


def summary_for(rows, setting):
    return sc.summarize_asr([r for r in rows if r["setting"] == setting])


class TestManifest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_example_manifest_resolves(self):
        records = mf.read_manifest(mf.RECORDINGS_DIR / "manifest.example.jsonl")
        clips, problems = mf.resolve(records, mf.RECORDINGS_DIR, check_files=False)
        self.assertEqual(problems, [])
        self.assertEqual([c["kind"] for c in clips], ["utterance", "utterance", "utterance", "wake", "background"])
        qc02 = clips[0]
        self.assertEqual((qc02["lang"], qc02["command"]), ("bn", "quick:key/volume_up"))
        self.assertEqual(clips[2]["command"], "brain")
        self.assertIs(clips[3]["wake"], True)
        self.assertFalse(mf.is_synthetic(clips))

    def test_problems_are_named(self):
        records = [
            {"_line": 1, "file": "a.wav", "kind": "utterance", "item": "zz99", "speaker": "s01", "mic": "laptop", "condition": "quiet", "synthetic": False},
            {"_line": 2, "file": "b.wav", "kind": "utterance", "text": "hi", "lang": "en", "speaker": "Speaker One", "mic": "laptop", "condition": "quiet", "synthetic": False},
            {"_line": 3, "file": "../c.wav", "kind": "wake", "wake": True, "speaker": "s01", "mic": "laptop", "condition": "quiet", "synthetic": False},
            {"_line": 4, "file": "d.wav", "kind": "utterance", "item": "en01", "speaker": "s01", "mic": "laptop", "condition": "quiet", "synthetic": False},
        ]
        clips, problems = mf.resolve(records, self.root)
        self.assertEqual(clips, [])
        joined = "\n".join(problems)
        self.assertIn("zz99 is not in dataset.json", joined)
        self.assertIn("speaker must be a short lowercase label", joined)
        self.assertIn("inside the manifest's folder", joined)
        self.assertIn("line 4 (d.wav): file not found", joined)

    def test_a_non_string_item_is_named_not_a_crash(self):
        base = {"speaker": "s01", "mic": "laptop", "condition": "quiet", "synthetic": False}
        records = [
            dict(base, _line=1, file="a.wav", kind="utterance", item=["qc01"]),
            dict(base, _line=2, file="b.wav", kind="wake", item={"id": "wk01"}),
            dict(base, _line=3, file="c.wav", kind="utterance", item=7),
        ]
        clips, problems = mf.resolve(records, self.root)
        self.assertEqual(clips, [])
        self.assertEqual(len(problems), 3)
        for number, problem in enumerate(problems, 1):
            self.assertTrue(problem.startswith(f"line {number} "), problem)
            self.assertIn("item must be an id like qc01", problem)

    def test_synthetic_and_human_never_mix(self):
        bl.write_wav(self.root / "a.wav", np.zeros(1600, dtype=np.float32))
        bl.write_wav(self.root / "b.wav", np.zeros(1600, dtype=np.float32))
        base = {"kind": "utterance", "item": "en01", "speaker": "s01", "mic": "laptop", "condition": "quiet"}
        clips, problems = mf.resolve([dict(base, file="a.wav", synthetic=False), dict(base, file="b.wav", synthetic=True)], self.root)
        self.assertEqual(clips, [])
        self.assertTrue(any("mixes synthetic and human" in p for p in problems))

    def test_record_py_lines_are_valid_manifest_lines(self):
        path = record.labelled_path("s01", "usb-headset", "fan", "qc02", root=self.root)
        bl.write_wav(path, np.zeros(3200, dtype=np.float32))
        record.add_to_manifest(record.manifest_record(path, "utterance", "qc02", "s01", "usb-headset", "fan", "near", root=self.root), root=self.root)
        record.add_to_manifest(record.manifest_record(path, "utterance", "qc02", "s01", "usb-headset", "fan", root=self.root), root=self.root)  # a redo
        clips, problems = mf.load(self.root / "manifest.jsonl")
        self.assertEqual(problems, [])
        self.assertEqual(len(clips), 1)  # the redo replaced the line
        self.assertEqual((clips[0]["mic"], clips[0]["condition"], clips[0]["distance"]), ("usb-headset", "fan", ""))
        self.assertEqual(clips[0]["key"], "s01/usb-headset-fan/qc02.wav")

    def test_generated_sets_are_marked_synthetic(self):
        bl.write_wav(bl.clip_path("tts", "noise", "en01", self.root), np.zeros(1600, dtype=np.float32))
        bl.write_wav(bl.clip_path("tts-wake", "clean", "wk01", self.root), np.zeros(1600, dtype=np.float32))
        speech = mf.synthetic_speech(self.root)
        wake = mf.synthetic_wake(self.root)
        self.assertEqual([(c["item"], c["condition"]) for c in speech], [("en01", "pink-15db")])
        self.assertEqual([c["item"] for c in wake], ["wk01"])
        self.assertTrue(mf.is_synthetic(speech + wake))


class TestEngines(unittest.TestCase):
    def test_discovery_and_default_choice(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / "sherpa-onnx-whisper-tiny"
            folder.mkdir()
            for name in ("tiny-encoder.int8.onnx", "tiny-decoder.int8.onnx", "tiny-tokens.txt"):
                (folder / name).write_bytes(b"")
            (Path(tmp) / "sherpa-onnx-whisper-base").mkdir()
            found = en.discover(Path(tmp))
            names = [e.name for e in found]
            self.assertEqual(names, ["app-offline-base", "app-offline-small", "whisper-base", "whisper-tiny", "app-kws"])
            tiny = next(e for e in found if e.name == "whisper-tiny")
            self.assertTrue(tiny.default)
            self.assertFalse(next(e for e in found if e.name == "whisper-base").default)
            self.assertIsNotNone(en.whisper_files(folder))
            self.assertIsNone(en.whisper_files(Path(tmp) / "sherpa-onnx-whisper-base"))
            ok, why = found[0].available()
            self.assertFalse(ok)
            self.assertIn("not installed", why)
            self.assertEqual(en.unknown_names(found, ["whisper-tiny", "vosk"]), ["vosk"])

    def test_engine_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            adapter = Path(tmp) / "adapter.py"
            adapter.write_text(
                "import engines\n"
                "class Echo(engines.AsrEngine):\n"
                "    name = 'echo'\n"
                "    def transcribe(self, samples, rate, setting):\n"
                "        return engines.Transcript('hello')\n"
                "ENGINES = [Echo()]\n", encoding="utf-8")
            found = en.load_engine_file(adapter)
            chosen, notes = en.pick(found, [], "asr")
            self.assertEqual([e.name for e in chosen], ["echo"])
            bad = Path(tmp) / "bad.py"
            bad.write_text("ENGINES = [1]\n", encoding="utf-8")
            with self.assertRaises(ValueError):
                en.load_engine_file(bad)


@unittest.skipUnless(NODE, "node is not on PATH")
class TestAppMatcherBridge(unittest.TestCase):
    """intent.mjs runs the app's own quickCommands.ts: labels agree with it on the perfect transcripts."""

    def test_routes_of_labelled_references(self):
        items = [i for i in bl.load_dataset() if "command" in i]
        answer, why = sc.routes([i["text"] for i in items])
        self.assertEqual(why, "")
        agree = {i["id"]: route == i["command"] for i, route in zip(items, answer)}
        # cm09 "গানটা বন্ধ করো" was a gap of the matcher on 19 Dec (the -টা form of গান), kept as a finding.
        self.assertLessEqual({k for k, ok in agree.items() if not ok}, {"cm09"})
        self.assertTrue(all(ok for k, ok in agree.items() if k.startswith("qc")))
        self.assertEqual(sc.routes(["tell me a story"])[0], ["brain"])


SYNTH_READY = bl.voices_installed() and bl.whisper_installed("base")


@unittest.skipUnless(SYNTH_READY, "offline voices or Whisper base not installed")
class TestHarnessOnSyntheticAudio(unittest.TestCase):
    """End to end on generated audio (SYNTHETIC: checks the plumbing, not quality): the app's own
    offline ears and wake word through bench.run_asr / run_wake."""

    def test_app_engines_on_two_generated_clips(self):
        import make_audio

        voices = {"en": bl.load_voice("en"), "bn": bl.load_voice("bn")}
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            speech, wake = root / "qc13.wav", root / "wk01.wav"
            bl.write_wav(speech, make_audio.synth(voices, "What time is it?", 1.0))
            bl.write_wav(wake, make_audio.synth(voices, "Hey Jarvis.", 1.0))
            clip = _clip("qc13", "What time is it?", "en", "quick:time")
            clip["path"], clip["synthetic"] = speech, True
            app = en.AppOffline("base")
            ok, why = app.available()
            if not ok:
                self.skipTest(why)
            rows, _loads = bench.run_asr([clip], [app], ["en"], log=lambda *_: None)
            self.assertEqual(len(rows), 1)
            self.assertLessEqual(rows[0]["wer"][0], 1, rows[0]["hyp"])
            kws = en.AppKws()
            if kws.available()[0]:
                wake_clip = _clip("wk01", "Hey Jarvis.", "en", kind="wake", wake=True)
                wake_clip["path"] = wake
                wake_rows = bench.run_wake([wake_clip], [kws], log=lambda *_: None)
                self.assertTrue(wake_rows[0]["hits"], "the wake word did not fire on a generated 'Hey Jarvis'")


if __name__ == "__main__":
    unittest.main()

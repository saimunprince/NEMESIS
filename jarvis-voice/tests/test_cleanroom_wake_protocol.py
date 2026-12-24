"""Clean-room black-box tests for wake_word_bg.py (docs/cleanroom/wake-word.md).

Only the module's public behaviour and the names the spec lists are used. No microphone, no
network, no real model: fakes stand in for sherpa-onnx, the microphone and the recognizer.
"""

from __future__ import annotations

import importlib.util
import json
import os
import struct
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / "wake_word_bg.py"

_spec = importlib.util.spec_from_file_location("wake_word_bg_cleanroom", SCRIPT)
wake = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(wake)

try:
    import numpy as np
except ImportError:  # pragma: no cover - the voice runtime ships numpy
    np = None


def capture(test):
    """Replace wake.emit with a list collector for the duration of a test."""
    lines = []
    test.addCleanup(setattr, wake, "emit", wake.emit)
    wake.emit = lines.append
    return lines


def with_names(test, *names):
    test.addCleanup(setattr, wake, "CUSTOM_NAMES", wake.CUSTOM_NAMES)
    wake.CUSTOM_NAMES = set(names)


def _varint(n: int) -> bytes:
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def _field(num: int, wire: int, payload: bytes) -> bytes:
    key = _varint((num << 3) | wire)
    if wire == 2:
        return key + _varint(len(payload)) + payload
    return key + payload


def _piece(text: str, score: float, kind: int = 1) -> bytes:
    body = _field(1, 2, text.encode("utf-8")) + _field(2, 5, struct.pack("<f", score))
    if kind != 1:
        body += _field(3, 0, _varint(kind))
    return _field(1, 2, body)


def bpe_bytes(pieces, model_type: int = 1) -> bytes:
    trainer = _field(3, 0, _varint(model_type))
    data = _field(2, 2, trainer)
    for text, score, kind in pieces:
        data += _piece(text, score, kind)
    return data


TOY_PIECES = [
    ("<unk>", 0.0, 2),          # not a normal piece: left out
    ("▁HE", -1.0, 1),
    ("Y", -1.0, 1),
    ("▁HEY", -0.5, 1),
    ("▁JA", -1.0, 1),
    ("R", -1.0, 1),
    ("VI", -1.0, 1),
    ("S", -1.0, 1),
    ("▁OK", -1.0, 1),
    ("▁", -3.0, 1),
    ("A", -2.0, 1), ("E", -2.0, 1), ("H", -2.0, 1), ("J", -2.0, 1), ("V", -2.0, 1), ("I", -2.0, 1),
    ("M", -2.0, 1), ("N", -2.0, 1),
]


class Constants(unittest.TestCase):
    def test_model_folder_and_files(self):
        self.assertEqual(wake.KWS_DIR, "sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01")
        self.assertEqual(set(wake.KWS_FILES), {"encoder", "decoder", "joiner", "tokens", "bpe"})
        self.assertEqual(wake.KWS_FILES["tokens"], "tokens.txt")
        self.assertEqual(wake.KWS_FILES["bpe"], "bpe.model")
        for key in ("encoder", "decoder", "joiner"):
            self.assertEqual(wake.KWS_FILES[key], f"{key}-epoch-12-avg-2-chunk-16-left-64.int8.onnx")
        self.assertEqual(wake.SAMPLE_RATE, 16000)

    def test_base_keywords_and_name_rules(self):
        self.assertEqual(
            [(p, b, t) for p, b, t in wake.keyword_phrases(set())],
            [("HEY JARVIS", 1.5, 0.20), ("OK JARVIS", 1.5, 0.20), ("JARVIS", 1.0, 0.25)],
        )
        phrases = wake.keyword_phrases({"zelda", "bob", "mariam"})
        self.assertEqual(phrases[3:], [("MARIAM", 1.0, 0.25), ("ZELDA", 1.0, 0.25)])  # sorted, >= 5 letters


class Emit(unittest.TestCase):
    def test_one_json_object_per_line(self):
        code = (
            "import importlib.util\n"
            f"s = importlib.util.spec_from_file_location('w', {str(SCRIPT)!r})\n"
            "w = importlib.util.module_from_spec(s); s.loader.exec_module(w)\n"
            "w.emit({'type': 'INFO', 'msg': 'a'}); w.emit({'type': 'ERROR', 'msg': 'b'})\n"
        )
        out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
        lines = out.stdout.strip().splitlines()
        self.assertEqual([json.loads(line) for line in lines], [{"type": "INFO", "msg": "a"}, {"type": "ERROR", "msg": "b"}])


class NamesFromArgv(unittest.TestCase):
    def names_for(self, *args):
        code = (
            "import importlib.util, json, sys\n"
            f"s = importlib.util.spec_from_file_location('w', {str(SCRIPT)!r})\n"
            "w = importlib.util.module_from_spec(s); s.loader.exec_module(w)\n"
            "print(json.dumps(sorted(w.CUSTOM_NAMES)))\n"
        )
        out = subprocess.run([sys.executable, "-c", code, *args], capture_output=True, text=True, timeout=60)
        return json.loads(out.stdout.strip().splitlines()[-1])

    def test_first_word_lower_case_and_at_least_three_letters(self):
        self.assertEqual(self.names_for("--name", "Ayesha Khan"), ["ayesha"])
        self.assertEqual(self.names_for("--name", "Al"), [])
        self.assertEqual(self.names_for("--name", "   "), [])
        self.assertEqual(self.names_for(), [])
        self.assertEqual(self.names_for("--name"), [])


class Matching(unittest.TestCase):
    def test_variants_only_with_no_name(self):
        with_names(self)
        for word in ("jarvis", "JARVIS", " jarvis ", "jarvisk", "jarviss", "stonik", "stdonic", "stonnick"):
            self.assertTrue(wake.is_wake_word(word), word)
        for word in ("travis", "jar", "sonic", "panic", ""):
            self.assertFalse(wake.is_wake_word(word), word)

    def test_short_name_needs_an_exact_match(self):
        with_names(self, "sam")
        self.assertTrue(wake.is_wake_word("Sam"))
        self.assertFalse(wake.is_wake_word("samm"))
        self.assertFalse(wake.is_wake_word("sa"))

    def test_find_trigger_word(self):
        with_names(self, "maria")
        self.assertEqual(wake.find_trigger_word(["ok", "Maria", "jarvis"]), "Maria")
        self.assertIsNone(wake.find_trigger_word(["hello", "there"]))
        self.assertIsNone(wake.find_trigger_word([]))

    def test_split_keeps_the_word_as_heard_and_strips_no_match(self):
        with_names(self)
        self.assertEqual(wake.split_wake_text("Jarvis  turn   on"), ("Jarvis", "turn on"))
        self.assertEqual(wake.split_wake_text("  plain text  "), (None, "plain text"))


class Bpe(unittest.TestCase):
    def write(self, data: bytes) -> str:
        fd, path = tempfile.mkstemp(suffix=".model")
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        self.addCleanup(os.remove, path)
        return path

    def test_load_reads_normal_pieces_only(self):
        vocab = wake.load_bpe(self.write(bpe_bytes(TOY_PIECES)))
        self.assertNotIn("<unk>", vocab)
        self.assertAlmostEqual(vocab["▁HEY"], -0.5, places=5)
        self.assertEqual(len(vocab), len(TOY_PIECES) - 1)

    def test_load_refuses_a_model_that_is_not_unigram(self):
        with self.assertRaises(ValueError):
            wake.load_bpe(self.write(bpe_bytes(TOY_PIECES, model_type=2)))

    def test_encode_picks_the_best_scoring_split(self):
        vocab = {t: s for t, s, k in TOY_PIECES if k == 1}
        self.assertEqual(wake.encode_bpe("hey jarvis", vocab), ["▁HEY", "▁JA", "R", "VI", "S"])
        self.assertEqual(wake.encode_bpe("HEY", vocab), ["▁HEY"])
        self.assertIsNone(wake.encode_bpe("xyz", vocab))

    def test_keywords_text_format(self):
        vocab = {t: s for t, s, k in TOY_PIECES if k == 1}
        text = wake.keywords_text([("HEY JARVIS", 1.5, 0.2), ("QQQ", 1.0, 0.25), ("JARVIS", 1.0, 0.25)], vocab)
        self.assertTrue(text.endswith("\n"))
        self.assertEqual(text.splitlines(), [
            "▁HEY ▁JA R VI S :1.5 #0.2 @HEY_JARVIS",   # a phrase the vocabulary cannot spell is skipped
            "▁JA R VI S :1.0 #0.25 @JARVIS",
        ])

    def test_write_keywords_file_is_a_temp_file(self):
        bpe = self.write(bpe_bytes(TOY_PIECES))
        path = wake.write_keywords_file({"bpe": bpe}, set())
        self.addCleanup(lambda: os.path.exists(path) and os.remove(path))
        name = os.path.basename(path)
        self.assertTrue(name.startswith("jarvis-wake-") and name.endswith(".txt"), name)
        self.assertEqual(os.path.dirname(os.path.abspath(path)), os.path.abspath(tempfile.gettempdir()))
        self.assertIn("@HEY_JARVIS", Path(path).read_text(encoding="utf-8"))


class FakeSpotter:
    def __init__(self, results):
        self.results = list(results)
        self.decoded = 0
        self.resets = 0
        self.accepted = []

    def create_stream(self, keywords=None):
        self.keywords = keywords
        return self

    def accept_waveform(self, rate, samples):
        self.accepted.append((rate, len(samples)))

    def is_ready(self, _stream):
        return bool(self.results)

    def decode_stream(self, _stream):
        self.decoded += 1

    def get_result(self, _stream):
        return self.results.pop(0)

    def reset_stream(self, _stream):
        self.resets += 1


class Spotter(unittest.TestCase):
    def test_feed_returns_fired_keywords_and_resets_after_each(self):
        sp = FakeSpotter(["", "HEY_JARVIS", "", "JARVIS"])
        self.assertEqual(wake.feed(sp, sp, [0.0] * 10), ["HEY_JARVIS", "JARVIS"])
        self.assertEqual(sp.accepted, [(16000, 10)])
        self.assertEqual(sp.resets, 2)
        self.assertEqual(sp.decoded, 4)

    @unittest.skipUnless(np is not None, "numpy missing")
    def test_spot_samples_frames_the_clip_with_quiet(self):
        sp = FakeSpotter([])
        wake.spot_samples(sp, np.zeros(16000, dtype=np.float32), chunk=1600, keywords="X")
        self.assertEqual(sp.keywords, "X")
        total = sum(n for _r, n in sp.accepted)
        self.assertEqual(total, 4800 + 16000 + 16000)   # 0.3 s before, 1 s after
        self.assertTrue(all(n <= 1600 for _r, n in sp.accepted))

    def test_make_spotter_settings(self):
        seen = {}
        fake = types.ModuleType("sherpa_onnx")
        fake.KeywordSpotter = lambda **kw: seen.update(kw) or "spotter"
        model = {"tokens": "t", "encoder": "e", "decoder": "d", "joiner": "j"}
        with mock.patch.dict(sys.modules, {"sherpa_onnx": fake}):
            self.assertEqual(wake.make_spotter(model, "kw.txt"), "spotter")
        self.assertEqual(seen["keywords_file"], "kw.txt")
        self.assertEqual((seen["tokens"], seen["encoder"], seen["decoder"], seen["joiner"]), ("t", "e", "d", "j"))
        self.assertEqual(seen["sample_rate"], 16000)
        self.assertEqual(seen["num_threads"], 1)
        self.assertEqual(seen["provider"], "cpu")
        self.assertEqual(seen["keywords_score"], 1.0)
        self.assertEqual(seen["keywords_threshold"], 0.25)
        self.assertEqual(seen["max_active_paths"], 4)
        self.assertEqual(seen["num_trailing_blanks"], 1)


class Problems(unittest.TestCase):
    def test_offline_problem_without_a_model_folder(self):
        # Wording is free; "model" and "not found" are what the self-check and the tests key on.
        empty = wake.offline_problem("")
        self.assertIn("model", empty)
        self.assertIn("not found", empty)
        with tempfile.TemporaryDirectory() as tmp:
            msg = wake.offline_problem(tmp)
            self.assertIn("not found", msg)
            self.assertIn(tmp, msg)

    def test_mic_problem_messages(self):
        with mock.patch.object(wake, "have_pyaudio", return_value=False), \
                mock.patch.object(wake, "have_sounddevice", return_value=False), \
                mock.patch.object(wake, "mic_recorder_command", return_value=None):
            msg = wake.mic_problem()
        self.assertIn("microphone", msg)   # main.js wakeReason() classes it by this word
        if sys.platform.startswith("linux"):
            self.assertIn("pw-record", msg)
        else:
            self.assertIn("node tools/setup-runtimes.js wake", msg)
        with mock.patch.object(wake, "have_pyaudio", return_value=True):
            self.assertIsNone(wake.mic_problem())

    def test_open_mic_order(self):
        with mock.patch.object(wake, "have_pyaudio", return_value=True), \
                mock.patch.object(wake, "PyAudioMic", side_effect=lambda r, c: ("pyaudio", r, c)):
            self.assertEqual(wake.open_mic(16000, 1600), ("pyaudio", 16000, 1600))
        with mock.patch.object(wake, "have_pyaudio", return_value=False), \
                mock.patch.object(wake, "have_sounddevice", return_value=False), \
                mock.patch.object(wake, "mic_recorder_command", return_value=None), \
                mock.patch.object(wake, "mic_problem", return_value="why not"):
            with self.assertRaises(OSError) as caught:
                wake.open_mic(16000, 1600)
            self.assertIn("why not", str(caught.exception))

    def test_silence_watch_limit_is_three_seconds(self):
        said = []
        watch = wake.SilenceWatch(100, report=lambda: said.append(1))
        watch.feed(b"\x00" * 2 * 299)
        self.assertEqual(said, [])
        watch.feed(b"\x00\x00")
        self.assertEqual(said, [1])
        watch.feed(b"\x00" * 1000)
        self.assertEqual(said, [1])
        self.assertTrue(wake.SILENT_MSG.startswith("MICROPHONE_SILENT: "))


class ChooseMode(unittest.TestCase):
    def test_env_names(self):
        with tempfile.TemporaryDirectory() as tmp:
            mode, reason = wake.choose_mode([], {"JARVIS_OFFLINE_MODELS": tmp})
        self.assertEqual(mode, "offline")
        self.assertIn("not found", reason)
        self.assertIn(tmp, reason)
        self.assertEqual(wake.choose_mode(["--mode", " ONLINE "], {}), ("online", "online mode requested"))

    def test_cli_mode_wins_over_env(self):
        mode, _ = wake.choose_mode(["--mode", "offline", "--models-dir", ""], {"JARVIS_WAKE_MODE": "online"})
        self.assertEqual(mode, "offline")

    def test_ready_reason(self):
        with mock.patch.object(wake, "offline_problem", return_value=None):
            self.assertEqual(wake.choose_mode([], {}), ("offline", "offline model ready"))


class OnlineLoopEvents(unittest.TestCase):
    class SR:
        class UnknownValueError(Exception):
            pass

        class RequestError(Exception):
            pass

    class Rec:
        def __init__(self, texts):
            self.texts = list(texts)

        def listen(self, source, phrase_time_limit=None):
            self.limit = phrase_time_limit
            if not self.texts:
                raise OSError("done")
            return "audio"

        def recognize_google(self, audio):
            item = self.texts.pop(0)
            if isinstance(item, BaseException):
                raise item
            return item

    def test_wake_word_event_shape(self):
        lines = capture(self)
        with_names(self)
        rec = self.Rec(["Hey Jarvis open mail", "no trigger here", self.SR.RequestError("x")])
        with self.assertRaises(OSError):
            wake.online_loop(rec, None, self.SR, sleep=lambda s: None)
        self.assertEqual(rec.limit, 10)
        self.assertEqual(lines[0], {"type": "WAKE_WORD", "text": "hey jarvis open mail", "command": "hey open mail", "mode": "online"})
        self.assertEqual(lines[1]["type"], "ERROR")
        self.assertTrue(lines[1]["msg"])  # wording free
        self.assertEqual(len(lines), 2)


class OfflineListen(unittest.TestCase):
    """listen_offline with fakes: start messages, events, keyword file cleanup, mic errors."""

    def setUp(self):
        if np is None:
            self.skipTest("numpy missing")
        self.lines = capture(self)
        self.kw_dir = tempfile.mkdtemp()
        self.kw_file = os.path.join(self.kw_dir, "kw.txt")
        Path(self.kw_file).write_text("x", encoding="utf-8")
        self.addCleanup(lambda: os.path.exists(self.kw_file) and os.remove(self.kw_file))
        self.addCleanup(os.rmdir, self.kw_dir)

    def run_with(self, mic, names=("maya", "jo", "bartholomew")):
        with_names(self, *names)
        spotter = FakeSpotter([])
        results = iter([["HEY_JARVIS"], [], ["BARTHOLOMEW"]])

        def fake_feed(_sp, _st, samples):
            return next(results, [])

        patches = [
            mock.patch.object(wake, "find_kws_model", return_value={"bpe": "b"}),
            mock.patch.object(wake, "write_keywords_file", return_value=self.kw_file),
            mock.patch.object(wake, "make_spotter", return_value=spotter),
            mock.patch.object(wake, "feed", side_effect=fake_feed),
            mock.patch.object(wake, "open_mic", side_effect=mic if isinstance(mic, BaseException) else (lambda r, c: mic)),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        with self.assertRaises(SystemExit) as caught:
            wake.listen_offline("models")
        return caught.exception.code

    class Mic:
        def __init__(self, reads):
            self.reads, self.closed, self.asked = reads, False, []

        def read(self, n, exception_on_overflow=False):
            self.asked.append(n)
            if self.reads <= 0:
                raise OSError("unplugged")
            self.reads -= 1
            return b"\x00\x00" * n

        def close(self):
            self.closed = True

    def test_events_and_messages(self):
        mic = self.Mic(3)
        code = self.run_with(mic)
        self.assertEqual(code, 1)
        self.assertTrue(mic.closed)
        self.assertEqual(set(mic.asked), {1600})          # 100 ms reads
        self.assertFalse(os.path.exists(self.kw_file))    # keywords file removed once the spotter has it
        types_ = [line["type"] for line in self.lines]
        self.assertEqual(types_[:2], ["INFO", "INFO"])
        self.assertIn("Hey Jarvis", self.lines[0]["msg"])
        self.assertIn("Bartholomew", self.lines[0]["msg"])
        self.assertNotIn("Ok Jarvis", self.lines[0]["msg"])
        self.assertIn("Jo, Maya", self.lines[1]["msg"])    # too short for offline: said once, sorted
        self.assertIn("Jo", self.lines[1]["msg"])
        self.assertIn("Hey Jarvis", self.lines[1]["msg"])
        wakes = [line for line in self.lines if line["type"] == "WAKE_WORD"]
        self.assertEqual(wakes, [
            {"type": "WAKE_WORD", "text": "hey jarvis", "command": "", "mode": "offline"},
            {"type": "WAKE_WORD", "text": "bartholomew", "command": "", "mode": "offline"},
        ])
        last = self.lines[-1]
        self.assertEqual(last["type"], "ERROR")
        self.assertTrue(last["msg"].startswith("MICROPHONE_ERROR: unplugged"), last["msg"])

    def test_mic_that_cannot_open(self):
        code = self.run_with(OSError("no device"), names=())
        self.assertEqual(code, 1)
        self.assertEqual(len(self.lines), 1)
        self.assertEqual(self.lines[0]["type"], "ERROR")
        self.assertTrue(self.lines[0]["msg"].startswith("MICROPHONE_ERROR: no device"))
        self.assertFalse(os.path.exists(self.kw_file))


class MainProcess(unittest.TestCase):
    def test_extra_site_is_appended_and_missing_model_exits_1(self):
        with tempfile.TemporaryDirectory() as models, tempfile.TemporaryDirectory() as site:
            code = (
                "import importlib.util, sys, json\n"
                f"s = importlib.util.spec_from_file_location('w', {str(SCRIPT)!r})\n"
                "w = importlib.util.module_from_spec(s); s.loader.exec_module(w)\n"
                "try:\n"
                f"    w.main(['--extra-site', {site!r} + __import__('os').pathsep + 'Z:/does/not/exist', '--models-dir', {models!r}])\n"
                "except SystemExit as e:\n"
                f"    print(json.dumps({{'code': e.code, 'appended': sys.path[-1] == {site!r}, 'missing': 'Z:/does/not/exist' in sys.path}}))\n"
            )
            out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
        lines = [json.loads(line) for line in out.stdout.strip().splitlines()]
        self.assertEqual(lines[0]["type"], "ERROR")
        self.assertTrue(lines[0]["msg"].startswith("OFFLINE_WAKE_UNAVAILABLE: "))
        self.assertIn("not found", lines[0]["msg"])
        self.assertEqual(lines[-1], {"code": 1, "appended": True, "missing": False})

    def test_online_without_speech_recognition_says_dependency_missing(self):
        code = (
            "import importlib.util, sys, json\n"
            "sys.modules['speech_recognition'] = None\n"
            f"s = importlib.util.spec_from_file_location('w', {str(SCRIPT)!r})\n"
            "w = importlib.util.module_from_spec(s); s.loader.exec_module(w)\n"
            "try:\n"
            "    w.main(['--mode', 'online'])\n"
            "except SystemExit as e:\n"
            "    print(json.dumps({'code': e.code}))\n"
        )
        out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
        lines = [json.loads(line) for line in out.stdout.strip().splitlines()]
        self.assertEqual(lines[0]["type"], "ERROR")
        self.assertTrue(lines[0]["msg"].startswith("DEPENDENCY_MISSING: "))
        self.assertEqual(lines[-1], {"code": 1})


if __name__ == "__main__":
    unittest.main()

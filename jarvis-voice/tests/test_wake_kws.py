"""Offline wake word (wake_word_bg.py at the repo root): keyword encoding, mode choice, and the real spotter.

The real-model tests run the sherpa-onnx keyword spotter on audio and are skipped when the
models are not installed (node tools/fetch-offline-models.js). The microphone itself is not
tested here.
"""

from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
MODELS = Path(os.environ.get("JARVIS_OFFLINE_MODELS") or REPO / "voice-runtime" / "models" / "offline")

_spec = importlib.util.spec_from_file_location("wake_word_bg", REPO / "wake_word_bg.py")
wake = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(wake)

KWS = wake.find_kws_model(str(MODELS))
KWS_ROOT = MODELS / wake.KWS_DIR
PIPER = MODELS / "vits-piper-en_US-lessac-medium-int8"

try:
    import numpy as np
    import sherpa_onnx
except ImportError:  # pragma: no cover - the voice runtime ships both
    np = sherpa_onnx = None

SPOTTER_READY = KWS is not None and sherpa_onnx is not None
TTS_READY = SPOTTER_READY and (PIPER / "en_US-lessac-medium.onnx").is_file()


class MicrophoneReader(unittest.TestCase):
    """Linux without PyAudio reads the microphone through the desktop's own recorder."""

    def test_recorder_order_and_format(self):
        have = lambda *names: (lambda name: f"/usr/bin/{name}" if name in names else None)  # noqa: E731
        if not sys.platform.startswith("linux"):
            self.assertIsNone(wake.mic_recorder_command(16000, have("pw-record", "arecord")))
            return
        self.assertEqual(wake.mic_recorder_command(16000, have("pw-record", "arecord"))[0], "pw-record")
        self.assertEqual(wake.mic_recorder_command(16000, have("parecord", "arecord"))[0], "parecord")
        command = wake.mic_recorder_command(16000, have("arecord"))
        self.assertEqual(command, ["arecord", "-q", "-t", "raw", "-f", "S16_LE", "-r", "16000", "-c", "1"])
        self.assertIsNone(wake.mic_recorder_command(16000, have()))

    def test_pipe_mic_reads_whole_chunks_and_reports_the_end(self):
        code = "import sys; sys.stdout.buffer.write(bytes(range(256)) * 20)"
        mic = wake.PipeMic([sys.executable, "-c", code], 16000)
        try:
            self.assertEqual(len(mic.read(1600)), 3200)   # 16-bit samples
            self.assertEqual(len(mic.read(900)), 1800)
            with self.assertRaises(OSError):
                mic.read(1600)                             # only 120 bytes left, then the recorder ends
        finally:
            mic.close()


class ParentWatch(unittest.TestCase):
    """The listener holds the microphone: it must end when the app that started it is gone."""

    SLEEPER = "import time; time.sleep(120)"

    def test_own_process_is_alive_and_no_pid_means_no_watch(self):
        self.assertTrue(wake.parent_alive(wake.open_parent(os.getpid())))
        self.assertIsNone(wake.open_parent(0))
        self.assertIsNone(wake.watch_parent(0))
        self.assertEqual(wake._parent_pid(["--parent-pid", "4321"], {}), 4321)
        self.assertEqual(wake._parent_pid([], {"JARVIS_WAKE_PARENT_PID": "77"}), 77)
        self.assertEqual(wake._parent_pid(["--parent-pid", "abc"], {}), 0)

    def test_a_dead_parent_is_noticed(self):
        parent = subprocess.Popen([sys.executable, "-c", self.SLEEPER])
        try:
            handle = wake.open_parent(parent.pid)
            self.assertTrue(wake.parent_alive(handle))
        finally:
            parent.kill()
            parent.wait(timeout=10)
        self.assertFalse(wake.parent_alive(handle))

    def test_listener_process_exits_and_stops_its_recorder_when_the_parent_dies(self):
        """End to end: a process watching a parent leaves by itself, and takes its recorder child with it."""
        parent = subprocess.Popen([sys.executable, "-c", self.SLEEPER])
        code = (
            "import importlib.util, sys, time\n"
            f"spec = importlib.util.spec_from_file_location('wake_word_bg', {str(REPO / 'wake_word_bg.py')!r})\n"
            "wake = importlib.util.module_from_spec(spec); spec.loader.exec_module(wake)\n"
            f"mic = wake.PipeMic([sys.executable, '-c', {self.SLEEPER!r}], 16000)\n"
            "print(mic._proc.pid, flush=True)\n"
            f"wake.watch_parent({parent.pid}, poll_s=0.1)\n"
            "time.sleep(120)\n"
        )
        listener = subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE, text=True)
        recorder = None
        try:
            recorder = wake.open_parent(int(listener.stdout.readline().strip()))
            self.assertTrue(wake.parent_alive(recorder))
            self.assertIsNone(listener.poll())          # still listening while the parent lives
            parent.kill()
            parent.wait(timeout=10)
            self.assertEqual(listener.wait(timeout=15), 0)
            deadline = time.monotonic() + 10
            while wake.parent_alive(recorder) and time.monotonic() < deadline:
                time.sleep(0.1)
            self.assertFalse(wake.parent_alive(recorder), "the recorder child was left running")
        finally:
            for proc in (parent, listener):
                if proc.poll() is None:
                    proc.kill()
            listener.stdout.close()


class KeywordEncoding(unittest.TestCase):
    @unittest.skipUnless(KWS and (KWS_ROOT / "keywords_raw.txt").is_file(), "wake word model not installed")
    def test_bpe_matches_the_models_own_keywords_file(self):
        """Our reader of bpe.model splits words exactly as sentencepiece did for the model's sample keywords."""
        vocab = wake.load_bpe(KWS["bpe"])
        raw = (KWS_ROOT / "keywords_raw.txt").read_text(encoding="utf-8").split("\n")
        expected = (KWS_ROOT / "keywords.txt").read_text(encoding="utf-8").split("\n")
        pairs = [(r.strip(), e.strip()) for r, e in zip(raw, expected) if r.strip()]
        self.assertGreaterEqual(len(pairs), 9)
        for text, pieces in pairs:
            self.assertEqual(" ".join(wake.encode_bpe(text, vocab)), pieces, text)

    @unittest.skipUnless(KWS, "wake word model not installed")
    def test_keywords_file_text(self):
        vocab = wake.load_bpe(KWS["bpe"])
        text = wake.keywords_text(wake.keyword_phrases({"ayesha"}), vocab)
        lines = text.strip().split("\n")
        self.assertIn("▁HE Y ▁JA R VI S :1.5 #0.2 @HEY_JARVIS", lines)
        self.assertTrue(any(line.endswith("@JARVIS") for line in lines))
        self.assertTrue(any(line.endswith("@AYESHA") for line in lines))
        # Every piece is a token the model knows.
        tokens = {line.split()[0] for line in Path(KWS["tokens"]).read_text(encoding="utf-8").splitlines() if line.strip()}
        for line in lines:
            for piece in line.split(" :")[0].split():
                self.assertIn(piece, tokens, line)

    def test_names_the_model_cannot_spell_are_left_out(self):
        phrases = [p for p, _b, _t in wake.keyword_phrases({"আয়েশা", "jarvis", "maya", "jasmine", "o'neil"})]
        self.assertIn("JASMINE", phrases)
        # Too short: "Maya" fired on "mayor" and "mayo" in tuning.
        self.assertNotIn("MAYA", phrases)
        self.assertEqual(phrases.count("JARVIS"), 1)
        self.assertFalse(any(not p.replace(" ", "").isascii() for p in phrases))
        self.assertNotIn("O'NEIL", phrases)

    def test_find_kws_model_needs_every_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertIsNone(wake.find_kws_model(tmp))
            self.assertIsNone(wake.find_kws_model(""))
            folder = Path(tmp) / wake.KWS_DIR
            folder.mkdir()
            for name in wake.KWS_FILES.values():
                (folder / name).write_bytes(b"")
            self.assertIsNotNone(wake.find_kws_model(tmp))
            (folder / wake.KWS_FILES["bpe"]).unlink()
            self.assertIsNone(wake.find_kws_model(tmp))


class ModeChoice(unittest.TestCase):
    def test_online_override(self):
        self.assertEqual(wake.choose_mode(["--mode", "online"], {})[0], "online")
        self.assertEqual(wake.choose_mode([], {"JARVIS_WAKE_MODE": "online"})[0], "online")

    def test_auto_never_goes_online_without_the_model(self):
        # Licence clean-up: the Google recognizer (built-in test key, GPL FLAC programs) is never
        # chosen by itself; auto without the model fails loudly like offline does.
        with tempfile.TemporaryDirectory() as tmp:
            mode, reason = wake.choose_mode(["--models-dir", tmp], {})
            self.assertEqual(mode, "offline")
            self.assertIn("not found", reason)

    def test_forced_offline_without_the_model_reports_why(self):
        with tempfile.TemporaryDirectory() as tmp:
            mode, reason = wake.choose_mode(["--mode", "offline", "--models-dir", tmp], {})
            self.assertEqual(mode, "offline")
            self.assertIn("not found", reason)

    @unittest.skipUnless(SPOTTER_READY, "wake word model or sherpa-onnx missing")
    def test_auto_picks_offline_when_everything_is_there(self):
        # main.js hands the wake runtime's site-packages (PyAudio) to the voice runtime's Python.
        extra = REPO / "wake-runtime" / "venv" / "Lib" / "site-packages"
        added = extra.is_dir() and str(extra) not in sys.path
        if added:
            sys.path.append(str(extra))
        try:
            if wake.mic_problem():
                self.skipTest("no microphone reader in this interpreter (PyAudio, or a recorder on Linux)")
            self.assertEqual(wake.choose_mode(["--models-dir", str(MODELS)], {}), ("offline", "offline model ready"))
        finally:
            if added:
                sys.path.remove(str(extra))

    def test_forced_offline_failure_is_one_json_error_line(self):
        """The process protocol main.js reads: JSON lines on stdout, exit 1 on a hard failure."""
        with tempfile.TemporaryDirectory() as tmp:
            out = subprocess.run(
                [sys.executable, str(REPO / "wake_word_bg.py"), "--mode", "offline", "--models-dir", tmp],
                capture_output=True, text=True, timeout=60,
            )
        self.assertEqual(out.returncode, 1)
        msg = json.loads(out.stdout.strip().splitlines()[-1])
        self.assertEqual(msg["type"], "ERROR")
        self.assertIn("OFFLINE_WAKE_UNAVAILABLE", msg["msg"])


class OnlineMatching(unittest.TestCase):
    """The online path matches words in a Google transcript against the name and "Jarvis"."""

    def with_names(self, *names):
        saved = wake.CUSTOM_NAMES
        wake.CUSTOM_NAMES = set(names)
        self.addCleanup(setattr, wake, "CUSTOM_NAMES", saved)

    def test_short_words_do_not_match_a_longer_name(self):
        self.with_names("theo", "anna", "andy")
        for word in ("the", "theory", "an", "ann", "and", "then", "answer"):
            self.assertFalse(wake.is_wake_word(word), word)
        for word in ("theo", "Anna", "andy", "annas", "theos"):
            self.assertTrue(wake.is_wake_word(word), word)

    def test_a_letter_more_or_less_on_a_long_name_still_matches(self):
        self.with_names("ayesha")
        for word in ("ayesha", "ayeshaa", "ayesh"):
            self.assertTrue(wake.is_wake_word(word), word)
        for word in ("aye", "ayes", "ayeshaaa"):
            self.assertFalse(wake.is_wake_word(word), word)

    def test_everyday_words_ending_in_nic_are_not_wake_words(self):
        self.with_names()
        for word in ("panic", "organic", "clinic", "electronic", "picnic", "mechanic", "nick", "stink", "chronic"):
            self.assertFalse(wake.is_wake_word(word), word)
        for word in ("jarvis", "Jarvis", "jarviss", "jarvisk", "stonik"):
            self.assertTrue(wake.is_wake_word(word), word)

    def test_the_trigger_is_removed_by_position_not_substring(self):
        self.with_names("anna")
        self.assertEqual(wake.split_wake_text("can anna open the door"), ("anna", "can open the door"))
        self.assertEqual(wake.split_wake_text("hey jarvis open chrome"), ("jarvis", "hey open chrome"))
        self.assertEqual(wake.split_wake_text("nothing to see"), (None, "nothing to see"))


class OnlineLoop(unittest.TestCase):
    """A dead microphone ends the online loop; transcription failures are retried after a pause."""

    class SR:
        class UnknownValueError(Exception):
            pass

        class RequestError(Exception):
            pass

    class Recognizer:
        def __init__(self, listens, results):
            self.listens, self.results = list(listens), list(results)

        def listen(self, source, phrase_time_limit=None):
            item = self.listens.pop(0)
            if isinstance(item, BaseException):
                raise item
            return item

        def recognize_google(self, audio):
            item = self.results.pop(0)
            if isinstance(item, BaseException):
                raise item
            return item

    def run_loop(self, listens, results):
        lines, sleeps = [], []
        saved = wake.emit
        wake.emit = lines.append
        try:
            with self.assertRaises(OSError) as caught:
                wake.online_loop(self.Recognizer(listens, results), None, self.SR, sleep=sleeps.append)
        finally:
            wake.emit = saved
        return lines, sleeps, caught.exception

    def test_a_dead_microphone_leaves_the_loop_at_once(self):
        lines, sleeps, error = self.run_loop([OSError("the recorder stopped")], [])
        self.assertEqual(lines, [])
        self.assertEqual(sleeps, [])
        self.assertIn("recorder stopped", str(error))

    def test_transcription_failures_back_off_and_keep_listening(self):
        lines, sleeps, _ = self.run_loop(
            ["a1", "a2", "a3", "a4", "a5", ValueError("odd"), OSError("unplugged")],
            [TimeoutError("read timed out"), self.SR.RequestError("down"), self.SR.UnknownValueError(),
             "hey jarvis what time is it", "panic at the clinic"],
        )
        self.assertEqual([line["type"] for line in lines], ["ERROR", "ERROR", "WAKE_WORD", "ERROR"])
        self.assertEqual(lines[2]["command"], "hey what time is it")
        self.assertEqual(len(sleeps), 3)


@unittest.skipUnless(SPOTTER_READY, "wake word model or sherpa-onnx missing")
class RealSpotter(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.keywords_file = wake.write_keywords_file(KWS, {"ayesha"})
        cls.spotter = wake.make_spotter(KWS, cls.keywords_file)
        cls.tts = None
        if TTS_READY:
            cls.tts = sherpa_onnx.OfflineTts(sherpa_onnx.OfflineTtsConfig(
                model=sherpa_onnx.OfflineTtsModelConfig(
                    vits=sherpa_onnx.OfflineTtsVitsModelConfig(
                        model=str(PIPER / "en_US-lessac-medium.onnx"),
                        tokens=str(PIPER / "tokens.txt"),
                        data_dir=str(PIPER / "espeak-ng-data"),
                    ),
                    num_threads=2,
                ),
            ))

    @classmethod
    def tearDownClass(cls):
        os.remove(cls.keywords_file)

    def say(self, text: str, speed: float = 1.0):
        """Piper speech at 16 kHz (linear resampling is enough for a test)."""
        audio = self.tts.generate(text, sid=0, speed=speed)
        x = np.asarray(audio.samples, dtype=np.float32)
        n = int(len(x) * wake.SAMPLE_RATE / audio.sample_rate)
        return np.interp(np.linspace(0, len(x) - 1, n), np.arange(len(x)), x).astype(np.float32)

    @unittest.skipUnless((KWS_ROOT / "test_wavs" / "test_keywords.txt").is_file(), "model test_wavs trimmed")
    def test_model_sample_wavs(self):
        import soundfile

        wavs = KWS_ROOT / "test_wavs"
        sample_keywords = "/".join((wavs / "test_keywords.txt").read_text(encoding="utf-8").split("\n")).strip("/")
        x0, _ = soundfile.read(str(wavs / "0.wav"), dtype="float32")
        x1, _ = soundfile.read(str(wavs / "1.wav"), dtype="float32")
        # With the model's own sample keywords it finds them...
        self.assertEqual(wake.spot_samples(self.spotter, x0, keywords=sample_keywords), ["LIGHT UP"])
        self.assertEqual(wake.spot_samples(self.spotter, x1, keywords=sample_keywords), ["LOVELY CHILD", "FOREVER"])
        # ...and our Jarvis keywords stay quiet on that ordinary speech.
        self.assertEqual(wake.spot_samples(self.spotter, x0), [])
        self.assertEqual(wake.spot_samples(self.spotter, x1), [])

    @unittest.skipUnless(TTS_READY, "piper English voice not installed")
    def test_hey_jarvis_triggers(self):
        # Any Jarvis keyword wakes the app. Piper's voice varies a little per run, so the
        # synthetic check asks for most speeds to wake, not every one (a real mic is the true test).
        woke = 0
        for speed in (0.9, 1.0, 1.2):
            hits = wake.spot_samples(self.spotter, self.say("Hey Jarvis, what time is it?", speed))
            self.assertTrue(set(hits) <= {"HEY_JARVIS", "JARVIS"}, hits)
            woke += bool(hits)
        self.assertGreaterEqual(woke, 2)
        hits = wake.spot_samples(self.spotter, self.say("Jarvis, open the browser."))
        self.assertTrue(set(hits) <= {"HEY_JARVIS", "JARVIS"}, hits)

    @unittest.skipUnless(TTS_READY, "piper English voice not installed")
    def test_ordinary_speech_does_not_trigger(self):
        for text in (
            "The weather today is sunny and warm.",
            "Hey, did you see the game last night?",
            "Travis and Marvin played chess while the mayor read about the harvest.",
            "His service was nervous and jarring.",
            "Asia is huge, I said yeah, a shade of blue.",
        ):
            self.assertEqual(wake.spot_samples(self.spotter, self.say(text)), [], text)


if __name__ == "__main__":
    unittest.main()

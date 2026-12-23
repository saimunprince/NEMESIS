"""The wake word's microphone readers (wake_word_bg.py, PY-17): sounddevice before the recorder pipe, and digital
silence said as a problem (a refused macOS Microphone permission gives zeros, not an error). No real microphone."""

from __future__ import annotations

import importlib.util
import unittest
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location("wake_word_bg_mic", REPO / "wake_word_bg.py")
wake = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(wake)


class FakeStream:
    def __init__(self, blocks, **kw):
        self.kw, self.blocks, self.started, self.closed = kw, list(blocks), False, False

    def start(self):
        self.started = True

    def read(self, samples):
        data = self.blocks.pop(0) if self.blocks else b"\x00\x00" * samples
        return memoryview(data), False

    def stop(self):
        self.started = False

    def close(self):
        self.closed = True


class FakeSoundDevice:
    def __init__(self, blocks=()):
        self.blocks = blocks
        self.stream = None

    def RawInputStream(self, **kw):  # noqa: N802 - sounddevice's own name
        self.stream = FakeStream(self.blocks, **kw)
        return self.stream


class SoundDeviceMicTest(unittest.TestCase):
    def test_opens_16_bit_mono_at_the_rate_and_reads_samples(self):
        sd = FakeSoundDevice([b"\x01\x00" * 4])
        mic = wake.SoundDeviceMic(16000, 1600, module=sd)
        self.assertEqual(sd.stream.kw, {"samplerate": 16000, "channels": 1, "dtype": "int16", "blocksize": 1600})
        self.assertTrue(sd.stream.started)
        self.assertEqual(mic.read(4), b"\x01\x00" * 4)
        mic.close()
        self.assertTrue(sd.stream.closed)

    def test_open_mic_prefers_sounddevice_when_pyaudio_is_missing(self):
        with mock.patch.object(wake, "have_pyaudio", return_value=False), \
             mock.patch.object(wake, "have_sounddevice", return_value=True), \
             mock.patch.object(wake, "SoundDeviceMic", side_effect=lambda rate, chunk: ("sd", rate, chunk)), \
             mock.patch.object(wake, "mic_recorder_command", return_value=["pw-record"]):
            self.assertEqual(wake.open_mic(16000, 1600), ("sd", 16000, 1600))

    def test_a_failed_sounddevice_open_says_why_when_there_is_no_pipe(self):
        with mock.patch.object(wake, "have_pyaudio", return_value=False), \
             mock.patch.object(wake, "have_sounddevice", return_value=True), \
             mock.patch.object(wake, "SoundDeviceMic", side_effect=RuntimeError("Error querying device -1")), \
             mock.patch.object(wake, "mic_recorder_command", return_value=None):
            with self.assertRaises(OSError) as got:
                wake.open_mic(16000, 1600)
        self.assertIn("sounddevice could not open the microphone", str(got.exception))

    def test_mic_problem_is_none_with_sounddevice_alone(self):
        with mock.patch.object(wake, "have_pyaudio", return_value=False), \
             mock.patch.object(wake, "have_sounddevice", return_value=True), \
             mock.patch.object(wake, "mic_recorder_command", return_value=None):
            self.assertIsNone(wake.mic_problem())

    def test_have_sounddevice_is_false_when_portaudio_is_missing(self):
        real = __import__

        def fake(name, *args, **kw):
            if name == "sounddevice":
                raise OSError("PortAudio library not found")
            return real(name, *args, **kw)

        with mock.patch("builtins.__import__", side_effect=fake):
            self.assertFalse(wake.have_sounddevice())


class SilenceWatchTest(unittest.TestCase):
    def test_digital_silence_is_said_once(self):
        said = []
        watch = wake.SilenceWatch(16000, report=lambda: said.append(1))
        for _ in range(40):
            watch.feed(b"\x00\x00" * 1600)   # 40 x 0.1 s of exact zeros
        self.assertEqual(said, [1])

    def test_real_sound_never_reports(self):
        said = []
        watch = wake.SilenceWatch(16000, report=lambda: said.append(1))
        watch.feed(b"\x00\x00" * 1600)
        watch.feed(b"\x03\x00" + b"\x00\x00" * 1599)
        for _ in range(60):
            watch.feed(b"\x00\x00" * 1600)
        self.assertEqual(said, [])

    def test_the_message_names_the_macos_microphone_permission(self):
        self.assertIn("MICROPHONE_SILENT", wake.SILENT_MSG)
        self.assertIn("Privacy & Security > Microphone", wake.SILENT_MSG)


if __name__ == "__main__":
    unittest.main()

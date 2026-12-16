"""Speaker prints (speaker.py): the switch, the model path, sound checks, the pipeline tap, and a real print."""

from __future__ import annotations

import math
import os
import struct
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from jarvis_voice import config, speaker

RATE = 16000
REPO = Path(__file__).resolve().parents[2]
BENCH_AUDIO = REPO / "tools" / "voice-bench" / "audio" / "tts" / "clean"


def tone(secs: float, level: int = 6000, freq: float = 180.0, rate: int = RATE) -> bytes:
    count = int(secs * rate)
    return struct.pack(f"<{count}h", *(int(level * math.sin(2 * math.pi * freq * i / rate)) for i in range(count)))


def silence(secs: float, rate: int = RATE) -> bytes:
    return b"\0\0" * int(secs * rate)


def real_model() -> Path | None:
    return speaker.model_path(config.offline_models_dir())


class Switch(unittest.TestCase):
    def setUp(self) -> None:
        speaker.reset_for_tests()
        self.addCleanup(speaker.reset_for_tests)

    def test_off_by_default_and_never_on_without_a_model(self) -> None:
        with tempfile.TemporaryDirectory() as empty, mock.patch.dict(os.environ, {config.OFFLINE_MODELS_ENV: empty}):
            os.environ.pop(speaker.MODEL_ENV, None)
            self.assertFalse(speaker.enabled())
            self.assertFalse(speaker.available())
            self.assertFalse(speaker.set_enabled(True))
            self.assertFalse(speaker.enabled())
            self.assertIsNone(speaker.build_tap())
            self.assertEqual(speaker.embed(tone(3.0)), {"ok": False, "reason": "no_model"})

    def test_model_is_found_in_the_speaker_folder_or_by_override(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            self.assertIsNone(speaker.model_path(Path(root)))
            folder = Path(root) / speaker.MODEL_DIR
            folder.mkdir()
            (folder / speaker.MODEL_FILES[1]).write_bytes(b"x")
            self.assertEqual(speaker.model_path(Path(root)).name, speaker.MODEL_FILES[1])
            (folder / speaker.MODEL_FILES[0]).write_bytes(b"x")
            self.assertEqual(speaker.model_path(Path(root)).name, speaker.MODEL_FILES[0])
            other = Path(root) / "mine.onnx"
            other.write_bytes(b"x")
            with mock.patch.dict(os.environ, {speaker.MODEL_ENV: str(other)}):
                self.assertEqual(speaker.model_path(Path(root)), other)
            with mock.patch.dict(os.environ, {speaker.MODEL_ENV: str(Path(root) / "missing.onnx")}):
                self.assertIsNone(speaker.model_path(Path(root)))

    def test_a_model_file_that_is_not_a_model_gives_no_print_and_no_crash(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            bad = Path(root) / "bad.onnx"
            bad.write_bytes(b"not a model")
            with mock.patch.dict(os.environ, {speaker.MODEL_ENV: str(bad)}):
                self.assertEqual(speaker.embed(tone(3.0)), {"ok": False, "reason": "no_model"})


class SoundChecks(unittest.TestCase):
    def test_silence_and_short_speech_are_too_short(self) -> None:
        self.assertEqual(speaker.problem(speaker.measure(silence(3.0))), "too_short")
        self.assertEqual(speaker.problem(speaker.measure(silence(2.0) + tone(0.5) + silence(1.0))), "too_short")
        self.assertEqual(speaker.problem(speaker.measure(b"")), "too_short")

    def test_only_the_loud_part_counts_as_speech(self) -> None:
        quality = speaker.measure(silence(1.0) + tone(2.0) + silence(1.0))
        self.assertAlmostEqual(quality["secs"], 4.0, places=1)
        self.assertAlmostEqual(quality["speech_secs"], 2.0, delta=0.1)
        self.assertEqual(speaker.problem(quality), "")

    def test_quiet_and_clipped_recordings_are_named(self) -> None:
        self.assertEqual(speaker.problem(speaker.measure(tone(3.0, level=120))), "too_quiet")
        self.assertEqual(speaker.problem(speaker.measure(tone(3.0, level=32767))), "too_loud")

    def test_an_odd_number_of_bytes_is_not_an_error(self) -> None:
        self.assertGreater(speaker.measure(tone(2.0) + b"\1")["secs"], 1.9)


class Tap(unittest.IsolatedAsyncioTestCase):
    """The tap with a stand-in for the model: what it collects, when it reports, what it passes on."""

    async def asyncSetUp(self) -> None:
        from pipecat.frames.frames import InputAudioRawFrame, VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame
        from pipecat.processors.frame_processor import FrameDirection

        self.Audio, self.Started, self.Stopped, self.down = InputAudioRawFrame, VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame, FrameDirection.DOWNSTREAM
        speaker.reset_for_tests()
        self.addCleanup(speaker.reset_for_tests)
        self.embedded: list[tuple[int, int, bool]] = []
        self.events: list[dict] = []
        self.result: dict = {"ok": True, "probes": [[0.6, 0.8]], "model": {"name": "fake", "version": "2"}, "quality": {"speech_secs": 2.0}}

        def fake_embed(pcm: bytes, rate: int, *, windows: bool = False, min_speech_secs: float = 0) -> dict:
            self.embedded.append((len(pcm), rate, windows))
            return self.result

        for patch in (
            mock.patch.object(speaker, "available", lambda root=None: True),
            mock.patch.object(speaker, "embed", fake_embed),
            mock.patch("jarvis_voice.host.emit", lambda event, **fields: self.events.append({"event": event, **fields})),
        ):
            patch.start()
            self.addCleanup(patch.stop)
        self.tap = speaker.build_tap(RATE)
        self.passed: list = []

        async def push(frame, direction=None):
            self.passed.append(frame)

        self.tap.push_frame = push  # type: ignore[method-assign]

    async def feed(self, *frames) -> None:
        for frame in frames:
            await self.tap.process_frame(frame, self.down)

    async def settle(self) -> None:
        import asyncio

        for job in list(self.tap._jobs):
            await job
        await asyncio.sleep(0)

    def audio(self, secs: float):
        return self.Audio(tone(secs), RATE, 1)

    async def test_while_off_it_passes_frames_and_collects_nothing(self) -> None:
        frames = [self.audio(0.2), self.Started(), self.audio(1.0), self.Stopped()]
        await self.feed(*frames)
        await self.settle()
        self.assertEqual(self.passed, frames)
        self.assertEqual(self.embedded, [])
        self.assertEqual(self.events, [])

    async def test_one_stretch_gives_one_report_with_the_sound_from_just_before_it(self) -> None:
        speaker.set_enabled(True)
        frames = [self.audio(1.0), self.audio(0.2), self.Started(), self.audio(1.0), self.audio(1.0), self.Stopped(), self.audio(0.5)]
        await self.feed(*frames)
        await self.settle()
        self.assertEqual(self.passed, frames, "every frame is passed on, in order")
        self.assertEqual(len(self.embedded), 1)
        size, rate, windows = self.embedded[0]
        # 2 s of the stretch plus the kept sound before it (0.4 s wanted; whole frames are kept).
        self.assertGreaterEqual(size, int(2.4 * RATE) * 2)
        self.assertLess(size, int(3.3 * RATE) * 2)
        self.assertEqual((rate, windows), (RATE, True))
        self.assertEqual(
            self.events,
            [{"event": "speaker", "ok": True, "probes": [[0.6, 0.8]], "model": {"name": "fake", "version": "2"}, "secs": 2.0, "over_jarvis": False}],
        )

    async def test_speech_heard_while_jarvis_talks_is_marked(self) -> None:
        from pipecat.frames.frames import BotStartedSpeakingFrame, BotStoppedSpeakingFrame

        speaker.set_enabled(True)
        # Starts while Jarvis is talking.
        await self.feed(BotStartedSpeakingFrame(), self.Started(), self.audio(1.0), BotStoppedSpeakingFrame(), self.Stopped())
        # Jarvis starts talking in the middle of it.
        await self.feed(self.Started(), self.audio(1.0), BotStartedSpeakingFrame(), self.audio(0.5), self.Stopped(), BotStoppedSpeakingFrame())
        # Jarvis is quiet.
        await self.feed(self.Started(), self.audio(1.0), self.Stopped())
        await self.settle()
        self.assertEqual([event["over_jarvis"] for event in self.events], [True, True, False])

    async def test_too_little_speech_is_reported_as_no_evidence(self) -> None:
        speaker.set_enabled(True)
        self.result = {"ok": False, "reason": "too_short", "quality": {}}
        await self.feed(self.Started(), self.audio(0.3), self.Stopped())
        await self.settle()
        self.assertEqual(self.events, [{"event": "speaker", "ok": False, "reason": "too_short"}])

    async def test_a_very_long_stretch_is_capped(self) -> None:
        speaker.set_enabled(True)
        await self.feed(self.Started(), *[self.audio(5.0) for _ in range(9)], self.Stopped())
        await self.settle()
        self.assertLessEqual(self.embedded[0][0], int((speaker.MAX_STRETCH_SECS + 5.0) * RATE) * 2)

    async def test_switched_off_in_the_middle_drops_the_stretch(self) -> None:
        speaker.set_enabled(True)
        await self.feed(self.Started(), self.audio(1.0))
        speaker.set_enabled(False)
        await self.feed(self.audio(1.0), self.Stopped())
        await self.settle()
        self.assertEqual(self.embedded, [])
        self.assertEqual(self.events, [])

    async def test_a_failure_inside_never_stops_a_frame(self) -> None:
        speaker.set_enabled(True)
        with mock.patch.object(self.tap, "_look", side_effect=RuntimeError("boom")):
            frame = self.audio(0.1)
            await self.feed(frame)
        self.assertEqual(self.passed, [frame])


@unittest.skipUnless(real_model() is not None, "the speaker model is not installed (node tools/fetch-offline-models.js --speaker)")
class RealModel(unittest.TestCase):
    """The installed model on this machine. Checks that it runs, not how well it tells people apart."""

    def setUp(self) -> None:
        speaker.reset_for_tests()
        self.addCleanup(speaker.reset_for_tests)

    def read(self, name: str) -> tuple[bytes, int]:
        import numpy as np
        import soundfile as sf

        data, rate = sf.read(str(BENCH_AUDIO / name), dtype="int16", always_2d=True)
        return np.ascontiguousarray(data[:, 0]).tobytes(), rate

    def test_a_tone_is_printed_as_a_unit_vector_of_the_model_size(self) -> None:
        result = speaker.embed(tone(3.0))
        self.assertTrue(result["ok"], result)
        vector = result["probes"][0]
        self.assertEqual(len(vector), int(result["model"]["version"]))
        self.assertAlmostEqual(sum(v * v for v in vector), 1.0, places=3)
        self.assertEqual(result["model"]["name"], real_model().stem)

    def test_a_long_recording_gives_several_prints_when_asked(self) -> None:
        self.assertEqual(len(speaker.embed(tone(13.0), windows=True)["probes"]), 3)
        self.assertEqual(len(speaker.embed(tone(13.0))["probes"]), 1)
        self.assertEqual(len(speaker.embed(tone(60.0), windows=True)["probes"]), speaker.MAX_WINDOWS)

    @unittest.skipUnless((BENCH_AUDIO / "en01.wav").is_file(), "no benchmark audio")
    def test_the_same_recording_prints_the_same_and_speech_prints_differently_from_a_tone(self) -> None:
        pcm, rate = self.read("en01.wav")
        first = speaker.embed(pcm, rate, min_speech_secs=0.5)
        again = speaker.embed(pcm, rate, min_speech_secs=0.5)
        self.assertTrue(first["ok"], first)
        self.assertEqual(first["probes"], again["probes"])
        other = speaker.embed(tone(3.0))["probes"][0]
        cosine = sum(a * b for a, b in zip(first["probes"][0], other))
        self.assertLess(cosine, 0.5)


if __name__ == "__main__":
    unittest.main()

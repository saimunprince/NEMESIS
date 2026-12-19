"""Speaker prints (speaker.py): the switch, the model path, sound checks, the pipeline tap, and a real print."""

from __future__ import annotations

import asyncio
import math
import os
import struct
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

from jarvis_voice import config, speaker

RATE = 16000
REPO = Path(__file__).resolve().parents[2]
BENCH_AUDIO = REPO / "tools" / "voice-bench" / "audio" / "tts" / "clean"
# Two voices for the fake print model below: it hears the pitch, so these are two "people".
VOICE_A = 180.0
VOICE_B = 450.0


def tone(secs: float, level: int = 6000, freq: float = VOICE_A, rate: int = RATE) -> bytes:
    count = int(secs * rate)
    return struct.pack(f"<{count}h", *(int(level * math.sin(2 * math.pi * freq * i / rate)) for i in range(count)))


def silence(secs: float, rate: int = RATE) -> bytes:
    return b"\0\0" * int(secs * rate)


def real_model() -> Path | None:
    return speaker.model_path(config.offline_models_dir())


class FakeStream:
    def __init__(self) -> None:
        self.samples = None

    def accept_waveform(self, rate: int, samples) -> None:
        self.samples = samples

    def input_finished(self) -> None:
        pass


class FakeExtractor:
    """A stand-in print model: the print is the sound's energy in eight 100 Hz bands (so pitch = person)."""

    dim = 8

    def __init__(self) -> None:
        self.lengths: list[int] = []  # samples per print, in order
        self.fail = False
        self.hold: threading.Event | None = None

    def create_stream(self) -> FakeStream:
        return FakeStream()

    def is_ready(self, stream: FakeStream) -> bool:
        return stream.samples is not None and len(stream.samples) >= RATE // 10

    def compute(self, stream: FakeStream) -> list[float]:
        import numpy as np

        if self.hold is not None:
            self.hold.wait(5.0)
        if self.fail:
            raise RuntimeError("print model broke")
        x = np.asarray(stream.samples, dtype="float64")
        self.lengths.append(int(x.size))
        power = np.abs(np.fft.rfft(x)) ** 2
        freqs = np.fft.rfftfreq(x.size, 1.0 / RATE)
        return [float(power[(freqs >= 100 * b) & (freqs < 100 * (b + 1))].sum()) + 1e-9 for b in range(self.dim)]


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
                self.assertEqual([r["reason"] for r in speaker.print_stretches([(tone(3.0), False)])], ["error"])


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


class Numbers(unittest.TestCase):
    """latest_seq() and take_turn(): the numbers the engine's gate reads before a tool call."""

    def setUp(self) -> None:
        speaker.reset_for_tests()
        self.addCleanup(speaker.reset_for_tests)

    def test_numbers_grow_by_one_and_a_turn_is_what_started_since_the_last_one(self) -> None:
        self.assertEqual(speaker.latest_seq(), 0)
        self.assertIsNone(speaker.take_turn())
        self.assertEqual([speaker._next_seq() for _ in range(3)], [1, 2, 3])
        self.assertEqual(speaker.latest_seq(), 3)
        self.assertEqual(speaker.take_turn(), (1, 3))
        self.assertIsNone(speaker.take_turn())
        speaker._next_seq()
        self.assertEqual(speaker.take_turn(), (4, 4))

    def test_switching_off_does_not_restart_the_numbers(self) -> None:
        speaker._next_seq()
        speaker.set_enabled(False)
        speaker.set_enabled(True)
        self.assertEqual(speaker._next_seq(), 2)


class Joining(unittest.TestCase):
    """plan_units: which stretches of one flow of speech share a print."""

    def test_enough_speech_alone_is_printed_alone(self) -> None:
        self.assertEqual(speaker.plan_units([2.0], [False]), [[0]])
        self.assertEqual(speaker.plan_units([2.0, 2.0], [False, False]), [[0], [1]])

    def test_short_stretches_join_until_there_is_enough(self) -> None:
        self.assertEqual(speaker.plan_units([0.7, 0.7], [False] * 2), [[0, 1]])
        # What is left short at the end of a run of short ones joins the print before it.
        self.assertEqual(speaker.plan_units([0.7, 0.7, 0.7], [False] * 3), [[0, 1, 2]])
        self.assertEqual(speaker.plan_units([0.7, 0.7, 0.7, 0.7], [False] * 4), [[0, 1], [2, 3]])
        # Too little in all: one unit, which then gives no print.
        self.assertEqual(speaker.plan_units([0.3], [False]), [[0]])
        self.assertEqual(speaker.plan_units([], []), [])

    def test_a_stretch_long_enough_alone_is_never_joined(self) -> None:
        # A guest's short command next to the owner's long stretch must not carry the owner's print.
        self.assertEqual(speaker.plan_units([0.7, 2.0], [False, False]), [[0], [1]])
        self.assertEqual(speaker.plan_units([2.0, 0.7], [False, False]), [[0], [1]])
        self.assertEqual(speaker.plan_units([2.0, 0.7, 0.7, 2.0, 0.7], [False] * 5), [[0], [1, 2], [3], [4]])

    def test_a_stretch_too_short_to_compare_is_never_joined(self) -> None:
        self.assertEqual(speaker.plan_units([0.5, 0.5, 0.5], [False] * 3), [[0], [1], [2]])
        self.assertEqual(speaker.plan_units([0.7, 0.3, 0.7], [False] * 3), [[0], [1], [2]])
        self.assertEqual(speaker.plan_units([0.3, 0.9, 0.9], [False] * 3), [[0], [1, 2]])

    def test_speech_over_jarvis_is_never_joined_with_speech_that_was_not(self) -> None:
        self.assertEqual(speaker.plan_units([0.7, 0.7], [False, True]), [[0], [1]])
        self.assertEqual(speaker.plan_units([0.7, 0.7, 0.7], [False, True, True]), [[0], [1, 2]])


class EndCheck(unittest.TestCase):
    """embed(check_end=True): a second voice at the end of the printed sound gives `mixed`."""

    def setUp(self) -> None:
        speaker.reset_for_tests()
        self.addCleanup(speaker.reset_for_tests)
        self.extractor = FakeExtractor()
        for patch in (
            mock.patch.object(speaker, "_load", lambda: self.extractor),
            mock.patch.object(speaker, "model_path", lambda root=None: Path("fake.onnx")),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    def test_a_second_voice_at_the_end_is_mixed(self) -> None:
        result = speaker.embed(tone(4.2) + tone(1.4, freq=VOICE_B), windows=True, check_end=True)
        self.assertTrue(result["ok"], result)
        self.assertTrue(result["mixed"])
        self.assertEqual(len(result["probes"]), 1, "the probes stay what they were: one print of the whole")

    def test_one_voice_is_not_mixed(self) -> None:
        self.assertFalse(speaker.embed(tone(5.6), windows=True, check_end=True)["mixed"])

    def test_too_little_before_the_end_is_not_judged(self) -> None:
        # 1.6 s in all: 0.1 s before the last 1.5 s is not enough to compare with.
        self.assertFalse(speaker.embed(tone(0.1) + tone(1.5, freq=VOICE_B), windows=True, check_end=True, min_speech_secs=1.2)["mixed"])

    def test_a_long_stretch_keeps_its_windows_and_compares_only_the_seconds_before_the_end(self) -> None:
        result = speaker.embed(tone(20.0) + tone(1.5, freq=VOICE_B), windows=True, check_end=True)
        self.assertTrue(result["mixed"])
        self.assertEqual(len(result["probes"]), speaker.MAX_WINDOWS)
        head, end = self.extractor.lengths[-2:]
        self.assertEqual(head, int(speaker.HEAD_MAX_SECS * RATE))
        self.assertEqual(end, int(speaker.TAIL_SECS * RATE))

    def test_enrolment_prints_are_unchanged(self) -> None:
        self.assertNotIn("mixed", speaker.embed(tone(3.0)))


class JoinedCheck(unittest.TestCase):
    """print_stretches: the stretches of a joined print are each compared with the others."""

    def setUp(self) -> None:
        speaker.reset_for_tests()
        self.addCleanup(speaker.reset_for_tests)
        self.extractor = FakeExtractor()
        for patch in (
            mock.patch.object(speaker, "_load", lambda: self.extractor),
            mock.patch.object(speaker, "model_path", lambda root=None: Path("fake.onnx")),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    def test_two_short_stretches_of_two_voices_are_mixed(self) -> None:
        # Together 1.4 s: too short for the end check, so only the comparison of the pieces sees it.
        results = speaker.print_stretches([(tone(0.7, freq=VOICE_B), False), (tone(0.7), False)])
        self.assertEqual([(r["printed"], r["mixed"]) for r in results], [(True, True), (True, True)])

    def test_two_short_stretches_of_one_voice_are_not_mixed(self) -> None:
        results = speaker.print_stretches([(tone(0.7), False), (tone(0.7), False)])
        self.assertEqual([(r["printed"], r["mixed"]) for r in results], [(True, False), (True, False)])

    def test_a_second_voice_in_the_middle_of_three_is_mixed(self) -> None:
        results = speaker.print_stretches([(tone(0.7), False), (tone(0.7, freq=VOICE_B), False), (tone(0.7), False)])
        self.assertEqual([r["mixed"] for r in results], [True, True, True])

    def test_a_piece_that_gives_no_print_counts_as_not_agreeing(self) -> None:
        with mock.patch.object(speaker, "_print", side_effect=[[1.0] + [0.0] * 7, None, None]):
            self.assertTrue(speaker._pieces_differ(self.extractor, [speaker._samples(tone(0.7))] * 2, RATE))
        with mock.patch.object(speaker, "_pieces_differ", side_effect=RuntimeError("broke")):
            results = speaker.print_stretches([(tone(0.7), False), (tone(0.7), False)])
        self.assertEqual([(r["printed"], r["mixed"]) for r in results], [(True, True), (True, True)])


class Tap(unittest.IsolatedAsyncioTestCase):
    """The tap with a fake print model: what it collects, when it reports, what it passes on."""

    async def asyncSetUp(self) -> None:
        from pipecat.frames.frames import InputAudioRawFrame, VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame
        from pipecat.processors.frame_processor import FrameDirection

        self.Audio, self.Started, self.Stopped, self.down = InputAudioRawFrame, VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame, FrameDirection.DOWNSTREAM
        speaker.reset_for_tests()
        self.addCleanup(speaker.reset_for_tests)
        self.events: list[dict] = []
        self.extractor = FakeExtractor()
        self.model_there = True
        self.path_calls = 0

        def model_path(root=None):
            self.path_calls += 1
            return Path("fake.onnx") if self.model_there else None

        for patch in (
            mock.patch.object(speaker, "model_path", model_path),
            mock.patch.object(speaker, "_load", lambda: self.extractor if self.model_there else None),
            mock.patch.object(speaker, "JOIN_GAP_SECS", 0.05),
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

    async def gap(self) -> None:
        """A pause longer than JOIN_GAP_SECS: what waited goes to the print model."""
        await asyncio.sleep(speaker.JOIN_GAP_SECS * 3)

    async def settle(self) -> None:
        for _ in range(500):
            await asyncio.sleep(0.01)
            worker = self.tap._worker
            if self.tap._flush_at is None and not self.tap._group and not self.tap._queue and (worker is None or worker.done()):
                return
        self.fail("the tap did not settle")

    def audio(self, secs: float, freq: float = VOICE_A):
        return self.Audio(tone(secs, freq=freq), RATE, 1)

    def stretch(self, secs: float, freq: float = VOICE_A) -> list:
        return [self.Started(), self.audio(secs, freq), self.Stopped()]

    async def test_while_off_it_passes_frames_and_collects_nothing(self) -> None:
        frames = [self.audio(0.2), self.Started(), self.audio(1.0), self.Stopped()]
        await self.feed(*frames)
        await self.settle()
        self.assertEqual(self.passed, frames)
        self.assertEqual(self.extractor.lengths, [])
        self.assertEqual(self.events, [])
        self.assertEqual(speaker.latest_seq(), 0, "no number while off")
        self.assertIsNone(speaker.take_turn())
        self.assertFalse(self.tap._held())

    async def test_one_stretch_gives_one_event_with_the_sound_from_just_before_it(self) -> None:
        speaker.set_enabled(True)
        frames = [self.audio(1.0), self.audio(0.2), self.Started(), self.audio(1.0), self.audio(1.0), self.Stopped(), self.audio(0.5)]
        await self.feed(*frames)
        await self.settle()
        self.assertEqual(self.passed, frames, "every frame is passed on, in order")
        # 2 s of the stretch plus the kept sound before it (0.4 s wanted; whole frames are kept).
        size = self.extractor.lengths[0]
        self.assertGreaterEqual(size, int(2.4 * RATE))
        self.assertLess(size, int(3.3 * RATE))
        self.assertEqual(len(self.events), 1)
        event = self.events[0]
        probes = event.pop("probes")
        self.assertEqual(len(probes), 1)
        self.assertAlmostEqual(sum(v * v for v in probes[0]), 1.0, places=4)
        self.assertEqual(
            event,
            {
                "event": "speaker", "seq": 1, "ok": True, "printed": True, "model": {"name": "fake", "version": "8"},
                "secs": event["secs"], "over_jarvis": False, "reason": "", "mixed": False,
            },
        )
        self.assertGreater(event["secs"], 2.0)

    async def test_the_number_is_known_when_the_stretch_starts(self) -> None:
        speaker.set_enabled(True)
        await self.feed(self.Started(), self.audio(1.0))
        self.assertEqual(speaker.latest_seq(), 1, "before the print is made, and before the stretch ends")
        self.assertEqual(speaker.take_turn(), (1, 1))
        await self.feed(self.Stopped(), *self.stretch(1.5), *self.stretch(1.5))
        self.assertEqual(speaker.take_turn(), (2, 3))
        self.assertIsNone(speaker.take_turn())
        await self.settle()
        self.assertEqual([e["seq"] for e in self.events], [1, 2, 3])

    async def test_a_stretch_too_short_for_a_print_still_gives_its_event(self) -> None:
        # voice-03 / S1: main must hear that this stretch has no print, or it keeps the speaker before.
        speaker.set_enabled(True)
        await self.feed(*self.stretch(2.0))
        await self.gap()
        await self.feed(*self.stretch(0.3))
        await self.settle()
        self.assertEqual([(e["seq"], e["printed"], e["ok"]) for e in self.events], [(1, True, True), (2, False, False)])
        self.assertEqual((self.events[1]["probes"], self.events[1]["reason"], self.events[1]["mixed"]), ([], "too_short", False))
        self.assertEqual(self.events[1]["model"], {"name": "fake", "version": "8"})

    async def test_an_empty_stretch_gives_an_unprinted_event(self) -> None:
        speaker.set_enabled(True)
        await self.feed(self.Started(), self.Stopped())
        await self.settle()
        self.assertEqual([(e["seq"], e["printed"], e["reason"]) for e in self.events], [(1, False, "too_short")])

    async def test_short_stretches_close_together_share_one_print(self) -> None:
        # S3: "send the report" ... "to the team": each too short alone, one print together.
        speaker.set_enabled(True)
        await self.feed(*self.stretch(0.7), *self.stretch(0.7))
        await self.settle()
        self.assertEqual([(e["seq"], e["printed"], e["mixed"]) for e in self.events], [(1, True, False), (2, True, False)])
        self.assertEqual(self.events[0]["probes"], self.events[1]["probes"])
        # The probes are one print of both; then each stretch is printed alone to compare them.
        self.assertGreaterEqual(self.extractor.lengths[0], int(1.4 * RATE))
        self.assertEqual(sorted(self.extractor.lengths[1:]), [int(0.7 * RATE)] * 2)

    async def test_two_short_stretches_of_two_voices_close_together_are_mixed(self) -> None:
        speaker.set_enabled(True)
        await self.feed(*self.stretch(0.7, VOICE_B), *self.stretch(0.7))
        await self.settle()
        self.assertEqual([(e["seq"], e["printed"], e["mixed"]) for e in self.events], [(1, True, True), (2, True, True)])

    async def test_a_short_stretch_before_a_long_one_is_not_printed_with_it(self) -> None:
        # A guest's short command, then the owner speaks within the gap: the guest's stretch must
        # not carry the owner's print (it is too short for a print of its own).
        speaker.set_enabled(True)
        await self.feed(*self.stretch(1.0, VOICE_B), *self.stretch(3.0))
        await self.settle()
        self.assertEqual(
            [(e["seq"], e["printed"], e["reason"], e["mixed"]) for e in self.events],
            [(1, False, "too_short", False), (2, True, "", False)],
        )
        self.assertEqual(self.extractor.lengths[0], int(3.0 * RATE), "the owner's print holds only the owner's sound")

    async def test_a_short_stretch_after_a_long_one_is_not_printed_with_it(self) -> None:
        speaker.set_enabled(True)
        await self.feed(*self.stretch(3.0), *self.stretch(1.0, VOICE_B))
        await self.settle()
        self.assertEqual(
            [(e["seq"], e["printed"], e["reason"], e["mixed"]) for e in self.events],
            [(1, True, "", False), (2, False, "too_short", False)],
        )

    async def test_a_stretch_too_short_to_compare_is_not_joined(self) -> None:
        speaker.set_enabled(True)
        await self.feed(*self.stretch(0.4, VOICE_B), *self.stretch(0.9))
        await self.settle()
        self.assertEqual([(e["seq"], e["printed"], e["reason"]) for e in self.events], [(1, False, "too_short"), (2, False, "too_short")])

    async def test_a_long_stretch_is_reported_without_waiting_for_the_next_one(self) -> None:
        # The next stretch starts at once and keeps going: the first one's event must not wait for it.
        speaker.set_enabled(True)
        with mock.patch.object(speaker, "JOIN_GAP_SECS", 5.0), mock.patch.object(speaker, "HOLD_MAX_SECS", 5.0):
            await self.feed(*self.stretch(2.0), self.Started(), self.audio(1.0))
            for _ in range(200):
                await asyncio.sleep(0.01)
                if self.events:
                    break
            self.assertEqual([(e["seq"], e["printed"]) for e in self.events], [(1, True)])
            self.assertIsNotNone(self.tap._stretch, "the second stretch is still going")

    async def test_a_short_stretch_waits_no_longer_than_its_hold(self) -> None:
        speaker.set_enabled(True)
        with mock.patch.object(speaker, "JOIN_GAP_SECS", 5.0), mock.patch.object(speaker, "HOLD_MAX_SECS", 0.1):
            await self.feed(*self.stretch(0.7), self.Started(), self.audio(1.0))
            await asyncio.sleep(0.4)
            for _ in range(200):
                if self.events:
                    break
                await asyncio.sleep(0.01)
            self.assertEqual([(e["seq"], e["printed"], e["reason"]) for e in self.events], [(1, False, "too_short")])
            self.assertIsNotNone(self.tap._stretch, "the second stretch is still going")

    async def test_short_stretches_far_apart_are_not_joined(self) -> None:
        speaker.set_enabled(True)
        await self.feed(*self.stretch(0.7))
        await self.gap()
        await self.feed(*self.stretch(0.7))
        await self.settle()
        self.assertEqual([(e["seq"], e["printed"], e["reason"]) for e in self.events], [(1, False, "too_short"), (2, False, "too_short")])

    async def test_a_second_voice_at_the_end_of_a_stretch_is_mixed(self) -> None:
        # voice-12: A speaks 4.2 s and B adds 1.4 s without a pause.
        speaker.set_enabled(True)
        await self.feed(self.Started(), self.audio(4.2), self.audio(1.4, VOICE_B), self.Stopped())
        await self.gap()
        await self.feed(*self.stretch(4.2))
        await self.settle()
        self.assertEqual([(e["seq"], e["printed"], e["mixed"]) for e in self.events], [(1, True, True), (2, True, False)])

    async def test_speech_heard_while_jarvis_talks_is_marked(self) -> None:
        from pipecat.frames.frames import BotStartedSpeakingFrame, BotStoppedSpeakingFrame

        speaker.set_enabled(True)
        # Starts while Jarvis is talking.
        await self.feed(BotStartedSpeakingFrame(), self.Started(), self.audio(1.0), BotStoppedSpeakingFrame(), self.Stopped())
        # Jarvis starts talking in the middle of it.
        await self.feed(self.Started(), self.audio(0.5), BotStartedSpeakingFrame(), self.audio(0.3), self.Stopped(), BotStoppedSpeakingFrame())
        # Jarvis is quiet.
        await self.feed(self.Started(), self.audio(1.0), self.Stopped())
        await self.settle()
        self.assertEqual([event["over_jarvis"] for event in self.events], [True, True, False])
        # The two over Jarvis share a print; the one that was not is not joined with them (and is
        # too short alone).
        self.assertEqual(self.events[0]["probes"], self.events[1]["probes"])
        self.assertEqual([(e["printed"], e["reason"]) for e in self.events], [(True, ""), (True, ""), (False, "too_short")])

    async def test_a_very_long_stretch_is_capped(self) -> None:
        speaker.set_enabled(True)
        await self.feed(self.Started(), *[self.audio(5.0) for _ in range(9)], self.Stopped())
        await self.settle()
        self.assertLessEqual(max(self.extractor.lengths), int((speaker.MAX_STRETCH_SECS + 5.0) * RATE))
        self.assertEqual(len(self.events), 1)
        self.assertTrue(self.events[0]["mixed"], "its end was not heard")

    async def test_a_second_voice_after_the_cap_is_not_missed(self) -> None:
        # 30 s of A, then B for 4 s with no pause: B's sound is past the cap, so the end check cannot
        # see it; the stretch must not read as A's alone.
        speaker.set_enabled(True)
        await self.feed(self.Started(), *[self.audio(5.0) for _ in range(6)], self.audio(4.0, VOICE_B), self.Stopped())
        await self.settle()
        self.assertEqual([(e["seq"], e["printed"], e["mixed"]) for e in self.events], [(1, True, True)])

    async def test_a_stretch_up_to_the_cap_is_not_marked(self) -> None:
        speaker.set_enabled(True)
        await self.feed(self.Started(), *[self.audio(5.0) for _ in range(5)], self.Stopped())
        await self.settle()
        self.assertEqual([(e["printed"], e["mixed"]) for e in self.events], [(True, False)])

    async def test_switched_off_in_the_middle_drops_the_stretch(self) -> None:
        speaker.set_enabled(True)
        await self.feed(self.Started(), self.audio(1.0))
        speaker.set_enabled(False)
        await self.feed(self.audio(1.0), self.Stopped())
        await self.settle()
        self.assertEqual(self.extractor.lengths, [])
        self.assertEqual(self.events, [])
        self.assertFalse(self.tap._held())

    async def test_switched_off_and_on_again_between_two_frames_drops_the_sound_and_says_so(self) -> None:
        # The stretch's number was handed out: it gets its one event, unprinted, once the switch is on.
        speaker.set_enabled(True)
        await self.feed(self.Started(), self.audio(1.0))
        speaker.set_enabled(False)
        speaker.set_enabled(True)
        await self.feed(self.audio(1.0), self.Stopped())
        await self.settle()
        self.assertEqual(self.extractor.lengths, [], "no print of sound from before the switch went off")
        self.assertEqual([(e["seq"], e["printed"], e["reason"], e["probes"]) for e in self.events], [(1, False, "error", [])])
        # Only the frame after the switch is kept, as the sound before a next stretch.
        self.assertIsNone(self.tap._stretch)
        self.assertEqual((self.tap._group, len(self.tap._queue)), ([], 0))

    async def test_switched_off_and_on_again_on_the_last_frame_says_so_too(self) -> None:
        speaker.set_enabled(True)
        await self.feed(self.Started(), self.audio(1.0))
        speaker.set_enabled(False)
        speaker.set_enabled(True)
        await self.feed(self.Stopped())
        await self.settle()
        self.assertEqual([(e["seq"], e["printed"], e["reason"]) for e in self.events], [(1, False, "error")])

    async def test_switched_off_and_on_while_stretches_wait_says_so_for_each(self) -> None:
        speaker.set_enabled(True)
        self.extractor.hold = threading.Event()
        await self.feed(*self.stretch(2.0))  # printing (held)
        await asyncio.sleep(0.05)
        await self.feed(*self.stretch(2.0), *self.stretch(0.7))  # waiting in the queue, waiting to join
        speaker.set_enabled(False)
        speaker.set_enabled(True)
        self.extractor.hold.set()
        await self.feed(self.audio(0.1))
        await self.settle()
        self.assertEqual(sorted((e["seq"], e["printed"], e["reason"]) for e in self.events), [(1, False, "error"), (2, False, "error"), (3, False, "error")])
        self.assertEqual(len(self.extractor.lengths), 1, "only the print that was already running")

    async def test_switched_off_while_the_stretch_waits_sends_nothing(self) -> None:
        speaker.set_enabled(True)
        await self.feed(*self.stretch(0.7))
        speaker.set_enabled(False)
        await self.settle()
        self.assertEqual((self.extractor.lengths, self.events), ([], []))

    async def test_switched_off_before_the_print_starts_prints_nothing(self) -> None:
        speaker.set_enabled(True)
        await self.feed(*self.stretch(2.0))
        speaker.set_enabled(False)
        await self.settle()
        self.assertEqual((self.extractor.lengths, self.events), ([], []))

    async def test_switched_off_while_the_print_is_made_sends_nothing(self) -> None:
        speaker.set_enabled(True)
        self.extractor.hold = threading.Event()
        await self.feed(*self.stretch(2.0))
        await self.gap()
        speaker.set_enabled(False)
        self.extractor.hold.set()
        await self.settle()
        self.assertEqual(self.events, [])

    async def test_the_model_gone_in_the_middle_gives_an_unprinted_event(self) -> None:
        speaker.set_enabled(True)
        await self.feed(self.Started(), self.audio(1.0))
        self.model_there = False
        await self.feed(self.audio(1.0), self.Stopped())
        await self.settle()
        self.assertEqual([(e["seq"], e["printed"], e["reason"], e["probes"]) for e in self.events], [(1, False, "error", [])])

    async def test_a_failing_print_gives_an_unprinted_event(self) -> None:
        speaker.set_enabled(True)
        self.extractor.fail = True
        await self.feed(*self.stretch(2.0))
        await self.settle()
        self.assertEqual([(e["seq"], e["printed"], e["reason"]) for e in self.events], [(1, False, "error")])

    async def test_a_failure_around_the_print_gives_an_unprinted_event(self) -> None:
        speaker.set_enabled(True)
        with mock.patch.object(speaker, "print_stretches", side_effect=MemoryError()):
            await self.feed(*self.stretch(2.0), *self.stretch(0.5))
            await self.settle()
        self.assertEqual([(e["seq"], e["printed"], e["reason"]) for e in self.events], [(1, False, "error"), (2, False, "error")])

    async def test_a_slow_print_model_never_piles_up_sound(self) -> None:
        speaker.set_enabled(True)
        self.extractor.hold = threading.Event()
        count = speaker.MAX_QUEUED_GROUPS + 3
        for _ in range(count):
            await self.feed(*self.stretch(1.5))
            await self.gap()
        self.assertLessEqual(len(self.tap._queue), speaker.MAX_QUEUED_GROUPS)
        # The ones that did not fit were reported unprinted at once.
        self.assertEqual([(e["printed"], e["reason"]) for e in self.events], [(False, "error")] * 2)
        self.extractor.hold.set()
        await self.settle()
        self.assertEqual(sorted(e["seq"] for e in self.events), list(range(1, count + 1)), "exactly one event per stretch")
        self.assertEqual(sum(e["printed"] for e in self.events), speaker.MAX_QUEUED_GROUPS + 1)

    async def test_nothing_is_kept_after_its_print(self) -> None:
        speaker.set_enabled(True)
        await self.feed(*self.stretch(2.0), *self.stretch(0.5), self.audio(1.0))
        await self.settle()
        self.assertIsNone(self.tap._stretch)
        self.assertEqual((self.tap._group, len(self.tap._queue), self.tap._group_bytes), ([], 0, 0))
        self.assertLessEqual(self.tap._pre_bytes, int((speaker.PREROLL_SECS + 1.0) * RATE) * 2, "only the short sound before a stretch")

    async def test_the_model_file_is_not_looked_for_on_every_frame(self) -> None:
        speaker.set_enabled(True)
        self.path_calls = 0
        await self.feed(self.Started(), *[self.audio(0.02) for _ in range(100)])
        self.assertLessEqual(self.path_calls, 2)

    async def test_a_failure_inside_never_stops_a_frame(self) -> None:
        speaker.set_enabled(True)
        with mock.patch.object(self.tap, "_look", side_effect=RuntimeError("boom")):
            frame = self.audio(0.1)
            await self.feed(frame)
        self.assertEqual(self.passed, [frame])

    async def test_cleanup_lets_go_of_everything(self) -> None:
        speaker.set_enabled(True)
        self.extractor.hold = threading.Event()
        await self.feed(*self.stretch(2.0))
        await self.gap()
        await self.feed(*self.stretch(2.0), self.Started(), self.audio(1.0))
        worker = self.tap._worker
        try:
            await self.tap.cleanup()
        finally:
            self.extractor.hold.set()
        await asyncio.sleep(0.05)
        self.assertTrue(worker.done())
        self.assertFalse(self.tap._held())
        self.assertIsNone(self.tap._flush_at)
        self.assertEqual(self.events, [])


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


def tts_voices():
    """The Bengali offline voice (16 speakers), when installed: generated speech of two different voices."""
    folder = config.offline_models_dir() / "vits-mimic3-bn-multi_low"
    return folder if (folder / "bn-multi_low.onnx").is_file() and (folder / "tokens.txt").is_file() else None


@unittest.skipUnless(real_model() is not None, "the speaker model is not installed (node tools/fetch-offline-models.js --speaker)")
class RealRoundTrip(unittest.IsolatedAsyncioTestCase):
    """Generated sound through the tap and the real print model, out as the event main reads."""

    async def asyncSetUp(self) -> None:
        from pipecat.frames.frames import InputAudioRawFrame, VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame
        from pipecat.processors.frame_processor import FrameDirection

        self.Audio, self.Started, self.Stopped, self.down = InputAudioRawFrame, VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame, FrameDirection.DOWNSTREAM
        speaker.reset_for_tests()
        self.addCleanup(speaker.reset_for_tests)
        self.events: list[dict] = []
        for patch in (
            mock.patch.object(speaker, "JOIN_GAP_SECS", 0.05),
            mock.patch("jarvis_voice.host.emit", lambda event, **fields: self.events.append({"event": event, **fields})),
        ):
            patch.start()
            self.addCleanup(patch.stop)
        self.tap = speaker.build_tap(RATE)

        async def push(frame, direction=None):
            pass

        self.tap.push_frame = push  # type: ignore[method-assign]
        speaker.set_enabled(True)

    async def run_stretches(self, *sounds: bytes) -> list[dict]:
        for pcm in sounds:
            for frame in (self.Started(), self.Audio(pcm, RATE, 1), self.Stopped()):
                await self.tap.process_frame(frame, self.down)
        for _ in range(1000):
            await asyncio.sleep(0.01)
            worker = self.tap._worker
            if self.tap._flush_at is None and not self.tap._group and (worker is None or worker.done()):
                break
        return self.events

    async def test_two_short_stretches_give_a_real_print_each(self) -> None:
        events = await self.run_stretches(tone(0.8), tone(0.8))
        self.assertEqual([(e["seq"], e["printed"], e["reason"]) for e in events], [(1, True, ""), (2, True, "")])
        vector = events[0]["probes"][0]
        self.assertEqual(len(vector), int(events[0]["model"]["version"]))
        self.assertEqual(events[0]["model"]["name"], real_model().stem)
        self.assertAlmostEqual(sum(v * v for v in vector), 1.0, places=3)

    @unittest.skipUnless(tts_voices() is not None, "the Bengali offline voice is not installed")
    async def test_a_different_generated_voice_at_the_end_is_mixed_and_the_same_is_not(self) -> None:
        import numpy as np
        import sherpa_onnx

        folder = tts_voices()
        tts = sherpa_onnx.OfflineTts(
            sherpa_onnx.OfflineTtsConfig(
                model=sherpa_onnx.OfflineTtsModelConfig(
                    vits=sherpa_onnx.OfflineTtsVitsModelConfig(
                        model=str(folder / "bn-multi_low.onnx"), tokens=str(folder / "tokens.txt"), data_dir=str(folder / "espeak-ng-data")
                    ),
                    num_threads=1,
                )
            )
        )

        def say(text: str, voice: int) -> bytes:
            made = tts.generate(text, sid=voice, speed=1.0)
            samples = np.asarray(made.samples, dtype="float64")
            count = int(samples.size * RATE / made.sample_rate)
            resampled = np.interp(np.linspace(0, samples.size - 1, count), np.arange(samples.size), samples)
            return (np.clip(resampled, -1.0, 1.0) * 20000).astype("<i2").tobytes()

        # A short command by voice 2 next to a long stretch by voice 0, either order: the short one is
        # never printed with the long one, so it never carries voice 0's print.
        long = say("আমার আজকের মিটিং গুলো কখন আছে একটু বলো তো", 0)
        short = say("ফাইলটা মুছে দাও", 2)
        after = await self.run_stretches(long, short)
        self.assertEqual([(e["seq"], e["printed"], e["reason"], e["mixed"]) for e in after], [(1, True, "", False), (2, False, "too_short", False)])
        self.events.clear()
        before = await self.run_stretches(short, long)
        self.assertEqual([(e["seq"], e["printed"], e["reason"], e["mixed"]) for e in before], [(3, False, "too_short", False), (4, True, "", False)])
        # Two short commands, both too short alone, are printed together and compared: on 19 Dec 2026
        # voice 2 against voice 0 gave a cosine far below the line (0.4); voice 0 against itself above it.
        # Generated speech varies a little from run to run.
        self.events.clear()
        other = await self.run_stretches(short, say("মুছে দাও", 0))
        self.assertEqual([(e["seq"], e["printed"], e["mixed"]) for e in other], [(5, True, True), (6, True, True)])
        self.events.clear()
        same = await self.run_stretches(say("ফাইলটা মুছে দাও", 0), say("মুছে দাও", 0))
        self.assertEqual([(e["seq"], e["printed"], e["mixed"]) for e in same], [(7, True, False), (8, True, False)])


if __name__ == "__main__":
    unittest.main()

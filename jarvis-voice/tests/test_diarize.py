"""Who said what in meeting notes: diarize.py (turns, prints, the helper process) and meeting.py's use of it.

The logic runs on stand-ins. One class starts the real helper process with no model for it to
load (the pipe, the checks, the stop). One class runs the installed models on generated speech,
and is skipped when they are not installed: it checks that it runs and what shape the answer has,
never how well speakers are told apart. That is not measured anywhere.
"""

from __future__ import annotations

import asyncio
import base64
import io
import json
import os
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

from jarvis_voice import config, diarize, meeting, offline_voice, speaker
from jarvis_voice.clip_ears import ClipError

RATE = 16000


def tone(secs: float, level: int = 4000, freq: float = 220.0, rate: int = RATE) -> bytes:
    t = np.arange(int(secs * rate)) / rate
    return (np.sin(2 * np.pi * freq * t) * level).astype("<i2").tobytes()


def run(coro):
    return asyncio.run(coro)


def clean_env(**extra: str):
    """The environment without any model override, plus `extra`. Undone when the patch stops."""
    patch = mock.patch.dict(os.environ, extra)
    patch.start()
    os.environ.pop(diarize.MODEL_ENV, None)
    os.environ.pop(speaker.MODEL_ENV, None)
    return patch


# ── the models ───────────────────────────────────────────────────────────────


class Models(unittest.TestCase):
    def test_off_until_both_models_are_on_disk(self) -> None:
        patch = clean_env()
        self.addCleanup(patch.stop)
        with tempfile.TemporaryDirectory() as root:
            base = Path(root)
            self.assertIsNone(diarize.model_path(base))
            self.assertFalse(diarize.available(base))
            folder = base / diarize.MODEL_DIR
            folder.mkdir()
            (folder / diarize.MODEL_FILE).write_bytes(b"x")
            self.assertEqual(diarize.model_path(base), folder / diarize.MODEL_FILE)
            self.assertFalse(diarize.available(base), "the speaker print model is needed too")
            prints = base / speaker.MODEL_DIR
            prints.mkdir()
            (prints / speaker.MODEL_FILES[0]).write_bytes(b"x")
            self.assertTrue(diarize.available(base))
            (folder / diarize.MODEL_FILE).unlink()
            self.assertFalse(diarize.available(base))

    def test_the_default_folder_is_the_offline_models_folder_and_an_override_wins(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            patch = clean_env(**{config.OFFLINE_MODELS_ENV: root})
            self.addCleanup(patch.stop)
            self.assertIsNone(diarize.model_path())
            self.assertFalse(diarize.available())
            self.assertEqual(diarize.segments(tone(2.0)), {"ok": False, "reason": "no_model"})
            folder = Path(root) / diarize.MODEL_DIR
            folder.mkdir()
            (folder / diarize.MODEL_FILE).write_bytes(b"x")
            self.assertEqual(diarize.model_path(), folder / diarize.MODEL_FILE)
            other = Path(root) / "mine.onnx"
            other.write_bytes(b"x")
            with mock.patch.dict(os.environ, {diarize.MODEL_ENV: str(other)}):
                self.assertEqual(diarize.model_path(), other)
            with mock.patch.dict(os.environ, {diarize.MODEL_ENV: str(Path(root) / "missing.onnx")}):
                self.assertIsNone(diarize.model_path())

    def test_a_piece_is_never_longer_than_meeting_notes_send(self) -> None:
        self.assertEqual(diarize.MAX_PIECE_SECS, meeting.MAX_CHUNK_SECS)
        self.assertEqual(diarize.SAMPLE_RATE, 16000)
        self.assertEqual(diarize.SAMPLE_RATE, speaker.SAMPLE_RATE)
        self.assertEqual(diarize.MIN_TURN_SECS, 0.4)
        # The app gives a piece 20 s (tests/node/identity-meeting.test.js holds that number
        # together with these). The helper, and writing turn by turn, each get at most half of it,
        # so that there is always time left to write the piece down whole.
        self.assertLessEqual(diarize.WORK_TIMEOUT_SECS + diarize.START_SECS, 10)
        self.assertLessEqual(meeting.SPEAKERS_BUDGET_SECS, 10)
        self.assertLess(meeting.SPEAKERS_SLOW_SECS, diarize.WORK_TIMEOUT_SECS)
        self.assertGreaterEqual(meeting.SPEAKERS_STRIKES, 1)

    def test_the_module_reads_and_writes_no_sound_file(self) -> None:
        import re

        source = Path(diarize.__file__).read_text(encoding="utf-8")
        for name in ("import wave", "soundfile", "tempfile", "write_bytes", "write_text", ".tofile(", "np.save", "NamedTemporaryFile"):
            self.assertNotIn(name, source)
        # It never opens a file by name. The only things it opens: the null device, and its own
        # output pipe a second time (the helper).
        self.assertEqual(re.findall(r"(?<![\w.])open\(", source), [])
        self.assertEqual(re.findall(r"\bos\.open\(([^)]*)\)", source), ["os.devnull, os.O_WRONLY"])
        self.assertEqual(re.findall(r"\bos\.fdopen\(([^)]*\))", source), ['os.dup(1)'])


# ── turns ────────────────────────────────────────────────────────────────────


class Tidy(unittest.TestCase):
    def test_turns_are_put_in_order_joined_and_renumbered_by_first_appearance(self) -> None:
        raw = [(9.5, 14.0, 2), (0.0, 4.0, 7), (4.25, 9.0, 7), (14.0, 19.0, 7)]
        turns, order = diarize.tidy(raw, 20.0)
        self.assertEqual(
            turns,
            [{"start": 0.0, "end": 9.0, "speaker": 0}, {"start": 9.5, "end": 14.0, "speaker": 1}, {"start": 14.0, "end": 19.0, "speaker": 0}],
        )
        self.assertEqual(order, [7, 2], "the diarizer's own numbers, in the new order")

    def test_a_turn_under_the_line_is_dropped_and_what_then_touches_is_joined(self) -> None:
        raw = [(0.0, 4.0, 0), (4.0, 4.3, 1), (4.3, 9.0, 0), (9.0, 9.4, 1), (9.4, 12.0, 0)]
        turns, order = diarize.tidy(raw, 12.0)
        # 0.3 s is dropped; 0.4 s is kept.
        self.assertEqual(
            turns,
            [{"start": 0.0, "end": 9.0, "speaker": 0}, {"start": 9.0, "end": 9.4, "speaker": 1}, {"start": 9.4, "end": 12.0, "speaker": 0}],
        )
        self.assertEqual(order, [0, 1])

    def test_a_speaker_with_only_short_turns_is_not_a_speaker_of_the_piece(self) -> None:
        turns, order = diarize.tidy([(0.0, 3.0, 4), (3.0, 3.3, 9), (3.3, 6.0, 4)], 6.0)
        self.assertEqual(turns, [{"start": 0.0, "end": 6.0, "speaker": 0}])
        self.assertEqual(order, [4])

    def test_short_stretches_of_one_speaker_that_touch_count_together(self) -> None:
        turns, _order = diarize.tidy([(1.0, 1.25, 3), (1.25, 1.5, 3)], 5.0)
        self.assertEqual(turns, [{"start": 1.0, "end": 1.5, "speaker": 0}])

    def test_times_stay_inside_the_piece_and_empty_stretches_go(self) -> None:
        turns, order = diarize.tidy([(-1.0, 2.0, 0), (5.0, 5.0, 1), (7.0, 6.0, 1), (58.0, 70.0, 2)], 60.0)
        self.assertEqual(turns, [{"start": 0.0, "end": 2.0, "speaker": 0}, {"start": 58.0, "end": 60.0, "speaker": 1}])
        self.assertEqual(order, [0, 2])
        self.assertEqual(diarize.tidy([], 10.0), ([], []))

    def test_two_people_at_once_stay_two_turns(self) -> None:
        turns, _order = diarize.tidy([(0.0, 5.0, 0), (3.0, 8.0, 1)], 10.0)
        self.assertEqual(turns, [{"start": 0.0, "end": 5.0, "speaker": 0}, {"start": 3.0, "end": 8.0, "speaker": 1}])


class OwnSound(unittest.TestCase):
    def test_only_the_samples_where_that_speaker_speaks_alone(self) -> None:
        data = np.arange(40, dtype=np.int16)  # 4 s at 10 samples a second
        raw = [(0.0, 2.0, 0), (1.0, 3.0, 1), (3.5, 4.0, 0)]
        self.assertEqual(diarize.own_sound(data, raw, 0, rate=10).tolist(), [*range(0, 10), *range(35, 40)])
        self.assertEqual(diarize.own_sound(data, raw, 1, rate=10).tolist(), list(range(20, 30)))
        self.assertEqual(diarize.own_sound(data, raw, 5, rate=10).size, 0)

    def test_at_most_so_many_seconds_go_into_a_print(self) -> None:
        data = np.zeros(60 * 100, dtype=np.int16)
        got = diarize.own_sound(data, [(0.0, 60.0, 0)], 0, rate=100)
        self.assertEqual(got.size, int(diarize.PRINT_MAX_SECS * 100))

    def test_stretches_outside_the_piece_are_ignored(self) -> None:
        data = np.arange(20, dtype=np.int16)
        self.assertEqual(diarize.own_sound(data, [(-5.0, 0.5, 0), (1.5, 9.0, 0), (3.0, 2.0, 0)], 0, rate=10).tolist(), [*range(0, 5), *range(15, 20)])


# ── the work, with a stand-in for the diarizer ───────────────────────────────


class Part:
    def __init__(self, start: float, end: float, who: int) -> None:
        self.start, self.end, self.speaker = start, end, who


class FakeDiarizer:
    def __init__(self, parts: list[Part]) -> None:
        self.parts, self.heard = parts, []

    def process(self, samples):
        self.heard.append(samples)
        parts = self.parts

        class Found:
            def sort_by_start_time(self):
                return sorted(parts, key=lambda part: part.start)

        return Found()


class Work(unittest.TestCase):
    def work(self, pcm: bytes, parts: list[Part], no_print: dict[int, str] | None = None, rate: int = RATE):
        fake = FakeDiarizer(parts)
        made: list[int] = []

        def embed(sound: bytes, sample_rate: int = RATE, **_kwargs):
            made.append(len(sound) // 2)
            why = (no_print or {}).get(len(made) - 1)
            if why:
                return {"ok": False, "reason": why}
            return {"ok": True, "probes": [[0.6, 0.8, float(len(made))]], "model": {"name": "fake-prints", "version": "3"}}

        with mock.patch.object(diarize, "_load", return_value=fake), \
                mock.patch.object(speaker, "embed", embed), \
                mock.patch.object(speaker, "model_name", return_value="fake-prints"), \
                mock.patch("builtins.open", side_effect=AssertionError("a file was opened")):
            return diarize.work(pcm, rate), fake, made

    def test_turns_and_one_print_per_speaker_from_that_speakers_own_sound(self) -> None:
        parts = [Part(9.5, 14.0, 2), Part(0.0, 4.0, 7), Part(4.0, 4.25, 2), Part(4.25, 9.0, 7), Part(14.0, 19.0, 7)]
        got, fake, made = self.work(tone(20.0), parts)
        self.assertGreaterEqual(got.pop("took"), 0)
        self.assertEqual(
            got,
            {
                "ok": True,
                "secs": 20.0,
                "turns": [{"start": 0.0, "end": 9.0, "speaker": 0}, {"start": 9.5, "end": 14.0, "speaker": 1}, {"start": 14.0, "end": 19.0, "speaker": 0}],
                "speakers": [{"index": 0, "seconds": 13.75, "print": [0.6, 0.8, 1.0]}, {"index": 1, "seconds": 4.75, "print": [0.6, 0.8, 2.0]}],
                "model": {"name": "fake-prints", "version": "3"},
            },
        )
        # The diarizer got the whole piece as floats between -1 and 1.
        (samples,) = fake.heard
        self.assertEqual((samples.dtype, samples.size), (np.float32, 20 * RATE))
        self.assertLessEqual(float(np.abs(samples).max()), 1.0)
        # Each print was made of that speaker's own seconds only, the dropped short turn included.
        self.assertEqual(made, [int(13.75 * RATE), int(4.75 * RATE)])
        json.dumps(got)  # the answer crosses the pipe as JSON

    def test_two_people_at_once_are_in_nobodys_print(self) -> None:
        got, _fake, made = self.work(tone(10.0), [Part(0.0, 6.0, 0), Part(5.0, 10.0, 1)])
        self.assertEqual(made, [5 * RATE, 4 * RATE])
        self.assertEqual([s["seconds"] for s in got["speakers"]], [6.0, 5.0])

    def test_a_speaker_whose_sound_gives_no_print_keeps_the_turns(self) -> None:
        got, _fake, _made = self.work(tone(10.0), [Part(0.0, 5.0, 0), Part(5.0, 9.0, 1)], no_print={1: "too_short"})
        self.assertEqual([s["print"] for s in got["speakers"]], [[0.6, 0.8, 1.0], None])
        self.assertEqual(len(got["turns"]), 2)
        got, _fake, _made = self.work(tone(10.0), [Part(0.0, 5.0, 0)], no_print={0: "too_quiet"})
        self.assertEqual(got["speakers"], [{"index": 0, "seconds": 5.0, "print": None}])
        self.assertEqual(got["model"], {"name": "fake-prints", "version": ""})

    def test_prints_are_made_for_the_first_speakers_only(self) -> None:
        parts = [Part(float(i), float(i + 1), i) for i in range(diarize.MAX_SPEAKERS + 2)]
        got, _fake, made = self.work(tone(12.0), parts)
        self.assertEqual(len(got["speakers"]), diarize.MAX_SPEAKERS + 2)
        self.assertEqual(len(made), diarize.MAX_SPEAKERS)
        self.assertEqual([s["print"] is None for s in got["speakers"]], [False] * diarize.MAX_SPEAKERS + [True, True])

    def test_nobody_speaking_gives_no_turns(self) -> None:
        got, _fake, made = self.work(tone(5.0), [])
        self.assertEqual((got["ok"], got["turns"], got["speakers"], made), (True, [], [], []))

    def test_what_is_refused(self) -> None:
        self.assertEqual(self.work(tone(5.0), [], rate=8000)[0], {"ok": False, "reason": "bad_rate"})
        self.assertEqual(self.work(tone(61.0), [])[0], {"ok": False, "reason": "too_long"})
        self.assertEqual(self.work(tone(0.5), [])[0], {"ok": False, "reason": "too_short"})
        self.assertTrue(self.work(tone(60.0), [])[0]["ok"])
        self.assertTrue(self.work(tone(5.0) + b"\1", [])[0]["ok"], "an odd number of bytes is not an error")
        with mock.patch.object(diarize, "_load", return_value=None):
            self.assertEqual(diarize.work(tone(5.0)), {"ok": False, "reason": "no_model"})


# ── the helper's loop ────────────────────────────────────────────────────────


def ask(pcm: bytes, rate: int = RATE) -> bytes:
    return json.dumps({"rate": rate, "bytes": len(pcm)}).encode("ascii") + b"\n" + pcm


class Serve(unittest.TestCase):
    def serve(self, sent: bytes, work=None):
        seen: list[tuple[bytes, int]] = []

        def fake_work(pcm: bytes, rate: int):
            seen.append((pcm, rate))
            return {"ok": True, "n": len(pcm)}

        sink = io.BytesIO()
        with mock.patch.object(diarize, "work", work or fake_work):
            diarize.serve(io.BytesIO(sent), sink)
        return [json.loads(line) for line in sink.getvalue().splitlines()], seen

    def test_one_answer_per_piece_and_the_sound_arrives_byte_for_byte(self) -> None:
        every_byte = bytes(range(256)) * 4  # line breaks and all
        answers, seen = self.serve(ask(every_byte) + ask(b"", 8000) + ask(b"\n\n\r\n" * 5))
        self.assertEqual(answers, [{"ok": True, "n": 1024}, {"ok": True, "n": 0}, {"ok": True, "n": 20}])
        self.assertEqual(seen, [(every_byte, RATE), (b"", 8000), (b"\n\n\r\n" * 5, RATE)])

    def test_it_stops_at_anything_that_is_not_a_piece(self) -> None:
        good = ask(b"ab")
        for bad in (
            b"not json\n",
            b'{"rate": 16000}\n',
            b'{"rate": "x", "bytes": 2}\nab',
            b'["rate", "bytes"]\n',
            json.dumps({"rate": RATE, "bytes": -1}).encode() + b"\n",
            json.dumps({"rate": RATE, "bytes": diarize.MAX_PIECE_BYTES + 1}).encode() + b"\n",
            b'{"rate": 16000, "bytes": 2, "pad": "' + b"x" * 300 + b'"}\nab',
        ):
            answers, seen = self.serve(bad + good)
            self.assertEqual((answers, seen), ([], []), bad[:40])
        # Nothing at all, and less sound than was announced (the engine went away in the middle).
        self.assertEqual(self.serve(b""), ([], []))
        self.assertEqual(self.serve(json.dumps({"rate": RATE, "bytes": 10}).encode() + b"\nshort"), ([], []))
        # What came before it was answered.
        answers, _seen = self.serve(good + b"not json\n" + good)
        self.assertEqual(answers, [{"ok": True, "n": 2}])

    def test_a_piece_that_fails_is_answered_and_the_next_one_is_still_taken(self) -> None:
        calls = []

        def work(pcm: bytes, rate: int):
            calls.append(len(pcm))
            if len(calls) == 1:
                raise RuntimeError("boom")
            return {"ok": True}

        answers, _seen = self.serve(ask(b"ab") + ask(b"abcd"), work)
        self.assertEqual(answers, [{"ok": False, "reason": "failed"}, {"ok": True}])
        self.assertEqual(calls, [2, 4])


# ── the engine's side, with a stand-in for the helper process ────────────────


class Pipe:
    def __init__(self, proc: FakeProc) -> None:
        self.proc, self.closed = proc, False

    def write(self, data: bytes) -> int:
        self.proc.sent += data
        return len(data)

    def flush(self) -> None:
        pass

    def close(self) -> None:
        self.closed = True

    def readline(self) -> bytes:
        proc = self.proc
        proc.reads += 1
        if proc.reads > 1 and proc.hang:
            proc.killed.wait(10)
            return b""
        if proc.reads > 1 and proc.delay:
            proc.killed.wait(proc.delay)
        if proc.killed.is_set() or not proc.lines:
            return b""
        return proc.lines.pop(0)


class FakeProc:
    """Stands in for the helper process: says hello, then answers each piece from a list."""

    def __init__(self, answers=(), *, pid: int = 4242, hello: bytes | None = None, hang: bool = False, delay: float = 0.0) -> None:
        self.pid = pid
        first = json.dumps({"pid": pid}).encode("ascii") + b"\n" if hello is None else hello
        self.lines = [first, *(a if isinstance(a, bytes) else json.dumps(a).encode("ascii") + b"\n" for a in answers)]
        self.hang = hang
        self.delay = delay  # every answer takes this long
        self.reads = 0
        self.sent = bytearray()
        self.killed = threading.Event()
        self.kills = 0
        self.returncode: int | None = None
        self.stdin, self.stdout = Pipe(self), Pipe(self)

    def poll(self) -> int | None:
        return self.returncode

    def kill(self) -> None:
        self.kills += 1
        self.returncode = 1
        self.killed.set()

    def wait(self, timeout: float | None = None) -> int | None:
        return self.returncode


GOOD = {
    "ok": True,
    "secs": 2.0,
    "took": 0.1,
    "turns": [{"start": 0.0, "end": 2.0, "speaker": 0}],
    "speakers": [{"index": 0, "seconds": 2.0, "print": [0.6, 0.8]}],
    "model": {"name": "fake-prints", "version": "2"},
}


class Helper(unittest.TestCase):
    def setUp(self) -> None:
        diarize.close()
        self.procs: list[FakeProc] = []
        self.starts = 0

        def start():
            self.starts += 1
            return diarize._Helper(self.procs.pop(0)) if self.procs else None

        for patch in (
            mock.patch.object(diarize, "available", return_value=True),
            mock.patch.object(diarize, "_start", start),
            # No test here may ever end a real process, whatever number a stand-in carries.
            mock.patch.object(os, "kill", side_effect=AssertionError("a real process would have been ended")),
        ):
            patch.start()
            self.addCleanup(patch.stop)
        self.addCleanup(diarize.close)

    def test_one_helper_takes_piece_after_piece(self) -> None:
        proc = FakeProc([GOOD, GOOD])
        self.procs = [proc]
        first, second = tone(2.0), tone(3.0, freq=330.0)
        self.assertEqual(diarize.segments(first), GOOD)
        self.assertEqual(diarize.segments(second), GOOD)
        self.assertEqual(self.starts, 1)
        # Down the pipe: a line saying how much sound follows, then the sound itself. Nothing else.
        self.assertEqual(bytes(proc.sent), ask(first) + ask(second))
        self.assertEqual(proc.kills, 0)
        # It is stopped when the engine stops.
        diarize.close()
        self.assertEqual(proc.kills, 2, "once to free a piece in work, once when it is closed")
        self.assertTrue(proc.stdin.closed and proc.stdout.closed)
        self.assertIsNone(diarize._helper)
        self.assertIsNone(diarize._idle)

    def test_what_is_refused_never_reaches_a_helper(self) -> None:
        self.procs = [FakeProc([GOOD])]
        self.assertEqual(diarize.segments(tone(2.0), 8000), {"ok": False, "reason": "bad_rate"})
        self.assertEqual(diarize.segments(tone(61.0)), {"ok": False, "reason": "too_long"})
        self.assertEqual(diarize.segments(tone(0.9)), {"ok": False, "reason": "too_short"})
        self.assertEqual(diarize.segments(b""), {"ok": False, "reason": "too_short"})
        with mock.patch.object(diarize, "available", return_value=False):
            self.assertEqual(diarize.segments(tone(2.0)), {"ok": False, "reason": "no_model"})
        self.assertEqual(self.starts, 0)
        self.assertTrue(diarize.segments(tone(60.0))["ok"], "a full piece is taken")

    def test_a_helper_that_is_gone_fails_this_piece_and_the_next_piece_gets_a_new_one(self) -> None:
        gone, fresh = FakeProc([]), FakeProc([GOOD])
        self.procs = [gone, fresh]
        self.assertEqual(diarize.segments(tone(2.0)), {"ok": False, "reason": "helper_failed"})
        self.assertGreaterEqual(gone.kills, 1)
        self.assertIsNone(diarize._helper)
        self.assertEqual(diarize.segments(tone(2.0)), GOOD)
        self.assertEqual(self.starts, 2)

    def test_a_helper_that_ended_between_pieces_is_replaced(self) -> None:
        first, second = FakeProc([GOOD, GOOD]), FakeProc([GOOD])
        self.procs = [first, second]
        self.assertEqual(diarize.segments(tone(2.0)), GOOD)
        first.returncode = 0  # it ended by itself
        self.assertEqual(diarize.segments(tone(2.0)), GOOD)
        self.assertEqual(self.starts, 2)
        self.assertEqual(len(second.sent), len(ask(tone(2.0))))

    def test_answers_that_are_not_answers(self) -> None:
        for answer in (b"not json\n", b"[1, 2]\n", b'"ok"\n', b"\n"):
            self.procs = [FakeProc([answer])]
            self.assertEqual(diarize.segments(tone(2.0)), {"ok": False, "reason": "helper_failed"}, answer)
        for hello in (b"", b"not json\n", b"{}\n", b'{"pid": 0}\n', b'{"pid": -5}\n', b"[]\n"):
            proc = FakeProc([GOOD], hello=hello)
            self.procs = [proc]
            self.assertEqual(diarize.segments(tone(2.0)), {"ok": False, "reason": "helper_failed"}, hello)
            self.assertEqual(bytes(proc.sent), b"", "no sound goes to a helper that did not say who it is")
        # An answer of the wrong shape, and a refusal with a very long reason.
        for answer in ({"ok": True}, {**GOOD, "turns": "x"}, {**GOOD, "speakers": None}, {**GOOD, "model": []}):
            self.procs = [FakeProc([answer])]
            self.assertEqual(diarize.segments(tone(2.0)), {"ok": False, "reason": "failed"})
            diarize.close()
        self.procs = [FakeProc([{"ok": False, "reason": "x" * 100}, {"ok": False}, {"ok": "yes", "reason": "no_model"}])]
        self.assertEqual(diarize.segments(tone(2.0)), {"ok": False, "reason": "x" * 40})
        self.assertEqual(diarize.segments(tone(2.0)), {"ok": False, "reason": "failed"})
        self.assertEqual(diarize.segments(tone(2.0)), {"ok": False, "reason": "no_model"})

    def test_no_helper_could_be_started(self) -> None:
        self.procs = []
        self.assertEqual(diarize.segments(tone(2.0)), {"ok": False, "reason": "no_helper"})
        self.assertEqual(self.starts, 1)

    def test_a_piece_that_takes_too_long_ends_the_helper(self) -> None:
        stuck, fresh = FakeProc(hang=True), FakeProc([GOOD])
        self.procs = [stuck, fresh]
        started = time.monotonic()
        with mock.patch.object(diarize, "WORK_TIMEOUT_SECS", 0.05), mock.patch.object(diarize, "START_SECS", 0.0):
            self.assertEqual(diarize.segments(tone(2.0)), {"ok": False, "reason": "timeout"})
        self.assertLess(time.monotonic() - started, 5)
        self.assertGreaterEqual(stuck.kills, 1)
        self.assertIsNone(diarize._helper)
        self.assertEqual(diarize.segments(tone(2.0)), GOOD)

    def test_a_helper_gets_more_time_for_its_first_piece_only(self) -> None:
        # Every answer takes 0.3 s. A helper that has not done a piece yet (it is starting and
        # loading the models) is given longer; after that, 0.3 s is too long here.
        proc = FakeProc([{"ok": False, "reason": "no_model"}, GOOD, GOOD], delay=0.3)
        self.procs = [proc]
        with mock.patch.object(diarize, "WORK_TIMEOUT_SECS", 0.1), mock.patch.object(diarize, "START_SECS", 5.0):
            self.assertEqual(diarize.segments(tone(2.0)), {"ok": False, "reason": "no_model"})
            self.assertFalse(diarize._helper.loaded, "a refusal is not a piece done")
            self.assertEqual(diarize.segments(tone(2.0)), GOOD)
            self.assertTrue(diarize._helper.loaded)
            self.assertEqual(diarize.segments(tone(2.0)), {"ok": False, "reason": "timeout"})
        self.assertEqual(proc.kills, 2)
        self.assertEqual(self.starts, 1)

    def test_an_idle_helper_is_stopped(self) -> None:
        proc = FakeProc([GOOD])
        self.procs = [proc]
        with mock.patch.object(diarize, "IDLE_SECS", 0.05):
            self.assertEqual(diarize.segments(tone(2.0)), GOOD)
            self.assertTrue(proc.killed.wait(5), "stopped by itself")
            deadline = time.monotonic() + 5
            while diarize._helper is not None and time.monotonic() < deadline:
                time.sleep(0.01)
        self.assertIsNone(diarize._helper)

    def test_a_helper_in_use_is_not_stopped_as_idle(self) -> None:
        proc = FakeProc([GOOD, GOOD])
        self.procs = [proc]
        self.assertEqual(diarize.segments(tone(2.0)), GOOD)
        waiting = diarize._idle
        self.assertIsNotNone(waiting)
        # The timer of the first piece fires late, just after a second piece: nothing is stopped.
        self.assertEqual(diarize.segments(tone(2.0)), GOOD)
        self.assertIsNot(diarize._idle, waiting)
        diarize._idle_stop()
        self.assertEqual(proc.kills, 0)
        self.assertIsNotNone(diarize._helper)

    def test_closing_does_not_wait_for_a_piece_in_work(self) -> None:
        stuck = FakeProc(hang=True)
        self.procs = [stuck]
        answers: list[dict] = []
        worker = threading.Thread(target=lambda: answers.append(diarize.segments(tone(2.0))))
        worker.start()
        deadline = time.monotonic() + 5
        while not stuck.sent and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertTrue(stuck.sent, "the piece is with the helper")
        started = time.monotonic()
        diarize.close()
        worker.join(5)
        self.assertFalse(worker.is_alive())
        self.assertLess(time.monotonic() - started, 3)
        self.assertEqual(answers, [{"ok": False, "reason": "helper_failed"}])
        self.assertIsNone(diarize._helper)

    def test_behind_a_launcher_the_helper_itself_is_ended_but_only_while_the_launcher_runs(self) -> None:
        import signal

        # The helper's first line names a process other than the one that was started (a launcher in front).
        proc = FakeProc([GOOD], pid=100, hello=b'{"pid": 200}\n')
        helper = diarize._Helper(proc)
        self.assertTrue(helper.exchange(tone(2.0), RATE))
        self.assertEqual(helper.pid, 200)
        with mock.patch.object(os, "kill") as kill:
            helper.kill()
            kill.assert_called_once_with(200, signal.SIGTERM)
            self.assertEqual(proc.kills, 1)
            # The launcher has ended: the number may be another program's by now, so it is left alone.
            kill.reset_mock()
            helper.kill()
            kill.assert_not_called()
        # No launcher: the started process is the helper, and ending it is enough.
        own = FakeProc([GOOD], pid=300)
        direct = diarize._Helper(own)
        direct.exchange(tone(2.0), RATE)
        with mock.patch.object(os, "kill") as kill:
            direct.kill()
            kill.assert_not_called()
        self.assertEqual(own.kills, 1)


# ── the real helper process, with no model for it to load ────────────────────


def ended(pid: int, wait_secs: float = 5.0) -> bool:
    """True when no process with this id runs any more (it is waited for a little)."""
    if os.name == "nt":
        import ctypes

        kernel32 = ctypes.windll.kernel32
        kernel32.OpenProcess.restype = ctypes.c_void_p
        kernel32.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
        kernel32.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
        kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
        handle = kernel32.OpenProcess(0x00100000, 0, pid)  # SYNCHRONIZE: may only wait for it
        if not handle:
            return True
        try:
            return kernel32.WaitForSingleObject(handle, int(wait_secs * 1000)) == 0
        finally:
            kernel32.CloseHandle(handle)
    deadline = time.monotonic() + wait_secs
    while time.monotonic() < deadline:
        try:
            os.kill(pid, 0)  # POSIX: asks only whether it is there
        except ProcessLookupError:
            return True
        except PermissionError:
            return False
        time.sleep(0.05)
    return False


class HelperProcess(unittest.TestCase):
    """Starts the helper for real. It finds no model, so it answers `no_model`: enough to see that
    sound crosses the pipe whole, that the checks run on the other side, and that it stops."""

    def setUp(self) -> None:
        diarize.close()
        self.root = tempfile.TemporaryDirectory()
        self.addCleanup(self.root.cleanup)
        patch = clean_env(**{config.OFFLINE_MODELS_ENV: self.root.name})
        self.addCleanup(patch.stop)
        self.addCleanup(diarize.close)

    def test_pieces_cross_the_pipe_whole_and_each_is_answered(self) -> None:
        every_byte = bytes(range(256)) * 250  # 2 s of "sound" with every byte value in it
        self.assertEqual(diarize._ask(every_byte, RATE), {"ok": False, "reason": "no_model"})
        helper = diarize._helper
        self.assertIsNotNone(helper)
        self.assertTrue(helper.alive())
        self.assertGreater(helper.pid, 0)
        self.assertNotEqual(helper.pid, os.getpid())
        # Line breaks and end-of-file bytes are sound like any other.
        self.assertEqual(diarize._ask(b"\r\n\x1a\x00" * 16000, RATE), {"ok": False, "reason": "no_model"})
        self.assertEqual(diarize._ask(tone(0.5), RATE), {"ok": False, "reason": "too_short"})
        self.assertEqual(diarize._ask(tone(2.0), 8000), {"ok": False, "reason": "bad_rate"})
        self.assertEqual(diarize._ask(b"", RATE), {"ok": False, "reason": "too_short"})
        self.assertEqual(diarize._ask(tone(60.0), RATE), {"ok": False, "reason": "no_model"})
        self.assertIs(diarize._helper, helper, "one helper for all of them")

        # When the engine is gone (its end of the pipe closes) the helper ends by itself.
        real = helper.pid
        helper.proc.stdin.close()
        self.assertIsNotNone(helper.proc.wait(timeout=15))
        self.assertTrue(ended(real))
        # The next piece finds it gone and starts another.
        self.assertEqual(diarize._ask(tone(2.0), RATE), {"ok": False, "reason": "no_model"})
        self.assertIsNot(diarize._helper, helper)

    def test_closing_ends_the_helper_and_what_is_behind_a_launcher(self) -> None:
        self.assertEqual(diarize._ask(tone(2.0), RATE), {"ok": False, "reason": "no_model"})
        helper = diarize._helper
        real = helper.pid
        diarize.close()
        self.assertIsNone(diarize._helper)
        self.assertIsNotNone(helper.proc.poll())
        self.assertTrue(ended(real), "the helper itself is gone, not only what started it")

    def test_segments_asks_nobody_while_the_models_are_missing(self) -> None:
        self.assertEqual(diarize.segments(tone(2.0)), {"ok": False, "reason": "no_model"})
        self.assertIsNone(diarize._helper)

    def test_model_files_that_are_not_models_never_take_the_engine_down(self) -> None:
        bad = Path(self.root.name) / "bad.onnx"
        bad.write_bytes(b"not a model")
        with mock.patch.dict(os.environ, {diarize.MODEL_ENV: str(bad), speaker.MODEL_ENV: str(bad)}):
            self.assertTrue(diarize.available())
            got = diarize.segments(tone(2.0))
        # The helper says so, or the model loader ends the helper: either way the engine goes on
        # and the piece is written down whole.
        self.assertFalse(got["ok"])
        self.assertIn(got["reason"], ("no_model", "helper_failed"))


# ── meeting.py ───────────────────────────────────────────────────────────────


def app_config(**extra):
    base = {
        "mode": "custom",
        "voice": "live",
        "keys": {"gemini": "g-key", "anthropic": "a-key"},
        "brain": {"provider": "anthropic", "model": "claude-haiku-5-5", "thinking": "low"},
        "speech": "offline",
    }
    base.update(extra)
    return base


def body(pcm: bytes, cfg: dict, rate: int = RATE, **extra):
    return {"audio": base64.b64encode(pcm).decode("ascii"), "rate": rate, "config": cfg, **extra}


class FakeTranscriber:
    def __init__(self, text: str = "written down by the cloud", error: Exception | None = None) -> None:
        self.text, self.error, self.calls = text, error, 0

    async def transcribe(self, audio, mime, vocabulary):
        self.calls += 1
        if self.error:
            raise self.error
        return self.text

    async def close(self):
        return None


def found(**over):
    base = {
        "ok": True,
        "secs": 20.0,
        "took": 1.5,
        "turns": [{"start": 0.0, "end": 6.0, "speaker": 0}, {"start": 6.5, "end": 12.0, "speaker": 1}, {"start": 12.0, "end": 19.0, "speaker": 0}],
        "speakers": [{"index": 0, "seconds": 13.0, "print": [0.6, 0.8]}, {"index": 1, "seconds": 5.5, "print": None}],
        "model": {"name": "fake-prints", "version": "2"},
    }
    base.update(over)
    return base


class Meeting(unittest.TestCase):
    """meeting.py with stand-ins for the diarizer and for Whisper."""

    def fresh(self) -> None:
        meeting._speakers_off, meeting._speakers_slow = "", 0

    def setUp(self) -> None:
        meeting._cached = None
        self.fresh()
        self.addCleanup(self.fresh)
        self.heard: list[float] = []  # seconds of sound in each transcription, in order
        self.words = lambda nth, secs: f"  words  {nth} "
        self.segments = mock.Mock(return_value=found())

        def transcribe(pcm: bytes, rate: int, language: str = "") -> str:
            self.heard.append(round(len(pcm) / 2 / rate, 2))
            return self.words(len(self.heard), self.heard[-1])

        for patch in (
            mock.patch("jarvis_voice.config.offline_speech_problem", return_value=""),
            mock.patch.object(offline_voice, "transcribe", transcribe),
            mock.patch.object(offline_voice, "set_ears", lambda name, root=None: name),
            mock.patch.object(diarize, "available", return_value=True),
            mock.patch.object(diarize, "segments", self.segments),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    def piece(self, cfg=None, secs: float = 20.0, **extra):
        return run(meeting.transcribe(body(tone(secs), cfg or app_config(), **extra)))

    def test_not_asked_for_is_exactly_as_before(self) -> None:
        self.assertEqual(self.piece(), {"ok": True, "text": "words 1", "route": "offline"})
        self.assertEqual(self.heard, [20.0])
        # Only `true` asks for it.
        for value in (False, None, "true", 1, {"on": True}):
            self.assertEqual(sorted(self.piece(speakers=value)), ["ok", "route", "text"], value)
        self.segments.assert_not_called()

    def test_asked_for_the_piece_is_written_down_turn_by_turn(self) -> None:
        got = self.piece(speakers=True)
        self.assertEqual(
            got,
            {
                "ok": True,
                "text": "words 1 words 2 words 3",
                "route": "offline",
                "lines": [
                    {"speaker": 0, "text": "words 1", "start": 0.0, "end": 6.0},
                    {"speaker": 1, "text": "words 2", "start": 6.5, "end": 12.0},
                    {"speaker": 0, "text": "words 3", "start": 12.0, "end": 19.0},
                ],
                "speakers": [{"index": 0, "seconds": 13.0, "print": [0.6, 0.8]}, {"index": 1, "seconds": 5.5, "print": None}],
                "model": {"name": "fake-prints", "version": "2"},
            },
        )
        # The diarizer got the whole piece at 16 kHz; Whisper got each turn with a little sound around
        # it, but never sound of the turn before or after.
        (pcm, rate), _kwargs = self.segments.call_args
        self.assertEqual((len(pcm), rate), (20 * RATE * 2, RATE))
        self.assertEqual(self.heard, [6.2, 5.6, 7.2])
        self.assertEqual(meeting._speakers_off, "")

    def test_a_piece_at_another_rate_is_brought_to_16_khz_first(self) -> None:
        got = run(meeting.transcribe(body(tone(20.0, rate=48000), app_config(), rate=48000, speakers=True)))
        self.assertEqual(len(got["lines"]), 3)
        (pcm, rate), _kwargs = self.segments.call_args
        self.assertEqual(rate, RATE)
        self.assertAlmostEqual(len(pcm) / 2 / RATE, 20.0, delta=0.01)

    def test_without_the_models_the_piece_is_written_down_whole(self) -> None:
        with mock.patch.object(diarize, "available", return_value=False):
            self.assertEqual(self.piece(speakers=True), {"ok": True, "text": "words 1", "route": "offline"})
        self.segments.assert_not_called()

    def test_a_piece_is_never_lost_over_its_speakers(self) -> None:
        plain = {"ok": True, "text": "words 1", "route": "offline"}
        for answer in (
            {"ok": False, "reason": "helper_failed"},
            {"ok": False, "reason": "no_helper"},
            {"ok": False, "reason": "no_model"},
            {"ok": False, "reason": "failed"},
            {"ok": False, "reason": "timeout"},
            {"ok": False, "reason": "too_short"},
            {"ok": False},
            found(took=99.0),
            found(turns=[]),
            {"ok": True},
            "nonsense",
            None,
        ):
            self.fresh()
            self.heard.clear()
            self.segments.return_value = answer
            self.assertEqual(self.piece(speakers=True), plain, answer)
            self.assertEqual(self.heard, [20.0], answer)
        self.fresh()
        self.heard.clear()
        self.segments.side_effect = RuntimeError("boom")
        self.assertEqual(self.piece(speakers=True), plain)
        self.assertEqual(self.heard, [20.0])

    def test_what_says_nothing_about_this_pc_does_not_switch_it_off(self) -> None:
        # A piece too short to tell speakers apart, a piece with nobody speaking, an answer that
        # makes no sense: however often, the next piece is tried again.
        for answer in ({"ok": False, "reason": "too_short"}, found(turns=[]), {"ok": True}, "nonsense"):
            self.segments.return_value = answer
            for _ in range(meeting.SPEAKERS_STRIKES + 1):
                self.piece(speakers=True)
        self.assertEqual((meeting._speakers_off, meeting._speakers_slow), ("", 0))
        self.segments.return_value = found()
        self.assertEqual(len(self.piece(speakers=True)["lines"]), 3)

    def test_a_helper_in_trouble_is_tried_once_more_and_then_left_alone(self) -> None:
        self.assertEqual(meeting.SPEAKERS_STRIKES, 2)
        self.segments.return_value = {"ok": False, "reason": "helper_failed"}
        self.piece(speakers=True)
        self.assertEqual(meeting._speakers_off, "")
        # A piece that goes well in between clears the count.
        self.segments.return_value = found()
        self.assertEqual(len(self.piece(speakers=True)["lines"]), 3)
        self.segments.return_value = {"ok": False, "reason": "no_helper"}
        self.piece(speakers=True)
        self.assertEqual(meeting._speakers_off, "")
        self.segments.return_value = {"ok": False, "reason": "no_model"}
        self.piece(speakers=True)
        self.assertEqual(meeting._speakers_off, "slow")
        asked = self.segments.call_count
        self.segments.return_value = found()
        self.assertEqual(sorted(self.piece(speakers=True)), ["ok", "route", "text"])
        self.assertEqual(self.segments.call_count, asked, "not asked again until the engine restarts")

    def test_turns_with_no_words_in_them_leave_the_piece_whole(self) -> None:
        self.words = lambda nth, secs: "the whole piece" if secs == 20.0 else "   "
        self.assertEqual(self.piece(speakers=True), {"ok": True, "text": "the whole piece", "route": "offline"})
        self.assertEqual(self.heard, [6.2, 5.6, 7.2, 20.0])
        # A turn with no words in it is left out; the others stay.
        self.heard.clear()
        self.words = lambda nth, secs: "" if nth == 2 else f"words {nth}"
        got = self.piece(speakers=True)
        self.assertEqual([(line["speaker"], line["text"]) for line in got["lines"]], [(0, "words 1"), (0, "words 3")])
        self.assertEqual(got["text"], "words 1 words 3")

    def test_a_pc_too_slow_for_it_writes_pieces_down_whole_from_then_on(self) -> None:
        slow = found(took=meeting.SPEAKERS_SLOW_SECS + 0.5)
        # One slow piece is written down whole (its time is better spent on the words) and forgiven.
        self.segments.return_value = slow
        self.assertEqual(self.piece(speakers=True), {"ok": True, "text": "words 1", "route": "offline"})
        self.assertEqual(self.heard, [20.0])
        self.assertEqual(meeting._speakers_off, "")
        self.segments.return_value = found(took=meeting.SPEAKERS_SLOW_SECS)
        self.assertEqual(len(self.piece(speakers=True)["lines"]), 3, "at the line is not over it")
        self.assertEqual(meeting._speakers_slow, 0)
        # Two in a row: this PC is too slow for it.
        self.segments.return_value = slow
        self.piece(speakers=True)
        self.assertEqual(meeting._speakers_off, "")
        self.piece(speakers=True)
        self.assertEqual(meeting._speakers_off, "slow")
        asked = self.segments.call_count
        self.segments.return_value = found()
        self.assertEqual(sorted(self.piece(speakers=True)), ["ok", "route", "text"])
        self.assertEqual(self.segments.call_count, asked, "not tried again until the engine restarts")

    def test_a_helper_that_was_given_up_on_switches_it_off_at_once(self) -> None:
        self.segments.return_value = {"ok": False, "reason": "timeout"}
        self.assertEqual(self.piece(speakers=True), {"ok": True, "text": "words 1", "route": "offline"})
        self.assertEqual(meeting._speakers_off, "slow")
        self.piece(speakers=True)
        self.assertEqual(self.segments.call_count, 1)

    def test_a_work_time_that_is_not_a_number_is_not_a_slow_piece(self) -> None:
        for took in ("soon", None, True, [9]):
            self.segments.return_value = found(took=took)
            self.assertEqual(len(self.piece(speakers=True)["lines"]), 3, took)
        self.assertEqual((meeting._speakers_off, meeting._speakers_slow), ("", 0))

    def test_out_of_time_the_rest_of_the_piece_is_written_down_in_one_go(self) -> None:
        with mock.patch.object(meeting, "SPEAKERS_BUDGET_SECS", -1.0):
            got = self.piece(speakers=True)
        self.assertEqual(got["lines"], [{"speaker": None, "text": "words 1", "start": 0.0, "end": 20.0}])
        self.assertEqual(got["text"], "words 1")
        self.assertEqual(self.heard, [20.0])
        self.assertEqual(len(got["speakers"]), 2)
        self.assertEqual(meeting._speakers_off, "slow")

    def test_the_cloud_paths_are_unchanged(self) -> None:
        for cfg, route in (
            (app_config(speech="cloud"), "google"),
            (app_config(mode="cloud", keys={}, brain={}, speech="cloud", cloud={"url": "https://gateway.example.com", "token": "t", "brain_model": "claude-sonnet-5", "brain_provider": "anthropic", "transcribe": True}), "cloud"),
        ):
            fake = FakeTranscriber()
            with mock.patch.object(meeting, "_transcriber", return_value=fake):
                self.assertEqual(self.piece(cfg, speakers=True), {"ok": True, "text": "written down by the cloud", "route": route})
            self.assertEqual(fake.calls, 1)
        self.segments.assert_not_called()
        self.assertEqual(self.heard, [])

    def test_a_piece_the_cloud_could_not_take_is_split_on_this_pc(self) -> None:
        fake = FakeTranscriber(error=ClipError("network", "down"))
        with mock.patch.object(meeting, "_transcriber", return_value=fake):
            got = self.piece(app_config(speech="auto"), speakers=True)
        self.assertEqual(got["route"], "offline")
        self.assertEqual(len(got["lines"]), 3)
        with mock.patch.object(meeting, "_transcriber", return_value=fake):
            self.assertEqual(sorted(self.piece(app_config(speech="auto"))), ["ok", "route", "text"])

    def test_a_silent_piece_reaches_nobody(self) -> None:
        got = run(meeting.transcribe(body(b"\0\0" * (20 * RATE), app_config(), speakers=True)))
        self.assertEqual(got, {"ok": True, "text": "", "route": "", "silent": True})
        self.segments.assert_not_called()
        self.assertEqual(self.heard, [])

    def test_closing_the_meeting_path_stops_the_helper(self) -> None:
        with mock.patch.object(diarize, "close") as close:
            run(meeting.close())
            close.assert_called_once_with()
        with mock.patch.object(diarize, "close", side_effect=RuntimeError("boom")):
            run(meeting.close())  # closing goes on


class WriteTurns(unittest.TestCase):
    def write(self, secs: float, turns: list[tuple[float, float, int]], deadline: float | None = None, slow: float = 0.0):
        heard: list[tuple[float, float]] = []
        assert secs * RATE < 65536
        pcm = np.arange(int(secs * RATE), dtype="<u2").tobytes()  # every sample says where it is

        def transcribe(sound: bytes, rate: int, language: str = "") -> str:
            data = np.frombuffer(sound, dtype="<u2")
            heard.append((round(int(data[0]) / rate, 2) if data.size else -1.0, round(data.size / rate, 2)))
            if slow:
                time.sleep(slow)
            return f" turn  {len(heard)}\n"

        with mock.patch.object(offline_voice, "transcribe", transcribe):
            lines, hurried = meeting._write_turns(
                pcm, [{"start": s, "end": e, "speaker": who} for s, e, who in turns], "en", time.monotonic() + 60 if deadline is None else deadline
            )
        return lines, hurried, heard

    def test_a_little_sound_around_a_turn_but_never_the_neighbours(self) -> None:
        lines, hurried, heard = self.write(3.0, [(0.5, 1.0, 0), (1.5, 2.0, 1), (2.0, 2.5, 0)])
        self.assertFalse(hurried)
        self.assertEqual([line["text"] for line in lines], ["turn 1", "turn 2", "turn 3"])
        self.assertEqual([(line["speaker"], line["start"], line["end"]) for line in lines], [(0, 0.5, 1.0), (1, 1.5, 2.0), (0, 2.0, 2.5)])
        # (where the sound starts, how long it is)
        self.assertEqual(heard, [(0.4, 0.8), (1.4, 0.6), (2.0, 0.7)])

    def test_at_the_ends_of_the_piece_and_under_another_speaker(self) -> None:
        _lines, _hurried, heard = self.write(2.0, [(0.0, 1.95, 0)])
        self.assertEqual(heard, [(0.0, 2.0)])
        # Two people at once: each turn is its own stretch, with nothing added on the shared side.
        _lines, _hurried, heard = self.write(2.0, [(0.0, 1.25, 0), (0.75, 1.5, 1)])
        self.assertEqual(heard, [(0.0, 1.25), (0.75, 0.95)])

    def test_past_the_deadline_the_rest_is_one_line_with_no_speaker(self) -> None:
        lines, hurried, heard = self.write(2.0, [(0.0, 0.5, 0), (0.75, 1.0, 1), (1.0, 1.5, 0)], deadline=time.monotonic() + 0.05, slow=0.15)
        self.assertTrue(hurried)
        self.assertEqual(
            lines,
            [{"speaker": 0, "text": "turn 1", "start": 0.0, "end": 0.5}, {"speaker": None, "text": "turn 2", "start": 0.75, "end": 2.0}],
        )
        self.assertEqual(heard, [(0.0, 0.7), (0.65, 1.35)])


# ── the installed models, on generated speech ────────────────────────────────


def real_models() -> bool:
    return diarize.available(config.offline_models_dir())


def spoken_clip() -> bytes | None:
    """About 25 s of generated speech in two of the offline voice's own voices, taking turns.

    None when the offline voice is not installed. Synthetic voices say nothing about real people:
    this is a does-it-run clip.
    """
    if config.offline_speech_problem():
        return None
    import soxr

    sentences = (
        "আজকের সভায় আমরা নতুন প্রকল্পের সময়সূচি নিয়ে কথা বলব।",
        "আমি মনে করি আগামী সপ্তাহের মধ্যে কাজটি শেষ করা সম্ভব।",
        "ঠিক আছে, আমি শুক্রবারের আগে হিসাবটা পাঠিয়ে দেব।",
    )
    voice = offline_voice.synthesizer("bn")
    gap = np.zeros(int(0.6 * RATE), dtype=np.float32)
    parts: list[np.ndarray] = []
    for sentence in sentences:
        for sid in (0, 3):
            audio = voice.generate(sentence, sid=sid, speed=1.0)
            samples = np.asarray(audio.samples, dtype=np.float32)
            if int(audio.sample_rate) != RATE:
                samples = soxr.resample(samples, int(audio.sample_rate), RATE).astype(np.float32)
            parts += [samples, gap]
    clip = np.concatenate(parts)[: int(diarize.MAX_PIECE_SECS * RATE)]
    return (np.clip(clip, -1.0, 1.0) * 32767).astype("<i2").tobytes()


@unittest.skipUnless(real_models(), "the speaker models are not installed (node tools/fetch-offline-models.js --speaker --diarize)")
class RealModels(unittest.TestCase):
    """The installed models on this machine. Checks that it runs and the shape of the answer, not
    how well speakers are told apart: no labelled recording exists to measure that on."""

    clip: bytes | None = None

    @classmethod
    def setUpClass(cls) -> None:
        cls.clip = spoken_clip()

    def fresh(self) -> None:
        meeting._speakers_off, meeting._speakers_slow = "", 0

    def setUp(self) -> None:
        if self.clip is None:
            self.skipTest("the offline voice is not installed, so there is no speech to try it on")
        self.fresh()
        self.addCleanup(self.fresh)
        self.addCleanup(diarize.close)

    def test_a_piece_of_generated_speech_comes_back_as_turns_and_prints(self) -> None:
        secs = len(self.clip) / 2 / RATE
        got = diarize.segments(self.clip, RATE)
        self.assertTrue(got["ok"], got)
        self.assertAlmostEqual(got["secs"], secs, delta=0.01)
        self.assertGreater(got["took"], 0)

        turns = got["turns"]
        self.assertGreaterEqual(len(turns), 1)
        self.assertEqual([t["start"] for t in turns], sorted(t["start"] for t in turns))
        seen: list[int] = []
        for at, turn in enumerate(turns):
            self.assertGreaterEqual(turn["start"], 0)
            self.assertLessEqual(turn["end"], secs + 0.01)
            self.assertGreaterEqual(turn["end"] - turn["start"], diarize.MIN_TURN_SECS - 0.011)  # times are rounded
            if at:
                self.assertNotEqual(turn["speaker"], turns[at - 1]["speaker"], "neighbouring turns of one speaker are one turn")
            if turn["speaker"] not in seen:
                seen.append(turn["speaker"])
        self.assertEqual(seen, list(range(len(seen))), "speakers are numbered in the order they first speak")

        speakers = got["speakers"]
        self.assertEqual([s["index"] for s in speakers], list(range(len(seen))))
        self.assertEqual(got["model"]["name"], speaker.model_name())
        size = int(got["model"]["version"])
        prints = [s["print"] for s in speakers if s["print"] is not None]
        self.assertGreaterEqual(len(prints), 1)
        for vector in prints:
            self.assertEqual(len(vector), size)
            self.assertAlmostEqual(sum(v * v for v in vector), 1.0, places=3)
        for one in speakers:
            self.assertGreater(one["seconds"], 0)
        json.dumps(got)

        # The helper stays for the next piece.
        helper = diarize._helper
        self.assertTrue(helper is not None and helper.alive())
        again = diarize.segments(self.clip, RATE)
        self.assertTrue(again["ok"], again)
        self.assertIs(diarize._helper, helper)
        diarize.close()
        self.assertIsNone(diarize._helper)
        self.assertIsNotNone(helper.proc.poll())

    def test_the_meeting_path_writes_the_same_piece_down_with_and_without_speakers(self) -> None:
        cfg = app_config()
        plain = run(meeting.transcribe(body(self.clip, cfg)))
        self.assertEqual(sorted(plain), ["ok", "route", "text"])
        self.assertEqual((plain["ok"], plain["route"]), (True, "offline"))
        self.assertTrue(plain["text"].strip())
        self.assertIsNone(diarize._helper, "not asked for: no helper was started")

        got = run(meeting.transcribe(body(self.clip, cfg, speakers=True)))
        if meeting._speakers_off:
            self.skipTest("this PC is too slow for it: the piece was written down whole, as it should be")
        self.assertEqual(sorted(got), ["lines", "model", "ok", "route", "speakers", "text"])
        self.assertEqual((got["ok"], got["route"]), (True, "offline"))
        self.assertGreaterEqual(len(got["lines"]), 1)
        for line in got["lines"]:
            self.assertEqual(sorted(line), ["end", "speaker", "start", "text"])
            self.assertTrue(line["text"].strip())
            self.assertIn(line["speaker"], [s["index"] for s in got["speakers"]])
            self.assertLess(line["start"], line["end"])
        self.assertEqual(got["text"], " ".join(line["text"] for line in got["lines"]))
        run(meeting.close())
        self.assertIsNone(diarize._helper, "closing the meeting path stops the helper")


if __name__ == "__main__":
    unittest.main()

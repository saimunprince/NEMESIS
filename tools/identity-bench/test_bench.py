"""The identity bench's Python half: the clip folder, WAV reading, the two calls per clip, the file it
writes, and the arithmetic of the speed report.

    voice-runtime/venv/Scripts/python.exe -m unittest discover -s tools/identity-bench -p "test_*.py"

Made sound and a stand-in for the speaker module only: no model, no microphone, no recording.
tests/node/identity-bench.test.js runs this file too, and runs the real model end to end.
"""

from __future__ import annotations

import json
import struct
import tempfile
import unittest
import wave
from pathlib import Path

import benchlib as bl
import speed
import voice_embed

RATE = 16000


def pcm_of(*samples: int) -> bytes:
    return struct.pack(f"<{len(samples)}h", *samples)


class FakeSpeaker:
    """Stands in for jarvis_voice.speaker: remembers how it was called, prints nothing real."""

    MAX_STRETCH_SECS = 30.0
    MIN_SPEECH_SECS = 1.2
    WINDOW_SECS = 4.0
    MAX_WINDOWS = 4

    def __init__(self, answer: dict | None = None) -> None:
        self.calls: list[dict] = []
        self.answer = answer

    def embed(self, pcm: bytes, sample_rate: int = RATE, *, windows: bool = False, min_speech_secs: float = 1.2, check_end: bool = False) -> dict:
        self.calls.append({"bytes": len(pcm), "rate": sample_rate, "windows": windows, "min_speech_secs": min_speech_secs, "check_end": check_end})
        if self.answer is not None:
            return self.answer
        count = 2 if windows and len(pcm) >= 2 * int(self.WINDOW_SECS * sample_rate) * 2 else 1
        return {"ok": True, "probes": [[0.6, 0.8]] * count, "model": {"name": "fake", "version": "2"},
                "quality": {"secs": round(len(pcm) / 2 / sample_rate, 2), "speech_secs": round(len(pcm) / 2 / sample_rate, 2), "level_db": -18.0}}


class Order(unittest.TestCase):
    def test_numbers_in_names_sort_as_numbers(self) -> None:
        names = ["clip10.wav", "clip2.wav", "Clip1.wav", "a.wav", "clip2b.wav"]
        self.assertEqual(sorted(names, key=bl.natural_key), ["a.wav", "Clip1.wav", "clip2.wav", "clip2b.wav", "clip10.wav"])

    def test_a_name_that_starts_with_a_number_or_has_other_digits_does_not_break_it(self) -> None:
        names = ["10.wav", "9.wav", "x²1.wav", "১২.wav"]
        self.assertEqual(sorted(names, key=bl.natural_key)[:2], ["9.wav", "10.wav"])


class Folder(unittest.TestCase):
    def make(self, root: Path, *files: str) -> None:
        for name in files:
            bl.write_wav16(root / name, pcm_of(0, 1, 2, 3), RATE)

    def test_the_layout_and_the_order(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.make(root, "bo/2.wav", "bo/10.wav", "bo/far/1.wav", "al/b.wav", "al/a.WAV", "al/near/1.wav", "al/far/1.wav",
                      "_unknown/loose.wav", "_unknown/guest/1.wav", "_unknown/guest/phone/2.wav",
                      "_attack/al/replay.wav", "_attack/al/phone/replay.wav")
            (root / "al" / "notes.txt").write_text("not sound", encoding="utf-8")
            clips, notes = bl.collect_clips(root)
            self.assertEqual(notes, [])
            self.assertEqual(
                [(c["set"], c["person"], c["condition"], c["file"]) for c in clips],
                [
                    ("enrolled", "al", "", "al/a.WAV"),
                    ("enrolled", "al", "", "al/b.wav"),
                    ("enrolled", "al", "far", "al/far/1.wav"),
                    ("enrolled", "al", "near", "al/near/1.wav"),
                    ("enrolled", "bo", "", "bo/2.wav"),
                    ("enrolled", "bo", "", "bo/10.wav"),
                    ("enrolled", "bo", "far", "bo/far/1.wav"),
                    ("unknown", "", "", "_unknown/loose.wav"),
                    ("unknown", "guest", "", "_unknown/guest/1.wav"),
                    ("unknown", "guest", "phone", "_unknown/guest/phone/2.wav"),
                    ("attack", "al", "", "_attack/al/replay.wav"),
                    ("attack", "al", "phone", "_attack/al/phone/replay.wav"),
                ],
            )

    def test_what_is_not_read_is_said(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.make(root, "loose.wav", "_other/x.wav", "_attack/stray.wav", "al/1.wav", "al/far/deep/2.wav", ".hidden/1.wav")
            clips, notes = bl.collect_clips(root)
            self.assertEqual([c["file"] for c in clips], ["al/1.wav"])
            self.assertEqual(len(notes), 4)
            self.assertTrue(any("root" in note for note in notes))
            self.assertTrue(any("_other" in note for note in notes))
            self.assertTrue(any("_attack" in note for note in notes))
            self.assertTrue(any("al/far" in note for note in notes))

    def test_an_empty_folder_gives_nothing(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(bl.collect_clips(Path(tmp)), ([], []))


class Wav(unittest.TestCase):
    def test_mono_comes_back_as_it_is_with_its_rate(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "a.wav"
            bl.write_wav16(path, pcm_of(1, -2, 3, -4), 22050)
            self.assertEqual(bl.read_wav16(path), (pcm_of(1, -2, 3, -4), 22050, 1))

    def test_stereo_is_averaged(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "a.wav"
            bl.write_wav16(path, pcm_of(1000, 3000, -500, -1500, 7, 7), 44100, channels=2)
            self.assertEqual(bl.read_wav16(path), (pcm_of(2000, -1000, 7), 44100, 2))

    def test_the_extensible_header_is_read(self) -> None:
        data = pcm_of(5, 6, 7)
        # WAVE_FORMAT_EXTENSIBLE: 16 usual bytes, cbSize 22, valid bits, channel mask, the PCM sub-format.
        fmt = struct.pack("<HHIIHH", 0xFFFE, 1, RATE, RATE * 2, 2, 16) + struct.pack("<HHI", 22, 16, 4) + struct.pack("<H", 1) + bytes(14)
        body = b"WAVE" + b"fmt " + struct.pack("<I", len(fmt)) + fmt + b"LIST" + struct.pack("<I", 3) + b"abc\0" + b"data" + struct.pack("<I", len(data)) + data
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "a.wav"
            path.write_bytes(b"RIFF" + struct.pack("<I", len(body)) + body)
            self.assertEqual(bl.read_wav16(path), (data, RATE, 1))

    def test_a_recording_that_was_cut_off_gives_what_is_there(self) -> None:
        fmt = struct.pack("<HHIIHH", 1, 1, RATE, RATE * 2, 2, 16)
        body = b"WAVE" + b"fmt " + struct.pack("<I", 16) + fmt + b"data" + struct.pack("<I", 4000) + pcm_of(9, 8) + b"\x01"
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "a.wav"
            path.write_bytes(b"RIFF" + struct.pack("<I", 0xFFFFFFFF) + body)
            self.assertEqual(bl.read_wav16(path), (pcm_of(9, 8), RATE, 1))

    def test_what_is_not_16_bit_pcm_is_refused_with_the_reason(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            eight = Path(tmp) / "eight.wav"
            with wave.open(str(eight), "wb") as out:
                out.setnchannels(1)
                out.setsampwidth(1)
                out.setframerate(RATE)
                out.writeframes(bytes([128] * 100))
            with self.assertRaisesRegex(ValueError, "16-bit PCM"):
                bl.read_wav16(eight)
            floats = Path(tmp) / "float.wav"
            fmt = struct.pack("<HHIIHH", 3, 1, RATE, RATE * 4, 4, 32)
            body = b"WAVE" + b"fmt " + struct.pack("<I", 16) + fmt + b"data" + struct.pack("<I", 8) + bytes(8)
            floats.write_bytes(b"RIFF" + struct.pack("<I", len(body)) + body)
            with self.assertRaisesRegex(ValueError, "16-bit PCM"):
                bl.read_wav16(floats)
            other = Path(tmp) / "other.wav"
            other.write_bytes(b"ID3 this is an mp3 with the wrong name")
            with self.assertRaisesRegex(ValueError, "not a WAV"):
                bl.read_wav16(other)
            headless = Path(tmp) / "headless.wav"
            headless.write_bytes(b"RIFF" + struct.pack("<I", 4) + b"WAVE")
            with self.assertRaisesRegex(ValueError, "no format"):
                bl.read_wav16(headless)


class MadeSound(unittest.TestCase):
    def test_it_has_the_length_asked_for_and_passes_the_apps_own_sound_check(self) -> None:
        from jarvis_voice import speaker

        for secs in (2.0, 4.0, 10.0):
            pcm = bl.generated_sound(secs, RATE)
            self.assertEqual(len(pcm), int(secs * RATE) * 2)
            quality = speaker.measure(pcm, RATE)
            self.assertEqual(speaker.problem(quality, bl.ENROL_MIN_SPEECH_SECS), "", quality)
        self.assertEqual(bl.generated_sound(1.0), bl.generated_sound(1.0), "the same sound every time")
        self.assertNotEqual(bl.generated_sound(1.0, pitch=110.0), bl.generated_sound(1.0, pitch=200.0))


class TwoCalls(unittest.TestCase):
    """What voice_embed asks of the app's speaker module for one clip."""

    def test_the_enrolment_call_is_the_apps_route(self) -> None:
        speaker = FakeSpeaker()
        pcm = bytes(RATE * 2 * 3)
        result = voice_embed.enrol_print(speaker, pcm, RATE)
        self.assertTrue(result["ok"])
        self.assertEqual(speaker.calls, [{"bytes": len(pcm), "rate": RATE, "windows": False, "min_speech_secs": 2.0, "check_end": False}])

    def test_the_route_turns_away_a_rate_or_a_length_it_does_not_take(self) -> None:
        speaker = FakeSpeaker()
        self.assertEqual(voice_embed.enrol_print(speaker, bytes(100), 7999), {"ok": False, "reason": "bad_rate"})
        self.assertEqual(voice_embed.enrol_print(speaker, bytes(100), 48001), {"ok": False, "reason": "bad_rate"})
        # 1,050,000 bytes are exactly 1,400,000 base64 characters: the most the route takes.
        self.assertEqual(voice_embed.b64_length(3), 4)
        self.assertEqual(voice_embed.b64_length(4), 8)
        self.assertEqual(voice_embed.b64_length(1_050_000), 1_400_000)
        self.assertTrue(voice_embed.enrol_print(speaker, bytes(1_050_000), RATE)["ok"])
        self.assertEqual(voice_embed.enrol_print(speaker, bytes(1_050_002), RATE), {"ok": False, "reason": "too_long"})
        self.assertEqual(len(speaker.calls), 1, "a clip the route turns away never reaches the model")

    def test_the_live_call_is_windowed_and_holds_no_more_than_the_tap_does(self) -> None:
        speaker = FakeSpeaker()
        voice_embed.live_prints(speaker, bytes(RATE * 2 * 40), RATE)
        voice_embed.live_prints(speaker, bytes(RATE * 2 * 5), RATE)
        self.assertEqual(speaker.calls, [
            {"bytes": RATE * 2 * 30, "rate": RATE, "windows": True, "min_speech_secs": 1.2, "check_end": True},
            {"bytes": RATE * 2 * 5, "rate": RATE, "windows": True, "min_speech_secs": 1.2, "check_end": True},
        ])

    def test_one_clip_becomes_one_entry(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "al" / "far" / "1.wav"
            bl.write_wav16(path, bytes(RATE * 2 * 9), RATE)
            clip = {"set": "enrolled", "person": "al", "condition": "far", "path": path, "file": "al/far/1.wav"}
            item = voice_embed.embed_clip(FakeSpeaker(), clip)
            self.assertEqual({key: item[key] for key in ("set", "person", "condition", "file", "rate", "channels", "secs")},
                             {"set": "enrolled", "person": "al", "condition": "far", "file": "al/far/1.wav", "rate": RATE, "channels": 1, "secs": 9.0})
            self.assertEqual(item["print"], [0.6, 0.8])
            self.assertEqual(item["probes"], [[0.6, 0.8], [0.6, 0.8]])
            self.assertEqual((item["print_reason"], item["probes_reason"]), ("", ""))
            self.assertGreaterEqual(item["print_ms"], 0.0)
            self.assertGreaterEqual(item["probes_ms"], 0.0)

    def test_a_clip_the_app_turns_away_keeps_the_reason_and_no_print(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "1.wav"
            bl.write_wav16(path, bytes(RATE * 2), RATE)
            clip = {"set": "unknown", "person": "", "condition": "", "path": path, "file": "_unknown/1.wav"}
            item = voice_embed.embed_clip(FakeSpeaker({"ok": False, "reason": "too_short", "quality": {"speech_secs": 0.4, "level_db": -30.0}}), clip)
            self.assertIsNone(item["print"])
            self.assertEqual(item["probes"], [])
            self.assertEqual((item["print_reason"], item["probes_reason"], item["speech_secs"]), ("too_short", "too_short", 0.4))

    def test_a_file_that_cannot_be_read_is_an_entry_with_the_reason_not_a_crash(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "1.wav"
            path.write_bytes(b"nope")
            speaker = FakeSpeaker()
            item = voice_embed.embed_clip(speaker, {"set": "enrolled", "person": "al", "condition": "", "path": path, "file": "al/1.wav"})
            self.assertIsNone(item["print"])
            self.assertEqual(item["probes"], [])
            self.assertTrue(item["print_reason"].startswith("bad_file:"))
            self.assertEqual(speaker.calls, [])


class Output(unittest.TestCase):
    def doc(self) -> dict:
        items = [
            {"set": "enrolled", "person": "al", "condition": "", "file": "al/1.wav", "secs": 3.0, "print": [0.6, 0.8], "print_reason": "", "print_ms": 40.0,
             "probes": [[0.6, 0.8]], "probes_reason": "", "probes_ms": 41.0},
            {"set": "unknown", "person": "", "condition": "", "file": "_unknown/1.wav", "secs": 0.5, "print": None, "print_reason": "too_short", "print_ms": 0.4,
             "probes": [], "probes_reason": "too_short", "probes_ms": 0.3},
        ]
        return {"format": bl.FORMAT, "version": bl.FORMAT_VERSION, "modality": "voice", "model": {"name": "fake", "version": "2"},
                "load": {"import_secs": 0.02, "model_secs": 0.5}, "memory_mb": {"start": {"rss": 20.0}, "end": {"rss": 150.0}}, "notes": [], "items": items}

    def test_the_file_reads_back_as_it_was_written_with_a_clip_per_line(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "deep" / "out.prints.json"
            voice_embed.write_prints(self.doc(), path)
            text = path.read_text(encoding="utf-8")
            self.assertEqual(json.loads(text), self.doc())
            self.assertEqual(sum(1 for line in text.splitlines() if line.startswith('  {"set"')), 2)

    def test_the_summary_names_what_was_turned_away(self) -> None:
        text = voice_embed.summary(self.doc())
        self.assertIn("People: 1 clip(s), by label: al 1", text)
        self.assertIn("Not enrolled: 1 clip(s), by label: (no name) 1", text)
        self.assertIn("Enrolment print: 1 of 2 clips. Live prints: 1 of 2 clips.", text)
        self.assertIn("_unknown/1.wav: enrolment too_short, live too_short", text)
        self.assertIn("One print: median 40.0 ms", text)

    def test_a_folder_with_no_clips_is_said_and_nothing_is_loaded(self) -> None:
        said: list[str] = []
        with tempfile.TemporaryDirectory() as tmp:
            self.assertIsNone(voice_embed.run(Path(tmp), log=said.append))
        self.assertTrue(any("No WAV files" in line for line in said))


class Machine(unittest.TestCase):
    def test_memory_is_a_reading_in_megabytes_or_nothing(self) -> None:
        memory = bl.process_memory()
        for value in memory.values():
            self.assertGreater(value, 1.0)
            self.assertLess(value, 100_000.0)

    def test_the_machine_is_named(self) -> None:
        machine = bl.machine()
        self.assertTrue(machine["cpu"])
        self.assertGreater(machine["logical_cpus"], 0)
        self.assertTrue(machine["system"])

    def test_the_middle_of_several_runs(self) -> None:
        self.assertEqual(bl.middle([30.0, 10.0, 20.0, 100.0, 40.0]), {"median": 30.0, "min": 10.0, "max": 100.0, "n": 5})
        self.assertEqual(bl.middle([1.0, 2.0]), {"median": 1.5, "min": 1.0, "max": 2.0, "n": 2})
        self.assertEqual(bl.middle([]), {"median": None, "min": None, "max": None, "n": 0})


class Speed(unittest.TestCase):
    """The arithmetic of the speed report on made-up runs: no process is started, no model is loaded."""

    def runs(self) -> list[dict]:
        def run(load: float, two: list[float], before: float, after: float) -> dict:
            stages = (("before", before), ("after_import", before + 4), ("after_load", before + 60), ("after_prints", after))
            return {
                "model": "fake", "dim": 2, "import_ms": 10.0, "load_ms": load, "first_print_ms": 50.0,
                "print_ms": {"2": two, "4": [60.0, 62.0, 64.0], "10": [150.0, 160.0, 170.0]},
                "live10_ms": [155.0, 165.0, 175.0], "live10_windows": 2,
                "memory_mb": {stage: {"rss": value} for stage, value in stages},
            }

        return [run(500.0, [30.0, 34.0, 90.0], 36.0, 150.0), run(900.0, [31.0, 33.0, 35.0], 37.0, 155.0), run(520.0, [29.0, 40.0, 41.0], 36.5, 152.5)]

    def measure_with(self, answer) -> dict:
        real = speed.subprocess.run
        speed.subprocess.run = lambda *args, **kwargs: answer()
        try:
            return speed.measure(3, 3, log=lambda line: None)
        finally:
            speed.subprocess.run = real

    def test_the_report_is_the_median_over_the_runs_with_the_lowest_and_the_highest(self) -> None:
        queue = [json.dumps(run) for run in self.runs()]

        class Done:
            returncode = 0
            stderr = ""

            def __init__(self) -> None:
                self.stdout = "a line the engine logged\n" + queue.pop(0) + "\n"

        report = self.measure_with(Done)
        self.assertEqual(report["load_ms"], {"median": 520.0, "min": 500.0, "max": 900.0, "n": 3})
        self.assertEqual(report["load_ms_each_run"], [500.0, 900.0, 520.0])
        # The median of each run's calls (34, 33, 40), then the median of those; single calls apart.
        self.assertEqual(report["print_ms"]["2"], {"median": 34.0, "min": 33.0, "max": 40.0, "n": 3, "fastest_call": 29.0, "slowest_call": 90.0, "calls": 9})
        self.assertEqual(report["live10_ms"], {"median": 165.0, "min": 165.0, "max": 165.0, "n": 3})
        # Added per run: 150 - 36, 155 - 37, 152.5 - 36.5.
        self.assertEqual(report["memory_mb"]["rss"]["added"], {"median": 116.0, "min": 114.0, "max": 118.0, "n": 3})
        self.assertNotIn("private", report["memory_mb"])
        text = speed.text(report)
        self.assertIn("model load                520.0 ms (lowest 500.0, highest 900.0; 3 runs)", text)
        self.assertIn("each run, in order      500, 900, 520 ms", text)
        self.assertIn("one print from  2 s       34.0 ms (lowest 33.0, highest 40.0; 3 runs); single calls 29.0 to 90.0 ms over 9 calls", text)
        self.assertIn("speed only", text)

    def test_a_run_that_fails_stops_the_measurement(self) -> None:
        class Failed:
            returncode = 1
            stdout = ""
            stderr = "The speaker model is not installed."

        with self.assertRaises(SystemExit) as caught:
            self.measure_with(Failed)
        self.assertIn("not installed", str(caught.exception))


if __name__ == "__main__":
    unittest.main()

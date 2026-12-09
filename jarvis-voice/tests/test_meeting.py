"""Meeting notes (B7): meeting.py — which speech path writes a piece down, and what is never uploaded."""

from __future__ import annotations

import asyncio
import base64
import unittest
from unittest import mock

import numpy as np

from jarvis_voice import meeting, visual
from jarvis_voice.clip_ears import ClipError
from jarvis_voice.config import ConfigError


def app_config(**extra):
    base = {
        "mode": "custom",
        "voice": "live",
        "keys": {"gemini": "g-key", "anthropic": "a-key"},
        "brain": {"provider": "anthropic", "model": "claude-haiku-5-5", "thinking": "low"},
        "speech": "cloud",
    }
    base.update(extra)
    return base


def cloud_config(transcribe=True, **extra):
    return app_config(
        mode="cloud", keys={}, brain={},
        cloud={"url": "https://gateway.example.com", "token": "t", "brain_model": "claude-sonnet-5", "brain_provider": "anthropic", "transcribe": transcribe},
        **extra,
    )


def tone(secs=2.0, rate=16000, amp=4000):
    t = np.arange(int(secs * rate)) / rate
    return (np.sin(2 * np.pi * 220 * t) * amp).astype(np.int16).tobytes()


def body(pcm, config, rate=16000):
    return {"audio": base64.b64encode(pcm).decode("ascii"), "rate": rate, "config": config}


class FakeTranscriber:
    def __init__(self, text="hello team", error=None):
        self.text, self.error, self.calls = text, error, []

    async def transcribe(self, audio, mime, vocabulary):
        self.calls.append((len(audio), mime, list(vocabulary)))
        if self.error:
            raise self.error
        return self.text

    async def close(self):
        return None


def run(coro):
    return asyncio.run(coro)


class RouteTests(unittest.TestCase):
    def route(self, cfg, offline_ok=True):
        with mock.patch("jarvis_voice.config.offline_speech_problem", return_value="" if offline_ok else "missing"):
            return meeting.route_for(meeting.meeting_settings(cfg))

    def test_cloud_speech_on_own_key_is_google(self):
        self.assertEqual(self.route(app_config()), "google")

    def test_no_key_no_route(self):
        self.assertEqual(self.route(app_config(keys={"anthropic": "a"})), "")

    def test_offline_speech_is_offline(self):
        self.assertEqual(self.route(app_config(speech="offline")), "offline")
        with self.assertRaises(ConfigError) as caught:
            self.route(app_config(speech="offline"), offline_ok=False)
        self.assertEqual(caught.exception.code, "offline_models_missing")

    def test_auto_without_key_is_offline(self):
        self.assertEqual(self.route(app_config(speech="auto", keys={"anthropic": "a"})), "offline")
        self.assertEqual(self.route(app_config(speech="auto")), "google")

    def test_cloud_needs_gateway_transcription(self):
        self.assertEqual(self.route(cloud_config()), "cloud")
        self.assertEqual(self.route(cloud_config(transcribe=False)), "")
        self.assertEqual(self.route(cloud_config(transcribe=False, speech="auto")), "offline")

    def test_added_languages_reach_the_transcriber(self):
        settings = meeting.meeting_settings(app_config(extra_languages=["ur-PK"]))
        self.assertIn("ur-PK", settings.ears.clip_languages)


class TranscribeTests(unittest.TestCase):
    def setUp(self):
        meeting._cached = None

    def test_silence_is_never_uploaded(self):
        fake = FakeTranscriber()
        with mock.patch.object(meeting, "_transcriber", return_value=fake):
            got = run(meeting.transcribe(body(b"\x00\x00" * 32000, app_config())))
        self.assertEqual(got, {"ok": True, "text": "", "route": "", "silent": True})
        self.assertEqual(fake.calls, [])

    def test_google_piece(self):
        fake = FakeTranscriber("we ship friday")
        with mock.patch.object(meeting, "_transcriber", return_value=fake):
            got = run(meeting.transcribe(body(tone(), app_config())))
        self.assertEqual(got, {"ok": True, "text": "we ship friday", "route": "google"})
        self.assertEqual(len(fake.calls), 1)
        self.assertIn("Jarvis", fake.calls[0][2])

    def test_resampled_from_48k(self):
        fake = FakeTranscriber()
        with mock.patch.object(meeting, "_transcriber", return_value=fake):
            got = run(meeting.transcribe(body(tone(rate=48000), app_config(), rate=48000)))
        self.assertTrue(got["ok"])

    def test_missing_route_code(self):
        got = run(meeting.transcribe(body(tone(), app_config(keys={"anthropic": "a"}))))
        self.assertEqual(got, {"ok": False, "code": "gemini_key_missing"})

    def test_failure_code(self):
        fake = FakeTranscriber(error=ClipError("rate_limit", "429"))
        with mock.patch.object(meeting, "_transcriber", return_value=fake):
            got = run(meeting.transcribe(body(tone(), app_config())))
        self.assertEqual(got["code"], "rate_limit")

    def test_auto_falls_back_offline_on_network(self):
        fake = FakeTranscriber(error=ClipError("network", "down"))
        with mock.patch.object(meeting, "_transcriber", return_value=fake), \
                mock.patch("jarvis_voice.config.offline_speech_problem", return_value=""), \
                mock.patch.object(meeting, "_offline", new=mock.AsyncMock(return_value="  offline  words ")):
            got = run(meeting.transcribe(body(tone(), app_config(speech="auto"))))
        self.assertEqual(got, {"ok": True, "text": "offline words", "route": "offline"})

    def test_bad_input(self):
        for bad in ({"audio": "", "config": app_config()}, {"audio": "!!", "rate": 16000, "config": app_config()},
                    {"audio": "AAAA", "rate": 11025, "config": app_config()}):
            with self.assertRaises(ConfigError):
                run(meeting.transcribe(bad))

    def test_too_long(self):
        with self.assertRaises(ConfigError):
            run(meeting.transcribe(body(tone(secs=61), app_config())))


class SummaryKindTests(unittest.TestCase):
    def test_visual_drawer_knows_meeting(self):
        self.assertIn("meeting", visual.KINDS)
        self.assertLess(visual.MAX_OUTPUT_TOKENS["meeting"], visual.MAX_OUTPUT_TOKENS["page"])


if __name__ == "__main__":
    unittest.main()

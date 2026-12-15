"""clip_ears: push-to-talk clips — audio shaping, the two transcribers and the service (no mic, no network)."""

import asyncio
import base64
import io
import json
import unittest
import wave
from types import SimpleNamespace
from unittest import mock

import httpx
import numpy as np

try:
    from jarvis_voice import clip_ears as ce
except ImportError as error:  # pragma: no cover
    ce = None
    _MISSING = str(error)

RATE = ce.SAMPLE_RATE if ce else 16000


def _tone(secs: float, amplitude: int = 8000, rate: int = RATE) -> bytes:
    t = np.arange(int(secs * rate)) / rate
    return (amplitude * np.sin(2 * np.pi * 220 * t)).astype(np.int16).tobytes()


def _silence(secs: float, rate: int = RATE) -> bytes:
    return b"\x00\x00" * int(secs * rate)


class _Skip(unittest.TestCase):
    def setUp(self):
        if ce is None:  # pragma: no cover
            self.skipTest(f"pipecat missing: {_MISSING}")


class AudioShape(_Skip):
    def test_pcm_to_wav_round_trip(self):
        pcm = _tone(0.1)
        with wave.open(io.BytesIO(ce.pcm_to_wav(pcm, 8000))) as wav:
            self.assertEqual((wav.getnchannels(), wav.getsampwidth(), wav.getframerate()), (1, 2, 8000))
            self.assertEqual(wav.readframes(10_000), pcm)

    def test_encode_prefers_opus(self):
        data, mime = ce.encode_clip(_tone(0.5))
        if mime == "audio/ogg":
            self.assertEqual(data[:4], b"OggS")
        else:  # this runtime's libsndfile has no Opus: the WAV fallback
            self.assertEqual(data[:4], b"RIFF")

    def test_encode_falls_back_to_wav(self):
        with mock.patch("soundfile.write", side_effect=RuntimeError("no opus")):
            data, mime = ce.encode_clip(_tone(0.2))
        self.assertEqual(mime, "audio/wav")
        self.assertEqual(data[:4], b"RIFF")

    def test_trim_keeps_speech_and_margins(self):
        pcm = _silence(1.0) + _tone(0.5) + _silence(1.0)
        trimmed = ce.trim_silence(pcm)
        secs = len(trimmed) / 2 / RATE
        self.assertAlmostEqual(secs, 0.5 + 2 * ce.TRIM_MARGIN_SECS, delta=0.05)

    def test_trim_leaves_short_silent_and_edge_clips(self):
        self.assertEqual(ce.trim_silence(b"\x00\x00" * 10), b"\x00\x00" * 10)
        quiet = _silence(1.0)
        self.assertEqual(ce.trim_silence(quiet), quiet)
        loud_to_end = _silence(1.0) + _tone(0.3)
        self.assertTrue(ce.trim_silence(loud_to_end).endswith(_tone(0.3)[-100:]))

    def test_resample(self):
        self.assertEqual(ce._resample(b"", 48000), b"")
        pcm = _tone(0.1)
        self.assertIs(ce._resample(pcm, RATE), pcm)
        self.assertEqual(len(ce._resample(_tone(0.1, rate=48000), 48000)), len(pcm))

    def test_clip_add_seconds_cap_and_silence(self):
        clip = ce._Clip(started=0.0)
        self.assertTrue(clip.silent())
        clip.add(_silence(0.5), RATE)
        self.assertAlmostEqual(clip.seconds, 0.5)
        self.assertTrue(clip.silent())
        clip.add(_tone(0.1, rate=48000), 48000)
        self.assertAlmostEqual(clip.seconds, 0.6, places=3)
        self.assertFalse(clip.silent())
        with mock.patch.object(ce, "MAX_CLIP_SECS", 0.5):
            clip.add(_tone(1.0), RATE)
        self.assertAlmostEqual(clip.seconds, 0.6, places=3)


class CloudTranscriber(_Skip, unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        _Skip.setUp(self)

    def make(self, handler):
        return ce.CloudClipTranscriber(url="https://gw.test", token="tok", transport=httpx.MockTransport(handler))

    async def test_transcribe_posts_clip_and_vocabulary(self):
        seen = {}

        def handler(request):
            seen["path"] = request.url.path
            seen["body"] = json.loads(request.content)
            seen["auth"] = request.headers["authorization"]
            return httpx.Response(200, json={"text": "  kal   subah  "})

        t = self.make(handler)
        self.assertEqual(await t.transcribe(b"abc", "audio/ogg", ["Jarvis"]), "kal subah")
        self.assertEqual(seen["path"], ce.TRANSCRIBE_PATH)
        self.assertEqual(seen["auth"], "Bearer tok")
        self.assertEqual(seen["body"], {"audio": base64.b64encode(b"abc").decode(), "mime": "audio/ogg", "vocabulary": ["Jarvis"]})
        await t.close()

    async def test_no_vocabulary_key_when_empty(self):
        bodies = []

        def handler(request):
            bodies.append(json.loads(request.content))
            return httpx.Response(200, json={})

        t = self.make(handler)
        self.assertEqual(await t.transcribe(b"a", "audio/wav", []), "")
        self.assertNotIn("vocabulary", bodies[0])
        await t.close()

    async def test_errors(self):
        cases = [
            (httpx.Response(404), "cloud_unavailable", False),
            (httpx.Response(402, json={"error": {"message": "no plan"}}), "cloud_no_plan", True),
            (httpx.Response(401), "cloud_signin", True),
            (httpx.Response(500), "cloud_unavailable", False),
            (httpx.Response(200, content=b"not json"), "cloud_unavailable", False),
        ]
        for response, code, permanent in cases:
            with self.subTest(code=code, status=response.status_code):
                t = self.make(lambda r, response=response: response)
                with self.assertRaises(ce.ClipError) as caught:
                    await t.transcribe(b"a", "audio/wav", [])
                self.assertEqual((caught.exception.code, caught.exception.permanent), (code, permanent))
                await t.close()

    async def test_network_error_and_warm(self):
        def handler(request):
            raise httpx.ConnectError("refused", request=request)

        t = self.make(handler)
        with self.assertRaises(ce.ClipError) as caught:
            await t.transcribe(b"a", "audio/wav", [])
        self.assertEqual(caught.exception.code, "network")
        await t.warm()  # swallowed
        t._http.aclose = mock.AsyncMock(side_effect=RuntimeError("x"))
        await t.close()  # swallowed


class DirectTranscriber(_Skip, unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        _Skip.setUp(self)

    def make(self, generate):
        client = SimpleNamespace(aio=SimpleNamespace(models=SimpleNamespace(generate_content=generate), aclose=mock.AsyncMock()))
        with mock.patch("google.genai.Client", return_value=client) as made:
            t = ce.DirectClipTranscriber(api_key="test-key", model="test-model", languages=["ur-PK", "en-US"])
        self.assertEqual(made.call_args.kwargs["api_key"], "test-key")
        return t, client

    async def test_transcribe_joins_parts_of_the_first_candidate(self):
        calls = {}

        async def generate(model, contents, config):
            calls.update(model=model, config=config, contents=contents)
            parts = [SimpleNamespace(text="mujhe  kal"), SimpleNamespace(text=None), SimpleNamespace(text="subah")]
            other = SimpleNamespace(content=SimpleNamespace(parts=[SimpleNamespace(text="ignored")]))
            return SimpleNamespace(candidates=[SimpleNamespace(content=SimpleNamespace(parts=parts)), other])

        t, client = self.make(generate)
        self.assertIsNone(await t.warm())
        self.assertEqual(await t.transcribe(b"x", "audio/ogg", ["Jarvis"]), "mujhe kal subah")
        self.assertEqual(calls["model"], "test-model")
        audio_config = calls["config"].audio_transcription_config
        self.assertEqual(audio_config.language_codes, ["ur-PK", "en-US"])
        self.assertEqual(audio_config.custom_vocabulary, ["Jarvis"])
        await t.close()
        client.aio.aclose.assert_awaited_once()

    async def test_no_candidates_is_empty(self):
        async def generate(**kwargs):
            return SimpleNamespace(candidates=None)

        t, _ = self.make(generate)
        self.assertEqual(await t.transcribe(b"x", "audio/wav", []), "")

    async def test_sdk_error_becomes_clip_error(self):
        async def generate(**kwargs):
            raise RuntimeError("API key not valid. Please pass a valid API key.")

        t, client = self.make(generate)
        with self.assertRaises(ce.ClipError) as caught:
            await t.transcribe(b"x", "audio/wav", [])
        self.assertTrue(caught.exception.permanent)
        client.aio.aclose.side_effect = RuntimeError("closed")
        await t.close()  # swallowed


class FakeTranscriber:
    def __init__(self, results):
        self.results = list(results)
        self.calls = []
        self.warmed = 0
        self.closed = 0

    async def warm(self):
        self.warmed += 1

    async def transcribe(self, audio, mime, vocabulary):
        self.calls.append((mime, vocabulary))
        result = self.results.pop(0)
        if isinstance(result, BaseException):
            raise result
        return result

    async def close(self):
        self.closed += 1


class Listener:
    def __init__(self):
        self.pending = 0
        self.done = []

    def clip_pending(self):
        self.pending += 1

    async def clip_done(self, heard):
        self.done.append(heard)


class Service(_Skip, unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        _Skip.setUp(self)

    def make(self, results, listener=None, notify=None, vocabulary=None):
        self.transcriber = FakeTranscriber(results)
        stt = ce.ClipSTTService(transcriber=self.transcriber, vocabulary=vocabulary, turn_listener=listener,
                                notify=notify, grace_secs=0.0, timeout_secs=1.0)
        stt.create_task = lambda coroutine, name=None: asyncio.get_running_loop().create_task(coroutine)

        async def cancel_task(task, timeout=None):
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

        stt.cancel_task = cancel_task
        stt.push_frame = mock.AsyncMock()
        stt.push_error = mock.AsyncMock()
        self.assertFalse(stt.can_generate_metrics())
        return stt

    async def speak(self, stt, audio):
        stt._begin()
        await stt.process_audio_frame(SimpleNamespace(audio=audio, sample_rate=RATE), None)
        stt._end()
        await asyncio.gather(*list(stt._jobs))

    async def test_a_spoken_clip_becomes_one_final_sentence(self):
        listener = Listener()
        stt = self.make(["mujhe kal subah"], listener=listener, vocabulary=["Jarvis", " ", 7] + [f"w{i}" for i in range(30)])
        self.assertEqual(len(stt._vocabulary), 24)
        await self.speak(stt, _silence(0.3) + _tone(1.0) + _silence(0.3))
        frame = stt.push_frame.await_args.args[0]
        self.assertEqual(frame.text, "mujhe kal subah")
        self.assertTrue(frame.finalized)
        self.assertEqual((listener.pending, listener.done), (1, [True]))
        self.assertEqual(stt.clips_done, 1)
        self.assertEqual(self.transcriber.calls[0][1][:2], ["Jarvis", "7"])

    async def test_silent_or_short_clip_is_not_sent(self):
        listener = Listener()
        stt = self.make([], listener=listener)
        await self.speak(stt, _silence(1.0))
        await self.speak(stt, _tone(0.1))
        self.assertEqual(self.transcriber.calls, [])
        self.assertEqual(listener.done, [False, False])
        stt.push_frame.assert_not_awaited()

    async def test_transient_error_retries_once(self):
        stt = self.make([ce.ClipError("network", "blip"), "second try"])
        await self.speak(stt, _tone(1.0))
        self.assertEqual(len(self.transcriber.calls), 2)
        self.assertEqual(stt.push_frame.await_args.args[0].text, "second try")

    async def test_two_failures_tell_the_app_to_ask_again(self):
        told = []

        async def notify(data):
            told.append(data)

        listener = Listener()
        stt = self.make([ce.ClipError("network", "x"), asyncio.TimeoutError()], listener=listener, notify=notify)
        await self.speak(stt, _tone(1.0))
        self.assertEqual(told, [{"type": "jarvis-unheard", "code": "network"}])
        self.assertEqual(listener.done, [False])
        stt.push_error.assert_not_awaited()

    async def test_permanent_error_is_pushed(self):
        stt = self.make([ce.ClipError("cloud_no_plan", "no plan", permanent=True)])
        await self.speak(stt, _tone(1.0))
        self.assertEqual(len(self.transcriber.calls), 1)
        self.assertIn("jarvis:cloud_no_plan", stt.push_error.await_args.args[0])

    async def test_notify_failure_is_swallowed(self):
        async def notify(data):
            raise RuntimeError("app gone")

        stt = self.make([ce.ClipError("network", "x"), ce.ClipError("network", "y")], notify=notify)
        await self.speak(stt, _tone(1.0))
        stt.push_frame.assert_not_awaited()

    async def test_broken_clip_still_ends_the_turn(self):
        listener = Listener()
        stt = self.make([ValueError("bug")], listener=listener)
        await self.speak(stt, _tone(1.0))
        self.assertEqual(listener.done, [False])

    async def test_double_start_and_end_are_ignored(self):
        stt = self.make([])
        stt._end()  # no clip
        stt._begin()
        clip = stt._clip
        stt._begin()
        self.assertIs(stt._clip, clip)
        await stt.process_audio_frame(SimpleNamespace(audio=b"", sample_rate=RATE), None)
        self.assertEqual(clip.seconds, 0)
        await stt._drop_jobs()

    async def test_begin_rewarms_an_idle_connection(self):
        stt = self.make([])
        stt._last_call = 0.0
        stt._begin()
        await asyncio.gather(*list(stt._jobs))
        self.assertEqual(self.transcriber.warmed, 1)
        stt._clip = None
        stt._begin()  # warmed just now: not again
        self.assertEqual(len(stt._jobs), 0)

    async def test_warm_failure_is_swallowed(self):
        stt = self.make([])
        self.transcriber.warm = mock.AsyncMock(side_effect=RuntimeError("x"))
        await stt._warm()

    async def test_frames_drive_the_clip(self):
        from pipecat.frames.frames import ProposedUserStartedSpeakingFrame, ProposedUserStoppedSpeakingFrame
        from pipecat.processors.frame_processor import FrameDirection

        stt = self.make([])
        with mock.patch.object(ce.STTService, "process_frame", mock.AsyncMock()):
            await stt.process_frame(ProposedUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)
            self.assertIsNotNone(stt._clip)
            await stt.process_frame(ProposedUserStoppedSpeakingFrame(), FrameDirection.DOWNSTREAM)
            self.assertIsNotNone(stt._clip.ending)
            await stt.process_frame(ProposedUserStartedSpeakingFrame(), FrameDirection.UPSTREAM)
        await asyncio.gather(*list(stt._jobs))
        self.assertEqual([frame async for frame in stt.run_stt(b"")], [None])

    async def test_stop_and_cancel_close_the_transcriber(self):
        stt = self.make([])
        with mock.patch.object(ce.STTService, "stop", mock.AsyncMock()), mock.patch.object(ce.STTService, "cancel", mock.AsyncMock()):
            stt._begin()
            stt._last_call = 0
            await stt.stop(None)
            await stt.cancel(None)
        self.assertEqual(self.transcriber.closed, 2)
        self.assertEqual(stt._jobs, set())

    async def test_start_warms(self):
        stt = self.make([])
        with mock.patch.object(ce.STTService, "start", mock.AsyncMock()):
            await stt.start(None)
        await asyncio.gather(*list(stt._jobs))
        self.assertEqual(self.transcriber.warmed, 1)


if __name__ == "__main__":
    unittest.main()

"""pipeline.py audio wiring: which ears / mouth a session gets, and push-to-talk audio frames (no devices)."""

import unittest
from types import SimpleNamespace
from unittest import mock

try:
    from jarvis_voice import pipeline
    from jarvis_voice import clip_ears, ears, tts_gemini
    from jarvis_voice.cloud import CloudSpeech, LISTEN_PATH
except ImportError as error:  # pragma: no cover
    pipeline = None
    _MISSING = str(error)


def _settings(cloud=False, engine="tts", backup="", push_to_talk=False):
    return SimpleNamespace(
        is_cloud=cloud,
        cloud=SimpleNamespace(url="http://127.0.0.1:8787", token="cloud-token"),
        keys=SimpleNamespace(gemini="test-key", gemini_backup=backup),
        ears=SimpleNamespace(
            model="ears-model", languages=["ur-PK"], phrases=["Jarvis"], gate=True, gate_confidence=0.6,
            gate_min_volume=0.3, gate_start_secs=0.05, gate_hangover_secs=0.7, gate_preroll_secs=0.9,
            clip_timeout_secs=9.0, clip_model="clip-model", clip_languages=["ur-PK", "en-US"],
        ),
        character=SimpleNamespace(name="Nova"),
        voice=SimpleNamespace(live_model="live-model", model="tts-model", style="warm", chunk_min_chars=100,
                              chunk_next_min_chars=200, chunk_max_hold_secs=0.5),
        voice_engine=engine,
        voice_name="Kore",
        voice_model="tts-model",
        guards=SimpleNamespace(garbled_filter=True),
        push_to_talk=push_to_talk,
    )


class _Skip(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        if pipeline is None:  # pragma: no cover
            self.skipTest(f"pipecat missing: {_MISSING}")


class Ears(_Skip):
    def test_own_key_ears_with_gate_and_phrases(self):
        with mock.patch.object(ears.GeminiSTTService, "_create_client", lambda this: None):
            stt = pipeline.build_stt(_settings())
        self.assertFalse(stt._cloud)
        self.assertEqual(stt._api_key, "test-key")
        gate = stt.gate_settings
        self.assertEqual((gate.enabled, gate.confidence, gate.preroll_secs), (True, 0.6, 0.9))
        self.assertEqual(stt._settings.adaptation_phrases, ["Jarvis", "Nova"])
        self.assertIsNone(stt._keys)  # one key: no spare pool

    def test_cloud_ears_use_the_gateway_and_token(self):
        with mock.patch.object(ears.GeminiSTTService, "_create_client", lambda this: None), \
                mock.patch.object(pipeline, "allow_plain_gateway") as plain:
            stt = pipeline.build_stt(_settings(cloud=True))
        self.assertTrue(stt._cloud)
        self.assertEqual(stt._api_key, "cloud-token")
        plain.assert_called_once_with(stt, "http://127.0.0.1:8787")

    def test_clip_ears_cloud_and_direct(self):
        cloud = pipeline.build_clip_stt(_settings(cloud=True))
        self.assertIsInstance(cloud._transcriber, clip_ears.CloudClipTranscriber)
        self.assertEqual(cloud._vocabulary, ["Jarvis", "Nova"])
        self.assertEqual(cloud._timeout_secs, 9.0)
        with mock.patch("google.genai.Client") as client:
            direct = pipeline.build_clip_stt(_settings())
        self.assertIsInstance(direct._transcriber, clip_ears.DirectClipTranscriber)
        self.assertEqual(direct._transcriber._languages, ["ur-PK", "en-US"])
        self.assertEqual(client.call_args.kwargs["api_key"], "test-key")

    def test_ptt_stop_strategy_found_or_none(self):
        self.assertIsNone(pipeline.ptt_stop_strategy(SimpleNamespace()))
        strategy = mock.Mock(spec=pipeline.PushToTalkStopStrategy)
        params = SimpleNamespace(user_turn_strategies=SimpleNamespace(stop=[object(), strategy]))
        self.assertIs(pipeline.ptt_stop_strategy(params), strategy)


class Mouth(_Skip):
    def test_cloud_voice(self):
        speaker = pipeline.build_speaker(_settings(cloud=True))
        self.assertIsInstance(speaker, CloudSpeech)

    async def test_live_voice(self):
        with mock.patch.object(tts_gemini, "speech_client", lambda key, timeout=None: SimpleNamespace(key=key)):
            speaker = pipeline.build_speaker(_settings(engine="live"))
        self.assertIsInstance(speaker, tts_gemini.LiveSpeech)
        self.assertEqual(speaker._model, "live-model")

    async def test_expressive_voice_falls_back_to_live(self):
        notify = mock.AsyncMock()
        with mock.patch.object(tts_gemini, "speech_client", lambda key, timeout=None: SimpleNamespace(key=key)), \
                mock.patch.dict(tts_gemini._budgets, clear=True):
            speaker = pipeline.build_speaker(_settings(backup="spare-key"), notify)
            self.assertIsInstance(speaker, tts_gemini.ExpressiveSpeech)
            self.assertEqual([lane.name for lane in speaker._key._lanes._lanes], ["key", "backup"])
            standard = speaker._standard_speaker()
        self.assertIsInstance(standard, tts_gemini.LiveSpeech)
        self.assertIs(speaker._notify, notify)

    def test_build_tts_passes_voice_settings(self):
        with mock.patch.dict(tts_gemini._budgets, clear=True):
            tts = pipeline.build_tts(_settings(cloud=True))
        self.assertEqual(tts._base_style, "warm")
        self.assertIsInstance(tts._speaker, CloudSpeech)
        self.assertEqual(tts._text_aggregator._min_chars, 100)


class PushToTalkAudio(_Skip):
    def test_buffered_audio_is_cut_into_20_ms_frames(self):
        self.assertEqual(pipeline.buffered_audio_frames(b"", 16000), [])
        self.assertEqual(pipeline.buffered_audio_frames(b"\x00\x00", 0), [])
        frames = pipeline.buffered_audio_frames(b"\x01\x00" * 700 + b"\x02", 16000)  # 1400 bytes + odd byte
        self.assertEqual([len(f.audio) for f in frames], [640, 640, 120])
        self.assertTrue(all(f.sample_rate == 16000 and f.num_channels == 1 for f in frames))

    def test_buffered_audio_is_capped(self):
        frames = pipeline.buffered_audio_frames(b"\x00" * (pipeline.MAX_BUFFERED_AUDIO_BYTES + 6400), 16000)
        self.assertEqual(sum(len(f.audio) for f in frames), pipeline.MAX_BUFFERED_AUDIO_BYTES)

    async def test_manual_turn_reaches_only_sessions_with_a_worker(self):
        ptt_worker = mock.Mock(queue_frames=mock.AsyncMock())
        open_worker = mock.Mock(queue_frames=mock.AsyncMock())
        sessions = [
            SimpleNamespace(worker=None, settings=_settings(push_to_talk=True)),
            SimpleNamespace(worker=ptt_worker, settings=_settings(push_to_talk=True)),
            SimpleNamespace(worker=open_worker, settings=_settings(push_to_talk=False)),
        ]
        with mock.patch.object(pipeline, "active_sessions", return_value=sessions):
            self.assertTrue(await pipeline.manual_turn("start", b"\x00\x00" * 320, 16000))
            sent = ptt_worker.queue_frames.await_args.args[0]
            self.assertIsInstance(sent[0], pipeline.ProposedUserStartedSpeakingFrame)
            self.assertEqual(len(sent), 2)  # the start signal + one 20 ms frame
            self.assertEqual(len(open_worker.queue_frames.await_args.args[0]), 1)  # audio only, no turn signal
            open_worker.queue_frames.reset_mock()
            self.assertTrue(await pipeline.manual_turn("end"))
            self.assertIsInstance(ptt_worker.queue_frames.await_args.args[0][0], pipeline.ProposedUserStoppedSpeakingFrame)
            open_worker.queue_frames.assert_not_awaited()  # VAD owns the turn there
        with mock.patch.object(pipeline, "active_sessions", return_value=[]):
            self.assertFalse(await pipeline.manual_turn("start"))


if __name__ == "__main__":
    unittest.main()

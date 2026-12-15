"""ears.SeamlessGeminiSTTService: line switching, gate, recovery — fake Google lines, fake clock, no mic."""

import asyncio
import unittest
from types import SimpleNamespace
from unittest import mock

import numpy as np

try:
    from jarvis_voice import ears
except ImportError as error:  # pragma: no cover
    ears = None
    _MISSING = str(error)

RATE = 16000
CHUNK = b"\x10\x00" * 1600  # 0.1 s of quiet-ish PCM
SILENT = b"\x00\x00" * 1600
RATE_LIMIT = "429 RESOURCE_EXHAUSTED. You exceeded your current quota, please check your plan and billing details."
BAD_KEY = "API key not valid. Please pass a valid API key."


class Clock:
    def __init__(self, t: float = 1000.0):
        self.t = t

    def __call__(self) -> float:
        return self.t


class Session:
    def __init__(self, number: int):
        self.number = number
        self.sent: list = []
        self.fail: BaseException | None = None
        self.messages: list = []
        self.end_empty = False  # True: receive() ends at once when it has nothing (a dropped line)
        self.gone = asyncio.Event()

    async def send_realtime_input(self, audio=None, audio_stream_end=None):
        if self.fail:
            raise self.fail
        self.sent.append("end" if audio_stream_end else len(audio.data))

    async def receive(self):
        messages, self.messages = list(self.messages), []
        for message in messages:
            yield message
        if not messages and not self.end_empty:
            await self.gone.wait()  # a live line waits until it is closed

    @property
    def audio_bytes(self) -> int:
        return sum(item for item in self.sent if item != "end")


class Context:
    def __init__(self, session: Session, fail: BaseException | None = None):
        self.session = session
        self.fail = fail
        self.exited = False

    async def __aenter__(self):
        if self.fail:
            raise self.fail
        return self.session

    async def __aexit__(self, *exc):
        self.exited = True
        self.session.gone.set()


class Google:
    """Hands out lines; `fail_next` makes the next opens fail with these errors."""

    def __init__(self):
        self.contexts: list[Context] = []
        self.fail_next: list[BaseException] = []

    def connect(self, model=None, config=None):
        fail = self.fail_next.pop(0) if self.fail_next else None
        context = Context(Session(len(self.contexts) + 1), fail)
        self.contexts.append(context)
        return context


def _msg(interim=None, final=None, go_away=None):
    content = None
    if interim is not None or final is not None:
        content = SimpleNamespace(
            interim_input_transcription=SimpleNamespace(text=interim) if interim is not None else None,
            input_transcription=SimpleNamespace(text=final) if final is not None else None,
        )
    return SimpleNamespace(server_content=content, go_away=go_away)


class _Base(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        if ears is None:  # pragma: no cover
            self.skipTest(f"pipecat missing: {_MISSING}")

    def make(self, **kwargs):
        with mock.patch.object(ears.GeminiSTTService, "_create_client", lambda this: None):
            stt = ears.SeamlessGeminiSTTService(api_key="test-key", **kwargs)
        stt._sample_rate = RATE
        self.clock = Clock()
        stt._now = self.clock
        self.google = Google()
        stt._client = SimpleNamespace(aio=SimpleNamespace(live=SimpleNamespace(connect=self.google.connect)))
        stt._build_live_config = lambda: None
        stt.push_error = mock.AsyncMock()
        stt._call_event_handler = mock.AsyncMock()
        stt._handle_interim_transcription = mock.AsyncMock()
        stt._handle_input_transcription = mock.AsyncMock()
        stt.recover_delays_secs = (0.0, 0.0)
        stt.tick_secs = 0.005
        self.stt = stt
        return stt

    async def asyncTearDown(self):
        stt = getattr(self, "stt", None)
        if stt is not None:
            await stt._disconnect()

    async def line(self, active=True):
        line = await self.stt._open_line()
        line.task.cancel()  # the fake has no messages; the test drives `_on_message` itself
        await asyncio.gather(line.task, return_exceptions=True)
        line.task = None
        if active:
            self.stt._activate(line)
        return line

    async def settle(self):
        for _ in range(5):
            await asyncio.sleep(0)
        helpers = [task for task in self.stt._helpers if not task.done()]
        if helpers:
            await asyncio.wait(helpers, timeout=2.0)


class Helpers(unittest.TestCase):
    def setUp(self):
        if ears is None:  # pragma: no cover
            self.skipTest(f"pipecat missing: {_MISSING}")

    def test_seconds(self):
        self.assertEqual(ears._seconds("59s"), 59.0)
        self.assertEqual(ears._seconds(" 1.5 s "), 1.5)
        self.assertEqual(ears._seconds(7), 7.0)
        self.assertIsNone(ears._seconds(None))
        self.assertIsNone(ears._seconds("soon"))

    def test_rms(self):
        self.assertEqual(ears._rms(b""), 0.0)
        self.assertEqual(ears._rms(b"\x00"), 0.0)
        loud = np.full(100, 1000, dtype=np.int16).tobytes() + b"\x01"  # odd byte dropped
        self.assertAlmostEqual(ears._rms(loud), 1000.0, places=3)

    def test_short(self):
        self.assertEqual(ears._short(ValueError("a\n  b")), "a b")
        self.assertEqual(ears._short(ValueError()), "ValueError")
        self.assertEqual(len(ears._short("x" * 500)), 300)

    def test_speech_gate_states(self):
        from pipecat.audio.vad.vad_analyzer import VADState

        gate = ears.SpeechGate(ears.GateSettings())
        self.assertFalse(gate.ready)
        states = iter([VADState.SPEAKING, VADState.STOPPING, VADState.QUIET, VADState.STARTING])
        gate._vad = SimpleNamespace(_run_analyzer=lambda audio: next(states))
        self.assertTrue(gate.ready)
        self.assertEqual([gate.voice(CHUNK) for _ in range(4)], [True, True, False, False])

    def test_speech_gate_prepare_builds_vad_with_settings(self):
        made = {}

        class FakeVAD:
            def __init__(self, params):
                made["params"] = params

            def set_sample_rate(self, rate):
                made["rate"] = rate

        settings = ears.GateSettings(confidence=0.7, start_secs=0.1, hangover_secs=0.9, min_volume=0.2)
        with mock.patch("pipecat.audio.vad.silero.SileroVADAnalyzer", FakeVAD):
            gate = ears.SpeechGate(settings)
            gate.prepare(8000)
        self.assertTrue(gate.ready)
        self.assertEqual(made["rate"], 8000)
        self.assertEqual((made["params"].confidence, made["params"].stop_secs), (0.7, 0.9))


class ConnectAndClose(_Base):
    async def test_connect_opens_a_line_and_disconnect_closes_it(self):
        stt = self.make()
        await stt._connect()
        self.assertEqual(stt.stats["lines"], 1)
        self.assertIs(stt._session, self.google.contexts[0].session)
        stt._call_event_handler.assert_awaited_with("on_connected")
        await stt._connect()  # already open: nothing new
        self.assertEqual(len(self.google.contexts), 1)
        stt.stats["heard_secs"] = 10.0
        await stt._disconnect()
        self.assertTrue(self.google.contexts[0].exited)
        self.assertIsNone(stt._line)
        stt._call_event_handler.assert_awaited_with("on_disconnected")

    async def test_connect_failure_raises_without_a_spare_key(self):
        stt = self.make()
        self.google.fail_next = [RuntimeError(BAD_KEY)]
        with self.assertRaises(RuntimeError):
            await stt._connect()

    async def test_connect_moves_to_spare_key_on_rate_limit(self):
        pool = mock.Mock()
        pool.current.return_value = "gemini"
        pool.rotate.return_value = ("gemini_backup", "spare-key")
        stt = self.make(keys=pool)
        self.google.fail_next = [RuntimeError(RATE_LIMIT)]
        with mock.patch.object(stt, "_create_client", lambda: None):
            await stt._connect()
        self.assertEqual(stt._api_key, "spare-key")
        self.assertEqual(stt.stats["key_switches"], 1)
        self.assertIsNotNone(stt._line)

    async def test_switch_key_errors_are_swallowed(self):
        pool = mock.Mock()
        pool.current.side_effect = RuntimeError("broken pool")
        stt = self.make(keys=pool)
        self.assertFalse(stt._switch_key(RATE_LIMIT))
        pool.current.side_effect = None
        pool.rotate.return_value = None
        self.assertFalse(stt._switch_key(RATE_LIMIT))

    async def test_gate_that_will_not_load_leaves_all_audio_going(self):
        stt = self.make(gate=ears.GateSettings(enabled=True))
        with mock.patch.object(ears.SpeechGate, "prepare", side_effect=OSError("onnx blocked")):
            await stt._prepare_gate()
        self.assertFalse(stt.gate_active)
        self.assertTrue(stt._wanted(CHUNK))

    async def test_gate_loads(self):
        stt = self.make(gate=ears.GateSettings(enabled=True))
        with mock.patch.object(ears.SpeechGate, "prepare", lambda self, rate: setattr(self, "_vad", object())):
            await stt._prepare_gate()
        self.assertTrue(stt.gate_active)

    async def test_reconnect_without_a_line_connects(self):
        stt = self.make()
        await stt._do_reconnect()
        self.assertIsNotNone(stt._line)

    async def test_reconnect_with_a_line_asks_for_rotation_and_drops_standby(self):
        stt = self.make()
        await self.line()
        standby = await self.line(active=False)
        stt._standby = standby
        await stt._do_reconnect()
        self.assertTrue(stt._rotate_requested)
        self.assertIsNone(stt._standby)
        self.assertTrue(standby.closed)

    async def test_reconnect_while_closing_does_nothing(self):
        stt = self.make()
        stt._closing = True
        await stt._do_reconnect()
        self.assertEqual(self.google.contexts, [])

    async def test_vad_frames_track_speaking(self):
        stt = self.make()
        from pipecat.frames.frames import VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame
        from pipecat.processors.frame_processor import FrameDirection

        with mock.patch.object(ears.GeminiSTTService, "process_frame", mock.AsyncMock()):
            await stt.process_frame(VADUserStartedSpeakingFrame(start_secs=0.2), FrameDirection.DOWNSTREAM)
            self.assertTrue(stt._speaking)
            self.assertAlmostEqual(stt._utt_start, self.clock.t - 0.2)
            self.clock.t += 3
            await stt.process_frame(VADUserStoppedSpeakingFrame(), FrameDirection.DOWNSTREAM)
        self.assertFalse(stt._speaking)
        self.assertEqual(stt._quiet_since, self.clock.t)
        self.assertFalse(stt._is_keepalive_ready())


class SendingAudio(_Base):
    async def test_without_gate_every_chunk_goes(self):
        stt = self.make()
        line = await self.line()
        for _ in range(3):
            self.clock.t += 0.1
            await stt._send_audio(CHUNK)
        self.assertEqual(line.session.audio_bytes, 3 * len(CHUNK))
        self.assertAlmostEqual(stt.stats["sent_secs"], 0.3)
        self.assertAlmostEqual(stt.stats["heard_secs"], 0.3)
        self.assertEqual(line.last_sent, self.clock.t)
        self.assertEqual(stt.stats["gate_opens"], 0)  # no gate, no count

    async def test_no_line_keeps_audio_for_later(self):
        stt = self.make()
        await stt._send_audio(CHUNK)
        self.assertEqual(len(stt._ring), 1)

    async def test_gate_sends_speech_with_preroll_then_says_finish(self):
        stt = self.make(gate=ears.GateSettings(enabled=True, preroll_secs=0.25))
        voices = iter([False, False, False, True, True, False])
        stt._gate = SimpleNamespace(ready=True, voice=lambda audio: next(voices))
        line = await self.line()
        for _ in range(6):
            self.clock.t += 0.1
            await stt._send_audio(CHUNK)
        # Two silent chunks inside the 0.25 s preroll + the two spoken ones; then "end".
        self.assertEqual(line.session.sent, [len(CHUNK)] * 4 + ["end"])
        self.assertEqual(stt.stats["gate_opens"], 1)
        self.assertFalse(stt.gate_open)
        # Only what went to Google is replayed later (the third silent chunk was not sent).
        self.assertEqual(sum(1 for entry in stt._ring if entry[2]), 4)

    async def test_gate_failure_falls_back_to_sending_everything(self):
        stt = self.make(gate=ears.GateSettings(enabled=True))

        def broken(audio):
            raise RuntimeError("vad crashed")

        stt._gate = SimpleNamespace(ready=True, voice=broken)
        self.assertTrue(stt._wanted(CHUNK))
        self.assertIsNone(stt._gate)

    async def test_turn_vad_speaking_overrides_a_quiet_gate(self):
        stt = self.make(gate=ears.GateSettings(enabled=True))
        stt._gate = SimpleNamespace(ready=True, voice=lambda audio: False)
        self.assertFalse(stt._wanted(CHUNK))
        stt._speaking = True
        self.assertTrue(stt._wanted(CHUNK))

    async def test_send_failure_starts_recovery(self):
        stt = self.make()
        line = await self.line()
        line.session.fail = ConnectionError("socket closed")
        with mock.patch.object(stt, "_start_recovery") as recover:
            await stt._send_audio(CHUNK)
        self.assertTrue(line.dead)
        self.assertIsNone(stt._line)
        recover.assert_called_once()

    async def test_finalization_failure_loses_the_line(self):
        stt = self.make()
        line = await self.line()
        line.session.fail = ConnectionError("gone")
        with mock.patch.object(stt, "_start_recovery"):
            await stt._send_finalization_signal()
        self.assertTrue(line.dead)

    async def test_finalization_switches_when_a_pause_is_due(self):
        stt = self.make()
        old = await self.line()
        stt._standby = await self.line(active=False)
        new = stt._standby
        stt._pause_due = True
        await stt._send_finalization_signal()
        self.assertIs(stt._line, new)
        self.assertIn(old, stt._retiring)
        self.assertTrue(old.keep_finals)
        self.assertEqual(stt.stats["switches"], 1)

    async def test_finalization_with_break_first_swaps_in_place(self):
        stt = self.make()
        old = await self.line()
        stt._pause_due = True
        stt._break_first = True
        with mock.patch.object(stt, "_start_recovery") as recover:
            await stt._send_finalization_signal()
        self.assertIsNone(stt._line)
        self.assertIn(old, stt._retiring)
        recover.assert_called_once()

    async def test_split_due_switches_on_a_gap(self):
        stt = self.make()
        old = await self.line()
        new = await self.line(active=False)
        stt._standby = new
        stt._split_due = self.clock.t + 100
        await stt._send_audio(SILENT)  # a silence between words
        self.assertIs(stt._line, new)
        self.assertIn(old, stt._retiring)

    async def test_split_due_without_standby_is_dropped(self):
        stt = self.make()
        await self.line()
        stt._split_due = self.clock.t - 1
        await stt._send_audio(CHUNK)
        self.assertIsNone(stt._split_due)

    async def test_ring_forgets_old_audio(self):
        stt = self.make()
        stt.ring_secs = 1.0
        for _ in range(30):
            self.clock.t += 0.1
            stt._remember(self.clock.t, CHUNK)
        self.assertLessEqual(len(stt._ring), 11)
        self.assertGreaterEqual(stt._ring[0][0], self.clock.t - 1.0)

    async def test_gap_follows_speech_level(self):
        stt = self.make()
        self.assertTrue(stt._is_gap(100))
        stt._speaking = True
        stt._is_gap(5000)
        self.assertEqual(stt._speech_level, 5000)
        self.assertTrue(stt._is_gap(900))   # below 20% of the speaking level
        self.assertFalse(stt._is_gap(1500))


class Messages(_Base):
    async def test_go_away_sets_a_deadline(self):
        stt = self.make()
        line = await self.line()
        await stt._on_message(line, _msg(go_away=SimpleNamespace(time_left="42s")))
        self.assertEqual(line.deadline, self.clock.t + 42)
        await stt._on_message(line, _msg(go_away=SimpleNamespace(time_left=None)))
        self.assertEqual(line.deadline, self.clock.t + ears.GO_AWAY_DEFAULT_SECS)

    async def test_interim_and_final_on_the_active_line(self):
        stt = self.make()
        line = await self.line()
        await stt._on_message(line, _msg(interim="hel"))
        self.assertTrue(line.open_text)
        self.assertEqual(line.open_since, self.clock.t)
        stt._handle_interim_transcription.assert_awaited_once()
        self.clock.t += 1
        await stt._on_message(line, _msg(final="hello"))
        self.assertFalse(line.open_text)
        self.assertEqual(line.last_final_at, self.clock.t)
        stt._handle_input_transcription.assert_awaited_once()

    async def test_old_line_sentence_dropped_unless_kept(self):
        stt = self.make()
        old = await self.line()
        await self.line()
        await stt._on_message(old, _msg(interim="x"))
        stt._handle_interim_transcription.assert_not_awaited()
        await stt._on_message(old, _msg(final="dropped"))
        stt._handle_input_transcription.assert_not_awaited()
        old.keep_finals = True
        stt._retiring.append(old)
        await stt._on_message(old, _msg(final="kept"))
        stt._handle_input_transcription.assert_awaited_once()

    async def test_listen_reads_messages_then_loses_line_on_empty(self):
        stt = self.make()
        line = await self.line()
        line.session.messages = [_msg(final="hi")]
        line.session.end_empty = True
        calls = []

        async def lost(l, error):
            calls.append(str(error))
            l.closed = True

        with mock.patch.object(stt, "_line_lost", lost):
            await stt._listen(line)  # first pass reads one message, second pass is empty
        stt._handle_input_transcription.assert_awaited_once()
        self.assertEqual(calls, ["Live receive returned empty"])


class LosingLines(_Base):
    async def test_lost_standby_is_replaced_later(self):
        stt = self.make()
        await self.line()
        standby = await self.line(active=False)
        stt._standby = standby
        await stt._line_lost(standby, "closed")
        self.assertIsNone(stt._standby)
        self.assertEqual(stt._standby_retry_at, self.clock.t + stt.standby_retry_secs)
        await self.settle()
        self.assertTrue(standby.closed)

    async def test_lost_retiring_line_is_dropped(self):
        stt = self.make()
        old = await self.line()
        await self.line()
        stt._retiring.append(old)
        await stt._line_lost(old, "closed")
        self.assertNotIn(old, stt._retiring)

    async def test_permanent_error_gives_up(self):
        stt = self.make()
        line = await self.line()
        await stt._line_lost(line, RuntimeError(BAD_KEY))
        stt.push_error.assert_awaited_once()
        self.assertTrue(stt.push_error.await_args.kwargs["force_treat_as_permanent"])
        self.assertIsNone(stt._line)

    async def test_lost_twice_or_while_closing_is_ignored(self):
        stt = self.make()
        line = await self.line()
        stt._closing = True
        await stt._line_lost(line, "x")
        self.assertFalse(line.dead)

    async def test_transient_error_recovers_and_replays(self):
        stt = self.make()
        line = await self.line()
        for _ in range(5):
            self.clock.t += 0.1
            await stt._send_audio(CHUNK)
        self.clock.t += 0.1
        await stt._line_lost(line, ConnectionError("1011 internal error"))
        await stt._recovering
        new = stt._line
        self.assertIsNot(new, line)
        self.assertEqual(stt.stats["recoveries"], 1)
        # The last preroll (0.5 s) is replayed, then "end" since nobody is speaking.
        self.assertEqual(new.session.sent[-1], "end")
        self.assertGreater(new.session.audio_bytes, 0)
        self.assertGreater(stt.stats["replayed_secs"], 0)

    async def test_recovery_uses_ready_standby(self):
        stt = self.make()
        await self.line()
        standby = await self.line(active=False)
        stt._standby = standby
        stt._recover_from = self.clock.t
        await stt._recover()
        self.assertIs(stt._line, standby)
        self.assertIsNone(stt._standby)

    async def test_recovery_gives_up_after_all_tries(self):
        stt = self.make()
        self.google.fail_next = [ConnectionError("getaddrinfo failed")] * 3
        await stt._recover()
        stt.push_error.assert_awaited_once()

    async def test_recovery_stops_on_permanent_error(self):
        stt = self.make()
        self.google.fail_next = [RuntimeError(BAD_KEY)]
        await stt._recover()
        stt.push_error.assert_awaited_once()
        self.assertEqual(len(self.google.contexts), 1)

    async def test_recovery_retries_when_replay_fails(self):
        stt = self.make()
        stt._remember(self.clock.t, CHUNK)
        stt._recover_from = self.clock.t - 1
        sessions = []
        real_connect = self.google.connect

        def connect(model=None, config=None):
            context = real_connect(model, config)
            if not sessions:
                context.session.fail = ConnectionError("dropped at once")
            sessions.append(context.session)
            return context

        stt._client.aio.live.connect = connect
        await stt._recover()
        self.assertEqual(len(sessions), 2)
        self.assertIs(stt._line.session, sessions[1])

    async def test_recovery_while_closing_opens_nothing(self):
        stt = self.make()
        stt._closing = True
        await stt._recover()
        self.assertEqual(self.google.contexts, [])
        stt.push_error.assert_not_awaited()

    async def test_recovery_closes_a_line_that_opens_during_shutdown(self):
        stt = self.make()
        real_open = stt._open_line

        async def open_then_close():
            line = await real_open()
            stt._closing = True  # the session ended while the line was opening
            return line

        stt._open_line = open_then_close
        await stt._recover()
        self.assertTrue(self.google.contexts[0].exited)
        self.assertIsNone(stt._line)

    async def test_start_recovery_merges_into_a_running_one(self):
        stt = self.make()
        stt._recovering = asyncio.get_running_loop().create_future()
        stt._recover_from = 50.0
        stt._start_recovery(40.0)
        self.assertEqual(stt._recover_from, 40.0)
        stt._recovering.cancel()
        stt._recovering = None

    async def test_replay_point(self):
        stt = self.make()
        line = await self.line()
        now = self.clock.t + 20
        self.assertEqual(stt._replay_point(line, now), now - stt.preroll_secs)
        stt._speaking = True
        stt._utt_start = now - 5
        self.assertEqual(stt._replay_point(line, now), now - 5 - stt.preroll_secs)
        stt._speaking = False
        line.open_text, line.open_since, line.last_final_at = True, now - 8, now - 9
        self.assertEqual(stt._replay_point(line, now), now - 9)
        # Never before what this line was responsible for, nor older than the ring.
        line.responsible_from = now - 2
        self.assertEqual(stt._replay_point(line, now), now - 2)

    async def test_replay_point_includes_unanswered_utterances(self):
        stt = self.make()
        line = await self.line()
        now = self.clock.t + 20
        stt._utt_starts.extend([now - 15, now - 6])
        line.last_output_at = now - 10
        self.assertEqual(stt._replay_point(line, now), now - 6 - stt.preroll_secs)

    async def test_replay_sends_in_tenth_second_pieces(self):
        stt = self.make()
        line = await self.line()
        for i in range(3):
            stt._remember(self.clock.t + i, CHUNK * 2, wanted=bool(i))
        seconds = await stt._replay(line, self.clock.t)
        self.assertAlmostEqual(seconds, 0.4)
        self.assertEqual(line.session.sent, [3200] * 4)
        self.assertEqual(await stt._replay(line, None), 0.0)
        self.assertEqual(await stt._replay(line, self.clock.t + 100), 0.0)


class Supervising(_Base):
    async def test_young_line_is_left_alone(self):
        stt = self.make()
        line = await self.line()
        await stt._tick()
        self.assertIs(stt._line, line)
        self.assertIsNone(stt._opening)

    async def test_old_line_prepares_a_standby_then_switches_in_silence(self):
        stt = self.make()
        old = await self.line()
        self.clock.t += stt.rotate_after_secs + 1
        await stt._tick()
        await stt._opening
        standby = stt._standby
        self.assertIsNotNone(standby)
        await stt._tick()  # quiet since connect: switch now
        self.assertIs(stt._line, standby)
        self.assertIn(old, stt._retiring)
        self.assertFalse(old.keep_finals)

    async def test_hard_limit_without_standby_swaps_in_place(self):
        stt = self.make()
        await self.line()
        stt._speaking = True
        self.clock.t += stt.hard_after_secs + 1
        stt._standby_retry_at = self.clock.t + 100  # no new line can open now
        with mock.patch.object(stt, "_start_recovery") as recover:
            await stt._tick()
        self.assertTrue(stt._pause_due is False)
        self.assertIsNone(stt._line)
        recover.assert_called_once()

    async def test_hard_limit_while_speaking_replays_the_sentence(self):
        stt = self.make()
        old = await self.line()
        self.clock.t += stt.hard_after_secs + 1
        stt._standby = await self.line(active=False)  # fresh: an old standby is replaced
        new = stt._standby
        stt._vad_started(0.0)
        stt._utt_start = self.clock.t - 3
        await stt._tick()
        self.assertIs(stt._line, new)
        self.assertEqual(new.responsible_from, stt._utt_start - stt.preroll_secs)
        self.assertIn(old, stt._retiring)

    async def test_hard_limit_long_sentence_waits_for_a_gap(self):
        stt = self.make()
        old = await self.line()
        self.clock.t += stt.hard_after_secs + 1
        stt._standby = await self.line(active=False)
        stt._speaking = True
        stt._utt_start = self.clock.t - 100  # too long to replay
        await stt._tick()
        self.assertIs(stt._line, old)
        self.assertIsNotNone(stt._split_due)

    async def test_hard_limit_after_speech_keeps_old_finals(self):
        stt = self.make()
        old = await self.line()
        self.clock.t += stt.hard_after_secs + 1
        stt._standby = await self.line(active=False)
        stt._quiet_since = self.clock.t  # just stopped: not "quiet" yet
        await stt._tick()
        self.assertIn(old, stt._retiring)
        self.assertTrue(old.keep_finals)

    async def test_go_away_close_to_deadline_forces_pause(self):
        stt = self.make()
        line = await self.line()
        stt._standby = await self.line(active=False)
        line.deadline = self.clock.t + 8
        stt._speaking = True
        await stt._tick()
        self.assertTrue(stt._pause_due)

    async def test_break_first_swaps_in_silence(self):
        stt = self.make()
        line = await self.line()
        stt._break_first = True
        stt._rotate_requested = True
        self.clock.t += 5
        with mock.patch.object(stt, "_start_recovery") as recover:
            await stt._tick()
        self.assertIn(line, stt._retiring)
        recover.assert_called_once()

    async def test_break_first_hard_while_speaking(self):
        stt = self.make()
        line = await self.line()
        stt._break_first = True
        stt._speaking = True
        stt._utt_start = self.clock.t - 200
        self.clock.t += stt.hard_after_secs + 1
        with mock.patch.object(stt, "_start_recovery") as recover:
            await stt._tick()
        recover.assert_called_once_with(self.clock.t)
        self.assertTrue(line.keep_finals)

    async def test_standby_rate_limited_means_break_first(self):
        stt = self.make()
        self.google.fail_next = [RuntimeError(RATE_LIMIT)]
        await stt._prepare_standby()
        self.assertTrue(stt._break_first)
        self.google.fail_next = [ConnectionError("timeout")]
        stt._break_first = False
        await stt._prepare_standby()
        self.assertFalse(stt._break_first)
        self.assertGreater(stt._standby_retry_at, self.clock.t)

    async def test_standby_opened_while_closing_is_closed(self):
        stt = self.make()
        stt._closing = True
        await stt._prepare_standby()
        self.assertIsNone(stt._standby)
        self.assertTrue(self.google.contexts[0].exited)

    async def test_unfinished_sentence_is_nudged_then_restarted(self):
        stt = self.make()
        line = await self.line()
        await stt._on_message(line, _msg(interim="half a sent"))
        self.clock.t += stt.nudge_after_secs + 0.1
        self.assertFalse(await stt._watch_unfinished(line, self.clock.t))
        self.assertEqual(line.session.sent, ["end"])
        self.assertEqual(stt.stats["nudges"], 1)
        self.clock.t += stt.stall_after_secs + 0.1
        with mock.patch.object(stt, "_start_recovery") as recover:
            self.assertTrue(await stt._watch_unfinished(line, self.clock.t))
        recover.assert_called_once()
        self.assertEqual(stt.stats["stalls"], 1)

    async def test_stall_cooldown(self):
        stt = self.make()
        line = await self.line()
        line.open_text = True
        line.nudged_at = self.clock.t
        line.last_output_at = self.clock.t - 1
        stt._stall_recovered_at = self.clock.t
        self.clock.t += stt.stall_after_secs + 1
        self.assertFalse(await stt._watch_unfinished(line, self.clock.t))

    async def test_nudge_failure_loses_line(self):
        stt = self.make()
        line = await self.line()
        line.open_text = True
        line.last_output_at = self.clock.t - 5
        stt._quiet_since = self.clock.t - 5
        line.session.fail = ConnectionError("gone")
        with mock.patch.object(stt, "_start_recovery"):
            self.assertTrue(await stt._watch_unfinished(line, self.clock.t))
        self.assertTrue(line.dead)

    async def test_switch_modes_set_replay_start(self):
        for mode, keep in (("quiet", False), ("pause", True), ("split", True)):
            with self.subTest(mode=mode):
                stt = self.make()
                old = await self.line()
                new = await self.line(active=False)
                await stt._switch(new, mode)
                self.assertIs(stt._line, new)
                self.assertEqual(old.keep_finals, keep)
                self.assertEqual(old.session.sent, ["end"])
                await stt._disconnect()

    async def test_switch_to_dead_line_does_nothing(self):
        stt = self.make()
        old = await self.line()
        new = await self.line(active=False)
        new.dead = True
        await stt._switch(new, "quiet")
        self.assertIs(stt._line, old)

    async def test_switch_replay_failure_loses_new_line(self):
        stt = self.make()
        await self.line()
        new = await self.line(active=False)
        stt._remember(self.clock.t, CHUNK)
        new.session.fail = ConnectionError("broken")
        with mock.patch.object(stt, "_start_recovery") as recover:
            await stt._switch(new, "quiet")
        self.assertTrue(new.dead)
        recover.assert_called_once()

    async def test_tidy_retiring_and_old_standby(self):
        stt = self.make()
        settled = await self.line(active=False)
        settled.keep_finals, settled.retired_at = True, self.clock.t - 10
        waiting = await self.line(active=False)
        waiting.keep_finals, waiting.retired_at, waiting.open_text = True, self.clock.t, True
        stt._retiring.extend([settled, waiting])
        standby = await self.line(active=False)
        standby.opened_at = self.clock.t - ears.STANDBY_MAX_AGE_SECS - 1
        stt._standby = standby
        await stt._tidy_retiring(self.clock.t)
        self.assertEqual(stt._retiring, [waiting])
        self.assertIsNone(stt._standby)
        await self.settle()
        self.assertTrue(settled.closed and standby.closed)

    async def test_idle_lines_get_a_ping(self):
        stt = self.make()
        line = await self.line()
        self.clock.t += stt.idle_ping_secs + 1
        await stt._ping_idle(self.clock.t)
        self.assertEqual(line.session.sent, [int(RATE * ears.PING_AUDIO_SECS) * 2])
        self.assertEqual(line.last_sent, self.clock.t)
        await stt._ping_idle(self.clock.t)  # just pinged: nothing more
        self.assertEqual(len(line.session.sent), 1)

    async def test_ping_failure_loses_line_and_no_rate_no_ping(self):
        stt = self.make()
        line = await self.line()
        self.clock.t += stt.idle_ping_secs + 1
        line.session.fail = ConnectionError("gone")
        with mock.patch.object(stt, "_start_recovery"):
            await stt._ping_idle(self.clock.t)
        self.assertTrue(line.dead)
        stt._sample_rate = 0
        await stt._ping_idle(self.clock.t)

    async def test_supervisor_survives_a_tick_error(self):
        stt = self.make()
        calls = []

        async def tick():
            calls.append(1)
            if len(calls) == 1:
                raise RuntimeError("boom")

        with mock.patch.object(stt, "_tick", tick):
            task = asyncio.create_task(stt._supervise())
            while len(calls) < 2:
                await asyncio.sleep(0.005)
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        self.assertGreaterEqual(len(calls), 2)

    async def test_replay_ok_rules(self):
        stt = self.make()
        line = await self.line()
        now = self.clock.t + 20
        stt._utt_start = now - 5
        self.assertTrue(stt._replay_ok(line, now))
        line.last_final_at = now - 2
        self.assertFalse(stt._replay_ok(line, now))
        line.last_final_at = 0
        line.open_text, line.open_since = True, now - 10
        self.assertFalse(stt._replay_ok(line, now))
        line.open_text = False
        line.responsible_from = now - 1
        self.assertFalse(stt._replay_ok(line, now))


if __name__ == "__main__":
    unittest.main()

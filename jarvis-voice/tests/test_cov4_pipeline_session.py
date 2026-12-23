"""pipeline.py run_session: one app connection = one session, with every part faked.

No WebRTC, no models, no mic or speaker: the transport, the Pipecat worker and runner, the
latency observer, the ears, the mouth and the brain are stand-ins. The runner plays the
events a real session sees (connected, latency, an error, silence, disconnected) through the
handlers run_session registers, then the test checks what the session did with them.
"""

from __future__ import annotations

import asyncio
import unittest
from types import SimpleNamespace
from unittest import mock

try:
    from jarvis_voice import errors, interpreter, lean, live_eye, offline_voice, pipeline, speaker, speed
    from jarvis_voice.config import ConfigError

    _MISSING = ""
except Exception as error:  # noqa: BLE001 — heavy deps (pipecat) missing = skip, not fail
    pipeline = None
    _MISSING = f"{type(error).__name__}: {error}"


class _Events:
    """A Pipecat object's `@x.event_handler(name)`: the handlers are kept for the test to call."""

    def __init__(self) -> None:
        self.handlers: dict = {}

    def event_handler(self, name):
        def keep(fn):
            self.handlers[name] = fn
            return fn

        return keep


class _Transport(_Events):
    made: list["_Transport"] = []

    def __init__(self, **kwargs) -> None:
        super().__init__()
        self.kwargs = kwargs
        self.input_side, self.output_side = object(), object()
        _Transport.made.append(self)

    def input(self):
        return self.input_side

    def output(self):
        return self.output_side


class _Worker(_Events):
    made: list["_Worker"] = []

    def __init__(self, pipeline_, **kwargs) -> None:
        super().__init__()
        self.pipeline = pipeline_
        self.kwargs = kwargs
        self.queue_frame = mock.AsyncMock()
        self.queue_frames = mock.AsyncMock()
        self.cancel = mock.AsyncMock()
        _Worker.made.append(self)


class _Latency(_Events):
    made: list["_Latency"] = []

    def __init__(self) -> None:
        super().__init__()
        _Latency.made.append(self)


class _Connection:
    def __init__(self, connected: bool = False) -> None:
        self.disconnects = 0
        self.connects = 0
        self.connected = connected

    async def disconnect(self) -> None:
        self.disconnects += 1

    async def connect(self) -> None:
        self.connects += 1

    def is_connected(self) -> bool:
        return self.connected


class _Brain(SimpleNamespace):
    pass


class _Llm:
    """The brain the session builds: watches the context, starts on connect, is discarded at the end."""

    def __init__(self, brain: _Brain | None = None, discard_error: Exception | None = None) -> None:
        self.brain = brain or _Brain(jobs=[], reminder_soon=False, resuming=False)
        self.context = None
        self.started = 0
        self.discarded = 0
        self._discard_error = discard_error

    def watch_context(self, context) -> None:
        self.context = context

    def start_brain(self) -> None:
        self.started += 1

    async def discard(self) -> None:
        self.discarded += 1
        if self._discard_error is not None:
            raise self._discard_error


def _settings(**over):
    settings = mock.MagicMock(name="settings")
    settings.uses_agent = over.get("uses_agent", True)
    settings.agent.tools = over.get("tools", ["remember"])
    settings.agent.greet = over.get("greet", True)
    settings.agent_limits.tool_timeout_secs = 30
    settings.clip_ears = over.get("clip_ears", False)
    settings.session.idle_timeout_secs = over.get("idle", 600)
    settings.session.greeting = over.get("greeting", True)
    settings.language = "auto"
    settings.offline_ears = "small"
    settings.public.return_value = {"mode": "test"}
    return settings


@unittest.skipIf(pipeline is None, f"pipeline.py could not be imported: {_MISSING}")
class _Session(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        saved = dict(pipeline._sessions)
        pipeline._sessions.clear()
        self.addCleanup(lambda: (pipeline._sessions.clear(), pipeline._sessions.update(saved)))
        for kind in (_Transport, _Worker, _Latency):
            kind.made.clear()
        self.script = None  # async fn(worker) the runner plays
        self.seen: dict = {}

    def run_with(self, settings, llm, speech: str = "cloud", **extra):
        test = self

        class _Runner:
            def __init__(self, handle_sigint: bool = True) -> None:
                test.seen["handle_sigint"] = handle_sigint

            async def run(self, worker) -> None:
                test.seen["active"] = pipeline.active_sessions()
                if test.script is not None:
                    await test.script(worker)

        self.stt, self.tts, self.gate = object(), object(), object()
        # The Live mode gate (F16) sits just before speech-to-text; it passes everything while Live is off.
        self.live = object()
        # No models: the speaker tap is in the pipeline only when a test asks for one.
        speaker_tap = extra.pop("speaker_tap", None)
        self.user_params = object()
        aggregators = SimpleNamespace(user=lambda: "user-aggregator", assistant=lambda: "assistant-aggregator")
        names = {
            "load_settings": mock.MagicMock(return_value=settings),
            "missing_keys": mock.MagicMock(return_value=[]),
            "SmallWebRTCTransport": _Transport,
            "PipelineWorker": _Worker,
            "PipelineRunner": _Runner,
            "UserBotLatencyObserver": _Latency,
            "Pipeline": mock.MagicMock(side_effect=lambda processors: SimpleNamespace(processors=processors)),
            "LLMContextAggregatorPair": mock.MagicMock(return_value=aggregators),
            "ToolBridge": mock.MagicMock(name="ToolBridge"),
            "preload_agent": mock.MagicMock(return_value=True),
            "build_user_params": mock.MagicMock(return_value=self.user_params),
            "choose_speech": mock.MagicMock(return_value=speech),
            "preload_offline": mock.MagicMock(),
            "build_llm": mock.MagicMock(return_value=llm),
            "build_stt": mock.MagicMock(return_value=self.stt),
            "build_tts": mock.MagicMock(return_value=self.tts),
            "build_clip_stt": mock.MagicMock(return_value=self.stt),
            "build_offline_stt": mock.MagicMock(return_value=self.stt),
            "build_offline_tts": mock.MagicMock(return_value=self.tts),
            "ptt_stop_strategy": mock.MagicMock(return_value="ptt-strategy"),
            "opening_cue": mock.MagicMock(side_effect=lambda _s, resumed=False: f"cue resumed={resumed}"),
            **extra,
        }
        patches = [mock.patch.object(pipeline, name, value) for name, value in names.items()]
        patches += [
            mock.patch.object(lean, "prepare", mock.MagicMock()),
            mock.patch.object(interpreter, "build_gate", mock.MagicMock(return_value=self.gate)),
            mock.patch.object(interpreter, "sdk_translator", mock.MagicMock(return_value="translator")),
            mock.patch.object(offline_voice, "set_ears", mock.MagicMock()),
            mock.patch.object(speaker, "build_tap", mock.MagicMock(return_value=speaker_tap)),
            mock.patch.object(live_eye, "build_gate", mock.MagicMock(return_value=self.live)),
        ]
        for patcher in patches:
            patcher.start()
            self.addCleanup(patcher.stop)
        return names


class Happy(_Session):
    async def test_the_speaker_tap_sits_right_after_the_microphone_when_there_is_a_model(self) -> None:
        tap = object()
        self.run_with(_settings(), _Llm(), speaker_tap=tap)
        await asyncio.wait_for(pipeline.run_session(_Connection()), 10)
        processors = _Worker.made[0].pipeline.processors
        self.assertIs(processors[0], _Transport.made[0].input_side)
        self.assertIs(processors[1], tap)
        self.assertIs(processors[2], self.live)
        self.assertIs(processors[3], self.stt)
        self.assertEqual(len(processors), 10)

    async def test_a_full_session_wires_the_parts_and_answers_every_event(self) -> None:
        settings = _settings()
        llm = _Llm()
        connection = _Connection()
        names = self.run_with(settings, llm)
        state_seen = {}

        async def script(worker) -> None:
            state = pipeline.active_sessions()[0]
            state_seen["state"] = state
            transport = _Transport.made[0]
            latency = _Latency.made[0]
            # The app connects: the brain starts and the greeting is asked for.
            await transport.handlers["on_client_connected"](transport, "client")
            await transport.handlers["on_client_connected"](transport, "client")  # a second one keeps the first time
            # Answers are timed.
            with mock.patch.object(speed, "record", return_value={"stt_ms": 120}), \
                    mock.patch.object(speed, "line", return_value="stt 120 ms"):
                await latency.handlers["on_latency_breakdown"](latency, "breakdown")
            with mock.patch.object(speed, "record", return_value=None):
                await latency.handlers["on_latency_breakdown"](latency, "nothing to show")
            await latency.handlers["on_latency_measured"](latency, 0.4321)
            # A pipeline error is described for the app and kept for /beta/status.
            message = {"type": "jarvis-error", "code": "brain_down", "part": "brain", "detail": "x"}
            with mock.patch.object(errors, "describe", return_value=message) as describe:
                await worker.handlers["on_pipeline_error"](worker, "error-frame")
            describe.assert_called_once_with("error-frame", settings)
            # Silence: stays open while a job runs or a reminder is due, else ends.
            llm.brain.jobs = ["install"]
            await worker.handlers["on_idle_timeout"](worker)
            llm.brain.jobs = []
            llm.brain.reminder_soon = True
            await worker.handlers["on_idle_timeout"](worker)
            worker.cancel.assert_not_awaited()
            llm.brain.reminder_soon = False
            await worker.handlers["on_idle_timeout"](worker)
            worker.cancel.assert_awaited_once_with(reason="idle timeout")
            await transport.handlers["on_client_disconnected"](transport, "client")
            self.assertEqual(worker.cancel.await_count, 2)

        self.script = script
        await asyncio.wait_for(pipeline.run_session(connection), 10)

        state = state_seen["state"]
        self.assertEqual(self.seen["active"], [state])
        self.assertFalse(self.seen["handle_sigint"])
        worker = _Worker.made[0]
        transport = _Transport.made[0]
        self.assertIs(transport.kwargs["webrtc_connection"], connection)
        self.assertEqual(
            worker.pipeline.processors,
            [transport.input_side, self.live, self.stt, self.gate, "user-aggregator", llm, self.tts, transport.output_side, "assistant-aggregator"],
        )
        self.assertEqual(worker.kwargs["idle_timeout_secs"], 600)
        self.assertFalse(worker.kwargs["cancel_on_idle_timeout"])
        self.assertIs(state.worker, worker)
        self.assertIs(state.llm, llm)
        self.assertIs(state.interpreter, self.gate)
        self.assertIs(state.live, self.live)
        self.assertEqual(settings.speech_now, "cloud")
        # The interpreter's translator is made lazily from the session's settings.
        make_translator = interpreter.build_gate.call_args.kwargs["make_translator"]
        self.assertEqual(make_translator(), "translator")
        interpreter.sdk_translator.assert_called_once_with(settings)
        # Connected once: brain started on each event, the greeting asked for twice, the time kept.
        self.assertEqual(llm.started, 2)
        self.assertIsNotNone(state.connected_at)
        self.assertEqual(llm.context.get_messages()[-1], {"role": "user", "content": "cue resumed=False"})
        self.assertEqual(worker.queue_frames.await_count, 2)
        sent = [call.args[0].data for call in worker.queue_frame.await_args_list]
        self.assertEqual(sent[0], {"type": "jarvis-speed", "stt_ms": 120})
        self.assertEqual(sent[1], {"type": "jarvis-latency", "ms": 432})
        self.assertEqual(sent[2]["code"], "brain_down")
        self.assertEqual(sent[3], {"type": "jarvis-idle"})
        self.assertEqual((state.turns, state.last_latency_ms), (1, 432))
        self.assertEqual(state.last_error["code"], "brain_down")
        self.assertIn("at", state.last_error)
        # The tool bridge was made for the agent and closed; the brain was let go; the session is gone.
        bridge = names["ToolBridge"].return_value
        names["ToolBridge"].assert_called_once()
        self.assertEqual(names["ToolBridge"].call_args.kwargs, {"timeout_secs": 30})
        bridge.close.assert_called_once()
        self.assertEqual(llm.discarded, 1)
        self.assertEqual(pipeline.active_sessions(), [])
        self.assertEqual(connection.disconnects, 0)
        names["build_stt"].assert_called_once_with(settings)

    async def test_a_resumed_notebook_and_no_greeting(self) -> None:
        llm = _Llm(_Brain(jobs=[], reminder_soon=False, resuming=True))
        self.run_with(_settings(), llm)

        async def script(worker) -> None:
            transport = _Transport.made[0]
            await transport.handlers["on_client_connected"](transport, "client")

        self.script = script
        await asyncio.wait_for(pipeline.run_session(_Connection()), 10)
        self.assertEqual(llm.context.get_messages()[-1]["content"], "cue resumed=True")

        # Awareness opened the conversation (agent.greet false): nothing is asked for.
        llm = _Llm()
        _Transport.made.clear()
        _Worker.made.clear()
        with mock.patch.object(pipeline, "build_llm", return_value=llm), \
                mock.patch.object(pipeline, "load_settings", return_value=_settings(greet=False)):
            await asyncio.wait_for(pipeline.run_session(_Connection()), 10)
        self.assertEqual(llm.context.get_messages(), [])
        _Worker.made[0].queue_frames.assert_not_awaited()
        self.assertEqual(llm.started, 1)

    async def test_a_plain_brain_without_tools_gets_no_bridge(self) -> None:
        llm = SimpleNamespace()  # a talk-only brain: no watch_context, start_brain or discard
        names = self.run_with(_settings(uses_agent=False), llm)

        async def script(worker) -> None:
            transport = _Transport.made[0]
            await transport.handlers["on_client_connected"](transport, "client")
            await worker.handlers["on_idle_timeout"](worker)  # no brain attribute: ends on silence
            worker.cancel.assert_awaited_once_with(reason="idle timeout")

        self.script = script
        await asyncio.wait_for(pipeline.run_session(_Connection()), 10)
        names["ToolBridge"].assert_not_called()


class SpeechPaths(_Session):
    async def test_offline_speech_loads_local_ears_and_voice(self) -> None:
        settings = _settings()
        names = self.run_with(settings, _Llm(), speech="offline")
        await asyncio.wait_for(pipeline.run_session(_Connection()), 10)
        self.assertEqual(settings.speech_now, "offline")
        offline_voice.set_ears.assert_called_once_with("small")
        names["preload_offline"].assert_called_once_with("auto")
        names["build_offline_stt"].assert_called_once_with(settings)
        names["build_offline_tts"].assert_called_once_with(settings)
        names["build_stt"].assert_not_called()
        names["build_tts"].assert_not_called()

    async def test_push_to_talk_clip_ears_keep_the_session_open_in_silence(self) -> None:
        settings = _settings(clip_ears=True)
        names = self.run_with(settings, _Llm())
        await asyncio.wait_for(pipeline.run_session(_Connection()), 10)
        names["ptt_stop_strategy"].assert_called_once_with(self.user_params)
        kwargs = names["build_clip_stt"].call_args.kwargs
        self.assertEqual(kwargs["turn_listener"], "ptt-strategy")
        self.assertTrue(callable(kwargs["notify"]))
        names["build_stt"].assert_not_called()
        self.assertIsNone(_Worker.made[0].kwargs["idle_timeout_secs"])

    async def test_no_idle_limit_means_none(self) -> None:
        self.run_with(_settings(idle=0), _Llm())
        await asyncio.wait_for(pipeline.run_session(_Connection()), 10)
        self.assertIsNone(_Worker.made[0].kwargs["idle_timeout_secs"])


class Refusals(_Session):
    async def test_settings_that_do_not_load_end_the_connection(self) -> None:
        self.run_with(_settings(), _Llm(), load_settings=mock.MagicMock(side_effect=ConfigError("bad", "no config")))
        connection = _Connection()
        with mock.patch.object(pipeline.logger, "error") as logged:
            await pipeline.run_session(connection)
        self.assertEqual(connection.disconnects, 1)
        self.assertIn("could not start", logged.call_args.args[0])
        self.assertEqual(_Transport.made, [])
        self.assertEqual(pipeline.active_sessions(), [])

    async def test_missing_keys_end_the_connection(self) -> None:
        self.run_with(_settings(), _Llm(), missing_keys=mock.MagicMock(return_value=["gemini", "anthropic"]))
        connection = _Connection()
        with mock.patch.object(pipeline.logger, "error") as logged:
            await pipeline.run_session(connection)
        self.assertEqual(connection.disconnects, 1)
        self.assertIn("gemini, anthropic", logged.call_args.args[0])
        self.assertEqual(_Transport.made, [])

    async def test_a_config_error_while_building_disconnects_and_cleans_up(self) -> None:
        names = self.run_with(_settings(), _Llm(), build_llm=mock.MagicMock(side_effect=ConfigError("runtime_missing", "no agent")))
        connection = _Connection()
        with mock.patch.object(pipeline.logger, "error") as logged:
            await asyncio.wait_for(pipeline.run_session(connection), 10)
        self.assertEqual(connection.disconnects, 1)
        self.assertIn("could not start", logged.call_args.args[0])
        names["ToolBridge"].return_value.close.assert_called_once()
        self.assertEqual(pipeline.active_sessions(), [])

    async def test_a_brain_that_will_not_stop_is_only_logged(self) -> None:
        llm = _Llm(discard_error=RuntimeError("already gone"))
        self.run_with(_settings(), llm)
        with mock.patch.object(pipeline.logger, "debug") as logged:
            await asyncio.wait_for(pipeline.run_session(_Connection()), 10)
        self.assertEqual(llm.discarded, 1)
        self.assertTrue(any("While stopping the brain" in call.args[0] for call in logged.call_args_list))
        self.assertEqual(pipeline.active_sessions(), [])


@unittest.skipIf(pipeline is None, f"pipeline.py could not be imported: {_MISSING}")
class ReconnectWatch(unittest.IsolatedAsyncioTestCase):
    def _state(self):
        return pipeline.SessionState(id=7, settings=_settings())

    async def test_a_missed_connected_event_is_fired_again(self) -> None:
        connection = _Connection(connected=False)
        state = self._state()
        loop = asyncio.get_running_loop()
        loop.call_later(0.3, lambda: setattr(connection, "connected", True))
        with mock.patch.object(pipeline, "CONNECT_GRACE_SECS", 0.0), mock.patch.object(pipeline.logger, "warning") as warned:
            await asyncio.wait_for(pipeline._reconnect_if_missed(connection, state), 5)
        self.assertEqual(connection.connects, 1)
        self.assertIn("Pipecat race", warned.call_args.args[0])

    async def test_nothing_is_done_when_the_event_arrives(self) -> None:
        connection = _Connection(connected=True)
        state = self._state()
        asyncio.get_running_loop().call_later(0.1, lambda: setattr(state, "connected_at", 1.0))
        await asyncio.wait_for(pipeline._reconnect_if_missed(connection, state), 5)
        self.assertEqual(connection.connects, 0)
        state.connected_at = 2.0  # already connected: the watch does not even start
        await asyncio.wait_for(pipeline._reconnect_if_missed(connection, state), 5)
        self.assertEqual(connection.connects, 0)

    async def test_the_watch_gives_up_after_its_window(self) -> None:
        connection = _Connection(connected=True)
        with mock.patch.object(pipeline, "CONNECT_WATCH_SECS", 0.6), mock.patch.object(pipeline, "CONNECT_GRACE_SECS", 60.0):
            await asyncio.wait_for(pipeline._reconnect_if_missed(connection, self._state()), 5)
        self.assertEqual(connection.connects, 0)  # joined, but the grace never ran out before the window closed


@unittest.skipIf(pipeline is None, f"pipeline.py could not be imported: {_MISSING}")
class StartTimeline(unittest.IsolatedAsyncioTestCase):
    async def test_the_first_audio_is_logged_once(self) -> None:
        state = pipeline.SessionState(id=3, settings=_settings(), config_mono=None)
        timeline = pipeline._StartTimeline(state)
        with mock.patch.object(pipeline.logger, "info") as logged:
            await timeline.on_push_frame(SimpleNamespace(frame=pipeline.ErrorFrame("not audio")))
            logged.assert_not_called()
            await timeline.on_push_frame(SimpleNamespace(frame=pipeline.BotStartedSpeakingFrame()))
            await timeline.on_push_frame(SimpleNamespace(frame=pipeline.BotStartedSpeakingFrame()))
        logged.assert_called_once()
        self.assertIn("first audio", logged.call_args.args[0])
        self.assertIn("? after the config", logged.call_args.args[0])


if __name__ == "__main__":
    unittest.main()

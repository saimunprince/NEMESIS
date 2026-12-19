"""pipeline.py builders and session helpers: which brain, ears, turn rules and hands a session gets.

Every Pipecat service class is swapped for a recorder that keeps the real `Settings` class, so
no client is made and nothing goes on the network. VAD and Smart Turn (models) are faked; no
mic, speaker or screen input is touched.
"""

from __future__ import annotations

import asyncio
import builtins
import os
import shutil
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

try:
    from jarvis_voice import brain_ladder, offline_voice, pipeline
    from jarvis_voice.config import ConfigError

    _MISSING = ""
except Exception as error:  # noqa: BLE001 — heavy deps (pipecat) missing = skip, not fail
    pipeline = None
    _MISSING = f"{type(error).__name__}: {error}"


def _recorder(real):
    """A stand-in for a Pipecat service class: records how it was made, keeps the real Settings types."""
    fake = mock.MagicMock(name=real.__name__)
    fake.Settings = real.Settings
    if hasattr(real, "ThinkingConfig"):
        fake.ThinkingConfig = real.ThinkingConfig
    return fake


def _talk_settings(provider: str, model: str = "test-model", thinking: str = "high", cloud: bool = False):
    keys = {"anthropic": "a-key", "gemini": "g-key", "groq": "q-key", "openrouter": "o-key"}
    return SimpleNamespace(
        uses_agent=False,
        is_cloud=cloud,
        brain=SimpleNamespace(provider=provider, model=model, thinking=thinking),
        keys=SimpleNamespace(for_brain=lambda name: keys.get(name, "")),
        limits=SimpleNamespace(max_tokens=512, prompt_caching=True),
        cloud=SimpleNamespace(url="http://127.0.0.1:8787", token="cloud-token", purpose="beta", brain_model="gateway-model",
                              reasoning="medium"),
    )


@unittest.skipIf(pipeline is None, f"pipeline.py could not be imported: {_MISSING}")
class TalkOnlyBrains(unittest.TestCase):
    """build_llm when the agent is off: Pipecat's own services, only talk."""

    def setUp(self) -> None:
        patcher = mock.patch.object(pipeline, "conversation_prompt", return_value="PROMPT")
        patcher.start()
        self.addCleanup(patcher.stop)

    def _service(self, module: str, name: str):
        real = getattr(__import__(module, fromlist=[name]), name)
        fake = _recorder(real)
        patcher = mock.patch(f"{module}.{name}", fake)
        patcher.start()
        self.addCleanup(patcher.stop)
        return fake

    def test_jarvis_cloud_talks_through_the_gateway(self) -> None:
        fake = self._service("pipecat.services.openai.llm", "OpenAILLMService")
        pipeline.build_llm(_talk_settings("anthropic", cloud=True))
        kwargs = fake.call_args.kwargs
        self.assertEqual(kwargs["api_key"], "cloud-token")
        self.assertEqual(kwargs["base_url"], "http://127.0.0.1:8787/v1")
        self.assertEqual(kwargs["settings"].model, "gateway-model")
        self.assertEqual(kwargs["settings"].system_instruction, "PROMPT")
        self.assertEqual(kwargs["settings"].extra, {"extra_body": {"jarvis_purpose": "beta"}, "reasoning_effort": "medium"})
        settings = _talk_settings("anthropic", cloud=True)
        settings.cloud.reasoning = ""
        pipeline.build_llm(settings)
        self.assertEqual(fake.call_args.kwargs["settings"].extra, {"extra_body": {"jarvis_purpose": "beta"}})

    def test_ollama_only_runs_as_the_agent(self) -> None:
        with self.assertRaises(ConfigError) as caught:
            pipeline.build_llm(_talk_settings("ollama"))
        self.assertEqual(caught.exception.code, "agent_off")

    def test_claude_gets_its_key_limits_and_thinking(self) -> None:
        fake = self._service("pipecat.services.anthropic.llm", "AnthropicLLMService")
        pipeline.build_llm(_talk_settings("anthropic", thinking="high"))
        kwargs = fake.call_args.kwargs
        self.assertEqual(kwargs["api_key"], "a-key")
        settings = kwargs["settings"]
        self.assertEqual((settings.model, settings.max_tokens, settings.enable_prompt_caching), ("test-model", 512, True))
        self.assertEqual(settings.extra, {"output_config": {"effort": "high"}})
        self.assertEqual(settings.thinking.type, "adaptive")
        # A model whose thinking cannot be switched off sends no thinking field at all.
        pipeline.build_llm(_talk_settings("anthropic", model="test-opus-5-5", thinking="high"))
        self.assertFalse(isinstance(fake.call_args.kwargs["settings"].thinking, fake.ThinkingConfig))

    def test_gemini_gets_a_thinking_budget_only_when_asked(self) -> None:
        fake = self._service("pipecat.services.google.llm", "GoogleLLMService")
        pipeline.build_llm(_talk_settings("gemini", model="gemini-2.5-test", thinking="medium"))
        kwargs = fake.call_args.kwargs
        self.assertEqual(kwargs["api_key"], "g-key")
        self.assertEqual(kwargs["settings"].thinking.thinking_budget, 1024)
        pipeline.build_llm(_talk_settings("gemini", model="gemini-2.5-test", thinking="low"))
        self.assertFalse(isinstance(fake.call_args.kwargs["settings"].thinking, fake.ThinkingConfig))

    def test_openrouter_sends_its_reasoning_field(self) -> None:
        fake = self._service("pipecat.services.openrouter.llm", "OpenRouterLLMService")
        pipeline.build_llm(_talk_settings("openrouter", thinking="low"))
        kwargs = fake.call_args.kwargs
        self.assertEqual(kwargs["api_key"], "o-key")
        self.assertEqual(kwargs["settings"].extra, {"extra_body": {"reasoning": {"effort": "low"}}})

    def test_groq_reasoning_only_for_models_that_think(self) -> None:
        fake = self._service("pipecat.services.groq.llm", "GroqLLMService")
        pipeline.build_llm(_talk_settings("groq", model="gpt-oss-test", thinking="high"))
        self.assertEqual(fake.call_args.kwargs["api_key"], "q-key")
        self.assertEqual(fake.call_args.kwargs["settings"].reasoning_effort, "high")
        pipeline.build_llm(_talk_settings("groq", model="plain-test", thinking="high"))
        self.assertNotEqual(fake.call_args.kwargs["settings"].reasoning_effort, "high")

    def test_the_agent_brain_is_built_when_the_agent_is_on(self) -> None:
        settings = SimpleNamespace(uses_agent=True)
        with mock.patch.object(pipeline, "build_agent_llm", return_value="agent-llm") as build:
            self.assertEqual(pipeline.build_llm(settings), "agent-llm")
        self.assertIs(build.call_args.args[0], settings)
        self.assertIsInstance(build.call_args.args[1], pipeline.AppChannel)  # a channel is made when none is given
        self.assertIsNone(build.call_args.args[2])


@unittest.skipIf(pipeline is None, f"pipeline.py could not be imported: {_MISSING}")
class AgentBrain(unittest.TestCase):
    def test_a_build_without_the_agent_engine_says_so(self) -> None:
        with mock.patch.dict(sys.modules, {"jarvis_voice.agent_service": None}):
            with self.assertRaises(ConfigError) as caught:
                pipeline.build_agent_llm(SimpleNamespace(), pipeline.AppChannel(), None)
        self.assertEqual(caught.exception.code, "runtime_missing")

    def test_a_resting_main_brain_starts_the_session_on_the_spare(self) -> None:
        from jarvis_voice import lean
        from tests.test_lean_more import _settings

        lean._cache.clear()
        self.addCleanup(lean._cache.clear)
        settings = _settings("anthropic", fallback=True)
        home = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, home, True)
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": home, "JARVIS_LEAN_MODE": ""}), \
                mock.patch.object(brain_ladder, "first_ready", return_value=1), \
                mock.patch.object(pipeline.logger, "warning") as warned:
            channel = pipeline.AppChannel()
            llm = pipeline.build_agent_llm(settings, channel, pipeline.ToolBridge(channel))
        config = llm._brain._config
        self.assertEqual(config.rung, 1)
        self.assertEqual(config.model, settings.fallback[0].model)
        self.assertIn("is resting after a failure", warned.call_args_list[0].args[0])

    def test_picture_tools_that_fail_to_set_up_are_only_turned_off(self) -> None:
        from jarvis_voice import images

        with mock.patch.object(images, "settings_for", side_effect=RuntimeError("no key")), \
                mock.patch.object(pipeline.logger, "warning") as warned:
            self.assertIsNone(pipeline._images(SimpleNamespace()))
        self.assertIn("picture tools off", warned.call_args.args[0])


@unittest.skipIf(pipeline is None, f"pipeline.py could not be imported: {_MISSING}")
class Preload(unittest.TestCase):
    def test_everything_loads(self) -> None:
        self.assertTrue(pipeline.preload_agent())

    def test_a_runtime_without_the_agent_engine(self) -> None:
        with mock.patch.dict(sys.modules, {"jarvis_voice.aim": None}), mock.patch.object(pipeline.logger, "debug") as logged:
            self.assertFalse(pipeline.preload_agent())
        self.assertIn("not preloaded", logged.call_args.args[0])

    def test_a_missing_adapter_and_a_broken_import_never_raise(self) -> None:
        real_import = builtins.__import__

        def broken(name, *args, **kwargs):
            if name == "jarvis_voice.agent":
                raise RuntimeError("deadlock detected")
            return real_import(name, *args, **kwargs)

        with mock.patch.dict(sys.modules, {"pipecat.adapters.services.open_ai_adapter": None}), \
                mock.patch.object(builtins, "__import__", broken), \
                mock.patch.object(pipeline.logger, "warning") as warned:
            self.assertFalse(pipeline.preload_agent())
        messages = [call.args[0] for call in warned.call_args_list]
        self.assertTrue(any("Pipecat adapter was not preloaded" in text for text in messages))
        self.assertTrue(any("RuntimeError: deadlock detected" in text for text in messages))


@unittest.skipIf(pipeline is None, f"pipeline.py could not be imported: {_MISSING}")
class SmallHelpers(unittest.TestCase):
    def test_parent_pid(self) -> None:
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_PARENT_PID": "4321"}):
            self.assertEqual(pipeline.parent_pid(), 4321)
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_PARENT_PID": "not a number"}):
            self.assertEqual(pipeline.parent_pid(), 0)
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_PARENT_PID": ""}):
            self.assertEqual(pipeline.parent_pid(), 0)

    def test_screen_hands_off_or_with_ui_tars(self) -> None:
        self.assertIsNone(pipeline.build_screen(SimpleNamespace(uses_screen=False)))
        from jarvis_voice import aim, hands, screen

        limits = SimpleNamespace(aim_url="http://127.0.0.1:9/v1", aim_model="aim-model", aim_timeout_secs=5.0, strict_checks=False)
        settings = SimpleNamespace(
            uses_screen=True, screen_aim="uitars", screen_limits=limits, screen_pointing="grid",
            keys=SimpleNamespace(openrouter="o-key"), agent_limits=SimpleNamespace(max_steps=12),
        )
        fake_hands = object()
        with mock.patch.object(hands, "shared_hands", return_value=fake_hands), \
                mock.patch.object(screen, "ScreenTools") as tools:
            pipeline.build_screen(settings)
            kwargs = tools.call_args.kwargs
            self.assertIs(kwargs["hands"], fake_hands)
            self.assertIsInstance(kwargs["aimer"], aim.Aimer)
            self.assertEqual(kwargs["aimer"]._model, "aim-model")
            self.assertEqual((kwargs["aim"], kwargs["max_steps"]), ("grid", 12))
            # [screen] strict_checks = false turns only the fresh and effect checks off; the rest stay on.
            checks = kwargs["checks"]
            self.assertEqual((checks.fresh, checks.effect, checks.focus, checks.password, checks.refind), (False, False, True, True, True))
            # The default (since the seven action-check findings were fixed) is on: all five checks run.
            from jarvis_voice.config import ScreenLimits

            self.assertIs(ScreenLimits().strict_checks, True)
            limits.strict_checks = ScreenLimits().strict_checks
            pipeline.build_screen(settings)
            checks = tools.call_args.kwargs["checks"]
            self.assertEqual((checks.fresh, checks.effect, checks.focus, checks.password, checks.refind), (True, True, True, True, True))
            settings.screen_aim = "claude"
            pipeline.build_screen(settings)
            self.assertIsNone(tools.call_args.kwargs["aimer"])

    def test_speech_choice_and_offline_parts(self) -> None:
        self.assertEqual(pipeline.choose_speech(SimpleNamespace(speech="cloud")), "cloud")
        settings = SimpleNamespace(
            speech="auto", language="ur",
            voice=SimpleNamespace(chunk_min_chars=10, chunk_next_min_chars=20, chunk_max_hold_secs=0.4),
            guards=SimpleNamespace(garbled_filter=True),
        )
        with mock.patch.object(offline_voice, "choose_speech", return_value="offline") as choose, \
                mock.patch.object(offline_voice, "preload") as preload, \
                mock.patch.object(offline_voice, "OfflineSTTService") as stt, \
                mock.patch.object(offline_voice, "OfflineTTSService") as tts:
            self.assertEqual(pipeline.choose_speech(settings), "offline")
            choose.assert_called_once_with(settings)
            pipeline.preload_offline("ur")
            preload.assert_called_once_with("ur")
            pipeline.build_offline_stt(settings)
            stt.assert_called_once_with(language="ur")
            pipeline.build_offline_tts(settings)
        self.assertEqual(tts.call_args.kwargs, {
            "chunk_min_chars": 10, "chunk_next_min_chars": 20, "chunk_max_hold_secs": 0.4,
            "stop_frame_timeout_s": pipeline.FIRST_AUDIO_PATIENCE_SECS, "garbled_filter": True,
        })


def _turn_settings(push_to_talk=False, smart_turn=True, uses_agent=True):
    return SimpleNamespace(
        push_to_talk=push_to_talk,
        uses_agent=uses_agent,
        turn=SimpleNamespace(vad_confidence=0.7, vad_start_secs=0.2, vad_stop_secs=0.3, smart_turn=smart_turn,
                             smart_turn_max_wait_secs=2.5, finished_wait_secs=0.9, speech_timeout_secs=1.1),
    )


@unittest.skipIf(pipeline is None, f"pipeline.py could not be imported: {_MISSING}")
class TurnRules(unittest.TestCase):
    """build_user_params: who decides the user has finished (no VAD / Smart Turn model is loaded)."""

    def setUp(self) -> None:
        self.vad = mock.patch.object(pipeline, "SileroVADAnalyzer", side_effect=lambda params: SimpleNamespace(params=params))
        self.smart = mock.patch.object(pipeline, "LocalSmartTurnAnalyzerV3", side_effect=lambda params: SimpleNamespace(params=params))
        self.vad.start()
        self.smart.start()
        self.addCleanup(self.vad.stop)
        self.addCleanup(self.smart.stop)

    def test_push_to_talk_turns_follow_the_key(self) -> None:
        params = pipeline.build_user_params(_turn_settings(push_to_talk=True))
        self.assertEqual(params.vad_analyzer.params.confidence, 0.7)
        strategies = params.user_turn_strategies
        self.assertIsInstance(strategies.start[0], pipeline.ExternalUserTurnStartStrategy)
        self.assertIsInstance(strategies.stop[0], pipeline.PushToTalkStopStrategy)
        self.assertIs(pipeline.ptt_stop_strategy(params), strategies.stop[0])
        self.assertEqual(params.empty_user_turn.interrupted_prompt, pipeline.EMPTY_TURN_CUE)
        plain = pipeline.build_user_params(_turn_settings(push_to_talk=True, uses_agent=False))
        self.assertNotEqual(plain.empty_user_turn.interrupted_prompt, pipeline.EMPTY_TURN_CUE)

    def test_smart_turn_and_final_sentences_start_a_turn(self) -> None:
        params = pipeline.build_user_params(_turn_settings())
        stop = params.user_turn_strategies.stop[0]
        self.assertIsInstance(stop, pipeline.JarvisTurnStopStrategy)
        self.assertEqual(stop.finished_wait_secs, 0.9)
        start = params.user_turn_strategies.start
        self.assertIsInstance(start[0], pipeline.VADUserTurnStartStrategy)
        self.assertIsInstance(start[1], pipeline.TranscriptionUserTurnStartStrategy)
        self.assertIsNone(pipeline.ptt_stop_strategy(params))
        self.assertEqual(params.empty_user_turn.interrupted_prompt, pipeline.EMPTY_TURN_CUE)

    def test_without_smart_turn_a_speech_timeout_ends_the_turn(self) -> None:
        params = pipeline.build_user_params(_turn_settings(smart_turn=False, uses_agent=False))
        stop = params.user_turn_strategies.stop[0]
        self.assertIsInstance(stop, pipeline.SpeechTimeoutUserTurnStopStrategy)
        self.assertNotEqual(params.empty_user_turn.interrupted_prompt, pipeline.EMPTY_TURN_CUE)


@unittest.skipIf(pipeline is None, f"pipeline.py could not be imported: {_MISSING}")
class RunningSessionHelpers(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        saved = dict(pipeline._sessions)
        pipeline._sessions.clear()
        self.addCleanup(lambda: (pipeline._sessions.clear(), pipeline._sessions.update(saved)))

    def _state(self, number: int, **fields):
        state = pipeline.SessionState(id=number, settings=SimpleNamespace(push_to_talk=False, public=lambda: {}))
        for name, value in fields.items():
            setattr(state, name, value)
        pipeline._sessions[number] = state
        return state

    async def test_interpreter_skips_sessions_without_a_gate(self) -> None:
        mode = SimpleNamespace(turn_on=mock.AsyncMock(return_value={"ok": True, "on": True}), turn_off=mock.AsyncMock())
        self._state(1)  # still starting: no gate yet
        self._state(2, interpreter=SimpleNamespace(mode=mode))
        self.assertEqual(await pipeline.set_interpreter(True), {"ok": True, "on": True})
        mode.turn_on.assert_awaited_once()

    async def test_awareness_cue_goes_to_an_agent_brain_or_into_the_context(self) -> None:
        agent = mock.MagicMock(spec=pipeline.LLMService)
        agent.awareness_cue = mock.AsyncMock(return_value=True)
        self._state(1, llm=agent)
        self.assertTrue(await pipeline.awareness_cue("say hello first"))
        agent.awareness_cue.assert_awaited_once_with("say hello first")
        pipeline._sessions.clear()
        worker = SimpleNamespace(queue_frames=mock.AsyncMock())
        self._state(2, llm=object(), worker=worker)
        self.assertTrue(await pipeline.awareness_cue("cue"))
        frame = worker.queue_frames.await_args.args[0][0]
        self.assertEqual(frame.messages, [{"role": "user", "content": "cue"}])
        pipeline._sessions.clear()
        self._state(3)
        self.assertFalse(await pipeline.awareness_cue("cue"))

    async def test_a_running_session_is_cancelled_and_a_broken_close_is_only_logged(self) -> None:
        worker = SimpleNamespace(cancel=mock.AsyncMock())
        self._state(1, worker=worker)
        await pipeline.end_all_sessions("new offer")
        worker.cancel.assert_awaited_once_with(reason="new offer")

        class _Broken:
            async def disconnect(self) -> None:
                raise ConnectionError("already closed")

        with mock.patch.object(pipeline.logger, "debug") as logged:
            await pipeline._drop_connection(_Broken())
            await pipeline._drop_connection(None)
        self.assertIn("already closed", logged.call_args.args[0])
        logged.assert_called_once()


if __name__ == "__main__":
    unittest.main()

"""Clean-room black-box tests for jarvis_voice/pipeline.py (engine-b spec, section E2).

The SDK environment builders, the fallback ladder and the session helpers the HTTP server
calls. No Pipecat service is built, no microphone, no network: sessions are stand-ins.
"""

from __future__ import annotations

import asyncio
import os
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

try:
    from jarvis_voice import gemini_relay, pipeline
    from jarvis_voice.config import AUDIO_IN_SAMPLE_RATE, Brain, Keys

    _MISSING = ""
except Exception as error:  # noqa: BLE001 — heavy deps (pipecat) missing = skip, not fail
    pipeline = None
    _MISSING = f"{type(error).__name__}: {error}"

SECRET = "AIza" + "-test-not-a-real-key-" + "0" * 8


def custom(brain, fallback=(), **keys):
    return SimpleNamespace(is_cloud=False, brain=brain, fallback=list(fallback), keys=Keys(**keys))


@unittest.skipIf(pipeline is None, f"pipeline.py could not be imported: {_MISSING}")
class ConstantsTest(unittest.TestCase):
    def test_values(self) -> None:
        self.assertEqual(pipeline.FIRST_AUDIO_PATIENCE_SECS, 8.0)
        self.assertEqual(pipeline.MAX_BUFFERED_AUDIO_BYTES, AUDIO_IN_SAMPLE_RATE * 2 * 20)
        self.assertEqual(pipeline.CONNECT_GRACE_SECS, 2.0)
        self.assertEqual(pipeline.CONNECT_WATCH_SECS, 30.0)
        self.assertEqual(pipeline.LOCAL_BUILTIN_TOOLS[1:], ("Read", "Write", "Edit", "TaskStop"))


@unittest.skipIf(pipeline is None, f"pipeline.py could not be imported: {_MISSING}")
class EnvTest(unittest.TestCase):
    def setUp(self) -> None:
        saved = gemini_relay._port
        self.addCleanup(lambda: gemini_relay.set_port(saved))
        gemini_relay.set_port(48123)
        self.addCleanup(gemini_relay.forget_all)

    def test_cloud_route(self) -> None:
        settings = SimpleNamespace(is_cloud=True, cloud=SimpleNamespace(url="https://gw.example", token="device-token", purpose="visual"))
        env = pipeline.agent_env(settings, "C:/home")
        self.assertEqual(env["CLAUDE_CONFIG_DIR"], "C:/home")
        self.assertEqual(env["ANTHROPIC_BASE_URL"], "https://gw.example")
        self.assertEqual(env["ANTHROPIC_AUTH_TOKEN"], "device-token")
        self.assertEqual(env["ANTHROPIC_CUSTOM_HEADERS"], "x-jarvis-purpose: visual")

    def test_own_anthropic_key(self) -> None:
        env = pipeline.agent_env(custom(Brain("anthropic", "claude-sonnet-5-5"), anthropic="a-key"), "h")
        self.assertEqual(env["ANTHROPIC_API_KEY"], "a-key")

    def test_gemini_goes_through_the_relay_and_the_key_stays_here(self) -> None:
        env = pipeline.brain_env(custom(Brain("gemini", "gemini-3.5-flash-lite"), gemini=SECRET), Brain("gemini", "gemini-3.5-flash-lite"))
        self.assertEqual(env["ANTHROPIC_BASE_URL"], "http://127.0.0.1:48123/relay/gemini")
        self.assertTrue(env["ANTHROPIC_AUTH_TOKEN"].startswith("jarvis-relay-"))
        self.assertEqual(env["ANTHROPIC_API_KEY"], "")
        self.assertNotIn(SECRET, " ".join(env.values()))
        route = gemini_relay.route_for({"authorization": f"Bearer {env['ANTHROPIC_AUTH_TOKEN']}"})
        self.assertEqual(route.model, "gemini-3.5-flash-lite")

    def test_openrouter_and_ollama(self) -> None:
        env = pipeline.brain_env(custom(None, openrouter="o-key"), Brain("openrouter", "anthropic/claude-sonnet-5"))
        self.assertEqual(env["ANTHROPIC_AUTH_TOKEN"], "o-key")
        self.assertEqual(env["ANTHROPIC_API_KEY"], "")
        env = pipeline.brain_env(custom(None), Brain("ollama", "qwen3", url="http://192.168.1.5:11434"))
        self.assertEqual(env["ANTHROPIC_BASE_URL"], "http://192.168.1.5:11434")
        self.assertNotIn("ANTHROPIC_API_KEY", {k for k, v in env.items() if v})


@unittest.skipIf(pipeline is None, f"pipeline.py could not be imported: {_MISSING}")
class LadderTest(unittest.TestCase):
    def test_no_ladder_without_spares_or_on_cloud(self) -> None:
        self.assertEqual(pipeline.agent_ladder(custom(Brain("anthropic", "m"), anthropic="k"), "h"), [])
        self.assertEqual(pipeline.agent_ladder(SimpleNamespace(is_cloud=True, fallback=[Brain()]), "h"), [])

    def test_every_rung_but_the_last_fails_fast(self) -> None:
        settings = custom(Brain("anthropic", "claude-sonnet-5-5"), [Brain("openrouter", "anthropic/claude-haiku-5-5")],
                          anthropic="a", openrouter="o")
        rungs = pipeline.agent_ladder(settings, "h")
        self.assertEqual([r.label for r in rungs], ["anthropic:claude-sonnet-5-5", "openrouter:anthropic/claude-haiku-5-5"])
        self.assertEqual(rungs[0].env["CLAUDE_CODE_MAX_RETRIES"], "1")
        self.assertNotIn("CLAUDE_CODE_MAX_RETRIES", rungs[1].env)
        self.assertEqual(rungs[1].model, "anthropic/claude-haiku-5-5")
        self.assertEqual(rungs[0].env["CLAUDE_CONFIG_DIR"], "h")


@unittest.skipIf(pipeline is None, f"pipeline.py could not be imported: {_MISSING}")
class ParentPidTest(unittest.TestCase):
    def test_env(self) -> None:
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_PARENT_PID": "4321"}):
            self.assertEqual(pipeline.parent_pid(), 4321)
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_PARENT_PID": "nope"}):
            self.assertEqual(pipeline.parent_pid(), 0)
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_PARENT_PID": ""}):
            self.assertEqual(pipeline.parent_pid(), 0)


class _Settings:
    push_to_talk = False

    def public(self) -> dict:
        return {"mode": "custom"}


@unittest.skipIf(pipeline is None, f"pipeline.py could not be imported: {_MISSING}")
class SessionHelpersTest(unittest.IsolatedAsyncioTestCase):
    def _sessions(self, *states) -> None:
        patcher = mock.patch.object(pipeline, "active_sessions", return_value=list(states))
        patcher.start()
        self.addCleanup(patcher.stop)

    async def test_public_status_has_no_conversation(self) -> None:
        state = pipeline.SessionState(id=3, settings=_Settings())
        public = state.public()
        self.assertEqual(set(public), {"id", "seconds", "turns", "last_latency_ms", "last_error", "mode"})
        self.assertEqual((public["id"], public["turns"], public["last_latency_ms"], public["last_error"]), (3, 0, None, None))

    async def test_tool_results_go_to_the_waiting_bridge(self) -> None:
        bridge = mock.MagicMock()
        bridge.resolve.return_value = True
        self._sessions(SimpleNamespace(bridge=None), SimpleNamespace(bridge=bridge))
        self.assertTrue(pipeline.resolve_tool("c1", {"ok": True}))
        bridge.resolve.assert_called_once_with("c1", {"ok": True})

    async def test_nothing_running(self) -> None:
        self._sessions()
        self.assertFalse(pipeline.resolve_tool("c1", {}))
        self.assertFalse(await pipeline.compact_now())
        self.assertFalse(pipeline.memory_note("note"))
        self.assertFalse(await pipeline.awareness_cue("cue"))
        self.assertFalse(await pipeline.manual_turn("start"))
        self.assertEqual(await pipeline.set_interpreter(True), {"ok": False, "on": False, "code": "no_session"})
        self.assertEqual(await pipeline.set_interpreter(False), {"ok": True, "on": False})

    async def test_memory_note_and_compact_need_an_agent_brain(self) -> None:
        brain = mock.MagicMock()
        brain.memory_changed.return_value = 1
        brain.compact_now = mock.AsyncMock(return_value=True)
        self._sessions(SimpleNamespace(llm=SimpleNamespace(brain=brain)))
        self.assertIs(pipeline.memory_note("x"), True)
        self.assertTrue(await pipeline.compact_now())

    async def test_interpreter_refuses_push_to_talk(self) -> None:
        settings = _Settings()
        settings.push_to_talk = True
        gate = SimpleNamespace(mode=SimpleNamespace(turn_on=mock.AsyncMock(return_value={"ok": True, "on": True})))
        self._sessions(pipeline.SessionState(id=1, settings=settings, interpreter=gate))
        self.assertEqual(await pipeline.set_interpreter(True), {"ok": False, "on": False, "code": "ptt"})
        gate.mode.turn_on.assert_not_awaited()

    async def test_interrupt_work_stops_the_brain(self) -> None:
        brain = SimpleNamespace(working=True, interrupt=mock.AsyncMock())
        self._sessions(SimpleNamespace(interpreter=None, llm=SimpleNamespace(brain=brain)))
        with mock.patch("jarvis_voice.live_eye.stop_current", mock.AsyncMock(return_value=False)):
            self.assertTrue(await pipeline.interrupt_work())
        brain.interrupt.assert_awaited_once()

    async def test_interrupt_work_with_nothing_running(self) -> None:
        self._sessions(SimpleNamespace(interpreter=None, llm=None))
        with mock.patch("jarvis_voice.live_eye.stop_current", mock.AsyncMock(return_value=False)):
            self.assertFalse(await pipeline.interrupt_work())

    async def test_a_starting_session_is_marked_and_its_connection_dropped(self) -> None:
        connection = SimpleNamespace(disconnect=mock.AsyncMock())
        state = pipeline.SessionState(id=9, settings=_Settings(), connection=connection)
        self._sessions(state)
        await pipeline.end_all_sessions("test")
        self.assertTrue(state.ended)
        connection.disconnect.assert_awaited_once()
        await pipeline.end_all_sessions("again")
        connection.disconnect.assert_awaited_once()

    async def test_config_received_marks_the_time(self) -> None:
        with mock.patch.object(pipeline, "_config_at", None):
            pipeline.config_received()
            self.assertIsNotNone(pipeline._config_at)


@unittest.skipIf(pipeline is None, f"pipeline.py could not be imported: {_MISSING}")
class SpeechChoiceTest(unittest.TestCase):
    def test_local_only_never_uses_cloud_speech(self) -> None:
        self.assertEqual(pipeline.choose_speech(SimpleNamespace(speech="cloud", local_only=False)), "cloud")
        with mock.patch("jarvis_voice.offline_voice.choose_speech", return_value="offline") as chooser:
            self.assertEqual(pipeline.choose_speech(SimpleNamespace(speech="cloud", local_only=True)), "offline")
            chooser.assert_called_once()

    def test_buffered_audio_edge_cases(self) -> None:
        self.assertEqual(pipeline.buffered_audio_frames(b"", 16000), [])
        self.assertEqual(pipeline.buffered_audio_frames(b"\x00\x00", 0), [])
        frames = pipeline.buffered_audio_frames(b"\x01" * 641, 16000)
        self.assertEqual([len(f.audio) for f in frames], [640])


if __name__ == "__main__":
    unittest.main()

"""One mic, one conversation: a session that is still being built is ended too.

Run from the repo root:
    voice-runtime\\venv\\Scripts\\python.exe -m unittest discover -s jarvis-voice/tests -t jarvis-voice
"""

from __future__ import annotations

import asyncio
import unittest
from unittest import mock

try:
    from jarvis_voice import lean, pipeline

    PIPELINE_ERROR = ""
except Exception as error:  # noqa: BLE001 — heavy deps (pipecat) missing = skip, not fail
    pipeline = None
    PIPELINE_ERROR = f"{type(error).__name__}: {error}"


class _Connection:
    def __init__(self) -> None:
        self.disconnects = 0

    async def disconnect(self) -> None:
        self.disconnects += 1


@unittest.skipIf(pipeline is None, f"pipeline.py could not be imported: {PIPELINE_ERROR}")
class SessionEndTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        saved = dict(pipeline._sessions)
        pipeline._sessions.clear()
        self.addCleanup(lambda: (pipeline._sessions.clear(), pipeline._sessions.update(saved)))
        self.settings = mock.MagicMock()
        self.settings.uses_agent = False

    def _patches(self, **extra):
        names = {
            "load_settings": mock.MagicMock(return_value=self.settings),
            "missing_keys": mock.MagicMock(return_value=[]),
            "SmallWebRTCTransport": mock.MagicMock(),
            "preload_agent": mock.MagicMock(),
            "build_user_params": mock.MagicMock(),
            "choose_speech": mock.MagicMock(return_value="cloud"),
            "build_llm": mock.MagicMock(),
            **extra,
        }
        stack = [mock.patch.object(pipeline, name, value) for name, value in names.items()]
        stack.append(mock.patch.object(lean, "prepare", mock.MagicMock()))
        return names, stack

    async def test_session_without_a_worker_is_marked_and_disconnected(self) -> None:
        connection = _Connection()
        state = pipeline.SessionState(id=1, settings=self.settings, connection=connection)
        pipeline._sessions[1] = state
        await pipeline.end_all_sessions("test")
        self.assertTrue(state.ended)
        self.assertEqual(connection.disconnects, 1)
        await pipeline.end_all_sessions("test")  # already ended: nothing twice
        self.assertEqual(connection.disconnects, 1)

    async def test_second_offer_during_build_stops_the_first_session(self) -> None:
        connection = _Connection()
        loop = asyncio.get_running_loop()

        def second_offer(_settings):
            # Runs in the build's thread, as a second /api/offer would arrive: end what exists.
            asyncio.run_coroutine_threadsafe(pipeline.end_all_sessions("new offer"), loop).result(5)

        names, stack = self._patches(build_user_params=mock.MagicMock(side_effect=second_offer))
        for patcher in stack:
            patcher.start()
            self.addCleanup(patcher.stop)
        await asyncio.wait_for(pipeline.run_session(connection), 10)
        names["build_llm"].assert_not_called()  # the pipeline was never built or run
        self.assertEqual(connection.disconnects, 1)
        self.assertEqual(pipeline.active_sessions(), [])

    async def test_broken_session_disconnects_the_connection(self) -> None:
        connection = _Connection()
        names, stack = self._patches(build_llm=mock.MagicMock(side_effect=RuntimeError("boom")))
        for patcher in stack:
            patcher.start()
            self.addCleanup(patcher.stop)
        with mock.patch.object(pipeline.logger, "exception"):
            await asyncio.wait_for(pipeline.run_session(connection), 10)
        self.assertEqual(connection.disconnects, 1)
        self.assertEqual(pipeline.active_sessions(), [])


if __name__ == "__main__":
    unittest.main()

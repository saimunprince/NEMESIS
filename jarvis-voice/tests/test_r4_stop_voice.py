"""After Stop the stopped reply is not spoken.

Round 4, the check of the real app: Stop in the middle of a long reply, the status went to READY, and
about 2.5 s later back to SPEAKING with Stop / Stop all shown again for 5 to 18 s, with no text added.

Where it came from. Their Stop ended the agent brain's turn (agent.py `stop_turn`) and nothing else. The
sentences the brain had already written were in the pipeline, waiting for the voice: it went on to speak
them (the first one needs a moment to be made, hence the gap), and the page, which only mutes its player
for 1.2 s, played them. A brain that is not the agent brain was already cut in the pipeline
(`_cut_plain_reply`); the agent brain was not, and neither was an agent brain whose turn was over while
its last reply was still being spoken.

Now their Stop also sends the interruption through the pipeline, exactly as when they talk over Jarvis:
what waits to be spoken is emptied and the voice stops.

Run (from jarvis-voice/):  python -m unittest tests.test_r4_stop_voice -v
"""

from __future__ import annotations

import asyncio
import os
import sys
import unittest
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import pipeline  # noqa: E402
from tests.test_honesty import Engine as _Engine  # noqa: E402


class _Sessions(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        patch = mock.patch("jarvis_voice.live_eye.stop_current", mock.AsyncMock(return_value=False))
        patch.start()
        self.addCleanup(patch.stop)
        kept = dict(pipeline._sessions)
        pipeline._sessions.clear()
        self.addCleanup(lambda: (pipeline._sessions.clear(), pipeline._sessions.update(kept)))


class AgentBrainVoice(_Sessions):
    def _session(self, brain, **flags):
        order: list[str] = []

        async def queue_frame(frame):
            order.append(type(frame).__name__)

        worker = SimpleNamespace(queue_frame=mock.AsyncMock(side_effect=queue_frame))
        state = SimpleNamespace(interpreter=None, llm=SimpleNamespace(brain=brain), worker=worker,
                                writing=flags.get("writing", False), speaking=flags.get("speaking", False))
        pipeline._sessions[1] = state
        return worker, order

    async def test_a_stopped_turn_is_also_cut_in_the_pipeline(self):
        class Brain:
            working = True
            marked = False

            async def stop_turn(self):
                Brain.marked = True          # agent.py sets `_interrupted` before its first wait
                order.append("stop_turn:begin")
                await asyncio.sleep(0.05)    # the brain's process answers the interrupt
                order.append("stop_turn:end")

        # Nothing is being spoken yet (the voice is still making the first sentence): it is cut all the same.
        worker, order = self._session(Brain())
        self.assertTrue(await pipeline.interrupt_work())
        worker.queue_frame.assert_awaited_once()
        self.assertIsInstance(worker.queue_frame.await_args.args[0], pipeline.InterruptionWorkerFrame)
        # The brain's own stop has begun before the pipeline hears of it (the agent service would otherwise
        # take the interruption for a cut-in and stop the brain a second, lesser way), and the voice does not
        # wait for the brain's process to answer.
        self.assertEqual(order, ["stop_turn:begin", "InterruptionWorkerFrame", "stop_turn:end"])

    async def test_a_reply_still_spoken_after_its_turn_ended_is_cut(self):
        class Brain:
            working = False

            async def stop_turn(self):
                raise AssertionError("no turn is running")

        worker, order = self._session(Brain(), speaking=True)
        self.assertTrue(await pipeline.interrupt_work(), "the app is told something was stopped")
        self.assertEqual(order, ["InterruptionWorkerFrame"])

    async def test_nothing_is_cut_while_the_agent_brain_rests_in_silence(self):
        class Brain:
            working = False

        worker, _order = self._session(Brain())
        self.assertFalse(await pipeline.interrupt_work())
        worker.queue_frame.assert_not_awaited()

    async def test_a_pipeline_that_does_not_take_the_interruption_does_not_undo_the_stop(self):
        class Brain:
            working = True
            stops = 0

            async def stop_turn(self):
                Brain.stops += 1

        worker, _order = self._session(Brain())
        worker.queue_frame.side_effect = RuntimeError("closing")
        self.assertTrue(await pipeline.interrupt_work())
        self.assertEqual(Brain.stops, 1)

    async def test_a_brain_stop_that_fails_is_still_raised_after_the_voice_was_cut(self):
        class Brain:
            working = True

            async def stop_turn(self):
                raise RuntimeError("the process is gone")

        worker, order = self._session(Brain())
        with self.assertRaises(RuntimeError):
            await pipeline.interrupt_work()
        self.assertEqual(order, ["InterruptionWorkerFrame"])


class RealPipelineVoice(_Sessions):
    """A real Pipecat pipeline: a brain that has written ahead, and a voice that speaks one sentence at a time."""

    async def test_what_was_written_before_the_stop_is_not_spoken_after_it(self):
        from pipecat.frames import frames
        from pipecat.pipeline.pipeline import Pipeline
        from pipecat.pipeline.runner import PipelineRunner
        from pipecat.pipeline.worker import PipelineWorker
        from pipecat.processors.frame_processor import FrameProcessor

        spoken: list[str] = []
        first = asyncio.Event()
        sentences = [f"Sentence {n}. " for n in range(60)]

        class Writer(FrameProcessor):
            """Stands for the agent service: the brain's words go down the pipeline as it writes them."""

            async def process_frame(self, frame, direction):
                await super().process_frame(frame, direction)
                await self.push_frame(frame, direction)
                if isinstance(frame, frames.LLMRunFrame):
                    await self.push_frame(frames.LLMFullResponseStartFrame())
                    for sentence in sentences:
                        await self.push_frame(frames.LLMTextFrame(sentence))

        class Voice(FrameProcessor):
            """Stands for the voice: each sentence takes a while, the rest wait their turn."""

            async def process_frame(self, frame, direction):
                await super().process_frame(frame, direction)
                if isinstance(frame, frames.LLMTextFrame):
                    await asyncio.sleep(0.05)
                    spoken.append(frame.text)
                    first.set()
                    return
                await self.push_frame(frame, direction)

        class Brain:
            working = True
            stops = 0

            async def stop_turn(self):
                Brain.stops += 1
                Brain.working = False

        state = pipeline.SessionState(id=1, settings=None)
        worker = PipelineWorker(Pipeline([Writer(), Voice()]), observers=[pipeline._ReplyWatch(state)], cancel_on_idle_timeout=False, idle_timeout_secs=None)
        state.worker, state.llm = worker, SimpleNamespace(brain=Brain())
        pipeline._sessions[1] = state
        running = asyncio.create_task(PipelineRunner(handle_sigint=False).run(worker))
        try:
            await worker.queue_frame(frames.LLMRunFrame())
            await asyncio.wait_for(first.wait(), 10)
            self.assertTrue(await pipeline.interrupt_work())
            self.assertEqual(Brain.stops, 1)
            await asyncio.sleep(0.3)
            at_stop = len(spoken)
            await asyncio.sleep(0.6)
            self.assertEqual(len(spoken), at_stop, "no sentence of the stopped reply is spoken after the stop")
            self.assertLess(at_stop, 12, "the sentences that waited were thrown away, not spoken")
        finally:
            await worker.cancel()
            await asyncio.wait_for(running, 10)


class CutInAfterTheirStop(_Engine):
    """The interruption reaches the agent service too, which tells the brain they cut in (`barge_in`)."""

    def _working(self):
        brain = self.brain()
        calls = []

        async def interrupt():
            calls.append("interrupt")

        brain._client.interrupt = interrupt
        brain._working = True
        return brain, calls

    def test_a_turn_their_stop_already_ended_is_not_interrupted_again(self):
        brain, calls = self._working()
        self.run_(brain.stop_turn())
        self.assertEqual(calls, ["interrupt"])
        self.events.clear()
        self.run_(brain.barge_in())
        self.assertEqual(calls, ["interrupt"], "the brain's process is asked to stop once")
        self.assertEqual([kind for kind, _ in self.events], [])

    def test_a_real_cut_in_still_stops_plain_talk(self):
        brain, calls = self._working()
        self.run_(brain.barge_in())
        self.assertEqual(calls, ["interrupt"])
        self.assertTrue(brain._interrupted)


del _Sessions, _Engine

if __name__ == "__main__":
    unittest.main()

"""Round 4, Stop: what a stop cannot end is either ended now or said as it is.

Measured with the real CLI (a stand-in model API on 127.0.0.1, no app): at `interrupt` a foreground shell
command's process is ended and an in-process tool's handler is cancelled, each with an error result and
`terminal_reason: aborted_tools`; a background shell command is not touched, and `stop_task` ends it.

So:
  - a call that was running at the stop comes back with `cut`: "ended" (the stop ended it) or "handed" (it
    had been handed to the app or a worker thread, which finishes what it began), never as a plain failure;
  - their own Stop (`stop_turn`) also ends the background jobs the stopped turn started and names the ones
    that go on; a cut-in or a spoken "stop" (`interrupt`) leaves the jobs as before;
  - a brain that is not the agent brain has its reply cut in the pipeline (the provider request is cancelled);
  - connector tools and the servers lite.py / sight.py rebuild run inside the turn like every other tool;
  - a typed line stopped before it got to the engine is refused when it arrives.

Run (from jarvis-voice/):  python -m unittest tests.test_r4_stop_limits -v
"""

from __future__ import annotations

import asyncio
import io
import json
import os
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import agent_runs, agent_service, connectors, host, lite, pipeline, sight  # noqa: E402


_HOME = None


def setUpModule():
    """The engine's scratch folder is this module's own: a lesson written by a failing tool here must not
    land in the shared default folder, where another test's brain would read it into its line."""
    global _HOME
    _HOME = mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": tempfile.mkdtemp(prefix="r4-stop-home-")})
    _HOME.start()


def tearDownModule():
    _HOME.stop()


class _Engine(unittest.TestCase):
    """A real AgentBrain with no CLI behind it; its events are kept in `self.events`."""

    def setUp(self):
        try:
            from jarvis_voice import agent
        except ImportError as error:  # pragma: no cover - a runtime without the SDK
            self.skipTest(f"Claude Agent SDK missing: {error}")
        self.agent = agent
        self.events: list[tuple[str, dict]] = []
        self.memory = tempfile.mkdtemp()
        for patch in (mock.patch.dict(os.environ, {"JARVIS_DATA_DIR": tempfile.mkdtemp()}),
                      mock.patch.object(agent, "audit", lambda *_a, **_k: None)):
            patch.start()
            self.addCleanup(patch.stop)

    def brain(self, **extra):
        async def listener(kind, payload=None):
            self.events.append((kind, dict(payload or {})))

        config = self.agent.AgentConfig(model="m", system_prompt="s", env={}, cwd=".", voice=True,
                                        memory_dir=self.memory + os.sep, **extra)
        return self.agent.AgentBrain(config, listener=listener)

    def run_(self, coro):
        return asyncio.run(coro)


def _written(run) -> list[dict]:
    out = io.StringIO()
    with mock.patch.object(sys, "stdout", out):
        run()
    return [json.loads(line) for line in out.getvalue().splitlines() if line.strip()]


class _Client:
    """The CLI as the brain sees it at a stop."""

    def __init__(self, *, stop_fails=(), interrupt_fails=False):
        self.interrupted = 0
        self.stopped: list[str] = []
        self._stop_fails = set(stop_fails)
        self._interrupt_fails = interrupt_fails

    async def interrupt(self):
        self.interrupted += 1
        if self._interrupt_fails:
            raise RuntimeError("no answer")

    async def stop_task(self, task_id):
        if task_id in self._stop_fails:
            raise RuntimeError("could not end it")
        self.stopped.append(task_id)


def _result(call_id, text="The user doesn't want to proceed with this tool use.", is_error=True):
    return SimpleNamespace(tool_use_id=call_id, content=text, is_error=is_error)


class Reach(unittest.TestCase):
    def test_what_a_stop_does_to_a_running_call_by_tool(self):
        for name in ("Bash", "PowerShell", "Read", "Write", "WebFetch", "mcp__computer__left_click"):
            self.assertEqual(agent_runs.stop_reach(name), "ended", name)
        for name in ("mcp__jarvis__send_mail", "mcp__browser__browse_click", "mcp__chrome__chrome_click", "mcp__notes__add_note",
                     "mcp__ext_a1b2c3__create_issue", "mcp__documents__make_word"):
            self.assertEqual(agent_runs.stop_reach(name), "handed", name)


class StopOfRunningCalls(_Engine):
    def _working(self, **client):
        brain = self.brain()
        brain._client = _Client(**client)
        brain._working = True
        brain._run_begin("user")
        return brain

    def _start(self, brain, call_id, name, args=None):
        self.assertEqual(self.run_(brain._decide(name, args or {}, call_id)), (True, ""))

    def _of(self, kind):
        return [payload for event, payload in self.events if event == kind]

    def test_a_running_shell_command_comes_back_as_ended_and_an_app_call_as_handed_on(self):
        brain = self._working()
        self._start(brain, "sh1", "Read", {"file_path": os.path.join(self.memory, "a.txt")})
        self._start(brain, "app1", "mcp__jarvis__recall", {"query": "x"})
        self.run_(brain.stop_turn())
        stop = self._of("stop")
        self.assertEqual(len(stop), 1)
        self.assertEqual(stop[0]["running"], [{"id": "sh1", "tool": "Read", "cut": "ended"}, {"id": "app1", "tool": "recall", "cut": "handed"}])
        self.assertIs(stop[0]["confirmed"], True)
        self.run_(brain._tool_came_back(_result("sh1")))
        self.run_(brain._tool_came_back(_result("app1")))
        ends = {payload["id"]: payload for payload in self._of("tool_end")}
        self.assertEqual((ends["sh1"]["ok"], ends["sh1"]["cut"]), (False, "ended"))
        self.assertEqual((ends["app1"]["ok"], ends["app1"]["cut"]), (False, "handed"))

    def test_a_call_that_finished_just_before_the_stop_reached_it_is_not_called_cut(self):
        brain = self._working()
        self._start(brain, "r1", "Read", {"file_path": os.path.join(self.memory, "a.txt")})
        self.run_(brain.stop_turn())
        self.run_(brain._tool_came_back(_result("r1", "3 lines", is_error=False)))
        end = self._of("tool_end")[0]
        self.assertIs(end["ok"], True)
        self.assertNotIn("cut", end)

    def test_a_call_that_fails_with_no_stop_is_a_plain_failure(self):
        brain = self._working()
        self._start(brain, "r1", "Read", {"file_path": os.path.join(self.memory, "a.txt")})
        self.run_(brain._tool_came_back(_result("r1", "File does not exist.")))
        self.assertNotIn("cut", self._of("tool_end")[0])
        self.assertEqual(self._of("stop"), [])

    def test_a_call_started_after_the_stop_is_not_marked_by_it(self):
        brain = self._working()
        self.run_(brain.stop_turn())
        brain._interrupted = False            # the stopped turn is over; the next one begins
        self._start(brain, "next", "Read", {"file_path": os.path.join(self.memory, "a.txt")})
        self.run_(brain._tool_came_back(_result("next", "File does not exist.")))
        self.assertNotIn("cut", self._of("tool_end")[0])

    def test_a_stop_the_cli_never_confirmed_is_not_reported_as_confirmed(self):
        brain = self._working(interrupt_fails=True)
        self._start(brain, "sh1", "Read", {"file_path": os.path.join(self.memory, "a.txt")})
        self.run_(brain.stop_turn())
        self.assertIs(self._of("stop")[0]["confirmed"], False)

    def test_their_stop_ends_the_jobs_this_turn_started_and_names_the_ones_that_go_on(self):
        brain = self._working()
        brain._jobs = {"old": "npm run dev"}                 # from an earlier turn
        brain._jobs["mine"] = "pytest -q"
        brain._run_job("mine")
        brain._jobs["stuck"] = "a download"
        brain._run_job("stuck")
        brain._client = _Client(stop_fails={"stuck"})
        self.run_(brain.stop_turn())
        self.assertEqual(brain._client.stopped, ["mine"])
        stop = self._of("stop")[0]
        self.assertEqual(stop["jobs_ended"], ["pytest -q"])
        self.assertEqual(stop["jobs"], ["npm run dev", "a download"], "what still runs is said, never called stopped")
        self.assertEqual([(p["id"], p["status"]) for p in self._of("job_end")], [("mine", "stopped")])
        self.assertEqual(brain.jobs, ["npm run dev", "a download"])

    def test_a_cut_in_or_a_spoken_stop_leaves_every_job_running(self):
        brain = self._working()
        brain._jobs = {"mine": "pytest -q"}
        brain._run_job("mine")
        self.run_(brain.interrupt())
        self.assertEqual(brain._client.stopped, [])
        self.assertEqual(self._of("stop"), [], "no stop report for a cut-in")
        self.assertEqual(brain.jobs, ["pytest -q"])

    def test_stop_pressed_again_and_again_is_safe(self):
        brain = self._working()
        self._start(brain, "sh1", "Read", {"file_path": os.path.join(self.memory, "a.txt")})
        brain._jobs = {"mine": "pytest -q"}
        brain._run_job("mine")

        async def thrice():
            await asyncio.gather(brain.stop_turn(), brain.stop_turn())
            await brain.stop_turn()

        self.run_(thrice())
        self.assertEqual(brain._client.stopped, ["mine"], "a job is ended once")
        self.assertEqual(len(self._of("job_end")), 1)
        self.run_(brain._tool_came_back(_result("sh1")))
        self.assertEqual(self._of("tool_end")[0]["cut"], "ended")
        self.run_(brain._tool_came_back(_result("sh1")))      # a result that comes twice is nobody's
        self.assertEqual(len(self._of("tool_end")), 1)

    def test_a_stop_that_races_with_the_turns_end_does_nothing_and_breaks_nothing(self):
        brain = self._working()
        brain._working = False                               # the turn ended a moment before the stop
        self.run_(brain.stop_turn())
        self.assertEqual(brain._client.interrupted, 0)
        self.assertEqual(self._of("stop"), [])
        self.assertFalse(brain._interrupted, "the next turn's calls are not refused as stopped")


class PlainBrainReply(unittest.IsolatedAsyncioTestCase):
    """A brain that is not the agent brain: the reply is cut in the pipeline, as when they talk over it."""

    def setUp(self):
        patch = mock.patch("jarvis_voice.live_eye.stop_current", mock.AsyncMock(return_value=False))
        patch.start()
        self.addCleanup(patch.stop)
        kept = dict(pipeline._sessions)
        pipeline._sessions.clear()
        self.addCleanup(lambda: (pipeline._sessions.clear(), pipeline._sessions.update(kept)))

    def _session(self, **fields):
        worker = SimpleNamespace(queue_frame=mock.AsyncMock())
        state = SimpleNamespace(interpreter=None, llm=SimpleNamespace(), worker=worker, writing=False, speaking=False, **fields)
        pipeline._sessions[len(pipeline._sessions) + 1] = state
        return state, worker

    async def test_a_reply_being_written_is_cut(self):
        state, worker = self._session()
        state.writing = True
        self.assertTrue(await pipeline.interrupt_work())
        worker.queue_frame.assert_awaited_once()
        self.assertIsInstance(worker.queue_frame.await_args.args[0], pipeline.InterruptionWorkerFrame)

    async def test_a_reply_being_spoken_is_cut(self):
        state, worker = self._session()
        state.speaking = True
        self.assertTrue(await pipeline.interrupt_work())
        worker.queue_frame.assert_awaited_once()

    async def test_nothing_is_interrupted_and_nothing_is_called_stopped_while_no_reply_is_under_way(self):
        _state, worker = self._session()
        self.assertFalse(await pipeline.interrupt_work())
        worker.queue_frame.assert_not_awaited()

    async def test_a_pipeline_that_does_not_take_the_interruption_is_not_called_stopped(self):
        state, worker = self._session()
        state.writing = True
        worker.queue_frame.side_effect = RuntimeError("closing")
        self.assertFalse(await pipeline.interrupt_work())

    async def test_the_agent_brain_is_stopped_its_own_way_and_the_pipeline_only_cuts_its_voice(self):
        class Brain:
            working = True
            stops = 0

            async def stop_turn(self):
                Brain.stops += 1

            async def interrupt(self):
                raise AssertionError("their own Stop goes through stop_turn")

        worker = SimpleNamespace(queue_frame=mock.AsyncMock())
        pipeline._sessions[1] = SimpleNamespace(interpreter=None, llm=SimpleNamespace(brain=Brain()), worker=worker, writing=True, speaking=True)
        self.assertTrue(await pipeline.interrupt_work())
        self.assertEqual(Brain.stops, 1)
        # The turn is ended by the brain's own stop_turn (never by the pipeline's cut-in path, which would
        # leave its background jobs). The pipeline is told once as well, so that what the brain had already
        # written is not spoken after the stop (live check of round 4; tests/test_r4_stop_voice.py).
        worker.queue_frame.assert_awaited_once()
        self.assertIsInstance(worker.queue_frame.await_args.args[0], pipeline.InterruptionWorkerFrame)

    async def test_the_watch_follows_the_reply(self):
        state = pipeline.SessionState(id=1, settings=None)
        watch = pipeline._ReplyWatch(state)
        frames = pipeline.pc_frames

        async def push(frame):
            await watch.on_push_frame(SimpleNamespace(frame=frame))

        await push(frames.LLMFullResponseStartFrame())
        self.assertTrue(state.writing)
        await push(frames.BotStartedSpeakingFrame())
        await push(frames.LLMFullResponseEndFrame())
        self.assertEqual((state.writing, state.speaking), (False, True))
        await push(frames.BotStoppedSpeakingFrame())
        self.assertEqual((state.writing, state.speaking), (False, False))
        await push(frames.LLMFullResponseStartFrame())
        await push(frames.InterruptionFrame())
        self.assertFalse(state.writing, "a cancelled request never sends its end")


class RealPipelineCut(unittest.IsolatedAsyncioTestCase):
    """The interruption in a real Pipecat pipeline: the token stream of a stand-in LLM is cancelled."""

    async def test_the_stream_is_cancelled_and_no_token_follows(self):
        from pipecat.frames import frames
        from pipecat.pipeline.pipeline import Pipeline
        from pipecat.pipeline.runner import PipelineRunner
        from pipecat.pipeline.worker import PipelineWorker
        from pipecat.processors.frame_processor import FrameDirection, FrameProcessor

        seen = {"tokens": 0, "cancelled": False, "finished": False}
        started = asyncio.Event()

        class SlowBrain(FrameProcessor):
            """Answers an LLMRunFrame with a slow stream of tokens, like a provider's streamed reply."""

            async def process_frame(self, frame, direction):
                await super().process_frame(frame, direction)
                if not isinstance(frame, frames.LLMRunFrame):
                    await self.push_frame(frame, direction)
                    return
                await self.push_frame(frames.LLMFullResponseStartFrame())
                try:
                    for _ in range(400):
                        await self.push_frame(frames.LLMTextFrame("word "))
                        seen["tokens"] += 1
                        started.set()
                        await asyncio.sleep(0.01)
                    seen["finished"] = True
                except asyncio.CancelledError:
                    seen["cancelled"] = True
                    raise
                finally:
                    await self.push_frame(frames.LLMFullResponseEndFrame())

        state = pipeline.SessionState(id=1, settings=None)
        worker = PipelineWorker(Pipeline([SlowBrain()]), observers=[pipeline._ReplyWatch(state)], cancel_on_idle_timeout=False, idle_timeout_secs=None)
        state.worker, state.llm = worker, SimpleNamespace()
        kept = dict(pipeline._sessions)
        pipeline._sessions.clear()
        pipeline._sessions[1] = state
        self.addCleanup(lambda: (pipeline._sessions.clear(), pipeline._sessions.update(kept)))
        running = asyncio.create_task(PipelineRunner(handle_sigint=False).run(worker))
        try:
            await worker.queue_frame(frames.LLMRunFrame())
            await asyncio.wait_for(started.wait(), 10)
            self.assertTrue(state.writing)
            with mock.patch("jarvis_voice.live_eye.stop_current", mock.AsyncMock(return_value=False)):
                self.assertTrue(await pipeline.interrupt_work())
            await asyncio.sleep(0.3)
            at_stop = seen["tokens"]
            await asyncio.sleep(0.3)
            self.assertTrue(seen["cancelled"], "the stream was cancelled in the middle")
            self.assertFalse(seen["finished"])
            self.assertEqual(seen["tokens"], at_stop, "no token after the stop")
            self.assertLess(at_stop, 400)
        finally:
            await worker.cancel()
            await asyncio.wait_for(running, 10)


class TurnScopeEverywhere(_Engine):
    """Connector tools and the servers lite.py / sight.py rebuild used to call the app as nobody's."""

    def _brain(self):
        brain = self.brain()
        brain._turn_token = "v-abc123"
        return brain

    def test_a_connector_tool_calls_the_app_as_its_turn(self):
        brain = self._brain()
        tool = connectors.ConnectorTool(name="create_issue", description="d", read_only=False, schema={"type": "object", "properties": {}})
        one = connectors.Connector(id="a1b2c3", name="Tracker", kind="remote", remote=True, policy="ask", tools=(tool,))
        built: dict = {}

        def server(**kwargs):
            built[kwargs["name"]] = kwargs["tools"]
            return kwargs["name"]

        with mock.patch("claude_agent_sdk.create_sdk_mcp_server", server):
            connectors.sdk_servers([one], in_turn=brain._in_turn)
        handler = next(iter(built.values()))[0].handler

        async def call():
            job = asyncio.ensure_future(handler({}))
            await asyncio.sleep(0.05)
            connectors.cancel_all()
            return await job

        events = _written(lambda: self.run_(call()))
        asked = [event for event in events if event["event"] == "connector"]
        self.assertEqual([(event["tool"], event.get("turn")) for event in asked], [("create_issue", "v-abc123")])
        # Without the brain's turn (the old way) the same call is nobody's.
        with mock.patch("claude_agent_sdk.create_sdk_mcp_server", server):
            connectors.sdk_servers([one])
        handler = next(iter(built.values()))[0].handler
        events = _written(lambda: self.run_(call()))
        self.assertNotIn("turn", [event for event in events if event["event"] == "connector"][0])

    def test_the_brain_hands_its_turn_to_the_connector_servers(self):
        brain = self._brain()
        brain._config.connectors = ["c"]
        got = {}

        def fake(found, fit=None, in_turn=None):
            got["in_turn"] = in_turn
            return {}

        with mock.patch.object(connectors, "sdk_servers", fake):
            brain._optional_servers({})
        self.assertEqual(got["in_turn"], brain._in_turn)

    def test_the_servers_lite_mode_rebuilds_run_in_the_turn(self):
        import claude_agent_sdk as agent_sdk

        brain = self._brain()

        async def handler(args):
            host.emit("notes", id="n1", action="add")
            return {"content": [{"type": "text", "text": "ok"}]}

        spec = SimpleNamespace(name="manage_notes")
        config = brain._config
        config.app_tools = [spec]
        config.lite = True
        brain._call_app = object()
        brain._bridge_tool = lambda _spec: agent_sdk.SdkMcpTool(name="manage_notes", description="d", input_schema={}, handler=handler)
        built: dict = {}

        def server(**kwargs):
            built[kwargs["name"]] = kwargs["tools"]
            return kwargs["name"]

        with mock.patch("jarvis_voice.agent_sdk.create_sdk_mcp_server", server), mock.patch.object(lite, "apply", lambda c: c):
            lite.finish_options(brain, config, {}, {})
        tools = next(iter(built.values()))
        events = _written(lambda: self.run_(tools[0].handler({})))
        self.assertEqual(events, [{"event": "notes", "id": "n1", "action": "add", "turn": "v-abc123"}])

    def test_the_browser_a_blind_brain_gets_runs_in_the_turn(self):
        import claude_agent_sdk as agent_sdk
        from jarvis_voice import browser

        brain = self._brain()

        async def handler(args):
            host.emit("browser", id="b1", action="open")
            return {"content": [{"type": "text", "text": "ok"}]}

        tool = agent_sdk.SdkMcpTool(name="browse_open", description="d", input_schema={}, handler=handler)
        built: dict = {}

        def server(**kwargs):
            built[kwargs["name"]] = kwargs["tools"]
            return kwargs["name"]

        with mock.patch("jarvis_voice.agent_sdk.create_sdk_mcp_server", server), mock.patch.object(browser, "sdk_tools", lambda: [tool]):
            sight.servers({browser.SERVER: "old"}, brain._in_turn)
        events = _written(lambda: self.run_(built[browser.SERVER][0].handler({})))
        self.assertEqual(events[0].get("turn"), "v-abc123")


class _Service:
    """The parts of the agent service that `stop_lines` and `_collect` use."""

    def __init__(self):
        from collections import deque

        self._pending_lines = deque()
        self._typed = deque(maxlen=agent_service.TYPED_LINES_KEPT)
        self._arrived = deque(maxlen=agent_service.TYPED_LINES_KEPT)
        self._stopped_lines = {}
        self._handing = None
        self._handing_stopped = False
        self._ctx = None
        self._read_upto = 0


def _service_class():
    for value in vars(agent_service).values():
        if isinstance(value, type) and hasattr(value, "stop_lines") and hasattr(value, "_collect"):
            return value
    raise AssertionError("the agent service class was not found")


class StopBeforeTheTurnBegan(unittest.TestCase):
    def setUp(self):
        owner = _service_class()
        self.service = _Service()
        for name in ("_collect", "_stopped_before_it_came", "stop_lines"):
            setattr(self.service, name, getattr(owner, name).__get__(self.service))
        self.now = [1000.0]
        clock = mock.patch.object(agent_service.time, "monotonic", lambda: self.now[0])
        clock.start()
        self.addCleanup(clock.stop)

    def _arrive(self, *lines):
        context = SimpleNamespace(messages=[{"role": "user", "content": line} for line in lines])
        self.service._read_upto = 0
        self.service._collect(context)

    def test_a_line_stopped_before_it_got_here_is_not_started_whenever_it_arrives(self):
        self.assertTrue(self.service.stop_lines("delete the old reports"))
        self.now[0] += 9.0                                   # far later than the old 300 ms and 1 s re-sends
        self.service._typed.append("delete the old reports")
        self._arrive("delete the old reports")
        self.assertEqual(list(self.service._pending_lines), [])
        self.assertEqual(list(self.service._typed), [], "its typed mark goes with it")

    def test_it_is_refused_once_the_same_words_sent_again_are_a_new_line(self):
        self.service.stop_lines("try again")
        self._arrive("try again")
        self._arrive("try again")
        self.assertEqual(list(self.service._pending_lines), ["try again"])

    def test_after_the_wait_the_same_words_run(self):
        self.service.stop_lines("try again")
        self.now[0] += agent_service.STOP_LINE_SECS + 1
        self._arrive("try again")
        self.assertEqual(list(self.service._pending_lines), ["try again"])

    def test_a_line_still_waiting_here_is_taken_out_and_other_lines_stay(self):
        self._arrive("what is the weather", "delete the old reports")
        self.assertTrue(self.service.stop_lines("delete the old reports"))
        self.assertEqual(list(self.service._pending_lines), ["what is the weather"])
        self.assertEqual(self.service._stopped_lines, {}, "nothing is left to eat a later line")

    def test_a_line_that_was_already_handed_over_sets_no_trap_for_the_same_words_later(self):
        self._arrive("open my notes")
        self.service._pending_lines.clear()                  # handed to the brain
        self.assertFalse(self.service.stop_lines("open my notes"))
        self._arrive("open my notes")
        self.assertEqual(list(self.service._pending_lines), ["open my notes"])

    def test_a_line_being_prepared_for_the_brain_is_not_handed_over(self):
        owner = _service_class()
        said = []

        class Brain:
            working = False
            on_screen = False

            def user_speaking(self, _on):
                pass

            async def say(self, line, **_kwargs):
                said.append(line)

        service = self.service
        service._brain, service._they_talk, service._room, service._last_line, service._retried = Brain(), False, None, "earlier", 0

        async def quick(line, origin, stretches):
            # The quick matcher is asked first; their Stop arrives while it is out.
            self.assertTrue(service.stop_lines("delete the old reports"))
            return False

        service._quick = quick
        service._give_line = owner._give_line.__get__(service)
        service._is_typed = owner._is_typed.__get__(service)
        self.assertTrue(asyncio.run(owner._give(service, "delete the old reports")))
        self.assertEqual(said, [], "the brain never got the line")
        self.assertIsNone(service._handing)
        # The next line of theirs is handed over as always.
        service._quick = lambda *_a: asyncio.sleep(0, False)
        self.assertTrue(asyncio.run(owner._give(service, "what is the weather")))
        self.assertEqual(said, ["what is the weather"])

    def test_no_line_named_means_nothing_is_dropped(self):
        self._arrive("hello")
        self.assertFalse(self.service.stop_lines(None))
        self.assertFalse(self.service.stop_lines("   "))
        self.assertEqual(list(self.service._pending_lines), ["hello"])

    def test_other_lines_are_never_refused_and_stop_pressed_twice_is_safe(self):
        self.assertTrue(self.service.stop_lines("first"))
        self.assertTrue(self.service.stop_lines("first"))
        self._arrive("second", "first", "third")
        self.assertEqual(list(self.service._pending_lines), ["second", "third"])


class StopNamesTheLine(unittest.IsolatedAsyncioTestCase):
    async def test_the_route_hands_the_line_to_the_sessions_service(self):
        seen = []
        llm = SimpleNamespace(stop_lines=lambda line: seen.append(line) or True)
        kept = dict(pipeline._sessions)
        pipeline._sessions.clear()
        pipeline._sessions[1] = SimpleNamespace(interpreter=None, llm=llm, worker=None)
        self.addCleanup(lambda: (pipeline._sessions.clear(), pipeline._sessions.update(kept)))
        with mock.patch("jarvis_voice.live_eye.stop_current", mock.AsyncMock(return_value=False)):
            self.assertTrue(await pipeline.interrupt_work(pending_line="delete the old reports"))
            self.assertEqual(seen, ["delete the old reports"])
            llm.stop_lines = lambda line: False
            self.assertFalse(await pipeline.interrupt_work())


if __name__ == "__main__":
    unittest.main()

"""The engine's side of the one emergency stop: stop_all.py, the hands latch, POST /beta/stop-all.

No real input is sent: where the real Hands class runs, the one function that hands input to
Windows (hands._send) is replaced by a recorder. No screen is captured.
"""

from __future__ import annotations

import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import approval, audit, hands, stop_all  # noqa: E402
from jarvis_voice.config import ScreenLimits  # noqa: E402
from jarvis_voice.screen import ScreenTools  # noqa: E402
from jarvis_voice.tasks import runner as task_runner  # noqa: E402
from jarvis_voice.tasks.runner import TaskRunner  # noqa: E402
from jarvis_voice.tasks.store import TaskStore  # noqa: E402


class _Clean(unittest.TestCase):
    """Module state the stop changes, put back after each test."""

    def setUp(self) -> None:
        for patch in (
            mock.patch.object(hands, "_stop_latched", False),
            mock.patch.object(hands, "_shared", None),
            mock.patch.object(audit, "send", lambda *a, **k: None),  # approval outcomes: no stdout line
        ):
            patch.start()
            self.addCleanup(patch.stop)


class LatchTests(_Clean):
    def test_latch_and_release(self) -> None:
        self.assertFalse(hands.stop_latched())
        hands.latch_stop()
        self.assertTrue(hands.stop_latched())
        self.assertTrue(hands.release_stop())
        self.assertFalse(hands.stop_latched())
        self.assertFalse(hands.release_stop(), "releasing twice says it was not set")

    @unittest.skipUnless(os.name == "nt", "the real Hands send input on Windows only")
    def test_latched_hands_send_nothing_until_released(self) -> None:
        sent: list = []
        with mock.patch.object(hands, "_send", lambda *inputs: sent.extend(inputs)):
            pair = hands.Hands()
            try:
                pair.cancel()
                hands.latch_stop()
                pair.resume()  # what ScreenTools does before each action
                with self.assertRaises(hands.HandsStopped):
                    pair.press([[0x41]])
                self.assertEqual(sent, [], "no key went out while the stop held")
                hands.release_stop()
                pair.resume()
                pair.press([[0x41]])
                self.assertEqual(len(sent), 2, "after the release a key press is a press again (down, up)")
            finally:
                pair._pool.shutdown(wait=True)

    def test_without_the_latch_resume_clears_a_stop_as_before(self) -> None:
        pair = hands.Hands()
        try:
            pair.cancel()
            pair.resume()
            pair._check()  # no HandsStopped: the earlier behaviour is unchanged
        finally:
            pair._pool.shutdown(wait=True)

    def test_the_users_next_turn_ends_the_latch(self) -> None:
        class Fake:
            available = True

        tools = ScreenTools(aim="claude", hands=Fake(), limits=ScreenLimits(settle_ms=0, between_ms=0, hold_after_ms=0), emit=lambda *a, **k: None)
        hands.latch_stop()
        tools.user_speaking(True)
        self.assertTrue(hands.stop_latched(), "speaking is not yet a turn")
        tools.user_spoke("open the report")
        self.assertFalse(hands.stop_latched())


class _Desk:
    def __init__(self, busy: bool) -> None:
        self.busy = busy
        self.stops = 0

    async def stop(self) -> bool:
        self.stops += 1
        return self.busy


class StopAllTests(_Clean):
    def setUp(self) -> None:
        super().setUp()
        self.live_calls = 0
        self.tasks_calls = 0
        self.watch_calls = 0
        self.real_stop_watches = stop_all._stop_watches
        self.emitted: list[dict] = []

        async def live() -> bool:
            self.live_calls += 1
            return True

        def tasks() -> list[str]:
            self.tasks_calls += 1
            return ["t-1"]

        def watches() -> int:
            self.watch_calls += 1
            return 1

        self.approvals = approval.Approvals(send=lambda message: True, timeout_secs=30)
        for patch in (
            mock.patch.object(stop_all, "_interrupt_live", live),
            mock.patch.object(stop_all, "_stop_tasks", tasks),
            mock.patch.object(stop_all, "_stop_watches", watches),
            mock.patch.object(approval, "APPROVALS", self.approvals),
            mock.patch.object(stop_all, "_emit", lambda reason: self.emitted.append({"reason": reason})),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    def test_every_part_is_reached_once_and_the_hands_latch(self) -> None:
        class Pair:
            cancels = 0

            def cancel(self) -> None:
                self.cancels += 1

        pair = Pair()
        hands._shared = pair
        desks = {"a": _Desk(True), "b": _Desk(False)}

        async def run() -> tuple[bool, dict]:
            waiting = asyncio.ensure_future(self.approvals.ask("Send the email?"))
            await asyncio.sleep(0)
            self.assertEqual(self.approvals.pending(), 1)
            with mock.patch.dict("jarvis_voice.work._desks", desks, clear=True):
                result = await stop_all.stop_all("shortcut")
            return await waiting, result

        answer, result = asyncio.run(run())
        self.assertFalse(answer, "the open question was answered no")
        self.assertEqual(result, {"reason": "shortcut", "latched": True, "hands": True, "watches": 1, "approvals": 1, "tasks": ["t-1"], "live": True, "desks": 1, "boards": 0, "workspace": 0})
        self.assertEqual(pair.cancels, 1)
        self.assertEqual((self.live_calls, self.tasks_calls, self.watch_calls, desks["a"].stops, desks["b"].stops), (1, 1, 1, 1, 1))
        self.assertTrue(hands.stop_latched())
        self.assertEqual(self.emitted, [], "a stop from the app is not echoed back to it")

    def test_hands_are_never_created_by_a_stop(self) -> None:
        with mock.patch.dict("jarvis_voice.work._desks", {}, clear=True):
            result = asyncio.run(stop_all.stop_all("overlay"))
        self.assertIsNone(hands._shared)
        self.assertFalse(result["hands"])
        self.assertTrue(result["latched"])

    def test_hands_made_after_the_stop_refuse_too(self) -> None:
        """A stop while no hands exist yet: the hands a later conversation makes are still held."""
        sent: list = []
        with mock.patch.dict("jarvis_voice.work._desks", {}, clear=True):
            asyncio.run(stop_all.stop_all("shortcut"))
        with mock.patch.object(hands, "_send", lambda *inputs: sent.extend(inputs)):
            pair = hands.shared_hands()
            try:
                pair.resume()  # what ScreenTools does before each action
                with self.assertRaises(hands.HandsStopped):
                    pair._check()
                with self.assertRaises(hands.HandsStopped):
                    pair.wait(5.0)  # ends at once, it does not sit out the wait
                if os.name == "nt":
                    with self.assertRaises(hands.HandsStopped):
                        pair.press([[0x41]])
                self.assertEqual(sent, [], "nothing went out while the stop held")
                hands.release_stop()
                pair.resume()
                pair._check()  # the user's next turn: the hands work again
                if os.name == "nt":
                    pair.press([[0x41]])
                    self.assertEqual(len(sent), 2, "after the release a key press is a press again (down, up)")
            finally:
                pair._pool.shutdown(wait=True)


    def test_a_failing_part_never_keeps_the_others_from_stopping(self) -> None:
        async def broken() -> bool:
            raise RuntimeError("engine part down")

        def broken_tasks() -> list[str]:
            raise OSError("disk")

        desk = _Desk(True)
        with mock.patch.object(stop_all, "_interrupt_live", broken), mock.patch.object(stop_all, "_stop_tasks", broken_tasks), \
                mock.patch.dict("jarvis_voice.work._desks", {"a": desk}, clear=True):
            result = asyncio.run(stop_all.stop_all("voice"))
        self.assertEqual((result["live"], result["tasks"], result["desks"], result["latched"]), (False, [], 1, True))

    def test_the_stop_ends_live_vision_watches(self) -> None:
        """The real _stop_watches reaches vision.stop_all (a watch between looks ends at once)."""
        calls: list[int] = []
        with mock.patch("jarvis_voice.vision.stop_all", lambda: calls.append(1) or 2):
            self.assertEqual(self.real_stop_watches(), 2)
        self.assertEqual(calls, [1])

    def test_a_stop_from_inside_the_engine_tells_the_app(self) -> None:
        with mock.patch.dict("jarvis_voice.work._desks", {}, clear=True):
            asyncio.run(stop_all.stop_all("voice", tell_app=True))
        self.assertEqual(self.emitted, [{"reason": "voice"}])

    def test_the_reason_is_a_short_plain_word(self) -> None:
        self.assertEqual(stop_all._reason('shortcut"\n{x}'), "shortcutx")
        self.assertEqual(stop_all._reason(None), "app")
        self.assertEqual(len(stop_all._reason("x" * 500)), stop_all.MAX_REASON_CHARS)


class RetryTests(_Clean):
    """The unheard-answer retry (agent.py `retry`) is not the user's turn: it never ends the stop."""

    def _brain(self) -> tuple:
        from jarvis_voice.agent import AgentBrain

        brain = object.__new__(AgentBrain)  # only what retry() reads; no brain process
        sent: list[str] = []

        async def send_turn(client, query, *, line, mid_job) -> None:
            sent.append(line)

        brain._client = object()
        brain._closed = False
        brain._working = False
        brain._unheard = False
        brain._nothing_heard = mock.Mock()
        brain._send_turn = send_turn
        brain._ready = asyncio.Event()  # plan I15: retry() waits for a put-back in progress; none here
        brain._ready.set()
        return brain, sent

    def test_no_retry_while_the_stop_holds(self) -> None:
        brain, sent = self._brain()
        hands.latch_stop()
        self.assertFalse(asyncio.run(brain.retry("open the report and send it")))
        self.assertEqual(sent, [], "the stopped job's line was not sent again")
        self.assertTrue(hands.stop_latched(), "the stop still holds")

    def test_without_the_stop_the_retry_is_as_before(self) -> None:
        brain, sent = self._brain()
        self.assertTrue(asyncio.run(brain.retry("what time is it")))
        self.assertEqual(sent, ["what time is it"])


class TaskStopTests(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.store = TaskStore(Path(tmp.name) / "tasks")
        self.runner = TaskRunner(self.store, agents=lambda: {}, notify=lambda *a, **k: None)

    def test_only_open_tasks_holding_the_screen_stop(self) -> None:
        screen = self.store.create("tester", "rename the photos", 5, 3)
        other = self.store.create("tester", "read the news", 5, 3)
        done = self.store.create("tester", "old screen job", 5, 3)
        self.store.update(screen["id"], screen=True)
        self.store.update(done["id"], screen=True, status="cancelled")
        self.assertEqual(self.runner.stop_screen_work(), [screen["id"]])
        after = self.store.load(screen["id"])
        self.assertEqual((after["status"], after["stop_reason"]), ("stopped", "emergency_stop"))
        self.assertEqual(self.store.load(other["id"])["status"], "queued")
        self.assertEqual(self.store.load(done["id"])["status"], "cancelled")

    def test_no_task_holds_the_screen_today(self) -> None:
        self.store.create("tester", "summarise", 5, 3)
        self.assertEqual(self.runner.stop_screen_work(), [])

    def test_no_runner_yet_means_nothing_to_stop_and_none_is_made(self) -> None:
        with mock.patch.object(task_runner, "_runner", None):
            self.assertEqual(task_runner.stop_screen_work(), [])
            self.assertIsNone(task_runner._runner)


try:
    from tests.test_cov2_server import ServerCase, server  # noqa: E402
except Exception:  # noqa: BLE001 — heavy deps (pipecat) missing = skip, not fail
    ServerCase, server = unittest.TestCase, None


@unittest.skipIf(server is None, "server.py could not be imported")
class RouteTests(ServerCase):
    def setUp(self) -> None:
        super().setUp()
        for patch in (mock.patch.object(hands, "_stop_latched", False), mock.patch.object(hands, "_shared", None)):
            patch.start()
            self.addCleanup(patch.stop)

    def test_stop_all_needs_the_token(self) -> None:
        response = self.client.post("/beta/stop-all", json={})
        self.assertEqual((response.status_code, response.json()["code"]), (401, "unauthorized"))
        self.assertFalse(hands.stop_latched())

    def test_stop_all_stops_and_latches(self) -> None:
        body = self.post("/beta/stop-all", {"reason": "shortcut"}).json()
        self.assertEqual((body["ok"], body["reason"], body["latched"]), (True, "shortcut", True))
        self.assertTrue(hands.stop_latched())

    def test_a_body_it_cannot_read_still_stops(self) -> None:
        response = self.post("/beta/stop-all", content=b"{not json")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["reason"], "app")
        self.assertTrue(hands.stop_latched())


if __name__ == "__main__":
    unittest.main()

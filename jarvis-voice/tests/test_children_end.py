"""On the app's death the engine leaves with os._exit, which runs no exit handlers. Its known
children (the brain CLI the Agent SDK holds, the registered helpers) are ended first.

Run (from jarvis-voice/):  python -m unittest tests.test_children_end -v
"""

from __future__ import annotations

import asyncio
import os
import signal
import sys
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# The server module is loaded the way the other server tests load it (with its test token set first): loading it bare
# here would leave a module without that token for every server test that runs afterwards.
from tests.test_cleanroom_srv_gate import server  # noqa: E402
from jarvis_voice import children  # noqa: E402

SDK_MODULE = "claude_agent_sdk._internal.transport.subprocess_cli"


class Child:
    def __init__(self, pid, code=None, polls=False):
        self.pid, self.returncode = pid, code
        if polls:
            self.poll = lambda: self.returncode


class Left(Exception):
    pass


class EndAll(unittest.TestCase):
    def setUp(self):
        children._tracked.clear()
        self.addCleanup(children._tracked.clear)
        self.signals: list[tuple[int, int]] = []
        patches = [
            mock.patch.object(children.os, "kill", lambda pid, number: self.signals.append((pid, number))),
            mock.patch.object(children.time, "sleep", lambda _s: None),
            mock.patch.dict(sys.modules, {SDK_MODULE: types.SimpleNamespace(_ACTIVE_CHILDREN={Child(7001)})}),
        ]
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)

    def test_the_brain_cli_and_the_tracked_helpers_are_ended(self):
        children.track(Child(7002, polls=True))
        children.track(Child(7003))
        with mock.patch.object(children.hostos, "on_windows", lambda: True):
            self.assertEqual(children.end_all(), 3)
        self.assertEqual(sorted(self.signals), [(7001, signal.SIGTERM), (7002, signal.SIGTERM), (7003, signal.SIGTERM)])

    def test_a_child_that_already_ended_and_the_engine_itself_are_left_alone(self):
        children.track(Child(7004, code=0))
        children.track(Child(7005, code=1, polls=True))
        children.track(Child(os.getpid()))
        children.track(Child(None))
        children.track(Child(True))
        children.track(Child(7001))  # the same process twice is signalled once
        with mock.patch.object(children.hostos, "on_windows", lambda: True):
            self.assertEqual(children.end_all(), 1)
        self.assertEqual(self.signals, [(7001, signal.SIGTERM)])

    def test_posix_waits_a_bounded_time_then_kills_what_is_left(self):
        children.track(Child(7006))
        clock = iter(range(0, 1000))
        gone = {7001}
        with mock.patch.object(children.hostos, "on_windows", lambda: False), \
                mock.patch.object(children.time, "monotonic", lambda: next(clock) * 0.3), \
                mock.patch.object(children, "_gone", lambda pid: pid in gone), \
                mock.patch.object(children.signal, "SIGKILL", 9, create=True):
            self.assertEqual(children.end_all(grace=1.0), 2)
        self.assertEqual(self.signals[:2].count((7001, signal.SIGTERM)), 1)
        self.assertIn((7006, 9), self.signals)
        self.assertNotIn((7001, 9), self.signals)

    def test_a_fault_never_stops_the_exit(self):
        children.track(Child(7007))
        with mock.patch.object(children.os, "kill", side_effect=OSError("gone")):
            self.assertEqual(children.end_all(), 0)
        with mock.patch.object(children, "known", side_effect=RuntimeError("x")):
            self.assertEqual(children.end_all(), 0)

    def test_the_sdk_is_not_imported_for_this(self):
        with mock.patch.dict(sys.modules):
            sys.modules.pop(SDK_MODULE, None)
            self.assertEqual(children._sdk_children(), [])
            self.assertNotIn(SDK_MODULE, sys.modules)


class TheEngineEndsItsChildrenBeforeItLeaves(unittest.TestCase):
    def leave(self, order):
        def fake_exit(code):
            order.append(("exit", code))
            raise Left

        return fake_exit

    def test_the_loop_watch_ends_the_children_then_exits_0(self):
        order: list = []

        async def no_sleep(_s):
            return None

        with mock.patch.object(server, "_open_parent", lambda: ("pid", 1)), mock.patch.object(server, "_parent_alive", lambda p: False), \
                mock.patch.object(server.asyncio, "sleep", no_sleep), mock.patch.object(server.os, "_exit", self.leave(order)), \
                mock.patch.object(children, "end_all", lambda *a, **k: order.append("children")):
            with self.assertRaises(Left):
                asyncio.run(server._watch_parent())
        self.assertEqual(order, ["children", ("exit", 0)])

    def test_the_thread_watch_ends_the_children_then_exits_0(self):
        order: list = []

        class Never:
            def wait(self, _poll):
                return False

        with mock.patch.object(server, "_parent_alive", lambda p: False), mock.patch.object(server.os, "_exit", self.leave(order)), \
                mock.patch.object(children, "end_all", lambda *a, **k: order.append("children")):
            with self.assertRaises(Left):
                server._guard_parent(("pid", 1), Never())
        self.assertEqual(order, ["children", ("exit", 0)])

    def test_a_fault_while_ending_them_still_exits(self):
        order: list = []

        class Never:
            def wait(self, _poll):
                return False

        with mock.patch.object(server, "_parent_alive", lambda p: False), mock.patch.object(server.os, "_exit", self.leave(order)), \
                mock.patch.object(children, "end_all", side_effect=RuntimeError("x")):
            with self.assertRaises(Left):
                server._guard_parent(("pid", 1), Never())
        self.assertEqual(order, [("exit", 0)])

    def test_the_helpers_register_themselves(self):
        import inspect

        from jarvis_voice import diarize, linux_hands

        self.assertIn("children.track(", inspect.getsource(diarize._start))
        self.assertIn("children.track(", inspect.getsource(linux_hands))


if __name__ == "__main__":
    unittest.main()

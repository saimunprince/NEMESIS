"""Clean-room group "server" (docs/cleanroom/server.md): the process — start-up events, exit codes,
the parent watch, People's start stage and the helpers other tests reach.
"""

from __future__ import annotations

import asyncio
import json
import os
import socket
import subprocess
import sys
import unittest
from unittest import mock

from tests.test_cleanroom_srv_gate import SrvCase, server

ENGINE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def run_engine(extra_env: dict) -> subprocess.CompletedProcess:
    env = {k: v for k, v in os.environ.items() if not k.startswith(("JARVIS_VOICE_", "JARVIS_IDENTITY"))}
    env.update({"PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1"}, **extra_env)
    return subprocess.run([sys.executable, "server.py"], cwd=ENGINE_DIR, env=env, capture_output=True, text=True,
                          encoding="utf-8", errors="replace", timeout=240)


def events(stdout: str) -> list[dict]:
    out = []
    for line in stdout.splitlines():
        try:
            item = json.loads(line)
        except ValueError:
            continue
        if isinstance(item, dict) and "event" in item:
            out.append(item)
    return out


@unittest.skipIf(server is None, "server.py could not be imported")
class ExitCodeTests(unittest.TestCase):
    def test_without_a_token_it_says_starting_then_fatal_no_token_and_exits_2(self) -> None:
        done = run_engine({"JARVIS_VOICE_TOKEN": "  "})
        got = events(done.stdout)
        self.assertEqual(done.returncode, 2, done.stderr[-2000:])
        self.assertEqual(got[0]["event"], "starting")
        self.assertEqual((got[-1]["event"], got[-1]["code"]), ("fatal", "no_token"))
        self.assertIsInstance(got[-1]["message"], str)
        self.assertNotIn("ready", [e["event"] for e in got])

    def test_a_busy_port_is_fatal_port_busy_and_exits_3(self) -> None:
        holder = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.addCleanup(holder.close)
        holder.bind(("127.0.0.1", 0))
        holder.listen(1)
        port = holder.getsockname()[1]
        done = run_engine({"JARVIS_VOICE_TOKEN": "tok-" + "busy-port", "JARVIS_VOICE_PORT": str(port)})
        got = events(done.stdout)
        self.assertEqual(done.returncode, 3, done.stderr[-2000:])
        self.assertEqual((got[-1]["event"], got[-1]["code"]), ("fatal", "port_busy"))


class LifespanTests(SrvCase):
    def test_ready_is_sent_once_with_port_version_and_pipecat(self) -> None:
        ready = [e for e in self.emitted if e["event"] == "ready"]
        self.assertEqual(len(ready), 1)
        self.assertEqual(set(ready[0]) - {"cid"}, {"event", "port", "version", "pipecat"})
        self.assertEqual((ready[0]["port"], ready[0]["version"]), (server.PORT, server.__version__))
        self.assertTrue(ready[0]["pipecat"])


class BrokenTaskStoreTests(SrvCase):
    def more_patches(self) -> tuple:
        from jarvis_voice.tasks import runner

        def broken():
            raise OSError("task folder unreadable")

        return (mock.patch.object(runner, "get_runner", broken),)

    def test_the_engine_still_becomes_ready(self) -> None:
        self.assertEqual([e["event"] for e in self.emitted if e["event"] == "ready"], ["ready"])


class ShutdownTests(unittest.TestCase):
    @unittest.skipIf(server is None, "server.py could not be imported")
    def test_shutdown_ends_sessions_and_closes_every_lane(self) -> None:
        from fastapi.testclient import TestClient

        from jarvis_voice import gemini_relay, meeting, model_catalog, pipeline, soul, visual, work, world
        from jarvis_voice.tasks import runner

        closed: list[str] = []

        def closer(name):
            async def fake(*args, **kwargs):
                closed.append(name)

            return fake

        patches = [
            mock.patch.object(server, "_warm", lambda: None),
            mock.patch.object(server, "emit", lambda *a, **k: None),
            mock.patch.object(model_catalog, "_enabled", False),
            mock.patch.object(runner, "_runner", None),
            mock.patch.object(runner, "get_runner", lambda: None),  # no task folder in the real profile
            mock.patch.object(pipeline, "end_all_sessions", closer("sessions")),
            mock.patch.object(work, "close_all", closer("work")),
            mock.patch.object(runner, "close_all", closer("tasks")),
            mock.patch.object(visual, "close_all", closer("visual")),
            mock.patch.object(world, "close_all", closer("world")),
            mock.patch.object(soul, "close_all", closer("soul")),
            mock.patch.object(meeting, "close", closer("meeting")),
            mock.patch.object(gemini_relay, "close", closer("relay")),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        with TestClient(server.app, base_url="http://127.0.0.1"):
            self.assertEqual(closed, [])
        self.assertEqual(sorted(closed), sorted(["sessions", "work", "tasks", "visual", "world", "soul", "meeting", "relay"]))


@unittest.skipIf(server is None, "server.py could not be imported")
class ParentWatchTests(unittest.TestCase):
    def test_no_parent_means_nothing_to_watch(self) -> None:
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_PARENT_PID": ""}):
            self.assertIsNone(server._open_parent())
        self.assertTrue(server._parent_alive(None))
        self.assertIsNone(asyncio.run(asyncio.wait_for(server._watch_parent(), 5)))

    def test_a_running_parent_is_alive_and_a_gone_one_is_not(self) -> None:
        child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
        self.addCleanup(lambda: child.poll() is None and child.kill())
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_PARENT_PID": str(child.pid)}):
            parent = server._open_parent()
        self.assertTrue(server._parent_alive(parent))
        child.kill()
        child.wait(10)
        self.assertFalse(server._parent_alive(parent))

    def test_an_unopenable_parent_counts_as_gone(self) -> None:
        self.assertFalse(server._parent_alive(("handle", None)))
        self.assertFalse(server._parent_alive(("pid", None)))

    def test_permission_denied_still_means_alive(self) -> None:
        def denied(pid, sig):
            raise PermissionError()

        def missing(pid, sig):
            raise ProcessLookupError()

        with mock.patch.object(server.os, "kill", denied):
            self.assertTrue(server._parent_alive(("pid", 4242)))
        with mock.patch.object(server.os, "kill", missing):
            self.assertFalse(server._parent_alive(("pid", 4242)))

    def test_off_windows_the_apps_own_child_watches_who_its_parent_is(self) -> None:
        """A pid can be given to another program after the app is gone; the engine's own parent cannot."""
        with mock.patch.object(server.os, "name", "posix"), mock.patch.dict(os.environ, {"JARVIS_VOICE_PARENT_PID": "4242"}), \
                mock.patch.object(server.os, "getppid", lambda: 4242, create=True):
            self.assertEqual(server._open_parent(), ("child_of", 4242))
        with mock.patch.object(server.os, "name", "posix"), mock.patch.dict(os.environ, {"JARVIS_VOICE_PARENT_PID": "4242"}), \
                mock.patch.object(server.os, "getppid", lambda: 77, create=True):
            self.assertEqual(server._open_parent(), ("pid", 4242))  # started through something else: the old watch

        def any_pid_answers(pid, sig):
            return None  # the number is in use again

        with mock.patch.object(server.os, "kill", any_pid_answers):
            with mock.patch.object(server.os, "getppid", lambda: 4242, create=True):
                self.assertTrue(server._parent_alive(("child_of", 4242)))
            with mock.patch.object(server.os, "getppid", lambda: 1, create=True):
                self.assertFalse(server._parent_alive(("child_of", 4242)))

    def test_the_thread_watch_ends_the_engine_when_the_loop_cannot(self) -> None:
        class Exited(Exception):
            pass

        def fake_exit(code):
            raise Exited(code)

        class Never:
            """A stop event that is never set and does not sleep."""
            waits = 0

            def wait(self, _secs):
                self.waits += 1
                return False

        stop = Never()
        with mock.patch.object(server, "_parent_alive", lambda p: False), mock.patch.object(server.os, "_exit", fake_exit):
            with self.assertRaises(Exited) as caught:
                server._guard_parent(("pid", 1), stop)
        self.assertEqual(caught.exception.args, (0,))
        self.assertEqual(stop.waits, 2)  # the second look in a row, so the loop's own watch goes first

    def test_the_thread_watch_leaves_a_running_app_alone_and_ends_when_told(self) -> None:
        import threading

        looks = []

        class StopAfter:
            def __init__(self, rounds):
                self.left = rounds

            def wait(self, _secs):
                self.left -= 1
                return self.left < 0

        def alive(parent):
            looks.append(parent)
            return len(looks) != 2  # one bad look between good ones is not the app closing

        def fail(code):
            raise AssertionError("the engine must not exit")

        with mock.patch.object(server, "_parent_alive", alive), mock.patch.object(server.os, "_exit", fail):
            server._guard_parent(("pid", 1), StopAfter(4))
            self.assertEqual(len(looks), 4)
            server._guard_parent(None, StopAfter(4))  # no app pid: nothing to watch
            self.assertEqual(len(looks), 4)
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_PARENT_PID": ""}):
            before = threading.active_count()
            stop = server._start_parent_guard()
            self.assertEqual(threading.active_count(), before)
            self.assertFalse(stop.is_set())

    def test_the_engine_exits_with_0_when_the_parent_is_gone(self) -> None:
        class Exited(Exception):
            pass

        def fake_exit(code):
            raise Exited(code)

        async def no_sleep(_s):
            return None

        with mock.patch.object(server, "_open_parent", lambda: ("pid", 1)), \
                mock.patch.object(server, "_parent_alive", lambda p: False), \
                mock.patch.object(server.os, "_exit", fake_exit), mock.patch.object(server.asyncio, "sleep", no_sleep):
            with self.assertRaises(Exited) as caught:
                asyncio.run(server._watch_parent())
        self.assertEqual(caught.exception.args, (0,))


@unittest.skipIf(server is None, "server.py could not be imported")
class PeopleStartStageTests(unittest.TestCase):
    def test_start_stage_values(self) -> None:
        for raw, want in (("log", "log"), ("ENFORCE", "enforce"), (" enforce ", "enforce"), ("off", "off"), ("", "off"),
                          ("on", "off"), (None, "off")):
            with self.subTest(raw=raw):
                if raw is None:
                    with mock.patch.dict(os.environ, {}, clear=False):
                        os.environ.pop("JARVIS_IDENTITY_GATE", None)
                        self.assertEqual(server.identity_start_stage(), want)
                else:
                    self.assertEqual(server.identity_start_stage(raw), want)

    def test_start_stage_is_read_from_the_environment(self) -> None:
        with mock.patch.dict(os.environ, {"JARVIS_IDENTITY_GATE": "log"}):
            self.assertEqual(server.identity_start_stage(), "log")

    def test_apply_turns_a_gate_on_in_the_start_stage_and_leaves_it_off_otherwise(self) -> None:
        from jarvis_voice import identity_gate

        class Gate:
            on = False
            _enforce = False

            def set_enabled(self, on, mode):
                self.on, self._enforce = on, mode == "enforce"

        gate = Gate()
        with mock.patch.object(identity_gate, "GATE", gate), mock.patch.dict(os.environ, {"JARVIS_IDENTITY_GATE": "enforce"}):
            server._apply_identity_start_stage()
        self.assertEqual(server._identity_stage(gate), {"enabled": True, "mode": "enforce"})
        gate = Gate()
        with mock.patch.object(identity_gate, "GATE", gate), mock.patch.dict(os.environ, {"JARVIS_IDENTITY_GATE": "off"}):
            server._apply_identity_start_stage()
        self.assertEqual(server._identity_stage(gate), {"enabled": False, "mode": "log"})

    def test_identity_stage_prefers_the_gates_own_stage(self) -> None:
        class Gate:
            on = True

            def stage(self):
                return "enforce"

        class Broken:
            on = True
            _enforce = False

            def stage(self):
                raise RuntimeError

        class Off:
            on = False

            def stage(self):
                return "enforce"

        self.assertEqual(server._identity_stage(Gate()), {"enabled": True, "mode": "enforce"})
        self.assertEqual(server._identity_stage(Broken()), {"enabled": True, "mode": "log"})
        self.assertEqual(server._identity_stage(Off()), {"enabled": False, "mode": "log"})

    def test_takes_passes_only_accepted_keywords(self) -> None:
        extra = {"reason": "r", "who": "w"}

        def new(call_id, effect, mode, reason="", who=""):
            return None

        def old(call_id, effect, mode):
            return None

        def anything(*args, **kwargs):
            return None

        self.assertEqual(server._takes(new, extra), extra)
        self.assertEqual(server._takes(old, extra), {})
        self.assertEqual(server._takes(anything, extra), extra)
        self.assertEqual(server._takes(object(), extra), {})  # no signature: nothing extra


@unittest.skipIf(server is None, "server.py could not be imported")
class ConstantTests(unittest.TestCase):
    def test_limits_callers_rely_on(self) -> None:
        from jarvis_voice import pipeline

        self.assertEqual(server.MAX_CUE_CHARS, 4000)
        self.assertEqual(server.SPEAKER_SAMPLE_MAX_B64, 1_400_000)
        self.assertGreaterEqual(server._MAX_TURN_AUDIO_B64, (pipeline.MAX_BUFFERED_AUDIO_BYTES * 4) // 3)
        self.assertLess(server._MAX_TURN_AUDIO_B64, (pipeline.MAX_BUFFERED_AUDIO_BYTES * 4) // 3 + 64)

    def test_undo_key_is_not_left_in_the_environment(self) -> None:
        self.assertNotIn("JARVIS_VOICE_UNDO_KEY", os.environ)


if __name__ == "__main__":
    unittest.main()

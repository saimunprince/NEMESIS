"""Background jobs give way to the user's turn on a local (Ollama) brain (jarvis_voice/bg_gate.py).

Run from the repo root with the engine's venv:

    voice-runtime/venv/Scripts/python.exe -m unittest jarvis-voice.tests.test_bg_gate -v

No network: the Ollama URL is a closed local port, and a job that is allowed to start runs a
fake `_drive` (no Claude Code process).
"""

from __future__ import annotations

import asyncio
import os
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from jarvis_voice import bg_gate, soul, visual, world  # noqa: E402

LOCAL_URL = "http://127.0.0.1:9"  # never contacted: the gate decides before any request


def _local() -> SimpleNamespace:
    return SimpleNamespace(is_cloud=False, brain=SimpleNamespace(provider="ollama"))


def _cloud_key() -> SimpleNamespace:
    return SimpleNamespace(is_cloud=False, brain=SimpleNamespace(provider="anthropic"))


def _jarvis_cloud() -> SimpleNamespace:
    return SimpleNamespace(is_cloud=True, brain=SimpleNamespace(provider="ollama"))


class Clock:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t


class GateTestBase(unittest.TestCase):
    def setUp(self) -> None:
        self.clock = Clock()
        self.saved = bg_gate.GATE
        bg_gate.GATE = bg_gate.Gate(now=self.clock)
        self.env = mock.patch.dict(os.environ, {}, clear=False)
        self.env.start()
        os.environ.pop("JARVIS_LOCAL_BACKGROUND", None)

    def tearDown(self) -> None:
        self.env.stop()
        bg_gate.GATE = self.saved

    def idle(self) -> None:
        self.clock.t += bg_gate.IDLE_SECS + 1


class GateRulesTest(GateTestBase):
    def test_is_local_only_for_an_own_ollama_brain(self) -> None:
        self.assertTrue(bg_gate.is_local(_local()))
        self.assertFalse(bg_gate.is_local(_cloud_key()))
        self.assertFalse(bg_gate.is_local(_jarvis_cloud()))
        self.assertFalse(bg_gate.is_local(None))

    def test_cloud_brain_jobs_are_never_held(self) -> None:
        bg_gate.turn_started("agent")
        for kind in ("moment", "world", "visual"):
            self.assertEqual(bg_gate.refuse(kind, _cloud_key()), "")
            self.assertEqual(bg_gate.refuse(kind, _jarvis_cloud()), "")

    def test_turn_in_flight_holds_every_local_job_even_an_asked_one(self) -> None:
        self.idle()
        bg_gate.turn_started("agent")
        self.clock.t += 500
        self.assertEqual(bg_gate.refuse("moment", _local()), bg_gate.BUSY)
        self.assertEqual(bg_gate.refuse("world", _local()), bg_gate.BUSY)
        self.assertEqual(bg_gate.refuse("visual", _local(), asked=True), bg_gate.BUSY)
        bg_gate.turn_ended("agent")
        self.assertEqual(bg_gate.refuse("visual", _local(), asked=True), "")

    def test_unasked_jobs_wait_for_idle_after_start_and_after_a_turn(self) -> None:
        # Right after engine start: not idle yet.
        self.assertEqual(bg_gate.refuse("world", _local()), bg_gate.BUSY)
        self.idle()
        self.assertEqual(bg_gate.refuse("world", _local()), "")
        bg_gate.turn_started("agent")
        self.clock.t += 5
        bg_gate.turn_ended("agent")
        self.clock.t += 30
        self.assertEqual(bg_gate.refuse("moment", _local()), bg_gate.BUSY)
        self.idle()
        self.assertEqual(bg_gate.refuse("moment", _local()), "")

    def test_one_unasked_run_per_kind_per_gap(self) -> None:
        self.idle()
        bg_gate.job_started("moment", "s-1", _local(), _never)
        bg_gate.job_ended("moment", "s-1")
        self.clock.t += 60
        self.assertEqual(bg_gate.refuse("moment", _local()), bg_gate.OFF)
        self.assertEqual(bg_gate.refuse("world", _local()), "")  # another kind is not held by this one
        self.clock.t += bg_gate.MIN_GAP_SECS
        self.assertEqual(bg_gate.refuse("moment", _local()), "")

    def test_a_turn_whose_end_never_came_stops_counting(self) -> None:
        bg_gate.turn_started("agent")
        self.clock.t += bg_gate.TURN_MAX_SECS + 1
        self.assertFalse(bg_gate.GATE.in_flight())
        self.assertEqual(bg_gate.refuse("world", _local()), "")

    def test_two_owners_both_must_end(self) -> None:
        bg_gate.turn_started("new-voice")
        bg_gate.turn_started("work-desk")
        bg_gate.turn_ended("new-voice")
        self.assertTrue(bg_gate.GATE.in_flight())
        bg_gate.turn_ended("work-desk")
        self.assertFalse(bg_gate.GATE.in_flight())
        bg_gate.turn_ended("never-started")  # harmless

    def test_policy_off_and_on(self) -> None:
        self.idle()
        os.environ["JARVIS_LOCAL_BACKGROUND"] = "off"
        self.assertEqual(bg_gate.refuse("world", _local()), bg_gate.OFF)
        self.assertEqual(bg_gate.refuse("visual", _local(), asked=True), "")  # asked jobs follow only the turn rule
        os.environ["JARVIS_LOCAL_BACKGROUND"] = "on"
        self.clock.t = 1000.0  # not idle, but "on" only holds during a turn
        self.assertEqual(bg_gate.refuse("world", _local()), "")
        bg_gate.turn_started("agent")
        self.assertEqual(bg_gate.refuse("world", _local()), bg_gate.BUSY)
        os.environ["JARVIS_LOCAL_BACKGROUND"] = "weird"
        self.assertEqual(bg_gate.policy(), "idle")

    def test_skip_is_logged_in_one_clear_line(self) -> None:
        from loguru import logger

        lines: list[str] = []
        sink = logger.add(lambda message: lines.append(str(message)), level="INFO", format="{message}")
        try:
            bg_gate.turn_started("agent")
            bg_gate.refuse("moment", _local())
        finally:
            logger.remove(sink)
        skipped = [line for line in lines if "skipped" in line]
        self.assertEqual(len(skipped), 1)
        self.assertIn("Background soul moment skipped — local brain busy", skipped[0])


class GateCancelTest(GateTestBase):
    def test_user_turn_stops_running_local_jobs_only(self) -> None:
        stopped: list[str] = []

        async def scenario() -> int:
            async def stop_a() -> None:
                stopped.append("a")

            async def stop_b() -> None:
                stopped.append("b")

            bg_gate.job_started("world", "w-1", _local(), stop_a)
            bg_gate.job_started("moment", "s-1", _cloud_key(), stop_b)  # cloud: not tracked
            count = bg_gate.turn_started("agent")
            await asyncio.sleep(0)
            await asyncio.sleep(0)
            return count

        self.assertEqual(asyncio.run(scenario()), 1)
        self.assertEqual(stopped, ["a"])
        self.assertEqual(bg_gate.GATE.running(), [])

    def test_finished_job_is_not_stopped(self) -> None:
        stopped: list[str] = []

        async def scenario() -> None:
            async def stop() -> None:
                stopped.append("x")

            bg_gate.job_started("world", "w-1", _local(), stop)
            bg_gate.job_ended("world", "w-1")
            bg_gate.turn_started("agent")
            await asyncio.sleep(0)

        asyncio.run(scenario())
        self.assertEqual(stopped, [])


# ── The three engine jobs use the gate ───────────────────────────────────────


def _ollama_config() -> dict:
    return {
        "mode": "custom",
        "voice": "live",
        "keys": {},
        "brain": {"provider": "ollama", "model": "hunter-fast:latest", "url": LOCAL_URL},
    }


async def _fake_drive(*_args, **_kwargs) -> None:
    await asyncio.sleep(3600)


class EngineJobsTest(GateTestBase):
    def test_world_brief_refused_during_a_turn(self) -> None:
        bg_gate.turn_started("agent")
        out = asyncio.run(world.run({"run": "w-busy", "system": "sys", "prompt": "brief", "config": _ollama_config()}))
        self.assertEqual(out, {"ok": False, "code": bg_gate.BUSY})
        self.assertNotIn("w-busy", world._runs)

    def test_world_brief_runs_when_idle_and_is_stopped_by_the_next_turn(self) -> None:
        self.idle()

        async def scenario() -> tuple[dict, bool, str]:
            with mock.patch.object(world, "_drive", _fake_drive):
                out = await world.run({"run": "w-ok", "system": "sys", "prompt": "brief", "config": _ollama_config()})
                task = world._runs["w-ok"].task
                bg_gate.turn_started("agent")
                await asyncio.wait({task}, timeout=2)
                state = "cancelled" if task.cancelled() else "running"
                world._runs.pop("w-ok", None)
                return out, world._runs.get("w-ok") is None, state

        out, gone, state = asyncio.run(scenario())
        self.assertTrue(out["ok"])
        self.assertTrue(gone)
        self.assertEqual(state, "cancelled")

    def test_visual_page_refused_only_during_a_turn(self) -> None:
        bg_gate.turn_started("agent")
        payload = {"run": "v-busy", "kind": "page", "system": "sys", "prompt": "draw", "config": _ollama_config()}
        out = asyncio.run(visual.run(payload))
        self.assertEqual(out, {"ok": False, "code": bg_gate.BUSY})
        bg_gate.turn_ended("agent")

        async def scenario() -> dict:
            with mock.patch.object(visual, "_drive", _fake_drive):
                result = await visual.run({**payload, "run": "v-ok"})
                await visual.stop("v-ok")
                task = visual._runs.get("v-ok")
                if task is not None and task.task is not None:
                    await asyncio.wait({task.task}, timeout=2)
                visual._runs.pop("v-ok", None)
                return result

        # Not idle yet after the turn, but the user asked for the page: it starts.
        self.assertTrue(asyncio.run(scenario())["ok"])

    def test_soul_moment_refused_right_after_a_turn(self) -> None:
        settings = SimpleNamespace(is_cloud=False, brain=SimpleNamespace(provider="ollama", model="m"))
        request = ("moment", "sys", "now", [], settings, "C:/memory")
        with mock.patch.object(soul, "_request", return_value=request), mock.patch.object(soul, "route_missing", return_value=""):
            bg_gate.turn_started("agent")
            bg_gate.turn_ended("agent")
            out = asyncio.run(soul.think({"run": "s-busy"}))
        self.assertEqual(out, {"ok": False, "code": bg_gate.BUSY})
        self.assertNotIn("s-busy", soul._runs)


async def _never() -> None:
    return None


if __name__ == "__main__":
    unittest.main()

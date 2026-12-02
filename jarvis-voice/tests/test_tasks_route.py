"""Background tasks pick their brain with brain_ladder.route("background_task", ...):
the chosen rung is saved on the task, usage / health are recorded with kind background_task,
a failing brain falls over to the next configured one, and an unconfigured provider is never used.

Run from the repo root:
    voice-runtime/venv/Scripts/python.exe -m unittest discover -s jarvis-voice/tests -t jarvis-voice -p "test_tasks_route*.py"
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from jarvis_voice import brain_ladder, provider_health  # noqa: E402
from jarvis_voice.config import Brain, Keys  # noqa: E402
from jarvis_voice.provider_health import ProviderHealth  # noqa: E402
from jarvis_voice.tasks.runner import RoundResult, Route  # noqa: E402

from tests.test_tasks import Base  # noqa: E402

OLLAMA_URL = "http://192.168.10.249:11434"
HOME = "C:/fake-home"


def claude() -> Brain:
    return Brain(provider="anthropic", model="claude-sonnet-5", thinking="medium")


def local() -> Brain:
    return Brain(provider="ollama", model="qwen3:8b", url=OLLAMA_URL)


def settings(main, fallback=(), keys=None, cloud=False):
    return SimpleNamespace(brain=main, fallback=list(fallback), keys=keys or Keys(anthropic="sk-test"), is_cloud=cloud)


def fake_env(settings, brain, home):
    return {"CLAUDE_CONFIG_DIR": home, "WHO": f"{brain.provider}:{brain.model}"}


def main_route() -> Route:
    return Route(model="claude-sonnet-5", env={"CLAUDE_CONFIG_DIR": HOME, "ANTHROPIC_API_KEY": "sk-test"})


class TaskRouteTests(Base):
    def setUp(self) -> None:
        super().setUp()
        brain_ladder.reset()
        self.usage: list = []
        self.addCleanup(brain_ladder.reset)

    def make(self, s=None, health=None):
        runner = self.runner(brain_env=fake_env, usage_log=lambda *a, **k: self.usage.append((a, k)),
                             health=health if health is not None else ProviderHealth())
        if s is not None:
            runner.settings = s
        return runner

    # ── route list ──────────────────────────────────────────────────────────

    def test_no_settings_uses_main_route(self) -> None:
        runner = self.make()
        self.assertEqual(runner.routes(), [])  # nothing until the main brain hands its route
        runner.route = main_route()
        routes = runner.routes()
        self.assertEqual(len(routes), 1)
        self.assertIs(routes[0], runner.route)

    def test_user_choice_first_then_local_for_background_tasks(self) -> None:
        runner = self.make(settings(local(), [claude()]))
        runner.route = main_route()
        routes = runner.routes()
        self.assertEqual([r.label for r in routes], ["ollama:qwen3:8b", "anthropic:claude-sonnet-5"])
        self.assertEqual(routes[0].env["CLAUDE_CONFIG_DIR"], HOME)  # same SDK home as the main brain
        self.assertEqual(routes[0].env["WHO"], "ollama:qwen3:8b")
        self.assertEqual(routes[0].env["CLAUDE_CODE_MAX_RETRIES"], brain_ladder.FAST_FAIL_RETRIES)
        self.assertNotIn("CLAUDE_CODE_MAX_RETRIES", routes[-1].env)  # the last rung keeps its own retries
        self.assertEqual(routes[1].effort, "medium")

    def test_unconfigured_provider_never_routed(self) -> None:
        # OpenRouter is listed as a spare but has no key: never used. Gemini is not listed at all.
        spare = Brain(provider="openrouter", model="anthropic/claude-sonnet-5")
        s = settings(claude(), [spare, local()], keys=Keys(anthropic="sk-test", gemini="g-key"))
        runner = self.make(s)
        runner.route = main_route()
        providers = {brain_ladder.provider_of(r.label) for r in runner.routes()}
        self.assertEqual(providers, {"anthropic", "ollama"})

    def test_open_circuit_skipped(self) -> None:
        health = ProviderHealth()
        for _ in range(3):
            health.record("ollama", False, None, "unreachable")
        runner = self.make(settings(claude(), [local()]), health=health)
        runner.route = main_route()
        self.assertEqual([r.label for r in runner.routes()], ["anthropic:claude-sonnet-5"])

    def test_cloud_keeps_main_route(self) -> None:
        runner = self.make(settings(claude(), [local()], cloud=True))
        runner.route = main_route()
        routes = runner.routes()
        self.assertEqual(len(routes), 1)
        self.assertEqual(routes[0].env, runner.route.env)
        self.assertEqual(routes[0].label, "anthropic:claude-sonnet-5")

    def test_bad_rung_env_is_skipped(self) -> None:
        def env(settings, brain, home):
            if brain.provider == "ollama":
                raise RuntimeError("boom")
            return fake_env(settings, brain, home)

        runner = self.runner(brain_env=env, usage_log=lambda *a, **k: None, health=ProviderHealth())
        runner.settings = settings(claude(), [local()])
        runner.route = main_route()
        self.assertEqual([r.label for r in runner.routes()], ["anthropic:claude-sonnet-5"])

    # ── running a task ──────────────────────────────────────────────────────

    def test_task_records_brain_and_usage(self) -> None:
        def on_round(index, session):
            return RoundResult(text="done", session_id=session.spec.session_id, finished=True, result="answer",
                               reported=True, input_tokens=100, output_tokens=20, duration_ms=1500)

        self.factory.on_round = on_round

        async def go():
            runner = self.make(settings(local(), [claude()]))
            task = runner.start("tester", "find things")
            runner.set_route(main_route())
            await runner.wait_idle()
            return task["id"]

        task_id = self.run_async(go())
        task = self.store.load(task_id)
        self.assertEqual(task["status"], "done")
        self.assertEqual(task["brain"], "ollama:qwen3:8b")
        self.assertEqual(self.factory.specs[0].route.model, "qwen3:8b")
        self.assertEqual(len(self.usage), 1)
        args, kwargs = self.usage[0]
        self.assertEqual(args, ("ollama", "qwen3:8b"))
        self.assertEqual(kwargs["kind"], "background_task")
        self.assertTrue(kwargs["ok"])
        self.assertEqual((kwargs["input_tokens"], kwargs["output_tokens"]), (100, 20))
        self.assertIsNone(kwargs["cost_usd"])  # a local brain has no price
        self.assertEqual(provider_health.HEALTH.calls("ollama")[-1]["ok"], True)

    def test_failover_to_next_brain(self) -> None:
        def on_round(index, session):
            if session.spec.route.label.startswith("ollama"):
                return RoundResult(error="Connection error: ECONNREFUSED", session_id=session.spec.session_id, reported=True)
            return RoundResult(text="ok", session_id=session.spec.session_id, finished=True, result="answer", reported=True)

        self.factory.on_round = on_round

        async def go():
            runner = self.make(settings(local(), [claude()]))
            task = runner.start("tester", "find things")
            runner.set_route(main_route())
            await runner.wait_idle()
            return task["id"]

        task_id = self.run_async(go())
        task = self.store.load(task_id)
        self.assertEqual(task["status"], "done")
        self.assertEqual(task["attempts"], 1)  # same attempt, no retry wait
        self.assertEqual(task["brain"], "anthropic:claude-sonnet-5")
        self.assertEqual([s.route.label for s in self.factory.specs], ["ollama:qwen3:8b", "anthropic:claude-sonnet-5"])
        self.assertEqual(self.factory.prompts[0], self.factory.prompts[1].split("\n\n")[-1])  # same prompt again
        self.assertTrue(brain_ladder.cooling("ollama:qwen3:8b"))
        kinds = [e.get("kind") for e in self.store.transcript(task_id)]
        self.assertIn("failover", kinds)
        self.assertEqual([k["ok"] for _, k in self.usage], [False, True])
        # The failure is counted once in provider health (cool + observe do not double count).
        self.assertEqual(len([c for c in provider_health.HEALTH.calls("ollama") if not c["ok"]]), 1)

    def test_resting_rung_skipped_at_start(self) -> None:
        brain_ladder.cool("ollama:qwen3:8b", "quota")
        self.factory.on_round = lambda index, session: RoundResult(text="ok", finished=True, result="r", reported=True)

        async def go():
            runner = self.make(settings(claude(), [local()]))
            task = runner.start("tester", "g")
            runner.set_route(main_route())
            await runner.wait_idle()
            return task["id"]

        task_id = self.run_async(go())
        self.assertEqual(self.store.load(task_id)["brain"], "anthropic:claude-sonnet-5")

    def test_no_failover_after_tools_or_on_auth(self) -> None:
        for error, status, tools in (("Connection refused", None, ["WebSearch"]), ("invalid x-api-key", 401, [])):
            with self.subTest(error):
                brain_ladder.reset()
                self.factory.specs.clear()
                self.factory.on_round = lambda index, session, e=error, s=status, t=tools: RoundResult(
                    error=e, status=s, tools=list(t), session_id=session.spec.session_id, reported=True)

                async def go():
                    runner = self.make(settings(claude(), [local()]))
                    task = runner.start("tester", "g")
                    runner.set_route(main_route())
                    for _ in range(50):
                        await runner.wait_idle()
                        if self.factory.specs:
                            break
                    await runner.close_all()
                    return task["id"]

                task_id = self.run_async(go())
                mine = [spec for spec in self.factory.specs if spec.task_id == task_id]
                self.assertEqual(len(mine), 1)  # no second brain in the same attempt
                self.assertEqual(self.store.load(task_id)["status"], "queued")  # normal retry path

    def test_exhausted_ladder_requeues(self) -> None:
        self.factory.on_round = lambda index, session: RoundResult(error="529 overloaded", session_id=session.spec.session_id, reported=True)

        async def go():
            runner = self.make(settings(claude(), [local()]))
            task = runner.start("tester", "g")
            runner.set_route(main_route())
            await runner.wait_idle()
            await runner.close_all()
            return task["id"]

        task_id = self.run_async(go())
        self.assertEqual(len(self.factory.specs), 2)
        self.assertEqual(self.store.load(task_id)["status"], "queued")
        self.assertTrue(brain_ladder.cooling("anthropic:claude-sonnet-5"))


if __name__ == "__main__":
    unittest.main()

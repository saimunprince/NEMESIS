"""Review fixes for plan I4 (true usage figures) and I10 (routing).

I4: Claude Code's `total_cost_usd` is a running total of one client. A writer that keeps one client
for many turns (the interpreter, the conversation brain, a background task) must store each turn's
own share, or `totals()` adds the same money again and again.
I10: "local brain first" for a meeting summary is followed by the main brain when the local one
fails before writing anything; deep_research on a marked strong brain gets its normal retries and
hands over to the brain's own route when the strong one fails.

No model call, no network: the SDK client is the scripted fake of the test_cov2_* files.
"""

from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import claude_agent_sdk  # noqa: E402

from jarvis_voice import brain_ladder, interpreter, provider_health, research, usage, visual  # noqa: E402
from jarvis_voice.agent_app_tools import AppToolsMixin  # noqa: E402
from jarvis_voice.tasks import runner as task_runner  # noqa: E402

from tests import test_cov2_interpreter, test_cov2_visual  # noqa: E402
from tests import test_usage_i4  # noqa: E402
from tests.test_tasks import Base  # noqa: E402
from tests.test_usage_i4 import OLLAMA_URL, USED, UsageDir, claude, opus, settings  # noqa: E402

# The $ figures of eleven turns of one real session (engine log, "Agent: turn ended"): they only grow.
SESSION = (0.2391, 0.3805, 0.3805, 0.5477, 0.6411, 0.6760, 0.7082, 0.8577, 0.8875, 0.9177, 0.9867)


class CostMeterTests(unittest.TestCase):
    def test_a_running_total_becomes_the_cost_of_each_turn(self) -> None:
        meter, client = usage.CostMeter(), object()
        turns = [meter.step(total, client) for total in SESSION]
        self.assertEqual(turns[:3], [0.2391, 0.1414, 0.0])   # the third turn was an error: nothing spent
        self.assertAlmostEqual(sum(turns), SESSION[-1], places=6)   # not the 7.22 a plain sum of the totals gives

    def test_a_new_client_starts_from_zero(self) -> None:
        meter, first, second = usage.CostMeter(), object(), object()
        self.assertEqual([meter.step(0.10, first), meter.step(0.25, first)], [0.10, 0.15])
        self.assertEqual([meter.step(0.30, second), meter.step(0.31, second)], [0.30, 0.01])

    def test_a_total_that_went_down_is_a_fresh_conversation(self) -> None:
        meter, client = usage.CostMeter(), object()
        self.assertEqual([meter.step(0.50, client), meter.step(0.02, client), meter.step(0.05, client)], [0.50, 0.02, 0.03])

    def test_no_figure_stays_unknown_and_loses_nothing(self) -> None:
        meter, client = usage.CostMeter(), object()
        self.assertEqual(meter.step(0.10, client), 0.10)
        self.assertIsNone(meter.step(None, client))
        self.assertIsNone(meter.step("abc", client))
        self.assertEqual(meter.step(0.16, client), 0.06)
        meter.reset()
        self.assertEqual(meter.step(0.16, client), 0.16)


class InterpreterCostTests(UsageDir, unittest.IsolatedAsyncioTestCase):
    async def translate(self, lines: int, fail_at: int = 0) -> type:
        """`lines` lines at $0.01 each; every client reports its own running total."""
        self.use_usage_dir()
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)

        class Client(test_cov2_interpreter.FakeClient):
            made = []
            connect_error = None

            def __init__(self, options=None) -> None:
                super().__init__(options)
                self.total = 0.0

        def answer(prompt):
            client = Client.made[-1]
            client.total = round(client.total + 0.01, 6)
            failed = len(self.logged()) + 1 == fail_at
            return [test_cov2_interpreter.said("x"), test_cov2_interpreter.result(usage=USED, total_cost_usd=client.total, is_error=failed)]

        Client.answer = staticmethod(answer)
        with mock.patch.object(claude_agent_sdk, "ClaudeSDKClient", Client):
            translator = interpreter.SdkTranslator("claude-haiku-4-5", {}, tmp.name, provider="anthropic")
            for _ in range(lines):
                try:
                    await translator("Hello")
                except RuntimeError:
                    pass
            await translator.close()
        return Client

    async def test_ten_lines_on_one_client_cost_ten_cents_not_fifty_five(self) -> None:
        made = (await self.translate(10)).made
        self.assertEqual(len(made), 1)
        self.assertEqual([line["cost_usd"] for line in self.logged()], [0.01] * 10)
        self.assertAlmostEqual(usage.totals(1, root=self.usage_root)["cost_usd"], 0.10)

    async def test_a_new_process_after_a_failure_is_counted_from_zero(self) -> None:
        made = (await self.translate(6, fail_at=3)).made
        self.assertEqual(len(made), 2)   # the failed line dropped the process
        self.assertEqual([line["cost_usd"] for line in self.logged()], [0.01] * 6)

    async def test_another_provider_still_has_no_reported_cost(self) -> None:
        self.use_usage_dir()
        message = SimpleNamespace(usage=USED, total_cost_usd=0.5, is_error=False, duration_ms=1)
        line = usage.record_result("openrouter", "anthropic/claude-haiku-5.5", message, kind="translation", meter=usage.CostMeter(), client=object())
        self.assertIsNone(line["cost_usd"])


class AgentTurnCostTests(UsageDir, unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.use_usage_dir()
        brain_ladder.reset()
        self.addCleanup(brain_ladder.reset)

    async def test_each_turn_of_one_session_logs_its_own_cost(self) -> None:
        from jarvis_voice.agent import AgentBrain

        config = SimpleNamespace(ladder=[], rung=0, brain_label="anthropic:claude-haiku-5-5", model="claude-haiku-5-5", voice=True)
        brain = SimpleNamespace(_config=config, _client=object())
        for total in SESSION:
            message = SimpleNamespace(is_error=False, api_error_status=None, errors=[], duration_ms=900, usage=USED, total_cost_usd=total)
            await AgentBrain._record_brain_use(brain, message, False)
        self.assertEqual([line["cost_usd"] for line in self.logged()][:3], [0.2391, 0.1414, 0.0])
        self.assertAlmostEqual(usage.totals(1, root=self.usage_root)["cost_usd"], 0.9867, places=4)   # was about 7.22

        # A new Claude Code process (a fresh chat, another rung, a restart) counts from zero again.
        brain._client = object()
        message = SimpleNamespace(is_error=False, api_error_status=None, errors=[], duration_ms=900, usage=USED, total_cost_usd=0.05)
        await AgentBrain._record_brain_use(brain, message, False)
        self.assertEqual(self.logged()[-1]["cost_usd"], 0.05)

    async def test_an_aborted_turns_spend_is_in_the_next_line(self) -> None:
        from jarvis_voice.agent import AgentBrain

        config = SimpleNamespace(ladder=[], rung=0, brain_label="anthropic:claude-haiku-5-5", model="claude-haiku-5-5", voice=True)
        brain = SimpleNamespace(_config=config, _client=object())
        for total, aborted in ((0.10, False), (0.14, True), (0.20, False)):
            message = SimpleNamespace(is_error=False, api_error_status=None, errors=[], duration_ms=1, usage=USED, total_cost_usd=total)
            await AgentBrain._record_brain_use(brain, message, aborted)
        self.assertEqual([line["cost_usd"] for line in self.logged()], [0.10, 0.10])


class TaskRoundCostTests(unittest.IsolatedAsyncioTestCase):
    async def test_every_round_of_one_session_carries_its_own_cost(self) -> None:
        totals = iter((0.02, 0.05, 0.09))

        class Client:
            async def query(self, prompt) -> None:
                pass

            async def receive_response(self):
                yield test_cov2_interpreter.result(usage=USED, total_cost_usd=next(totals))

        session = task_runner.SdkSession(SimpleNamespace(session_id="s", resume=False))
        session._client = Client()
        costs = [(await session.run_round("go")).cost_usd for _ in range(3)]
        self.assertEqual(costs, [0.02, 0.03, 0.04])


class SummaryFallbackTests(UsageDir, test_cov2_visual.VisualCase):
    """Plan I10: "local brain first" must not turn a working summary into a failed one."""

    def setUp(self) -> None:
        super().setUp()
        provider_health.reset()
        self.addCleanup(provider_health.reset)
        self.use_usage_dir()

    def config(self, **extra) -> dict:
        base = test_cov2_visual.custom_config()
        base["fallback"] = [{"provider": "ollama", "model": "qwen3:8b", "url": OLLAMA_URL}]
        base["summary_local"] = True
        base.update(extra)
        return base

    def local_is_down(self) -> None:
        async def connect(client) -> None:
            if client.options.model == "qwen3:8b":
                raise RuntimeError("connection refused")
            client.connected = True

        self.Client.connect = connect

    def models(self) -> list[str]:
        return [client.options.model for client in self.Client.made]

    async def summary(self, *scripts: list, run: str = "v1", **config) -> dict:
        self.Client.scripts.extend(scripts)
        started = await visual.run(self.payload(run, kind="meeting", config=self.config(**config)))
        self.assertEqual(started, {"ok": True, "run": run})
        return await self.done(run)

    async def test_a_local_brain_that_is_not_running_is_followed_by_the_main_brain(self) -> None:
        self.local_is_down()
        done = await self.summary([test_cov2_visual.said("Summary."), test_cov2_visual.result(usage=USED)])
        self.assertEqual((done["status"], done["error"]), ("done", ""))
        self.assertEqual(self.models(), ["qwen3:8b", "claude-sonnet-5-5"])
        self.assertEqual([(line["provider"], line["kind"], line["ok"]) for line in self.logged()], [("anthropic", "summary", True)])
        self.assertEqual(len(self.of_kind("started", "v1")), 1)
        self.assertEqual("".join(e["text"] for e in self.of_kind("delta", "v1")), "Summary.")

    async def test_a_local_brain_that_answers_with_an_error_is_followed_too(self) -> None:
        failed = [test_cov2_visual.result(usage=USED, is_error=True, result="model not loaded")]
        done = await self.summary(failed, [test_cov2_visual.said("Summary."), test_cov2_visual.result(usage=USED)])
        self.assertEqual(done["status"], "done")
        self.assertEqual(self.models(), ["qwen3:8b", "claude-sonnet-5-5"])
        self.assertEqual([(line["provider"], line["ok"]) for line in self.logged()], [("ollama", False), ("anthropic", True)])
        self.assertEqual(len(self.of_kind("started", "v1")), 1)   # the app hears "started" once

    async def test_a_local_brain_that_fails_after_it_wrote_something_is_not_restarted(self) -> None:
        # The words are on screen already: a second brain would write a second summary under them.
        partial = [test_cov2_visual.said("Half a summ"), test_cov2_visual.result(usage=USED, is_error=True, result="stream cut")]
        done = await self.summary(partial)
        self.assertEqual(done["status"], "failed")
        self.assertEqual(self.models(), ["qwen3:8b"])

    async def test_local_only_mode_never_hands_the_transcript_to_a_cloud_brain(self) -> None:
        # Local-only mode already refuses a cloud main brain when the config is read; this is the
        # second lock, in the hand-over itself.
        from jarvis_voice.config import Brain

        cloud, local = Brain(provider="anthropic", model="claude-sonnet-5-5"), Brain(provider="ollama", model="qwen3:8b", url=OLLAMA_URL)
        self.assertFalse(visual._may_follow(SimpleNamespace(local_only=True), cloud))
        self.assertTrue(visual._may_follow(SimpleNamespace(local_only=True), local))
        self.assertTrue(visual._may_follow(SimpleNamespace(local_only=False), cloud))
        # With nobody allowed to follow, a failed local run stays failed and no second brain starts.
        self.local_is_down()
        with mock.patch.object(visual, "_may_follow", lambda settings, main: False):
            done = await self.summary()
        self.assertEqual(done["status"], "failed")
        self.assertEqual(self.models(), ["qwen3:8b"])

    async def test_a_working_local_brain_still_writes_it_alone(self) -> None:
        done = await self.summary([test_cov2_visual.said("Summary."), test_cov2_visual.result(usage=USED)])
        self.assertEqual(done["status"], "done")
        self.assertEqual(self.models(), ["qwen3:8b"])

    async def test_a_dead_local_brain_is_reported_to_provider_health(self) -> None:
        self.local_is_down()
        for index in range(provider_health.HEALTH._threshold):
            await self.summary([test_cov2_visual.said("Summary."), test_cov2_visual.result(usage=USED)], run=f"r{index}")
        self.assertFalse(provider_health.healthy("ollama"))
        # The circuit is open: route("summary") no longer puts the dead local brain first.
        self.Client.made.clear()
        done = await self.summary([test_cov2_visual.said("Summary."), test_cov2_visual.result(usage=USED)], run="after")
        self.assertEqual(done["status"], "done")
        self.assertEqual(self.models(), ["claude-sonnet-5-5"])


class StrongResearchTests(Base):
    """Plan I10: deep_research on a marked strong brain."""

    brain = test_usage_i4.ResearchRouteTests.brain
    with_runner = test_usage_i4.ResearchRouteTests.with_runner

    def asks(self, fail: set[str]):
        """research.sdk_ask replaced: records (model, prompt); the models in `fail` raise."""
        calls: list[tuple[str, str]] = []

        def fake_sdk_ask(model, env, *, thinking=None, provider=""):
            async def ask(prompt: str) -> str:
                calls.append((model, prompt))
                if model in fail:
                    raise RuntimeError("model error: overloaded")
                return f"{model} wrote"

            return ask

        patch = mock.patch.object(research, "sdk_ask", fake_sdk_ask)
        patch.start()
        self.addCleanup(patch.stop)
        return calls

    def test_the_strong_route_has_no_fast_fail_mark(self) -> None:
        self.with_runner(settings(claude(), [opus()], strong="openrouter"))
        runner = task_runner.get_runner()
        self.assertEqual(runner.routes("research")[0].env.get("CLAUDE_CODE_MAX_RETRIES"), brain_ladder.FAST_FAIL_RETRIES)
        model, env, _thinking, _provider = AppToolsMixin._research_route(self.brain())
        self.assertEqual(model, "anthropic/claude-opus-5.5")
        self.assertNotIn("CLAUDE_CODE_MAX_RETRIES", env)
        # The runner's own route object is not changed (tasks still fail fast to their next brain).
        self.assertEqual(runner.routes("research")[0].env.get("CLAUDE_CODE_MAX_RETRIES"), brain_ladder.FAST_FAIL_RETRIES)


class StrongResearchAskTests(Base, unittest.IsolatedAsyncioTestCase):
    with_runner = test_usage_i4.ResearchRouteTests.with_runner
    asks = StrongResearchTests.asks

    def brain(self, **config_fields):
        brain = test_usage_i4.ResearchRouteTests.brain(self, **config_fields)
        brain._research_route = lambda: AppToolsMixin._research_route(brain)
        return brain

    async def test_a_strong_brain_that_fails_is_followed_by_the_brains_own_route(self) -> None:
        self.with_runner(settings(claude(), [opus()], strong="openrouter"))
        calls = self.asks(fail={"anthropic/claude-opus-5.5"})
        ask = AppToolsMixin._research_ask(self.brain())
        self.assertEqual(await ask("plan"), "claude-haiku-5-5 wrote")
        self.assertEqual(await ask("draft"), "claude-haiku-5-5 wrote")
        # One try on the strong brain, then the rest of this research stays on the brain's own route.
        self.assertEqual(calls, [("anthropic/claude-opus-5.5", "plan"), ("claude-haiku-5-5", "plan"), ("claude-haiku-5-5", "draft")])

    async def test_a_working_strong_brain_writes_everything(self) -> None:
        self.with_runner(settings(claude(), [opus()], strong="openrouter"))
        calls = self.asks(fail=set())
        ask = AppToolsMixin._research_ask(self.brain())
        self.assertEqual([await ask("plan"), await ask("draft")], ["anthropic/claude-opus-5.5 wrote"] * 2)
        self.assertEqual([model for model, _prompt in calls], ["anthropic/claude-opus-5.5"] * 2)

    async def test_nothing_marked_is_one_route_and_its_failure_is_the_failure(self) -> None:
        self.with_runner(settings(claude(), [opus()]))
        calls = self.asks(fail={"claude-haiku-5-5"})
        ask = AppToolsMixin._research_ask(self.brain())
        with self.assertRaises(RuntimeError):
            await ask("plan")
        self.assertEqual(calls, [("claude-haiku-5-5", "plan")])


class DocTests(unittest.TestCase):
    def test_the_docstring_names_the_runs_that_leave_no_line(self) -> None:
        text = " ".join((usage.__doc__ or "").split())
        self.assertIn("cancelled, stopped by the user or times out", text)
        self.assertIn("RUNNING total", text)


if __name__ == "__main__":
    unittest.main()

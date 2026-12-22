"""Plan I13: a token and cost limit per background task (tasks/runner.py), with fakes, no network.

Off by default (settings.toml [agent] task_token_limit / task_cost_limit_usd = 0). With a limit the
task counts the tokens and cost its rounds report (the plan I4 figures); on reaching the limit it
pauses with its checkpoint kept, the user is told why, and each resume allows the same amount again.
An unknown cost (local or unpriced brain) counts tokens only and is never turned into a cost.

Run from the repo root:
    node tools/run-py-tests.js voice -p "test_tasks_spend_limit*.py"
"""

from __future__ import annotations

import asyncio
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from jarvis_voice import brain_ladder, config  # noqa: E402
from jarvis_voice.task_voice import TaskVoice, cue_text  # noqa: E402
from jarvis_voice.tasks import runner as runner_mod  # noqa: E402
from jarvis_voice.tasks.runner import RoundResult, Route, describe  # noqa: E402
from jarvis_voice.tasks.store import summary  # noqa: E402

from tests.test_tasks import Base, agent_def  # noqa: E402


def limits(tokens: int = 0, cost: float = 0.0) -> SimpleNamespace:
    return SimpleNamespace(agent_limits=SimpleNamespace(task_token_limit=tokens, task_cost_limit_usd=cost))


def used(input_tokens=300, output_tokens=100, cache_read_tokens=200, cost_usd=None, finished=False):
    """A round that reported its usage (600 tokens by default)."""

    def on_round(index, session):
        return RoundResult(text=f"progress {index}", session_id=session.spec.session_id, reported=True,
                           input_tokens=input_tokens, output_tokens=output_tokens, cache_read_tokens=cache_read_tokens,
                           cost_usd=cost_usd, finished=finished, result="final" if finished else "")

    return on_round


class SpendLimitTests(Base):
    def setUp(self) -> None:
        super().setUp()
        self.agents = {"tester": agent_def(rounds=10)}
        self.usage: list = []
        brain_ladder.reset()
        self.addCleanup(brain_ladder.reset)

    def make(self, settings=None):
        runner = self.runner(usage_log=lambda *a, **k: self.usage.append((a, k)))
        runner.settings = settings
        return runner

    def run_task(self, settings, route: Route, on_round, goal="long research"):
        self.factory.on_round = on_round

        async def go():
            runner = self.make(settings)
            runner.set_route(route)
            task = runner.start("tester", goal)
            await runner.wait_idle()
            return runner, task["id"]

        return self.run_async(go())

    # ── off by default ──────────────────────────────────────────────────────

    def test_settings_file_loads_and_both_limits_are_off(self) -> None:
        limits_now = config._file_settings().agent_limits
        self.assertEqual((limits_now.task_token_limit, limits_now.task_cost_limit_usd), (0, 0.0))
        self.assertEqual((config.AgentLimits().task_token_limit, config.AgentLimits().task_cost_limit_usd), (0, 0.0))

    def test_no_limit_nothing_changes(self) -> None:
        for settings in (None, limits(0, 0.0)):
            with self.subTest(settings=settings):
                _runner, task_id = self.run_task(settings, Route("m", {}, label="anthropic:m"), used(cost_usd=5.0))
                task = self.store.load(task_id)
                self.assertEqual((task["status"], task["stop_reason"]), ("stopped", "budget_rounds"))
                self.assertEqual(task["budget"], {"minutes": 10, "rounds": 10})
                self.assertNotIn("spent", task)
                self.assertNotIn("tokens", describe(task))

    # ── token limit ─────────────────────────────────────────────────────────

    def test_token_limit_pauses_with_checkpoint_and_resume_allows_the_same_again(self) -> None:
        runner, task_id = self.run_task(limits(tokens=1000), Route("qwen3:8b", {}, label="ollama:qwen3:8b"), used())
        task = self.store.load(task_id)
        self.assertEqual(task["budget"]["tokens"], 1000)
        self.assertEqual((task["status"], task["stop_reason"]), ("paused", "budget_tokens"))
        self.assertEqual(task["rounds_done"], 2)                      # 600, then 1200 >= 1000
        self.assertEqual(task["spent"]["tokens"], 1200)               # fresh + cache reads + output
        self.assertIsNone(task["spent"]["cost_usd"])                  # local brain: no cost made up
        self.assertEqual(task["spent"]["unpriced_rounds"], 2)
        self.assertTrue(task["session_id"])                           # checkpoint kept
        self.assertEqual(len(self.store.transcript(task_id)), 2)
        self.assertIn("last round", self.factory.prompts[1])          # one more round like the last reaches it
        self.assertNotIn("last round", self.factory.prompts[0])
        self.assertEqual(summary(task)["reason"], "budget_tokens")
        text = describe(task, full=True)
        self.assertIn("paused because it reached its token limit", text)
        self.assertIn("used 1200 tokens of 1000", text)
        self.assertIn("cost not known", "; ".join([runner_mod.spend_text({**task, "budget": {**task["budget"], "cost_usd": 1.0}})]))

        self.factory.saved_ids.add(task["session_id"])               # the SDK session is still on disk

        async def resume():
            reply = runner.resume(task_id)
            await runner.wait_idle()
            return reply

        reply = self.run_async(resume())
        self.assertIn("2200 tokens", reply)                          # 1200 spent at the pause + 1000 again
        task = self.store.load(task_id)
        self.assertEqual(task["limit_resumes"], 1)
        self.assertEqual(task["limit_floor_tokens"], 1200)
        self.assertEqual((task["status"], task["stop_reason"]), ("paused", "budget_tokens"))
        self.assertEqual((task["rounds_done"], task["spent"]["tokens"]), (4, 2400))
        self.assertIn("The task was paused and is now resumed", self.factory.prompts[2])

    def test_a_user_pause_after_a_limit_resume_is_not_counted_again(self) -> None:
        task = self.store.create("tester", "g", 10, 10, tokens=500)
        self.store.update(task["id"], status="running")
        self.store.update(task["id"], status="paused", stop_reason="budget_tokens", spent={"tokens": 600})
        runner = self.make()
        runner.resume(task["id"])
        self.assertEqual(self.store.load(task["id"])["limit_resumes"], 1)
        self.assertEqual(self.store.load(task["id"])["stop_reason"], "")
        runner.pause(task["id"])
        self.assertIn("resumed.", runner.resume(task["id"]))
        self.assertEqual(self.store.load(task["id"])["limit_resumes"], 1)

    def test_a_round_larger_than_the_limit_still_runs_one_more_allowance_after_resume(self) -> None:
        # The limit is checked between rounds, so one round (e.g. many turns re-reading cached context)
        # can go far past it. Resuming must allow what was spent at the pause plus the same amount again,
        # not budget x resumes (which a big round has already passed, so nothing would run).
        cases = (
            ("tokens", limits(tokens=1000), Route("q", {}, label="ollama:q"),
             used(input_tokens=500, cache_read_tokens=1800, output_tokens=200), "budget_tokens", "3500 tokens"),
            ("cost", limits(cost=1.0), Route("m", {}, label="anthropic:m"),
             used(cost_usd=2.5), "budget_cost", "$3.50"),
        )
        for name, settings, route, on_round, reason, allowance in cases:
            with self.subTest(name):
                runner, task_id = self.run_task(settings, route, on_round)
                task = self.store.load(task_id)
                self.assertEqual((task["status"], task["stop_reason"], task["rounds_done"]), ("paused", reason, 1))
                self.factory.saved_ids.add(task["session_id"])

                async def resume():
                    reply = runner.resume(task_id)
                    await runner.wait_idle()
                    return reply

                reply = self.run_async(resume())
                self.assertIn(f"may now use up to {allowance} in all", reply)
                task = self.store.load(task_id)
                self.assertEqual(task["rounds_done"], 2)              # one more round really ran
                self.assertEqual((task["status"], task["stop_reason"]), ("paused", reason))
                if name == "tokens":
                    self.assertEqual(task["spent"]["tokens"], 5000)
                    self.assertIn("used 5000 tokens of 3500", describe(task))
                else:
                    self.assertAlmostEqual(task["spent"]["cost_usd"], 5.0)

    def test_a_finished_task_is_done_not_paused(self) -> None:
        _runner, task_id = self.run_task(limits(tokens=100), Route("m", {}, label="ollama:m"), used(finished=True))
        task = self.store.load(task_id)
        self.assertEqual((task["status"], task["result"]), ("done", "final"))

    # ── cost limit ──────────────────────────────────────────────────────────

    def test_cost_limit_uses_the_reported_cost(self) -> None:
        _runner, task_id = self.run_task(limits(cost=0.05), Route("claude-x", {}, label="anthropic:claude-x"), used(cost_usd=0.02))
        task = self.store.load(task_id)
        self.assertEqual((task["status"], task["stop_reason"]), ("paused", "budget_cost"))
        self.assertEqual(task["rounds_done"], 3)                      # 0.02, 0.04, 0.06 >= 0.05
        self.assertAlmostEqual(task["spent"]["cost_usd"], 0.06)
        self.assertFalse(task["spent"]["estimated"])
        self.assertIn("paused because it reached its cost limit", describe(task))
        self.assertEqual(self.usage[0][1]["kind"], "background_task")  # the I4 log is still written

    def test_unknown_cost_never_triggers_the_cost_limit(self) -> None:
        # A local brain: Claude Code's figure (here 9.99) is Claude's price list and means nothing for it.
        _runner, task_id = self.run_task(limits(cost=0.01), Route("qwen3:8b", {}, label="ollama:qwen3:8b"), used(cost_usd=9.99))
        task = self.store.load(task_id)
        self.assertEqual((task["status"], task["stop_reason"]), ("stopped", "budget_rounds"))
        self.assertIsNone(task["spent"]["cost_usd"])
        self.assertEqual(task["spent"]["tokens"], 6000)
        self.assertIn("cost limit cannot apply", describe(task))

    def test_list_price_estimate_counts_and_says_so(self) -> None:
        route = Route("gemini-3-flash-preview", {}, label="gemini:gemini-3-flash-preview")
        _runner, task_id = self.run_task(limits(cost=0.0005), route, used(input_tokens=100, output_tokens=100, cache_read_tokens=0))
        task = self.store.load(task_id)
        self.assertEqual((task["status"], task["stop_reason"]), ("paused", "budget_cost"))
        self.assertTrue(task["spent"]["estimated"])
        self.assertIn("estimated from list prices", describe(task))

    def test_rounds_with_no_token_count_are_said(self) -> None:
        def on_round(index, session):
            return RoundResult(text="x", session_id=session.spec.session_id)  # no ResultMessage

        _runner, task_id = self.run_task(limits(tokens=10), Route("m", {}), on_round)
        task = self.store.load(task_id)
        self.assertEqual(task["stop_reason"], "budget_rounds")
        self.assertEqual(task["spent"]["uncounted_rounds"], 10)
        self.assertIn("10 round(s) reported no token count", describe(task))


class LimitVoiceTests(unittest.TestCase):
    def test_a_limit_pause_is_said_and_a_user_pause_is_not(self) -> None:
        said: list[str] = []

        async def cue(text):
            said.append(text)
            return True

        async def scenario():
            voice = TaskVoice(cue=cue, live=lambda: True, sleep=lambda _s: asyncio.sleep(0))
            voice.note("running", {"id": "t1", "goal": "Compare laptops", "status": "paused", "reason": ""})
            self.assertIsNone(voice._drainer)
            voice.note("running", {"id": "t2", "goal": "Compare laptops", "status": "paused", "reason": "budget_tokens"})
            await voice._drainer

        asyncio.run(scenario())
        self.assertEqual(len(said), 1)
        self.assertIn('"Compare laptops" was paused because it reached its token limit', said[0])
        self.assertIn("cost limit", cue_text({"goal": "g", "status": "paused", "reason": "budget_cost"}))


if __name__ == "__main__":
    unittest.main()

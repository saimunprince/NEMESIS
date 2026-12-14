"""agent.py: a brain that has to be replaced while the conversation goes on. A small local model's
notebook that fills up (lean mode), a process that would not stop and would not restart, and a
fallback brain that starts but does not take the line.

The brain is real; every "process" is a fake SDK client (tests/test_cov2_agent_start.py), so
nothing is started and no model is called.
"""

from __future__ import annotations

import asyncio
import unittest
from unittest import mock

try:
    from tests.test_cov2_agent_start import WAIT_SECS, BrainCase, agent, message_start, reply, result, text_delta, message_end
except ImportError:  # run from inside tests/
    from test_cov2_agent_start import WAIT_SECS, BrainCase, agent, message_start, reply, result, text_delta, message_end  # type: ignore[no-redef]

if agent is not None:
    from claude_agent_sdk import TaskStartedMessage

    from jarvis_voice import brain_ladder, hostos, lean
    from jarvis_voice.agent import base_env, key_env


class LeanNotebook(BrainCase):
    """Lean mode keeps its own record of the talk and starts a fresh notebook when the window fills."""

    def plan(self, **overrides):
        values = dict(context=8192, source="test", budget=6144, base_prompt="THE SHORT SETUP", prompt="THE SHORT SETUP",
                      fixed_tokens=4800, history_budget=800)
        values.update(overrides)
        return lean.LeanPlan(**values)

    async def full_turn(self, brain, line: str, answer: str, used: int) -> None:
        await brain.say(line)
        await self.feed(message_start({"input_tokens": used}), text_delta(answer), message_end(), result())

    async def rotated(self, brain) -> None:
        await asyncio.wait_for(brain.wait_ready(), WAIT_SECS)
        await self.until(lambda: brain._rotating is None, "the fresh notebook")

    async def test_they_are_told_once_that_the_short_setup_is_on(self) -> None:
        brain = await self.started(lean=self.plan(), builtin_tools=[])
        await brain.say("hello")
        self.assertEqual(self.of("thinking"), [{"text": lean.NOTICE["en"]}])
        await self.feed(reply("Hello."), result())
        await brain.say("and again")
        self.assertEqual(len(self.of("thinking")), 1)

    async def test_the_notice_follows_their_language(self) -> None:
        brain = await self.started(lean=self.plan(), builtin_tools=[])
        await brain.say("ami ekhon kichu bolbo")
        self.assertEqual(self.of("thinking"), [{"text": lean.NOTICE["bn"]}])
        english_only = await self.started(lean=self.plan(), builtin_tools=[], language="en")
        self.events.clear()
        await english_only.say("ami ekhon kichu bolbo")
        self.assertEqual(self.of("thinking"), [{"text": lean.NOTICE["en"]}])

    async def test_the_work_desk_gets_no_notice(self) -> None:
        brain = await self.started(lean=self.plan(kind="work"), builtin_tools=[], voice=False)
        await brain.say("list my notes")
        self.assertEqual(self.of("thinking"), [])

    async def test_a_full_notebook_is_replaced_by_a_fresh_one_that_carries_the_latest_lines(self) -> None:
        plan = self.plan()
        brain = await self.started(lean=plan, builtin_tools=[])
        first = self.client
        await self.full_turn(brain, "My sister is called Mira.", "Noted, Mira it is.", used=plan.rotate_at - 500)
        self.assertEqual(len(self.sdk.clients), 1)  # still room
        await self.full_turn(brain, "She lives in Sylhet.", "Sylhet, got it.", used=plan.rotate_at + 1)
        await self.rotated(brain)
        self.assertEqual(len(self.sdk.clients), 2)
        self.assertTrue(first.disconnected)
        prompt = self.client.options.system_prompt["prompt"]
        self.assertTrue(prompt.startswith("THE SHORT SETUP"))
        for line in ("My sister is called Mira.", "Noted, Mira it is.", "She lives in Sylhet.", "Sylhet, got it."):
            self.assertIn(line, prompt)
        self.assertLess(prompt.index("My sister is called Mira."), prompt.index("Sylhet, got it."))  # oldest first
        self.assertEqual(self.of("error"), [])
        # Their next line goes to the fresh notebook, and the ring starts from nothing.
        await brain.say("Where does she live?")
        self.assertEqual(self.client.queries, ["Where does she live?"])
        self.assertEqual(first.queries, ["My sister is called Mira.", "She lives in Sylhet."])

    async def test_a_line_said_while_the_notebook_is_being_replaced_waits_for_it(self) -> None:
        plan = self.plan()
        brain = await self.started(lean=plan, builtin_tools=[])
        first = self.client
        self.sdk.connect_gate = asyncio.Event()  # the fresh process is slow to start
        await self.full_turn(brain, "She lives in Sylhet.", "Sylhet, got it.", used=plan.rotate_at + 1)
        saying = asyncio.create_task(brain.say("Where does she live?"))
        await self.until(lambda: len(self.sdk.clients) == 2, "the fresh process to begin starting")
        self.assertFalse(saying.done())
        self.assertEqual(first.queries, ["She lives in Sylhet."])  # not sent to the notebook that is going away
        self.sdk.connect_gate.set()
        await asyncio.wait_for(saying, WAIT_SECS)
        self.assertEqual(self.client.queries, ["Where does she live?"])

    async def test_a_running_background_job_keeps_the_notebook(self) -> None:
        plan = self.plan()
        brain = await self.started(lean=plan, builtin_tools=[])
        await brain.say("download the big file")
        await self.feed(message_start({"input_tokens": plan.rotate_at + 1}), text_delta("Downloading it in the background. "))
        answer = await self.hook(brain, hostos.SHELL_TOOL, {"command": "winget install Git.Git"}, "t1")
        self.assertIs(answer["updatedInput"]["run_in_background"], True)
        started = TaskStartedMessage(subtype="task_started", data={}, task_id="j1", description="A long download", uuid="u", session_id="s", tool_use_id="t1")
        await self.feed(started, message_end("tool_use"), result())
        self.assertEqual(brain.jobs, ["A long download"])  # a fresh process would drop it
        self.assertIsNone(brain._rotating)
        self.assertEqual(len(self.sdk.clients), 1)
        await asyncio.wait_for(brain.wait_ready(), WAIT_SECS)

    async def test_a_fresh_notebook_that_does_not_start_is_reported_and_the_next_line_tries_again(self) -> None:
        plan = self.plan()
        brain = await self.started(lean=plan, builtin_tools=[])
        self.sdk.connect_errors = [RuntimeError("the CLI would not spawn")]
        await self.full_turn(brain, "She lives in Sylhet.", "Sylhet, got it.", used=plan.rotate_at + 1)
        await self.rotated(brain)
        errors = self.of("error")
        self.assertEqual(len(errors), 1)
        self.assertIs(errors[0]["fatal"], True)
        self.assertTrue(errors[0]["detail"].startswith("agent_start_failed: RuntimeError"))
        await brain.say("Where does she live?")
        self.assertEqual(len(self.sdk.clients), 3)
        self.assertEqual(self.client.queries, ["Where does she live?"])
        self.assertIn("She lives in Sylhet.", self.client.options.system_prompt["prompt"])

    async def test_stop_during_the_swap_leaves_no_process_behind(self) -> None:
        plan = self.plan()
        brain = await self.started(lean=plan, builtin_tools=[])
        self.sdk.connect_gate = asyncio.Event()
        await self.full_turn(brain, "She lives in Sylhet.", "Sylhet, got it.", used=plan.rotate_at + 1)
        await self.until(lambda: len(self.sdk.clients) == 2, "the fresh process to begin starting")
        await brain.stop()
        self.sdk.connect_gate.set()
        await self.rotated(brain)
        self.assertTrue(all(client.disconnected for client in self.sdk.clients))
        self.assertIsNone(brain._client)

    async def test_an_ordinary_brain_never_swaps_its_notebook(self) -> None:
        brain = await self.started()
        await brain.say("hello")
        await self.feed(message_start({"input_tokens": 900_000}), text_delta("Hello."), message_end(), result())
        self.assertIsNone(brain._rotating)
        self.assertEqual(len(self.sdk.clients), 1)


class StuckProcess(BrainCase):
    """The brain sent nothing, was told to stop and did not: its process is replaced."""

    async def given_up(self, brain) -> None:
        with mock.patch.object(agent, "NO_OUTPUT_SECS", 0.05), mock.patch.object(agent, "GIVE_UP_WAIT_SECS", 0.1):
            await brain.say("hello")
            await self.until(lambda: self.of("turn_end"), "the turn to be given up")
            await asyncio.wait_for(brain.wait_ready(), WAIT_SECS)

    async def test_a_restart_that_fails_is_reported_and_the_next_line_starts_a_brain_again(self) -> None:
        brain = await self.started()
        first = self.client
        self.sdk.connect_errors = [RuntimeError("the CLI would not spawn")]
        await self.given_up(brain)
        await self.until(lambda: len(self.of("error")) == 2, "the failed restart to be reported")
        kinds = [(error.get("kind"), error.get("fatal")) for error in self.of("error")]
        self.assertEqual(kinds[0], ("brain_no_answer", None))
        self.assertIs(kinds[1][1], True)
        self.assertTrue(self.of("error")[1]["detail"].startswith("agent_restart_failed: RuntimeError"))
        self.assertTrue(first.disconnected)
        self.assertEqual(first.interrupts, 1)
        self.assertFalse(brain.working)
        self.assertEqual([t["aborted"] for t in self.of("turn_end")], [False])  # a failure, not their stop
        await brain.say("are you there?")
        self.assertEqual(self.client.queries, ["are you there?"])
        self.assertIsNot(self.client, first)

    async def test_stop_during_the_restart_starts_nothing_new(self) -> None:
        brain = await self.started()
        self.sdk.connect_gate = asyncio.Event()
        with mock.patch.object(agent, "NO_OUTPUT_SECS", 0.05), mock.patch.object(agent, "GIVE_UP_WAIT_SECS", 0.1):
            await brain.say("hello")
            await self.until(lambda: len(self.sdk.clients) == 2, "the replacement to begin starting")
        await brain.stop()
        self.sdk.connect_gate.set()
        await self.until(lambda: self.sdk.clients[1].disconnected, "the replacement to be closed again")
        self.assertIsNone(brain._client)
        await asyncio.wait_for(brain.wait_ready(), WAIT_SECS)


class FallbackThatDoesNotTakeTheLine(BrainCase):
    def ladder_brain(self):
        env = {**base_env(self.home), **key_env("sk-test")}
        ladder = [brain_ladder.Rung(f"anthropic:{model}", model, dict(env)) for model in ("main-model", "spare-model")]
        return self.brain(model="main-model", ladder=ladder, rung=0, builtin_tools=[])

    async def test_the_first_brains_error_is_shown_not_swallowed(self) -> None:
        brain = self.ladder_brain()
        await brain.start()
        made = self.sdk.__call__

        def spare_is_deaf(options=None):
            client = made(options)
            client.query_error = RuntimeError("pipe closed")
            return client

        await brain.say("hello")
        with mock.patch.object(agent, "ClaudeSDKClient", spare_is_deaf):
            await self.feed(result(is_error=True, errors=["429 rate limit"], api_error_status=429), client=self.sdk.clients[0])
        self.assertEqual(self.client.options.model, "spare-model")
        self.assertEqual(self.client.queries, [])
        errors = self.of("error")
        self.assertEqual(len(errors), 1)
        self.assertIn("429 rate limit", errors[0]["detail"])
        self.assertEqual(len(self.of("turn_end")), 1)
        self.assertFalse(brain.working)
        self.assertTrue(brain_ladder.cooling("anthropic:main-model"))


if __name__ == "__main__":
    unittest.main()

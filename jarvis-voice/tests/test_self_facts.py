"""Tests for the two facts the engine sends for the app's decision records and reflections
(docs/SELF_AWARENESS_PLAN.md SW-06 / SW-07): `self_state.fact` (a fallback that was taken) and
`self_state.run_facts` (a turn's completion checks, failure kinds and held claims, sent with the
"run" event). Both are sent only while the self-awareness switch is on; off, nothing changes.

Run from the repo root:
    node tools/run-py-tests.js voice -p "test_self_facts*.py"
"""

from __future__ import annotations

import asyncio
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from jarvis_voice import brain_ladder, self_state  # noqa: E402
from jarvis_voice.agent_labels import _Run  # noqa: E402
from jarvis_voice.agent_runs import RunsMixin  # noqa: E402
from jarvis_voice.provider_health import ProviderHealth  # noqa: E402
from jarvis_voice.tasks.runner import RoundResult  # noqa: E402

from tests.test_tasks import Base  # noqa: E402
from tests.test_tasks_route import claude, fake_env, local, main_route, settings  # noqa: E402

KEY = "sk-ant-" + "a1B2" * 10
RUN_KEYS = ["mode", "trigger", "status", "error_kind", "steps", "tool_calls", "tool_errors", "held", "refused", "duration_ms", "tools",
            "attempts"]   # round 4 (R3-AI-7): one row per execution attempt, names and numbers only


class _Emits:
    def __init__(self) -> None:
        self.events: list[dict] = []

    def __call__(self, event: str, **fields: object) -> None:
        self.events.append({"event": event, **fields})


class _Switch(unittest.TestCase):
    def setUp(self) -> None:
        self_state.set_active(False)
        self.addCleanup(self_state.set_active, False)
        self.emits = _Emits()
        patcher = mock.patch.object(self_state.host, "emit", self.emits)
        patcher.start()
        self.addCleanup(patcher.stop)


class FactTests(_Switch):
    def test_off_sends_nothing(self) -> None:
        self.assertFalse(self_state.fact("fallback", where="turn", failed="a", using="b", reason="server"))
        self.assertEqual(self.emits.events, [])

    def test_on_sends_one_small_event(self) -> None:
        self_state.set_active(True)
        self.assertTrue(self_state.fact("fallback", where="task", task="t-0000abcd", failed="ollama:qwen3:8b", using="anthropic:claude-sonnet-5", reason="unreachable"))
        self.assertEqual(self.emits.events, [{
            "event": "self_fact", "kind": "fallback", "where": "task", "task": "t-0000abcd",
            "failed": "ollama:qwen3:8b", "using": "anthropic:claude-sonnet-5", "reason": "unreachable",
        }])

    def test_only_known_kinds_and_short_plain_text(self) -> None:
        self_state.set_active(True)
        self.assertFalse(self_state.fact("anything_else", note="x"))
        self.assertFalse(self_state.fact("", note="x"))
        self.assertEqual(self.emits.events, [])
        self.assertTrue(self_state.fact("fallback", where="turn", failed="a\n b" + "x" * 500, using="b", reason=None, task="", event="run", kind="spoofed"))
        sent = self.emits.events[0]
        self.assertEqual(sent["event"], "self_fact")       # a field cannot rename the event
        self.assertEqual(sent["kind"], "fallback")         # ... or the kind
        self.assertEqual(len(sent["failed"]), 120)
        self.assertNotIn("\n", sent["failed"])
        self.assertNotIn("reason", sent)                   # nothing was given: nothing is sent, not ""
        self.assertNotIn("task", sent)

    def test_a_broken_pipe_never_raises(self) -> None:
        self_state.set_active(True)
        with mock.patch.object(self_state.host, "emit", side_effect=OSError("pipe")):
            self.assertFalse(self_state.fact("fallback", where="turn", failed="a", using="b"))


class RunFactsTests(_Switch):
    def run_record(self) -> _Run:
        return _Run(trigger="user", started=0.0)

    def test_off_is_none_and_nothing_is_classified(self) -> None:
        run = self.run_record()
        with mock.patch("jarvis_voice.lessons.classify") as classify:
            self_state.note_failure(run, "Read", "File not found: x")
        classify.assert_not_called()
        self.assertEqual(run.fail_kinds, [])
        self.assertIsNone(self_state.run_facts(run))

    def test_on_counts_checks_failure_kinds_and_held_claims(self) -> None:
        self_state.set_active(True)
        run = self.run_record()
        run.checks = {"seen": 2, "missing": 1, "something_else": 9}
        run.claims_held = 1
        self_state.note_failure(run, "Read", "Error: file not found: C:/Users/someone/secret.txt " + KEY)
        self_state.note_failure(run, "Bash", "Which of these do you mean?")
        self_state.note_failure(run, "", "not found")
        facts = self_state.run_facts(run)
        self.assertEqual(facts, {
            "checks": {"seen": 2, "receipt": 0, "asked": 0, "missing": 1},
            "fail_kinds": [{"tool": "Read", "kind": "not_found"}, {"tool": "Bash", "kind": ""}],
            "claims_held": 1,
        })
        # The kind of failure, never its text.
        self.assertNotIn(KEY, repr(facts))
        self.assertNotIn("secret", repr(facts))

    def test_failure_kinds_are_capped(self) -> None:
        self_state.set_active(True)
        run = self.run_record()
        for index in range(self_state.MAX_FAIL_KINDS + 5):
            self_state.note_failure(run, f"tool_{index}", "timed out")
        self.assertEqual(len(run.fail_kinds), self_state.MAX_FAIL_KINDS)
        self.assertEqual(len(self_state.run_facts(run)["fail_kinds"]), self_state.MAX_FAIL_KINDS)

    def test_a_broken_run_is_none_not_a_guess(self) -> None:
        self_state.set_active(True)
        self.assertIsNone(self_state.run_facts(None))
        self.assertIsNone(self_state.run_facts(SimpleNamespace(checks={"seen": "many"}, fail_kinds=[], claims_held=0)))


class _Brain(RunsMixin):
    """The part of AgentBrain the run record uses."""

    def __init__(self) -> None:
        self._run: _Run | None = None
        self._cid = ""
        self._config = SimpleNamespace(voice=True)
        self._nothing_heard = SimpleNamespace(turn_over=lambda: None)
        self.sent: list[tuple[str, dict]] = []
        self.learned: list[str] = []

    async def _emit(self, event: str, data: dict) -> None:
        self.sent.append((event, data))

    def _learn(self, name: str, content: object) -> None:
        self.learned.append(name)


def _block(tool_id: str, content: str, is_error: bool) -> SimpleNamespace:
    return SimpleNamespace(tool_use_id=tool_id, content=content, is_error=is_error)


class RunEventTests(_Switch):
    def turn(self) -> _Brain:
        brain = _Brain()
        brain._run_tool("a", "Read")
        brain._run_tool("b", "mcp__jarvis__recall")
        brain._run_result(_block("a", "Error: no such file or directory", True), ran=True)
        brain._run_result(_block("b", "ok", False), ran=True)
        brain._run_check("seen")
        brain._run_check("missing")
        brain._run_check("missing")
        brain._run_check("")
        brain._run_claim_held()
        return brain

    def test_off_the_run_event_is_exactly_what_it_was(self) -> None:
        brain = self.turn()
        asyncio.run(brain._run_end("completed", steps=2))
        self.assertEqual(len(brain.sent), 1)
        event, data = brain.sent[0]
        self.assertEqual(event, "run")
        self.assertEqual(sorted(data), sorted(RUN_KEYS))
        self.assertNotIn("self", data)
        self.assertEqual((data["tool_calls"], data["tool_errors"]), (2, 1))
        self.assertEqual(brain.learned, ["Read"])  # lessons are told as before

    def test_on_the_run_event_carries_the_self_part(self) -> None:
        self_state.set_active(True)
        brain = self.turn()
        asyncio.run(brain._run_end("completed", steps=2))
        event, data = brain.sent[0]
        self.assertEqual(sorted(data), sorted([*RUN_KEYS, "self"]))
        self.assertEqual(data["self"], {
            "checks": {"seen": 1, "receipt": 0, "asked": 0, "missing": 2},
            "fail_kinds": [{"tool": "Read", "kind": "not_found"}],
            "claims_held": 1,
        })
        # The counts it always had are the same as with the switch off.
        self.assertEqual((data["mode"], data["status"], data["tool_calls"], data["tool_errors"], data["steps"]), ("new", "completed", 2, 1, 2))

    def test_no_run_no_count_no_event(self) -> None:
        self_state.set_active(True)
        brain = _Brain()
        brain._run_check("seen")      # no turn is open: nothing to count on
        brain._run_claim_held()
        asyncio.run(brain._run_end("completed"))
        self.assertEqual(brain.sent, [])


class TaskFailoverFactTests(Base):
    def setUp(self) -> None:
        super().setUp()
        brain_ladder.reset()
        self.addCleanup(brain_ladder.reset)
        self_state.set_active(False)
        self.addCleanup(self_state.set_active, False)
        self.emits = _Emits()
        patcher = mock.patch.object(self_state.host, "emit", self.emits)
        patcher.start()
        self.addCleanup(patcher.stop)

    def fail_over(self) -> str:
        def on_round(index, session):
            if session.spec.route.label.startswith("ollama"):
                return RoundResult(error="Connection error: ECONNREFUSED", session_id=session.spec.session_id, reported=True)
            return RoundResult(text="ok", session_id=session.spec.session_id, finished=True, result="answer", reported=True)

        self.factory.on_round = on_round

        async def go():
            runner = self.runner(brain_env=fake_env, usage_log=lambda *a, **k: None, health=ProviderHealth())
            runner.settings = settings(local(), [claude()])
            task = runner.start("tester", "find things")
            runner.set_route(main_route())
            await runner.wait_idle()
            return task["id"]

        return self.run_async(go())

    def facts(self) -> list[dict]:
        return [event for event in self.emits.events if event["event"] == "self_fact"]

    def test_off_a_failover_sends_no_fact(self) -> None:
        task_id = self.fail_over()
        self.assertEqual(self.store.load(task_id)["status"], "done")
        self.assertEqual(self.facts(), [])

    def test_on_a_failover_sends_the_choice(self) -> None:
        self_state.set_active(True)
        task_id = self.fail_over()
        self.assertEqual(self.store.load(task_id)["status"], "done")
        self.assertEqual(self.facts(), [{
            "event": "self_fact", "kind": "fallback", "where": "task", "task": task_id,
            "failed": "ollama:qwen3:8b", "using": "anthropic:claude-sonnet-5", "reason": "unreachable",
        }])


if __name__ == "__main__":
    unittest.main()

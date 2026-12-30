"""Round 4, R3-AI-7 (engine): the run record keeps every execution attempt on its own.

The record used to hold counts per tool only (calls, errors, ms), so a tool that failed and was run again
left "2 calls, 1 error" and nothing about which run failed or when. Each attempt is now a row: the tool's
short name, when it began, how long it took and how it ended. No arguments, no output, no error text.
"""

import asyncio
import os
import sys
import unittest
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from jarvis_voice import agent_gate, agent_labels, agent_runs  # noqa: E402
from jarvis_voice.agent_runs import RunsMixin  # noqa: E402

SECRET = "the-users-own-words-and-arguments"


class _Brain(RunsMixin):
    def __init__(self):
        self._run = None
        self._cid = "test"
        self._config = SimpleNamespace(voice=True)
        self._nothing_heard = SimpleNamespace(turn_over=lambda: None)
        self._interrupted = False
        self.learned = []
        self.events = []

    def _learn(self, tool, content):
        self.learned.append(tool)

    async def _emit(self, event, data=None):
        self.events.append((event, data))

    # What agent_gate / agent_stream do around one call, in their order.
    def start(self, key, name):
        self._run_asked(key, name)
        self._run_tool(key, name)

    def back(self, key, ok=True, ms=5, content="fine"):
        self._run_result(SimpleNamespace(tool_use_id=key, is_error=not ok, content=content), True)
        self._run_time(key, ms)

    def handed_back(self, key, name, text):
        self._run_asked(key, name)
        self._run_result(SimpleNamespace(tool_use_id=key, is_error=True, content=f"<tool_use_error>{text}</tool_use_error>"), False)

    def end(self, status="completed"):
        asyncio.run(self._run_end(status))
        return [data for event, data in self.events if event == "run"][-1]


def _clock(*times):
    """time.time() gives these seconds, one per attempt that begins."""
    return mock.patch.object(agent_runs.time, "time", side_effect=list(times))


def _states(event):
    return [(row["tool"], row["status"]) for row in event["attempts"]]


class RunAttempts(unittest.TestCase):
    def test_fail_then_retry_then_ok_is_two_attempts(self):
        brain = _Brain()
        brain._run_begin("user")
        with _clock(100.0, 100.0, 107.5, 107.5):     # asked + began, twice
            brain.start("call-1", "mcp__jarvis__send_mail")
            brain.back("call-1", ok=False, ms=40, content=f"Error: connection timed out {SECRET}")
            brain.start("call-2", "mcp__jarvis__send_mail")
            brain.back("call-2", ok=True, ms=900)
        event = brain.end()
        first, second = event["attempts"]
        self.assertEqual((first["n"], first["tool"], first["status"], first["ms"], first["at"]), (1, "send_mail", "failed", 40, 100000))
        self.assertEqual((second["n"], second["tool"], second["status"], second["ms"], second["at"]), (2, "send_mail", "ok", 900, 107500))
        self.assertNotEqual(first["at"], second["at"])
        # The failed row is still there, and the counts say the same thing.
        self.assertEqual(event["tools"], [{"name": "send_mail", "calls": 2, "errors": 1, "ms": 940}])
        self.assertEqual((event["tool_calls"], event["tool_errors"]), (2, 1))

    def test_nothing_of_the_call_or_its_result_leaves_the_engine(self):
        brain = _Brain()
        brain._run_begin("user")
        brain.start("call-1", "Bash")
        brain.back("call-1", ok=False, content=f"permission denied: {SECRET}")
        event = brain.end()
        self.assertNotIn(SECRET, repr(event))
        self.assertLessEqual(set(event["attempts"][0]), {"n", "tool", "at", "ms", "status", "kind"})
        # A class word at most (lessons.py), never the error's words.
        self.assertRegex(event["attempts"][0].get("kind", "x"), r"^[a-z0-9_]{1,40}$")

    def test_calls_running_side_by_side_keep_their_own_rows(self):
        brain = _Brain()
        brain._run_begin("user")
        brain.start("a", "Read")
        brain.start("b", "Grep")
        brain.start("c", "Read")
        brain.back("b", ok=False, ms=3)
        brain.back("c", ok=True, ms=7)
        brain.back("a", ok=True, ms=11)
        event = brain.end()
        self.assertEqual(_states(event), [("Read", "ok"), ("Grep", "failed"), ("Read", "ok")])
        self.assertEqual([row["ms"] for row in event["attempts"]], [11, 3, 7])
        self.assertEqual([row["n"] for row in event["attempts"]], [1, 2, 3])

    def test_an_id_used_again_is_a_new_attempt_and_the_first_keeps_its_result(self):
        brain = _Brain()
        brain._run_begin("user")
        brain.start("same", "Bash")
        brain.back("same", ok=False, ms=2)
        brain.start("same", "Bash")
        brain.back("same", ok=True, ms=4)
        event = brain.end()
        self.assertEqual(_states(event), [("Bash", "failed"), ("Bash", "ok")])
        self.assertEqual(event["tools"][0]["calls"], 2)

    def test_an_id_used_again_while_its_first_run_is_open(self):
        brain = _Brain()
        brain._run_begin("user")
        brain.start("same", "Bash")
        brain.start("same", "Bash")
        brain.back("same", ok=True, ms=4)
        event = brain.end()
        self.assertEqual(_states(event), [("Bash", "unfinished"), ("Bash", "ok")])

    def test_refused_and_held_calls_are_rows_that_did_not_run(self):
        brain = _Brain()
        brain._run_begin("user")
        brain.handed_back("r1", "mcp__jarvis__delete_file", "REFUSED: not allowed here.")
        brain.handed_back("h1", "Bash", "Say out loud what you are about to do, then wait for their OK.")
        brain.handed_back("p1", "mcp__jarvis__send_mail", "REFUSED FOR NOW: I could not tell who asked.")
        event = brain.end()
        states = _states(event)
        self.assertIn(("delete_file", "refused"), states)
        self.assertIn(("send_mail", "refused"), states)
        self.assertEqual(event["refused"], sum(1 for _tool, state in states if state in ("refused", "cancelled")))
        self.assertEqual(event["held"], sum(1 for _tool, state in states if state == "held"))
        self.assertEqual(event["tool_calls"], 0)

    def test_a_call_made_after_stop_is_cancelled_not_refused_by_a_rule(self):
        self.assertTrue(agent_gate._STOPPED.startswith(agent_runs.STOP_REFUSAL_PREFIX))
        brain = _Brain()
        brain._run_begin("user")
        brain.handed_back("s1", "Bash", agent_gate._STOPPED)
        event = brain.end("stopped")
        self.assertEqual(_states(event), [("Bash", "cancelled")])
        self.assertEqual(event["refused"], 1)

    def test_a_call_cut_off_by_stop_is_interrupted_and_not_a_tool_failure(self):
        brain = _Brain()
        brain._run_begin("user")
        brain.start("run-1", "Bash")
        brain.start("run-2", "mcp__jarvis__send_mail")
        brain._interrupted = True
        brain.back("run-1", ok=False, ms=1500, content="[Request interrupted by user for tool use]")
        event = brain.end("stopped")
        # run-1 came back cut off; run-2 never came back before the turn ended.
        self.assertEqual(_states(event), [("Bash", "interrupted"), ("send_mail", "interrupted")])
        self.assertEqual(event["attempts"][0]["ms"], 1500)
        self.assertNotIn("ms", event["attempts"][1])
        self.assertEqual(event["tool_errors"], 0, "their Stop is not the tool's failure")
        self.assertEqual(brain.learned, [], "and no lesson is taken from it")

    def test_a_call_with_no_result_when_the_turn_ends_is_unfinished(self):
        brain = _Brain()
        brain._run_begin("user")
        brain.start("open", "WebFetch")
        self.assertEqual(_states(brain.end("failed")), [("WebFetch", "unfinished")])

    def test_rows_agree_with_the_counts(self):
        brain = _Brain()
        brain._run_begin("user")
        for index in range(7):
            brain.start(f"k{index}", "Read" if index % 2 else "Bash")
            brain.back(f"k{index}", ok=index % 3 != 0, ms=index)
        brain.start("left", "Read")
        event = brain.end()
        for tool in event["tools"]:
            rows = [row for row in event["attempts"] if row["tool"] == tool["name"]]
            self.assertEqual(tool["calls"], sum(1 for row in rows if row["status"] in agent_runs.RAN_STATES))
            self.assertEqual(tool["errors"], sum(1 for row in rows if row["status"] == "failed"))
            self.assertEqual(tool["ms"], sum(row.get("ms", 0) for row in rows))
        self.assertEqual(len({row["n"] for row in event["attempts"]}), len(event["attempts"]), "no row twice")

    def test_the_list_is_capped_and_failures_outlive_successes(self):
        cap = agent_labels.RUN_MAX_ATTEMPTS
        brain = _Brain()
        brain._run_begin("user")
        for index in range(cap + 25):
            brain.start(f"k{index}", "Read")
            brain.back(f"k{index}", ok=index >= 10)        # the first ten fail
        event = brain.end()
        self.assertEqual(len(event["attempts"]), cap)
        self.assertEqual(event["attempts_dropped"], 25)
        self.assertEqual(sum(1 for row in event["attempts"] if row["status"] == "failed"), 10, "every failure is still listed")
        self.assertEqual(event["tool_calls"], cap + 25, "the counts still cover every call")
        self.assertEqual(event["attempts"][-1]["n"], cap + 25, "and the newest attempt is listed")

    def test_a_turn_that_only_talked_has_no_event_and_one_with_no_tools_has_no_rows(self):
        brain = _Brain()
        brain._run_begin("user")
        asyncio.run(brain._run_end("completed"))
        self.assertEqual(brain.events, [])
        brain._run_begin("user")
        self.assertEqual(brain.end("failed")["attempts"], [])


if __name__ == "__main__":
    unittest.main()

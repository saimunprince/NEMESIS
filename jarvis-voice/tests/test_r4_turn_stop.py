"""An ordinary stop tells the app which turn was stopped, and every call to the app says which turn it is for.

Round 4 (R3-AI-8). The engine answered its own open "may I?" with no at a stop, but the app's own
questions (an email to send, a Chrome click, a pin write, asked in the app's main process while it
serves one of the brain's calls) stayed open, and a call of the stopped turn that reached the app after
the stop still ran. The app can only be exact about it when it knows whose call it is serving:

  - `host.turn_scope(turn)`: events written inside it that ask the app to do something carry `turn`;
  - every in-process tool of a brain runs inside its turn's scope (`AgentBrain._server`), and so does the
    gate while it decides a call (its "approve" question);
  - `AgentBrain.interrupt` writes `{"event": "turn", "state": "stopped", "id": <turn>}`.

Run (from jarvis-voice/):  python -m unittest tests.test_r4_turn_stop -v
"""

from __future__ import annotations

import asyncio
import io
import json
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import approval, host  # noqa: E402
from jarvis_voice.approval import Approvals  # noqa: E402
from tests.test_honesty import Engine as _Engine  # noqa: E402


def _written(run) -> list[dict]:
    """The stdout events `run()` wrote, as objects."""
    out = io.StringIO()
    with mock.patch.object(sys, "stdout", out):
        run()
    return [json.loads(line) for line in out.getvalue().splitlines() if line.strip()]


class Scope(unittest.TestCase):
    def test_calls_to_the_app_carry_the_turn_only_inside_its_scope(self):
        def run():
            host.emit("chrome", id="c0", action="open")
            with host.turn_scope("v-abc123"):
                host.emit("chrome", id="c1", action="click")
                host.emit("approve", id="a" * 32, summary="Delete?", timeout=60)
                host.emit("browser", id="b1", action="open", turn="given")
                host.emit("security", kind="tool_denied")          # not a call to the app: no turn
            host.emit("connector", id="p1", action="call")

        events = _written(run)
        self.assertEqual([event.get("turn") for event in events], [None, "v-abc123", "v-abc123", "given", None, None])

    def test_a_scope_ends_when_it_fails_and_scopes_nest(self):
        def run():
            with self.assertRaises(RuntimeError):
                with host.turn_scope("v-1"):
                    raise RuntimeError("boom")
            host.emit("chrome", id="c1")
            with host.turn_scope("v-1"):
                with host.turn_scope("w-2"):
                    host.emit("chrome", id="c2")
                host.emit("chrome", id="c3")
            with host.turn_scope(""):
                host.emit("chrome", id="c4")

        self.assertEqual([event.get("turn") for event in _written(run)], [None, "w-2", "v-1", None])

    def test_two_turns_side_by_side_keep_their_own_scope(self):
        async def call(turn: str, name: str) -> None:
            with host.turn_scope(turn):
                await asyncio.sleep(0.01)
                host.emit("chrome", id=name)

        async def both() -> None:
            await asyncio.gather(call("v-1", "one"), call("w-2", "two"))

        events = _written(lambda: asyncio.run(both()))
        self.assertEqual({event["id"]: event["turn"] for event in events}, {"one": "v-1", "two": "w-2"})


class StoppedTurn(_Engine):
    def _working_brain(self):
        class Client:
            interrupted = 0

            async def interrupt(self):
                Client.interrupted += 1

        brain = self.brain()
        brain._client = Client()
        brain._working = True
        brain._turn_token = "v-abc123"
        return brain, Client

    def test_a_stop_tells_the_app_which_turn_was_stopped(self):
        brain, client = self._working_brain()
        events = _written(lambda: self.run_(brain.interrupt()))
        self.assertEqual([event for event in events if event["event"] == "turn"],
                         [{"event": "turn", "state": "stopped", "id": "v-abc123"}])
        self.assertEqual(client.interrupted, 1)

    def test_a_stop_of_a_brain_that_is_not_working_says_nothing(self):
        brain, client = self._working_brain()
        brain._working = False
        self.assertEqual(_written(lambda: self.run_(brain.interrupt())), [])
        self.assertEqual(client.interrupted, 0)

    def test_two_stops_in_a_row_are_safe(self):
        brain, client = self._working_brain()

        async def twice():
            await brain.interrupt()
            await brain.interrupt()

        events = _written(lambda: self.run_(twice()))
        # The second stop has no work of its own to name: nothing the brain did since the first one.
        self.assertEqual([event["id"] for event in events if event["event"] == "turn"], ["v-abc123"])
        self.assertEqual(client.interrupted, 2)

    def test_a_tool_of_the_brain_calls_the_app_as_its_turn(self):
        import claude_agent_sdk as agent_sdk

        brain, _client = self._working_brain()
        seen: list[str] = []

        async def handler(args):
            host.emit("chrome", id="c1", action=args["action"])
            seen.append(args["action"])
            return {"content": [{"type": "text", "text": "ok"}]}

        tool = agent_sdk.SdkMcpTool(name="chrome_click", description="d", input_schema={"action": str}, handler=handler)
        built: list = []
        with mock.patch.object(self.agent, "create_sdk_mcp_server", lambda **kwargs: built.extend(kwargs["tools"]) or "server"):
            self.assertEqual(brain._server("chrome", [tool]), "server")
        self.assertEqual([one.name for one in built], ["chrome_click"])
        events = _written(lambda: self.run_(built[0].handler({"action": "click"})))
        self.assertEqual(events, [{"event": "chrome", "id": "c1", "action": "click", "turn": "v-abc123"}])
        self.assertEqual(seen, ["click"])
        # After a stop the brain's work has a new id: the same tool then calls the app under that one.
        self.run_(brain.interrupt())
        after = _written(lambda: self.run_(built[0].handler({"action": "open"})))[0]["turn"]
        self.assertTrue(after.startswith("t-") and after != "v-abc123", after)
        self.assertEqual(_written(lambda: self.run_(built[0].handler({"action": "open"})))[0]["turn"], after)
        # A failing tool still fails as it did, and its scope ends.
        async def broken(args):
            raise ValueError("no")

        built.clear()
        with mock.patch.object(self.agent, "create_sdk_mcp_server", lambda **kwargs: built.extend(kwargs["tools"]) or "server"):
            brain._server("x", [agent_sdk.SdkMcpTool(name="x", description="d", input_schema={}, handler=broken)])
        with self.assertRaises(ValueError):
            self.run_(built[0].handler({}))
        self.assertEqual(_written(lambda: host.emit("chrome", id="after")), [{"event": "chrome", "id": "after"}])

    def test_a_call_that_was_already_running_keeps_the_stopped_id_for_what_it_asks_later(self):
        import claude_agent_sdk as agent_sdk

        brain, _client = self._working_brain()
        built: list = []

        async def slow(args):
            await asyncio.sleep(0.02)
            host.emit("chrome", id="late", action="buy")
            return {}

        with mock.patch.object(self.agent, "create_sdk_mcp_server", lambda **kwargs: built.extend(kwargs["tools"]) or "server"):
            brain._server("chrome", [agent_sdk.SdkMcpTool(name="chrome_click", description="d", input_schema={}, handler=slow)])

        async def scenario():
            running = asyncio.create_task(built[0].handler({}))
            await asyncio.sleep(0)
            await brain.interrupt()
            await running

        events = _written(lambda: self.run_(scenario()))
        self.assertEqual([(event["event"], event.get("turn") or event.get("id")) for event in events],
                         [("turn", "v-abc123"), ("chrome", "v-abc123")])

    def test_a_call_the_brain_makes_after_the_stop_and_before_the_turn_ended_is_refused(self):
        brain, _client = self._working_brain()
        decided: list = []

        async def decide(name, args, tool_id=None):
            decided.append(name)
            return True, ""

        async def scenario():
            brain._decide = decide
            before = await brain._safe_decide("Bash", {"command": "x"}, "t1")
            await brain.interrupt()
            after = await brain._safe_decide("Bash", {"command": "y"}, "t2")
            brain._interrupted = False      # the stopped turn ended (the result message), or a new line began
            later = await brain._safe_decide("Bash", {"command": "z"}, "t3")
            return before, after, later

        before, after, later = self.run_(scenario())
        self.assertEqual(before, (True, ""))
        self.assertIs(after[0], False)
        self.assertTrue(after[1].startswith("REFUSED:"), after[1])
        self.assertEqual(later, (True, ""))
        self.assertEqual(decided, ["Bash", "Bash"])

    def test_the_refusal_after_a_stop_cannot_stay_shut(self):
        brain, _client = self._working_brain()

        async def decide(name, args, tool_id=None):
            return True, ""

        async def scenario():
            brain._decide = decide
            await brain.interrupt()
            shut = await brain._safe_decide("Bash", {"command": "y"}, "t2")
            brain._drop_until = 0.001       # the failsafe window is over and the turn's end never came
            return shut, await brain._safe_decide("Bash", {"command": "z"}, "t3")

        shut, later = self.run_(scenario())
        self.assertIs(shut[0], False)
        self.assertEqual(later, (True, ""))

    def test_the_gates_own_question_carries_the_turn(self):
        brain, _client = self._working_brain()
        approvals = Approvals(timeout_secs=5)      # the real sender: stdout

        async def decide(name, args, tool_id=None):
            allowed = await approvals.ask("Send report.docx by mail")
            return (True, "") if allowed else (False, approval.DECLINED)

        async def scenario():
            brain._decide = decide
            waiting = asyncio.create_task(brain._safe_decide("Bash", {"command": "x"}, "t1"))
            await asyncio.sleep(0.01)
            await brain.interrupt()
            return await asyncio.wait_for(waiting, 1)

        verdicts: list = []
        with mock.patch.object(approval, "APPROVALS", approvals), mock.patch.object(approval, "audit", lambda *_a, **_k: None):
            events = _written(lambda: verdicts.append(self.run_(scenario())))
        self.assertEqual(verdicts, [(False, approval.DECLINED)])
        asked = [event for event in events if event["event"] == "approve"]
        self.assertEqual([event.get("turn") for event in asked], ["v-abc123"])
        self.assertEqual([event["event"] for event in events], ["approve", "turn"])


def load_tests(loader, tests, pattern):
    """Only this file's own tests: the engine harness's inherited tests run in tests/test_honesty.py."""
    suite = unittest.TestSuite()
    for case in (value for value in globals().values() if isinstance(value, type) and issubclass(value, unittest.TestCase)
                 and value.__module__ == __name__):
        suite.addTests(case(name) for name in loader.getTestCaseNames(case) if name in vars(case))
    return suite


if __name__ == "__main__":
    unittest.main()

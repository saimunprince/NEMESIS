"""An ordinary stop of a turn answers that turn's open "may I?" question with no.

Before round 3 only the emergency stop declined open questions (stop_all.py). After the user's own
Stop (or a spoken "stop") the question of the stopped turn stayed open for up to 90 seconds, and an
Approve on it was still taken as a yes.

Run (from jarvis-voice/):  python -m unittest tests.test_approval_stop -v
"""

from __future__ import annotations

import asyncio
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import approval  # noqa: E402
from jarvis_voice.approval import Approvals  # noqa: E402
from tests.test_honesty import Engine as _Engine  # noqa: E402


class Owners(unittest.IsolatedAsyncioTestCase):
    async def test_decline_for_answers_only_that_askers_questions(self):
        asked: list[dict] = []
        approvals = Approvals(send=lambda message: asked.append(message) or True, timeout_secs=5)

        async def ask_as(owner: int, text: str) -> bool:
            with approval.asking_as(owner):
                return await approvals.ask(text)

        with mock.patch.object(approval, "audit", lambda *_a, **_k: None):
            mine = asyncio.create_task(ask_as(1, "send the file"))
            other = asyncio.create_task(ask_as(2, "delete the folder"))
            await asyncio.sleep(0.01)
            self.assertEqual(approvals.pending(), 2)
            self.assertEqual(approvals.decline_for(1), 1)
            self.assertIs(await mine, False)
            self.assertEqual(approvals.pending(), 1)
            # The other asker's question is still open, and a late Approve on the declined one is refused.
            self.assertFalse(approvals.resolve(asked[0]["id"], True))
            self.assertTrue(approvals.resolve(asked[1]["id"], True))
            self.assertIs(await other, True)
            self.assertEqual(approvals.decline_for(1), 0)

    async def test_a_question_asked_outside_any_turn_is_never_declined_by_a_stop(self):
        asked: list[dict] = []
        approvals = Approvals(send=lambda message: asked.append(message) or True, timeout_secs=5)
        with mock.patch.object(approval, "audit", lambda *_a, **_k: None):
            task = asyncio.create_task(approvals.ask("no owner"))
            await asyncio.sleep(0.01)
            self.assertEqual(approvals.decline_for(7), 0)
            self.assertEqual(approvals.decline_for(0), 0)
            approvals.resolve(asked[0]["id"], True)
            self.assertIs(await task, True)


class StoppedTurn(_Engine):
    def test_stop_declines_the_question_the_stopped_turn_asked(self):
        asked: list[dict] = []
        approvals = Approvals(send=lambda message: asked.append(message) or True, timeout_secs=5)
        brain = self.brain()

        class Client:
            interrupted = 0

            async def interrupt(self):
                Client.interrupted += 1

        async def decide(name, args, tool_id=None):
            allowed = await approvals.ask("Send report.docx by mail")
            return (True, "") if allowed else (False, approval.DECLINED)

        async def scenario():
            brain._client = Client()
            brain._working = True
            brain._decide = decide
            waiting = asyncio.create_task(brain._safe_decide("Bash", {"command": "x"}, "t1"))
            await asyncio.sleep(0.01)
            self.assertEqual(approvals.pending(), 1)
            await brain.interrupt()
            verdict = await asyncio.wait_for(waiting, 1)
            return verdict

        with mock.patch.object(approval, "APPROVALS", approvals), mock.patch.object(approval, "audit", lambda *_a, **_k: None):
            verdict = self.run_(scenario())
        self.assertEqual(verdict, (False, approval.DECLINED))
        self.assertEqual(approvals.pending(), 0)
        self.assertEqual(Client.interrupted, 1)
        self.assertFalse(approvals.resolve(asked[0]["id"], True))   # a late Approve counts for nothing


def load_tests(loader, tests, pattern):
    """Only this file's own tests: the engine harness's inherited tests run in tests/test_honesty.py."""
    suite = unittest.TestSuite()
    for case in (value for value in globals().values() if isinstance(value, type) and issubclass(value, unittest.TestCase)
                 and value.__module__ == __name__):
        suite.addTests(case(name) for name in loader.getTestCaseNames(case) if name in vars(case))
    return suite


if __name__ == "__main__":
    unittest.main()

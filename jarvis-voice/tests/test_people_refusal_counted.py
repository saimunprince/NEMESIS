"""Owner finding: a People "REFUSED FOR NOW:" answer counts as refused in the run event.

The People gate hands a call back with "REFUSED FOR NOW: ..." (an unclear speaker, a broken identity
check, "prove who you are first"). `guard_kind` only knows "REFUSED:", so the run record has to
count these itself.
"""

import asyncio
import os
import sys
import unittest
from types import SimpleNamespace

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from jarvis_voice import agent_gate, agent_runs, identity_gate  # noqa: E402
from jarvis_voice.agent_runs import RunsMixin  # noqa: E402


class _Brain(RunsMixin):
    def __init__(self):
        self._run = None
        self._cid = "test"
        self._config = SimpleNamespace(voice=True)
        self._nothing_heard = SimpleNamespace(turn_over=lambda: None)
        self.events = []

    def _learn(self, *_):
        pass

    async def _emit(self, event, data=None):
        self.events.append((event, data))


def _handed_back(text, tagged=True):
    body = f"<tool_use_error>{text}</tool_use_error>" if tagged else text
    return SimpleNamespace(content=body, is_error=True, tool_use_id="call-1")


class PeopleRefusalCounted(unittest.TestCase):
    def _run_once(self, *blocks):
        brain = _Brain()
        brain._run_begin("user")
        for block in blocks:
            brain._run_result(block, False)
        asyncio.run(brain._run_end("done"))
        runs = [data for event, data in brain.events if event == "run"]
        self.assertEqual(len(runs), 1, "a turn with a refusal is worth a run event")
        return runs[0]

    def test_refused_for_now_counts(self):
        event = self._run_once(_handed_back("REFUSED FOR NOW: I could not tell who asked."))
        self.assertEqual(event["refused"], 1)
        self.assertEqual(event["held"], 0)
        self.assertEqual(event["tool_calls"], 0)

    def test_hook_prefix_and_plain_text(self):
        hooked = _handed_back("PreToolUse:mcp__jarvis__send_mail hook error: REFUSED FOR NOW: prove who you are")
        plain = _handed_back("REFUSED FOR NOW: switched off", tagged=False)
        event = self._run_once(hooked, plain)
        self.assertEqual(event["refused"], 2)

    def test_every_people_later_text_is_counted(self):
        texts = [agent_gate._IDENTITY_UNCLEAR, agent_gate._IDENTITY_AMBIGUOUS, agent_gate._IDENTITY_FAULT,
                 agent_gate._PROVE_FALLBACK, identity_gate.PROVE]
        later = [t for t in texts if t.startswith(agent_runs._PEOPLE_LATER_PREFIX)]
        self.assertTrue(later, "the People gate has 'for now' refusals")
        for text in later:
            self.assertEqual(agent_runs._hand_back_kind(f"<tool_use_error>{text}</tool_use_error>"), "refused", text)

    def test_other_texts_are_not_refusals(self):
        self.assertEqual(agent_runs._hand_back_kind("Something else went wrong"), "")
        self.assertEqual(agent_runs._hand_back_kind("REFUSED: no"), "refused")


if __name__ == "__main__":
    unittest.main()

"""Wave 0 R1: the run event says whether the turn read outside content.

The app's memory marks that conversation (electron/services/memory/service.js `noteOutside`), so its
digest keeps nothing inferred from a web page, a mail or a file. Only a yes/no leaves the engine.
"""

import asyncio
import os
import sys
import unittest
from types import SimpleNamespace

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from jarvis_voice import taint  # noqa: E402
from jarvis_voice.agent_runs import RunsMixin  # noqa: E402


class _Brain(RunsMixin):
    def __init__(self):
        self._run = None
        self._cid = "test"
        self._config = SimpleNamespace(voice=True)
        self._nothing_heard = SimpleNamespace(turn_over=lambda: None)
        self._taint = []
        self.events = []

    def _learn(self, *_):
        pass

    async def _emit(self, event, data=None):
        self.events.append((event, data))


def _turn(prepare):
    brain = _Brain()
    brain._run_begin("user")
    brain._run.tool_calls = 1
    prepare(brain)
    asyncio.run(brain._run_end("completed"))
    return [data for event, data in brain.events if event == "run"][0]


class RunOutside(unittest.TestCase):
    def test_a_turn_that_read_nothing_outside(self):
        self.assertNotIn("outside", _turn(lambda brain: None))

    def test_taint_still_set_when_the_run_ends(self):
        def read_a_page(brain):
            brain._taint = [taint.WEB_PAGE]
        self.assertIs(_turn(read_a_page)["outside"], True)

    def test_taint_cleared_before_the_run_ends_is_kept_on_the_record(self):
        def turn_cleared(brain):
            brain._run.outside = True     # what agent.py _clear_turn does
            brain._taint = []
        self.assertIs(_turn(turn_cleared)["outside"], True)

    def test_only_a_yes_or_no_leaves_the_engine(self):
        def read_a_page(brain):
            brain._taint = [taint.WEB_PAGE]
        self.assertNotIn(taint.WEB_PAGE, repr(_turn(read_a_page)))


if __name__ == "__main__":
    unittest.main()

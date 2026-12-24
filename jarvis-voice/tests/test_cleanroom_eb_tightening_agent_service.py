"""Clean-room stage 2 safety tightening (engine-b, agent_service.py): a refused noise retry is not used up.

Owner finding: `_answer_unheard` counted every retry against MAX_RETRIES, also one the brain refused
(for example while the emergency stop holds). After the stop is released the owed line could then no
longer be answered again. Only a retry the brain took counts now.
"""

from __future__ import annotations

import unittest

from tests.test_cov2_agent_service import FakeBrain, ServiceCase, agent_service  # noqa: F401  (same harness and skip)
from tests import test_cov2_agent_service as _service_tests

try:
    from pipecat.frames.frames import LLMContextFrame
    from unittest import mock

    from jarvis_voice.turns import EMPTY_TURN_CUE
except Exception:  # noqa: BLE001 — the harness skips the cases then
    LLMContextFrame = None  # type: ignore[assignment]


class StopAwareBrain(FakeBrain):
    """retry() answers False while the emergency stop holds, as AgentBrain.retry does."""

    def __init__(self, *args, **kwargs) -> None:
        super().__init__(*args, **kwargs)
        self.stop_holds = False

    async def retry(self, line: str) -> bool:
        self.calls.append(("retry", line))
        return not self.stop_holds


class RefusedRetryTests(ServiceCase):
    async def make(self, **kw) -> None:  # type: ignore[override]
        with mock.patch.object(_service_tests, "FakeBrain", StopAwareBrain):
            await super().make(**kw)

    async def noise_turn(self) -> None:
        self.context.add_message({"role": "developer", "content": EMPTY_TURN_CUE})
        await self.frame(LLMContextFrame(context=self.context))

    async def test_a_retry_refused_during_the_emergency_stop_does_not_count(self) -> None:
        await self.make()
        await self.hear("What time is it")
        self.brain.stop_holds = True
        for _ in range(3):
            await self.noise_turn()
        self.assertEqual(len(self.brain.named("retry")), 3, "each refused retry may be tried again")
        self.brain.stop_holds = False
        for _ in range(4):
            await self.noise_turn()
        taken = len(self.brain.named("retry")) - 3
        self.assertEqual(taken, agent_service.MAX_RETRIES, "the full budget is left once the stop is released")

    async def test_accepted_retries_still_stop_at_the_limit(self) -> None:
        await self.make()
        await self.hear("What time is it")
        for _ in range(5):
            await self.noise_turn()
        self.assertEqual(len(self.brain.named("retry")), agent_service.MAX_RETRIES)


if __name__ == "__main__":
    unittest.main()

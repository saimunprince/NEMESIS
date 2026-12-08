"""work.py: background jobs are forgotten when the desk's brain is closed or dies.

Run from the repo root:
    voice-runtime\\venv\\Scripts\\python.exe -m unittest discover -s jarvis-voice/tests -t jarvis-voice
"""

from __future__ import annotations

import asyncio
import unittest
from unittest import mock

try:
    from jarvis_voice import work

    WORK_ERROR = ""
except Exception as error:  # noqa: BLE001 — heavy deps missing = skip, not fail
    work = None
    WORK_ERROR = f"{type(error).__name__}: {error}"


class _Brain:
    closed = False
    working = False

    def __init__(self) -> None:
        self.stopped = 0

    async def stop(self) -> None:
        self.stopped += 1
        self.closed = True


@unittest.skipIf(work is None, f"work.py could not be imported: {WORK_ERROR}")
class DeskJobsTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        emit = mock.patch.object(work.host, "emit", lambda *a, **k: None)
        emit.start()
        self.addCleanup(emit.stop)

    async def _desk_with_a_job(self):
        desk = work.Desk("jobs-test")
        desk.brain = brain = _Brain()
        await desk._on_event("job_start", {"id": "j1", "label": "npm install"})
        self.assertEqual(desk.public()["jobs"], ["npm install"])
        return desk, brain

    async def test_closing_the_brain_forgets_its_jobs(self) -> None:
        desk, brain = await self._desk_with_a_job()
        await desk.close()
        self.assertEqual(brain.stopped, 1)
        self.assertEqual(desk.public()["jobs"], [])

    async def test_a_dead_brain_forgets_its_jobs(self) -> None:
        desk, brain = await self._desk_with_a_job()
        await desk._on_event("error", {"detail": "the brain's process died", "fatal": True})
        await asyncio.sleep(0)  # the brain's stop runs in its own task
        self.assertIsNone(desk.brain)
        self.assertEqual(brain.stopped, 1)
        self.assertEqual(desk.public()["jobs"], [])


if __name__ == "__main__":
    unittest.main()

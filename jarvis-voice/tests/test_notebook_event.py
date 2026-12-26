"""The app is told which notebook a conversation opened (24 Dec 2026).

When the brain announces its session, the engine also prints a `notebook` event on stdout, so the
app can tie the notebook to the open chat and delete it when that chat is deleted
(electron/services/voice-beta/files.js `_onNotebook` / `forgetDeletedChats`).

Run from jarvis-voice/ with the engine's venv:

    python -m unittest tests.test_notebook_event -v
"""

from __future__ import annotations

import asyncio
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from jarvis_voice import agent  # noqa: E402
from jarvis_voice.agent import AgentBrain  # noqa: E402

SESSION = "0123abcd-0123-4567-89ab-0123456789ab"


def brain(persist: bool, session_id: str):
    page = []

    async def emit(event, data=None):
        page.append((event, data))

    fake = SimpleNamespace(_config=SimpleNamespace(persist=persist, session_id=session_id), _emit=emit)
    return fake, page


class NotebookEventTest(unittest.TestCase):
    def test_announced_session_is_printed_for_the_app(self):
        fake, page = brain(True, SESSION)
        printed = []
        with mock.patch.object(agent.host, "emit", lambda name, **fields: printed.append((name, fields))):
            asyncio.run(AgentBrain._announce_session(fake, resumed=False))
        self.assertEqual(page, [("session", {"id": SESSION, "resumed": False})])
        self.assertEqual(printed, [("notebook", {"id": SESSION})])

    def test_no_notebook_no_event(self):
        for persist, session in ((False, SESSION), (True, "")):
            fake, page = brain(persist, session)
            printed = []
            with mock.patch.object(agent.host, "emit", lambda name, **fields: printed.append((name, fields))):
                asyncio.run(AgentBrain._announce_session(fake, resumed=True))
            self.assertEqual((page, printed), ([], []))


if __name__ == "__main__":
    unittest.main()

"""agent.py side of lean `forget` and the save-from-their-line fallback.

These run once agent.py has the snippets (AgentBrain._forget_tool / _save_from_line); until
then they are skipped.

    python -m unittest tests.test_lean_forget_agent -v
"""

from __future__ import annotations

import asyncio
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from jarvis_voice import agent, honesty, lean  # noqa: E402


def _folder(case: unittest.TestCase) -> str:
    folder = tempfile.mkdtemp()
    case.addCleanup(shutil.rmtree, folder, True)
    return folder


def _brain(memory_dir: str, lean_on: bool = True):
    brain = agent.AgentBrain.__new__(agent.AgentBrain)
    brain._config = agent.AgentConfig(model="m", system_prompt="p", env={}, cwd=".", memory_dir=memory_dir)
    brain._config.lean = object() if lean_on else None
    brain._typed = lean.TypedRemember(forget=True)
    brain._lean_claimed = False
    brain._memory_saved = False
    brain._claims = honesty.ClaimGuard(asked_to_remember=True)
    brain._turn_line = ""
    brain.made_true = []

    async def claims(kinds) -> None:
        brain.made_true.append(kinds)

    brain._claims_made_true = claims
    return brain


@unittest.skipUnless(hasattr(agent.AgentBrain, "_forget_tool"), "agent.py forget snippet not wired yet")
class TestAgentForgetTool(unittest.TestCase):
    def test_handler_deletes_and_asks_when_unsure(self) -> None:
        folder = _folder(self)
        lean.save_memory(folder, "Their favourite colour is teal.")
        lean.save_memory(folder, "Their favourite food is biryani.")
        handler = _brain(folder)._forget_tool().handler
        unsure = asyncio.run(handler({"query": "favourite"}))
        self.assertIn("Ask them which one", unsure["content"][0]["text"])
        self.assertEqual(len(list(Path(folder).glob("favourite_*.md"))), 2)
        done = asyncio.run(handler({"query": "favourite colour"}))
        self.assertNotIn("is_error", done)
        self.assertNotIn("teal", Path(folder, "MEMORY.md").read_text(encoding="utf-8"))
        self.assertTrue(asyncio.run(handler({"query": ""}))["is_error"])

    def test_label_and_talk_tool(self) -> None:
        name = lean.LEAN_PREFIX + lean.FORGET_TOOL
        brain = _brain("C:\\m\\")
        self.assertEqual(agent.describe_tool(name, {"query": "x"}), "Removing from memory")
        self.assertTrue(brain._talk_tool(name, {"query": "x"}))
        self.assertFalse(brain._memory_save(name, {"query": "x"}))

    def test_typed_forget_runs(self) -> None:
        folder = _folder(self)
        lean.save_memory(folder, "Their favourite colour is teal.")
        brain = _brain(folder)
        out = brain._typed.feed('forget(query="favourite colour")\nDone.') + brain._typed.finish()
        asyncio.run(brain._forget_typed())
        self.assertEqual(out, "Done.")
        self.assertEqual(list(Path(folder).glob("favourite_*.md")), [])

    def test_two_typed_forgets_run_none(self) -> None:
        # Probe 7 Dec: asked to forget "my favourite thing", it once typed two forgets (colour and food).
        folder = _folder(self)
        lean.save_memory(folder, "Their favourite colour is teal.")
        lean.save_memory(folder, "Their favourite food is biryani.")
        brain = _brain(folder)
        brain._typed.feed('forget(query="favourite colour")\nforget(query="favourite food")\nWhich one?')
        brain._typed.finish()
        asyncio.run(brain._forget_typed())
        self.assertEqual(len(list(Path(folder).glob("favourite_*.md"))), 2)

    def test_flush_keeps_the_claim_for_the_turn(self) -> None:
        brain = _brain(_folder(self))
        brain._tags = agent.SpeakTagScrubber()
        brain._pseudo = __import__("jarvis_voice.pseudo_calls", fromlist=["PseudoCalls"]).PseudoCalls()
        brain._echo = None
        brain._echo_cache = None
        brain._hush_rest = False
        brain._spoke = False

        async def pass_on(text: str) -> None:
            pass

        brain._pass_on = pass_on

        async def run() -> None:
            await brain._speak("Remembered: their sister is Rina.")
            await brain._flush_pseudo()

        asyncio.run(run())
        self.assertTrue(brain._lean_claimed)
        self.assertFalse(brain._typed.claimed)  # a fresh filter for the next block


@unittest.skipUnless(hasattr(agent.AgentBrain, "_save_from_line"), "agent.py save-from-line snippet not wired yet")
class TestSaveFromLine(unittest.TestCase):
    def test_claimed_save_is_made_from_their_line(self) -> None:
        folder = _folder(self)
        brain = _brain(folder)
        brain._turn_line = "My sister's name is Rina, remember that."
        brain._typed.feed("Remembered: Their sister is called Rena.\nNoted.")
        brain._typed.finish()
        self.assertTrue(asyncio.run(brain._save_from_line()))
        index = Path(folder, "MEMORY.md").read_text(encoding="utf-8")
        self.assertIn("— Their sister's name is Rina.", index)
        self.assertNotIn("Rena", index)  # never the model's words
        self.assertTrue(brain._memory_saved)
        self.assertTrue(brain.made_true)

    def test_banglish_line_saved_word_for_word(self) -> None:
        folder = _folder(self)
        brain = _brain(folder)
        brain._turn_line = "mone rakho amar priyo rong teal"
        brain._lean_claimed = True
        self.assertTrue(asyncio.run(brain._save_from_line()))
        self.assertIn('They said: "amar priyo rong teal"', Path(folder, "MEMORY.md").read_text(encoding="utf-8"))

    def test_no_claim_or_not_lean_saves_nothing(self) -> None:
        folder = _folder(self)
        brain = _brain(folder)
        brain._turn_line = "Remember that my favourite colour is teal."
        brain._typed.feed("Teal is lovely. Shall I note it?")
        brain._typed.finish()
        self.assertFalse(asyncio.run(brain._save_from_line()))
        off = _brain(folder, lean_on=False)
        off._turn_line, off._lean_claimed = brain._turn_line, True
        self.assertFalse(asyncio.run(off._save_from_line()))
        self.assertFalse(Path(folder, "MEMORY.md").exists())


if __name__ == "__main__":
    unittest.main()

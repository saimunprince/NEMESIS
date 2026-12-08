"""Lean mode: the engine's own forget from their line ("amar priyo rong bhule jao"), and the
"deleted" claim check in honesty.py.

    python -m unittest tests.test_lean_forget_line -v
"""

from __future__ import annotations

import asyncio
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from jarvis_voice import agent, honesty, lean  # noqa: E402


def _folder(case: unittest.TestCase) -> str:
    folder = tempfile.mkdtemp()
    case.addCleanup(shutil.rmtree, folder, True)
    return folder


def _notes(folder: str) -> list[str]:
    return sorted(p.name for p in Path(folder).glob("*.md") if p.name != lean.MEMORY_INDEX)


class TestAsksToForget(unittest.TestCase):
    def test_asks(self) -> None:
        for line in (
            "amar priyo rong bhule jao",
            "amar priyo phol bhule jaw",
            "Amar boner naam ta bhule jaao please",
            "amar priyo rong mone rekho na",
            "আমার প্রিয় রং ভুলে যাও",
            "আমার প্রিয় ফল মনে রেখো না",
            "Forget my favourite colour.",
            "Jarvis, forget my sister's name",
            "please forget my birthday",
            "Can you forget my address?",
            "Delete my favourite colour from your memory.",
            "amar phone number ta muche dao",
        ):
            self.assertTrue(lean.asks_to_forget(line), line)

    def test_not_asks(self) -> None:
        for line in (
            "Don't forget my sister's birthday.",
            "I forgot my keys at home.",
            "mone rakho amar priyo phol aam",
            "amar birthday bhule jaben na",
            "What is my favourite fruit?",
            "Remove the tab.",
            "",
        ):
            self.assertFalse(lean.asks_to_forget(line), line)


class TestForgetQuery(unittest.TestCase):
    def test_banglish_words_get_english(self) -> None:
        query = lean.forget_query("amar priyo rong bhule jao")
        self.assertIn("rong", query)
        self.assertIn("colour", query)
        self.assertNotIn("bhule", query)
        self.assertNotIn("jao", query)

    def test_suffixes_and_bengali(self) -> None:
        self.assertIn("sister", lean.forget_query("amar boner naam ta bhule jao"))
        self.assertIn("name", lean.forget_query("amar boner naam ta bhule jao"))
        query = lean.forget_query("আমার প্রিয় ফল ভুলে যাও")
        self.assertIn("fruit", query)
        self.assertNotIn("ভুলে", query)

    def test_english(self) -> None:
        query = lean.forget_query("Jarvis, please forget my favourite colour.")
        self.assertNotIn("forget", query.lower())
        self.assertIn("colour", query)


class TestForgetFromLine(unittest.TestCase):
    def test_deletes_the_one_clear_note(self) -> None:
        folder = _folder(self)
        lean.save_memory(folder, "Their favourite colour is teal.")
        lean.save_memory(folder, "Their favourite food is biryani.")
        deleted, text = lean.forget_from_line(folder, "amar priyo rong bhule jao")
        self.assertTrue(deleted, text)
        self.assertEqual(_notes(folder), ["favourite_food_biryani.md"])
        self.assertNotIn("teal", Path(folder, "MEMORY.md").read_text(encoding="utf-8"))

    def test_banglish_note_word_for_word(self) -> None:
        folder = _folder(self)
        lean.save_memory(folder, 'They said: "amar priyo phol aam"')
        lean.save_memory(folder, "Their favourite colour is teal.")
        self.assertTrue(lean.forget_from_line(folder, "amar priyo phol bhule jao")[0])
        self.assertEqual(_notes(folder), ["favourite_colour_teal.md"])

    def test_generic_words_alone_delete_nothing(self) -> None:
        # Only a colour note is saved; "my favourite fruit" must not delete it for sharing "favourite".
        folder = _folder(self)
        lean.save_memory(folder, "Their favourite colour is teal.")
        deleted, text = lean.forget_from_line(folder, "amar priyo phol bhule jao")
        self.assertFalse(deleted, text)
        self.assertEqual(_notes(folder), ["favourite_colour_teal.md"])
        self.assertFalse(lean.forget_from_line(folder, "amar priyo jinis ta bhule jao")[0])
        self.assertEqual(_notes(folder), ["favourite_colour_teal.md"])

    def test_unclear_match_deletes_nothing(self) -> None:
        folder = _folder(self)
        lean.save_memory(folder, "Their favourite colour is teal.")
        lean.save_memory(folder, "Their car colour is red.")
        deleted, text = lean.forget_from_line(folder, "amar rong bhule jao")
        self.assertFalse(deleted)
        self.assertIn("Several notes match", text)
        self.assertEqual(len(_notes(folder)), 2)

    def test_empty_or_no_folder(self) -> None:
        self.assertFalse(lean.forget_from_line("", "amar priyo rong bhule jao")[0])
        self.assertFalse(lean.forget_from_line(_folder(self), "bhule jao")[0])

    def test_tool_forget_is_unchanged_without_strict(self) -> None:
        folder = _folder(self)
        lean.save_memory(folder, "Their favourite colour is teal.")
        ok, text = lean.forget_memory(folder, "favourite")
        self.assertTrue(ok)
        self.assertTrue(text.startswith(lean.FORGET_DONE))


class TestForgotClaim(unittest.TestCase):
    def test_claims_only_when_asked_to_forget(self) -> None:
        for text in ("Done, I've forgotten your favourite colour.", "Okay, bhule gelam.", "Removed it from memory.",
                     "ঠিক আছে, মুছে দিলাম।", "I'll forget that.", "Gone.", "Noted.", "Done, Sir.",
                     # Probe 8 Dec: said with nothing deleted ("already" is no earlier turn here).
                     "Mone rakho amar priyo phol bhule jao — I’ve already forgotten that."):
            self.assertEqual(honesty.find_claim(text, asked_to_forget=True), honesty.FORGOT, text)
        self.assertEqual(honesty.find_claim("Noted, I'll keep that in mind for the trip."), "")
        self.assertEqual(honesty.find_claim("I've already forgotten that.", asked_to_forget=False), "")
        self.assertEqual(honesty.find_claim("Sorry, I forgot to mention the time."), "")
        self.assertEqual(honesty.find_claim("I couldn't find that, nothing was deleted.", asked_to_forget=True), "")
        self.assertEqual(honesty.find_claim("Which one should I forget?", asked_to_forget=True), "")

    def test_honest_line_script(self) -> None:
        self.assertIn("nothing was deleted", honesty.honest_line(honesty.FORGOT, "Done, forgotten."))
        self.assertIn("muchini", honesty.honest_line(honesty.FORGOT, "Okay, bhule gelam."))
        self.assertIn("মুছিনি", honesty.honest_line(honesty.FORGOT, "মুছে দিলাম।"))
        self.assertEqual(honesty.first_kind(honesty.Held("x", {honesty.FORGOT})), honesty.FORGOT)

    def test_guard_holds_then_releases_on_a_real_delete(self) -> None:
        guard = honesty.ClaimGuard(asked_to_forget=True)
        self.assertEqual(guard.feed("Okay, bhule gelam. "), "")
        guard.end_block()
        self.assertEqual(guard.tool_ran(frozenset({honesty.FORGOT})), "Okay, bhule gelam. ")
        self.assertIsNone(guard.settle())

    def test_lean_forget_tool_name_does_not_count_by_itself(self) -> None:
        # A forget that matched nothing still "succeeds": only a real deletion makes the claim true (agent.py).
        self.assertNotIn(honesty.FORGOT, honesty.kinds_for_tool(lean.LEAN_PREFIX + lean.FORGET_TOOL))


def _brain(memory_dir: str, line: str, lean_on: bool = True):
    brain = agent.AgentBrain.__new__(agent.AgentBrain)
    brain._config = agent.AgentConfig(model="m", system_prompt="p", env={}, cwd=".", memory_dir=memory_dir)
    brain._config.lean = object() if lean_on else None
    brain._typed = lean.TypedRemember(forget=True)
    brain._turn_line = line
    brain._lean_forget_ran = False
    brain._claims = honesty.ClaimGuard(asked_to_forget=True)
    brain.made_true = []

    async def claims(kinds) -> None:
        brain.made_true.append(kinds)
        brain._claims.tool_ran(kinds)

    brain._claims_made_true = claims
    return brain


@unittest.skipUnless(hasattr(agent.AgentBrain, "_forget_from_line"), "agent.py forget-from-line not wired")
class TestAgentForgetFromLine(unittest.TestCase):
    def test_deletes_and_makes_the_claim_true(self) -> None:
        folder = _folder(self)
        lean.save_memory(folder, "Their favourite fruit is mango.")
        lean.save_memory(folder, "Their favourite colour is teal.")
        brain = _brain(folder, "amar priyo phol bhule jao")
        brain._claims.feed("Okay, bhule gelam.")
        brain._claims.end_block()
        self.assertTrue(asyncio.run(brain._forget_from_line()))
        self.assertEqual(_notes(folder), ["favourite_colour_teal.md"])
        self.assertEqual(brain.made_true, [frozenset({honesty.FORGOT})])
        self.assertIsNone(brain._claims.settle())  # the claim was true: said as it was

    def test_unclear_keeps_the_claim_held(self) -> None:
        folder = _folder(self)
        lean.save_memory(folder, "Their favourite colour is teal.")
        brain = _brain(folder, "amar priyo phol bhule jao")
        brain._claims.feed("Okay, bhule gelam.")
        brain._claims.end_block()
        self.assertFalse(asyncio.run(brain._forget_from_line()))
        self.assertEqual(_notes(folder), ["favourite_colour_teal.md"])
        held = brain._claims.settle()
        self.assertIsNotNone(held)
        self.assertIn("muchini", honesty.honest_line(honesty.first_kind(held), held.text))

    def test_skipped_when_a_forget_ran_or_not_lean_or_not_asked(self) -> None:
        folder = _folder(self)
        lean.save_memory(folder, "Their favourite colour is teal.")
        ran = _brain(folder, "amar priyo rong bhule jao")
        ran._lean_forget_ran = True
        self.assertFalse(asyncio.run(ran._forget_from_line()))
        off = _brain(folder, "amar priyo rong bhule jao", lean_on=False)
        self.assertFalse(asyncio.run(off._forget_from_line()))
        other = _brain(folder, "What is my favourite colour?")
        self.assertFalse(asyncio.run(other._forget_from_line()))
        self.assertEqual(_notes(folder), ["favourite_colour_teal.md"])
        # Runs once per turn.
        once = _brain(folder, "amar priyo rong bhule jao")
        self.assertTrue(asyncio.run(once._forget_from_line()))
        self.assertFalse(asyncio.run(once._forget_from_line()))

    def test_typed_forget_counts_as_a_forget(self) -> None:
        folder = _folder(self)
        lean.save_memory(folder, "Their favourite colour is teal.")
        lean.save_memory(folder, "Their favourite food is biryani.")
        brain = _brain(folder, "amar priyo rong bhule jao")
        brain._typed.feed('forget(query="favourite")\nOk.')
        brain._typed.finish()
        asyncio.run(brain._forget_typed())  # several match: nothing deleted, but the model did try
        self.assertTrue(brain._lean_forget_ran)
        self.assertFalse(asyncio.run(brain._forget_from_line()))
        self.assertEqual(len(_notes(folder)), 2)

    def test_tool_handler_makes_the_claim_true_only_on_delete(self) -> None:
        folder = _folder(self)
        lean.save_memory(folder, "Their favourite colour is teal.")
        brain = _brain(folder, "Forget my favourite food.")
        handler = brain._forget_tool().handler
        asyncio.run(handler({"query": "food"}))
        self.assertTrue(brain._lean_forget_ran)
        self.assertEqual(brain.made_true, [])
        asyncio.run(handler({"query": "favourite colour"}))
        self.assertEqual(brain.made_true, [frozenset({honesty.FORGOT})])


if __name__ == "__main__":
    unittest.main()

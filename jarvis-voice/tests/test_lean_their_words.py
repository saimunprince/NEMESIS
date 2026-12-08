"""Lean mode: a Banglish / Bangla "remember" keeps their own words (lean.fact_with_their_words), and a
save or delete during the talk reaches the next turn (lean.memory_news_note), as the CLI never
refreshes the MEMORY.md it put into the notebook's first message.

    python -m unittest tests.test_lean_their_words -v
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

LINE = "mone rakho amar priyo phol aam"


def _folder(case: unittest.TestCase) -> str:
    folder = tempfile.mkdtemp()
    case.addCleanup(shutil.rmtree, folder, True)
    return folder


class TestFactWithTheirWords(unittest.TestCase):
    def test_lossy_translation_is_replaced_by_their_words(self) -> None:
        # Live run 8 Dec: fruit became food and mango was lost.
        fact = lean.fact_with_their_words("Their favourite food is phol aam.", LINE)
        self.assertEqual(fact, 'They said: "amar priyo phol aam" (phol: fruit, aam: mango)')
        self.assertNotIn("food", fact)

    def test_good_translation_kept_with_their_words(self) -> None:
        self.assertEqual(
            lean.fact_with_their_words("Their favourite fruit is mango.", LINE),
            'Their favourite fruit is mango (they said: "amar priyo phol aam").',
        )
        # "naam" alone does not make a fact lossy.
        self.assertEqual(
            lean.fact_with_their_words("Their brother is Karim.", "amar bhai er naam Karim, mone rekho"),
            'Their brother is Karim (they said: "amar bhai er naam Karim").',
        )

    def test_unknown_words_keep_the_fact_and_add_their_words(self) -> None:
        self.assertEqual(
            lean.fact_with_their_words("Their favourite singer is Habib.", "mone rakho amar priyo shilpi Habib"),
            'Their favourite singer is Habib (they said: "amar priyo shilpi Habib").',
        )

    def test_bangla_script(self) -> None:
        fact = lean.fact_with_their_words("Their favourite food is mango.", "মনে রাখো আমার প্রিয় ফল আম")
        self.assertEqual(fact, 'They said: "আমার প্রিয় ফল আম" (ফল: fruit, আম: mango)')

    def test_english_or_already_their_words_untouched(self) -> None:
        self.assertEqual(lean.fact_with_their_words("Their favourite colour is teal.", "Remember my favourite colour is teal"), "Their favourite colour is teal.")
        same = lean.fact_from_line(LINE)
        self.assertEqual(lean.fact_with_their_words(same, LINE), same)
        self.assertEqual(lean.fact_with_their_words("", LINE), "")
        self.assertEqual(lean.fact_with_their_words("Their favourite fruit is mango.", "mone rakho"), "Their favourite fruit is mango.")

    def test_glosses(self) -> None:
        self.assertEqual(lean.glosses("amar priyo phol aam"), [("phol", "fruit"), ("aam", "mango")])
        self.assertEqual(lean.glosses("amar priyo rong lal"), [("rong", "colour"), ("lal", "red")])
        self.assertEqual(lean.glosses("boner naam"), [("boner", "sister"), ("naam", "name")])
        self.assertEqual(lean.glosses("hello there"), [])

    def test_forget_query_knows_the_new_words(self) -> None:
        self.assertIn("mango", lean.forget_query("aam bhule jao"))


class TestRecallFindsTheirWords(unittest.TestCase):
    def test_recall_fruit_finds_banglish_note(self) -> None:
        folder = _folder(self)
        lean.save_memory(folder, lean.fact_with_their_words("Their favourite food is phol aam.", LINE))
        lean.save_memory(folder, "Their sister's name is Rina.")
        found, text = lean.recall_memory(folder, "favourite fruit")
        self.assertTrue(found)
        self.assertIn("amar priyo phol aam", text)
        self.assertNotIn("Rina", text)

    def test_recall_glosses_an_old_note_saved_without_english(self) -> None:
        folder = _folder(self)
        lean.save_memory(folder, 'They said: "amar priyo phol aam"')
        self.assertIn("phol aam", lean.recall_memory(folder, "fruit")[1])
        self.assertIn("phol aam", lean.recall_memory(folder, "mango")[1])
        self.assertIn("Nothing in memory", lean.recall_memory(folder, "colour")[1])


class TestMemoryNews(unittest.TestCase):
    def test_change_from_tool_text(self) -> None:
        folder = _folder(self)
        _, saved = lean.save_memory(folder, "Their favourite colour is teal.")
        self.assertEqual(lean.memory_change(saved), ("saved", "Their favourite colour is teal."))
        _, again = lean.save_memory(folder, "Their favourite colour is teal.")
        self.assertIsNone(lean.memory_change(again))
        _, gone = lean.forget_memory(folder, "favourite colour")
        self.assertEqual(lean.memory_change(gone), ("deleted", "Their favourite colour is teal."))
        self.assertIsNone(lean.memory_change(lean.forget_memory(folder, "colour")[1]))
        self.assertIsNone(lean.memory_change(None))

    def test_note(self) -> None:
        self.assertEqual(lean.memory_news_note([]), "")
        note = lean.memory_news_note([("saved", "Their favourite fruit is mango."), ("deleted", "Their favourite colour is teal.")])
        self.assertTrue(note.startswith("[Engine note, not their words:"))
        self.assertIn("Saved — Their favourite fruit is mango", note)
        self.assertIn("Deleted — Their favourite colour is teal", note)
        many = lean.memory_news_note([("saved", f"fact {n}") for n in range(20)])
        self.assertNotIn("fact 0 ", many + " ")
        self.assertIn("fact 19", many)


def _brain(memory_dir: str, line: str = LINE):
    brain = agent.AgentBrain.__new__(agent.AgentBrain)
    brain._config = agent.AgentConfig(model="m", system_prompt="p", env={}, cwd=".", memory_dir=memory_dir)
    brain._config.lean = object()
    brain._typed = lean.TypedRemember(forget=True)
    brain._lean_claimed = False
    brain._memory_saved = False
    brain._lean_forget_ran = False
    brain._claims = honesty.ClaimGuard(asked_to_remember=bool(agent.REMEMBER_ASK.search(line)))
    brain._turn_line = line
    brain._lean_news = []

    async def claims(kinds) -> None:
        pass

    brain._claims_made_true = claims
    return brain


class TestAgentWiring(unittest.TestCase):
    def test_remember_tool_saves_their_words_and_notes_the_change(self) -> None:
        folder = _folder(self)
        brain = _brain(folder)
        out = asyncio.run(brain._remember_tool().handler({"fact": "Their favourite food is phol aam."}))
        self.assertIn("phol: fruit, aam: mango", out["content"][0]["text"])
        self.assertNotIn("food", Path(folder, "MEMORY.md").read_text(encoding="utf-8"))
        self.assertEqual(brain._lean_news, [("saved", 'They said: "amar priyo phol aam" (phol: fruit, aam: mango)')])

    def test_typed_remember_saves_their_words(self) -> None:
        folder = _folder(self)
        brain = _brain(folder)
        brain._typed.feed('remember(fact="Their favourite food is phol aam.")\nNoted.')
        brain._typed.finish()
        asyncio.run(brain._save_typed())
        self.assertIn("aam: mango", Path(folder, "MEMORY.md").read_text(encoding="utf-8"))
        self.assertEqual(len(brain._lean_news), 1)

    def test_english_line_fact_untouched(self) -> None:
        folder = _folder(self)
        brain = _brain(folder, "Remember that my favourite colour is teal.")
        asyncio.run(brain._remember_tool().handler({"fact": "Their favourite colour is teal."}))
        self.assertIn("— Their favourite colour is teal.\n", Path(folder, "MEMORY.md").read_text(encoding="utf-8"))

    def test_not_asked_to_remember_fact_untouched(self) -> None:
        folder = _folder(self)
        brain = _brain(folder, "amar priyo phol aam")
        asyncio.run(brain._remember_tool().handler({"fact": "Their favourite fruit is mango."}))
        self.assertIn("— Their favourite fruit is mango.\n", Path(folder, "MEMORY.md").read_text(encoding="utf-8"))

    def test_forgets_are_noted_too(self) -> None:
        folder = _folder(self)
        lean.save_memory(folder, "Their favourite colour is teal.")
        lean.save_memory(folder, "Their favourite food is biryani.")
        brain = _brain(folder, "Forget my favourite colour.")
        asyncio.run(brain._forget_tool().handler({"query": "favourite colour"}))
        self.assertEqual(brain._lean_news, [("deleted", "Their favourite colour is teal.")])
        brain = _brain(folder, "amar priyo khabar bhule jao")
        self.assertTrue(asyncio.run(brain._forget_from_line()))
        self.assertEqual(brain._lean_news, [("deleted", "Their favourite food is biryani.")])

    def test_save_from_line_noted(self) -> None:
        folder = _folder(self)
        brain = _brain(folder)
        brain._lean_claimed = True
        self.assertTrue(asyncio.run(brain._save_from_line()))
        self.assertEqual(brain._lean_news[0][0], "saved")

    def test_next_line_carries_the_note_once_and_a_new_process_clears_it(self) -> None:
        brain = _brain(_folder(self))
        brain._lean_news = [("saved", "Their favourite fruit is mango.")]
        sent: list[str] = []

        async def send(client, query, *, line, mid_job) -> None:
            sent.append(query)

        brain._send_turn = send
        brain._ready = asyncio.Event()
        brain._ready.set()
        brain._client = object()
        brain._lost = ""
        brain._closed = False
        brain._unheard = False
        brain._user_lines = 0
        brain._first_line_at = 0.0
        asyncio.run(brain.say("What is my favourite fruit?"))
        asyncio.run(brain.say("Thanks."))
        self.assertTrue(sent[0].startswith("What is my favourite fruit?\n\n[Engine note, not their words:"))
        self.assertIn("Saved — Their favourite fruit is mango", sent[0])
        self.assertEqual(sent[1], "Thanks.")
        brain._lean_news = [("saved", "x")]
        brain._config.lean = None
        asyncio.run(brain.say("Hi."))
        self.assertEqual(sent[2], "Hi.")  # full setup: no note

    def test_options_clears_the_news(self) -> None:
        source = Path(agent.__file__).read_text(encoding="utf-8")
        start = source.index("    def _options(self) -> ClaudeAgentOptions:")
        self.assertIn("self._lean_news = []", source[start:start + 400])


if __name__ == "__main__":
    unittest.main()

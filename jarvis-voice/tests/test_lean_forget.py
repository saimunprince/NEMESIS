"""Lean mode's `forget` tool (lean.forget_memory), a typed `forget(...)`, and the engine's own save
from their line (lean.fact_from_line / TypedRemember.claimed).

Run from jarvis-voice/ with the engine's venv:

    python -m unittest tests.test_lean_forget -v
"""

from __future__ import annotations

import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from jarvis_voice import config, lean  # noqa: E402
from test_lean import ClearCache, _settings  # noqa: E402


def _folder(case: unittest.TestCase, *facts: str) -> Path:
    folder = tempfile.mkdtemp()
    case.addCleanup(shutil.rmtree, folder, True)
    for fact in facts:
        ok, _ = lean.save_memory(folder, fact)
        case.assertTrue(ok)
    return Path(folder)


def _notes(folder: Path) -> list[str]:
    return sorted(p.name for p in folder.glob("*.md") if p.name != lean.MEMORY_INDEX)


class TestForgetMemory(unittest.TestCase):
    def test_deletes_the_best_match_and_its_index_line(self) -> None:
        folder = _folder(self, "Their favourite colour is teal.", "Their favourite food is biryani.")
        ok, text = lean.forget_memory(str(folder), "favourite colour")
        self.assertTrue(ok)
        self.assertIn("Deleted from memory: Their favourite colour is teal.", text)
        self.assertEqual(_notes(folder), ["favourite_food_biryani.md"])
        index = (folder / lean.MEMORY_INDEX).read_text(encoding="utf-8")
        self.assertNotIn("teal", index)
        self.assertIn("— Their favourite food is biryani.", index)

    def test_several_equal_matches_delete_nothing_and_ask(self) -> None:
        folder = _folder(self, "Their favourite colour is teal.", "Their favourite food is biryani.")
        before = (folder / lean.MEMORY_INDEX).read_text(encoding="utf-8")
        ok, text = lean.forget_memory(str(folder), "my favourite thing")
        self.assertTrue(ok)
        self.assertIn("nothing was deleted", text)
        self.assertIn("Ask them which one", text)
        self.assertIn("(favourite_colour_teal.md)", text)
        self.assertIn("(favourite_food_biryani.md)", text)
        self.assertEqual(len(_notes(folder)), 2)
        self.assertEqual((folder / lean.MEMORY_INDEX).read_text(encoding="utf-8"), before)

    def test_file_name_picks_that_note(self) -> None:
        folder = _folder(self, "Their favourite colour is teal.", "Their favourite food is biryani.")
        ok, text = lean.forget_memory(str(folder), "favourite_food_biryani.md")
        self.assertTrue(ok)
        self.assertIn("biryani", text)
        self.assertEqual(_notes(folder), ["favourite_colour_teal.md"])
        # And by stem.
        ok, _ = lean.forget_memory(str(folder), "favourite_colour_teal")
        self.assertTrue(ok)
        self.assertEqual(_notes(folder), [])
        self.assertEqual((folder / lean.MEMORY_INDEX).read_text(encoding="utf-8").strip(), "")

    def test_frontmatter_words_do_not_match(self) -> None:
        # Every note has "name:" in its frontmatter: "name" alone must not tie them all.
        folder = _folder(self, "Their sister's name is Rina.", "Their favourite food is biryani.")
        ok, text = lean.forget_memory(str(folder), "sister's name")
        self.assertTrue(ok, text)
        self.assertEqual(_notes(folder), ["favourite_food_biryani.md"])

    def test_no_match_deletes_nothing(self) -> None:
        folder = _folder(self, "Their favourite colour is teal.")
        ok, text = lean.forget_memory(str(folder), "car")
        self.assertTrue(ok)
        self.assertIn("nothing was deleted", text)
        self.assertEqual(len(_notes(folder)), 1)
        # "forget" / "memory" are not words to match on.
        ok, text = lean.forget_memory(str(folder), "forget memory")
        self.assertIn("nothing was deleted", text)
        self.assertEqual(len(_notes(folder)), 1)

    def test_no_folder_or_empty_query(self) -> None:
        self.assertFalse(lean.forget_memory("", "teal")[0])
        folder = _folder(self, "Their favourite colour is teal.")
        ok, text = lean.forget_memory(str(folder), "   ")
        self.assertFalse(ok)
        self.assertIn("Nothing was deleted", text)

    def test_index_never_deleted(self) -> None:
        folder = _folder(self, "Their favourite colour is teal.")
        lean.forget_memory(str(folder), "MEMORY.md")
        self.assertTrue((folder / lean.MEMORY_INDEX).exists())

    def test_other_index_lines_kept_word_for_word(self) -> None:
        folder = _folder(self, "Their favourite colour is teal.")
        index = folder / lean.MEMORY_INDEX
        index.write_text("# Memory\n\n- [Hand](hand.md) — written by hand\n" + index.read_text(encoding="utf-8"), encoding="utf-8")
        lean.forget_memory(str(folder), "teal")
        self.assertEqual(index.read_text(encoding="utf-8"), "# Memory\n\n- [Hand](hand.md) — written by hand\n")

    def test_description_is_short(self) -> None:
        self.assertLessEqual(len(lean.FORGET_DESCRIPTION), 60)
        self.assertEqual(lean.FORGET_SCHEMA["required"], ["query"])


class TestLeanPlanForget(ClearCache):
    BUILTIN = ["PowerShell", "Read", "Write", "Edit", "TaskStop", "CronCreate", "CronList", "CronDelete"]

    def _plan(self, settings, context: int = 8192):
        with mock.patch.object(lean, "context_size", lambda url, model: (context, "server")):
            return lean.plan_for(settings, full_prompt=config.agent_system_prompt(settings), builtin_tools=list(self.BUILTIN))

    def test_rule_and_tools_line_name_forget(self) -> None:
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder, True)
        plan = self._plan(_settings(memory_dir=folder))
        self.assertIn("`forget` (delete a memory)", plan.base_prompt)
        self.assertIn("call `forget` with a few English words", plan.base_prompt)
        self.assertIn("mone rakho", plan.base_prompt)
        self.assertNotIn("forget", [t.name for t in plan.app_tools])
        self.assertLessEqual(plan.fixed_tokens + lean.TURN_ROOM, plan.budget)

    def test_no_memory_folder_no_forget(self) -> None:
        plan = self._plan(_settings())
        self.assertNotIn("`forget`", plan.base_prompt)
        self.assertEqual(plan.breakdown["memory_tools"], 0)

    def test_16k_adds_cron_and_keeps_the_memory_rule(self) -> None:
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder, True)
        plan = self._plan(_settings(memory_dir=folder), context=16384)
        self.assertIsNotNone(plan)
        self.assertEqual(plan.builtin_tools, list(lean.CRON_TOOLS))
        self.assertIn("call the `remember` tool first", plan.base_prompt)


class TestTypedForget(unittest.TestCase):
    def test_default_filter_leaves_forget_alone(self) -> None:
        f = lean.TypedRemember()
        out = f.feed('forget(query="favourite colour")\nDone.') + f.finish()
        self.assertIn("forget(", out)
        self.assertEqual(f.forgets, [])

    def test_forget_flag_takes_it_out(self) -> None:
        f = lean.TypedRemember(forget=True)
        out = ""
        for piece in ("Of course. for", "get(query=\"favourite ", "colour\")\nIt is gone."):
            out += f.feed(piece)
        out += f.finish()
        self.assertEqual(f.forgets, ["favourite colour"])
        self.assertEqual(f.facts, [])
        self.assertEqual(out, "Of course. It is gone.")

    def test_forget_flag_still_takes_remember(self) -> None:
        f = lean.TypedRemember(forget=True)
        out = f.feed('remember(fact="Their dog is Max.")\nNoted.') + f.finish()
        self.assertEqual((f.facts, f.forgets, out), (["Their dog is Max."], [], "Noted."))

    def test_bare_note_name(self) -> None:
        # As hunter-fast typed it (probe 7 Dec).
        f = lean.TypedRemember(forget=True)
        out = f.feed("forget(favourite_colour_teal)\n\nNoted.") + f.finish()
        self.assertEqual((f.forgets, out), (["favourite_colour_teal"], "\nNoted."))

    def test_plain_word_forget_is_spoken(self) -> None:
        f = lean.TypedRemember(forget=True)
        out = f.feed("I will never forget (that day) with you.") + f.finish()
        self.assertEqual(out, "I will never forget (that day) with you.")


class TestSaveFromTheirLine(unittest.TestCase):
    def test_english_turned_to_third_person(self) -> None:
        cases = {
            "My sister's name is Rina, remember that.": "Their sister's name is Rina.",
            "Remember that my favourite colour is teal.": "Their favourite colour is teal.",
            "Jarvis, please remember I am allergic to peanuts": "They are allergic to peanuts.",
            "Don't forget that I'm vegetarian!": "They're vegetarian.",
        }
        for line, fact in cases.items():
            self.assertEqual(lean.fact_from_line(line), fact, line)

    def test_banglish_and_bangla_kept_word_for_word(self) -> None:
        # Word for word; the glossary's English for known topic words rides along.
        self.assertEqual(lean.fact_from_line("mone rakho amar priyo rong teal"), 'They said: "amar priyo rong teal" (rong: colour)')
        self.assertEqual(lean.fact_from_line("amar bhai er naam Karim, mone rekho"), 'They said: "amar bhai er naam Karim" (bhai: brother, naam: name)')
        self.assertEqual(lean.fact_from_line("মনে রাখো আমার প্রিয় খাবার বিরিয়ানি"), 'They said: "আমার প্রিয় খাবার বিরিয়ানি" (খাবার: food)')
        self.assertEqual(lean.fact_from_line("আমার জন্মদিন ১২ মার্চ, মনে রেখো"), 'They said: "আমার জন্মদিন ১২ মার্চ" (জন্মদিন: birthday)')

    def test_nothing_left_is_empty(self) -> None:
        for line in ("remember this", "mone rakho", "", None, "Remember that."):
            self.assertEqual(lean.fact_from_line(line), "", line)

    def test_round_trip_saves_and_secrets_still_refused(self) -> None:
        folder = _folder(self)
        ok, text = lean.save_memory(str(folder), lean.fact_from_line("mone rakho amar priyo rong teal"))
        self.assertTrue(ok, text)
        self.assertIn('amar priyo rong teal', (folder / lean.MEMORY_INDEX).read_text(encoding="utf-8"))
        # The secret itself never reaches the file: it is masked and the rest kept, as the app does
        # (tests/test_memory_secrets.py); a line that is only a secret is still refused.
        ok, text = lean.save_memory(str(folder), lean.fact_from_line("Remember my password is hunter2"))
        self.assertTrue(ok, text)
        self.assertNotIn("hunter2", text)
        self.assertNotIn("hunter2", "".join(p.read_text(encoding="utf-8") for p in folder.iterdir()))
        ok, _ = lean.save_memory(str(folder), "4111 1111 1111 1111")
        self.assertFalse(ok)

    def test_claimed_flag(self) -> None:
        for reply, claimed in (
            ("Remembered: Their sister's name is Rina.\nNoted.", True),
            ("Ji Sir, mone rakhlam.", True),
            ("জি স্যার, মনে রাখলাম।", True),
            ("Teal is a lovely colour, Sir.", False),
        ):
            f = lean.TypedRemember()
            for i in range(0, len(reply), 4):  # streamed in small pieces
                f.feed(reply[i:i + 4])
            f.finish()
            self.assertEqual(f.claimed, claimed, reply)


if __name__ == "__main__":
    unittest.main()

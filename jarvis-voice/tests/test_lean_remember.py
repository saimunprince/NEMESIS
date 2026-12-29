"""Lean mode's `remember` tool (lean.save_memory) and the lean script rule.

A small model (hunter-fast, 8k) never called Write when "remember ..." was a session's first
line; lean mode with a memory folder gives it a one-argument `remember` that writes the note
and its MEMORY.md line itself. And the lean prompt's Bangla script rule carries no quoted
Bengali example: with one, English questions got Bengali-script replies.

Run from jarvis-voice/ with the engine's venv:

    python -m unittest tests.test_lean_remember -v
"""

from __future__ import annotations

import asyncio
import re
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


def _folder(case: unittest.TestCase) -> str:
    folder = tempfile.mkdtemp()
    case.addCleanup(shutil.rmtree, folder, True)
    return folder


class TestSaveMemory(unittest.TestCase):
    def test_writes_note_with_frontmatter_and_index_line(self) -> None:
        folder = _folder(self)
        ok, text = lean.save_memory(folder, "  Their favourite colour is   teal. ")
        self.assertTrue(ok)
        self.assertIn("Their favourite colour is teal.", text)
        note = Path(folder, "favourite_colour_teal.md").read_text(encoding="utf-8")
        self.assertTrue(note.startswith("---\nname: favourite-colour-teal\n"))
        self.assertIn('description: "Their favourite colour is teal."', note)
        self.assertIn("  type: user\n", note)
        self.assertTrue(note.rstrip().endswith("Their favourite colour is teal."))
        index = Path(folder, "MEMORY.md").read_text(encoding="utf-8")
        self.assertEqual(index, "- [Favourite colour teal](favourite_colour_teal.md) — Their favourite colour is teal.\n")

    def test_appends_to_an_existing_index_without_a_final_newline(self) -> None:
        folder = _folder(self)
        Path(folder, "MEMORY.md").write_text("- [Name](name.md) — They are Alex.", encoding="utf-8")
        self.assertTrue(lean.save_memory(folder, "They live in Dhaka.")[0])
        lines = Path(folder, "MEMORY.md").read_text(encoding="utf-8").splitlines()
        self.assertEqual(lines[0], "- [Name](name.md) — They are Alex.")
        self.assertEqual(lines[1], "- [Live dhaka](live_dhaka.md) — They live in Dhaka.")

    def test_same_fact_twice_is_not_duplicated(self) -> None:
        folder = _folder(self)
        lean.save_memory(folder, "Their favourite colour is teal.")
        ok, text = lean.save_memory(folder, "Their favourite colour is teal.")
        self.assertTrue(ok)
        self.assertIn("Already", text)
        self.assertEqual(len(list(Path(folder).glob("*.md"))), 2)  # the note + MEMORY.md

    def test_name_clash_gets_a_new_file(self) -> None:
        folder = _folder(self)
        lean.save_memory(folder, "Their favourite colour is teal.")
        lean.save_memory(folder, "Their favourite colour: teal!")
        self.assertTrue(Path(folder, "favourite_colour_teal_2.md").exists())
        self.assertEqual(len(Path(folder, "MEMORY.md").read_text(encoding="utf-8").splitlines()), 2)

    def test_creates_a_missing_folder(self) -> None:
        folder = str(Path(_folder(self), "new", "memory"))
        self.assertTrue(lean.save_memory(folder, "They like tea.")[0])
        self.assertTrue(Path(folder, "MEMORY.md").exists())

    def test_refusals(self) -> None:
        folder = _folder(self)
        self.assertFalse(lean.save_memory("", "They like tea.")[0])
        self.assertFalse(lean.save_memory(folder, "   ")[0])
        self.assertFalse(lean.save_memory(folder, None)[0])
        # A line that is only a secret, or that names one the mask does not find, is refused. A secret
        # inside a line is masked and the rest kept, as the app does (tests/test_memory_secrets.py).
        for secret in ("4111 1111 1111 1111", "They forgot their password.", "Their number is 1234 5678 9012 3456 7."):
            ok, text = lean.save_memory(folder, secret)
            self.assertFalse(ok, secret)
            self.assertIn("never go into memory", text)
        self.assertEqual(list(Path(folder).iterdir()), [])
        for secret, value in (("Their password is hunter2.", "hunter2"), ("Their OTP is 4411.", "4411"),
                              ("Their card is 4111 1111 1111 1111.", "4111")):
            ok, text = lean.save_memory(folder, secret)
            self.assertTrue(ok, secret)
            self.assertNotIn(value, text)
            self.assertIn("[redacted ", text)
        self.assertNotIn("hunter2", "".join(p.read_text(encoding="utf-8") for p in Path(folder).iterdir()))

    def test_long_fact_is_cut_and_name_is_safe(self) -> None:
        folder = _folder(self)
        ok, _ = lean.save_memory(folder, "../../x " + "word " * 400)
        self.assertTrue(ok)
        names = [p.name for p in Path(folder).iterdir()]
        self.assertTrue(all(re.fullmatch(r"[a-z0-9_]+\.md|MEMORY\.md", name) for name in names), names)
        index = Path(folder, "MEMORY.md").read_text(encoding="utf-8")
        self.assertLess(len(index), lean.MAX_FACT_CHARS + 100)

    def test_note_name_skips_filler_words(self) -> None:
        self.assertEqual(lean._note_name("The user's mother is called Rina."), "mother_called_rina")
        self.assertEqual(lean._note_name("!!!"), "note")


class TestLeanPlanMemory(ClearCache):
    BUILTIN = ["PowerShell", "Read", "Write", "Edit", "TaskStop"]

    def _plan(self, settings):
        with mock.patch.object(lean, "context_size", lambda url, model: (8192, "server")):
            return lean.plan_for(settings, full_prompt=config.agent_system_prompt(settings), builtin_tools=list(self.BUILTIN))

    def test_memory_folder_gets_remember_and_recall(self) -> None:
        plan = self._plan(_settings(memory_dir=_folder(self)))
        self.assertEqual(plan.builtin_tools, [])
        self.assertIn("`remember` (save a memory), `recall` (look in your memory), `forget` (delete a memory)", plan.base_prompt)
        self.assertEqual(plan.base_prompt.count("`remember`"), 1 + plan.base_prompt.count("call the `remember`"))
        self.assertEqual(plan.breakdown["memory_tools"], lean.REMEMBER_TOOL_TOKENS + lean.RECALL_TOOL_TOKENS + lean.FORGET_TOOL_TOKENS)
        self.assertNotIn("recall", [t.name for t in plan.app_tools])

    def test_no_memory_folder_no_remember_tool(self) -> None:
        plan = self._plan(_settings())
        self.assertEqual(plan.breakdown["memory_tools"], 0)
        self.assertNotIn("`remember` (save a memory)", plan.base_prompt)

    def test_script_rule_has_no_quoted_example(self) -> None:
        for script in ("bengali", "roman"):
            settings = _settings(memory_dir=_folder(self))
            settings.voice.script = script
            plan = self._plan(settings)
            self.assertIn(lean.LEAN_SCRIPT_RULES[script], plan.base_prompt)
            self.assertIsNone(re.search(r"[\u0980-\u09FF]", plan.base_prompt), script)
            self.assertNotIn("ekhoni korchi", plan.base_prompt)


def _brain(memory_dir: str, lean_on: bool = True):
    from jarvis_voice import agent

    brain = agent.AgentBrain.__new__(agent.AgentBrain)
    brain._config = agent.AgentConfig(model="m", system_prompt="p", env={}, cwd=".", memory_dir=memory_dir)
    brain._config.lean = object() if lean_on else None
    return brain


class TestAgentRememberTool(unittest.TestCase):
    def test_handler_saves_and_reports(self) -> None:
        from jarvis_voice import agent

        folder = _folder(self)
        brain = _brain(folder)
        sdk_tool = brain._remember_tool()
        result = asyncio.run(sdk_tool.handler({"fact": "They like tea."}))
        self.assertNotIn("is_error", result)
        self.assertIn("They like tea.", Path(folder, "MEMORY.md").read_text(encoding="utf-8"))
        bad = asyncio.run(sdk_tool.handler({"fact": ""}))
        self.assertTrue(bad["is_error"])

    def test_counts_as_a_memory_save_and_talk_tool(self) -> None:
        from jarvis_voice import agent

        brain = _brain("C:\\m\\")
        name = lean.LEAN_PREFIX + lean.REMEMBER_TOOL
        self.assertTrue(brain._memory_save(name, {"fact": "x"}))
        self.assertTrue(brain._talk_tool(name, {"fact": "x"}))
        self.assertTrue(brain._quick_tool(name, {"fact": "x"}))
        self.assertEqual(agent.describe_tool(name, {"fact": "x"}), "Saving to memory")
        recall = lean.LEAN_PREFIX + lean.RECALL_TOOL
        self.assertFalse(brain._memory_save(recall, {"query": "x"}))
        self.assertTrue(brain._talk_tool(recall, {"query": "x"}))
        self.assertEqual(agent.describe_tool(recall, {"query": "x"}), "Checking memory")

    def test_recall_handler(self) -> None:
        folder = _folder(self)
        lean.save_memory(folder, "Their favourite colour is teal.")
        result = asyncio.run(_brain(folder)._recall_tool().handler({"query": "favorite color"}))
        self.assertIn("Their favourite colour is teal.", result["content"][0]["text"])

    def test_typed_call_is_saved_and_not_spoken(self) -> None:
        folder = _folder(self)
        brain = _brain(folder)
        brain._typed = lean.TypedRemember()
        brain._memory_saved = False
        made_true: list[frozenset] = []

        async def claims(kinds) -> None:
            made_true.append(kinds)

        brain._claims_made_true = claims
        text = 'remember(fact="Their sister\'s name is Rina.")\nNoted.'

        async def run() -> str:
            out = ""
            for i in range(0, len(text), 4):
                piece = brain._typed.feed(text[i:i + 4])
                if brain._typed.facts:
                    await brain._save_typed()
                out += piece
            out += brain._typed.finish()
            await brain._save_typed()
            return out

        out = asyncio.run(run())
        self.assertNotIn("remember(", out)
        self.assertIn("Noted.", out)
        self.assertTrue(brain._memory_saved)
        self.assertTrue(made_true)
        self.assertIn("Their sister's name is Rina.", Path(folder, "MEMORY.md").read_text(encoding="utf-8"))

    def test_typed_filter_only_in_lean_with_memory(self) -> None:
        self.assertTrue(_brain("C:\\m\\")._typed_on())
        self.assertFalse(_brain("C:\\m\\", lean_on=False)._typed_on())
        self.assertFalse(_brain("")._typed_on())


class TestTypedRemember(unittest.TestCase):
    def _run(self, text: str, step: int) -> tuple[str, list[str]]:
        f = lean.TypedRemember()
        out = "".join(f.feed(text[i:i + step]) for i in range(0, len(text), step)) + f.finish()
        return out, f.facts

    def test_shapes(self) -> None:
        for text, fact in (
            ('remember(fact="Their favourite colour is teal.")\nNoted.', "Their favourite colour is teal."),
            ("`remember(fact='They like tea.')` Noted.", "They like tea."),
            ('mcp__lean__remember("Their dog is Max.") Done.', "Their dog is Max."),
            ('Remember(fact="Their sister\'s name is Rina.")', "Their sister's name is Rina."),
        ):
            for step in (1, 3, 50):
                out, facts = self._run(text, step)
                self.assertEqual(facts, [fact], (text, step))
                self.assertNotIn("remember(", out.lower())

    def test_ordinary_words_pass_unchanged(self) -> None:
        for text in ("I'll remember that, Sir. Remembering is easy.", "remember (this) part", "Do you remember? (yes)",
                     "remember(", "Let me remember(fact=\"never closed"):
            for step in (1, 2, 7):
                out, facts = self._run(text, step)
                self.assertEqual(out, text, (text, step))
                self.assertEqual(facts, [])


if __name__ == "__main__":
    unittest.main()

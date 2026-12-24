"""Clean-room stage 1 (agent-parts): black-box tests for agent_compact.py.

Spec: docs/cleanroom/agent-parts.md, section 3. Notebook files are written in a temp folder.
"""

from __future__ import annotations

import json
import os
import tempfile
import unittest

try:
    from jarvis_voice import agent_compact as compact

    ERROR = ""
except ImportError as error:
    compact = None
    ERROR = str(error)


def write_notebook(home: str, session: str, entries: list) -> str:
    folder = os.path.join(home, "projects", "C--Users-someone")
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, f"{session}.jsonl")
    with open(path, "w", encoding="utf-8") as handle:
        for entry in entries:
            handle.write((entry if isinstance(entry, str) else json.dumps(entry)) + "\n")
    return path


def assistant(text: str = "", usage: dict | None = None, sidechain: bool = False) -> dict:
    message = {"content": [{"type": "text", "text": text}] if text else [], "usage": usage or {}}
    return {"type": "assistant", "isSidechain": sidechain, "message": message}


@unittest.skipIf(compact is None, f"engine imports missing: {ERROR}")
class Constants(unittest.TestCase):
    def test_values(self) -> None:
        self.assertEqual(compact.COMPACT_RESERVE_TOKENS, 33_000)
        self.assertEqual(compact.COMPACT_POINT_WAIT_SECS, 10.0)
        self.assertEqual(compact.NOTEBOOK_TAIL_BYTES, 2 * 1024 * 1024)
        self.assertEqual(compact.COMPACT_SUMMARY_START, "This session is being continued from a previous conversation")

    def test_instructions_fit_the_cli_and_name_its_format(self) -> None:
        text = compact.COMPACT_INSTRUCTIONS
        self.assertLess(len(text), 10_000)
        for tag in ("<analysis>", "<summary>", "<for-me>"):
            self.assertIn(tag, text)

    def test_lines_have_every_language(self) -> None:
        self.assertEqual(set(compact.COMPACT_LINES), {"start", "failed"})
        for kind, lines in compact.COMPACT_LINES.items():
            self.assertEqual(set(lines), {"en", "bengali", "roman"}, kind)
            self.assertTrue(all(text.strip() for text in lines.values()))
            self.assertTrue(compact._BENGALI.search(lines["bengali"]))
            self.assertFalse(compact._BENGALI.search(lines["en"]))
            self.assertFalse(compact._BENGALI.search(lines["roman"]))
        self.assertNotEqual(compact.COMPACT_LINES["start"]["en"], compact.COMPACT_LINES["failed"]["en"])


@unittest.skipIf(compact is None, f"engine imports missing: {ERROR}")
class Language(unittest.TestCase):
    def test_speaks_bangla(self) -> None:
        self.assertTrue(compact.speaks_bangla("আমি ভালো আছি"))
        self.assertTrue(compact.speaks_bangla("Ami tomake bhalo bashi"))
        self.assertFalse(compact.speaks_bangla("ami tomake"))  # two words only
        self.assertFalse(compact.speaks_bangla("I will check the weather for you now"))
        self.assertFalse(compact.speaks_bangla(""))
        self.assertFalse(compact.speaks_bangla(None))

    def test_compact_line_follows_the_language_and_script(self) -> None:
        lines = compact.COMPACT_LINES["start"]
        self.assertEqual(compact.compact_line("start", "", "female", "bengali"), lines["en"])
        self.assertEqual(compact.compact_line("start", "Sure, opening it now.", "male", "roman"), lines["en"])
        self.assertEqual(compact.compact_line("start", "ami ekhon kaj korchi", "female", "roman"), lines["roman"])
        self.assertEqual(compact.compact_line("start", "ami ekhon kaj korchi", "male", "bengali"), lines["bengali"])
        self.assertEqual(compact.compact_line("failed", "আমি", "female", "anything"), compact.COMPACT_LINES["failed"]["bengali"])
        self.assertEqual(compact.compact_line("start", "ami ekhon kaj korchi", "male", "roman"),
                         compact.compact_line("start", "ami ekhon kaj korchi", "female", "roman"))
        with self.assertRaises(KeyError):
            compact.compact_line("other", "", "female", "bengali")


@unittest.skipIf(compact is None, f"engine imports missing: {ERROR}")
class Summary(unittest.TestCase):
    def test_summary_ok(self) -> None:
        start = compact.COMPACT_SUMMARY_START
        self.assertTrue(compact.summary_ok(f"{start}. Summary: they like tea"))
        self.assertTrue(compact.summary_ok(f"<system-reminder>x <for-me></system-reminder>{start}. Summary: ok"))
        self.assertFalse(compact.summary_ok(f"{start}. Hello there"))
        self.assertFalse(compact.summary_ok(f"{start}. <for-me>hmm</for-me> Summary: x"))
        self.assertFalse(compact.summary_ok(None))


@unittest.skipIf(compact is None, f"engine imports missing: {ERROR}")
class Window(unittest.TestCase):
    def test_compact_point(self) -> None:
        small = (200_000, 200_000 - 33_000)
        big = (1_000_000, 1_000_000 - 33_000)
        for model in ("claude-haiku-4-5", "claude-sonnet-4.5", "anthropic/claude-haiku-5.5", "gemini-3.1-flash-lite", "Gemini-2"):
            self.assertEqual(compact.compact_point(model), small, model)
        for model in ("claude-opus-5-5", "claude-sonnet-5-5", "anthropic/claude-sonnet-5", "qwen3"):
            self.assertEqual(compact.compact_point(model), big, model)

    def test_context_tokens(self) -> None:
        usage = {"input_tokens": 10, "cache_read_input_tokens": 200, "cache_creation_input_tokens": 30, "output_tokens": 5}
        self.assertEqual(compact.context_tokens(usage), 245)
        self.assertEqual(compact.context_tokens(usage, with_output=False), 240)
        self.assertEqual(compact.context_tokens({"input_tokens": "7", "output_tokens": None, "cache_read_input_tokens": -4}), 7)
        self.assertEqual(compact.context_tokens({"input_tokens": "lots", "output_tokens": 3}), 3)
        self.assertEqual(compact.context_tokens(None), 0)
        self.assertEqual(compact.context_tokens([1, 2]), 0)


@unittest.skipIf(compact is None, f"engine imports missing: {ERROR}")
class Notebook(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = tmp.name

    def test_empty_arguments_and_no_file(self) -> None:
        for function, empty in ((compact.notebook_context, 0), (compact.notebook_summarized, False), (compact.notebook_last_words, "")):
            self.assertEqual(function("", "s"), empty)
            self.assertEqual(function(self.home, ""), empty)
            self.assertEqual(function(self.home, "missing"), empty)

    def test_context_is_the_last_main_reply(self) -> None:
        write_notebook(self.home, "s1", [
            assistant("old", {"input_tokens": 100}),
            "{ half a line",
            assistant("newest", {"input_tokens": 400, "output_tokens": 20}),
            assistant("side job", {"input_tokens": 9999}, sidechain=True),
            {"type": "user", "message": {"content": "hi"}},
            ["not", "an", "object"],
        ])
        self.assertEqual(compact.notebook_context(self.home, "s1"), 420)

    def test_context_after_a_compact_is_unknown(self) -> None:
        write_notebook(self.home, "s2", [
            assistant("before", {"input_tokens": 500}),
            {"type": "system", "subtype": "compact_boundary"},
        ])
        self.assertEqual(compact.notebook_context(self.home, "s2"), 0)
        self.assertTrue(compact.notebook_summarized(self.home, "s2"))

    def test_never_summarized(self) -> None:
        write_notebook(self.home, "s3", [assistant("hello", {"input_tokens": 1})])
        self.assertFalse(compact.notebook_summarized(self.home, "s3"))

    def test_last_words(self) -> None:
        write_notebook(self.home, "s4", [
            assistant("first reply"),
            assistant("Ami ekhon kaj korchi"),
            assistant("tool talk", sidechain=True),
            assistant(""),
        ])
        self.assertEqual(compact.notebook_last_words(self.home, "s4"), "Ami ekhon kaj korchi")
        write_notebook(self.home, "s5", [assistant("y" * 700 + "END")])
        words = compact.notebook_last_words(self.home, "s5")
        self.assertEqual(len(words), 600)
        self.assertTrue(words.endswith("END"))


if __name__ == "__main__":
    unittest.main()

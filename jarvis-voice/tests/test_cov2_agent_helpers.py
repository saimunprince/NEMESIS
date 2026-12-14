"""agent.py's plain helpers: reading a saved notebook, the compact line's language, token counts,
and what the app's chat is shown of a tool call.

No brain, no SDK process: the notebooks are small .jsonl files in a temporary folder.
"""

from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

try:
    from jarvis_voice import agent, lean

    AGENT_ERROR = ""
except ImportError as error:  # the Claude Agent SDK is not in this Python
    agent = None
    AGENT_ERROR = str(error)

SESSION = "11111111-2222-3333-4444-555555555555"


def assistant(text: str = "", usage: dict | None = None, **extra) -> dict:
    content = [{"type": "text", "text": text}] if text else [{"type": "tool_use", "id": "t", "name": "Read", "input": {}}]
    return {"type": "assistant", "message": {"content": content, "usage": usage or {}}, **extra}


@unittest.skipIf(agent is None, f"Claude Agent SDK missing: {AGENT_ERROR}")
class NotebookCase(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = tmp.name

    def notebook(self, *entries, session: str = SESSION, folder: str = "C--Users-someone") -> Path:
        path = Path(self.home) / "projects" / folder / f"{session}.jsonl"
        path.parent.mkdir(parents=True, exist_ok=True)
        lines = [entry if isinstance(entry, str) else json.dumps(entry) for entry in entries]
        path.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
        return path


class SavedSession(NotebookCase):
    def test_a_notebook_with_content_is_found_in_any_project_folder(self) -> None:
        self.notebook(assistant("Hello"), folder="some-other-folder-name")
        self.assertTrue(agent.saved_session(self.home, SESSION))

    def test_an_empty_or_missing_notebook_is_not_a_saved_session(self) -> None:
        self.assertFalse(agent.saved_session(self.home, SESSION))  # no projects folder at all
        self.notebook()
        self.assertFalse(agent.saved_session(self.home, SESSION))  # zero bytes
        self.assertFalse(agent.saved_session(self.home, "another-id"))

    def test_no_home_or_no_id_is_never_a_saved_session(self) -> None:
        self.notebook(assistant("Hello"))
        self.assertFalse(agent.saved_session("", SESSION))
        self.assertFalse(agent.saved_session(self.home, ""))


class NotebookLength(NotebookCase):
    USAGE = {"input_tokens": 100, "cache_read_input_tokens": 2000, "cache_creation_input_tokens": 30, "output_tokens": 4}

    def test_the_last_answers_usage_is_the_length(self) -> None:
        self.notebook(
            assistant("first", {"input_tokens": 5, "output_tokens": 5}),
            {"type": "user", "message": {"content": "and then?"}},
            assistant("second", self.USAGE),
        )
        self.assertEqual(agent.notebook_context(self.home, SESSION), 2134)

    def test_lines_that_are_not_the_main_answer_are_skipped(self) -> None:
        self.notebook(
            assistant("main", self.USAGE),
            assistant("a sub-agent's answer", {"input_tokens": 9}, isSidechain=True),
            assistant("no usage on this one"),
            {"type": "assistant", "message": "not an object"},
            '["a list, not an entry"]',
            '{"type": "assistant", "message": {"usage": {"input_tok',  # a half-written last line
        )
        self.assertEqual(agent.notebook_context(self.home, SESSION), 2134)

    def test_a_compact_as_the_last_thing_means_the_length_is_not_known(self) -> None:
        self.notebook(assistant("long ago", self.USAGE), {"type": "system", "subtype": "compact_boundary"})
        self.assertEqual(agent.notebook_context(self.home, SESSION), 0)
        # An answer after the compact carries the new length.
        self.notebook(
            assistant("long ago", self.USAGE), {"type": "system", "subtype": "compact_boundary"},
            assistant("after", {"input_tokens": 700, "output_tokens": 1}),
        )
        self.assertEqual(agent.notebook_context(self.home, SESSION), 701)

    def test_unknown_is_zero(self) -> None:
        self.assertEqual(agent.notebook_context(self.home, SESSION), 0)
        self.assertEqual(agent.notebook_context("", SESSION), 0)
        self.assertEqual(agent.notebook_context(self.home, ""), 0)
        self.notebook({"type": "user", "message": {"content": "only my own line"}})
        self.assertEqual(agent.notebook_context(self.home, SESSION), 0)


class NotebookSummarized(NotebookCase):
    def test_a_compact_anywhere_in_the_notebook_counts(self) -> None:
        self.notebook(assistant("a"), {"type": "system", "subtype": "compact_boundary"}, assistant("b"))
        self.assertTrue(agent.notebook_summarized(self.home, SESSION))

    def test_no_compact_no_notebook_no_id(self) -> None:
        self.assertFalse(agent.notebook_summarized(self.home, SESSION))
        self.notebook(assistant("they said compact_boundary out loud"))
        self.assertFalse(agent.notebook_summarized(self.home, SESSION))
        self.assertFalse(agent.notebook_summarized("", SESSION))
        self.assertFalse(agent.notebook_summarized(self.home, ""))


class NotebookLastWords(NotebookCase):
    def test_the_last_spoken_answer_is_returned(self) -> None:
        self.notebook(
            assistant("Good morning."),
            assistant("Ami ekhon dekhchi."),
            assistant(),  # a tool call with no words
            assistant("a sub-agent's words", isSidechain=True),
            {"type": "assistant", "message": "not an object"},
            {"type": "user", "message": {"content": "thanks"}},
            "not json at all",
        )
        self.assertEqual(agent.notebook_last_words(self.home, SESSION), "Ami ekhon dekhchi.")

    def test_only_the_end_of_a_long_answer_is_kept(self) -> None:
        self.notebook(assistant("a" * 500 + "b" * 600))
        self.assertEqual(agent.notebook_last_words(self.home, SESSION), "b" * 600)

    def test_several_text_parts_are_joined(self) -> None:
        entry = {"type": "assistant", "message": {"content": [{"type": "text", "text": "One."}, {"type": "text", "text": "Two."}]}}
        self.notebook(entry)
        self.assertEqual(agent.notebook_last_words(self.home, SESSION), "One. Two.")

    def test_nothing_known_is_empty(self) -> None:
        self.assertEqual(agent.notebook_last_words(self.home, SESSION), "")
        self.assertEqual(agent.notebook_last_words("", SESSION), "")
        self.assertEqual(agent.notebook_last_words(self.home, ""), "")
        self.notebook(assistant())
        self.assertEqual(agent.notebook_last_words(self.home, SESSION), "")


@unittest.skipIf(agent is None, f"Claude Agent SDK missing: {AGENT_ERROR}")
class CompactLanguage(unittest.TestCase):
    def test_bengali_script_and_roman_bangla_are_recognised(self) -> None:
        self.assertTrue(agent.speaks_bangla("আমি দেখছি"))
        self.assertTrue(agent.speaks_bangla("Ami ekhon eta dekhchi"))
        self.assertTrue(agent.speaks_bangla("THIK ache, ami korchi."))

    def test_english_is_not_bangla(self) -> None:
        self.assertFalse(agent.speaks_bangla("I am checking the clock now."))
        self.assertFalse(agent.speaks_bangla("ami said hello"))  # one or two shared words are not enough
        self.assertFalse(agent.speaks_bangla(""))
        self.assertFalse(agent.speaks_bangla(None))

    def test_the_compact_line_follows_what_jarvis_was_speaking(self) -> None:
        for kind in ("start", "failed"):
            lines = agent.COMPACT_LINES[kind]
            self.assertEqual(agent.compact_line(kind, "", "female", "bengali"), lines["en"])
            self.assertEqual(agent.compact_line(kind, "Sure, one second.", "female", "roman"), lines["en"])
            self.assertEqual(agent.compact_line(kind, "আমি দেখছি", "female", "bengali"), lines["bengali"])
            self.assertEqual(agent.compact_line(kind, "ami ekhon eta dekhchi", "male", "roman"), lines["roman"])
            self.assertEqual(agent.compact_line(kind, "ami ekhon eta dekhchi", "male", "anything else"), lines["bengali"])

    def test_a_summary_in_the_right_form_is_accepted(self) -> None:
        good = agent.COMPACT_SUMMARY_START + ".\n\nSummary:\n1. Who they are: ..."
        self.assertTrue(agent.summary_ok(good))
        self.assertTrue(agent.summary_ok("<system-reminder>Summary: <for-me></system-reminder>" + good))

    def test_a_reply_in_place_of_the_summary_is_not(self) -> None:
        self.assertFalse(agent.summary_ok(agent.COMPACT_SUMMARY_START + ". <for-me>Sure, Summary: here you go"))
        self.assertFalse(agent.summary_ok(agent.COMPACT_SUMMARY_START + ". Of course, I will help."))
        self.assertFalse(agent.summary_ok(""))
        self.assertFalse(agent.summary_ok(None))


@unittest.skipIf(agent is None, f"Claude Agent SDK missing: {AGENT_ERROR}")
class TokenCounts(unittest.TestCase):
    def test_a_calls_context_is_input_cache_and_answer(self) -> None:
        usage = {"input_tokens": 10, "cache_read_input_tokens": 200, "cache_creation_input_tokens": 3000, "output_tokens": 40000}
        self.assertEqual(agent.context_tokens(usage), 43210)
        self.assertEqual(agent.context_tokens(usage, with_output=False), 3210)

    def test_bad_numbers_count_as_nothing(self) -> None:
        usage = {"input_tokens": "many", "cache_read_input_tokens": None, "cache_creation_input_tokens": -5, "output_tokens": "7"}
        self.assertEqual(agent.context_tokens(usage), 7)
        self.assertEqual(agent.context_tokens({"input_tokens": [1]}), 0)
        self.assertEqual(agent.context_tokens(None), 0)
        self.assertEqual(agent.context_tokens("12"), 0)


@unittest.skipIf(agent is None, f"Claude Agent SDK missing: {AGENT_ERROR}")
class MemoryFolder(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.memory = os.path.join(os.path.realpath(tmp.name), "Memory")

    def test_the_folder_and_what_is_in_it(self) -> None:
        self.assertTrue(agent.in_memory_dir(self.memory, self.memory))
        self.assertTrue(agent.in_memory_dir(os.path.join(self.memory, "people", "note.md"), self.memory + os.sep))
        self.assertTrue(agent.in_memory_dir(Path(self.memory) / "MEMORY.md", self.memory))

    def test_a_neighbour_with_the_same_start_is_outside(self) -> None:
        self.assertFalse(agent.in_memory_dir(self.memory + "-old" + os.sep + "note.md", self.memory))
        self.assertFalse(agent.in_memory_dir(os.path.join(self.memory, "..", "elsewhere.md"), self.memory))
        self.assertFalse(agent.in_memory_dir(os.path.dirname(self.memory), self.memory))

    def test_no_folder_or_no_path_is_outside(self) -> None:
        self.assertFalse(agent.in_memory_dir(os.path.join(self.memory, "note.md"), ""))
        self.assertFalse(agent.in_memory_dir("", self.memory))
        self.assertFalse(agent.in_memory_dir(None, self.memory))


@unittest.skipIf(agent is None, f"Claude Agent SDK missing: {AGENT_ERROR}")
class WhatTheChatIsShown(unittest.TestCase):
    def test_small_arguments_pass_as_they_are(self) -> None:
        args = {"command": "Get-Date", "timeout": 5, "background": False, "ratio": 0.5, "cwd": None}
        self.assertEqual(agent.tool_args(args), args)

    def test_a_long_text_is_cut_and_says_how_much_is_missing(self) -> None:
        shown = agent.tool_args({"content": "x" * (agent.TOOL_ARG_CHARS + 250)})["content"]
        self.assertTrue(shown.startswith("x" * agent.TOOL_ARG_CHARS))
        self.assertTrue(shown.endswith("[250 more characters]"))
        self.assertLess(len(shown), agent.TOOL_ARG_CHARS + 40)

    def test_big_and_deep_structures_are_bounded(self) -> None:
        shown = agent.tool_args({"items": list(range(100)), "pair": (1, "two")})
        self.assertEqual(shown["items"], list(range(40)))
        self.assertEqual(shown["pair"], [1, "two"])
        self.assertEqual(len(agent.tool_args({str(n): n for n in range(100)})), 40)
        deep = agent.tool_args({"a": {"b": {"c": {"d": {"e": "too deep"}}}}})
        self.assertEqual(deep, {"a": {"b": {"c": {"d": "…"}}}})

    def test_anything_else_becomes_short_text_that_json_can_carry(self) -> None:
        shown = agent.tool_args({"path": Path("notes") / "a.txt", "blob": b"z" * 1000, 7: "number key"})
        self.assertEqual(shown["path"], str(Path("notes") / "a.txt"))
        self.assertLessEqual(len(shown["blob"]), 200)
        self.assertEqual(shown["7"], "number key")
        json.dumps(shown)  # must not raise

    def test_a_tool_result_is_read_as_text(self) -> None:
        self.assertEqual(agent.tool_output(None), "")
        self.assertEqual(agent.tool_output("  3 files  \n"), "3 files")
        self.assertEqual(agent.tool_output(404), "404")

    def test_result_blocks_are_joined_and_a_picture_is_only_named(self) -> None:
        blocks = [
            {"type": "text", "text": "The screen shows a dialog."},
            {"type": "image", "source": {"data": "AAAA" * 5000}},
            SimpleNamespace(type="text", text="Second part."),  # a block object, not a dict
            {"type": "text", "text": ""},
            {"type": "resource"},
        ]
        self.assertEqual(agent.tool_output(blocks), "The screen shows a dialog.\n[image]\nSecond part.")

    def test_a_long_result_is_cut_and_says_how_much_is_missing(self) -> None:
        shown = agent.tool_output("y" * (agent.TOOL_OUTPUT_CHARS + 12))
        self.assertTrue(shown.startswith("y" * agent.TOOL_OUTPUT_CHARS))
        self.assertTrue(shown.endswith("[12 more characters]"))


@unittest.skipIf(agent is None, f"Claude Agent SDK missing: {AGENT_ERROR}")
class GuardedResults(unittest.TestCase):
    """A call the gate handed back never ran; the run summary counts a refusal and a held question apart."""

    def test_a_refusal_is_recognised_through_the_clis_wrapping(self) -> None:
        self.assertEqual(agent.guard_kind("REFUSED: it would format a drive. Jarvis never does this."), "refused")
        self.assertEqual(agent.guard_kind("<tool_use_error>REFUSED: no</tool_use_error>"), "refused")
        self.assertEqual(agent.guard_kind("PreToolUse:PowerShell hook error: REFUSED: no"), "refused")
        self.assertEqual(agent.guard_kind([{"type": "text", "text": "  REFUSED: no"}]), "refused")

    def test_a_question_waiting_for_their_spoken_ok_is_held(self) -> None:
        self.assertEqual(agent.guard_kind("NOT RUN YET: deleting the folder needs their spoken OK first."), "held")

    def test_the_engines_own_hand_backs_count_as_neither(self) -> None:
        for text in (agent.SPEAK_FIRST, agent.QUIET_TOOLS, agent.CUE_TOOLS, "NOT RUN YET: the form must change", "exit code 1", "", None):
            self.assertEqual(agent.guard_kind(text), "", text)
        self.assertEqual(agent.guard_kind("It said REFUSED: somewhere in the middle"), "")

    def test_only_the_tools_bare_name_goes_into_the_summary(self) -> None:
        self.assertEqual(agent.run_tool_name("mcp__jarvis__recall"), "recall")
        self.assertEqual(agent.run_tool_name("mcp__computer__left_click"), "left_click")
        self.assertEqual(agent.run_tool_name("PowerShell"), "PowerShell")
        self.assertEqual(agent.run_tool_name("a tool; rm -rf /"), "atoolrm-rf")
        self.assertEqual(agent.run_tool_name(None), "tool")
        self.assertEqual(len(agent.run_tool_name("x" * 500)), 64)

    def test_an_error_kind_is_a_machine_word_never_the_detail(self) -> None:
        self.assertEqual(agent.run_kind("Rate Limit!"), "rate_limit")
        self.assertEqual(agent.run_kind("error_max_turns"), "error_max_turns")
        self.assertEqual(agent.run_kind(None), "")
        self.assertEqual(len(agent.run_kind("the key sk-secret was rejected by the server at 10 pm today")), 40)


@unittest.skipIf(agent is None, f"Claude Agent SDK missing: {AGENT_ERROR}")
class StepLabels(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.memory = os.path.join(os.path.realpath(tmp.name), "Memory")
        self.note = os.path.join(self.memory, "people.md")
        self.saving = agent.describe_tool(lean.LEAN_PREFIX + lean.REMEMBER_TOOL, {})
        self.checking = agent.describe_tool(lean.LEAN_PREFIX + lean.RECALL_TOOL, {})

    def test_file_tools_on_the_memory_folder_read_as_memory_work(self) -> None:
        for name in ("Write", "Edit"):
            self.assertEqual(agent.describe_tool(name, {"file_path": self.note}, self.memory), self.saving)
        self.assertEqual(agent.describe_tool("Read", {"file_path": self.note}, self.memory), self.checking)
        for name in ("Glob", "Grep"):
            self.assertEqual(agent.describe_tool(name, {"path": self.memory, "pattern": "birthday"}, self.memory), self.checking)

    def test_the_same_tools_elsewhere_name_the_file_or_the_search(self) -> None:
        other = os.path.join(os.path.dirname(self.memory), "report.txt")
        label = agent.describe_tool("Write", {"file_path": other}, self.memory)
        self.assertNotEqual(label, self.saving)
        self.assertIn("report.txt", label)
        self.assertNotIn(os.path.dirname(self.memory), label)  # only the file's own name
        self.assertIn("birthday", agent.describe_tool("Grep", {"pattern": "birthday", "path": other}, self.memory))
        self.assertNotEqual(agent.describe_tool("Read", {}), "")  # no path given still reads as a step

    def test_the_apps_memory_tool_reads_or_saves_by_its_command(self) -> None:
        self.assertEqual(agent.describe_tool("mcp__jarvis__memory", {"command": "VIEW"}), self.checking)
        self.assertEqual(agent.describe_tool("mcp__jarvis__memory", {"command": "create"}), self.saving)

    def test_a_shell_command_shows_its_own_description_before_the_command(self) -> None:
        from jarvis_voice import hostos

        self.assertEqual(agent.describe_tool(hostos.SHELL_TOOL, {"command": "Get-Date", "description": "Checking the clock"}), "Checking the clock")
        self.assertEqual(agent.describe_tool(hostos.SHELL_TOOL, {"command": "Get-Date"}), "Get-Date")
        self.assertLessEqual(len(agent.describe_tool(hostos.SHELL_TOOL, {"command": "x" * 500})), 90)

    def test_every_engine_tool_family_has_a_label_that_is_not_its_raw_name(self) -> None:
        names = (
            agent.LIFE_PREFIX + "choose_my_name", agent.PHONE_PREFIX + "message_phone", agent.SELF_PREFIX + "what_can_you_do",
            agent.UNDO_PREFIX + "undo_last_change", agent.UNDO_PREFIX + "list_recent_changes",
            agent.RESEARCH_PREFIX + "deep_research", agent.RESEARCH_PREFIX + "past_research",
            agent.TASKS_PREFIX + "start_task", agent.TASKS_PREFIX + "something_new", "TaskStop",
            agent.MCP_PREFIX + "open_some_new_panel",
        )
        labels = [agent.describe_tool(name, {}) for name in names]
        for name, label in zip(names, labels):
            self.assertTrue(label)
            self.assertNotIn("mcp__", label, name)
        # Undo and "what can be undone", research and its history, are told apart.
        self.assertNotEqual(labels[3], labels[4])
        self.assertNotEqual(labels[5], labels[6])
        self.assertEqual(agent.describe_tool("SomeUnknownTool", {}), "SomeUnknownTool")

    def test_a_skill_is_shown_by_its_own_name_without_the_plugin(self) -> None:
        label = agent.skill_label({"skill": "/jarvis:weekly-report"})
        self.assertIn("weekly-report", label)
        self.assertNotIn("jarvis:", label)
        self.assertEqual(agent.describe_tool(agent.SKILL_TOOL, {"skill": "jarvis:weekly-report"}), label)
        self.assertTrue(agent.skill_label({}))  # no name: still a line, not an empty step

    def test_skills_are_offered_only_with_a_plugin_folder_and_a_switched_on_skill(self) -> None:
        self.assertEqual(agent.skill_options("", ["jarvis:a"]), {})
        self.assertEqual(agent.skill_options("C:/plugins/jarvis", []), {})
        options = agent.skill_options("C:/plugins/jarvis", ["jarvis:a"])
        self.assertEqual(options, {"plugins": [{"type": "local", "path": "C:/plugins/jarvis"}], "skills": ["jarvis:a"]})


if __name__ == "__main__":
    unittest.main()

"""Clean-room stage 1 (agent-parts): black-box tests for agent_words.py.

Spec: docs/cleanroom/agent-parts.md, section 2. Only the names the spec lists are used. Sentences the
spec marks "not a contract" are checked for their meaning markers (placeholders, tool names), never
for their wording.
"""

from __future__ import annotations

import os
import tempfile
import unittest

try:
    from jarvis_voice import agent_words as words
    from jarvis_voice import app_memory, boards, browser, chrome, documents, images
    from jarvis_voice.agent_labels import guard_kind

    ERROR = ""
except ImportError as error:  # the Claude Agent SDK is not in this Python
    words = None
    ERROR = str(error)


@unittest.skipIf(words is None, f"engine imports missing: {ERROR}")
class Names(unittest.TestCase):
    def test_own_servers_and_prefixes(self) -> None:
        for server, prefix, value in (
            ("MCP_SERVER", "MCP_PREFIX", "jarvis"), ("LIFE_SERVER", "LIFE_PREFIX", "life"),
            ("PHONE_SERVER", "PHONE_PREFIX", "phone"), ("SELF_SERVER", "SELF_PREFIX", "self"),
            ("UNDO_SERVER", "UNDO_PREFIX", "undo"), ("RESEARCH_SERVER", "RESEARCH_PREFIX", "research"),
            ("TASKS_SERVER", "TASKS_PREFIX", "tasks"),
        ):
            self.assertEqual(getattr(words, server), value)
            self.assertEqual(getattr(words, prefix), f"mcp__{value}__")

    def test_borrowed_servers_equal_their_modules(self) -> None:
        for mine, module in (("BROWSER", browser), ("CHROME", chrome), ("BOARDS", boards), ("DOCS", documents),
                             ("IMAGES", images), ("APP_MEMORY", app_memory)):
            self.assertEqual(getattr(words, f"{mine}_SERVER"), module.SERVER)
            self.assertEqual(getattr(words, f"{mine}_PREFIX"), module.PREFIX)


@unittest.skipIf(words is None, f"engine imports missing: {ERROR}")
class Limits(unittest.TestCase):
    def test_numbers(self) -> None:
        self.assertEqual(words.TYPED_LINE_CHARS, 2000)
        self.assertEqual(words.MEMORY_HUSH_CHARS, 80)
        self.assertEqual(words.QUIET_AFTER_STEPS, 2)
        self.assertEqual(words.MAX_MESSAGE_BYTES, 96 * 1024 * 1024)

    def test_sets(self) -> None:
        self.assertEqual(words._APP_MEMORY_TOOLS, frozenset({"memory", "recall", "remember", "follow_up", "remember_photo", "remember_face"}))
        self.assertEqual(words._MEMORY_FILE_TOOLS, frozenset({"Read", "Write", "Edit", "Glob", "Grep"}))
        self.assertEqual(words._MEMORY_SAVE_TOOLS, frozenset({"memory", "remember", "follow_up"}))
        self.assertEqual(words._JOB_OVER, frozenset({"completed", "failed", "stopped", "killed"}))
        self.assertEqual(words.QUICK_APP_TOOLS, frozenset({
            "memory", "recall", "remember", "follow_up", "query_recent_chat", "manage_notes", "manage_tasks",
            "send_notification", "media_control", "clipboard_read", "clipboard_write", "change_look", "switch_character",
        }))

    def test_submit_key(self) -> None:
        for key in ("enter", "Enter", "RETURN", "kp_enter", "ctrl+enter", "shift+Return"):
            self.assertTrue(words._SUBMIT_KEY.search(key), key)
        for key in ("entertain", "shift", "enter+a", "tab", ""):
            self.assertFalse(words._SUBMIT_KEY.search(key), key)

    def test_resume_missing_is_the_sdk_text(self) -> None:
        self.assertEqual(words.RESUME_MISSING, "No conversation found with session ID")


@unittest.skipIf(words is None, f"engine imports missing: {ERROR}")
class RememberAsk(unittest.TestCase):
    def test_orders_to_remember(self) -> None:
        for line in ("Remember that my favourite colour is teal", "Jarvis, remember my wife's birthday",
                     "please remember the code", "OK. Remember it", "Don't forget the milk", "dont forget",
                     "yaad rakhna", "ye yaad kar lo", "mone rekho", "মনে রাখবে", "याद रखना"):
            self.assertTrue(words.REMEMBER_ASK.search(line), line)

    def test_questions_and_statements_are_not_orders(self) -> None:
        for line in ("Do you remember when we met?", "I remember it", "remember where I put it?",
                     "Remember what I said?", "what time is it"):
            self.assertFalse(words.REMEMBER_ASK.search(line), line)


@unittest.skipIf(words is None, f"engine imports missing: {ERROR}")
class Lines(unittest.TestCase):
    def test_speak_first_is_a_not_run_yet_hand_back_but_not_a_hold(self) -> None:
        self.assertTrue(words.SPEAK_FIRST.startswith("NOT RUN YET"))
        self.assertEqual(guard_kind(words.SPEAK_FIRST), "")

    def test_quiet_and_cue_refusals(self) -> None:
        for text in (words.QUIET_TOOLS, words.CUE_TOOLS):
            self.assertTrue(text.startswith("NOT RUN"))
            self.assertFalse(text.startswith("NOT RUN YET"))
            self.assertEqual(guard_kind(text), "")
        self.assertIn("<quiet:rest>", words.CUE_TOOLS)

    def test_engine_notes_carry_the_marker_and_placeholders(self) -> None:
        marker = "[Engine note, not their words: "
        retry = words.SPEAK_FIRST_RETRY.format(tool="mcp__jarvis__remember", args='{"text": "teal"}')
        self.assertTrue(retry.startswith(marker))
        self.assertIn("mcp__jarvis__remember", retry)
        self.assertIn('{"text": "teal"}', retry)
        self.assertTrue(words.REMEMBER_RETRY.startswith(marker))
        note = words.TYPED_RECALL_NOTE.format(query="favourite fruit", found="- mango")
        self.assertTrue(note.startswith("[Engine note, not their words: you wrote recall('favourite fruit')"))
        self.assertIn("- mango", note)
        self.assertTrue(note.endswith("]"))

    def test_cut_in_guide_names_the_walkthrough_tool_and_actions(self) -> None:
        self.assertIn("guide_walkthrough", words.CUT_IN_GUIDE)
        self.assertIn('"continue"', words.CUT_IN_GUIDE)
        self.assertIn('"stop"', words.CUT_IN_GUIDE)

    def test_other_notes_exist(self) -> None:
        for name in ("CUT_IN", "STOPPED_MID", "UNHEARD_RETRY"):
            self.assertTrue(isinstance(getattr(words, name), str) and getattr(words, name).strip(), name)
        jobs = words.JOBS_RUNNING.format(jobs="Installing Git")
        self.assertIn("Installing Git", jobs)
        self.assertIn("TaskStop", jobs)


@unittest.skipIf(words is None, f"engine imports missing: {ERROR}")
class Messages(unittest.TestCase):
    def test_unreachable_is_exact(self) -> None:
        self.assertEqual(
            words.UNREACHABLE_MESSAGE.format(host="192.168.10.249:11434"),
            "Your local model server at 192.168.10.249:11434 isn't answering. Check it's on, or switch the brain in Settings.",
        )

    def test_placeholders_and_kept_words(self) -> None:
        self.assertIn("37", words.NO_ANSWER_MESSAGE.format(secs=37))
        stalled = words.STALLED_MESSAGE.format(secs=121)
        self.assertIn("121", stalled)
        self.assertIn("brain stopped answering", stalled)
        self.assertIn("couldn't start", words.START_FAILED_MESSAGE)
        for name in ("Settings", "Brain", "Set up"):
            self.assertIn(name, words.CLI_MISSING_MESSAGE)


@unittest.skipIf(words is None, f"engine imports missing: {ERROR}")
class Helpers(unittest.TestCase):
    def test_clip(self) -> None:
        self.assertEqual(words._clip("  a \n b\t c  "), "a b c")
        self.assertEqual(words._clip(None), "")
        self.assertEqual(words._clip(12345), "12345")
        exact = "x" * 90
        self.assertEqual(words._clip(exact), exact)
        long = words._clip("word " * 40, 20)
        self.assertTrue(long.endswith("…"))
        self.assertLessEqual(len(long), 20)
        self.assertFalse(long[:-1].endswith(" "))

    def test_saved_session(self) -> None:
        with tempfile.TemporaryDirectory() as home:
            self.assertFalse(words.saved_session(home, "abc"))
            folder = os.path.join(home, "projects", "C--work")
            os.makedirs(folder)
            path = os.path.join(folder, "abc.jsonl")
            open(path, "w").close()
            self.assertFalse(words.saved_session(home, "abc"))  # empty file = not there
            with open(path, "w", encoding="utf-8") as handle:
                handle.write("{}\n")
            self.assertTrue(words.saved_session(home, "abc"))
            self.assertFalse(words.saved_session(home, "other"))
            self.assertFalse(words.saved_session("", "abc"))
            self.assertFalse(words.saved_session(home, ""))


if __name__ == "__main__":
    unittest.main()

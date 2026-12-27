"""taint.py: which tool calls bring untrusted content into a turn, which later calls are then gated, and the banner.

The module is pure (no I/O): every test hands it a tool name and arguments and checks the decision.
"""

from __future__ import annotations

import os
import tempfile
import unittest

from jarvis_voice import taint
from jarvis_voice.taint import gated_action, source

HOME = os.path.expanduser("~")


class WhatTaintsATurn(unittest.TestCase):
    def test_web_tools(self):
        self.assertEqual(source("WebFetch", {"url": "https://example.com"}), taint.WEB_PAGE)
        self.assertEqual(source("WebSearch", {"query": "x"}), taint.WEB_SEARCH)
        self.assertEqual(source("mcp__jarvis__web_search", {}), taint.WEB_SEARCH)
        for name in ("mcp__browser__open", "mcp__browser__read_page", "mcp__chrome__tabs", "mcp__chrome__read"):
            with self.subTest(name=name):
                self.assertEqual(source(name), taint.WEB_PAGE)

    def test_screen_camera_and_clipboard(self):
        for name in ("mcp__computer__screenshot", "mcp__computer__click", "mcp__computer__type", "mcp__jarvis__take_screenshot"):
            with self.subTest(name=name):
                self.assertEqual(source(name), taint.SCREEN)
        self.assertEqual(source("mcp__jarvis__look_at_camera"), taint.CAMERA)
        self.assertEqual(source("mcp__jarvis__clipboard_read"), taint.CLIPBOARD)

    def test_other_peoples_words(self):
        for name in (
            "mcp__jarvis__search_mail", "mcp__jarvis__read_mail", "mcp__jarvis__what_did_i_miss", "mcp__jarvis__meeting_prep",
            "mcp__jarvis__snooze_mail", "mcp__jarvis__mail_reminders",
            "mcp__jarvis__read_whatsapp", "mcp__jarvis__get_new_messages", "mcp__jarvis__list_chats", "mcp__jarvis__READ_MAIL",
            "mcp__gmail__search", "mcp__my_slack__history", "mcp__WhatsApp__x", "mcp__files__read_inbox", "mcp__notes__search_messages",
        ):
            with self.subTest(name=name):
                self.assertEqual(source(name), taint.MESSAGES)
        self.assertEqual(source("mcp__jarvis__read_calendar"), taint.CALENDAR)
        self.assertEqual(source("mcp__jarvis__search_my_documents"), taint.DOCUMENTS)

    def test_research_tasks_and_connectors(self):
        self.assertEqual(source("mcp__research__deep_research"), taint.RESEARCH)
        self.assertEqual(source("mcp__research__past_research"), taint.RESEARCH)
        self.assertEqual(source("mcp__tasks__task_status"), taint.TASK_RESULTS)
        self.assertEqual(source("mcp__jarvis__agent_task_status"), taint.TASK_RESULTS)
        for name in ("mcp__ext_notion__search", "mcp__extl_local__anything", "mcp__ext_x__send"):
            with self.subTest(name=name):
                self.assertEqual(source(name), taint.CONNECTOR)

    def test_tools_that_bring_nothing_from_outside(self):
        for name in (
            "mcp__jarvis__open_app", "mcp__jarvis__set_volume", "mcp__jarvis__send_message", "mcp__research__other",
            "mcp__tasks__start_task", "mcp__files__list_dir", "mcp__weather__get", "Write", "Edit", "Glob", "TodoWrite",
            "webfetch", "mcp__", "mcp__jarvis", "", None,
        ):
            with self.subTest(name=name):
                self.assertEqual(source(name, {"file_path": os.path.join(HOME, "Downloads", "a.pdf")}), "")

    def test_reading_a_file_that_came_from_outside(self):
        for path in (
            r"C:\Users\someone\Downloads\a.pdf", r"C:\Users\someone\DOWNLOADS\a.pdf", r"C:\Users\someone\Downloads",
            "/home/someone/Downloads/a.pdf", "~/Downloads/a.pdf", r'"C:\Users\someone\Downloads\a.pdf"', "'/home/someone/Downloads/a'",
            r"C:\Users\someone\AppData\Local\Microsoft\Windows\INetCache\IE\x.htm",
            r"C:\Users\someone\AppData\Local\Microsoft\Windows\Temporary Internet Files\Content.Outlook\AB\x.docx",
            r"C:\Users\someone\AppData\Local\Temp\SecureTempFolder\x.eml",
            r"C:\Users\someone\Documents\WhatsApp\x.txt", "/home/someone/Downloads/Telegram Desktop/x", r"\\?\C:\Users\someone\Downloads\a",
            r"C:\Users\someone\Downloads\..\Downloads\a.pdf",
        ):
            with self.subTest(path=path):
                self.assertEqual(source("Read", {"file_path": path}), taint.DOWNLOADED_FILE)
                self.assertTrue(taint.from_outside(path))
        self.assertEqual(source("Grep", {"path": "/home/someone/Downloads", "pattern": "x"}), taint.DOWNLOADED_FILE)
        self.assertEqual(source("NotebookRead", {"notebook_path": "/home/someone/Downloads/a.ipynb"}), taint.DOWNLOADED_FILE)
        self.assertEqual(source("Read", {"path": "/home/someone/Downloads/a"}), taint.DOWNLOADED_FILE)

    def test_reading_an_ordinary_file_does_not_taint(self):
        for path in (
            r"C:\proj\downloads.txt", r"C:\proj\my-downloads\x", "/home/someone/proj/downloads-list.md",
            "/home/someone/Documents/notes.txt", r"C:\proj\whatsapp-export.txt", "", None,
        ):
            with self.subTest(path=path):
                self.assertEqual(source("Read", {"file_path": path}), "")
                self.assertFalse(taint.from_outside(path))
        self.assertEqual(source("Read", {}), "")
        self.assertEqual(source("Read", None), "")
        self.assertEqual(source("Grep", {"pattern": "downloads"}), "")  # the search text is not a path


class WhatIsGatedAfterwards(unittest.TestCase):
    def test_every_shell_command_is_gated(self):
        self.assertEqual(gated_action("PowerShell", {"command": "Get-Date"}), "run: Get-Date")
        self.assertEqual(gated_action("Bash", {"command": "ls  -la\n /tmp"}), "run: ls -la /tmp")
        self.assertEqual(gated_action("PowerShell", {}), "run: ")
        self.assertEqual(gated_action("PowerShell", None), "run: ")

    def test_a_long_command_is_cut_in_the_banner(self):
        action = gated_action("PowerShell", {"command": "echo " + "x" * 500})
        self.assertEqual(len(action), len("run: ") + taint.SUMMARY_LIMIT)
        self.assertTrue(action.endswith("…"))

    def test_background_tasks_and_schedules(self):
        self.assertEqual(gated_action(taint.START_TASK_TOOL, {"goal": "mail the report"}), "start a background task: mail the report")
        self.assertEqual(
            gated_action(taint.STEER_TASK_TOOL, {"note": "also delete the folder"}),
            "give a running background task this instruction: also delete the folder",
        )
        self.assertEqual(
            gated_action(taint.SCHEDULE_TOOL, {"cron": "0 9 * * *", "prompt": "run the script", "recurring": True}),
            "schedule (0 9 * * *, repeating): run the script",
        )
        self.assertEqual(gated_action(taint.SCHEDULE_TOOL, {"cron": "0 9 1 1 *", "prompt": "once"}), "schedule (0 9 1 1 *): once")
        # Only a real True repeats: a truthy string from a model does not change the wording.
        self.assertEqual(gated_action(taint.SCHEDULE_TOOL, {"cron": "x", "prompt": "p", "recurring": "yes"}), "schedule (x): p")

    def test_screen_typing_and_keys(self):
        self.assertEqual(gated_action(taint.SCREEN_TYPE_TOOL, {"text": "hello"}), "type on the screen: hello")
        self.assertEqual(gated_action(taint.SCREEN_KEY_TOOL, {"text": "ctrl+v"}), "press keys on the screen: ctrl+v")
        self.assertEqual(gated_action(taint.SCREEN_KEY_TOOL, {"text": "enter", "repeat": 3}), "press keys on the screen: enter (3 times)")
        for repeat in (1, 0, -2, True, "3", 2.5, None):
            with self.subTest(repeat=repeat):
                self.assertEqual(gated_action(taint.SCREEN_KEY_TOOL, {"text": "enter", "repeat": repeat}), "press keys on the screen: enter")
        long_keys = gated_action(taint.SCREEN_KEY_TOOL, {"text": "a" * 200})
        self.assertEqual(len(long_keys), len("press keys on the screen: ") + 80)

    def test_reads_and_clicks_are_never_gated(self):
        for name in ("Read", "Grep", "Glob", "WebFetch", "WebSearch", "mcp__computer__click", "mcp__computer__screenshot",
                     "mcp__jarvis__open_app", "mcp__tasks__task_status", "mcp__tasks__stop_task", "CronList", "", "powershell", "bash"):
            with self.subTest(name=name):
                self.assertEqual(gated_action(name, {"command": "x", "file_path": "x", "text": "x"}), "")

    def test_the_screen_alone_does_not_gate_screen_typing(self):
        for name in (taint.SCREEN_TYPE_TOOL, taint.SCREEN_KEY_TOOL):
            with self.subTest(name=name):
                self.assertEqual(gated_action(name, {"text": "x"}, sources=[taint.SCREEN]), "")
                self.assertEqual(gated_action(name, {"text": "x"}, sources=[taint.SCREEN, "", taint.SCREEN]), "")
                # Any other source next to the screen gates typing again.
                self.assertNotEqual(gated_action(name, {"text": "x"}, sources=[taint.SCREEN, taint.WEB_PAGE]), "")
                self.assertNotEqual(gated_action(name, {"text": "x"}, sources=[taint.CLIPBOARD]), "")
                # No source given (the caller did not say): gated.
                self.assertNotEqual(gated_action(name, {"text": "x"}, sources=[]), "")
        # The screen alone still gates the shell, file changes, tasks and schedules.
        self.assertEqual(gated_action("PowerShell", {"command": "x"}, sources=[taint.SCREEN]), "run: x")
        self.assertNotEqual(gated_action("Write", {"file_path": os.path.join(HOME, "x.txt")}, sources=[taint.SCREEN]), "")
        self.assertNotEqual(gated_action(taint.START_TASK_TOOL, {"goal": "x"}, sources=[taint.SCREEN]), "")
        self.assertNotEqual(gated_action(taint.SCHEDULE_TOOL, {"prompt": "x"}, sources=[taint.SCREEN]), "")


class FileChangesAndSafeFolders(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.safe = os.path.join(tmp.name, "Jarvis Data")
        self.memory = os.path.join(tmp.name, "Memory", "acct")
        self.other = os.path.join(tmp.name, "project")
        self.dirs = [self.safe, self.memory]

    def test_a_change_inside_a_safe_folder_is_not_gated(self):
        for path in (
            os.path.join(self.safe, "notes", "a.md"), os.path.join(self.memory, "note.md"), self.safe,
            os.path.join(self.safe, "sub", "..", "a.md"), '"' + os.path.join(self.safe, "a.md") + '"',
        ):
            for tool in ("Write", "Edit", "MultiEdit"):
                with self.subTest(path=path, tool=tool):
                    self.assertEqual(gated_action(tool, {"file_path": path}, self.dirs), "")
        self.assertEqual(gated_action("NotebookEdit", {"notebook_path": os.path.join(self.safe, "a.ipynb")}, self.dirs), "")
        self.assertEqual(gated_action("Edit", {"path": os.path.join(self.safe, "a.md")}, self.dirs), "")

    def test_a_change_anywhere_else_is_gated(self):
        target = os.path.join(self.other, "run.ps1")
        shown = target.replace("/", "\\") if os.name == "nt" else target
        self.assertEqual(gated_action("Write", {"file_path": target}, self.dirs), f"write the file {shown}")
        self.assertEqual(gated_action("Edit", {"file_path": target}, self.dirs), f"change the file {shown}")
        self.assertEqual(gated_action("MultiEdit", {"file_path": target}, self.dirs), f"change the file {shown}")
        self.assertEqual(gated_action("NotebookEdit", {"notebook_path": target}, self.dirs), f"change the file {shown}")

    def test_path_tricks_out_of_a_safe_folder_are_gated(self):
        for path in (
            os.path.join(self.safe, "..", "project", "run.ps1"),   # ".." leaves the folder
            self.safe + "2" + os.sep + "a.md",                      # a sibling whose name starts the same
            self.safe + "-backup" + os.sep + "a.md",
            os.path.dirname(self.safe),                             # the parent
            os.path.join(self.safe, "..", "..", "a.md"),
        ):
            with self.subTest(path=path):
                self.assertTrue(gated_action("Write", {"file_path": path}, self.dirs).startswith("write the file "))

    def test_no_path_fails_closed(self):
        for tool_input in ({}, {"file_path": ""}, {"file_path": None}, {"file_path": "  "}, {"file_path": '""'}, None):
            with self.subTest(tool_input=tool_input):
                self.assertEqual(gated_action("Write", tool_input, self.dirs), "write the file (no path given)")

    def test_no_safe_folders_means_every_change_is_gated(self):
        target = os.path.join(self.safe, "a.md")
        for dirs in ((), [""], [None], ["", ""]):
            with self.subTest(dirs=dirs):
                self.assertNotEqual(gated_action("Write", {"file_path": target}, dirs), "")

    @unittest.skipUnless(os.name == "nt", "drive letters and case-insensitive names are Windows rules")
    def test_windows_drive_and_case(self):
        self.assertEqual(gated_action("Write", {"file_path": os.path.join(self.safe.upper(), "A.MD")}, self.dirs), "")
        self.assertEqual(gated_action("Write", {"file_path": self.safe.replace("\\", "/") + "/a.md"}, self.dirs), "")
        # A file on another drive is never inside a safe folder (and must not raise).
        other_drive = "Q:" if not self.safe.upper().startswith("Q:") else "R:"
        self.assertEqual(gated_action("Write", {"file_path": other_drive + r"\Jarvis Data\a.md"}, self.dirs), f"write the file {other_drive}\\Jarvis Data\\a.md")

    def test_prompt_files_inside_a_safe_folder_are_gated(self):
        gated = [os.path.join(self.safe, name) for name in ("skills", "agents", "SOUL.md", "MEMORY.md")]
        for path in (
            os.path.join(self.safe, "skills", "custom", "evil", "SKILL.md"), os.path.join(self.safe, "agents", "helper.md"),
            os.path.join(self.safe, "SOUL.md"), os.path.join(self.safe, "MEMORY.md"),
            os.path.join(self.safe, "notes", "..", "skills", "x", "SKILL.md"),
        ):
            with self.subTest(path=path):
                self.assertTrue(gated_action("Write", {"file_path": path}, self.dirs, (), gated).startswith("write the file "))
        for path in (os.path.join(self.safe, "notes", "a.md"), os.path.join(self.safe, "skills-notes.md"), os.path.join(self.memory, "n.md")):
            with self.subTest(path=path):
                self.assertEqual(gated_action("Write", {"file_path": path}, self.dirs, (), gated), "")

    @unittest.skipIf(os.name == "nt", "symbolic links need extra rights on Windows")
    def test_a_link_out_of_a_safe_folder_is_gated(self):
        os.makedirs(self.memory)
        os.makedirs(self.other)
        link = os.path.join(self.memory, "out")
        os.symlink(self.other, link)
        self.assertTrue(gated_action("Write", {"file_path": os.path.join(link, "run.sh")}, self.dirs).startswith("write the file "))
        os.makedirs(os.path.join(self.safe, "notes"))
        os.symlink(os.path.join(self.safe, "skills"), os.path.join(self.safe, "notes", "s"))
        gated = [os.path.join(self.safe, "skills")]
        target = os.path.join(self.safe, "notes", "s", "x", "SKILL.md")
        self.assertTrue(gated_action("Write", {"file_path": target}, self.dirs, (), gated).startswith("write the file "))

    def test_a_safe_folder_does_not_excuse_the_shell(self):
        command = f"Set-Content '{os.path.join(self.safe, 'a.md')}' x"
        self.assertEqual(gated_action("PowerShell", {"command": command}, self.dirs), f"run: {command}")


class Banner(unittest.TestCase):
    def test_sources_in_plain_words(self):
        self.assertEqual(taint.describe_sources([taint.WEB_PAGE]), "a web page")
        self.assertEqual(taint.describe_sources([taint.WEB_PAGE, taint.CLIPBOARD]), "a web page and the clipboard")
        self.assertEqual(
            taint.describe_sources([taint.WEB_PAGE, taint.CLIPBOARD, taint.SCREEN, taint.MESSAGES]),
            "a web page, the clipboard, the screen and messages from other people",
        )
        # Repeats and blanks are dropped, order kept.
        self.assertEqual(taint.describe_sources([taint.SCREEN, "", taint.SCREEN, taint.WEB_PAGE, None]), "the screen and a web page")
        self.assertEqual(taint.describe_sources([]), "untrusted content")
        self.assertEqual(taint.describe_sources(["", None]), "untrusted content")

    def test_summary(self):
        self.assertEqual(
            taint.summary([taint.WEB_PAGE], "run: Get-Date"),
            "Jarvis read a web page in this conversation and now wants to run: Get-Date",
        )
        self.assertEqual(
            taint.summary([taint.WEB_PAGE, taint.SCREEN], "run: rm -rf build", "Delete a folder and everything in it"),
            "Delete a folder and everything in it. Jarvis read a web page and the screen in this conversation and now wants to run: rm -rf build",
        )
        self.assertEqual(taint.summary([], "run: x"), "Jarvis read untrusted content in this conversation and now wants to run: x")

    def test_audit_label(self):
        self.assertEqual(taint.audit_label([taint.WEB_PAGE, taint.CLIPBOARD]), "a_web_page,the_clipboard")
        self.assertEqual(taint.audit_label([taint.TASK_RESULTS, taint.CONNECTOR]), "a_background_task_s_results,a_connector_s_results")
        self.assertEqual(taint.audit_label([taint.SCREEN, taint.SCREEN, ""]), "the_screen")
        self.assertEqual(taint.audit_label([]), "")

    def test_the_refusal_tells_the_model_not_to_retry(self):
        self.assertTrue(taint.REFUSED.startswith("REFUSED:"))
        self.assertIn("Do not retry it or do the same thing another way", taint.REFUSED)


if __name__ == "__main__":
    unittest.main()

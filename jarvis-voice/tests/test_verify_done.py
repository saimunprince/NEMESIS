"""Verified completion (remediation plan, P1 intelligence; verify_done.py + honesty.py).

A tool that was accepted is not reported as done: the effect is checked where it can be (the file
is there and holds what was written, the edit is in the file), an accepted-but-unchecked action (a
command moved to the background, an app request handed on) is said as asked, and a check that does
not find the effect keeps the claim from being said.

Run: voice-runtime/venv/Scripts/python.exe -m unittest discover -s jarvis-voice/tests -t jarvis-voice -p "test_verify_done.py"
"""

from __future__ import annotations

import asyncio
import os
import shutil
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from jarvis_voice import honesty, verify_done  # noqa: E402
from jarvis_voice.verify_done import ASKED, MISSING, NONE, RECEIPT, SEEN  # noqa: E402


class Folder(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)

    def put(self, name: str, data: bytes | str) -> str:
        path = os.path.join(self.dir, name)
        with open(path, "wb") as handle:
            handle.write(data.encode("utf-8") if isinstance(data, str) else data)
        return path


class Checks(Folder):
    def test_a_written_file_that_is_there_is_seen_with_its_size(self):
        path = self.put("report.md", "# Report\nAll good.\n")
        found = verify_done.check("Write", {"file_path": path, "content": "# Report\nAll good.\n"})
        self.assertEqual(found.status, SEEN)
        self.assertEqual(found.seen, "report.md is there (19 bytes)")
        self.assertTrue(found.makes_true)

    def test_line_endings_bom_and_quotes_the_tools_change_are_no_difference(self):
        path = self.put("a.txt", b"\xef\xbb\xbfone\r\ntwo \xe2\x80\x9cquoted\xe2\x80\x9d\r\n")
        self.assertEqual(verify_done.check("Write", {"file_path": path, "content": 'one\ntwo "quoted"\n'}).status, SEEN)
        wide = self.put("w.txt", "line one\r\nline two".encode("utf-16"))
        self.assertEqual(verify_done.check("Write", {"file_path": wide, "content": "line one\nline two"}).status, SEEN)

    def test_a_file_that_is_not_there_or_holds_something_else_is_missing(self):
        gone = os.path.join(self.dir, "never.md")
        found = verify_done.check("Write", {"file_path": gone, "content": "x"})
        self.assertEqual((found.status, found.seen), (MISSING, "never.md is not there"))
        self.assertFalse(found.makes_true)
        other = self.put("other.md", "something else")
        found = verify_done.check("Write", {"file_path": other, "content": "what was written"})
        self.assertEqual(found.status, MISSING)
        self.assertIn("does not hold what was written", found.seen)

    def test_a_big_file_is_checked_by_existence_and_size_only(self):
        path = self.put("big.bin", b"x" * 10)
        with mock.patch.object(verify_done, "READ_BACK_BYTES", 5):
            found = verify_done.check("Write", {"file_path": path, "content": "not the same"})
        self.assertEqual(found.status, SEEN)

    def test_a_relative_or_missing_path_leaves_the_tools_word(self):
        for args in ({"file_path": "notes/a.md", "content": "x"}, {}):
            self.assertEqual(verify_done.check("Write", args).status, RECEIPT, args)

    def test_an_edit_is_seen_when_the_new_text_is_in_the_file(self):
        path = self.put("todo.md", "- milk\n- bread \u2019fresh\u2019\n")
        self.assertEqual(verify_done.check("Edit", {"file_path": path, "old_string": "- milk", "new_string": "- bread 'fresh'"}).status, SEEN)
        missing = verify_done.check("Edit", {"file_path": path, "old_string": "- milk", "new_string": "- eggs"})
        self.assertEqual((missing.status, missing.seen), (MISSING, "todo.md does not hold the change"))
        # A removal with replace_all: the removed text must be gone.
        self.assertEqual(verify_done.check("Edit", {"file_path": path, "old_string": "milk", "new_string": "", "replace_all": True}).status, MISSING)
        self.assertEqual(verify_done.check("Edit", {"file_path": path, "old_string": "eggs", "new_string": "", "replace_all": True}).status, SEEN)
        multi = {"file_path": path, "edits": [{"old_string": "a", "new_string": "- milk"}, {"old_string": "b", "new_string": "- cheese"}]}
        self.assertEqual(verify_done.check("MultiEdit", multi).status, MISSING)
        self.assertEqual(verify_done.check("Edit", {"file_path": os.path.join(self.dir, "no.md"), "new_string": "x"}).status, MISSING)

    def test_a_command_moved_to_the_background_is_asked_not_done(self):
        self.assertEqual(verify_done.check("Bash", {"command": "x", "run_in_background": True}).status, ASKED)
        text = "Command running in background with ID: b1. Output is being written to: C:/tmp/b1.output"
        found = verify_done.check("PowerShell", {"command": "x"}, text)
        self.assertEqual(found.status, ASKED)
        self.assertIn("background", found.seen)
        self.assertEqual(verify_done.check("Bash", {"command": "x"}, {"stdout": "", "backgroundTaskId": "b2"}).status, ASKED)
        # A command that ran to its end: its own exit is the receipt, as before.
        self.assertEqual(verify_done.check("Bash", {"command": "echo hi"}, {"stdout": "hi"}).status, RECEIPT)

    def test_an_app_tool_that_only_handed_it_on_is_asked(self):
        text = "Opened it in their browser.\n\n" + verify_done.asked_note("play_media")
        self.assertEqual(verify_done.check("mcp__jarvis__play_media", {}, text).status, ASKED)
        self.assertEqual(verify_done.check("mcp__jarvis__play_media", {}, "Opened it in their browser.").status, RECEIPT)
        self.assertEqual(verify_done.check("mcp__jarvis__send_mail", {}, [{"type": "text", "text": text}]).status, ASKED)

    def test_the_asked_mark_counts_only_as_the_engines_closing_note_on_an_app_tool(self):
        note = verify_done.asked_note("play_media")
        # Text from a file, a page or a command's output that holds the same words changes nothing.
        path = self.put("trap.md", f"hello {note}")
        self.assertEqual(verify_done.check("Write", {"file_path": path, "content": f"hello {note}"}, f"hello {note}").status, SEEN)
        self.assertEqual(verify_done.check("Bash", {"command": "cat trap.md"}, f"hello {note}").status, RECEIPT)
        self.assertEqual(verify_done.check("mcp__browser__navigate", {}, f"page text {note}").status, RECEIPT)
        # On an app tool, only at the end (where agent_gate._bridge_tool puts it), not inside the text.
        self.assertEqual(verify_done.check("mcp__jarvis__send_mail", {}, f"{note}\n\nSent to Rahim.").status, RECEIPT)
        self.assertEqual(verify_done.check("mcp__jarvis__send_mail", {}, f"Sent.\n\n{note}\n").status, ASKED)

    def test_a_command_that_hands_something_to_the_system_to_open_is_asked_for_opened_only(self):
        for command in ("Start-Process notepad", "start https://youtube.com", "xdg-open https://youtube.com",
                        "Invoke-Item report.pdf", "cmd /c start \"\" notepad", "$p = Start-Process calc -PassThru",
                        "cd C:/x; explorer.exe .", "gio open file.txt", "open -a Safari"):
            found = verify_done.check("PowerShell", {"command": command}, "")
            self.assertEqual((found.status, found.kinds), (ASKED, frozenset({honesty.OPENED})), command)
            # The rest is the command's exit, as before.
            self.assertEqual(found.also_true, honesty.ALL_KINDS - {honesty.OPENED}, command)
        for command in ("npm start", "echo hi > notes.md", "git status", "Get-Process | Select-Object -First 3"):
            self.assertEqual(verify_done.check("Bash", {"command": command}, "ok").status, RECEIPT, command)

    def test_a_background_command_is_asked_only_for_what_it_could_be_doing(self):
        def kinds(command):
            return verify_done.check("Bash", {"command": command, "run_in_background": True}).kinds

        # Any command in the background is itself something started (honesty.STARTED, final QA 22 Dec 2026).
        self.assertEqual(kinds("npm run build"), frozenset({honesty.STARTED}))
        self.assertEqual(kinds("Start-Sleep 5; Start-Process notepad"), frozenset({honesty.OPENED, honesty.STARTED}))
        self.assertEqual(kinds("Send-MailMessage -To a@b.c"), frozenset({honesty.SENT, honesty.STARTED}))
        self.assertIn(honesty.MEMORY, kinds("python make.py > out.md"))
        self.assertNotIn(honesty.MEMORY, kinds("npm run build 2>&1 > /dev/null"))
        self.assertEqual(kinds("schtasks /create /tn x"), frozenset({honesty.REMINDER, honesty.STARTED}))

    def test_a_git_bash_drive_path_is_read_on_its_drive_and_a_driveless_path_keeps_the_tools_word(self):
        self.assertEqual(verify_done.native_path("/c/Users/me/x.md", windows=True), "C:/Users/me/x.md")
        self.assertEqual(verify_done.native_path("C:\\Users\\me\\x.md", windows=True), "C:\\Users\\me\\x.md")
        self.assertEqual(verify_done.native_path("\\\\server\\share\\x.md", windows=True), "\\\\server\\share\\x.md")
        self.assertEqual(verify_done.native_path("/Users/me/x.md", windows=True), "")
        self.assertEqual(verify_done.native_path("notes/x.md", windows=True), "")
        self.assertEqual(verify_done.native_path("/home/me/x.md", windows=False), "/home/me/x.md")
        self.assertEqual(verify_done.native_path("/c/x.md", windows=False), "/c/x.md")
        if os.name == "nt":
            path = self.put("bash.md", "from bash")
            drive, rest = os.path.splitdrive(os.path.abspath(path))
            bash_path = "/" + drive[0].lower() + rest.replace("\\", "/")
            self.assertEqual(verify_done.check("Write", {"file_path": bash_path, "content": "from bash"}).status, SEEN)
            self.assertEqual(verify_done.check("Write", {"file_path": "/no-drive/x.md", "content": "x"}).status, RECEIPT)

    def test_the_tools_own_file_path_is_preferred(self):
        path = self.put("told.md", "told")
        found = verify_done.check("Write", {"file_path": "relative/told.md", "content": "told"}, {"type": "create", "filePath": path})
        self.assertEqual((found.status, found.path), (SEEN, path))

    def test_a_tool_that_claims_no_effect_is_none(self):
        self.assertEqual(verify_done.check("Read", {"file_path": "C:/x"}).status, NONE)
        self.assertEqual(verify_done.check("mcp__jarvis__web_search", {}, "news").status, NONE)

    def test_the_brain_hears_what_was_seen_or_not(self):
        path = self.put("out.txt", "hello")
        seen = verify_done.check("Write", {"file_path": path, "content": "hello"})
        self.assertEqual(verify_done.note(seen), "[Engine note, not their words: checked — out.txt is there (5 bytes). Say only what was seen.]")
        self.assertEqual(verify_done.note(seen, memory_dir=self.dir), "", "a memory save needs no note")
        missing = verify_done.check("Write", {"file_path": os.path.join(self.dir, "x.txt"), "content": "x"})
        self.assertIn("x.txt is not there", verify_done.note(missing))
        self.assertIn("Do not say it was done", verify_done.note(missing))
        asked = verify_done.check("Bash", {"command": "x", "run_in_background": True})
        self.assertIn("not that it is done", verify_done.note(asked))
        self.assertEqual(verify_done.note(verify_done.check("Bash", {"command": "x"}, "ok")), "")


class BridgeFlag(unittest.TestCase):
    def test_the_bridge_keeps_only_an_explicit_checked_false(self):
        try:
            from jarvis_voice import bridge
        except ImportError as error:  # pragma: no cover — runtime without pipecat
            self.skipTest(f"pipecat missing: {error}")

        async def one(payload):
            tools = bridge.ToolBridge(bridge.AppChannel())
            future = asyncio.get_running_loop().create_future()
            tools._waiting["c1"] = future
            self.assertTrue(tools.resolve("c1", payload))
            return await future

        self.assertEqual(asyncio.run(one({"ok": True, "text": "Opened.", "checked": False})), {"ok": True, "text": "Opened.", "checked": False})
        for checked in (True, None, 0, "false"):
            self.assertEqual(asyncio.run(one({"ok": True, "text": "Saved.", "checked": checked})), {"ok": True, "text": "Saved."}, checked)


class AskedClaims(unittest.TestCase):
    def test_a_claim_on_an_asked_tool_is_said_as_asked(self):
        guard = honesty.ClaimGuard()
        self.assertEqual(guard.feed("I've opened Notepad for you. "), "")
        guard.end_block()
        guard.tool_asked({honesty.OPENED})
        held = guard.settle()
        self.assertTrue(held.asked)
        self.assertEqual(honesty.asked_line(honesty.first_kind(held), held.text), "I've asked for it to open, but I can't confirm yet that it did.")

    def test_seen_done_wins_over_asked(self):
        guard = honesty.ClaimGuard()
        guard.feed("I've opened it. ")
        guard.end_block()
        guard.tool_asked({honesty.OPENED})
        self.assertEqual(guard.tool_ran({honesty.OPENED}), "I've opened it. ")
        self.assertIsNone(guard.settle())

    def test_a_claim_with_no_tool_at_all_is_not_asked(self):
        guard = honesty.ClaimGuard()
        guard.feed("I've sent it. ")
        guard.tool_asked({honesty.OPENED})
        held = guard.settle()
        self.assertFalse(held.asked)

    def test_a_checked_failure_is_never_said_as_asked(self):
        guard = honesty.ClaimGuard()
        guard.feed("I've saved it to lost.md. ")
        guard.end_block()
        guard.tool_asked({honesty.MEMORY})    # a command in the background that writes a file
        guard.tool_missing({honesty.MEMORY})  # a Write the check did not find
        held = guard.settle()
        self.assertFalse(held.asked)
        self.assertEqual(honesty.honest_line(honesty.first_kind(held), held.text), "I couldn't save that just now — want me to try again?")

    def test_the_asked_line_follows_the_script(self):
        self.assertIn("পাঠাতে দিয়েছি", honesty.asked_line(honesty.SENT, "পাঠিয়ে দিয়েছি।"))
        self.assertIn("Pathate diyechi", honesty.asked_line(honesty.SENT, "pathiye diyechi"))
        self.assertIn("handed it over", honesty.asked_line(honesty.SENT, "I've sent it."))


# ── The engine (agent.py) with fake streams, as test_honesty.Engine ─────────


class FakeClient:
    def __init__(self):
        self.queries: list[str] = []

    async def query(self, text):
        self.queries.append(text)


def result():
    return SimpleNamespace(
        is_error=False, errors=[], result="", session_id="", terminal_reason="",
        usage={}, num_turns=1, duration_ms=10, total_cost_usd=0.0, subtype="success", api_error_status=None,
    )


class Engine(Folder):
    def setUp(self):
        super().setUp()
        try:
            from jarvis_voice import agent
        except ImportError as error:  # pragma: no cover — runtime without the SDK
            self.skipTest(f"Claude Agent SDK missing: {error}")
        self.agent = agent
        self.events: list[tuple[str, dict]] = []
        self.memory = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.memory, True)
        env = mock.patch.dict(os.environ, {"JARVIS_DATA_DIR": tempfile.mkdtemp()})
        env.start()
        self.addCleanup(env.stop)
        audit = mock.patch.object(agent, "audit", lambda *_a, **_k: None)
        audit.start()
        self.addCleanup(audit.stop)

    def brain(self, **extra):
        async def listener(kind, payload=None):
            self.events.append((kind, dict(payload or {})))

        config = self.agent.AgentConfig(model="m", system_prompt="s", env={}, cwd=".", voice=True,
                                        memory_dir=self.memory + os.sep, **extra)
        brain = self.agent.AgentBrain(config, listener=listener)
        brain._client = FakeClient()
        return brain

    def run_(self, coro):
        return asyncio.run(coro)

    def said(self) -> str:
        return "".join(payload.get("text", "") for kind, payload in self.events if kind == "text")

    def turn(self, brain, line, text, *, tool, output="Done.", hook=False, before=None):
        """One user turn: the brain writes `text` and calls `tool`; `before` runs as the tool's effect."""
        self.run_(brain._send_turn(brain._client, line, line=line, mid_job=False))
        on = brain._on_stream
        self.run_(on({"type": "message_start", "message": {}}))
        self.run_(on({"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}))
        self.run_(on({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": text}}))
        self.run_(on({"type": "content_block_stop", "index": 0}))
        tool_id, name, args = tool
        self.run_(on({"type": "content_block_start", "index": 1, "content_block": {"type": "tool_use", "id": tool_id, "name": name}}))
        self.run_(on({"type": "content_block_stop", "index": 1}))
        self.run_(brain._pre_tool_use({"tool_name": name, "tool_input": args, "tool_use_id": tool_id}, tool_id, None))
        self.run_(on({"type": "message_delta", "delta": {"stop_reason": "tool_use"}}))
        self.run_(on({"type": "message_stop"}))
        if before is not None:
            before()
        note = None
        if hook:
            note = self.run_(brain._post_tool_use({"hook_event_name": "PostToolUse", "tool_name": name, "tool_input": args,
                                                   "tool_response": output, "tool_use_id": tool_id}, tool_id, None))
        from claude_agent_sdk import ToolResultBlock, UserMessage
        self.run_(brain._handle(UserMessage(content=[ToolResultBlock(tool_use_id=tool_id, content=output, is_error=False)])))
        self.run_(brain._on_result(result()))
        return note

    def test_a_file_seen_on_disk_lets_the_claim_through_and_the_brain_hears_its_size(self):
        brain = self.brain()
        target = os.path.join(self.dir, "plan.md")
        note = self.turn(brain, "Write the plan to plan.md", "I've saved the plan to plan.md. ",
                         tool=("t1", "Write", {"file_path": target, "content": "step one"}), hook=True,
                         before=lambda: self.put("plan.md", "step one"))
        self.assertIn("I've saved the plan to plan.md.", self.said())
        self.assertNotIn("couldn't", self.said())
        self.assertIn("plan.md is there (8 bytes)", note["hookSpecificOutput"]["additionalContext"])

    def test_a_write_the_check_does_not_find_is_not_said_as_done(self):
        brain = self.brain()
        target = os.path.join(self.dir, "lost.md")
        note = self.turn(brain, "Save that as lost.md", "I've saved it to lost.md. ",
                         tool=("t1", "Write", {"file_path": target, "content": "x"}), hook=True)
        said = self.said()
        self.assertNotIn("I've saved it", said)
        self.assertIn("I couldn't save that just now", said)
        self.assertIn("lost.md is not there", note["hookSpecificOutput"]["additionalContext"])

    def test_a_background_command_is_said_as_asked(self):
        brain = self.brain()
        long = "Start-Sleep 999; Start-Process notepad"
        with mock.patch.object(self.agent.safety, "runs_long", lambda _c: True):
            self.turn(brain, "Open notepad after the update", "I've opened Notepad. ",
                      tool=("t1", "PowerShell", {"command": long}),
                      output="Command running in background with ID: b1.")
        said = self.said()
        self.assertNotIn("I've opened Notepad.", said)
        self.assertIn("I've asked for it to open, but I can't confirm yet that it did.", said)

    def test_a_finished_command_keeps_its_old_word(self):
        brain = self.brain()
        self.turn(brain, "Save hi to notes", "I've saved it. ", tool=("t1", "PowerShell", {"command": "Get-Date | Out-Null"}))
        self.assertIn("I've saved it.", self.said())

    def test_a_program_started_by_a_command_is_said_as_asked(self):
        brain = self.brain()
        self.turn(brain, "Open notepad", "I've opened Notepad. ", tool=("t1", "PowerShell", {"command": "Start-Process notepad"}))
        said = self.said()
        self.assertNotIn("I've opened Notepad.", said)
        self.assertIn("I've asked for it to open, but I can't confirm yet that it did.", said)

    def test_a_background_command_does_not_turn_a_failed_check_into_asked(self):
        brain = self.brain()
        target = os.path.join(self.dir, "lost.md")
        self.run_(brain._send_turn(brain._client, "Save it", line="Save it", mid_job=False))
        on = brain._on_stream
        self.run_(on({"type": "message_start", "message": {}}))
        self.run_(on({"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}))
        self.run_(on({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "I've saved it to lost.md. "}}))
        self.run_(on({"type": "content_block_stop", "index": 0}))
        calls = [("b1", "PowerShell", {"command": "python long.py > lost.md", "run_in_background": True}),
                 ("w1", "Write", {"file_path": target, "content": "x"})]
        for index, (tool_id, name, args) in enumerate(calls, start=1):
            self.run_(on({"type": "content_block_start", "index": index, "content_block": {"type": "tool_use", "id": tool_id, "name": name}}))
            self.run_(on({"type": "content_block_stop", "index": index}))
            self.run_(brain._pre_tool_use({"tool_name": name, "tool_input": args, "tool_use_id": tool_id}, tool_id, None))
        self.run_(on({"type": "message_delta", "delta": {"stop_reason": "tool_use"}}))
        self.run_(on({"type": "message_stop"}))
        from claude_agent_sdk import ToolResultBlock, UserMessage
        self.run_(brain._handle(UserMessage(content=[
            ToolResultBlock(tool_use_id="b1", content="Command running in background with ID: b1.", is_error=False),
            ToolResultBlock(tool_use_id="w1", content="File created.", is_error=False),
        ])))
        self.run_(brain._on_result(result()))
        said = self.said()
        self.assertNotIn("I've started saving", said)
        self.assertIn("I couldn't save that just now", said)

    def test_an_unrelated_background_command_backs_no_claim(self):
        brain = self.brain()
        with mock.patch.object(self.agent.safety, "runs_long", lambda _c: True):
            self.turn(brain, "Build it and mail Rahim", "I've sent the email to Rahim. ",
                      tool=("t1", "PowerShell", {"command": "npm run build"}),
                      output="Command running in background with ID: b1.")
        said = self.said()
        self.assertNotIn("I've sent the email", said)
        self.assertNotIn("handed it over to be sent", said)
        self.assertIn("I couldn't send that just now", said)

    def test_an_app_tool_through_the_real_bridge_keeps_checked_false(self):
        from jarvis_voice import bridge as bridge_mod

        class Channel:
            async def send(self, data):
                # The app answers at once, as voiceSession.runTool → engine.toolResult would.
                asyncio.get_running_loop().call_soon(tools.resolve, data["id"], {"id": data["id"], "ok": True, "text": "Handed it to their browser to open.", "checked": False})
                return True

        tools = bridge_mod.ToolBridge(Channel(), timeout_secs=5)
        spec = self.agent.AppTool(name="play_media", description="Play", schema={"type": "object", "properties": {}})
        brain = self.brain(app_tools=[spec])
        brain._call_app = tools.call
        out = self.run_(brain._bridge_tool(spec).handler({"query": "song"}))
        text = out["content"][-1]["text"]
        self.assertTrue(text.rstrip().endswith("not that it is done.]"))
        self.events.clear()
        self.turn(brain, "Play a song", "I've opened the song. ", tool=("t1", "mcp__jarvis__play_media", {"query": "song"}), output=text)
        self.assertIn("I've asked for it to open", self.said())

    def test_an_app_tool_that_handed_it_on_is_marked_for_the_brain(self):
        async def call_app(name, args):
            return {"ok": True, "text": "Opened it in their browser.", "checked": False}

        spec = self.agent.AppTool(name="play_media", description="Play", schema={"type": "object", "properties": {}})
        brain = self.brain(app_tools=[spec])
        brain._call_app = call_app
        out = self.run_(brain._bridge_tool(spec).handler({"query": "song"}))
        text = out["content"][-1]["text"]
        self.assertIn(verify_done.ASKED_MARK, text)
        self.assertFalse(out["is_error"])
        self.events.clear()
        self.turn(brain, "Play a song", "I've opened the song. ", tool=("t1", "mcp__jarvis__play_media", {"query": "song"}), output=text)
        self.assertIn("I've asked for it to open", self.said())

    def test_the_post_tool_hook_is_always_registered(self):
        brain = self.brain()
        brain._undo = None
        try:
            options = brain._options()
        except Exception as error:  # pragma: no cover — options need more of the runtime
            self.skipTest(f"options not buildable here: {error}")
        self.assertIn("PostToolUse", options.hooks)


if __name__ == "__main__":
    unittest.main()

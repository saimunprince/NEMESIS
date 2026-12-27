"""User skills' declared permissions: the tool map, config parsing and the active-skill flow.

Run (from jarvis-voice/):  python -m unittest discover -s tests -p "test_skill_perms*.py" -v
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import skill_perms, taint  # noqa: E402
from jarvis_voice.config import Skills, _parse_skills  # noqa: E402


class NonePermission(unittest.TestCase):
    def test_none_alone_allows_only_harmless_tools(self):
        perms = skill_perms.clean(["none"])
        self.assertEqual(perms, ["none"])  # declared, so the skill is restricted
        self.assertTrue(skill_perms.allowed("mcp__jarvis__play_media", perms)[0])
        self.assertTrue(skill_perms.allowed("Skill", perms)[0])
        for tool in ("Read", "Bash", "WebSearch", "mcp__jarvis__remember", "mcp__computer__click"):
            self.assertFalse(skill_perms.allowed(tool, perms)[0], tool)

    def test_none_next_to_other_words_is_ignored(self):
        self.assertEqual(skill_perms.clean(["none", "web"]), ["web"])

    def test_denial_says_no_tools(self):
        self.assertIn("use no tools", skill_perms.denial("unit-converter", ["none"], "it did not declare shell"))


class ToolMap(unittest.TestCase):
    def test_builtin_tools(self):
        cases = {
            "Bash": "shell", "PowerShell": "shell", "TaskStop": "shell",
            "Write": "write_files", "Edit": "write_files", "MultiEdit": "write_files", "NotebookEdit": "write_files",
            "Read": "read_files", "Grep": "read_files", "Glob": "read_files",
            "WebFetch": "web", "WebSearch": "web",
        }
        for tool, perm in cases.items():
            self.assertEqual(skill_perms.permission_for(tool), perm, tool)

    def test_app_and_mcp_tools(self):
        cases = {
            "mcp__jarvis__web_search": "web",
            "mcp__research__deep_research": "web",
            "mcp__computer__screenshot": "screen",
            "mcp__computer__left_click": "screen",
            "mcp__jarvis__take_screenshot": "screen",
            "mcp__jarvis__remember": "memory",
            "mcp__jarvis__recall": "memory",
            "mcp__jarvis__forget": "memory",
            "mcp__memory__search": "memory",
            "mcp__jarvis-memory__add": "memory",
            "mcp__phone__message_phone": "messages",
            "mcp__jarvis__send_whatsapp": "messages",
            "mcp__whatsapp__send": "messages",
            "mcp__undo__undo_last_change": "write_files",
        }
        for tool, perm in cases.items():
            self.assertEqual(skill_perms.permission_for(tool), perm, tool)

    def test_memory_folder_files_need_memory(self):
        self.assertEqual(skill_perms.permission_for("Write", in_memory=True), "memory")
        self.assertEqual(skill_perms.permission_for("Read", in_memory=True), "memory")
        self.assertEqual(skill_perms.permission_for("PowerShell", in_memory=True), "shell")

    def test_allowed_and_denied(self):
        self.assertEqual(skill_perms.allowed("Read", ["read_files"]), (True, ""))
        ok, reason = skill_perms.allowed("PowerShell", ["read_files", "web"])
        self.assertFalse(ok)
        self.assertEqual(reason, "it did not declare shell")

    def test_unknown_tools_fail_closed(self):
        for tool in (
            "CronCreate", "mcp__jarvis__clipboard_read", "mcp__jarvis__clipboard_write", "mcp__jarvis__brand_new",
            "mcp__someserver__do", "Agent", "SomethingNew", "",
        ):
            ok, reason = skill_perms.allowed(tool, list(skill_perms.PERMISSIONS))
            self.assertFalse(ok, tool)
            self.assertIn("not covered", reason)

    def test_harmless_tools_always_allowed(self):
        for tool in ("Skill", "TodoWrite", "ToolSearch", "mcp__self__what_can_you_do"):
            self.assertEqual(skill_perms.allowed(tool, []), (True, ""), tool)

    def test_app_ui_and_media_tools_always_allowed(self):
        for bare in (
            "play_media", "media_control", "open_info_panel", "close_panel", "show_screen", "send_notification",
            "today_headline_print_tool", "ask_user", "end_session", "load_skill",
        ):
            self.assertEqual(skill_perms.allowed("mcp__jarvis__" + bare, []), (True, ""), bare)
        # Only under the app's own server: the same bare name elsewhere is not exempt.
        self.assertFalse(skill_perms.allowed("mcp__other__play_media", [])[0])
        self.assertFalse(skill_perms.allowed("play_media", [])[0])

    def test_every_app_tool_is_classified(self):
        """Each tool the app declares (dist-src tool declarations) is harmless or needs a permission, except clipboard."""
        app_tools = (
            "web_search", "take_screenshot", "look_at_camera", "show_visual", "memory", "recall", "remember", "forget",
            "follow_up", "remember_photo", "remember_face", "query_recent_chat", "manage_notes", "manage_tasks",
            "play_media", "media_control", "open_info_panel", "close_panel", "show_screen", "send_notification",
            "today_headline_print_tool", "ask_user", "end_session", "load_skill",
            "agent_task", "agent_task_update", "agent_task_stop", "agent_task_resume", "agent_task_status",
        )
        for bare in app_tools:
            name = "mcp__jarvis__" + bare
            known = bare in skill_perms.APP_HARMLESS or skill_perms.permission_for(name) is not None
            self.assertTrue(known, bare)
        self.assertEqual(skill_perms.permission_for("mcp__jarvis__manage_tasks"), "memory")
        self.assertEqual(skill_perms.permission_for("mcp__jarvis__agent_task"), "shell")
        self.assertEqual(skill_perms.permission_for("mcp__jarvis__show_visual"), "screen")
        self.assertEqual(skill_perms.permission_for("mcp__tasks__start_task"), "shell")
        self.assertEqual(skill_perms.permission_for("mcp__tasks__steer_task"), "shell")
        self.assertFalse(skill_perms.allowed("mcp__jarvis__agent_task", ["web"])[0])

    def test_clean_and_names(self):
        self.assertEqual(skill_perms.clean(["web", "shell", "web", "root", 3, None]), ["shell", "web"])
        self.assertEqual(skill_perms.clean(None), [])
        self.assertEqual(skill_perms.skill_name("jarvis:weekly-report"), "weekly-report")
        self.assertEqual(skill_perms.skill_name("/weekly-report"), "weekly-report")
        self.assertEqual(skill_perms.skill_name("weekly-report"), "weekly-report")

    def test_denial_message(self):
        text = skill_perms.denial("weekly-report", ["web", "read_files"], "it did not declare shell")
        self.assertIn("The skill weekly-report is only allowed to: read_files, web; it did not declare shell.", text)


class ConfigParsing(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = self.tmp.name
        os.makedirs(os.path.join(root, ".claude-plugin"))
        os.makedirs(os.path.join(root, "skills"))
        with open(os.path.join(root, ".claude-plugin", "plugin.json"), "w", encoding="utf-8") as handle:
            json.dump({"name": "jarvis"}, handle)
        self.root = root

    def tearDown(self):
        self.tmp.cleanup()

    def parse(self, permissions):
        return _parse_skills({"plugin": self.root, "names": ["report", "notes"], "permissions": permissions})

    def test_default_is_empty(self):
        self.assertEqual(Skills().permissions, {})
        self.assertEqual(_parse_skills({"plugin": self.root, "names": ["report"]}).permissions, {})

    def test_keeps_known_words_for_listed_names(self):
        skills = self.parse({"report": ["web", "read_files", "fly"], "notes": [], "ghost": ["shell"]})
        self.assertTrue(skills.on)
        self.assertEqual(skills.permissions, {"report": ["read_files", "web"]})

    def test_bad_shapes_are_ignored(self):
        self.assertEqual(self.parse("web").permissions, {})
        self.assertEqual(self.parse({"report": "web", "notes": {"x": 1}}).permissions, {})
        self.assertEqual(self.parse({"report": ["fly"]}).permissions, {})


class ActiveSkillFlow(unittest.TestCase):
    """agent.py's PreToolUse decision (`_decide` / `_review`) with a declared skill."""

    def setUp(self):
        try:
            from jarvis_voice import agent
        except ImportError as error:  # pragma: no cover — runtime without the SDK
            self.skipTest(f"Claude Agent SDK missing: {error}")
        self.agent = agent
        self.audits: list[tuple[str, dict]] = []
        patcher = mock.patch.object(agent, "audit", lambda kind, **fields: self.audits.append((kind, fields)))
        patcher.start()
        self.addCleanup(patcher.stop)

    def brain(self, perms):
        async def listener(*_args, **_kwargs):
            return None

        config = self.agent.AgentConfig(
            model="m", system_prompt="s", env={}, cwd=".", voice=False,
            skills_plugin="", skills=["jarvis:report", "jarvis:free"], skill_permissions=perms,
        )
        return self.agent.AgentBrain(config, listener=listener)

    def decide(self, brain, name, args=None):
        return asyncio.run(brain._decide(name, dict(args or {}), None))

    def test_no_skill_means_no_limits(self):
        brain = self.brain({"report": ["web"]})
        self.assertEqual(self.decide(brain, "PowerShell", {"command": "Get-Date"}), (True, ""))

    def test_declared_skill_limits_tools_until_turn_end(self):
        brain = self.brain({"report": ["web", "read_files"]})
        self.assertEqual(self.decide(brain, "Skill", {"skill": "jarvis:report"}), (True, ""))
        self.assertEqual(self.decide(brain, "Read", {"file_path": "C:/x.txt"}), (True, ""))
        self.assertEqual(self.decide(brain, "WebFetch", {"url": "https://example.com"}), (True, ""))
        allowed, message = self.decide(brain, "PowerShell", {"command": "Get-Date"})
        self.assertFalse(allowed)
        self.assertIn("The skill report is only allowed to: read_files, web; it did not declare shell.", message)
        allowed, message = self.decide(brain, "mcp__tasks__start_task", {"goal": "x"})
        self.assertFalse(allowed)
        self.assertEqual(self.audits[0][0], "tool_denied")
        self.assertEqual(self.audits[0][1]["tool"], "PowerShell")
        self.assertEqual(self.audits[0][1]["skill"], "report")
        self.assertEqual(len(self.audits), 2)
        # The turn ends: the limits go with it. The web page read above stays in the conversation (R11), so the
        # command is now asked about on screen instead of refused for the skill.
        from jarvis_voice import approval

        result = mock.Mock(is_error=False, session_id="", terminal_reason="")
        with mock.patch.object(brain, "_record_brain_use", mock.AsyncMock()):
            asyncio.run(brain._on_result(result))
        with mock.patch.object(approval.APPROVALS, "ask", mock.AsyncMock(return_value=True)) as ask:
            self.assertEqual(self.decide(brain, "PowerShell", {"command": "Get-Date"}), (True, ""))
        ask.assert_awaited_once()
        self.assertIn("a web page in this conversation", ask.await_args.args[0])

    def test_undeclared_skill_stays_unrestricted(self):
        brain = self.brain({"report": ["web"]})
        self.decide(brain, "Skill", {"skill": "jarvis:free"})
        self.assertEqual(self.decide(brain, "PowerShell", {"command": "Get-Date"}), (True, ""))

    def test_second_skill_does_not_widen_limits(self):
        brain = self.brain({"report": ["web"]})
        self.decide(brain, "Skill", {"skill": "report"})
        self.assertEqual(self.decide(brain, "Skill", {"skill": "jarvis:free"}), (True, ""))
        self.assertFalse(self.decide(brain, "PowerShell", {"command": "Get-Date"})[0])

    def test_media_and_panels_run_inside_a_web_only_skill(self):
        brain = self.brain({"report": ["web"]})
        self.decide(brain, "Skill", {"skill": "report"})
        for bare in ("play_media", "media_control", "open_info_panel", "close_panel"):
            self.assertEqual(self.decide(brain, "mcp__jarvis__" + bare, {}), (True, ""), bare)
        self.assertFalse(self.decide(brain, "mcp__jarvis__clipboard_read", {})[0])
        self.assertFalse(self.decide(brain, "mcp__jarvis__manage_tasks", {"action": "list"})[0])

    def test_memory_folder_needs_memory_permission(self):
        with tempfile.TemporaryDirectory() as memory_dir:
            brain = self.brain({"report": ["write_files"]})
            brain._config.memory_dir = memory_dir
            self.decide(brain, "Skill", {"skill": "report"})
            allowed, message = self.decide(brain, "Write", {"file_path": os.path.join(memory_dir, "MEMORY.md"), "content": "x"})
            self.assertFalse(allowed)
            self.assertIn("did not declare memory", message)


if __name__ == "__main__":
    unittest.main()

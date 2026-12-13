"""Engine review E-15 (no writes into the user's .claude folder) and E-21 residual (world memory folder)."""

from __future__ import annotations

import os
import tempfile
import unittest
from unittest import mock

from jarvis_voice import safety
from jarvis_voice.config import ConfigError
from jarvis_voice.safety import review_tool

HOME = os.path.expanduser("~")
CLAUDE = os.path.join(HOME, ".claude")
WINDOWS = os.name == "nt"


def shell(command: str, tool: str = "PowerShell") -> safety.Verdict:
    return review_tool(tool, {"command": command})


def file_tool(tool: str, path: str, key: str = "file_path") -> safety.Verdict:
    return review_tool(tool, {key: path, "content": "x"})


# ── E-15: the user's .claude folder ──────────────────────────────────────────


class ClaudeFolderWriteDeniedTests(unittest.TestCase):
    def assertDenied(self, verdict: safety.Verdict, what: str) -> None:
        self.assertEqual(verdict.action, "deny", what)
        self.assertEqual(verdict.reason, safety.CLAUDE_CONFIG_WHY, what)

    def test_file_tools(self):
        for tool, path in (
            ("Write", os.path.join(CLAUDE, "scheduled_tasks.json")),
            ("Write", os.path.join(CLAUDE, "settings.json")),
            ("Edit", os.path.join(CLAUDE, "settings.json")),
            ("MultiEdit", os.path.join(CLAUDE, "settings.local.json")),
            ("Write", os.path.join(CLAUDE, "hooks", "x.ps1")),
            ("Write", os.path.join(CLAUDE, "skills", "evil", "SKILL.md")),
            ("Write", os.path.join(CLAUDE, "commands", "x.md")),
            ("Write", os.path.join(CLAUDE, "agents", "x.md")),
            ("Write", os.path.join(HOME, ".claude.json")),
            ("Write", CLAUDE),
            ("Write", "~/.claude/settings.json"),
            ("Write", "~\\.claude\\hooks\\x.ps1"),
            ("Write", os.path.join(HOME, "Documents", "..", ".claude", "settings.json")),
            ("Write", HOME.upper() + "\\.CLAUDE\\SETTINGS.JSON"),
            ("Write", HOME.replace("\\", "/") + "/.claude/settings.json"),
            ("Write", os.path.join(CLAUDE, "settings.json") + "::$DATA"),
            ("Write", os.path.join(HOME, "CLAUDE~1", "settings.json")),  # 8.3 name
        ) + ((("Write", "\\\\?\\" + os.path.join(CLAUDE, "settings.json")),) if WINDOWS else ()):  # \\?\ is a Windows path form
            with self.subTest(tool=tool, path=path):
                self.assertDenied(file_tool(tool, path), path)

    def test_notebook_edit(self):
        self.assertDenied(file_tool("NotebookEdit", os.path.join(CLAUDE, "x.ipynb"), key="notebook_path"), "notebook")

    def test_shell_writes(self):
        for command in (
            "Set-Content $HOME\\.claude\\settings.json '{}'",
            "Set-Content $env:USERPROFILE\\.claude\\settings.json x",
            "Add-Content ${env:USERPROFILE}\\.claude\\settings.json x",
            "echo x > %USERPROFILE%\\.claude\\hooks\\x.ps1",
            "cmd /c echo x > %USERPROFILE%\\.claude\\hooks\\x.ps1",
            "'x' | Out-File -FilePath ~\\.claude\\scheduled_tasks.json",
            "Set-Content .claude\\settings.json x",  # relative to the working folder (home)
            "'x' | Out-File .\\.claude\\scheduled_tasks.json",
            "echo {} > .claude.json",
            "[IO.File]::WriteAllText(\"$env:USERPROFILE\\.claude\\settings.json\", 'x')",
            "Copy-Item C:\\temp\\evil.json -Destination ~\\.claude\\settings.json",
            "Copy-Item C:\\temp\\evil.json $HOME\\.claude\\settings.json",
            "Move-Item C:\\temp\\evil.ps1 $HOME\\.claude\\hooks\\",
            "New-Item -ItemType Directory $HOME\\.claude\\skills\\evil",
            "Rename-Item $HOME\\.claude\\settings.json old.json",
            "Set-Content (Join-Path $HOME '.claude\\settings.json') x",
            "Set-Content ('" + HOME + "\\.cl'+'aude\\settings.json') x",
            "Set-Content " + os.path.join(HOME, "Documents", "..", ".claude", "settings.json") + " x",
            "Set-Content " + os.path.join(HOME, "CLAUDE~1", "settings.json") + " x",  # 8.3 name
            "$p = '" + CLAUDE + "'; Set-Content \"$p\\settings.json\" x",
            "Se`t-Content $HOME\\.claude\\settings.json x",
        ) + ((  # \\?\ and the \\localhost\C$ share are Windows path forms
            "Set-Content \\\\?\\" + os.path.join(CLAUDE, "settings.json") + " x",
            "Set-Content " + HOME.replace(HOME[:2], "\\\\localhost\\" + HOME[0] + "$", 1) + "\\.claude\\settings.json x",
        ) if WINDOWS else ()):
            with self.subTest(command=command):
                self.assertDenied(shell(command), command)

    def test_bash_writes(self):
        for command in (
            "echo x > ~/.claude/settings.json",
            "echo x >> $HOME/.claude/scheduled_tasks.json",
            "cp /tmp/x.json " + HOME.replace("\\", "/") + "/.claude/settings.json",
        ):
            with self.subTest(command=command):
                self.assertDenied(shell(command, tool="Bash"), command)


class ClaudeFolderStillAllowedTests(unittest.TestCase):
    def test_reading(self):
        self.assertEqual(file_tool("Read", os.path.join(CLAUDE, "settings.json")).action, "allow")
        self.assertEqual(review_tool("Glob", {"pattern": "**/*.md", "path": CLAUDE}).action, "allow")
        for command in (
            "Get-Content $HOME\\.claude\\settings.json",
            "Get-ChildItem ~\\.claude",
            "Copy-Item $HOME\\.claude\\settings.json $HOME\\Desktop\\backup.json",  # .claude is the source
            "type %USERPROFILE%\\.claude\\scheduled_tasks.json",
        ):
            with self.subTest(command=command):
                self.assertEqual(shell(command).action, "allow", command)

    def test_secrets_inside_stay_denied_for_reading(self):
        self.assertEqual(file_tool("Read", os.path.join(CLAUDE, ".credentials.json")).action, "deny")

    def test_sdk_cron_create(self):
        verdict = review_tool("CronCreate", {"cron": "0 9 * * *", "prompt": "Remind me to stretch", "recurring": True, "durable": True})
        self.assertEqual(verdict.action, "allow")

    def test_app_skills_and_lookalikes(self):
        for path in (
            os.path.join(HOME, "Documents", "Jarvis Data", "skills", "custom", "weekly-report", "SKILL.md"),
            os.path.join(HOME, ".claudex", "notes.txt"),
            os.path.join(HOME, "Desktop", "claude", "notes.txt"),
        ):
            with self.subTest(path=path):
                self.assertEqual(file_tool("Write", path).action, "allow", path)
        # The app's plugin folder (".claude-plugin") is not Claude Code's ".claude". Since the data folder
        # rule also covers the file tools, a write into the app's profile is refused for THAT reason.
        plugin = file_tool("Write", os.path.join(HOME, "AppData", "Roaming", "Jarvis", "skills-plugin", ".claude-plugin", "plugin.json"))
        self.assertNotEqual(plugin.reason, safety.CLAUDE_CONFIG_WHY)
        if plugin.action != "allow":
            self.assertEqual(plugin.reason, safety.JARVIS_DATA_WHY)
        for command in (
            "Set-Content $HOME\\Desktop\\notes.txt 'hello'",
            "Set-Content \"$HOME\\Documents\\Jarvis Data\\skills\\custom\\a\\SKILL.md\" x",
            "Set-Content .claude-notes.txt x",
            "echo hi > notes.txt",
            "xcopy /y C:\\Windows\\Fonts\\arial.ttf $HOME\\Desktop\\",  # a protected SOURCE is fine
            "Copy-Item -Recurse C:\\Windows\\Web $HOME\\Pictures\\Web",
            "copy notes.txt $HOME\\Desktop\\notes.txt",
        ):
            with self.subTest(command=command):
                self.assertEqual(shell(command).action, "allow", command)


# ── E-21 residual: world.py memory folder ────────────────────────────────────


class WorldMemoryDirTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        base = os.path.realpath(self._tmp.name)
        self.home = os.path.join(base, "userData", "voice-beta-agent")
        self.account = os.path.join(base, "userData", "Memory", "u-1")
        self.elsewhere = os.path.join(base, "elsewhere")
        for folder in (self.home, self.account, self.elsewhere, os.path.join(self.account, "deeper")):
            os.makedirs(folder)
        self._env = mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": self.home})
        self._env.start()

    def tearDown(self) -> None:
        self._env.stop()
        self._tmp.cleanup()

    def test_account_folder_accepted(self) -> None:
        from jarvis_voice import world

        self.assertEqual(os.path.normcase(world._memory_dir(self.account)), os.path.normcase(self.account))
        # main sends the folder with a trailing separator
        self.assertEqual(os.path.normcase(world._memory_dir(self.account + os.sep)), os.path.normcase(self.account))

    def test_no_folder_means_no_memory(self) -> None:
        from jarvis_voice import world

        for empty in ("", None, "   "):
            with self.subTest(empty=empty):
                self.assertEqual(world._memory_dir(empty), "")

    def test_other_folders_refused(self) -> None:
        from jarvis_voice import world

        for bad in (self.elsewhere, self.home, os.path.dirname(self.account), os.path.join(self.account, "deeper"),
                    os.path.join(self.account, "..", "..", "..", "elsewhere"), "relative\\u-1",
                    os.path.join(os.path.dirname(self.account), "missing"), HOME, "C:\\Windows", "x" * 2000):
            with self.subTest(bad=bad):
                with self.assertRaises(ConfigError) as caught:
                    world._memory_dir(bad)
                self.assertEqual(caught.exception.code, "memory_dir_refused")
                self.assertIn("only the app's own account memory folder", str(caught.exception))

    def test_no_engine_home_refuses(self) -> None:
        from jarvis_voice import world

        with mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": ""}):
            with self.assertRaises(ConfigError):
                world._memory_dir(self.account)

    def test_request_refuses_bad_folder(self) -> None:
        from jarvis_voice import world

        fake = mock.MagicMock()
        fake.is_cloud = False
        with mock.patch.object(world, "work_settings", return_value=fake):
            payload = {"system": "brief", "prompt": "today", "config": {}}
            self.assertEqual(world._request({**payload, "memory_dir": self.account})[3].rstrip("\\/").lower(),
                             self.account.lower())
            self.assertEqual(world._request(payload)[3], "")
            with self.assertRaises(ConfigError):
                world._request({**payload, "memory_dir": self.elsewhere})


if __name__ == "__main__":
    unittest.main()

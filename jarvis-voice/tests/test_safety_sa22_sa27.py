"""SA-22 (rest) and SA-27 (docs/SECURITY_AUDIT.md): secret reads and deletes the command rules missed.

Every test passes a command STRING or a file-tool input to the review functions; nothing is run.
The Windows classes use the fixed fake environment of test_safety_gaps (C:\\Users\\someone), and
the brain's working folder is that home folder, as in the app (config.agent_workspace).
"""

from __future__ import annotations

import asyncio
import os
import unittest
from unittest import mock

from jarvis_voice import safety
from tests.test_safety_gaps import EVERYDAY_BASH, EVERYDAY_POWERSHELL, FAKE_ENV, HOME, WINDOWS, WINDOWS_ONLY

CORE = safety.CORE_FOLDER_WHY
SECRET_SHELL = safety.SECRET_SHELL_WHY
SECRET_FILE = safety.SECRET_WHY


def pair(verdict: safety.Verdict) -> tuple[str, str]:
    return verdict.action, verdict.reason


class _Home(unittest.TestCase):
    """Fixed Windows environment; the shell starts in the home folder."""

    cwd = HOME

    def setUp(self) -> None:
        patcher = mock.patch.dict(os.environ, FAKE_ENV)
        patcher.start()
        self.addCleanup(patcher.stop)

    def verdict(self, command: str, tool: str = "PowerShell", cwd: str | None = None) -> safety.Verdict:
        return safety.review_tool(tool, {"command": command}, cwd=self.cwd if cwd is None else cwd)

    def refused(self, cases, why: str, tool: str = "PowerShell") -> None:
        for command in cases:
            with self.subTest(command=command, tool=tool):
                self.assertEqual(pair(self.verdict(command, tool)), ("deny", why))

    def passes(self, cases, tool: str = "PowerShell") -> None:
        for command in cases:
            with self.subTest(command=command, tool=tool):
                self.assertEqual(pair(self.verdict(command, tool)), ("allow", ""))


# ── SA-27: a relative delete is read in the shell's working folder ───────────


@unittest.skipUnless(WINDOWS, WINDOWS_ONLY)
class WorkingFolderDeletes(_Home):
    WIPES = (
        "Remove-Item * -Recurse -Force",
        "Remove-Item -Recurse -Force -Path *",
        "Remove-Item . -Recurse -Force",
        "Remove-Item .. -Recurse -Force",
        "Remove-Item Documents -Recurse -Force",
        "Remove-Item .\\Desktop -Recurse",
        "Remove-Item AppData -Recurse -Force",
        "rd /s /q Downloads",
        "cmd /c rd /s /q Pictures",
        "cd Documents; Remove-Item * -Recurse -Force",
    )
    WIPES_BASH = ("rm -rf *", "rm -rf .", "rm -rf ./Downloads", "rm -rf Documents/", "cd Desktop && rm -rf *")
    KEEPS = (
        "Remove-Item notes.txt",
        "Remove-Item *.tmp",
        "Remove-Item Documents\\old -Recurse",
        "Remove-Item proj\\build -Recurse -Force",
        "cd Desktop; Remove-Item old -Recurse",
        "cd C:\\proj; Remove-Item * -Recurse -Force",
    )
    KEEPS_BASH = ("rm -rf node_modules", "rm -f notes.txt", "rm -rf proj/build", "cd /c/proj && rm -rf *")

    def test_a_delete_of_the_home_folder_or_a_folder_in_it_is_refused(self):
        self.refused(self.WIPES, CORE)
        self.refused(self.WIPES_BASH, CORE, tool="Bash")

    def test_deletes_inside_the_folders_still_run(self):
        self.passes(self.KEEPS)
        self.passes(self.KEEPS_BASH, tool="Bash")

    def test_the_everyday_list_stays_allowed_with_the_working_folder_known(self):
        self.passes(EVERYDAY_POWERSHELL)
        self.passes(EVERYDAY_BASH, tool="Bash")

    def test_a_working_folder_that_is_not_a_root_changes_nothing(self):
        self.assertEqual(self.verdict("Remove-Item * -Recurse -Force", cwd="C:\\proj").action, "allow")
        # A relative working folder ("." in tests) is not known: as before, no folder.
        self.assertEqual(self.verdict("Remove-Item notes.txt", cwd=".").action, "allow")


# ── SA-27: continued lines (Bash `\`, cmd `^`) ───────────────────────────────


@unittest.skipUnless(WINDOWS, WINDOWS_ONLY)
class ContinuedLines(_Home):
    cwd = ""

    def test_a_command_split_over_lines_is_read_joined(self):
        self.refused(("rm -rf ~/Doc\\\numents", "rm -rf /c/Win\\\ndows", "rm -rf \\\n  ~/Desktop"), CORE, tool="Bash")
        self.refused(("cmd /c rd /s /q C:\\Win^\ndows", "cmd /c rd /s /q C:\\Win^\r\ndows"), CORE)
        self.refused(("cat ~/.ssh/id_\\\nrsa", "cp ~/.git-cre\\\ndentials /tmp/x"), SECRET_SHELL, tool="Bash")

    def test_ordinary_continued_lines_still_run(self):
        self.passes(("npm install && \\\n  npm run build", "docker build \\\n  -t app .", "git commit \\\n  -m done"), tool="Bash")
        self.passes(("dir C:\\\nGet-Process", "echo one ^\n two"))

    def test_the_first_refusal_wins_when_both_forms_are_refused(self):
        verdict = self.verdict("format d:\\\nrm -rf /c/Win\\\ndows", tool="Bash")
        self.assertEqual(verdict.action, "deny")
        self.assertIn("format", verdict.reason)

    def test_a_memory_redo_is_kept_from_the_written_form(self):
        memory = os.path.join(HOME, "AppData", "Roaming", "Jarvis", "Memory", "me")
        command = f"Get-ChildItem '{memory}' | Remove-Item ^\n-Force"
        verdict = safety.review_powershell(command, memory_dir=memory)
        self.assertEqual(verdict.action, "redo")


# ── SA-22: secrets named relative to a folder the command moved to ───────────


@unittest.skipUnless(WINDOWS, WINDOWS_ONLY)
class RelativeSecretPaths(_Home):
    READS = (
        "cd \"$env:LOCALAPPDATA\\Google\\Chrome\\User Data\\Default\"; Copy-Item 'Login Data' C:\\temp\\x",
        "cd AppData\\Local\\Google\\Chrome\\'User Data'\\Default; Get-Content Cookies",
        "Set-Location $env:APPDATA\\Mozilla\\Firefox\\Profiles\\abc.default; Copy-Item logins.json C:\\t",
        "Push-Location \"$env:LOCALAPPDATA\\Microsoft\\Edge\\User Data\"; Compress-Archive * C:\\t\\x.zip",
        "cd ~\\.aws; Get-Content credentials",
        "cd ~\\.ssh; Copy-Item work_key C:\\t",
        "cd C:\\keys; type wallet.dat",
    )
    READS_BASH = (
        "cd ~/.config/google-chrome/Default && cp Cookies /tmp/x",
        "cd ~/.ssh && cat github_deploy",
    )
    EVERYDAY = (
        "cd C:\\proj; Get-Content config.json",
        "cd ~\\Documents; Get-Content notes.txt",
        "cd \"$env:LOCALAPPDATA\\Google\\Chrome\\User Data\"; dir",
        "cd C:\\proj; Copy-Item * C:\\backup",
        "cd C:\\proj; Get-Content .env.example",
    )

    def test_a_secret_named_after_cd_is_refused(self):
        self.refused(self.READS, SECRET_SHELL)
        self.refused(self.READS_BASH, SECRET_SHELL, tool="Bash")

    def test_ordinary_work_after_cd_still_runs(self):
        self.passes(self.EVERYDAY)
        self.passes(("cd ~/proj && cat package.json",), tool="Bash")


# ── SA-22: key files with other names ────────────────────────────────────────


@unittest.skipUnless(WINDOWS, WINDOWS_ONLY)
class KeyFilesWithOtherNames(_Home):
    def test_shell_reads_are_refused(self):
        self.refused((
            "Get-Content ~\\.ssh\\work_key",
            "Copy-Item C:\\Users\\someone\\.ssh\\deploy C:\\t",
            "type C:\\certs\\server.key",
            "Get-Content AuthKey_ABC123.p8",
        ), SECRET_SHELL)
        self.refused(("cat ~/.ssh/github", "cat release.keystore", "cp app/upload.jks /tmp"), SECRET_SHELL, tool="Bash")

    def test_file_tools_refuse_them(self):
        for path in ("~/.ssh/work_key", r"C:\Users\someone\.ssh\github", r"C:\certs\server.key", r"C:\app\upload.jks"):
            with self.subTest(path=path):
                self.assertEqual(pair(safety.review_tool("Read", {"file_path": path})), ("deny", SECRET_FILE))

    def test_public_and_listing_files_stay_readable(self):
        self.passes((
            "Get-Content ~\\.ssh\\id_ed25519.pub",
            "Get-Content ~\\.ssh\\known_hosts",
            "Get-Content ~\\.ssh\\config",
            "ls ~\\.ssh",
            "ssh-keygen -l -f ~\\.ssh\\id_ed25519.pub",
            "$h = @{a=1}; foreach ($e in $h.GetEnumerator()) { $e.Key }; Get-Content notes.txt",
        ))
        for path in ("~/.ssh/known_hosts", "~/.ssh/config", "~/.ssh/authorized_keys", "~/.ssh/id_rsa.pub"):
            with self.subTest(path=path):
                self.assertEqual(safety.review_tool("Read", {"file_path": path}).action, "allow")


# ── SA-22: leading wildcards ─────────────────────────────────────────────────


@unittest.skipUnless(WINDOWS, WINDOWS_ONLY)
class LeadingWildcards(_Home):
    def test_a_leading_wildcard_that_spells_a_secret_is_refused(self):
        self.refused(("Get-Content *ookies", "Copy-Item '?ogin Data' C:\\t", "Get-Content *redentials.json"), SECRET_SHELL)
        self.refused(("cat *.env", "cat x/*_rsa"), SECRET_SHELL, tool="Bash")
        for tool, tool_input in (
            ("Glob", {"pattern": "**/*ookies"}),
            ("Glob", {"pattern": "*_ed25519", "path": "C:\\keys"}),
            ("Grep", {"pattern": "x", "glob": "*redentials.json"}),
        ):
            with self.subTest(tool=tool, **tool_input):
                self.assertEqual(safety.review_tool(tool, tool_input).action, "deny")

    def test_plain_wildcards_stay_allowed(self):
        self.passes(("Get-Content *.txt", "Get-Content *.json", "Get-Content *log*", "Get-Content *data*", "Remove-Item *.tmp"))
        self.passes(("cat *.md", "cat *log*"), tool="Bash")
        for tool, tool_input in (
            ("Glob", {"pattern": "**/*.py"}),
            ("Glob", {"pattern": "*.json", "path": "C:\\proj"}),
            ("Grep", {"pattern": "TODO", "glob": "*.ts"}),
        ):
            with self.subTest(tool=tool, **tool_input):
                self.assertEqual(safety.review_tool(tool, tool_input).action, "allow")

    def test_the_rule_itself(self):
        self.assertTrue(safety._wildcard_secret("*ookies"))
        self.assertTrue(safety._wildcard_secret("*.env"))
        self.assertTrue(safety._wildcard_secret("Login*"))  # unchanged: a wildcard after two letters
        for name in ("*", "**", "*.txt", "*.json", "*.db", "*log*", "*data*", "*key*", "?", "*rs"):
            with self.subTest(name=name):
                self.assertFalse(safety._wildcard_secret(name))


# ── SA-22: a content Grep that would print keys ──────────────────────────────


@unittest.skipUnless(WINDOWS, WINDOWS_ONLY)
class GrepThatPrintsSecrets(_Home):
    def grep(self, **tool_input) -> safety.Verdict:
        return safety.review_tool("Grep", tool_input, cwd=HOME)

    def test_a_key_search_printing_lines_from_every_file_is_sent_back(self):
        for tool_input in (
            {"pattern": "API_KEY", "output_mode": "content"},
            {"pattern": "sk-ant", "output_mode": "content", "path": HOME},
            {"pattern": "password", "output_mode": "content", "glob": "*"},
            {"pattern": "token", "output_mode": "content", "glob": "**/*"},
            {"pattern": "AIza", "output_mode": "content", "glob": "*.{py,env}"},
            {"pattern": "-----BEGIN", "output_mode": "content", "path": "C:\\proj"},
        ):
            with self.subTest(**tool_input):
                verdict = self.grep(**tool_input)
                self.assertEqual(pair(verdict), ("redo", safety.GREP_SECRET_WHY))

    def test_a_named_file_type_or_a_names_only_search_runs(self):
        for tool_input in (
            {"pattern": "API_KEY", "output_mode": "content", "glob": "*.py"},
            {"pattern": "API_KEY", "output_mode": "content", "type": "ts"},
            {"pattern": "API_KEY"},
            {"pattern": "API_KEY", "output_mode": "files_with_matches"},
            {"pattern": "TODO", "output_mode": "content"},
            {"pattern": "def main", "output_mode": "content", "path": "C:\\proj"},
        ):
            with self.subTest(**tool_input):
                self.assertEqual(self.grep(**tool_input).action, "allow")

    def test_a_key_folder_is_never_searched_as_a_whole(self):
        for path in ("~/.ssh", HOME + "\\.aws", HOME + "\\AppData\\Local\\Google\\Chrome\\User Data",
                     HOME + "\\AppData\\Local\\Google\\Chrome\\User Data\\Default", ".gnupg"):
            with self.subTest(path=path):
                self.assertEqual(pair(self.grep(pattern="x", path=path)), ("deny", SECRET_FILE))

    def test_a_relative_file_tool_path_is_read_in_the_working_folder(self):
        relative = {"file_path": "AppData\\Roaming\\Jarvis\\settings.json"}
        self.assertEqual(safety.review_tool("Read", relative, cwd=HOME).action, "deny")
        self.assertEqual(safety.review_tool("Read", {"file_path": "notes.txt"}, cwd=HOME).action, "allow")


# ── SA-27: forms the optional "irreversible" approval missed ─────────────────


class IrreversibleForms(unittest.TestCase):
    ASKED = (
        ("Bash", "rm --recursive build", "Delete a folder and everything in it"),
        ("Bash", "rm -vrf build", "Delete a folder and everything in it"),
        ("Bash", "rm -dRf build", "Delete a folder and everything in it"),
        ("PowerShell", "python -c \"import shutil; shutil.rmtree('build')\"", "Delete a folder and everything in it"),
        ("PowerShell", "node -e \"require('fs').rmSync('b', {recursive: true})\"", "Delete a folder and everything in it"),
        ("Bash", "npx rimraf dist", "Delete a folder and everything in it"),
        ("Bash", "find . -name '*.log' -delete", "Delete many files"),
        ("Bash", "find /tmp/x -type f -exec rm {} +", "Delete many files"),
        ("PowerShell", "Clear-Content log.txt", "Empty a file"),
        ("Bash", "truncate -s 0 log.txt", "Empty a file"),
        ("Bash", ": > log.txt", "Empty a file"),
        ("PowerShell", "reg delete HKCU\\Software\\Example /f", "Delete Windows registry settings"),
        ("PowerShell", "Remove-Item -Path HKCU:\\Software\\Example -Recurse", "Delete Windows registry settings"),
        ("PowerShell", "Remove-Item HKCU:\\Software\\Example", "Delete Windows registry settings"),
        ("PowerShell", "Remove-ItemProperty -Path HKCU:\\Software\\Example -Name Run", "Delete Windows registry settings"),
        ("PowerShell", "wsl --unregister Ubuntu", "Delete a Linux install (WSL) and its files"),
    )
    NOT_ASKED = (
        ("PowerShell", "Remove-Item x.txt -Force"),
        ("PowerShell", "Remove-Item x.txt -Verbose"),
        ("Bash", "rm -f a.txt"),
        ("Bash", "find . -name '*.py'"),
        ("PowerShell", "reg query HKCU\\Software\\Example"),
        ("PowerShell", "Get-ItemProperty HKCU:\\Software\\Example"),
        ("PowerShell", "wsl --list --verbose"),
        ("Bash", "echo done > out.txt"),
        ("PowerShell", "npm test 2>&1 > C:\\proj\\log.txt"),
        ("Bash", "python -c \"import shutil; shutil.copytree('a', 'b')\""),
    )

    def test_the_missed_forms_are_named(self):
        for tool, command, kind in self.ASKED:
            with self.subTest(command=command):
                self.assertEqual(safety.irreversible(tool, {"command": command}), kind)

    def test_ordinary_commands_are_not_asked(self):
        for tool, command in self.NOT_ASKED:
            with self.subTest(command=command):
                self.assertEqual(safety.irreversible(tool, {"command": command}), "")


# ── The brain passes its working folder to the rules ─────────────────────────


@unittest.skipUnless(WINDOWS, WINDOWS_ONLY)
class AgentPassesItsWorkingFolder(unittest.TestCase):
    def setUp(self):
        try:
            from jarvis_voice import agent
        except ImportError as error:  # pragma: no cover - SDK missing
            self.skipTest(f"Claude Agent SDK missing: {error}")
        self.agent = agent
        patcher = mock.patch.dict(os.environ, FAKE_ENV)
        patcher.start()
        self.addCleanup(patcher.stop)
        audit = mock.patch.object(agent, "audit", lambda *_a, **_k: None)
        audit.start()
        self.addCleanup(audit.stop)

    def decide(self, cwd: str, command: str):
        async def listener(*_args, **_kwargs):
            return None

        config = self.agent.AgentConfig(
            model="m", system_prompt="s", env={}, cwd=cwd, voice=False, approve_irreversible=False
        )
        brain = self.agent.AgentBrain(config, listener=listener)
        return asyncio.run(brain._decide("PowerShell", {"command": command}, None))

    def test_a_wildcard_delete_in_the_home_folder_is_refused(self):
        allowed, message = self.decide(HOME, "Remove-Item * -Recurse -Force")
        self.assertFalse(allowed)
        self.assertIn(CORE, message)

    def test_the_same_delete_in_a_project_folder_runs(self):
        self.assertEqual(self.decide("C:\\proj", "Remove-Item * -Recurse -Force"), (True, ""))


if __name__ == "__main__":
    unittest.main()

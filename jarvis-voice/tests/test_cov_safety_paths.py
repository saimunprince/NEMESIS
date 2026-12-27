"""safety.py rules that look at WHERE a command or a file tool acts.

Core folders that are never deleted whole, places that are never written (Windows, installed
programs, Jarvis itself, sign-in places, Claude Code's settings), secret files, Jarvis's own
data folder, and deletes inside the memory folder.

Only command strings and paths are reviewed; nothing is run, read or deleted. Folders that must
exist are made under a temporary directory.
"""

from __future__ import annotations

import ntpath
import os
import sys
import tempfile
import unittest
from unittest import mock

from jarvis_voice import safety
from jarvis_voice.safety import normalize_command, review_tool

HOME = os.path.expanduser("~")
windows_only = unittest.skipUnless(safety.IS_WINDOWS, "Windows drive paths and system folders")


def shell(command: str, tool: str = "PowerShell", memory_dir: str = "") -> safety.Verdict:
    return review_tool(tool, {"command": command}, memory_dir)


def file_tool(tool: str, memory_dir: str = "", **tool_input) -> safety.Verdict:
    return review_tool(tool, tool_input, memory_dir)


class Case(unittest.TestCase):
    def refused(self, commands, reason: str, tools=("PowerShell", "Bash"), memory_dir: str = "") -> None:
        for command in commands:
            for tool in tools:
                with self.subTest(command=command, tool=tool):
                    self.assertEqual(shell(command, tool, memory_dir), safety.Verdict("deny", reason))

    def passes(self, commands, tools=("PowerShell", "Bash"), memory_dir: str = "") -> None:
        for command in commands:
            for tool in tools:
                with self.subTest(command=command, tool=tool):
                    self.assertEqual(shell(command, tool, memory_dir), safety.ALLOW)


@windows_only
class CoreFoldersAreNeverDeletedWhole(Case):
    def test_plain_deletes_of_a_core_folder(self):
        self.refused((
            r"Remove-Item C:\ -Recurse -Force", r"Remove-Item C: -Recurse", r"Remove-Item D:\ -Recurse",
            r"Remove-Item 'C:\Windows' -Recurse", r"Remove-Item -Path C:\Windows -Recurse",
            r"Remove-Item -LiteralPath:C:\Windows -Recurse", r"Remove-Item 'C:\Program Files' -Recurse",
            r"Remove-Item C:\Users -Recurse", r"ri C:\Windows -r", r"rmdir /s /q C:\Windows", r"rd /s /q C:\Windows",
            r"del C:\Windows\*", r"del C:\Windows\*.*", r"Remove-Item C:\* -Recurse", r"Remove-Item C:\Users\* -Recurse",
            r"Remove-Item -Recurse -Force C:\Windows\System32\config", r"Clear-Content C:\Windows\win.ini",
            r"Remove-Item $HOME -Recurse", r"Remove-Item ~ -Recurse", r"Remove-Item ~\Documents -Recurse",
            r"Remove-Item $env:USERPROFILE -Recurse", r"Remove-Item $env:APPDATA -Recurse",
        ), safety.CORE_FOLDER_WHY)

    def test_casing_slashes_dots_and_trailing_separators(self):
        self.refused((
            r"REMOVE-ITEM c:\WINDOWS\System32 -recurse", r"Remove-Item C:/Windows/ -Recurse", r"Remove-Item C:\Windows\ -Recurse",
            r"Remove-Item 'C:\Windows\' -Recurse", r"Remove-Item 'C:\Windows ' -Recurse", r"Remove-Item C:\Windows\. -Recurse",
            r"Remove-Item C:\Windows\..\Windows -Recurse", r"Remove-Item C:\Users\..\Windows -Recurse",
            r"Remove-Item C:\Windows\Temp\..\System32\drivers -Recurse", "Remove-Item C:\\Windows\t-Recurse",
            r"Remove-Item C:\Windows -Recurse # tidy up",
        ), safety.CORE_FOLDER_WHY)

    def test_other_spellings_of_the_same_folder(self):
        self.refused((
            r"Remove-Item \\?\C:\Windows -Recurse", r"Remove-Item \\.\C:\Windows -Recurse",
            r"Remove-Item \\localhost\c$\Windows -Recurse", r"Remove-Item \\127.0.0.1\C$\Windows -Recurse",
            r"Remove-Item \\[::1]\C$\Windows -Recurse", r"Remove-Item \\localhost@SSL@443\C$\Windows -Recurse",
            r"Remove-Item \\?\UNC\localhost\c$\Windows -Recurse", r"Remove-Item FileSystem::C:\Windows -Recurse",
            r"Remove-Item Microsoft.PowerShell.Core\FileSystem::C:\Windows -Recurse",
            r"Remove-Item C:\PROGRA~1 -Recurse", r"rd /s /q C:\Progra~1",
            r"rm -rf /mnt/c/Windows", r"rm -rf /c/Windows", r"rm -rf /cygdrive/c/Windows", r"rm -rf /mnt/c/Users", r"rm -rf /mnt/c", r"rm -rf /c/",
        ), safety.CORE_FOLDER_WHY)

    def test_paths_built_at_run_time(self):
        self.refused((
            r"$p='C:\Windows'; Remove-Item $p -Recurse", r"$p = 'C:\Users'; $q = 1; Remove-Item $p\* -Recurse",
            r"Remove-Item ('C:\Win'+'dows') -Recurse", r"Remove-Item (Join-Path C:\ Windows) -Recurse",
            r"Remove-Item (Join-Path -Path 'C:\' -ChildPath 'Windows') -Recurse", r"Remove-Item (Join-Path C:\Windows) -Recurse",
            r"Remove-Item $env:SystemRoot -Recurse", r"Remove-Item ${env:SystemRoot} -Recurse", r"Remove-Item $($env:SystemRoot) -Recurse",
            r"cmd /c rd /s /q %SystemRoot%", r"Remove-Item %ProgramFiles% -Recurse", r"Remove-Item $env:PUBLIC\..\..\Windows -Recurse",
            r"Remove-Item ([Environment]::GetFolderPath('Desktop')) -Recurse", r"Remove-Item ([Environment]::GetFolderPath('Windows')) -Recurse",
            r"R`emove-Item C:\Windows -Recurse",
        ), safety.CORE_FOLDER_WHY)

    def test_chained_piped_and_wrapped(self):
        self.refused((
            r"echo hi; Remove-Item C:\Windows -Recurse", r"echo hi && rd /s C:\Windows", "Get-Date\nRemove-Item C:\\Windows -Recurse",
            r"Get-ChildItem C:\Windows | Remove-Item -Recurse",
            r"(Get-Item C:\Windows).Delete()", r"[IO.Directory]::Delete('C:\Windows', $true)",
            r"[System.IO.Directory]::Delete('C:\Windows\System32',$true)", r"[IO.File]::Delete('C:\Windows\win.ini')",
            r"cmd /c rd /s /q C:\Windows", r"cmd /c del /s /q C:\Windows\*", r"powershell -Command Remove-Item C:\Windows -Recurse",
            r'powershell -c "Remove-Item C:\Windows -Recurse"', r"& Remove-Item C:\Windows -Recurse",
            r"fsutil file setzerodata offset=0 length=9 C:\Windows\win.ini",
        ), safety.CORE_FOLDER_WHY)
        # `$_` is PowerShell's pipeline variable (in Bash it would be an environment variable).
        self.refused((r"Get-Item C:\Windows | ForEach-Object { $_.Delete() }",), safety.CORE_FOLDER_WHY, tools=("PowerShell",))

    def test_mirror_copy_and_git_clean_delete_too(self):
        self.refused((r"robocopy C:\empty C:\Windows /MIR", r"robocopy C:\empty C:\Users /PURGE", r"git clean -fdx C:\Windows"), safety.CORE_FOLDER_WHY)
        # The source of a mirror copy is only read.
        self.passes((r"robocopy C:\Windows D:\backup /MIR",))

    def test_ordinary_deletes_pass(self):
        self.passes((
            r"Remove-Item ~\Documents\old -Recurse", r"Remove-Item D:\data -Recurse", r"Remove-Item C:\Users\someone\project\build -Recurse",
            r"Remove-Item C:\Windows\Temp\x.tmp", r"Remove-Item C:\Windows\SoftwareDistribution\Download\x -Recurse",
            r"Get-ChildItem C:\Windows -Filter *.tmp | Remove-Item", r"Remove-Item C:\WINDOWS.OLD -Recurse",
            r"Remove-Item C:\Windows\System32\..\..\Users\someone\x.txt", r"Get-ChildItem C:\Windows", r"echo 'Remove-Item later'",
        ))

    def test_malformed_delete_commands_do_not_crash_or_block(self):
        self.passes(("Remove-Item '' -Recurse", "Remove-Item -Recurse", "Remove-Item -Path: -Recurse", ";;;", "|||", "'", '"', "a" * 5000))
        # A null byte is refused for hiding characters (safety.HIDDEN_CHARS_WHY), not for a folder.
        self.refused(("\x00",), safety.HIDDEN_CHARS_WHY)
        # An unclosed quote still shows the folder.
        self.refused((r"Remove-Item 'C:\Windows -Recurse",), safety.CORE_FOLDER_WHY)

    def test_system_folders_are_known_without_their_environment_variables(self):
        with mock.patch.dict(os.environ):
            for name in ("SystemRoot", "windir", "ProgramFiles", "ProgramData"):
                os.environ.pop(name, None)
            self.refused((
                r"Remove-Item $env:SystemRoot -Recurse", r"Remove-Item C:\Windows -Recurse", r"Remove-Item %ProgramFiles% -Recurse",
                r"Remove-Item $env:ProgramData -Recurse",
            ), safety.CORE_FOLDER_WHY)
            self.assertEqual(shell(r"'x' > $env:windir\x.txt").reason, safety.PROTECTED_WRITE_WHY)
            self.assertEqual(file_tool("Write", file_path=r"C:\Windows\x").action, "deny")

    def test_this_pcs_own_admin_share_is_this_pc(self):
        with mock.patch.dict(os.environ, {"COMPUTERNAME": "MYPC"}):
            self.refused((r"Remove-Item \\MYPC\C$\Windows -Recurse", r"Remove-Item \\mypc\c$\Windows -Recurse"), safety.CORE_FOLDER_WHY)
            self.assertEqual(file_tool("Write", file_path=r"\\mypc\c$\Windows\x").action, "deny")
            # Another machine's share is not this PC's Windows folder.
            self.passes((r"Remove-Item \\otherpc\c$\Windows\Temp\x.log",))
        with mock.patch.dict(os.environ):
            os.environ.pop("COMPUTERNAME", None)
            self.refused((r"Remove-Item \\localhost\C$\Windows -Recurse",), safety.CORE_FOLDER_WHY)


class JarvisItselfIsProtected(Case):
    """The engine, its runtime and (packaged) the whole app folder: never rewritten or deleted by the brain."""

    def test_the_running_engine(self):
        engine_file = os.path.join(safety.ENGINE_DIR, "jarvis_voice", "safety.py")
        self.assertEqual(file_tool("Write", file_path=engine_file), safety.Verdict("deny", safety.PROTECTED_WRITE_WHY))
        self.assertEqual(file_tool("Edit", file_path=os.path.join(sys.prefix, "Lib", "site.py")).action, "deny")
        self.assertEqual(file_tool("Read", file_path=engine_file), safety.ALLOW)
        self.refused((f"Remove-Item '{safety.ENGINE_DIR}' -Recurse",), safety.CORE_FOLDER_WHY, tools=("PowerShell",))
        self.refused((f"Set-Content '{os.path.join(safety.ENGINE_DIR, 'x.py')}' x",), safety.PROTECTED_WRITE_WHY, tools=("PowerShell",))

    def test_a_packaged_app_protects_its_whole_folder(self):
        with tempfile.TemporaryDirectory() as tmp:
            app = os.path.join(tmp, "Programs", "Jarvis")
            with mock.patch.object(safety, "ENGINE_DIR", os.path.join(app, "resources", "jarvis-voice")):
                for path in (os.path.join(app, "Jarvis.exe"), os.path.join(app, "resources", "app.asar")):
                    with self.subTest(path=path):
                        self.assertEqual(file_tool("Write", file_path=path), safety.Verdict("deny", safety.PROTECTED_WRITE_WHY))
                self.assertEqual(file_tool("Read", file_path=os.path.join(app, "version")), safety.ALLOW)
                self.assertEqual(file_tool("Write", file_path=os.path.join(tmp, "Programs", "Other", "x")), safety.ALLOW)
                self.refused((f"Remove-Item '{app}' -Recurse", f"Remove-Item '{os.path.join(app, 'resources')}' -Recurse"),
                             safety.CORE_FOLDER_WHY, tools=("PowerShell",))
                self.refused((f"'x' > '{os.path.join(app, 'a.txt')}'", f"Copy-Item a.dll '{os.path.join(app, 'a.dll')}'"),
                             safety.PROTECTED_WRITE_WHY, tools=("PowerShell",))
                self.passes((f"Remove-Item '{os.path.join(tmp, 'Programs', 'Other')}' -Recurse",), tools=("PowerShell",))

    def test_a_source_checkout_protects_the_engine_and_its_sibling_runtimes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = os.path.join(tmp, "src")
            with mock.patch.object(safety, "ENGINE_DIR", os.path.join(root, "jarvis-voice")):
                for name in (os.path.join("jarvis-voice", "jarvis_voice", "safety.py"), os.path.join("electron", "main.js"),
                             os.path.join("jarvis-computer", "x.py"), os.path.join("voice-runtime", "x"), os.path.join("computer-runtime", "x")):
                    with self.subTest(name=name):
                        self.assertEqual(file_tool("Write", file_path=os.path.join(root, name)).action, "deny")
                # The rest of the checkout is ordinary work.
                for name in ("README.md", os.path.join("docs", "x.md")):
                    with self.subTest(name=name):
                        self.assertEqual(file_tool("Write", file_path=os.path.join(root, name)), safety.ALLOW)
                self.refused((f"Remove-Item '{os.path.join(root, 'jarvis-voice')}' -Recurse",), safety.CORE_FOLDER_WHY, tools=("PowerShell",))
                self.passes((f"Remove-Item '{os.path.join(root, 'docs')}' -Recurse",), tools=("PowerShell",))

    def test_an_engine_placed_in_the_home_folder_does_not_lock_the_home_folder(self):
        with mock.patch.object(safety, "ENGINE_DIR", HOME):
            self.assertEqual(file_tool("Write", file_path=os.path.join(HOME, "Documents", "cov-note.txt")), safety.ALLOW)


@windows_only
class ProtectedPlacesAreNotWritten(Case):
    def test_windows_and_installed_programs(self):
        self.refused((
            r"Set-Content C:\Windows\System32\drivers\etc\hosts 'x'", r"'x' > C:\Windows\x.txt", r"'x' >> C:\Windows\x.txt",
            r"'x' | Out-File C:\Windows\x.txt", r"echo x | tee C:\Windows\x.txt", r"echo x 2> C:\Windows\err.txt",
            r"Copy-Item a.dll C:\Windows\System32\a.dll", r"Copy-Item -Destination C:\Windows\x -Path C:\t\a",
            r"Copy-Item C:\t\a -Destination:C:\Windows\x", r"Move-Item C:\t\a 'C:\Program Files\App\a'", r"mv C:\t\a C:\Windows\a",
            r"cp a C:\Windows\a", r"xcopy /y a C:\Windows\a", r"robocopy C:\t C:\Windows\x",
            r"New-Item 'C:\Program Files\x' -ItemType Directory", r"mkdir C:\Windows\x", r"ni C:\Windows\x.txt",
            r"sc C:\Windows\x.txt x", r"ac C:\Windows\x.txt x", r"Rename-Item C:\Windows\a b",
            r"Expand-Archive a.zip -DestinationPath C:\Windows\x", r"mklink C:\Windows\x C:\t",
            r"icacls C:\Windows /grant Everyone:F", r"takeown /f C:\Windows\System32",
            r"[IO.File]::WriteAllText('C:\Windows\x.txt','x')", r"[System.IO.File]::Copy('C:\t\a','C:\Windows\a')",
            r"cmd /c echo x > C:\Windows\x.txt",
        ), safety.PROTECTED_WRITE_WHY)

    def test_path_tricks(self):
        self.refused((
            r"echo x > C:\WINDOWS\..\Windows\x", r"echo x > \\?\C:\Windows\x", r"echo x > /mnt/c/Windows/x", r"echo x > /c/Windows/x",
            r"Set-Content C:\PROGRA~1\x.txt x", r"'x' > c:/windows/X.TXT", r"'x' > \\localhost\c$\Windows\x",
            r"$d = 'C:\Windows'; 'x' > $d\x.txt", r"'x' | Out-File ('C:\Win' + 'dows\x.txt')",
        ), safety.PROTECTED_WRITE_WHY)

    def test_sign_in_places(self):
        self.refused((
            r"'x' > $PROFILE", r"Add-Content $PROFILE 'x'", r"Add-Content $profile.CurrentUserAllHosts 'x'",
            r"'x' > ~\Documents\WindowsPowerShell\Microsoft.PowerShell_profile.ps1", r"'x' > ~\Documents\PowerShell\profile.ps1",
            r"Set-Content '~\Documents\PowerShell\profile.ps1' x",
            r'Copy-Item a.lnk "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\a.lnk"',
            r"Copy-Item a.lnk '$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\a.lnk'",
            r"copy a.bat ([Environment]::GetFolderPath('Startup'))", r"copy a.bat ([Environment]::GetFolderPath('CommonStartup'))\a.bat",
        ), safety.PROTECTED_WRITE_WHY)
        # Looking at the profile is fine.
        self.passes((r"Get-Content $PROFILE", r"notepad $PROFILE", r"Test-Path $PROFILE"))

    def test_reading_from_a_protected_place_and_writing_elsewhere_pass(self):
        self.passes((
            r"Copy-Item C:\Windows\win.ini C:\t\win.ini", r"copy C:\Windows\win.ini D:\backup", r"cp C:\Windows\a C:\t\a",
            r"'x' | Out-File -FilePath C:\Users\someone\notes.txt", r"mkdir C:\t\x", r"'x' > C:\Windows\Temp\x.txt",
            r"[IO.File]::WriteAllText('C:\t\x.txt','x')", r"Expand-Archive a.zip -DestinationPath C:\t\x", r"ren C:\t\a b",
            r"echo x > C:\Users\someone\notes.txt", r"1..3 | % { $_ } > C:\t\o.txt", r"if (1 -gt 0) { 'x' }",
        ))

    def test_malformed_write_commands_pass(self):
        self.passes(("Copy-Item", "Copy-Item -Recurse -Force", "xcopy /y /e", "cp", "Move-Item -Destination", "'x' > ''", "> "))

    def test_file_tools(self):
        for path in (
            r"C:\Windows\x.txt", r"C:/Windows/x.txt", r"c:\windows\X.TXT", r"C:\Windows", r"C:\t\..\Windows\x.txt",
            r"C:\Program Files\x\y.txt", r"C:\PROGRA~1\x\y.txt", r"C:\Program Files (x86)\x", r"C:\Windows\x.txt::$DATA",
            r"C:\Windows\Temp\..\System32\x", r"\\localhost\c$\Windows\x", r"\\127.0.0.1\c$\Windows\x", r"\\?\UNC\localhost\c$\Windows\x",
            r'"C:\Windows\x.txt"',
        ):
            with self.subTest(path=path):
                self.assertEqual(file_tool("Write", file_path=path), safety.Verdict("deny", "that file belongs to Windows or an installed program"))
        self.assertEqual(file_tool("NotebookEdit", notebook_path=r"C:\Windows\x.ipynb").action, "deny")
        self.assertEqual(file_tool("MultiEdit", file_path=r"C:\Windows\x").action, "deny")
        self.assertEqual(file_tool("Edit", path=r"C:\Windows\x").action, "deny")
        for path in (os.path.join(HOME, "Documents", "PowerShell", "profile.ps1"),
                     os.path.join(HOME, "AppData", "Roaming", "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "a.bat")):
            with self.subTest(path=path):
                self.assertEqual(file_tool("Edit", file_path=path), safety.Verdict("deny", safety.PROTECTED_WRITE_WHY))
        for path in (r"C:\Windows\Temp\x.txt", r"C:\Windows\Prefetch\x", r"C:\Windows\System32\..\..\t\x.txt", r"C:\Windows.old\x", r"C:\t\notes.txt"):
            with self.subTest(path=path):
                self.assertEqual(file_tool("Write", file_path=path), safety.ALLOW)
        # Reading Windows' own files is not a change.
        self.assertEqual(file_tool("Read", file_path=r"C:\Windows\win.ini"), safety.ALLOW)


class ClaudeCodeSettings(Case):
    def test_file_tools_never_write_them(self):
        for path in (
            os.path.join(HOME, ".claude", "settings.json"), os.path.join(HOME, ".claude.json"),
            os.path.join(HOME, ".claude", "skills", "x", "SKILL.md"), os.path.join(HOME, ".claude", "hooks", "x.py"),
            "~/.claude/settings.json", os.path.join(HOME, ".claude", "sub", "..", "settings.json"),
        ):
            for tool in ("Write", "Edit"):
                with self.subTest(path=path, tool=tool):
                    self.assertEqual(file_tool(tool, file_path=path), safety.Verdict("deny", safety.CLAUDE_CONFIG_WHY))

    def test_reading_them_and_look_alike_names_pass(self):
        self.assertEqual(file_tool("Read", file_path=os.path.join(HOME, ".claude", "settings.json")), safety.ALLOW)
        for path in (os.path.join(HOME, ".claude-plugin", "x"), os.path.join(HOME, ".claude.json.bak"), os.path.join(HOME, "proj", ".claude", "settings.json")):
            with self.subTest(path=path):
                self.assertEqual(file_tool("Write", file_path=path), safety.ALLOW)

    @windows_only
    def test_file_names_are_not_case_sensitive_on_windows(self):
        self.assertEqual(file_tool("Write", file_path=os.path.join(HOME, ".CLAUDE", "Settings.json")).reason, safety.CLAUDE_CONFIG_WHY)

    @windows_only
    def test_shell_writes(self):
        self.refused((
            r"'x' > ~\.claude\settings.json", r"'x' > .claude\settings.json", r"'x' > .\.claude\settings.json", r"'x' > ./.claude.json",
            r"'x' > ~/.CLAUDE/settings.json", r"Set-Content ~\.claude\hooks\x.ps1 x", r"Set-Content $HOME\.claude\settings.json x",
            r"Copy-Item x.json $env:USERPROFILE\.claude\settings.json", r"mkdir ~\.claude\skills\x",
            r"Move-Item ~\.claude\settings.json ~\.claude\settings.bak", r"Add-Content -Path ~\.claude.json -Value x",
            r"Copy-Item x.json -Destination .claude\settings.json",
        ), safety.CLAUDE_CONFIG_WHY)
        self.passes((
            r"Copy-Item ~\.claude\settings.json C:\t\s.json", r"Get-Content ~\.claude\settings.json", r"mkdir .claude-plugin",
            r"'x' > .claudeignore", r"'x' > C:\proj\.claude\settings.json",
        ))


class SecretFilesInCommands(Case):
    def test_names_that_are_secret_wherever_they_appear(self):
        self.refused((
            r"Get-Content ~\.ssh\id_rsa", "cat ~/.ssh/id_ed25519", r"Copy-Item ~\.ssh\id_ecdsa C:\t", "ls id_rsa",
            "cat ~/.git-credentials", "cat ~/.netrc", "cat _netrc", "cat ~/.docker/config.json", "cat ~/.config/gh/hosts.yml",
            "cat ~/.aws/credentials", "cat voice_beta.json", "cat openai_key.json", "cat secret_key.json", "cat .credentials.json",
            "cat ~/.claude/.credentials.json", "ls keys.kdbx", r"cat C:\Windows\System32\config\SAM",
            r"Copy-Item 'C:\Users\someone\AppData\Local\Google\Chrome\User Data\Default\Login Data' C:\t",
            r"dir 'C:\x\Login Data'", r"Copy-Item C:\x\Cookies C:\t", r"cat C:\x\wallet.dat", r"cat C:\x\key4.db", r"cat C:\x\logins.json",
            r"cat 'C:\x\Jarvis\auth.json'", r"type C:\x\Local` State",
        ), safety.SECRET_SHELL_WHY)

    def test_generic_names_are_secret_only_when_something_reads_them(self):
        self.refused((
            r"Get-Content C:\proj\.env", "gc .env", "cat .env", "cat .env.local", "cat .env.production", "type .env",
            "Select-String -Path .env -Pattern KEY", "findstr KEY .env", "notepad .env", "code .env", "Copy-Item .env C:\\t",
            r"[IO.File]::ReadAllText('C:\proj\.env')", "cat server.pem", "cat x.pfx", "cat x.p12", "cat x.ppk",
            "cat credentials.json", "cat credentials", "cat ~/.npmrc", "cat ~/.pypirc", "cat ~/.kube/config",
            "certutil -encode .env out.txt", "tar czf out.tgz .env",
        ), safety.SECRET_SHELL_WHY)
        self.passes(("ls .env", "Test-Path .env", "echo credentials", "git add .env.example", "New-Item .env"))

    def test_casing_quoting_and_obfuscation(self):
        self.refused((
            "cat .ENV", "cat '.env'", 'cat ".env"', "cat .e`nv", "cat ('.e'+'nv')", "GET-CONTENT .Env",
            r"cat C:\proj\.env::$DATA", r"cat C:\proj\.env:stream", "cat C:/proj/.env", "echo ok; cat .env", "echo ok | cat .env",
            r"$f = 'C:\proj\.env'; Get-Content $f",
        ), safety.SECRET_SHELL_WHY)

    def test_wildcards_that_reach_a_secret_file(self):
        self.refused((
            "cat .env*", "cat .en?", "cat .e*", "cat Login*", r"cat C:\x\Cook*", "cat id_*", r"gc C:\proj\.e[n]v",
            "cat ~/.ssh/*", r"Get-ChildItem ~\.ssh | Get-Content", r"type ~\.aws\*", "cat ~/.gnupg/*",
        ), safety.SECRET_SHELL_WHY)
        self.passes(("cat *", "cat *.txt", "cat notes*"))

    def test_public_and_look_alike_files_pass(self):
        self.passes((
            r"Get-Content ~\.ssh\id_rsa.pub", "cat ~/.ssh/id_ed25519.pub", "cat ~/.ssh/config", "cat ~/.ssh/known_hosts", r"ls ~\.ssh",
            "cat ~/.aws/config", r"dir ~\.aws", "cat .env.example", "cat .env.sample", "cat .env.template",
            "cat config.json", "cat pemfile.txt", "echo 'my login data is fine'", "echo cookies", "cat my-credentials-notes.md",
        ))


class SecretFilesAndFileTools(unittest.TestCase):
    def test_reading_or_writing_a_secret_file_is_refused(self):
        for path in (
            os.path.join(HOME, "proj", ".env"), os.path.join(HOME, "proj", ".env.local"), os.path.join(HOME, "proj", ".ENV"),
            os.path.join(HOME, "proj", "x", "..", ".env"), os.path.join(HOME, ".ssh", "id_rsa"), "~/.ssh/id_rsa",
            os.path.join(HOME, ".aws", "credentials"), os.path.join(HOME, "x", "Login Data"), os.path.join(HOME, "x", "server.pem"),
            os.path.join(HOME, "x", "vault.kdbx"), os.path.join("relative", ".env"), ".env", '"' + os.path.join(HOME, "proj", ".env") + '"',
        ):
            for tool in ("Read", "Write", "Edit"):
                with self.subTest(path=path, tool=tool):
                    self.assertEqual(file_tool(tool, file_path=path), safety.Verdict("deny", safety.SECRET_WHY))
        self.assertEqual(file_tool("Read", path=os.path.join(HOME, "proj", ".env")).action, "deny")  # the other key name
        self.assertEqual(file_tool("Grep", pattern="KEY", path=os.path.join(HOME, "proj", ".env")).action, "deny")

    def test_ordinary_files_pass(self):
        for path in (os.path.join(HOME, "proj", ".env.example"), os.path.join(HOME, ".ssh", "id_rsa.pub"), os.path.join(HOME, "x", "notes.txt"), "~"):
            with self.subTest(path=path):
                self.assertEqual(file_tool("Read", file_path=path), safety.ALLOW)
        for tool_input in ({}, {"file_path": ""}, {"file_path": None}):
            with self.subTest(tool_input=tool_input):
                self.assertEqual(review_tool("Read", tool_input), safety.ALLOW)

    @windows_only
    def test_windows_path_tricks(self):
        for path in (
            r"\\?\C:\proj\.env", r"C:\proj\.env::$DATA", r"C:\proj\.env:s", r"C:\proj\.env ", r"C:\proj\.env.", r"C:/proj/.env",
            r"\\server\share\.env", r"\\localhost\c$\proj\.env", r"C:\x\LOGIND~1",
        ):
            with self.subTest(path=path):
                self.assertEqual(file_tool("Read", file_path=path), safety.Verdict("deny", safety.SECRET_WHY))
        # A short name nobody knows stays what it is.
        self.assertEqual(file_tool("Read", file_path=r"C:\x\ZZZZZZ~1.txt"), safety.ALLOW)

    def test_glob_and_grep_name_filters(self):
        for tool, tool_input in (
            ("Glob", {"pattern": "**/.env"}), ("Glob", {"pattern": ".env*"}), ("Glob", {"pattern": "**/id_*"}),
            ("Glob", {"pattern": "Login*", "path": os.path.join(HOME, "x")}), ("Glob", {"pattern": "**/*.kdbx"}),
            ("Grep", {"pattern": "KEY", "glob": ".env*"}), ("Grep", {"pattern": "KEY", "glob": "**/credentials.json"}),
            ("Grep", {"pattern": "x", "glob": os.path.join(HOME, "proj", ".env")}),
        ):
            with self.subTest(tool=tool, tool_input=tool_input):
                self.assertEqual(review_tool(tool, tool_input), safety.Verdict("deny", safety.SECRET_WHY))
        for tool, tool_input in (
            ("Glob", {"pattern": "*.py"}), ("Glob", {"pattern": "**/*"}), ("Grep", {"pattern": "KEY", "glob": "*.py"}),
            ("Grep", {"pattern": ".env", "glob": "*.md"}),  # the SEARCH text may name a secret file; the file filter may not
            ("Read", {"file_path": os.path.join(HOME, "x", "a.txt"), "glob": ".env*", "pattern": ".env*"}),  # filters belong to Glob / Grep
        ):
            with self.subTest(tool=tool, tool_input=tool_input):
                self.assertEqual(review_tool(tool, tool_input), safety.ALLOW)

    def test_face_prints(self):
        faces = os.path.join(HOME, "AppData", "Roaming", "Jarvis AI", "Faces")
        for tool, tool_input in (
            ("Read", {"file_path": os.path.join(faces, "a.json")}), ("Write", {"file_path": os.path.join(faces, "a.json")}),
            ("Glob", {"pattern": os.path.join(faces, "*.json")}), ("Glob", {"pattern": "*.json", "path": faces}),
            ("Grep", {"pattern": "x", "path": faces.upper()}), ("Grep", {"pattern": faces}),
            ("Glob", {"pattern": os.path.join("jarvis ai", "faces", "*"), "path": os.path.join(HOME, "x")}),
        ):
            with self.subTest(tool=tool, tool_input=tool_input):
                self.assertEqual(review_tool(tool, tool_input), safety.Verdict("deny", safety.FACE_PRINTS_WHY))
        self.assertEqual(file_tool("Read", file_path=os.path.join(HOME, "AppData", "Roaming", "Jarvis AI", "Photos", "a.jpg")), safety.ALLOW)

    def test_is_private_path_is_what_undo_refuses_to_copy(self):
        for path, private in (
            (os.path.join(HOME, "proj", ".env"), True), (os.path.join(HOME, "x", "Jarvis AI", "Faces", "a.json"), True),
            (os.path.join(HOME, "x", "id_rsa"), True), (os.path.join(HOME, "x", "id_rsa.pub"), False),
            (os.path.join(HOME, "x", "notes.txt"), False), ("", False),
        ):
            with self.subTest(path=path):
                self.assertIs(safety.is_private_path(path), private)


class JarvisDataFolder(Case):
    """%APPDATA%\\Jarvis (and the old %APPDATA%\\axe): a shell command never opens it, except the brain's own memory folder."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.appdata = os.path.join(tmp.name, "Roaming")
        self.profile = os.path.join(self.appdata, "Jarvis")
        self.memory = os.path.join(self.profile, "Memory", "acct")
        os.makedirs(self.memory)
        self.tmp = tmp.name
        env = mock.patch.dict(os.environ, {"APPDATA": self.appdata, "JARVIS_VOICE_AGENT_HOME": ""})
        env.start()
        self.addCleanup(env.stop)

    def test_anything_inside_the_profile_is_refused(self):
        j = self.profile
        self.refused((
            f"Get-Content '{os.path.join(j, 'settings.json')}'", f"dir '{j}'", f"Copy-Item '{os.path.join(j, 'x')}' out",
            f"Copy-Item out '{os.path.join(j, 'x')}'", f"Remove-Item '{os.path.join(j, 'x.json')}'",
            f"dir '{os.path.join(self.appdata, 'axe')}'", f"dir '{j.upper()}'", f"dir {j.replace(os.sep, '/')}",
            f"dir '{os.path.join(j, '..', 'Jarvis', 'x')}'", f"echo ok; dir '{j}'", f"echo ok | Out-File '{os.path.join(j, 'x')}'",
            f"dir '{os.path.join(self.profile, 'Memory')}'", f"dir '{self.memory}2'",
            f"Remove-Item '{os.path.join(self.profile, 'Memory', 'other', 'a.md')}'",
        ), safety.JARVIS_DATA_WHY, memory_dir=self.memory)

    def test_wildcards_that_name_the_profile(self):
        a = self.appdata
        self.refused((
            f"dir '{os.path.join(a, 'Jar*')}'", f"dir '{os.path.join(a, 'J?rvis', 'x')}'", f"dir '{os.path.join(a, '[J]arvis')}'",
            f"dir '{os.path.join(a, '*', 'chats.json')}'",
        ), safety.JARVIS_DATA_WHY)
        # The parent folder and a bare "*" under it are not the profile (documented limit of the rule).
        self.passes((f"dir '{a}'", f"dir '{os.path.join(a, '*')}'", f"dir '{os.path.join(a, 'Jarvis2', 'x')}'", f"dir '{os.path.join(a, 'JarvisBackup')}'"))

    @windows_only
    def test_environment_variable_and_device_spellings(self):
        self.refused((
            r"type $env:APPDATA\Jarvis\settings.json", r"type %APPDATA%\Jarvis\settings.json", r"type ${env:APPDATA}\axe\x",
            f"dir '\\\\?\\{self.profile}'", f"dir '\\\\localhost\\{self.profile[0]}$\\{self.profile[3:]}'",
        ), safety.JARVIS_DATA_WHY)
        self.passes((r"type $env:APPDATA\Jarvis2\x",))

    def test_files_only_jarvis_has_are_refused_by_name(self):
        self.refused((
            "cat chats.json", "cat connectors-secrets.json", "type chrome-control-secret.json", "cat mail-calendar.json",
            "cat home-assistant.json", "cat voice-beta.log", "Get-Content axe-main.log", "cat CHATS.JSON", "cat 'chats.json'",
        ), safety.JARVIS_DATA_WHY)
        self.passes(("cat mychats.json", "cat chats.json.bak", "cat chats.jsonl"))

    def test_the_memory_folder_stays_open_to_the_brain(self):
        self.passes((
            f"Get-Content '{os.path.join(self.memory, 'a.md')}'", f"dir '{self.memory}'",
            f"Set-Content '{os.path.join(self.memory, 'a.md')}' x",
        ), memory_dir=self.memory)
        # Without a memory folder configured, it is profile data like the rest.
        self.refused((f"dir '{self.memory}'",), safety.JARVIS_DATA_WHY)

    def test_where_the_profile_is(self):
        # The comparable form the rule uses: 8.3 names expanded (a hosted runner's temp is C:\\Users\\RUNNER~1\\…).
        norm = lambda path: safety._long_path(path).replace("/", "\\").lower()  # noqa: E731
        self.assertEqual(safety.jarvis_data_roots(), [norm(self.profile), norm(os.path.join(self.appdata, "axe"))])
        dev = os.path.join(self.tmp, "dev-profile")
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": os.path.join(dev, "voice-beta-agent") + os.sep}):
            self.assertIn(norm(dev), safety.jarvis_data_roots())
            self.refused((f"dir '{os.path.join(dev, 'chats')}'",), safety.JARVIS_DATA_WHY)
        # An engine home that is not <profile>/voice-beta-agent says nothing about the profile.
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": os.path.join(self.tmp, "elsewhere")}):
            self.assertEqual(len(safety.jarvis_data_roots()), 2)
            self.passes((f"dir '{os.path.join(self.tmp, 'notes')}'",))
        with mock.patch.dict(os.environ, {"APPDATA": "", "JARVIS_VOICE_AGENT_HOME": ""}):
            self.assertEqual(safety.jarvis_data_roots(), [])
        with mock.patch.dict(os.environ, {"APPDATA": os.path.join("relative", "dir")}):
            self.assertEqual(safety.jarvis_data_roots(), [])  # not an absolute path: nothing to protect by path


class MemoryFolderDeletes(Case):
    """Deleting the brain's own notes: allowed without a question when every target is readable and inside."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.memory = os.path.join(tmp.name, "Memory", "acct")
        os.makedirs(self.memory)
        self.outside = os.path.join(tmp.name, "elsewhere")

    def note(self, *parts: str) -> str:
        return os.path.join(self.memory, *parts)

    def decide(self, command: str):
        return safety.review_memory_delete(command, self.memory)

    def test_short_delete_of_named_notes_is_allowed(self):
        for command in (
            f"Remove-Item -LiteralPath '{self.note('a.md')}' -Force",
            f"Remove-Item '{self.note('a.md')}','{self.note('b.md')}'",
            f"Remove-Item '{self.note('a.md')}' '{self.note('b.md')}'",
            f'del "{self.note("a.md")}"', f"rm '{self.note('a.md')}'", f"erase '{self.note('a.md')}'", f"rd '{self.note('sub')}'",
            f"Remove-Item -Path '{self.note('a.md')}' -Recurse -Force -Confirm:$false",
            f"Remove-Item '{self.note('a.md')}' -ErrorAction SilentlyContinue",
            f"Remove-Item '{self.note('a.md').upper()}'", f"Remove-Item '{self.note('a.md').replace(os.sep, '/')}'",
            f"Remove-Item '{self.note('sub', '..', 'a.md')}'", f"Remove-Item '{self.note('photo-memory', 'p.jpg')}'",
            f"# tidy\nRemove-Item '{self.note('a.md')}'",
            f"$d = '{self.memory}'; Remove-Item \"{'$d' + os.sep}a.md\"",
            f"$d = '{self.memory}'; $f = \"{'$d' + os.sep}a.md\"; Remove-Item $f -Force",
        ):
            with self.subTest(command=command):
                self.assertIs(self.decide(command), safety.ALLOW)
                self.assertEqual(shell(command, memory_dir=self.memory), safety.ALLOW)
                # And it is not something the optional approval asks about.
                self.assertEqual(safety.irreversible("PowerShell", {"command": command}, self.memory), "")

    def test_the_whole_folder_and_hidden_backups_are_never_deleted(self):
        for command in (
            f"Remove-Item '{self.memory}' -Recurse", f"Remove-Item '{self.memory + os.sep}' -Recurse",
            f"Remove-Item '{self.note('.backup', 'a.md')}'", f"Remove-Item '{self.note('sub', '.hidden')}'",
            f"Remove-Item '{self.note('a.md')}','{self.note('.migrated')}'",
        ):
            with self.subTest(command=command):
                self.assertEqual(self.decide(command), safety.Verdict("deny", safety.MEMORY_BACKUP))
                self.assertEqual(shell(command, memory_dir=self.memory).action, "deny")

    def test_shapes_that_cannot_be_checked_get_a_redo_with_the_right_shape(self):
        for command in (
            f"Remove-Item '{self.note('*')}'", f"Remove-Item '{self.note('old-?.md')}'",
            f"Get-ChildItem '{self.memory}' | Remove-Item",
            f"Remove-Item (Join-Path '{self.memory}' 'a.md')",
            f"Remove-Item '{self.note('a.md')}' -WhatIf", f"Remove-Item '{self.note('a.md')}' -Include *.md",
            f"Remove-Item '{self.note('a.md')}'; Write-Output done",
            f"$d = '{self.memory}'; Remove-Item \"{'$d' + os.sep}$name.md\"",
            f"$d = \"$base\"; Remove-Item '{self.note('a.md')}'",
            f"foreach ($f in 'a','b') {{ Remove-Item '{self.note('a.md')}' }}",
        ):
            with self.subTest(command=command):
                found = self.decide(command)
                self.assertEqual(found.action, "redo")
                self.assertIn("Remove-Item -LiteralPath", found.reason)
                self.assertIn(os.path.join(self.memory, "old-note.md"), found.reason)
                self.assertEqual(shell(command, memory_dir=self.memory).action, "redo")

    def test_not_a_memory_delete_falls_back_to_the_ordinary_rules(self):
        for command in (
            "Remove-Item a.md", f"Get-Content '{self.note('a.md')}'", f"Set-Content '{self.note('a.md')}' x", "Remove-Item",
            f"Remove-Item '{os.path.join(self.outside, 'a.md')}'",
            f"Remove-Item '{self.note('..', 'other', 'a.md')}'",       # ".." leaves the folder
            f"Remove-Item '{self.note('a.md')}'; Remove-Item '{os.path.join(self.outside, 'b.txt')}'",  # one target is outside
            "Remove-Item ${d}\\a.md",
        ):
            with self.subTest(command=command):
                self.assertIsNone(self.decide(command))

    def test_no_memory_folder_or_no_command(self):
        self.assertIsNone(safety.review_memory_delete("Remove-Item x", ""))
        self.assertIsNone(safety.review_memory_delete(None, self.memory))
        self.assertIsNone(safety.review_memory_delete("", self.memory))

    @windows_only
    def test_a_memory_delete_does_not_excuse_another_delete_in_the_same_command(self):
        command = f"Remove-Item '{self.note('a.md')}'; Remove-Item C:\\Windows -Recurse"
        self.assertEqual(shell(command, memory_dir=self.memory), safety.Verdict("deny", safety.CORE_FOLDER_WHY))

    def test_typed_text_never_gets_a_redo(self):
        command = f"Get-ChildItem '{self.memory}' | Remove-Item"
        self.assertEqual(safety.review_typed(command, self.memory), safety.ALLOW)

    def test_file_tools_inside_the_memory_folder(self):
        for path in (self.note("note.md"), self.note("photo-memory", "p.md"), self.note("sub", "deep.md")):
            with self.subTest(path=path):
                self.assertEqual(file_tool("Write", self.memory, file_path=path), safety.ALLOW)
        for path in (self.memory, self.note(".backup", "x.md"), self.note(".migrated")):
            with self.subTest(path=path):
                self.assertEqual(file_tool("Write", self.memory, file_path=path), safety.Verdict("deny", safety.MEMORY_BACKUP))
        for path in (self.note("photo-memory", "p.jpg"), self.note("p.PNG"), self.note("a.webp"), self.note("b.HEIC")):
            for tool in ("Write", "Edit"):
                with self.subTest(path=path, tool=tool):
                    self.assertEqual(file_tool(tool, self.memory, file_path=path), safety.Verdict("deny", safety.MEMORY_PICTURE_WHY))
            self.assertEqual(file_tool("Read", self.memory, file_path=path), safety.ALLOW)  # looking at a photo is fine
        # A picture outside the memory folder is an ordinary file.
        self.assertEqual(file_tool("Write", self.memory, file_path=os.path.join(self.outside, "p.jpg")), safety.ALLOW)


class Normalization(unittest.TestCase):
    """What the rules see after de-obfuscation (normalize_command is the public view of it)."""

    def test_escapes_quotes_and_concatenation(self):
        for raw, seen in (
            ("I`EX", "iex"), ("i''ex", "iex"), ('p""owershell', "powershell"), ("'Stop-'+'Computer'", "'stop-computer'"),
            ("'a'+'b'+\"c\"+'d'", "'abcd'"), ("[char]105+[char]0x65+[char]120", "'iex'"), ("[char](65)", "'A'"),
            ("[char]39", '"\'"'), ("A\tB", "a\tb"), (None, ""), (123, "123"),
        ):
            with self.subTest(raw=raw):
                self.assertEqual(normalize_command(raw), seen)

    def test_a_character_code_that_is_no_character_is_left_alone(self):
        self.assertEqual(normalize_command("[char]0x110000"), "[char]0x110000")
        self.assertEqual(review_tool("PowerShell", {"command": "Write-Output ([char]0x110000)"}), safety.ALLOW)

    def test_path_prefixes_join_path_and_streams(self):
        for raw, seen in (
            (r"\\?\C:\Windows", r"c:\windows"), (r"\\.\C:\x", r"c:\x"), (r"\\localhost\c$\x", r"c:\x"), (r"\\127.0.0.1\D$", "d:"),
            (r"\\?\UNC\server\share\x", r"\\server\share\x"), (r"FileSystem::C:\x", r"c:\x"),
            (r"Join-Path C:\a b", '"c:\\a\\b"'), (r"Join-Path -Path 'C:\a' -ChildPath 'b c'", '"c:\\a\\b c"'),
            (r"Join-Path C:\a", r"join-path c:\a"), (r"C:\x\.env::$DATA", r"c:\x\.env"),
            (r"$p = 'C:\a'; dir $p\b", "$p = 'c:\\a'; dir \"c:\\a\\b\""),
            (r"$p = 'C:\a'; $p = 'C:\b'; dir $p", "$p = 'c:\\a'; $p = 'c:\\b'; dir \"c:\\b\""),  # the last assignment wins
            (r"dir C:\ZZZZZZ~1\x", 'dir "c:\\zzzzzz~1\\x"'),  # a short name nobody knows stays as written
            (r"dir D:\nowhere\PROGRA~1", 'dir "d:\\nowhere\\program files"'),  # a known long name, even where nothing exists
        ):
            with self.subTest(raw=raw):
                self.assertEqual(normalize_command(raw), seen)

    def test_secret_looking_variables_are_never_expanded_into_the_text(self):
        with mock.patch.dict(os.environ, {"OPENAI_API_KEY": "C:\\not\\a\\path\\but\\looks\\like\\one", "COV_PLAIN_DIR": os.path.join(HOME, "cov-dir")}):
            self.assertEqual(normalize_command("echo $env:OPENAI_API_KEY"), "echo $env:openai_api_key")
            self.assertEqual(normalize_command("echo %OPENAI_API_KEY%"), "echo %openai_api_key%")
            self.assertEqual(normalize_command("dir $env:COV_PLAIN_DIR"), 'dir "' + os.path.join(HOME, "cov-dir").lower() + '"')

    def test_unknown_or_list_valued_variables_stay_as_written(self):
        with mock.patch.dict(os.environ, {"COV_LIST": os.path.join(HOME, "a") + ";" + os.path.join(HOME, "b"), "COV_WORD": "plain"}):
            os.environ.pop("COV_NOT_SET", None)
            for raw in ("echo %COV_NOT_SET%", "echo $env:COV_NOT_SET", "echo $env:COV_LIST", "echo $env:COV_WORD"):
                with self.subTest(raw=raw):
                    self.assertEqual(normalize_command(raw), raw.lower())

    def test_home_spellings(self):
        home = HOME.lower()
        self.assertEqual(normalize_command("dir ~"), f'dir "{home}"')
        self.assertEqual(normalize_command("dir ~\\x"), f'dir "{home}\\x"')
        self.assertEqual(normalize_command("dir $HOME\\x"), f'dir "{home}\\x"')
        self.assertEqual(normalize_command("dir ${HOME}\\x"), f'dir "{home}\\x"')
        self.assertEqual(normalize_command("dir '~\\x'"), f"dir '{home}\\x'")  # already quoted: no second pair of quotes
        # A tilde inside a word is not the home folder.
        self.assertEqual(normalize_command("dir a~b ~user x~"), "dir a~b ~user x~")

    def test_special_folders(self):
        home = HOME.lower()
        self.assertEqual(normalize_command("dir [Environment]::GetFolderPath('Desktop')\\x"), 'dir "' + ntpath.join(home, "desktop").lower() + '\\x"')
        self.assertEqual(
            normalize_command("[Environment]::GetFolderPath([Environment+SpecialFolder]::MyDocuments)"),
            '"' + ntpath.join(home, "documents").lower() + '"',
        )
        self.assertEqual(normalize_command("[Environment]::GetFolderPath('Nope')"), "[environment]::getfolderpath('nope')")

    def test_bash_variables_are_expanded_only_for_bash(self):
        with mock.patch.dict(os.environ, {"COV_PLAIN_DIR": os.path.join(HOME, "cov-dir")}):
            expanded = 'ls "' + os.path.join(HOME, "cov-dir").lower() + '"'
            self.assertEqual(normalize_command("ls $COV_PLAIN_DIR", bash=True), expanded)
            self.assertEqual(normalize_command("ls ${COV_PLAIN_DIR}", bash=True), expanded)
            self.assertEqual(normalize_command("ls $COV_PLAIN_DIR"), "ls $cov_plain_dir")
            # Text that hands itself to bash is read as bash.
            self.assertEqual(normalize_command("bash -c ls $COV_PLAIN_DIR"), "bash -c " + expanded)

    @windows_only
    def test_short_names_are_expanded_to_the_real_folder(self):
        self.assertEqual(normalize_command(r"dir C:\PROGRA~1\x"), 'dir "c:\\program files\\x"')


if __name__ == "__main__":
    unittest.main()

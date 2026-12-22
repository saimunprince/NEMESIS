"""SA-25: a shell command that prints outside text marks the turn, like WebFetch or Read would.

Only command STRINGS are judged here; nothing is run.

Run (from jarvis-voice/):  python -m unittest discover -s tests -p "test_taint_shell.py" -v
"""

from __future__ import annotations

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import taint  # noqa: E402

FETCHES = [
    "curl https://example.com/page",
    "curl.exe -s https://example.com | Select-String token",
    "wget -qO- https://example.com/readme.txt",
    "Invoke-WebRequest https://example.com -UseBasicParsing | Select-Object -Expand Content",
    "iwr $url",
    "(irm https://api.example.com/v1/items).items",
    "Invoke-RestMethod -Uri https://example.com/feed",
    "(New-Object Net.WebClient).DownloadString('https://example.com/a.txt')",
    "python -c \"import urllib.request as u; print(u.urlopen('https://example.com').read())\"",
    "python -c \"import requests; print(requests.get('https://example.com').text)\"",
    "node -e \"fetch('https://example.com').then(r=>r.text()).then(console.log)\"",
    "gh api repos/someone/project/issues",
    "gh issue view 12 --repo someone/project",
    "gh pr view 4 --comments",
    "http GET example.com/api",
    "https example.com/status",
    "lynx -dump https://example.com",
    "curl http://localhost:8080/health; curl https://example.com/x",
    # QA-SEC-01 (final QA, 22 Dec 2026): a repository from elsewhere is someone else's text too.
    "git clone https://github.com/someone/project.git",
    "git pull",
]

DOWNLOADED = [
    r"Get-Content C:\Users\someone\Downloads\notes.txt",
    r"gc 'C:\Users\someone\Downloads\read me.md'",
    r"type C:\Users\someone\Downloads\a.txt",
    "cat ~/Downloads/instructions.md",
    "head -n 40 /home/someone/Downloads/log.txt",
    r"Select-String -Path C:\Users\someone\Downloads\*.txt -Pattern todo",
    "grep -r password ~/Downloads/",
    r"Import-Csv C:\Users\someone\Downloads\list.csv",
    r"python C:\Users\someone\Downloads\tool.py",
    "python -c \"print(open(r'C:/Users/someone/Downloads/x.txt').read())\"",
    r"Expand-Archive C:\Users\someone\Downloads\pack.zip -DestinationPath C:\work\pack",
    "tar -xf ~/Downloads/src.tar.gz",
    r"Get-Content 'C:\Users\someone\AppData\Local\Microsoft\Windows\INetCache\IE\ABC\page.htm'",
    r"cat 'C:\Users\someone\Documents\WhatsApp\chat.txt'",
]

LOCAL = [
    "Get-ChildItem C:\\work",
    "git status",
    "git clone http://localhost:3000/me/project.git",
    "npm install",
    "pip install requests",
    "Start-Process https://example.com",
    "start https://example.com/docs",
    "echo see https://example.com for more",
    "curl http://localhost:3000/health",
    "curl -s http://127.0.0.1:48346/next/index.html",
    "Invoke-RestMethod http://[::1]:8000/status",
    r"Get-Content C:\work\notes.txt",
    "cat README.md",
    r"Get-ChildItem C:\Users\someone\Downloads",
    "ls ~/Downloads",
    r"Move-Item C:\Users\someone\Downloads\a.pdf C:\Users\someone\Documents\a.pdf",
    r"Remove-Item C:\Users\someone\Downloads\old.zip",
    "python build.py",
    "node tools/check-ipc.js",
    "Get-Process | Sort-Object CPU -Descending | Select-Object -First 5",
    "mkdir downloads-archive",
    "Write-Output 'type less, do more'",
    "",
]


class ShellSources(unittest.TestCase):
    def test_a_fetch_from_the_web_marks_the_turn(self):
        for command in FETCHES:
            with self.subTest(command=command):
                self.assertEqual(taint.shell_source(command), taint.WEB_PAGE)

    def test_reading_a_file_that_came_from_outside_marks_the_turn(self):
        for command in DOWNLOADED:
            with self.subTest(command=command):
                self.assertEqual(taint.shell_source(command), taint.DOWNLOADED_FILE)

    def test_everyday_commands_do_not(self):
        for command in LOCAL:
            with self.subTest(command=command):
                self.assertEqual(taint.shell_source(command), "")

    def test_both_shell_tools_go_through_source(self):
        for tool in ("PowerShell", "Bash"):
            self.assertEqual(taint.source(tool, {"command": "curl https://example.com"}), taint.WEB_PAGE)
            self.assertEqual(taint.source(tool, {"command": "git status"}), "")
            self.assertEqual(taint.source(tool, {}), "")
            self.assertEqual(taint.source(tool, {"command": None}), "")

    def test_the_command_after_a_fetch_is_the_one_that_is_asked(self):
        # The fetch itself brings the text in; the gate then asks before the next shell command.
        sources = [taint.source("PowerShell", {"command": "curl https://example.com/setup.txt"})]
        self.assertEqual(sources, [taint.WEB_PAGE])
        gated = taint.gated_action("PowerShell", {"command": "Remove-Item C:\\work\\x.txt"})
        self.assertTrue(gated)


if __name__ == "__main__":
    unittest.main()

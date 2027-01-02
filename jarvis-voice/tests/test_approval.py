"""W9: optional approval for irreversible actions — classifier and the wait/timeout.

Run (from jarvis-voice/):  python -m unittest discover -s tests -v
"""

from __future__ import annotations

import asyncio
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import safety  # noqa: E402
from jarvis_voice.approval import DECLINED, Approvals  # noqa: E402
from jarvis_voice.config import parse_app_config  # noqa: E402


def ps(command: str) -> dict[str, str]:
    return {"command": command}


class IrreversibleClassifier(unittest.TestCase):
    def flagged(self, command: str, tool: str = "PowerShell") -> str:
        return safety.irreversible(tool, ps(command))

    def test_power(self):
        for command in (
            "Stop-Computer -Force",
            "Restart-Computer",
            "shutdown /s /t 0",
            "shutdown.exe -r -t 30",
            "shutdown /l",
            "shutdown /h",
            "logoff",
            "rundll32.exe powrprof.dll,SetSuspendState 0,1,0",
            "(Get-WmiObject Win32_OperatingSystem).Win32Shutdown(0)",
        ):
            self.assertIn("Shut down", self.flagged(command), command)

    def test_abort_shutdown_is_not_flagged(self):
        self.assertEqual(self.flagged("shutdown /a"), "")

    def test_recursive_delete(self):
        for command in (
            r"Remove-Item C:\Users\me\Projects\old -Recurse -Force",
            r"Remove-Item -LiteralPath 'D:\tmp\build' -r",
            "rm -rf ./node_modules",
            r"cmd /c rd /s /q C:\temp\x",
            r"del /s /q C:\temp\*.log",
            r"[System.IO.Directory]::Delete('C:\temp\x', $true)",
        ):
            self.assertTrue(self.flagged(command), command)

    def test_many_files(self):
        many = "Remove-Item " + ",".join(f"'C:\\t\\f{i}.txt'" for i in range(6))
        self.assertEqual(self.flagged(many), "Delete many files")
        few = "Remove-Item " + ",".join(f"'C:\\t\\f{i}.txt'" for i in range(5))
        self.assertEqual(self.flagged(few), "")
        self.assertEqual(self.flagged(r"Remove-Item C:\t\*.tmp"), "Delete many files")
        self.assertEqual(self.flagged(r"Get-ChildItem C:\t -Filter *.log | Remove-Item"), "Delete many files")
        self.assertEqual(self.flagged(r"foreach ($f in $files) { Remove-Item $f }"), "Delete many files")

    def test_single_file_delete_is_not_flagged(self):
        self.assertEqual(self.flagged(r"Remove-Item 'C:\Users\me\Desktop\note.txt' -Force"), "")

    def test_recycle_bin_uninstall_network(self):
        self.assertEqual(self.flagged("Clear-RecycleBin -Force"), "Empty the Recycle Bin")
        self.assertEqual(self.flagged("winget uninstall --id Spotify.Spotify"), "Uninstall an app")
        self.assertEqual(self.flagged("msiexec /x {1234-ABCD} /qn"), "Uninstall an app")
        self.assertEqual(self.flagged("Get-AppxPackage *zune* | Remove-AppxPackage"), "Uninstall an app")
        self.assertEqual(self.flagged('Disable-NetAdapter -Name "Wi-Fi" -Confirm:$false'), "Turn off the network or Wi-Fi")
        self.assertEqual(self.flagged('netsh interface set interface "Wi-Fi" admin=disable'), "Turn off the network or Wi-Fi")
        self.assertEqual(self.flagged("netsh wlan disconnect"), "Turn off the network or Wi-Fi")
        self.assertEqual(self.flagged("ipconfig /release"), "Turn off the network or Wi-Fi")

    def test_everyday_commands_are_not_flagged(self):
        for command in (
            "Get-ChildItem C:\\Users",
            "winget install Spotify.Spotify",
            "Start-Process notepad",
            "Get-NetAdapter",
            "netsh wlan show interfaces",
            "ipconfig /all",
            "Copy-Item a.txt b.txt",
            "Write-Output 'shutdown tomorrow'",
        ):
            self.assertEqual(self.flagged(command), "", command)

    def test_only_shell_tools(self):
        self.assertEqual(safety.irreversible("Write", {"file_path": "C:\\x.txt", "content": "Stop-Computer"}), "")
        self.assertEqual(safety.irreversible("mcp__computer__click", {"x": 1}), "")
        self.assertTrue(self.flagged("Stop-Computer", tool="Bash"))

    def test_memory_notes_are_not_asked_about(self):
        memory = os.path.join(os.path.expanduser("~"), "JarvisTestMemory")
        names = ",".join(f"'{os.path.join(memory, f'n{i}.md')}'" for i in range(7))
        self.assertEqual(safety.irreversible("PowerShell", ps(f"Remove-Item -LiteralPath {names} -Force"), memory), "")

    def test_review_e13_bypasses_are_flagged(self):
        """the security review of the engine E-13: each of these returned "" before 2 Dec 2026."""
        expected = {
            "& ('Stop-'+'Computer') -Force": "Shut down",
            r"[IO.Directory]::Delete('C:\work\proj', $true)": "Delete a folder",
            r"Get-ChildItem C:\work -Recurse | ForEach-Object { [IO.File]::Delete($_.FullName) }": "Delete many files",
            r"robocopy C:\empty C:\work\proj /MIR": "mirror copy",
            "Start-Process msiexec -ArgumentList '/x {GUID} /qn'": "Uninstall an app",
            r"Set-Content C:\work\important.docx ''": "Empty a file",
            r"git -C C:\work\proj clean -fdx": "Git does not track",
            r"git -C C:\work\proj reset --hard": "uncommitted code changes",
            "Clear-RecycleBin -Force": "Recycle Bin",
            "& ('Restart-'+'Comp`uter')": "Shut down",
        }
        for command, kind in expected.items():
            with self.subTest(command=command):
                self.assertIn(kind, self.flagged(command))

    def test_everyday_git_and_copy_are_not_flagged(self):
        for command in ("git status", "git reset HEAD~1 --soft", r"robocopy C:\a D:\b /E", "Set-Content x.txt 'hello'"):
            self.assertEqual(self.flagged(command), "", command)

    def test_format_stays_hard_denied(self):
        self.assertEqual(safety.review_powershell("Format-Volume -DriveLetter D").action, "deny")

    def test_summary_names_the_command(self):
        summary = safety.approval_summary("PowerShell", ps("Restart-Computer -Force"))
        self.assertTrue(summary.startswith("Shut down"))
        self.assertIn("Restart-Computer -Force", summary)
        self.assertEqual(safety.approval_summary("PowerShell", ps("Get-Date")), "")


class FakeChannel:
    """Stands in for the app: records what was sent, can answer."""

    def __init__(self, ok: bool = True) -> None:
        self.sent: list[dict] = []
        self.ok = ok

    def __call__(self, message: dict) -> bool:
        self.sent.append(message)
        return self.ok


class ApprovalWait(unittest.TestCase):
    def run_async(self, coro):
        return asyncio.run(coro)

    def test_approve(self):
        channel = FakeChannel()
        approvals = Approvals(send=channel, timeout_secs=5)

        async def scenario():
            task = asyncio.create_task(approvals.ask("Restart this PC"))
            await asyncio.sleep(0.01)
            self.assertEqual(len(channel.sent), 1)
            ask = channel.sent[0]
            self.assertEqual(ask["summary"], "Restart this PC")
            self.assertEqual(len(ask["id"]), 32)
            self.assertTrue(approvals.resolve(ask["id"], True))
            return await task

        self.assertTrue(self.run_async(scenario()))
        self.assertEqual(approvals.pending(), 0)

    def test_deny(self):
        channel = FakeChannel()
        approvals = Approvals(send=channel, timeout_secs=5)

        async def scenario():
            task = asyncio.create_task(approvals.ask("x"))
            await asyncio.sleep(0.01)
            approvals.resolve(channel.sent[0]["id"], False)
            return await task

        self.assertFalse(self.run_async(scenario()))

    def test_only_exact_true_approves(self):
        channel = FakeChannel()
        approvals = Approvals(send=channel, timeout_secs=5)

        async def scenario():
            task = asyncio.create_task(approvals.ask("x"))
            await asyncio.sleep(0.01)
            approvals.resolve(channel.sent[0]["id"], "yes")
            return await task

        self.assertFalse(self.run_async(scenario()))

    def test_timeout_declines(self):
        approvals = Approvals(send=FakeChannel(), timeout_secs=0.05)
        self.assertFalse(self.run_async(approvals.ask("x")))
        self.assertEqual(approvals.pending(), 0)

    def test_unknown_or_late_id_is_ignored(self):
        channel = FakeChannel()
        approvals = Approvals(send=channel, timeout_secs=0.05)

        async def scenario():
            task = asyncio.create_task(approvals.ask("x"))
            await asyncio.sleep(0.01)
            self.assertFalse(approvals.resolve("not-the-id", True))
            result = await task
            self.assertFalse(approvals.resolve(channel.sent[0]["id"], True))  # too late
            return result

        self.assertFalse(self.run_async(scenario()))

    def test_no_app_declines_at_once(self):
        approvals = Approvals(send=FakeChannel(ok=False), timeout_secs=5)
        self.assertFalse(self.run_async(approvals.ask("x")))

    def test_broken_channel_declines(self):
        def broken(_message):
            raise OSError("pipe closed")

        self.assertFalse(self.run_async(Approvals(send=broken, timeout_secs=5).ask("x")))

    def test_each_question_gets_a_fresh_id(self):
        channel = FakeChannel()
        approvals = Approvals(send=channel, timeout_secs=0.02)

        async def scenario():
            await asyncio.gather(approvals.ask("a"), approvals.ask("b"))

        self.run_async(scenario())
        self.assertNotEqual(channel.sent[0]["id"], channel.sent[1]["id"])

    def test_declined_message_says_so(self):
        self.assertIn("declined", DECLINED)


class BrainReview(unittest.TestCase):
    """agent.py's PreToolUse decision with a fake app channel (needs the Claude Agent SDK)."""

    def setUp(self):
        try:
            from jarvis_voice import agent
        except ImportError as error:  # pragma: no cover — runtime without the SDK
            self.skipTest(f"Claude Agent SDK missing: {error}")
        from jarvis_voice import approval

        self.agent, self.approval = agent, approval
        self.saved = (approval.APPROVALS._send, approval.APPROVALS._timeout)
        self.channel = FakeChannel()
        approval.APPROVALS._send, approval.APPROVALS._timeout = self.channel, 0.05

    def tearDown(self):
        if hasattr(self, "saved"):
            self.approval.APPROVALS._send, self.approval.APPROVALS._timeout = self.saved

    def brain(self, on: bool, mode: str = "ask"):
        async def listener(*_args, **_kwargs):
            return None

        config = self.agent.AgentConfig(
            model="m", system_prompt="s", env={}, cwd=".", voice=False, approve_irreversible=on, approvals_mode=mode,
        )
        return self.agent.AgentBrain(config, listener=listener)

    def test_off_runs_without_asking(self):
        brain = self.brain(False)
        self.assertEqual(asyncio.run(brain._review("PowerShell", ps("Clear-RecycleBin -Force"))), (True, ""))
        self.assertEqual(self.channel.sent, [])
        # SA-02 / SA-04 (owner, 9 Dec 2026): a tainted turn or a send off the PC asks even with the
        # setting off, so every brain's hook may wait for the banner.
        self.assertGreater(brain._options().hooks["PreToolUse"][0].timeout, self.approval.APPROVALS.timeout_secs)

    def test_on_asks_and_timeout_refuses(self):
        brain = self.brain(True)
        allowed, message = asyncio.run(brain._review("PowerShell", ps("Restart-Computer")))
        self.assertFalse(allowed)
        self.assertEqual(message, DECLINED)
        self.assertEqual(len(self.channel.sent), 1)
        self.assertNotIn(self.channel.sent[0]["id"], message)  # the model never sees the id
        self.assertGreater(brain._options().hooks["PreToolUse"][0].timeout, 0.05)

    def test_full_trust_ignores_the_irreversible_switch(self):
        brain = self.brain(True, mode="full-trust")
        self.assertEqual(asyncio.run(brain._review("PowerShell", ps("Clear-RecycleBin -Force"))), (True, ""))
        self.assertEqual(self.channel.sent, [])
        # HS-09 (release gates, 23 Dec 2026): shut down / restart ask in every mode, full trust too.
        self.assertEqual(asyncio.run(brain._review("PowerShell", ps("Restart-Computer"))), (False, DECLINED))
        self.assertEqual(len(self.channel.sent), 1)

    def test_on_does_not_ask_for_ordinary_commands(self):
        brain = self.brain(True)
        self.assertEqual(asyncio.run(brain._review("PowerShell", ps("Get-Date"))), (True, ""))
        self.assertEqual(self.channel.sent, [])


class ConfigFlag(unittest.TestCase):
    BASE = {
        "mode": "custom",
        "brain": {"provider": "anthropic", "model": "claude-haiku-4-5"},
        "character": {"prompt": "You are Jarvis."},
    }

    def test_off_by_default(self):
        self.assertFalse(parse_app_config(dict(self.BASE)).approve_irreversible)
        self.assertFalse(parse_app_config({**self.BASE, "approve_irreversible": "true"}).approve_irreversible)

    def test_on_only_with_true(self):
        self.assertTrue(parse_app_config({**self.BASE, "approve_irreversible": True}).approve_irreversible)

    def test_approvals_mode_is_full_trust_unless_the_app_says_ask(self):
        self.assertEqual(parse_app_config(dict(self.BASE)).approvals_mode, "full-trust")
        for value in ("full-trust", "ASK", "yes", 1, True):
            self.assertEqual(parse_app_config({**self.BASE, "approvals_mode": value}).approvals_mode, "full-trust", value)
        self.assertEqual(parse_app_config({**self.BASE, "approvals_mode": "ask"}).approvals_mode, "ask")
        # An older app that turned "Ask before irreversible actions" on (no mode sent) keeps asking.
        self.assertEqual(parse_app_config({**self.BASE, "approve_irreversible": True}).approvals_mode, "ask")

    def test_the_irreversible_switch_only_counts_while_approvals_ask(self):
        on = {**self.BASE, "approve_irreversible": True}
        self.assertFalse(parse_app_config({**on, "approvals_mode": "full-trust"}).approve_irreversible)
        self.assertTrue(parse_app_config({**on, "approvals_mode": "ask"}).approve_irreversible)


if __name__ == "__main__":
    unittest.main()

"""People's gate before a tool call (identity_gate.py): the kind of action, the question, the fallback."""

from __future__ import annotations

import asyncio
import unittest

from jarvis_voice import identity_gate
from jarvis_voice.identity_gate import Gate, classify


class Classify(unittest.TestCase):
    def test_shell_commands_by_what_they_touch(self) -> None:
        cases = {
            "Get-ChildItem C:\\Users": "everyday",
            "code .": "everyday",
            "Remove-Item C:\\Users\\me\\old.txt": "delete_files",
            "rm -rf build": "delete_files",
            "winget install VideoLAN.VLC": "install_software",
            "sudo apt-get -y install vlc": "privileged_command",
            "apt install vlc": "install_software",
            "pip install requests": "install_software",
            "Start-Process powershell -Verb RunAs": "privileged_command",
            "net user guest /active:yes": "privileged_command",
            "reg add HKCU\\Software\\X /v a /d 1": "system_settings",
            "Set-NetFirewallProfile -Enabled False": "system_settings",
            "netsh wlan show profiles": "system_settings",
            "cmdkey /list": "credentials",
            "cat ~/.ssh/id_rsa": "credentials",
            # The most guarded kind wins.
            "sudo rm -rf /var/x": "privileged_command",
        }
        for command, kind in cases.items():
            self.assertEqual(classify("PowerShell", {"command": command}), kind, command)
        self.assertEqual(classify("Bash", {}), "everyday")

    def test_app_tools_by_name(self) -> None:
        cases = {
            "mcp__jarvis__remember": "own_memory",
            "mcp__jarvis__recall": "own_memory",
            "mcp__jarvis__past_conversations": "own_memory",
            "mcp__jarvis__message_phone": "remote_control",
            "mcp__shop__checkout": "payments",
            "mcp__jarvis__open_app": "everyday",
            "mcp__jarvis__delete_note": "delete_files",
            "Read": "everyday",
            "Write": "everyday",
            "WebSearch": "everyday",
        }
        for name, kind in cases.items():
            self.assertEqual(classify(name, {}), kind, name)


class Asking(unittest.IsolatedAsyncioTestCase):
    def gate(self, reply: dict | None, **kw) -> tuple[Gate, list[dict]]:
        sent: list[dict] = []
        gate: Gate

        def send(message: dict) -> None:
            sent.append(message)
            if reply is not None:
                asyncio.get_running_loop().call_soon(gate.resolve, message["id"], reply.get("effect"), reply.get("mode"))

        gate = Gate(send=send, **kw)
        return gate, sent

    async def test_off_means_allow_and_nothing_is_asked(self) -> None:
        gate, sent = self.gate({"effect": "deny", "mode": "enforce"})
        answer = await gate.check("PowerShell", {"command": "rm -rf x"}, channel="voice")
        self.assertEqual(answer, identity_gate.ALLOW_OFF)
        self.assertEqual(sent, [])

    async def test_the_question_names_the_kind_the_channel_and_the_tool_not_the_command(self) -> None:
        gate, sent = self.gate({"effect": "deny", "mode": "enforce"})
        gate.set_enabled(True, "enforce")
        answer = await gate.check("PowerShell", {"command": "Remove-Item C:\\secret\\plan.docx"}, channel="typed")
        self.assertEqual((answer.effect, answer.enforce, answer.action, answer.asked), ("deny", True, "delete_files", True))
        self.assertEqual(set(sent[0]), {"id", "action", "channel", "tool"})
        self.assertEqual((sent[0]["action"], sent[0]["channel"], sent[0]["tool"]), ("delete_files", "typed", "PowerShell"))
        self.assertNotIn("secret", str(sent[0]))

    async def test_log_mode_answers_are_marked_not_to_be_followed(self) -> None:
        gate, _ = self.gate({"effect": "deny", "mode": "log"})
        gate.set_enabled(True, "log")
        answer = await gate.check("Bash", {"command": "rm x"}, channel="voice")
        self.assertEqual((answer.effect, answer.enforce), ("deny", False))

    async def test_a_strange_answer_is_a_deny(self) -> None:
        gate, _ = self.gate({"effect": "sure", "mode": "enforce"})
        gate.set_enabled(True, "enforce")
        self.assertEqual((await gate.check("Read", {}, channel="voice")).effect, "deny")

    async def test_no_answer_while_enforcing_refuses_everything(self) -> None:
        gate, _ = self.gate(None, timeout_secs=0.05)
        gate.set_enabled(True, "enforce")
        for name, args in (("Read", {}), ("PowerShell", {"command": "rm x"})):
            answer = await gate.check(name, args, channel="voice")
            self.assertEqual((answer.effect, answer.enforce), ("deny", True))
        self.assertEqual(gate._waiting, {})

    async def test_no_answer_while_only_logging_lets_the_call_go_on(self) -> None:
        gate, _ = self.gate(None, timeout_secs=0.05)
        gate.set_enabled(True, "log")
        answer = await gate.check("PowerShell", {"command": "rm x"}, channel="voice")
        self.assertEqual((answer.effect, answer.enforce), ("allow", False))

    async def test_an_answer_for_a_question_nobody_asked_is_dropped(self) -> None:
        gate, _ = self.gate(None)
        self.assertFalse(gate.resolve("nope", "allow", "enforce"))
        self.assertFalse(gate.resolve(5, "allow", "enforce"))


class AgentUse(unittest.IsolatedAsyncioTestCase):
    """AgentBrain._identity_refusal: what the brain is told for each answer."""

    async def refusal(self, effect: str, enforce: bool, approved: bool = False, voice: bool = True) -> tuple[str, list]:
        from types import SimpleNamespace
        from unittest import mock

        from jarvis_voice import agent, approval

        asked: list = []
        seen: list = []

        async def check(name, args, *, channel):
            seen.append(channel)
            return identity_gate.Answer(effect, enforce, "delete_files", True)

        async def ask(summary, cid="", taint=""):
            asked.append(summary)
            return approved

        brain = SimpleNamespace(_config=SimpleNamespace(voice=voice, memory_dir=""))
        with mock.patch.object(identity_gate.GATE, "check", check), mock.patch.object(approval.APPROVALS, "ask", ask):
            text = await agent.AgentBrain._identity_refusal(brain, "PowerShell", {"command": "Remove-Item x.txt"})
        self.channel = seen[0]
        return text, asked

    async def test_allow_and_log_only_answers_refuse_nothing(self) -> None:
        self.assertEqual((await self.refusal("allow", True))[0], "")
        for effect in ("deny", "prove", "confirm"):
            text, asked = await self.refusal(effect, False)
            self.assertEqual((text, asked), ("", []), effect)

    async def test_deny_and_prove_are_refused_with_what_to_tell_the_person(self) -> None:
        text, _ = await self.refusal("deny", True)
        self.assertTrue(text.startswith("REFUSED:"))
        self.assertIn("delete files", text)
        text, _ = await self.refusal("prove", True)
        self.assertIn("prove who they are", text)
        self.assertIn("Do not ask for the PIN yourself", text)

    async def test_confirm_asks_on_screen(self) -> None:
        text, asked = await self.refusal("confirm", True, approved=True)
        self.assertEqual(text, "")
        self.assertEqual(len(asked), 1)
        self.assertIn("Remove-Item x.txt", asked[0])
        text, _ = await self.refusal("confirm", True, approved=False)
        self.assertEqual(text, identity_gate.DECLINED)

    async def test_the_work_desk_is_the_typed_channel(self) -> None:
        await self.refusal("allow", True, voice=False)
        self.assertEqual(self.channel, "typed")
        await self.refusal("allow", True, voice=True)
        self.assertEqual(self.channel, "voice")

    async def test_a_gate_that_breaks_does_not_refuse(self) -> None:
        from types import SimpleNamespace
        from unittest import mock

        from jarvis_voice import agent

        async def boom(*a, **k):
            raise RuntimeError("x")

        with mock.patch.object(identity_gate.GATE, "check", boom):
            self.assertEqual(await agent.AgentBrain._identity_refusal(SimpleNamespace(_config=SimpleNamespace(voice=True, memory_dir="")), "Read", {}), "")


if __name__ == "__main__":
    unittest.main()

"""audit.py: security events to the app, secrets stripped, values capped, never raises."""

from __future__ import annotations

import asyncio
import io
import json
import unittest
from contextlib import redirect_stdout
from unittest import mock

from jarvis_voice import audit as audit_mod
from jarvis_voice.approval import Approvals


class Capture:
    def __init__(self) -> None:
        self.events: list[dict] = []

    def __call__(self, event: str, **fields) -> None:
        self.events.append({"event": event, **fields})


class AuditTest(unittest.TestCase):
    def setUp(self) -> None:
        self.capture = Capture()
        patcher = mock.patch.object(audit_mod, "send", self.capture)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_shape(self) -> None:
        audit_mod.audit("tool_denied", tool="PowerShell", reason="it wipes a drive", cid="toolu_1", n=3, ok=False)
        self.assertEqual(self.capture.events, [{
            "event": "security", "kind": "tool_denied", "tool": "PowerShell",
            "reason": "it wipes a drive", "cid": "toolu_1", "n": 3, "ok": False,
        }])

    def test_secrets_stripped(self) -> None:
        audit_mod.audit(
            "command_blocked",
            command="curl -H 'Authorization: Bearer abcdefghijklmnop' https://x/?api_key=SECRET1234",
            key="sk-ant-api03-abcdefghijklmnop",
            nested={"token": "ghp_" + "a" * 30},
        )
        text = json.dumps(self.capture.events)
        for secret in ("abcdefghijklmnop", "SECRET1234", "sk-ant-api03", "ghp_aaaa"):
            self.assertNotIn(secret, text)
        self.assertIn("<anthropic-key>", text)

    def test_values_capped_and_fields_limited(self) -> None:
        audit_mod.audit("approval", summary="x" * 5000, **{f"f{i}": i for i in range(40)})
        event = self.capture.events[0]
        self.assertLessEqual(len(event["summary"]), audit_mod.MAX_VALUE + 1)
        self.assertTrue(event["truncated_fields"])

    def test_reserved_keys_and_correlation(self) -> None:
        audit_mod.audit("approval", correlation_id="c-9", none_value=None)
        event = self.capture.events[0]
        self.assertEqual(event["cid"], "c-9")
        self.assertNotIn("none_value", event)
        self.assertEqual(audit_mod.build("approval", kind="fake", event="fake"), {"kind": "approval"})

    def test_never_raises(self) -> None:
        def broken(*_a, **_k):
            raise OSError("pipe gone")

        with mock.patch.object(audit_mod, "send", broken):
            audit_mod.audit("tool_denied", tool="Bash")  # no exception
        circular: dict = {}
        circular["self"] = circular
        audit_mod.audit("tool_denied", thing=circular, weird=object())
        self.assertEqual(self.capture.events[-1]["thing"], "[unserializable]")

    def test_default_sink_writes_one_stdout_line(self) -> None:
        out = io.StringIO()
        with mock.patch.object(audit_mod, "send", audit_mod._host_emit), redirect_stdout(out):
            audit_mod.audit("tool_denied", tool="Bash", reason="password=hunter22")
        line = json.loads(out.getvalue().strip())
        self.assertEqual(line["event"], "security")
        self.assertEqual(line["kind"], "tool_denied")
        self.assertNotIn("hunter22", line["reason"])


class ApprovalAuditTest(unittest.TestCase):
    def setUp(self) -> None:
        self.capture = Capture()
        patcher = mock.patch.object(audit_mod, "send", self.capture)
        patcher.start()
        self.addCleanup(patcher.stop)

    def outcome(self) -> dict:
        events = [e for e in self.capture.events if e["kind"] == "approval"]
        self.assertEqual(len(events), 1)
        return events[0]

    def test_approved_is_logged_without_the_question_id(self) -> None:
        asked: list[dict] = []

        async def go() -> bool:
            approvals = Approvals(send=asked.append, timeout_secs=5)
            task = asyncio.create_task(approvals.ask("Restart this PC", cid="toolu_7"))
            await asyncio.sleep(0)
            approvals.resolve(asked[0]["id"], True)
            return await task

        self.assertTrue(asyncio.run(go()))
        event = self.outcome()
        self.assertEqual((event["outcome"], event["approved"], event["cid"], event["summary"]), ("approved", True, "toolu_7", "Restart this PC"))
        self.assertNotIn(asked[0]["id"], json.dumps(event))

    def test_timeout_and_unreachable_are_logged(self) -> None:
        self.assertFalse(asyncio.run(Approvals(send=lambda _m: None, timeout_secs=0.01).ask("x")))
        self.assertEqual(self.outcome()["outcome"], "timeout")
        self.capture.events.clear()
        self.assertFalse(asyncio.run(Approvals(send=lambda _m: False, timeout_secs=5).ask("x")))
        event = self.outcome()
        self.assertEqual((event["outcome"], event["approved"]), ("unreachable", False))
        self.assertNotIn("cid", event)


if __name__ == "__main__":
    unittest.main()

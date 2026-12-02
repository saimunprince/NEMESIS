"""B5: engine log lines carry a correlation id and never a key.

The sink is the one server.py adds (logcid.install + logcid.add_sink): the cid format,
diagnose/backtrace off, and the patcher that redacts the same shapes as log-redact.js.
"""

from __future__ import annotations

import asyncio
import io
import json
import unittest
from typing import Any
from unittest import mock

from loguru import logger

from jarvis_voice import host, logcid

# Built at run time so the file holds no key-shaped literal for scanners.
SECRETS = {
    "gemini": "AIza" + "SyD3x4mPl3K3yV4lu3_abcdefghij1234",
    "anthropic": "sk-ant-" + "api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
    "openrouter": "sk-or-" + "v1-0123456789abcdef0123456789abcdef0123456789abcdef",
    "openai": "sk-" + "proj-AbCdEfGhIjKlMnOpQrStUv0123456789",
    "groq": "gsk_" + "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
    "jwt": "eyJ" + "hbGciOiJIUzI1NiJ9.eyJ" + "zdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
}


class EngineSink(unittest.TestCase):
    def setUp(self) -> None:
        self.out = io.StringIO()
        logger.remove()
        logcid.install()
        self.sink = logcid.add_sink(self.out, level="DEBUG", colorize=False)

    def tearDown(self) -> None:
        logger.remove()
        logger.configure(patcher=None, extra={})
        logger.add(__import__("sys").stderr, level="WARNING")

    def text(self) -> str:
        return self.out.getvalue()

    def assert_clean(self) -> None:
        written = self.text()
        for name, secret in SECRETS.items():
            self.assertNotIn(secret, written, f"{name} key reached the log")
            self.assertNotIn(secret[4:24], written, f"{name} key fragment reached the log")

    def test_keys_in_messages_never_written(self) -> None:
        for name, secret in SECRETS.items():
            logger.info(f"Brain: {name} call with {secret}")
        logger.warning(f"POST https://x/v1?key={SECRETS['gemini']} Authorization: Bearer {SECRETS['openrouter']}")
        logger.debug(json.dumps({"apiKey": SECRETS["anthropic"], "groq": SECRETS["groq"]}))
        logger.bind(header=f"Bearer {SECRETS['jwt']}").error("bound extra")
        self.assert_clean()
        for tag in ("<google-key>", "<anthropic-key>", "<openrouter-key>", "<openai-key>", "<groq-key>", "<jwt>"):
            self.assertIn(tag, self.text())

    def test_key_in_exception_text_never_written(self) -> None:
        try:
            raise ValueError(f"provider refused key {SECRETS['anthropic']}")
        except ValueError:
            logger.exception("Agent: call failed")

        class Odd(Exception):
            def __str__(self) -> str:
                return f"odd {SECRETS['groq']}"

        try:
            raise Odd()
        except Odd:
            logger.exception("Agent: odd failure")
        self.assert_clean()
        self.assertIn("ValueError", self.text())
        self.assertIn("<anthropic-key>", self.text())
        self.assertIn("<groq-key>", self.text())

    def test_no_local_variables_in_tracebacks(self) -> None:
        # diagnose=False: loguru must not print the frame's locals (security review E-10).
        def call() -> None:
            local_key = SECRETS["openai"]  # noqa: F841
            raise RuntimeError("boom")

        try:
            call()
        except RuntimeError:
            logger.exception("failed")
        self.assert_clean()

    def test_server_uses_the_same_sink_settings(self) -> None:
        # server.py adds its sinks with logger.add directly (test_engine_hardening counts them);
        # they must use the patcher and the cid format tested here.
        import os

        path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "server.py")
        with open(path, encoding="utf-8") as handle:
            source = handle.read()
        self.assertIn("logcid.install()", source)
        self.assertLess(source.index("logcid.install()"), source.index("logger.add("))
        self.assertEqual(source.count("logger.add("), source.count("format=logcid.FORMAT"))

    def test_cid_default_and_bound(self) -> None:
        logger.info("outside")
        with logcid.bind("v-abc123") as cid:
            self.assertEqual(cid, "v-abc123")
            self.assertEqual(logcid.current(), "v-abc123")
            logger.info("inside")
        self.assertEqual(logcid.current(), "")
        logger.bind(cid="w-1").info("explicit")
        lines = self.text().splitlines()
        self.assertIn("cid=- - outside", lines[0])
        self.assertIn("cid=v-abc123 - inside", lines[1])
        self.assertIn("cid=w-1 - explicit", lines[2])

    def test_cid_follows_tasks_created_in_the_turn(self) -> None:
        async def child() -> None:
            await asyncio.sleep(0)
            logger.info("child")

        async def turn() -> None:
            with logcid.bind(logcid.new_cid("v")):
                task = asyncio.create_task(child())
            logger.info("after")
            await task

        asyncio.run(turn())
        child_line = next(line for line in self.text().splitlines() if line.endswith("child"))
        after_line = next(line for line in self.text().splitlines() if line.endswith("after"))
        self.assertRegex(child_line, r"cid=v-[0-9a-f]{6} - child")
        self.assertIn("cid=- - after", after_line)

    def test_cid_is_cleaned(self) -> None:
        with logcid.bind("v-1 2\n<x>") as cid:
            self.assertEqual(cid, "v-12x")
        with logcid.bind("") as cid:
            self.assertEqual(cid, "")
        self.assertRegex(logcid.new_cid(), r"^[0-9a-f]{6}$")
        self.assertEqual(len(logcid.clean("a" * 100)), logcid.MAX_CID)


class HostEventCid(unittest.TestCase):
    def emitted(self, event: str, **fields: Any) -> dict[str, Any]:
        out = io.StringIO()
        with mock.patch("sys.stdout", out):
            host.emit(event, **fields)
        return json.loads(out.getvalue())

    def test_security_work_task_events_get_the_bound_cid(self) -> None:
        with logcid.bind("v-aaa111"):
            self.assertEqual(self.emitted("security", kind="tool_denied")["cid"], "v-aaa111")
            self.assertEqual(self.emitted("work", kind="step")["cid"], "v-aaa111")
            # An explicit cid (approval's tool id, a work task's id) wins.
            self.assertEqual(self.emitted("work", kind="done", cid="w-bbb222")["cid"], "w-bbb222")
            # Other events are unchanged.
            self.assertNotIn("cid", self.emitted("screen", phase="start"))

    def test_background_task_events_use_the_task_id(self) -> None:
        self.assertEqual(self.emitted("task", task={"id": "tk_1234abcd", "status": "running"})["cid"], "tk_1234abcd")
        self.assertNotIn("cid", self.emitted("security", kind="approval"))


if __name__ == "__main__":
    unittest.main()

"""Clean-room group "server" (docs/cleanroom/server.md): the engine's door — host check, token, CORS, body caps.

Black-box: everything goes through the FastAPI app over a TestClient (start-up and shut-down included),
or through the module names the spec lists as reached by other tests. Collaborators are faked at their
entry function only. Written against the behaviour in the spec, not the current file's structure.
"""

from __future__ import annotations

import asyncio
import contextlib
import io
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# The same token every server test in this process uses: server.py reads it once, at import.
TEST_TOKEN = "engine-hardening-" + "test-token-" + "7d1f"


def import_server():
    if "server" in sys.modules:
        return sys.modules["server"]
    os.environ["JARVIS_VOICE_TOKEN"] = TEST_TOKEN
    os.environ.pop("JARVIS_VOICE_LOG", None)
    saved = sys.stdout
    sys.stdout = io.StringIO()
    try:
        import server  # noqa: PLC0415
    finally:
        sys.stdout = saved
    return server


try:
    server = import_server()
    from fastapi.testclient import TestClient

    from jarvis_voice import config, gemini_relay, meeting, model_catalog, pipeline
    from jarvis_voice.tasks import runner as task_runner

    SERVER_ERROR = ""
except Exception as error:  # noqa: BLE001 — heavy deps missing = skip
    server = None
    SERVER_ERROR = f"{type(error).__name__}: {error}"


def app_config(**over) -> dict:
    base = {
        "mode": "custom",
        "voice": "live",
        "keys": {"gemini": "g-key-" + "x1", "anthropic": "a-key-" + "x2"},
        "brain": {"provider": "anthropic", "model": "claude-haiku-5-5", "thinking": "low"},
        "character": {"id": "", "name": "Jarvis", "gender": "male", "prompt": "You are Jarvis."},
    }
    base.update(over)
    return base


@unittest.skipIf(server is None, f"server.py could not be imported: {SERVER_ERROR}")
class SrvCase(unittest.TestCase):
    """A running app (lifespan entered) with the token header ready; module state put back after each test."""

    def setUp(self) -> None:
        self.emitted: list[dict] = []
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        env = mock.patch.dict(os.environ, {"JARVIS_DATA_DIR": tmp.name, "JARVIS_VOICE_AGENT_HOME": tmp.name})
        env.start()
        self.addCleanup(env.stop)
        for name in ("JARVIS_VOICE_PARENT_PID", "JARVIS_VOICE_AUDIT"):
            os.environ.pop(name, None)
        for patch in (
            mock.patch.object(server, "_warm", lambda: None),
            mock.patch.object(server, "emit", lambda event, **fields: self.emitted.append({"event": event, **fields})),
            mock.patch.object(pipeline, "build_screen", lambda _settings: None),
            mock.patch.object(config, "_app_config", None),
            mock.patch.object(pipeline, "_config_at", None),
            mock.patch.dict(pipeline._sessions, clear=True),
            mock.patch.object(model_catalog, "_enabled", False),
            mock.patch.object(task_runner, "_runner", None),
            mock.patch.object(gemini_relay, "_client", None),
            mock.patch.object(meeting, "_cached", None),
            *self.more_patches(),
        ):
            patch.start()
            self.addCleanup(patch.stop)
        self.headers = {"x-jarvis-voice-token": server.TOKEN}
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        self.client = stack.enter_context(TestClient(server.app, base_url="http://127.0.0.1"))

    def more_patches(self) -> tuple:
        return ()

    def post(self, path: str, body=None, **kwargs):
        if "content" not in kwargs:
            kwargs["json"] = body
        return self.client.post(path, headers={**self.headers, **kwargs.pop("headers", {})}, **kwargs)

    def get(self, path: str, **kwargs):
        return self.client.get(path, headers=self.headers, **kwargs)

    def refused(self, response, status: int, code: str) -> dict:
        self.assertEqual(response.status_code, status, response.text)
        body = response.json()
        self.assertIs(body["ok"], False)
        self.assertEqual(body["code"], code)
        self.assertIn("message", body)
        return body


class HostCheckTests(SrvCase):
    def test_loopback_names_pass(self) -> None:
        for host in ("127.0.0.1", "127.0.0.1:51234", "localhost", "LOCALHOST:5173", "[::1]", "[::1]:8080", " localhost "):
            with self.subTest(host=host):
                self.assertTrue(server.host_ok(host))

    def test_other_names_and_no_name_fail(self) -> None:
        for host in ("", None, "evil.example", "127.0.0.1.evil.example", "localhost.evil.example", "127.0.0.2",
                     "0.0.0.0", "::1", "127.0.0.1:123456", "10.0.0.5:80"):
            with self.subTest(host=host):
                self.assertFalse(server.host_ok(host))

    def test_a_foreign_host_is_403_before_the_token_is_looked_at(self) -> None:
        response = self.client.get("/beta/health", headers={**self.headers, "host": "rebound.example"})
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json(), {"ok": False, "code": "bad_host", "message": ""})
        no_token = self.client.get("/beta/health", headers={"host": "rebound.example"})
        self.assertEqual(no_token.json()["code"], "bad_host")


class TokenTests(SrvCase):
    def test_the_token_left_the_environment_but_is_still_checked(self) -> None:
        self.assertNotIn("JARVIS_VOICE_TOKEN", os.environ)
        self.assertEqual(server.TOKEN, TEST_TOKEN)

    def test_missing_wrong_and_other_length_tokens_are_401(self) -> None:
        for headers in ({}, {"x-jarvis-voice-token": "wrong"}, {"x-jarvis-voice-token": server.TOKEN + "x"},
                        {"x-jarvis-voice-token": ""}):
            response = self.client.get("/beta/health", headers=headers)
            self.assertEqual(response.status_code, 401)
            self.assertEqual(response.json(), {"ok": False, "code": "unauthorized", "message": ""})

    def test_every_route_kind_is_behind_the_token(self) -> None:
        for path in ("/beta/config", "/beta/stop-all", "/work/task", "/visual/run", "/world/run", "/soul/think",
                     "/meeting/transcribe", "/memory/result", "/self/config", "/notes/config", "/tasks/command",
                     "/api/offer", "/beta/turn"):
            with self.subTest(path=path):
                self.assertEqual(self.client.post(path, json={}).status_code, 401)
        self.assertEqual(self.client.get("/usage").status_code, 401)
        self.assertEqual(self.client.get("/beta/status").status_code, 401)
        self.assertEqual(self.client.patch("/api/offer", json={}).status_code, 401)

    def test_the_gemini_relay_path_skips_the_engine_token(self) -> None:
        response = self.client.post(gemini_relay.PATH + "/v1/messages", json={})
        self.assertNotEqual(response.json().get("code"), "unauthorized")

    def test_no_api_docs_are_served(self) -> None:
        for path in ("/docs", "/redoc", "/openapi.json"):
            self.assertEqual(self.get(path).status_code, 404, path)


class CorsTests(SrvCase):
    ASK = {"access-control-request-method": "POST", "access-control-request-headers": "x-jarvis-voice-token"}

    def test_the_apps_origins_may_ask(self) -> None:
        for origin in ("http://127.0.0.1:51234", "http://localhost:5173", "http://localhost", "https://127.0.0.1"):
            response = self.client.options("/beta/config", headers={"origin": origin, **self.ASK})
            self.assertEqual(response.status_code, 200, origin)
            self.assertEqual(response.headers.get("access-control-allow-origin"), origin)

    def test_websites_may_not(self) -> None:
        for origin in ("https://evil.example", "http://127.0.0.1.evil.example", "http://localhost.evil.example:5173",
                       "file://", "null"):
            response = self.client.options("/beta/config", headers={"origin": origin, **self.ASK})
            self.assertNotIn("access-control-allow-origin", response.headers, origin)

    def test_delete_is_not_an_allowed_method(self) -> None:
        ask = {"access-control-request-method": "DELETE"}
        response = self.client.options("/beta/config", headers={"origin": "http://localhost:5173", **ask})
        self.assertEqual(response.status_code, 400)


TOO_LARGE = {"ok": False, "code": "body_too_large", "message": ""}


class BodyCapTests(SrvCase):
    def test_caps_per_path(self) -> None:
        self.assertEqual(server.MAX_BODY_BYTES, 2 * 1024 * 1024)
        self.assertEqual(server.body_cap("/beta/config"), 2 * 1024 * 1024)
        self.assertEqual(server.body_cap("/beta/tool-result"), 8 * 1024 * 1024)
        self.assertEqual(server.body_cap(gemini_relay.PATH + "/v1/messages"), 64 * 1024 * 1024)
        self.assertEqual(server.body_cap("/work/task"), server.MAX_BODY_BYTES)

    def test_a_declared_body_over_the_cap_is_413_with_a_fixed_body(self) -> None:
        response = self.post("/beta/config", content=b"{" + b" " * (server.MAX_BODY_BYTES + 1) + b"}")
        self.assertEqual(response.status_code, 413)
        self.assertEqual(response.json(), TOO_LARGE)

    def test_the_cap_runs_before_the_token(self) -> None:
        response = self.client.post("/beta/models", content=b" " * (server.MAX_BODY_BYTES + 1))
        self.assertEqual(response.status_code, 413)

    def test_a_streamed_body_is_counted(self) -> None:
        def chunks():
            for _ in range(3):
                yield b" " * (server.MAX_BODY_BYTES // 2 + 10)

        response = self.post("/beta/config", content=chunks())
        self.assertEqual(response.status_code, 413)
        self.assertEqual(response.json(), TOO_LARGE)

    def test_tool_result_takes_more_than_the_default(self) -> None:
        body = b'{"id": 5, "pad": "' + b"a" * (3 * 1024 * 1024) + b'"}'
        response = self.post("/beta/tool-result", content=body, headers={"content-type": "application/json"})
        self.refused(response, 400, "bad_request")  # read and judged, not cut off

    def _raw(self, headers: list) -> list[dict]:
        sent: list[dict] = []

        async def receive() -> dict:
            return {"type": "http.request", "body": b"{}", "more_body": False}

        async def send(message: dict) -> None:
            sent.append(message)

        scope = {"type": "http", "method": "POST", "path": "/beta/approve", "raw_path": b"/beta/approve",
                 "query_string": b"", "headers": headers}
        asyncio.run(server.BodySizeLimit(server.app)(scope, receive, send))
        return sent

    def test_a_negative_or_unreadable_length_is_413(self) -> None:
        for value in (b"-1", b"many"):
            sent = self._raw([(b"content-length", value), (b"x-jarvis-voice-token", server.TOKEN.encode())])
            self.assertEqual(sent[0]["status"], 413, value)

    def test_non_http_traffic_passes_untouched(self) -> None:
        seen: list[str] = []

        async def inner(scope, receive, send) -> None:
            seen.append(scope["type"])

        asyncio.run(server.BodySizeLimit(inner)({"type": "lifespan"}, None, None))
        self.assertEqual(seen, ["lifespan"])


class RefusalShapeTests(SrvCase):
    def test_refuse_builds_ok_false_code_message_and_extras(self) -> None:
        response = server.refuse(409, "key_missing", "a key is missing", missing=["gemini"])
        self.assertEqual(response.status_code, 409)
        import json

        self.assertEqual(json.loads(response.body), {"ok": False, "code": "key_missing", "message": "a key is missing", "missing": ["gemini"]})


if __name__ == "__main__":
    unittest.main()

"""server.py through its HTTP surface (FastAPI TestClient, the app's start-up and shut-down included).

Faked at the boundary: the brain process (AgentBrain), the model warm-up, the WebRTC handler, a
running voice session (a SessionState with a recording worker) and, for the routes that only
map a collaborator's answer to a status code, that collaborator's one entry function.
Nothing here opens a socket, a microphone or a model.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import io
import os
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
from jarvis_voice import speed

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

TEST_TOKEN = "engine-hardening-test-token-7d1f"


def _import_server():
    """Import server.py the way the app starts it (token in the environment)."""
    if "server" in sys.modules:
        return sys.modules["server"]
    os.environ["JARVIS_VOICE_TOKEN"] = TEST_TOKEN
    os.environ.pop("JARVIS_VOICE_LOG", None)
    saved_stdout = sys.stdout
    sys.stdout = io.StringIO()  # server emits {"event": "starting"} on stdout
    try:
        import server  # noqa: PLC0415
    finally:
        sys.stdout = saved_stdout
    return server


try:
    server = _import_server()
    from fastapi.testclient import TestClient
    from pipecat.frames.frames import (
        InputAudioRawFrame,
        LLMMessagesAppendFrame,
        ProposedUserStartedSpeakingFrame,
        ProposedUserStoppedSpeakingFrame,
    )

    from jarvis_voice import agent as agent_module
    from jarvis_voice import config, gemini_relay, hands, meeting, model_catalog, pipeline, usage, work
    from jarvis_voice.config import ConfigError
    from jarvis_voice.tasks import runner as task_runner

    SERVER_ERROR = ""
except Exception as error:  # noqa: BLE001 — heavy deps (pipecat) missing = skip, not fail
    server = None
    SERVER_ERROR = f"{type(error).__name__}: {error}"


def app_config(**over) -> dict:
    base = {
        "mode": "custom",
        "voice": "live",
        "keys": {"gemini": "g-key-SECRET", "anthropic": "a-key-SECRET"},
        "brain": {"provider": "anthropic", "model": "claude-haiku-5-5", "thinking": "low"},
        "character": {"id": "", "name": "Jarvis", "gender": "male", "prompt": "You are Jarvis."},
    }
    base.update(over)
    return base


class FakeBrain:
    """Stands in for the work desk's AgentBrain: no process, no model."""

    made: list["FakeBrain"] = []

    def __init__(self, config, listener=None, screen=None, **_more) -> None:
        self.listener = listener
        self.closed = False
        self.working = False
        self.said: list[str] = []
        self.interrupts = 0
        FakeBrain.made.append(self)

    async def start(self) -> None:
        return None

    async def wait_ready(self) -> None:
        return None

    async def say(self, text: str, mid_job: bool = False) -> None:
        self.said.append(text)
        self.working = True

    async def interrupt(self) -> None:
        self.interrupts += 1

    async def stop(self) -> None:
        self.closed = True
        self.working = False


class Worker:
    """The pipeline worker of a running voice session."""

    def __init__(self) -> None:
        self.frames: list = []
        self.cancelled: list[str] = []

    async def queue_frames(self, frames) -> None:
        self.frames.extend(frames)

    async def cancel(self, reason: str = "") -> None:
        self.cancelled.append(reason)


class Connection:
    def __init__(self) -> None:
        self.disconnected = 0

    async def disconnect(self) -> None:
        self.disconnected += 1


@unittest.skipIf(server is None, f"server.py could not be imported: {SERVER_ERROR}")
class ServerCase(unittest.TestCase):
    def setUp(self) -> None:
        FakeBrain.made = []
        self.emitted: list[dict] = []
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = tmp.name
        env = mock.patch.dict(os.environ, {"JARVIS_DATA_DIR": tmp.name, "JARVIS_VOICE_AGENT_HOME": tmp.name})
        env.start()
        self.addCleanup(env.stop)
        for name in ("JARVIS_VOICE_PARENT_PID", "JARVIS_VOICE_AUDIT"):
            os.environ.pop(name, None)
        for patch in (
            mock.patch.object(server, "_warm", lambda: None),  # no VAD / Smart Turn models
            mock.patch.object(server, "emit", lambda event, **fields: self.emitted.append({"event": event, **fields})),
            mock.patch.object(work.host, "emit", lambda event, **fields: self.emitted.append({"event": event, **fields})),
            mock.patch.object(agent_module, "AgentBrain", FakeBrain),
            mock.patch.object(pipeline, "build_screen", lambda _settings: None),
            # Module state the routes change: put back after each test.
            mock.patch.object(config, "_app_config", None),
            mock.patch.object(pipeline, "_config_at", None),
            mock.patch.dict(pipeline._sessions, clear=True),
            mock.patch.object(model_catalog, "_enabled", False),
            mock.patch.object(task_runner, "_runner", None),
            mock.patch.object(gemini_relay, "_client", None),
            mock.patch.object(meeting, "_cached", None),
            mock.patch.object(hands, "_taken_elsewhere", False),
            *self.more_patches(),
        ):
            patch.start()
            self.addCleanup(patch.stop)
        self.headers = {"x-jarvis-voice-token": server.TOKEN}
        # Entering the client runs the app's start-up; closing the stack runs its shut-down.
        self.running = contextlib.ExitStack()
        self.addCleanup(self.running.close)
        self.client = self.running.enter_context(TestClient(server.app))

    def more_patches(self) -> tuple:
        """Extra fakes a test class needs in place before the app starts."""
        return ()

    def post(self, path: str, body=None, **kwargs):
        if "content" not in kwargs:
            kwargs["json"] = body
        return self.client.post(path, headers=self.headers, **kwargs)

    def get(self, path: str):
        return self.client.get(path, headers=self.headers)

    def refused(self, response, status: int, code: str) -> dict:
        self.assertEqual(response.status_code, status, response.text)
        body = response.json()
        self.assertEqual((body["ok"], body["code"]), (False, code))
        return body

    def session(self, *, ptt: bool = False, worker: bool = True, **fields):
        settings = config.Settings()
        settings.listen = "ptt" if ptt else "open"
        self.assertEqual(settings.push_to_talk, ptt)
        state = pipeline.SessionState(id=900 + len(pipeline._sessions), settings=settings, worker=Worker() if worker else None, **fields)
        pipeline._sessions[state.id] = state
        return state


BAD_JSON = b"{not json"

# Every POST route that reads a JSON body and must answer 400 (not 500) to a body it cannot parse.
STRICT_JSON_ROUTES = (
    ("/beta/config", "bad_config"), ("/beta/models", "bad_request"), ("/beta/tool-result", "bad_request"),
    ("/beta/approve", "bad_request"), ("/beta/mouse", "bad_request"), ("/beta/cue", "bad_request"), ("/beta/memory-note", "bad_request"),
    ("/beta/interpreter", "bad_request"), ("/beta/turn", "bad_request"), ("/work/task", "bad_request"),
    ("/visual/run", "bad_request"), ("/visual/warm", "bad_request"), ("/world/run", "bad_request"),
    ("/world/search-result", "bad_request"), ("/browser/result", "bad_request"), ("/memory/result", "bad_request"),
    ("/notes/result", "bad_request"), ("/notes/config", "bad_request"), ("/chrome/result", "bad_request"), ("/board/result", "bad_request"), ("/connector/result", "bad_request"), ("/soul/think", "bad_request"),
    ("/meeting/transcribe", "bad_request"), ("/api/offer", "bad_offer"),
)


class GateTests(ServerCase):
    def test_every_route_needs_the_token(self) -> None:
        for path, _ in STRICT_JSON_ROUTES + (("/work/stop", ""), ("/tasks/command", ""), ("/beta/forget", "")):
            response = self.client.post(path, json={})
            self.assertEqual((response.status_code, response.json()["code"]), (401, "unauthorized"), path)
        self.assertEqual(self.client.get("/usage").status_code, 401)
        self.assertEqual(self.client.patch("/api/offer", json={}).status_code, 401)

    def test_a_token_of_another_length_is_refused_not_an_error(self) -> None:
        response = self.client.get("/beta/health", headers={"x-jarvis-voice-token": server.TOKEN + "x"})
        self.assertEqual(response.status_code, 401)

    def test_the_gemini_bridge_checks_its_own_ticket_instead_of_the_token(self) -> None:
        response = self.client.post(gemini_relay.PATH + "/v1/messages", json={})
        self.assertEqual(response.status_code, 401)
        self.assertNotEqual(response.json().get("code"), "unauthorized", "answered by the bridge, not by the token gate")

    def test_the_apps_own_origin_may_ask_and_a_website_may_not(self) -> None:
        ask = {"access-control-request-method": "POST", "access-control-request-headers": "x-jarvis-voice-token"}
        for origin in ("http://127.0.0.1:51234", "http://localhost:5173"):
            allowed = self.client.options("/beta/config", headers={"origin": origin, **ask})
            self.assertEqual(allowed.status_code, 200, origin)
            self.assertEqual(allowed.headers.get("access-control-allow-origin"), origin)
        for origin in ("https://evil.example", "http://127.0.0.1.evil.example", "http://localhost.evil.example:5173"):
            refused = self.client.options("/beta/config", headers={"origin": origin, **ask})
            self.assertEqual(refused.status_code, 400, origin)
            self.assertNotIn("access-control-allow-origin", refused.headers)

    def test_unreadable_json_is_a_400_with_a_code_on_every_route(self) -> None:
        for path, code in STRICT_JSON_ROUTES:
            with self.subTest(path=path):
                self.refused(self.post(path, content=BAD_JSON), 400, code)

    def test_a_negative_content_length_is_refused(self) -> None:
        # Sent straight to the ASGI app: an HTTP client would not send such a header.
        sent: list[dict] = []

        async def receive() -> dict:
            return {"type": "http.request", "body": b"{}", "more_body": False}

        async def send(message: dict) -> None:
            sent.append(message)

        scope = {
            "type": "http", "method": "POST", "path": "/beta/mouse", "raw_path": b"/beta/mouse", "query_string": b"",
            "headers": [(b"content-length", b"-5"), (b"x-jarvis-voice-token", server.TOKEN.encode())],
        }
        for value in (b"-5", b"lots"):
            sent.clear()
            scope["headers"][0] = (b"content-length", value)
            asyncio.run(server.BodySizeLimit(server.app)(scope, receive, send))
            self.assertEqual(sent[0]["status"], 413, value)

    def test_the_size_cap_leaves_non_http_traffic_alone(self) -> None:
        seen: list[str] = []

        async def inner(scope, receive, send) -> None:
            seen.append(scope["type"])

        asyncio.run(server.BodySizeLimit(inner)({"type": "lifespan"}, None, None))
        self.assertEqual(seen, ["lifespan"])


class StartStopTests(ServerCase):
    def test_start_up_tells_the_app_it_is_ready(self) -> None:
        ready = [event for event in self.emitted if event["event"] == "ready"]
        self.assertEqual(len(ready), 1)
        self.assertEqual((ready[0]["port"], ready[0]["version"]), (server.PORT, server.__version__))
        self.assertTrue(ready[0]["pipecat"])
        self.assertTrue(model_catalog._enabled, "live model lists are on once the engine runs")

    def test_shut_down_ends_sessions_and_closes_work_desks(self) -> None:
        self.assertEqual(self.post("/work/task", {"desk": "cov2-srv", "task": "t1", "text": "open notepad", "config": app_config()}).status_code, 200)
        running = self.session()
        starting = self.session(worker=False, connection=Connection())
        brain = FakeBrain.made[-1]
        self.running.close()  # the app closes the engine
        self.assertEqual(len(running.worker.cancelled), 1)
        self.assertTrue(starting.ended)
        self.assertEqual(starting.connection.disconnected, 1)
        self.assertTrue(brain.closed)
        done = [event for event in self.emitted if event["event"] == "work" and event.get("kind") == "done"]
        self.assertEqual([(event["task"], event["status"]) for event in done], [("t1", "stopped")])


class BrokenTaskStoreTests(ServerCase):
    def more_patches(self) -> tuple:
        def broken():
            raise OSError("the task folder cannot be read")

        return (mock.patch.object(task_runner, "get_runner", broken),)

    def test_the_engine_still_starts_when_the_task_check_fails(self) -> None:
        self.assertEqual([event["event"] for event in self.emitted if event["event"] == "ready"], ["ready"])
        self.assertEqual(self.get("/beta/health").status_code, 200)


class ConfigRouteTests(ServerCase):
    def test_health_follows_config_and_forget(self) -> None:
        health = self.get("/beta/health").json()
        self.assertEqual((health["ok"], health["configured"], health["sessions"]), (True, False, 0))
        self.assertEqual(health["version"], server.__version__)
        saved = self.post("/beta/config", app_config(timing={"since_click_ms": 40, "engine_wait_ms": "?", "gateway_ms": -1}))
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual((saved.json()["ok"], saved.json()["missing"]), (True, []))
        self.assertTrue(self.get("/beta/health").json()["configured"])
        self.assertEqual(self.post("/beta/forget").json(), {"ok": True})
        self.assertFalse(self.get("/beta/health").json()["configured"])

    def test_config_answer_never_carries_the_keys(self) -> None:
        saved = self.post("/beta/config", app_config())
        self.assertNotIn("SECRET", saved.text)
        self.assertEqual(saved.json()["config"]["brain"]["model"], "claude-haiku-5-5")

    def test_config_names_the_keys_that_are_missing(self) -> None:
        saved = self.post("/beta/config", app_config(keys={"gemini": "g-key"}))
        self.assertEqual(saved.json()["missing"], ["anthropic"])
        self.assertTrue(self.get("/beta/health").json()["configured"], "kept: the offer route refuses until the key comes")

    def test_a_wrong_config_is_refused_and_not_kept(self) -> None:
        self.refused(self.post("/beta/config", app_config(mode="telepathy")), 400, "bad_config")
        self.refused(self.post("/beta/config", ["not", "an", "object"]), 400, "bad_config")
        self.assertFalse(self.get("/beta/health").json()["configured"])

    def test_forget_and_hangup_end_the_running_session(self) -> None:
        self.post("/beta/config", app_config())
        state = self.session()
        self.assertEqual(self.post("/beta/hangup").json(), {"ok": True})
        self.assertEqual(len(state.worker.cancelled), 1)
        self.assertTrue(self.get("/beta/health").json()["configured"], "hanging up keeps the config")
        self.post("/beta/forget")
        self.assertEqual(len(state.worker.cancelled), 2)

    def test_status_lists_sessions_without_their_words(self) -> None:
        self.assertEqual(self.get("/beta/status").json(), {"ok": True, "configured": False, "sessions": [], "speed": speed.report()})
        state = self.session()
        state.turns = 3
        report = self.get("/beta/status").json()
        self.assertEqual(len(report["sessions"]), 1)
        self.assertEqual((report["sessions"][0]["id"], report["sessions"][0]["turns"]), (state.id, 3))
        self.assertNotIn("modules", report)
        self.assertEqual(self.get("/beta/health").json()["sessions"], 1)

    def test_status_lists_loaded_packages_only_for_the_runtime_audit(self) -> None:
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_AUDIT": "1"}):
            modules = self.get("/beta/status").json()["modules"]
        self.assertEqual(modules, sorted(set(modules)))
        self.assertIn("jarvis_voice", modules)
        self.assertFalse(any("." in name for name in modules))

    def test_models_without_a_key_or_with_an_unknown_provider(self) -> None:
        self.assertEqual(self.post("/beta/models", {"provider": "anthropic", "key": "  "}).json()["code"], "anthropic_key_missing")
        self.assertEqual(self.post("/beta/models", {"provider": "nope", "key": "k"}).json()["code"], "bad_provider")
        self.assertFalse(self.post("/beta/models", ["x"]).json()["ok"])


class SessionRouteTests(ServerCase):
    def test_tool_result_goes_to_the_session_that_waits_for_it(self) -> None:
        class Bridge:
            def __init__(self) -> None:
                self.got: list = []

            def resolve(self, call_id, payload) -> bool:
                self.got.append((call_id, payload))
                return call_id == "call-7"

        self.assertEqual(self.post("/beta/tool-result", {"id": "call-7"}).json(), {"ok": True, "delivered": False})
        bridge = Bridge()
        self.session(bridge=bridge)
        body = {"id": "call-7", "ok": True, "text": "done"}
        self.assertEqual(self.post("/beta/tool-result", body).json(), {"ok": True, "delivered": True})
        self.assertEqual(bridge.got, [("call-7", body)])
        self.assertEqual(self.post("/beta/tool-result", {"id": "late"}).json(), {"ok": True, "delivered": False})

    def test_tool_result_and_approve_need_a_text_id(self) -> None:
        for path in ("/beta/tool-result", "/beta/approve"):
            for body in ({}, {"id": 7}, ["id"], "id"):
                self.refused(self.post(path, body), 400, "bad_request")

    def test_only_a_literal_true_approves(self) -> None:
        class Approvals:
            def __init__(self) -> None:
                self.answers: list = []

            def resolve(self, ask_id, approved) -> bool:
                self.answers.append((ask_id, approved))
                return True

        fake = Approvals()
        with mock.patch.object(server.approval, "APPROVALS", fake):
            for value in (True, "true", 1, None, False):
                self.assertEqual(self.post("/beta/approve", {"id": "q1", "approved": value}).json(), {"ok": True, "delivered": True})
        self.assertEqual(fake.answers, [("q1", True), ("q1", False), ("q1", False), ("q1", False), ("q1", False)])

    def test_an_answer_to_no_question_is_not_delivered(self) -> None:
        self.assertEqual(self.post("/beta/approve", {"id": "nobody-asked", "approved": True}).json(), {"ok": True, "delivered": False})

    def test_mouse_flag_follows_the_app(self) -> None:
        self.assertEqual(self.post("/beta/mouse", {"busy": True}).json(), {"ok": True, "busy": True})
        self.assertTrue(hands.mouse_taken())
        self.assertEqual(self.post("/beta/mouse", {"busy": 0}).json(), {"ok": True, "busy": False})
        self.assertFalse(hands.mouse_taken())
        self.post("/beta/mouse", {"busy": True})
        self.assertEqual(self.post("/beta/mouse", ["busy"]).json()["busy"], False)
        self.assertFalse(hands.mouse_taken())

    def test_cue_needs_text_and_a_conversation(self) -> None:
        for body in ({}, {"text": "   "}, ["text"]):
            self.refused(self.post("/beta/cue", body), 400, "bad_request")
        self.assertEqual(self.post("/beta/cue", {"text": "say hello"}).json(), {"ok": True, "delivered": False})

    def test_cue_starts_a_reply_in_the_running_conversation_and_is_cut_to_the_limit(self) -> None:
        state = self.session()
        text = "[JARVIS_AWARENESS] " + "w" * (server.MAX_CUE_CHARS * 2)
        self.assertEqual(self.post("/beta/cue", {"text": f"  {text}  "}).json(), {"ok": True, "delivered": True})
        self.assertEqual(len(state.worker.frames), 1)
        frame = state.worker.frames[0]
        self.assertIsInstance(frame, LLMMessagesAppendFrame)
        self.assertTrue(frame.run_llm)
        self.assertEqual(frame.messages, [{"role": "user", "content": text[: server.MAX_CUE_CHARS]}])

    def test_interrupt_stops_running_work_only(self) -> None:
        class Brain:
            working = False
            interrupts = 0

            async def interrupt(self) -> None:
                self.interrupts += 1

        class Llm:
            def __init__(self) -> None:
                self.brain = Brain()

        self.assertEqual(self.post("/beta/interrupt").json(), {"ok": True, "stopped": False})
        llm = Llm()
        self.session(llm=llm)
        self.assertEqual(self.post("/beta/interrupt").json(), {"ok": True, "stopped": False})
        llm.brain.working = True
        self.assertEqual(self.post("/beta/interrupt").json(), {"ok": True, "stopped": True})
        self.assertEqual(llm.brain.interrupts, 1)

    def test_compact_reports_whether_it_started(self) -> None:
        class Brain:
            async def compact_now(self) -> bool:
                return True

        class Llm:
            brain = Brain()

        self.assertEqual(self.post("/beta/compact").json(), {"ok": True, "started": False})
        self.session(llm=Llm())
        self.assertEqual(self.post("/beta/compact").json(), {"ok": True, "started": True})

    def test_interpreter_switch(self) -> None:
        class Mode:
            def __init__(self) -> None:
                self.active = False
                self.calls: list = []

            async def turn_on(self) -> dict:
                self.active = True
                self.calls.append("on")
                return {"ok": True, "on": True}

            async def turn_off(self, why: str) -> dict:
                self.active = False
                self.calls.append(("off", why))
                return {"ok": True, "on": False}

        class Gate:
            def __init__(self) -> None:
                self.mode = Mode()

        for body in ({}, {"on": "yes"}, {"on": 1}, [True]):
            self.refused(self.post("/beta/interpreter", body), 400, "bad_request")
        self.assertEqual(self.post("/beta/interpreter", {"on": True}).json(), {"ok": False, "on": False, "code": "no_session"})
        self.assertEqual(self.post("/beta/interpreter", {"on": False}).json(), {"ok": True, "on": False})
        gate = Gate()
        self.session(interpreter=gate)
        self.assertEqual(self.post("/beta/interpreter", {"on": True}).json(), {"ok": True, "on": True})
        # Stop (and the app's lock) switches a live interpreter off too.
        self.assertEqual(self.post("/beta/interrupt").json(), {"ok": True, "stopped": True})
        self.assertEqual(self.post("/beta/interpreter", {"on": False}).json(), {"ok": True, "on": False})
        self.assertEqual(gate.mode.calls, ["on", ("off", "stopped"), ("off", "user")])

    def test_interpreter_is_refused_in_a_push_to_talk_conversation(self) -> None:
        class Gate:
            mode = None

        self.session(ptt=True, interpreter=Gate())
        self.assertEqual(self.post("/beta/interpreter", {"on": True}).json(), {"ok": False, "on": False, "code": "ptt"})


class PushToTalkRouteTests(ServerCase):
    def test_what_the_route_refuses(self) -> None:
        self.refused(self.post("/beta/turn", ["start"]), 400, "bad_request")
        for state in (None, "", "pause", "START"):
            self.refused(self.post("/beta/turn", {"state": state}), 400, "bad_request")
        self.refused(self.post("/beta/turn", {"state": "start", "audio": {"pcm": 1}}), 413, "audio_too_large")
        self.refused(self.post("/beta/turn", {"state": "start", "audio": "A" * (server._MAX_TURN_AUDIO_B64 + 4)}), 413, "audio_too_large")
        self.refused(self.post("/beta/turn", {"state": "start", "audio": "not base64 !!"}), 400, "bad_audio")
        for rate in (8000, 44100, "16000", 16000.0, None, True):
            self.refused(self.post("/beta/turn", {"state": "start", "rate": rate}), 400, "bad_rate")

    def test_no_conversation_means_not_delivered(self) -> None:
        self.assertEqual(self.post("/beta/turn", {"state": "start"}).json(), {"ok": True, "delivered": False})

    def test_press_with_early_audio_then_release(self) -> None:
        state = self.session(ptt=True)
        pcm = b"\x01\x02" * 16000  # one second at 16 kHz, spoken before the connection was up
        pressed = self.post("/beta/turn", {"state": "start", "audio": base64.b64encode(pcm).decode(), "rate": 16000})
        self.assertEqual(pressed.json(), {"ok": True, "delivered": True})
        frames = state.worker.frames
        self.assertIsInstance(frames[0], ProposedUserStartedSpeakingFrame)
        audio = frames[1:]
        self.assertTrue(all(isinstance(frame, InputAudioRawFrame) and frame.sample_rate == 16000 for frame in audio))
        self.assertEqual(b"".join(frame.audio for frame in audio), pcm)
        self.assertEqual(len(audio), 50)  # 20 ms pieces, like the microphone's
        state.worker.frames.clear()
        released = self.post("/beta/turn", {"state": "end", "audio": base64.b64encode(pcm).decode()})
        self.assertEqual(released.json(), {"ok": True, "delivered": True})
        self.assertEqual([type(frame) for frame in state.worker.frames], [ProposedUserStoppedSpeakingFrame], "audio on release is ignored")

    def test_other_sample_rates_keep_their_rate(self) -> None:
        state = self.session(ptt=True)
        self.post("/beta/turn", {"state": "start", "audio": base64.b64encode(b"\x00\x00" * 4800).decode(), "rate": 48000})
        audio = [frame for frame in state.worker.frames if isinstance(frame, InputAudioRawFrame)]
        self.assertEqual({frame.sample_rate for frame in audio}, {48000})
        self.assertEqual(sum(len(frame.audio) for frame in audio), 9600)

    def test_in_an_open_mic_conversation_the_turn_signals_are_not_used(self) -> None:
        state = self.session(ptt=False)
        self.assertEqual(self.post("/beta/turn", {"state": "start"}).json(), {"ok": True, "delivered": False})
        self.assertEqual(self.post("/beta/turn", {"state": "end"}).json(), {"ok": True, "delivered": False})
        self.assertEqual(state.worker.frames, [])
        # Early audio is still played in: the first words must not be lost.
        with_audio = self.post("/beta/turn", {"state": "start", "audio": base64.b64encode(b"\x00\x00" * 320).decode()})
        self.assertEqual(with_audio.json(), {"ok": True, "delivered": True})
        self.assertTrue(all(isinstance(frame, InputAudioRawFrame) for frame in state.worker.frames))

    def test_a_session_still_being_built_gets_nothing(self) -> None:
        self.session(ptt=True, worker=False)
        self.assertEqual(self.post("/beta/turn", {"state": "start"}).json(), {"ok": True, "delivered": False})


class WorkRouteTests(ServerCase):
    DESK = "cov2-http"

    def test_the_same_turn_id_runs_once(self) -> None:
        # Plan F9: a resend after a lost answer, even after an engine restart, starts nothing new.
        from jarvis_voice import receipts
        self.addCleanup(receipts.close)
        first = self.task(turn_id="task-f9-0001").json()
        self.assertEqual(first, {"ok": True, "task": "t1", "joined": False})
        self.assertEqual(len(FakeBrain.made[-1].said), 1)
        receipts.close()
        again = self.task(turn_id="task-f9-0001").json()
        self.assertEqual(again, {**first, "repeat": True})
        self.assertEqual(len(FakeBrain.made[-1].said), 1, "the brain was not given the task twice")
        self.assertEqual(self.task("open notepad", task="t2").json().get("repeat"), None, "no id: as before")


    def task(self, text: str = "open notepad", **over):
        return self.post("/work/task", {"desk": self.DESK, "task": "t1", "text": text, "config": app_config(), **over})

    def test_a_task_runs_and_can_be_seen_stopped_and_closed(self) -> None:
        idle = self.post("/work/status", {"desk": self.DESK}).json()
        self.assertEqual((idle["ok"], idle["desk"], idle["open"], idle["busy"]), (True, self.DESK, False, False))
        self.assertEqual(self.post("/work/stop", {"desk": self.DESK}).json(), {"ok": True, "stopped": False})
        accepted = self.task()
        self.assertEqual((accepted.status_code, accepted.json()), (200, {"ok": True, "task": "t1", "joined": False}))
        status = self.post("/work/status", {"desk": self.DESK}).json()
        self.assertEqual((status["open"], status["busy"], status["task"]), (True, True, "t1"))
        brain = FakeBrain.made[-1]
        self.assertEqual(brain.said, ["open notepad"])
        self.assertEqual(self.task("open notepad", task="t2").json(), {"ok": True, "task": "t1", "joined": True, "duplicate": True})
        self.assertEqual(self.post("/work/stop", {"desk": self.DESK}).json(), {"ok": True, "stopped": True})
        self.assertEqual(brain.interrupts, 1)
        self.assertEqual(self.post("/work/close", {"desk": self.DESK}).json(), {"ok": True, "closed": True})
        self.assertTrue(brain.closed)
        self.assertEqual(self.post("/work/close", {"desk": self.DESK}).json(), {"ok": True, "closed": False})

    def test_a_bad_request_is_a_400_with_its_code(self) -> None:
        self.refused(self.post("/work/task", {"desk": "two words", "text": "x", "config": app_config()}), 400, "bad_request")
        self.refused(self.post("/work/task", {"desk": self.DESK, "text": "", "config": app_config()}), 400, "bad_request")
        self.refused(self.post("/work/task", {"desk": self.DESK, "text": "x"}), 400, "bad_config")
        self.refused(self.post("/work/task", ["x"]), 400, "bad_request")
        for path in ("/work/stop", "/work/close", "/work/status"):
            for body in ({}, {"desk": "../x"}, ["desk"]):
                self.refused(self.post(path, body), 400, "bad_request")
            self.refused(self.post(path, content=BAD_JSON), 400, "bad_request")

    def test_work_that_cannot_run_is_a_409_with_the_reason(self) -> None:
        self.refused(self.task(config=app_config(keys={})), 409, "anthropic_key_missing")
        self.assertEqual(FakeBrain.made, [])

    def test_a_task_the_user_just_stopped_is_a_409(self) -> None:
        self.task("open the calculator")
        self.post("/work/stop", {"desk": self.DESK})
        brain = FakeBrain.made[-1]
        brain.working = False
        self.client.portal.call(brain.listener, "turn_end", {"aborted": True})  # the brain reports its turn ended
        self.refused(self.task("open the calculator", task="t2"), 409, "stopped_by_user")
        self.assertEqual(self.task("open the calculator", task="t3", intent="resume").status_code, 200)


class CollaboratorAnswerTests(ServerCase):
    """Routes that hand the body to one function and map its answer to a status."""

    RUNS = (
        ("/visual/run", "visual", "run", "visual_unavailable"),
        ("/visual/warm", "visual", "warm", "visual_unavailable"),
        ("/world/run", "world", "run", "world_unavailable"),
        ("/soul/think", "soul", "think", "soul_unavailable"),
        ("/meeting/transcribe", "meeting", "transcribe", "meeting_unavailable"),
    )

    def answer_with(self, module_name: str, function: str, outcome):
        module = meeting if module_name == "meeting" else getattr(server, module_name)
        seen: list = []

        async def fake(body):
            seen.append(body)
            if isinstance(outcome, Exception):
                raise outcome
            return outcome

        patch = mock.patch.object(module, function, fake)
        patch.start()
        self.addCleanup(patch.stop)
        return seen

    def test_an_accepted_run_is_passed_through_with_the_body_it_was_given(self) -> None:
        for path, module, function, _ in self.RUNS:
            with self.subTest(path=path):
                seen = self.answer_with(module, function, {"ok": True, "run": "r1", "extra": 5})
                response = self.post(path, {"run": "r1", "prompt": "draw"})
                self.assertEqual((response.status_code, response.json()), (200, {"ok": True, "run": "r1", "extra": 5}))
                self.assertEqual(seen, [{"run": "r1", "prompt": "draw"}])

    def test_a_refused_run_is_a_409_with_its_code(self) -> None:
        for path, module, function, fallback in self.RUNS:
            with self.subTest(path=path):
                self.answer_with(module, function, {"ok": False, "code": "busy"})
                self.refused(self.post(path, {"run": "r1"}), 409, "busy")
                self.answer_with(module, function, {"ok": False})
                self.refused(self.post(path, {"run": "r1"}), 409, fallback)

    def test_a_config_error_is_a_400_with_its_code(self) -> None:
        for path, module, function, _ in self.RUNS:
            with self.subTest(path=path):
                self.answer_with(module, function, ConfigError("gemini_key_missing", "no key"))
                self.refused(self.post(path, {"run": "r1"}), 400, "gemini_key_missing")

    def test_the_real_entry_points_refuse_an_empty_request(self) -> None:
        for path, _, _, _ in self.RUNS:
            self.assertEqual(self.post(path, {}).status_code, 400, path)
            self.refused(self.post(path, ["x"]), 400, "bad_request")
        self.refused(self.post("/world/search-result", {}), 400, "bad_request")

    def test_stop_routes_take_a_run_name(self) -> None:
        for path in ("/visual/stop", "/world/stop", "/soul/stop"):
            with self.subTest(path=path):
                self.assertEqual(self.post(path, {"run": "no-such-run"}).json(), {"ok": True, "stopped": False})
                for body in ({}, {"run": ["x"]}, ["run"]):
                    self.refused(self.post(path, body), 400, "bad_request")
                self.refused(self.post(path, content=BAD_JSON), 400, "bad_request")

    def test_results_for_calls_nobody_waits_for_are_not_delivered(self) -> None:
        for path in ("/browser/result", "/memory/result", "/notes/result", "/chrome/result", "/board/result", "/connector/result"):
            with self.subTest(path=path):
                self.assertEqual(self.post(path, {"id": "nobody", "result": {"ok": True}}).json(), {"ok": True, "delivered": False})
                self.refused(self.post(path, ["id"]), 400, "bad_request")

    def test_the_notes_setting_pushed_while_a_conversation_runs(self) -> None:
        import tempfile

        from jarvis_voice import notes

        self.addCleanup(notes.reset)
        folder = tempfile.mkdtemp(prefix="notes-push-")
        self.addCleanup(os.rmdir, folder)
        body = {"notes": {"enabled": True, "folder": folder, "readOnly": ["_raw"], "writeFolder": "_jarvis"}, "owner": {"voice": True, "typed": False}}
        self.assertEqual(self.post("/notes/config", body).json(), {"ok": True, "on": True})
        self.assertEqual(notes.owner_refusal("typed"), notes.OWNER_ONLY)
        self.assertEqual(self.post("/notes/config", {"notes": None}).json(), {"ok": True, "on": False})
        self.assertFalse(notes.active())
        self.assertEqual(self.post("/notes/config", {"notes": {"enabled": "yes", "folder": folder}}).json(), {"ok": True, "on": False})
        self.refused(self.post("/notes/config", ["notes"]), 400, "bad_request")

    def test_a_result_wakes_the_call_that_waits_for_it(self) -> None:
        from jarvis_voice import app_memory, boards, browser, chrome, connectors, notes

        async def wait_for(module, call_id: str):
            future = asyncio.get_running_loop().create_future()
            module._pending[call_id] = future  # a tool call that is waiting for the app
            return future

        async def result_of(future):
            return await asyncio.wait_for(future, 2)

        for path, module in (
            ("/browser/result", browser), ("/memory/result", app_memory), ("/notes/result", notes), ("/chrome/result", chrome),
            ("/connector/result", connectors), ("/board/result", boards),
        ):
            with self.subTest(path=path):
                future = self.client.portal.call(wait_for, module, "call-1")
                self.addCleanup(module._pending.pop, "call-1", None)
                answer = {"ok": True, "text": "page read"}
                self.assertEqual(self.post(path, {"id": "call-1", "result": answer}).json(), {"ok": True, "delivered": True})
                self.assertEqual(self.client.portal.call(result_of, future), answer)
                self.assertEqual(self.post(path, {"id": "call-1", "result": answer}).json()["delivered"], False, "only once")


class UsageAndTasksTests(ServerCase):
    def test_usage_totals_come_from_the_usage_log_and_days_are_kept_in_range(self) -> None:
        usage.record("anthropic", "claude-haiku-5-5", input_tokens=100, output_tokens=20)
        report = self.get("/usage?days=7").json()
        self.assertTrue(report["ok"])
        self.assertEqual((report["usage"]["days"], report["usage"]["calls"], report["usage"]["input_tokens"]), (7.0, 1, 100))
        self.assertIn("anthropic", report["usage"]["by_provider"])
        self.assertIsInstance(report["health"], dict)
        self.assertEqual(self.get("/usage?days=0").json()["usage"]["days"], 1.0)
        self.assertEqual(self.get("/usage?days=-3").json()["usage"]["days"], 1.0)
        self.assertEqual(self.get("/usage?days=100000").json()["usage"]["days"], 366.0)
        self.assertEqual(self.get("/usage").json()["usage"]["days"], 30.0)

    def test_usage_also_counts_retries_after_a_failed_turn(self) -> None:
        from jarvis_voice import retry_effort

        retry_effort.record(("tool_error",), acted=False, skipped="off")
        report = self.get("/usage?days=7").json()
        self.assertEqual((report["retry_effort"]["attempts"], report["retry_effort"]["by_reason"]), (1, {"tool_error": 1}))

    def test_task_panel_commands(self) -> None:
        self.assertEqual(self.post("/tasks/command", {"action": "list"}).json(), {"ok": True, "tasks": []})
        self.assertFalse(self.post("/tasks/command", {"action": "explode"}).json()["ok"])
        self.assertFalse(self.post("/tasks/command", {"action": "get", "id": "../../x"}).json()["ok"])
        unreadable = self.post("/tasks/command", content=BAD_JSON)
        self.assertEqual((unreadable.status_code, unreadable.json()["ok"]), (200, False))


class Handler:
    """Pipecat's WebRTC request handler: here only what it was asked."""

    def __init__(self) -> None:
        self.requests: list = []
        self.patches: list = []
        self.connection = None

    async def handle_web_request(self, request, webrtc_connection_callback):
        self.requests.append(request)
        if self.connection is not None:
            await webrtc_connection_callback(self.connection)
        return {"pc_id": "pc-1", "sdp": "answer-sdp", "type": "answer"}

    async def handle_patch_request(self, patch) -> None:
        self.patches.append(patch)

    async def close(self) -> None:
        return None


class OfferTests(ServerCase):
    OFFER = {"sdp": "v=0", "type": "offer"}

    def setUp(self) -> None:
        super().setUp()
        self.handler = Handler()
        self.sessions_run: list = []

        async def run_session(connection) -> None:
            self.sessions_run.append(connection)

        for patch in (mock.patch.object(server, "handler", self.handler), mock.patch.object(pipeline, "run_session", run_session)):
            patch.start()
            self.addCleanup(patch.stop)

    def test_an_offer_that_is_not_an_offer(self) -> None:
        for body in ({}, {"sdp": "v=0"}, {"type": "offer"}):
            self.refused(self.post("/api/offer", body), 400, "bad_offer")
        self.assertEqual(self.handler.requests, [])

    def test_no_session_before_the_app_sent_its_config(self) -> None:
        self.refused(self.post("/api/offer", self.OFFER), 409, "no_config")
        self.assertEqual(self.handler.requests, [])

    def test_no_session_while_a_key_is_missing_and_the_answer_names_it(self) -> None:
        self.post("/beta/config", app_config(keys={"anthropic": "a-key"}))
        body = self.refused(self.post("/api/offer", self.OFFER), 409, "key_missing")
        self.assertEqual(body["missing"], ["gemini"])
        self.assertEqual(self.handler.requests, [])

    def test_a_new_offer_ends_the_old_session_and_starts_one_for_the_new_connection(self) -> None:
        self.post("/beta/config", app_config())
        old = self.session()
        self.handler.connection = connection = Connection()
        response = self.post("/api/offer", self.OFFER)
        self.assertEqual((response.status_code, response.json()), (200, {"pc_id": "pc-1", "sdp": "answer-sdp", "type": "answer"}))
        self.assertEqual(len(old.worker.cancelled), 1)
        self.assertEqual((self.handler.requests[0].sdp, self.handler.requests[0].pc_id), ("v=0", None))
        self.assertEqual(self.sessions_run, [connection])

    def test_renegotiating_a_live_connection_keeps_its_session(self) -> None:
        live = self.session()
        response = self.post("/api/offer", {**self.OFFER, "pc_id": "pc-1"})  # no config needed: nothing new starts
        self.assertEqual(response.status_code, 200)
        self.assertEqual(live.worker.cancelled, [])
        self.assertEqual(self.handler.requests[0].pc_id, "pc-1")
        self.assertEqual(self.sessions_run, [])

    def test_ice_candidates_are_handed_to_the_connection(self) -> None:
        candidate = {"candidate": "candidate:1 1 UDP 1 192.0.2.1 5000 typ host", "sdp_mid": "0", "sdp_mline_index": 0}
        response = self.client.patch("/api/offer", json={"pc_id": "pc-1", "candidates": [candidate]}, headers=self.headers)
        self.assertEqual((response.status_code, response.json()), (200, {"status": "success"}))
        patch = self.handler.patches[0]
        self.assertEqual((patch.pc_id, len(patch.candidates), patch.candidates[0].sdp_mid), ("pc-1", 1, "0"))
        self.client.patch("/api/offer", json={"pc_id": "pc-1"}, headers=self.headers)
        self.assertEqual(self.handler.patches[1].candidates, [])

    def test_unreadable_ice_candidates(self) -> None:
        for body in ({}, {"candidates": []}, {"pc_id": "pc-1", "candidates": [{"candidate": "x"}]}, {"pc_id": "pc-1", "candidates": ["x"]}):
            response = self.client.patch("/api/offer", json=body, headers=self.headers)
            self.refused(response, 400, "bad_candidates")
        self.refused(self.client.patch("/api/offer", content=BAD_JSON, headers=self.headers), 400, "bad_candidates")
        self.assertEqual(self.handler.patches, [])


# ── The app's process: the engine must not outlive it ────────────────────────


class Exited(Exception):
    def __init__(self, status: int) -> None:
        super().__init__(status)
        self.status = status


@unittest.skipIf(server is None, f"server.py could not be imported: {SERVER_ERROR}")
class ParentWatchTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        real_sleep = asyncio.sleep

        async def quick(_secs: float, *args, **kwargs) -> None:
            await real_sleep(0)

        def leave(status: int) -> None:
            raise Exited(status)

        for patch in (mock.patch.object(asyncio, "sleep", quick), mock.patch.object(os, "_exit", leave)):
            patch.start()
            self.addCleanup(patch.stop)
        os.environ.pop("JARVIS_VOICE_PARENT_PID", None)
        self.addCleanup(os.environ.pop, "JARVIS_VOICE_PARENT_PID", None)

    def child(self) -> subprocess.Popen:
        """A process that lives until its stdin closes (stands in for the app)."""
        process = subprocess.Popen([sys.executable, "-c", "import sys; sys.stdin.read()"], stdin=subprocess.PIPE)
        self.addCleanup(process.wait)
        self.addCleanup(process.stdin.close)
        os.environ["JARVIS_VOICE_PARENT_PID"] = str(process.pid)
        return process

    def close_handle(self, parent) -> None:
        if parent and parent[0] == "handle" and parent[1]:
            import ctypes

            ctypes.windll.kernel32.CloseHandle(parent[1])

    def test_no_parent_given_means_nothing_to_watch(self) -> None:
        for value in (None, "", "0"):
            if value is not None:
                os.environ["JARVIS_VOICE_PARENT_PID"] = value
            self.assertIsNone(server._open_parent())
        self.assertTrue(server._parent_alive(None))

    def test_parent_is_alive_until_it_exits(self) -> None:
        process = self.child()
        parent = server._open_parent()
        self.addCleanup(self.close_handle, parent)
        self.assertTrue(server._parent_alive(parent))
        process.stdin.close()
        process.wait(timeout=20)
        self.assertFalse(server._parent_alive(parent))

    def test_a_parent_that_could_not_be_opened_counts_as_gone(self) -> None:
        self.assertFalse(server._parent_alive(("handle", None)))
        self.assertFalse(server._parent_alive(("pid", None)))

    async def test_engine_exits_when_the_app_is_gone(self) -> None:
        process = self.child()
        process.stdin.close()
        process.wait(timeout=20)
        with self.assertRaises(Exited) as left:
            await asyncio.wait_for(server._watch_parent(), 20)
        self.assertEqual(left.exception.status, 0)

    async def test_engine_stays_while_the_app_runs(self) -> None:
        self.child()
        watcher = asyncio.create_task(server._watch_parent())
        for _ in range(20):
            await asyncio.sleep(0)
        self.assertFalse(watcher.done())
        watcher.cancel()
        await asyncio.gather(watcher, return_exceptions=True)

    async def test_without_a_parent_the_watcher_ends_at_once(self) -> None:
        self.assertIsNone(await asyncio.wait_for(server._watch_parent(), 5))


if __name__ == "__main__":
    unittest.main()

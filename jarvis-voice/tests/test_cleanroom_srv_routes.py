"""Clean-room group "server" (docs/cleanroom/server.md): every HTTP route's request checks and answer shapes.

Collaborators (pipeline, work, visual, world, soul, meeting, the result inboxes, People, speaker) are faked
at the one entry function each route calls; only the route's own mapping is checked here.
"""

from __future__ import annotations

import base64
import unittest
from unittest import mock

from tests.test_cleanroom_srv_gate import SrvCase, app_config, server

if server is not None:
    from jarvis_voice import (
        approval, app_memory, boards, browser, chrome, connectors, hands, identity_gate, identity_speaker, live_eye,
        meeting, notes, pipeline, providers, self_state, soul, speaker, stop_all, visual, walkthrough, work,
        workspaces, world,
    )
    from jarvis_voice.config import ConfigError
    from jarvis_voice.tasks import tools as task_tools

BAD_JSON = b"{not json"


def returns(value):
    async def fake(*args, **kwargs):
        fake.calls.append((args, kwargs))
        return value

    fake.calls = []
    return fake


def raises(error):
    async def fake(*args, **kwargs):
        raise error

    return fake


class HealthStatusConfigTests(SrvCase):
    def test_health_shape_follows_config_and_forget(self) -> None:
        body = self.get("/beta/health").json()
        self.assertEqual(set(body), {"ok", "version", "pipecat", "configured", "sessions"})
        self.assertEqual((body["ok"], body["configured"], body["sessions"]), (True, False, 0))
        self.assertEqual(body["version"], server.__version__)
        self.assertTrue(self.post("/beta/config", app_config()).json()["ok"])
        self.assertTrue(self.get("/beta/health").json()["configured"])
        self.assertEqual(self.post("/beta/forget").json(), {"ok": True})
        self.assertFalse(self.get("/beta/health").json()["configured"])

    def test_status_shape_and_runtime_audit(self) -> None:
        body = self.get("/beta/status").json()
        self.assertEqual((body["ok"], body["configured"], body["sessions"]), (True, False, []))
        self.assertIn("speed", body)
        self.assertNotIn("modules", body)
        with mock.patch.dict("os.environ", {"JARVIS_VOICE_AUDIT": "1"}):
            modules = self.get("/beta/status").json()["modules"]
        self.assertEqual(modules, sorted(set(modules)))
        self.assertIn("server", modules)
        self.assertTrue(all("." not in name for name in modules))

    def test_config_answer_lists_missing_keys_and_never_the_keys(self) -> None:
        response = self.post("/beta/config", app_config(keys={"anthropic": "a-key-" + "only"}))
        body = response.json()
        self.assertEqual((response.status_code, body["ok"]), (200, True))
        self.assertEqual(body["missing"], ["gemini"])
        self.assertIn("config", body)
        self.assertNotIn("a-key-only", response.text)

    def test_config_errors_are_400_with_their_code_and_unreadable_json_is_bad_config(self) -> None:
        self.refused(self.post("/beta/config", content=BAD_JSON), 400, "bad_config")
        bad = self.post("/beta/config", app_config(mode="nonsense"))
        self.assertEqual(bad.status_code, 400)
        self.assertIs(bad.json()["ok"], False)
        self.assertFalse(self.get("/beta/health").json()["configured"])

    def test_config_timing_is_only_logged(self) -> None:
        response = self.post("/beta/config", {**app_config(), "timing": {"since_click_ms": 12, "engine_wait_ms": -4}})
        self.assertTrue(response.json()["ok"])
        self.assertNotIn("timing", response.json()["config"])

    def test_models_passes_provider_key_and_url_through(self) -> None:
        fake = returns({"ok": True, "models": ["m1"]})
        with mock.patch.object(providers, "list_models", fake):
            body = self.post("/beta/models", {"provider": "gemini", "key": "  k-" + "1  ", "url": " http://x "}).json()
            self.post("/beta/models", ["not", "a", "dict"])
        self.assertEqual(body, {"ok": True, "models": ["m1"]})
        self.assertEqual(fake.calls[0][0], ("gemini", "k-1", "http://x"))
        self.assertEqual(fake.calls[1][0], ("", "", ""))
        self.refused(self.post("/beta/models", content=BAD_JSON), 400, "bad_request")

    def test_hangup_ends_sessions(self) -> None:
        fake = returns(None)
        with mock.patch.object(pipeline, "end_all_sessions", fake):
            self.assertEqual(self.post("/beta/hangup").json(), {"ok": True})
        self.assertEqual(len(fake.calls), 1)


class SessionRouteTests(SrvCase):
    def test_tool_result_needs_a_text_id_and_reports_delivery(self) -> None:
        for body in ({}, {"id": 4}, [1]):
            self.refused(self.post("/beta/tool-result", body), 400, "bad_request")
        seen = []
        with mock.patch.object(pipeline, "resolve_tool", lambda call_id, body: seen.append((call_id, body)) or True):
            self.assertEqual(self.post("/beta/tool-result", {"id": "t1", "result": "x"}).json(), {"ok": True, "delivered": True})
        self.assertEqual(seen, [("t1", {"id": "t1", "result": "x"})])

    def test_approve_counts_only_a_literal_true(self) -> None:
        answers = []

        class Fake:
            def resolve(self, call_id, approved):
                answers.append((call_id, approved))
                return False

        with mock.patch.object(approval, "APPROVALS", Fake()):
            for value in (True, "true", 1, None):
                self.assertEqual(self.post("/beta/approve", {"id": "q", "approved": value}).json(), {"ok": True, "delivered": False})
        self.assertEqual([a for _, a in answers], [True, False, False, False])
        self.refused(self.post("/beta/approve", {"approved": True}), 400, "bad_request")

    def test_input_age_says_when_the_hands_last_made_input(self) -> None:
        """R5: the app refuses an Approve made during or right after hands input."""
        with mock.patch.object(hands, "_input_at", None):
            self.assertEqual(self.get("/beta/input-age").json(), {"ok": True, "age_ms": None})
            hands.note_synthetic_input()
            first = self.get("/beta/input-age").json()
            self.assertIs(first["ok"], True)
            self.assertIsInstance(first["age_ms"], int)
            self.assertGreaterEqual(first["age_ms"], 0)
            self.assertLess(first["age_ms"], 60_000)
        with mock.patch.object(hands, "synthetic_input_age_ms", lambda: 4321):
            self.assertEqual(self.get("/beta/input-age").json(), {"ok": True, "age_ms": 4321})
        self.assertEqual(self.client.get("/beta/input-age").status_code, 401, "the engine token is needed")

    def test_cue_needs_text_and_is_cut_to_the_limit(self) -> None:
        self.assertEqual(server.MAX_CUE_CHARS, 4000)
        self.refused(self.post("/beta/cue", {"text": "   "}), 400, "bad_request")
        fake = returns(True)
        with mock.patch.object(pipeline, "awareness_cue", fake):
            body = self.post("/beta/cue", {"text": "  " + "c" * 5000}).json()
        self.assertEqual(body, {"ok": True, "delivered": True})
        self.assertEqual(fake.calls[0][0][0], "c" * 4000)

    def test_memory_note_is_cut_to_the_note_limit(self) -> None:
        self.refused(self.post("/beta/memory-note", {}), 400, "bad_request")
        seen = []
        with mock.patch.object(pipeline, "memory_note", lambda text: seen.append(text) or False):
            body = self.post("/beta/memory-note", {"text": "n" * (app_memory.MAX_NOTE_CHARS + 50)}).json()
        self.assertEqual(body, {"ok": True, "delivered": False})
        self.assertEqual(len(seen[0]), app_memory.MAX_NOTE_CHARS)

    def test_interrupt_compact_walkthrough(self) -> None:
        with mock.patch.object(pipeline, "interrupt_work", returns(True)):
            self.assertEqual(self.post("/beta/interrupt").json(), {"ok": True, "stopped": True})
        with mock.patch.object(pipeline, "compact_now", returns(False)):
            self.assertEqual(self.post("/beta/compact").json(), {"ok": True, "started": False})
        reasons = []
        with mock.patch.object(walkthrough, "stop_all_guides", lambda why: reasons.append(why) or 2):
            self.assertEqual(self.post("/beta/walkthrough-stop").json(), {"ok": True, "stopped": 2})
        self.assertEqual(reasons, ["esc"])

    def test_stop_all_never_refuses_for_the_body(self) -> None:
        fake = returns({"stopped": ["voice"]})
        with mock.patch.object(stop_all, "stop_all", fake):
            for kwargs in ({"content": BAD_JSON}, {"body": ["x"]}, {"body": {"reason": "hotkey"}}):
                body = kwargs.pop("body", None)
                response = self.post("/beta/stop-all", body, **kwargs)
                self.assertEqual(response.json(), {"ok": True, "stopped": ["voice"]})
        self.assertEqual([c[0][0] for c in fake.calls], [None, "", "hotkey"])

    def test_interpreter_and_live_need_a_boolean_on(self) -> None:
        for path in ("/beta/interpreter", "/beta/live"):
            for body in ({}, {"on": "yes"}, {"on": 1}):
                self.refused(self.post(path, body), 400, "bad_request")
        with mock.patch.object(pipeline, "set_interpreter", returns({"ok": True, "on": True})):
            self.assertEqual(self.post("/beta/interpreter", {"on": True}).json(), {"ok": True, "on": True})

    def test_live_maps_a_runtime_error_to_ok_false(self) -> None:
        with mock.patch.object(live_eye, "set_live", raises(RuntimeError("live_off"))):
            self.assertEqual(self.post("/beta/live", {"on": True}).json(), {"ok": False, "on": False, "code": "live_off"})
        with mock.patch.object(live_eye, "set_live", raises(RuntimeError(""))):
            self.assertEqual(self.post("/beta/live", {"on": True}).json()["code"], live_eye.NO_SCREEN)
        with mock.patch.object(live_eye, "set_live", returns({"ok": True, "on": False})):
            self.assertEqual(self.post("/beta/live", {"on": False}).json(), {"ok": True, "on": False})


class ReceiptCase(SrvCase):
    def setUp(self) -> None:
        super().setUp()
        from jarvis_voice import receipts

        self.addCleanup(receipts.close)  # its sqlite file lives in the test's temp folder


class PushToTalkTests(ReceiptCase):
    def test_request_checks(self) -> None:
        self.refused(self.post("/beta/turn", ["start"]), 400, "bad_request")
        self.refused(self.post("/beta/turn", {"state": "hold"}), 400, "bad_request")
        self.refused(self.post("/beta/turn", {"state": "start", "audio": "!!notbase64"}), 400, "bad_audio")
        self.refused(self.post("/beta/turn", {"state": "start", "audio": 5}), 413, "audio_too_large")
        self.refused(self.post("/beta/turn", {"state": "start", "audio": "A" * (server._MAX_TURN_AUDIO_B64 + 4)}), 413, "audio_too_large")
        for rate in (8000, "16000", 44100):
            self.refused(self.post("/beta/turn", {"state": "end", "rate": rate}), 400, "bad_rate")

    def test_audio_only_with_start_and_rate_passes(self) -> None:
        fake = returns(True)
        pcm = b"\x01\x02" * 8
        with mock.patch.object(pipeline, "manual_turn", fake):
            self.assertEqual(self.post("/beta/turn", {"state": "start", "audio": base64.b64encode(pcm).decode(), "rate": 48000}).json(),
                             {"ok": True, "delivered": True})
            self.post("/beta/turn", {"state": "end", "audio": base64.b64encode(pcm).decode()})
        self.assertEqual(fake.calls[0][0], ("start", pcm, 48000))
        self.assertEqual(fake.calls[1][0], ("end", b"", 16000))

    def test_the_same_turn_id_runs_once(self) -> None:
        fake = returns(True)
        with mock.patch.object(pipeline, "manual_turn", fake):
            first = self.post("/beta/turn", {"state": "end", "turn_id": "turn-abc-123"}).json()
            again = self.post("/beta/turn", {"state": "end", "turn_id": "turn-abc-123"}).json()
        self.assertEqual(first, {"ok": True, "delivered": True})
        self.assertEqual(again, {**first, "repeat": True})
        self.assertEqual(len(fake.calls), 1)


class WorkDeskTests(ReceiptCase):
    def test_task_mapping(self) -> None:
        with mock.patch.object(work, "submit", returns({"ok": True, "queued": False})):
            self.assertEqual(self.post("/work/task", {"task": "t"}).json(), {"ok": True, "queued": False})
        with mock.patch.object(work, "submit", returns({"ok": False, "code": "busy"})):
            self.refused(self.post("/work/task", {"task": "t"}), 409, "busy")
        with mock.patch.object(work, "submit", returns({"ok": False})):
            self.refused(self.post("/work/task", {"task": "t"}), 409, "work_unavailable")
        with mock.patch.object(work, "submit", raises(ConfigError("no_config", "set up first"))):
            body = self.refused(self.post("/work/task", {"task": "t"}), 400, "no_config")
        self.assertEqual(body["message"], "set up first")
        self.refused(self.post("/work/task", content=BAD_JSON), 400, "bad_request")

    def test_a_refused_task_releases_its_turn_id(self) -> None:
        with mock.patch.object(work, "submit", returns({"ok": False, "code": "busy"})):
            self.refused(self.post("/work/task", {"turn_id": "turn-w-1"}), 409, "busy")
        fake = returns({"ok": True})
        with mock.patch.object(work, "submit", fake):
            self.post("/work/task", {"turn_id": "turn-w-1"})
            self.post("/work/task", {"turn_id": "turn-w-1"})
        self.assertEqual(len(fake.calls), 1)

    def test_stop_and_status_take_a_desk(self) -> None:
        stop = returns(True)
        with mock.patch.object(work, "stop", stop), mock.patch.object(work, "status", lambda desk: {"desk": desk, "busy": False}):
            self.assertEqual(self.post("/work/stop", {"desk": "d1"}).json(), {"ok": True, "stopped": True})
            self.post("/work/stop", content=BAD_JSON)
            self.assertEqual(self.post("/work/status", {"desk": "d2"}).json(), {"ok": True, "desk": "d2", "busy": False})
        self.assertEqual([c[0][0] for c in stop.calls], ["d1", ""])
        with mock.patch.object(work, "stop", raises(ConfigError("bad_desk", "m"))):
            self.refused(self.post("/work/stop", {"desk": "?"}), 400, "bad_desk")


class LaneTests(SrvCase):
    LANES = (
        ("/visual/run", visual if server else None, "run", "visual_unavailable"),
        ("/visual/warm", visual if server else None, "warm", "visual_unavailable"),
        ("/world/run", world if server else None, "run", "world_unavailable"),
        ("/soul/think", soul if server else None, "think", "soul_unavailable"),
        ("/meeting/transcribe", meeting if server else None, "transcribe", "meeting_unavailable"),
    )

    def test_run_routes_map_ok_refusal_and_config_errors(self) -> None:
        for path, module, name, default in self.LANES:
            with self.subTest(path=path):
                with mock.patch.object(module, name, returns({"ok": True, "run": "r1"})):
                    self.assertEqual(self.post(path, {"x": 1}).json(), {"ok": True, "run": "r1"})
                with mock.patch.object(module, name, returns({"ok": False})):
                    self.refused(self.post(path, {}), 409, default)
                with mock.patch.object(module, name, returns({"ok": False, "code": "busy"})):
                    self.refused(self.post(path, {}), 409, "busy")
                with mock.patch.object(module, name, raises(ConfigError("no_config", "m"))):
                    self.refused(self.post(path, {}), 400, "no_config")
                self.refused(self.post(path, content=BAD_JSON), 400, "bad_request")

    def test_stop_routes_take_a_run_name_and_tolerate_bad_json(self) -> None:
        for path, module in (("/visual/stop", visual), ("/world/stop", world), ("/soul/stop", soul)):
            fake = returns(True)
            with mock.patch.object(module, "stop", fake):
                self.assertEqual(self.post(path, {"run": "r9"}).json(), {"ok": True, "stopped": True})
                self.post(path, content=BAD_JSON)
            self.assertEqual([c[0][0] for c in fake.calls], ["r9", None], path)

    def test_world_search_result(self) -> None:
        with mock.patch.object(world, "search_result", lambda body: True):
            self.assertEqual(self.post("/world/search-result", {"id": "s"}).json(), {"ok": True, "delivered": True})


class ResultInboxTests(SrvCase):
    def test_result_routes_deliver_and_turn_value_errors_into_400(self) -> None:
        for path, module in (("/browser/result", browser), ("/workspace/result", workspaces), ("/memory/result", app_memory),
                             ("/notes/result", notes), ("/self/result", self_state), ("/chrome/result", chrome),
                             ("/board/result", boards), ("/connector/result", connectors)):
            with self.subTest(path=path):
                with mock.patch.object(module, "deliver", lambda body: body.get("id") == "w"):
                    self.assertEqual(self.post(path, {"id": "w"}).json(), {"ok": True, "delivered": True})
                    self.assertEqual(self.post(path, {"id": "z"}).json(), {"ok": True, "delivered": False})

                def bad(body):
                    raise ValueError("id must be text")

                with mock.patch.object(module, "deliver", bad):
                    body = self.refused(self.post(path, {}), 400, "bad_request")
                self.assertEqual(body["message"], "id must be text")
                self.refused(self.post(path, content=BAD_JSON), 400, "bad_request")

    def test_self_config_only_true_is_on(self) -> None:
        seen = []
        with mock.patch.object(self_state, "set_active", seen.append), mock.patch.object(self_state, "active", lambda: False):
            for value in (True, "true", None):
                self.assertEqual(self.post("/self/config", {"on": value}).json(), {"ok": True, "on": False})
        self.assertEqual(seen, [True, False, False])
        self.refused(self.post("/self/config", [True]), 400, "bad_request")

    def test_notes_config(self) -> None:
        seen = []
        with mock.patch.object(notes, "update", lambda parsed, owner: seen.append((parsed, owner))), \
                mock.patch.object(notes, "parse", lambda raw: ("parsed", raw)), mock.patch.object(notes, "active", lambda: True):
            self.assertEqual(self.post("/notes/config", {"notes": {"enabled": True}, "owner": {"voice": True}}).json(), {"ok": True, "on": True})
        self.assertEqual(seen, [(("parsed", {"enabled": True}), {"voice": True})])
        self.refused(self.post("/notes/config", "x"), 400, "bad_request")


class PeopleRouteTests(SrvCase):
    def test_identity_switch_reads_back_the_gate(self) -> None:
        class Gate:
            on = False
            _enforce = False

            def set_enabled(self, on, mode):
                self.on, self._enforce = on, mode == "enforce"

        gate = Gate()
        with mock.patch.object(identity_gate, "GATE", gate):
            self.assertEqual(self.post("/beta/identity", {"enabled": True, "mode": "enforce"}).json(), {"ok": True, "enabled": True, "mode": "enforce"})
            self.assertEqual(self.post("/beta/identity", {"enabled": True, "mode": "weird"}).json(), {"ok": True, "enabled": True, "mode": "log"})
            self.assertEqual(self.post("/beta/identity", {"enabled": False}).json(), {"ok": True, "enabled": False, "mode": "log"})
        self.refused(self.post("/beta/identity", {"enabled": "yes"}), 400, "bad_request")

    def test_identity_answer_cuts_reason_and_who(self) -> None:
        seen = []

        class Gate:
            def resolve(self, call_id, effect, mode, reason="", who=""):
                seen.append((call_id, effect, mode, reason, who))
                return True

        with mock.patch.object(identity_gate, "GATE", Gate()):
            body = self.post("/beta/identity/answer", {"id": "i1", "effect": "deny", "mode": "enforce", "reason": "r" * 99, "who": "w" * 200}).json()
        self.assertEqual(body, {"ok": True, "delivered": True})
        self.assertEqual(seen[0][:3], ("i1", "deny", "enforce"))
        self.assertEqual((len(seen[0][3]), len(seen[0][4])), (40, 80))
        self.refused(self.post("/beta/identity/answer", {}), 400, "bad_request")

    def test_identity_speaker_state(self) -> None:
        with mock.patch.object(identity_speaker, "set_state", lambda body: {"on": body["on"]}):
            self.assertEqual(self.post("/beta/identity/speaker", {"on": True}).json(), {"ok": True, "on": True})
        bad = self.post("/beta/identity/speaker", {"on": 1})
        self.assertEqual((bad.status_code, bad.json()), (400, {"ok": False, "code": "bad_request", "message": "on is required"}))

    def test_speaker_switch_and_embed(self) -> None:
        with mock.patch.object(speaker, "set_enabled", lambda on: on), mock.patch.object(speaker, "available", lambda: True), \
                mock.patch.object(speaker, "model_name", lambda: "m"):
            self.assertEqual(self.post("/beta/speaker", {"enabled": True}).json(), {"ok": True, "enabled": True, "available": True, "model": "m"})
        self.refused(self.post("/beta/speaker", {}), 400, "bad_request")
        pcm = base64.b64encode(b"\x00\x01" * 10).decode()
        self.refused(self.post("/beta/speaker/embed", {}), 400, "bad_request")
        self.refused(self.post("/beta/speaker/embed", {"pcm": "A" * (server.SPEAKER_SAMPLE_MAX_B64 + 1)}), 400, "bad_request")
        for rate in (7999, 48001, True, "16000"):
            self.refused(self.post("/beta/speaker/embed", {"pcm": pcm, "sample_rate": rate}), 400, "bad_request")
        with mock.patch.object(speaker, "enabled", lambda: False):
            self.refused(self.post("/beta/speaker/embed", {"pcm": pcm}), 409, "speaker_off")
        seen = []
        with mock.patch.object(speaker, "enabled", lambda: True), \
                mock.patch.object(speaker, "embed", lambda data, rate, **kw: seen.append((data, rate, kw)) or {"ok": True}):
            self.refused(self.post("/beta/speaker/embed", {"pcm": "@@@"}), 400, "bad_request")
            self.assertEqual(self.post("/beta/speaker/embed", {"pcm": pcm, "sample_rate": 8000}).json(), {"ok": True})
        self.assertEqual(seen, [(b"\x00\x01" * 10, 8000, {"min_speech_secs": 2.0})])


class UsageTasksTests(SrvCase):
    def test_usage_days_are_kept_between_1_and_366(self) -> None:
        from jarvis_voice import retry_effort, usage

        seen = []
        with mock.patch.object(usage, "totals", lambda days: seen.append(days) or {}), \
                mock.patch.object(retry_effort, "totals", lambda days: {}):
            for days in ("0.1", "9999", "7"):
                body = self.get("/usage", params={"days": days}).json()
            self.get("/usage")
        self.assertEqual(seen, [1.0, 366.0, 7.0, 30.0])
        self.assertEqual(set(body), {"ok", "usage", "health", "retry_effort"})

    def test_tasks_command_tolerates_a_bad_body(self) -> None:
        seen = []
        with mock.patch.object(task_tools, "app_command", lambda runner, body: seen.append(body) or {"ok": True, "tasks": []}):
            self.assertEqual(self.post("/tasks/command", content=BAD_JSON).json(), {"ok": True, "tasks": []})
            self.post("/tasks/command", {"command": "list"})
        self.assertEqual(seen, [{}, {"command": "list"}])


class OfferTests(SrvCase):
    OFFER = {"sdp": "v=0", "type": "offer"}

    def setUp(self) -> None:
        super().setUp()
        handler = mock.MagicMock()
        handler.requests = []

        async def handle(request, webrtc_connection_callback):
            handler.requests.append(request)
            return {"pc_id": "pc-1", "sdp": "answer", "type": "answer"}

        handler.handle_web_request = handle
        handler.patches = []

        async def patch_req(patch):
            handler.patches.append(patch)

        handler.handle_patch_request = patch_req

        async def close():
            return None

        handler.close = close
        self.handler = handler
        p = mock.patch.object(server, "handler", handler)
        p.start()
        self.addCleanup(p.stop)

    def test_offer_checks(self) -> None:
        self.refused(self.post("/api/offer", content=BAD_JSON), 400, "bad_offer")
        self.refused(self.post("/api/offer", {"sdp": "v=0"}), 400, "bad_offer")
        self.refused(self.post("/api/offer", self.OFFER), 409, "no_config")
        self.post("/beta/config", app_config(keys={"anthropic": "a-" + "k"}))
        body = self.refused(self.post("/api/offer", self.OFFER), 409, "key_missing")
        self.assertEqual(body["missing"], ["gemini"])
        self.assertEqual(self.handler.requests, [])

    def test_a_new_offer_ends_old_sessions_and_a_renegotiation_does_not(self) -> None:
        ended = returns(None)
        with mock.patch.object(pipeline, "end_all_sessions", ended):
            self.post("/beta/config", app_config())
            response = self.post("/api/offer", self.OFFER)
            self.assertEqual((response.status_code, response.json()), (200, {"pc_id": "pc-1", "sdp": "answer", "type": "answer"}))
            self.assertEqual(len(ended.calls), 1)
            self.post("/api/offer", {**self.OFFER, "pc_id": "pc-1"})
            self.assertEqual(len(ended.calls), 1)

    def test_ice_candidates(self) -> None:
        candidate = {"candidate": "candidate:1 1 UDP 1 192.0.2.1 5000 typ host", "sdp_mid": "0", "sdp_mline_index": 0}
        response = self.client.patch("/api/offer", json={"pc_id": "pc-1", "candidates": [candidate]}, headers=self.headers)
        self.assertEqual((response.status_code, response.json()), (200, {"status": "success"}))
        self.assertEqual(self.handler.patches[0].pc_id, "pc-1")
        for body in ({}, {"pc_id": "p", "candidates": ["x"]}):
            self.refused(self.client.patch("/api/offer", json=body, headers=self.headers), 400, "bad_candidates")


if __name__ == "__main__":
    unittest.main()

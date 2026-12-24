"""Clean-room black-box tests for jarvis_voice/gemini_relay.py (engine-b spec, section E1).

Request translation (Anthropic Messages -> Gemini generateContent), the event loop over canned
Google replies, the Anthropic-shaped answers (SSE and JSON), the HTTP routes and the rule that
the user's key only travels in a header to Google. Google is never called: `_open` / `_chunks`
are replaced, or `_http` returns a fake client.
"""

from __future__ import annotations

import asyncio
import json
import os
import unittest
from unittest import mock

from fastapi import FastAPI
from fastapi.testclient import TestClient

from jarvis_voice import gemini_relay as relay
from jarvis_voice.gemini_relay import Event, RelayError, Route

SECRET = "AIza" + "-test-not-a-real-key-" + "1" * 8
ROUTE = Route(key=SECRET, model="gemini-test-model")


def chunk(*parts: dict, finish: str = "", usage: dict | None = None, block: str = "") -> dict:
    candidate: dict = {"content": {"parts": list(parts)}}
    if finish:
        candidate["finishReason"] = finish
    out: dict = {"candidates": [candidate]}
    if usage:
        out["usageMetadata"] = usage
    if block:
        out["promptFeedback"] = {"blockReason": block}
    return out


def run_events(replies: list[list[dict]], payload: dict | None = None) -> tuple[list[Event], list[dict]]:
    payload = payload or {"contents": [{"role": "user", "parts": [{"text": "hello"}]}]}
    sent: list[dict] = []
    queue = list(replies)

    async def fake_open(route, body):
        sent.append(body)
        return queue.pop(0)

    async def fake_chunks(items):
        for item in items:
            yield item

    async def collect():
        return [event async for event in relay.events(ROUTE, payload, {})]

    with mock.patch.object(relay, "_open", fake_open), mock.patch.object(relay, "_chunks", fake_chunks):
        return asyncio.run(collect()), sent


async def _gen(items):
    for item in items:
        yield item


class ConstantsTest(unittest.TestCase):
    def test_values(self) -> None:
        self.assertEqual(relay.PATH, "/relay/gemini")
        self.assertEqual(relay.GEMINI_URL, "https://generativelanguage.googleapis.com/v1beta")
        self.assertEqual(relay.BYPASS_SIGNATURE, "skip_thought_signature_validator")
        self.assertEqual(relay.KEEP_IMAGES, 3)
        self.assertEqual(relay.OLD_IMAGE, "[An earlier screenshot was here.]")
        self.assertEqual(relay.SCREEN_PREFIX, "mcp__computer__")
        self.assertEqual((relay.MAX_OUTPUT_TOKENS, relay.DEFAULT_OUTPUT_TOKENS), (65_536, 8_192))
        self.assertEqual((relay.MAX_WAIT_SECS, relay.WAIT_STEP_CAP_SECS), (65.0, 30.0))
        self.assertEqual(relay.SERVER_RETRIES, (2.0, 5.0))
        self.assertEqual((relay.BAD_REPLY_RETRIES, relay.MAX_LOADS, relay.MAX_CALLS), (2, 2, 4096))
        self.assertEqual(relay.THINKING_LEVELS, ("low", "medium", "high"))
        self.assertEqual(relay.SIBLINGS, ("gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3-flash-preview"))
        self.assertEqual((relay.REST_RATE_SECS, relay.REST_BUSY_SECS, relay.REST_DAILY_SECS), (20.0, 15.0, 1800.0))
        self.assertEqual(relay.DAILY_FILE, "model-rest.json")
        self.assertEqual(relay.ATTACH_DIR, "voice-beta-attachments")
        self.assertEqual(relay.MAX_ATTACH_BYTES, 25 * 1024 * 1024)
        self.assertEqual(relay.ATTACH_EDGE, 1568)


class TicketTest(unittest.TestCase):
    def tearDown(self) -> None:
        relay.forget_all()

    def test_key_never_in_repr(self) -> None:
        self.assertNotIn(SECRET, repr(ROUTE))

    def test_ticket_shape_and_header_forms(self) -> None:
        ticket = relay.ticket_for(SECRET, "m", "high")
        self.assertTrue(ticket.startswith("jarvis-relay-"))
        self.assertNotIn(SECRET, ticket)
        self.assertEqual(relay.route_for({"x-api-key": ticket}).thinking, "high")
        self.assertEqual(relay.route_for({"authorization": f"BEARER {ticket}"}).model, "m")
        self.assertIsNone(relay.route_for({"authorization": "Bearer nope"}))
        self.assertIsNone(relay.route_for({}))
        relay.forget_all()
        self.assertIsNone(relay.route_for({"x-api-key": ticket}))


class SchemaTest(unittest.TestCase):
    def test_const_becomes_enum(self) -> None:
        self.assertEqual(relay.clean_schema({"const": "a", "default": 1}), {"enum": ["a"]})
        self.assertEqual(relay.clean_schema([{"exclusiveMaximum": 5}]), [{"maximum": 5}])


class BuildRequestTest(unittest.TestCase):
    def _body(self, **over) -> dict:
        body = {
            "model": "claude-x",
            "system": [{"type": "text", "text": "You are Claude Code, Anthropic's CLI."}, {"type": "text", "text": "You are Jarvis."}],
            "messages": [{"role": "user", "content": "hi"}],
            "tools": [
                {"name": "Read", "description": "read", "input_schema": {"type": "object", "properties": {"p": {"type": "string"}}}},
                {"type": "web_search_20250305", "name": "web_search"},
            ],
        }
        body.update(over)
        return body

    def test_system_and_tools(self) -> None:
        payload = relay.build_request(self._body(), ROUTE)
        system = payload["systemInstruction"]["parts"][0]["text"]
        self.assertTrue(system.startswith("You are Jarvis."))
        self.assertTrue(system.endswith(relay.TOOL_RULE))
        self.assertNotIn("Claude Code", system)
        names = [d["name"] for d in payload["tools"][0]["functionDeclarations"]]
        self.assertEqual(names, ["Read"])
        self.assertEqual(payload["toolConfig"], {"functionCallingConfig": {"mode": "AUTO"}})
        self.assertEqual(payload["generationConfig"]["thinkingConfig"], {"thinkingLevel": "low"})
        self.assertEqual(payload["contents"], [{"role": "user", "parts": [{"text": "hi"}]}])

    def test_tool_choice(self) -> None:
        cases = {"any": ("ANY", None), "none": ("NONE", None), "auto": ("AUTO", None), "tool": ("ANY", ["Read"])}
        for kind, (mode, allowed) in cases.items():
            payload = relay.build_request(self._body(tool_choice={"type": kind, "name": "Read"}), ROUTE)
            calling = payload["toolConfig"]["functionCallingConfig"]
            self.assertEqual(calling["mode"], mode)
            self.assertEqual(calling.get("allowedFunctionNames"), allowed)

    def test_output_limits_and_stops(self) -> None:
        def limit(value):
            return relay.build_request(self._body(max_tokens=value), ROUTE)["generationConfig"]["maxOutputTokens"]

        self.assertEqual(limit(10), 256)
        self.assertEqual(limit(10**9), 65_536)
        self.assertEqual(limit("lots"), 8_192)
        self.assertEqual(limit(None), 8_192)
        payload = relay.build_request(self._body(stop_sequences=["a", "", "b", "c", "d", "e", "f"]), ROUTE)
        self.assertEqual(payload["generationConfig"]["stopSequences"], ["a", "b", "c", "d", "e"])
        self.assertNotIn("temperature", payload["generationConfig"])

    def test_no_tools_no_rule(self) -> None:
        payload = relay.build_request({"messages": [{"role": "user", "content": "hi"}], "system": "Be brief."}, ROUTE)
        self.assertEqual(payload["systemInstruction"], {"parts": [{"text": "Be brief."}]})
        self.assertNotIn("tools", payload)
        self.assertNotIn("toolConfig", payload)


class ContentsTest(unittest.TestCase):
    def tearDown(self) -> None:
        relay.forget_all()

    def test_calls_answers_and_turn_order(self) -> None:
        messages = [
            {"role": "assistant", "content": [
                {"type": "thinking", "thinking": "hmm"},
                {"type": "tool_use", "id": "a", "name": "Read", "input": {"p": "x"}},
                {"type": "tool_use", "id": "b", "name": "odd.name", "input": "bad"},
            ]},
            {"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": "a", "content": "file text"},
                {"type": "tool_result", "tool_use_id": "b", "is_error": True, "content": []},
                {"type": "tool_result", "tool_use_id": "zz", "content": "?"},
                {"type": "text", "text": "reminder"},
            ]},
            {"role": "assistant", "content": "Done."},
        ]
        contents = relay.build_contents(messages)
        self.assertEqual(contents[0], {"role": "user", "parts": [{"text": "Continue."}]})
        model = contents[1]
        self.assertEqual(model["role"], "model")
        first, second = model["parts"]
        self.assertEqual(first["thoughtSignature"], relay.BYPASS_SIGNATURE)
        self.assertNotIn("thoughtSignature", second)
        self.assertEqual(first["functionCall"], {"id": "a", "name": "Read", "args": {"p": "x"}})
        self.assertEqual(second["functionCall"]["args"], {})
        odd = relay.gemini_name("odd.name")
        self.assertEqual(second["functionCall"]["name"], odd)
        answers = contents[2]["parts"]
        self.assertEqual(answers[0]["functionResponse"], {"id": "a", "name": "Read", "response": {"output": "file text"}})
        self.assertEqual(answers[1]["functionResponse"]["response"], {"error": "The tool failed."})
        self.assertEqual(answers[1]["functionResponse"]["name"], odd)
        # Unknown tool: name "tool"; the turn's plain text is folded into the LAST answer.
        self.assertEqual(answers[2]["functionResponse"]["name"], "tool")
        self.assertEqual(answers[2]["functionResponse"]["response"], {"output": "?\n\nreminder"})
        self.assertEqual(len(answers), 3)
        self.assertEqual(contents[3], {"role": "model", "parts": [{"text": "Done."}]})
        self.assertEqual(contents[4], {"role": "user", "parts": [{"text": "Continue."}]})

    def test_same_role_messages_merge_and_media(self) -> None:
        messages = [
            {"role": "user", "content": "one"},
            {"role": "user", "content": [
                {"type": "image", "source": {"type": "url", "url": "https://x/y.png"}},
                {"type": "document", "source": {"type": "base64", "data": "JVBERi0="}},
                {"type": "document", "source": {"type": "text", "data": "plain doc"}},
            ]},
        ]
        contents = relay.build_contents(messages)
        self.assertEqual(len(contents), 1)
        self.assertEqual(contents[0]["parts"], [
            {"text": "one"},
            {"text": "[Image: https://x/y.png]"},
            {"inlineData": {"mimeType": "application/pdf", "data": "JVBERi0="}},
            {"text": "plain doc"},
        ])

    def test_result_picture_goes_inside_the_answer(self) -> None:
        messages = [
            {"role": "assistant", "content": [{"type": "tool_use", "id": "s", "name": "mcp__computer__screenshot", "input": {}}]},
            {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "s", "content": [
                {"type": "text", "text": "shot"},
                {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "AAAA"}},
            ]}]},
        ]
        answer = relay.build_contents(messages)[2]["parts"][0]["functionResponse"]
        self.assertEqual(answer["response"], {"output": "shot", "image": {"$ref": "image-1.png"}})
        self.assertEqual(answer["parts"], [{"inlineData": {"mimeType": "image/png", "data": "AAAA", "displayName": "image-1.png"}}])

    def test_signature_from_an_earlier_answer_is_sent_back(self) -> None:
        async def collect():
            return await relay.collect_message(ROUTE, {}, None, _gen([
                Event("tool", name="Read", args={"p": 1}, signature="SIG", call_id="g-1"), Event("end", stop="tool_use")]))

        message = asyncio.run(collect())
        tool_id = message["content"][0]["id"]
        self.assertTrue(tool_id.startswith("toolu_"))
        contents = relay.build_contents([
            {"role": "user", "content": "go"},
            {"role": "assistant", "content": [{"type": "tool_use", "id": tool_id, "name": "Read", "input": {"p": 1}}]},
            {"role": "user", "content": [{"type": "tool_result", "tool_use_id": tool_id, "content": "ok"}]},
        ])
        call = contents[1]["parts"][0]
        self.assertEqual(call["thoughtSignature"], "SIG")
        self.assertEqual(call["functionCall"]["id"], "g-1")
        self.assertEqual(contents[2]["parts"][0]["functionResponse"]["id"], "g-1")


class EstimateTest(unittest.TestCase):
    def test_pictures_and_floor(self) -> None:
        self.assertGreaterEqual(relay.estimate_tokens({}), 1)
        big = "A" * 4000
        body = {"messages": [{"role": "user", "content": [{"type": "image", "source": {"type": "base64", "data": big}}]}]}
        tokens = relay.estimate_tokens(body)
        self.assertGreaterEqual(tokens, 1100)
        self.assertLess(tokens, 1100 + 200)


class EventsTest(unittest.TestCase):
    def test_text_usage_and_thoughts(self) -> None:
        events, sent = run_events([[
            chunk({"text": "secret plan", "thought": True}, {"text": "Hello"}),
            chunk({"text": " there"}, finish="STOP", usage={"promptTokenCount": 10, "candidatesTokenCount": 3, "thoughtsTokenCount": 2}),
        ]])
        self.assertEqual([(e.kind, e.text) for e in events[:-1]], [("text", "Hello"), ("text", " there")])
        self.assertEqual(events[-1].kind, "end")
        self.assertEqual(events[-1].stop, "end_turn")
        self.assertEqual(events[-1].usage, {"input_tokens": 10, "output_tokens": 5})
        self.assertEqual(len(sent), 1)

    def test_max_tokens(self) -> None:
        events, _ = run_events([[chunk({"text": "cut"}, finish="MAX_TOKENS")]])
        self.assertEqual(events[-1].stop, "max_tokens")

    def test_tool_call(self) -> None:
        events, _ = run_events([[chunk({"functionCall": {"id": "c9", "name": "Read", "args": {"p": "a"}}, "thoughtSignature": "S"}, finish="STOP")]])
        tool = events[0]
        self.assertEqual((tool.kind, tool.name, tool.args, tool.signature, tool.call_id), ("tool", "Read", {"p": "a"}, "S", "c9"))
        self.assertEqual(events[-1].stop, "tool_use")

    def test_an_empty_answer_is_asked_once_more(self) -> None:
        events, sent = run_events([[chunk(finish="STOP")], [chunk(finish="STOP")]])
        self.assertEqual(len(sent), 2)
        self.assertEqual([e.kind for e in events], ["end"])

    def test_a_broken_call_is_retried_then_a_notice(self) -> None:
        bad = [chunk(finish="MALFORMED_FUNCTION_CALL")]
        events, sent = run_events([bad, bad, bad])
        self.assertEqual(len(sent), 1 + relay.BAD_REPLY_RETRIES)
        self.assertEqual(events[0].text, relay.NOTICES["bad_call"][0])
        self.assertEqual(events[-1].stop, "end_turn")

    def test_a_blocked_prompt_gives_the_notice(self) -> None:
        events, _ = run_events([[chunk(block="SAFETY")]])
        self.assertEqual(events[0].text, relay.NOTICES["blocked"][0])
        self.assertEqual(events[-1].stop, "end_turn")

    def test_notice_spacing_and_language(self) -> None:
        english = {"contents": [{"role": "user", "parts": [{"text": "hi"}]}]}
        bangla = {"contents": [{"role": "user", "parts": [{"text": "হ্যালো"}]}, {"role": "user", "parts": [{"text": "[System note, x]"}]}]}
        self.assertEqual(relay.notice("blocked", english, True), " " + relay.NOTICES["blocked"][0])
        self.assertEqual(relay.notice("bad_call", bangla, False), relay.NOTICES["bad_call"][1])
        self.assertEqual(relay.user_language({}), 0)


class AnswerShapesTest(unittest.TestCase):
    def tearDown(self) -> None:
        relay.forget_all()

    def test_sse_sequence(self) -> None:
        async def collect():
            rest = _gen([Event("text", text="lo"), Event("tool", name="Read", args={"p": 1}),
                         Event("end", stop="tool_use", usage={"output_tokens": 4, "input_tokens": 9, "cache_read_input_tokens": 2})])
            return [part async for part in relay.stream_messages(ROUTE, {"model": "claude-x"}, Event("text", text="Hel"), rest)]

        parts = asyncio.run(collect())
        kinds = [p.split("\n", 1)[0] for p in parts]
        self.assertEqual(kinds, [
            "event: message_start", "event: content_block_start", "event: content_block_delta", "event: content_block_delta",
            "event: content_block_stop", "event: content_block_start", "event: content_block_delta", "event: content_block_stop",
            "event: message_delta", "event: message_stop",
        ])
        data = [json.loads(p.split("data: ", 1)[1]) for p in parts]
        self.assertEqual(data[0]["message"]["model"], "claude-x")
        self.assertEqual(data[0]["message"]["role"], "assistant")
        self.assertTrue(data[0]["message"]["id"].startswith("msg_"))
        self.assertEqual(data[5]["content_block"]["type"], "tool_use")
        self.assertEqual(data[5]["index"], 1)
        self.assertEqual(json.loads(data[6]["delta"]["partial_json"]), {"p": 1})
        self.assertEqual(data[8]["delta"], {"stop_reason": "tool_use", "stop_sequence": None})
        self.assertEqual(data[8]["usage"], {"output_tokens": 4, "input_tokens": 9, "cache_read_input_tokens": 2})
        for part in parts:
            self.assertTrue(part.endswith("\n\n"))

    def test_an_error_mid_stream_is_an_sse_error(self) -> None:
        async def broken():
            yield Event("text", text="a")
            raise RelayError(429, "rate_limit_error", "slow down")

        async def collect():
            return [part async for part in relay.stream_messages(ROUTE, {}, None, broken())]

        parts = asyncio.run(collect())
        self.assertTrue(parts[-1].startswith("event: error\n"))
        self.assertEqual(json.loads(parts[-1].split("data: ", 1)[1]), {"type": "error", "error": {"type": "rate_limit_error", "message": "slow down"}})

    def test_json_answer_joins_text(self) -> None:
        async def collect():
            return await relay.collect_message(ROUTE, {}, Event("text", text="a"), _gen([Event("text", text="b"), Event("end", stop="end_turn")]))

        message = asyncio.run(collect())
        self.assertEqual(message["content"], [{"type": "text", "text": "ab"}])
        self.assertEqual(message["model"], ROUTE.model)
        self.assertEqual((message["type"], message["stop_reason"], message["stop_sequence"]), ("message", "end_turn", None))

    def test_error_body(self) -> None:
        self.assertEqual(RelayError(400, "invalid_request_error", "x").body(), {"type": "error", "error": {"type": "invalid_request_error", "message": "x"}})


class RoutesTest(unittest.TestCase):
    def setUp(self) -> None:
        app = FastAPI()
        relay.install(app)
        self.client = TestClient(app)
        self.ticket = relay.ticket_for(SECRET, "gemini-test-model")
        self.addCleanup(relay.forget_all)

    def test_unknown_ticket(self) -> None:
        for path in ("/relay/gemini/v1/messages", "/relay/gemini/v1/messages/count_tokens"):
            answer = self.client.post(path, json={})
            self.assertEqual(answer.status_code, 401)
            self.assertEqual(answer.json(), {"type": "error", "error": {"type": "authentication_error", "message": "Unknown relay ticket."}})

    def test_bad_bodies(self) -> None:
        headers = {"x-api-key": self.ticket, "content-type": "application/json"}
        answer = self.client.post("/relay/gemini/v1/messages", content=b"{nope", headers=headers)
        self.assertEqual((answer.status_code, answer.json()["error"]["message"]), (400, "Body is not JSON."))
        answer = self.client.post("/relay/gemini/v1/messages", json=[1], headers=headers)
        self.assertEqual((answer.status_code, answer.json()["error"]["message"]), (400, "Body must be an object."))

    def test_count_tokens(self) -> None:
        answer = self.client.post("/relay/gemini/v1/messages/count_tokens", json={"messages": [{"role": "user", "content": "hello"}]},
                                  headers={"authorization": f"Bearer {self.ticket}"})
        self.assertEqual(answer.status_code, 200)
        self.assertGreater(answer.json()["input_tokens"], 0)

    def test_errors_keep_their_status_and_retry_after(self) -> None:
        async def failing(route, body):
            return "error", RelayError(429, "rate_limit_error", "wait", retry_after=7.6)

        with mock.patch.object(relay, "handle_messages", failing):
            answer = self.client.post("/relay/gemini/v1/messages", json={}, headers={"x-api-key": self.ticket})
        self.assertEqual(answer.status_code, 429)
        self.assertEqual(answer.headers["retry-after"], "7")

    def test_a_crash_is_an_anthropic_shaped_500(self) -> None:
        async def crashing(route, body):
            raise KeyError("x")

        with mock.patch.object(relay, "handle_messages", crashing), mock.patch.object(relay, "logger"):
            answer = self.client.post("/relay/gemini/v1/messages", json={}, headers={"x-api-key": self.ticket})
        self.assertEqual(answer.status_code, 500)
        self.assertEqual(answer.json()["error"], {"type": "api_error", "message": "Gemini relay failed (KeyError)."})

    def test_json_answer(self) -> None:
        async def fine(route, body):
            return "json", {"type": "message", "content": []}

        with mock.patch.object(relay, "handle_messages", fine):
            answer = self.client.post("/relay/gemini/v1/messages", json={}, headers={"x-api-key": self.ticket})
        self.assertEqual(answer.json(), {"type": "message", "content": []})


class FakeResponse:
    def __init__(self, status: int, body: bytes = b"") -> None:
        self.status_code = status
        self._body = body

    async def aread(self) -> bytes:
        return self._body

    async def aclose(self) -> None:
        return None


class FakeHttp:
    def __init__(self, responses: list[FakeResponse]) -> None:
        self.responses = list(responses)
        self.requests: list[dict] = []

    def build_request(self, method, url, headers=None, json=None):
        request = {"method": method, "url": url, "headers": headers, "json": json}
        self.requests.append(request)
        return request

    async def send(self, request, stream=False):
        return self.responses.pop(0)


class OpenTest(unittest.TestCase):
    def _open(self, responses, env: dict | None = None):
        fake = FakeHttp(responses)
        with mock.patch.object(relay, "_http", lambda: fake), mock.patch.dict(os.environ, env or {}, clear=False):
            if env is None:
                os.environ.pop("JARVIS_VOICE_GEMINI_URL", None)
            result = asyncio.run(relay._open(ROUTE, {"contents": []}))
        return result, fake

    def test_key_goes_only_in_the_header(self) -> None:
        result, fake = self._open([FakeResponse(200)])
        self.assertEqual(result.status_code, 200)
        request = fake.requests[0]
        self.assertEqual(request["method"], "POST")
        self.assertEqual(request["url"], "https://generativelanguage.googleapis.com/v1beta/models/gemini-test-model:streamGenerateContent?alt=sse")
        self.assertEqual(request["headers"]["x-goog-api-key"], SECRET)
        self.assertNotIn(SECRET, request["url"])
        self.assertNotIn(SECRET, json.dumps(request["json"]))

    def test_url_override_only_on_this_pc(self) -> None:
        _, fake = self._open([FakeResponse(200)], {"JARVIS_VOICE_GEMINI_URL": "http://127.0.0.1:9999/fake/"})
        self.assertTrue(fake.requests[0]["url"].startswith("http://127.0.0.1:9999/fake/models/"))
        _, fake = self._open([FakeResponse(200)], {"JARVIS_VOICE_GEMINI_URL": "https://elsewhere.example"})
        self.assertTrue(fake.requests[0]["url"].startswith(relay.GEMINI_URL))

    def test_a_bad_key_is_a_400_at_once(self) -> None:
        body = json.dumps({"error": {"status": "INVALID_ARGUMENT", "message": "API key not valid.",
                                     "details": [{"@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": "API_KEY_INVALID"}]}}).encode()
        fake = FakeHttp([FakeResponse(400, body)])
        with mock.patch.object(relay, "_http", lambda: fake):
            with self.assertRaises(RelayError) as caught:
                asyncio.run(relay._open(ROUTE, {"contents": []}))
        self.assertEqual(caught.exception.status, 400)
        self.assertIn("Settings → AI Engine", caught.exception.message)
        self.assertNotIn(SECRET, caught.exception.message)
        self.assertEqual(len(fake.requests), 1)


if __name__ == "__main__":
    unittest.main()

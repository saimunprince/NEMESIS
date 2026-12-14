"""Aim (jarvis_voice/aim.py): "where is this thing on the screen?" asked of the pointing model.

No network and no screen: httpx runs against an in-memory transport and the screenshot is a
few made-up bytes.
"""

from __future__ import annotations

import base64
import json
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import httpx  # noqa: E402

from jarvis_voice import aim  # noqa: E402
from jarvis_voice.aim import Aimer, AimError  # noqa: E402
from jarvis_voice.hands import Shot  # noqa: E402

REAL_CLIENT = httpx.AsyncClient
SHOT = Shot(data=b"\xff\xd8\xff fake jpeg", width=1280, height=720)


def answer(text) -> dict:
    return {"choices": [{"message": {"role": "assistant", "content": text}}]}


class ParsePointTest(unittest.TestCase):
    def test_the_first_two_numbers_are_the_point(self) -> None:
        cases = {
            "(640, 360)": (640, 360),
            "<|box_start|>(12,34)<|box_end|>": (12, 34),
            "x=100.6 y=200.4": (101, 200),
            "click at 5 7 then 900 900": (5, 7),
            "[0, 0]": (0, 0),
        }
        for text, point in cases.items():
            self.assertEqual(aim.parse_point(text, 1280, 720), point, text)

    def test_a_point_on_the_edge_is_kept_inside_the_picture(self) -> None:
        self.assertEqual(aim.parse_point("1280, 720", 1280, 720), (1279, 719))
        # A hair outside is rounding, not a wrong answer.
        self.assertEqual(aim.parse_point("1290, 725", 1280, 720), (1279, 719))

    def test_an_answer_without_a_point_is_refused(self) -> None:
        for text in ("", None, "I cannot see it", "only 42"):
            with self.assertRaises(AimError) as caught:
                aim.parse_point(text, 1280, 720)
            self.assertEqual(caught.exception.kind, "bad_answer", text)

    def test_a_point_outside_the_picture_is_refused(self) -> None:
        for text in ("5000, 100", "100, 5000", "1400, 360"):
            with self.assertRaises(AimError) as caught:
                aim.parse_point(text, 1280, 720)
            self.assertEqual(caught.exception.kind, "bad_answer", text)


class ExplainStatusTest(unittest.TestCase):
    def test_each_refusal_has_its_own_kind(self) -> None:
        cases = [
            (401, "", "invalid_key"),
            (402, "", "no_credits"),
            (403, "", "forbidden"),
            (429, "", "rate_limit"),
            (500, "", "unavailable"),
            (503, "upstream down", "unavailable"),
            (400, "bad request", "refused"),
            (404, "No endpoints found matching your data policy", "model_unavailable"),
            (403, "No allowed providers are available", "model_unavailable"),
            # A limit on the key itself is said as that, whatever the status.
            (403, "Key limit exceeded", "key_limit"),
            (402, "Limit exceeded for this key", "key_limit"),
            (429, "key spending limit reached", "key_limit"),
        ]
        for status, body, kind in cases:
            error = aim.explain_status(status, body)
            self.assertIsInstance(error, AimError)
            self.assertEqual(error.kind, kind, (status, body))
            self.assertTrue(str(error))

    def test_a_bad_key_is_not_mistaken_for_a_missing_model(self) -> None:
        self.assertEqual(aim.explain_status(401, "no endpoints found").kind, "invalid_key")
        self.assertEqual(aim.explain_status(402, "data policy").kind, "no_credits")


class AimerTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.requests: list[httpx.Request] = []
        self.reply = lambda request: httpx.Response(200, json=answer("(640, 360)"))
        self.clients: list[httpx.AsyncClient] = []
        case = self

        def handle(request: httpx.Request) -> httpx.Response:
            case.requests.append(request)
            return case.reply(request)

        class Wired(REAL_CLIENT):
            def __init__(self, **kwargs) -> None:
                super().__init__(transport=httpx.MockTransport(handle), **kwargs)
                case.clients.append(self)

        patch = mock.patch.object(httpx, "AsyncClient", Wired)
        patch.start()
        self.addCleanup(patch.stop)

    def aimer(self, key: str = "sk-or-test") -> Aimer:
        made = Aimer(url="https://openrouter.ai/api/v1/", key=key, model="bytedance/ui-tars-1.5-7b")
        self.addAsyncCleanup(made.close)
        return made

    async def failing(self, reply, description: str = "the Save button") -> AimError:
        self.reply = reply
        with self.assertRaises(AimError) as caught:
            await self.aimer().locate(description, SHOT)
        return caught.exception

    async def test_the_picture_and_the_description_are_sent_and_the_point_comes_back(self) -> None:
        aimer = self.aimer()
        self.assertTrue(aimer.ready)
        self.assertEqual(await aimer.locate("the blue Save button", SHOT), (640, 360))
        (request,) = self.requests
        self.assertEqual(str(request.url), "https://openrouter.ai/api/v1/chat/completions")
        self.assertEqual(request.headers["authorization"], "Bearer sk-or-test")
        body = json.loads(request.content)
        self.assertEqual(body["model"], "bytedance/ui-tars-1.5-7b")
        self.assertEqual(body["temperature"], 0)
        self.assertIs(body["stream"], False)
        picture, text = body["messages"][0]["content"]
        self.assertEqual(picture["image_url"]["url"], "data:image/jpeg;base64," + base64.b64encode(SHOT.data).decode("ascii"))
        self.assertEqual(text["text"], aim.prompt_for("the blue Save button"))
        self.assertIn("the blue Save button", text["text"])

    async def test_one_connection_is_kept_for_the_conversation(self) -> None:
        aimer = self.aimer()
        await aimer.locate("the Save button", SHOT)
        await aimer.locate("the Cancel button", SHOT)
        self.assertEqual(len(self.requests), 2)
        self.assertEqual(len(self.clients), 1)
        await aimer.close()
        self.assertTrue(self.clients[0].is_closed)
        await aimer.close()  # closing twice is fine
        # After a close the next question opens a new connection.
        await aimer.locate("the Save button", SHOT)
        self.assertEqual(len(self.clients), 2)

    async def test_without_a_key_nothing_is_sent(self) -> None:
        aimer = self.aimer(key="")
        self.assertFalse(aimer.ready)
        with self.assertRaises(AimError) as caught:
            await aimer.locate("the Save button", SHOT)
        self.assertEqual(caught.exception.kind, "no_key")
        self.assertEqual(self.requests, [])
        self.assertEqual(self.clients, [])

    async def test_refusals_from_openrouter(self) -> None:
        for status, body, kind in ((401, {"error": {"message": "No auth"}}, "invalid_key"), (402, {}, "no_credits"), (429, {}, "rate_limit"),
                                   (502, "bad gateway", "unavailable"), (404, {"error": {"message": "No endpoints found for this model"}}, "model_unavailable")):
            def reply(_request, status=status, body=body):
                return httpx.Response(status, json=body) if isinstance(body, dict) else httpx.Response(status, text=body)

            self.assertEqual((await self.failing(reply)).kind, kind, status)

    async def test_an_error_inside_a_200_is_still_an_error(self) -> None:
        error = await self.failing(lambda _r: httpx.Response(200, json={"error": {"code": 429, "message": "slow down"}}))
        self.assertEqual(error.kind, "rate_limit")
        error = await self.failing(lambda _r: httpx.Response(200, json={"error": {"code": "provider_error", "message": "upstream failed"}}))
        self.assertEqual(error.kind, "unavailable")
        error = await self.failing(lambda _r: httpx.Response(200, json={"error": {"message": "key limit exceeded"}}))
        self.assertEqual(error.kind, "key_limit")

    async def test_answers_that_cannot_be_used(self) -> None:
        unusable = [
            httpx.Response(200, text="<html>not json</html>"),
            httpx.Response(200, json={"choices": []}),
            httpx.Response(200, json={"id": "x"}),
            httpx.Response(200, json=[1, 2]),
            httpx.Response(200, json=answer(None)),
            httpx.Response(200, json=answer("I do not see a Save button.")),
            httpx.Response(200, json=answer("(9000, 9000)")),
        ]
        for response in unusable:
            error = await self.failing(lambda _r, response=response: response)
            self.assertEqual(error.kind, "bad_answer", response.text[:40])

    async def test_a_slow_or_unreachable_model(self) -> None:
        def slow(request):
            raise httpx.ReadTimeout("timed out", request=request)

        def offline(request):
            raise httpx.ConnectError("no route", request=request)

        self.assertEqual((await self.failing(slow)).kind, "timeout")
        self.assertEqual((await self.failing(offline)).kind, "network")


if __name__ == "__main__":
    unittest.main()

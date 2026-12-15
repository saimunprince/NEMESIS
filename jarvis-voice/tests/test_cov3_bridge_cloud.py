"""bridge.py (engine <-> app tool calls) and cloud.py (Jarvis Cloud voice): no network, fake transports."""

import asyncio
import json
import unittest
from types import SimpleNamespace

import httpx

from jarvis_voice import bridge, cloud
from jarvis_voice.tts_gemini import SpeechUnavailable


class _Worker:
    def __init__(self, fail: bool = False):
        self.frames = []
        self.fail = fail

    async def queue_frame(self, frame):
        if self.fail:
            raise RuntimeError("session closing")
        self.frames.append(frame)


class AppChannelTests(unittest.IsolatedAsyncioTestCase):
    async def test_not_attached_sends_nothing(self):
        self.assertFalse(await bridge.AppChannel().send({"type": "x"}))

    async def test_send_wraps_the_data_in_a_server_message(self):
        channel = bridge.AppChannel()
        worker = _Worker()
        channel.attach(worker)
        self.assertTrue(await channel.send({"type": "jarvis-activity", "text": "hi"}))
        self.assertEqual(worker.frames[0].data, {"type": "jarvis-activity", "text": "hi"})

    async def test_send_failure_is_false_not_raised(self):
        channel = bridge.AppChannel()
        channel.attach(_Worker(fail=True))
        self.assertFalse(await channel.send({"type": "x"}))


class _FakeChannel:
    def __init__(self, ok: bool = True):
        self.sent = []
        self.ok = ok

    async def send(self, data):
        self.sent.append(data)
        return self.ok


class ToolBridgeTests(unittest.IsolatedAsyncioTestCase):
    async def test_call_gets_the_apps_answer(self):
        channel = _FakeChannel()
        tools = bridge.ToolBridge(channel, timeout_secs=5)
        task = asyncio.create_task(tools.call("web_search", {"q": "x"}))
        while not channel.sent:
            await asyncio.sleep(0)
        sent = channel.sent[0]
        self.assertEqual((sent["type"], sent["name"], sent["args"]), ("jarvis-tool-call", "web_search", {"q": "x"}))
        image = {"data": "QUJD", "mimeType": "image/png" + "x" * 100}
        self.assertTrue(tools.resolve(sent["id"], {"ok": 1, "text": "y" * (bridge.MAX_RESULT_CHARS + 10), "image": image}))
        result = await task
        self.assertTrue(result["ok"])
        self.assertEqual(len(result["text"]), bridge.MAX_RESULT_CHARS)
        self.assertEqual(result["image"]["data"], "QUJD")
        self.assertEqual(len(result["image"]["mimeType"]), 40)
        # The id is spent: a late second answer is refused.
        self.assertFalse(tools.resolve(sent["id"], {"ok": True}))

    async def test_bad_or_oversized_image_is_dropped_and_mime_defaults(self):
        channel = _FakeChannel()
        tools = bridge.ToolBridge(channel, timeout_secs=5)
        for image, expect in (({"data": ""}, None), ({"data": 5}, None), ("x", None),
                              ({"data": "x" * (bridge.MAX_IMAGE_BASE64_CHARS + 1)}, None),
                              ({"data": "AA"}, {"data": "AA", "mimeType": "image/jpeg"})):
            channel.sent.clear()
            task = asyncio.create_task(tools.call("screenshot", {}))
            while not channel.sent:
                await asyncio.sleep(0)
            tools.resolve(channel.sent[0]["id"], {"ok": True, "text": None, "image": image})
            result = await task
            self.assertEqual(result["text"], "")
            self.assertEqual(result.get("image"), expect)

    async def test_app_not_connected(self):
        tools = bridge.ToolBridge(_FakeChannel(ok=False))
        result = await tools.call("notes", {})
        self.assertFalse(result["ok"])
        self.assertIn("not connected", result["text"])
        self.assertEqual(tools._waiting, {})

    async def test_timeout_says_do_not_retry(self):
        tools = bridge.ToolBridge(_FakeChannel(), timeout_secs=0.01)
        result = await tools.call("slow", {})
        self.assertFalse(result["ok"])
        self.assertIn("did not answer in time", result["text"])
        self.assertEqual(tools._waiting, {})

    async def test_unknown_id_is_refused(self):
        self.assertFalse(bridge.ToolBridge(_FakeChannel()).resolve("nope", {"ok": True}))

    async def test_close_ends_waiting_calls(self):
        channel = _FakeChannel()
        tools = bridge.ToolBridge(channel, timeout_secs=5)
        task = asyncio.create_task(tools.call("x", {}))
        while not channel.sent:
            await asyncio.sleep(0)
        tools.close()
        result = await task
        self.assertFalse(result["ok"])
        self.assertIn("conversation ended", result["text"])


class DescribeDenial(unittest.TestCase):
    def _body(self, error):
        return json.dumps({"error": error}).encode()

    def test_codes(self):
        cases = [
            (401, b"", "cloud_signin"), (403, self._body({"message": "banned"}), "cloud_signin"),
            (402, b"", "cloud_no_plan"), (422, b"", "cloud_voice_rejected"), (500, b"", "cloud_unavailable"),
            (429, self._body({"message": "too_many_requests"}), "cloud_unavailable"),
            (429, self._body({"message": "queue_timeout"}), "cloud_unavailable"),
        ]
        for status, body, code in cases:
            with self.subTest(status=status, body=body):
                self.assertEqual(cloud.describe_denial(status, body).code, code)

    def test_detail_is_used_and_trimmed(self):
        error = cloud.describe_denial(403, self._body({"message": "  account \n closed " + "x" * 300}))
        self.assertTrue(str(error).startswith("account closed"))
        self.assertEqual(len(str(error)), 200)

    def test_limit_carries_reset_time(self):
        error = cloud.describe_denial(429, self._body({"message": "plan_limit", "resets_at": "2026-12-16T00:00:00Z"}))
        self.assertEqual(error.code, "cloud_limit")
        self.assertEqual(str(error), "resets_at=2026-12-16T00:00:00Z")
        self.assertEqual(str(cloud.describe_denial(429, self._body({"message": "plan_limit"}))), "plan_limit")

    def test_string_error_and_bad_json(self):
        self.assertEqual(str(cloud.describe_denial(500, self._body("gateway down"))), "gateway down")
        self.assertEqual(str(cloud.describe_denial(502, b"<html>")), "Jarvis Cloud returned 502.")
        self.assertEqual(str(cloud.describe_denial(502, b"[1]")), "Jarvis Cloud returned 502.")
        self.assertEqual(str(cloud.describe_denial(402, b"null")), "No active Jarvis Cloud plan.")


def _transport(handler):
    return httpx.MockTransport(handler)


class CloudSpeechTests(unittest.IsolatedAsyncioTestCase):
    async def _collect(self, speech, text="hello", style=""):
        return [chunk async for chunk in speech.speak(text, style)]

    async def test_speak_streams_audio_with_token_and_style(self):
        seen = {}

        def handler(request):
            seen["auth"] = request.headers["authorization"]
            seen["path"] = request.url.path
            seen["body"] = json.loads(request.content)
            return httpx.Response(200, content=b"\x01\x02\x03\x04")

        speech = cloud.CloudSpeech(url="https://gw.test", token="tok", voice="Kore", transport=_transport(handler))
        self.assertEqual(b"".join(await self._collect(speech, style="calm")), b"\x01\x02\x03\x04")
        self.assertEqual(seen["auth"], "Bearer tok")
        self.assertEqual(seen["path"], cloud.SPEECH_PATH)
        self.assertEqual(seen["body"], {"text": "hello", "voice": "Kore", "style": "calm"})
        self.assertIsNone(await speech.new_reply())
        await speech.close()

    async def test_no_style_key_without_style(self):
        bodies = []

        def handler(request):
            bodies.append(json.loads(request.content))
            return httpx.Response(200, content=b"a")

        speech = cloud.CloudSpeech(url="https://gw.test", token="t", voice="v", transport=_transport(handler))
        await self._collect(speech)
        self.assertNotIn("style", bodies[0])
        await speech.close()

    async def test_denial_becomes_speech_unavailable(self):
        speech = cloud.CloudSpeech(url="https://gw.test", token="t", voice="v",
                                   transport=_transport(lambda r: httpx.Response(402, json={"error": {"message": "no plan"}})))
        with self.assertRaises(SpeechUnavailable) as caught:
            await self._collect(speech)
        self.assertEqual(caught.exception.code, "cloud_no_plan")
        await speech.close()

    async def test_empty_audio_is_an_error(self):
        speech = cloud.CloudSpeech(url="https://gw.test", token="t", voice="v",
                                   transport=_transport(lambda r: httpx.Response(200, content=b"")))
        with self.assertRaises(SpeechUnavailable) as caught:
            await self._collect(speech)
        self.assertEqual(caught.exception.code, "cloud_voice_failed")
        await speech.close()

    async def test_network_error_is_cloud_unavailable(self):
        def handler(request):
            raise httpx.ConnectError("refused", request=request)

        speech = cloud.CloudSpeech(url="https://gw.test", token="t", voice="v", transport=_transport(handler))
        with self.assertRaises(SpeechUnavailable) as caught:
            await self._collect(speech)
        self.assertEqual(caught.exception.code, "cloud_unavailable")
        self.assertIn("ConnectError", str(caught.exception))
        # Warming the connection swallows the same error.
        await speech.check()
        await speech.close()

    async def test_check_hits_health(self):
        paths = []

        def handler(request):
            paths.append(request.url.path)
            return httpx.Response(200)

        speech = cloud.CloudSpeech(url="https://gw.test", token="t", voice="v", transport=_transport(handler))
        await speech.check()
        self.assertEqual(paths, ["/health"])
        await speech.close()

    async def test_close_swallows_errors(self):
        speech = cloud.CloudSpeech(url="https://gw.test", token="t", voice="v", transport=_transport(lambda r: httpx.Response(200)))

        async def boom():
            raise RuntimeError("x")

        speech._http.aclose = boom
        await speech.close()


class ListenOptions(unittest.TestCase):
    def test_listen_base_url(self):
        self.assertEqual(cloud.listen_http_options("https://gw.test").base_url, "https://gw.test" + cloud.LISTEN_PATH)

    def test_plain_gateway_only_for_http(self):
        api = SimpleNamespace()
        stt = SimpleNamespace(_client=SimpleNamespace(_api_client=api))
        cloud.allow_plain_gateway(stt, "https://gw.test")
        self.assertFalse(hasattr(api, "_websocket_base_url"))
        cloud.allow_plain_gateway(stt, "http://127.0.0.1:8787")
        self.assertEqual(api._websocket_base_url(), "ws://127.0.0.1:8787" + cloud.LISTEN_PATH)
        self.assertEqual(api._websocket_ssl_ctx, {})


if __name__ == "__main__":
    unittest.main()

"""gemini_relay.py: calls written as text, Google's block notice, history clean-up, attached pictures."""

from __future__ import annotations

import asyncio
import base64
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from jarvis_voice import gemini_relay as relay
from jarvis_voice.gemini_relay import Route

ROUTE = Route(key="k", model="gemini-3.5-flash-lite")
PAYLOAD = {
    "contents": [{"role": "user", "parts": [{"text": "ইউটিউবে Linkin Park In the End চালাও"}]}],
    "tools": [{"functionDeclarations": [
        {"name": "Read", "parametersJsonSchema": {"type": "object", "properties": {"file_path": {"type": "string"}}, "required": ["file_path"]}},
        {"name": "mcp__jarvis__play_media", "parametersJsonSchema": {"type": "object", "properties": {"query": {"type": "string"}}}},
    ]}],
}


def text_chunk(text: str, finish: str = "") -> dict:
    candidate = {"content": {"parts": [{"text": text}]}}
    if finish:
        candidate["finishReason"] = finish
    return {"candidates": [candidate]}


def run(replies: list[list[dict]], payload: dict = PAYLOAD) -> tuple[list[relay.Event], list[dict]]:
    """Feed canned Google replies (one list of chunks per attempt) through relay.events()."""
    sent: list[dict] = []
    queue = list(replies)

    async def fake_open(route, body):
        sent.append(body)
        return queue.pop(0)

    async def fake_chunks(chunks):
        for chunk in chunks:
            yield chunk

    async def collect():
        return [event async for event in relay.events(ROUTE, payload, {})]

    with mock.patch.object(relay, "_open", fake_open), mock.patch.object(relay, "_chunks", fake_chunks):
        return asyncio.run(collect()), sent


def said(events: list[relay.Event]) -> str:
    return "".join(event.text for event in events if event.kind == "text")


class PseudoCallTests(unittest.TestCase):
    def test_text_call_becomes_a_real_call(self) -> None:
        events, sent = run([[text_chunk("<for-me>দেখছি।<default_api:Read file_"), text_chunk('path="C:/a.jpg"/>', "STOP")]])
        self.assertEqual(said(events), "<for-me>দেখছি।")
        tools = [event for event in events if event.kind == "tool"]
        self.assertEqual([(t.name, t.args) for t in tools], [("Read", {"file_path": "C:/a.jpg"})])
        self.assertEqual(events[-1].stop, "tool_use")
        self.assertEqual(len(sent), 1)

    def test_unreadable_text_call_is_asked_again_once(self) -> None:
        first = [text_chunk("On it.<default_api:Mystery x='1'/>", "STOP")]
        second = [{"candidates": [{"content": {"parts": [{"functionCall": {"name": "mcp__jarvis__play_media", "args": {"query": "In the End"}}}]}, "finishReason": "STOP"}]}]
        events, sent = run([first, second])
        self.assertEqual(said(events), "On it.")
        self.assertEqual([e.name for e in events if e.kind == "tool"], ["mcp__jarvis__play_media"])
        self.assertEqual(len(sent), 2)
        self.assertIn("[System note", sent[1]["contents"][-1]["parts"][0]["text"])
        self.assertEqual(sent[1]["contents"][-2], {"role": "model", "parts": [{"text": "On it."}]})


class BlockedTests(unittest.TestCase):
    def test_block_gives_a_short_notice_in_bangla(self) -> None:
        events, _ = run([[text_chunk("<for-me>এখনই চালিয়ে দিচ্ছি।", "PROHIBITED_CONTENT")]])
        text = said(events)
        self.assertNotIn("PROHIBITED", text)
        self.assertNotIn("safety filter", text)
        self.assertIn(relay.NOTICES["blocked"][1], text)

    def test_block_while_writing_a_call_asks_once_then_gives_up(self) -> None:
        blocked = [text_chunk("এখনই চালিয়ে দিচ্ছি।<default_api:m", "PROHIBITED_CONTENT")]
        events, sent = run([blocked, [text_chunk("", "PROHIBITED_CONTENT")]])
        self.assertEqual(len(sent), 2)
        self.assertNotIn("default_api", said(events))
        self.assertTrue(said(events).endswith(relay.NOTICES["blocked"][1]))

    def test_english_notice(self) -> None:
        payload = {**PAYLOAD, "contents": [{"role": "user", "parts": [{"text": "play a song"}]}]}
        events, _ = run([[text_chunk("", "SAFETY")]], payload)
        self.assertEqual(said(events), relay.NOTICES["blocked"][0])


class HistoryTests(unittest.TestCase):
    def test_model_history_loses_text_calls_and_old_notices(self) -> None:
        messages = [
            {"role": "user", "content": "hi"},
            {"role": "assistant", "content": [{"type": "text", "text": "দেখছি।<default_api:Read file_path=\"C:/a.jpg\"/>\n\n(Google's safety filter stopped this reply: PROHIBITED_CONTENT.)"}]},
            {"role": "user", "content": "again"},
        ]
        contents = relay.build_contents(messages)
        self.assertEqual(contents[1]["parts"], [{"text": "দেখছি।"}])

    def test_tool_rule_joins_the_system_prompt(self) -> None:
        body = {"system": "Be kind.", "messages": [{"role": "user", "content": "hi"}], "tools": [{"name": "Read", "input_schema": {"type": "object"}}]}
        payload = relay.build_request(body, ROUTE)
        self.assertTrue(payload["systemInstruction"]["parts"][0]["text"].endswith(relay.TOOL_RULE))


class AttachmentTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        folder = Path(self.tmp.name) / relay.ATTACH_DIR / "123-abc"
        folder.mkdir(parents=True)
        self.photo = folder / "phone-photo-2026.png"
        # 1x1 PNG
        self.photo.write_bytes(base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="))
        self.outside = Path(self.tmp.name) / "secret.png"
        self.outside.write_bytes(self.photo.read_bytes())

    def tearDown(self) -> None:
        relay._attach_cache.clear()
        self.tmp.cleanup()

    def marker(self, *paths: Path) -> str:
        return "(Photo from my phone camera)\n\n[Attached from the chat box — open with your Read tool:\n" + "\n".join(f"- {p}" for p in paths) + "]"

    def test_staged_photo_goes_in_as_a_picture(self) -> None:
        contents = relay.build_contents([{"role": "user", "content": self.marker(self.photo)}])
        parts = contents[0]["parts"]
        self.assertIn("included in this message", parts[0]["text"])
        self.assertNotIn("Read tool", parts[0]["text"])
        self.assertEqual(parts[1]["inlineData"]["mimeType"], "image/png")

    def test_files_outside_the_staging_folder_stay_paths(self) -> None:
        text = self.marker(self.outside)
        self.assertIsNone(relay.inline_attachments(text))
        contents = relay.build_contents([{"role": "user", "content": text}])
        self.assertEqual(contents[0]["parts"], [{"text": text}])

    def test_assistant_text_is_never_read_for_files(self) -> None:
        contents = relay.build_contents([{"role": "user", "content": "hi"}, {"role": "assistant", "content": self.marker(self.photo)}])
        self.assertFalse(any("inlineData" in part for part in contents[1]["parts"]))

    def _photos(self, count: int) -> list[Path]:
        photos = []
        for number in range(count):
            photo = self.photo.with_name(f"photo-{number}.png")
            photo.write_bytes(self.photo.read_bytes())
            photos.append(photo)
        return photos

    @staticmethod
    def _screenshot(tool_id: str) -> list[dict]:
        image = {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "QUJD"}}
        return [
            {"role": "assistant", "content": [{"type": "tool_use", "id": tool_id, "name": "shot", "input": {}}]},
            {"role": "user", "content": [{"type": "tool_result", "tool_use_id": tool_id, "content": [image]}]},
        ]

    def test_all_attached_pictures_are_sent_and_later_screenshots_keep_them(self) -> None:
        messages = [{"role": "user", "content": self.marker(*self._photos(5))}]
        for number in range(4):
            messages += self._screenshot(f"toolu_{number}")
        contents = relay.build_contents(messages)
        first = contents[0]["parts"]
        self.assertIn("[5 pictures attached", first[0]["text"])
        self.assertEqual(sum(1 for part in first if "inlineData" in part), 5)  # what the note says
        self.assertNotIn("_jarvis_attached", str(contents))  # the mark stays inside
        # The screenshots still follow KEEP_IMAGES on their own: the oldest of the four is gone.
        shots = [part["functionResponse"] for turn in contents for part in turn["parts"] if "functionResponse" in part]
        self.assertEqual([("parts" in shot) for shot in shots], [False, True, True, True])
        self.assertEqual(shots[0]["response"]["output"], relay.OLD_IMAGE)

    def test_only_the_latest_attachment_message_is_pinned(self) -> None:
        old, new = self._photos(5)[:4], [self.photo]
        messages = [
            {"role": "user", "content": self.marker(*old)},
            {"role": "assistant", "content": "ok"},
            {"role": "user", "content": [{"type": "text", "text": self.marker(*new)}]},
        ]
        contents = relay.build_contents(messages)
        # Four earlier pictures count against KEEP_IMAGES (3): one is dropped; the new one always goes.
        self.assertEqual(sum(1 for part in contents[0]["parts"] if "inlineData" in part), relay.KEEP_IMAGES)
        self.assertEqual(sum(1 for part in contents[2]["parts"] if "inlineData" in part), 1)


class NonStreamErrorTests(unittest.IsolatedAsyncioTestCase):
    async def test_error_after_the_first_piece_keeps_its_status(self) -> None:
        async def broken(_route, _payload, _names, _picker=None):
            yield relay.Event("text", text="hel")
            raise relay.RelayError(429, "rate_limit_error", "slow down", retry_after=7.0)

        body = {"messages": [{"role": "user", "content": "hi"}]}
        with mock.patch.object(relay, "events", broken):
            kind, result = await relay.handle_messages(ROUTE, body)
        self.assertEqual(kind, "error")
        self.assertEqual((result.status, result.kind, result.retry_after), (429, "rate_limit_error", 7.0))


if __name__ == "__main__":
    unittest.main()

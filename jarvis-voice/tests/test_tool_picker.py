"""tool_picker.py + gemini_relay: only the tools a request needs go to Gemini; `load_tools` adds more."""

from __future__ import annotations

import asyncio
import os
import unittest
from unittest import mock

from jarvis_voice import gemini_relay as relay
from jarvis_voice import tool_picker
from jarvis_voice.gemini_relay import Route

ROUTE = Route(key="k", model="gemini-3.5-flash-lite")
SCHEMA = {"type": "object", "properties": {"text": {"type": "string"}}, "required": ["text"]}
LONG = "Does a thing. " * 120  # each on-demand tool well over the size worth deferring


def tool(name: str, description: str = "A tool.") -> dict:
    return {"name": name, "description": description, "input_schema": SCHEMA}


TOOLS = [
    tool("Bash"), tool("Read"), tool("CronCreate", LONG), tool("CronList"),
    tool("mcp__jarvis__remember"), tool("mcp__jarvis__web_search"),
    tool("mcp__jarvis__read_mail", LONG), tool("mcp__jarvis__send_mail", LONG),
    tool("mcp__jarvis__play_media", LONG),
    tool("mcp__docs__make_word", LONG), tool("mcp__images__make_image", LONG),
    tool("mcp__computer__left_click"), tool("mcp__memory__recall"),
    tool("mcp__weather_hub__forecast", LONG),
]


def body(text: str, *, history: list | None = None, first: str = "hello there") -> dict:
    messages = [{"role": "user", "content": first}]
    messages += history or []
    if text != first:
        messages.append({"role": "user", "content": [{"type": "text", "text": text}]})
    return {"system": "You are Jarvis.", "messages": messages, "tools": TOOLS}


def sent_names(payload: dict) -> set[str]:
    return {d["name"] for t in payload.get("tools", []) for d in t["functionDeclarations"]}


class PickerTests(unittest.TestCase):
    def setUp(self) -> None:
        tool_picker.forget_all()

    def test_groups(self) -> None:
        self.assertEqual(tool_picker.group_of("Bash"), "")
        self.assertEqual(tool_picker.group_of("CronCreate"), "schedule")
        self.assertEqual(tool_picker.group_of("mcp__jarvis__remember"), "")
        self.assertEqual(tool_picker.group_of("mcp__jarvis__send_mail"), "mail")
        self.assertEqual(tool_picker.group_of("mcp__jarvis__some_new_tool"), "")
        self.assertEqual(tool_picker.group_of("mcp__computer__left_click"), "")
        self.assertEqual(tool_picker.group_of("mcp__docs__make_word"), "docs")
        self.assertEqual(tool_picker.group_of("mcp__weather_hub__forecast"), "weather_hub")

    def test_an_everyday_line_gets_the_core_tools_and_load_tools(self) -> None:
        payload = relay.build_request(body("hello there"), ROUTE)
        names = sent_names(payload)
        self.assertLessEqual({"Bash", "Read", "mcp__jarvis__remember", "mcp__jarvis__web_search", "mcp__computer__left_click", "mcp__memory__recall"}, names)
        self.assertNotIn("CronCreate", names)
        self.assertNotIn("mcp__jarvis__send_mail", names)
        self.assertNotIn("mcp__docs__make_word", names)
        self.assertIn("load_tools", names)
        load = next(d for t in payload["tools"] for d in t["functionDeclarations"] if d["name"] == "load_tools")
        self.assertIn("- mail: read, search, draft and send email (read_mail, send_mail)", load["description"])
        self.assertIn("weather_hub", load["description"])
        self.assertEqual(set(load["parametersJsonSchema"]["properties"]["groups"]["items"]["enum"]),
                         {"schedule", "mail", "media", "docs", "images", "weather_hub"})

    def test_words_open_their_groups(self) -> None:
        cases = {
            "check my email please": {"mcp__jarvis__read_mail"},
            "remind me in 10 minutes to call mom": {"CronCreate", "CronList"},
            "আমার মেইল দেখো": {"mcp__jarvis__read_mail"},
            "একটা গান বাজাও": {"mcp__jarvis__play_media"},
            "make a word document about cats": {"mcp__docs__make_word"},
            "draw me a picture of a cat": {"mcp__images__make_image"},
            "what does the weather hub say": {"mcp__weather_hub__forecast"},
        }
        for line, wanted in cases.items():
            with self.subTest(line=line):
                names = sent_names(relay.build_request(body(line), ROUTE))
                self.assertLessEqual(wanted, names)
                self.assertNotIn("mcp__images__make_image" if "picture" not in line else "mcp__docs__make_word", names)

    def test_the_clis_own_notes_are_not_the_users_words(self) -> None:
        note = "<system-reminder>\nAttribution reminder: scheduled_tasks.json, mail, word, picture\n</system-reminder>\n"
        names = sent_names(relay.build_request(body(note + "hello"), ROUTE))
        self.assertFalse({"CronCreate", "mcp__jarvis__read_mail", "mcp__docs__make_word", "mcp__images__make_image"} & names)

    def test_a_tool_used_earlier_keeps_its_group(self) -> None:
        history = [
            {"role": "user", "content": [{"type": "text", "text": "make a word file"}]},
            {"role": "assistant", "content": [{"type": "tool_use", "id": "t1", "name": "mcp__docs__make_word", "input": {"text": "x"}}]},
            {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t1", "content": "done"}]},
        ]
        names = sent_names(relay.build_request(body("thanks", history=history), ROUTE))
        self.assertIn("mcp__docs__make_word", names)

    def test_few_on_demand_tools_are_all_sent(self) -> None:
        small = {"system": "x", "messages": [{"role": "user", "content": "hi"}], "tools": [tool("Bash"), tool("CronList")]}
        self.assertEqual(sent_names(relay.build_request(small, ROUTE)), {"Bash", "CronList"})

    def test_the_switch_sends_everything(self) -> None:
        with mock.patch.dict(os.environ, {"JARVIS_VOICE_ALL_TOOLS": "1"}):
            names = sent_names(relay.build_request(body("hello there"), ROUTE))
        self.assertEqual(names, {relay.gemini_name(t["name"]) for t in TOOLS})

    def test_tool_choice_opens_its_group(self) -> None:
        names = sent_names(relay.build_request({**body("hello there"), "tool_choice": {"type": "tool", "name": "mcp__images__make_image"}}, ROUTE))
        self.assertIn("mcp__images__make_image", names)


def call_chunk(name: str, args: dict, *, call_id: str = "c1", signature: str = "sig", finish: str = "STOP") -> dict:
    part = {"functionCall": {"name": name, "args": args, "id": call_id}, "thoughtSignature": signature}
    return {"candidates": [{"content": {"parts": [part]}, "finishReason": finish}]}


def text_chunk(text: str, finish: str = "STOP") -> dict:
    return {"candidates": [{"content": {"parts": [{"text": text}]}, "finishReason": finish}]}


def run(the_body: dict, replies: list[list[dict]]) -> tuple[list[relay.Event], list[dict]]:
    sent: list[dict] = []
    queue = list(replies)

    async def fake_open(route, payload):
        sent.append(payload)
        return queue.pop(0)

    async def fake_chunks(chunks):
        for chunk in chunks:
            yield chunk

    async def collect():
        picker = relay.make_picker(the_body)
        payload = relay.build_request(the_body, ROUTE, picker=picker)
        return [event async for event in relay.events(ROUTE, payload, relay.name_map(the_body), picker)]

    with mock.patch.object(relay, "_open", fake_open), mock.patch.object(relay, "_chunks", fake_chunks):
        return asyncio.run(collect()), sent


class LoadToolsTests(unittest.TestCase):
    def setUp(self) -> None:
        tool_picker.forget_all()

    def test_load_tools_is_answered_inside_the_relay(self) -> None:
        the_body = body("hello there")
        events, sent = run(the_body, [
            [text_chunk("<for-me>One moment.", finish=""), call_chunk("load_tools", {"groups": ["images"]})],
            [call_chunk("mcp__images__make_image", {"text": "a cat"}, call_id="c2")],
        ])
        self.assertEqual(len(sent), 2)
        self.assertNotIn("mcp__images__make_image", sent_names(sent[0]))
        self.assertIn("mcp__images__make_image", sent_names(sent[1]))
        model, answer = sent[1]["contents"][-2:]
        self.assertEqual(model["role"], "model")
        self.assertEqual(model["parts"][0], {"text": "<for-me>One moment."})
        self.assertEqual(model["parts"][1]["functionCall"]["name"], "load_tools")
        self.assertEqual(model["parts"][1]["thoughtSignature"], "sig")
        response = answer["parts"][0]["functionResponse"]
        self.assertEqual((response["name"], response["id"]), ("load_tools", "c1"))
        self.assertIn("make_image", response["response"]["output"])
        tools = [e for e in events if e.kind == "tool"]
        self.assertEqual([e.name for e in tools], ["mcp__images__make_image"])
        self.assertEqual(events[-1].stop, "tool_use")
        # The next request of this conversation carries the group from the start.
        later = body("a bigger one", history=[{"role": "assistant", "content": "ok"}])
        self.assertIn("mcp__images__make_image", sent_names(relay.build_request(later, ROUTE)))
        # Another conversation does not.
        other = body("hello", first="a different start")
        self.assertNotIn("mcp__images__make_image", sent_names(relay.build_request(other, ROUTE)))

    def test_loads_are_capped(self) -> None:
        events, sent = run(body("hello there"), [[call_chunk("load_tools", {"groups": ["mail"]})]] * 3)
        self.assertEqual(len(sent), 3)
        self.assertEqual([e.kind for e in events][-2:], ["text", "end"])
        self.assertFalse([e for e in events if e.kind == "tool"])

    def test_a_call_to_a_tool_not_sent_still_reaches_the_cli(self) -> None:
        events, _ = run(body("hello there"), [[call_chunk("mcp__docs__make_word", {"text": "x"})]])
        self.assertEqual([e.name for e in events if e.kind == "tool"], ["mcp__docs__make_word"])

    def test_unexpected_tool_call_retries_with_every_tool(self) -> None:
        events, sent = run(body("hello there"), [
            [{"candidates": [{"finishReason": "UNEXPECTED_TOOL_CALL"}]}],
            [call_chunk("mcp__docs__make_word", {"text": "x"})],
        ])
        self.assertNotIn("mcp__docs__make_word", sent_names(sent[0]))
        self.assertIn("mcp__docs__make_word", sent_names(sent[1]))
        self.assertNotIn("load_tools", sent_names(sent[1]))
        self.assertEqual([e.name for e in events if e.kind == "tool"], ["mcp__docs__make_word"])

    def test_a_call_written_as_text_to_a_tool_not_sent_runs(self) -> None:
        events, _ = run(body("hello there"), [[text_chunk('<for-me>Making it.<default_api:make_word text="cats"/>')]])
        self.assertEqual([(e.name, e.args) for e in events if e.kind == "tool"], [("mcp__docs__make_word", {"text": "cats"})])


if __name__ == "__main__":
    unittest.main()

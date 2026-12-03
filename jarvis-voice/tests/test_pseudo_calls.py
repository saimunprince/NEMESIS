"""pseudo_calls.py: tool calls written as text are taken out of the reply and read back."""

from __future__ import annotations

import unittest

from jarvis_voice.pseudo_calls import Call, PseudoCalls, strip, to_call

READ_DECL = {
    "name": "Read",
    "parametersJsonSchema": {"type": "object", "properties": {"file_path": {"type": "string"}, "limit": {"type": "integer"}}, "required": ["file_path"]},
}
PLAY_DECL = {
    "name": "mcp__jarvis__play_media",
    "parametersJsonSchema": {"type": "object", "properties": {"query": {"type": "string"}, "mode": {"type": "string"}}},
}


def stream(text: str, size: int = 1) -> tuple[str, list[Call]]:
    filt = PseudoCalls()
    out = "".join(filt.feed(text[i:i + size]) for i in range(0, len(text), size))
    rest, calls = filt.finish()
    return out + rest, calls


class StripTests(unittest.TestCase):
    def test_self_closing_api_tag_from_the_owner_report(self) -> None:
        text = r'[for-me]দেখছি, sir।<default_api:Read file_path="C:\Users\me\phone-photo-2026.jpg"/>'
        clean, calls = strip(text)
        self.assertEqual(clean, "[for-me]দেখছি, sir।")
        self.assertEqual(calls[0].name, "Read")
        self.assertEqual(calls[0].args, {"file_path": r"C:\Users\me\phone-photo-2026.jpg"})

    def test_cut_off_tag_is_dropped_to_the_end(self) -> None:
        clean, calls = strip("<for-me>এখনই চালিয়ে দিচ্ছি, sir।</for-me><default_api:m")
        self.assertEqual(clean, "<for-me>এখনই চালিয়ে দিচ্ছি, sir।</for-me>")
        self.assertEqual(len(calls), 1)
        self.assertFalse(calls[0].complete)

    def test_python_style_call(self) -> None:
        clean, calls = strip('On it. print(default_api.mcp__jarvis__play_media(query="In the End (Linkin Park)", mode="play")) Enjoy.')
        self.assertEqual(clean, "On it. Enjoy.")
        self.assertEqual(calls[0].name, "mcp__jarvis__play_media")
        self.assertEqual(calls[0].args, {"query": "In the End (Linkin Park)", "mode": "play"})

    def test_block_tag_with_json(self) -> None:
        clean, calls = strip('x <tool_call>{"name": "Read", "arguments": {"file_path": "a.txt"}}</tool_call> y')
        self.assertEqual(clean, "x y")
        self.assertEqual((calls[0].name, calls[0].args), ("Read", {"file_path": "a.txt"}))

    def test_tool_code_fence(self) -> None:
        clean, calls = strip('Sure.\n```tool_code\nprint(default_api.Glob(pattern="*.txt"))\n```\nDone.')
        self.assertNotIn("default_api", clean)
        self.assertEqual((calls[0].name, calls[0].args), ("Glob", {"pattern": "*.txt"}))

    def test_ordinary_text_and_other_tags_pass(self) -> None:
        for text in ("<quiet:aside>", "<for-me>Hi</for-me>", "a < b and print(5) is fine", "```python\nprint(1)\n```", "<b>bold</b>", "defaults matter"):
            self.assertEqual(strip(text), (text, []), text)


class StreamTests(unittest.TestCase):
    def test_char_by_char_matches_whole(self) -> None:
        text = '<for-me>দেখছি।<default_api:Read file_path="C:/x.jpg"/> done print(default_api.Glob(pattern="*")) end d'
        for size in (1, 3, 7, 1000):
            clean, calls = stream(text, size)
            self.assertEqual(clean, "<for-me>দেখছি। done  end d", size)
            self.assertEqual([c.name for c in calls], ["Read", "Glob"], size)

    def test_plain_text_is_not_held(self) -> None:
        filt = PseudoCalls()
        self.assertEqual(filt.feed("Hello there, "), "Hello there, ")
        self.assertEqual(filt.feed("<for-me> ok"), "<for-me> ok")

    def test_possible_call_is_held_until_known(self) -> None:
        filt = PseudoCalls()
        self.assertEqual(filt.feed("Wait <def"), "Wait ")
        self.assertEqual(filt.feed("ault_api:Read file_path='a'/> go"), " go")


class ToCallTests(unittest.TestCase):
    def test_declared_tool_with_coercion(self) -> None:
        call = Call(name="Read", args={"file_path": "a", "limit": "20", "junk": "x"})
        self.assertEqual(to_call(call, [READ_DECL]), ("Read", {"file_path": "a", "limit": 20}))

    def test_short_name_finds_the_server_tool(self) -> None:
        self.assertEqual(to_call(Call(name="play_media", args={"query": "x"}), [READ_DECL, PLAY_DECL]), ("mcp__jarvis__play_media", {"query": "x"}))

    def test_unknown_incomplete_or_missing_required(self) -> None:
        self.assertIsNone(to_call(Call(name="Nope"), [READ_DECL]))
        self.assertIsNone(to_call(Call(name="Read", args={"file_path": "a"}, complete=False), [READ_DECL]))
        self.assertIsNone(to_call(Call(name="Read", args={}), [READ_DECL]))


if __name__ == "__main__":
    unittest.main()

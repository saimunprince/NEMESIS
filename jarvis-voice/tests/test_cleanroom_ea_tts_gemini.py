"""Clean-room (engine-a) black-box tests for jarvis_voice.tts_gemini: directions, reply chunks.

Public API only (split_directions, split_reply, starts_paragraph, ReplyChunkAggregator, SOUNDS,
live_line, LIVE_MOUTH_INSTRUCTION, LIMIT_CODES). See docs/cleanroom/engine-a.md, "tts_gemini".
"""

from __future__ import annotations

import asyncio
import unittest

from jarvis_voice import tts_gemini
from jarvis_voice.tts_gemini import ReplyChunkAggregator, split_directions, split_reply, starts_paragraph


class SoundTagTest(unittest.TestCase):
    def _spoken(self, text: str) -> str:
        parts, _ = split_directions(text, "")
        self.assertEqual(len(parts), 1, parts)
        return parts[0][1]

    def test_sound_names_are_matched_loosely(self):
        cases = {
            "Ha [laughs] ok.": "Ha <laugh> ok.",
            "Ha [Laughing] ok.": "Ha <laugh> ok.",
            "Hm [Sigh] ok.": "Hm <sigh> ok.",
            "Wait [pause] ok.": "Wait <short pause> ok.",
            "Wait [long pause] ok.": "Wait <long pause> ok.",
            "Oh [soft chuckle] ok.": "Oh <chuckle> ok.",
            "Oh [sneezing] ok.": "Oh <sneeze> ok.",
        }
        for text, spoken in cases.items():
            with self.subTest(text=text):
                self.assertEqual(self._spoken(text), spoken)

    def test_a_longer_direction_is_a_style_not_a_sound(self):
        parts, style = split_directions("[out of breath] I ran.", "")
        self.assertEqual(parts, [("out of breath", "I ran.")])
        self.assertEqual(style, "out of breath")

    def test_the_sound_list_is_the_documented_one(self):
        for name in ("sigh", "laugh", "chuckle", "short pause", "long pause", "throat-clearing", "whispers", "heavy breath"):
            self.assertIn(name, tts_gemini.SOUNDS)
        self.assertEqual(len(tts_gemini.SOUNDS), 36)


class DirectionTest(unittest.TestCase):
    def test_style_carries_over_from_the_previous_chunk(self):
        parts, style = split_directions("Still calm here.", "calm")
        self.assertEqual(parts, [("calm", "Still calm here.")])
        self.assertEqual(style, "calm")

    def test_neutral_normal_and_empty_brackets_go_back_to_the_base(self):
        for back in ("[neutral]", "[Normal]", "[]"):
            with self.subTest(back=back):
                parts, style = split_directions(f"[angry] No! {back} Fine.", "", "warm")
                self.assertEqual(parts, [("angry", "No!"), ("warm", "Fine.")])
                self.assertEqual(style, "warm")

    def test_punctuation_alone_is_not_spoken(self):
        parts, style = split_directions("[soft] . [steady] Go.", "")
        self.assertEqual(parts, [("steady", "Go.")])
        self.assertEqual(style, "steady")

    def test_a_stray_bracket_never_reaches_the_voice(self):
        parts, _ = split_directions("Hello [soft and", "")
        self.assertEqual(parts, [("", "Hello soft and")])


class SplitReplyTest(unittest.TestCase):
    def test_each_paragraph_starts_in_the_base_style(self):
        segments, style = split_reply("[soft] One. Two.\n\nThree [sigh] four.", "", "base")
        self.assertEqual(segments, [("soft", "One. Two."), ("base", "Three <sigh> four.")])
        self.assertEqual(style, "base")

    def test_neighbours_with_the_same_style_are_joined(self):
        segments, style = split_reply("[soft] One.\n\n[soft] Two.", "", "")
        self.assertEqual(segments, [("soft", "One. Two.")])
        self.assertEqual(style, "soft")

    def test_starts_paragraph(self):
        self.assertTrue(starts_paragraph("\n\nNext"))
        self.assertTrue(starts_paragraph("  \n \nNext"))
        self.assertFalse(starts_paragraph("Next\n\n"))
        self.assertFalse(starts_paragraph("\nNext"))


class ReplyChunkTest(unittest.TestCase):
    def _feed(self, aggregator: ReplyChunkAggregator, pieces: list[str]) -> list[str]:
        async def run() -> list[str]:
            out: list[str] = []
            for piece in pieces:
                async for item in aggregator.aggregate(piece):
                    out.append(item.text)
            return out

        return asyncio.run(run())

    def test_first_sentence_alone_then_bigger_chunks(self):
        aggregator = ReplyChunkAggregator(min_chars=20, next_min_chars=40, max_hold_secs=100)
        out = self._feed(aggregator, ["Hello there. ", "This is two. ", "And three is here. ", "Four now. ", "Five five five. "])
        self.assertEqual(out, ["Hello there.", "This is two. And three is here."])
        rest = asyncio.run(aggregator.flush())
        self.assertEqual(rest.text, "Four now. Five five five.")

    def test_flush_starts_the_next_reply_from_its_first_sentence(self):
        aggregator = ReplyChunkAggregator(min_chars=1000, next_min_chars=1000, max_hold_secs=100)
        self._feed(aggregator, ["One. ", "Two. "])
        asyncio.run(aggregator.flush())
        self.assertEqual(self._feed(aggregator, ["Again. ", "More. "]), ["Again."])

    def test_held_sentences_are_released_after_the_hold_time(self):
        aggregator = ReplyChunkAggregator(min_chars=1000, next_min_chars=1000, max_hold_secs=0.0)
        out = self._feed(aggregator, ["One. ", "Two. ", "x"])
        self.assertEqual(out, ["One.", "Two."])

    def test_a_dot_inside_a_direction_does_not_end_the_sentence(self):
        aggregator = ReplyChunkAggregator(min_chars=1, next_min_chars=1, max_hold_secs=100)
        out = self._feed(aggregator, ["[tired... then brighter] Good morning. ", "x"])
        self.assertEqual(out, ["[tired... then brighter] Good morning."])


class LiveWordingTest(unittest.TestCase):
    def test_live_line_has_delivery_and_line(self):
        self.assertEqual(tts_gemini.live_line("Hello.", "soft"), "DELIVERY: soft\nLINE: Hello.")

    def test_limit_codes(self):
        self.assertEqual(tts_gemini.LIMIT_CODES, {"gemini_daily_quota": "daily", "gemini_rate_limit": "rate"})

    def test_speech_unavailable_carries_a_code(self):
        error = tts_gemini.SpeechUnavailable("gemini_voice_failed", "no audio")
        self.assertEqual((error.code, str(error)), ("gemini_voice_failed", "no audio"))


if __name__ == "__main__":
    unittest.main()

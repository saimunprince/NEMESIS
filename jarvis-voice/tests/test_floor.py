"""floor.py pure helpers: reading the <quiet>/<for-me> tag, scrubbing stray tags, questions, signals."""

from __future__ import annotations

import unittest

from jarvis_voice import floor
from jarvis_voice.floor import Signals, SpeakTagScrubber, asks, open_reply, settle_reply, signal_parts


class OpenReplyTests(unittest.TestCase):
    def test_plain_text_is_spoken(self):
        self.assertEqual(open_reply("Hello there"), ("speak", "", "Hello there"))

    def test_empty_or_unfinished_tag_waits(self):
        self.assertEqual(open_reply(""), ("wait", "", ""))
        self.assertEqual(open_reply("   "), ("wait", "", ""))
        self.assertEqual(open_reply("<qui"), ("wait", "", ""))

    def test_quiet_with_reason(self):
        self.assertEqual(open_reply("<quiet:aside>"), ("quiet", "aside", ""))
        self.assertEqual(open_reply("  <QUIET media>"), ("quiet", "media", ""))
        self.assertEqual(open_reply("<quiet>"), ("quiet", "other", ""))

    def test_for_me_tag_is_removed(self):
        self.assertEqual(open_reply("<for-me> Yes sir"), ("speak", "", "Yes sir"))
        self.assertEqual(open_reply("<for_me/>Okay"), ("speak", "", "Okay"))

    def test_other_tags_are_spoken_as_is(self):
        self.assertEqual(open_reply("<b>bold</b>"), ("speak", "", "<b>bold</b>"))

    def test_long_unclosed_text(self):
        long_quiet = "<quiet because they are talking to someone else"
        self.assertEqual(open_reply(long_quiet)[0], "quiet")
        long_other = "<" + "x" * floor.TAG_LIMIT
        self.assertEqual(open_reply(long_other), ("speak", "", long_other))


class SettleReplyTests(unittest.TestCase):
    def test_decided_already(self):
        self.assertEqual(settle_reply("Hi", at_end=True), ("speak", "", "Hi"))

    def test_nothing_said(self):
        self.assertEqual(settle_reply("", at_end=True), ("quiet", "other", ""))
        self.assertEqual(settle_reply("", at_end=False), ("speak", "", ""))

    def test_cut_tags(self):
        self.assertEqual(settle_reply("<quiet:se", at_end=True), ("quiet", "other", ""))
        self.assertEqual(settle_reply("<quiet:self", at_end=True), ("quiet", "self", ""))
        self.assertEqual(settle_reply("<for-m", at_end=True), ("speak", "", ""))


class ScrubberTests(unittest.TestCase):
    def test_removes_whole_stray_tags(self):
        scrub = SpeakTagScrubber()
        self.assertEqual(scrub.feed("Tell me.</for-me> Done"), "Tell me. Done")

    def test_tag_split_across_chunks(self):
        scrub = SpeakTagScrubber()
        self.assertEqual(scrub.feed("What do you need?</for"), "What do you need?")
        self.assertEqual(scrub.feed("-me>"), "")

    def test_other_angle_text_passes(self):
        scrub = SpeakTagScrubber()
        self.assertEqual(scrub.feed("2 < 3 and 5 > 4"), "2 < 3 and 5 > 4")
        self.assertEqual(scrub.feed("a <b"), "a <b")

    def test_flush_drops_a_held_partial_tag(self):
        scrub = SpeakTagScrubber()
        self.assertEqual(scrub.feed("Bye <for"), "Bye ")
        scrub.flush()
        self.assertEqual(scrub.feed("next"), "next")


class AsksTests(unittest.TestCase):
    def test_question_in_last_two_sentences(self):
        self.assertTrue(asks("Which time should I set? Just tell me the time."))
        self.assertTrue(asks("Shall I open it?"))
        self.assertTrue(asks("কখন করব؟"))

    def test_no_question(self):
        self.assertFalse(asks(""))
        self.assertFalse(asks("Done. Opened it."))
        self.assertFalse(asks("Was it fine? I opened it. Then I closed it."))
        self.assertFalse(asks("[curious?] I opened it."))  # bracket stage directions are ignored


class SignalPartsTests(unittest.TestCase):
    def test_nothing_known(self):
        self.assertEqual(signal_parts(None), [])
        self.assertEqual(signal_parts(Signals()), [])

    def test_all_parts(self):
        parts = signal_parts(Signals(app="chrome", title="YouTube", mic_apps=["zoom"], video=True))
        self.assertEqual(parts[0], 'on screen: "YouTube" in chrome')
        self.assertEqual(parts[1], "also using the microphone: zoom")
        self.assertIn("video", parts[2])

    def test_own_window_wins(self):
        self.assertEqual(signal_parts(Signals(app="jarvis", title="x", own_window=True)), ["on screen: your own window"])
        self.assertEqual(signal_parts(Signals(app="code")), ["on screen: a window in code"])


if __name__ == "__main__":
    unittest.main()

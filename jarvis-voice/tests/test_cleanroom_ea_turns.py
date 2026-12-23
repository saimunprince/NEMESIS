"""Clean-room (engine-a) black-box tests for jarvis_voice.turns and the package version.

Public API only (sounds_finished, EMPTY_TURN_CUE, the push-to-talk limits, __version__).
See docs/cleanroom/engine-a.md, sections "turns" and "__init__".
"""

from __future__ import annotations

import unittest

import jarvis_voice
from jarvis_voice import turns


class SoundsFinishedTest(unittest.TestCase):
    def test_marks_of_other_scripts_end_a_sentence(self):
        for text in ("আমি ঠিক আছি।", "کیا حال ہے؟", "ٹھیک ہے۔", "好的。", "本当？", "Wow！"):
            with self.subTest(text=text):
                self.assertTrue(turns.sounds_finished(text))

    def test_a_closing_bracket_after_the_mark_is_fine(self):
        self.assertTrue(turns.sounds_finished("He said (yes.)"))
        self.assertTrue(turns.sounds_finished("“Done.”  "))

    def test_ellipsis_and_empty_are_not_finished(self):
        for text in ("", "   ", "Well…", "So...", 'He said "wait..."'):
            with self.subTest(text=text):
                self.assertFalse(turns.sounds_finished(text))

    def test_one_word_answers_in_bangla_and_roman(self):
        for text in ("হ্যাঁ", "না", "ঠিক আছে", "thik ache", "Haa", "jee", "OKAY", "thank you", "dhonnobad"):
            with self.subTest(text=text):
                self.assertTrue(turns.sounds_finished(text))
        for text in ("Haan,", "ar", "kintu", "yes but"):
            with self.subTest(text=text):
                self.assertFalse(turns.sounds_finished(text))

    def test_none_is_not_finished(self):
        self.assertFalse(turns.sounds_finished(None))  # type: ignore[arg-type]


class ConstantsTest(unittest.TestCase):
    def test_empty_turn_cue_is_exact(self):
        self.assertEqual(turns.EMPTY_TURN_CUE, "[jarvis:empty-turn]")

    def test_push_to_talk_limits(self):
        self.assertEqual(turns.EMPTY_GRACE_SECS, 1.5)
        self.assertEqual(turns.STUCK_INTERIM_SECS, 2.5)
        self.assertEqual(turns.CLIP_TEXT_WAIT_SECS, 2.0)
        self.assertEqual(turns.CLIP_PENDING_MAX_SECS, 35.0)

    def test_package_version(self):
        self.assertEqual(jarvis_voice.__version__, "0.1.0")


if __name__ == "__main__":
    unittest.main()

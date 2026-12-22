"""Voice directions the brain writes in square brackets are never spoken, in any language.

A Bangla direction ("[কণ্ঠ শান্ত এবং মার্জিত]") used to be read out and shown under the orb.
"""

from __future__ import annotations

import unittest

from jarvis_voice.tts_gemini import split_directions


class DirectionsTest(unittest.TestCase):
    def test_a_bangla_direction_is_a_style_not_words(self):
        parts, style = split_directions("[কণ্ঠ শান্ত এবং মার্জিত] আপনি জানিয়েছিলেন যে সোমবার পরীক্ষা।", "")
        self.assertEqual(parts, [("কণ্ঠ শান্ত এবং মার্জিত", "আপনি জানিয়েছিলেন যে সোমবার পরীক্ষা।")])
        self.assertEqual(style, "কণ্ঠ শান্ত এবং মার্জিত")

    def test_english_directions_and_sounds_as_before(self):
        parts, _ = split_directions("[soft and slow] Sir... [sigh] afsos hai. [steady] Main yahin hoon.", "")
        self.assertEqual(parts, [("soft and slow", "Sir... <sigh> afsos hai."), ("steady", "Main yahin hoon.")])

    def test_brackets_that_are_text_stay_text(self):
        for text in ("Pick [1, 2, 3] now.", "Solve [x + y] first.", "Code [a_b] here.", "Room [৫] please."):
            parts, _ = split_directions(text, "")
            self.assertEqual(len(parts), 1, text)
            self.assertEqual(parts[0][0], "", text)


if __name__ == "__main__":
    unittest.main()

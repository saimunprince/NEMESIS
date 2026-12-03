"""`[for-me]` (square brackets) is scrubbed like `<for-me>` — the owner saw it leak into chat."""
import unittest

from jarvis_voice.floor import SpeakTagScrubber


class SquareForMe(unittest.TestCase):
    def test_square_and_angle_tags_are_removed(self):
        for text in ("[for-me] hi", "<for-me> hi", "hi [/for-me]", "hi </for-me>"):
            scrub = SpeakTagScrubber()
            out = scrub.feed(text)
            scrub.flush()
            self.assertNotIn("for-me", out.lower(), text)
            self.assertIn("hi", out)


if __name__ == "__main__":
    unittest.main()

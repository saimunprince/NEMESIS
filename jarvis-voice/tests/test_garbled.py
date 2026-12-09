# Ported from the owner's ERIX repo (tests/test_garbled.py), adapted to unittest + JARVIS's speakers.
"""garbled.py: refusing to SAY something that isn't language — never silencing Banglish.

Most of this is the false-positive suite, because that is where the real risk lives.
Run (from jarvis-voice/):  python -m unittest tests.test_garbled -v
"""

from __future__ import annotations

import ast
import asyncio
import inspect
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import garbled as g  # noqa: E402
from jarvis_voice.garbled import GLUE_REPEATS, MIN_WORDS, garbled, safe_to_say, speakable  # noqa: E402


class NeverFlagged(unittest.TestCase):
    def test_their_own_language_is_never_flagged(self):
        for text in ("ami ekhoni ashchi mama, kaj ta sesh kore felo ekdom",
                     "tumi kemon acho? ami valo achi, tomar khobor ki bolo",
                     "phone e youtube kholo, tarpor lofi search koro ar play koro",
                     "amar jonno ekta timer set koro panch minuter",
                     "Assalamu Walaikum sir, apnar report ta ready ache ekhon",
                     "আমি এখনই আসছি, কাজটা শেষ করে ফেলো, তারপর দেখব",
                     "তুমি কেমন আছো? আমি ভালো আছি, তোমার খবর কী বলো"):
            self.assertEqual(garbled(text), "", text)

    def test_ordinary_english_is_never_flagged(self):
        for text in ("The billing webhook failed twice this morning and once last night.",
                     "That function returns early when the list is empty, which is the bug.",
                     "I found three episodes about rate limiting in the last two weeks."):
            self.assertEqual(garbled(text), "", text)

    def test_short_replies_are_never_judged(self):
        for text in ("ok", "achcha", "hmm thik ache", "yes", "", "   ", "na", "done sir"):
            self.assertEqual(garbled(text), "", text)

    def test_natural_repetition_and_laughter_are_not_degeneracy(self):
        for text in ("haha hahaha ha ha ha that is funny sir", "na na na na thik ache ami bujhechi", "ok ok ok ok fine",
                     "Hahahahahaha, that one was good sir!", "Mmmmmmmmmm, let me think about it for a bit."):
            self.assertEqual(garbled(text), "", text)


class Caught(unittest.TestCase):
    def test_a_token_loop_is_caught(self):
        self.assertIn("distinct", garbled("the the the the the the the the the the the the"))

    def test_a_glued_word_is_caught(self):
        self.assertIn("repeated", garbled("systemsystemsystem tokentokentoken andandand more"))

    def test_a_glued_word_needs_no_sample_size(self):
        self.assertNotEqual(garbled("systemsystemsystem"), "")
        self.assertLess(len("systemsystemsystem".split()), MIN_WORDS)

    def test_it_works_in_bangla_script_too(self):
        self.assertNotEqual(garbled("চলচলচলচলচলচলচলচল"), "")

    def test_a_normal_long_word_is_not_glued(self):
        self.assertEqual(garbled("The implementation documentation was comprehensive and unambiguous throughout"), "")
        self.assertGreaterEqual(GLUE_REPEATS, 3)

    def test_the_reason_is_specific(self):
        self.assertIn("'system'", garbled("systemsystemsystem more words here now"))


class HowItJudges(unittest.TestCase):
    def test_no_dictionary_is_consulted(self):
        tree = ast.parse(inspect.getsource(g))
        docstring = tree.body[0].value if isinstance(tree.body[0], ast.Expr) else None
        banned = {"wordlist", "nltk", "spacy", "langdetect", "vocab"}
        for node in ast.walk(tree):
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                mod = getattr(node, "module", None) or node.names[0].name
                self.assertIn(mod, ("re", "__future__", "loguru"), mod)
            if isinstance(node, ast.Constant) and isinstance(node.value, str) and node is not docstring:
                self.assertFalse(banned & set(node.value.lower().split()), node.value[:40])

    def test_it_judges_and_never_rewrites(self):
        ok, reason = safe_to_say("systemsystemsystem tokentoken andandand more")
        self.assertFalse(ok)
        self.assertTrue(reason)
        self.assertEqual(safe_to_say("ami ekhoni ashchi mama, kaj ta sesh kore felo"), (True, ""))

    def test_a_broken_judge_never_mutes_jarvis(self):
        from unittest import mock

        with mock.patch.object(g, "garbled", side_effect=RuntimeError("boom")):
            self.assertTrue(speakable("anything at all"))
        before = g.refused_count
        self.assertFalse(speakable("systemsystemsystem"))
        self.assertEqual(g.refused_count, before + 1)


class TheSpeakersRefuse(unittest.TestCase):
    """The gate sits before both speakers (tts_gemini.py, offline_voice.py), and can be switched off."""

    def _run(self, gen) -> list:
        async def collect():
            return [frame async for frame in gen]

        return asyncio.run(collect())

    def test_cloud_voice(self):
        try:
            from jarvis_voice.tts_gemini import GeminiDirectedTTSService
        except ImportError as error:  # pragma: no cover
            self.skipTest(f"pipecat missing: {error}")

        class Speaker:
            def __init__(self):
                self.lines: list[str] = []

            async def check(self):
                return None

            async def speak(self, text, style):
                self.lines.append(text)
                yield b"\x00\x00" * 10

            async def new_reply(self):
                return None

            async def close(self):
                return None

        for on in (True, False):
            speaker = Speaker()
            service = GeminiDirectedTTSService(speaker=speaker, garbled_filter=on)
            self._run(service._run_genai_tts("systemsystemsystem tokentokentoken", "c1"))
            self._run(service._run_genai_tts("Ami ekhoni ashchi, ek minute.", "c2"))
            expected = ["Ami ekhoni ashchi, ek minute."] if on else ["systemsystemsystem tokentokentoken", "Ami ekhoni ashchi, ek minute."]
            self.assertEqual(speaker.lines, expected, on)

    def test_offline_voice(self):
        try:
            from jarvis_voice import offline_voice
        except ImportError as error:  # pragma: no cover
            self.skipTest(f"offline voice missing: {error}")
        from unittest import mock

        service = offline_voice.OfflineTTSService()
        with mock.patch.object(offline_voice, "speakable_pieces", side_effect=AssertionError("must not be reached")):
            self.assertEqual(self._run(service.run_tts("systemsystemsystem tokentokentoken", "c1")), [])


if __name__ == "__main__":
    unittest.main()

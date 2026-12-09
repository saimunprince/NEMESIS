# Ported from the owner's zoya repo (tests/test_she_asks_instead_of_guessing.py), adapted.
"""unheard.py: a turn that carried no speech never becomes an action; reads still run.

Run (from jarvis-voice/):  python -m unittest tests.test_unheard -v
"""

from __future__ import annotations

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import unheard as U  # noqa: E402

LANGS = ("bn-BD", "en-US")


class Clock:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t


class WhatFailureLooksLike(unittest.TestCase):
    def test_a_turn_carrying_nothing_is_recognised(self):
        for text in ("<noise>", "[inaudible]", "(silence)", ".", "...", "  ", "", "!?", "।",
                     "ഞാൻ കാണാം", "मोर ऑन द लिस्ट मंथली लिमिट", "a"):
            self.assertTrue(U.is_content_free(text, LANGS), text)

    def test_a_real_turn_is_never_flagged(self):
        """Shortness is how people talk: a length test would throw away half the conversation."""
        for text in ("ok", "hi", "to", "hae", "yes", "hey", "ace", "hii", "koro to", "image banao",
                     "open the note", "আমার নোট ফাইলটা খোলো", "tumi kemon acho", "Café au lait, please",
                     "জি", "Jarvis, ekta timer set koro"):
            self.assertFalse(U.is_content_free(text, LANGS), text)

    def test_hindi_counts_when_the_user_hears_hindi(self):
        self.assertTrue(U.is_content_free("मोर ऑन द लिस्ट", LANGS))
        self.assertFalse(U.is_content_free("मोर ऑन द लिस्ट", ("hi-IN", "en-US")))

    def test_no_languages_means_no_script_check(self):
        self.assertFalse(U.is_content_free("ഞാൻ കാണാം", ()))
        self.assertTrue(U.is_content_free("<noise>", ()))

    def test_it_is_not_a_length_rule(self):
        self.assertIn("Deliberately NOT a length test", U.is_content_free.__doc__ or "")

    def test_junk_input_never_raises(self):
        for junk in (None, 12345, b"bytes", object()):
            U.is_content_free(junk)  # type: ignore[arg-type]


class WhichToolsChangeThings(unittest.TestCase):
    def test_side_effects(self):
        for name in ("PowerShell", "Bash", "Write", "Edit", "mcp__jarvis__play_media", "mcp__jarvis__send_message",
                     "mcp__browser__browse_open", "mcp__browser__browse_click", "mcp__computer__click", "CronCreate",
                     "mcp__jarvis__manage_tasks", "mcp__jarvis__remember", "mcp__docs__make_word", "mcp__unknown__thing",
                     "mcp__jarvis__look_at_camera", "mcp__jarvis__end_session"):
            self.assertTrue(U.is_side_effect(name), name)

    def test_reads(self):
        for name in ("Read", "Grep", "Glob", "WebSearch", "WebFetch", "ToolSearch", "mcp__jarvis__web_search",
                     "mcp__jarvis__recall", "mcp__memory__memory_recall", "mcp__browser__browse_read",
                     "mcp__jarvis__take_screenshot", "mcp__jarvis__read_calendar", "mcp__jarvis__search_mail",
                     "mcp__docs__read_document", "mcp__self__what_can_you_do", "mcp__research__past_research",
                     "mcp__jarvis__ask_user"):
            self.assertFalse(U.is_side_effect(name), name)


class TheGuard(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()
        self.guard = U.UnheardGuard(languages=LANGS, clock=self.clock)

    def test_the_real_incident_is_now_refused(self):
        """A misheard Malayalam phrase wrote a file and opened a browser."""
        self.assertTrue(self.guard.heard("ഞാൻ കാണാം"))
        self.assertTrue(self.guard.refuses("Write", {"file_path": "C:/x/surprise.html"}))
        self.assertTrue(self.guard.refuses("mcp__browser__browse_open", {"url": "https://example.com"}))

    def test_a_read_is_not_blocked(self):
        self.guard.heard("<noise>")
        for name in ("mcp__jarvis__web_search", "Read", "mcp__jarvis__recall"):
            self.assertFalse(self.guard.refuses(name), name)

    def test_a_real_turn_lifts_it_immediately(self):
        self.guard.heard("<noise>")
        self.assertTrue(self.guard.refuses("PowerShell"))
        self.assertFalse(self.guard.heard("open notepad"))
        self.assertFalse(self.guard.refuses("PowerShell"))

    def test_it_holds_for_the_whole_noise_turn_then_a_short_window(self):
        """A slow brain may decide its tool call long after the line arrived: the turn itself is
        covered; the window runs from the turn's end."""
        self.guard.heard(".")
        self.clock.t += 30
        self.assertTrue(self.guard.refuses("PowerShell"))
        self.guard.turn_over()
        self.clock.t += U.WINDOW_SECS - 1
        self.assertTrue(self.guard.refuses("PowerShell"))
        self.clock.t += 2
        self.assertFalse(self.guard.refuses("PowerShell"))

    def test_nothing_is_blocked_when_they_have_been_heard(self):
        self.assertFalse(self.guard.refuses("PowerShell"))
        self.guard.heard("ekta file banao")
        self.guard.turn_over()
        self.assertFalse(self.guard.refuses("PowerShell"))

    def test_switched_off(self):
        guard = U.UnheardGuard(enabled=False, languages=LANGS, clock=self.clock)
        self.assertFalse(guard.heard("<noise>"))
        self.assertFalse(guard.refuses("PowerShell"))

    def test_a_broken_guard_never_wedges_a_turn(self):
        def boom():
            raise RuntimeError("boom")

        guard = U.UnheardGuard(languages=LANGS, clock=boom)
        guard.heard("<noise>")
        guard.turn_over()  # the clock raises inside: must not propagate
        self.assertFalse(guard.refuses("PowerShell"))

    def test_it_asks_rather_than_explains(self):
        self.assertIn("say it again", U.REFUSED)
        self.assertIn("say it again", U.NOTE)
        self.assertLess(len(U.REFUSED), 260)


if __name__ == "__main__":
    unittest.main()

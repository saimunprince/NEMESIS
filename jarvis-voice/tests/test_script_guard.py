"""Script guard (script_guard.py, agent_voice `_speak`): letters in a script nobody in the conversation
speaks are not said or shown; the user's own scripts, a named language and a translation keep them."""

from __future__ import annotations

import unittest

from jarvis_voice import config, script_guard

try:
    from tests.test_cov2_agent_start import BrainCase, agent, message_end, message_start, result, text_delta
except ImportError:  # run from inside tests/
    from test_cov2_agent_start import BrainCase, agent, message_end, message_start, result, text_delta  # type: ignore[no-redef]


class Guard(unittest.TestCase):
    def guard(self, *languages: str) -> script_guard.ScriptGuard:
        return script_guard.ScriptGuard(languages or ("bn-BD", "en-US"))

    def test_the_seen_slip_is_cut_and_the_english_kept(self) -> None:
        said = self.guard().feed("Checking the time now, Sir.時刻を確認しております。", "what time is it")
        self.assertEqual(said, "Checking the time now, Sir.")

    def test_bangla_banglish_english_maths_and_emoji_pass_untouched(self) -> None:
        guard = self.guard()
        for text in ("আচ্ছা, ঠিক আছে স্যার।", "ami ekhoni ashchi mama", "Café, naïve, Nguyễn — 3.14 ≈ π, Δt 👍", "১২:৩০ বাজে"):
            self.assertEqual(guard.feed(text, "hello"), text)

    def test_a_streamed_reply_is_cut_the_same_in_any_chunks(self) -> None:
        whole = "OK Sir. Привет мир, done."
        guard = self.guard()
        pieces = "".join(guard.feed(whole[i:i + 3], "status?") for i in range(0, len(whole), 3))
        self.assertEqual(pieces, self.guard().feed(whole, "status?"))
        self.assertEqual(pieces, "OK Sir.  , done.")

    def test_the_users_own_script_stays_for_that_line(self) -> None:
        guard = self.guard()
        self.assertEqual(guard.feed("東京 means Tokyo.", "東京 mane ki?"), "東京 means Tokyo.")
        # The next line is in Bangla again: the slip is cut once more.
        self.assertEqual(guard.feed("ঠিক আছে。東京", "ar kichu?"), "ঠিক আছে")

    def test_a_named_language_or_a_translation_keeps_everything(self) -> None:
        guard = self.guard()
        for line in ("How do you write Tokyo in Japanese?", "eta Hindi te translate koro", "জাপানি ভাষায় ধন্যবাদ কী?"):
            self.assertEqual(guard.feed("ありがとう / धन्यवाद", line), "ありがとう / धन्यवाद", line)

    def test_an_extra_speech_language_is_kept(self) -> None:
        self.assertEqual(self.guard("bn-BD", "en-US", "hi-IN").feed("ठीक है, Sir.", "ok?"), "ठीक है, Sir.")
        self.assertEqual(self.guard("bn-BD", "en-US").feed("ठीक है, Sir.", "ok?"), " , Sir.")

    def test_off_and_broken_both_pass_the_text(self) -> None:
        self.assertEqual(script_guard.ScriptGuard(enabled=False).feed("Sir.時刻", "x"), "Sir.時刻")
        guard = self.guard()
        guard._spoken = None  # type: ignore[assignment]  # a broken guard fails open
        self.assertEqual(guard.feed("Sir.時刻", "x"), "Sir.時刻")

    def test_on_by_default(self) -> None:
        self.assertTrue(config.Guards().script_filter)


@unittest.skipIf(agent is None, "claude_agent_sdk not installed")
class InTheBrain(BrainCase):
    async def test_the_slip_is_neither_spoken_nor_shown(self) -> None:
        brain = await self.started()
        await brain.say("what time is it now")
        await self.feed(message_start(), text_delta("Checking the time now, Sir."), text_delta("時刻を確認しております。"), *message_end(), result())
        self.assertNotIn("時", self.spoken())
        self.assertTrue(self.spoken().startswith("Checking the time now, Sir."))


if __name__ == "__main__":
    unittest.main()

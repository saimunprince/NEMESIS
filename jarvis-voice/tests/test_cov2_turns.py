"""turns.py: when the user's turn ends.

  - `sounds_finished`: did the speech-to-text write a whole sentence?
  - JarvisTurnStopStrategy: Smart Turn says "incomplete" but the written sentence is whole
    -> a short silence is enough.
  - PushToTalkStopStrategy: the app's press / release, with the empty-turn and stuck-line guards
    and the clip ears.

The strategies run for real on Pipecat's base classes. The Smart Turn model and the clock are
fakes; frames are fed the way the user aggregator feeds them.
"""

from __future__ import annotations

import asyncio
import unittest

try:
    from pipecat.audio.turn.base_turn_analyzer import EndOfTurnState
    from pipecat.clocks.system_clock import SystemClock
    from pipecat.frames.frames import (
        InterimTranscriptionFrame,
        ProposedUserStartedSpeakingFrame,
        ProposedUserStoppedSpeakingFrame,
        TranscriptionFrame,
        VADUserStartedSpeakingFrame,
        VADUserStoppedSpeakingFrame,
    )
    from pipecat.processors.frame_processor import FrameProcessorSetup
    from pipecat.utils.asyncio.task_manager import TaskManager

    from jarvis_voice import turns

    TURNS_ERROR = ""
except Exception as error:  # noqa: BLE001 — pipecat missing in this Python = skip, not fail
    turns = None
    TURNS_ERROR = f"{type(error).__name__}: {error}"

# The VAD's own silence window; Pipecat warns about any other value.
STOP_SECS = 0.2


class Clock:
    def __init__(self, at: float = 500.0) -> None:
        self.at = at

    def __call__(self) -> float:
        return self.at


class Analyzer:
    """Smart Turn stand-in: answers what the test tells it to."""

    def __init__(self, complete: bool) -> None:
        self.complete = complete
        self.params = None
        self.cleared = 0

    def set_sample_rate(self, _rate: int) -> None:
        return None

    def update_vad_start_secs(self, _secs: float) -> None:
        return None

    def append_audio(self, _audio: bytes, _speaking: bool):
        return EndOfTurnState.INCOMPLETE

    async def analyze_end_of_turn(self):
        return (EndOfTurnState.COMPLETE if self.complete else EndOfTurnState.INCOMPLETE), None

    def clear(self) -> None:
        self.cleared += 1

    async def cleanup(self) -> None:
        return None


def said(text: str, *, final: bool = True):
    return TranscriptionFrame(text=text, user_id="u", timestamp="t", finalized=final)


def interim(text: str):
    return InterimTranscriptionFrame(text=text, user_id="u", timestamp="t")


async def settle(secs: float = 0.0) -> None:
    """Let the strategy's own tasks run."""
    await asyncio.sleep(secs)
    for _ in range(5):
        await asyncio.sleep(0)


@unittest.skipIf(turns is None, f"turns.py could not be imported: {TURNS_ERROR}")
class SoundsFinishedTests(unittest.TestCase):
    def test_sentence_marks_end_a_sentence(self) -> None:
        for text in ("Baat suno.", "Acha, ek kaam karo.", "Are you there?", "Stop!", "کیا حال ہے؟", "ٹھیک ہے۔", "ঠিক আছে।", "好。", "Really？"):
            self.assertTrue(turns.sounds_finished(text), text)

    def test_closing_quotes_and_spaces_after_the_mark_are_fine(self) -> None:
        for text in ('He said "go."', "(done.)  ", "She said ‘yes.’", "«Fin.»"):
            self.assertTrue(turns.sounds_finished(text), text)

    def test_unfinished_speech_is_not_a_sentence(self) -> None:
        for text in ("", "   ", None, "So I was thinking that", "اور", "ar", "kintu", "Haan,", "open the"):
            self.assertFalse(turns.sounds_finished(text), text)

    def test_trailing_dots_mean_more_is_coming(self) -> None:
        for text in ("So I was thinking...", "And then…", 'He said "well..."', "Hmm… "):
            self.assertFalse(turns.sounds_finished(text), text)

    def test_one_word_answers_are_whole_without_a_mark(self) -> None:
        for text in ("হ্যাঁ", "না", "yes", "No", "OKAY", "thik ache", "ঠিক আছে", "thank you", " ji "):
            self.assertTrue(turns.sounds_finished(text), text)

    def test_an_answer_word_inside_a_longer_line_does_not_count(self) -> None:
        for text in ("yes but", "no I mean the other", "ok so"):
            self.assertFalse(turns.sounds_finished(text), text)


class StrategyCase(unittest.IsolatedAsyncioTestCase):
    """Sets a strategy up like the user aggregator does and records the turn ends it announces."""

    async def start(self, strategy) -> None:
        self.strategy = strategy
        self.ended: list = []

        async def on_stopped(_strategy, params) -> None:
            self.ended.append(params)
            await strategy.handle_user_turn_stopped()  # what the turn controller does next

        strategy.add_event_handler("on_user_turn_stopped", on_stopped)
        await strategy.setup(FrameProcessorSetup(clock=SystemClock(), task_manager=TaskManager(), pipeline_worker=None))
        self.addAsyncCleanup(strategy.cleanup)
        await strategy.handle_user_turn_started()


@unittest.skipIf(turns is None, f"turns.py could not be imported: {TURNS_ERROR}")
class JarvisTurnStopTests(StrategyCase):
    async def make(self, *, complete: bool, wait: float = 0.3) -> None:
        self.clock = Clock()
        self.analyzer = Analyzer(complete)
        await self.start(turns.JarvisTurnStopStrategy(turn_analyzer=self.analyzer, finished_wait_secs=wait, now=self.clock))

    async def vad_stop(self) -> None:
        await self.strategy.process_frame(VADUserStoppedSpeakingFrame(stop_secs=STOP_SECS))

    async def test_smart_turn_complete_ends_the_turn_as_soon_as_the_sentence_is_written(self) -> None:
        await self.make(complete=True)
        await self.vad_stop()
        self.assertEqual(self.ended, [])  # no words yet
        await self.strategy.process_frame(said("Open the folder"))
        self.assertEqual(len(self.ended), 1)

    async def test_incomplete_with_a_whole_sentence_ends_after_the_short_wait(self) -> None:
        await self.make(complete=False, wait=0.6)  # 0.6 s from where the silence began = 0.4 s from now
        await self.vad_stop()
        await self.strategy.process_frame(said("Baat suno."))
        await settle()
        self.assertEqual(self.ended, [], "the short wait is not over yet")
        await settle(0.55)
        self.assertEqual(len(self.ended), 1)

    async def test_the_wait_counts_from_where_the_silence_began(self) -> None:
        await self.make(complete=False, wait=30.0)
        await self.vad_stop()
        self.clock.at += 30.0  # the sentence was written late: the silence is already long enough
        await self.strategy.process_frame(said("Baat suno."))
        await settle()
        self.assertEqual(len(self.ended), 1)

    async def test_sentence_written_before_the_vad_stop_counts_too(self) -> None:
        await self.make(complete=False, wait=STOP_SECS)
        await self.strategy.process_frame(VADUserStartedSpeakingFrame())
        await self.strategy.process_frame(said("Thik ache."))
        self.assertEqual(self.ended, [])
        await self.vad_stop()
        await settle()
        self.assertEqual(len(self.ended), 1)

    async def test_one_word_answer_without_a_mark_ends_after_the_short_wait(self) -> None:
        await self.make(complete=False, wait=STOP_SECS)
        await self.vad_stop()
        await self.strategy.process_frame(said("হ্যাঁ"))
        await settle()
        self.assertEqual(len(self.ended), 1)

    async def test_incomplete_with_an_unfinished_sentence_keeps_the_turn_open(self) -> None:
        for text in ("So I was thinking that", "And then..."):
            with self.subTest(text=text):
                await self.make(complete=False, wait=STOP_SECS)
                await self.vad_stop()
                await self.strategy.process_frame(said(text))
                await settle(0.1)
                self.assertEqual(self.ended, [])

    async def test_a_sentence_not_yet_final_does_not_end_the_turn(self) -> None:
        await self.make(complete=False, wait=STOP_SECS)
        await self.vad_stop()
        await settle(0.05)  # Pipecat's own transcript wait is over
        await self.strategy.process_frame(said("Baat suno.", final=False))
        await settle(0.1)
        self.assertEqual(self.ended, [])

    async def test_user_speaking_again_cancels_the_short_wait(self) -> None:
        await self.make(complete=False, wait=0.3)
        await self.vad_stop()
        await self.strategy.process_frame(said("Baat suno."))
        await self.strategy.process_frame(VADUserStartedSpeakingFrame())
        await settle(0.25)
        self.assertEqual(self.ended, [])

    async def test_new_words_being_written_cancel_the_short_wait(self) -> None:
        await self.make(complete=False, wait=0.3)
        await self.vad_stop()
        await self.strategy.process_frame(said("Baat suno."))
        await self.strategy.process_frame(interim("aur ek"))
        await settle(0.25)
        self.assertEqual(self.ended, [])
        # The rest of the sentence arrives whole: the short wait runs again (the silence is long by now).
        self.clock.at += 1.0
        await self.strategy.process_frame(said("Baat suno. Aur ek kaam karo."))
        await settle()
        self.assertEqual(len(self.ended), 1)

    async def test_zero_wait_turns_the_second_opinion_off(self) -> None:
        await self.make(complete=False, wait=0.0)
        await self.vad_stop()
        await self.strategy.process_frame(said("Baat suno."))
        await settle(0.1)
        self.assertEqual(self.ended, [])

    async def test_cleanup_cancels_a_pending_end(self) -> None:
        await self.make(complete=False, wait=0.1)
        await self.vad_stop()
        await self.strategy.process_frame(said("Baat suno."))
        await self.strategy.cleanup()
        await settle(0.2)
        self.assertEqual(self.ended, [])

    async def test_words_without_any_vad_still_end_the_turn(self) -> None:
        await self.make(complete=False)
        await self.strategy.process_frame(said("Open the folder"))
        await settle(0.02)  # Pipecat waits a moment for more words
        self.assertEqual(len(self.ended), 1)

    async def test_the_next_turn_starts_clean(self) -> None:
        await self.make(complete=False, wait=STOP_SECS)
        await self.vad_stop()
        await self.strategy.process_frame(said("Baat suno."))
        await settle()
        self.assertEqual(len(self.ended), 1)
        self.assertEqual(self.analyzer.cleared, 1)
        # Next turn: an unfinished sentence must not ride on the last turn's verdict.
        await self.strategy.handle_user_turn_started()
        await self.strategy.process_frame(VADUserStartedSpeakingFrame())
        await self.vad_stop()
        await self.strategy.process_frame(said("So I was"))
        await settle(0.1)
        self.assertEqual(len(self.ended), 1)


@unittest.skipIf(turns is None, f"turns.py could not be imported: {TURNS_ERROR}")
class PushToTalkTests(StrategyCase):
    TICK = 0.02  # the base strategy looks again this often

    async def make(self, *, tick: float | None = None) -> None:
        self.clock = Clock()
        await self.start(turns.PushToTalkStopStrategy(timeout=self.TICK if tick is None else tick, now=self.clock))

    async def press(self) -> None:
        await self.strategy.process_frame(ProposedUserStartedSpeakingFrame())

    async def release(self) -> None:
        await self.strategy.process_frame(ProposedUserStoppedSpeakingFrame())

    async def ticks(self) -> None:
        await settle(self.TICK * 4)

    async def test_release_with_the_sentence_already_written_ends_the_turn_at_once(self) -> None:
        await self.make(tick=30.0)
        await self.press()
        await self.strategy.process_frame(said("Open the folder."))
        self.assertEqual(self.ended, [])  # still holding the key
        await self.release()
        self.assertEqual(len(self.ended), 1)
        self.assertTrue(self.ended[0].enable_user_speaking_frames)

    async def test_sentence_written_after_the_release_ends_the_turn(self) -> None:
        await self.make()
        await self.press()
        await self.release()
        self.assertEqual(self.ended, [])
        await self.strategy.process_frame(said("Open the folder."))
        await self.ticks()
        self.assertEqual(len(self.ended), 1)

    async def test_nothing_ends_while_the_key_is_held(self) -> None:
        await self.make()
        await self.press()
        await self.strategy.process_frame(said("Open the folder."))
        self.clock.at += 60
        await self.ticks()
        self.assertEqual(self.ended, [])

    async def test_empty_turn_is_closed_after_the_grace(self) -> None:
        await self.make()
        await self.press()
        await self.release()
        self.clock.at += turns.EMPTY_GRACE_SECS - 0.1
        await self.ticks()
        self.assertEqual(self.ended, [], "the sentence may still be on its way")
        self.clock.at += 0.1
        await self.ticks()
        self.assertEqual(len(self.ended), 1)

    async def test_a_line_stuck_as_interim_is_taken_after_its_limit(self) -> None:
        await self.make()
        await self.press()
        await self.strategy.process_frame(said("Open the"))
        await self.strategy.process_frame(interim("fol"))
        await self.release()
        self.clock.at += turns.STUCK_INTERIM_SECS - 0.1
        await self.ticks()
        self.assertEqual(self.ended, [])
        self.clock.at += 0.1
        await self.ticks()
        self.assertEqual(len(self.ended), 1)

    async def test_pressing_again_before_the_grace_keeps_the_turn(self) -> None:
        await self.make()
        await self.press()
        await self.release()
        await self.press()
        self.clock.at += 60
        await self.ticks()
        self.assertEqual(self.ended, [])

    async def test_grace_restarts_with_each_turn(self) -> None:
        await self.make()
        await self.press()
        await self.release()
        self.clock.at += 60
        await self.ticks()
        self.assertEqual(len(self.ended), 1)
        await self.strategy.handle_user_turn_started()
        await self.ticks()
        self.assertEqual(len(self.ended), 1, "a new turn nobody released is not an empty turn")

    # ── Clip ears: the whole clip is written after the release ───────────────

    async def test_clip_being_written_is_not_an_empty_turn(self) -> None:
        await self.make()
        await self.press()
        await self.release()
        self.strategy.clip_pending()
        self.clock.at += 10
        await self.ticks()
        self.assertEqual(self.ended, [])

    async def test_empty_clip_ends_the_turn_at_once(self) -> None:
        await self.make(tick=30.0)
        await self.press()
        await self.release()
        self.strategy.clip_pending()
        await self.strategy.clip_done(False)
        self.assertEqual(len(self.ended), 1)

    async def test_clip_sentence_ends_the_turn_the_moment_it_arrives(self) -> None:
        await self.make(tick=30.0)
        await self.press()
        await self.release()
        self.strategy.clip_pending()
        await self.strategy.clip_done(True)
        self.assertEqual(self.ended, [], "words were found; the sentence is on its way")
        await self.strategy.process_frame(said("Open the folder."))
        self.assertEqual(len(self.ended), 1)

    async def test_clip_words_found_but_never_delivered_ends_as_empty_after_the_wait(self) -> None:
        await self.make()
        await self.press()
        await self.release()
        self.strategy.clip_pending()
        await self.strategy.clip_done(True)
        self.clock.at += turns.CLIP_TEXT_WAIT_SECS - 0.1  # already past the empty-turn grace
        await self.ticks()
        self.assertEqual(self.ended, [])
        self.clock.at += 0.2
        await self.ticks()
        self.assertEqual(len(self.ended), 1)

    async def test_a_clip_that_never_reports_back_stops_holding_the_turn(self) -> None:
        await self.make()
        await self.press()
        await self.release()
        self.strategy.clip_pending()
        self.clock.at += turns.CLIP_PENDING_MAX_SECS - 1
        await self.ticks()
        self.assertEqual(self.ended, [])
        self.clock.at += 1
        await self.ticks()
        self.assertEqual(len(self.ended), 1)

    async def test_turn_waits_for_every_clip(self) -> None:
        await self.make(tick=30.0)
        await self.press()
        await self.release()
        self.strategy.clip_pending()
        self.strategy.clip_pending()
        await self.strategy.clip_done(False)
        self.assertEqual(self.ended, [])
        await self.strategy.clip_done(False)
        self.assertEqual(len(self.ended), 1)

    async def test_clip_sentence_waits_for_the_other_clip(self) -> None:
        await self.make(tick=30.0)
        await self.press()
        await self.release()
        self.strategy.clip_pending()
        self.strategy.clip_pending()
        await self.strategy.clip_done(True)
        await self.strategy.process_frame(said("Open the folder"))
        self.assertEqual(self.ended, [])
        await self.strategy.clip_done(False)  # the second clip was silence: the first one's words go
        self.assertEqual(len(self.ended), 1)

    async def test_empty_clip_while_the_key_is_down_again_ends_nothing(self) -> None:
        await self.make(tick=30.0)
        await self.press()
        await self.release()
        self.strategy.clip_pending()
        await self.press()
        await self.strategy.clip_done(False)
        self.assertEqual(self.ended, [])

    async def test_without_clip_ears_a_late_sentence_waits_for_more(self) -> None:
        # Streaming ears can send a sentence in pieces: no instant end on the first piece.
        await self.make(tick=30.0)
        await self.press()
        await self.release()
        await self.strategy.process_frame(said("Open the"))
        self.assertEqual(self.ended, [])


if __name__ == "__main__":
    unittest.main()

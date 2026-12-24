"""Written from docs/cleanroom/engine-a.md (clean-room, 24 Dec 2026).

When is the user's turn over?

Conversation mode: Pipecat's Smart Turn judges from the voice whether the user finished. It is
trained mostly on English and often calls short Bangla, Urdu or Hindi lines unfinished, and the
turn then waits out the long silence limit. A second opinion fixes that: Google's transcript only
ends with a sentence mark when the sentence is whole. If Smart Turn says "incomplete" but the text
sounds finished (or is a one-word answer), a short silence is enough.

Push-to-talk: the app reports press and release. PushToTalkStopStrategy adds guards for a turn
with no words, a sentence stuck half-written, and the clip ears (one transcription per press).
"""

from __future__ import annotations

import time
import re
import copy
import asyncio

# Pipecat pieces: two stop strategies to extend and the frames they look at.
from pipecat.turns.user_stop.turn_analyzer_user_turn_stop_strategy import TurnAnalyzerUserTurnStopStrategy
from pipecat.turns.user_stop.external_user_turn_stop_strategy import ExternalUserTurnStopStrategy
from pipecat.frames.frames import (
    TranscriptionFrame,
    InterimTranscriptionFrame,
    ProposedUserStoppedSpeakingFrame,
    ProposedUserStartedSpeakingFrame,
)
from loguru import logger

# The words the brain sees for a push-to-talk press that brought no words.
EMPTY_TURN_CUE = "[jarvis:empty-turn]"

# Why a turn ended, as written in the log.
WHY_SMART = "Smart Turn said complete"
WHY_GOOGLE = "Smart Turn said incomplete, Google's sentence is complete"
WHY_SILENCE = "Smart Turn said incomplete, the silence limit passed"
WHY_TEXT_ONLY = "VAD did not catch speech, transcript only"
WHY_OUTSIDE = "5 s watchdog / from outside"

# Push-to-talk waits, in seconds.
EMPTY_GRACE_SECS = 1.5
STUCK_INTERIM_SECS = 2.5
# Clip ears: a short wait after a clip's words arrive, and a cap on waiting for a clip at all.
CLIP_TEXT_WAIT_SECS = 2.0
CLIP_PENDING_MAX_SECS = 35.0


# Closing quotes and brackets that may follow the last mark of a sentence.
_CLOSERS = "'\")\\]»”’"
_SENTENCE_END = re.compile(rf"[.!?؟۔।！？。][\s{_CLOSERS}]*$")
# A sentence that trails off is not finished, even though it ends in dots.
_TRAILING_OFF = re.compile(rf"(?:\.\.\.|…)[\s{_CLOSERS}]*$")

# Whole-line short answers in Banglish, English and Bangla script.
_ANSWERS_LATIN = (
    r"ha+", r"hae", r"hya+", r"ji", r"jee", r"na+", r"nah", r"nai", r"thik", r"thik\s+ache",
    r"ach{1,2}a+", r"ok", r"okay", r"yes", r"yeah", r"yep", r"no", r"nope", r"obosshoi",
    r"oboshshoi", r"dhonnobad", r"thanks", r"thank\s+you",
)
_ANSWERS_BANGLA = (
    r"হ্যাঁ", r"হুম", r"জি", r"না", r"নাহ", r"ঠিক", r"ঠিক\s+আছে", r"আচ্ছা", r"অবশ্যই", r"ধন্যবাদ",
)
_ONE_WORD_ANSWER = re.compile("(?:" + "|".join(_ANSWERS_LATIN + _ANSWERS_BANGLA) + ")", re.IGNORECASE)


def sounds_finished(text):
    """True when the transcript reads as a whole sentence or a complete short answer."""
    if not isinstance(text, str):
        return False
    line = text.strip()
    if line == "" or _TRAILING_OFF.search(line) is not None:
        return False
    return _SENTENCE_END.search(line) is not None or _ONE_WORD_ANSWER.fullmatch(line) is not None


async def _cancel_with(cancel, task):
    """Cancel a helper task unless it is the one running right now."""
    if task is not None and task is not asyncio.current_task():
        await cancel(task)


class JarvisTurnStopStrategy(TurnAnalyzerUserTurnStopStrategy):
    """Smart Turn, plus a short wait when Google's sentence is already whole."""

    def __init__(self, *, finished_wait_secs=1.2, now=time.monotonic, **kwargs):
        super().__init__(**kwargs)
        self._now = now
        self.finished_wait_secs = finished_wait_secs
        self._early = None
        self._forget()

    def _forget(self):
        # Notes about the turn in progress; reset at every turn boundary.
        self._chars = 0
        self._why = ""
        self._reported = False
        self._vad_stop_seen = False
        self._verdict = None
        self._silence_from = None

    def _second_opinion_fits(self):
        if self.finished_wait_secs <= 0 or self._verdict != "incomplete":
            return False
        if not self._vad_stopped or self._vad_user_speaking:
            return False
        return bool(self._transcript_finalized) and sounds_finished(self._text)

    async def _maybe_start_early(self):
        if self._early is None and self._second_opinion_fits():
            self._early = self.task_manager.create_task(self._end_early(), f"{self}::early_end")

    async def _end_early(self):
        start = self._now() if self._silence_from is None else self._silence_from
        left = start + self.finished_wait_secs - self._now()
        await asyncio.sleep(left if left > 0 else 0.0)
        self._early = None
        if self._second_opinion_fits():
            self._why = WHY_GOOGLE
            await self.report_user_turn_stopped()

    async def _cancel_early(self):
        pending = self._early
        self._early = None
        await _cancel_with(self.task_manager.cancel_task, pending)

    async def _discard_pending_end_of_turn(self):
        await super()._discard_pending_end_of_turn()
        await self._cancel_early()
        self._verdict = None

    async def _handle_vad_user_stopped_speaking(self, frame):
        self._vad_stop_seen = True
        self._silence_from = self._now() - frame.stop_secs
        already = self._reported
        await super()._handle_vad_user_stopped_speaking(frame)
        if self._reported and not already:
            # Smart Turn ended the turn on this very pause.
            return
        self._verdict = "complete" if self._turn_complete else "incomplete"
        await self._maybe_start_early()

    async def _handle_transcription(self, frame):
        self._chars += len(frame.text.strip())
        await super()._handle_transcription(frame)
        await self._maybe_start_early()

    async def _handle_transcription_finalized(self):
        await super()._handle_transcription_finalized()
        await self._maybe_start_early()

    async def process_frame(self, frame):
        await super().process_frame(frame)
        if isinstance(frame, InterimTranscriptionFrame):
            # More words are coming: the sentence was not whole after all.
            await self._cancel_early()

    def _reason(self):
        if self._why:
            return self._why
        if self._verdict == "incomplete":
            return WHY_SILENCE
        return WHY_SMART if self._vad_stop_seen else WHY_TEXT_ONLY

    async def report_user_turn_stopped(self, **kwargs):
        self._why = self._reason()
        self._reported = True
        await super().report_user_turn_stopped(**kwargs)

    def _log_turn_end(self):
        reason = self._why if self._reported else WHY_OUTSIDE
        if self._silence_from is not None:
            gap = round((self._now() - self._silence_from) * 1000)
            moment = f"{gap} ms after the silence began"
        else:
            moment = "VAD did not catch a silence"
        logger.info(f"Turn ended: {moment} — {reason} ({self._chars} chars)")

    async def handle_user_turn_started(self):
        await super().handle_user_turn_started()
        self._forget()

    async def handle_user_turn_stopped(self):
        self._log_turn_end()
        await super().handle_user_turn_stopped()
        self._forget()

    async def cleanup(self):
        await self._cancel_early()
        await super().cleanup()


class PushToTalkStopStrategy(ExternalUserTurnStopStrategy):
    """The app's press/release, guarded against empty and stuck turns; knows about clip ears."""

    def __init__(self, *, now=time.monotonic, **kwargs):
        super().__init__(**kwargs)
        self._now = now
        self.clip_mode = False
        self._clips_pending = 0
        self._pending_since = 0.0
        self._released_at = None
        self._heard_at = None
        self._watcher = None
        self._why = ""

    def _clip_waiting(self, moment):
        if self._clips_pending <= 0:
            return False
        return moment - self._pending_since < CLIP_PENDING_MAX_SECS

    def clip_pending(self):
        self._clips_pending += 1
        self._pending_since = self._now()
        self.clip_mode = True

    async def clip_done(self, heard):
        self._clips_pending = self._clips_pending - 1 if self._clips_pending > 0 else 0
        if heard:
            self._heard_at = self._now()
            return
        undecided = self._released_at is not None and not self._user_speaking and not self._decided
        if self._clips_pending == 0 and undecided:
            await self._finish("sentence" if self._text else "empty turn")

    async def _finish(self, why):
        self._why = why
        await self._report_user_turn_stopped()

    async def _report_user_turn_stopped(self):
        label = self._why or "sentence"
        logger.info(f"Push-to-talk: turn ended ({label}, {len(self._text)} chars)")
        await super()._report_user_turn_stopped()

    async def _maybe_report_user_turn_stopped(self):
        if not self._clip_waiting(self._now()):
            await super()._maybe_report_user_turn_stopped()

    def _verdict_after_release(self, moment):
        """Which guard ends the turn now, or None to keep waiting."""
        waited = moment - self._released_at
        if not self._text:
            return "empty turn" if waited >= EMPTY_GRACE_SECS else None
        if not self._seen_interim_results:
            return "sentence"
        return "stuck interim sentence" if waited >= STUCK_INTERIM_SECS else None

    async def _check_rules(self):
        if self._released_at is None or self._decided or self._user_speaking:
            return
        moment = self._now()
        if self._clip_waiting(moment):
            return
        if self._heard_at is not None and moment - self._heard_at < CLIP_TEXT_WAIT_SECS:
            return
        why = self._verdict_after_release(moment)
        if why is not None:
            await self._finish(why)

    async def _watch(self):
        while self._released_at is not None and not self._decided:
            await asyncio.sleep(self._timeout)
            await self._check_rules()

    def _start_watcher(self):
        if self._decided or self._watcher is not None:
            return
        job = self.create_task(self._watch(), f"{self}::release_watch")
        job.add_done_callback(self._watcher_ended)
        self._watcher = job

    def _watcher_ended(self, job):
        if job is self._watcher:
            self._watcher = None

    async def _stop_watcher(self):
        job = self._watcher
        self._watcher = None
        await _cancel_with(self.cancel_task, job)

    async def process_frame(self, frame):
        if isinstance(frame, ProposedUserStoppedSpeakingFrame):
            self._released_at = self._now()
            await super().process_frame(frame)
            self._start_watcher()
            return
        if isinstance(frame, ProposedUserStartedSpeakingFrame):
            await super().process_frame(frame)
            await self._stop_watcher()
            self._released_at = None
            return
        if isinstance(frame, TranscriptionFrame) and frame.finalized and not self.clip_mode:
            # Streaming ears send a sentence in pieces: treat each piece as unfinished.
            frame = copy.copy(frame)
            frame.finalized = False
        await super().process_frame(frame)

    async def _turn_boundary(self):
        await self._stop_watcher()
        self._why = ""
        self._heard_at = None
        self._released_at = None

    async def handle_user_turn_started(self):
        await super().handle_user_turn_started()
        await self._turn_boundary()

    async def handle_user_turn_stopped(self):
        await super().handle_user_turn_stopped()
        await self._turn_boundary()

    async def cleanup(self):
        await self._stop_watcher()
        await super().cleanup()

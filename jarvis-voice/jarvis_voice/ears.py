"""Written from docs/cleanroom/engine-a.md (clean-room, 24 Dec 2026).

Listening for the conversation, built so it does not break. A Google Live transcription
connection (a "line") lives about ten minutes, warns with `go_away` near its end and drops after a
minute without audio. Pipecat's own GeminiSTTService keeps one line and treats its end as a fatal
ears error. This service instead:

- opens a standby line before the active one gets old and moves the microphone over in a quiet
  moment (or, late, at a pause or between words), so no word is lost or written twice;
- keeps the last 45 s of audio and, when a line breaks, opens a new one and replays what was not
  transcribed yet;
- sends Google only the stretches where someone speaks (a small Silero VAD "gate"), because every
  second sent is billed, silence included;
- moves to the user's spare Gemini key when the key in use hits its limit.
"""

from __future__ import annotations

import math
import time
import asyncio
from typing import Any
from collections import deque
from dataclasses import dataclass

import numpy as np
from loguru import logger
from google.genai.types import Blob

from pipecat.services.google.gemini_live.stt import GeminiSTTService
from pipecat.processors.frame_processor import FrameDirection
from pipecat.frames.frames import VADUserStoppedSpeakingFrame, VADUserStartedSpeakingFrame, Frame

from jarvis_voice import errors

# Line age (s): prepare a replacement, ...
ROTATE_AFTER_SECS = 420
# ... switch at the next pause between sentences, ...
FORCE_AFTER_SECS = 540
# ... or switch whatever is happening.
HARD_AFTER_SECS = 555
# After go_away: force the switch when this much is left; assume this much when Google says nothing.
GO_AWAY_MARGIN_SECS = 10.0
GO_AWAY_DEFAULT_SECS = 30.0
# The turn VAD silent this long counts as a quiet moment.
QUIET_SECS = 0.6
# Audio from just before "now" handed to a new line: normally, and at a sentence pause.
PREROLL_SECS = 0.5
PAUSE_PREROLL_SECS = 0.1
# How long an unfinished sentence may keep a moment from counting as quiet.
FINAL_WAIT_SECS = 4.0
# The longest running sentence that is replayed from its start.
REPLAY_MAX_SECS = 30.0
# Seconds of audio kept in memory.
RING_SECS = 45.0
# A line without audio for this long gets this much silence as a ping.
IDLE_PING_SECS = 10.0
PING_AUDIO_SECS = 0.1
# A retiring line closes this long after its last words, and never later than the second value.
RETIRE_GRACE_SECS = 2.0
RETIRE_MAX_SECS = 8.0
# Standby lines: retry after a failed open, replace when this old.
STANDBY_RETRY_SECS = 5.0
STANDBY_MAX_AGE_SECS = 240
# Opening one line.
CONNECT_TIMEOUT_SECS = 15.0
# Waits before each reconnect attempt after a break.
RECOVER_DELAYS_SECS = (0.0, 0.5, 1.0, 2.0, 4.0, 8.0)
# Replayed audio goes out in pieces of this length.
REPLAY_CHUNK_SECS = 0.1
# A gap between words: quieter than this RMS, or than this share of the running speech level.
GAP_FLOOR_RMS = 200.0
GAP_SPEECH_RATIO = 0.2
# Longest wait for such a gap.
SPLIT_WAIT_SECS = 10.0
# User silent with a sentence still open: nudge Google after this; stuck if nothing after this.
NUDGE_AFTER_SECS = 1.0
STALL_AFTER_SECS = 2.5
# At most one stuck-line restart per this many seconds.
STALL_COOLDOWN_SECS = 30.0
# The supervisor looks this often.
TICK_SECS = 0.2

_HARD_LEFT_SECS = 4.0     # this close to a go_away deadline counts as the hard limit
_SPLIT_LEFT_SECS = 3.0    # a split must happen at least this long before the deadline
_OPEN_TEXT_LOOKBACK = 1.5  # an open sentence is replayed from a little before it began
_CLOSE_WAIT_SECS = 2.0
_DEFAULT_RATE = 16000

# Timing constants copied onto each service (lower-case names) so tests can shrink them.
_TIMING = (
    "tick_secs", "quiet_secs", "ring_secs", "preroll_secs", "final_wait_secs", "idle_ping_secs",
    "replay_max_secs", "split_wait_secs", "nudge_after_secs", "stall_after_secs",
    "stall_cooldown_secs", "retire_grace_secs", "retire_max_secs", "standby_retry_secs",
    "connect_timeout_secs", "recover_delays_secs", "go_away_margin_secs", "rotate_after_secs",
    "force_after_secs", "hard_after_secs",
)


# ── Small helpers ────────────────────────────────────────────────────────────


def _seconds(raw):
    """A go_away `time_left` ("59s", "1.5 s" or a number) in seconds; None when unreadable."""
    if raw is None:
        return None
    if isinstance(raw, (int, float)):
        return float(raw)
    said = str(raw).strip().rstrip("sS").strip()
    try:
        return float(said)
    except ValueError:
        return None


def _rms(data):
    """Root-mean-square level of 16-bit PCM (a trailing odd byte is ignored)."""
    even_len = len(data) - (len(data) % 2)
    if even_len <= 0:
        return 0.0
    vals = np.frombuffer(data[:even_len], dtype=np.int16).astype(np.float64)
    return float(math.sqrt(float(np.mean(vals * vals))))


def _short(trouble):
    """One line of text for an error (its type name when it says nothing), at most 300 chars."""
    said = " ".join(str(trouble).split())
    if not said and isinstance(trouble, BaseException):
        said = type(trouble).__name__
    return said[:300]


# ── The speech gate ──────────────────────────────────────────────────────────


@dataclass
class GateSettings:
    # Off means every chunk is sent, as Pipecat would.
    enabled: bool = True
    # Silero's thresholds.
    confidence: float = 0.5
    min_volume: float = 0.35
    # Speech must last this long to open the gate, and the gate stays open this long after it.
    start_secs: float = 0.06
    hangover_secs: float = 0.8
    # Audio from before the gate opened that is sent along.
    preroll_secs: float = 1.0


class SpeechGate:
    """A small Silero VAD that says whether a chunk holds speech (the hangover counts as speech)."""

    def __init__(self, gate_cfg):
        self._settings = gate_cfg
        self._vad: Any = None

    def prepare(self, rate_hz):
        """Load the model for this rate (about 0.2 s; call it off the event loop)."""
        from pipecat.audio.vad.silero import SileroVADAnalyzer
        from pipecat.audio.vad.vad_analyzer import VADParams

        cfg = self._settings
        vad_params = VADParams(confidence=cfg.confidence, start_secs=cfg.start_secs, stop_secs=cfg.hangover_secs, min_volume=cfg.min_volume)
        analyzer = SileroVADAnalyzer(params=vad_params)
        analyzer.set_sample_rate(rate_hz)
        self._vad = analyzer

    @property
    def ready(self):
        return self._vad is not None

    def voice(self, chunk):
        from pipecat.audio.vad.vad_analyzer import VADState

        return self._vad._run_analyzer(chunk) in (VADState.SPEAKING, VADState.STOPPING)


# ── One Google line ──────────────────────────────────────────────────────────


@dataclass(eq=False)
class _Line:
    number: int
    session: Any
    context: Any
    opened_at: float
    last_sent: float
    responsible_from: float
    task: asyncio.Task | None = None
    last_output_at: float = 0.0
    open_text: bool = False
    open_since: float = 0.0
    last_final_at: float = 0.0
    nudged_at: float | None = None
    deadline: float | None = None
    keep_finals: bool = False
    retired_at: float = 0.0
    replaying: bool = False
    dead: bool = False
    closed: bool = False


# ── The service ──────────────────────────────────────────────────────────────


class SeamlessGeminiSTTService(GeminiSTTService):
    """GeminiSTTService that rotates, repairs and gates its Live lines."""

    def __init__(self, *, cloud=False, gate=None, keys=None, **kwargs):
        super().__init__(**kwargs)
        self._cloud = cloud
        self._keys = None if cloud else keys
        self.gate_settings = gate if gate is not None else GateSettings(enabled=False)
        self._gate = None
        # The clock; tests replace it.
        self._now = time.monotonic
        for new_name in _TIMING:
            setattr(self, new_name, globals()[new_name.upper()])
        counters = ("lines", "switches", "recoveries", "nudges", "stalls", "gate_opens", "key_switches")
        self.stats = dict.fromkeys(counters, 0)
        self.stats.update(heard_secs=0.0, sent_secs=0.0, replayed_secs=0.0)
        # Lines: the one in use, a spare one ready to take over, old ones finishing their words.
        self._line = self._standby = None
        self._retiring = []
        self._line_count = 0
        # Recent audio, each entry [time, pcm, wanted].
        self._ring = deque()
        # Background work.
        self._helpers = set()
        self._supervisor = self._opening = self._recovering = None
        self._recover_from = None
        self._closing = False
        # The turn VAD's view.
        self._speaking = False
        self._quiet_since = self._speech_level = 0.0
        self._utt_start = None
        self._utt_starts = []
        # Plans for the next switch.
        self._rotate_requested = self._pause_due = self._break_first = False
        self._split_due = None
        self._standby_retry_at = 0.0
        self._stall_recovered_at = -math.inf
        self._gate_open = False

    # -- small properties --

    @property
    def gate_active(self):
        gate = self._gate
        return bool(self.gate_settings.enabled and gate is not None and gate.ready)

    @property
    def gate_open(self):
        return self._gate_open

    def _rate(self):
        return int(self._sample_rate or _DEFAULT_RATE)

    def _secs(self, data):
        return len(data) / 2.0 / self._rate()

    def _spawn(self, work):
        job = asyncio.get_running_loop().create_task(work)
        self._helpers.add(job)
        job.add_done_callback(self._helpers.discard)
        return job

    def _is_keepalive_ready(self):
        return False  # this service pings its own lines

    # -- spare key --

    def _switch_key(self, said):
        """Move to the spare Gemini key after a key-limit error. True when it moved."""
        if self._cloud or self._keys is None:
            return False
        try:
            err_code = errors.code_for(said, "gemini", cloud=False)
            if err_code not in ("gemini_rate_limit", "gemini_daily_quota"):
                return False
            was_on = self._keys.current()
            picked = self._keys.rotate(daily=err_code == "gemini_daily_quota")
            if not picked:
                return False
            new_name, new_key = picked
            self._api_key = new_key
            self._create_client()
        except Exception as trouble:  # noqa: BLE001 - no switch is the safe outcome
            logger.debug(f"Ears: spare key not used ({type(trouble).__name__})")
            return False
        self.stats["key_switches"] += 1
        logger.warning(f"Ears: key '{was_on}' hit its limit — listening on '{new_name}' now")
        return True

    # -- the gate --

    async def _prepare_gate(self):
        if not self.gate_settings.enabled or self._gate is not None:
            return
        gate = SpeechGate(self.gate_settings)
        try:
            await asyncio.to_thread(gate.prepare, self._rate())
        except Exception as trouble:  # noqa: BLE001 - without the gate everything is sent, as before
            logger.warning(f"Ears: the speech gate could not load, sending all audio ({_short(trouble)})")
            return
        self._gate = gate

    def _wanted(self, chunk):
        """Should this chunk go to Google? In doubt, yes."""
        if not self.gate_active:
            return True
        try:
            is_voice = bool(self._gate.voice(chunk))
        except Exception as trouble:  # noqa: BLE001
            logger.warning(f"Ears: the speech gate failed, sending all audio ({_short(trouble)})")
            self._gate = None
            return True
        return is_voice or self._speaking

    # -- the audio memory --

    def _remember(self, t, chunk, wanted=True):
        slot = [t, chunk, wanted]
        self._ring.append(slot)
        cutoff = t - self.ring_secs
        while self._ring and self._ring[0][0] < cutoff:
            self._ring.popleft()
        return slot

    def _is_gap(self, rms_level):
        """A short silence between words, measured against the running speech level."""
        gap = rms_level < max(GAP_FLOOR_RMS, GAP_SPEECH_RATIO * self._speech_level)
        if self._speaking and not gap:
            self._speech_level = rms_level if rms_level > self._speech_level else 0.98 * self._speech_level + 0.02 * rms_level
        return gap

    # -- sending --

    async def _send_to(self, conn, chunk):
        try:
            await conn.session.send_realtime_input(audio=Blob(data=chunk, mime_type=f"audio/pcm;rate={self._rate()}"))
        except Exception as trouble:  # noqa: BLE001 - a failed send is a broken line
            await self._line_lost(conn, trouble)
            return False
        conn.last_sent = self._now()
        self.stats["sent_secs"] += self._secs(chunk)
        return True

    async def _send_end(self, conn):
        try:
            await conn.session.send_realtime_input(audio_stream_end=True)
        except Exception as trouble:  # noqa: BLE001
            await self._line_lost(conn, trouble)
            return False
        return True

    async def _send_audio(self, chunk):
        moment = self._now()
        self.stats["heard_secs"] += self._secs(chunk)
        gating = self.gate_active
        wanted = self._wanted(chunk)
        slot = self._remember(moment, chunk, wanted)
        if self._split_due is not None:
            await self._maybe_split(moment, chunk)
        conn = self._line
        if not wanted:
            if self._gate_open:
                self._gate_open = False
                await self._send_finalization_signal()
            return
        outgoing = [chunk]
        if gating and not self._gate_open:
            self.stats["gate_opens"] += 1
            from_t = moment - self.gate_settings.preroll_secs
            preroll_items = [rec for rec in self._ring if rec is not slot and not rec[2] and rec[0] >= from_t]
            for rec in preroll_items:
                rec[2] = True
            outgoing = [rec[1] for rec in preroll_items] + outgoing
        self._gate_open = True
        if conn is None or conn.replaying:
            return  # remembered as wanted: a replay will carry it
        for part in outgoing:
            if not await self._send_to(conn, part):
                return

    async def _maybe_split(self, moment, chunk):
        spare = self._standby
        if spare is None or spare.dead:
            self._split_due = None
            return
        if self._is_gap(_rms(chunk)) or moment >= self._split_due:
            await self._switch(spare, "split")

    async def _send_finalization_signal(self):
        conn = self._line
        if self._pause_due and conn is not None:
            spare = self._standby
            if spare is not None and not spare.dead:
                await self._switch(spare, "pause")
                return
            if self._break_first:
                await self._swap_in_place(conn, keep=True, start=self._now() - PAUSE_PREROLL_SECS)
                return
        if conn is not None:
            await self._send_end(conn)

    # -- turn VAD --

    def _vad_started(self, start_secs):
        moment = self._now()
        self._speaking = True
        self._utt_start = moment - float(start_secs or 0.0)
        self._utt_starts.append(self._utt_start)
        cutoff = moment - self.ring_secs
        self._utt_starts = [t for t in self._utt_starts if t >= cutoff]

    def _vad_stopped(self):
        self._speaking = False
        self._quiet_since = self._now()

    async def process_frame(self, frm, dirn):
        if isinstance(frm, VADUserStartedSpeakingFrame):
            self._vad_started(getattr(frm, "start_secs", 0.0))
        elif isinstance(frm, VADUserStoppedSpeakingFrame):
            self._vad_stopped()
        await super().process_frame(frm, dirn)

    # -- lines --

    async def _open_line(self):
        context = self._client.aio.live.connect(model=self._settings.model, config=self._build_live_config())
        session = await asyncio.wait_for(context.__aenter__(), timeout=self.connect_timeout_secs)
        moment = self._now()
        self._line_count += 1
        conn = _Line(number=self._line_count, session=session, context=context, opened_at=moment, last_sent=moment, responsible_from=moment)
        self.stats["lines"] += 1
        conn.task = asyncio.get_running_loop().create_task(self._listen(conn))
        logger.debug(f"Ears: line {conn.number} open")
        return conn

    async def _close_line(self, conn):
        if conn.closed:
            return
        conn.closed = True
        job = conn.task
        if job is not None and job is not asyncio.current_task() and not job.done():
            job.cancel()
        try:
            await asyncio.wait_for(conn.context.__aexit__(None, None, None), timeout=_CLOSE_WAIT_SECS)
        except Exception as trouble:  # noqa: BLE001 - a line that will not close is simply let go
            logger.debug(f"Ears: line {conn.number} close: {_short(trouble)}")

    def _activate(self, conn):
        self._line = conn
        self._session = conn.session
        if self._standby is conn:
            self._standby = None

    def _retire(self, conn, keep):
        conn.keep_finals = keep
        conn.retired_at = self._now()
        if conn not in self._retiring:
            self._retiring.append(conn)

    async def _listen(self, conn):
        while not conn.closed and not conn.dead:
            got = False
            try:
                async for msg in conn.session.receive():
                    got = True
                    await self._on_message(conn, msg)
            except asyncio.CancelledError:
                raise
            except Exception as trouble:  # noqa: BLE001
                await self._line_lost(conn, trouble)
                return
            if not got:
                await self._line_lost(conn, RuntimeError("Live receive returned empty"))
                return

    @staticmethod
    def _words_in(holder, attr):
        """The transcription object under ``attr`` when it carries text, else None."""
        found = getattr(holder, attr, None)
        return found if found is not None and getattr(found, "text", None) else None

    def _note_deadline(self, conn, leaving, moment):
        remaining = _seconds(getattr(leaving, "time_left", None))
        conn.deadline = moment + (remaining if remaining is not None else GO_AWAY_DEFAULT_SECS)
        logger.info(f"Ears: Google will close line {conn.number} in about {conn.deadline - moment:.0f} s")

    async def _on_message(self, conn, msg):
        moment = self._now()
        leaving = getattr(msg, "go_away", None)
        if leaving is not None:
            self._note_deadline(conn, leaving, moment)
        served = getattr(msg, "server_content", None)
        if served is None:
            return
        in_use = self._line is conn
        interim = self._words_in(served, "interim_input_transcription")
        if interim is not None:
            if not conn.open_text:
                conn.open_since = moment
            conn.open_text = True
            conn.nudged_at, conn.last_output_at = None, moment
            if in_use:
                await self._handle_interim_transcription(interim, msg)
        done_text = self._words_in(served, "input_transcription")
        if done_text is None:
            return
        conn.open_text = False
        conn.nudged_at = None
        conn.last_output_at = conn.last_final_at = moment
        # A retiring line still delivers the end of a sentence it was handed.
        late_but_wanted = conn.keep_finals and conn in self._retiring
        if in_use or late_but_wanted:
            await self._handle_input_transcription(done_text, msg)

    async def _line_lost(self, conn, trouble):
        if conn.dead or self._closing:
            return
        conn.dead = True
        said = _short(trouble)
        if self._standby is conn:
            self._standby = None
            self._standby_retry_at = self._now() + self.standby_retry_secs
            logger.info(f"Ears: the spare line {conn.number} dropped ({said})")
        elif conn in self._retiring:
            self._retiring.remove(conn)
        elif self._line is conn:
            self._line = self._session = None
            logger.warning(f"Ears: line {conn.number} in use dropped ({said})")
            # A key limit moves to the spare key; a permanent error ends the call; else reconnect.
            if not self._switch_key(said) and errors.is_permanent(said, cloud=self._cloud):
                await self._give_up(trouble)
            else:
                self._start_recovery(self._replay_point(conn, self._now()))
        self._spawn(self._close_line(conn))

    async def _give_up(self, trouble):
        exc = trouble if isinstance(trouble, BaseException) else RuntimeError(str(trouble))
        await self.push_error(error_msg=f"connection error: {_short(trouble)}", exception=exc, force_treat_as_permanent=True)

    # -- replay and recovery --

    def _replay_point(self, conn, moment):
        """Where audio not yet transcribed by `line` begins."""
        candidates = [moment - self.preroll_secs]
        if self._speaking and self._utt_start is not None:
            candidates.append(self._utt_start - self.preroll_secs)
        if conn.open_text:
            candidates.append(max(conn.open_since - _OPEN_TEXT_LOOKBACK, conn.last_final_at))
        open_starts = [t for t in self._utt_starts if t > conn.last_output_at]
        if open_starts:
            candidates.append(min(open_starts) - self.preroll_secs)
        earliest = min(candidates)
        lowest = conn.responsible_from
        if self._ring:
            lowest = max(lowest, self._ring[0][0])
        return max(earliest, lowest)

    async def _replay(self, conn, start):
        """Send the remembered wanted audio from `start` on, in short pieces, until caught up."""
        if start is None:
            return 0.0
        chunk_bytes = int(self._rate() * REPLAY_CHUNK_SECS) * 2
        sent_secs = 0.0
        covered_to = start
        include_edge = True
        conn.replaying = True
        try:
            while True:
                new_slots = [e for e in self._ring if e[2] and (e[0] >= covered_to if include_edge else e[0] > covered_to)]
                if not new_slots:
                    break
                include_edge = False
                covered_to = new_slots[-1][0]
                chunk = b"".join(e[1] for e in new_slots)
                for t in range(0, len(chunk), chunk_bytes):
                    part = chunk[t : t + chunk_bytes]
                    if not await self._send_to(conn, part):
                        return sent_secs
                    sent_secs += self._secs(part)
        finally:
            conn.replaying = False
        self.stats["replayed_secs"] += sent_secs
        return sent_secs

    def _start_recovery(self, start):
        busy = self._recovering
        if busy is not None and not busy.done():
            self._recover_from = start if self._recover_from is None else min(self._recover_from, start)
            return
        self._recover_from = start
        self._recovering = self._spawn(self._recover())

    async def _recover(self):
        this_task = asyncio.current_task()
        if self._recovering is None or self._recovering.done():
            self._recovering = this_task
        try:
            await self._recover_steps()
        finally:
            if self._recovering is this_task:
                self._recovering = None

    async def _recover_steps(self):
        last_problem = "no line could be opened"
        pause_first = True
        delays = list(self.recover_delays_secs)
        step_no = 0
        while step_no < len(delays):
            pause_s = delays[step_no]
            step_no += 1
            if pause_first and pause_s > 0:
                await asyncio.sleep(pause_s)
            pause_first = True
            if self._closing:
                return
            spare = self._standby
            try:
                if spare is not None and not spare.dead:
                    conn = spare
                    self._standby = None
                else:
                    conn = await self._open_line()
            except Exception as trouble:  # noqa: BLE001
                last_problem = trouble
                said = _short(trouble)
                if self._switch_key(said):
                    pause_first = False
                    continue
                if errors.is_permanent(said, cloud=self._cloud):
                    break
                continue
            if self._closing:
                await self._close_line(conn)
                self._line = None
                return
            start = self._recover_from
            if start is not None:
                conn.responsible_from = start
            self._activate(conn)
            took = await self._replay(conn, start)
            if conn.dead:
                last_problem = "the new line broke during the replay"
                continue
            if took > 0 and not self._speaking:
                await self._send_end(conn)
            self.stats["recoveries"] += 1
            logger.info(f"Ears: listening again on line {conn.number} ({took:.1f} s replayed)")
            return
        logger.error(f"Ears: could not open a new line ({_short(last_problem)})")
        await self._give_up(last_problem)

    # -- switching --

    async def _switch(self, target, how):
        """Move the microphone to `new`. Modes: quiet, pause, split, replay."""
        if target.dead:
            return
        moment = self._now()
        previous = self._line
        if how == "replay" and self._utt_start is not None:
            start = self._utt_start - self.preroll_secs
        elif how == "quiet":
            start = moment - self.preroll_secs
        else:
            start = moment - PAUSE_PREROLL_SECS
        if previous is not None:
            keep = how in ("pause", "split") or (how == "quiet" and previous.open_text)
            self._retire(previous, keep)
            await self._send_end(previous)
        target.responsible_from = start
        self._activate(target)
        self._pause_due = False
        self._split_due = None
        self._rotate_requested = False
        self.stats["switches"] += 1
        logger.info(f"Ears: moved to line {target.number} ({how})")
        await self._replay(target, start)

    async def _swap_in_place(self, conn, *, keep, start):
        """No second line allowed (or none ready): retire this one, then open a new one."""
        self._retire(conn, keep)
        self._line = None
        self._session = None
        self._pause_due = False
        self._split_due = None
        self._rotate_requested = False
        await self._send_end(conn)
        self._start_recovery(start)

    async def _prepare_standby(self):
        try:
            conn = await self._open_line()
        except Exception as trouble:  # noqa: BLE001
            said = _short(trouble)
            if errors.is_rate_limited(said, cloud=self._cloud):
                self._break_first = True
                logger.info("Ears: this key allows one line at a time — switching by closing first")
            else:
                self._standby_retry_at = self._now() + self.standby_retry_secs
                logger.info(f"Ears: standby line failed ({said}); trying again later")
            return
        finally:
            self._opening = None
        if self._closing:
            await self._close_line(conn)
            return
        self._standby = conn

    def _replay_ok(self, conn, moment):
        """Can the running sentence be replayed on a new line without any word twice?"""
        utt_began = self._utt_start
        if utt_began is None:
            return False
        if moment - utt_began > self.replay_max_secs or utt_began < moment - self.ring_secs:
            return False
        if utt_began < conn.responsible_from or conn.last_final_at > utt_began:
            return False
        return not (conn.open_text and conn.open_since < utt_began)

    # -- supervision --

    async def _supervise(self):
        while True:
            await asyncio.sleep(self.tick_secs)
            try:
                await self._tick()
            except asyncio.CancelledError:
                raise
            except Exception as trouble:  # noqa: BLE001 - one bad tick must not stop the watch
                logger.warning(f"Ears: supervisor tick failed ({_short(trouble)})")

    def _quiet(self, conn, moment):
        if self._speaking or moment - self._quiet_since < self.quiet_secs:
            return False
        return not (conn.open_text and moment - conn.last_output_at < self.final_wait_secs)

    async def _tick(self):
        moment = self._now()
        await self._tidy_retiring(moment)
        await self._ping_idle(moment)
        conn = self._line
        if conn is None or conn.dead:
            return
        if await self._watch_unfinished(conn, moment):
            return
        lived = moment - conn.opened_at
        remaining = math.inf if conn.deadline is None else conn.deadline - moment
        if lived < self.rotate_after_secs and conn.deadline is None and not self._rotate_requested:
            return
        must_now = lived >= self.hard_after_secs or remaining <= _HARD_LEFT_SECS
        soon = lived >= self.force_after_secs or remaining <= self.go_away_margin_secs
        calm = self._quiet(conn, moment)
        if self._break_first:
            if calm:
                await self._swap_in_place(conn, keep=conn.open_text, start=moment - self.preroll_secs)
            elif must_now:
                if self._speaking and self._replay_ok(conn, moment):
                    await self._swap_in_place(conn, keep=False, start=self._utt_start - self.preroll_secs)
                else:
                    await self._swap_in_place(conn, keep=True, start=moment)
            return
        spare = self._standby if self._standby is not None and not self._standby.dead else None
        if spare is None:
            if self._opening is None and moment >= self._standby_retry_at:
                self._opening = self._spawn(self._prepare_standby())
            elif must_now and self._opening is None:
                await self._swap_in_place(conn, keep=True, start=moment)
            return
        if calm:
            await self._switch(spare, "quiet")
        elif must_now and self._speaking:
            if self._replay_ok(conn, moment):
                await self._switch(spare, "replay")
            elif self._split_due is None:
                self._split_due = min(moment + self.split_wait_secs, conn.deadline - _SPLIT_LEFT_SECS if conn.deadline else math.inf)
        elif must_now:
            await self._switch(spare, "pause")
        elif soon:
            self._pause_due = True

    async def _watch_unfinished(self, conn, moment):
        """An open sentence while the user is silent: nudge Google, then restart a stuck line.
        True when the line was given up."""
        if not conn.open_text or self._speaking:
            return False
        if conn.nudged_at is None:
            from_t = max(conn.last_output_at, self._quiet_since)
            if moment - from_t < self.nudge_after_secs:
                return False
            conn.nudged_at = moment
            self.stats["nudges"] += 1
            return not await self._send_end(conn)
        if moment - conn.nudged_at < self.stall_after_secs or moment - self._stall_recovered_at < self.stall_cooldown_secs:
            return False
        self.stats["stalls"] += 1
        self._stall_recovered_at = moment
        logger.warning(f"Ears: line {conn.number} is stuck on a sentence — restarting it")
        start = self._replay_point(conn, moment)
        conn.dead = True
        self._line = None
        self._session = None
        self._spawn(self._close_line(conn))
        self._start_recovery(start)
        return True

    async def _tidy_retiring(self, moment):
        for conn in list(self._retiring):
            finished = not conn.open_text and moment - max(conn.retired_at, conn.last_output_at) >= self.retire_grace_secs
            if finished or moment - conn.retired_at >= self.retire_max_secs:
                self._retiring.remove(conn)
                self._spawn(self._close_line(conn))
        spare = self._standby
        if spare is not None and moment - spare.opened_at > STANDBY_MAX_AGE_SECS:
            self._standby = None
            self._spawn(self._close_line(spare))

    async def _ping_idle(self, moment):
        if not self._sample_rate:
            return
        zeros = b"\x00\x00" * int(self._sample_rate * PING_AUDIO_SECS)
        for conn in (self._line, self._standby):
            if conn is not None and not conn.dead and not conn.replaying and moment - conn.last_sent >= self.idle_ping_secs:
                await self._send_to(conn, zeros)

    # -- Pipecat hooks --

    async def _connect(self):
        if self._line is not None:
            return
        await self._prepare_gate()
        try:
            conn = await self._open_line()
        except Exception as trouble:  # noqa: BLE001
            if not self._switch_key(_short(trouble)):
                raise
            conn = await self._open_line()
        self._activate(conn)
        await self._call_event_handler("on_connected")
        if self._supervisor is None or self._supervisor.done():
            self._supervisor = asyncio.get_running_loop().create_task(self._supervise())

    async def _do_reconnect(self):
        """Settings changed (languages, phrases): a fresh line takes over at the next good moment."""
        if self._closing:
            return
        if self._line is None:
            await self._connect()
            return
        self._rotate_requested = True
        spare, self._standby = self._standby, None
        if spare is not None:
            await self._close_line(spare)

    async def _disconnect(self):
        self._closing = True
        try:
            had_line = self._line is not None
            me_task = asyncio.current_task()
            for job in (self._supervisor, self._opening, self._recovering):
                if isinstance(job, asyncio.Future) and job is not me_task and not job.done():
                    job.cancel()
                    await asyncio.gather(job, return_exceptions=True)
            self._supervisor = self._opening = self._recovering = None
            conns = [conn for conn in (self._line, self._standby, *self._retiring) if conn is not None]
            self._line = self._standby = None
            self._session = None
            self._retiring = []
            if conns:
                await asyncio.gather(*(self._close_line(conn) for conn in conns), return_exceptions=True)
            unfinished = [job for job in self._helpers if not job.done() and job is not me_task]
            if unfinished:
                await asyncio.wait(unfinished, timeout=_CLOSE_WAIT_SECS)
            self._ring.clear()
            got, sent_secs = self.stats["heard_secs"], self.stats["sent_secs"]
            if got > 0:
                pct_saved = max(0.0, 100.0 * (1.0 - sent_secs / got))
                gate = "on" if self.gate_active else "off"
                logger.info(
                    f"Ears: heard {got:.1f} s, sent {sent_secs:.1f} s to Google ({pct_saved:.0f}% saved; gate {gate}, "
                    f"{int(self.stats['gate_opens'])} opens)"
                )
            if had_line:
                await self._call_event_handler("on_disconnected")
        finally:
            self._closing = False

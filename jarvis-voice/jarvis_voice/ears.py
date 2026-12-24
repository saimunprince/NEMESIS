"""Clean-room module, built from docs/cleanroom/engine-a.md (24 Dec 2026).

Conversation hearing that survives Google's limits. A Live transcription socket (called a "line"
here) is good for roughly ten minutes: Google announces the end with `go_away`, and it also hangs
up after about a minute with no audio. The stock Pipecat GeminiSTTService holds a single line and
reports its end as a fatal ears problem. This subclass does better:

- before the line in use grows old it opens a second, standby line, and hands the microphone over
  when the user is quiet (late in the line's life: at a sentence pause or a gap between words), so
  each word is written exactly once;
- it remembers the latest 45 s of audio, and after a break it reconnects and resends whatever had
  not been transcribed;
- a small Silero VAD "gate" lets through only audio with someone talking, since Google bills each
  second it receives, silent ones too;
- when the Gemini key in use reaches its limit, it continues on the user's spare key.
"""

from __future__ import annotations

import asyncio  # tasks, timeouts
import math  # square root, infinity
import time  # the monotonic clock
from collections import deque  # the audio memory
from dataclasses import dataclass
from typing import Any

import numpy as np  # RMS of PCM
from loguru import logger
# Google SDK: the audio wrapper for realtime input.
from google.genai.types import Blob
# Pipecat: the parent service and the turn-VAD frames it passes along.
from pipecat.services.google.gemini_live.stt import GeminiSTTService
from pipecat.processors.frame_processor import FrameDirection
from pipecat.frames.frames import Frame, VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame

from jarvis_voice import errors  # classifies provider failures

# Three ages of a line, in seconds. At the first a standby is opened;
ROTATE_AFTER_SECS = 420
# from the second, a pause between sentences is good enough for the handover;
FORCE_AFTER_SECS = 540
# at the third, hand over no matter what.
HARD_AFTER_SECS = 555
# go_away: hurry once this little time remains; if Google names no time, take this one.
GO_AWAY_MARGIN_SECS = 10.0
GO_AWAY_DEFAULT_SECS = 30.0
# Turn-VAD silence of this length is a quiet moment.
QUIET_SECS = 0.6
# Lead-in audio a new line receives: the usual amount, and the amount at a sentence pause.
PREROLL_SECS = 0.5
PAUSE_PREROLL_SECS = 0.1
# An open sentence blocks "quiet" for at most this long.
FINAL_WAIT_SECS = 4.0
# Sentences longer than this are never resent from their beginning.
REPLAY_MAX_SECS = 30.0
# Length of the audio memory.
RING_SECS = 45.0
# Idle line: after this long without audio it is sent this much silence.
IDLE_PING_SECS = 10.0
PING_AUDIO_SECS = 0.1
# Retired line: closed this long after its last output, and in any case by the second figure.
RETIRE_GRACE_SECS = 2.0
RETIRE_MAX_SECS = 8.0
# Standby: wait before trying again after a failed open; replaced past this age.
STANDBY_RETRY_SECS = 5.0
STANDBY_MAX_AGE_SECS = 240
# Limit for opening a single line.
CONNECT_TIMEOUT_SECS = 15.0
# Pause before each reconnect attempt once a line has broken.
RECOVER_DELAYS_SECS = tuple(0.5 * step for step in (0, 1, 2, 4, 8, 16))  # 0 s, then doubling from 0.5 s to 8 s
# Size of each resent audio piece.
REPLAY_CHUNK_SECS = 0.1
# Gap between words: RMS under this floor, or under this fraction of the speech level.
GAP_FLOOR_RMS = 200.0
GAP_SPEECH_RATIO = 0.2
# Give up waiting for a gap after this long.
SPLIT_WAIT_SECS = 10.0
# Silent user, sentence still open: ask Google to finish after the first figure, call it stuck after the second.
NUDGE_AFTER_SECS = 1.0
STALL_AFTER_SECS = 2.5
# Minimum spacing between two stuck-line restarts.
STALL_COOLDOWN_SECS = 30.0
# Supervisor period.
TICK_SECS = 0.2

_HARD_LEFT_SECS = 4.0      # within this of the go_away deadline, act as at the hard age
_SPLIT_LEFT_SECS = 3.0     # a word-gap split is due no later than this before the deadline
_OPEN_TEXT_LOOKBACK = 1.5  # resend an open sentence starting slightly before it began
_CLOSE_WAIT_SECS = 2.0
_DEFAULT_RATE = 16000

# Each timing constant is also set on the instance under its lower-case name; tests shorten them.
_TIMING = (
    # line ages
    "rotate_after_secs", "force_after_secs", "hard_after_secs", "go_away_margin_secs",
    # handover and replay
    "quiet_secs", "final_wait_secs", "preroll_secs", "replay_max_secs", "split_wait_secs",
    # memory and pings
    "ring_secs", "idle_ping_secs",
    # stuck sentences
    "nudge_after_secs", "stall_after_secs", "stall_cooldown_secs",
    # line housekeeping
    "retire_grace_secs", "retire_max_secs", "standby_retry_secs", "connect_timeout_secs",
    "recover_delays_secs",
    # loop
    "tick_secs",
)

_STAT_COUNTERS = ("lines", "switches", "recoveries", "nudges", "stalls", "gate_opens", "key_switches")
_STAT_SECONDS = ("heard_secs", "sent_secs", "replayed_secs")


# ── Helpers ─────────────────────────────────────────────────────────────────


def _seconds(raw):
    """go_away's `time_left` as float seconds ("59s", "1.5 s", or a plain number); None if unparsable."""
    if isinstance(raw, (int, float)):
        return float(raw)
    if raw is None:
        return None
    try:
        return float(str(raw).strip().rstrip("sS").strip())
    except ValueError:
        return None


def _rms(data):
    """RMS of little-endian int16 PCM; an odd final byte is skipped."""
    usable = len(data) // 2 * 2
    if usable == 0:
        return 0.0
    samples = np.frombuffer(data[:usable], dtype=np.int16).astype(np.float64)
    return float(math.sqrt(float(np.mean(np.square(samples)))))


def _short(trouble):
    """A single-line description of a problem, capped at 300 characters (type name if empty)."""
    said = " ".join(str(trouble).split())
    if not said and isinstance(trouble, BaseException):
        said = type(trouble).__name__
    return said[:300]


# ── Speech gate ─────────────────────────────────────────────────────────────


@dataclass
class GateSettings:
    """Speech-gate tuning, from the `[ears] gate*` settings. Build it with keywords."""

    # Seconds of lead-in, from before the gate opened, sent with the first voiced chunk.
    preroll_secs: float = 1.0
    # Seconds of talking that open the gate, and seconds it stays open after talking stops.
    hangover_secs: float = 0.8
    start_secs: float = 0.06
    # Silero's loudness floor and speech probability threshold.
    min_volume: float = 0.35
    confidence: float = 0.5
    # When False every chunk goes out, as stock Pipecat would send it.
    enabled: bool = True


class SpeechGate:
    """Silero VAD verdict per chunk: voiced, or inside the hangover after voice."""

    def __init__(self, gate_cfg):
        self._settings = gate_cfg
        self._vad: Any = None

    def prepare(self, rate_hz):
        """Build the analyzer for `rate_hz` (roughly 0.2 s; run it in a worker thread)."""
        from pipecat.audio.vad.silero import SileroVADAnalyzer
        from pipecat.audio.vad.vad_analyzer import VADParams

        cfg = self._settings
        analyzer = SileroVADAnalyzer(params=VADParams(
            confidence=cfg.confidence,
            start_secs=cfg.start_secs,
            stop_secs=cfg.hangover_secs,
            min_volume=cfg.min_volume,
        ))
        analyzer.set_sample_rate(rate_hz)
        self._vad = analyzer

    @property
    def ready(self):
        return self._vad is not None

    def voice(self, chunk):
        from pipecat.audio.vad.vad_analyzer import VADState

        state = self._vad._run_analyzer(chunk)
        return state == VADState.SPEAKING or state == VADState.STOPPING


# ── State of one Live line ──────────────────────────────────────────────────


@dataclass(eq=False)
class _Line:
    # Identity and SDK handles.
    number: int
    context: Any
    session: Any
    # Clock marks set at opening.
    opened_at: float
    responsible_from: float  # audio from here on is this line's to transcribe
    last_sent: float
    task: asyncio.Task | None = None
    # Transcript progress.
    open_text: bool = False   # a partial sentence is pending
    open_since: float = 0.0
    last_final_at: float = 0.0
    last_output_at: float = 0.0
    nudged_at: float | None = None
    # End of life.
    deadline: float | None = None  # from go_away
    retired_at: float = 0.0
    keep_finals: bool = False
    # Flags.
    closed: bool = False
    dead: bool = False
    replaying: bool = False


# ── Service ─────────────────────────────────────────────────────────────────


class SeamlessGeminiSTTService(GeminiSTTService):
    """A GeminiSTTService whose Live lines are swapped before they expire, mended when they break,
    and fed only voiced audio."""

    def __init__(self, *, cloud=False, gate=None, keys=None, **kwargs):
        super().__init__(**kwargs)
        self._cloud = cloud
        self._keys = keys if not cloud else None
        self.gate_settings = GateSettings(enabled=False) if gate is None else gate
        self._gate = None
        self._now = time.monotonic  # swapped for a fake clock in tests
        for attr in _TIMING:
            setattr(self, attr, globals()[attr.upper()])
        self.stats = {name: 0 for name in _STAT_COUNTERS}
        self.stats.update({name: 0.0 for name in _STAT_SECONDS})
        # Line in use, ready standby, and retired lines still finishing a sentence.
        self._line = None
        self._standby = None
        self._retiring = []
        self._line_count = 0
        # Audio memory: entries are [arrival time, pcm bytes, meant for Google].
        self._ring = deque()
        # Background tasks.
        self._helpers = set()
        self._supervisor = None
        self._opening = None
        self._recovering = None
        self._recover_from = None
        self._closing = False
        # What the turn VAD last reported.
        self._speaking = False
        self._quiet_since = 0.0
        self._speech_level = 0.0
        self._utt_start = None
        self._utt_starts = []
        # Pending handover plans.
        self._rotate_requested = False
        self._pause_due = False
        self._break_first = False
        self._split_due = None
        self._standby_retry_at = 0.0
        self._stall_recovered_at = -math.inf
        self._gate_open = False

    # -- read-only views --

    @property
    def gate_active(self):
        """Gate switched on, loaded, and not failed since."""
        loaded = self._gate
        return bool(loaded is not None and loaded.ready and self.gate_settings.enabled)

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

    def _close_soon(self, conn):
        """Close `conn` in the background."""
        return self._spawn(self._close_line(conn))

    def _drop_active(self):
        """Forget the line in use (the parent's session handle too)."""
        self._line = None
        self._session = None

    def _count(self, name, amount=1):
        self.stats[name] += amount

    def _is_keepalive_ready(self):
        return False  # pings are sent by this class itself

    # -- spare Gemini key --

    def _switch_key(self, said):
        """After a key-limit failure, continue on the spare key. Returns True if it did."""
        if self._cloud or self._keys is None:
            return False
        try:
            err_code = errors.code_for(said, "gemini", cloud=False)
            if err_code not in ("gemini_rate_limit", "gemini_daily_quota"):
                return False
            was_on = self._keys.current()
            picked = self._keys.rotate(daily=(err_code == "gemini_daily_quota"))
            if not picked:
                return False
            new_name, new_key = picked
            self._api_key = new_key
            self._create_client()
        except Exception as trouble:  # noqa: BLE001 - staying on the old key is the safe result
            logger.debug(f"Ears: kept the current key; spare switch failed ({type(trouble).__name__})")
            return False
        self._count("key_switches")
        logger.warning(f"Ears: '{was_on}' reached its limit, continuing on key '{new_name}'")
        return True

    # -- gate --

    async def _prepare_gate(self):
        if self._gate is not None or not self.gate_settings.enabled:
            return
        gate = SpeechGate(self.gate_settings)
        try:
            await asyncio.to_thread(gate.prepare, self._rate())
        except Exception as trouble:  # noqa: BLE001 - no gate simply means everything goes out
            logger.warning(f"Ears: no speech gate (load failed: {_short(trouble)}); all audio goes to Google")
            return
        self._gate = gate

    def _wanted(self, chunk):
        """Whether this chunk is for Google; unsure means yes."""
        if not self.gate_active:
            return True
        try:
            voiced = bool(self._gate.voice(chunk))
        except Exception as trouble:  # noqa: BLE001
            logger.warning(f"Ears: speech gate broke ({_short(trouble)}); all audio goes to Google")
            self._gate = None
            return True
        return voiced or self._speaking

    # -- audio memory --

    def _remember(self, t, chunk, wanted=True):
        entry = [t, chunk, wanted]
        ring = self._ring
        ring.append(entry)
        oldest_kept = t - self.ring_secs
        while ring and ring[0][0] < oldest_kept:
            ring.popleft()
        return entry

    def _is_gap(self, rms_level):
        """True for a brief dip between words, judged against the tracked speech level."""
        threshold = max(GAP_FLOOR_RMS, GAP_SPEECH_RATIO * self._speech_level)
        gap = rms_level < threshold
        if self._speaking and not gap:
            if rms_level > self._speech_level:
                self._speech_level = rms_level
            else:
                self._speech_level = 0.98 * self._speech_level + 0.02 * rms_level
        return gap

    # -- output to Google --

    async def _send_to(self, conn, chunk):
        blob = Blob(data=chunk, mime_type=f"audio/pcm;rate={self._rate()}")
        try:
            await conn.session.send_realtime_input(audio=blob)
        except Exception as trouble:  # noqa: BLE001 - a send that fails means the line broke
            await self._line_lost(conn, trouble)
            return False
        conn.last_sent = self._now()
        self._count("sent_secs", self._secs(chunk))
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
        self._count("heard_secs", self._secs(chunk))
        gating = self.gate_active
        wanted = self._wanted(chunk)
        entry = self._remember(moment, chunk, wanted)
        if self._split_due is not None:
            await self._maybe_split(moment, chunk)
        conn = self._line
        if not wanted:
            if self._gate_open:
                self._gate_open = False
                await self._send_finalization_signal()
            return
        batch = [chunk]
        if gating and not self._gate_open:
            self._count("gate_opens")
            since = moment - self.gate_settings.preroll_secs
            lead_in = [e for e in self._ring if e is not entry and not e[2] and e[0] >= since]
            for e in lead_in:
                e[2] = True
            batch = [e[1] for e in lead_in] + batch
        self._gate_open = True
        if conn is None or conn.replaying:
            return  # marked wanted in memory, so the replay sends it
        for piece in batch:
            if not await self._send_to(conn, piece):
                return

    async def _maybe_split(self, moment, chunk):
        spare = self._standby
        if spare is None or spare.dead:
            self._split_due = None
        elif self._is_gap(_rms(chunk)) or moment >= self._split_due:  # gap check first: it tracks the level
            await self._switch(spare, "split")

    async def _send_finalization_signal(self):
        conn = self._line
        if conn is not None and self._pause_due:
            spare = self._standby
            if spare is not None and not spare.dead:
                await self._switch(spare, "pause")
                return
            if self._break_first:
                await self._swap_in_place(conn, keep=True, start=self._now() - PAUSE_PREROLL_SECS)
                return
        if conn is not None:
            await self._send_end(conn)

    # -- turn VAD frames --

    def _vad_started(self, start_secs):
        moment = self._now()
        self._speaking = True
        self._utt_start = moment - float(start_secs or 0.0)
        oldest = moment - self.ring_secs
        self._utt_starts = [t for t in (*self._utt_starts, self._utt_start) if t >= oldest]

    def _vad_stopped(self):
        self._speaking = False
        self._quiet_since = self._now()

    async def process_frame(self, frm, dirn):
        if isinstance(frm, VADUserStoppedSpeakingFrame):
            self._vad_stopped()
        elif isinstance(frm, VADUserStartedSpeakingFrame):
            self._vad_started(getattr(frm, "start_secs", 0.0))
        await super().process_frame(frm, dirn)

    # -- opening and closing lines --

    async def _open_line(self):
        context = self._client.aio.live.connect(model=self._settings.model, config=self._build_live_config())
        session = await asyncio.wait_for(context.__aenter__(), timeout=self.connect_timeout_secs)
        self._line_count += 1
        self._count("lines")
        born = self._now()
        conn = _Line(number=self._line_count, context=context, session=session,
                     opened_at=born, responsible_from=born, last_sent=born)
        conn.task = asyncio.get_running_loop().create_task(self._listen(conn))
        logger.debug(f"Ears: opened line #{conn.number}")
        return conn

    async def _close_line(self, conn):
        if conn.closed:
            return
        conn.closed = True
        job = conn.task
        if job is not None and not job.done() and job is not asyncio.current_task():
            job.cancel()
        try:
            await asyncio.wait_for(conn.context.__aexit__(None, None, None), timeout=_CLOSE_WAIT_SECS)
        except Exception as trouble:  # noqa: BLE001 - if it refuses to close, we just drop it
            logger.debug(f"Ears: closing line #{conn.number} failed: {_short(trouble)}")

    def _activate(self, conn):
        self._line = conn
        self._session = conn.session
        if conn is self._standby:
            self._standby = None

    def _retire(self, conn, keep):
        conn.keep_finals = keep
        conn.retired_at = self._now()
        if conn not in self._retiring:
            self._retiring.append(conn)

    async def _listen(self, conn):
        while not (conn.closed or conn.dead):
            any_message = False
            try:
                async for msg in conn.session.receive():
                    any_message = True
                    await self._on_message(conn, msg)
            except asyncio.CancelledError:
                raise
            except Exception as trouble:  # noqa: BLE001
                await self._line_lost(conn, trouble)
                return
            if not any_message:
                await self._line_lost(conn, RuntimeError("Live receive returned empty"))
                return

    @staticmethod
    def _words_in(holder, attr):
        """`holder.<attr>` if it is a transcription with text, otherwise None."""
        found = getattr(holder, attr, None)
        if found is None or not getattr(found, "text", None):
            return None
        return found

    def _note_deadline(self, conn, leaving, moment):
        remaining = _seconds(getattr(leaving, "time_left", None))
        if remaining is None:
            remaining = GO_AWAY_DEFAULT_SECS
        conn.deadline = moment + remaining
        logger.info(f"Ears: go_away on line #{conn.number}, roughly {remaining:.0f} s left")

    async def _on_message(self, conn, msg):
        moment = self._now()
        leaving = getattr(msg, "go_away", None)
        if leaving is not None:
            self._note_deadline(conn, leaving, moment)
        served = getattr(msg, "server_content", None)
        if served is None:
            return
        in_use = conn is self._line
        partial = self._words_in(served, "interim_input_transcription")
        if partial is not None:
            if not conn.open_text:
                conn.open_since = moment
                conn.open_text = True
            conn.nudged_at = None
            conn.last_output_at = moment
            if in_use:
                await self._handle_interim_transcription(partial, msg)
        final = self._words_in(served, "input_transcription")
        if final is None:
            return
        conn.open_text = False
        conn.nudged_at = None
        conn.last_output_at = moment
        conn.last_final_at = moment
        # A line that was retired while mid-sentence may still hand in that sentence.
        if in_use or (conn.keep_finals and conn in self._retiring):
            await self._handle_input_transcription(final, msg)

    async def _line_lost(self, conn, trouble):
        if self._closing or conn.dead:
            return
        conn.dead = True
        said = _short(trouble)
        if conn is self._standby:
            self._standby = None
            self._standby_retry_at = self._now() + self.standby_retry_secs
            logger.info(f"Ears: standby line #{conn.number} broke ({said})")
        elif conn in self._retiring:
            self._retiring.remove(conn)
        elif conn is self._line:
            self._drop_active()
            logger.warning(f"Ears: active line #{conn.number} broke ({said})")
            # Spare key first; a permanent cause ends listening; otherwise reconnect and resend.
            moved_key = self._switch_key(said)
            if moved_key or not errors.is_permanent(said, cloud=self._cloud):
                self._start_recovery(self._replay_point(conn, self._now()))
            else:
                await self._give_up(trouble)
        self._close_soon(conn)

    async def _give_up(self, trouble):
        exc = trouble if isinstance(trouble, BaseException) else RuntimeError(str(trouble))
        # The "connection error:" prefix is read by errors.py; keep it.
        await self.push_error(error_msg="connection error: " + _short(trouble), exception=exc,
                              force_treat_as_permanent=True)

    # -- resending audio and reconnecting --

    def _replay_point(self, conn, moment):
        """Earliest moment whose audio `conn` may not have transcribed yet."""
        pre = self.preroll_secs
        options = [moment - pre]
        if self._speaking and self._utt_start is not None:
            options.append(self._utt_start - pre)
        if conn.open_text:
            options.append(max(conn.open_since - _OPEN_TEXT_LOOKBACK, conn.last_final_at))
        unanswered = [t for t in self._utt_starts if t > conn.last_output_at]
        if unanswered:
            options.append(min(unanswered) - pre)
        floor = conn.responsible_from
        if self._ring:
            floor = max(floor, self._ring[0][0])
        return max(min(options), floor)

    async def _replay(self, conn, start):
        """Resend remembered wanted audio from `start`, in small pieces, until nothing new is left."""
        if start is None:
            return 0.0
        piece_bytes = 2 * int(self._rate() * REPLAY_CHUNK_SECS)
        total = 0.0
        mark = start
        first_round = True
        conn.replaying = True
        try:
            while True:
                if first_round:
                    fresh = [e for e in self._ring if e[2] and e[0] >= mark]
                else:
                    fresh = [e for e in self._ring if e[2] and e[0] > mark]
                if not fresh:
                    break
                first_round = False
                mark = fresh[-1][0]
                pcm = b"".join(e[1] for e in fresh)
                for at in range(0, len(pcm), piece_bytes):
                    piece = pcm[at : at + piece_bytes]
                    if not await self._send_to(conn, piece):
                        return total
                    total += self._secs(piece)
        finally:
            conn.replaying = False
        self._count("replayed_secs", total)
        return total

    def _start_recovery(self, start):
        running = self._recovering
        if running is not None and not running.done():
            if self._recover_from is None or start < self._recover_from:
                self._recover_from = start
            return
        self._recover_from = start
        self._recovering = self._spawn(self._recover())

    async def _recover(self):
        me = asyncio.current_task()
        if self._recovering is None or self._recovering.done():
            self._recovering = me
        try:
            await self._recover_steps()
        finally:
            if self._recovering is me:
                self._recovering = None

    async def _recover_steps(self):
        last_problem = "no line could be opened"
        wait_first = True
        for delay in list(self.recover_delays_secs):
            if wait_first and delay > 0:
                await asyncio.sleep(delay)
            wait_first = True
            if self._closing:
                return
            spare = self._standby
            try:
                if spare is not None and not spare.dead:
                    self._standby = None
                    conn = spare
                else:
                    conn = await self._open_line()
            except Exception as trouble:  # noqa: BLE001
                last_problem = trouble
                said = _short(trouble)
                if self._switch_key(said):
                    wait_first = False  # new key: try again straight away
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
            resent = await self._replay(conn, start)
            if conn.dead:
                last_problem = "the new line broke during the replay"
                continue
            if resent > 0 and not self._speaking:
                await self._send_end(conn)
            self._count("recoveries")
            logger.info(f"Ears: back on line #{conn.number}, {resent:.1f} s resent")
            return
        logger.error(f"Ears: every reconnect attempt failed ({_short(last_problem)})")
        await self._give_up(last_problem)

    # -- handovers --

    def _clear_plans(self):
        """A handover just happened: no pending rotate, pause or split plan is left."""
        self._rotate_requested = self._pause_due = False
        self._split_due = None

    async def _switch(self, target, how):
        """Hand the microphone to `target`. `how` is quiet, pause, split or replay."""
        if target.dead:
            return
        moment = self._now()
        previous = self._line
        if how == "quiet":
            start = moment - self.preroll_secs
        elif how == "replay" and self._utt_start is not None:
            start = self._utt_start - self.preroll_secs
        else:
            start = moment - PAUSE_PREROLL_SECS
        if previous is not None:
            keep = how in ("pause", "split") or (how == "quiet" and previous.open_text)
            self._retire(previous, keep)
            await self._send_end(previous)
        target.responsible_from = start
        self._activate(target)
        self._clear_plans()
        self._count("switches")
        logger.info(f"Ears: handed over to line #{target.number} [{how}]")
        await self._replay(target, start)

    async def _swap_in_place(self, conn, *, keep, start):
        """Single-line mode (or nothing ready): retire `conn` first, then reconnect."""
        self._retire(conn, keep)
        self._drop_active()
        self._clear_plans()
        await self._send_end(conn)
        self._start_recovery(start)

    async def _prepare_standby(self):
        conn = None
        try:
            conn = await self._open_line()
        except Exception as trouble:  # noqa: BLE001
            self._standby_failed(_short(trouble))
        finally:
            self._opening = None
        if conn is None:
            return
        if not self._closing:
            self._standby = conn
        else:
            await self._close_line(conn)

    def _standby_failed(self, said):
        # "Too many lines" means the key allows a single line: switch to close-then-open handovers.
        if not errors.is_rate_limited(said, cloud=self._cloud):
            self._standby_retry_at = self._now() + self.standby_retry_secs
            logger.info(f"Ears: could not open a standby ({said}); will retry")
            return
        self._break_first = True
        logger.info("Ears: only one line allowed on this key; handovers will close before opening")

    def _replay_ok(self, conn, moment):
        """True if the current sentence can be resent on a new line with no word written twice."""
        began = self._utt_start
        if began is None:
            return False
        too_long = moment - began > self.replay_max_secs
        forgotten = began < moment - self.ring_secs
        if too_long or forgotten:
            return False
        if began < conn.responsible_from or conn.last_final_at > began:
            return False
        if conn.open_text and conn.open_since < began:
            return False
        return True

    # -- the supervisor --

    async def _supervise(self):
        """Runs `_tick` every `tick_secs` until cancelled; a failing round is logged and skipped."""
        while True:
            await asyncio.sleep(self.tick_secs)
            await self._guarded_tick()

    async def _guarded_tick(self):
        try:
            await self._tick()
        except asyncio.CancelledError:
            raise
        except Exception as trouble:  # noqa: BLE001 - one bad round must not end supervision
            logger.warning(f"Ears: supervisor round raised ({_short(trouble)})")

    def _quiet(self, conn, moment):
        if self._speaking or moment - self._quiet_since < self.quiet_secs:
            return False
        if conn.open_text and moment - conn.last_output_at < self.final_wait_secs:
            return False
        return True

    async def _tick(self):
        moment = self._now()
        await self._tidy_retiring(moment)
        await self._ping_idle(moment)
        conn = self._line
        if conn is None or conn.dead:
            return
        if await self._watch_unfinished(conn, moment):
            return
        age = moment - conn.opened_at
        if conn.deadline is None and age < self.rotate_after_secs and not self._rotate_requested:
            return
        left = conn.deadline - moment if conn.deadline is not None else math.inf
        must_now = age >= self.hard_after_secs or left <= _HARD_LEFT_SECS
        soon = age >= self.force_after_secs or left <= self.go_away_margin_secs
        calm = self._quiet(conn, moment)
        if self._break_first:
            await self._tick_single_line(conn, moment, calm, must_now)
            return
        spare = self._standby
        if spare is not None and spare.dead:
            spare = None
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
                latest = conn.deadline - _SPLIT_LEFT_SECS if conn.deadline else math.inf
                self._split_due = min(moment + self.split_wait_secs, latest)
        elif must_now:
            await self._switch(spare, "pause")
        elif soon:
            self._pause_due = True

    async def _tick_single_line(self, conn, moment, calm, must_now):
        """Handover when the key allows only one line: close, then reopen."""
        if calm:
            await self._swap_in_place(conn, keep=conn.open_text, start=moment - self.preroll_secs)
        elif must_now and self._speaking and self._replay_ok(conn, moment):
            await self._swap_in_place(conn, keep=False, start=self._utt_start - self.preroll_secs)
        elif must_now:
            await self._swap_in_place(conn, keep=True, start=moment)

    async def _watch_unfinished(self, conn, moment):
        """Silent user but an open sentence: first nudge Google, later restart the line if stuck.
        Returns True when the line was abandoned."""
        if self._speaking or not conn.open_text:
            return False
        if conn.nudged_at is None:
            silent_for = moment - max(conn.last_output_at, self._quiet_since)
            if silent_for >= self.nudge_after_secs:
                conn.nudged_at = moment
                self._count("nudges")
                ended = await self._send_end(conn)
                return not ended
            return False
        waited = moment - conn.nudged_at
        since_restart = moment - self._stall_recovered_at
        if waited < self.stall_after_secs or since_restart < self.stall_cooldown_secs:
            return False
        self._stall_recovered_at = moment
        self._count("stalls")
        logger.warning(f"Ears: line #{conn.number} never finished its sentence; replacing it")
        resend_from = self._replay_point(conn, moment)
        conn.dead = True
        self._drop_active()
        self._close_soon(conn)
        self._start_recovery(resend_from)
        return True

    async def _tidy_retiring(self, moment):
        for conn in list(self._retiring):
            settled = not conn.open_text and moment - max(conn.retired_at, conn.last_output_at) >= self.retire_grace_secs
            overdue = moment - conn.retired_at >= self.retire_max_secs
            if settled or overdue:
                self._retiring.remove(conn)
                self._close_soon(conn)
        spare = self._standby
        if spare is not None and moment - spare.opened_at > STANDBY_MAX_AGE_SECS:
            self._standby = None
            self._close_soon(spare)

    async def _ping_idle(self, moment):
        if not self._sample_rate:
            return
        silence = bytes(2 * int(self._sample_rate * PING_AUDIO_SECS))
        for conn in (self._line, self._standby):
            if conn is None or conn.dead or conn.replaying:
                continue
            if moment - conn.last_sent >= self.idle_ping_secs:
                await self._send_to(conn, silence)

    # -- Pipecat extension points --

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
        """New settings (languages, phrases): let a fresh line take over at the next good moment."""
        if self._closing:
            return
        if self._line is None:
            await self._connect()
            return
        # A standby opened with the old settings is useless now.
        old_spare, self._standby = self._standby, None
        self._rotate_requested = True
        if old_spare is not None:
            await self._close_line(old_spare)

    async def _disconnect(self):
        self._closing = True
        try:
            was_listening = self._line is not None
            me = asyncio.current_task()
            await self._stop_background(me)
            await self._close_every_line()
            leftovers = [job for job in self._helpers if not job.done() and job is not me]
            if leftovers:
                await asyncio.wait(leftovers, timeout=_CLOSE_WAIT_SECS)
            self._ring.clear()
            self._log_traffic()
            if was_listening:
                await self._call_event_handler("on_disconnected")
        finally:
            self._closing = False

    async def _stop_background(self, me):
        """Cancel the supervisor, a standby being opened and a recovery, and wait for each to end."""
        for job in (self._supervisor, self._opening, self._recovering):
            if not isinstance(job, asyncio.Future) or job is me or job.done():
                continue
            job.cancel()
            await asyncio.gather(job, return_exceptions=True)
        self._supervisor = None
        self._opening = None
        self._recovering = None

    async def _close_every_line(self):
        every = [c for c in (self._line, self._standby, *self._retiring) if c is not None]
        self._drop_active()
        self._standby = None
        self._retiring = []
        if every:
            await asyncio.gather(*map(self._close_line, every), return_exceptions=True)

    def _log_traffic(self):
        """One summary line: how much audio arrived and how much of it Google actually got."""
        heard = self.stats["heard_secs"]
        if heard <= 0:
            return
        sent = self.stats["sent_secs"]
        kept_back = max(0.0, 100.0 * (1.0 - sent / heard))
        gate_word = "on" if self.gate_active else "off"
        opened = int(self.stats["gate_opens"])
        logger.info(f"Ears: {heard:.1f} s of audio in, {sent:.1f} s forwarded to Google, "
                    f"{kept_back:.0f}% held back (gate {gate_word}, opened {opened} times)")

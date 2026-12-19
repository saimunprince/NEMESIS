"""Who is speaking: a speaker print per stretch of speech (docs/MULTI_USER_IDENTITY_PLAN.md 5.4).

This module only turns sound into numbers. It does not know any person, holds no enrolled print
and decides nothing: the numbers go to the app's main process (electron/services/identity), which
holds the sealed prints and answers "who". Speech-to-text is not involved: what was said and who
said it are separate questions.

    microphone -> transport -> SpeakerTap -> ears ...        (pipeline.py; the tap passes every frame on)
                                   |
                                   +-- VAD says "started" -> the stretch gets its number (seq)
                                   +-- VAD says "stopped" -> a stretch too short for a print alone is
                                         held a moment, in case the next short one follows close
                                         behind (a short pause inside one sentence); any other
                                         stretch goes to the print model at once
                                         -> print(s), one event per stretch (main matches by seq):
                                         stdout {"event": "speaker", "seq", "ok", "printed", "probes",
                                                 "model", "secs", "over_jarvis", "reason", "mixed"}

The event, one per finished stretch (also when no print could be made):
    seq          the stretch's number: grows by one per stretch within one engine run, given when the
                 stretch starts (latest_seq(), take_turn()), so it is known before the print is ready
    printed      True: `probes` holds 1 to MAX_WINDOWS unit vectors. False: `probes` is [] and
                 `reason` says why: too_short | too_quiet | error
    ok           the same as `printed` (older readers)
    model        {name, version} of the print model ("" when not known)
    secs         seconds of speech-level sound the print was made from
    over_jarvis  heard while Jarvis was talking (maybe Jarvis's own voice from the speakers)
    mixed        the printed sound may hold a second voice: its end does not sound like what came
                 just before it, a joined stretch does not sound like the ones it was joined with,
                 or the stretch was longer than MAX_STRETCH_SECS (its end was not heard); main then
                 names nobody for it
Stretches close together (JOIN_GAP_SECS) that are ALL too short alone are printed together, and each
of them carries that one print; each of them is also printed alone and compared with the others
(`mixed`). A stretch long enough for a print alone is never joined with another: no stretch is
ever named by another stretch's sound.

Off unless the app switches it on (POST /beta/speaker, when People is on and recognition is
allowed) AND the speaker model is on disk. Otherwise the tap is not even in the pipeline, or it
passes frames and does nothing: no number, no sound kept, no event.

Exactly one event per numbered stretch, with two exceptions main covers with its own wait: a stretch
cut short by the switch going off gives no event while the switch stays off (an unprinted "error"
event once it is on again, never a print), and stretches still on their way when the pipeline ends
(the call or the engine stops) give none.

No sound is kept: a stretch lives in memory until its print is made, then it is dropped; how much
may wait at once is bounded (see the limits below). No sound is written to disk. The prints are not
logged here or anywhere in the engine.

The model is a sherpa-onnx speaker-embedding model (tools/fetch-offline-models.js --speaker),
run on the CPU by the runtime the offline voices already use.
"""

from __future__ import annotations

import asyncio
import math
import os
import threading
from collections import deque
from pathlib import Path
from typing import Any

from loguru import logger

SAMPLE_RATE = 16000
MODEL_DIR = "speaker"
# The first of these found in <offline models>/speaker/ is used; JARVIS_SPEAKER_MODEL overrides.
MODEL_FILES = (
    "3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx",
    "wespeaker_en_voxceleb_resnet34.onnx",
    "3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx",
)
MODEL_ENV = "JARVIS_SPEAKER_MODEL"

# A print from less speech than this says little about who spoke.
MIN_SPEECH_SECS = 1.2
# A long stretch is cut into windows, each printed by itself: two people in one stretch then give
# prints that disagree, and the app answers "not sure" instead of picking one.
WINDOW_SECS = 4.0
MAX_WINDOWS = 4
# Sound kept from before the VAD said "started" (it says so about 0.2 s late).
PREROLL_SECS = 0.4
# Never hold more than this of one stretch. A longer stretch keeps its first MAX_STRETCH_SECS and is
# reported `mixed`: the rest, its end included, was not heard, so it may hold a second voice.
MAX_STRETCH_SECS = 30.0

# Joining (first values, not measured on people): a stretch too short for a print alone (but with
# at least CHECK_MIN_SPEECH_SECS of speech, so it can be compared) is held this long; when the next
# such stretch follows within it they belong to one flow of speech and are printed together. The VAD
# ends a stretch after 0.2 s of quiet, so a 0.5 s pause in one sentence gives a gap of about 0.5 s
# between "stopped" and the next "started".
JOIN_GAP_SECS = 0.8
# A held stretch waits at most this long after it ended, even while the next stretch is still going
# (first value): main waits about 1.5 s for the stretches behind a request (TURN_WAIT_MS).
HOLD_MAX_SECS = 1.5
# A stretch with more sound than this (speech or not) is never joined, and its speech is not
# measured on the event loop (first value; a short stretch is measured there in under a millisecond).
JOIN_PIECE_MAX_SECS = 4.0
# At most this much sound and this many stretches wait together for their print.
MAX_JOIN_SECS = 30.0
MAX_JOIN_STRETCHES = 16
# At most this many groups wait for the print model; a stretch beyond that is reported unprinted
# (reason "error") at once, so a slow PC never piles up sound.
MAX_QUEUED_GROUPS = 3

# The end check (first values): the last TAIL_SECS of printed sound is printed alone and compared
# with up to HEAD_MAX_SECS just before it; below MIXED_LINE (cosine) the stretch is `mixed`. Each
# piece needs CHECK_MIN_SPEECH_SECS of speech, or there is nothing to compare. The line comes from
# generated voices only (offline TTS, 16 Bengali voices and one English, 19 Dec 2026, CAM++ model):
# the same voice gave 0.56 at the lowest (99 joins), a different voice 0.71 at the highest and 0.35
# in the middle (512 joins); 0.4 flagged none of the same-voice joins and about two thirds of the
# different-voice ones. Real voices through a real microphone vary more: measure before relying on it.
# The same line is used to compare the pieces of a joined print, each 0.6 to 1.2 s of speech; on the
# same generated voices (five short Bengali commands, 19 Dec 2026) the same voice gave 0.37 at the
# lowest (4% of 160 pairs below 0.4) and a different voice 0.66 at the highest (79% of 2400 pairs
# below 0.4). A piece that cannot be printed counts as not agreeing.
TAIL_SECS = 1.5
HEAD_MAX_SECS = 6.0
CHECK_MIN_SPEECH_SECS = 0.6
MIXED_LINE = 0.4

FRAME_SECS = 0.02
QUIET_DBFS = -50.0
CLIP_LEVEL = 32000
CLIP_SHARE = 0.005

# Why no print, as the app reads it. Anything else (no model, clipped sound, a failure) is "error".
REASONS = ("too_short", "too_quiet")

_lock = threading.Lock()
_extractor: Any = None
_extractor_path: str = ""
_enabled = False
# Bumped each time the switch goes off: sound and prints from before are dropped, never reported.
_generation = 0

_seq_lock = threading.Lock()
_seq = 0  # the number of the last stretch started in this engine run (0: none yet)
_turn_first: int | None = None  # the first stretch started since the last take_turn()


# ── the switch ───────────────────────────────────────────────────────────────


def set_enabled(on: bool) -> bool:
    """The app's switch. Returns what is now true: on only when the model is there too."""
    global _enabled, _generation
    if not on:
        _generation += 1
    _enabled = bool(on)
    return _enabled and available()


def enabled() -> bool:
    return _enabled and available()


# ── stretch numbers ──────────────────────────────────────────────────────────


def _next_seq() -> int:
    global _seq, _turn_first
    with _seq_lock:
        _seq += 1
        if _turn_first is None:
            _turn_first = _seq
        return _seq


def latest_seq() -> int:
    """The number of the last stretch of speech started in this engine run; 0 when none was."""
    with _seq_lock:
        return _seq


def take_turn() -> tuple[int, int] | None:
    """(first, last) of the stretches started since the last call, or None when none was."""
    global _turn_first
    with _seq_lock:
        if _turn_first is None:
            return None
        turn = (_turn_first, _seq)
        _turn_first = None
        return turn


# ── the model ────────────────────────────────────────────────────────────────


def model_path(root: Path | None = None) -> Path | None:
    override = os.environ.get(MODEL_ENV, "").strip()
    if override:
        path = Path(override)
        return path if path.is_file() else None
    if root is None:
        from jarvis_voice.config import offline_models_dir

        root = offline_models_dir()
    for name in MODEL_FILES:
        path = Path(root) / MODEL_DIR / name
        if path.is_file():
            return path
    return None


def available(root: Path | None = None) -> bool:
    return model_path(root) is not None


def model_name(root: Path | None = None) -> str:
    path = model_path(root)
    return path.stem if path else ""


def _load() -> Any:
    """The extractor, loaded once on first use (about half a second). None when it cannot be."""
    global _extractor, _extractor_path
    path = model_path()
    if path is None:
        return None
    with _lock:
        if _extractor is not None and _extractor_path == str(path):
            return _extractor
        try:
            import sherpa_onnx

            config = sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=str(path), num_threads=1, provider="cpu")
            _extractor = sherpa_onnx.SpeakerEmbeddingExtractor(config)
            _extractor_path = str(path)
            logger.info(f"Speaker model loaded: {path.name} ({_extractor.dim} numbers per print)")
        except Exception as error:  # noqa: BLE001 — no model means no speaker recognition, never a crash
            logger.warning(f"Speaker model did not load ({type(error).__name__}); speaker recognition is off")
            _extractor = None
            _extractor_path = ""
        return _extractor


def reset_for_tests() -> None:
    global _extractor, _extractor_path, _enabled, _generation, _seq, _turn_first
    with _lock:
        _extractor = None
        _extractor_path = ""
    _enabled = False
    _generation += 1
    with _seq_lock:
        _seq = 0
        _turn_first = None


# ── sound checks ─────────────────────────────────────────────────────────────


def _samples(pcm: bytes) -> Any:
    import numpy as np

    usable = len(pcm) - (len(pcm) % 2)
    return np.frombuffer(pcm[:usable], dtype="<i2")


def _levels(data: Any, sample_rate: int) -> tuple[Any, Any, int]:
    """Per FRAME_SECS frame: its level in dBFS and whether it is speech-level sound; and the frame size."""
    import numpy as np

    step = max(1, int(sample_rate * FRAME_SECS))
    frames = data[: data.size - (data.size % step)].astype("float32").reshape(-1, step) if data.size >= step else data.astype("float32").reshape(1, -1)
    rms = np.sqrt(np.mean(frames * frames, axis=1)) + 1e-6
    db = 20.0 * np.log10(rms / 32768.0)
    loud = db > QUIET_DBFS
    # Speech-level frames: clearly above the quietest part of this same recording.
    floor = float(np.percentile(db, 10))
    speech = loud & (db > floor + 6.0) if float(np.max(db)) - floor > 6.0 else loud
    return db, speech, step


def measure(pcm: bytes, sample_rate: int = SAMPLE_RATE) -> dict[str, Any]:
    """How usable a recording is: length, how much of it is speech-level sound, loudness, clipping."""
    import numpy as np

    data = _samples(pcm)
    if sample_rate <= 0 or data.size == 0:
        return {"secs": 0.0, "speech_secs": 0.0, "level_db": -120.0, "peak_db": -120.0, "clipped": False}
    db, speech, step = _levels(data, sample_rate)
    voiced = db[speech]
    return {
        "secs": round(data.size / sample_rate, 2),
        "speech_secs": round(float(np.count_nonzero(speech)) * step / sample_rate, 2),
        "level_db": round(float(np.mean(voiced)) if voiced.size else float(np.max(db)), 1),
        "peak_db": round(float(np.max(db)), 1),
        "clipped": bool(np.count_nonzero(np.abs(data.astype("int32")) >= CLIP_LEVEL) / data.size > CLIP_SHARE),
    }


def problem(quality: dict[str, Any], min_speech_secs: float = MIN_SPEECH_SECS) -> str:
    """'' when the recording is usable, else why not."""
    # Sound is there but all of it is faint: say so, instead of "too short".
    if quality["secs"] >= min_speech_secs and -90.0 < quality["peak_db"] < -42.0:
        return "too_quiet"
    if quality["speech_secs"] < min_speech_secs:
        return "too_short"
    if quality["level_db"] < -42.0:
        return "too_quiet"
    if quality["clipped"]:
        return "too_loud"
    return ""


# ── prints ───────────────────────────────────────────────────────────────────


def _print(extractor: Any, data: Any, sample_rate: int) -> list[float] | None:
    stream = extractor.create_stream()
    stream.accept_waveform(sample_rate, data.astype("float32") / 32768.0)
    stream.input_finished()
    if not extractor.is_ready(stream):
        return None
    vector = [float(v) for v in extractor.compute(stream)]
    norm = math.sqrt(sum(v * v for v in vector))
    if not norm > 1e-6 or not all(math.isfinite(v) for v in vector):
        return None
    return [round(v / norm, 6) for v in vector]


def _end_differs(extractor: Any, data: Any, sample_rate: int) -> bool:
    """True when the last TAIL_SECS does not sound like the HEAD_MAX_SECS before it (see MIXED_LINE).

    False when there is too little on either side to compare: then nothing is known either way.
    """
    import numpy as np

    tail = int(TAIL_SECS * sample_rate)
    if tail <= 0 or data.size <= tail:
        return False
    head_from = max(0, data.size - tail - int(HEAD_MAX_SECS * sample_rate))
    _, speech, step = _levels(data, sample_rate)
    need = CHECK_MIN_SPEECH_SECS * sample_rate / step  # frames

    def speech_frames(start: int, end: int) -> int:
        return int(np.count_nonzero(speech[start // step : end // step]))

    if speech_frames(head_from, data.size - tail) < need or speech_frames(data.size - tail, data.size) < need:
        return False
    head = _print(extractor, data[head_from : data.size - tail], sample_rate)
    end = _print(extractor, data[data.size - tail :], sample_rate)
    if not head or not end:
        return False
    return sum(a * b for a, b in zip(head, end)) < MIXED_LINE


def _pieces_differ(extractor: Any, pieces: list[Any], sample_rate: int) -> bool:
    """True when any piece of a joined print does not sound like the rest of it (see MIXED_LINE).

    Unknown counts as not agreeing: a piece or a rest that gives no print makes it True.
    """
    import numpy as np

    if len(pieces) < 2:
        return False
    # With two pieces one comparison says it all; with more, each piece against all the others.
    for index in range(1 if len(pieces) == 2 else len(pieces)):
        rest = np.concatenate([piece for other, piece in enumerate(pieces) if other != index])
        alone = _print(extractor, pieces[index], sample_rate)
        others = _print(extractor, rest, sample_rate)
        if not alone or not others or sum(a * b for a, b in zip(alone, others)) < MIXED_LINE:
            return True
    return False


def embed(
    pcm: bytes,
    sample_rate: int = SAMPLE_RATE,
    *,
    windows: bool = False,
    min_speech_secs: float = MIN_SPEECH_SECS,
    check_end: bool = False,
) -> dict[str, Any]:
    """Prints of one recording (16-bit mono PCM).

    `windows=False`: one print of the whole recording (enrolment samples).
    `windows=True`: a long recording gives up to MAX_WINDOWS prints, one per window (live speech).
    `check_end=True`: the answer also has `mixed` (live speech; see MIXED_LINE).
    """
    extractor = _load()
    if extractor is None:
        return {"ok": False, "reason": "no_model"}
    quality = measure(pcm, sample_rate)
    why = problem(quality, min_speech_secs)
    if why:
        return {"ok": False, "reason": why, "quality": quality}
    data = _samples(pcm)
    pieces = [data]
    window = int(WINDOW_SECS * sample_rate)
    if windows and data.size >= 2 * window:
        count = min(MAX_WINDOWS, data.size // window)
        size = data.size // count
        pieces = [data[i * size : (i + 1) * size] for i in range(count)]
    probes = [vector for vector in (_print(extractor, piece, sample_rate) for piece in pieces) if vector]
    if not probes:
        return {"ok": False, "reason": "no_print", "quality": quality}
    result = {"ok": True, "probes": probes, "model": {"name": model_name(), "version": str(extractor.dim)}, "quality": quality}
    if check_end:
        result["mixed"] = _end_differs(extractor, data, sample_rate)
    return result


def plan_units(speech_secs: list[float], over_jarvis: list[bool], min_speech_secs: float = MIN_SPEECH_SECS) -> list[list[int]]:
    """Which stretches of one flow of speech are printed together (indexes, in order).

    Only stretches that are too short for a print alone but long enough to be compared
    (CHECK_MIN_SPEECH_SECS) are joined: next to each other, all heard over Jarvis's voice or all
    not, joined until there is enough speech, and what is left short at the end of such a run joins
    the unit before it. Every other stretch is a unit by itself: one with enough speech is never
    judged by another stretch's sound, and one too short to compare is never judged by the rest.
    """

    def joinable(index: int) -> bool:
        return CHECK_MIN_SPEECH_SECS <= speech_secs[index] < min_speech_secs

    units: list[list[int]] = []
    run: list[int] = []

    def close_run() -> None:
        made: list[list[int]] = []
        current: list[int] = []
        secs = 0.0
        for index in run:
            current.append(index)
            secs += speech_secs[index]
            if secs >= min_speech_secs:
                made.append(current)
                current, secs = [], 0.0
        if current:
            if made:
                made[-1].extend(current)
            else:
                made.append(current)
        units.extend(made)
        run.clear()

    for index in range(len(speech_secs)):
        if joinable(index) and run and over_jarvis[run[-1]] == over_jarvis[index]:
            run.append(index)
            continue
        close_run()
        if joinable(index):
            run.append(index)
        else:
            units.append([index])
    close_run()
    return units


def _unprinted(reason: str, secs: float = 0.0, model: dict[str, str] | None = None) -> dict[str, Any]:
    return {
        "printed": False,
        "probes": [],
        "model": model or {"name": "", "version": ""},
        "secs": secs,
        "reason": reason if reason in REASONS else "error",
        "mixed": False,
    }


def print_stretches(stretches: list[tuple[bytes, bool]], sample_rate: int = SAMPLE_RATE) -> list[dict[str, Any]]:
    """The prints of one flow of speech: (sound, heard over Jarvis) per stretch -> one result per stretch.

    Blocking (run it in a thread). A result: {printed, probes, model, secs, reason, mixed}.
    """
    extractor = _load()
    if extractor is None:
        return [_unprinted("error") for _ in stretches]
    model = {"name": model_name(), "version": str(extractor.dim)}
    speech = [float(measure(pcm, sample_rate)["speech_secs"]) for pcm, _ in stretches]
    results: list[dict[str, Any]] = [_unprinted("error", model=model) for _ in stretches]
    for unit in plan_units(speech, [over for _, over in stretches]):
        try:
            made = embed(b"".join(stretches[index][0] for index in unit), sample_rate, windows=True, check_end=True)
        except Exception as error:  # noqa: BLE001 — a failed print is reported as no print
            logger.warning(f"Speaker print failed ({type(error).__name__})")
            made = {"ok": False, "reason": "error"}
        quality = made.get("quality") or {}
        secs = float(quality.get("speech_secs", sum(speech[index] for index in unit)))
        if made.get("ok") and len(unit) > 1 and not made.get("mixed"):
            # A joined print: each stretch must sound like the others, or it names nobody.
            try:
                made["mixed"] = _pieces_differ(extractor, [_samples(stretches[index][0]) for index in unit], sample_rate)
            except Exception as error:  # noqa: BLE001 — not compared means not agreeing
                logger.warning(f"Speaker piece check failed ({type(error).__name__})")
                made["mixed"] = True
        if made.get("ok"):
            done = {"printed": True, "probes": made["probes"], "model": made["model"], "secs": secs, "reason": "", "mixed": bool(made.get("mixed"))}
        else:
            done = _unprinted(str(made.get("reason") or "error"), secs, model)
        for index in unit:
            results[index] = done
    return results


# ── the tap in the voice pipeline ────────────────────────────────────────────


class _Stretch:
    """One stretch of speech on its way to a print."""

    __slots__ = ("seq", "generation", "rate", "chunks", "size", "over", "pcm", "cut")

    def __init__(self, seq: int, generation: int, rate: int, chunks: list[bytes], size: int, over: bool) -> None:
        self.seq = seq
        self.generation = generation
        self.rate = rate
        self.chunks: list[bytes] | None = chunks
        self.size = size
        self.over = over
        self.pcm = b""
        # Longer than MAX_STRETCH_SECS: the rest was not kept, so its print is reported `mixed`.
        self.cut = False


def _joinable(stretch: _Stretch) -> bool:
    """Whether a finished stretch may wait to be printed with the next ones (see plan_units)."""
    if stretch.cut or len(stretch.pcm) > int(JOIN_PIECE_MAX_SECS * stretch.rate) * 2:
        return False
    try:
        speech = float(measure(stretch.pcm, stretch.rate)["speech_secs"])
    except Exception:  # noqa: BLE001 — not measured: printed alone, where a failure is reported
        return False
    return CHECK_MIN_SPEECH_SECS <= speech < MIN_SPEECH_SECS


def build_tap(sample_rate: int = SAMPLE_RATE) -> Any:
    """A processor for right after the transport's input, or None when there is no model.

    It passes every frame on untouched. Whatever goes wrong inside it is logged once and
    swallowed: recognising the speaker must never cost a word of the conversation.
    """
    if not available():
        return None

    from pipecat.frames.frames import (
        BotStartedSpeakingFrame,
        BotStoppedSpeakingFrame,
        Frame,
        InputAudioRawFrame,
        VADUserStartedSpeakingFrame,
        VADUserStoppedSpeakingFrame,
    )
    from pipecat.processors.frame_processor import FrameDirection, FrameProcessor

    class SpeakerTap(FrameProcessor):
        def __init__(self) -> None:
            super().__init__(name="SpeakerTap")
            self._rate = sample_rate
            self._pre: deque[bytes] = deque()
            self._pre_bytes = 0
            self._stretch: _Stretch | None = None
            # Finished stretches too short for a print alone, waiting (JOIN_GAP_SECS, at most
            # HOLD_MAX_SECS) for the next short one, then printed together.
            self._group: list[_Stretch] = []
            self._group_bytes = 0
            self._hold_until = 0.0  # loop time: the group goes to the print model by then
            self._flush_at: asyncio.TimerHandle | None = None
            # Groups waiting for the print model, printed one at a time, oldest first.
            self._queue: deque[list[_Stretch]] = deque()
            self._worker: asyncio.Task[None] | None = None
            self._warned = False
            # Jarvis is talking: what the microphone hears then may be Jarvis's own voice coming
            # back from the speakers. Such a stretch is reported with `over_jarvis`, and the app
            # takes it only when it is clearly an enrolled person (someone cutting in).
            self._bot_speaking = False

        async def process_frame(self, frame: Frame, direction: FrameDirection) -> None:
            await super().process_frame(frame, direction)
            try:
                self._look(frame)
            except Exception as error:  # noqa: BLE001
                self._warn("skipped a frame", error)
            await self.push_frame(frame, direction)

        async def cleanup(self) -> None:
            # The pipeline ends: what is on its way is let go without an event (main's wait covers it).
            await super().cleanup()
            self._drop()
            worker, self._worker = self._worker, None
            if worker is not None and not worker.done():
                worker.cancel()

        def _warn(self, what: str, error: BaseException) -> None:
            if not self._warned:
                self._warned = True
                logger.warning(f"Speaker tap {what} ({type(error).__name__}); the conversation is not affected")

        def _drop(self) -> list[_Stretch]:
            """Everything held is let go: sound, waiting stretches, waiting groups. Returns the stretches."""
            dropped = ([self._stretch] if self._stretch is not None else []) + self._group
            for group in self._queue:
                dropped.extend(group)
            for stretch in dropped:
                stretch.chunks = None
                stretch.pcm = b""
            self._pre.clear()
            self._pre_bytes = 0
            self._stretch = None
            self._group = []
            self._group_bytes = 0
            self._queue.clear()
            self._cancel_timer()
            return dropped

        def _lost(self, stretches: list[_Stretch]) -> None:
            """Stretches cut short by the switch going off: an unprinted event each, only once it is on again."""
            if not _enabled:
                return
            for stretch in stretches:
                self._emit(stretch, _unprinted("error"))

        def _cancel_timer(self) -> None:
            if self._flush_at is not None:
                self._flush_at.cancel()
                self._flush_at = None

        def _schedule(self, delay: float) -> None:
            self._cancel_timer()
            self._flush_at = asyncio.get_running_loop().call_later(max(0.0, delay), self._flush_later)

        def _held(self) -> bool:
            return bool(self._pre or self._stretch is not None or self._group or self._queue)

        def _look(self, frame: Frame) -> None:
            if isinstance(frame, BotStartedSpeakingFrame):
                self._bot_speaking = True
                if self._stretch is not None:
                    self._stretch.over = True
            elif isinstance(frame, BotStoppedSpeakingFrame):
                self._bot_speaking = False
            elif isinstance(frame, InputAudioRawFrame):
                # Only the switch is read here (no file check on every frame); the model is
                # looked for once per stretch, when it starts, and again when it is printed.
                stale = self._stretch is not None and self._stretch.generation != _generation
                if not _enabled or stale or (self._group and self._group[0].generation != _generation):
                    if self._held():
                        self._lost(self._drop())
                    if not _enabled:
                        return
                self._rate = frame.sample_rate or self._rate
                if self._stretch is not None:
                    if self._stretch.chunks is not None and self._stretch.size < int(MAX_STRETCH_SECS * self._stretch.rate) * 2:
                        self._stretch.chunks.append(frame.audio)
                        self._stretch.size += len(frame.audio)
                    elif frame.audio:
                        self._stretch.cut = True
                    return
                self._pre.append(frame.audio)
                self._pre_bytes += len(frame.audio)
                limit = int(PREROLL_SECS * self._rate) * 2
                while self._pre and self._pre_bytes - len(self._pre[0]) >= limit:
                    self._pre_bytes -= len(self._pre.popleft())
            elif isinstance(frame, VADUserStartedSpeakingFrame):
                if self._stretch is None and enabled():
                    # The next stretch follows: what waits for it waits no longer than its hold.
                    if self._group:
                        self._schedule(self._hold_until - asyncio.get_running_loop().time())
                    self._stretch = _Stretch(_next_seq(), _generation, self._rate, list(self._pre), self._pre_bytes, self._bot_speaking)
                    self._pre.clear()
                    self._pre_bytes = 0
            elif isinstance(frame, VADUserStoppedSpeakingFrame):
                stretch, self._stretch = self._stretch, None
                if stretch is None:
                    return
                if not _enabled or stretch.generation != _generation:
                    self._lost([stretch] + self._drop())
                    return
                stretch.pcm = b"".join(stretch.chunks or ())
                stretch.chunks = None
                joinable = _joinable(stretch)
                if self._group and (
                    not joinable
                    or self._group_bytes + len(stretch.pcm) > int(MAX_JOIN_SECS * stretch.rate) * 2
                    or len(self._group) >= MAX_JOIN_STRETCHES
                    or self._group[0].rate != stretch.rate
                    or self._group[-1].over != stretch.over
                ):
                    self._flush()
                if not joinable:
                    # Enough speech for a print alone, or too little to compare: printed alone, now.
                    self._send([stretch])
                    return
                now = asyncio.get_running_loop().time()
                if not self._group:
                    self._hold_until = now + HOLD_MAX_SECS
                self._group.append(stretch)
                self._group_bytes += len(stretch.pcm)
                self._schedule(min(JOIN_GAP_SECS, self._hold_until - now))

        def _flush_later(self) -> None:
            self._flush_at = None
            try:
                self._flush()
            except Exception as error:  # noqa: BLE001
                self._warn("lost a print", error)

        def _flush(self) -> None:
            """The waiting stretches go to the print model as one group."""
            self._cancel_timer()
            group, self._group, self._group_bytes = self._group, [], 0
            self._send(group)

        def _send(self, group: list[_Stretch]) -> None:
            if not group:
                return
            if group[0].generation != _generation:
                self._lost(group)
                return
            if not _enabled:
                return
            if len(self._queue) >= MAX_QUEUED_GROUPS:
                # The print model is far behind: these stretches are reported unprinted, not kept.
                for stretch in group:
                    stretch.pcm = b""
                    self._emit(stretch, _unprinted("error"))
                return
            self._queue.append(group)
            if self._worker is None or self._worker.done():
                self._worker = asyncio.get_running_loop().create_task(self._work())

        async def _work(self) -> None:
            while self._queue:
                group = self._queue.popleft()
                generation = group[0].generation
                sound = [(stretch.pcm, stretch.over) for stretch in group]
                for stretch in group:
                    stretch.pcm = b""
                if not _enabled or generation != _generation:
                    del sound
                    self._lost(group)  # switched off before its print: not printed
                    continue
                try:
                    results = await asyncio.to_thread(print_stretches, sound, group[0].rate)
                except Exception as error:  # noqa: BLE001
                    logger.warning(f"Speaker print failed ({type(error).__name__})")
                    results = [_unprinted("error") for _ in group]
                del sound
                if not _enabled or generation != _generation:
                    self._lost(group)  # switched off meanwhile: the print is not sent
                    continue
                for stretch, result in zip(group, results):
                    if stretch.cut and result["printed"]:
                        result = {**result, "mixed": True}
                    self._emit(stretch, result)

        def _emit(self, stretch: _Stretch, result: dict[str, Any]) -> None:
            from jarvis_voice.host import emit

            emit(
                "speaker",
                seq=stretch.seq,
                ok=bool(result["printed"]),
                printed=bool(result["printed"]),
                probes=result["probes"],
                model=result["model"],
                secs=result["secs"],
                over_jarvis=stretch.over,
                reason=result["reason"],
                mixed=bool(result["mixed"]),
            )

    return SpeakerTap()

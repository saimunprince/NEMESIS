"""Who is speaking: a speaker print per stretch of speech (docs/MULTI_USER_IDENTITY_PLAN.md 5.4).

This module only turns sound into numbers. It does not know any person, holds no enrolled print
and decides nothing: the numbers go to the app's main process (electron/services/identity), which
holds the sealed prints and answers "who". Speech-to-text is not involved: what was said and who
said it are separate questions.

    microphone -> transport -> SpeakerTap -> ears ...        (pipeline.py; the tap passes every frame on)
                                   |
                                   +-- VAD says "stopped" -> print(s) of that stretch
                                         -> stdout {"event": "speaker", "probes": [[...]], "model": ..., "secs": ...}

Off unless the app switches it on (POST /beta/speaker, when People is on and recognition is
allowed) AND the speaker model is on disk. Otherwise the tap is not even in the pipeline, or it
passes frames and does nothing.

No sound is kept: a stretch lives in memory until its print is made, then it is dropped. The
prints are not logged here or anywhere in the engine.

The model is a sherpa-onnx speaker-embedding model (tools/fetch-offline-models.js --speaker),
run on the CPU by the runtime the offline voices already use.
"""

from __future__ import annotations

import asyncio
import math
import os
import threading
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
# Never hold more than this of one stretch.
MAX_STRETCH_SECS = 30.0

FRAME_SECS = 0.02
QUIET_DBFS = -50.0
CLIP_LEVEL = 32000
CLIP_SHARE = 0.005

_lock = threading.Lock()
_extractor: Any = None
_extractor_path: str = ""
_enabled = False


# ── the switch ───────────────────────────────────────────────────────────────


def set_enabled(on: bool) -> bool:
    """The app's switch. Returns what is now true: on only when the model is there too."""
    global _enabled
    _enabled = bool(on)
    return _enabled and available()


def enabled() -> bool:
    return _enabled and available()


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
    global _extractor, _extractor_path, _enabled
    with _lock:
        _extractor = None
        _extractor_path = ""
    _enabled = False


# ── sound checks ─────────────────────────────────────────────────────────────


def _samples(pcm: bytes) -> Any:
    import numpy as np

    usable = len(pcm) - (len(pcm) % 2)
    return np.frombuffer(pcm[:usable], dtype="<i2")


def measure(pcm: bytes, sample_rate: int = SAMPLE_RATE) -> dict[str, Any]:
    """How usable a recording is: length, how much of it is speech-level sound, loudness, clipping."""
    import numpy as np

    data = _samples(pcm)
    if sample_rate <= 0 or data.size == 0:
        return {"secs": 0.0, "speech_secs": 0.0, "level_db": -120.0, "peak_db": -120.0, "clipped": False}
    step = max(1, int(sample_rate * FRAME_SECS))
    frames = data[: data.size - (data.size % step)].astype("float32").reshape(-1, step) if data.size >= step else data.astype("float32").reshape(1, -1)
    rms = np.sqrt(np.mean(frames * frames, axis=1)) + 1e-6
    db = 20.0 * np.log10(rms / 32768.0)
    loud = db > QUIET_DBFS
    # Speech-level frames: clearly above the quietest part of this same recording.
    floor = float(np.percentile(db, 10))
    speech = loud & (db > floor + 6.0) if float(np.max(db)) - floor > 6.0 else loud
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


def embed(pcm: bytes, sample_rate: int = SAMPLE_RATE, *, windows: bool = False, min_speech_secs: float = MIN_SPEECH_SECS) -> dict[str, Any]:
    """Prints of one recording (16-bit mono PCM).

    `windows=False`: one print of the whole recording (enrolment samples).
    `windows=True`: a long recording gives up to MAX_WINDOWS prints, one per window (live speech).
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
    return {"ok": True, "probes": probes, "model": {"name": model_name(), "version": str(extractor.dim)}, "quality": quality}


# ── the tap in the voice pipeline ────────────────────────────────────────────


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
            self._pre: list[bytes] = []
            self._pre_bytes = 0
            self._stretch: list[bytes] | None = None
            self._stretch_bytes = 0
            self._warned = False
            # Jarvis is talking: what the microphone hears then may be Jarvis's own voice coming
            # back from the speakers. Such a stretch is reported with `over_jarvis`, and the app
            # takes it only when it is clearly an enrolled person (someone cutting in).
            self._bot_speaking = False
            self._over_bot = False
            self._jobs: set[asyncio.Task[None]] = set()

        async def process_frame(self, frame: Frame, direction: FrameDirection) -> None:
            await super().process_frame(frame, direction)
            try:
                self._look(frame)
            except Exception as error:  # noqa: BLE001
                if not self._warned:
                    self._warned = True
                    logger.warning(f"Speaker tap skipped a frame ({type(error).__name__}); the conversation is not affected")
            await self.push_frame(frame, direction)

        def _look(self, frame: Frame) -> None:
            if isinstance(frame, BotStartedSpeakingFrame):
                self._bot_speaking = True
                if self._stretch is not None:
                    self._over_bot = True
            elif isinstance(frame, BotStoppedSpeakingFrame):
                self._bot_speaking = False
            elif isinstance(frame, InputAudioRawFrame):
                if not enabled():
                    self._pre, self._pre_bytes, self._stretch = [], 0, None
                    return
                self._rate = frame.sample_rate or self._rate
                if self._stretch is not None:
                    if self._stretch_bytes < int(MAX_STRETCH_SECS * self._rate) * 2:
                        self._stretch.append(frame.audio)
                        self._stretch_bytes += len(frame.audio)
                    return
                self._pre.append(frame.audio)
                self._pre_bytes += len(frame.audio)
                limit = int(PREROLL_SECS * self._rate) * 2
                while self._pre and self._pre_bytes - len(self._pre[0]) >= limit:
                    self._pre_bytes -= len(self._pre.pop(0))
            elif isinstance(frame, VADUserStartedSpeakingFrame):
                if enabled() and self._stretch is None:
                    self._stretch = list(self._pre)
                    self._over_bot = self._bot_speaking
                    self._stretch_bytes = self._pre_bytes
                    self._pre, self._pre_bytes = [], 0
            elif isinstance(frame, VADUserStoppedSpeakingFrame):
                stretch, self._stretch, self._stretch_bytes = self._stretch, None, 0
                if stretch and enabled():
                    job = asyncio.get_running_loop().create_task(self._report(b"".join(stretch), self._rate, self._over_bot))
                    self._jobs.add(job)
                    job.add_done_callback(self._jobs.discard)

        async def _report(self, pcm: bytes, rate: int, over_jarvis: bool = False) -> None:
            try:
                result = await asyncio.to_thread(embed, pcm, rate, windows=True)
            except Exception as error:  # noqa: BLE001
                logger.warning(f"Speaker print failed ({type(error).__name__})")
                return
            from jarvis_voice.host import emit

            if result.get("ok"):
                emit(
                    "speaker",
                    ok=True,
                    probes=result["probes"],
                    model=result["model"],
                    secs=result["quality"]["speech_secs"],
                    over_jarvis=over_jarvis,
                )
            else:
                # Too little speech to say who. The app treats this as no new evidence: what it knew
                # of the speaker stays until it goes stale there (identity/fusion.js).
                emit("speaker", ok=False, reason=str(result.get("reason") or "no_print"))

    return SpeakerTap()

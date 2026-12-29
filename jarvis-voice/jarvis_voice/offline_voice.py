"""Offline speech: listening and speaking on this PC, no internet (sherpa-onnx).

    ears    Whisper base (int8) — one whole utterance at a time, after the VAD says the
            user stopped (Pipecat's SegmentedSTTService). The VAD already runs in the
            user aggregator (pipeline.build_user_params) and broadcasts its frames
            upstream, so nothing else changes in the pipeline.
    voice   VITS: piper "lessac" for English, mimic3 "bn multi" for Bangla. Chosen per
            piece of text: Bangla script -> the Bangla voice, anything else -> English.

With the owner's LAN Ollama as the brain the whole "New" voice lane then runs without
the internet. The setting is `speech` in the app config (config.SPEECH_MODES);
`choose_speech` makes the per-session choice for "auto".

Models are loaded lazily, once per engine process, and every model call runs in a
worker thread (asyncio.to_thread) — a model call never blocks the event loop.
Model files: config.offline_models_dir() (JARVIS_OFFLINE_MODELS overrides it);
tools/fetch-offline-models.js downloads and checks them.

Known limits: Whisper base writes Bangla in Latin letters and is weaker than the cloud
ears on Bangla; text in Latin letters is always read with the English voice (so Bangla
written in Latin letters sounds English); no expressive directions ("[sigh]" is dropped).
Whisper is loaded with a hex copy of its tokens file (whisper_tokens) so Bengali letters
split across two tokens are not lost.
"""

from __future__ import annotations

import asyncio
import os
import re
import socket
import threading
from collections.abc import AsyncGenerator, Callable
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import numpy as np
from loguru import logger
from pipecat.frames.frames import ErrorFrame, Frame, TranscriptionFrame, TTSAudioRawFrame
from pipecat.services.settings import STTSettings, TTSSettings
from pipecat.services.stt_service import SegmentedSTTService
from pipecat.services.tts_service import TTSService
from pipecat.utils.time import time_now_iso8601

from jarvis_voice.config import (
    OFFLINE_FILES,
    OFFLINE_STT_DIR,
    OFFLINE_STT_SMALL_DIR,
    OFFLINE_TTS_DIRS,
    ConfigError,
    Settings,
    offline_models_dir,
    offline_speech_problem,
)
from jarvis_voice.tts_gemini import ReplyChunkAggregator, split_reply
from jarvis_voice.whisper_tokens import hex_tokens_file, text_from_result

# The cloud speech we probe in "auto" (custom mode: the user's Gemini key talks to Google).
GOOGLE_SPEECH_HOST = ("generativelanguage.googleapis.com", 443)
PROBE_TIMEOUT_SECS = 1.5
# Whisper reads at most 30 s per call; longer segments are cut into windows of this size.
WHISPER_WINDOW_SECS = 28.0
# Silence added after each segment (SegmentedSTTService) so the last word is not cut.
TRAILING_SILENCE_SECS = 0.3
# Shorter than this (speech, without the padding) is a click or a breath: not sent to Whisper,
# which tends to invent "Thank you." for near-empty audio.
MIN_SPEECH_SECS = 0.25
# Bengali script block.
_BENGALI = re.compile(r"[ঀ-৿]")
# Sentence ends (Latin and the Bangla daari), to speak a long chunk piece by piece.
_SENTENCE_END = re.compile(r"(?<=[.!?।])\s+")
# What split_reply leaves for a sound ("<sigh>") — the VITS voices cannot make it.
_SOUND_TAG = re.compile(r"<[^<>]*>")
# Whisper's own markers for "no speech": "[BLANK_AUDIO]", "(music)", "*laughs*".
_NON_SPEECH = re.compile(r"^\s*(\[[^\]]*\]|\([^)]*\)|\*[^*]*\*)\s*$")


def _threads() -> int:
    return max(1, min(4, os.cpu_count() or 1))


# ── Choices ──────────────────────────────────────────────────────────────────


def stt_language(language: str) -> str:
    """Whisper's language for the app's Language switch: bn / en fixed, auto = Whisper detects."""
    return language if language in ("bn", "en") else ""


def tts_language(text: str) -> str:
    """Which voice reads this text: Bangla script -> 'bn', anything else -> 'en'."""
    return "bn" if _BENGALI.search(text) else "en"


# Which Whisper the ears use: "base" (default) or "small" (set per session from the app setting).
_ears = "base"


def set_ears(name: str, root: Path | None = None) -> str:
    """Pick the ears model; "small" only when its files are installed. Returns the one in use."""
    global _ears
    root = root or offline_models_dir()
    want = "small" if name == "small" else "base"
    if want == "small" and not all((root / OFFLINE_STT_SMALL_DIR / f).exists() for f in OFFLINE_FILES[OFFLINE_STT_SMALL_DIR]):
        logger.warning("Offline ears: Whisper small is not installed, using base")
        want = "base"
    _ears = want
    return _ears


def model_paths(root: Path | None = None) -> dict[str, dict[str, str]]:
    """Every model file the offline speech uses, as absolute paths."""
    root = root or offline_models_dir()
    folder = OFFLINE_STT_SMALL_DIR if _ears == "small" else OFFLINE_STT_DIR
    stt = root / folder
    encoder, decoder, tokens = OFFLINE_FILES[folder]
    paths: dict[str, dict[str, str]] = {"stt": {"encoder": str(stt / encoder), "decoder": str(stt / decoder), "tokens": str(stt / tokens)}}
    for language, folder in OFFLINE_TTS_DIRS.items():
        model, tokens, data = OFFLINE_FILES[folder]
        paths[language] = {"model": str(root / folder / model), "tokens": str(root / folder / tokens), "data_dir": str(root / folder / data)}
    return paths


def cloud_speech_address(settings: Settings) -> tuple[str, int]:
    """Host and port of the cloud speech this session would otherwise use."""
    if settings.is_cloud and settings.cloud.url:
        parts = urlsplit(settings.cloud.url)
        return parts.hostname or "", parts.port or (443 if parts.scheme == "https" else 80)
    return GOOGLE_SPEECH_HOST


def speech_reachable(settings: Settings, timeout: float = PROBE_TIMEOUT_SECS) -> bool:
    """Cheap check: does a TCP connection to the cloud speech open within `timeout`?"""
    host, port = cloud_speech_address(settings)
    if not host:
        return False
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def choose_speech(settings: Settings, probe: Callable[[Settings], bool] = speech_reachable) -> str:
    """'cloud' or 'offline' for this session. Blocking (the probe) — call it in a thread.

    cloud    always cloud (the default; unchanged behaviour)
    offline  always offline; ConfigError offline_models_missing when it cannot run
    auto     offline when it can run AND (the brain is the owner's Ollama, or there is no
             Gemini key on own keys, or the cloud speech does not answer); else cloud
    """
    local_only = getattr(settings, "local_only", False) is True
    if settings.speech == "cloud" and not local_only:
        return "cloud"
    problem = offline_speech_problem()
    if local_only and problem:
        # Local-only mode (local_only.py): offline or nothing — never the cloud speech, never a probe of it.
        from jarvis_voice import local_only as local_only_mode

        raise ConfigError(local_only_mode.CODE_MISSING, local_only_mode.speech_problem(problem))
    if settings.speech == "offline" or local_only:
        if problem:
            raise ConfigError("offline_models_missing", f"Offline speech is not available: {problem}")
        return "offline"
    if problem:
        logger.info(f"Speech auto: cloud (offline not available — {problem})")
        return "cloud"
    if not settings.is_cloud and settings.brain.provider == "ollama":
        logger.info("Speech auto: offline (the brain is local Ollama)")
        return "offline"
    if not settings.is_cloud and not settings.keys.gemini:
        logger.info("Speech auto: offline (no Gemini key)")
        return "offline"
    if not probe(settings):
        logger.warning("Speech auto: offline (the cloud speech did not answer)")
        return "offline"
    return "cloud"


# ── Models (once per process) ────────────────────────────────────────────────

_models: dict[tuple[str, str], Any] = {}
# Recognizer keys loaded with the hex tokens file (their results are read with text_from_result).
_hex_models: set[tuple[str, str, str]] = set()
_model_locks: dict[tuple[str, str], threading.Lock] = {}
_models_lock = threading.Lock()


def _lock_for(key: tuple[str, str]) -> threading.Lock:
    with _models_lock:
        return _model_locks.setdefault(key, threading.Lock())


def recognizer(language: str = "") -> Any:
    """The Whisper recognizer for a language ('' = detect). Loaded on first use. Blocking."""
    key = ("stt", _ears, language)
    with _lock_for(key):
        if key not in _models:
            import sherpa_onnx

            paths = model_paths()["stt"]
            logger.info(f"Offline ears: loading Whisper {_ears} (language '{language or 'auto'}')")
            # Hex tokens keep Bengali letters whose bytes are split over two tokens
            # (whisper_tokens). If the copy cannot be made, the plain tokens still work.
            tokens = paths["tokens"]
            try:
                tokens = str(hex_tokens_file(paths["tokens"]))
                _hex_models.add(key)
            except OSError as error:
                logger.warning(f"Offline ears: hex tokens not available ({error}); Bengali letters may be dropped")
                _hex_models.discard(key)
            _models[key] = sherpa_onnx.OfflineRecognizer.from_whisper(
                encoder=paths["encoder"], decoder=paths["decoder"], tokens=tokens,
                language=language, task="transcribe", num_threads=_threads(),
            )
        return _models[key]


def synthesizer(language: str) -> Any:
    """The VITS voice for 'en' or 'bn'. Loaded on first use. Blocking."""
    language = "bn" if language == "bn" else "en"
    key = ("tts", language)
    with _lock_for(key):
        if key not in _models:
            import sherpa_onnx

            paths = model_paths()[language]
            logger.info(f"Offline voice: loading the '{language}' VITS voice")
            config = sherpa_onnx.OfflineTtsConfig(
                model=sherpa_onnx.OfflineTtsModelConfig(
                    vits=sherpa_onnx.OfflineTtsVitsModelConfig(model=paths["model"], tokens=paths["tokens"], data_dir=paths["data_dir"]),
                    num_threads=_threads(),
                ),
            )
            _models[key] = sherpa_onnx.OfflineTts(config)
        return _models[key]


def preload(language: str = "auto") -> None:
    """Load the ears and the voice(s) a session will need — off the event loop. Blocking."""
    recognizer(stt_language(language))
    for voice in (("bn",) if language == "bn" else ("en", "bn") if language == "auto" else ("en",)):
        synthesizer(voice)


def transcribe(pcm16: bytes, sample_rate: int, language: str = "") -> str:
    """16-bit mono PCM -> text. Blocking (run it in a thread)."""
    samples = np.frombuffer(pcm16[: len(pcm16) - (len(pcm16) % 2)], dtype=np.int16).astype(np.float32) / 32768.0
    if samples.size == 0:
        return ""
    model = recognizer(language)
    hex_tokens = ("stt", _ears, language) in _hex_models
    window = int(WHISPER_WINDOW_SECS * sample_rate)
    texts = []
    with _lock_for(("stt", language)):
        for start in range(0, samples.size, window):
            stream = model.create_stream()
            stream.accept_waveform(sample_rate, samples[start : start + window])
            model.decode_stream(stream)
            text = text_from_result(stream.result, hex_tokens)
            if text and not _NON_SPEECH.match(text):
                texts.append(text)
    return " ".join(texts)


def synthesize(text: str, language: str, sample_rate: int | None = None) -> tuple[np.ndarray, int]:
    """Text -> (float32 samples, rate). Resampled to `sample_rate` when given. Blocking."""
    tts = synthesizer(language)
    with _lock_for(("tts", "bn" if language == "bn" else "en")):
        audio = tts.generate(text, sid=0, speed=1.0)
    samples = np.asarray(audio.samples, dtype=np.float32)
    rate = int(audio.sample_rate)
    if sample_rate and sample_rate != rate and samples.size:
        import soxr

        samples = soxr.resample(samples, rate, sample_rate).astype(np.float32)
        rate = sample_rate
    return samples, rate


def speakable_pieces(text: str) -> list[tuple[str, str]]:
    """A reply chunk -> [(voice language, sentence)]: directions and sound tags dropped."""
    segments, _ = split_reply(text, "", "")
    pieces: list[tuple[str, str]] = []
    for _style, spoken in segments:
        spoken = " ".join(_SOUND_TAG.sub(" ", spoken).split())
        for sentence in _SENTENCE_END.split(spoken):
            sentence = sentence.strip()
            if any(char.isalnum() for char in sentence):
                pieces.append((tts_language(sentence), sentence))
    return pieces


# ── Pipecat services ─────────────────────────────────────────────────────────


class OfflineSTTService(SegmentedSTTService):
    """Whisper base on this PC: one transcript per VAD segment."""

    def __init__(self, *, language: str = "auto", **kwargs):
        self._language = stt_language(language)
        super().__init__(
            trailing_silence_secs=TRAILING_SILENCE_SECS,
            settings=STTSettings(model=f"sherpa-whisper-{_ears}", language=self._language or None),
            **kwargs,
        )

    @property
    def wants_wav_segments(self) -> bool:
        """Raw 16-bit PCM, which the model reads directly."""
        return False

    def can_generate_metrics(self) -> bool:
        return True

    async def run_stt(self, audio: bytes) -> AsyncGenerator[Frame, None]:
        padding = int(self.sample_rate * TRAILING_SILENCE_SECS) * 2
        if len(audio) - padding < int(self.sample_rate * MIN_SPEECH_SECS) * 2:
            return
        await self.start_processing_metrics()
        try:
            text = await asyncio.to_thread(transcribe, audio, self.sample_rate, self._language)
        except Exception as error:  # noqa: BLE001 — one bad segment must not end the session
            await self.stop_processing_metrics()
            yield ErrorFrame(error=f"Offline ears error: {error}")
            return
        await self.stop_processing_metrics()
        if text:
            from jarvis_voice import pin_mask

            logger.debug(f"Offline ears: [{pin_mask.heard(text)}]")  # SEC-15: a PIN answer is not logged
            yield TranscriptionFrame(text, self._user_id, time_now_iso8601(), self._language or None)


class OfflineTTSService(TTSService):
    """VITS voices on this PC. Same reply chunking as the cloud voice (ReplyChunkAggregator):
    the first sentence goes alone, so the first audio comes quickly."""

    def __init__(
        self,
        *,
        chunk_min_chars: int = 220,
        chunk_next_min_chars: int = 400,
        chunk_max_hold_secs: float = 1.0,
        garbled_filter: bool = True,
        **kwargs,
    ):
        # A broken reply ("systemsystemsystem the the the") is not spoken (garbled.py).
        self._garbled_filter = garbled_filter
        super().__init__(
            push_start_frame=True,
            push_stop_frames=True,
            settings=TTSSettings(model="sherpa-vits", voice="lessac/bn-multi", language=None),
            **kwargs,
        )
        self._text_aggregator = ReplyChunkAggregator(
            min_chars=chunk_min_chars,
            next_min_chars=chunk_next_min_chars,
            max_hold_secs=chunk_max_hold_secs,
            aggregation_type=self._text_aggregation_mode,
        )

    def can_generate_metrics(self) -> bool:
        return True

    async def run_tts(self, text: str, context_id: str) -> AsyncGenerator[Frame, None]:
        if self._garbled_filter:
            from jarvis_voice.garbled import speakable

            if not speakable(text):
                return
        pieces = speakable_pieces(text)
        if not pieces:
            return
        rate = self.sample_rate or 24000
        chunk_size = self.chunk_size or rate
        first = True
        try:
            await self.start_tts_usage_metrics(text)
            for language, sentence in pieces:
                samples, _ = await asyncio.to_thread(synthesize, sentence, language, rate)
                if first:
                    await self.stop_ttfb_metrics()
                    first = False
                audio = (np.clip(samples, -1.0, 1.0) * 32767).astype(np.int16).tobytes()
                for start in range(0, len(audio), chunk_size):
                    piece = audio[start : start + chunk_size]
                    piece = piece[: len(piece) - (len(piece) % 2)]
                    if piece:
                        yield TTSAudioRawFrame(piece, rate, 1, context_id=context_id)
        except Exception as error:  # noqa: BLE001
            yield ErrorFrame(error=f"Voice error: {error}")
        finally:
            await self.stop_ttfb_metrics()

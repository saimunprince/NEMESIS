"""Meeting notes (B7): write down one piece of a meeting the user chose to record.

Idea ported from the owner's red-hawk repo (actions/meeting_mode.py: record -> transcribe ->
summary with decisions / action items / open questions). Here nothing records on its own: the app
captures the user's microphone and the PC's sound only after the user pressed Start, sends a piece
(<= MAX_CHUNK_SECS of 16-bit mono PCM) at a time, and this module writes it down on the SAME speech
path Jarvis already uses for listening — no new provider:

    offline  sherpa-onnx Whisper on this PC (offline_voice.py) — nothing leaves the PC
    google   the user's own Gemini key, Google's file transcription model (clip_ears.DirectClipTranscriber,
             the push-to-talk ears' model and languages, incl. the user's added speech languages)
    cloud    the Jarvis Cloud gateway's transcription (clip_ears.CloudClipTranscriber)

Which one: the app's speech setting (Settings > Voice). cloud = google / cloud; offline = offline;
auto = offline when it can run and there is no Gemini key (or the brain is local Ollama), else the
cloud path, falling back to offline for a piece the cloud could not take (network).

Audio is never written to disk here (the app keeps it only when the user chose to). A silent piece
is not uploaded at all. The summary is written by the user's own brain through the tool-less
visual drawer (visual.py kind "meeting"), not here.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import hashlib
from typing import Any

import numpy as np
from loguru import logger

from jarvis_voice import config, offline_voice
from jarvis_voice.clip_ears import (
    SILENT_PEAK,
    ClipError,
    CloudClipTranscriber,
    DirectClipTranscriber,
    _resample,
    encode_clip,
)
from jarvis_voice.config import ConfigError, Settings

MAX_CHUNK_SECS = 60.0
MIN_CHUNK_SECS = 0.5
RATES = (16000, 24000, 48000)
TIMEOUT_SECS = 45.0
_MEETING_CHARACTER = {"id": "meeting", "name": "Jarvis", "gender": "male", "prompt": "Jarvis"}

# One live transcriber at a time (a meeting is one at a time); rebuilt when the route / key changes.
_cached: tuple[str, Any] | None = None


def meeting_settings(payload: Any) -> Settings:
    """The app's config for this piece: route, keys, speech mode, language and added languages."""
    if not isinstance(payload, dict):
        raise ConfigError("bad_config", "config: an object is required")
    parsed = config.parse_app_config({**payload, "character": dict(_MEETING_CHARACTER), "agent": None})
    settings = config._file_settings()
    settings.mode, settings.voice_engine = parsed.mode, parsed.voice_engine
    settings.brain, settings.keys, settings.cloud = parsed.brain, parsed.keys, parsed.cloud
    settings.character = parsed.character
    settings.speech, settings.offline_ears, settings.language = parsed.speech, parsed.offline_ears, parsed.language
    config._with_languages(settings, parsed.extra_languages)
    return settings


def route_for(settings: Settings) -> str:
    """'offline' | 'google' | 'cloud' | '' (no way to write it down: the code says why, see `missing`)."""
    offline_ok = not config.offline_speech_problem()
    if settings.speech == "offline":
        return "offline" if offline_ok else ""
    cloud_route = "cloud" if settings.is_cloud else ("google" if settings.keys.gemini else "")
    if settings.speech == "auto" and offline_ok:
        if not cloud_route or (not settings.is_cloud and settings.brain.provider == "ollama"):
            return "offline"
    if cloud_route == "cloud" and not settings.cloud.transcribe:
        return "offline" if settings.speech == "auto" and offline_ok else ""
    return cloud_route


def missing(settings: Settings) -> str:
    if settings.speech == "offline":
        return "offline_models_missing"
    if settings.is_cloud:
        return "cloud_no_transcribe"
    return "gemini_key_missing"


def _decode(payload: dict[str, Any]) -> tuple[bytes, int]:
    rate = payload.get("rate", 16000)
    if not isinstance(rate, int) or rate not in RATES:
        raise ConfigError("bad_request", f"rate: {' | '.join(str(r) for r in RATES)}")
    raw = payload.get("audio")
    if not isinstance(raw, str) or not raw:
        raise ConfigError("bad_request", "audio: base64 PCM16 is required")
    if len(raw) > int(MAX_CHUNK_SECS * rate * 2 * 4 / 3) + 16:
        raise ConfigError("bad_request", f"audio: at most {int(MAX_CHUNK_SECS)} s")
    try:
        pcm = base64.b64decode(raw, validate=True)
    except (binascii.Error, ValueError) as error:
        raise ConfigError("bad_request", "audio: not base64") from error
    pcm = pcm[: len(pcm) - (len(pcm) % 2)]
    return _resample(pcm, rate), 16000


def is_silent(pcm: bytes) -> bool:
    if not pcm:
        return True
    return int(np.abs(np.frombuffer(pcm, dtype=np.int16).astype(np.int32)).max()) < SILENT_PEAK


def _transcriber(settings: Settings, route: str) -> Any:
    global _cached
    if route == "cloud":
        key = "cloud|" + hashlib.sha256(f"{settings.cloud.url}|{settings.cloud.token}".encode()).hexdigest()
    else:
        langs = ",".join(settings.ears.clip_languages)
        key = "google|" + hashlib.sha256(f"{settings.keys.gemini}|{settings.ears.clip_model}|{langs}".encode()).hexdigest()
    if _cached and _cached[0] == key:
        return _cached[1]
    old = _cached[1] if _cached else None
    if route == "cloud":
        made: Any = CloudClipTranscriber(url=settings.cloud.url, token=settings.cloud.token, timeout_secs=TIMEOUT_SECS)
    else:
        made = DirectClipTranscriber(
            api_key=settings.keys.gemini, model=settings.ears.clip_model, languages=list(settings.ears.clip_languages), timeout_secs=TIMEOUT_SECS
        )
    _cached = (key, made)
    if old is not None:
        asyncio.get_running_loop().create_task(old.close())
    return made


async def _offline(settings: Settings, pcm: bytes) -> str:
    offline_voice.set_ears(settings.offline_ears)
    return await asyncio.to_thread(offline_voice.transcribe, pcm, 16000, offline_voice.stt_language(settings.language))


async def transcribe(payload: Any) -> dict[str, Any]:
    """POST /meeting/transcribe {audio: base64 PCM16 mono, rate, config}. -> {ok, text, route} | {ok: False, code}."""
    if not isinstance(payload, dict):
        raise ConfigError("bad_request", "a JSON object is required")
    settings = meeting_settings(payload.get("config"))
    pcm, rate = _decode(payload)
    if len(pcm) / 2 / rate < MIN_CHUNK_SECS or is_silent(pcm):
        # Nothing said: nothing is uploaded.
        return {"ok": True, "text": "", "route": "", "silent": True}
    route = route_for(settings)
    if not route:
        return {"ok": False, "code": missing(settings)}
    if route == "offline":
        return {"ok": True, "text": " ".join((await _offline(settings, pcm)).split()), "route": "offline"}
    audio, mime = encode_clip(pcm, rate)
    try:
        text = await _transcriber(settings, route).transcribe(audio, mime, config.hint_phrases(settings))
    except ClipError as error:
        # "auto": a piece the cloud could not take (network) is written down on this PC instead.
        if error.code == "network" and settings.speech == "auto" and not config.offline_speech_problem():
            logger.warning("Meeting: cloud transcription unreachable — this piece offline")
            return {"ok": True, "text": " ".join((await _offline(settings, pcm)).split()), "route": "offline"}
        logger.warning(f"Meeting: transcription failed ({error.code})")
        return {"ok": False, "code": error.code, "permanent": error.permanent}
    return {"ok": True, "text": text, "route": route}


async def close() -> None:
    global _cached
    if _cached:
        try:
            await _cached[1].close()
        finally:
            _cached = None

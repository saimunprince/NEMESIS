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

Who said what (People; docs/MULTI_USER_IDENTITY_PLAN.md 5.5): when the request carries
`speakers: true` and both models are installed (diarize.py), a piece on the OFFLINE path is split
into speaker turns and written down turn by turn. The answer then also has `lines`
[{speaker, text, start, end}] and `speakers` [{index, seconds, print}]; a speaker number means
something inside that piece only, and no name is known here. `text` is still the plain text of
the whole piece, so a caller that knows nothing of speakers reads what it always read. The two
cloud paths are unchanged in this version: a piece written down by Google or by Jarvis Cloud
comes back whole, with no speakers. How often the speakers are told apart wrongly is not
measured (there is no labelled meeting recording), so no rate is stated.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import hashlib
import time
from typing import Any

import numpy as np
from loguru import logger

from jarvis_voice import config, diarize, offline_voice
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

# Who said what. The app sends pieces of 8 to 18 s and gives the engine 20 s for one (its request
# to the engine is given up on after that, and the words of that piece are then lost). So telling
# the speakers apart may add a few seconds to a piece and no more; a PC too slow for that writes
# pieces down whole, as before. First values, measured on the development PC only (an 18 s piece
# of generated speech: 1.2 s to tell the speakers apart and 3.5 s to write five turns down,
# against 1.6 s for the piece written down whole).
SPEAKERS_SLOW_SECS = 4.0  # telling the speakers of one piece apart took the helper longer than this: a slow piece
SPEAKERS_STRIKES = 2  # this many slow pieces in a row, and pieces are written down whole from then on
SPEAKERS_BUDGET_SECS = 9.0  # this long after a piece arrived, the rest of it is written down in one go
# Sound taken with a turn from before and after it, so its first and last word are not cut.
TURN_LEAD_SECS = 0.1
TURN_TAIL_SECS = 0.2
# Why pieces are written down whole until the engine restarts ('' = they are not), and the slow
# pieces in a row so far.
_speakers_off = ""
_speakers_slow = 0

# One live transcriber at a time (a meeting is one at a time); rebuilt when the route / key changes.
_cached: tuple[str, Any] | None = None


def meeting_settings(payload: Any) -> Settings:
    """The app's config for this piece: route, keys, speech mode, language and added languages."""
    if not isinstance(payload, dict):
        raise ConfigError("bad_config", "config: an object is required")
    # Local-only mode: the app sends `local_only: true` here too; the placeholder brain is never called.
    parsed = config.parse_app_config({**payload, "character": dict(_MEETING_CHARACTER), "agent": None}, need_brain=False)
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


def _write_turns(pcm: bytes, turns: list[dict[str, Any]], language: str, deadline: float) -> tuple[list[dict[str, Any]], bool]:
    """Each speaker turn written down by itself. Blocking (run it in a thread).

    Past `deadline` the rest of the piece is written down in one go with no speaker (None): the
    words matter more than who said them. The second value says whether that happened.
    """
    rate = 16000
    secs = len(pcm) // 2 / rate
    lines: list[dict[str, Any]] = []
    for at, turn in enumerate(turns):
        start, end = float(turn["start"]), float(turn["end"])
        if time.monotonic() > deadline:
            low = int(max(0.0, start - TURN_LEAD_SECS) * rate) * 2
            text = " ".join(offline_voice.transcribe(pcm[low:], rate, language).split())
            if text:
                lines.append({"speaker": None, "text": text, "start": round(start, 2), "end": round(secs, 2)})
            return lines, True
        # A little sound around the turn, but never into the turn of the speaker before or after.
        before = float(turns[at - 1]["end"]) if at else 0.0
        after = float(turns[at + 1]["start"]) if at + 1 < len(turns) else secs
        low = max(0.0, start - TURN_LEAD_SECS, before) if before <= start else start
        high = min(secs, end + TURN_TAIL_SECS, after) if after >= end else end
        text = " ".join(offline_voice.transcribe(pcm[int(low * rate) * 2 : int(high * rate) * 2], rate, language).split())
        if text:
            lines.append({"speaker": int(turn["speaker"]), "text": text, "start": round(start, 2), "end": round(end, 2)})
    return lines, False


# The helper itself is in trouble (not the piece): tried once more, then left alone.
_HELPER_TROUBLE = ("helper_failed", "no_helper", "no_model", "failed")


def _speakers_stop(why: str) -> None:
    """From now on pieces are written down whole, until the engine restarts."""
    global _speakers_off
    if not _speakers_off:
        _speakers_off = "slow"
        logger.warning(f"Meeting: {why} on this PC; pieces are written down without speakers until the engine restarts")


def _speakers_strike(why: str) -> None:
    """One piece went badly. SPEAKERS_STRIKES of them in a row and it stops; a good piece clears the count."""
    global _speakers_slow
    _speakers_slow += 1
    if _speakers_slow >= SPEAKERS_STRIKES:
        _speakers_stop(why)


async def _offline_by_speaker(settings: Settings, pcm: bytes) -> dict[str, Any] | None:
    """The piece written down speaker turn by speaker turn (diarize.py): {lines, speakers, model}.

    None whenever that cannot be done well: the piece is then written down whole, as it always
    was. A piece is never lost over its speakers.
    """
    global _speakers_slow
    if _speakers_off or not diarize.available():
        return None
    started = time.monotonic()
    try:
        found = await asyncio.to_thread(diarize.segments, pcm, 16000)
        if found.get("reason") == "timeout":
            # The helper was given up on: that piece nearly ran out of time.
            _speakers_stop("telling the speakers of a piece apart took too long")
            return None
        if found.get("ok") is not True:
            if found.get("reason") in _HELPER_TROUBLE:
                _speakers_strike("the speakers of a piece could not be told apart")
            return None
        # The helper's own work time (its start, on its first piece, is not counted).
        took = found.get("took")
        if isinstance(took, (int, float)) and not isinstance(took, bool) and took > SPEAKERS_SLOW_SECS:
            # What is left of this piece's time goes to writing it down.
            _speakers_strike(f"telling the speakers of a piece apart takes {took:.0f} s")
            return None
        _speakers_slow = 0
        if not found["turns"]:
            return None
        offline_voice.set_ears(settings.offline_ears)
        language = offline_voice.stt_language(settings.language)
        lines, hurried = await asyncio.to_thread(_write_turns, pcm, found["turns"], language, started + SPEAKERS_BUDGET_SECS)
    except Exception as error:  # noqa: BLE001 — the piece is written down whole instead
        logger.warning(f"Meeting: speakers not told apart ({type(error).__name__}); this piece is written down whole")
        return None
    if hurried:
        _speakers_stop("writing a piece down turn by turn takes too long")
    if not lines:
        return None
    return {"lines": lines, "speakers": found["speakers"], "model": found["model"]}


async def _offline_reply(settings: Settings, pcm: bytes, by_speaker: bool) -> dict[str, Any]:
    split = await _offline_by_speaker(settings, pcm) if by_speaker else None
    if split:
        return {"ok": True, "text": " ".join(line["text"] for line in split["lines"]), "route": "offline", **split}
    return {"ok": True, "text": " ".join((await _offline(settings, pcm)).split()), "route": "offline"}


async def transcribe(payload: Any) -> dict[str, Any]:
    """POST /meeting/transcribe {audio: base64 PCM16 mono, rate, config, speakers?}.

    -> {ok, text, route} | {ok: False, code}; with `speakers: true` on the offline path and the
    models installed also {lines, speakers, model} (see the top of this file).
    """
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
    # Who said what: only when the app asked for it (it asks only while People is on).
    by_speaker = payload.get("speakers") is True
    if route == "offline":
        return await _offline_reply(settings, pcm, by_speaker)
    audio, mime = encode_clip(pcm, rate)
    try:
        text = await _transcriber(settings, route).transcribe(audio, mime, config.hint_phrases(settings))
    except ClipError as error:
        # "auto": a piece the cloud could not take (network) is written down on this PC instead.
        if error.code == "network" and settings.speech == "auto" and not config.offline_speech_problem():
            logger.warning("Meeting: cloud transcription unreachable — this piece offline")
            return await _offline_reply(settings, pcm, by_speaker)
        logger.warning(f"Meeting: transcription failed ({error.code})")
        return {"ok": False, "code": error.code, "permanent": error.permanent}
    return {"ok": True, "text": text, "route": route}


async def close() -> None:
    global _cached
    # The speaker helper (diarize.py) is stopped with the engine.
    try:
        await asyncio.to_thread(diarize.close)
    except Exception:  # noqa: BLE001 — closing must go on
        pass
    if _cached:
        try:
            await _cached[1].close()
        finally:
            _cached = None

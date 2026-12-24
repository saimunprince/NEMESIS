"""Written from docs/cleanroom/engine-a.md (clean-room, 24 Dec 2026).

Ears for push-to-talk. While the talk key is held, the audio is collected; on release it is
packed small (Opus if this PC can write it, WAV if not) and sent for a single transcription,
either to the Cloud gateway or to Google on the user's own Gemini key. Nothing is connected
between presses.

A refusal that will not change on a second try (key, plan, sign-in) is raised as an error frame,
which ends the call. Anything else is tried once more; after a second miss the app shows a
"say it again" notice (``jarvis-unheard``) and the press produces no words.
"""

from __future__ import annotations

import io
import time
import wave
import json
import base64
import asyncio
import contextlib
from typing import Protocol

import numpy as np
import httpx
from loguru import logger

from pipecat.utils.time import time_now_iso8601
from pipecat.services.stt_service import STTService
from pipecat.services.settings import STTSettings
from pipecat.processors.frame_processor import FrameDirection
from pipecat.frames.frames import (
    TranscriptionFrame,
    ProposedUserStoppedSpeakingFrame,
    ProposedUserStartedSpeakingFrame,
)

from jarvis_voice.cloud import describe_denial
from jarvis_voice import errors

# Gateway route for one clip.
TRANSCRIBE_PATH = "/v1/voice-beta/transcribe"
# Clips are 16 kHz, 16-bit, mono.
SAMPLE_RATE = 16000
# A loudest sample under this is silence (about -56 dBFS).
SILENT_PEAK = 50
# Audio can trail the release a little; listen this much longer.
GRACE_SECS = 0.12
# Shorter clips are never sent.
MIN_CLIP_SECS = 0.2
# The app's two-minute turn plus a margin.
MAX_CLIP_SECS = 125.0

# Network: one attempt may take this long ...
TIMEOUT_SECS = 15.0
# ... of which this much for connecting.
CONNECT_TIMEOUT_SECS = 8.0
# Idle connections are kept this long by httpx,
KEEP_ALIVE_SECS = 300.0
# and warmed again at the next press after this much quiet.
REWARM_AFTER_SECS = 60.0

# Edge trimming works on frames of this length,
TRIM_FRAME_SECS = 0.02
# keeps this much around the speech,
TRIM_MARGIN_SECS = 0.25
# and calls a frame loud from this RMS,
TRIM_FLOOR_RMS = 120.0
# or from this share of the loudest frame, whichever is higher.
TRIM_RELATIVE = 0.02

# At most this many hint words go with a clip.
_VOCABULARY_LIMIT = 24
# Cloud answers that stop the call instead of asking the user to repeat.
_FINAL_CLOUD_CODES = frozenset({"cloud_limit", "cloud_no_plan", "cloud_signin"})


class ClipError(Exception):
    """Raised by a transcriber. With ``permanent`` set, a retry is pointless."""

    def __init__(self, code, detail="", *, permanent=False):
        super().__init__(detail or code)
        self.permanent = permanent
        self.detail = detail
        self.code = code


class ClipTurnListener(Protocol):
    """The push-to-talk turn strategy, told when a clip starts and when it is done."""

    async def clip_done(self, heard): ...

    def clip_pending(self): ...


class ClipTranscriber(Protocol):
    """Turns one encoded clip into text."""

    async def transcribe(self, audio, mime, vocabulary): ...

    async def close(self): ...

    async def warm(self): ...


def _int16(pcm):
    """int16 view of the bytes (a stray odd byte at the end is skipped)."""
    usable = len(pcm) - (len(pcm) & 1)
    return np.frombuffer(pcm[:usable], dtype=np.int16)


def _squash(text):
    return " ".join(str(text or "").split())


def pcm_to_wav(pcm, rate=SAMPLE_RATE):
    """Wrap raw samples in a one-channel, two-byte WAV file."""
    buffer = io.BytesIO()
    writer = wave.open(buffer, "wb")
    try:
        writer.setnchannels(1)
        writer.setsampwidth(2)
        writer.setframerate(rate)
        writer.writeframes(pcm)
    finally:
        writer.close()
    return buffer.getvalue()


def _try_opus(pcm, rate):
    import soundfile

    buffer = io.BytesIO()
    soundfile.write(buffer, np.frombuffer(pcm, dtype=np.int16), rate, format="OGG", subtype="OPUS")
    made = buffer.getvalue()
    return made if made.startswith(b"OggS") else None


def encode_clip(pcm, rate=SAMPLE_RATE):
    """(bytes, mime): OGG/Opus when soundfile manages it, WAV as the fallback."""
    try:
        opus = _try_opus(pcm, rate)
    except Exception as trouble:  # noqa: BLE001 - WAV always works
        logger.debug(f"Clip ears use WAV here; Opus could not be written ({type(trouble).__name__})")
        opus = None
    if opus is not None:
        return opus, "audio/ogg"
    return pcm_to_wav(pcm, rate), "audio/wav"


def trim_silence(pcm, rate=SAMPLE_RATE):
    """Cut the quiet lead-in and tail; pauses inside the speech stay."""
    width = int(rate * TRIM_FRAME_SECS)
    samples = _int16(pcm)
    whole = len(samples) // width if width > 0 else 0
    if whole < 3:
        return pcm
    grid = samples[: whole * width].astype(np.float64).reshape(whole, width)
    levels = np.sqrt((grid ** 2).mean(axis=1))
    bar = max(TRIM_FLOOR_RMS, TRIM_RELATIVE * float(levels.max()))
    loud = np.nonzero(levels >= bar)[0]
    if len(loud) == 0:
        return pcm
    pad = int(round(TRIM_MARGIN_SECS / TRIM_FRAME_SECS))
    head = max(int(loud[0]) - pad, 0)
    tail = int(loud[-1]) + pad
    stop = len(pcm) if tail >= whole - 1 else (tail + 1) * width * 2
    return pcm[head * width * 2:stop]


def _resample(pcm, rate):
    """Bring mono int16 audio to 16 kHz by straight-line interpolation (meeting.py uses it too)."""
    if not pcm or rate == SAMPLE_RATE:
        return pcm
    values = _int16(pcm).astype(np.float64)
    n = values.size
    if n == 0:
        return b""
    wanted = max(1, int(n * SAMPLE_RATE / rate))
    spots = np.linspace(0, n - 1, wanted)
    return np.interp(spots, np.arange(n), values).astype(np.int16).tobytes()


class _Clip:
    """What one press recorded, stored at 16 kHz."""

    def __init__(self, started):
        self.started = started
        self.ending = None
        self._buf = bytearray()

    def add(self, pcm, rate):
        free = int(MAX_CLIP_SECS * SAMPLE_RATE) * 2 - len(self._buf)
        if pcm and free > 0:
            self._buf += _resample(pcm, rate)[:free]

    @property
    def seconds(self):
        return len(self._buf) / (2 * SAMPLE_RATE)

    @property
    def audio(self):
        return bytes(self._buf)

    def silent(self):
        if len(self._buf) == 0:
            return True
        loudest = np.abs(_int16(bytes(self._buf)).astype(np.int32)).max()
        return int(loudest) < SILENT_PEAK


class CloudClipTranscriber:
    """Sends each clip to the Cloud gateway."""

    def __init__(self, *, url, token, timeout_secs=TIMEOUT_SECS, transport=None):
        extra = {} if transport is None else {"transport": transport}
        self._http = httpx.AsyncClient(
            base_url=url,
            limits=httpx.Limits(keepalive_expiry=KEEP_ALIVE_SECS),
            timeout=httpx.Timeout(connect=CONNECT_TIMEOUT_SECS, read=timeout_secs,
                                  write=timeout_secs, pool=timeout_secs),
            headers={"Authorization": "Bearer " + token},
            **extra,
        )

    async def warm(self):
        with contextlib.suppress(Exception):
            await self._http.get("/health")

    async def transcribe(self, audio, mime, vocabulary):
        payload = {"mime": mime, "audio": base64.b64encode(audio).decode("ascii")}
        if vocabulary:
            payload["vocabulary"] = list(vocabulary)
        try:
            reply = await self._http.post(TRANSCRIBE_PATH, json=payload)
        except httpx.HTTPError as broken:
            raise ClipError("network", f"{type(broken).__name__}: {broken}"[:200]) from broken
        status = reply.status_code
        if status == 404:
            raise ClipError("cloud_unavailable", "Jarvis Cloud does not have push-to-talk transcription yet.")
        if status != 200:
            denial = describe_denial(status, reply.content)
            final = denial.code in _FINAL_CLOUD_CODES
            raise ClipError(denial.code, str(denial), permanent=final)
        try:
            parsed = json.loads(reply.content)
        except (UnicodeDecodeError, ValueError) as bad:
            raise ClipError("cloud_unavailable", "Jarvis Cloud returned an unreadable transcript.") from bad
        return _squash(parsed.get("text") if isinstance(parsed, dict) else None)

    async def close(self):
        with contextlib.suppress(Exception):
            await self._http.aclose()


class DirectClipTranscriber:
    """Sends each clip straight to Google with the user's Gemini key."""

    def __init__(self, *, api_key, model, languages, timeout_secs=TIMEOUT_SECS):
        from google.genai import types
        from google import genai

        wait_ms = int(timeout_secs * 1000)
        # v1beta: the preview transcription models are only served there.
        self._client = genai.Client(
            http_options=types.HttpOptions(timeout=wait_ms, api_version="v1beta"),
            api_key=api_key,
        )
        self._languages = list(languages)
        self._model = model

    async def warm(self):
        return None

    async def transcribe(self, audio, mime, vocabulary):
        from google.genai import types

        listen = types.AudioTranscriptionConfig(
            custom_vocabulary=list(vocabulary) or None,
            language_codes=self._languages or None,
        )
        try:
            answer = await self._client.aio.models.generate_content(
                config=types.GenerateContentConfig(audio_transcription_config=listen),
                contents=[types.Part.from_bytes(mime_type=mime, data=audio)],
                model=self._model,
            )
        except Exception as failure:  # noqa: BLE001
            said = f"{type(failure).__name__}: {failure}"
            lasting = errors.is_permanent(said, cloud=False)
            short = said[:300]
            raise ClipError(errors.code_for(said, "gemini", cloud=False), short, permanent=lasting) from failure
        first = (getattr(answer, "candidates", None) or [None])[0]
        if first is None:
            return ""
        parts = getattr(getattr(first, "content", None), "parts", None) or []
        return _squash(" ".join(p.text for p in parts if getattr(p, "text", None)))

    async def close(self):
        with contextlib.suppress(Exception):
            await self._client.aio.aclose()


class ClipSTTService(STTService):
    """Pipecat STT service: one clip per press, one transcription per clip."""

    def __init__(self, *, transcriber, notify=None, turn_listener=None, timeout_secs=TIMEOUT_SECS,
                 grace_secs=GRACE_SECS, vocabulary=None, **kwargs):
        if "settings" not in kwargs:
            kwargs["settings"] = STTSettings(model="clip-ears", language=None)
        super().__init__(**kwargs)
        hints = [str(word) for word in vocabulary or () if str(word).strip()]
        self._vocabulary = hints[:_VOCABULARY_LIMIT]
        # Who does the work, and who hears about it.
        self._transcriber, self._listener, self._notify = transcriber, turn_listener, notify
        # Waits: after the release, and per attempt.
        self._grace_secs, self._timeout_secs = grace_secs, timeout_secs
        self.clips_done = 0
        self._clip = None
        self._jobs = set()
        self._queue_lock = asyncio.Lock()
        self._touch()

    def _touch(self):
        """Note that the transcriber was used just now (for the re-warm rule)."""
        self._last_call = time.monotonic()

    def can_generate_metrics(self):
        # No per-chunk timings: the work happens after the turn.
        return False

    def _spawn(self, work, label):
        job = self.create_task(work, label)
        job.add_done_callback(self._jobs.discard)
        self._jobs.add(job)

    async def _drop_jobs(self):
        running = list(self._jobs)
        self._jobs.clear()
        for job in running:
            await self.cancel_task(job)

    async def _warm(self):
        self._touch()
        try:
            await self._transcriber.warm()
        except Exception as trouble:  # noqa: BLE001
            logger.debug(f"Clip ears could not warm the connection: {type(trouble).__name__}")

    async def start(self, frame):
        await super().start(frame)
        self._spawn(self._warm(), "clip-ears-warm")

    async def _release_all(self):
        await self._drop_jobs()
        with contextlib.suppress(Exception):
            await self._transcriber.close()

    async def stop(self, frame):
        await self._wind_down(super().stop, frame)

    async def cancel(self, frame):
        await self._wind_down(super().cancel, frame)

    async def _wind_down(self, parent, frame):
        # Our own jobs and the transcriber first, then Pipecat's part.
        await self._release_all()
        await parent(frame)

    def _begin(self):
        open_clip = self._clip
        if open_clip is not None and open_clip.ending is None:
            return  # a second "start" for the same press
        moment = time.monotonic()
        self._clip = _Clip(started=moment)
        if moment - self._last_call > REWARM_AFTER_SECS:
            self._spawn(self._warm(), "clip-ears-rewarm")

    def _end(self):
        current = self._clip
        if current is None or current.ending is not None:
            return
        current.ending = time.monotonic()
        if self._listener is not None:
            self._listener.clip_pending()
        self._spawn(self._finish(current), "clip-ears-clip")

    async def process_frame(self, frame, direction):
        # The turn strategy must know a clip is pending before it sees the release.
        if direction == FrameDirection.DOWNSTREAM:
            if isinstance(frame, ProposedUserStoppedSpeakingFrame):
                self._end()
            elif isinstance(frame, ProposedUserStartedSpeakingFrame):
                self._begin()
        await super().process_frame(frame, direction)

    async def process_audio_frame(self, frame, direction):
        recording = self._clip
        if recording is None:
            return
        rate = getattr(frame, "sample_rate", None)
        recording.add(frame.audio, rate if rate else SAMPLE_RATE)

    async def run_stt(self, audio):
        # Chunks are collected in process_audio_frame; nothing is transcribed here.
        yield None

    async def _tell_listener(self, heard):
        if self._listener is None:
            return
        try:
            await self._listener.clip_done(heard)
        except Exception as trouble:  # noqa: BLE001
            logger.warning(f"Clip ears: telling the turn strategy went wrong, {type(trouble).__name__}")

    async def _finish(self, clip):
        words = ""
        try:
            await asyncio.sleep(self._grace_secs)
            self._detach(clip)
            async with self._queue_lock:
                words = await self._transcribe(clip)
        except asyncio.CancelledError:
            raise
        except Exception as trouble:  # noqa: BLE001 - a broken clip never ends the call
            logger.warning(f"Clip ears dropped one clip after {type(trouble).__name__}")
            words = ""
        finally:
            await self._tell_listener(bool(words))
        if words:
            await self.push_frame(TranscriptionFrame(words, self._user_id, time_now_iso8601(), finalized=True))

    def _detach(self, clip):
        # A new press may already have opened its own clip; only forget ours.
        if clip is self._clip:
            self._clip = None

    async def _attempt(self, audio, mime):
        self._touch()
        asked = self._transcriber.transcribe(audio, mime, self._vocabulary)
        try:
            return await asyncio.wait_for(asked, self._timeout_secs)
        except asyncio.TimeoutError as slow:
            raise ClipError("network", "transcription timed out") from slow

    async def _say_unheard(self, code):
        if self._notify is None:
            return
        with contextlib.suppress(Exception):
            await self._notify({"type": "jarvis-unheard", "code": code})

    async def _transcribe(self, clip):
        length = clip.seconds
        if length < MIN_CLIP_SECS or clip.silent():
            logger.info(f"Clip ears: only silence in {length:.1f} s; no request made")
            return ""
        trimmed = await asyncio.to_thread(trim_silence, clip.audio)
        audio, mime = await asyncio.to_thread(encode_clip, trimmed)
        last = None
        tries = 0
        while tries < 2:
            tries += 1
            try:
                words = await self._attempt(audio, mime)
            except ClipError as failure:
                if failure.permanent:
                    shown = failure.detail or failure.code
                    await self.push_error(f"jarvis:{failure.code}: {shown}")
                    return ""
                last = failure
                continue
            self.clips_done += 1
            logger.info(f"Clip ears heard {len(words)} chars from {length:.1f} s ({mime}, {len(audio)} bytes)")
            return words
        code = "network" if last is None else last.code
        logger.warning(f"Clip ears gave up after two tries [{code}]; the app asks for the sentence again")
        await self._say_unheard(code)
        return ""

"""Written from docs/cleanroom/engine-a.md (clean-room, 24 Dec 2026).

Voice and ears on Jarvis Cloud. In that mode the engine holds no provider key at all, only the
token the app gives it (a device key or the login token). The gateway works out who the user is,
checks the plan, talks to Google on the user's behalf and bills each part.

What lives here:

* ``CloudSpeech``: the speaker. It posts one line of text to the gateway and streams back raw
  16-bit mono PCM at 24 kHz, like the other speakers in ``tts_gemini``.
* ``describe_denial``: turns a refusal from the gateway into the ``SpeechUnavailable`` code the
  app knows how to explain (sign-in, plan, limit, busy, rejected line).
* ``listen_http_options`` / ``allow_plain_gateway``: point the google-genai Live client used by the
  ears at the gateway's listen relay instead of at Google.
"""

from __future__ import annotations

import contextlib
import json
from typing import Any

# The same error type the other speakers raise, so the pipeline treats every voice alike.
from jarvis_voice.tts_gemini import SpeechUnavailable

import httpx  # noqa: E402,I001 - third-party after our own on purpose: it is only the transport
from loguru import logger  # noqa: I001

# Where the voice is asked for on the gateway (POST, the audio comes back streamed).
SPEECH_PATH = "/v1/voice-beta/speech"
# The relay for Google Live transcription; the ears' SDK appends its own Live path to it.
LISTEN_PATH = "/v1/voice-beta/listen"

# Opening a connection to the gateway.
CONNECT_TIMEOUT_SECS = 10.0
# Waiting for the next audio bytes once a line is being spoken.
READ_TIMEOUT_SECS = 30.0
# How long an idle connection is kept. Two replies are often minutes apart, longer than httpx's
# default, and a fresh TLS handshake would delay the first sound of the next reply.
KEEP_ALIVE_SECS = 300.0


def _error_fields(raw: bytes) -> tuple[str, str]:
    """The gateway's error message and its ``resets_at`` value (both '' when unreadable)."""
    try:
        doc = json.loads(raw or b"{}")
    except (ValueError, UnicodeDecodeError):
        doc = None
    err = doc.get("error") if isinstance(doc, dict) else None
    if err is None:
        return "", ""
    if not isinstance(err, dict):
        return str(err), ""
    return str(err.get("message") or ""), str(err.get("resets_at") or "")


_REFUSALS = {401: "cloud_signin", 403: "cloud_signin", 402: "cloud_no_plan"}
_FALLBACK_TEXT = {
    "cloud_signin": "Jarvis Cloud did not accept this sign-in.",
    "cloud_no_plan": "No active Jarvis Cloud plan.",
}


def describe_denial(status, body) -> SpeechUnavailable:  # noqa: ANN001
    """One refusal from the gateway (HTTP status, raw body) as an app error code and message."""
    said, resets_at = _error_fields(body)
    detail = " ".join(said.split())[:200]
    if status == 429:
        if said in ("too_many_requests", "queue_timeout"):
            # The gateway is busy for a moment; this is not the user's own limit.
            return SpeechUnavailable("cloud_unavailable", "Too many requests at once.")
        # The app reads the reset time back out of this exact "resets_at=" form.
        note = detail
        if resets_at:
            note = "resets_at=" + resets_at
        return SpeechUnavailable("cloud_limit", note)
    if status == 422:
        return SpeechUnavailable("cloud_voice_rejected", "The voice model would not speak this line.")
    code = _REFUSALS.get(status, "cloud_unavailable")
    fallback = _FALLBACK_TEXT.get(code) or f"Jarvis Cloud returned {status}."
    return SpeechUnavailable(code, detail if detail else fallback)


class CloudSpeech:
    """Speaks through the gateway; one pooled HTTP client per instance."""

    def __init__(self, *, url, token, voice, transport=None) -> None:  # noqa: ANN001
        self._voice = voice
        extra = {} if transport is None else {"transport": transport}  # tests hand in a mock transport
        waits = httpx.Timeout(connect=CONNECT_TIMEOUT_SECS, read=READ_TIMEOUT_SECS, write=READ_TIMEOUT_SECS, pool=READ_TIMEOUT_SECS)
        pool = httpx.Limits(max_keepalive_connections=4, keepalive_expiry=KEEP_ALIVE_SECS)
        self._http = httpx.AsyncClient(headers={"Authorization": "Bearer " + str(token)}, base_url=url, limits=pool, timeout=waits, **extra)

    async def check(self) -> None:
        """Open the connection early so the first reply starts sooner. Failures do not matter here."""
        probe = self._http.get("/health")
        try:
            await probe
        except httpx.HTTPError as problem:
            logger.debug(f"cloud speech: warm-up request failed ({type(problem).__name__})")

    async def new_reply(self) -> None:
        """Nothing to prepare per reply on the gateway."""

    async def speak(self, text, style):  # noqa: ANN001
        """Yield the PCM of one line as the gateway streams it."""
        request: dict[str, Any] = {"voice": self._voice, "text": text}
        if style:
            request["style"] = style
        heard_any = False
        try:
            streaming = self._http.stream("POST", SPEECH_PATH, json=request)
            async with streaming as reply:
                if reply.status_code != 200:
                    raise describe_denial(reply.status_code, await reply.aread())
                async for piece in reply.aiter_bytes():
                    if not piece:
                        continue
                    heard_any = True
                    yield piece
        except httpx.HTTPError as problem:
            raise SpeechUnavailable("cloud_unavailable", f"{type(problem).__name__}: {problem}"[:200]) from problem
        if not heard_any:
            raise SpeechUnavailable("cloud_voice_failed", "Jarvis Cloud returned no audio for this line.")

    async def close(self) -> None:
        # Shutting down: a failure to close changes nothing for the user.
        with contextlib.suppress(Exception):
            await self._http.aclose()


def listen_http_options(url):  # noqa: ANN001, ANN201
    """google-genai options whose base URL is the gateway's listen relay."""
    from google.genai import types

    return types.HttpOptions(base_url=f"{url}{LISTEN_PATH}")


def allow_plain_gateway(stt, url) -> None:  # noqa: ANN001
    """Local development only: the SDK always builds ``wss://`` for Live, so for an ``http://``
    gateway point the ears' client at plain ``ws://`` with no TLS context. Other URLs: no change."""
    if not str(url).startswith("http://"):
        return
    target = "ws://" + str(url)[len("http://"):] + LISTEN_PATH
    client = stt._client._api_client
    client._websocket_base_url = lambda: target
    client._websocket_ssl_ctx = {}

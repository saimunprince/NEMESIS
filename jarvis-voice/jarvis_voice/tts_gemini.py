"""Written from docs/cleanroom/engine-a.md (clean-room, 24 Dec 2026).

Speaks the brain's lines. The brain may put delivery directions in square brackets, for example
"[soft and slow] Sir... [sigh] I'm sorry." A bracket either names a sound made at that spot (sent
to the model as "<sigh>") or sets the style of the sentences after it.

Where the audio comes from is the user's choice in Settings:

- KeySpeech: Gemini TTS on the user's own key (most expressive, tight per-key request limits).
- ExpressiveSpeech: KeySpeech, and when the key hits a limit the same line through Standard,
  with a one-time note to the app. The voice never changes silently.
- LiveSpeech: "Standard"; Gemini Live reads the line (no request limit, less expression).
- CloudSpeech (cloud.py): Jarvis Cloud.

A reply is spoken in chunks: the first sentence on its own so audio starts quickly, later
sentences gathered into bigger chunks (generation runs well ahead of playback).
"""

from __future__ import annotations

import re
import time
import math
import asyncio
import hashlib
import contextlib
import unicodedata
from typing import Any
from dataclasses import dataclass, field

from loguru import logger
from google.genai import types
from google import genai

from pipecat.utils.text.skip_tags_aggregator import SkipTagsAggregator
from pipecat.utils.text.base_text_aggregator import Aggregation, TextType
from pipecat.services.google.tts import GeminiTTSService
from pipecat.frames.frames import TTSAudioRawFrame, ErrorFrame, UserStartedSpeakingFrame

from jarvis_voice import garbled

# The model's 36 sound tags (Gemini 3.8 TTS), grouped by kind.
SOUNDS = frozenset({
    # pauses and breathing
    "short pause", "long pause", "breath", "heavy breath", "exhales", "pant", "yawn", "sigh", "phew",
    # laughing
    "laugh", "giggle", "chuckle", "snicker", "cackle", "cheer",
    # crying and pain
    "sob", "cry", "whimper", "moan", "groan", "gasp",
    # loud ones
    "scream", "shriek", "shout", "argh", "growl", "grr", "grunt",
    # small noises
    "hiss", "tsk", "pff", "snort", "sneeze", "cough", "throat-clearing", "whispers",
})

# errors.code_for codes that mean a speech limit, and which kind.
LIMIT_CODES = {"gemini_rate_limit": "rate", "gemini_daily_quota": "daily"}

# Request memory: the per-minute window, ...
RATE_WINDOW_SECS = 60.0
# ... the pause when Google names none, ...
DEFAULT_RETRY_SECS = 15.0
# ... the block after a daily limit, ...
DAILY_QUOTA_BLOCK_SECS = 1800.0
# ... and how long a learned per-minute limit is trusted.
LIMIT_MEMORY_SECS = 300.0
# A line waits at most this long for a free lane.
MAX_WAIT_SECS = 6.0
# Expressive: when the key is blocked for longer than this, Standard speaks at once.
STANDARD_INSTEAD_AFTER_SECS = 0.5
# Per request to the speech model.
SPEECH_TIMEOUT_SECS = 60.0
# Live: a session is replaced after this many seconds, ...
LIVE_SESSION_MAX_AGE_SECS = 420
# ... opening one may take this long, ...
LIVE_CONNECT_TIMEOUT_SECS = 15.0
# ... and one that has had nothing to say for this long is closed (settings.toml
# [voice] live_idle_close_secs). An open session is paid for, so none waits for the next reply.
LIVE_IDLE_CLOSE_SECS = 10.0

# Any wait longer than this can only be a daily limit.
_DAILY_WAIT_SECS = 120.0

LIVE_MOUTH_INSTRUCTION = (
    "You are the voice that Jarvis speaks with. Every message you get is one line of a script and "
    "has two parts. DELIVERY tells you how to perform it: mood, pace and loudness. LINE holds the "
    "words. Say the LINE aloud exactly as it is written, every word and nothing more, in the "
    "language it is written in, performed as DELIVERY asks. A word inside angle brackets in the "
    "LINE, like <sigh> or <laugh>, is a sound to make right there instead of a word to read. Bangla "
    "can arrive in Bengali script or in Latin letters; either way, pronounce it as a native Bangla "
    "speaker would. Reply with nothing except the spoken LINE."
)


def live_line(text, style):
    """One message for the Live voice: how to say it, then what to say."""
    return "DELIVERY: " + style + "\nLINE: " + text


class SpeechUnavailable(Exception):
    """No audio for a line; the app picks its wording from ``code``."""

    def __init__(self, status_code_val, line_msg):
        super().__init__(line_msg)
        self.code = status_code_val


# One [...] group (brackets do not nest).
_BRACKET_GROUP = re.compile(r"\[([^\[\]]*)\]")
# A blank line between paragraphs, and the same at the very start of a chunk.
_PARAGRAPH_BREAK = re.compile(r"\n\s*\n")
_PARAGRAPH_START = re.compile(r"[ \t]*\n\s*\n")
# Directions that mean "back to the base style".
_BACK_TO_BASE = ("", "neutral", "normal")
# Characters a direction may hold besides letters and marks.
_DIRECTION_PUNCTUATION = set(" ,'\u2019-")


def starts_paragraph(text):
    return _PARAGRAPH_START.match(text) is not None


def _sound_variants(w_in):
    """Spellings to try against SOUNDS: as written, without -s, without -ing (and with -e), short X."""
    retry_flags = [w_in]
    if w_in.endswith("s"):
        retry_flags.append(w_in[:-1])
    if w_in.endswith("ing"):
        stem_part = w_in[:-3]
        retry_flags.extend((stem_part, stem_part + "e"))
    retry_flags.append("short " + w_in)
    return retry_flags


def _first_sound(w_in):
    return next((name for name in _sound_variants(w_in) if name in SOUNDS), None)


def _as_sound(inside_txt):
    """The sound tag a bracket names, or None ("soft chuckle" counts as "chuckle")."""
    low = inside_txt.lower()
    hit = _first_sound(low)
    if hit is None:
        segs = low.split()
        if len(segs) == 2:
            hit = _first_sound(segs[1])
    return hit


def _direction_char(char):
    return char.isalpha() or char in _DIRECTION_PUNCTUATION or unicodedata.category(char)[0] == "M"


def _is_direction(inside_txt):
    if len(inside_txt) < 1 or len(inside_txt) > 81 or not inside_txt[0].isalpha():
        return False
    return all(_direction_char(char) for char in inside_txt)


def _spoken(raw):
    """Stray brackets out, whitespace collapsed."""
    return " ".join(raw.translate({ord("["): " ", ord("]"): " "}).split())


def split_directions(text, style, base=""):
    """Cut a chunk into (style, words) pieces; returns them and the style in force at the end."""
    segments_out = []
    pending_parts = []
    style_now = style

    def cut():
        desc = _spoken("".join(pending_parts))
        del pending_parts[:]
        if any(char.isalnum() for char in desc):
            segments_out.append((style_now, desc))

    pos_last = 0
    for hit in _BRACKET_GROUP.finditer(text):
        pending_parts.append(text[pos_last:hit.start()])
        pos_last = hit.end()
        inside_txt = hit.group(1).strip()
        sound_tag = _as_sound(inside_txt) if inside_txt else None
        if sound_tag is not None:
            pending_parts.append(" <" + sound_tag + "> ")
        elif inside_txt == "" or _is_direction(inside_txt):
            cut()
            style_now = base if inside_txt.lower() in _BACK_TO_BASE else inside_txt
        else:
            # Not a sound and not a direction ([1, 2], [x + y]): it is read out.
            pending_parts.append(" " + inside_txt + " ")
    pending_parts.append(text[pos_last:])
    cut()
    return segments_out, style_now


def split_reply(text, style, base=""):
    """split_directions for every paragraph (later ones start in ``base``), equal neighbours joined."""
    merged_out = []
    style_now = style
    for pos, para in enumerate(_PARAGRAPH_BREAK.split(text)):
        hit, style_now = split_directions(para, style_now if pos == 0 else base, base)
        for seg_style, desc in hit:
            if merged_out and merged_out[-1][0] == seg_style:
                merged_out[-1] = (seg_style, merged_out[-1][1] + " " + desc)
            else:
                merged_out.append((seg_style, desc))
    return merged_out, style_now


def _sentence(text):
    return Aggregation(text=text, type=TextType.SENTENCE)


class ReplyChunkAggregator(SkipTagsAggregator):
    """The first sentence on its own, then larger chunks; a dot inside [...] never ends a sentence."""

    def __init__(self, *, min_chars, next_min_chars, max_hold_secs, **kwargs):
        super().__init__([("[", "]")], **kwargs)
        self._min_chars, self._next_min_chars = min_chars, next_min_chars
        self._max_hold_secs = max_hold_secs
        self._chunks = 0
        self._held = ""
        self._held_since = 0.0

    def _hold(self, sentence):
        if self._held == "":
            self._held = sentence
            self._held_since = time.monotonic()
            return
        sep = "" if sentence.startswith("\n") else " "
        self._held = self._held + sep + sentence

    def _release(self):
        chk = _sentence(self._held)
        self._chunks += 1
        self._held = ""
        return chk

    def _target(self):
        return self._min_chars if self._chunks == 1 else self._next_min_chars

    async def aggregate(self, text):
        if self._aggregation_type == TextType.TOKEN:
            async for agg_item in super().aggregate(text):
                yield agg_item
            return
        async for hit in super().aggregate(text):
            if not self._held and self._chunks == 0:
                # The very first sentence goes out alone, at once.
                self._chunks = 1
                yield hit
                continue
            self._hold(hit.text)
            if len(self._held) >= self._target():
                yield self._release()
        too_old = time.monotonic() - self._held_since >= self._max_hold_secs
        if self._held and too_old:
            yield self._release()

    @property
    def text(self):
        buf = super().text.text
        return _sentence(" ".join(bit for bit in (self._held, buf) if bit))

    def _forget(self):
        self._chunks = 0
        self._held = ""

    async def flush(self):
        held_before = self._held  # taken first: the parent's flush calls reset()
        parent_rest = await super().flush()
        combined = " ".join(bit for bit in (held_before, parent_rest.text if parent_rest else "") if bit)
        self._forget()
        return _sentence(combined) if combined else None

    async def handle_interruption(self):
        result = await super().handle_interruption()
        self._forget()
        return result

    async def reset(self):
        result = await super().reset()
        self._forget()
        return result


def tts_request(*, model, voice, text, style=""):
    """Keyword arguments for one ``generate_content_stream`` call."""
    speech_cfg = types.SpeechConfig(voice_config=types.VoiceConfig(voice=voice))
    text_part = {"text": text}
    if style:
        text_part["speech_metadata"] = {"style": style}
    return {
        "config": types.GenerateContentConfig(speech_config=speech_cfg, response_modalities=["AUDIO"]),
        "contents": [{"parts": [text_part], "role": "user"}],
        "model": model,
    }


def audio_from_chunk(chk):
    """The inline audio bytes in the first candidate of one streamed chunk."""
    first_exc = (getattr(chk, "candidates", None) or [None])[0]
    content_obj = getattr(first_exc, "content", None) if first_exc is not None else None
    if content_obj is None:
        return
    for pcm_bit in getattr(content_obj, "parts", None) or ():
        inline = getattr(pcm_bit, "inline_data", None)
        if inline is not None and inline.data:
            yield inline.data


def _status_of(error):
    for attr_name in ("code", "status_code", "status"):
        hit = getattr(error, attr_name, None)
        if type(hit) is int:
            return hit
    return None


_RATE_HINTS = ("resource_exhausted", "quota")
_DAY_HINTS = ("per_day", "perday", "per day")
_AUTH_HINTS = ("api key not valid", "api_key_invalid", "permission_denied")


def classify_google_error(error):
    """"rate", "daily", "auth" or "other" for an error from the speech model."""
    low = str(error).lower()
    status_code_val = _status_of(error)
    if status_code_val == 429 or any(hrs in low for hrs in _RATE_HINTS):
        return "daily" if any(hrs in low for hrs in _DAY_HINTS) else "rate"
    if status_code_val in (401, 403) or any(hrs in low for hrs in _AUTH_HINTS):
        return "auth"
    return "other"


# "retry in 11h51m26.18s", "retryDelay": "34s", and "limit: 10" in Google's error text.
_RETRY_IN = re.compile(r"retry in\s+(?:(\d+)h)?(?:(\d+)m)?(\d+(?:\.\d+)?)s", re.IGNORECASE)
_RETRY_DELAY = re.compile(r"retryDelay\D*?(\d+(?:\.\d+)?)s")
_STATED_LIMIT = re.compile(r"limit:\s*(\d+)")


def retry_secs(error):
    """Seconds Google asked us to wait (plus half a second), or None."""
    desc = str(error)
    hms = _RETRY_IN.search(desc)
    if hms is not None:
        hrs, mins, secs_part = hms.groups()
        return 3600 * int(hrs or 0) + 60 * int(mins or 0) + float(secs_part) + 0.5
    delay_hit = _RETRY_DELAY.search(desc)
    return None if delay_hit is None else float(delay_hit.group(1)) + 0.5


@dataclass
class Budget:
    """What one (key, model) pair has found out about its request limits."""

    # A per-minute limit learned from a refusal, and when it was learned.
    limit: int | None = None
    limit_at: float = 0.0
    # No request before this moment.
    blocked_until: float = 0.0
    # The daily limit Google stated, kept for messages.
    daily_limit: int | None = None
    # Start times of the requests inside the window.
    started: list = field(default_factory=list)

    def _tidy(self, now):
        self.started[:] = [t for t in self.started if now - t < RATE_WINDOW_SECS]
        if self.limit is not None and now - self.limit_at >= LIMIT_MEMORY_SECS:
            self.limit = None

    def wait_secs(self, now):
        self._tidy(now)
        hold_until = self.blocked_until - now
        if self.limit is not None and len(self.started) >= self.limit:
            hold_until = max(hold_until, self.started[0] + RATE_WINDOW_SECS - now)
        return max(0.0, hold_until)

    def hit_limit(self, error, now, daily):
        self._tidy(now)
        limit_hit = _STATED_LIMIT.search(str(error))
        retry_hint = retry_secs(error)
        if daily:
            if limit_hit is not None:
                self.daily_limit = int(limit_hit.group(1))
            self.blocked_until = now + (DAILY_QUOTA_BLOCK_SECS if retry_hint is None else retry_hint)
            return
        self.limit_at = now
        # At least 1: Google says "limit: 0" for a model this key may not use, and wait_secs needs a request to count from.
        self.limit = max(1, int(limit_hit.group(1)) if limit_hit is not None else len(self.started) - 1)
        self.blocked_until = now + (DEFAULT_RETRY_SECS if retry_hint is None else retry_hint)


# Kept for the life of the engine, so a new session starts with what the last one learned.
# The key is never stored: only the first 16 hex characters of its SHA-256.
_budgets = {}


def _budget_for(key, model):
    key_tag = hashlib.sha256(key.encode("utf-8")).hexdigest()[:16]
    return _budgets.setdefault((key_tag, model), Budget())


def speech_client(key, timeout_secs=SPEECH_TIMEOUT_SECS):
    """A google-genai client on ``key``; v1beta, because the speech and Live models live there."""
    wait_ms = int(timeout_secs * 1000)
    return genai.Client(http_options=types.HttpOptions(timeout=wait_ms, api_version="v1beta"), api_key=key)


def _one_line(error):
    return " ".join(str(error).split())


async def _close_quietly(client):
    with contextlib.suppress(Exception):
        await client.aio.aclose()


@dataclass
class Lane:
    # "key", "backup", or "<name>/alt" for a second model on the same key.
    name: str
    key_name: str
    client: Any
    model: str
    budget: Budget


class SpeechLanes:
    """All (key, model) routes able to speak a line; the least-waiting one goes first."""

    def __init__(self, *, keys, models, make_client=None):
        make = make_client if make_client is not None else speech_client
        model_ids = list(dict.fromkeys(mins for mins in models if mins))
        self._lanes = []
        self._clients = []
        # Key name -> Google's words when it refused the key.
        self._dead = {}
        keys_seen = set()
        for key_name, key in keys:
            if not key or key in keys_seen:
                continue
            keys_seen.add(key)
            client = make(key)
            self._clients.append((key_name, client))
            for pos, model in enumerate(model_ids):
                lane_label = key_name + "/alt" if pos else key_name
                self._lanes.append(Lane(lane_label, key_name, client, model, _budget_for(key, model)))
        if len(self._lanes) == 0:
            raise SpeechUnavailable("gemini_key_missing", "No Gemini key")

    @property
    def primary(self):
        return self._lanes[0]

    def _alive(self):
        return [route for route in self._lanes if route.key_name not in self._dead]

    def blocked_secs(self):
        t_now = time.monotonic()
        return min((route.budget.wait_secs(t_now) for route in self._alive()), default=0.0)

    def _all_rejected(self):
        desc = next(iter(self._dead.values()), "")
        return SpeechUnavailable("gemini_key_invalid", desc[:200])

    async def check_key(self):
        # A model lookup costs nothing against the speech limit.
        for key_name, client in self._clients:
            if key_name in self._dead:
                continue
            try:
                await client.aio.models.get(model=self.primary.model)
            except Exception as fault:  # noqa: BLE001 - only a refused key counts here
                if classify_google_error(fault) == "auth":
                    self._dead[key_name] = _one_line(fault)
        if not any(name not in self._dead for name, _ in self._clients):
            raise self._all_rejected()

    def _daily_note(self, model):
        day_cap = next((rt.budget.daily_limit for rt in self._lanes if rt.budget.daily_limit), None)
        suffix_txt = f" ({day_cap} requests per day)" if day_cap else ""
        return SpeechUnavailable("gemini_daily_quota", f"{model} reached this key's daily limit{suffix_txt}.")

    def _minute_note(self, model, route, hold_s):
        minute_cap = None if route is None else route.budget.limit
        suffix_txt = f" ({minute_cap} requests per minute)" if minute_cap else ""
        again_txt = f" It opens again in {math.ceil(hold_s)} s." if hold_s > 0 else ""
        return SpeechUnavailable("gemini_rate_limit", f"{model} reached this key's per-minute limit{suffix_txt}.{again_txt}")

    def _give_up(self, worst, route, hold_s):
        if not self._alive():
            return self._all_rejected()
        model = self.primary.model
        if worst == "daily" or hold_s > _DAILY_WAIT_SECS:
            return self._daily_note(model)
        if worst == "rate" or hold_s > 0:
            return self._minute_note(model, route, hold_s)
        return SpeechUnavailable("gemini_voice_failed", f"{model} returned no audio for this line.")

    def _pick(self, passed_over, t_now):
        """(lane, wait) with the shortest wait among usable lanes, or (None, 0)."""
        candidates = [rt for rt in self._alive() if rt.name not in passed_over]
        if not candidates:
            return None, 0.0
        ranked = [(rt.budget.wait_secs(t_now), pos, rt) for pos, rt in enumerate(candidates)]
        hold_s, _index, route = min(ranked, key=lambda agg_item: (agg_item[0], agg_item[1]))
        return route, hold_s

    async def synthesize(self, build, max_wait=MAX_WAIT_SECS):
        give_up_at = time.monotonic() + max_wait
        passed_over = set()
        worst = None
        while True:
            t_now = time.monotonic()
            route, hold_s = self._pick(passed_over, t_now)
            if route is None:
                raise self._give_up(worst, None, 0.0)
            if hold_s > 0:
                if t_now + hold_s > give_up_at:
                    raise self._give_up(worst, route, hold_s)
                await asyncio.sleep(hold_s + 0.05)
                continue
            route.budget.started.append(t_now)
            audible = False
            try:
                flow = await route.client.aio.models.generate_content_stream(**build(route.model))
                async for chk in flow:
                    for pcm_bit in audio_from_chunk(chk):
                        audible = True
                        yield pcm_bit
            except Exception as fault:  # noqa: BLE001
                if audible:
                    raise  # never say part of a line twice
                fault_kind = classify_google_error(fault)
                logger.warning(f"Voice lane {route.name} failed ({fault_kind})")
                if fault_kind == "auth":
                    self._dead.setdefault(route.key_name, _one_line(fault))
                elif fault_kind in ("rate", "daily"):
                    route.budget.hit_limit(fault, time.monotonic(), daily=fault_kind == "daily")
                    worst = "daily" if "daily" in (fault_kind, worst) else "rate"
                else:
                    passed_over.add(route.name)
                continue
            if audible:
                return
            logger.warning(f"Voice lane {route.name} sent no audio")
            passed_over.add(route.name)

    async def close(self):
        for _name, client in self._clients:
            await _close_quietly(client)


class KeySpeech:
    """Gemini TTS on the user's own key (and spare key)."""

    def __init__(self, *, lanes, voice):
        self._voice = voice
        self._lanes = lanes

    def blocked_secs(self):
        lanes = self._lanes
        return lanes.blocked_secs()

    async def new_reply(self):
        pass  # nothing is kept between replies

    async def check(self):
        lanes = self._lanes
        await lanes.check_key()

    async def speak(self, text, style, max_wait=MAX_WAIT_SECS):
        voice = self._voice

        def request_for(model):
            return tts_request(text=text, style=style, voice=voice, model=model)

        async for pcm_bit in self._lanes.synthesize(request_for, max_wait):
            yield pcm_bit

    async def close(self):
        lanes = self._lanes
        await lanes.close()


def _closed_for_idling(error):
    """Google closed the Live session for being idle (code 1008)."""
    low = str(error).lower()
    return "1008" in low and any(w_in in low for w_in in ("inactivity", "idle"))


_CODE_FOR_KIND = {"auth": "gemini_key_invalid", "daily": "gemini_daily_quota", "rate": "gemini_rate_limit"}


class LiveSpeech:
    """Gemini Live says each line. Every reply gets a fresh session, since Live bills earlier lines again.

    A session is opened when it is about to be needed (the user starts talking, a reply starts,
    a line arrives) and closed once it has been idle for ``idle_close_secs``.
    """

    def __init__(self, *, api_key, model, voice, keys=None, idle_close_secs=LIVE_IDLE_CLOSE_SECS):
        self._model, self._voice, self._keys = model, voice, keys
        self._idle_close_secs = max(0.0, float(idle_close_secs))
        self._client = speech_client(api_key, LIVE_CONNECT_TIMEOUT_SECS)
        prebuilt = types.PrebuiltVoiceConfig(voice_name=voice)
        self._config = types.LiveConnectConfig(
            system_instruction=types.Content(parts=[types.Part(text=LIVE_MOUTH_INSTRUCTION)]),
            speech_config=types.SpeechConfig(voice_config=types.VoiceConfig(prebuilt_voice_config=prebuilt)),
            response_modalities=[types.Modality.AUDIO],
        )
        self._session = None
        self._context = None
        self._opened_at = 0.0
        # Whether the open session has spoken a line yet.
        self._used = False
        self._connecting = None
        self._idling = None

    @staticmethod
    def _unavailable(error):
        if isinstance(error, SpeechUnavailable):
            return error
        desc = _one_line(error)[:200] or type(error).__name__
        status_code_val = _CODE_FOR_KIND.get(classify_google_error(error), "gemini_voice_failed")
        return SpeechUnavailable(status_code_val, desc)

    async def _close_session(self):
        cm = self._context
        self._context = None
        self._session = None
        if cm is not None:
            with contextlib.suppress(Exception):
                await cm.__aexit__(None, None, None)

    async def _open(self):
        await self._close_session()
        conn_cm = self._client.aio.live.connect(config=self._config, model=self._model)
        sess = await asyncio.wait_for(conn_cm.__aenter__(), LIVE_CONNECT_TIMEOUT_SECS)
        self._context = conn_cm
        self._session = sess
        self._used = False
        self._opened_at = time.monotonic()

    async def _reopen(self):
        try:
            await self._open()
        except Exception as fault:  # noqa: BLE001 - the next line opens its own session
            logger.debug(f"Live voice could not open a session ahead of time ({type(fault).__name__})")

    def _opening(self):
        open_job = self._connecting
        return open_job is not None and not open_job.done()

    def _start_reopen(self):
        loop = asyncio.get_running_loop()
        self._connecting = loop.create_task(self._reopen())

    def _cancel_idle_close(self):
        bg = self._idling
        self._idling = None
        if bg is not None and not bg.done():
            bg.cancel()

    async def _close_after_idle(self):
        await asyncio.sleep(self._idle_close_secs)
        open_job = self._connecting
        if open_job is not None and not open_job.done():
            with contextlib.suppress(Exception):
                await open_job
        self._idling = None
        # Shielded: a line that arrives now cancels this task, and the close must still finish.
        await asyncio.shield(self._close_session())

    def _close_when_idle(self):
        self._cancel_idle_close()
        loop = asyncio.get_running_loop()
        self._idling = loop.create_task(self._close_after_idle())

    def _too_old(self):
        return time.monotonic() - self._opened_at > LIVE_SESSION_MAX_AGE_SECS

    async def _ready(self):
        open_job = self._connecting
        if open_job is not None and not open_job.done():
            with contextlib.suppress(Exception):
                await open_job
        if self._session is None or self._too_old():
            await self._open()
        return self._session

    async def _switch_key(self, error):
        """Move to the spare key after a limit; True when it did."""
        if self._keys is None or error.code not in LIMIT_CODES:
            return False
        try:
            old_label = self._keys.current()
            picked = self._keys.rotate(daily=error.code == "gemini_daily_quota")
        except Exception:  # noqa: BLE001
            return False
        if not picked:
            return False
        new_label, key = picked
        old_cli = self._client
        self._client = speech_client(key, LIVE_CONNECT_TIMEOUT_SECS)
        await self._close_session()
        await _close_quietly(old_cli)
        logger.info(f"Live voice: key {old_label} hit a limit; now on {new_label}")
        return True

    async def check(self):
        try:
            await self._open()
        except Exception as fault:  # noqa: BLE001
            first_exc = self._unavailable(fault)
        else:
            self._close_when_idle()
            return
        if not await self._switch_key(first_exc):
            raise first_exc
        try:
            await self._open()
        except Exception as fault:  # noqa: BLE001
            raise self._unavailable(fault) from fault
        self._close_when_idle()

    async def warm_up(self):
        """The user started talking: have a session ready for the reply. It closes again if none comes."""
        if self._session is None and not self._opening():
            self._start_reopen()
        self._close_when_idle()

    async def new_reply(self):
        # A session that has spoken is never carried into the next reply.
        if (self._used or self._session is None) and not self._opening():
            self._start_reopen()
        self._close_when_idle()

    async def speak(self, text, style):
        self._cancel_idle_close()
        line_msg = types.Content(parts=[types.Part(text=live_line(text, style))], role="user")
        retry_flags = {"key": False, "idle_send": False, "again": False}

        async def spare_key(exc):
            if retry_flags["key"]:
                return False
            if await self._switch_key(exc):
                retry_flags["key"] = True
                return True
            return False

        while True:
            try:
                sess_now = await self._ready()
            except Exception as fault:  # noqa: BLE001
                exc = self._unavailable(fault)
                if await spare_key(exc):
                    continue
                raise exc from fault
            try:
                await sess_now.send_client_content(turns=line_msg, turn_complete=True)
            except Exception as fault:  # noqa: BLE001
                await self._close_session()
                if _closed_for_idling(fault) and not retry_flags["idle_send"]:
                    retry_flags["idle_send"] = True
                    continue
                exc = self._unavailable(fault)
                if await spare_key(exc):
                    continue
                raise exc from fault
            self._used = True
            audible = False
            done_turn = False
            try:
                async for incoming in sess_now.receive():
                    if incoming.data:
                        audible = True
                        yield incoming.data
                    sc = incoming.server_content
                    if sc is not None and getattr(sc, "turn_complete", False):
                        done_turn = True
                        break
            except Exception as fault:  # noqa: BLE001
                await self._close_session()
                if _closed_for_idling(fault) and not audible and not retry_flags["again"]:
                    retry_flags["again"] = True
                    continue
                raise
            finally:
                if audible and not done_turn and self._session is sess_now:
                    # Stopped mid-line: what is left must not spill into the next line.
                    await self._close_session()
            if audible:
                self._close_when_idle()
                return
            # A finished turn without audio happens on short lines: one more try, fresh session.
            await self._close_session()
            if retry_flags["again"]:
                raise SpeechUnavailable("gemini_voice_failed", f"{self._model} returned no audio for this line.")
            retry_flags["again"] = True

    async def close(self):
        self._cancel_idle_close()
        open_job = self._connecting
        self._connecting = None
        if open_job is not None and not open_job.done():
            open_job.cancel()
            await asyncio.gather(open_job, return_exceptions=True)
        await self._close_session()
        await _close_quietly(self._client)


class ExpressiveSpeech:
    """The key's TTS first; when it is limited, Standard says the line and the app hears about it once."""

    def __init__(self, *, key, make_standard, notify=None):
        self._key = key
        self._notify = notify
        self._make_standard = make_standard
        self._standard = None
        self._told = set()

    def _standard_speaker(self):
        """The Standard voice, made the first time it is needed."""
        made = self._standard
        if made is None:
            made = self._standard = self._make_standard()
        return made

    def _both(self):
        return [self._key] + ([] if self._standard is None else [self._standard])

    async def _tell(self, reason_kind):
        # Once per kind; after a daily limit there is nothing more to say.
        if reason_kind in self._told or "daily" in self._told:
            return
        self._told.add(reason_kind)
        if self._notify is not None:
            with contextlib.suppress(Exception):
                await self._notify({"voice": "standard", "why": reason_kind, "type": "jarvis-voice"})

    async def check(self):
        await self._key.check()
        # A daily limit remembered from an earlier session: Standard must work now.
        if self._key.blocked_secs() > _DAILY_WAIT_SECS:
            await self._standard_speaker().check()

    async def new_reply(self):
        for one in self._both():
            await one.new_reply()

    async def warm_up(self):
        # Only a Standard voice already in use; the key's TTS holds nothing open.
        if self._standard is not None:
            await self._standard.warm_up()

    async def speak(self, text, style):
        started = False
        reason_kind = None
        try:
            async for pcm_bit in self._key.speak(text, style, max_wait=STANDARD_INSTEAD_AFTER_SECS):
                started = True
                yield pcm_bit
        except SpeechUnavailable as unavail:
            if started or unavail.code not in LIMIT_CODES:
                raise
            reason_kind = LIMIT_CODES[unavail.code]
        if reason_kind is None:
            return
        await self._tell(reason_kind)
        async for pcm_bit in self._standard_speaker().speak(text, style):
            yield pcm_bit

    async def close(self):
        for one in self._both():
            await one.close()


class GeminiDirectedTTSService(GeminiTTSService):
    """A Pipecat TTS service that gets its audio from a speaker; Pipecat's Google client is never built."""

    def __init__(self, *, speaker, style="", chunk_min_chars=220, chunk_next_min_chars=400,
                 chunk_max_hold_secs=1.0, garbled_filter=True, **kwargs):
        if "use_genai" not in kwargs:
            kwargs["use_genai"] = True
        super().__init__(**kwargs)
        self._base_style = (style or "").strip()
        self._style = self._base_style
        self._speaker = speaker
        self._garbled_filter = garbled_filter
        self._check_task = None
        self._text_aggregator = ReplyChunkAggregator(
            aggregation_type=self._text_aggregation_mode,
            max_hold_secs=chunk_max_hold_secs,
            next_min_chars=chunk_next_min_chars,
            min_chars=chunk_min_chars,
        )

    def _create_client(self, credentials, credentials_path):
        # The speaker makes the audio; on Cloud there is no Google key at all.
        return None

    async def _check(self):
        try:
            await self._speaker.check()
        except SpeechUnavailable as unavail:
            await self.push_error(error_msg=f"jarvis:{unavail.code}: {unavail}")
        except Exception as fault:  # noqa: BLE001
            logger.warning(f"Voice: the start-up check failed ({type(fault).__name__})")

    async def start(self, frame):
        await super().start(frame)
        self._check_task = asyncio.get_running_loop().create_task(self._check())

    async def _close_client(self):
        bg = self._check_task
        self._check_task = None
        if bg is not None and not bg.done():
            bg.cancel()
            await asyncio.gather(bg, return_exceptions=True)
        with contextlib.suppress(Exception):
            await self._speaker.close()

    def _back_to_base(self):
        self._style = self._base_style

    async def on_turn_context_created(self, context_id):
        await super().on_turn_context_created(context_id)
        # A new reply: base style, and the speaker may start fresh.
        self._back_to_base()
        speaker = self._speaker
        await speaker.new_reply()

    async def process_frame(self, frame, direction):
        if isinstance(frame, UserStartedSpeakingFrame):
            warm_up = getattr(self._speaker, "warm_up", None)
            if warm_up is not None:
                with contextlib.suppress(Exception):
                    await warm_up()
        await super().process_frame(frame, direction)

    async def _handle_aggregated_text(self, src_frame, *args, **kwargs):
        chk = getattr(src_frame, "text", "") or ""
        if starts_paragraph(chk):
            self._back_to_base()
        await super()._handle_aggregated_text(src_frame, *args, **kwargs)

    async def _run_genai_tts(self, text, context_id):
        if self._garbled_filter and not garbled.speakable(text):
            return
        try:
            segs, self._style = split_reply(text, self._style, self._base_style)
            hz = self.sample_rate or 24000
            frame_bytes = self.chunk_size or hz
            for seg_style, desc in segs:
                await self.start_tts_usage_metrics(desc)
                buf = bytearray()
                awaiting_first = True
                async for pcm in self._speaker.speak(desc, seg_style):
                    if awaiting_first:
                        awaiting_first = False
                        await self.stop_ttfb_metrics()
                    buf += pcm
                    while len(buf) >= frame_bytes:
                        frame_bytes_out = bytes(buf[:frame_bytes])
                        del buf[:frame_bytes]
                        yield TTSAudioRawFrame(frame_bytes_out, hz, 1, context_id=context_id)
                even_len = len(buf) & ~1
                if even_len:
                    yield TTSAudioRawFrame(bytes(buf[:even_len]), hz, 1, context_id=context_id)
        except SpeechUnavailable as unavail:
            yield ErrorFrame(error=f"jarvis:{unavail.code}: {unavail}")
        except Exception as fault:  # noqa: BLE001
            yield ErrorFrame(error=f"Voice error: {fault}")

"""Clean-room module, built from docs/cleanroom/engine-a.md (24 Dec 2026).

With Screen control on UI-TARS the brain names its click target in a sentence. Here that
sentence travels, together with the newest screenshot, to a small grounding model (UI-TARS,
reached through OpenRouter with the user's own key), and a pixel comes back. Whatever goes wrong
is turned into a plain sentence the brain can repeat; nothing silently switches to another way
of aiming.
"""

from __future__ import annotations

import re
import time
from typing import Any

import httpx
from loguru import logger

# Whole or decimal numbers inside the model's reply.
_NUMBER = re.compile(r"\d+(?:\.\d+)?")
# Tolerance past the right or bottom edge (2 %) before a point is called off screen.
_EDGE_SLACK = 1.02

# Sentences for replies we cannot use.
_NO_POINT = "No position came back from the pointing model. Try wording the element another way."
_OFF_SCREEN = "The pointing model gave a spot that lies off the screen. Try wording the element another way."
_UNREADABLE = "The pointing model's reply could not be parsed."
_EMPTY = "The pointing model's reply had nothing in it."

# Sentences for trouble before or while asking.
_NO_KEY = ("UI-TARS is chosen for Screen control, but Beta settings hold no OpenRouter API key. "
           "Add a key there, or set Screen control back to Claude.")
_TOO_SLOW = "No reply came from the pointing model in time. A retry normally works."

# Text fragments seen in OpenRouter error bodies (matched, so kept as OpenRouter writes them).
_KEY_LIMIT_WORDS = ("key limit exceeded", "limit exceeded for this key", "key spending limit")
_NO_PROVIDER_WORDS = ("no endpoints found", "data policy", "no allowed providers")

# kind -> sentence, for the refusals explain_status knows.
_REFUSALS = {
    "key_limit": ("This OpenRouter key has hit the spending cap placed on it. "
                  "Lift the cap on openrouter.ai, or switch to a different key."),
    "invalid_key": ("The OpenRouter key in Beta settings was not accepted (it is wrong, deleted or "
                    "switched off). A valid OpenRouter key has to go there."),
    "no_credits": ("The key itself is valid, but its OpenRouter account is out of credits. "
                   "Top it up on openrouter.ai."),
    "model_unavailable": ("Under this account's privacy settings, no OpenRouter provider serves the "
                          "pointing model. Allow it on openrouter.ai in Settings, Privacy."),
    "forbidden": ("OpenRouter turned the request down (an account guardrail or privacy setting, "
                  "or a key without permission)."),
    "rate_limit": ("OpenRouter is throttling this key for the moment. The key is fine; "
                   "try again in about a minute."),
    "unavailable": "No answer came from OpenRouter. A retry in a moment normally works.",
}


class AimError(Exception):
    """Aiming failed; ``kind`` is one of the names the app's issue card understands."""

    def __init__(self, msg_obj, kind=""):
        super().__init__(msg_obj)
        self.kind = kind


def prompt_for(description):
    # The grounding model's own query format; its reply is parsed below.
    return f"Query:{description}\nOutput only the coordinate of one point in your response.\n"


def parse_point(text, width, height):
    """Take the reply's first two numbers as x and y, clamped into the picture."""
    nums = _NUMBER.findall(str(text or ""))
    if len(nums) < 2:
        raise AimError(_NO_POINT, "bad_answer")
    x_val, y_val = float(nums[0]), float(nums[1])
    if x_val > width * _EDGE_SLACK or y_val > height * _EDGE_SLACK:
        raise AimError(_OFF_SCREEN, "bad_answer")
    return min(round(x_val), width - 1), min(round(y_val), height - 1)


def _mentions(lowered, phrases):
    return any(phrase in lowered for phrase in phrases)


def _refusal_kind(status, lowered_body):
    """Which refusal this is; order matters (body phrases can beat a bare status)."""
    if _mentions(lowered_body, _KEY_LIMIT_WORDS):
        return "key_limit"
    if status == 401:
        return "invalid_key"
    if status == 402:
        return "no_credits"
    if _mentions(lowered_body, _NO_PROVIDER_WORDS):
        return "model_unavailable"
    if status == 403:
        return "forbidden"
    if status == 429:
        return "rate_limit"
    if status >= 500:
        return "unavailable"
    return ""


def explain_status(status, body):
    """Turn an OpenRouter refusal into an AimError the user can act on."""
    kind = _refusal_kind(status, str(body or "").lower())
    if kind:
        return AimError(_REFUSALS[kind], kind)
    return AimError(f"The pointing model turned the request down (HTTP {status}).", "refused")


def _reply_text(payload):
    """Pull the model's words out of a chat-completions body; raise a plain sentence if absent."""
    if not isinstance(payload, dict):
        raise AimError(_EMPTY, "bad_answer")
    err_obj = payload.get("error")
    if isinstance(err_obj, dict):
        err_code = err_obj.get("code")
        is_int = isinstance(err_code, int) and not isinstance(err_code, bool)
        raise explain_status(err_code if is_int else 502, str(err_obj.get("message") or ""))
    choice_list = payload.get("choices")
    first = choice_list[0] if isinstance(choice_list, list) and choice_list else None
    msg_obj = first.get("message") if isinstance(first, dict) else None
    reply_content = msg_obj.get("content") if isinstance(msg_obj, dict) else None
    if reply_content is None:
        raise AimError(_EMPTY, "bad_answer")
    return reply_content


class Aimer:
    """Client for the grounding model; keeps one warm connection for the conversation."""

    def __init__(self, *, url, key, model, timeout_secs=20.0):
        self._model = model
        self._key = key
        self._wait = timeout_secs
        self._endpoint = url.rstrip("/") + "/chat/completions"
        self._http = None

    @property
    def ready(self):
        return bool(self._key)

    def _client(self):
        cli = self._http
        if cli is None or cli.is_closed:
            cli = httpx.AsyncClient(
                limits=httpx.Limits(keepalive_expiry=300.0),
                timeout=httpx.Timeout(connect=8.0, read=self._wait, write=self._wait, pool=self._wait),
            )
            self._http = cli
        return cli

    def _request_body(self, description, shot):
        picture = {"type": "image_url",
                   "image_url": {"detail": "high", "url": f"data:{shot.mime};base64,{shot.b64()}"}}
        question = {"type": "text", "text": prompt_for(description)}
        return {
            "messages": [{"content": [picture, question], "role": "user"}],
            "model": self._model,
            "stream": False,
            "max_tokens": 128,
            "temperature": 0,
        }

    async def _post(self, description, shot):
        hdrs = {"Authorization": "Bearer " + self._key}
        try:
            return await self._client().post(self._endpoint, json=self._request_body(description, shot),
                                             headers=hdrs)
        except httpx.TimeoutException as exc_timeout:
            raise AimError(_TOO_SLOW, "timeout") from exc_timeout
        except httpx.HTTPError as exc_http:
            exc_name = type(exc_http).__name__
            raise AimError(f"Could not get through to the pointing model ({exc_name}). "
                           "The internet connection may be down.", "network") from exc_http

    async def locate(self, description, shot):
        if not self._key:
            raise AimError(_NO_KEY, "no_key")
        t_start = time.monotonic()
        resp = await self._post(description, shot)
        if resp.status_code != 200:
            raise explain_status(resp.status_code, resp.text[:2000])
        try:
            payload_obj = resp.json()
        except ValueError as exc_json:
            raise AimError(_UNREADABLE, "bad_answer") from exc_json
        answer_text = _reply_text(payload_obj)
        xy = parse_point(answer_text, shot.width, shot.height)
        ms = round((time.monotonic() - t_start) * 1000)
        logger.info(f"aim: got {xy} after {ms} ms")
        logger.debug(f"aim: target {description!r}, raw reply {answer_text!r}")
        return xy

    async def close(self):
        old_client = self._http
        self._http = None
        if old_client is not None:
            await old_client.aclose()

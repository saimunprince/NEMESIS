"""Written from docs/cleanroom/engine-a.md (clean-room, 24 Dec 2026).

When Screen control is set to UI-TARS, the brain says in words what to click. This module sends
that sentence with the latest screenshot to the pointing model (UI-TARS on OpenRouter, on the
user's own key) and returns a pixel position. Every failure is plain English for the brain to
pass on; there is no quiet fallback to another way of aiming.
"""

from __future__ import annotations

# Standard library first, then the two outside packages.
import re
import time
from typing import Any

from loguru import logger
import httpx

# Numbers in the answer, whole or with a decimal part.
_NUMBER = re.compile(r"\d+(?:\.\d+)?")
# A point may sit two per cent past the picture's edge before it counts as off screen.
_EDGE_SLACK = 1.02

# Words the brain gets back when the answer cannot be used.
_NO_POINT = "The pointing model did not return a position. Describe the element differently and try again."
_OFF_SCREEN = "The pointing model returned a position outside the screen. Describe the element differently and try again."
_UNREADABLE = "The pointing model sent an answer that could not be read."
_EMPTY = "The pointing model sent an empty answer."

# Words for problems before or during the request.
_NO_KEY = ("Screen control is set to UI-TARS, and there is no OpenRouter API key in Beta settings. "
           "They can paste one there, or switch Screen control to Claude.")
_TOO_SLOW = "The pointing model took too long to answer. It usually works on a second try."

# Phrases OpenRouter uses in its error bodies.
_KEY_LIMIT_WORDS = ("key limit exceeded", "limit exceeded for this key", "key spending limit")
_NO_PROVIDER_WORDS = ("no endpoints found", "data policy", "no allowed providers")


class AimError(Exception):
    """A failed aim; ``kind`` is a name the app's issue card knows."""

    def __init__(self, msg_obj, kind=""):
        super().__init__(msg_obj)
        self.kind = kind


def prompt_for(description):
    return f"Query:{description}\nOutput only the coordinate of one point in your response.\n"


def parse_point(text, width, height):
    """The first two numbers of the answer as a pixel inside the picture."""
    nums = _NUMBER.findall(str(text or ""))
    if len(nums) < 2:
        raise AimError(_NO_POINT, "bad_answer")
    x_val = float(nums[0])
    y_val = float(nums[1])
    if x_val > width * _EDGE_SLACK or y_val > height * _EDGE_SLACK:
        raise AimError(_OFF_SCREEN, "bad_answer")
    return min(round(x_val), width - 1), min(round(y_val), height - 1)


def _mentions(lowered, phrases):
    return any(phrase in lowered for phrase in phrases)


# Checked from top to bottom; the first rule that fits gives the message.
_STATUS_RULES = (
    (lambda err_code, lowered_body: _mentions(lowered_body, _KEY_LIMIT_WORDS), "key_limit",
     "The OpenRouter API key has reached the spending limit set on it. "
     "Raise the key's limit on openrouter.ai, or use another key."),
    (lambda err_code, lowered_body: err_code == 401, "invalid_key",
     "OpenRouter rejected the API key saved in Beta settings (wrong, deleted or disabled). "
     "A working OpenRouter key is needed there."),
    (lambda err_code, lowered_body: err_code == 402, "no_credits",
     "The OpenRouter key is fine, but the OpenRouter account has no credits left. "
     "Credits are added on openrouter.ai."),
    (lambda err_code, lowered_body: _mentions(lowered_body, _NO_PROVIDER_WORDS), "model_unavailable",
     "OpenRouter has no provider for the pointing model with this account's privacy settings. "
     "It is allowed on openrouter.ai under Settings, Privacy."),
    (lambda err_code, lowered_body: err_code == 403, "forbidden",
     "OpenRouter refused the request (a guardrail or privacy setting on the account, "
     "or the key lacks permission)."),
    (lambda err_code, lowered_body: err_code == 429, "rate_limit",
     "OpenRouter is rate-limiting this key right now. Nothing is wrong with the key; "
     "it works again in a minute."),
    (lambda err_code, lowered_body: err_code >= 500, "unavailable",
     "OpenRouter did not answer. It usually works again in a moment."),
)


def explain_status(status, body):
    """An OpenRouter refusal in words the user can act on."""
    lowered_body = str(body or "").lower()
    for rule, kind, message_txt in _STATUS_RULES:
        if rule(status, lowered_body):
            return AimError(message_txt, kind)
    return AimError(f"The pointing model refused the request (HTTP {status}).", "refused")


def _reply_text(payload):
    """The model's words from a chat-completions reply, or raise in plain English."""
    if not isinstance(payload, dict):
        raise AimError(_EMPTY, "bad_answer")
    err_obj = payload.get("error")
    if isinstance(err_obj, dict):
        err_code = err_obj.get("code")
        is_int = isinstance(err_code, int) and not isinstance(err_code, bool)
        raise explain_status(err_code if is_int else 502, str(err_obj.get("message") or ""))
    reply_content = None
    choice_list = payload.get("choices")
    if isinstance(choice_list, list) and choice_list and isinstance(choice_list[0], dict):
        msg_obj = choice_list[0].get("message")
        if isinstance(msg_obj, dict):
            reply_content = msg_obj.get("content")
    if reply_content is None:
        raise AimError(_EMPTY, "bad_answer")
    return reply_content


class Aimer:
    """Asks the pointing model for a position; one warm connection per conversation."""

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
        data_url = f"data:{shot.mime};base64,{shot.b64()}"
        content_parts = [
            {"type": "image_url", "image_url": {"detail": "high", "url": data_url}},
            {"type": "text", "text": prompt_for(description)},
        ]
        return {
            "messages": [{"content": content_parts, "role": "user"}],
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
            raise AimError(f"The pointing model could not be reached ({exc_name}). "
                           "Check the internet connection.", "network") from exc_http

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
        logger.info(f"aim: point {xy} in {ms} ms")
        logger.debug(f"aim: asked {description!r}, answer {answer_text!r}")
        return xy

    async def close(self):
        old_client = self._http
        self._http = None
        if old_client is not None:
            await old_client.aclose()

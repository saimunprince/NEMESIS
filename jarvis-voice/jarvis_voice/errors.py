"""Written from docs/cleanroom/engine-a.md (clean-room, 24 Dec 2026).

Turns a Pipecat ErrorFrame into the ``jarvis-error`` message the app shows: which part failed,
on which provider, a short code the app words for itself, whether a retry is pointless, whether
the call has to end, and a detail line with every key masked.
"""

from __future__ import annotations

import re

from pipecat.utils.errors import ErrorCategory
# The three service families decide which part of the conversation failed.
from pipecat.services.tts_service import TTSService
from pipecat.services.stt_service import STTService
from pipecat.services.llm_service import LLMService

# Suffixes where trying again cannot help until the user changes something.
PERMANENT = frozenset({
    "unreachable", "context_too_small", "limit", "no_plan", "signin",
    "daily_quota", "model_not_found", "no_credit", "key_missing", "key_invalid",
})

# A few codes mapped back onto Pipecat's own categories.
CATEGORY_OF_CODE = {
    "daily_quota": ErrorCategory.QUOTA,
    "rate_limit": ErrorCategory.RATE_LIMIT,
    "key_missing": ErrorCategory.AUTHENTICATION,
    "key_invalid": ErrorCategory.AUTHENTICATION,
}

# Words that only the Jarvis Cloud gateway sends; looked at first, and only for Cloud.
_GATEWAY_HINTS = (
    ("limit", ("plan_limit", "monthly_limit", "daily_limit", "jarvis_rate_limit", "usage limit reached")),
    ("no_plan", ("subscription_", "plan_unavailable", "jarvis_billing", "insufficient_balance")),
    ("signin", ("jarvis_auth", "account_inactive", "invalid_token")),
    ("unavailable", ("upstream_unavailable", "upstream_not_configured", "voice_beta_not_ready",
                     "prepayment credits")),
)

# Words any provider may send. The order of the groups matters: the first hit wins.
# The word "billing" alone is not here: Google's ordinary rate-limit text contains it.
_PROVIDER_HINTS = (
    ("key_invalid", ("user not found", "no auth credentials found", "unauthenticated",
                     "invalid_api_key", "incorrect api key", "invalid api key",
                     "authentication_error", "invalid x-api-key", "api_key_invalid",
                     "api key not valid", "api key expired")),
    ("no_credit", ("requires more credits", "payment required", "insufficient credits",
                   "insufficient_quota", "credit balance is too low")),
    ("context_too_small", ("prompt is too long", "context length exceeded", "maximum context length",
                           "exceeds the context window", "exceeds the available context size")),
    ("daily_quota", ("daily limit", "per day", "perday")),
    ("rate_limit", ("quota", "too many requests", "rate limit", "rate_limit", "resource_exhausted")),
    ("model_not_found", ("unknown model", "does not exist", "is not found for api version",
                         "model_not_found", "not_found_error")),
    ("overloaded", ("internal server error", "unavailable", "overloaded", "bad gateway",
                    "gateway timeout", "gateway time-out")),
    ("network", ("network is unreachable", "timed out", "connecterror", "connection error",
                 "name resolution", "getaddrinfo", "timeout", "connection reset", "connection aborted",
                 "server disconnected", "peer closed connection", "remoteprotocolerror",
                 "all connection attempts failed", "cannot connect to host", "econnreset",
                 "socket hang up")),
)

# A bare HTTP status ("Error code: 429", "HTTP 401", "status 503") when no word above matched. Only a
# number that is named as a status counts, never any three digits in the text. 403 and 404 are left
# out: they mean too many different things to word for the user.
_STATUS = re.compile(
    r"(?:error code|status(?:[ _]code)?|http(?:/\d(?:\.\d)?)?)\s*[:=]?\s*\(?(\d{3})(?!\d)|^\s*(\d{3})\s+[A-Za-z]",
    re.IGNORECASE,
)
_BY_STATUS = {
    401: "key_invalid", 402: "no_credit", 408: "network", 429: "rate_limit",
    500: "overloaded", 502: "overloaded", 503: "overloaded", 504: "overloaded", 529: "overloaded",
}

# Used only when no word matched.
_BY_CATEGORY = {
    ErrorCategory.SERVER: "overloaded",
    ErrorCategory.CONNECTIVITY: "network",
    ErrorCategory.QUOTA: "no_credit",
    ErrorCategory.RATE_LIMIT: "rate_limit",
    ErrorCategory.AUTHORIZATION: "key_invalid",
    ErrorCategory.AUTHENTICATION: "key_invalid",
}

# Producers that know the failure already write "jarvis:<code>: <detail>".
_CODED = re.compile(r"jarvis:([a-z_]+):\s?(.*)", re.DOTALL)

# Longest detail line the app gets.
_DETAIL_LIMIT = 300


def _first_hit(lowered, groups):
    for name, phrases in groups:
        for phrase in phrases:
            if phrase in lowered:
                return name
    return None


def _suffix(text, category, cloud=False):
    """The bare failure kind for provider text (also used by lessons.py)."""
    lowered = str(text or "").lower()
    hit = _first_hit(lowered, _GATEWAY_HINTS) if cloud else None
    if hit is None:
        hit = _first_hit(lowered, _PROVIDER_HINTS)
    if hit is not None:
        return hit
    status = _STATUS.search(str(text or ""))
    if status is not None:
        hit = _BY_STATUS.get(int(status.group(1) or status.group(2)))
        if hit is not None:
            return hit
    return "failed" if category is None else _BY_CATEGORY.get(category, "failed")


def _code(provider, suffix):
    return "network" if suffix == "network" else (provider or "session") + "_" + suffix


def code_for(text, provider, *, cloud):
    """``network`` or ``<provider>_<suffix>`` for a provider's error text."""
    return _code(provider, _suffix(text, None, cloud))


def is_permanent(text, *, cloud):
    return _suffix(text, None, cloud) in PERMANENT


def is_rate_limited(text, *, cloud):
    return _suffix(text, None, cloud) == "rate_limit"


def scrub(text, settings):
    """Mask every key and the Cloud token, collapse whitespace, keep 300 characters."""
    masked = str(text or "")
    k = settings.keys
    for value in (settings.cloud.token, k.openrouter, k.groq, k.anthropic, k.gemini_backup, k.gemini):
        if value:
            masked = masked.replace(value, "<key>")
    return " ".join(masked.split())[:_DETAIL_LIMIT]


def _part_of(processor, settings):
    """(part, provider) for the processor that raised the error."""
    speech = "cloud" if settings.is_cloud else "gemini"
    for family, part in ((STTService, "ears"), (TTSService, "voice")):
        if isinstance(processor, family):
            return part, speech
    if isinstance(processor, LLMService):
        return "brain", settings.brain.provider
    return "session", ""


def describe(frame, settings):
    """The ``jarvis-error`` message for an ErrorFrame."""
    part, provider = _part_of(getattr(frame, "processor", None), settings)
    raw = str(frame.error)
    found = _CODED.search(raw)
    if found is None:
        suffix = _suffix(raw, getattr(frame, "category", None), settings.is_cloud)
        code = _code(provider, suffix)
        detail = raw
    else:
        code = found.group(1)
        detail = found.group(2)
        head, underscore, tail = code.partition("_")
        suffix = tail if underscore else head
    return {
        "type": "jarvis-error",
        "part": part,
        "code": code,
        "provider": provider,
        "fatal": part == "ears" or code.startswith("engine_"),
        "permanent": suffix in PERMANENT,
        "detail": scrub(detail, settings),
    }

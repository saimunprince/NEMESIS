"""Cross-provider fallback ladder for the agent brain (the "New" lane).

The user can list spare brains after the main one (Settings payload `fallback`,
config.AppConfig.fallback). When the brain in use fails BEFORE it has said or done
anything — quota / rate limit, a 5xx, or the server cannot be reached — the agent
(agent.py `AgentBrain._fall_back`) restarts the Claude Code process on the next rung
and sends the same line again. A rung that failed rests for a while so the next turn
(and the next session) does not walk into the same wall:

    quota / rate limit / no credit   5 min
    unreachable (refused, timeout)   30 s
    server error (5xx, overloaded)   30 s

Auth errors and bad requests are NOT failed over: those are a setting to fix, and
another brain would only hide them.

This sits above the Gemini relay's own sibling fallback (gemini_relay.SIBLINGS), which
still swaps Gemini models inside one rung.

The cooldowns live in this process only (the engine runs as long as the app does),
never on disk.

Provider health (provider_health.py) sits next to the cooldowns: every failure that
reaches `cool()` and every finished turn reported through `observe()` is recorded per
provider; three failures in a row open that provider's circuit for 60 s. `route()`
uses it to order the brains for a kind of work, and every circuit change is told to
the app as one compact `brain_health` event.
"""

from __future__ import annotations

import re
import threading
import time
from dataclasses import dataclass, field
from typing import Any

from jarvis_voice import provider_health

QUOTA_COOLDOWN_SECS = 5 * 60
UNREACHABLE_COOLDOWN_SECS = 30
SERVER_COOLDOWN_SECS = 30
COOLDOWNS = {"quota": QUOTA_COOLDOWN_SECS, "unreachable": UNREACHABLE_COOLDOWN_SECS, "server": SERVER_COOLDOWN_SECS}

# With a spare brain waiting, the CLI should give up on a dead one quickly instead of
# its own long retry loop (Claude Code honours CLAUDE_CODE_MAX_RETRIES; default ~10).
FAST_FAIL_RETRIES = "1"

_QUOTA = re.compile(r"\b429\b|rate[ _-]?limit|quota|resource[ _-]?exhausted|too many requests|credit balance|insufficient[ _-]credit|\b402\b", re.I)
_UNREACHABLE = re.compile(
    r"econnrefused|connection refused|connection error|connect(ion)? ?timeout|etimedout|timed out|timeout|enotfound|"
    r"ehostunreach|enetunreach|econnreset|socket hang up|unable to connect|fetch failed|network error|getaddrinfo",
    re.I,
)
_SERVER = re.compile(r"\b5\d\d\b|overloaded|internal server error|bad gateway|service unavailable|gateway timeout", re.I)


@dataclass
class Rung:
    """One brain on the ladder: what the Claude Code process needs to run on it."""

    label: str                      # "ollama:hunter-fast:latest" — logs only, never a key
    model: str
    env: dict[str, str] = field(default_factory=dict)
    thinking: dict[str, Any] | None = None


def rung_label(provider: str, model: str) -> str:
    return f"{provider}:{model}"


def classify(error: Any = None, status: Any = None, text: Any = "") -> str:
    """Why a brain failed, for the ladder: "quota" | "unreachable" | "server" | "" (do not fail over).

    `error` is the SDK's AssistantMessage.error ("rate_limit", "server_error", "unknown", …),
    `status` the ResultMessage.api_error_status, `text` whatever message came with it.
    """
    kind = str(error or "").strip().lower()
    if kind in ("authentication_failed", "invalid_request"):
        return ""
    if kind in ("rate_limit", "billing_error"):
        return "quota"
    try:
        code = int(status) if status is not None else 0
    except (TypeError, ValueError):
        code = 0
    if code in (429, 402):
        return "quota"
    if code >= 500:
        return "server"
    if code in (400, 401, 403, 404):
        return ""
    words = " ".join(str(text or "").split())
    if _QUOTA.search(words):
        return "quota"
    if _UNREACHABLE.search(words):
        return "unreachable"
    if kind == "server_error" or _SERVER.search(words):
        return "server"
    return ""


_cooling: dict[str, float] = {}


def cool(label: str, kind: str, now: float | None = None) -> float:
    """Rest a failed rung. Returns the seconds it rests (0 = kind not known).

    A known failure is also recorded in provider health (once: a later `observe()` of
    the same failure for this rung is not counted twice).
    """
    secs = COOLDOWNS.get(kind, 0)
    if secs:
        _cooling[label] = (time.monotonic() if now is None else now) + secs
        with _noted_lock:
            _noted[label] = time.monotonic()
        provider_health.record(provider_of(label), False, None, kind)
    return secs


def cooling(label: str, now: float | None = None) -> bool:
    until = _cooling.get(label)
    if until is None:
        return False
    if (time.monotonic() if now is None else now) >= until:
        _cooling.pop(label, None)
        return False
    return True


def first_ready(rungs: list[Rung], now: float | None = None) -> int:
    """Where a new session starts: the first rung that is not resting (all resting = the main one)."""
    for index, rung in enumerate(rungs):
        if not cooling(rung.label, now):
            return index
    return 0


def next_rung(rungs: list[Rung], tried: set[int], now: float | None = None, health: Any = None) -> int | None:
    """The next rung to try in this turn: not tried yet, not resting, and its provider's circuit not
    open (provider_health: three failures in a row — the rung's own rest may be over, the provider is
    still failing). `health`: as route() takes it; default the engine's provider health.
    None = ladder exhausted."""
    known = provider_health.HEALTH if health is None else health
    for index, rung in enumerate(rungs):
        if index in tried or cooling(rung.label, now):
            continue
        if not _is_healthy(known, provider_of(rung.label)):
            continue
        return index
    return None


def reset() -> None:
    """Forget all cooldowns and provider health (tests)."""
    _cooling.clear()
    with _noted_lock:
        _noted.clear()
    provider_health.reset()


# ── Provider health ────────────────────────────────────────────────────────────

# Rungs whose failure `cool()` already recorded, so `observe()` does not count it again
# (only within NOTED_SECS: the same turn's end, not a later, separate failure).
NOTED_SECS = 120.0
_noted: dict[str, float] = {}
_noted_lock = threading.Lock()


def provider_of(label: str) -> str:
    """"ollama:qwen3:8b" -> "ollama"."""
    return str(label or "").split(":", 1)[0].strip().lower()


def observe(label: str, ok: bool, *, kind: str = "", latency_ms: Any = None) -> bool:
    """A turn on this rung finished: record it in provider health.

    `kind` is brain_ladder.classify()'s answer or the SDK error ("authentication_failed"
    counts as auth). A failure `cool()` already recorded for this rung is skipped.
    Returns True when the provider's circuit changed.
    """
    with _noted_lock:
        at = _noted.pop(label, None)
    if not ok and at is not None and time.monotonic() - at <= NOTED_SECS:
        return False
    return provider_health.record(provider_of(label), ok, latency_ms, kind)


def health_event() -> dict[str, Any]:
    """The compact payload of the `brain_health` event."""
    return provider_health.summary()


def _tell_app(provider: str, old: str, new: str) -> None:
    from jarvis_voice import host

    host.emit("brain_health", changed=provider, state=new, was=old, **health_event())


provider_health.HEALTH.set_listener(_tell_app)


# ── Routing by kind of work ─────────────────────────────────────────────────────

ROUTE_KINDS = ("voice_turn", "work", "background_task", "research", "summary")
# Kinds where a local brain is good enough and spares the cloud quota.
# Only short summaries go local first; long background tasks stay on the user's chosen brain
# (small local models do much worse on long multi-step work) and use Ollama as a fallback.
LOCAL_FRIENDLY = ("summary",)
LOCAL_PROVIDERS = ("ollama",)
# Plan I10: kinds where the brain the user marked as "strong" in Settings goes first. Planning and
# research are long, careful work; a conversation turn stays on the user's first choice (speed).
STRONG_KINDS = ("research",)


def _is_healthy(health: Any, provider: str) -> bool:
    if health is None:
        return True
    if callable(getattr(health, "healthy", None)):
        return bool(health.healthy(provider))
    if callable(health):
        return bool(health(provider))
    if isinstance(health, dict):
        entry = health.get("providers", health).get(provider)
        state = entry.get("state") if isinstance(entry, dict) else entry
        return state != provider_health.OPEN
    return True


def is_local(brain: Any) -> bool:
    """This brain is one Local-only mode may use, by local_only.py's one rule (`brain_problem`):
    the user's own Ollama at an address on this PC or its local network. An Ollama with no address
    is not set up. Jarvis Cloud and every key-based provider are cloud."""
    if str(getattr(brain, "provider", "") or "").lower() not in LOCAL_PROVIDERS:
        return False
    from jarvis_voice.local_only import brain_problem

    return not brain_problem(brain)


def _resting(label: str, now: float | None) -> bool:
    """`cooling` without forgetting an ended rest (route() changes no state)."""
    until = _cooling.get(label)
    return until is not None and (time.monotonic() if now is None else now) < until


def _local_only(settings: Any, local_only: bool | None) -> bool:
    """Privacy: the caller's answer, else the setting when it exists (local-only mode is off by default)."""
    if local_only is not None:
        return bool(local_only)
    return getattr(settings, "local_only", False) is True


def route(kind: str, settings: Any, health: Any = provider_health.HEALTH, *, local_only: bool | None = None,
          now: float | None = None) -> list[Any]:
    """The brains to try for one kind of work, best first. Pure: no network, no state change.

    `settings` is a config.Settings (brain, fallback, is_cloud, keys, and `local_only` once
    local-only mode exists); `health` anything with `.healthy(provider)`, a callable, a
    `summary()` dict, or None (all healthy). `local_only` overrides the setting (privacy of
    this piece of work); `now` is the clock for the ladder's rests (tests).

    Rules:
      - only brains the user configured (main + fallback) that can run (key / URL set) —
        never a cloud provider the user did not set up;
      - the user's chosen brain first, then the fallback in the user's order;
      - for "summary", a local brain (Ollama) the user configured goes first;
      - for "research", the brain the user marked as strong (`settings.strong_brain`, a provider
        name; "" by default = no change) goes first, when it is one of the brains above;
      - privacy: in local-only mode only local brains (`is_local`) are returned, none when the
        user configured none — an empty list, never a cloud brain as a last resort (the
        caller says plainly what is missing);
      - availability: brains whose provider circuit is open, and rungs resting after a quota
        or reach failure (`cool`), are skipped; if that skips everything, the user's first
        choice for this kind is still returned (better one try than none).
    Unknown kinds are treated as "voice_turn".
    """
    from jarvis_voice.config import brain_access

    private = _local_only(settings, local_only)
    main = getattr(settings, "brain", None)
    if main is None:
        return []
    if getattr(settings, "is_cloud", False):
        return [] if private else [main]
    keys = getattr(settings, "keys", None)
    brains = [main, *list(getattr(settings, "fallback", None) or [])]
    if keys is not None:
        brains = [brain for index, brain in enumerate(brains) if index == 0 or brain_access(brain, keys)]
    if private:
        brains = [brain for brain in brains if is_local(brain)]
        if not brains:
            return []
    if kind in LOCAL_FRIENDLY:
        local = [brain for brain in brains if brain.provider in LOCAL_PROVIDERS]
        brains = local + [brain for brain in brains if brain.provider not in LOCAL_PROVIDERS]
    strong = str(getattr(settings, "strong_brain", "") or "").lower()
    if strong and kind in STRONG_KINDS:
        # After the privacy filter: the strong brain is only ever one that local-only mode allows.
        brains = [brain for brain in brains if brain.provider == strong] + [brain for brain in brains if brain.provider != strong]
    ready = [
        brain for brain in brains
        if _is_healthy(health, brain.provider) and not _resting(rung_label(brain.provider, brain.model), now)
    ]
    return ready or brains[:1]


# ── A retired model (Roamies ideas plan, R11) ───────────────────────────────────
#
# When the provider answers "model not found", the chosen model was retired (or never existed on
# this key). The engine tells the app once per model, with the nearest model of the same provider
# and kind from Jarvis's own list (providers._NOTES: the models Settings puts first); the app saves
# it only when the user's "Replace a retired model" switch is on. Never another provider, never a
# local brain (Ollama models are pulled by the owner, not retired), never in local-only mode.
# model_catalog.py's start-of-session resolver (live lists, cached) is separate and stays as it was.

# Only words that say the model itself is gone, and only beside the failing model's own id
# (model_missing). Not "invalid model response", "deprecated parameter", "not available in your
# region" or "does not support tools": the model still exists there, and replacing it would be wrong.
_MODEL_GONE = re.compile(
    r"not_found_error|model_not_found|no such model|issue with the selected model|"
    r"\b(?:is not found|not found for api|does not exist|doesn't exist|is no longer available|"
    r"has been (?:retired|removed|discontinued))\b",
    re.I,
)
# The kinds Jarvis's list knows. A model whose kind cannot be read is never replaced (no guessing a price).
_GEMINI_KINDS = ("flash-lite", "flash", "pro")

_missing_told: set[tuple[str, str]] = set()
_missing_lock = threading.Lock()


def model_missing(status: Any = None, text: Any = "", model: str = "") -> bool:
    """Did the provider say this model itself is gone? (`status` = API status, kept for the callers;
    `text` = its message; `model` = the failing model's id.) Both are needed: the words that say a
    model is gone, and the model's own id in the same message (or its last part, "x/claude-y" ->
    "claude-y"). A 404 alone, or the word "model" alone, is not enough."""
    words = " ".join(str(text or "").split()).lower()
    model = str(model or "").strip().lower()
    if not model or not _MODEL_GONE.search(words):
        return False
    short = model.rsplit("/", 1)[-1]
    return model in words or (len(short) >= 3 and short in words)


def model_kind(provider: str, model: str) -> str:
    """The kind of a model inside its provider: Claude's tier, or Gemini's line. '' = not known."""
    from jarvis_voice import model_catalog

    name = str(model or "").lower()
    if provider in ("anthropic", "openrouter"):
        return model_catalog.claude_tier(name)
    if provider == "gemini":
        for kind in _GEMINI_KINDS:
            if re.search(rf"-{kind}(?:-|$)", name):
                return kind
    return ""


def jarvis_models(provider: str) -> list[str]:
    """Jarvis's own list for a provider (the models Settings puts first), best known first."""
    try:
        from jarvis_voice.providers import _NOTES
    except Exception:  # noqa: BLE001 — no list, no replacement
        return []
    return list(_NOTES.get(provider, {}))


def nearest_listed(provider: str, model: str, listed: list[str] | None = None) -> str:
    """The model from Jarvis's list to use instead of `model` on the same provider: same kind,
    newest version first. '' when the provider is local, the kind is unknown or nothing fits."""
    from jarvis_voice import model_catalog

    provider = str(provider or "").lower()
    if provider in LOCAL_PROVIDERS or not model:
        return ""
    kind = model_kind(provider, model)
    if not kind:
        return ""
    names = jarvis_models(provider) if listed is None else list(listed)
    same = [name for name in names if name.lower() != str(model).lower() and model_kind(provider, name) == kind]
    if not same:
        return ""
    return max(same, key=lambda name: (model_catalog._version(name), name))


def note_missing(label: str, status: Any = None, text: Any = "", *, work: bool = False) -> str:
    """A turn on brain `label` ("anthropic:claude-x") failed. When the provider said the model is gone,
    tell the app once (engine event `model_missing`) with the replacement from Jarvis's list.
    Returns the replacement told ('' = nothing told)."""
    provider = provider_of(label)
    model = str(label or "").split(":", 1)[1] if ":" in str(label or "") else ""
    from jarvis_voice import model_catalog

    # Key-based providers only: not Jarvis Cloud (the gateway picks its own model), not a local brain.
    if not model or provider not in model_catalog.RESOLVED_PROVIDERS or not model_missing(status, text, model):
        return ""
    from jarvis_voice import local_only

    if local_only.active():
        return ""
    using = nearest_listed(provider, model)
    with _missing_lock:
        if (provider, model) in _missing_told:
            return ""
        _missing_told.add((provider, model))
    from loguru import logger

    if not using:
        logger.warning(f"Brain: {provider} says model '{model}' is not found, and Jarvis's list has no model of the same kind")
        return ""
    logger.warning(f"Brain: {provider} says model '{model}' is not found — telling the app; nearest on Jarvis's list: '{using}'")
    from jarvis_voice import host

    host.emit("model_missing", provider=provider, model=model, using=using, kind="work" if work else "voice_turn")
    return using


def _reset_missing_for_tests() -> None:
    with _missing_lock:
        _missing_told.clear()

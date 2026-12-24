"""Written from docs/cleanroom/engine-b.md (clean-room, 24 Dec 2026).

The Settings "Check" button: is this key good, and which chat models sit behind it.

Every cloud provider is asked through its own official library (anthropic, google-genai, openai),
so a key that passes here behaves the same way in the conversation. Asking for a model list is free
everywhere and is not counted against the voice request limits.

The anthropic and openai libraries are heavy (well over a thousand modules, seconds of start-up),
so they are imported inside their own check only. google-genai is imported here, once, because the
tests replace `providers.genai.Client`.

Answer shapes:
  good  {"ok": True, "models": [{"id", "label", "note"}, ...]}   (Gemini adds ears / voice / images)
  bad   {"ok": False, "code": "...", "message": "..."}
"""

from __future__ import annotations

import re
from typing import Any, Callable

import httpx
from google import genai
from google.genai import errors as google_errors, types as google_types

from jarvis_voice import tts_gemini
from jarvis_voice import sight
from jarvis_voice import model_catalog
from jarvis_voice import local_only
from jarvis_voice import config

Answer = dict[str, Any]  # {"ok": ...} as described above

# Where the two OpenAI-shaped services answer.
OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1"
GROQ_BASE_URL = "https://api.groq.com/openai/v1"

TIMEOUT_SECS = 15.0  # seconds, for every request in this module; nothing is retried

_MESSAGE_LIMIT = 240
_ANTHROPIC_PAGE = 100

# The models Settings shows first, in this order, each with its short note. Anything else a key
# offers follows with an empty note. brain_ladder also reads this table (its "Jarvis's own list").
_FEATURED: tuple[tuple[str, str, str], ...] = (
    # (note, provider, model id)
    ("Fastest", "anthropic", "claude-haiku-5-5"),
    ("Balanced", "anthropic", "claude-sonnet-5-5"),
    ("Smartest", "anthropic", "claude-opus-5-5"),
    ("Recommended for free keys", "gemini", "gemini-3.5-flash-lite"),
    ("Smarter, low free limit", "gemini", "gemini-3.8-flash"),
    ("Recommended", "groq", "openai/gpt-oss-120b"),
    ("Fast", "groq", "llama-3.3-70b-versatile"),
    ("Recommended", "openrouter", "anthropic/claude-haiku-5.5"),
    ("Balanced", "openrouter", "anthropic/claude-sonnet-5.5"),
    ("Smartest", "openrouter", "anthropic/claude-opus-5.5"),
)
_NOTES: dict[str, dict[str, str]] = {}
for _note, _provider, _id in _FEATURED:
    _NOTES.setdefault(_provider, {})[_id] = _note
del _note, _provider, _id

# A Gemini chat brain: gemini-[version-]flash|pro[-lite][-latest|-preview[-date]].
_GEMINI_BRAIN = re.compile(r"gemini-(?:[0-9]+(?:\.[0-9]+)?-)?(?:flash|pro)(?:-lite)?(?:-latest|-preview(?:-[0-9-]+)?)?")

# Groq lists speech, guard, embedding and agent systems next to its chat models.
_GROQ_NOT_CHAT = ("embed", "guard", "safeguard", "tts", "whisper", "orpheus", "playai", "compound")


# ── Small shared pieces ─────────────────────────────────────────────────────────


def _refusal(code: str, message: Any = "") -> Answer:
    return {"ok": False, "code": code, "message": str(message)}


def _said(error: BaseException) -> str:
    """The library's own words, on one line and not too long. Keys never appear in them."""
    return " ".join(str(error).split())[:_MESSAGE_LIMIT]


def _model(model_id: str, label: str = "") -> Answer:
    return {"id": model_id, "label": label or model_id, "note": ""}


def _featured_first(provider: str, models: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Give every model its note, and move the featured ones to the front in the table's order."""
    notes = _NOTES.get(provider, {})
    rank = {model_id: place for place, model_id in enumerate(notes)}
    for entry in models:
        entry["note"] = notes.get(entry["id"], "")
    front = sorted((m for m in models if m["id"] in rank), key=lambda m: rank[m["id"]])
    back = [m for m in models if m["id"] not in rank]
    return front + back


def _sdk_error_code(provider: str, error: BaseException, sdk: Any) -> str:
    """Map an anthropic / openai exception to our code. Both libraries name their classes alike."""
    if isinstance(error, (sdk.AuthenticationError, sdk.PermissionDeniedError)):
        return f"{provider}_key_invalid"
    if isinstance(error, sdk.RateLimitError):
        return f"{provider}_rate_limit"
    if isinstance(error, sdk.APIConnectionError):
        return "network"
    if provider == "openrouter" and getattr(error, "status_code", None) == 402:
        return "openrouter_no_credit"
    return f"{provider}_failed"


async def _with_sdk(provider: str, sdk: Any, client: Any, fetch: Callable[[Any], Any]) -> Answer:
    """Run `fetch(client)`; turn the library's errors into codes; always close the client."""
    try:
        return await fetch(client)
    except sdk.APIError as error:
        return _refusal(_sdk_error_code(provider, error, sdk), _said(error))
    finally:
        try:
            await client.close()
        except Exception:  # noqa: BLE001 - a client that will not close changes nothing
            pass


# ── Anthropic ───────────────────────────────────────────────────────────────────


async def _anthropic_models(key: str) -> Answer:
    import anthropic

    client = anthropic.AsyncAnthropic(timeout=TIMEOUT_SECS, max_retries=0, api_key=key)

    async def fetch(sdk_client: Any) -> Answer:
        found = []
        async for item in sdk_client.models.list(limit=_ANTHROPIC_PAGE):
            found.append(_model(item.id, getattr(item, "display_name", "") or ""))
        return {"ok": True, "models": _featured_first("anthropic", found)}

    return await _with_sdk("anthropic", anthropic, client, fetch)


# ── Groq and OpenRouter (OpenAI-shaped) ─────────────────────────────────────────


def _openai_client(key: str, base_url: str) -> tuple[Any, Any]:
    import openai

    return openai, openai.AsyncOpenAI(base_url=base_url, timeout=TIMEOUT_SECS, max_retries=0, api_key=key)


async def _groq_models(key: str) -> Answer:
    sdk, client = _openai_client(key, GROQ_BASE_URL)

    async def fetch(sdk_client: Any) -> Answer:
        ids = [item.id async for item in sdk_client.models.list()]
        chat = [i for i in sorted(ids) if not any(word in i.lower() for word in _GROQ_NOT_CHAT)]
        return {"ok": True, "models": _featured_first("groq", [_model(i) for i in chat])}

    return await _with_sdk("groq", sdk, client, fetch)


def _extra(item: Any) -> dict[str, Any]:
    """Fields OpenRouter adds that the openai model type does not declare."""
    extra = getattr(item, "model_extra", None)
    return extra if isinstance(extra, dict) else {}


def _writes_text(extra: dict[str, Any]) -> bool:
    shape = extra.get("architecture")
    outputs = shape.get("output_modalities", ["text"]) if isinstance(shape, dict) else ["text"]
    return isinstance(outputs, list) and "text" in outputs


async def _openrouter_models(key: str) -> Answer:
    sdk, client = _openai_client(key, OPENROUTER_BASE_URL)

    async def fetch(sdk_client: Any) -> Answer:
        # The key check is free and stops a bad key before the (long) model list is fetched.
        await sdk_client.get("/key", cast_to=object)
        kept = []
        async for item in sdk_client.models.list():
            model_id = str(item.id)
            extra = _extra(item)
            if not config.openrouter_claude(model_id) or model_id.endswith(":batch") or not _writes_text(extra):
                continue
            label = str(extra.get("name") or model_id)
            if label.startswith("Anthropic: "):
                label = label[len("Anthropic: "):]
            kept.append(_model(model_id, label))
        kept.sort(key=lambda m: m["label"].lower())
        return {"ok": True, "models": _featured_first("openrouter", kept)}

    return await _with_sdk("openrouter", sdk, client, fetch)


# ── Gemini ──────────────────────────────────────────────────────────────────────


def _google_code(error: BaseException) -> str:
    kind = tts_gemini.classify_google_error(error)
    if kind == "daily":
        return "gemini_daily_quota"
    if kind == "rate":
        return "gemini_rate_limit"
    return "gemini_key_invalid" if kind == "auth" else "gemini_failed"


async def _gemini_models(key: str) -> Answer:
    # Preview models live on v1beta only.
    client = genai.Client(
        api_key=key,
        http_options=google_types.HttpOptions(timeout=int(TIMEOUT_SECS * 1000), api_version="v1beta"),
    )
    actions: dict[str, list[str]] = {}
    labels: dict[str, str] = {}
    try:
        listing = await client.aio.models.list()
        async for item in listing:
            name = str(getattr(item, "name", "") or "").removeprefix("models/")
            if not name:
                continue
            actions[name] = list(getattr(item, "supported_actions", None) or [])
            labels[name] = str(getattr(item, "display_name", "") or "").strip()
    except google_errors.APIError as error:
        return _refusal(_google_code(error), _said(error))
    except Exception as error:  # noqa: BLE001 - no connection, or the list broke off half way
        return _refusal("network", _said(error))
    finally:
        try:
            await client.aio.aclose()
        except Exception:  # noqa: BLE001
            pass

    brains = [
        _model(name, labels[name])
        for name in sorted(actions, reverse=True)
        if _GEMINI_BRAIN.fullmatch(name) and "generateContent" in actions[name]
    ]
    hears = config.Ears().model in actions
    speaks = config.Voice().model in actions
    answer: dict[str, Any] = {"ok": True, "models": _featured_first("gemini", brains)}
    answer.update(ears=hears, voice=speaks, images=model_catalog.image_choices(actions))
    return answer


# ── Ollama (a local server) ─────────────────────────────────────────────────────


def _ollama_entry(base: str, item: Any) -> dict[str, Any] | None:
    """One /api/tags item as a model row, or None when it cannot serve as a brain."""
    if not isinstance(item, dict):
        return None
    name = next((str(item[field]) for field in ("model", "name") if item.get(field)), "")
    if not (name and config._MODEL_ID.fullmatch(name)):
        return None
    abilities = item.get("capabilities")
    sight.learn(base, name, abilities)
    # An old server reports no capabilities at all; then everything is listed.
    if isinstance(abilities, list):
        if "embedding" in abilities:
            return None  # makes vectors, cannot talk
        if "tools" not in abilities:
            return None  # cannot use Jarvis's tools
    details = item.get("details")
    size = details.get("parameter_size") if isinstance(details, dict) else None
    entry = _model(name)
    entry["note"] = f"{size} local" if size else "Local"
    return entry


async def _ollama_models(url: str) -> Answer:
    try:
        base = config.ollama_url(url)
    except config.ConfigError as error:
        return _refusal(error.code, error)
    if not base:
        return _refusal("ollama_url_missing")
    try:
        # trust_env=False: a system proxy must not see (or break) a request to a local server.
        session = httpx.AsyncClient(trust_env=False, timeout=TIMEOUT_SECS)
        try:
            reply = await session.get(f"{base}/api/tags")
        finally:
            await session.aclose()
    except httpx.HTTPError as error:
        return _refusal("network", _said(error))
    if reply.status_code != 200:
        return _refusal("ollama_failed", f"HTTP {reply.status_code}")
    try:
        body = reply.json()
    except ValueError as error:
        return _refusal("ollama_failed", _said(error))
    items = body.get("models") if isinstance(body, dict) else None
    if items is None:
        items = []
    if not isinstance(items, list):
        return _refusal("ollama_failed", "unexpected reply from /api/tags")
    rows = [row for row in (_ollama_entry(base, item) for item in items) if row is not None]
    rows.sort(key=lambda row: row["id"])
    return {"ok": True, "models": rows}


# ── The front door ──────────────────────────────────────────────────────────────

_CLOUD: dict[str, Callable[[str], Any]] = {
    "anthropic": lambda key: _anthropic_models(key),
    "gemini": lambda key: _gemini_models(key),
    "groq": lambda key: _groq_models(key),
    "openrouter": lambda key: _openrouter_models(key),
}


async def list_models(provider: str, key: str, url: str = "") -> Answer:
    """Check `key` with `provider` and list its chat models (for Ollama: the server at `url`)."""
    where = url if url else (key if provider == "ollama" else "")
    blocked = local_only.models_refusal(provider, where)
    if blocked is not None:
        return blocked
    if provider == "ollama":
        # An older app put the server address in the key field.
        return await _ollama_models(url or key)
    if not key:
        return _refusal(f"{provider}_key_missing")
    if provider not in _CLOUD:
        return _refusal("bad_provider", provider)
    result = await _CLOUD[provider](key)
    model_catalog.remember(provider, result)
    return result
